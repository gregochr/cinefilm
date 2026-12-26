// Checks a finished replay and measures what its summary does not show.
//
//   node scripts/replay/analyse.mjs <run name> [<the folder of --out-dir>]
//
// 1. Was the run sound? The sampling cadence, the samples that were not playing, the playhead against the wall
//    clock, and what the stand-in delivered against the trace. A stall with film in hand, or a playhead that
//    falls behind the clock outside a stall, means the machine was too busy and the run proves nothing.
// 2. Gaps of over 30 s in which no segment was being fetched (the player had as much as it wanted).
// 3. The six bad spells: the buffer going in, its lowest point (the least of the five-second samples taken in it),
//    seconds stalled beside 12 November. A spell is compared whole or not at all: one that cannot be compared whole is
//    listed with the reason it was left out.
// 4. What the screen showed against the link, the rungs beside 12 November, the bytes fetched.
//
// The sums are exported functions over a run's data (what the driver wrote to scripts/replay/out/<name>/); the
// lines they give are made by `describe` and printed only when this runs as a program. From the request log it reads
// only `kind`, `rung`, `ms`, `sent`, `doneMs`, `cutMs`, `aborted` and `restart`; what was delivered each minute it takes from
// `delivered.json`, which the stand-in counted as it let bytes through the link (nothing is estimated).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readSteps, writeChart } from './curve.mjs';
import { HOLDS_FILE, readHolds } from './holds.mjs';
import { isRunName, printable } from './text.mjs';
import { SPELLS, loadRecord, rowsByMinute } from './trace.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
/** Where the driver writes a run's folder, and where `analyseRun` looks by default. */
export const RUNS_DIR = join(HERE, 'out');
// 1e9 ms is over 11 days: a longer time is a damaged file, and would make an absurdly long array of minutes.
const MAX_SAMPLE_MS = 1000000000;
const RUNG = { 1: 'orig', 2: '1080p', 3: '720p', 4: '480p', 5: '360p', 6: '240p', 7: '352p' };
// The floor rungs: 352p now; a record made before that change has a 240p floor, so both count as the floor. This is the
// one place that knows their ids.
const FLOOR_IDS = ['352p', '240p'];
// Whole words, so no other number that ends the same way counts. Both the quality line's words ("Quality Auto (352p)")
// and the corner indicator's in older records ("Auto 352p") name a rung as a word of its own.
const FLOOR_PILL = new RegExp(`\\b(?:${FLOOR_IDS.join('|')})\\b`);
const HOLD_PILL = /\b360p\b/;
const LINE_LIMIT = 2000; // the list of thin minutes of a long run is one long line
const LONG_GAP_MS = 6500; // a sample taken more than this after the one before means a busy or sleeping machine
const IDLE_GAP_MS = 30000;
const WARM_UP_MS = 20000;
const GOOD_LINK_KBPS = 2000;
const THIN_KBPS = 700;
const SAMPLE_SECONDS = 5;

const secs = (ms) => (ms / 1000).toFixed(0);
const pad = (value, width) => String(value).padStart(width);
const sumOf = (list, pick) => list.reduce((sum, item) => sum + pick(item), 0);
const listRungs = (rungMs) => Object.entries(rungMs ?? {}).map(([id, ms]) => `${id} ${secs(ms)}`).join(', ');

/** The record minute a run began at, from its summary's line "Replay of record minutes 24 to ...", or null. */
export function startOf(summaryText) {
  const found = /^Replay of record minutes (\d+) to /m.exec(summaryText);
  return found ? Number(found[1]) : null;
}

/** The trace's kbit/s in force in each replay minute, as the samples saw it. */
export function linkByMinute(samples) {
  const link = new Map();
  for (const s of samples) link.set(Math.floor(s.ms / 60000), s.kbps);
  return link;
}

/**
 * The link's kbit/s for each replay minute 0 to `minutes - 1` from a stepped trace `{ stepMs, rates }` (`link.mjs`) as the
 * run met it (it began at record minute `start`): the mean of the steps in that minute, that is its integral over 60 s,
 * not rounded; the trace's last figure past its end, as the link holds it.
 */
export function linkFromTrace(trace, start, minutes) {
  const per = 60000 / trace.stepMs;
  const last = trace.rates.length - 1;
  const link = new Map();
  for (let m = 0; m < minutes; m += 1) {
    let sum = 0;
    for (let i = 0; i < per; i += 1) sum += trace.rates[Math.min((start + m) * per + i, last)];
    link.set(m, sum / per);
  }
  return link;
}

// A link figure as printed: a trace's mean over a minute is not a whole number, and is kept whole for the allowance.
const shown = (rate) => (Number.isFinite(rate) ? Math.round(rate) : rate);

/** The film buffered ahead, in whole seconds, at the sample nearest to `ms` (the earlier one when two are as near). */
export function aheadAt(samples, ms) {
  let best = samples[0];
  for (const s of samples) {
    if (Math.abs(s.ms - ms) < Math.abs(best.ms - ms)) best = s;
  }
  return Math.round(best.ahead);
}

// ---- 1. was the run sound ----------------------------------------------------------------------------------------

/** The gaps between samples: how many, the longest in ms, and how many were over 6,500 ms. */
export function samplingGaps(samples) {
  let longest = 0;
  let long = 0;
  for (let i = 1; i < samples.length; i += 1) {
    const gap = samples[i].ms - samples[i - 1].ms;
    longest = Math.max(longest, gap);
    if (gap > LONG_GAP_MS) long += 1;
  }
  return { samples: samples.length, longest, long };
}

/** The samples after the first 20 s that were buffering, not ready to play, or paused. */
export function notPlaying(samples) {
  return samples.filter((s) => s.ms > WARM_UP_MS && (s.buffering || s.readyState < 3 || s.paused));
}

/** How many of those had more than 5 s of film in hand: a stall for the wrong reason. */
export function withFilmInHand(paused) {
  return paused.filter((s) => s.ahead > 5).length;
}

