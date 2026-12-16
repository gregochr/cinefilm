import { describe, expect, it } from 'vitest';
import {
  chooseCurve,
  FALL_DWELL_S,
  FALL_ESCAPE_S,
  G_BANK_MIN,
  growth,
  H_S,
  limitFall,
  mergeStretches,
  requiredCurve,
  rungSafe,
} from './bufferCurve.js';

// Rungs: 240p and 480p are banked (hls.js holds 480 s, the bank 1800 s); 720p is not (256 s, no bank).
const RUNGS = [
  { id: '240p', rate: 500, depthS: 480, bankS: 1800 },
  { id: '480p', rate: 1000, depthS: 480, bankS: 1800 },
  { id: '720p', rate: 2000, depthS: 256, bankS: null },
];
// d 0.5 s per film second at 1000: growth g = 1 / (0.5 * rate / 1000) - 1 is 3 (240p), 1 (480p), 0 (720p).
const LINK = { w: 0, d: 0.5, rate: 1000 };
const run = (o) => chooseCurve({ link: LINK, rungs: RUNGS, bankOn: false, leadS: 100, ...o });
const stretch = (start, end, need, duration = end - start) => ({ start, end, need, duration });

describe('bufferCurve', () => {
  it('exports the minute', () => {
    expect(H_S).toBe(60);
  });

  describe('one stretch, [60, 160] with need 200', () => {
    // R(60) = max(200, 100) = 200 and R(0) = 200 - 60 * 3 = 20. Over the minute: 240p reaches f + 180, 480p
    // f + 60, 720p stays at f (g = 0). So 480p needs f >= 140 and 720p needs f >= 200.
    const at = (filmAhead) => run({ stretches: [stretch(60, 160, 200)], filmAhead });

    it('keeps 480p when its film ahead just reaches the need', () => {
      expect(at(140)).toMatchObject({ ceiling: '480p', needed: false, frontNeed: 200 });
    });

    it('falls to 240p when 480p is just short', () => {
      expect(at(139.9).ceiling).toBe('240p');
    });

    it('keeps 480p until 720p holds the need by itself', () => {
      expect(at(199.9).ceiling).toBe('480p');
      expect(at(200).ceiling).toBe('720p');
    });

    it('draws R from now to the stretch end', () => {
      // The chart is R, the lowest rung's (g 3): R(0) = 200 - 60 * 3 = 20, whatever the ceiling (480p, g 1, gives 140).
      expect(at(140).curve).toEqual([
        { t: 0, r: 20 },
        { t: 60, r: 200 },
        { t: 160, r: 100 },
        { t: 160, r: 0 },
      ]);
    });

    it('falls 1 s per second from R(start) inside it, then steps down at the end', () => {
      // The need dominates (200 > 0 + 100): R(61) = 199 and R(160) = 100 from inside, then 0 after the end.
      const req = requiredCurve(mergeStretches([stretch(60, 160, 200)]), 3);
      expect([0, 60, 61, 160, 161].map((t) => req.at(t))).toEqual([20, 200, 199, 100, 0]);
    });
  });

  describe('merging', () => {
    it('merges [0, 100] and [90, 190], each need 185, to need 275', () => {
      // Merged need = max(185 + 0, 185 + 90) = 275, not 185 - 90; R(0) = max(275, 190) = 275.
      const stretches = [stretch(0, 100, 185), stretch(90, 190, 185)];
      expect(mergeStretches(stretches)).toEqual([{ start: 0, end: 190, need: 275 }]);
      const r = run({ stretches, filmAhead: 275 });
      expect(r).toMatchObject({ ceiling: '720p', frontNeed: 275, needed: false });
      expect(r.curve).toEqual([
        { t: 0, r: 275 },
        { t: 190, r: 85 },
        { t: 190, r: 0 },
      ]);
      // One film second short and no rung holds it: the lowest rung, the bank needed.
      expect(run({ stretches, filmAhead: 274.9 })).toMatchObject({ ceiling: '240p', needed: true });
    });

    it('merges two copies from two tracks, offset by 10 s, once', () => {
      // Need = max(150, 150 + 10) = 160, so R(100) = max(160, 110) = 160; counted twice it would be 310.
      const stretches = [stretch(110, 210, 150), stretch(100, 200, 150)];
      const r = run({ stretches, filmAhead: 0 });
      expect(r.frontNeed).toBe(160);
      // Before 100 s R falls 3 per second from 160, reaching 0 at 100 - 160 / 3.
      expect(r.curve).toHaveLength(5);
      expect(r.curve[1].t).toBeCloseTo(100 - 160 / 3);
      expect(r.curve[2]).toEqual({ t: 100, r: 160 });
      expect(r.curve[3]).toEqual({ t: 210, r: 50 });
      expect(r.curve[4]).toEqual({ t: 210, r: 0 });
    });

    it('does not merge stretches with a gap between them', () => {
      expect(mergeStretches([stretch(0, 10, 5), stretch(10.5, 20, 5)])).toHaveLength(2);
      expect(mergeStretches([stretch(0, 10, 5), stretch(10, 20, 5)])).toHaveLength(1);
    });
  });

  it('asks the first of two stretches to carry the shortfall a short gap cannot refill', () => {
    // [100, 150] need 80 and [170, 220] need 200. R(170) = 200; the 20 s gap refills 3 * 20 = 60, so
    // R(150) = 140 and R(100) = max(80, 140 + 50) = 190: more than the first's own need.
    const r = run({ stretches: [stretch(100, 150, 80), stretch(170, 220, 200)], filmAhead: 0 });
    // The front asks b = 480p (g 1): R_480(150) = 180 and R_480(100) = max(80, 180 + 50) = 230; the chart stays R's.
    expect(r.frontNeed).toBe(230);
    expect(r.curve.map((p) => p.t)).toEqual([
      0,
      expect.closeTo(100 - 190 / 3),
      100,
      150,
      170,
      220,
      220,
    ]);
    expect(r.curve.map((p) => p.r)).toEqual([0, 0, 190, 140, 200, 150, 0]);
  });

  it('raises R to the merged length when the interval is longer than its need', () => {
    // [30, 330] need 100: R(30) = max(100, 300) = 300 and R(0) = 300 - 30 * 3 = 210.
    const r = run({ stretches: [stretch(30, 330, 100)], filmAhead: 0 });
    expect(r.frontNeed).toBe(300);
    expect(r.curve).toEqual([
      { t: 0, r: 210 },
      { t: 30, r: 300 },
      { t: 330, r: 0 },
    ]);
  });

  it('asks nothing of the rung for a stretch an hour away', () => {
    // R is the lowest rung's (g 3): max(0, 200 - 3540 * 3) = 0 over the minute, so every rung is safe, 720p
    // too (it holds 100 flat, above 0), and with b = 480p (R_480(160) = 0) nothing is needed (Amendment 2).
    const r = run({ stretches: [stretch(3600, 3700, 200)], filmAhead: 100 });
    expect(r).toMatchObject({ ceiling: '720p', needed: false });
  });

  it('leaves the top rung and the bank off for the 26 Nov case', () => {
    // Film ahead 482, one stretch needing 173 in 600 s, a good link (g 5.67 at 240p, 2.33 at 720p). R is 0
    // over the minute, and R(600) = 173 is below hls.js's 480 s even with the window L + H = 660 reaching it.
    const good = { w: 0.1, d: 0.1, rate: 1000 };
    const r = run({
      stretches: [stretch(600, 700, 173)],
      filmAhead: 482,
      link: good,
      leadS: 600,
    });
    expect(r).toMatchObject({ ceiling: '720p', needed: false, frontNeed: 173 });
  });

  describe('720p with a depth of 256 s', () => {
    // g(720p) = 1 here: growth stops at 256, so P(60) = min(256, f + 60) for f <= 256.
    const link = { w: 0, d: 0.25, rate: 1000 };
    const at = (need, filmAhead) => run({ stretches: [stretch(60, 160, need)], filmAhead, link });

    it('is safe while R stays within 256 over the minute', () => {
      expect(at(256, 256).ceiling).toBe('720p');
      expect(at(256, 196).ceiling).toBe('720p');
      expect(at(256, 195.9).ceiling).toBe('480p');
    });

    it('is unsafe once R rises past 256', () => {
      expect(at(257, 256).ceiling).toBe('480p');
    });

    it('drains film above its depth, not clamping it at once', () => {
      // 361 s ahead drains to 301 by 60 s, above the need of 300; clamped to 256 it would fail.
      expect(at(300, 361).ceiling).toBe('720p');
      expect(at(300, 359).ceiling).toBe('480p');
    });
  });

  describe('a begun stretch', () => {
    // Duration 100 with end 50: 50 s have been played, so need 173 - 50 = 123 s of film is still asked.
    const begun = [{ start: 0, end: 50, need: 173, duration: 100 }];

    it('still requires its need less what was played', () => {
      const r = run({ stretches: begun, filmAhead: 123 });
      expect(r).toMatchObject({ ceiling: '720p', frontNeed: 123, needed: false });
    });

    it('is unsafe under it', () => {
      expect(run({ stretches: begun, filmAhead: 122.9 })).toMatchObject({
        ceiling: '240p',
        needed: true,
      });
    });
  });

  it('treats the film as dead inside a merged stretch, not growing through it', () => {
    // [0, 20] need 20 and [30, 50] need 40, 30 s ahead. R(30) = 40, R(20) = 40 - 10 * 3 = 10, R(0) = max(20,
    // 10 + 20) = 30. 480p reaches 30 - 20 = 10 at 20 s (enough) then 20 at 30 s, short of 40; with growth
    // through the stretch it would wrongly reach 50. 240p reaches 10 + 30 = 40 at 30 s, exactly enough.
    // b = 480p is behind its own R_480(0) = max(20, 30 + 20) = 50 > 30: the bank is needed.
    const r = run({ stretches: [stretch(0, 20, 20), stretch(30, 50, 40)], filmAhead: 30 });
    expect(r).toMatchObject({ ceiling: '240p', needed: true });
  });

  it('marks a stretch that starts and ends inside the minute unsafe when playback runs out in it', () => {
    // [10, 40] need 55 with 30 s ahead: R(10) = 55, R(40) = 0. 240p reaches 30 + 30 = 60 at 10 s (safe, and
    // 30 at 40 s); 480p only 40 at 10 s (short, though it ends the minute at 10 + 20 = 30 above R = 0).
    // b = 480p is behind R_480(10) = 55 (30 + 10 = 40 at 10 s): the bank is needed.
    const r = run({ stretches: [stretch(10, 40, 55, 30)], filmAhead: 30 });
    expect(r).toMatchObject({ ceiling: '240p', needed: true });
  });

  it('holds R flat when the lowest rung cannot gain', () => {
    // w 1, d 1: g(240p) = 1 / 1.5 - 1 = -1/3, g(480p) = -1/2. R(100) = 150 and stays 150 before it. 170 ahead
    // falls to 150 by 60 s at 240p (just safe) and to 140 at 480p (short).
    const link = { w: 1, d: 1, rate: 1000 };
    const r = run({ stretches: [stretch(100, 200, 150)], filmAhead: 170, link });
    expect(r.ceiling).toBe('240p');
    expect(r.curve).toEqual([
      { t: 0, r: 150 },
      { t: 100, r: 150 },
      { t: 200, r: 50 },
      { t: 200, r: 0 },
    ]);
  });

  it("takes g from the link's own rung, not 480p", () => {
    // The link is measured at 500: g is 1 at 240p, 0 at 480p, -0.5 at 720p. R(60) = 200, R(0) = 200 - 60 = 140.
    // 140 ahead: 240p reaches 200, 480p stays 140 (short). 200 ahead: 480p holds 200, 720p falls to 170.
    const link = { w: 0, d: 0.5, rate: 500 };
    const stretches = [stretch(60, 160, 200)];
    expect(run({ stretches, filmAhead: 140, link }).ceiling).toBe('240p');
    expect(run({ stretches, filmAhead: 200, link }).ceiling).toBe('480p');
  });

  describe('the bank', () => {
    // g: 240p 15, 480p 7, 720p 3. R(60) = 600 is above hls.js's 480 s, so the bank is needed within L + H.
    const link = { w: 0, d: 0.125, rate: 1000 };

    it('clamps the ceiling to 480p when the bank is needed and the buffer is 720p film', () => {
      // 700 s ahead: 720p drains to 640 and would be safe, but the bank does not keep it.
      const r = run({ stretches: [stretch(60, 160, 600)], filmAhead: 700, link });
      expect(r).toMatchObject({ ceiling: '480p', needed: true, frontNeed: 600 });
    });

    it('does not need the bank for a stretch beyond L + H', () => {
      // L + H = 110 s; R(110) = max(0, 600 - 90 * 15) = 0.
      const r = run({ stretches: [stretch(200, 300, 600)], filmAhead: 400, link, leadS: 50 });
      expect(r.needed).toBe(false);
    });

    it("needs the bank only when R rises above hls.js's 480 s hold", () => {
      const at = (need) => run({ stretches: [stretch(60, 160, need)], filmAhead: 400, link });
      expect(at(479.9).needed).toBe(false);
      expect(at(480).needed).toBe(false);
      expect(at(480.1).needed).toBe(true);
    });

    it('counts the bank limit exactly while L is at most the minute', () => {
      // 400 ahead, need 600: the bank's 1800 s limit lets 480p reach 600; hls.js's 480 s does not.
      const at = (leadS) =>
        run({ stretches: [stretch(60, 160, 600)], filmAhead: 400, link, leadS }).ceiling;
      expect(at(59.9)).toBe('480p');
      expect(at(60)).toBe('480p');
      expect(at(60.1)).toBe('240p');
    });

    it('counts the bank limit when L is within the minute', () => {
      // 400 ahead: held to hls.js's 480 s nothing reaches 600, with the bank's 1800 s 480p gets 400 + 420.
      const stretches = [stretch(60, 160, 600)];
      expect(run({ stretches, filmAhead: 400, link, leadS: 100 })).toMatchObject({
        ceiling: '240p',
        needed: true,
      });
      expect(run({ stretches, filmAhead: 400, link, leadS: 50 })).toMatchObject({
        ceiling: '480p',
        needed: true,
      });
      expect(run({ stretches, filmAhead: 400, link, bankOn: true }).ceiling).toBe('480p');
    });
  });

  it('answers the lowest rung with the bank needed when none is safe', () => {
    // 0 ahead with R(10) = 300: nothing can reach it in 10 s.
    const r = run({ stretches: [stretch(10, 100, 300)], filmAhead: 0 });
    expect(r).toMatchObject({ ceiling: '240p', needed: true, frontNeed: 300 });
  });

  it('keeps the last answer (null) when the link is unusable', () => {
    expect(run({ stretches: [stretch(10, 100, 300)], filmAhead: 0, link: null })).toBeNull();
  });

  it('sets no cap without stretches', () => {
    const none = { ceiling: null, needed: false, frontNeed: 0, curve: [] };
    expect(run({ stretches: null, filmAhead: 0 })).toEqual(none);
    expect(run({ stretches: [], filmAhead: 0 })).toEqual(none);
  });
});

