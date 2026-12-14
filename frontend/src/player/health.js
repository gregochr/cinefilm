// The playback-health counter: how one viewing went, as totals. Pure: no DOM, no React, no timers. The clock is
// injected (`now`, in ms), so every figure is exact in a test. Plan: docs/engineering/playback-health-plan.md.

/** Moving time is credited no further than this long after the last heartbeat that moved the playhead. */
export const BEAT_GRACE_MS = 1500;
/** A single step longer than this is taken to be a sleep and counts for nothing. */
export const MAX_STEP_MS = 150000;
export const MAX_MINUTES = 360;
/** Most stretches the look-ahead's record lists; the server refuses more (HealthRules.MAX_STRETCHES). */
export const MAX_STRETCHES = 50;
export const MAX_SAMPLES = 4000;
export const MAX_NUMBER = 2000000000;
/** The bank states, in the order of the code a `minutes` row carries (curveStep.js BANK_STATES): 0 off, 1 armed, 2 on, 3 turning off. */
const BANK_STATE_CODES = ['off', 'armed', 'on', 'turningOff'];

const MINUTE_MS = 60000;
const MAX_USER_AGENT = 300;
const MAX_OPERATOR = 100;
const ENVIRONMENTS = new Set(['home', 'train', 'away', 'unknown']);
const SCREEN_PATTERN = /^\d{1,5}x\d{1,5}$/;
/**
 * The code of each rung in a `minutes` row (0 means none was known); `state/playbackChart.js` reads it back. A row
 * has ten figures: [minute, median kbit/s, rung played, ms moved, ms stalled, seconds ahead, rung fetched, r* (0 for
 * none), the look-ahead curve's ceiling (a rung code, 0 for none), the bank state (0 off, 1 armed, 2 on, 3 turning off)].
 * Older records have rows of five, seven or eight figures.
 */
export const RUNG_CODES = {
  original: 1,
  '1080p': 2,
  '720p': 3,
  '480p': 4,
  '360p': 5,
  '240p': 6,
  '352p': 7,
};

/** A whole number from 0 to MAX_NUMBER; anything that is not a number is 0. */
function whole(value) {
  const n = Number(value);
  if (Number.isNaN(n)) return 0;
  return Math.min(MAX_NUMBER, Math.max(0, Math.round(n)));
}

const wholeOrNull = (value) => (value === null ? null : whole(value));

/** Nearest-rank percentile (`pct` a whole number from 1 to 100) of sorted values, or null with none. */
function percentile(sorted, pct) {
  if (sorted.length === 0) return null;
  return sorted[Math.ceil((pct * sorted.length) / 100) - 1];
}

const sortedCopy = (values) => [...values].sort((a, b) => a - b);

