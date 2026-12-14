import { describe, expect, it } from 'vitest';
import { measurePass } from './heldUpgradePass.js';

// A landed segment as the front times it: its stopwatch from the first attempt (`start`), the first byte and the end.
const seg = (start, firstByteAfterMs, transferMs, saw503 = false) => ({
  start,
  first: start + firstByteAfterMs,
  end: start + firstByteAfterMs + transferMs,
  saw503,
});
const FILM = 4;

describe("a pass's own figures", () => {
  it('are empty before any segment has landed', () => {
    expect(measurePass({ timings: [], films: [] })).toEqual({
      d: null,
      w: 0,
      restartS: null,
      vE: null,
    });
  });

  it('are transfer and wait per film second, with no restart seen', () => {
    const timings = [seg(0, 100, 400), seg(1000, 100, 400), seg(2000, 100, 400)];

    const figures = measurePass({ timings, films: [FILM, FILM, FILM] });

    expect(figures.d).toBeCloseTo(0.1, 12);
    expect(figures.w).toBeCloseTo(0.025, 12);
    expect(figures.restartS).toBeNull();
    expect(figures.vE).toBeNull();
  });

  it('count a 503 as a restart, cost the first attempt to the first byte, and leave its wait out of w', () => {
    const timings = [seg(0, 5000, 400, true), seg(6000, 100, 400)];

    const figures = measurePass({ timings, films: [FILM, FILM] });

    expect(figures.restartS).toBe(5);
    expect(figures.w).toBe(0.1 / FILM);
    expect(figures.d).toBe(0.8 / 8);
    expect(figures.vE).toBeNull();
  });

  it('count a first byte later than two seconds as a restart, and exactly two seconds as a wait', () => {
    const late = measurePass({ timings: [seg(0, 2500, 400)], films: [FILM] });
    const edge = measurePass({ timings: [seg(0, 2000, 400)], films: [FILM] });

    expect(late.restartS).toBe(2.5);
    expect(late.w).toBe(0);
    expect(edge.restartS).toBeNull();
    expect(edge.w).toBe(2 / FILM);
  });

  it('average the cost of every restart', () => {
    const timings = [seg(0, 4000, 400), seg(10_000, 100, 400), seg(20_000, 6000, 400, true)];

    expect(measurePass({ timings, films: [FILM, FILM, FILM] }).restartS).toBe(5);
  });

  // Seconds of film between two detected run restarts, from the segments between them.
  const withRestartsAt = (indexes, count) =>
    Array.from({ length: count }, (_, i) =>
      indexes.includes(i) ? seg(i * 10_000, 5000, 1000) : seg(i * 10_000, 50, 1000),
    );

  it('give the encoder speed from the film between the last two restarts and v_f', () => {
    const timings = withRestartsAt([0, 50], 51);
    const figures = measurePass({ timings, films: Array(51).fill(FILM) });

    // d = 51 s / 204 s = 0.25, w = 49 * 0.05 s / 196 s = 0.0125; the film between the restarts is 200 s
    expect(figures.d).toBe(0.25);
    expect(figures.w).toBeCloseTo(0.0125, 12);
    expect(figures.vE).toBeCloseTo((200 * (1 / 0.2625)) / (200 - 180), 9);
  });

  it('use the last two restarts of three, not the first gap', () => {
    const timings = withRestartsAt([0, 10, 60], 61);
    const figures = measurePass({ timings, films: Array(61).fill(FILM) });

    const vF = 1 / (figures.d + figures.w);
    expect(figures.vE).toBeCloseTo((200 * vF) / 20, 9);
  });

  it('give no encoder speed with one restart, or none, however long the pass', () => {
    const one = measurePass({
      timings: withRestartsAt([5], 51),
      films: Array(51).fill(FILM),
    });
    const none = measurePass({ timings: withRestartsAt([], 51), films: Array(51).fill(FILM) });
    const late = measurePass({ timings: withRestartsAt([50], 51), films: Array(51).fill(FILM) });

    expect(one.restartS).toBe(5);
    expect(one.vE).toBeNull();
    expect(none.restartS).toBeNull();
    expect(none.vE).toBeNull();
    expect(late.restartS).toBe(5);
    expect(late.vE).toBeNull();
  });

  it('give no encoder speed when the film between two restarts is no more than the look-ahead', () => {
    const timings = withRestartsAt([0, 45], 46); // 180 s of film between them

    expect(measurePass({ timings, films: Array(46).fill(FILM) }).vE).toBeNull();
  });
});