describe('growth', () => {
  it('is the film gained per second at the rung, less the second played', () => {
    // d 0.5 at 1000 kbit/s: 240p fetches in 0.25 s per film second (g 3), 480p 0.5 (g 1), 720p 1 (g 0).
    expect(RUNGS.map((r) => growth(LINK, r))).toEqual([3, 1, 0]);
    expect(growth({ w: 1, d: 0.5, rate: 1000 }, RUNGS[1])).toBeCloseTo(1 / 1.5 - 1, 12);
  });
});

describe('rungSafe', () => {
  // The same stretch as above, [60, 160] with need 200: 480p needs film ahead 140, 720p 200.
  const safe = (index, filmAhead, o = {}) =>
    rungSafe({
      stretches: [stretch(60, 160, 200)],
      filmAhead,
      link: LINK,
      rungs: RUNGS,
      index,
      bankOn: false,
      leadS: 100,
      ...o,
    });

  it('is safe at the boundary and not just under it', () => {
    expect(safe(1, 140)).toBe(true);
    expect(safe(1, 139.9)).toBe(false);
    expect(safe(2, 200)).toBe(true);
    expect(safe(2, 199.9)).toBe(false);
  });

  it('agrees with the ceiling chooseCurve picks from the same film ahead', () => {
    for (const filmAhead of [100, 139.9, 140, 199.9, 200]) {
      const ceiling = run({ stretches: [stretch(60, 160, 200)], filmAhead }).ceiling;
      const highestSafe = RUNGS.findLastIndex((_, i) => safe(i, filmAhead));
      expect(RUNGS[highestSafe].id).toBe(ceiling);
    }
  });

  it('counts the bank’s deeper limit when it is on, or within H, and only when the rung is banked', () => {
    // 500 s ahead: without the bank 480p stops at its 480 s depth, short of the need 520; with it, 500 + 60 = 560.
    const ahead = { stretches: [stretch(60, 160, 520)], filmAhead: 500 };
    expect(safe(1, 500, { ...ahead, bankOn: false, leadS: 100 })).toBe(false);
    expect(safe(1, 500, { ...ahead, bankOn: true, leadS: 100 })).toBe(true);
    expect(safe(1, 500, { ...ahead, bankOn: false, leadS: H_S })).toBe(true); // on within H counts
    expect(safe(1, 500, { ...ahead, bankOn: false, leadS: H_S + 1 })).toBe(false);
    // 720p is not banked, so the bank changes nothing for it.
    expect(safe(2, 500, { ...ahead, bankOn: true })).toBe(
      safe(2, 500, { ...ahead, bankOn: false }),
    );
  });

  it('gives a rung the bank does not keep its own depth, even while the bank counts', () => {
    // 720p (depth 256, not banked) gains 1 s a second here: 200 s ahead reaches 256, enough for 250; no limit drains.
    const link = { w: 0, d: 0.25, rate: 1000 };
    const ahead = { stretches: [stretch(60, 160, 250)], filmAhead: 200, link };
    expect(safe(2, 200, { ...ahead, bankOn: true })).toBe(true);
    expect(safe(2, 200, { ...ahead, bankOn: false, leadS: 100 })).toBe(true);
    expect(safe(2, 200, { ...ahead, stretches: [stretch(60, 160, 257)], bankOn: true })).toBe(
      false,
    );
  });

  it('has nothing to protect with no stretch ahead, or with no link measure', () => {
    expect(safe(2, 0, { stretches: [] })).toBe(true);
    expect(safe(2, 0, { stretches: null })).toBe(true);
    expect(safe(2, 0, { link: null })).toBe(true);
  });
});

