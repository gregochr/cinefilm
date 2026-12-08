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
// cancelled, or any non-2xx answer but a 503, is a 'failure' of 0 bytes whose whole time is wait; a cancelled one, an
// unfinished one and a 503 are left out. The attempts are replayed in start order on a clock driven from their own
// times: every 5 s step the attempts that have ended are recorded, then each rung's estimate, Now and the near term
// are read (`at`), the slump is advanced (`read`, at the rung last played) and K is `keepS()`. The film in hand h
// starts at `--hold-s`, grows by the film the played rungs fetch on Now's link (else the estimate's) and falls 1 s a
// second, capped at the depth; a stall is h reaching 0. Train rules are on unless `--home`: the ladder is cut at the
// champagne base (480p), K is at least 180 s, and the band keeps the pair in force.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { champagneBase } from '../../frontend/src/player/champagne.js';
import {
  capLadder, depthPlan, fragmentWallS, horizonOf, pickWithBand, supplyAhead, trainKeepS,
} from '../../frontend/src/player/gear.js';
import { fragmentLanded, initialMix, mixFeasibility, nextRung } from '../../frontend/src/player/gearMix.js';
import { createLinkSupply } from '../../frontend/src/player/linkSupply.js';
import { assertOutsideCheckout } from './outside.mjs';
import { printable } from './text.mjs';
import { LADDERS, WIRE } from './trace.mjs';

/** The fragment's length in film seconds, and hls.js's depth for every rung: the rig's stand-in film and today's 480 s. */
export const FRAGMENT_S = 4;
export const DEPTH_S = 480;
export const STEP_S = 5;
const MAX_SEGMENTS = 100000;
const DEAD = { waitS: 0, kbps: 0 };

// The ladder of the player, lowest first: ids by `trace.mjs`'s rung codes 6 (the floor), 5, 4, 3 and 2, at their wire rates.
const RUNG_CODES = [['240p', 6, 240], ['360p', 5, 360], ['480p', 4, 480], ['720p', 3, 720], ['1080p', 2, 1080]];
const RUNGS = RUNG_CODES.map(([id, code]) => ({ id, deltaS: FRAGMENT_S, rateKbps: Math.round(LADDERS.current[code] * WIRE) }));
const CHAMPAGNE_INDEX = champagneBase(RUNG_CODES.map(([, , height]) => ({ height })));

const seconds = (ms) => ms / 1000;
const number = (v) => typeof v === 'number' && Number.isFinite(v);

// One download as an attempt for `createLinkSupply`, or null when it is not evidence (see the method above).
function attemptOf(s) {
  if (s === null || typeof s !== 'object' || s.unfinished || s.canceled) return null;
  if (!number(s.startMs) || !number(s.totalMs) || s.totalMs <= 0) return null;
  const base = { startMs: s.startMs, endMs: s.startMs + s.totalMs };
  const failure = { ...base, waitS: seconds(s.totalMs), transferS: 0, bytes: 0, cause: 'failure' };
  if (s.failed) return failure;
  if (!(s.status >= 200 && s.status < 600) || s.status === 503) return null;
  if (s.status >= 300) return failure;
  if (!number(s.bytes) || s.bytes <= 0) return null;
  const waitMs = number(s.ttfbMs) ? Math.min(Math.max(s.ttfbMs, 0), s.totalMs) : 0;
  return { ...base, waitS: seconds(waitMs), transferS: seconds(s.totalMs - waitMs), bytes: s.bytes, cause: 'completed' };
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
 * that rung, or null with no attempt yet), `plan` the search's `{ a, b, f }` as rung ids and share, `played` the film
 * seconds fetched in the minute at each rung id, `stall` whether h reached 0 in it, `hS` the film in hand at its end.
 * Options: `train` (default true), `holdS` (h at the start), `filmLeftS`.
 */