/**
 * How far the playhead fell behind the clock between samples, from the fourth sample on: the seconds by which a
 * step fell more than half a second short, in all and where both ends of the step had over 10 s in hand. `moved` and
 * `wall` are the film's seconds and the clock's seconds from the third sample to the last.
 */
export function playheadLag(samples) {
  if (samples.length < 3) return { behind: 0, behindWithFilm: 0, moved: 0, wall: 0 };
  let behind = 0;
  let behindWithFilm = 0;
  for (let i = 3; i < samples.length; i += 1) {
    const short = (samples[i].ms - samples[i - 1].ms) / 1000 - (samples[i].t - samples[i - 1].t);
    if (short > 0.5) {
      behind += short;
      if (samples[i - 1].ahead > 10 && samples[i].ahead > 10) behindWithFilm += short;
    }
  }
  const last = samples[samples.length - 1];
  return { behind, behindWithFilm, moved: last.t - samples[2].t, wall: (last.ms - samples[2].ms) / 1000 };
}

const isTime = (value) => Number.isFinite(value) && value >= 0;

/**
 * What the stand-in delivered against what the trace allowed: bytes both ways, the minutes delivered more than 5%
 * and 60 kbit/s above the trace (`over`), and the thin ones (trace under 700 kbit/s) as `{ minute, rate, got }`.
 * `perMinute` is what the stand-in counted as it let bytes through, by replay minute (`delivered.json`); a minute it
 * has no place for counts as 0.
 */
export function deliveryAgainstTrace(perMinute, link, start, minutesRun) {
  let over = 0;
  let delivered = 0;
  let allowed = 0;
  const thin = [];
  for (let m = 0; m < minutesRun; m += 1) {
    const bytes = perMinute[m] ?? 0;
    const got = (bytes * 8) / 60 / 1000;
    const rate = link.get(m) ?? 0;
    delivered += bytes;
    allowed += (rate * 60 * 1000) / 8;
    if (got > rate * 1.05 + 60) over += 1;
    if (rate < THIN_KBPS) thin.push({ minute: m + start, rate, got: Math.round(got) });
  }
  return { delivered, allowed, over, thin };
}

/** The whole of section 1. */
export function soundness({ samples, delivered, start, link = linkByMinute(samples) }) {
  // The minutes the run completed: a place after them (the last report) is not compared with the trace.
  const minutesRun = Math.floor(samples[samples.length - 1].ms / 60000);
  const paused = notPlaying(samples);
  return {
    gaps: samplingGaps(samples),
    notPlaying: paused,
    withFilm: withFilmInHand(paused),
    lag: playheadLag(samples),
    delivery: deliveryAgainstTrace(delivered, link, start, minutesRun),
  };
}

// ---- 2. gaps with nothing fetched --------------------------------------------------------------------------------

// When a segment's fetching ended, in ms on the replay clock.
function segmentEnd(request) {
  if (Number.isFinite(request.doneMs)) return request.ms + request.doneMs;
  if (isTime(request.cutMs)) return request.ms + request.cutMs;
  return request.ms;
}

/**
 * The stretches of over 30 s in which no segment was being fetched, taking each segment from its request to its
 * end: when it finished (`doneMs`), else when the player cut it (`cutMs`), else, when neither is known, at its start.
 * Each is `{ gap, first, last, before, after, aheadBefore, aheadAfter, rates }`: its length in ms, the replay
 * minutes it spans, the rungs fetched either side, the film buffered then and the link in each minute.
 */
export function idleGaps(requests, samples, link) {
  const segments = requests.filter((r) => r.kind === 'segment' && Number.isFinite(r.ms)).sort((a, b) => a.ms - b.ms);
  if (segments.length === 0) return [];
  const gaps = [];
  let lastEnd = segments[0].ms;
  let previous = segments[0];
  for (const r of segments) {
    if (r.ms - lastEnd > IDLE_GAP_MS) gaps.push(describeGap(r, previous, lastEnd, samples, link));
    const end = segmentEnd(r);
    if (end > lastEnd) lastEnd = end;
    previous = r;
  }
  return gaps;
}

function describeGap(next, previous, lastEnd, samples, link) {
  const first = Math.floor(lastEnd / 60000);
  const last = Math.floor(next.ms / 60000);
  const rates = [];
  for (let m = first; m <= last; m += 1) rates.push(link.get(m));
  return {
    gap: next.ms - lastEnd, first, last, before: previous.rung, after: next.rung,
    aheadBefore: aheadAt(samples, lastEnd), aheadAfter: aheadAt(samples, next.ms), rates,
  };
}

// ---- 3. the six bad spells ---------------------------------------------------------------------------------------

// The report's rows by replay minute. A row counts only when it is a list whose first seven figures are all finite
// numbers (the first is the minute); anything else is not a row, so a spell that needs it is left out.
function rowsOf(report) {
  const minuteRows = Array.isArray(report.minutes) ? report.minutes.filter(isRow) : [];
  return new Map(minuteRows.map((row) => [row[0], row]));
}

function isRow(row) {
  return Array.isArray(row) && row.length >= 7 && row.slice(0, 7).every(Number.isFinite);
}

// The samples taken in replay minutes `from` to `to` (the whole of each) that say how much film was in hand.
function samplesIn(samples, from, to) {
  return samples.filter((s) => {
    const minute = Math.floor(s.ms / 60000);
    return Number.isFinite(s.ahead) && minute >= from && minute <= to;
  });
}

// Why a spell that is in the run cannot be compared whole, or null when it can. The first check that holds counts.
function whyLeftOut({ first, last, rows, report, samples, start, viewings }) {
  if (viewings > 1) return `the player started ${viewings} viewings`;
  if (!isTime(report.elapsedMs)) return 'the last health report does not say how long it covers';
  if (last - start >= Math.floor(report.elapsedMs / 60000)) {
    return `the last health report ends ${Math.floor(report.elapsedMs / 1000)} s into the run, before the spell does`;
  }
  for (let m = first - 1; m <= last; m += 1) {
    if (!rows.has(m - start)) return `the health report has no row for minute ${m}`;
  }
  if (samplesIn(samples, first - start, last - start).length === 0) return 'no sample was taken in it';
  return null;
}