describe('safety on the lowest rung’s curve, the bank on b’s (amendment 2)', () => {
  // Four rungs on a link of 0.5 s per film second at 1000 kbit/s: g is 7 (240p, 250), 3 (360p, 500), 1 (480p,
  // 1000) and 0 (720p, 2000). 240p to 480p are banked (hls.js holds 480 s, the bank 1800 s); 720p is not.
  const RUNGS4 = [
    { id: '240p', rate: 250, depthS: 480, bankS: 1800 },
    { id: '360p', rate: 500, depthS: 480, bankS: 1800 },
    { id: '480p', rate: 1000, depthS: 480, bankS: 1800 },
    { id: '720p', rate: 2000, depthS: 256, bankS: null },
  ];
  const go = (o) => chooseCurve({ link: LINK, rungs: RUNGS4, bankOn: false, leadS: 100, ...o });

  it('exports the growth floor for b', () => {
    expect(G_BANK_MIN).toBe(0.25);
  });

  describe('the 23 Nov shape: a long stretch 380 s away, 480 ahead', () => {
    // [380, 980] need 640. R_240 (g 7): R(380) = 640, R(0) = max(0, 640 - 380 * 7) = 0, so R is 0 over the minute.
    // R_480 (g 1): R(380) = 640, R(310) = 570, R(0) = 260.
    const stretches = [stretch(380, 980, 640)];

    it('keeps 480p, turns the bank on and asks R_480 at the stretch', () => {
      // Bank off, L 250 (window 310). 480p holds its 480 s against R = 0: safe; 720p is skipped while the bank is
      // needed. b = 480p (g 1); R_480(310) = 570 > 480.
      const r = go({ stretches, filmAhead: 480, leadS: 250 });
      expect(r).toMatchObject({ ceiling: '480p', needed: true, frontNeed: 640 });
      // The chart is R_240, which is 0 at 0 (R_480 would be 260) and climbs from 380 - 640 / 7.
      expect(r.curve[0]).toEqual({ t: 0, r: 0 });
      expect(r.curve[1].t).toBeCloseTo(380 - 640 / 7);
    });

    it('stays at 480p all the way to the stretch while the film ahead grows past 480', () => {
      // Bank on, 480p gaining 1 s a second: the stretch is 380, 180 and 30 s away with 480, 680 and 830 ahead.
      // R_480(0) is 260, 460 and 610 there (the film ahead covers it); R = R_240 is 0 at the first two and
      // 640 - 30 * 7 = 430 at the last, under the 830 - 60 held.
      for (const [start, filmAhead] of [
        [380, 480],
        [180, 680],
        [30, 830],
      ]) {
        const r = go({
          stretches: [stretch(start, start + 600, 640)],
          filmAhead,
          bankOn: true,
          leadS: start,
        });
        expect(r).toMatchObject({ ceiling: '480p', needed: true, frontNeed: 640 });
      }
    });
  });

  it('keeps 480p where Amendment 1 lowered it: R_480 above the film ahead, R_lowest not', () => {
    // [100, 740] need 640, bank on, 400 ahead. R_240(0) = 0 and R_240(60) = 640 - 40 * 7 = 360: 480p reaches
    // 400 + 60 = 460, safe. R_480(0) = 540 is above 400 (Amendment 1 chose 360p). b = 480p, behind its own curve
    // and reaching 640 within the window: the bank is needed.
    const r = go({ stretches: [stretch(100, 740, 640)], filmAhead: 400, bankOn: true });
    expect(r).toMatchObject({ ceiling: '480p', needed: true, frontNeed: 640 });
  });

  it('goes 480p, 360p, 240p as the film ahead falls short of R, then the lowest with the bank needed', () => {
    // [100, 740] need 640, bank on: R_240(0) = 0, R_240(60) = 360. Each rung gains g a second from f: 480p needs
    // f + 60 >= 360 (f >= 300), 360p f + 180 >= 360 (f >= 180), 240p f >= 0.
    const at = (filmAhead) => go({ stretches: [stretch(100, 740, 640)], filmAhead, bankOn: true });
    expect(at(300)).toMatchObject({ ceiling: '480p', needed: true });
    expect(at(299.9).ceiling).toBe('360p');
    expect(at(180).ceiling).toBe('360p');
    expect(at(179.9).ceiling).toBe('240p');
    // [10, 650] need 640: R_240(0) = 570 and R(10) = 640, above 100 ahead for every rung: the lowest, needed.
    const none = go({ stretches: [stretch(10, 650, 640)], filmAhead: 100, bankOn: true });
    expect(none).toMatchObject({ ceiling: '240p', needed: true, frontNeed: 640 });
    expect(none.curve.slice(0, 2)).toEqual([
      { t: 0, r: 570 },
      { t: 10, r: 640 },
    ]);
  });

  describe('the front and the chart with two stretches', () => {
    // [100, 150] need 80 and [170, 220] need 200. 480p (g 1): R(170) = 200, R(150) = 180, R(100) = 230.
    // 240p (g 7): R(150) = 60, R(100) = max(80, 110) = 110, R(0) = 0.
    const stretches = [stretch(100, 150, 80), stretch(170, 220, 200)];

    it('takes frontNeed from R_b, b = 480p here (230), not from R (110)', () => {
      // 300 ahead, bank on: R_480 over the window peaks at 230 < 480 and b holds it (R_480(0) = 130 and
      // R_480(60) = 190 under 300 and 360): no bank needed, so 720p holds (300 drains to 240 against R = 0).
      const r = go({ stretches, filmAhead: 300, bankOn: true });
      expect(r).toMatchObject({ ceiling: '720p', needed: false, frontNeed: 230 });
    });

    it('draws R, the lowest rung’s curve, from its own first point, not R_b’s', () => {
      // R_240(0) = max(0, 110 - 100 * 7) = 0; R_480(0) would be 130.
      const r = go({ stretches, filmAhead: 300, bankOn: true });
      expect(r.curve[0]).toEqual({ t: 0, r: 0 });
      expect(r.curve.find((p) => p.t === 100)).toEqual({ t: 100, r: 110 });
    });
  });

  it('takes frontNeed from b with several stretches, larger than R’s', () => {
    // [10, 50] need 300 and [60, 90] need 400, nothing ahead. R_240 (g 7): R(60) = 400, R(50) = 330,
    // R(10) = max(300, 330 + 40) = 370. R_480 (g 1): R(50) = 390, R(10) = max(300, 390 + 40) = 430. No rung is
    // safe, so the lowest is the ceiling and the bank is needed; the front asks b's 430, the chart R's 370.
    const r = go({ stretches: [stretch(10, 50, 300), stretch(60, 90, 400)], filmAhead: 0 });
    expect(r).toMatchObject({ ceiling: '240p', needed: true, frontNeed: 430 });
    expect(r.curve.find((p) => p.t === 10)).toEqual({ t: 10, r: 370 });
  });

  describe('b is the highest banked rung with growth of at least 0.25', () => {
    // w 0.4090909: 480p's denominator is 0.9090909, so g 0.1; 360p's 0.6590909, g 0.517; 240p's 0.5340909, g 0.87.
    const slow = { w: 0.4090909, d: 0.5, rate: 1000 };

    it('skips 480p at g 0.1 and takes 360p', () => {
      // [3000, 3100] need 1000, 600 ahead, L 100 (window 160). R_360(160) = 1000 - 2840 * 0.517 < 0: no bank.
      // With 480p as b (a floor of 0) R_480(160) = 1000 - 2840 * 0.1 = 716 > 480 and the bank is needed.
      const r = go({ stretches: [stretch(3000, 3100, 1000)], filmAhead: 600, link: slow });
      expect(r.needed).toBe(false);
    });

    it('takes 360p when 480p cannot gain (g 0), whatever the need', () => {
      // w 0.5: g is 0.6 (240p), 1/3 (360p), 0 (480p). [3000, 3100] need 1000, 600 ahead: R_480 would be flat at
      // 1000; b = 360p, R_360(160) = 1000 - 2840 / 3 = 53, under 480: not needed.
      const link = { w: 0.5, d: 0.5, rate: 1000 };
      const r = go({ stretches: [stretch(3000, 3100, 1000)], filmAhead: 600, link });
      expect(r.needed).toBe(false);
    });

    it('falls back to the lowest banked rung when none gains that much, using its depth', () => {
      // w 1: g is -0.11 (240p), -1/3 (480p): b is 240p, depth 600. [3000, 3100] need 400, 1000 ahead: R_240 is
      // flat 400, under 600, and 1000 ahead holds it: no bank. 480p (depth 300) as b would need it (400 > 300).
      // 720p drains 1000 to 940 over the minute, above R's flat 400.
      const rungs = [
        { id: '240p', rate: 250, depthS: 600, bankS: 1800 },
        { id: '480p', rate: 1000, depthS: 300, bankS: 1800 },
        { id: '720p', rate: 2000, depthS: 256, bankS: null },
      ];
      const link = { w: 1, d: 0.5, rate: 1000 };
      expect(
        go({ stretches: [stretch(3000, 3100, 400)], filmAhead: 1000, rungs, link }),
      ).toMatchObject({ ceiling: '720p', needed: false });
    });
  });

  describe('the bank is needed when b is behind its own curve', () => {
    // [100, 200] need 450, L 100 (window 160). b = 480p (g 1): R_480(100) = 450, R_480(0) = 350, R_480(60) = 410:
    // under its depth 480 throughout, so only the unsafe clause can say needed.
    const at = (filmAhead) => go({ stretches: [stretch(100, 200, 450)], filmAhead });

    it('is needed just under R_480(0) and not at it', () => {
      expect(at(349.9).needed).toBe(true);
      expect(at(350).needed).toBe(false);
    });

    it('counts only when the next stretch starts within L + H', () => {
      // w 0.3: g(480p) = 0.25 exactly. [2000, 2100] need 600, 60 ahead: R_480(0) = 600 - 2000 * 0.25 = 100 is
      // above 60 (b is behind), and R_480(160) = 140 is under 480; the stretch is 2000 s away, beyond L + H =
      // 160, so the bank is not needed yet. Without the bound it would be on ~33 minutes early.
      const link = { w: 0.3, d: 0.5, rate: 1000 };
      expect(go({ stretches: [stretch(2000, 2100, 600)], filmAhead: 60, link }).needed).toBe(false);
      // With the stretch at 160 s (= L + H) and need 450 it fires: 300 ahead is short of R_480(0) = 450 - 40 =
      // 410, and R_480 peaks at 450, under 480, so only the unsafe clause can say needed. (240p, g 1.35, is safe:
      // R_240(0) = 234, so the lowest-rung fallback does not set needed.) At 160.1 s it does not.
      const near = (start) => go({ stretches: [stretch(start, 260, 450)], filmAhead: 300, link });
      expect(near(160).needed).toBe(true);
      expect(near(160.1).needed).toBe(false);
    });

    it('takes 480p as b at exactly g 0.25', () => {
      // w 0.3: g(480p) = 1 / 0.8 - 1 = 0.25, g(360p) = 1 / 0.55 - 1 = 0.82. [1000, 1100] need 700, 600 ahead,
      // L 100 (window 160): R_480(160) = 700 - 840 * 0.25 = 490 > 480, so the bank is needed. With a strict
      // floor b would be 360p, R_360(160) = 700 - 840 * 0.82 < 0 and the bank would not be.
      const link = { w: 0.3, d: 0.5, rate: 1000 };
      const r = go({ stretches: [stretch(1000, 1100, 700)], filmAhead: 600, link });
      expect(r).toMatchObject({ needed: true, frontNeed: 700 });
    });

    it('tests b with the bank’s limit, not hls.js’s depth, in the unsafe clause', () => {
      // w 0.98611: g(240p) = -0.1 and no banked rung gains 0.25, so b is 240p (depth 480, bank 1800) and R_240
      // is flat at 480 (g 0). [100, 200] need 480, 490 ahead, L 100. R_240 stays at 480, not above the depth.
      // On the bank's limit 490 falls 0.1 a second: 484 at 60 s, safe. On the depth, 490 drains to 480 in 10 s
      // and then falls 0.1 a second: 475 at 60 s, short of 480. The bank is on, so the ceiling is judged on the
      // bank's limit too and 240p is safe: only the clause can say needed.
      const link = { w: 1 / 0.9 - 0.125, d: 0.5, rate: 1000 };
      const r = go({ stretches: [stretch(100, 200, 480)], filmAhead: 490, link, bankOn: true });
      expect(r.needed).toBe(false);
    });

    it('stays needed while g(480p) dips but stays at 0.25 or more (no step down to 360p)', () => {
      // w 0.26923: g(480p) 0.3, g(360p) 0.926. [400, 500] need 600, L 100. R_480(160) = 600 - 240 * 0.3 = 528 > 480.
      // 500 ahead is ahead of R_480(0) = 480; 470 is behind it. Under Amendment 1, with 480p behind, b stepped
      // down to 360p (R_360(160) = 378) and the bank went off. Here b stays 480p and it is needed either way.
      const link = { w: 0.26923, d: 0.5, rate: 1000 };
      for (const filmAhead of [500, 470]) {
        const r = go({ stretches: [stretch(400, 500, 600)], filmAhead, link });
        expect(r.needed).toBe(true);
      }
    });
  });

  it('allows a rung above 480p only while the bank is not needed', () => {
    // [100, 200] need 200 and 480 ahead: R_480 peaks at 200, under 480, and b holds it: not needed; 720p (g 0)
    // drains from 480 to its 256 and holds R = 0. With need 600 and 500 ahead (bank on) the bank is needed.
    expect(go({ stretches: [stretch(100, 200, 200)], filmAhead: 480 })).toMatchObject({
      ceiling: '720p',
      needed: false,
    });
    expect(go({ stretches: [stretch(100, 700, 600)], filmAhead: 500, bankOn: true })).toMatchObject(
      { ceiling: '480p', needed: true },
    );
  });

  it('tests every rung on R, so a rung that cannot gain is safe while the film held covers R', () => {
    // w 0.5: g is 0.6 (240p), 1/3 (360p), 0 (480p), -1/3 (720p). [100, 200] need 200: R = R_240, R(100) = 200,
    // R(60) = 200 - 40 * 0.6 = 176, R(0) = 140. Over the minute 720p ends at f - 20 (f >= 196), 480p at f
    // (f >= 176), 360p at f + 20 (f >= 156), 240p at f + 36 (f >= 140).
    const link = { w: 0.5, d: 0.5, rate: 1000 };
    const at = (filmAhead) => go({ stretches: [stretch(100, 200, 200)], filmAhead, link });
    expect(at(196).ceiling).toBe('720p');
    expect(at(195.9).ceiling).toBe('480p');
    expect(at(176).ceiling).toBe('480p');
    expect(at(175.9).ceiling).toBe('360p');
    expect(at(156).ceiling).toBe('360p');
    expect(at(155.9).ceiling).toBe('240p');
    expect(at(196).curve[0]).toEqual({ t: 0, r: 140 });
  });

  it('applies no margin when the last ceiling is not a known rung', () => {
    // [100, 740] need 640, bank on: 320 ahead meets R(60) = 360 for 480p (320 + 60 = 380) but not R + 30.
    const at = (lastCeiling) =>
      go({ stretches: [stretch(100, 740, 640)], filmAhead: 320, bankOn: true, lastCeiling });
    expect(at('1080p').ceiling).toBe('480p');
    expect(at('360p').ceiling).toBe('360p');
  });

  describe('the margin above the last ceiling, on R', () => {
    // [100, 740] need 640, bank on: R(60) = 360. 480p needs f + 60 >= 360 (f >= 300), with the margin 390 (f >=
    // 330); 360p needs f + 180 >= 360 (f >= 180).
    const at = (filmAhead, lastCeiling) =>
      go({ stretches: [stretch(100, 740, 640)], filmAhead, bankOn: true, lastCeiling });

    it('refuses a rung above the last ceiling that is safe against R but not R + 30', () => {
      expect(at(320, '360p').ceiling).toBe('360p'); // 320 >= 300 but < 330
      expect(at(330, '360p').ceiling).toBe('480p');
      expect(at(329.9, '360p').ceiling).toBe('360p');
    });

    it('keeps the last ceiling on R itself, and applies no margin with none', () => {
      expect(at(320, '480p').ceiling).toBe('480p');
      expect(at(320, null).ceiling).toBe('480p');
      expect(at(320, undefined).ceiling).toBe('480p');
      expect(at(299.9, '480p').ceiling).toBe('360p');
    });
  });

  it('draws R from the lowest rung whatever the ceiling, and takes frontNeed from b', () => {
    // [100, 200] need 200, 480 ahead, not needed: 720p is the ceiling; b = 480p, R_480(100) = 200. The chart is
    // R_240, 0 at the start (R_480(0) would be 100).
    const r = go({ stretches: [stretch(100, 200, 200)], filmAhead: 480 });
    expect(r.ceiling).toBe('720p');
    expect(r.curve[0]).toEqual({ t: 0, r: 0 });
    expect(r.frontNeed).toBe(200);
  });

  it('carries each rung’s own growth back through two stretches', () => {
    // [100, 150] need 80 and [170, 220] need 200. 480p (g 1): R(170) = 200, R(150) = 200 - 20 = 180,
    // R(100) = max(80, 180 + 50) = 230. 240p (g 7): R(150) = 60, R(100) = max(80, 110) = 110.
    const merged = mergeStretches([stretch(100, 150, 80), stretch(170, 220, 200)]);
    expect(requiredCurve(merged, 1).stretches.map((x) => x.rs)).toEqual([230, 200]);
    expect(requiredCurve(merged, 7).stretches.map((x) => x.rs)).toEqual([110, 200]);
  });

  describe('the re-bank test, on R', () => {
    const safe = (index, filmAhead, stretches = [stretch(100, 740, 640)]) =>
      rungSafe({
        stretches,
        filmAhead,
        link: LINK,
        rungs: RUNGS4,
        index,
        bankOn: true,
        leadS: 100,
      });

    it("uses the lowest rung's curve, not the tested rung's", () => {
      // [100, 740] need 640: R_480(0) = 540 would fail 400 ahead; R (0 at the start, 360 at 60) passes.
      expect(safe(2, 400)).toBe(true);
      expect(safe(1, 339.9)).toBe(true);
      expect(safe(2, 300)).toBe(true);
      expect(safe(2, 299.9)).toBe(false); // 299.9 + 60 < R(60) = 360
    });

    it('stays false where even R is not met', () => {
      // [10, 650] need 640: R(0) = 570.
      const near = [stretch(10, 650, 640)];
      expect(safe(0, 570, near)).toBe(true);
      expect(safe(0, 569.9, near)).toBe(false);
    });
  });
});

