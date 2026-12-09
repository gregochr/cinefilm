#!/usr/bin/env node
// The floor-speed kit's reader (docs/engineering/floor-rung-plan.md section 3, step 4): `node read.mjs plans.json times/`
// prints each run's speed and the gate's verdict. `plans.json` comes from the kit's command printer, `times/` from
// the run script. times/<run>/ holds (times are seconds on one clock, with a fraction):
//   launch    the time the run's ffmpeg was launched (one number)
//   exit      `<time> <exit code>`: when ffmpeg ended and the code it ended with (a seek run that the kit stops is
//             killed, so its code is not 0 and is ignored; it may have no exit file at all)
//   tainted   present (any content) when a foreign ffmpeg or ffprobe ran during the run
//   segments  one line per segment file seen, `<rung id> <segment number> <time it appeared>`; the floor rung's on a
//             whole-film run, every rung's on a seek run
// A segment is finished when the next one appears (as SessionManager decides it); the last at the process's exit. A
// whole-film run counts only with exit code 0 and every segment of its floor rung; a seek run that ends at its exit
// (it starts in the last segment) only with exit code 0 and that segment on every rung. Otherwise it is incomplete.
// Never from -progress. A tainted run is shown as such and gets no verdict.
// Exit code: 0 the gate passes, 1 it fails, 3 it cannot be decided (a run is tainted, missing or incomplete), 2 a bad
// argument or an unreadable plans.json.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// The gate (section 3): C's whole-film mean, as a multiple of real time, on every 8-bit H.264 film; on the
// software-decode film the lower of that and this share of today's own mean; the slowest window (of WINDOW_S seconds of
// film time) on every film; and, for every seek, C's first segment at most this many seconds slower than today's (the median is printed only).
export const MEAN_BAR = 4.0;
export const SOFTWARE_DECODE_SHARE = 0.95;
export const WINDOW_BAR = 2.0;
export const WINDOW_S = 120;
export const SEEK_TOLERANCE_S = 1.0;

const number = (text, what) => {
  const value = Number(text.trim());
  if (text.trim() === '' || !Number.isFinite(value)) throw new Error(`${what} is not a number: ${JSON.stringify(text.trim().slice(0, 40))}`);
  return value;
};

// `<time> <exit code>` from the exit file, or nulls when there is none.
function parseExit(text) {
  if (text === null) return { exit: null, exitCode: null };
  const [time, code, ...extra] = text.trim().split(/\s+/);
  if (code === undefined || extra.length > 0) throw new Error(`exit is not "<time> <exit code>": ${JSON.stringify(text.trim().slice(0, 40))}`);
  if (!/^\d+$/.test(code)) throw new Error(`exit code is not an integer: ${JSON.stringify(code.slice(0, 20))}`);
  return { exit: number(time, 'exit'), exitCode: Number(code) };
}

/**
 * Reads one run's folder under `timesDir`. Returns null when the run has no folder; otherwise
 * `{ launch, exit, exitCode, tainted, segments }`, `segments` being a Map from rung id to a Map from segment number to time. A
 * file that cannot be read gives `{ error }` instead.
 */
export function loadTimes(timesDir, run) {
  const dir = join(timesDir, run);
  if (!existsSync(dir)) return null;
  const read = (name) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8') : null);
  try {
    const launch = read('launch');
    const exit = read('exit');
    const segments = new Map();
    for (const line of (read('segments') ?? '').split('\n')) {
      if (line.trim() === '') continue;
      const [rung, n, time, ...extra] = line.trim().split(/\s+/);
      if (extra.length > 0 || time === undefined) throw new Error(`a segments line is not "<rung> <n> <time>": ${JSON.stringify(line.slice(0, 60))}`);
      if (!segments.has(rung)) segments.set(rung, new Map());
      const seen = segments.get(rung);
      const index = number(n, 'a segment number');
      if (seen.has(index)) throw new Error(`segment ${index} of ${rung} appears twice`);
      seen.set(index, number(time, 'a segment time'));
    }
    return {
      launch: launch === null ? null : number(launch, 'launch'),
      ...parseExit(exit),
      tainted: existsSync(join(dir, 'tainted')),
      segments,
    };
  } catch (error) {
    return { error: error.message };
  }
}

/** Seconds of film time at the end of each segment of a film (its cuts, then its duration). */
const segmentEnds = (film) => film.cuts.map((_, n) => (n + 1 < film.cuts.length ? film.cuts[n + 1] : film.durationMs) / 1000);

/**
 * The speed of a whole-film run from its floor rung's segments. The points are (film time, wall time) at the start (0,
 * launch) and where each segment finishes: when the next appears, the last at exit. Returns `{ mean, window }` (the
 * whole-film mean, and the slowest `WINDOW_S` of film time: from every point, to the first later point at least that
 * far on in film time; a film shorter than the window gives its mean), or `{ incomplete }` saying what is missing.
 */