// Each spell that is in the run, as { first, last, why }: `why` is null when it can be compared.
function judgeSpells({ report, samples, start, viewings }) {
  // A spell is in the run when it began after the first minute and its last minute is one the samples completed.
  const sampled = Math.floor(samples[samples.length - 1].ms / 60000);
  const rows = rowsOf(report);
  const judged = [];
  for (const [first, last] of SPELLS) {
    if (first - start < 1 || last - start >= sampled) continue;
    judged.push({ first, last, why: whyLeftOut({ first, last, rows, report, samples, start, viewings }) });
  }
  return judged;
}

/**
 * The spells of the run that are compared, in the order of the spells. A spell is in the run when it began after
 * the run's first minute and its last minute is one the samples completed; it is compared whole or not at all (see
 * `spellsLeftOut`; `viewings` is how many the player started, 1 by default). Each is the mean link, the seconds
 * banked going in (from the report's row for the minute before it), the lowest point (the least of the five-second
 * samples taken in it, rounded), the ms stalled now and on 12 November, and the rungs fetched.
 */
export function spellFigures({ report, samples, record, start, viewings = 1 }) {
  const rows = rowsOf(report);
  const old = rowsByMinute(record);
  const link = linkByMinute(samples);
  return judgeSpells({ report, samples, start, viewings })
    .filter((spell) => spell.why === null)
    .map(({ first, last }) => oneSpell({ first, last, rows, old, link, samples, start }));
}

/**
 * The spells that are in the run but are not compared, as `{ first, last, why }`, in the order of the spells. A spell
 * not in the run is in neither this nor `spellFigures`. The reason is the first of these five that holds: the
 * player started more than one viewing (the report is the last one's alone); the last health report does not say how
 * long it covers (`elapsedMs`); it ends before the spell does; it has no row for a minute from the one before the
 * spell to its last; no sample was taken in the spell.
 */
export function spellsLeftOut({ report, samples, start, viewings = 1 }) {
  return judgeSpells({ report, samples, start, viewings })
    .filter((spell) => spell.why !== null)
    .map(({ first, last, why }) => ({ first, last, why }));
}

function oneSpell({ first, last, rows, old, link, samples, start }) {
  let stalled = 0;
  let stalledThen = 0;
  let sum = 0;
  const fetched = new Set();
  for (let m = first; m <= last; m += 1) {
    const row = rows.get(m - start);
    sum += link.get(m - start) ?? 0;
    stalledThen += (old.get(m) ?? [0, 0, 0, 0, 0])[4];
    stalled += row[4];
    if (RUNG[row[6]]) fetched.add(RUNG[row[6]]); // a code that is no rung (0: none known) adds nothing
  }
  const inSpell = samplesIn(samples, first - start, last - start);
  const lowest = inSpell.reduce((least, s) => Math.min(least, s.ahead), Infinity);
  return {
    first, last, meanLink: Math.round(sum / (last - first + 1)), goingIn: rows.get(first - start - 1)[5],
    lowest: Math.round(lowest), stalled, stalledThen, fetched: [...fetched],
  };
}

// ---- 4. screen, rungs and bytes ----------------------------------------------------------------------------------

/**
 * The seconds the pill named a floor rung, 352p or 240p (and how many of them with the link at 2 Mbit/s or more), the seconds it said 360p
 * with the link at 2 Mbit/s or more, and the toasts and step-down messages the samples caught, as `[text, count]`.
 * Each sample counts for five seconds.
 */
export function screenAgainstLink(samples) {
  let floorShown = 0;
  let floorOnGoodLink = 0;
  let holdOnGoodLink = 0;
  for (const s of samples) {
    const floor = FLOOR_PILL.test(s.pill ?? '');
    const good = s.kbps >= GOOD_LINK_KBPS;
    if (floor) floorShown += SAMPLE_SECONDS;
    if (floor && good) floorOnGoodLink += SAMPLE_SECONDS;
    if (HOLD_PILL.test(s.pill ?? '') && good) holdOnGoodLink += SAMPLE_SECONDS;
  }
  return {
    floorShown, floorOnGoodLink, holdOnGoodLink,
    toasts: textCounts(samples, 'toast'), stepDowns: textCounts(samples, 'stepDown'),
  };
}

// The texts the samples caught under `field` (a record from before the field has none), as [text, count], in the
// order first seen.
function textCounts(samples, field) {
  const counts = new Map();
  for (const s of samples) {
    const text = s[field];
    if (text) counts.set(text, (counts.get(text) ?? 0) + 1);
  }
  return [...counts];
}

/** The segments fetched: bytes by rung, the count, and those the player cut short with their bytes. */
export function rungsAndBytes(requests) {
  const segments = requests.filter((r) => r.kind === 'segment');
  const bytes = new Map();
  for (const r of segments) bytes.set(r.rung, (bytes.get(r.rung) ?? 0) + r.sent);
  const cut = segments.filter((r) => r.aborted);
  return { bytes: [...bytes], count: segments.length, cut: cut.length, cutBytes: sumOf(cut, (r) => r.sent) };
}

const RESTART_REASONS = ['ahead', 'behind', 'stopped', 'lost-stop', 'rebuilt'];
const UPGRADE_MINUTE = 45; // the bar: held film upgraded by this replay minute
const SHARE_FROM = 30; // the bar: 480p on screen in replay minutes 30 to 59
const SHARE_TO = 59;
const RUNG_480P = 4; // the code of 480p in a minute row (RUNG, above)