describe('growth, capped', () => {
  it('is at most a million film seconds gained per second, for a link that fetches instantly', () => {
    expect(growth({ w: 0, d: 0, rate: 1000 }, RUNGS[0])).toBeCloseTo(1e6, 3);
  });
});

describe('a rung above the last ceiling must clear the margin now, not just later', () => {
  // The lowest rung gains 3 s a second (LINK), so R is 0 until the stretch [40, 50] and 20 at its start.
  const at = (filmAhead, lastCeiling, stretches = [stretch(40, 50, 20)]) =>
    run({ stretches, filmAhead, lastCeiling }).ceiling;

  it('refuses a rung that would only catch up with the margin during the minute', () => {
    // 10 s ahead against R + 30 = 30 now: 480p would be at 50 s of film by the stretch (safe without the margin).
    expect(at(10, null)).toBe('480p');
    expect(at(10, '240p')).toBe('240p');
  });

  it('applies the margin to every rung above the lowest when the lowest was the last ceiling', () => {
    // [0, 10] need 20 with 30 ahead: R(0) = 20, so R + 30 = 50 is out of reach now; 720p is safe on R alone.
    const begun = [stretch(0, 10, 20)];
    expect(at(30, null, begun)).toBe('720p');
    expect(at(30, '240p', begun)).toBe('240p');
  });
});

