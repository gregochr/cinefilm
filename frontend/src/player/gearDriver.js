// The gear in the engine, bank off (docs/engineering/gearing-plan.md, decisions 4 to 6 and 10; G4a1). Every 5 s it
// searches for the plan (`gear.js`) on the link estimate (`linkSupply.js`), and at each fragment it asks the mix
// (`gearMix.js`) which rung the next fragment is fetched at, then writes that rung as hls.js's manual level and its cap.
// It writes only where hls.js takes a level with nothing in flight to disturb: at the manifest, when a fragment has
// loaded (before `doTickIdle` sizes the depth from the level), at a step with no fragment in flight, on a seek and
// before a media-error recovery. Never inside a write of its own (a write fires LEVEL_SWITCHING at once), and never
// while the bank is on (G4b). The engine wires the events; this holds the state. Pure of the DOM: `video` is read for
// the playhead and the duration only. The safety net (decision 8, G4a2) is here too: its entry and exit, Now's branches
// when the estimate cannot speak, and the abandon of a fragment too slow for the film in hand. With the bank on (G4b,
// decision 7) the gear writes neither level nor cap: the rung it chooses goes to the front (`bankRung`), the bank's
// need is worked out here (`bankAnswer`), and the release writes the gear's level (`onBankRelease`).
import { champagneBase } from './champagne.js';
import {
  capLadder,
  depthPlan,
  evaluateRung,
  floorUpperIndex,
  frontNeedS,
  hlsDepthS,
  horizonOf,
  neededStep,
  pickWithBand,
  pickWithCut,
  requiredCurve,
  simulate,
  supplyAhead,
  trainState,
} from './gear.js';
import { fragmentLanded, initialMix, mixFeasibility, nextRung } from './gearMix.js';
import {
  SAFETY_EXIT_S,
  SAFETY_S,
  abandonPays,
  abandonRemainingS,
  abandonTarget,
  OWN_RATE_FLOOR_KBPS,
  OWN_RATE_MIN_S,
  forcedEntry,
  nowBranch,
  slowForAbandon,
  under45At,
} from './gearSafety.js';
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
 * from now; empty with none). `abandon(frag)` gives up the fragment in flight (the engine marks its attempt, aborts it
 * and tells hls.js, which asks again at the level written); `markAbandon(frag)` marks its attempt as abandoned alone,
 * for the abort hls.js makes itself when the playlist of the level written arrives.
 * The bank (G4b): `bankOn()` says whether it is on; while it is, `bankRung(level)` is told each rung the gear chooses
 * (the engine steers the front to it), `bankFlight()` gives the front's own segment fetch in flight as a fragment
 * (`{ sn, level, duration, stats }`, null with none) and `bankAbandon({ sn, level, flying })` restarts the front at
 * `level` (`flying` hls.js's own fragment in flight or null; the engine aborts it only when it waits on that fetch).
 * `bankSOf(index)` is the bank's capacity in film seconds at level `index` (null where the bank keeps none) and
 * `leadS()` the time before the bank can cover hls.js's buffer: they make the search's depth bank-aware.
 */
export function createGearDriver({
  hls,
  video,
  memory,
  clock,
  renditions,
  filmAheadS,
  stretches,
  abandon = () => {},
  markAbandon = () => {},
  bankOn = () => false,
  bankRung = () => {},
  bankFlight = () => null,
  bankAbandon = () => {},
  bankSOf = () => null,
  leadS = () => 0,
}) {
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
  let capped = false; // the train cap stands (a stretch list was handed in, or the place answer)
  // The safety net: entered under SAFETY_S of film in hand, left at SAFETY_EXIT_S once the estimate is usable and the
  // search found a rung, feasible or not.
  let inNet = false;
  let planned = false; // a plan has stood with the film in hand back at SAFETY_EXIT_S since a start, a seek or a reconnect
  let lastPlan = null; // the last plan that stood: { atMs, under45AtS, slackS }; null from a start, seek or reconnect
  let safetyDrops = 0; // entries into the net from a planned state
  let forcedSafety = 0; // of them, those the plan's own path predicted
  let lastFrontNeedS = 0; // the bank's front need at the last `bankAnswer`, for the next search's depth
  let needed = { needed: false, quietSteps: 0 }; // the bank's need with its hysteresis (decision 7), one step each answer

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
      bankS: bankSOf(index), // the bank's capacity in film seconds at a banked rung (null above 480p, or off the bank)
    };
  };

  // A rung's measured cost: the bytes and film seconds fetched at it, from hls.js's own landings and the front's.
  const addCost = (index, bytes, filmS) => {
    const cost = costs.get(index) ?? { bytes: 0, filmS: 0 };
    costs.set(index, { bytes: cost.bytes + bytes, filmS: cost.filmS + filmS });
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
    if (bankOn()) {
      // The bank's manual level is `holdBankLevelAt`'s: the gear acts through the front's rung alone.
      pendingWrite = false;
      bankRung(level);
      return;
    }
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
    capped = train.capped;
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
        // A banked rung with a stretch in view: hls.js's depth until the bank can cover its buffer (L), then the larger of
        // that and the front need, at most the bank's (decision 4). The front need is the last step's (`bankAnswer`
        // works it out from the plan this search makes: using this step's would be a loop). With no stretch in view the
        // depth plan ignores it.
        depth: depthPlan(rung, {
          stretchInView: list.length > 0,
          leadS: list.length > 0 ? leadS() : 0,
          frontNeedS: lastFrontNeedS,
        }),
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
    // No stretch in view: the engine does not ask `bankAnswer` for a front need, so the last one is cleared here, else the
    // first search after a stretch comes back would plan on it.
    if (list.length === 0) lastFrontNeedS = 0;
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
    // What the net reads at its next entry: where the lowest rung's own path first crosses SAFETY_S, and the slack a
    // planned rung may sit under it (one fragment's wall time, a pair's the larger of its two).
    const lowSim = simulate({ ...ladder[0], hS: common.hS, filmLeftS, horizonS });
    lastPlan = {
      atMs: clock(),
      under45AtS: under45At({ sim: lowSim, hS: common.hS, horizonS }),
      slackS: found.plan.evaluation.wS,
    };
  };

  // Now's branches (decision 8) on Now's film gain at each level: the net's own choice, for when the plan cannot make it.
  const nowGains = () => hls.levels.map((_, index) => supply.at(rungOf(index)).now?.gamma ?? 0);
  const branchLevel = () =>
    nowBranch({
      gains: nowGains(),
      floorUpper: floorUpperIndex(hls.levels.map((_, index) => ({ rung: { id: idOf(index) } }))),
      candidates: capped ? champagneBase(hls.levels) + 1 : hls.levels.length,
    });

  // What the gear would write now, `{ level, state }` (`state` the mix after it, null for the net's own choice), or null
  // when the rung stands. The plan chooses, through the mix. With the estimate unusable the gear holds its rung unless
  // Now's in-flight reading cannot fill it or the net is in force, when Now's branches choose; they choose too when the
  // search found no rung at all (the depth cut with nothing usable).
  const choose = () => {
    if (!plan) {
      if (!hls.levels?.length) return null;
      const held = desired ?? Math.max(0, hls.loadLevel);
      if (supply.at(rungOf(held)).now === null) return null;
      return inNet || nowGains()[held] < 1 ? { level: branchLevel(), state: null } : null;
    }
    if (plan.found.safetyNet) return { level: branchLevel(), state: null };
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
    return { level, state: answer.state };
  };

  // The rung for the next fragment, from the plan and the film in hand now, and its write. `heldOnly` writes only a level
  // whose playlist hls.js holds (after a seek: a level written with none loaded aborts the fragment in flight when its
  // playlist arrives, `stream-controller.ts:644-652`); otherwise the landing writes it.
  const decide = (heldOnly = false) => {
    const pick = choose();
    if (pick === null) return;
    // A level not written is not played: the mix moves on only with the write (else a run would count film fetched at
    // another rung).
    if (heldOnly && !bankOn() && !hls.levels[pick.level].details) return;
    if (pick.state) mix = pick.state;
    write(pick.level);
  };

  // The net's entry and exit (decision 8), from the film in hand and the last search. Never in the last SAFETY_S of the
  // film. An entry is counted only from a planned state, and is forced when the last plan's own path predicted it.
  const watchNet = () => {
    const hS = filmAheadS();
    if (filmLeftNow() <= SAFETY_S) {
      inNet = false;
      return;
    }
    if (!inNet && hS < SAFETY_S) {
      inNet = true;
      if (planned) {
        safetyDrops += 1;
        const sinceS = (clock() - lastPlan?.atMs) / 1000;
        if (lastPlan && forcedEntry({ sinceS, ...lastPlan })) forcedSafety += 1;
      }
    } else if (hS >= SAFETY_EXIT_S && plan) {
      if (!inNet) planned = true;
      // Left once the estimate is usable and the search found a rung, feasible or not (decision 8).
      else if (!plan.found.safetyNet) {
        inNet = false;
        planned = true;
      }
    }
  };

  // The abandon (decision 8): a fragment in flight for 4 s or more, above the rung the net or the plan would choose now,
  // is given up when its expected remaining time exceeds the film in hand less 20 s. It goes to the highest rung at or
  // under that one whose playlist hls.js holds (after the abort `doTickIdle` would wait on an unloaded playlist on the
  // same bad link); with none held only the level is written, and hls.js's own load of that playlist aborts the fragment.
  const abandonIfSlow = () => {
    // With the bank on the fragment in flight is the front's own segment fetch (what hls.js waits on, or fetched ahead of
    // it); with none, hls.js's (waiting on a boundary copy).
    const frag = (bankOn() ? bankFlight() : null) ?? flying;
    const start = frag?.stats?.loading?.start;
    if (!frag || !(start > 0)) return;
    const { stats } = frag;
    // hls.js's own guards (`abr-controller.ts:265-268`): a fragment that is whole, or already aborted (a seek out of the
    // buffer aborts it with no event of ours), is left alone.
    if (stats.aborted || (stats.loaded > 0 && stats.loaded === stats.total)) return;
    const ageS = (clock() - start) / 1000;
    const rung = rungOf(frag.level);
    const totalKbit =
      stats.total > 0 ? (stats.total * 8) / 1000 : (frag.duration || rung.deltaS) * rung.rateKbps;
    const reading = supply.abandonReading();
    const firstMs = stats.loading.first;
    if (firstMs > 0 && clock() - firstMs >= OWN_RATE_MIN_S * 1000) {
      // kbit/s since its first byte, floored: with nothing loaded the transfer is a trickle, not unmeasured
      const ownKbps = ((stats.loaded ?? 0) * 8) / (clock() - firstMs);
      reading.ownKbps = Math.max(ownKbps, OWN_RATE_FLOOR_KBPS);
    }
    const remainingS = abandonRemainingS({
      ageS,
      begun: stats.loading.first > 0,
      reading,
      leftKbit: totalKbit - ((stats.loaded ?? 0) * 8) / 1000,
    });
    if (!slowForAbandon({ ageS, remainingS, hS: filmAheadS() })) return;
    const pick = choose();
    if (pick === null || pick.level >= frag.level) return;
    const held = (index) => Boolean(hls.levels[index].details);
    const target = abandonTarget({ safety: pick.level, held });
    const toRung = rungOf(target < 0 ? pick.level : target);
    if (!abandonPays({ remainingS, reading, targetKbit: toRung.deltaS * toRung.rateKbps })) return;
    if (target < 0) {
      // Bank on: only the front's rung, for its next fetch; a restart would end hls.js's wait with a timeout.
      if (!bankOn()) markAbandon(frag); // hls.js aborts the fragment itself when the playlist arrives: that abort is the abandon's
      write(pick.level);
      return;
    }
    write(target); // the mix is not moved: the landing after it decides again, from the state it has
    if (bankOn()) {
      bankAbandon({ sn: frag.sn, level: target, flying });
      return;
    }
    flying = null;
    abandon(frag);
  };

  const due = () => lastStepAt === null || clock() - lastStepAt >= GEAR_STEP_MS;

  const step = () => {
    const t = clock();
    watchDepth(t);
    watchNet(); // before the search, which replaces the plan an entry is judged on
    const inFlight = flying !== null || (bankOn() && bankFlight() !== null);
    if (!due()) {
      if (pendingWrite && flying === null) decide();
      else if (inFlight) abandonIfSlow();
      return;
    }
    lastStepAt = t;
    search();
    // The bank's rung is steered whatever is in flight: nothing is written to hls.js.
    if (flying === null || bankOn()) decide();
    if (inFlight) abandonIfSlow();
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
      addCost(frag.level, frag.stats?.loaded ?? 0, frag.duration);
      mix = fragmentLanded(mix, frag.duration);
      watchNet();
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
      planned = false; // the film in hand is the seek's, not the plan's
      lastPlan = null;
      watchDepth(clock());
      lastStepAt = clock();
      search();
      decide(true);
    },

    /** The loading restarts after a fatal network error (the reconnect): the film in hand is no longer the plan's. */
    onRestart() {
      planned = false;
      lastPlan = null;
      plan = null; // the plan before the break is not the one the film in hand now was fetched on
    },

    /**
     * The bank's front has fetched `filmS` of film in order (the mix counts the front's film while the bank is on, not
     * hls.js's answers): the run advances and the rung for the next fetch goes to the front.
     */
    onBankFetched(filmS, rungId, bytes) {
      const index = hls.levels.findIndex((_, i) => idOf(i) === rungId);
      if (index >= 0) addCost(index, bytes, filmS); // the rung's measured cost, whichever rung the mix is on
      // A run never counts film fetched at another rung (the front is locked from rising for a minute).
      if (rungId === idOf(desired ?? 0)) mix = fragmentLanded(mix, filmS);
      watchNet();
      // As after hls.js's own landing: a landing after 5 s searches too.
      if (due()) step();
      else decide();
    },

    /** The bank's curve step: the gear's own step first when it is due, so a paused or stalled video's need is current. */
    refresh() {
      step(); // which does nothing more than the timeupdate's when it is not due
    },

    /**
     * The bank has turned off and hls.js is on its own level again: the gear's level and cap are written, never -1
     * (the plan's rung, else the one it last chose), when hls.js holds that level's playlist.
     */
    onBankRelease() {
      const pick = choose();
      const level = pick?.level ?? desired ?? 0;
      // A level whose playlist hls.js does not hold is not written now (its load would abort hls.js's fragment in
      // flight): the bank's manual level stands and the next landing writes it, as after a seek.
      if (!hls.levels[level].details) return;
      if (pick?.state) mix = pick.state;
      write(level);
    },

    /** A new bank episode starts: the need's hysteresis starts clean. */
    resetNeeded() {
      needed = { needed: false, quietSteps: 0 };
      lastFrontNeedS = 0;
    },

    /**
     * The bank's answer for this step (decision 7), `{ needed, requiredS, frontNeedS, rungId }`, or null while the
     * estimate is unusable (the step counts for nothing): R at r* over the view against hls.js's depth at the plan's
     * rung (a pair's the smaller), the front's need R at the next stretch's start, and the rung the gear plays now.
     * Call it once a step: the hysteresis counts its calls.
     */
    bankAnswer() {
      if (!plan) return null;
      const { found, ladder, common } = plan;
      const curve = requiredCurve({
        plan: found.plan,
        ladder,
        filmLeftS: common.filmLeftS,
        horizonS: common.horizonS,
      });
      const { a, b } = found.plan;
      // hls.js's own depth at the plan's rung (a pair's the smaller), not the bank-aware one the search plans with.
      const depthS = Math.min(ladder[a].rung.depthS, ladder[b ?? a].rung.depthS);
      needed = neededStep({ requiredS: curve.maxS, depthS, previous: needed });
      lastFrontNeedS = frontNeedS({ curve, stretches: stretches() });
      return {
        needed: needed.needed,
        requiredS: curve.maxS,
        frontNeedS: lastFrontNeedS,
        rungId: idOf(desired ?? Math.max(0, hls.loadLevel)),
      };
    },

    /** Before `recoverMediaError` reloads from the playhead: the rung it loads at is the gear's. */
    beforeRecover() {
      decide();
    },

    /** Every timeupdate: the depth is watched, and each 5 s the search runs and a write follows. */
    step,

    /** The level the gear last chose (the front's rung while the bank is on). */
    level: () => desired,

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
        // The keep now (decision 5): K' on a depth-cut plan, else K; at least the net's own, at most the film left.
        keepS: Math.min(
          Math.max(SAFETY_S, chosen?.evaluation?.kS ?? supply.keepS()),
          filmLeftNow(),
        ),
        // r* in kbit/s, the plan's rate (a pair's mixed rate); null with no plan (an unusable estimate).
        rateKbps: chosen?.rateKbps ?? null,
        phase: mix.phase,
        safety: inNet,
        safetyDrops,
        forcedSafety,
        under45AtS: lastPlan?.under45AtS ?? null,
        slackS: lastPlan?.slackS ?? null,
        depthCut: hls.config.maxMaxBufferLength < originalDepthS,
      };
    },
  };
}