/**
 * The encoder restarts the stand-in logged on segment requests, by reason (`restart` on the request: the reasons of
 * playhead.mjs, and 'rebuilt' for the first request of a session the expiry rebuilt): `{ total, byReason }` with every
 * reason present, 0 when it did not happen. Only segment requests count; a restart whose reason is not one of these
 * counts in the total and under `other`.
 */
export function restartsByReason(requests) {
  const byReason = Object.fromEntries([...RESTART_REASONS, 'other'].map((reason) => [reason, 0]));
  let total = 0;
  for (const r of requests) {
    if (r.kind !== 'segment' || !r.restart) continue;
    total += 1;
    byReason[RESTART_REASONS.includes(r.restart) ? r.restart : 'other'] += 1;
  }
  return { total, byReason };
}

/**
 * The held-film upgrade figures of a run. `report` is the final playback report (`heldUpgradePasses`,
 * `heldUpgradedMs`, and `minutes`, whose rows carry the rung played in their third figure); `upgrades` is the list
 * `{ ms, passes, upgradedMs }` that the driver kept from the successive reports (`ms` is the replay clock when the
 * stand-in received it; the rows carry no such figure). `upgradedByMinute45` is the latest snapshot at or before
 * replay minute 45, null when there is none; `share480p` is the fraction of the rows of replay minutes 30 to 59 that
 * played 480p, null when there are none. Passes and upgraded time are null when the report has no such figure
 * (a player that predates them).
 */
export function heldUpgradeFigures({ report, upgrades = [] }) {
  const figure = (value) => (Number.isFinite(value) ? value : null);
  const before = upgrades.filter((u) => Number.isFinite(u.ms) && u.ms <= UPGRADE_MINUTE * 60000 && Number.isFinite(u.upgradedMs));
  const latest = before.reduce((best, u) => (best === null || u.ms >= best.ms ? u : best), null);
  const allRows = [...rowsOf(report).values()].filter((row) => Number.isFinite(row[0]));
  const rows = allRows.filter((row) => row[0] >= SHARE_FROM && row[0] <= SHARE_TO);
  return {
    passes: figure(report.heldUpgradePasses),
    upgradedMs: figure(report.heldUpgradedMs),
    upgradedByMinute45: latest === null ? null : latest.upgradedMs,
    share480p: rows.length === 0 ? null : rows.filter((row) => row[2] === RUNG_480P).length / rows.length,
    minutesRead: rows.length,
    lastMinute: allRows.length === 0 ? null : Math.max(...allRows.map((row) => row[0])),
  };
}

// ---- the short buffer (short-buffer-plan.md) ---------------------------------------------------------------------

const FULL_DEPTH_S = 480; // hls.js's own depth, `MAX_BUFFER_AHEAD_S`: a step below it is a short buffer
const DEPTH_RUNS_SHOWN = 30;

/**
 * The depth hls.js had over time, from the curve steps that carry `hlsDepthS`: runs of the same depth, `{ fromMs, toMs,
 * depthS }` (a run ends where the next one starts; the last ends at the last step), and the time spent below 480 s.
 * Null when no step carries it (a run with the option off, or one from a player that predates it).
 */
export function depthOverTime(steps) {
  const sent = steps.filter((s) => Number.isFinite(s.hlsDepthS)).sort((a, b) => a.atMs - b.atMs);
  if (sent.length === 0) return null;
  const runs = [];
  for (const s of sent) {
    const last = runs[runs.length - 1];
    if (last && last.depthS === s.hlsDepthS) last.toMs = s.atMs;
    else {
      if (last) last.toMs = s.atMs;
      runs.push({ fromMs: s.atMs, toMs: s.atMs, depthS: s.hlsDepthS });
    }
  }
  const shortMs = runs.filter((run) => run.depthS < FULL_DEPTH_S).reduce((sum, run) => sum + run.toMs - run.fromMs, 0);
  return { runs, shortMs, leastS: Math.min(...sent.map((s) => s.hlsDepthS)), steps: sent.length };
}

/**
 * The short buffer's figures of a run: the final report's `shortBufferMs`, `releaseAheadMinS` and `depthReducedByHls`,
 * and the depth over time from the steps. A field the report lacks is null, never 0: `shortBufferMs` absent means the
 * player predates the record, while `shortBufferMs` present with `releaseAheadMinS` absent means no bank release came
 * while the option was on (`noRelease`).
 */
export function shortBufferFigures({ report, steps = [] }) {
  const figure = (value) => (Number.isFinite(value) ? value : null);
  const shortMs = figure(report.shortBufferMs);
  const releaseAheadMinS = figure(report.releaseAheadMinS);
  return {
    shortMs,
    releaseAheadMinS,
    noRelease: shortMs !== null && releaseAheadMinS === null,
    reducedByHls: figure(report.depthReducedByHls),
    depth: depthOverTime(steps),
  };
}

const NOT_RECORDED = 'not recorded';

/** The lines of section 6 for `shortBufferFigures`. A figure that is absent says "not recorded", never 0. */
export function shortBufferLines(f) {
  const lines = ['', '== 6. The short buffer =='];
  lines.push(`  playback with the depth lowered (the report): ${f.shortMs === null ? NOT_RECORDED : `${secs(f.shortMs)} s`}`);
  const release = f.releaseAheadMinS !== null ? `${f.releaseAheadMinS} s`
    : f.noRelease ? 'none: no bank release came while the option was on' : NOT_RECORDED;
  lines.push(`  least film hls.js had ahead at a bank release: ${release}`);
  lines.push(`  reductions by hls.js met at a raise: ${f.reducedByHls === null ? NOT_RECORDED : f.reducedByHls}`);
  if (f.depth === null) {
    lines.push(`  hls.js's depth over time (the curve's steps): ${NOT_RECORDED}`);
    return lines;
  }
  const { runs, shortMs, leastS, steps } = f.depth;
  lines.push(`  hls.js's depth over time (the curve's ${steps} steps): ${secs(shortMs)} s below ${FULL_DEPTH_S} s, least ${leastS} s`);
  for (const run of runs.slice(0, DEPTH_RUNS_SHOWN)) {
    lines.push(`    ${pad(clock(run.fromMs), 6)} to ${pad(clock(run.toMs), 6)}: ${run.depthS} s`);
  }
  if (runs.length > DEPTH_RUNS_SHOWN) lines.push(`    and ${runs.length - DEPTH_RUNS_SHOWN} more`);
  return lines;
}

