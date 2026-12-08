// The gear, run offline over what a real journey's downloads managed (docs/engineering/gearing-plan.md, G5c): the
// train viewer's `segments.json` in, one line a minute out, saying what the player's own link estimate read for each
// rung and which rung (or pair of rungs, and in what mix) the gear would play. It is the player's own code
// (frontend/src/player: linkSupply.js, gear.js, gearMix.js, champagne.js), not a copy: only the inputs are made here.
//
//   node scripts/replay/gear-offline.mjs <segments.json> [--home] [--hold-s 120] [--film-left-s 7200]
//
// The file belongs to a real journey, so it must be outside any checkout (the repository is public); the output is
// minutes, rungs and kbit/s only, never a time of day, a place or an address.
//
// Method. Each download of the file is an attempt, as the engine reports one to `createLinkSupply`: a 2xx is
// 'completed' (wait = time to the first byte, transfer = the rest, bytes on the wire); a failed download that was not
// cancelled, or any non-2xx answer but a 503, is a 'failure' of 0 bytes whose whole time is wait; a cancelled one is a
// 'timeout' of 0 bytes (Chrome reports every abandon by the engine as cancelled: hls.js and bank-front timeouts, the
// safety net, a seek; its wait is the time to the first byte if there was one, else the whole time), which errs
// cautious, on the side opposite the re-bank's gate, as a train viewer rarely seeks; a 503 is left out. The attempts
// are replayed in start order on a clock driven from their own times: every 5 s step the attempts that have ended are
// recorded, the ones still running are the supply's in-flight list (a download unfinished at the file's end runs to
// it), then each rung's estimate, Now and the near term are read (`at`), the slump is advanced (`read`, at the rung
// last played) and K is `keepS()`. The film in hand h starts at `--hold-s`, grows by the film the played rungs fetch
// on Now's link (else the estimate's) and falls 1 s a second; fetching stops at the depth, and a fragment may carry h
// past it by less than one fragment, as in hls.js. A stall is the buffer running dry before the next fragment lands.
// The film's length is `--film-left-s`: the run ends when it has been watched, and nothing is fetched past it. The
// ladder is cut at the champagne base (480p) and K is at least 180 s on the train rules, which are on unless `--home`;
// the band keeps the pair in force in both. Besides the gear's columns, each minute lists Long's and Mid's W and B for
// each rung from the downloads made at that rung alone.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { champagneBase } from '../../frontend/src/player/champagne.js';
import {
  capLadder, depthPlan, fragmentWallS, horizonOf, pickWithBand, supplyAhead, trainKeepS,
} from '../../frontend/src/player/gear.js';
import { fragmentLanded, initialMix, mixFeasibility, nextRung } from '../../frontend/src/player/gearMix.js';
import { createLinkSupply, windowReadings } from '../../frontend/src/player/linkSupply.js';
import { assertOutsideCheckout } from './outside.mjs';
import { printable } from './text.mjs';
import { LADDERS, WIRE } from './trace.mjs';

/** The fragment's length in film seconds, and hls.js's depth for every rung: the rig's stand-in film and today's 480 s. */
export const FRAGMENT_S = 4;
export const DEPTH_S = 480;
export const STEP_S = 5;
const MAX_SEGMENTS = 100000;
const DEAD = { waitS: 0, kbps: 0 };
const EPS = 1e-9;

// The ladder of the player, lowest first: ids by `trace.mjs`'s rung codes 6 (the floor), 5, 4, 3 and 2, at their wire rates.
const RUNG_CODES = [['240p', 6, 240], ['360p', 5, 360], ['480p', 4, 480], ['720p', 3, 720], ['1080p', 2, 1080]];
const RUNGS = RUNG_CODES.map(([id, code]) => ({ id, deltaS: FRAGMENT_S, rateKbps: Math.round(LADDERS.current[code] * WIRE) }));
const CHAMPAGNE_INDEX = champagneBase(RUNG_CODES.map(([, , height]) => ({ height })));

const seconds = (ms) => ms / 1000;
const number = (v) => typeof v === 'number' && Number.isFinite(v);

// The first-byte time of a download in ms from its start, clamped to its length, or null when there is none.
const firstByteOf = (s, totalMs) => (number(s.ttfbMs) ? Math.min(Math.max(s.ttfbMs, 0), totalMs) : null);

