// The gear in the engine, bank off (docs/engineering/gearing-plan.md, decisions 4 to 6 and 10; G4a1). Every 5 s it
// searches for the plan (`gear.js`) on the link estimate (`linkSupply.js`), and at each fragment it asks the mix
// (`gearMix.js`) which rung the next fragment is fetched at, then writes that rung as hls.js's manual level and its cap.
// It writes only where hls.js takes a level with nothing in flight to disturb: at the manifest, when a fragment has
// loaded (before `doTickIdle` sizes the depth from the level), at a step with no fragment in flight, on a seek and
// before a media-error recovery. Never inside a write of its own (a write fires LEVEL_SWITCHING at once), and never
// while the bank is on (G4b). The engine wires the events; this holds the state. Pure of the DOM: `video` is read for
// the playhead and the duration only.
import { champagneBase } from './champagne.js';
import {
  capLadder,
  depthPlan,
  evaluateRung,
  hlsDepthS,
  horizonOf,
  pickWithBand,
  pickWithCut,
  supplyAhead,
  trainState,
} from './gear.js';
import { fragmentLanded, initialMix, mixFeasibility, nextRung } from './gearMix.js';
import { rungForLevel } from './ladder.js';

/** The search runs, and the depth is watched, this often while playing (decision 5), in ms. */
export const GEAR_STEP_MS = 5000;
/** hls.js's lowered `maxMaxBufferLength` is written back this long after the last change the engine saw, in ms. */
export const DEPTH_WRITE_BACK_MS = 600_000;
/** A fragment's length until its playlist says (the server's cut target, `CutList.TARGET_MS`), in seconds. */
export const DEFAULT_FRAGMENT_S = 4;
/** A rung's measured cost counts once this much film has been fetched at it (decision "Terms": r(c)). */
export const COST_MIN_FILM_S = 30;
/** r(c) is its AVERAGE-BANDWIDTH times this, else its bandwidth (decision "Terms"). */
export const AVERAGE_MARGIN = 1.08;
/** The film left Φ when the duration is not known yet. */
const UNKNOWN_FILM_LEFT_S = 1e9;

/**
 * `hls` is the hls.js instance (its `levels`, `config`, `loadLevel`, `manualLevel` and `autoLevelCapping`), `video` the
 * element, `memory` the playback's (`gearMemory.js`), `clock` the engine's clock in ms, `renditions` the session's,
 * `filmAheadS()` the film in hand h and `stretches()` the merged look-ahead stretches `[{ start, end, need }]` (seconds
 * from now; empty with none).
 */