describe('the film ahead over the minute, rung by rung', () => {
  it('grows again after a stretch that has ended, it is not dead for the rest of the minute', () => {
    // [0, 10] need 20, 30 ahead: 720p keeps 20 s once it is over (it only fell while the stretch played).
    const r = run({ stretches: [stretch(0, 10, 20)], filmAhead: 30 });
    expect(r).toMatchObject({ ceiling: '720p', needed: false });
    // A rung that loses film (w 0.5: 720p falls a third of a second per second) is judged on the same minute.
    const slow = { w: 0.5, d: 0.5, rate: 1000 };
    expect(run({ stretches: [stretch(0, 10, 20)], filmAhead: 30, link: slow }).ceiling).toBe(
      '720p',
    );
  });

  it('drains film above the depth only for the length of the gap, then holds it', () => {
    // [0, 20] need 20 and [40, 80] need 340 (R(0) 300, R(20) 280, R(40) 340, R(60) 320). 720p holds 256 s, so
    // film above it drains one second per second: 380 ahead is 360 at 40 s (the stretch's start needs 340) and
    // 340 at 60 s (R is 320).
    const at = (filmAhead) =>
      run({ stretches: [stretch(0, 20, 20), stretch(40, 80, 340)], filmAhead }).ceiling;
    expect(at(380)).toBe('720p');
    expect(at(379.9)).toBe('480p');
  });

  it('drains film above the depth to the depth, no further', () => {
    // [60, 70] need 20 and [90, 130] need 300: R(60) = 250. 300 ahead drains to 256 (not 240) in the minute.
    const stretches = [stretch(60, 70, 20), stretch(90, 130, 300)];
    expect(run({ stretches, filmAhead: 300 }).ceiling).toBe('720p');
  });

  it('judges film ahead against R now, and holds film that is exactly R', () => {
    // [0, 20] need 300: R(0) = 300, falling a second a second inside the stretch (280 at its end).
    const begun = [stretch(0, 20, 300)];
    expect(run({ stretches: begun, filmAhead: 300 })).toMatchObject({
      ceiling: '720p',
      needed: false,
    });
    expect(run({ stretches: begun, filmAhead: 299.9 })).toMatchObject({
      ceiling: '240p',
      needed: true,
    });
  });

  it('does not need the bank for a rung that gains in the gap, whichever rung is chosen', () => {
    // w 0.5: 240p gains a third of a second per second, 480p holds, 720p falls. Two stretches 20 s apart.
    const slow = { w: 0.5, d: 0.5, rate: 1000 };
    const r = run({
      stretches: [stretch(0, 20, 400), stretch(40, 80, 300)],
      filmAhead: 400,
      link: slow,
    });
    expect(r).toMatchObject({ ceiling: '720p', needed: false });
  });
});