// One download as an attempt for `createLinkSupply` (see the method above), or null when it is not one. `firstMs` is
// the first byte's time from the start (null: none came), `rung` the rung it was asked at.
function attemptOf(s) {
  if (s === null || typeof s !== 'object' || !number(s.startMs)) return null;
  const rung = typeof s.rung === 'string' ? s.rung : null;
  if (s.unfinished) {
    // Still running when the file was written: never an attempt that ended, in flight to the file's end.
    return { startMs: s.startMs, endMs: Infinity, waitS: 0, transferS: 0, bytes: 0, cause: 'unfinished', rung, firstMs: firstByteOf(s, Infinity) };
  }
  if (!number(s.totalMs) || s.totalMs <= 0) return null;
  const base = { startMs: s.startMs, endMs: s.startMs + s.totalMs, rung };
  const firstMs = firstByteOf(s, s.totalMs);
  if (s.canceled) {
    const waitMs = firstMs ?? s.totalMs;
    return { ...base, waitS: seconds(waitMs), transferS: seconds(s.totalMs - waitMs), bytes: 0, cause: 'timeout', firstMs };
  }
  const failure = { ...base, waitS: seconds(s.totalMs), transferS: 0, bytes: 0, cause: 'failure', firstMs: null };
  if (s.failed) return failure;
  if (!(s.status >= 200 && s.status < 600) || s.status === 503) return null;
  if (s.status >= 300) return failure;
  if (!number(s.bytes) || s.bytes <= 0) return null;
  const waitMs = firstMs ?? 0;
  return {
    ...base, waitS: seconds(waitMs), transferS: seconds(s.totalMs - waitMs), bytes: s.bytes, cause: 'completed', firstMs: firstMs ?? 0,
  };
}

// The attempts running at `t`, as the engine hands `createLinkSupply` its in-flight list (`hlsjsEngine.js`): a first
// byte once its time has passed, and the bytes of the transfer elapsed so far (only a download that finished is known).
function inFlightAt(attempts, t) {
  return attempts.filter((a) => a.startMs <= t && t < a.endMs).map((a) => {
    const first = a.firstMs !== null && t >= a.startMs + a.firstMs ? a.startMs + a.firstMs : 0;
    const span = a.endMs - first;
    const bytes = first > 0 && a.cause === 'completed' && span > 0 ? (a.bytes * (t - first)) / span : 0;
    return { startMs: a.startMs, firstMs: first, bytes };
  });
}

/**
 * The attempts of a `segments.json` text (`{ segments: [...] }`), in start order. Throws a fixed message, never a value
 * of the file.
 */
export function readSegments(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('the segments file cannot be read as JSON');
  }
  const list = parsed?.segments;
  if (!Array.isArray(list) || list.length > MAX_SEGMENTS) {
    throw new Error(`the segments file must hold a segments list of ${MAX_SEGMENTS} or fewer`);
  }
  return list.map(attemptOf).filter((a) => a !== null).sort((a, b) => a.startMs - b.startMs);
}

/**
 * What the gear does at each 5 s step, kept by minute (from the first attempt's start): `{ minute, links, kS, plan,
 * played, stall, hS }`. `links` is each rung's estimate (`{ waitS, kbps, source }`, the more cautious of Long and Mid at
 * that rung, or null with no attempt yet), `real` each rung's Long and Mid (`{ long, mid }`, each `{ waitS, kbps }` or null) from the downloads made at that rung alone, `plan` the search's `{ a, b, f }` as rung ids and share, `played` the film
 * seconds fetched in the minute at each rung id, `stall` whether the buffer ran dry in it (`stalledS` the seconds it stood still), `hS` the film in hand at its end.
 * Options: `train` (default true), `holdS` (h at the start), `filmLeftS`.
 */
