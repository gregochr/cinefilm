// A link paced second by second from a viewer run's own segment log (`segments.json`, written by `viewer.mjs` through
// `segments.mjs`): `--fragments` of drive.mjs (docs/engineering/buffer-led-rung-plan.md, step 0).
//
// A record's minute figure hides a single slow fragment: one 700 KB fragment that took 25 s among neighbours that took
// 2 s is one low second in sixty. Here each successful fragment's bytes are spread evenly over its own load window
// (from its start to its end, the wait for the first byte counted as the link being slow). A second's figure is the
// link's rate while it was loading: the bytes delivered in that second over the part of it during which any fragment
// was loading (the union of the fragments' spans, so overlapping fragments add their bytes but not their time), in
// kbit/s and never below 1. A second where none was loading (the player had a full buffer) takes the summed rate of the
// fragments in flight when the last one before it ended. The run's clock starts at the first fragment's start.
//
// A gap of more than 120 s with no fragment loading and no viewer sample (a laptop asleep) ends the trace there: the trace runs to that point, idle seconds filled as above.
//
// Pure arithmetic over made-up or real data; it reads no clock, and the file is read by `readFragments` only. A real
// log is never in the repository (it is public): the driver needs `--out-dir` for it as for `--record`.
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** A gap this long with nothing loading and no sample ends the trace. */
export const GAP_S = 120;
// A day of seconds: more is a damaged file, and would make an absurdly long array.
const MAX_SECONDS = 86400;

const isNumber = (value) => typeof value === 'number' && Number.isFinite(value);
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

// A fragment that arrived: finished with a 2xx answer, bytes and a time to its end.
const arrived = (s) => isObject(s) && s.failed !== true && s.canceled !== true && s.unfinished !== true
  && isNumber(s.startMs) && s.startMs >= 0 && isNumber(s.totalMs) && s.totalMs > 0 && isNumber(s.bytes) && s.bytes > 0
  && isNumber(s.status) && s.status >= 200 && s.status < 300;

// Where the first gap of more than `gapMs` begins (the end of everything before it, in ms from the origin), or null.
// Every entry with a start counts as loading from its start for its total time (a failed one too), a sample as a point.
function firstGap(segments, samples, origin, gapMs) {
  const spans = segments.filter((s) => isObject(s) && isNumber(s.startMs))
    .map((s) => [s.startMs - origin, s.startMs - origin + (isNumber(s.totalMs) && s.totalMs > 0 ? s.totalMs : 0)]);
  for (const at of samples) spans.push([at - origin, at - origin]);
  const live = spans.filter(([, end]) => end >= 0).sort((a, b) => a[0] - b[0]);
  let reach = 0;
  for (const [start, end] of live) {
    if (start - reach > gapMs) return reach;
    reach = Math.max(reach, end);
  }
  return null;
}

/**
 * The per-second trace of `segments` (the list of `segments.json`) as `{ trace: { stepMs: 1000, rates }, fragments,
 * stoppedAtS }`: `rates` the kbit/s of each second of the run, `fragments` how many were used and `stoppedAtS` the
 * length of the trace when a gap of more than `gapS` ended it (it runs to that second), or null. A second's figure is the
 * link's rate while it was loading: the bytes delivered in the second over the part of it during which any fragment was
 * loading, never rounded down to 0. A second with nothing loading takes the summed rate of the fragments in flight when
 * the last one before it ended. `samples` are the viewer's sample times (ms since 1970), which keep a quiet stretch from
 * counting as a gap. Throws when no fragment arrived or the run would be over a day long.
 */