// ---- the words ---------------------------------------------------------------------------------------------------

function soundLines(s, viewings) {
  const { gaps, lag, delivery } = s;
  const lines = ['', '== 1. Was the run sound? =='];
  if (viewings > 1) {
    lines.push(`  the player started ${viewings} viewings: the report is the last one's alone, so no spell is compared `
      + "and the totals of the replay in section 4 are that viewing's only");
  }
  lines.push(`  samples: ${gaps.samples}, longest gap ${gaps.longest} ms, gaps over 6.5 s: ${gaps.long} `
    + '(a long gap is a busy or sleeping machine)');
  lines.push(`  samples not playing after the first 20 s: ${s.notPlaying.length}`);
  for (const p of s.notPlaying) {
    lines.push(`    minute ${Math.floor(p.ms / 60000)}: playhead ${p.t}, ahead ${p.ahead} s, ${p.buffering ?? 'no label'}, `
      + `readyState ${p.readyState}`);
  }
  lines.push(`  of those, with more than 5 s of film in hand: ${s.withFilm} (anything but 0 is a stall for the wrong reason)`);
  lines.push(`  playhead: ${lag.moved.toFixed(1)} s of film in ${lag.wall.toFixed(0)} s of clock; fell behind by `
    + `${lag.behind.toFixed(1)} s in all, ${lag.behindWithFilm.toFixed(1)} s of it with over 10 s in hand`);
  lines.push(`  delivered ${(delivery.delivered / 1e6).toFixed(0)} MB of the ${(delivery.allowed / 1e6).toFixed(0)} MB the `
    + `trace allowed; minutes delivered well above the trace: ${delivery.over}`);
  const thin = delivery.thin.map((t) => `${t.minute}:${shown(t.rate)}/${t.got}`).join('  ');
  lines.push(`  thin minutes (trace under 700 kbit/s), minute:trace/delivered: ${thin}`);
  return lines;
}

function idleLines(gaps, start) {
  const lines = ['', '== 2. Gaps of over 30 s with no segment being fetched =='];
  for (const g of gaps) {
    lines.push(`  ${pad(secs(g.gap), 4)} s, minutes ${g.first + start}-${g.last + start}: fetched ${g.before} before and `
      + `${g.after} after, ahead ${g.aheadBefore} s -> ${g.aheadAfter} s, link ${g.rates.map(shown).join(', ')}`);
  }
  lines.push(`  in all: ${secs(sumOf(gaps, (g) => g.gap))} s`);
  return lines;
}

function spellLine(f) {
  if (f.why) return `  minutes ${f.first}-${f.last}: not compared: ${f.why}`;
  return `  minutes ${f.first}-${f.last}: mean link ${f.meanLink} kbit/s, banked going in ${f.goingIn} s, `
    + `lowest ${f.lowest} s, stalled ${secs(f.stalled)} s (12 Nov ${secs(f.stalledThen)} s), `
    + `fetched ${f.fetched.join(', ')}`;
}

// `spells` are the compared ones and the ones left out, in the order of the spells.
// A run paced by another record than 12 November's has none of these spells: they are that day's minutes.
const NO_SPELLS = '  not compared: the six spells are the 12 November record\'s, and this run follows another record';

function spellLines(spells) {
  return ['', '== 3. The six bad spells ==', ...(spells === null ? [NO_SPELLS] : spells.map(spellLine))];
}

function totalsLine(label, r) {
  return `${label}: ${r.stallCount} stalls, ${secs(r.stallMs)} s stalled, longest ${(r.longestStallMs / 1000).toFixed(1)} s, `
    + `${secs(r.watchedMs)} s watched, steps down ${r.stepsDown}, up ${r.stepsUp}, timeouts ${r.timeouts}`;
}

function upgradeLines({ restarts, upgrade }) {
  const { byReason } = restarts;
  const none = (value, show) => (value === null ? 'not in the report' : show(value));
  const share = (value) => `${(value * 100).toFixed(0)}% of ${upgrade.minutesRead} minutes`;
  return [
    `  encoder restarts: ${restarts.total} (${RESTART_REASONS.map((r) => `${byReason[r]} ${r}`).join(', ')}, ${byReason.other} other)`,
    `  held-film upgrades: ${none(upgrade.passes, String)} passes, ${none(upgrade.upgradedMs, (v) => `${secs(v)} s`)} upgraded in all; `
      + `by minute ${UPGRADE_MINUTE}: ${none(upgrade.upgradedByMinute45, (v) => `${secs(v)} s`)}`,
    `  480p on screen in minutes ${SHARE_FROM}-${SHARE_TO}: ${none(upgrade.share480p, share)}`,
  ];
}

function screenLines({ screen, fetched, report, before, restarts, upgrade }) {
  const then = before
    ? [`  ${totalsLine('12 Nov', before)}`, `          seconds on each rung: ${listRungs(before.rungMs)}`]
    : [];
  const caught = (counts) => counts.map(([text, n]) => `${n} x "${text}"`).join('; ') || 'none';
  const bytes = fetched.bytes.map(([rung, b]) => `${rung} ${(b / 1e6).toFixed(0)} MB`).join(', ');
  return [
    '', '== 4. Screen, rungs and bytes ==',
    `  floor rung (${FLOOR_IDS.join(' or ')}) on screen ${screen.floorShown} s, ${screen.floorOnGoodLink} s of it with the link at 2 Mbit/s or more; `
      + `360p on screen with the link at 2 Mbit/s or more: ${screen.holdOnGoodLink} s`,
    `  toasts caught by the five-second samples: ${caught(screen.toasts)}`,
    `  step-down messages caught by the five-second samples: ${caught(screen.stepDowns)}`,
    `  ${totalsLine('replay', report)}`,
    `          seconds on each rung: ${listRungs(report.rungMs)}`,
    ...then,
    `  fetched: ${bytes}; ${fetched.count} segments, ${fetched.cut} cut short by the player `
      + `(${(fetched.cutBytes / 1e6).toFixed(1)} MB thrown away)`,
    ...upgradeLines({ restarts, upgrade }),
  ];
}