export function offlineGear(attempts, { train = true, holdS = 120, filmLeftS = 7200 } = {}) {
  if (attempts.length === 0) return [];
  const first = attempts[0].startMs;
  // The file's end: the last download that ended (or began, when it is still running).
  const last = Math.max(...attempts.map((a) => (Number.isFinite(a.endMs) ? a.endMs : a.startMs)));
  let clockMs = first;
  const supply = createLinkSupply({ now: () => clockMs, inFlight: () => inFlightAt(attempts, clockMs) });
  const rungs = train ? capLadder(RUNGS, CHAMPAGNE_INDEX) : RUNGS;
  const byRung = new Map(RUNGS.map((rung) => [rung.id, []])); // evidence made at each rung, for the report only
  const depth = depthPlan({ depthS: DEPTH_S, bankS: null });
  let remaining = attempts;
  let mix = initialMix();
  let [hS, progressS, watchedS, current, playing] = [Math.min(holdS, filmLeftS), 0, 0, null, rungs[0]];
  const rows = [];
  let row = null;
  for (let t = first; t <= last + STEP_S * 1000; t += STEP_S * 1000) {
    clockMs = t;
    // Attempts that have ended by now, in start order (a long one waits for its own end, whatever minute it began in).
    const due = remaining.filter((attempt) => attempt.endMs <= t);
    remaining = remaining.filter((attempt) => attempt.endMs > t);
    for (const attempt of due) {
      supply.record(attempt);
      // A cancelled download has no byte count, so for the per-rung report it is its wait only: its transfer time with no
      // bytes would pull that rung's B down. The gear's own supply keeps the cautious timeout above.
      byRung.get(attempt.rung)?.push(attempt.cause === 'timeout' ? { ...attempt, transferS: 0 } : attempt);
    }
    // Film left to play: the film's length (`filmLeftS` at the start) less what has been watched. When none is left the film
    // is over and so is the run.
    const filmNowS = () => filmLeftS - watchedS;
    if (filmNowS() <= EPS) break;
    const minute = Math.floor((t - first) / 60000);
    if (row === null || row.minute !== minute) {
      row = { minute, links: {}, real: {}, kS: 0, plan: null, played: {}, stall: false, stalledS: 0, hS };
      rows.push(row);
    }
    const { slump } = supply.read(playing);
    const kS = trainKeepS(supply.keepS(), train);
    const planFilmS = filmNowS();
    const horizonS = horizonOf({ stretches: [], filmLeftS: planFilmS });
    const common = { hS, kS, filmLeftS: planFilmS, horizonS };
    const views = rungs.map((rung) => supply.at(rung));
    const ladder = rungs.map((rung, i) => {
      const estimate = views[i].estimate ? { waitS: views[i].estimate.waitS, kbps: views[i].estimate.kbps } : DEAD;
      const list = supplyAhead({
        estimate, now: views[i].now, nearTerm: views[i].nearTerm, slump, stretches: [], horizonS, filmLeftS: planFilmS, kS,
      });
      return { rung, depth, supply: list, estimate };
    });
    const found = pickWithBand({ ladder, current, ...common });
    const { a, b, f } = found.plan;
    current = { a, b };
    const pair = { a: rungs[a], b: rungs[b ?? a], f: b === null ? 0 : f, floor: Boolean(found.plan.floorTest) };
    const feasibleFor = mixFeasibility({ entryOf: (r) => ladder.find((l) => l.rung.id === r.id), lowest: ladder[0], ...common });
    // The step's wall seconds, landing by landing: fragments are fetched on the link now (else the estimate's) while h is under
    // the depth and film is left to fetch, and playback runs between them, so a buffer that runs dry before the next
    // fragment lands is a stall. What an earlier step left of a part-fetched fragment is kept to one fragment's wall time on
    // the link now (a slow spell's would otherwise buy a burst after it), and to nothing on a dead link.
    const link = views[a].now ?? views[a].estimate ?? DEAD;
    const advance = (dtS) => {
      const leftS = filmNowS();
      const playedS = Math.min(dtS, hS, leftS);
      watchedS += playedS;
      hS -= playedS;
      // Once the film has been played to its end the rest of the interval is not a stall; before that every second not played is.
      if (playedS < leftS - EPS && dtS - playedS > EPS) {
        row.stall = true;
        row.stalledS += dtS - playedS;
      }
    };
    let timeLeftS = STEP_S;
    for (;;) {
      if (hS >= DEPTH_S || hS >= filmNowS() - EPS) {
        progressS = 0;
        advance(timeLeftS);
        break;
      }
      const next = nextRung({ state: mix, pair, floorPassed: false, feasibleFor });
      const wallS = fragmentWallS(link, next.rung);
      if (!Number.isFinite(wallS)) {
        progressS = 0;
        advance(timeLeftS);
        break;
      }
      progressS = Math.min(progressS, wallS);
      if (wallS - progressS > timeLeftS) {
        progressS += timeLeftS;
        advance(timeLeftS);
        break;
      }
      advance(wallS - progressS);
      timeLeftS -= wallS - progressS;
      progressS = 0;
      const filmS = Math.min(FRAGMENT_S, filmNowS() - hS);
      mix = fragmentLanded(next.state, filmS);
      hS += filmS; // as hls.js does, h may pass the depth by less than a fragment: the check above bounds it
      playing = next.rung;
      row.played[next.rung.id] = (row.played[next.rung.id] ?? 0) + filmS;
    }
    row.hS = hS;
    row.kS = kS;
    row.plan = { a: rungs[a].id, b: b === null ? null : rungs[b].id, f };
    row.real = Object.fromEntries(rungs.map((rung) => [rung.id, byRung.get(rung.id).length === 0 ? null : windowReadings(byRung.get(rung.id))]));
    row.links = Object.fromEntries(rungs.map((rung, i) => {
      const e = views[i].estimate;
      return [rung.id, e ? { waitS: e.waitS, kbps: e.kbps, source: e.source } : null];
    }));
  }
  return rows;
}

