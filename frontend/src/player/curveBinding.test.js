import { afterEach, describe, expect, it, vi } from 'vitest';
import { CURVE_BINDING, reportCurve } from './curveBinding.js';

const STEP = {
  atMs: 5000,
  filmAheadS: 120,
  requiredS: 90,
  ceiling: 1,
  rung: 2,
  bankState: 'armed',
  growth: -0.25,
  stretches: [{ startS: 30, endS: 70 }],
};

afterEach(() => {
  delete globalThis[CURVE_BINDING];
});

describe('reportCurve', () => {
  it('hands the step to the page binding as JSON text, once', () => {
    const binding = vi.fn();
    globalThis[CURVE_BINDING] = binding;
    reportCurve(STEP);
    expect(binding).toHaveBeenCalledOnce();
    expect(typeof binding.mock.calls[0][0]).toBe('string');
    expect(JSON.parse(binding.mock.calls[0][0])).toEqual(STEP);
  });

  it.each([undefined, 'nope'])(
    'does nothing, and does not throw, with a binding of %s',
    (binding) => {
      globalThis[CURVE_BINDING] = binding;
      expect(() => reportCurve(STEP)).not.toThrow();
    },
  );

  it('never lets a failing binding break playback', () => {
    globalThis[CURVE_BINDING] = () => {
      throw new Error('page gone');
    };
    expect(() => reportCurve(STEP)).not.toThrow();
  });
});