export function createHealth({ now, openedAt, editionId, client = {} }) {
  let last = openedAt; // the time of the last advance
  let changes = 0; // raised whenever anything a report shows changes (see version())
  let seq = 0;

  // The state the time between two calls is credited by. The picture counts as moving from playing() until
  // something stops it, but only while the playhead advances (see BEAT_GRACE_MS) and no seek the viewer asked
  // for is waiting: that wait is seek wait, not watched time.
  let moving = false;
  let stalled = false;
  let seekOpen = false;
  let reloading = false;
  let reconnectingNow = false;
  let lastBeatAt = openedAt; // moving is only ever true after playing(), which sets it
  let lastPosition = null;
  let startPositionMs = null; // the first finite position a beat saw
  let endPositionMs = null; // the latest one
  let waitingForViewer = false; // the browser refused to start the film: waiting for the viewer to press play
  let startingMs = 0; // time before the first frame, less the wait for the viewer and any sleep
  let stallCurrentMs = 0;
  let first = false;

  // The report's own fields.
  let environmentName = 'unknown';
  let operator = null;
  let latencyMs = null;
  let engineKind = null;
  let qualityId = 'auto';
  let autoplayRefused = false;
  let startupMs = null;
  let watchedMs = 0;
  let stallCount = 0;
  let stallMs = 0;
  let longestStallMs = 0;
  let seekCount = 0;
  let seekWaitMs = 0;
  let reloadCount = 0;
  let reloadMs = 0;
  let reconnectCount = 0;
  let reconnectMs = 0;
  let recoveries = 0;
  let fellBackToDirect = false;
  let stepsDown = 0;
  let stepsUp = 0;
  let netErrors = 0;
  let timeouts = 0;
  let rebanksStarted = 0;
  let rebanksDone = 0;
  let rebanksUndone = 0;
  let marksForgotten = 0;
  let heldUpgradePasses = 0; // upgrade passes started over the held film (held-film upgrade plan)
  let heldUpgradedMs = 0; // film ms whose held copy a better one replaced
  // The short player buffer's record (short-buffer-plan.md, "The record").
  let shortBufferMs = 0; // playback ms with hls.js's depth lowered
  let releaseAheadMinS = null; // the least film (s) hls.js had ahead at a bank release with the option on; null with none
  let depthReducedByHls = 0; // hls.js buffer-full reductions met when raising the depth
  // The train look-ahead's record (train-lookahead-plan.md, 5b). Nothing here says where: SECURITY.md rule 7.
  const lookaheadMinuteSet = new Set(); // the minutes (minuteOf, as `minutes`) in which the look-ahead held an input
  let lookaheadStretches = []; // { needS, aheadS, rung } of each stretch reached, at most MAX_STRETCHES
  let stretchBegun = false; // the last input said its stretch had begun
  let bankRungChanges = 0;
  let bankBypassRequests = 0;
  // The gear's record (gearing-plan.md, decision 12): null until the gear's first input, so a playback on today's rules
  // sends none.
  let safetyDrops = null;
  let forcedSafety = null;
  let samples = [];
  const rungMs = new Map();
  let lastCeiling = 0; // the last curve step's ceiling (a rung code) and bank state, which a new minute starts from
  let lastBank = 0;
  const minutes = new Map(); // minute -> { moved, stalled, samples, rung, ahead, fetched }
  let rungId = null;
  let rungHeight = null;
  let fetchingId = null; // the rung hls.js is fetching, which runs ahead of the one on screen

  const changed = () => {
    changes += 1;
  };

  /** The entry of minute `n`, or null when the cap on minutes is reached. */
  const minuteEntry = (n) => {
    let entry = minutes.get(n);
    if (!entry) {
      if (minutes.size >= MAX_MINUTES) return null;
      entry = {
        moved: 0,
        stalled: 0,
        samples: [],
        rung: 0,
        ahead: 0,
        fetched: 0,
        rate: 0,
        ceiling: lastCeiling,
        bank: lastBank,
      };
      minutes.set(n, entry);
    }
    return entry;
  };

  const minuteOf = (t) => Math.max(0, Math.floor((t - openedAt) / MINUTE_MS));

  /** Adds the time from `from` to `to` to `field` of each minute it covers (at most four: it is under 150 s). */
  const credit = (from, to, field) => {
    // Whichever kind of time it is, the minute is coded by the rung being played.
    for (let n = minuteOf(from); n <= minuteOf(to); n += 1) {
      const ms =
        Math.min(to, openedAt + (n + 1) * MINUTE_MS) - Math.max(from, openedAt + n * MINUTE_MS);
      const entry = ms > 0 ? minuteEntry(n) : null;
      if (entry) {
        entry[field] += ms;
        entry.rung = RUNG_CODES[rungId] ?? 0;
        entry.fetched = RUNG_CODES[fetchingId] ?? 0;
      }
    }
  };

  const advance = () => {
    const t = now();
    const dt = t - last;
    const from = last;
    last = t;
    if (!(dt > 0) || dt > MAX_STEP_MS) return t;
    // Start-up is counted like everything else, so a sleep is not in it. The step that ends at the first frame
    // counts (first is set after this runs); the step that ends at play() after a refusal does not.
    if (!first && !waitingForViewer) startingMs += dt;
    if (moving && !seekOpen) {
      const to = Math.min(t, lastBeatAt + BEAT_GRACE_MS);
      if (to > from) {
        watchedMs += to - from;
        if (rungId !== null) rungMs.set(rungId, (rungMs.get(rungId) ?? 0) + (to - from));
        credit(from, to, 'moved');
        changed();
      }
    }
    if (stalled) {
      stallMs += dt;
      stallCurrentMs += dt;
      longestStallMs = Math.max(longestStallMs, stallCurrentMs);
      credit(from, t, 'stalled');
      changed();
    }
    if (seekOpen) {
      seekWaitMs += dt;
      changed();
    }
    if (reloading) {
      reloadMs += dt;
      changed();
    }
    if (reconnectingNow) {
      reconnectMs += dt;
      changed();
    }
    return t;
  };

  const endStall = () => {
    stalled = false;
    stallCurrentMs = 0;
  };

  const heightDirection = (id, height) => {
    if (qualityId !== 'auto' || rungId === id) return;
    if (!Number.isFinite(height) || !Number.isFinite(rungHeight)) return;
    if (height < rungHeight) stepsDown += 1;
    else if (height > rungHeight) stepsUp += 1;
    else return;
    changed();
  };

  const minuteRows = () =>
    [...minutes.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([n, m]) => [
        n,
        whole(percentile(sortedCopy(m.samples), 50) ?? 0),
        m.rung,
        whole(m.moved),
        whole(m.stalled),
        whole(m.ahead),
        m.fetched,
        whole(m.rate), // 0 is none
        m.ceiling,
        m.bank,
      ]);

  const build = (t) => {
    const sorted = sortedCopy(samples);
    const rungs = {};
    for (const [id, ms] of rungMs) rungs[id] = whole(ms);
    const screen = SCREEN_PATTERN.test(String(client.screen)) ? String(client.screen) : '0x0';
    return {
      seq,
      editionId: whole(editionId),
      elapsedMs: whole(t - openedAt),
      environment: ENVIRONMENTS.has(environmentName) ? environmentName : 'unknown',
      operator: typeof operator === 'string' ? operator.slice(0, MAX_OPERATOR) : null,
      latencyMs: wholeOrNull(latencyMs),
      engine: engineKind,
      quality: qualityId,
      autoplayRefused,
      startupMs: wholeOrNull(startupMs),
      watchedMs: whole(watchedMs),
      stallCount: whole(stallCount),
      stallMs: whole(stallMs),
      longestStallMs: whole(longestStallMs),
      seekCount: whole(seekCount),
      seekWaitMs: whole(seekWaitMs),
      reloadCount: whole(reloadCount),
      reloadMs: whole(reloadMs),
      reconnectCount: whole(reconnectCount),
      reconnectMs: whole(reconnectMs),
      recoveries: whole(recoveries),
      fellBack: fellBackToDirect,
      stepsDown: whole(stepsDown),
      stepsUp: whole(stepsUp),
      netErrors: whole(netErrors),
      timeouts: whole(timeouts),
      rebanksStarted: whole(rebanksStarted),
      rebanksDone: whole(rebanksDone),
      rebanksUndone: whole(rebanksUndone),
      marksForgotten: whole(marksForgotten),
      heldUpgradePasses: whole(heldUpgradePasses),
      heldUpgradedMs: whole(heldUpgradedMs),
      shortBufferMs: whole(shortBufferMs),
      releaseAheadMinS: wholeOrNull(releaseAheadMinS),
      depthReducedByHls: whole(depthReducedByHls),
      lookaheadMinutes: whole(lookaheadMinuteSet.size),
      lookaheadStretches: lookaheadStretches.map((s) => ({
        needS: whole(s.needS),
        aheadS: whole(s.aheadS),
        rung: Object.hasOwn(RUNG_CODES, s.rung) ? s.rung : null,
      })),
      bankRungChanges: whole(bankRungChanges),
      bankBypassRequests: whole(bankBypassRequests),
      safetyDrops: wholeOrNull(safetyDrops),
      forcedSafety: wholeOrNull(forcedSafety),
      kbpsLow: wholeOrNull(percentile(sorted, 10)),
      kbpsMedian: wholeOrNull(percentile(sorted, 50)),
      kbpsHigh: wholeOrNull(percentile(sorted, 90)),
      kbpsSamples: whole(samples.length),
      startPositionMs,
      endPositionMs,
      rungMs: rungs,
      minutes: minuteRows(),
      client: {
        userAgent: String(client.userAgent ?? '').slice(0, MAX_USER_AGENT),
        screen,
        cores: Number.isFinite(client.cores) ? whole(client.cores) : null,
        touch: client.touch === true,
      },
    };
  };

  return {
    play() {
      advance();
      waitingForViewer = false;
    },
    playRefused() {
      advance();
      if (first) return;
      if (!autoplayRefused) {
        autoplayRefused = true;
        changed();
      }
      waitingForViewer = true;
    },
    playing() {
      const t = advance();
      if (!first) {
        first = true;
        waitingForViewer = false;
        startupMs = startingMs;
        changed();
      }
      moving = true;
      lastBeatAt = t;
      endStall();
      seekOpen = false;
      reloading = false;
    },
    canPlay(paused) {
      advance();
      if (reloading && paused) reloading = false;
    },
    paused() {
      advance();
      moving = false;
      endStall();
    },
    waiting() {
      advance();
      if (!first || reloading) return;
      moving = false;
      if (seekOpen || stalled) return;
      stalled = true;
      stallCount += 1;
      changed();
    },
    // A seek the viewer made with the player's own controls (seekTo calls this).
    seek() {
      advance();
      if (!first || reloading) return;
      seekCount += 1;
      seekOpen = true;
      endStall();
      changed();
    },
    // The element's `seeking` event: a seek made outside the player's controls (Safari's native scrubber in
    // fullscreen, the system's media keys on a direct-played file). Not counted twice for a seek seek() has
    // already opened, and never on hls.js, which sets currentTime itself and so fires this event too.
    seeking() {
      advance();
      if (!first || reloading || seekOpen || engineKind === 'hlsjs') return;
      seekCount += 1;
      seekOpen = true;
      endStall();
      changed();
    },
    seeked() {
      const t = advance();
      // The wait is over and the picture goes on: the next beat interval starts now, not at a stale beat.
      if (seekOpen && moving) lastBeatAt = t;
      seekOpen = false;
    },
    ended() {
      advance();
      moving = false;
      endStall();
    },
    sourceChanged() {
      advance();
      if (!first) return;
      moving = false;
      endStall();
      seekOpen = false;
      if (!reloading) {
        reloading = true;
        reloadCount += 1;
        changed();
      }
    },
    beat(positionMs, aheadS) {
      const t = advance();
      if (Number.isFinite(aheadS) && aheadS >= 0) {
        const entry = minuteEntry(minuteOf(t));
        if (entry) entry.ahead = aheadS;
      }
      if (Number.isFinite(positionMs)) {
        // Whole ms; the server joins viewings by where this one picked up (a 400 for a negative figure).
        endPositionMs = whole(positionMs);
        if (startPositionMs === null) startPositionMs = endPositionMs;
      }
      if (!Number.isFinite(positionMs) || positionMs === lastPosition) return;
      lastPosition = positionMs;
      lastBeatAt = t;
    },
    rung(id, height) {
      advance();
      heightDirection(id, height);
      rungId = id;
      rungHeight = Number.isFinite(height) ? height : null;
    },
    // The rung hls.js has started to fetch. Not a change of the report by itself: minutes carry it.
    fetching(id) {
      advance();
      fetchingId = id;
    },
    quality(id) {
      advance();
      if (qualityId === id) return;
      qualityId = id;
      // A new choice is not an automatic step: the next rung starts from nothing.
      rungHeight = null;
      changed();
    },
    engine(kind) {
      advance();
      if (engineKind === kind) return;
      engineKind = kind;
      // Only hls.js fetches a rung. Not cleared for 'hlsjs': it is reported after hls.js may have named its first.
      if (kind !== 'hlsjs') fetchingId = null;
      changed();
    },
    environment(value = {}) {
      advance();
      const next = value.environment ?? 'unknown';
      const nextOperator = value.operator ?? null;
      const nextLatency = value.latencyMs ?? null;
      if (next === environmentName && nextOperator === operator && nextLatency === latencyMs)
        return;
      environmentName = next;
      operator = nextOperator;
      latencyMs = nextLatency;
      changed();
    },
    reconnecting(on) {
      advance();
      const next = Boolean(on);
      if (next === reconnectingNow) return;
      reconnectingNow = next;
      if (!next) return;
      reconnectCount += 1;
      changed();
    },
    recovered() {
      // Counted when the rebuild begins: the expired session is the event, whether or not a new one can be made.
      advance();
      recoveries += 1;
      changed();
    },
    fellBack() {
      advance();
      if (fellBackToDirect) return;
      fellBackToDirect = true;
      changed();
    },
    networkError({ timeout } = {}) {
      advance();
      if (timeout) timeouts += 1;
      else netErrors += 1;
      changed();
    },
    // What the stuck-rung and re-bank rules did, as totals of the playback: 'started', 'done' or 'undone' (a
    // re-bank is started and then done or undone; one still under way when the playback ends is neither, so
    // started may exceed done + undone by one), and the marks forgotten in a sweep.
    rebank(kind) {
      advance();
      if (kind === 'started') rebanksStarted += 1;
      else if (kind === 'done') rebanksDone += 1;
      else if (kind === 'undone') rebanksUndone += 1;
      else return;
      changed();
    },
    marksForgotten(n) {
      advance();
      if (!(n > 0)) return;
      marksForgotten += n;
      changed();
    },
    // An upgrade pass began over film the in-browser bank already holds.
    heldUpgradeStarted() {
      advance();
      heldUpgradePasses += 1;
      changed();
    },
    // `ms` of film had its held copy replaced by a better one; anything but a finite number from 0 is ignored.
    heldUpgraded(ms) {
      advance();
      if (!Number.isFinite(ms) || ms < 0) return;
      heldUpgradedMs += Math.round(ms);
      changed();
    },
    // `ms` of playback passed with hls.js's depth lowered; anything but a finite number from 0 is ignored.
    shortBufferPlayed(ms) {
      advance();
      if (!Number.isFinite(ms) || ms < 0) return;
      shortBufferMs += Math.round(ms);
      changed();
    },
    // The film hls.js had ahead (s) at a bank release while the short-buffer option was on: the record keeps the least.
    // Anything but a finite number from 0 is ignored; a figure that rounds to the one kept changes nothing.
    releaseAhead(s) {
      advance();
      if (!Number.isFinite(s) || s < 0) return;
      const rounded = Math.round(s);
      if (releaseAheadMinS !== null && rounded >= releaseAheadMinS) return;
      releaseAheadMinS = rounded;
      changed();
    },
    // hls.js reduced the depth itself (buffer full) when the engine raised it: kept, counted.
    depthReducedByHls() {
      advance();
      depthReducedByHls += 1;
      changed();
    },
    // The look-ahead held an input (not null, so fresh and unlapsed) just now: the minute counts, once, as the
    // minutes of the record do (whole minutes from the start of the playback). Capped like `minutes`. `begun` says
    // its stretch has begun; a stretch is reached when that turns true after an input where it was not, across the
    // whole playback (an engine rebuilt inside a stretch is handed the same input and adds nothing), and
    // `describe()` then gives { needS, aheadS, rung } for the list, at most MAX_STRETCHES (the first ones).
    lookaheadHeld(begun = false, describe) {
      const n = minuteOf(advance());
      let moved = false;
      if (!lookaheadMinuteSet.has(n) && lookaheadMinuteSet.size < MAX_MINUTES) {
        lookaheadMinuteSet.add(n);
        moved = true;
      }
      if (!begun) stretchBegun = false;
      else if (!stretchBegun) {
        stretchBegun = true;
        if (lookaheadStretches.length < MAX_STRETCHES && typeof describe === 'function') {
          lookaheadStretches = [...lookaheadStretches, describe() ?? {}];
          moved = true;
        }
      }
      if (moved) changed();
    },
    // The bank's rung changed while the bank was on.
    bankRungChanged() {
      advance();
      bankRungChanges += 1;
      changed();
    },
    // A media request reached the server through hls.js's own loader while the bank was on (it should be 0).
    bankBypassed() {
      advance();
      bankBypassRequests += 1;
      changed();
    },
    // The gear's step: `safetyDrops` and `forcedSafety` are the entries into the safety net since the last call, and
    // `rateKbps` is r* now (null with no plan, which leaves the minute's last r* as it was).
    gear({ safetyDrops: drops = 0, forcedSafety: forced = 0, rateKbps = null } = {}) {
      const n = minuteOf(advance());
      let moved = safetyDrops === null;
      safetyDrops = (safetyDrops ?? 0) + Math.max(0, drops);
      forcedSafety = (forcedSafety ?? 0) + Math.max(0, forced);
      if (drops > 0 || forced > 0) moved = true;
      if (rateKbps > 0) {
        const entry = minuteEntry(n);
        if (entry && entry.rate !== rateKbps) {
          entry.rate = rateKbps;
          moved = true;
        }
      }
      if (moved) changed();
    },
    // The look-ahead curve's step: `ceilingId` is the rung the curve caps at (null for no ceiling) and `bankState` one
    // of the four states of curveStep.js. A step comes every 5 s, paused or not, so it never makes a row of its own: it
    // updates the minute's row when there is one, and a row made later starts from the last step. A minute that has
    // seen no step writes 0 and 0.
    curve(ceilingId, bankState) {
      const n = minuteOf(advance());
      lastCeiling = RUNG_CODES[ceilingId] ?? 0;
      lastBank = Math.max(0, BANK_STATE_CODES.indexOf(bankState));
      const entry = minutes.get(n);
      if (!entry || (entry.ceiling === lastCeiling && entry.bank === lastBank)) return;
      entry.ceiling = lastCeiling;
      entry.bank = lastBank;
      changed();
    },
    throughput(kbps) {
      const t = advance();
      if (!Number.isFinite(kbps) || kbps <= 0) return;
      samples = [...samples, kbps].slice(-MAX_SAMPLES);
      const entry = minuteEntry(minuteOf(t));
      if (entry) {
        entry.samples = [...entry.samples, kbps].slice(-MAX_SAMPLES);
        entry.fetched = RUNG_CODES[fetchingId] ?? 0;
      }
      changed();
    },
    started: () => first,
    version() {
      advance();
      return changes;
    },
    snapshot() {
      const t = advance();
      seq += 1;
      return { report: build(t), version: changes };
    },
  };
}
