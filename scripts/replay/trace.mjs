// The link of the 12 November journey, one figure a minute, rebuilt from the playback-health record.
//
// Method. The record's minute rows are [minute, median kbit/s of the speed samples, rung played, ms the picture
// moved, ms stalled]. It was made under the old rules: a two-minute buffer, a 360p floor.
//
//  - A minute with 5 s or more stalled (and at least 50 s spent moving or stalled, so not a paused one): the
//    buffer was empty, so what played is what arrived. The link carried (seconds moved / 60) x the wire rate of
//    the rung played. Nothing moved means nothing arrived: 0.
//  - A clean minute: the median of the speed samples taken in it. That overstates what a film gets, because a
//    sample times a segment from its first byte and leaves out the wait before it, so two traces are made:
//    "sampled" takes clean minutes at the sampled figure, "cautious" at 0.6 of it.
//  - A clean minute with no sample (nothing was fetched: the buffer was full) takes the lower of its neighbours.
//  - Minutes the record has no row for (the film was paused or over) take the lower of their neighbours too.
//
// Wire rates of the old ladder: video plus audio, plus 8% (WIRE) for the MPEG-TS wrapping (360p: 600 + 96 kbit/s
// gives about 750 on the wire, the figure train-link-plan.md uses).
//
// Run: node scripts/replay/trace.mjs    prints both traces and the check on the six bad spells; writes no file
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const RECORD_PATH = join(HERE, 'record', 'train-2026-11-12.json');
/** What the MPEG-TS wrapping adds to a segment's bitrate: the weight of a segment, and of a stalled minute's film. */
export const WIRE = 1.08;
// Rung codes in the record (`RUNG_CODES` in frontend/src/player/health.js) -> kbit/s of video plus audio, by the ladder the
// viewing played on. A record names no ladder (it carries the rung codes and ids, no rates), so the caller says which.
//  - '2026-11-12': the ladder of the bundled record, before the 240p floor of #123 (66cd1232, 12 Nov 23:58): code 6 was
//    the 240p top rung, 400 kbit/s of video and 96 of audio (Ladder.java's TOP_240, Rung.LOW_AUDIO_BITRATE).
//  - 'current': the ladder since then: code 6 is the floor, 250 kbit/s of video and 64 of audio (Rung.FLOOR_*); code 7,
//    the 352p id, is the floor at the same rates (no ladder era of its own).
// Codes 2 to 5 are the same in both (Ladder.java's TOP_1080, TOP_720, TOP_480 and TOP_360 plus their rungs' audio). The
// '2026-11-12' figures are pinned to what the code was then; a test reads the Java for 'current' only. Code 1, the copied
// original, is not in the tables: its rate is the film's own (Ladder.rungs: the file's average bitrate, or 5 Mbit/s when
// unknown), which a record does not carry. See `originalKbps` below.
const CODES_2_TO_5 = { 2: 5128, 3: 2628, 4: 1128, 5: 696 };
export const LADDERS = Object.freeze({
  '2026-11-12': Object.freeze({ ...CODES_2_TO_5, 6: 496 }),
  current: Object.freeze({ ...CODES_2_TO_5, 6: 314, 7: 314 }),
});
/**
 * What the original rung weighs in the bundled record's trace: the rig's stand-in film's own source, 10 Mbit/s, plus 128
 * kbit/s of audio. The bundled record was made on that film's real rate being close to it; for a record from outside it is
 * not known, and `buildTrace` is given `originalKbps: null`.
 */
export const STAND_IN_ORIGINAL_KBPS = 10128;
/** The ladder of the bundled record. */
export const BUNDLED_LADDER = '2026-11-12';
export const CAUTIOUS_FACTOR = 0.6;

/**
 * The seed of the jittery trace: the same constant every run, so two builds of the player meet the same link
 * (docs/engineering/gearing-plan.md, G5c). Changing it changes every hotel replay's link.
 */
export const JITTER_SEED = 20261208;

