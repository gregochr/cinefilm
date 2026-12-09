import { describe, expect, it } from 'vitest';
import { createGearMemory } from './gearMemory.js';

const attempt = (over = {}) => ({
  startMs: 0,
  endMs: 10_000,
  waitS: 1,
  transferS: 9,
  bytes: 1_000_000,
  cause: 'completed',
  ...over,
});

describe('the gear’s memory', () => {
  it('starts empty, off the train and with the plain keep', () => {
    const memory = createGearMemory({ now: () => 0, generation: () => 0 });

    expect(memory.onTrain).toBe(false);
    expect(memory.train).toEqual({ fromList: false });
    expect(memory.known).toEqual([]);
    expect(memory.supply.keepS()).toBe(90);
    expect(memory.inFlight()).toEqual([]);
  });

  it('reads the in-flight attempts from whichever engine sets them last', () => {
    const t = 10_000;
    const memory = createGearMemory({ now: () => t, generation: () => 0 });
    memory.inFlight = () => [{ startMs: 0, firstMs: 1000, bytes: 500_000, generation: 0 }];

    const read = memory.supply.at({ deltaS: 4, rateKbps: 1000 });

    // 10 s old, one second to the first byte, 9 s of transfer at 500,000 bytes: 444 kbit/s, cautious 0.8.
    expect(read.now.waitS).toBeCloseTo(1.25, 6);
    expect(read.now.kbps).toBeCloseTo(((500_000 * 8) / 1000 / 9) * 0.8, 6);
  });

  it('keeps the estimate through a rebuild and forgets it, and the train flag, on reset', () => {
    const memory = createGearMemory({ now: () => 20_000, generation: () => 0 });
    memory.supply.record(attempt({ endMs: 15_000 }));
    memory.supply.record(attempt({ startMs: 10_000, endMs: 20_000, waitS: 1, transferS: 9 }));
    memory.train = { fromList: true };
    memory.known = [{ startMs: 1, endMs: 2 }];
    memory.supply.setTrain(true);
    expect(memory.supply.at({ deltaS: 4, rateKbps: 1000 }).usable).toBe(true);
    expect(memory.supply.keepS()).toBe(180);

    memory.reset();

    expect(memory.supply.at({ deltaS: 4, rateKbps: 1000 }).usable).toBe(false);
    expect(memory.train).toEqual({ fromList: false });
    expect(memory.known).toEqual([]);
    expect(memory.supply.keepS()).toBe(90);
  });

  it('leaves the place answer alone on reset: it is the viewer’s, not the playback’s', () => {
    const memory = createGearMemory({ now: () => 0, generation: () => 0 });
    memory.onTrain = true;

    memory.reset();

    expect(memory.onTrain).toBe(true);
  });
});