export function fragmentTrace(segments, samples = [], { gapS = GAP_S } = {}) {
  const used = segments.filter(arrived).sort((a, b) => a.startMs - b.startMs);
  if (used.length === 0) throw new Error('no fragment in the file arrived: nothing to pace the link by');
  const origin = used[0].startMs;
  const stop = firstGap(segments, samples.filter(isNumber), origin, gapS * 1000);
  const windows = used
    .map((s) => ({ from: s.startMs - origin, to: s.startMs - origin + s.totalMs, bytes: s.bytes, rate: (s.bytes * 8) / s.totalMs }))
    .filter((w) => stop === null || w.from < stop);
  const seconds = Math.ceil((stop ?? Math.max(...windows.map((w) => w.to))) / 1000);
  if (seconds > MAX_SECONDS) throw new Error('the fragments span more than a day: the file is damaged');
  const kbit = new Array(seconds).fill(0);
  for (const { from, to, bytes } of windows) {
    for (let i = Math.floor(from / 1000); i < Math.min(seconds, Math.ceil(to / 1000)); i += 1) {
      const overlap = Math.min(to, (i + 1) * 1000) - Math.max(from, i * 1000);
      if (overlap > 0) kbit[i] += ((bytes * 8) / 1000) * (overlap / (to - from));
    }
  }
  const busy = busyMs(windows, seconds);
  const ends = windows.map((w) => w.to);
  const rates = kbit.map((bits, i) => {
    if (busy[i] > 0) return Math.max(1, Math.round(bits / (busy[i] / 1000)));
    const last = Math.max(...ends.filter((t) => t <= i * 1000));
    return Math.max(1, Math.round(rateBefore(windows, last)));
  });
  return { trace: { stepMs: 1000, rates }, fragments: windows.length, stoppedAtS: stop === null ? null : seconds };
}

// The summed rate (kbit/s) of the fragments in flight just before `t`: the link as the last of them saw it.
function rateBefore(windows, t) {
  return windows.filter((w) => w.from < t && w.to >= t).reduce((sum, w) => sum + w.rate, 0);
}

// The part of each second (ms) during which any window was loading: the union of their spans clipped to the second.
function busyMs(windows, seconds) {
  const spans = Array.from({ length: seconds }, () => []);
  for (const { from, to } of windows) {
    for (let i = Math.floor(from / 1000); i < Math.min(seconds, Math.ceil(to / 1000)); i += 1) {
      const lo = Math.max(from, i * 1000);
      const hi = Math.min(to, (i + 1) * 1000);
      if (hi > lo) spans[i].push([lo, hi]);
    }
  }
  return spans.map((list) => {
    let total = 0;
    let reach = -Infinity;
    for (const [lo, hi] of list.sort((a, b) => a[0] - b[0])) {
      total += Math.max(0, hi - Math.max(lo, reach));
      reach = Math.max(reach, hi);
    }
    return total;
  });
}

function readJson(path, what) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new Error(`${what} cannot be read as JSON`);
  }
}

/**
 * Reads a viewer run's `segments.json` at `path` (and the run's `samples.json` beside it, when there is one) and gives
 * `{ trace, notes }`: the per-second trace and what to tell on stdout (where a gap ended it, a missing `samples.json`).
 * Throws, saying nothing of the file's content, when it has no list of segments or no fragment arrived.
 */
export function readFragments(path) {
  const data = readJson(path, '--fragments');
  if (!isObject(data) || !Array.isArray(data.segments)) throw new Error('--fragments must be a viewer run\'s segments.json: a list under "segments"');
  const beside = join(dirname(path), 'samples.json');
  const samples = existsSync(beside) ? readJson(beside, 'the samples.json beside --fragments') : null;
  const times = Array.isArray(samples) ? samples.map((s) => s?.at) : [];
  const { trace, fragments, stoppedAtS } = fragmentTrace(data.segments, times);
  const notes = [`the link follows ${fragments} fragments over ${trace.rates.length} s`];
  if (stoppedAtS !== null) {
    notes.push(`the trace stops at run second ${stoppedAtS}: a gap of more than ${GAP_S} s with no fragment and no sample (a sleep)`);
  }
  if (!Array.isArray(samples)) notes.push(`no samples.json beside it: a gap is read from the fragments alone`);
  return { trace, notes };
}

/** The run's trace file, written beside its other results. */
export const TRACE_FILE = 'trace.json';

/**
 * Keeps a per-second trace (`{ stepMs, rates }`) in `dir` as `trace.json`; for a per-minute trace (a list) it removes the
 * file an earlier run of the same name left, so that `analyse.mjs` never reads the new run against the old run's rates.
 */
export function writeTrace(dir, trace) {
  if (Array.isArray(trace)) rmSync(join(dir, TRACE_FILE), { force: true });
  else writeFileSync(join(dir, TRACE_FILE), JSON.stringify(trace));
}