export function wholeSpeed(film, run, times) {
  if (times.launch === null) return { incomplete: 'no launch time' };
  if (times.exit === null) return { incomplete: 'no exit time' };
  if (times.exitCode !== 0) return { incomplete: `ffmpeg failed (exit code ${times.exitCode})` };
  const appeared = times.segments.get(run.floorRung) ?? new Map();
  const ends = segmentEnds(film);
  for (let n = 0; n < ends.length; n++) {
    if (!appeared.has(n)) return { incomplete: `segment ${n} of ${run.floorRung} never appeared` };
  }
  const filmS = [0, ...ends];
  const wallS = [times.launch, ...ends.map((_, n) => (n + 1 < ends.length ? appeared.get(n + 1) : times.exit))];
  const speed = (i, j) => (filmS[j] - filmS[i]) / (wallS[j] - wallS[i]);
  const mean = speed(0, filmS.length - 1);
  let window = Infinity;
  for (let i = 0; i < filmS.length; i++) {
    const j = filmS.findIndex((t, k) => k > i && t - filmS[i] >= WINDOW_S);
    if (j !== -1) window = Math.min(window, speed(i, j));
  }
  return { mean, window: window === Infinity ? mean : window };
}

/**
 * Seconds from launch to the end of the first segment of a seek run: when every rung has its second segment (the next
 * after the one the run starts at). When the run starts at the film's last segment there is no second, so it is the
 * exit. Returns `{ seconds }` or `{ incomplete }`.
 */
export function firstSegment(film, run, times) {
  if (times.launch === null) return { incomplete: 'no launch time' };
  if (run.startSegment + 1 >= film.cuts.length) {
    if (times.exit === null) return { incomplete: 'no exit time' };
    if (times.exitCode !== 0) return { incomplete: `ffmpeg failed (exit code ${times.exitCode})` };
    for (const rung of run.rungs) {
      if (!times.segments.get(rung)?.has(run.startSegment)) return { incomplete: `segment ${run.startSegment} of ${rung} never appeared` };
    }
    return { seconds: times.exit - times.launch };
  }
  let last = -Infinity;
  for (const rung of run.rungs) {
    const at = times.segments.get(rung)?.get(run.startSegment + 1);
    if (at === undefined) return { incomplete: `segment ${run.startSegment + 1} of ${rung} never appeared` };
    last = Math.max(last, at);
  }
  return { seconds: last - times.launch };
}

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

/**
 * Measures every run of the plans against `times` (a function from a run name to what `loadTimes` returns). Returns
 * `{ runs }`, one entry per run: the plan's run plus `status` (`ok`, `tainted`, `missing`, `incomplete`), `why` for a
 * run that is not ok, and the measures (`mean` and `window` for a whole-film run, `seconds` for a seek run).
 */
export function measure(plans, timesOf) {
  const runs = plans.runs.map((run) => {
    const times = timesOf(run.run);
    if (times === null) return { ...run, status: 'missing', why: 'no times for this run' };
    if (times.error) return { ...run, status: 'incomplete', why: times.error };
    if (times.tainted) return { ...run, status: 'tainted', why: 'another ffmpeg or ffprobe ran during it' };
    const film = plans.films[run.film];
    const measured = run.kind === 'seek' ? firstSegment(film, run, times) : wholeSpeed(film, run, times);
    if (measured.incomplete !== undefined) return { ...run, status: 'incomplete', why: measured.incomplete };
    return { ...run, status: 'ok', ...measured };
  });
  return { runs };
}

/**
 * The gate (section 3's "Gate for C") over the measured runs: a list of `checks` (`{ name, verdict, detail }`, verdict
 * `pass`, `fail` or `none` when the runs needed are not ok) and `verdict`: `FAIL` if any check fails, else `INCOMPLETE`
 * if any run that the gate uses is not ok, else `PASS`. Only runs with `gate` true count.
 */