export function offlineGear(attempts, { train = true, holdS = 120, filmLeftS = 7200 } = {}) {
  if (attempts.length === 0) return [];
  const first = attempts[0].startMs;
  const last = Math.max(...attempts.map((a) => a.endMs));
  let clockMs = first;
  const supply = createLinkSupply({ now: () => clockMs });
  const rungs = train ? RUNGS.slice(0, CHAMPAGNE_INDEX + 1) : RUNGS;
  const depth = depthPlan({ depthS: DEPTH_S, bankS: null });
  let remaining = attempts;
  let mix = initialMix();
  let [hS, budgetS, current, playing] = [holdS, 0, null, rungs[0]];
  const rows = [];
  let row = null;
  for (let t = first; t <= last + STEP_S * 1000; t += STEP_S * 1000) {
    clockMs = t;
    // Attempts that have ended by now, in start order (a long one waits for its own end, whatever minute it began in).
    const due = remaining.filter((attempt) => attempt.endMs <= t);
    remaining = remaining.filter((attempt) => attempt.endMs > t);
    for (const attempt of due) supply.record(attempt);
    const minute = Math.floor((t - first) / 60000);
    if (row === null || row.minute !== minute) {
      row = { minute, links: {}, kS: 0, plan: null, played: {}, stall: false, hS };
      rows.push(row);
    }
    const { slump } = supply.read(playing);
    const kS = trainKeepS(supply.keepS(), train);
    const horizonS = horizonOf({ stretches: [], filmLeftS });
    const common = { hS, kS, filmLeftS, horizonS };
    const views = rungs.map((rung) => supply.at(rung));
    const ladder = rungs.map((rung, i) => {
      const estimate = views[i].estimate ? { waitS: views[i].estimate.waitS, kbps: views[i].estimate.kbps } : DEAD;
      const list = supplyAhead({
        estimate, now: views[i].now, nearTerm: views[i].nearTerm, slump, stretches: [], horizonS, filmLeftS, kS,
      });
      return { rung, depth, supply: list, estimate };
    });
    const found = pickWithBand({ ladder, current, ...common });
    const { a, b, f } = found.plan;
    current = { a, b };
    const pair = { a: rungs[a], b: rungs[b ?? a], f: b === null ? 0 : f, floor: Boolean(found.plan.floorTest) };
    const feasibleFor = mixFeasibility({ entryOf: (r) => ladder.find((l) => l.rung.id === r.id), lowest: ladder[0], ...common });
    // Fetching: this step's wall seconds buy fragments on the link now (else the estimate's), while h is under the depth.
    const link = views[a].now ?? views[a].estimate ?? DEAD;
    budgetS += STEP_S;
    for (;;) {
      if (hS >= DEPTH_S) {
        budgetS = 0;
        break;
      }
      const next = nextRung({ state: mix, pair, floorPassed: false, feasibleFor });
      const wallS = fragmentWallS(link, next.rung);
      if (!(wallS <= budgetS)) break;
      budgetS -= wallS;
      mix = fragmentLanded(next.state, FRAGMENT_S);
      hS = Math.min(DEPTH_S, hS + FRAGMENT_S);
      playing = next.rung;
      row.played[next.rung.id] = (row.played[next.rung.id] ?? 0) + FRAGMENT_S;
    }
    hS -= STEP_S;
    if (hS <= 0) {
      row.stall = true;
      hS = 0;
    }
    row.hS = hS;
    row.kS = kS;
    row.plan = { a: rungs[a].id, b: b === null ? null : rungs[b].id, f };
    row.links = Object.fromEntries(rungs.map((rung, i) => {
      const e = views[i].estimate;
      return [rung.id, e ? { waitS: e.waitS, kbps: e.kbps, source: e.source } : null];
    }));
  }
  return rows;
}

const round = (n, places = 2) => Math.round(n * 10 ** places) / 10 ** places;

/** One line for a minute. */
export function formatMinute({ minute, kS, plan, played, stall, hS, links }) {
  const mix = Object.entries(played).map(([id, s]) => `${id} ${s}s`).join(', ') || 'nothing fetched';
  const pair = plan.b === null ? plan.a : `${plan.a}+${plan.b} f=${plan.f.toFixed(2)}`;
  const link = Object.entries(links)
    .map(([id, e]) => (e === null ? `${id} none` : `${id} ${Math.round(e.kbps)} kbit/s w${round(e.waitS)} ${e.source}`))
    .join('; ');
  return `${String(minute).padStart(4)} K ${Math.round(kS)} h ${Math.round(hS)}  ${pair.padEnd(18)} ${mix}${stall ? '  STALL' : ''}  | ${link}`;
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
