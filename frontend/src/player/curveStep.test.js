// curveStep.js: the buffer curve's step checks, from invented steps (no place, position or train).
import { describe, expect, test } from 'vitest';
import { BANK_STATES, MAX_STRETCHES, parseStep } from './curveStep.js';

const step = (atMs, more = {}) => ({
  atMs,
  filmAheadS: 40,
  requiredS: 30,
  ceiling: 4,
  rung: 4,
  bankState: 'off',
  growth: 1.5,
  stretches: [],
  ...more,
});

describe('parseStep', () => {
  test('a whole step is kept as it is, with null ceiling and growth allowed', () => {
    const whole = step(5000, { stretches: [{ startS: 10, endS: 20 }] });
    expect(parseStep(whole)).toEqual(whole);
    const bare = step(0, { ceiling: null, growth: null });
    expect(parseStep(bare)).toEqual(bare);
  });

  test('every bank state is accepted', () => {
    expect(BANK_STATES).toEqual(['off', 'armed', 'on', 'turningOff']);
    for (const bankState of BANK_STATES) {
      expect(parseStep(step(1, { bankState }))).toEqual(step(1, { bankState }));
    }
  });

  test('extra fields are dropped', () => {
    expect(parseStep({ ...step(1), extra: 'x' })).toEqual(step(1));
    expect(
      parseStep(step(1, { stretches: [{ startS: 1, endS: 2, extra: 'x' }] })).stretches,
    ).toEqual([{ startS: 1, endS: 2 }]);
  });

  test.each([
    ['null', null],
    ['an array', []],
    ['text', 'x'],
    ['a negative time', { ...step(1), atMs: -1 }],
    ['a time that is text', { ...step(1), atMs: '1' }],
    ['film ahead NaN', { ...step(1), filmAheadS: NaN }],
    ['no rung', { ...step(1), rung: undefined }],
    ['a ceiling that is text', { ...step(1), ceiling: 'x' }],
    ['no growth', { ...step(1), growth: undefined }],
    ['an unknown bank state', { ...step(1), bankState: 'maybe' }],
    ['stretches null', { ...step(1), stretches: null }],
    ['a stretch that ends before it starts', { ...step(1), stretches: [{ startS: 5, endS: 4 }] }],
    ['a stretch that is null', { ...step(1), stretches: [null] }],
    ['a stretch with no end', { ...step(1), stretches: [{ startS: 1 }] }],
  ])('%s is no step', (_name, bad) => {
    expect(parseStep(bad)).toBeNull();
  });

  test('1,000 stretches are kept, 1,001 make it no step', () => {
    const many = (n) => Array.from({ length: n }, (_, i) => ({ startS: i, endS: i + 0.5 }));
    expect(parseStep(step(1, { stretches: many(MAX_STRETCHES) })).stretches).toHaveLength(
      MAX_STRETCHES,
    );
    expect(parseStep(step(1, { stretches: many(MAX_STRETCHES + 1) }))).toBeNull();
  });
});
