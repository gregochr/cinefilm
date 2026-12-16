import { describe, expect, it } from 'vitest';
import { holdCause, holdEvent } from './holdTrace.js';

const OFF = { armed: false, engaged: false };
const ARMED = { armed: true, engaged: false };
const ON = { armed: true, engaged: true };

describe('holdCause', () => {
  it('is armed when the tier arms', () => {
    expect(holdCause(OFF, ARMED, { aheadS: 400, troubled: false })).toBe('armed');
  });

  it('is ahead when the tier lets go under 180 s in hand, and rate at 180 s or more', () => {
    expect(holdCause(ON, OFF, { aheadS: 179.9, troubled: false })).toBe('ahead');
    expect(holdCause(ON, OFF, { aheadS: 180, troubled: false })).toBe('rate');
  });

  it('is trouble when the arming did not change and a fragment is in trouble, level when it is not', () => {
    expect(holdCause(ON, ARMED, { aheadS: 400, troubled: true })).toBe('trouble');
    expect(holdCause(ARMED, ON, { aheadS: 400, troubled: false })).toBe('level');
  });
});

describe('holdEvent', () => {
  const base = {
    at: 5000,
    tier: '480p',
    state: ON,
    reading: {
      aheadS: 431.26,
      armKbps: 2200.04,
      releaseKbps: 90.5,
      hungZeros: 2,
      rate360: 816,
      rate480: 1328,
    },
    troubled: false,
    gateCap: 4,
    applied: 3,
    fetched: 2,
  };

  it('carries the tier’s own state, reading and rate, the cap and the fetch, rounded to a tenth', () => {
    expect(holdEvent({ ...base, rebank: 'start' })).toEqual({
      at: 5000,
      tier: '480p',
      armed: true,
      engaged: true,
      aheadS: 431.3,
      armKbps: 2200,
      releaseKbps: 90.5,
      hungZeros: 2,
      rateKbps: 1328,
      troubled: false,
      gateCap: 4,
      applied: 3,
      fetched: 2,
      rebank: 'start',
      cause: null,
    });
  });

  it('reads the 360p tier at its own rate, and carries the cause of an undo', () => {
    const event = holdEvent({ ...base, tier: '360p', rebank: 'undo', cause: 'seek' });
    expect(event.rateKbps).toBe(816);
    expect(event.cause).toBe('seek');
  });

  it('puts null where there is no reading, no cap or no fetch, and for an infinite figure', () => {
    const event = holdEvent({
      ...base,
      reading: { aheadS: 300, armKbps: null, releaseKbps: Infinity },
      gateCap: null,
      applied: undefined,
      fetched: NaN,
      troubled: undefined,
    });
    expect(event).toMatchObject({
      aheadS: 300,
      armKbps: null,
      releaseKbps: null,
      hungZeros: null,
      rateKbps: null,
      gateCap: null,
      applied: null,
      fetched: null,
      troubled: false,
      rebank: null,
    });
    expect(holdEvent({ ...base, reading: null }).aheadS).toBeNull();
    expect(holdEvent({ ...base, reading: null, tier: '360p' }).rateKbps).toBeNull();
    expect(holdEvent({ ...base, reading: null }).rateKbps).toBeNull();
  });

  it('carries trouble as true', () => {
    expect(holdEvent({ ...base, troubled: true }).troubled).toBe(true);
  });
});