// A small seeded generator (mulberry32): a number from 0 up to but not including 1 each call, the same for a seed.
function seeded(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A jittery link, one figure a minute: each minute a rate drawn evenly from `kbps x (1 - spread)` to `kbps x (1 +
 * spread)`, rounded to whole kbit/s, from `seed`. `kbps` a whole number from 1, `spread` from 0 to under 1.
 */
export function jitterTrace({ kbps, spread, minutes, seed = JITTER_SEED }) {
  if (!Number.isInteger(kbps) || kbps < 1) throw new Error('the jitter rate must be a whole number of kbit/s, 1 or more');
  if (!(spread >= 0 && spread < 1)) throw new Error('the jitter spread must be from 0 to under 1');
  if (!Number.isInteger(minutes) || minutes < 1) throw new Error('the jitter trace needs a whole number of minutes, 1 or more');
  const next = seeded(seed);
  const low = kbps * (1 - spread);
  const high = kbps * (1 + spread);
  return Array.from({ length: minutes }, () => Math.round(low + next() * (high - low)));
}
// The six bad spells, as record minutes (first, last).
export const SPELLS = [[5, 7], [12, 23], [27, 37], [52, 61], [81, 85], [100, 110]];

const STALLED_MS = 5000;
const AWAKE_MS = 50000;

/**
 * The record in a file (by default the repository's own, of 12 November): its `startedAt` must be a time and
 * `report.minutes` a list of rows that begin with five numbers. Throws a fixed message, never a value of the file: a
 * record given with `--record` is a real journey's.
 */
export function loadRecord(path = RECORD_PATH) {
  let record;
  try {
    record = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new Error('the record cannot be read as JSON');
  }
  const rows = record?.report?.minutes;
  const row = (r) => Array.isArray(r) && r.length >= 5 && Number.isInteger(r[0]) && r[0] >= 0 && r.slice(1, 5).every((v) => v === null || Number.isFinite(v));
  if (typeof record?.startedAt !== 'string' || !Number.isFinite(Date.parse(record.startedAt))
    || !Array.isArray(rows) || rows.length === 0 || !rows.every(row)) {
    throw new Error('the record is not in the shape the replay reads: startedAt and report.minutes');
  }
  return record;
}

/** The record's rows by minute number. */
export function rowsByMinute(record) {
  return new Map(record.report.minutes.map((row) => [row[0], row]));
}

// One row's figure in kbit/s, or null when it has none ("the lower of the neighbours" then fills it).
function figureOf(row, cleanFactor, ladder, originalKbps) {
  if (!row) return null;
  const [, kbps, rung, moved, stalled] = row;
  // "What played is what arrived" only holds for a minute the film spent trying to play: one that was mostly
  // paused (minute 111, the stop for the AirPods) is read from its samples like a clean one.
  if (stalled >= STALLED_MS && moved + stalled >= AWAKE_MS) {
    if (moved === 0) return 0; // nothing moved means nothing arrived, on whatever rung and whatever its rate
    const rate = rung === 1 ? originalKbps : (ladder[rung] ?? ladder[5]);
    if (rate === null) return null; // the original of a film whose rate is not known: filled from the neighbours
    const wire = rate * WIRE;
    return Math.round((moved / 60000) * wire);
  }
  return kbps > 0 ? Math.round(kbps * cleanFactor) : null;
}

// The nearest figure from minute `from` in steps of `step`, or null when there is none that way.
function nearest(figures, from, step) {
  for (let i = from; i >= 0 && i < figures.length; i += step) {
    if (figures[i] !== null) return figures[i];
  }
  return null;
}

// Fills the gaps from the nearest minutes that have a figure, taking the lower.
function fillGaps(figures) {
  return figures.map((value, n) => {
    if (value !== null) return value;
    const known = [nearest(figures, n - 1, -1), nearest(figures, n + 1, 1)].filter((v) => v !== null);
    return Math.min(...known);
  });
}

/** kbit/s for every minute from 0 to the record's last, by the method above. */
export function buildTrace(record, { cleanFactor = 1, ladder = BUNDLED_LADDER, originalKbps = STAND_IN_ORIGINAL_KBPS } = {}) {
  if (!Object.hasOwn(LADDERS, ladder)) throw new Error(`the ladder must be one of ${Object.keys(LADDERS).join(', ')}`);
  const rates = LADDERS[ladder];
  const rows = rowsByMinute(record);
  const last = Math.max(...rows.keys());
  const figures = [];
  for (let n = 0; n <= last; n += 1) figures.push(figureOf(rows.get(n), cleanFactor, rates, originalKbps));
  // With no minute to fill from, a trace would be a dead link the record never showed.
  if (figures.every((figure) => figure === null)) throw new Error('no minute of the record has a figure for the link');
  return fillGaps(figures);
}

export function traces(record = loadRecord(), ladder = BUNDLED_LADDER, originalKbps = STAND_IN_ORIGINAL_KBPS) {
  return {
    sampled: buildTrace(record, { cleanFactor: 1, ladder, originalKbps }),
    cautious: buildTrace(record, { cleanFactor: CAUTIOUS_FACTOR, ladder, originalKbps }),
  };
}

export function spellAverage(trace) {
  let sum = 0;
  let count = 0;
  for (const [first, last] of SPELLS) {
    for (let n = first; n <= last; n += 1) {
      sum += trace[n];
      count += 1;
    }
  }
  return sum / count;
}

export function clockOf(record, minute) {
  const start = new Date(record.startedAt).getTime();
  return new Date(start + minute * 60000).toISOString().slice(11, 19);
}

function printTraces() {
  const record = loadRecord();
  const both = traces(record);
  const rows = rowsByMinute(record);
  console.log('minute clock     moved stalled sampled  ->  sampled-trace cautious-trace (kbit/s)');
  both.sampled.forEach((value, n) => {
    const row = rows.get(n);
    const moved = row ? Math.round(row[3] / 1000) : '-';
    const stalled = row ? Math.round(row[4] / 1000) : '-';
    const sampled = row ? row[1] : '-';
    const left = `${String(n).padStart(4)}   ${clockOf(record, n)} ${String(moved).padStart(5)}`;
    console.log(`${left} ${String(stalled).padStart(7)} ${String(sampled).padStart(7)}      ${String(value).padStart(8)} ${String(both.cautious[n]).padStart(8)}`);
  });
  for (const [name, trace] of Object.entries(both)) {
    const mean = trace.reduce((a, b) => a + b, 0) / trace.length;
    console.log(`${name}: mean ${Math.round(mean)} kbit/s over ${trace.length} minutes; inside the six spells ${Math.round(spellAverage(trace))} kbit/s (expected about 300)`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) printTraces();