describe('the bank is needed for a peak inside the window, not just its ends', () => {
  it('needs the bank when R peaks above the depth at a stretch that is over by the window end', () => {
    // 480p gains 3 s a second at d 0.25. [40, 50] need 600 with L = 100 (window 160): R_480 is 480 now and 0 at
    // 160 s, so only its peak of 600 at the stretch's start asks for more than hls.js's 480 s; b holds it with 500
    // ahead on the bank's 1800 s.
    const link = { w: 0, d: 0.25, rate: 1000 };
    const r = run({ stretches: [stretch(40, 50, 600)], filmAhead: 500, link, bankOn: true });
    expect(r).toMatchObject({ ceiling: '480p', needed: true, frontNeed: 600 });
  });

  it('is needed when there is no banked rung to hold anything', () => {
    // The ladder here has only unbanked rungs: nothing above the lowest may be kept, and the bank is needed.
    const unbanked = [
      { id: '480p', rate: 1000, depthS: 480, bankS: null },
      { id: '720p', rate: 2000, depthS: 256, bankS: null },
    ];
    const r = run({ stretches: [stretch(60, 160, 200)], filmAhead: 700, rungs: unbanked });
    expect(r).toMatchObject({ ceiling: '480p', needed: true });
  });
});

describe('rungSafe with nothing to protect', () => {
  it('is safe with no stretch ahead even when the film ahead would run out on a slow link', () => {
    // w 1, d 1: 480p loses half a second per second, so 10 s ahead would be -20 by the minute's end.
    const slow = { w: 1, d: 1, rate: 1000 };
    const base = { link: slow, rungs: RUNGS, index: 1, filmAhead: 10, bankOn: false, leadS: 100 };
    expect(rungSafe({ ...base, stretches: [] })).toBe(true);
    expect(rungSafe({ ...base, stretches: [stretch(30, 40, 100)] })).toBe(false);
  });
});