/**
 * The lines of the whole analysis of one run: `{ name, heading, samples, requests, delivered, report, record, start,
 * viewings }`, where `heading` is the first line of its summary, `delivered` is the stand-in's count of the bytes it
 * let through in each replay minute (`delivered.json`) and `viewings` is how many viewings the player started, 1 by
 * default. `record` is the 12 November record, or null for a run that followed another one (its spells and its
 * totals are not those of that record, so they are left out and the output says so).
 */
export function describe({
  name, heading, samples, requests, delivered, report, record, start, viewings = 1, upgrades = [], steps = [], holds = null, trace = null,
}) {
  // A per-second trace (--fragments) varies inside a minute: the minute's allowance is its integral, not the last sample's.
  const link = trace === null
    ? linkByMinute(samples)
    : linkFromTrace(trace, start, Math.floor(samples[samples.length - 1].ms / 60000) + 1);
  return [
    `${name}: ${heading}`,
    ...soundLines(soundness({ samples, delivered, start, link }), viewings),
    ...idleLines(idleGaps(requests, samples, link), start),
    ...spellLines(record === null ? null : [
      ...spellFigures({ report, samples, record, start, viewings }),
      ...spellsLeftOut({ report, samples, start, viewings }),
    ].sort((a, b) => a.first - b.first)),
    ...screenLines({
      screen: screenAgainstLink(samples), fetched: rungsAndBytes(requests), report, before: record?.report ?? null,
      restarts: restartsByReason(requests), upgrade: heldUpgradeFigures({ report, upgrades }),
    }),
    ...shortBufferLines(shortBufferFigures({ report, steps })),
    ...(holds === null ? [] : holdLines(stepsDownFrom480({ requests, holds, samples }))),
  ];
}

// ---- 4b. the floor hold: each step down from 480p -----------------------------------------------------------------

// A rung id's height, 'original' above them all; null for an id that is not one.
function heightOf(id) {
  if (id === 'original') return Infinity;
  const found = /^(\d+)p$/.exec(String(id));
  return found ? Number(found[1]) : null;
}


/**
 * Each time the stand-in was asked for a segment of a lower rung than the one before it, the one before being 480p: `{ ms,
 * minute, aheadS, from, to, hold }`, in the order asked. `ms` is the replay clock (the request log's), `minute` the
 * run minute, `aheadS` the film in hand at the sample nearest to it, and `hold` the last 480p-tier hold event (a re-bank's too) stamped at or before
 * it (the hold trace's `rigMs` is on the same clock), or null when there is none. A request with no time or an unknown
 * rung is not counted, nor does it end the run of 480p.
 */
export function stepsDownFrom480({ requests, holds, samples }) {
  const asked = requests.filter((r) => r.kind === 'segment' && isTime(r.ms) && heightOf(r.rung) !== null)
    .sort((a, b) => a.ms - b.ms);
  const stamped = holds.filter((h) => isTime(h.rigMs)).sort((a, b) => a.rigMs - b.rigMs);
  const steps = [];
  for (let i = 1; i < asked.length; i += 1) {
    if (asked[i - 1].rung !== '480p' || heightOf(asked[i].rung) >= 480) continue;
    const before = stamped.filter((h) => h.tier === '480p' && h.rigMs <= asked[i].ms);
    steps.push({
      ms: asked[i].ms,
      minute: Math.floor(asked[i].ms / 60000),
      aheadS: samples.length > 0 ? aheadAt(samples, asked[i].ms) : null,
      from: asked[i - 1].rung,
      to: asked[i].rung,
      hold: before.length > 0 ? before[before.length - 1] : null,
    });
  }
  return steps;
}

const kbps = (value) => (value === null || value === undefined ? 'none' : `${Math.round(value)}`);

/** The lines for the steps down from 480p: the count, then each with the hold event just before it. */
export function holdLines(steps) {
  const lines = [`  steps down from 480p in the request log: ${steps.length}`];
  for (const step of steps) {
    const h = step.hold;
    const before = h === null
      ? 'no hold event before it'
      : `the hold before it: ${h.tier} ${h.rebank ? `re-bank ${h.rebank}` : h.engaged ? 'engaged' : h.armed ? 'armed' : 'let go'}`
        + `${h.cause ? ` (${h.cause})` : ''} at ${clock(h.rigMs)}, release ${kbps(h.releaseKbps)} kbit/s, ${kbps(h.aheadS)} s in hand`;
    lines.push(`    at ${clock(step.ms)} (run minute ${step.minute}), ${step.aheadS === null ? 'no' : step.aheadS} s in hand, ${step.from} -> ${step.to}; ${before}`);
  }
  return lines;
}

// ---- 5. the gear's safety net and its low-h spells ----------------------------------------------------------------

const SPELL_H_S = 90; // a spell is h under min(90, film left)
const AFTER_START_MS = 60000; // the minute after a start or a seek
const FILM_END_S = 45; // the film's last 45 s
const SEEK_JUMP_S = 10; // the playhead is a seek when it moves this far past what the clock allows, or
const SEEK_BACK_S = 0.5; // back by more than this

/** The step's gear figures as they were logged, for a listing. */
const keptFigures = (step) => ({
  keepS: step?.keepS ?? null,
  under45AtS: step?.under45AtS ?? null,
  slackS: step?.slackS ?? null,
  lower: step?.lower ?? null,
  upper: step?.upper ?? null,
  share: step?.share ?? null,
});

