import { describe, expect, it } from 'vitest';
import {
  LONG_STALE_S,
  LONG_WINDOW_S,
  MAX_WAIT_S,
  MIN_MEASURED_S,
  STALE_S,
  WINDOW_S,
  createLinkWindow,
} from './linkWindow.js';

function setup() {
  const clock = { ms: 1_000_000 };
  const link = createLinkWindow({ now: () => clock.ms });
  return { clock, link };
}

// Wall time of an entry is w + d: 4 here.
const entry = (over = {}) => ({ rung: 'r360', rate: 1000, film: 4, w: 1, d: 3, ...over });

describe('the link window', () => {
  it('exports the plan numbers', () => {
    expect([WINDOW_S, MIN_MEASURED_S, STALE_S, MAX_WAIT_S]).toEqual([60, 20, 120, 120]);
    expect([LONG_WINDOW_S, LONG_STALE_S]).toEqual([600, 600]);
  });

  it('is empty at the start, and null for a bad rate', () => {
    const { link } = setup();
    expect(link.measure('r360', 1000)).toBeNull();
    link.add(entry({ w: 10, d: 10 }));
    expect(link.measure('r360', 0)).toBeNull();
    expect(link.measure('r360', null)).toBeNull();
  });

  it('works out w and d per film second: 5 entries of film 4, w 1, d 3 is w 0.25 and d 0.75', () => {
    const { link } = setup();
    for (let i = 0; i < 5; i += 1) link.add(entry());
    expect(link.measure('r360', 1000)).toEqual({
      w: 0.25,
      d: 0.75,
      rate: 1000,
      measuredWallS: 20,
    });
  });

  it('is usable at 20 s of wall time and not at 19.9', () => {
    const { link } = setup();
    for (let i = 0; i < 4; i += 1) link.add(entry());
    link.add(entry({ w: 1, d: 2.9 }));
    expect(link.measure('r360', 1000)).toBeNull();
    const { link: exact } = setup();
    for (let i = 0; i < 5; i += 1) exact.add(entry());
    expect(exact.measure('r360', 1000)).not.toBeNull();
  });

  it('is stale when the newest entry is 120 s old, not at 119.9', () => {
    const { clock, link } = setup();
    for (let i = 0; i < 5; i += 1) link.add(entry());
    clock.ms += 119_900;
    expect(link.measure('r360', 1000)).not.toBeNull();
    clock.ms += 100;
    expect(link.measure('r360', 1000)).toBeNull();
  });

  it('scales d by the rate ratio across rungs and keeps w per film second the same', () => {
    const { link } = setup();
    // Film 4 each: 3 entries at rate 500 (w 2, d 2) and 3 at rate 1000 (w 1, d 3). Wall 12 + 12 = 24.
    for (let i = 0; i < 3; i += 1) link.add(entry({ rung: 'r240', rate: 500, w: 2, d: 2 }));
    for (let i = 0; i < 3; i += 1) link.add(entry());
    // At rate 2000: d is 2 * 4 each for the first three, 3 * 2 each for the rest: 24 + 18 = 42 over 24 film s.
    const m = link.measure('r480', 2000);
    expect(m.w).toBe((6 + 3) / 24);
    expect(m.d).toBe(42 / 24);
    expect(m.rate).toBe(2000);
    expect(m.measuredWallS).toBe(24);
  });

  it('takes the newest entries until their wall time reaches 60 s, and drops the older ones', () => {
    const { link } = setup();
    // An old entry with a huge d that must not count once the newest 15 (wall 4 each: 60) reach the window.
    link.add(entry({ film: 4, w: 0, d: 1000 }));
    for (let i = 0; i < 15; i += 1) link.add(entry());
    const m = link.measure('r360', 1000);
    expect(m.measuredWallS).toBe(60);
    expect(m.d).toBe(45 / 60);
    expect(m.w).toBe(15 / 60);
    // 14 of them leave room for the old one: it is the one that reaches 60 s.
    const { link: shorter } = setup();
    shorter.add(entry({ film: 4, w: 0, d: 8 }));
    for (let i = 0; i < 14; i += 1) shorter.add(entry());
    expect(shorter.measure('r360', 1000).measuredWallS).toBe(64);
  });

  it('caps one entry w at 120 s', () => {
    const { link } = setup();
    link.add(entry({ film: 4, w: 500, d: 0 }));
    const m = link.measure('r360', 1000);
    expect(m.w).toBe(MAX_WAIT_S / 4);
    expect(m.measuredWallS).toBe(120);
  });

  it('keeps w of exactly 120 s and of 119.9 s unchanged', () => {
    const { link } = setup();
    link.add(entry({ film: 4, w: 120, d: 0 }));
    expect(link.measure('r360', 1000).w).toBe(30);
    const { link: below } = setup();
    below.add(entry({ film: 4, w: 119.9, d: 0 }));
    expect(below.measure('r360', 1000).w).toBe(119.9 / 4);
  });

  it('drops an entry with no film, no rate or a bad time, and clamps negatives to zero', () => {
    const { link } = setup();
    link.add(entry({ film: 0, w: 99, d: 99 }));
    link.add(entry({ rate: 0, w: 99, d: 99 }));
    link.add(entry({ w: Number.NaN, d: 99 }));
    link.add(entry({ w: 99, d: Number.POSITIVE_INFINITY }));
    expect(link.measure('r360', 1000)).toBeNull();
    link.add(entry({ w: -5, d: -5 }));
    link.add(entry({ w: 30, d: 0 }));
    const m = link.measure('r360', 1000);
    expect(m.measuredWallS).toBe(30);
    expect(m.w).toBe(30 / 8);
    expect(m.d).toBe(0);
  });

  it('uses the real clock when none is given', () => {
    const link = createLinkWindow();
    link.add(entry({ w: 10, d: 10 }));
    expect(link.measure('r360', 1000)).not.toBeNull();
    expect(createLinkWindow({}).measure('r360', 1000)).toBeNull();
  });

  describe('the long measure', () => {
    it('is empty at the start, and null for a bad rate', () => {
      const { link } = setup();
      expect(link.measureLong('r360', 1000)).toBeNull();
      link.add(entry({ w: 10, d: 10 }));
      expect(link.measureLong('r360', 0)).toBeNull();
    });

    it('is usable at 20 s of wall time and not under it', () => {
      const { link } = setup();
      for (let i = 0; i < 4; i += 1) link.add(entry());
      link.add(entry({ w: 1, d: 2.9 }));
      expect(link.measureLong('r360', 1000)).toBeNull();
      link.add(entry());
      expect(link.measureLong('r360', 1000)).not.toBeNull();
    });

    it('takes the newest entries until their wall time reaches 600 s, where the short one stops at 60 s', () => {
      const { link } = setup();
      // 150 entries of wall 4 are 600 s. An older one with a huge d must not count.
      link.add(entry({ film: 4, w: 0, d: 1000 }));
      for (let i = 0; i < 150; i += 1) link.add(entry());
      const long = link.measureLong('r360', 1000);
      expect(long.measuredWallS).toBe(600);
      expect(long.w).toBe(150 / 600);
      expect(long.d).toBe(450 / 600);
      expect(link.measure('r360', 1000).measuredWallS).toBe(60);
    });

    it('sees a dip in the short measure as a small part of the whole', () => {
      const { link } = setup();
      for (let i = 0; i < 100; i += 1) link.add(entry({ w: 0, d: 1 }));
      for (let i = 0; i < 4; i += 1) link.add(entry({ w: 0, d: 15 }));
      expect(link.measure('r360', 1000).d).toBe(60 / 16);
      expect(link.measureLong('r360', 1000).d).toBe((100 + 60) / 416);
    });

    it('is stale 600 s after the newest entry, not at 599.9, while the short one is stale at 120 s', () => {
      const { clock, link } = setup();
      for (let i = 0; i < 5; i += 1) link.add(entry());
      clock.ms += 120_000;
      expect(link.measure('r360', 1000)).toBeNull();
      expect(link.measureLong('r360', 1000)).not.toBeNull();
      clock.ms += 479_900;
      expect(link.measureLong('r360', 1000)).not.toBeNull();
      clock.ms += 100;
      expect(link.measureLong('r360', 1000)).toBeNull();
    });

    it('scales d to another rung and keeps w per film second the same', () => {
      const { link } = setup();
      for (let i = 0; i < 3; i += 1) link.add(entry({ rung: 'r240', rate: 500, w: 2, d: 2 }));
      for (let i = 0; i < 3; i += 1) link.add(entry());
      const m = link.measureLong('r480', 2000);
      expect(m.w).toBe((6 + 3) / 24);
      expect(m.d).toBe(42 / 24);
      expect(m.rate).toBe(2000);
    });
  });
});