describe('two link figures: the short one for the next minute, the long one for R (dip-plan.md, Phase 2a)', () => {
  // A dip in the short figure: 480p gains nothing (d 2 per film second: growth -0.5, and the lowest rung's -0.25,
  // so R gets no refill from it). The long figure is healthy: the lowest rung gains 3 s a second.
  const DIP = { w: 0, d: 2, rate: 1000 };
  const HEALTHY = { w: 0, d: 0.5, rate: 1000 };
  // Two stretches, 120 s and 260 s away, each needing 400 s of film.
  const stretches = [stretch(120, 220, 400), stretch(260, 360, 400)];
  const both = (link, longLink, o = {}) =>
    run({ stretches, filmAhead: 450, link, longLink, leadS: 120, ...o });

  it('answers as before when the two figures are equal, or the long one is absent', () => {
    for (const link of [LINK, DIP, HEALTHY]) {
      const alone = both(link, undefined);
      expect(both(link, link)).toEqual(alone);
      expect(both(link, null)).toEqual(alone);
    }
  });

  it('keeps R near its normal value through a dip in the short figure when the long one is healthy', () => {
    const normal = both(HEALTHY, HEALTHY);
    const dip = both(DIP, HEALTHY);
    // R at the first stretch is its own need, 400: the refill between the stretches comes from the long figure.
    expect(dip.curve).toEqual(normal.curve);
    const alone = both(DIP, DIP); // today: no refill, so R stacks the needs
    expect(alone.curve[0].r).toBeGreaterThan(dip.curve[0].r);
  });

  it('keeps the rungs through a short dip with 450 s ahead, where the short figure alone falls to 240p', () => {
    expect(both(DIP, HEALTHY)).toMatchObject({ ceiling: '720p', needed: false });
    expect(both(DIP, DIP)).toMatchObject({ ceiling: '240p', needed: true });
  });

  it('behaves as today when both figures are poor', () => {
    expect(both(DIP, DIP)).toEqual(both(DIP, undefined));
  });

  it('projects the next minute on the short figure: a stretch 30 s away still needs a link that gains now', () => {
    const near = [stretch(30, 130, 300)];
    const go = (link, longLink) =>
      run({ stretches: near, filmAhead: 280, link, longLink, leadS: 0, bankOn: true });
    expect(go(HEALTHY, HEALTHY)).toMatchObject({ ceiling: '480p', needed: false });
    expect(go(DIP, HEALTHY)).toMatchObject({ ceiling: '240p', needed: true });
    expect(go(DIP, DIP)).toMatchObject({ ceiling: '240p', needed: true });
  });

  it('gives rungSafe the same two figures', () => {
    const base = { stretches, filmAhead: 450, rungs: RUNGS, index: 1, bankOn: false, leadS: 120 };
    expect(rungSafe({ ...base, link: DIP, longLink: HEALTHY })).toBe(true);
    expect(rungSafe({ ...base, link: DIP, longLink: DIP })).toBe(false);
    expect(rungSafe({ ...base, link: DIP })).toBe(false);
  });
});

describe('limitFall (dip-plan.md, the amendment to 2b)', () => {
  const LADDER = ['240p', '360p', '480p', '720p'].map((id) => ({ id }));
  const fall = (over) =>
    limitFall({
      previous: '720p',
      next: '240p',
      rungs: LADDER,
      lastFallAt: null,
      nowMs: 1_000_000,
      filmAhead: 400,
      requiredS: 100,
      stretchInS: 600,
      ...over,
    });

  it('exports the numbers', () => {
    expect([FALL_DWELL_S, FALL_ESCAPE_S]).toEqual([60, 180]);
  });

  it('lowers a fall of three rungs by one and notes the time', () => {
    expect(fall()).toEqual({ ceiling: '480p', fellAt: 1_000_000 });
  });

  it('holds a second fall within 59 s and goes one more rung at 60 s', () => {
    const last = 1_000_000;
    expect(fall({ previous: '480p', lastFallAt: last, nowMs: last + 59_999 })).toEqual({
      ceiling: '480p',
      fellAt: last,
    });
    expect(fall({ previous: '480p', lastFallAt: last, nowMs: last + 60_000 })).toEqual({
      ceiling: '360p',
      fellAt: last + 60_000,
    });
  });

  it('goes straight to the curve ceiling with under 180 s ahead, and not at 180 s', () => {
    expect(fall({ filmAhead: 179.9 })).toEqual({ ceiling: '240p', fellAt: 1_000_000 });
    expect(fall({ filmAhead: 180 }).ceiling).toBe('480p');
    expect(fall({ filmAhead: 100, lastFallAt: 999_990, nowMs: 1_000_000 }).ceiling).toBe('240p');
  });

  it('goes straight to the curve ceiling when the film ahead is under R now, and not at R', () => {
    expect(fall({ filmAhead: 400, requiredS: 400.1 }).ceiling).toBe('240p');
    expect(fall({ filmAhead: 400, requiredS: 400 }).ceiling).toBe('480p');
  });

  it('goes straight to the curve ceiling when the first stretch starts within 120 s, and not at 120.1', () => {
    expect(fall({ stretchInS: 120 }).ceiling).toBe('240p');
    expect(fall({ stretchInS: 0 }).ceiling).toBe('240p');
    expect(fall({ stretchInS: 120.1 }).ceiling).toBe('480p');
    expect(fall({ stretchInS: null }).ceiling).toBe('480p');
  });

  it('lets a one-rung fall through to the curve ceiling it lands on', () => {
    expect(fall({ previous: '360p', next: '240p' }).ceiling).toBe('240p');
  });

  it('passes the same ceiling unchanged, keeping the last fall time', () => {
    expect(fall({ previous: '480p', next: '480p', lastFallAt: 5 })).toEqual({
      ceiling: '480p',
      fellAt: 5,
    });
  });

  it('passes a rise and resets the dwell, so the first fall after it goes one rung at once', () => {
    const rise = fall({ previous: '240p', next: '720p', lastFallAt: 999_000 });
    expect(rise).toEqual({ ceiling: '720p', fellAt: null });
    expect(
      fall({ previous: '720p', next: '240p', lastFallAt: rise.fellAt, nowMs: 1_000_010 }).ceiling,
    ).toBe('480p');
  });

  it('reads a null ceiling as the top: a fall from it goes one rung, a rise to it passes', () => {
    expect(fall({ previous: null })).toEqual({ ceiling: '480p', fellAt: 1_000_000 });
    expect(fall({ previous: '240p', next: null })).toEqual({ ceiling: null, fellAt: null });
    expect(fall({ previous: null, next: null }).ceiling).toBeNull();
    expect(fall({ previous: '720p', next: null }).ceiling).toBeNull();
  });

  it('applies no limit when no cap is held (undefined), which is not the same as null', () => {
    expect(fall({ previous: undefined })).toEqual({ ceiling: '240p', fellAt: null });
    expect(fall({ previous: null }).ceiling).toBe('480p');
  });

  it('passes an id the ladder does not have', () => {
    expect(fall({ previous: '999p', lastFallAt: 5 })).toEqual({ ceiling: '240p', fellAt: 5 });
    expect(fall({ next: '999p', lastFallAt: 5 })).toEqual({ ceiling: '999p', fellAt: 5 });
  });
});