/**
 * When the film's seeks were (on the steps' clock, `atMs`) and how much film was left at a step, from the run's samples.
 * The steps' `rigMs` is the samples' clock, so the shift between the two is the median of `atMs - rigMs`; with no step
 * stamped, or no samples, nothing is known (`{ seeks: [], leftAt: () => null }`). A seek is a playhead that went back over
 * 0.5 s, or moved over 10 s further than the clock allows, between two samples. `leftAt(atMs)` is the film's duration
 * (the samples' `duration`, else the playhead at the first `ended` sample) less the playhead at the sample nearest to that
 * time, in seconds, or null when no duration is known: it comes from the playback, so a pause, a stall or a seek does
 * not change it.
 */
export function filmEvents({ steps, samples }) {
  const none = { seeks: [], leftAt: () => null };
  const shifts = steps.filter((s) => Number.isFinite(s.rigMs)).map((s) => s.atMs - s.rigMs).sort((a, b) => a - b);
  if (shifts.length === 0 || !Array.isArray(samples) || samples.length === 0) return none;
  const shift = shifts[Math.floor(shifts.length / 2)];
  const seeks = [];
  for (let i = 1; i < samples.length; i += 1) {
    const moved = samples[i].t - samples[i - 1].t;
    const wall = (samples[i].ms - samples[i - 1].ms) / 1000;
    // Backwards, or further than the clock allows: a stall across a long gap (a playhead that stood still) is neither.
    if (Number.isFinite(moved) && (moved < -SEEK_BACK_S || moved - wall > SEEK_JUMP_S)) {
      seeks.push(samples[i].ms + shift);
    }
  }
  const lengths = samples.map((x) => x.duration).filter((d) => Number.isFinite(d) && d > 0);
  const endedAt = samples.find((x) => x.ended === true && Number.isFinite(x.t));
  const durationS = lengths.length > 0 ? lengths[lengths.length - 1] : (endedAt?.t ?? null);
  const leftAt = (atMs) => {
    if (durationS === null) return null;
    let nearest = samples[0];
    for (const x of samples) if (Math.abs(x.ms + shift - atMs) < Math.abs(nearest.ms + shift - atMs)) nearest = x;
    return Number.isFinite(nearest.t) ? durationS - nearest.t : null;
  };
  return { seeks, leftAt };
}

/**
 * Every safety-net entry and every low-h spell of a run's curve steps, each with what the chart logged at the last step
 * before it (`keepS`, `under45AtS`, `slackS`, and the rung or pair as `lower`, `upper` and `share`). An entry is found
 * from the driver's running count `safetyDrops`: `count` entries wherever it rose since the step before (the net can
 * come and go between two steps; an entry the driver did not count, from an unplanned state, is listed with a count
 * of 0 and `unplanned`, never forced), `forcedCount` of them forced as far as `forcedSafety` rose (the plan's rule,
 * `forcedEntry` in gearSafety.js, a guide only); a fall (a rebuilt engine) counts for nothing. Steps without the counters
 * use the rising edge of `safety` and are never forced. A spell is a run of steps with h under min(90, film left),
 * outside the minute after a start or a seek (`seeks`, on the steps' clock) and the film's last 45 s (`leftAt(atMs)` is
 * the film left in seconds, null when unknown); a spell the net was entered in is listed too, beside its entry.
 * Steps without the gear's fields (a run on today's rules) have no entries.
 */
export function safetyListing({ steps, seeks = [], leftAt = () => null }) {
  const items = [];
  const starts = [0, ...seeks];
  const leftOut = (step) =>
    starts.some((from) => step.atMs >= from && step.atMs < from + AFTER_START_MS) ||
    (leftAt(step.atMs) ?? Infinity) <= FILM_END_S;
  const lowAt = (step) => step.filmAheadS < Math.min(SPELL_H_S, leftAt(step.atMs) ?? Infinity);
  let spell = null;
  steps.forEach((step, i) => {
    const before = steps[i - 1];
    if (typeof step.safety !== 'boolean') return;
    const counted = Number.isFinite(step.safetyDrops) && Number.isFinite(before?.safetyDrops);
    const rose = step.safety && before?.safety === false;
    const count = counted ? step.safetyDrops - before.safetyDrops : Number(rose);
    if (count > 0) {
      const forcedRise = counted && Number.isFinite(step.forcedSafety) ? step.forcedSafety - (before.forcedSafety ?? 0) : 0;
      const forcedCount = Math.max(0, Math.min(count, forcedRise));
      items.push({ kind: 'entry', atMs: step.atMs, count, forcedCount, forced: forcedCount > 0, ...keptFigures(before) });
    } else if (counted && rose) {
      // The driver counts an entry only from a planned state (before the first plan, after a rebuild): still an entry.
      items.push({ kind: 'entry', atMs: step.atMs, count: 0, forcedCount: 0, forced: false, unplanned: true, ...keptFigures(before) });
    }
    if (lowAt(step) && !leftOut(step)) {
      if (spell) {
        spell.toMs = step.atMs;
        spell.minAheadS = Math.min(spell.minAheadS, step.filmAheadS);
      } else {
        spell = { kind: 'spell', atMs: step.atMs, toMs: step.atMs, minAheadS: step.filmAheadS, ...keptFigures(before) };
        items.push(spell);
      }
    } else {
      spell = null;
    }
  });
  return items.sort((a, b) => a.atMs - b.atMs);
}

const clock = (ms) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;
const figure = (value, unit = '') => (value === null ? '-' : `${Math.round(value * 100) / 100}${unit}`);
const entryMark = (i) =>
  i.unplanned ? 'unplanned' : i.count > 1 ? `${i.count} entries, ${i.forcedCount} forced` : i.forced ? 'forced' : 'avoidable';
