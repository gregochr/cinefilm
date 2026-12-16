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

describe('the gear’s fields', () => {
  const gear = {
    keepS: 60,
    under45AtS: 240.5,
    slackS: 8,
    lower: 1,
    upper: 2,
    share: 0.4,
    safety: false,
    safetyDrops: 2,
    forcedSafety: 1,
  };

  test('are kept when sent, with a null where the plan has none', () => {
    expect(parseStep(step(1, gear))).toEqual(step(1, gear));
    const none = { ...gear, under45AtS: null, slackS: null, upper: null, share: null };
    expect(parseStep(step(1, none))).toEqual(step(1, none));
  });

  test('a step without them is kept without them: not as null or undefined', () => {
    const kept = parseStep(step(1));
    expect(Object.keys(kept)).toEqual(Object.keys(step(1)));
  });

  test.each([
    ['keepS as text', { keepS: '60' }],
    ['under45AtS NaN', { under45AtS: NaN }],
    ['slackS Infinity', { slackS: Infinity }],
    ['lower as text', { lower: 'a' }],
    ['share an object', { share: {} }],
    ['safety as a number', { safety: 1 }],
    ['forcedSafety as text', { forcedSafety: '1' }],
  ])('%s makes it no step', (_name, bad) => {
    expect(parseStep(step(1, bad))).toBeNull();
  });
});

describe('the ceiling’s rung', () => {
  test('is kept when sent, as a rung id or a null', () => {
    expect(parseStep(step(1, { ceilingId: '480p' }))).toEqual(step(1, { ceilingId: '480p' }));
    expect(parseStep(step(1, { ceilingId: null }))).toEqual(step(1, { ceilingId: null }));
  });

  test('a rung that is not text or null makes it no step', () => {
    expect(parseStep(step(1, { ceilingId: 4 }))).toBeNull();
  });
});

describe('the short buffer’s depth', () => {
  test('is kept when sent', () => {
    expect(parseStep(step(1, { hlsDepthS: 120 }))).toEqual(step(1, { hlsDepthS: 120 }));
  });

  test('a step without it is kept without it', () => {
    expect(parseStep(step(1))).not.toHaveProperty('hlsDepthS');
  });

  test.each([
    ['text', '120'],
    ['NaN', NaN],
    ['null', null],
  ])('a depth that is %s makes it no step', (_name, bad) => {
    expect(parseStep(step(1, { hlsDepthS: bad }))).toBeNull();
  });
});

describe('trust in the link', () => {
  test('is kept when sent', () => {
    expect(parseStep(step(1, { trusted: true }))).toEqual(step(1, { trusted: true }));
    expect(parseStep(step(1, { trusted: false }))).toEqual(step(1, { trusted: false }));
  });

  test('a step without it is kept without it', () => {
    expect(parseStep(step(1))).not.toHaveProperty('trusted');
  });

  test.each([
    ['a number', 1],
    ['text', 'true'],
    ['null', null],
  ])('a flag that is %s makes it no step', (_name, bad) => {
    expect(parseStep(step(1, { trusted: bad }))).toBeNull();
  });
});
