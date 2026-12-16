import { afterEach, describe, expect, it, vi } from 'vitest';
import { CURVE_BINDING, HOLD_BINDING, reportCurve, reportHold } from './curveBinding.js';

const STEP = {
  atMs: 5000,
  ceiling: null,
  rung: 2,
  growth: -0.25,
  stretches: [{ startS: 30, endS: 70 }],
};

afterEach(() => {
  delete globalThis[CURVE_BINDING];
  delete globalThis[HOLD_BINDING];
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

describe('reportHold', () => {
  const EVENT = { at: 1200, tier: '480p', armed: true, engaged: true, rebank: null };

  it('hands the event to its own binding as JSON text, and to no other', () => {
    const hold = vi.fn();
    const curve = vi.fn();
    globalThis[HOLD_BINDING] = hold;
    globalThis[CURVE_BINDING] = curve;
    reportHold(EVENT);
    expect(hold).toHaveBeenCalledExactlyOnceWith(JSON.stringify(EVENT));
    expect(curve).not.toHaveBeenCalled();
  });

  it('does nothing, and does not throw, with no binding or a failing one', () => {
    expect(() => reportHold(EVENT)).not.toThrow();
    globalThis[HOLD_BINDING] = () => {
      throw new Error('page gone');
    };
    expect(() => reportHold(EVENT)).not.toThrow();
  });
});