const rungText = ({ lower, upper, share }) => {
  if (lower === null) return 'no plan';
  return upper === null ? `level ${lower}` : `levels ${lower} and ${upper}, share ${figure(share)}`;
};

/** The lines for a listing (none when the run has no gear steps; one saying so when it has and nothing is listed). */
export function safetyLines(items, steps) {
  if (!steps.some((s) => typeof s.safety === 'boolean')) return [];
  if (items.length === 0) return ['safety net: no entries and no low-h spells'];
  return [
    'safety net entries and low-h spells (the last step before each: keep, under 45 s at, slack, rung):',
    ...items.map((i) => {
      const what = i.kind === 'entry'
        ? `entry at ${clock(i.atMs)} (${entryMark(i)})`
        : `low-h spell ${clock(i.atMs)} to ${clock(i.toMs)}, h down to ${figure(i.minAheadS, ' s')}`;
      return `  ${what}: keep ${figure(i.keepS, ' s')}, under 45 at ${figure(i.under45AtS, ' s')}, slack ${figure(i.slackS, ' s')}, ${rungText(i)}`;
    }),
  ];
}

// ---- as a program ------------------------------------------------------------------------------------------------

export function readJson(dir, file) {
  let text;
  try {
    text = readFileSync(join(dir, file), 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') throw new Error(`${file} is not in this run's folder`);
    throw new Error(`${file} cannot be read`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${file} is not JSON`);
  }
}

// The run's per-second trace (`trace.json`, written for a --fragments run), null when it has none or it is not one.
function readTrace(dir) {
  try {
    const trace = JSON.parse(readFileSync(join(dir, 'trace.json'), 'utf8'));
    const ok = Number.isInteger(trace?.stepMs) && trace.stepMs > 0 && 60000 % trace.stepMs === 0
      && Array.isArray(trace.rates) && trace.rates.length > 0 && trace.rates.every(isTime);
    return ok ? trace : null;
  } catch {
    return null;
  }
}

// The run's hold events, null when it has no holds.jsonl (a run made before the trace).
function readHoldTrace(dir) {
  try {
    return readHolds(readFileSync(join(dir, HOLDS_FILE), 'utf8'));
  } catch {
    return null;
  }
}

// The run's curve steps, none when it has no curve.jsonl.
export function readCurve(dir) {
  try {
    return readSteps(readFileSync(join(dir, 'curve.jsonl'), 'utf8'));
  } catch {
    return [];
  }
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

// A file of the run must hold a list whose entries are all objects.
function requireObjects(value, file) {
  if (!Array.isArray(value) || !value.every(isObject)) throw new Error(`${file} is not a list of objects`);
}

function readSummary(dir) {
  try {
    return readFileSync(join(dir, 'summary.txt'), 'utf8');
  } catch {
    return '';
  }
}

// The summary's first line says when the run followed a record from outside the checkout (drive.mjs, `headerLine`).
const OTHER_RECORD = /, (?:record|fragments) from outside the checkout,/;
const NO_SUMMARY = 'WARNING: no summary line in this run: it is read as starting at record minute 0';

/** The folder of the run called `name` under `root` (by default `RUNS_DIR`, where the driver writes it). */
export function runDir(name, root = RUNS_DIR) {
  return join(root, name);
}

/**
 * Reads the run called `name` from the folder `root` (default scripts/replay/out) and returns the lines of its
 * analysis. A run whose summary has no "Replay of record minutes" line is read as starting at record minute 0, and
 * its first line says so.
 */
export function analyseRun(name, root) {
  if (!isRunName(name)) {
    throw new Error('usage: node scripts/replay/analyse.mjs <run name> (letters, digits, dot, dash and underscore)');
  }
  const dir = runDir(name, root);
  const requests = readJson(dir, 'requests.json');
  const samples = readJson(dir, 'samples.json');
  const delivered = readJson(dir, 'delivered.json');
  const health = readJson(dir, 'health.json');
  const report = health?.final?.report;
  if (!isObject(report)) throw new Error('no health report in this run: nothing to analyse');
  const viewings = health.viewings;
  if (!Number.isInteger(viewings) || viewings < 1) {
    throw new Error('health.json does not say how many viewings the player started');
  }
  requireObjects(samples, 'samples.json');
  requireObjects(requests, 'requests.json');
  if (samples.length === 0) throw new Error('no samples in this run: nothing to analyse');
  if (!samples.every((s) => isTime(s.ms) && s.ms <= MAX_SAMPLE_MS)) {
    throw new Error('samples.json holds a sample with no time, or one out of range');
  }
  if (!Array.isArray(delivered) || !delivered.every(isTime)) {
    throw new Error('delivered.json is not a list of byte counts');
  }
  const summary = readSummary(dir);
  const heading = summary.split('\n').find((line) => line.startsWith('Replay')) ?? '(no summary line)';
  const start = startOf(summary);
  const steps = readCurve(dir);
  const lines = describe({
    name, heading, samples, requests, delivered, report, start: start ?? 0, viewings, steps, holds: readHoldTrace(dir), trace: readTrace(dir),
    upgrades: Array.isArray(health.upgrades) ? health.upgrades.filter(isObject) : [],
    record: OTHER_RECORD.test(heading) ? null : loadRecord(),
  });
  // The curve's chart, when the player emitted steps (see curve.mjs); a run without them has none.
  const chart = writeChart(dir, (path) => readFileSync(path, 'utf8'));
  const listed = safetyListing({ steps, ...filmEvents({ steps, samples }) });
  const all = chart ? [...lines, ...safetyLines(listed, steps), `chart: ${chart}`] : lines;
  return start === null ? [NO_SUMMARY, ...all] : all;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    for (const line of analyseRun(process.argv[2], process.argv[3])) console.log(printable(line, LINE_LIMIT));
  } catch (error) {
    console.error(printable(error?.message ?? error, LINE_LIMIT));
    process.exitCode = 1;
  }
}
