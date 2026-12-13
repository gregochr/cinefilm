import { describe, expect, it, vi } from 'vitest';
import { rungSafe } from './bufferCurve.js';
import {
  REBANK_COOLDOWN_MS,
  REBANK_DONE_AT_S,
  REBANK_HEADROOM,
  REBANK_HEADROOM_LONG,
  REBANK_LONG_GROWTH,
  REBANK_KEEP_S,
  REBANK_MIN_AHEAD_S,
  REBANK_MIN_RATES,
  REBANK_QUIET_MS,
  REBANK_UNDO_BELOW_S,
  rebankDecision,
} from './rebank.js';

// 240p, 360p, 480p, 720p: the 480p level is index 2, the highest a re-bank may reach.
const levels = [
  { height: 240, bitrate: 364_000 },
  { height: 360, bitrate: 816_000 },
  { height: 480, bitrate: 1_328_000 },
  { height: 720, bitrate: 3_128_000 },
];
const NEED_360 = 2448; // 3 x the 360p level's peak, kbit/s

// Ten-second fragments from `offset` to 490 s, all at `level`.
const frags = (level, offset = 0) =>
  Array.from({ length: 49 }, (_, i) => ({
    start: offset + i * 10,
    end: offset + i * 10 + 10,
    level,
  }));

// Fragments at `level` with the ones `isLow` picks at `low`. A grid at `offset` puts a start 0.1 s short of a boundary.
const patched = (level, isLow, low = 0, offset = 0) =>
  frags(level, offset).map((f) => (isLow(f.start) ? { ...f, level: low } : f));
const NEED_480 = 3984; // 3 x the 480p level's peak, kbit/s

const base = {
  levels,
  applied: 2,
  fetched: 1, // T: the level hls.js is fetching, the one every re-bank here goes to unless a test says otherwise
  banked: frags(0),
  playhead: 0,
  aheadS: 480,
  headroom: [NEED_360, NEED_360, NEED_360],
  inFlight: false,
  troubled: false,
  now: 1_000_000,
};
const decide = (over = {}) => rebankDecision({ ...base, ...over });