describe('trustBegun (trust-the-link-plan.md, decision 2)', () => {
  // 240p, 480p banked (g 3 and 1 on LINK), 720p not (g 0).
  const begun = stretch(0, 100, 200); // inside it for 0 s: its need is 200, R falls from 200 over the minute
  const later = stretch(90, 200, 200); // not yet begun, and it overlaps the begun one's end

  it('leaves a begun member out of the ceiling’s safety test: 100 ahead is unsafe on the full list, 480p on the rest', () => {
    // Full list: dead for the whole minute, 100 - 60 = 40 against R(60) = 140: no rung is safe, so 240p and the bank.
    const base = { stretches: [begun], filmAhead: 100 };
    expect(run(base)).toMatchObject({ ceiling: '240p', needed: true, frontNeed: 200 });
    expect(run({ ...base, trustBegun: false })).toMatchObject({ ceiling: '240p', needed: true });
    // Trusted: nothing is left to test against, so the highest banked rung, 480p (never 720p).
    expect(run({ ...base, trustBegun: true })).toMatchObject({
      ceiling: '480p',
      needed: true,
      frontNeed: 200,
    });
  });

  it('keeps a not-begun member that is merged with a begun one: it still counts', () => {
    // [90, 200] alone has R(60) = 200 - 30 * 3 = 110 on the lowest rung; 480p reaches 40 + 60 = 100 by then: unsafe.
    // 240p reaches 220: safe. So the ceiling is 240p although the begun member is left out.
    expect(run({ stretches: [begun, later], filmAhead: 40, trustBegun: true }).ceiling).toBe(
      '240p',
    );
    // With 50 ahead 480p reaches 110 and is safe.
    expect(run({ stretches: [begun, later], filmAhead: 50, trustBegun: true }).ceiling).toBe(
      '480p',
    );
  });

  it('clamps the ceiling to the banked rungs while trusted, where the full list would allow 720p', () => {
    // The begun member needs 100 (a short one); 720p (g 0) holds 500 ahead against it, and the bank is not needed.
    const short = { stretches: [stretch(0, 50, 100)], filmAhead: 500 };
    expect(run(short).ceiling).toBe('720p');
    expect(run({ ...short, trustBegun: true }).ceiling).toBe('480p');
  });

  it('leaves needed, frontNeed and the curve as they are, so the bank does not cycle when trust flaps', () => {
    for (const filmAhead of [20, 100, 400]) {
      const input = { stretches: [begun, later], filmAhead, bankOn: true };
      const plain = run(input);
      const trusted = run({ ...input, trustBegun: true });
      expect(trusted.needed).toBe(plain.needed);
      expect(trusted.frontNeed).toBe(plain.frontNeed);
      expect(trusted.curve).toEqual(plain.curve);
    }
  });

  it('is false unless asked', () => {
    expect(run({ stretches: [begun], filmAhead: 100 })).toEqual(
      run({ stretches: [begun], filmAhead: 100, trustBegun: false }),
    );
  });

  describe('the 26 Nov start (two begun members, 66 s ahead)', () => {
    // Rates are made up to reproduce main's 352p (the real ladder's differ): 352p 450, 360p 500, 480p 1000, 720p 2000 and
    // the original 4000 kbit/s. The needs and durations of the three later stretches (270, 451 and 750 s ahead) are made
    // up too. A short link of w 0.057 and d 0.3 at 1000 kbit/s gives 480p a growth of 1 / 0.357 - 1 = 1.8.
    const LADDER = [
      { id: '352p', rate: 450, depthS: 480, bankS: 1800 },
      { id: '360p', rate: 500, depthS: 480, bankS: 1800 },
      { id: '480p', rate: 1000, depthS: 480, bankS: 1800 },
      { id: '720p', rate: 2000, depthS: 256, bankS: null },
      { id: 'original', rate: 4000, depthS: 120, bankS: null },
    ];
    const SHORT_LINK = { w: 0.057, d: 0.3, rate: 1000 };
    const stretches = [
      stretch(0, 181.24, 397.5, 210),
      stretch(0, 161.78, 397.5, 180),
      stretch(270, 330, 200, 60),
      stretch(451, 511, 200, 60),
      stretch(750, 810, 200, 60),
    ];
    const start = (trustBegun) =>
      chooseCurve({
        stretches,
        filmAhead: 66,
        link: SHORT_LINK,
        rungs: LADDER,
        bankOn: false,
        leadS: 0,
        trustBegun,
      });

    it('has a 480p growth of about 1.8 on that link', () => {
      expect(growth(SHORT_LINK, LADDER[2])).toBeCloseTo(1.801, 3);
    });

    it('caps at 352p on main (not trusted)', () => {
      expect(start(false)).toMatchObject({ ceiling: '352p', needed: true, frontNeed: 379.28 });
    });

    it('gives 480p when trusted, the need and the bank as before', () => {
      expect(start(true)).toMatchObject({ ceiling: '480p', needed: true, frontNeed: 379.28 });
    });
  });
});
