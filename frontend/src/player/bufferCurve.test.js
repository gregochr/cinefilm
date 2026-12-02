import { describe, expect, it } from 'vitest';
import {
  chooseCurve,
  growth,
  H_S,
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
      // The chosen rung is 480p (g 1), so the curve is its own: R(0) = 200 - 60 * 1 = 140, not 240p's 20.
      expect(at(140).curve).toEqual([
        { t: 0, r: 140 },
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
    expect(r.frontNeed).toBe(190);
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
    // 480p (g 1) and 240p (g 3) have R = max(0, 200 - 3540 * g) = 0 over the minute, so with 100 ahead 480p
    // holds and nothing is needed. 720p (g 0) has its own curve, flat at 200 until the stretch, so 100 ahead is
    // short for it (amendment 1): it is safe only while the film held covers the need.
    const r = run({ stretches: [stretch(3600, 3700, 200)], filmAhead: 100 });
    expect(r).toMatchObject({ ceiling: '480p', needed: false });
    expect(run({ stretches: [stretch(3600, 3700, 200)], filmAhead: 200 }).ceiling).toBe('720p');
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
    const r = run({ stretches: [stretch(0, 20, 20), stretch(30, 50, 40)], filmAhead: 30 });
    expect(r).toMatchObject({ ceiling: '240p', needed: false });
  });

  it('marks a stretch that starts and ends inside the minute unsafe when playback runs out in it', () => {
    // [10, 40] need 55 with 30 s ahead: R(10) = 55, R(40) = 0. 240p reaches 30 + 30 = 60 at 10 s (safe, and
    // 30 at 40 s); 480p only 40 at 10 s (short, though it ends the minute at 10 + 20 = 30 above R = 0).
    const r = run({ stretches: [stretch(10, 40, 55, 30)], filmAhead: 30 });
    expect(r).toMatchObject({ ceiling: '240p', needed: false });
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

describe('one curve per rung (amendment 1)', () => {
  // Four rungs on a link of 0.5 s per film second at 1000 kbit/s: g is 7 (240p, 250), 3 (360p, 500), 1 (480p,
  // 1000) and 0 (720p, 2000). 240p to 480p are banked (hls.js holds 480 s, the bank 1800 s); 720p is not.
  const RUNGS4 = [
    { id: '240p', rate: 250, depthS: 480, bankS: 1800 },
    { id: '360p', rate: 500, depthS: 480, bankS: 1800 },
    { id: '480p', rate: 1000, depthS: 480, bankS: 1800 },
    { id: '720p', rate: 2000, depthS: 256, bankS: null },
  ];
  const go = (o) => chooseCurve({ link: LINK, rungs: RUNGS4, bankOn: false, leadS: 100, ...o });

  it('keeps 480p and turns the bank on early for a long stretch 380 s away (the 23 Nov shape)', () => {
    // [380, 980] need 640, 480 ahead, bank off, L 250 so the window is 310 s. R_480 (g 1): R(380) = 640,
    // R(310) = 640 - 70 = 570 above 480, so the bank is needed. R_240 (g 7) is 640 - 70 * 7 = 150 at 310:
    // judged on 240p's curve alone (the shared R) the bank is not needed and 720p is allowed. 480p holds its
    // 480 s over the minute against R_480(60) = 640 - 320 = 320; 720p is skipped while needed.
    const r = go({ stretches: [stretch(380, 980, 640)], filmAhead: 480, leadS: 250 });
    expect(r).toMatchObject({ ceiling: '480p', needed: true, frontNeed: 640 });
    expect(r.curve[0]).toEqual({ t: 0, r: 260 }); // R_480(0) = 640 - 380; R_240(0) would be 0
  });

  it('goes 480p, 360p, 240p, then the lowest with the bank needed as the film ahead falls short', () => {
    // [100, 740] need 640, bank on (limit 1800). R_480(0) = 540, R_360(0) = 640 - 300 = 340, R_240(0) = 0;
    // each rung gains g a second from f, so it needs f >= its R(0): 540, 340 and 0.
    const at = (filmAhead) => go({ stretches: [stretch(100, 740, 640)], filmAhead, bankOn: true });
    expect(at(540)).toMatchObject({ ceiling: '480p', needed: true });
    expect(at(539.9).ceiling).toBe('360p');
    expect(at(340).ceiling).toBe('360p');
    expect(at(339.9).ceiling).toBe('240p');
    // [10, 650] need 640: R_240(0) = 640 - 70 = 570, above 100 ahead for every rung: the lowest rung, needed,
    // with its own curve: R_240(0) = 570 and R(10) = 640.
    const none = go({ stretches: [stretch(10, 650, 640)], filmAhead: 100, bankOn: true });
    expect(none).toMatchObject({ ceiling: '240p', needed: true, frontNeed: 640 });
    expect(none.curve.slice(0, 2)).toEqual([
      { t: 0, r: 570 },
      { t: 10, r: 640 },
    ]);
  });

  it("draws the chosen rung's curve", () => {
    // 360p is chosen at 400 ahead (the case above): R_360(0) = 340, not 480p's 540 or 240p's 0.
    const r = go({ stretches: [stretch(100, 740, 640)], filmAhead: 400, bankOn: true });
    expect(r.ceiling).toBe('360p');
    expect(r.curve[0]).toEqual({ t: 0, r: 340 });
  });

  it('judges the bank on the highest banked rung, so 480p turns safe once the bank counts', () => {
    // [150, 790] need 640, 500 ahead, L 100 (the bank does not count yet). R_480(t) = 490 + t is above 480 from t = 0,
    // so the bank is needed; 480p drains to its 480 s and stays there: unsafe. 360p (R = 190 + 3t, at most
    // 370 by 60 s) holds 480: the ceiling is 360p with the bank needed. With the bank on, 480p reaches 500 + t.
    const stretches = [stretch(150, 790, 640)];
    expect(go({ stretches, filmAhead: 500 })).toMatchObject({ ceiling: '360p', needed: true });
    expect(go({ stretches, filmAhead: 500, bankOn: true })).toMatchObject({
      ceiling: '480p',
      needed: true,
    });
  });

  it('allows a rung above 480p only while the bank is not needed', () => {
    // [100, 200] need 200 and 480 ahead: R_480 peaks at 200, under 480, so not needed; 720p (g 0, flat 200)
    // drains from 480 to its 256 and holds the need. With need 600 and 500 ahead (bank on, R_480(0) = 500) it is skipped.
    expect(go({ stretches: [stretch(100, 200, 200)], filmAhead: 480 })).toMatchObject({
      ceiling: '720p',
      needed: false,
    });
    expect(go({ stretches: [stretch(100, 700, 600)], filmAhead: 500, bankOn: true })).toMatchObject(
      { ceiling: '480p', needed: true },
    );
  });

  it('holds a rung that cannot gain flat at R(start): safe only while the film held covers it', () => {
    // w 0.5: g(480p) = 1 / 1 - 1 = 0 and g(720p) = 1 / 1.5 - 1 = -1/3. [100, 200] need 200: R_c is 200 flat before
    // the stretch. 720p falls by 20 over the minute, so it needs 220 ahead; 480p stays at f, so 200 is enough.
    const link = { w: 0.5, d: 0.5, rate: 1000 };
    const at = (filmAhead) => go({ stretches: [stretch(100, 200, 200)], filmAhead, link });
    expect(at(220).ceiling).toBe('720p');
    expect(at(219.9).ceiling).toBe('480p');
    expect(at(200).ceiling).toBe('480p');
    expect(at(199.9).ceiling).toBe('360p');
    expect(at(220).curve[0]).toEqual({ t: 0, r: 200 });
  });

  it('takes b from 360p when 480p, flat at the need, is unsafe at 600 ahead', () => {
    // w 0.5: g is 0.6 for 240p (1 / (0.5 + 0.125) - 1), 1/3 for 360p, 0 for 480p and negative for 720p. [3000, 3100]
    // need 1000, 600 ahead, L 100 (window 160). R_480 is flat 1000 (g 0) all the way back to now, so judged on it
    // the bank would be needed; b is the highest banked rung that gains and is safe with the bank's limit, 360p
    // (R_360(160) = 1000 - 2840 / 3 = 53, under its 480 s), so it is not.
    const link = { w: 0.5, d: 0.5, rate: 1000 };
    const r = go({ stretches: [stretch(3000, 3100, 1000)], filmAhead: 600, link });
    expect(r.needed).toBe(false);
  });

  it('needs the lowest banked rung when no gaining rung is safe', () => {
    // [100, 740] need 640, 100 ahead, bank on: no banked rung is safe, so b is 240p (R_240(160) = 640).
    expect(go({ stretches: [stretch(100, 740, 640)], filmAhead: 100, bankOn: true }).needed).toBe(
      true,
    );
  });

  it('skips a banked rung that cannot gain when choosing b (the growth filter)', () => {
    // w 0.5: g is 0.6 (240p), 1/3 (360p), 0 (480p), -1/3 (720p). [3000, 3100] need 500, 600 ahead, L 100.
    // b is 360p (safe: R_360 = 0 over the minute); R_360 over the window is 0, under 480: no bank. Without the
    // filter b is 480p, flat at 500 back to now, above 480: the bank would be needed and 720p skipped.
    // 720p holds: 600 drains to 540 by 60 s, above its flat 500.
    const link = { w: 0.5, d: 0.5, rate: 1000 };
    expect(go({ stretches: [stretch(3000, 3100, 500)], filmAhead: 600, link })).toMatchObject({
      ceiling: '720p',
      needed: false,
    });
  });

  it("tests b with the bank's limit, not hls.js's depth", () => {
    // [190, 290] need 640, 500 ahead, L 70 (the bank does not count). 480p (g 1): R(t) = 450 + t. With the bank's
    // 1800 limit it holds 500 + t: safe, so b is 480p and R_480(130) = 580 is above 480: the bank is needed.
    // With the depth 480 it drains to 480 and falls short of R(60) = 510, so b would be 360p (R_360(130) = 460):
    // not needed. The ceiling is 360p: 480p is unsafe on hls.js's depth, 360p holds R_360(60) = 250.
    expect(go({ stretches: [stretch(190, 290, 640)], filmAhead: 500, leadS: 70 })).toMatchObject({
      ceiling: '360p',
      needed: true,
    });
  });

  it('falls back to the lowest banked rung for b when no banked rung gains, using its depth', () => {
    // w 1: g is -0.11 (240p), -1/3 (480p), -0.5 (720p): no banked rung gains, so b is the lowest banked, 240p, with
    // depth 600. [3000, 3100] need 400, 1000 ahead, L 100: R_240 is flat 400, under 600, so no bank. The highest
    // banked rung (480p, depth 300) as b would need the bank (400 > 300) and skip 720p. 720p drains 1000 to 940
    // over the minute, above its flat 400.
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

  it('applies no margin when the last ceiling is not a known rung', () => {
    // 550 ahead meets R_480(0) = 540 but not 570.
    const at = (lastCeiling) =>
      go({ stretches: [stretch(100, 740, 640)], filmAhead: 550, bankOn: true, lastCeiling });
    expect(at('1080p').ceiling).toBe('480p');
  });

  describe('the margin above the last ceiling', () => {
    // [100, 740] need 640, bank on: 480p needs 540 ahead, 480p with the margin 570; 360p needs 340.
    const at = (filmAhead, lastCeiling) =>
      go({ stretches: [stretch(100, 740, 640)], filmAhead, bankOn: true, lastCeiling });

    it('refuses a rung above the last ceiling that is safe against R but not R + 30', () => {
      expect(at(550, '360p').ceiling).toBe('360p'); // 550 >= 540 but < 570
      expect(at(570, '360p').ceiling).toBe('480p');
      expect(at(569.9, '360p').ceiling).toBe('360p');
    });

    it('keeps the last ceiling on R itself, and applies no margin with none', () => {
      expect(at(550, '480p').ceiling).toBe('480p');
      expect(at(550, null).ceiling).toBe('480p');
      expect(at(550, undefined).ceiling).toBe('480p');
      expect(at(539.9, '480p').ceiling).toBe('360p');
    });
  });

  it('takes frontNeed and the curve from the highest banked rung at or below the ceiling', () => {
    // [100, 200] need 200, 480 ahead, not needed: 720p is the ceiling, the front fetches 480p: R_480(100) = 200,
    // R_480(0) = 100 (R_720 is flat at 200 from 0).
    const r = go({ stretches: [stretch(100, 200, 200)], filmAhead: 480 });
    expect(r.ceiling).toBe('720p');
    expect(r.curve[0]).toEqual({ t: 0, r: 100 });
    expect(r.frontNeed).toBe(200);
  });

  it('carries each rung’s own growth back through two stretches', () => {
    // [100, 150] need 80 and [170, 220] need 200. 480p (g 1): R(170) = 200, R(150) = 200 - 20 = 180,
    // R(100) = max(80, 180 + 50) = 230. 240p (g 7): R(150) = 60, R(100) = max(80, 110) = 110.
    const merged = mergeStretches([stretch(100, 150, 80), stretch(170, 220, 200)]);
    expect(requiredCurve(merged, 1).stretches.map((x) => x.rs)).toEqual([230, 200]);
    expect(requiredCurve(merged, 7).stretches.map((x) => x.rs)).toEqual([110, 200]);
  });

  describe('the re-bank test', () => {
    // [100, 740] need 640, bank on: 480p needs 540 ahead, 360p 340, 240p none (R_240(0) = 0).
    const safe = (index, filmAhead) =>
      rungSafe({
        stretches: [stretch(100, 740, 640)],
        filmAhead,
        link: LINK,
        rungs: RUNGS4,
        index,
        bankOn: true,
        leadS: 100,
      });

    it("uses the tested rung's own curve, not the lowest rung's", () => {
      // 400 ahead passes R_240 (0 at the start) but fails R_480 (540): the lowest rung's curve would say yes.
      expect(safe(0, 400)).toBe(true);
      expect(safe(1, 400)).toBe(true);
      expect(safe(2, 400)).toBe(false);
      expect(safe(1, 339.9)).toBe(false);
      expect(safe(2, 540)).toBe(true);
    });
  });
});
