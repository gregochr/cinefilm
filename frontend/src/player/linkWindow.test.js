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

    describe('with fetches made in a known stretch', () => {
      it('leaves them out of the long figure but not the short one', () => {
        const { link } = setup();
        for (let i = 0; i < 20; i += 1) link.add(entry({ w: 0, d: 1 })); // the gap: fast, 20 s
        for (let i = 0; i < 15; i += 1) link.add(entry({ w: 0, d: 10, inStretch: true })); // a slow stretch
        expect(link.measure('r360', 1000).d).toBe(2.5); // the newest 60 s, all of them in the stretch
        expect(link.measureLong('r360', 1000)).toEqual({
          w: 0,
          d: 0.25,
          rate: 1000,
          measuredWallS: 20,
        });
      });

      it('is null when every fetch was in a stretch, and when too few gap ones are left, the short one unchanged', () => {
        const { link } = setup();
        for (let i = 0; i < 6; i += 1) link.add(entry({ inStretch: true }));
        expect(link.measureLong('r360', 1000)).toBeNull();
        expect(link.measure('r360', 1000)).not.toBeNull();
        for (let i = 0; i < 4; i += 1) link.add(entry()); // 16 s of gap
        expect(link.measureLong('r360', 1000)).toBeNull();
        link.add(entry()); // 20 s
        expect(link.measureLong('r360', 1000)).not.toBeNull();
      });

      it('counts every fetch when none is flagged', () => {
        const { link } = setup();
        for (let i = 0; i < 5; i += 1) link.add(entry());
        expect(link.measureLong('r360', 1000).measuredWallS).toBe(20);
        for (let i = 0; i < 5; i += 1) link.add(entry({ inStretch: false }));
        expect(link.measureLong('r360', 1000).measuredWallS).toBe(40);
      });

      it('keeps a usable long figure through 12 minutes of stretch fetching, and only gap time fills its window', () => {
        const { clock, link } = setup();
        for (let i = 0; i < 10; i += 1) link.add(entry({ w: 0, d: 2 })); // 20 s of gap
        for (let i = 0; i < 180; i += 1) {
          clock.ms += 4_000;
          link.add(entry({ w: 0, d: 4, inStretch: true })); // 720 s of stretch
        }
        for (let i = 0; i < 2; i += 1) link.add(entry({ w: 0, d: 3 })); // the stretch is over: 6 s of gap
        // The gap fetches from before the stretch are still held: 26 s, not the 6 s the new ones alone give.
        expect(link.measureLong('r360', 1000)).toEqual({
          w: 0,
          d: (10 * 2 + 2 * 3) / 48,
          rate: 1000,
          measuredWallS: 26,
        });
        for (let i = 0; i < 200; i += 1) link.add(entry({ w: 0, d: 3 })); // 600 s of gap, filling the window
        const long = link.measureLong('r360', 1000);
        expect(long.measuredWallS).toBe(600);
        expect(long.d).toBe(0.75);
      });

      it('is still usable 12 minutes into a stretch, before any gap fetch, from the gap fetches before it', () => {
        const { clock, link } = setup();
        for (let i = 0; i < 10; i += 1) link.add(entry({ w: 0, d: 2 }));
        for (let i = 0; i < 180; i += 1) {
          clock.ms += 4_000;
          link.add(entry({ inStretch: true }));
        }
        expect(link.measureLong('r360', 1000).d).toBe(0.5);
        clock.ms += 599_000; // nothing fetched for 599 s
        expect(link.measureLong('r360', 1000)).not.toBeNull();
        clock.ms += 1_000; // 600 s
        expect(link.measureLong('r360', 1000)).toBeNull();
      });
    });
  });

  describe('the measure over the recent fetches at a rate or above (trust-the-link-plan.md)', () => {
    // Wall time of each entry is 4: w 1 and d 3 per 4 s of film at 1000 kbit/s.
    it('is null with nothing, and with a bad rate', () => {
      const { link } = setup();
      expect(link.measureRecent('r360', 1000, 1000, 30)).toBeNull();
      link.add(entry());
      expect(link.measureRecent('r360', 0, 1000, 30)).toBeNull();
    });

    it('reads entries whatever their inStretch tag: w 0.25 and d 0.75 per film second, with no minimum of wall time', () => {
      const { link } = setup();
      link.add(entry({ inStretch: true }));
      link.add(entry());
      expect(link.measureRecent('r360', 1000, 1000, 30)).toEqual({ w: 0.25, d: 0.75, rate: 1000 });
    });

    it('leaves out the entries fetched below the least rate, and scales the rest to the rung asked', () => {
      const { link } = setup();
      link.add(entry({ rung: 'r240', rate: 500, w: 0, d: 8 })); // below 1000: left out
      link.add(entry({ rung: 'r720', rate: 2000, w: 1, d: 6 }));
      // d 6 at 2000 kbit/s is 3 at 1000; 4 s of film.
      expect(link.measureRecent('r480', 1000, 1000, 30)).toEqual({ w: 0.25, d: 0.75, rate: 1000 });
    });

    it('keeps an entry added exactly windowS ago and drops one 1 ms older', () => {
      const { clock, link } = setup();
      link.add(entry({ w: 0, d: 8 })); // d 2 per film second
      clock.ms += 20_000;
      link.add(entry({ w: 0, d: 4 })); // d 1
      clock.ms += 10_000; // the first is 30 s old, the second 10
      expect(link.measureRecent('r360', 1000, 1000, 30).d).toBe(1.5);
      clock.ms += 1;
      expect(link.measureRecent('r360', 1000, 1000, 30).d).toBe(1);
    });

    it('measures each rung of the last windowS seconds at its own rung, whatever the tag', () => {
      const { clock, link } = setup();
      link.add(entry({ rung: 'r240', rate: 500, w: 0, d: 4 })); // too old below
      clock.ms += 31_000;
      link.add(entry({ rung: 'r360', rate: 1000, w: 1, d: 3, inStretch: true }));
      link.add(entry({ rung: 'r480', rate: 2000, w: 0, d: 2 }));
      link.add(entry({ rung: 'r360', rate: 1000, w: 1, d: 1 }));
      expect(link.measureByRung(30)).toEqual([
        { rung: 'r360', rate: 1000, w: 0.25, d: 0.5 },
        { rung: 'r480', rate: 2000, w: 0, d: 0.5 },
      ]);
    });

    it('measures no rung when nothing is in the window', () => {
      const { link } = setup();
      expect(link.measureByRung(30)).toEqual([]);
    });

    it('says when the newest entry was added', () => {
      const { clock, link } = setup();
      expect(link.lastAt()).toBeNull();
      link.add(entry());
      clock.ms += 5_000;
      link.add(entry());
      expect(link.lastAt()).toBe(1_005_000);
    });
  });
});