const round = (n, places = 2) => Math.round(n * 10 ** places) / 10 ** places;

/** One line for a minute. */
export function formatMinute({ minute, kS, plan, played, stall, stalledS, hS, links, real = {} }) {
  const mix = Object.entries(played).map(([id, s]) => `${id} ${round(s, 1)}s`).join(', ') || 'nothing fetched';
  const pair = plan.b === null ? plan.a : `${plan.a}+${plan.b} f=${plan.f.toFixed(2)}`;
  const link = Object.entries(links)
    .map(([id, e]) => (e === null ? `${id} none` : `${id} ${Math.round(e.kbps)} kbit/s w${round(e.waitS)} ${e.source}`))
    .join('; ');
  const figure = (e) => (e === null ? 'none' : `${Math.round(e.kbps)} kbit/s w${round(e.waitS)}`);
  const own = Object.entries(real)
    .map(([id, e]) => (e === null ? `${id} none` : `${id} long ${figure(e.long)} mid ${figure(e.mid)}`))
    .join('; ');
  return `${String(minute).padStart(4)} K ${Math.round(kS)} h ${Math.round(hS)}  ${pair.padEnd(18)} ${mix}${stall ? `  STALL${typeof stalledS === 'number' ? ` ${round(stalledS, 1)}s` : ''}` : ''}  | ${link}  || ${own}`;
}

const NUMBER_OPTIONS = { 'hold-s': ['holdS', 0], 'film-left-s': ['filmLeftS', 1] };
const USAGE = 'usage: node scripts/replay/gear-offline.mjs <segments.json> [--home] [--hold-s N] [--film-left-s N]';

/** The arguments (without the program's own two): `{ path, options }`. Throws on any refusal. */
export function parseArgs(argv) {
  const options = { train: true };
  let path = null;
  let sawHome = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--home') {
      if (sawHome) throw new Error('--home was given twice');
      sawHome = true;
      options.train = false;
      continue;
    }
    if (!arg.startsWith('--')) {
      if (path !== null) throw new Error('give the segments file once');
      path = arg;
      continue;
    }
    const known = NUMBER_OPTIONS[arg.slice(2)];
    if (known === undefined) throw new Error(`unknown option ${printable(arg, 40)}`);
    const [key, least] = known;
    const value = argv[i + 1];
    if (options[key] !== undefined) throw new Error(`${arg} was given twice`);
    if (!/^\d{1,6}$/.test(value ?? '') || Number(value) < least) throw new Error(`${arg} must be a whole number, ${least} or more`);
    options[key] = Number(value);
    i += 1;
  }
  if (path === null) throw new Error(USAGE);
  return { path, options };
}

/** Runs it: the lines to print. Refuses a file inside a checkout before it opens it. */
export function run(argv, read = (path) => readFileSync(path, 'utf8')) {
  const { path, options } = parseArgs(argv);
  const outside = assertOutsideCheckout(path, 'the segments file');
  const rows = offlineGear(readSegments(read(outside)), options);
  if (rows.length === 0) throw new Error('the segments file holds no download that counts');
  return rows.map(formatMinute);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    for (const line of run(process.argv.slice(2))) console.log(line);
  } catch (error) {
    console.error(printable(error.message, 200));
    process.exitCode = 1;
  }
}