describe('rebankDecision', () => {
  it('names the constants the plan fixes', () => {
    expect(REBANK_MIN_AHEAD_S).toBe(470);
    expect(REBANK_KEEP_S).toBe(300);
    expect(REBANK_UNDO_BELOW_S).toBe(270);
    expect(REBANK_DONE_AT_S).toBe(460);
    expect(REBANK_QUIET_MS).toBe(120_000);
    expect(REBANK_COOLDOWN_MS).toBe(600_000);
    expect(REBANK_HEADROOM).toBe(3);
    expect(REBANK_MIN_RATES).toBe(3);
  });

  it('goes to the level hls.js fetches, from the first fragment 300 s ahead', () => {
    expect(decide()).toEqual({ level: 1, from: 300 });
  });

  it.each([
    [469.9, null],
    [470, { level: 1, from: 300 }],
  ])('needs a bank of 470 s: %f s ahead', (aheadS, expected) => {
    expect(decide({ aheadS })).toEqual(expected);
  });

  describe('the patch: the first fragment below T at or after playhead + 300 s', () => {
    it.each([
      ['a fragment starting 0.1 s inside 300 s does not', 299.9, null],
      ['a fragment starting exactly at 300 s does', 300, { level: 1, from: 300 }],
    ])('%s', (_name, start, expected) => {
      const banked = patched(1, (s) => s === start, 0, start === 300 ? 0 : 9.9);
      expect(decide({ banked })).toEqual(expected);
    });

    it('starts a patch that straddles 300 s at its first fragment past 300 s', () => {
      // Starts 9.9 ... 299.9, 309.9: the low fragments at 289.9 and 299.9 are in the kept film.
      const banked = patched(1, (s) => s >= 289.9 && s <= 319.9, 0, 9.9);
      expect(decide({ banked })).toEqual({ level: 1, from: 309.9 });
    });

    it('takes the start from the playhead plus 300 s, not from 300 s', () => {
      const banked = patched(1, (s) => s >= 300 && s < 320);
      expect(decide({ banked, playhead: 5.5 })).toEqual({ level: 1, from: 310 });
    });

    it('does nothing when no fragment begins 300 s ahead', () => {
      expect(decide({ banked: frags(0).slice(0, 30) })).toBeNull();
    });

    it('does nothing for a bank wholly at T', () => {
      expect(decide({ banked: frags(1) })).toBeNull();
    });

    it('does nothing when the only fragments below T are in the kept film', () => {
      expect(decide({ banked: patched(1, (s) => s < 300) })).toBeNull();
    });

    it('leaves film at T or above between the kept film and the patch, and is not blocked by it', () => {
      const banked = patched(1, (s) => s >= 300 && s < 340, 2).map((f) =>
        f.start >= 340 && f.start < 360 ? { ...f, level: 0 } : f,
      );
      expect(decide({ banked })).toEqual({ level: 1, from: 340 });
    });

    it('is the earliest low fragment when the fragments are out of start order', () => {
      const banked = patched(1, (s) => s >= 380 && s < 400).reverse();
      expect(decide({ banked })).toEqual({ level: 1, from: 380 });
    });

    it('is the first fragment below T wherever the lowest rung sits in a mixed patch', () => {
      const high = { fetched: 2, headroom: [NEED_480, NEED_480, NEED_480] };
      const lowAfter = frags(2).map((f) =>
        f.start === 360 ? { ...f, level: 1 } : f.start === 370 ? { ...f, level: 0 } : f,
      );
      expect(decide({ banked: lowAfter, ...high })).toEqual({ level: 2, from: 360 });
      const lowBefore = frags(2).map((f) =>
        f.start === 360 ? { ...f, level: 0 } : f.start === 370 ? { ...f, level: 1 } : f,
      );
      expect(decide({ banked: lowBefore, ...high })).toEqual({ level: 2, from: 360 });
    });

    it('says no when a fragment after the start is above T', () => {
      const banked = patched(1, (s) => s >= 300 && s < 320).map((f) =>
        f.start === 450 ? { ...f, level: 2 } : f,
      );
      expect(decide({ banked })).toBeNull();
    });

    it('does not mind film above T in the kept film in front of the patch', () => {
      const banked = patched(1, (s) => s >= 300 && s < 320).map((f) =>
        f.start < 300 ? { ...f, level: 2 } : f,
      );
      expect(decide({ banked })).toEqual({ level: 1, from: 300 });
    });
  });

  describe('straight to T', () => {
    const high = { applied: 2, headroom: [NEED_480, NEED_480, NEED_480] };
    // A 240p patch from 300 s, 480p after it to the end.
    const behind = patched(2, (s) => s >= 300 && s < 340);

    it('goes to 480p, not one rung up, when hls.js is back on 480p', () => {
      expect(decide({ banked: behind, fetched: 2, ...high })).toEqual({ level: 2, from: 300 });
    });

    it('says no when hls.js is on 360p: the 480p after the patch is above T', () => {
      expect(decide({ banked: behind, fetched: 1, ...high })).toBeNull();
    });
  });

  describe('where the cut falls', () => {
    it.each([
      [459.9, { level: 1, from: 459.9 }],
      [460, null],
    ])('is under 460 s ahead of the playhead: the patch starts %f s ahead', (start, expected) => {
      const banked = patched(1, (s) => s === start, 0, start === 460 ? 0 : 9.9);
      expect(decide({ banked })).toEqual(expected);
    });

    it('counts from the playhead', () => {
      const banked = patched(1, (s) => s === 480);
      expect(decide({ banked, playhead: 20 })).toBeNull(); // 460 s exactly
      expect(decide({ banked, playhead: 20.5 })).toEqual({ level: 1, from: 480 }); // 459.5 s
    });
  });

  it('says no while a fragment is in flight', () => {
    expect(decide({ inFlight: true })).toBeNull();
  });

  it('says no after fragment trouble until a fragment has loaded', () => {
    expect(decide({ troubled: true })).toBeNull();
  });

  describe('never above 480p', () => {
    it('says no when T is above the 480p level', () => {
      const banked = frags(2);
      // hls.js is on rung 3 and the cap allows it, so only the 480p limit can refuse.
      const high = { applied: 3, fetched: 3, headroom: [20_000, 20_000, 20_000] };
      expect(decide({ banked, ...high })).toBeNull();
    });

    it('allows T at the 480p level', () => {
      const high = { applied: 2, fetched: 2, headroom: [NEED_480, NEED_480, NEED_480] };
      expect(decide({ banked: frags(1), ...high })).toEqual({ level: 2, from: 300 });
    });

    it('stops at the 360p level of a ladder with no 480p rung', () => {
      const ladder = [levels[0], levels[1], levels[3]];
      const high = { headroom: [20_000, 20_000, 20_000], applied: 2 };
      expect(decide({ levels: ladder, banked: frags(0), fetched: 1, ...high })).toEqual({
        level: 1,
        from: 300,
      });
      expect(decide({ levels: ladder, banked: frags(1), fetched: 2, ...high })).toBeNull();
    });

    it('says no when hls.js is on a level past the end of the ladder: the 480p limit refuses it', () => {
      const high = { applied: 4, fetched: 4, headroom: [20_000, 20_000, 20_000] };
      expect(decide({ banked: frags(0), ...high })).toBeNull();
    });
  });

  describe('the cap Auto is under', () => {
    it.each([
      [0, null],
      [1, { level: 1, from: 300 }],
      [2, { level: 1, from: 300 }],
    ])('must allow T: the cap is %i', (applied, expected) => {
      expect(decide({ applied })).toEqual(expected);
    });

    it('says no when the cap is not known', () => {
      expect(decide({ applied: null })).toBeNull();
    });
  });

  describe('the level hls.js is fetching (T)', () => {
    it('says no when it is not known yet (null)', () => {
      expect(decide({ fetched: null })).toBeNull();
    });

    it('says no when it is the lowest level: nothing is below it', () => {
      expect(decide({ fetched: 0 })).toBeNull();
    });

    it('is the level asked for, whichever it is: 480p needs 3 x its peak', () => {
      const banked = frags(1);
      const high = { applied: 2, headroom: [NEED_480, NEED_480, NEED_480] };
      expect(decide({ banked, fetched: 2, ...high })).toEqual({ level: 2, from: 300 });
      expect(decide({ banked, fetched: 1, ...high })).toBeNull(); // nothing below 360p in the bank
    });
  });

  describe('headroom of 2 x when the long figure agrees', () => {
    const TWO = 1632 * 1.25; // 2.5 x the 360p level's 816 kbit/s peak
    const two = (over = {}) => decide({ headroom: [TWO, TWO, TWO], ...over });

    it('names the long-figure constants', () => {
      expect(REBANK_HEADROOM_LONG).toBe(2);
      expect(REBANK_LONG_GROWTH).toBe(1);
    });

    it('passes at 2.5 x with long growth of 1 or more', () => {
      expect(two({ longGrowth: () => 1 })).toEqual({ level: 1, from: 300 });
      expect(two({ longGrowth: () => 3 })).toEqual({ level: 1, from: 300 });
    });

    it('asks the long growth for T, the level it re-banks to', () => {
      const longGrowth = vi.fn(() => 1);
      two({ longGrowth });
      expect(longGrowth).toHaveBeenCalledWith(1);
    });

    it('fails with long growth under 1, with none, or with no long figure to ask', () => {
      expect(two({ longGrowth: () => 0.9 })).toBeNull();
      expect(two({ longGrowth: () => null })).toBeNull();
      expect(two()).toBeNull();
    });

    it('fails under 2 x even with the long figure agreeing', () => {
      const kbps = 1632 * 0.95;
      expect(decide({ headroom: [kbps, kbps, kbps], longGrowth: () => 5 })).toBeNull();
    });

    it('allows exactly 2 x', () => {
      expect(two({ headroom: [1632, 1632, 1632], longGrowth: () => 1 })).toEqual({
        level: 1,
        from: 300,
      });
    });

    it('refuses inside a known stretch, whatever the long figure says', () => {
      expect(two({ longGrowth: () => 5, inStretch: true })).toBeNull();
    });

    it('still passes at 3 x inside a known stretch, with no long figure', () => {
      expect(decide({ inStretch: true })).toEqual({ level: 1, from: 300 });
    });
  });

  describe('headroom', () => {
    it.each([
      [NEED_360 - 0.01, null],
      [NEED_360, { level: 1, from: 300 }],
    ])('needs 3 x T’s peak: the lower middle is %f kbit/s', (kbps, expected) => {
      expect(decide({ headroom: [kbps, kbps, kbps] })).toEqual(expected);
    });

    it('reads T’s peak, not the patch’s', () => {
      const need = [NEED_480 - 0.01, NEED_480 - 0.01, NEED_480 - 0.01];
      const high = { applied: 2, fetched: 2, banked: patched(2, (s) => s === 300) };
      expect(decide({ ...high, headroom: need })).toBeNull();
      expect(decide({ ...high, headroom: [NEED_480, NEED_480, NEED_480] })).toEqual({
        level: 2,
        from: 300,
      });
    });

    it('reads the peak (maxBitrate) of the rung when the level has one', () => {
      const peaked = levels.map((l, i) => (i === 1 ? { ...l, maxBitrate: 1_000_000 } : l));
      expect(decide({ levels: peaked, headroom: [2999, 2999, 2999] })).toBeNull();
      expect(decide({ levels: peaked, headroom: [3000, 3000, 3000] })).toEqual({
        level: 1,
        from: 300,
      });
    });

    it('needs three rates: two are not enough', () => {
      expect(decide({ headroom: [20_000, 20_000] })).toBeNull();
      expect(decide({ headroom: [20_000, 20_000, 20_000] })).toEqual({ level: 1, from: 300 });
    });

    it('reads the lower middle, not the best, of the rates', () => {
      expect(decide({ headroom: [100, 100, 20_000] })).toBeNull();
      expect(decide({ headroom: [100, NEED_360, NEED_360] })).toEqual({ level: 1, from: 300 });
    });
  });

  describe.each([['lastTroubleAt'], ['lastStepDownAt'], ['lastRebankAt']])(
    'the quiet time after %s',
    (key) => {
      it.each([
        [REBANK_QUIET_MS - 0.1, null],
        [REBANK_QUIET_MS, { level: 1, from: 300 }],
      ])('is 120 s: %f ms since', (ms, expected) => {
        expect(decide({ [key]: base.now - ms })).toEqual(expected);
      });
    },
  );

  describe('the cool-down after an undo', () => {
    it.each([
      [599_999, null],
      [600_000, { level: 1, from: 300 }],
    ])('is 10 minutes: %i ms since', (ms, expected) => {
      expect(decide({ lastUndoAt: base.now - ms })).toEqual(expected);
    });
  });
});

