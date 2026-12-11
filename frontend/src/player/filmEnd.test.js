import { describe, expect, it } from 'vitest';
import { clipStretches, restBuffered } from './filmEnd.js';

describe('restBuffered', () => {
  const base = { playheadS: 700, aheadS: 300, durationS: 1000, fragmentS: 10 };

  it('holds when the buffered range reaches the film’s end', () => {
    expect(restBuffered(base)).toBe(true);
  });

  it.each([
    [1009.99, true],
    [1010, true], // exactly one fragment short: inside the tolerance
    [1010.01, false], // just over one fragment short
  ])('judges a film of %f s against the tolerance of one fragment', (durationS, expected) => {
    expect(restBuffered({ ...base, durationS })).toBe(expected);
  });

  it('is false with the buffer one fragment and a bit short of the end', () => {
    expect(restBuffered({ ...base, aheadS: 289 })).toBe(false);
  });

  it('takes no tolerance when the fragment length is unknown', () => {
    expect(restBuffered({ ...base, fragmentS: undefined, durationS: 1000.5 })).toBe(false);
    expect(restBuffered({ ...base, fragmentS: undefined, durationS: 1000 })).toBe(true);
  });

  it.each([undefined, NaN, Infinity, 0, -5])('is never true for a duration of %s', (durationS) => {
    expect(restBuffered({ ...base, durationS })).toBe(false);
  });

  it.each([0, -1, NaN, undefined])(
    'is false when no range holds the playhead (ahead %s)',
    (aheadS) => {
      expect(restBuffered({ ...base, aheadS })).toBe(false);
    },
  );

  it('is false for a playhead that is not a number', () => {
    expect(restBuffered({ ...base, playheadS: NaN })).toBe(false);
  });
});

describe('clipStretches', () => {
  const stretch = (start, end, need = 100) => ({
    start,
    end,
    need,
    duration: end - start,
    begun: false,
  });

  it('leaves a stretch that ends inside the film as it is', () => {
    const s = stretch(100, 200);
    expect(clipStretches([s], 500)).toEqual([s]);
  });

  it('drops a stretch that starts at or after the film’s end', () => {
    expect(clipStretches([stretch(500, 600), stretch(900, 950)], 500)).toEqual([]);
  });

  it('keeps one that starts just before the end, ending it there', () => {
    const [kept] = clipStretches([stretch(499, 600, 150)], 500);
    expect(kept.start).toBe(499);
    expect(kept.end).toBe(500);
  });

  it('ends a crossing stretch at the film’s end and takes the cut part from its duration and need', () => {
    expect(clipStretches([stretch(400, 700, 250)], 500)).toEqual([
      { start: 400, end: 500, need: 50, duration: 100, begun: false },
    ]);
  });

  it('never lets the need fall below 0', () => {
    expect(clipStretches([stretch(400, 700, 100)], 500)[0].need).toBe(0);
  });

  it('keeps what has already played of a begun stretch unchanged', () => {
    const begun = { start: 0, end: 300, need: 250, duration: 400, begun: true }; // 100 s of it have played
    const [kept] = clipStretches([begun], 100);
    expect(kept.duration - kept.end).toBe(begun.duration - begun.end);
  });

  it('keeps the earlier stretches and drops only the later ones', () => {
    const early = stretch(10, 20);
    expect(clipStretches([early, stretch(600, 700)], 500)).toEqual([early]);
  });

  it('keeps null as null and changes nothing when the remainder is unknown', () => {
    const list = [stretch(10, 20)];
    expect(clipStretches(null, 500)).toBeNull();
    expect(clipStretches(list, NaN)).toBe(list);
    expect(clipStretches(list, undefined)).toBe(list);
  });
});