export function gate(plans, measured) {
  const find = (film, variant, kind, percent = null) => measured.runs.find((r) => r.film === film && r.variant === variant && r.kind === kind && (r.seekPercent ?? null) === percent);
  const checks = [];
  for (const label of Object.keys(plans.films)) {
    const film = plans.films[label];
    const c = find(label, 'c', 'whole');
    const today = find(label, 'today', 'whole');
    if (c === undefined || !c.gate) continue;
    let bar = MEAN_BAR;
    let barText = `${MEAN_BAR.toFixed(1)}x`;
    let needed = [c];
    if (!film.hardwareDecode) {
      needed = [c, today];
      if (today?.status === 'ok') {
        const share = SOFTWARE_DECODE_SHARE * today.mean;
        bar = Math.min(MEAN_BAR, share);
        barText = `${bar.toFixed(2)}x (the lower of ${MEAN_BAR.toFixed(1)}x and ${SOFTWARE_DECODE_SHARE * 100}% of today's ${today.mean.toFixed(2)}x)`;
      }
    }
    const meanKind = film.hardwareDecode ? '' : ' (software decode)';
    checks.push(needed.every((r) => r?.status === 'ok')
      ? { name: `${label} whole-film mean${meanKind}`, verdict: c.mean >= bar ? 'pass' : 'fail', detail: `${c.mean.toFixed(2)}x, bar ${barText}` }
      : { name: `${label} whole-film mean${meanKind}`, verdict: 'none', detail: 'a run it needs is not ok' });
    checks.push(c.status === 'ok'
      ? { name: `${label} slowest ${WINDOW_S} s window`, verdict: c.window >= WINDOW_BAR ? 'pass' : 'fail', detail: `${c.window.toFixed(2)}x, bar ${WINDOW_BAR.toFixed(1)}x` }
      : { name: `${label} slowest ${WINDOW_S} s window`, verdict: 'none', detail: 'the run is not ok' });
  }
  const pairs = [];
  for (const run of measured.runs) {
    if (run.kind !== 'seek' || run.variant !== 'c' || !run.gate) continue;
    const today = find(run.film, 'today', 'seek', run.seekPercent);
    if (run.status === 'ok' && today?.status === 'ok') pairs.push({ c: run.seconds, today: today.seconds });
  }
  if (pairs.length === 0) {
    if (measured.runs.some((r) => r.kind === 'seek' && r.gate)) checks.push({ name: 'first segment after a seek', verdict: 'none', detail: 'no seek has both its runs ok' });
  } else {
    const diffs = pairs.map((p) => p.c - p.today);
    const medianDiff = median(diffs);
    const worstDiff = Math.max(...diffs);
    checks.push({
      name: `first segment after a seek (${pairs.length} seeks)`,
      verdict: worstDiff <= SEEK_TOLERANCE_S ? 'pass' : 'fail',
      detail: `C minus today, seek by seek: median ${medianDiff.toFixed(2)} s (information), worst ${worstDiff.toFixed(2)} s, none may be over ${SEEK_TOLERANCE_S.toFixed(1)} s`,
    });
  }
  const gateRuns = measured.runs.filter((r) => r.gate);
  let verdict = 'PASS';
  if (checks.some((c) => c.verdict === 'fail')) verdict = 'FAIL';
  else if (checks.some((c) => c.verdict === 'none') || gateRuns.some((r) => r.status !== 'ok') || gateRuns.length === 0) verdict = 'INCOMPLETE';
  return { checks, verdict };
}

const speed = (value) => (value === undefined ? '-' : `${value.toFixed(2)}x`);
const seconds = (value) => (value === undefined ? '-' : `${value.toFixed(2)} s`);

/** The table and the verdict as text. */
export function format(measured, result) {
  const lines = ['Whole-film runs (speed as a multiple of real time, the floor rung)', ''];
  const whole = measured.runs.filter((r) => r.kind === 'whole');
  lines.push(`${'run'.padEnd(26)}${'mean'.padStart(9)}${`slowest ${WINDOW_S} s`.padStart(16)}  status`);
  for (const r of whole) {
    const note = r.status === 'ok' ? (r.gate ? '' : 'information only') : r.status === 'tainted' ? 'TAINTED, no verdict' : `${r.status}: ${r.why}`;
    lines.push(`${r.run.padEnd(26)}${speed(r.mean).padStart(9)}${speed(r.window).padStart(16)}  ${note}`);
  }
  const seeks = measured.runs.filter((r) => r.kind === 'seek');
  if (seeks.length > 0) {
    lines.push('', 'First segment after a seek (seconds from launch)', '');
    for (const r of seeks) {
      const note = r.status === 'ok' ? '' : r.status === 'tainted' ? 'TAINTED, no verdict' : `${r.status}: ${r.why}`;
      lines.push(`${r.run.padEnd(26)}${seconds(r.seconds).padStart(11)}  ${note}`);
    }
  }
  lines.push('', 'Gate for C');
  for (const check of result.checks) lines.push(`  ${check.verdict.toUpperCase().padEnd(5)} ${check.name}: ${check.detail}`);
  lines.push('', `Verdict: ${result.verdict}`);
  return lines.join('\n');
}

const EXIT = { PASS: 0, FAIL: 1, INCOMPLETE: 3 };

/** Reads the two arguments, prints, and returns the exit code. */
export function main(argv, out = (text) => process.stdout.write(`${text}\n`), err = (text) => process.stderr.write(`${text}\n`)) {
  if (argv.length !== 2) {
    err('usage: node read.mjs plans.json times/');
    return 2;
  }
  let plans;
  try {
    plans = JSON.parse(readFileSync(argv[0], 'utf8'));
    if (typeof plans.films !== 'object' || plans.films === null || !Array.isArray(plans.runs)) throw new Error('it has no "films" and "runs"');
  } catch (error) {
    err(`cannot read ${argv[0]}: ${error.message}`);
    return 2;
  }
  const measured = measure(plans, (run) => loadTimes(argv[1], run));
  const result = gate(plans, measured);
  out(format(measured, result));
  return EXIT[result.verdict];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