export function createGearDriver({ hls, video, memory, clock, renditions, filmAheadS, stretches }) {
  const { supply } = memory;
  const originalDepthS = hls.config.maxMaxBufferLength;
  let depthSeen = originalDepthS; // `maxMaxBufferLength` as last seen
  let depthChangedAt = null; // when a change of it was last seen (ms), null while it is the original
  const costs = new Map(); // level index → { bytes, filmS } fetched at it
  let plan = null; // the last search: { found, ladder, common }, null while the estimate is unusable
  let mix = initialMix();
  let desired = null; // the level index the gear last chose
  let lastStepAt = null;
  let flying = null; // the main fragment in flight (FRAG_LOADING until it loads, aborts or fails)
  let busy = false; // inside a write of ours (which fires LEVEL_SWITCHING at once): nothing nested writes
  let pendingWrite = false; // a write that was refused, tried again at the next step

  const idOf = (index) => rungForLevel(renditions, hls.levels[index]) ?? `level-${index}`;

  // The rung `index` as the gear sees it: its fragment length δ, rate r (decision "Terms"), hls.js's depth now.
  const rungOf = (index) => {
    const level = hls.levels[index];
    const cost = costs.get(index);
    // hls.js's `averageBitrate` is never 0 (`types/level.ts:182`: AVERAGE-BANDWIDTH, else the real or stated bandwidth).
    const stated = (level.averageBitrate * AVERAGE_MARGIN) / 1000;
    const measured =
      cost && cost.filmS >= COST_MIN_FILM_S ? (cost.bytes * 8) / 1000 / cost.filmS : 0;
    const { details } = level;
    return {
      id: idOf(index),
      deltaS: details?.averagetargetduration || details?.targetduration || DEFAULT_FRAGMENT_S,
      rateKbps: Math.max(stated, measured),
      depthS: hlsDepthS(hls.config, level.maxBitrate || level.bitrate),
      bankS: null,
    };
  };

  const filmLeftNow = () =>
    Number.isFinite(video.duration) ? video.duration - video.currentTime : UNKNOWN_FILM_LEFT_S;

  // hls.js lowers `maxMaxBufferLength` on a full buffer and never raises it: written back once it has stood a while.
  const watchDepth = (t) => {
    const current = hls.config.maxMaxBufferLength;
    if (current !== depthSeen) {
      depthSeen = current;
      depthChangedAt = t;
    }
    if (current < originalDepthS && t - depthChangedAt >= DEPTH_WRITE_BACK_MS) {
      hls.config.maxMaxBufferLength = originalDepthS;
      depthSeen = originalDepthS;
      depthChangedAt = null;
    }
  };

  // The level and its cap, the cap first (the bounce walk starts from it). One level is "written" when hls.js has it as
  // its manual level and is on it. A bounce (`getLevelSwitchAction`) moves `level` only and hls.js puts it back itself at
  // its next idle tick (`doTickIdle` reads `nextLoadLevel`, the manual level, and sets it again, `stream-controller.ts:261,
  // 298`), so the retry loads at the gear's rung; the check on `loadLevel` only keeps the write true to what hls.js has
  // between a bounce and that tick.
  const write = (level) => {
    desired = level;
    if (busy) {
      pendingWrite = true;
      return;
    }
    pendingWrite = false;
    busy = true;
    try {
      if (hls.autoLevelCapping !== level) hls.autoLevelCapping = level;
      if (hls.manualLevel !== level || hls.loadLevel !== level) hls.loadLevel = level;
    } finally {
      busy = false;
    }
  };

  // The search (decision 5), on the supply ahead built at each rung (decision 3). Null plan: nothing is usable yet.
  const search = () => {
    const levels = hls.levels;
    if (!levels?.length) return;
    const list = stretches();
    const gearIndex = desired ?? Math.max(0, hls.loadLevel);
    const read = supply.read(rungOf(gearIndex));
    const train = trainState(memory.train, { stretches: list, onTrain: memory.onTrain });
    memory.train = { fromList: train.fromList };
    supply.setTrain(train.capped);
    if (!read.usable) {
      plan = null;
      return;
    }
    const filmLeftS = filmLeftNow();
    const horizonS = horizonOf({ stretches: list, filmLeftS });
    const kS = supply.keepS();
    const all = levels.map((_, index) => {
      const rung = rungOf(index);
      const view = index === gearIndex ? read : supply.at(rung);
      return {
        rung,
        depth: depthPlan(rung),
        estimate: view.estimate,
        supply: supplyAhead({
          estimate: view.estimate,
          now: view.now,
          nearTerm: view.nearTerm,
          slump: read.slump,
          stretches: list,
          horizonS,
          filmLeftS,
          kS,
        }),
      };
    });
    const ladder = train.capped ? capLadder(all, champagneBase(levels)) : all;
    const common = { hS: filmAheadS(), kS, filmLeftS, horizonS };
    const depthCut = hls.config.maxMaxBufferLength < originalDepthS;
    const indexOfId = (rung) => ladder.findIndex((entry) => entry.rung.id === rung.id);
    // The plan now playing, for the band: the pair in force (a top rung has no upper rung).
    let current = mix.pair ? { a: indexOfId(mix.pair.a), b: indexOfId(mix.pair.b) } : null;
    if (current && current.a < 0) current = null; // a rung the train cap has since taken out of the ladder
    if (current && (current.b === current.a || current.b < 0)) current.b = null;
    let found = pickWithBand({ ladder, current, ...common });
    if (depthCut && !found.evaluations.some((e) => e.candidate)) {
      found = pickWithCut({ ladder, depthCut, ...common });
    }
    plan = { found, ladder, common };
  };

  // The rung for the next fragment, from the plan and the film in hand now, and its write. `heldOnly` writes only a level
  // whose playlist hls.js holds (after a seek: a level written with none loaded aborts the fragment in flight when its
  // playlist arrives, `stream-controller.ts:644-652`); otherwise the landing writes it.
  const decide = (heldOnly = false) => {
    if (!plan || plan.found.safetyNet) return; // the safety net is G4a2's: the rung stands
    const { found, ladder } = plan;
    const { a, b, f, floorTest } = found.plan;
    const common = { ...plan.common, hS: filmAheadS(), filmLeftS: filmLeftNow() };
    const floorPair = Boolean(floorTest) && f > 0;
    const floorPassed =
      floorPair &&
      evaluateRung({ ...common, ...ladder[b], lowest: ladder[0], floor: true }).feasible;
    const entryOf = (rung) => ladder.find((entry) => entry.rung.id === rung.id);
    const answer = nextRung({
      state: mix,
      pair: { a: ladder[a].rung, b: ladder[b ?? a].rung, f, floor: floorPair },
      floorPassed,
      feasibleFor: mixFeasibility({ entryOf, lowest: ladder[0], ...common }),
    });
    const level = ladder.findIndex((entry) => entry.rung.id === answer.rung.id);
    // A level not written is not played: the mix moves on only with the write (else a run would count film fetched at
    // another rung).
    if (heldOnly && !hls.levels[level].details) return;
    mix = answer.state;
    write(level);
  };

  const due = () => lastStepAt === null || clock() - lastStepAt >= GEAR_STEP_MS;

  const step = () => {
    const t = clock();
    watchDepth(t);
    if (!due()) {
      if (pendingWrite && flying === null) decide();
      return;
    }
    lastStepAt = t;
    search();
    if (flying === null) decide();
  };

  return {
    /** The manifest is parsed: the first rung holds (and is capped) until the estimate is usable. */
    onManifest(firstLevel) {
      write(desired ?? firstLevel);
    },

    /** A main fragment starts to load. */
    onFragLoading(frag) {
      flying = frag;
    },

    /** The fragment in flight is gone without loading (aborted for another level, or it failed). */
    onFragEnded() {
      flying = null;
    },

    /** A main fragment has loaded: its film counts for the run and its cost for the rung, then the next rung is written. */
    onFragLoaded(frag) {
      flying = null;
      const cost = costs.get(frag.level) ?? { bytes: 0, filmS: 0 };
      costs.set(frag.level, {
        bytes: cost.bytes + (frag.stats?.loaded ?? 0),
        filmS: cost.filmS + frag.duration,
      });
      mix = fragmentLanded(mix, frag.duration);
      // No timeupdate comes while the video waits or is paused, so a landing after 5 s searches too.
      if (due()) step();
      else decide();
    },

    /**
     * A seek: the film in hand has changed, so the search runs again now. hls.js keeps a fragment in flight on a seek
     * inside the buffer (and replaces it with FRAG_LOADING on one outside it), so `flying` stays until the next
     * FRAG_LOADING or landing, and only a level whose playlist is held is written now.
     */
    onSeeking() {
      watchDepth(clock());
      lastStepAt = clock();
      search();
      decide(true);
    },

    /** Before `recoverMediaError` reloads from the playhead: the rung it loads at is the gear's. */
    beforeRecover() {
      decide();
    },

    /** Every timeupdate: the depth is watched, and each 5 s the search runs and a write follows. */
    step,

    /** What the gear last chose, for the chart and the tests: the plan's pair and share, K and the level written. */
    snapshot() {
      const chosen = plan?.found.plan;
      return {
        level: desired,
        a: chosen?.a ?? null,
        b: chosen?.b ?? null,
        f: chosen?.f ?? null,
        floorTest: Boolean(chosen?.floorTest),
        kS: supply.keepS(),
        phase: mix.phase,
        depthCut: hls.config.maxMaxBufferLength < originalDepthS,
      };
    },
  };
}
