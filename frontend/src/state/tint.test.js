import { describe, expect, it } from 'vitest';
import { DEFAULT_TINT, tintOf } from './tint.js';

describe('tintOf', () => {
  it.each(['#1A2B3C', '#1a2b3c', '#000000'])('keeps %s', (tint) => {
    expect(tintOf(tint)).toBe(tint);
  });

  it.each([
    null,
    undefined,
    '',
    '#abc',
    '#1234567',
    '#12345g',
    '123456',
    ' #123456',
    'red',
    'url(x)',
    '#123456; color: red',
    1193046,
    ['#123456'],
  ])('falls back to the neutral tint for %s', (tint) => {
    expect(tintOf(tint)).toBe('#141416');
    expect(DEFAULT_TINT).toBe('#141416');
  });
});