describe('the floor hold’s tier at T (hold-480p-plan.md)', () => {
  it('refuses when T’s tier is not engaged, though the headroom passes', () => {
    const tierEngaged = vi.fn(() => false);
    expect(decide({ tierEngaged })).toBeNull();
    expect(tierEngaged).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('goes ahead when T’s tier is engaged', () => {
    const tierEngaged = vi.fn(() => true);
    expect(decide({ tierEngaged })).toEqual({ level: 1, from: 300 });
    expect(tierEngaged).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('is asked about T, not the rung after the patch’s', () => {
    const tierEngaged = vi.fn(() => true);
    const high = { fetched: 2, applied: 2, headroom: [NEED_480, NEED_480, NEED_480] };
    expect(decide({ tierEngaged, banked: patched(2, (s) => s === 300), ...high })).toEqual({
      level: 2,
      from: 300,
    });
    expect(tierEngaged).toHaveBeenCalledExactlyOnceWith(2);
  });

  it('has no such condition when none is given', () => {
    expect(decide({ tierEngaged: null })).toEqual({ level: 1, from: 300 });
  });

  it('is not asked when another condition already refuses', () => {
    const tierEngaged = vi.fn(() => true);
    expect(decide({ tierEngaged, aheadS: 400 })).toBeNull();
    expect(tierEngaged).not.toHaveBeenCalled();
  });

  it('still needs the headroom when the tier is engaged', () => {
    expect(
      decide({ tierEngaged: () => true, headroom: [NEED_360 - 1, NEED_360 - 1, NEED_360 - 1] }),
    ).toBeNull();
  });
});

describe('the buffer curve’s safety (buffer-curve-plan.md, decision 8)', () => {
  it('refuses when T is not safe, and asks about T from the film that stays', () => {
    const curveSafe = vi.fn(() => false);
    expect(decide({ curveSafe })).toBeNull();
    expect(curveSafe).toHaveBeenCalledExactlyOnceWith(1, REBANK_KEEP_S);
  });

  it('is asked about T, not the rung after the patch’s', () => {
    const curveSafe = vi.fn(() => true);
    const high = { fetched: 2, applied: 2, headroom: [NEED_480, NEED_480, NEED_480] };
    decide({ curveSafe, banked: patched(2, (s) => s === 300), ...high });
    expect(curveSafe).toHaveBeenCalledExactlyOnceWith(2, REBANK_KEEP_S);
  });

  it('goes ahead when it is safe', () => {
    expect(decide({ curveSafe: () => true })).toEqual({ level: 1, from: 300 });
  });

  it('is not asked when another condition already refuses', () => {
    const curveSafe = vi.fn(() => true);
    expect(decide({ curveSafe, aheadS: 400 })).toBeNull();
    expect(curveSafe).not.toHaveBeenCalled();
  });

  it('is the curve’s own test at the boundary: safe from 300 s at need 360, not at 360.1', () => {
    // 360p gains 1 s a second (g 1): from 300 s ahead it reaches the stretch at 60 s with 360. 240p gains 3.48.
    const rungs = levels.map((l, i) => ({
      id: `r${i}`,
      rate: l.bitrate / 1000,
      depthS: 480,
      bankS: i < 3 ? 1800 : null,
    }));
    const at = (need) => (level, filmAheadS) =>
      rungSafe({
        stretches: [{ start: 60, end: 160, need, duration: 100 }],
        filmAhead: filmAheadS,
        link: { w: 0, d: 0.5, rate: 816 },
        rungs,
        index: level,
        bankOn: false,
        leadS: 100,
      });
    expect(decide({ curveSafe: at(360) })).toEqual({ level: 1, from: 300 });
    expect(decide({ curveSafe: at(360.1) })).toBeNull();
  });
});
