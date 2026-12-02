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
    // R(60) = max(0, 200 - 3540 * 3) = 0, so the top rung is safe at any film ahead and nothing is needed.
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
