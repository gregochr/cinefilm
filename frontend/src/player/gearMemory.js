// The gear's playback-scoped memory (docs/engineering/gearing-plan.md, decision 11). `useStream` builds a new engine
// for each session, and a rebuild follows exactly the long outages that matter, so the link estimate (its windows, the
// slump memory behind K) and the train flag live in one object that `useStream` holds and hands to every engine of the
// playback. `reset` is for a new edition, a new pinned quality and Play again; a network change empties only the
// estimate, which `linkSupply` does itself. Nothing here reads a position.
import { createLinkSupply } from './linkSupply.js';

/**
 * `now` is the clock the attempts are stamped with (the engine's `clock`) and `generation` the network generation.
 * Returns `{ supply, inFlight, onTrain, train, known, reset }`:
 * - `supply` the link estimate;
 * - `inFlight`, the attempts in flight, which the running engine sets (an older engine's reads are dropped with it);
 * - `onTrain`, the place answer `train` while it stands, set by `useStream` and read at each step;
 * - `train`, `{ fromList }`, the sticky "a stretch list was handed to an engine" (`gear.js` `trainState`);
 * - `known`, the stretches the estimate keeps its evidence out of, `[{ startMs, endMs }]` in the clock (the engine's).
 */
export function createGearMemory({ now, generation }) {
  const memory = {
    supply: null,
    inFlight: () => [],
    onTrain: false,
    train: { fromList: false },
    known: [],
    reset() {
      memory.supply.reset();
      memory.train = { fromList: false };
      memory.known = [];
    },
  };
  memory.supply = createLinkSupply({ now, generation, inFlight: () => memory.inFlight() });
  return memory;
}
