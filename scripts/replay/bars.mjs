// The short buffer's proof bars (short-buffer-plan.md, "Proof before release"), judged for one run against the
// held-upgrade-only run of the same journey, from the two runs' results folders:
//
//   node scripts/replay/bars.mjs <short-buffer run> <held-upgrade run> [root]
//
// Each bar answers yes, no, or "by hand" when what it needs is not in the results (the figure is then still printed).
// It reads the same files as analyse.mjs and changes nothing.
import { fileURLToPath } from 'node:url';
import { heldUpgradeFigures, readCurve, readJson, restartsByReason, runDir } from './analyse.mjs';
import { isRunName, printable } from './text.mjs';

const FILM_AHEAD_GAP_S = 60; // the run's film ahead may be this far under the base run's at the same moment
const SHARE_GAIN = 0.15; // 480p on screen in minutes 30-59: at least 15 points above the base run
const RELEASE_MARGIN_S = 8; // two segments
const FULL_DEPTH_S = 480;
const ALLOWED_MORE = 1; // bank bypasses and encoder restarts: the base run's plus one
const LINE_LIMIT = 300;

const count = (value) => (Number.isFinite(value) ? value : null);
const noun = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

const WINDOW_END = 59; // the 480p bar's window is replay minutes 30 to 59
const UPGRADE_BY_MS = 45 * 60000;
const MIN_COMPARED = 0.9; // the share of the run's usable samples that must have a base counterpart for the bar to be judged
const SAMPLE_INTERVAL_MS = 5000; // the driver's sampling: a base sample further than this from a run's has no counterpart

/** The curve steps as samples of the total film ahead (`filmAheadS`: buffered and bank-held) on the samples' clock (`rigMs`). */
export function filmAheadSeries(steps = []) {
  return steps.filter((x) => Number.isFinite(x.rigMs) && Number.isFinite(x.filmAheadS)).map((x) => ({ ms: x.rigMs, ahead: x.filmAheadS }));
}

const clockOf = (ms) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;

/**
 * Each of the run's samples against the base run's sample nearest in replay time, `{ worstS, atMs, compared, skipped }`:
 * `worstS` is the most the run's film ahead was under the base run's at any one sample (0 when never under, null when
 * nothing was compared) and `atMs` the replay time of it. A sample with no figure is ignored; one with no base sample
 * within one sample interval is `skipped`, not compared. Never a mean: a short drop after a raise must show.
 */
export function aheadGap(run, base) {
  const usable = (list) => list.filter((s) => Number.isFinite(s.ahead) && Number.isFinite(s.ms));
  const theirs = usable(base).sort((a, b) => a.ms - b.ms); // nearest by `<` over this order: a tie takes the earlier
  let worst = null;
  let compared = 0;
  let skipped = 0;
  for (const s of usable(run)) {
    let near = null;
    for (const t of theirs) if (near === null || Math.abs(t.ms - s.ms) < Math.abs(near.ms - s.ms)) near = t;
    if (near === null || Math.abs(near.ms - s.ms) > SAMPLE_INTERVAL_MS) {
      skipped += 1;
      continue;
    }
    compared += 1;
    const gap = Math.max(0, near.ahead - s.ahead);
    if (worst === null || gap > worst.worstS) worst = { worstS: gap, atMs: s.ms };
  }
  return { worstS: worst?.worstS ?? null, atMs: worst?.atMs ?? null, compared, skipped };
}

/**
 * The record minute a run began at, from its first sample with a clock and a record minute (a sample's `ms` counts from
 * the run's own start, `minute` is the record's); null when no sample has both.
 */
export function recordStart(samples) {
  const first = samples.find((s) => Number.isFinite(s.ms) && Number.isFinite(s.minute));
  return first ? first.minute - Math.floor(first.ms / 60000) : null;
}

const bar = (name, ok, text) => ({ name, ok, text });
const pointsOf = (share) => `${(share * 100).toFixed(0)}%`;

/**
 * The bars for `run` against `base`, each `{ name, ok, text }` with `ok` true, false, or null for "by hand". A run is
 * `{ report, samples, requests, upgrades, steps }` (`samples` give the record start, `steps` the curve's steps with the total film ahead). A figure either run lacks is "not recorded" and its bar is by hand.
 */
export function shortBufferBars({ run, base }) {
  const stalls = [count(run.report.stallCount), count(base.report.stallCount)];
  const series = [filmAheadSeries(run.steps), filmAheadSeries(base.steps)];
  const gap = aheadGap(series[0], series[1]);
  const mine = heldUpgradeFigures({ report: run.report, upgrades: run.upgrades });
  const theirs = heldUpgradeFigures({ report: base.report, upgrades: base.upgrades });
  const release = count(run.report.releaseAheadMinS);
  const bypass = [count(run.report.bankBypassRequests), count(base.report.bankBypassRequests)];
  const restarts = [restartsByReason(run.requests).total, restartsByReason(base.requests).total];
  const known = (pair) => pair.every((v) => v !== null);
  const bars = [];

  bars.push(known(stalls)
    ? bar('no new stall', stalls[0] <= stalls[1], `${noun(stalls[0], 'stall')} against ${stalls[1]}`)
    : bar('no new stall', null, 'a stall count is not recorded: by hand'));

  const starts = [recordStart(run.samples), recordStart(base.samples)];
  const name = 'film ahead never over 60 s under the base run';
  const usable = gap.compared + gap.skipped;
  if (series.some((list) => list.length === 0)) {
    bars.push(bar(name, null, 'a run has no curve steps with filmAheadS and rigMs (the total film ahead): by hand'));
  } else if (!known(starts)) {
    bars.push(bar(name, null, 'a run\'s record start minute is not in its samples: by hand'));
  } else if (starts[0] !== starts[1]) {
    bars.push(bar(name, null, `the runs start at different record minutes (${starts[0]} and ${starts[1]}): by hand`));
  } else if (gap.compared === 0 || gap.compared < MIN_COMPARED * usable) {
    bars.push(bar(name, null, `only ${gap.compared} of ${noun(usable, 'sample')} have a base sample within 5 s `
      + `(under ${MIN_COMPARED * 100}%): by hand; worst so far ${gap.worstS === null ? 'none' : `${gap.worstS.toFixed(0)} s`}`));
  } else {
    bars.push(bar(name, gap.worstS <= FILM_AHEAD_GAP_S,
      `at most ${gap.worstS.toFixed(0)} s under (at ${clockOf(gap.atMs)}), over ${noun(gap.compared, 'sample')}, ${gap.skipped} with no base sample skipped`));
  }

  if (release === null) {
    bars.push(bar('release ahead at least min(480, held) - 8 s', null, 'releaseAheadMinS not recorded or no release: by hand'));
  } else if (release >= FULL_DEPTH_S - RELEASE_MARGIN_S) {
    bars.push(bar('release ahead at least min(480, held) - 8 s', true, `${release} s, over 472 s whatever was held`));
  } else {
    bars.push(bar('release ahead at least min(480, held) - 8 s', null,
      `${release} s: under 472 s, so it needs the film held at the raise, which the record does not carry: by hand`));
  }

  const reached = (figures, minute) => figures.lastMinute !== null && figures.lastMinute >= minute;
  const share = '480p on screen 15 points above the base run';
  if (mine.share480p === null || theirs.share480p === null) {
    bars.push(bar(share, null, '480p share of minutes 30-59 not read in one run: by hand'));
  } else if (!reached(mine, WINDOW_END) || !reached(theirs, WINDOW_END) || mine.minutesRead < 30 || theirs.minutesRead < 30) {
    bars.push(bar(share, null, `minutes 30-59 are not all in both reports (${mine.minutesRead} and ${theirs.minutesRead} of 30 rows, `
      + `last minute ${mine.lastMinute} and ${theirs.lastMinute}): by hand`));
  } else {
    bars.push(bar(share, mine.share480p - theirs.share480p >= SHARE_GAIN - 1e-9,
      `${pointsOf(mine.share480p)} against ${pointsOf(theirs.share480p)} in minutes 30-59`));
  }

  bars.push(known(bypass)
    ? bar('bank bypasses at most the base run\'s plus one', bypass[0] <= bypass[1] + ALLOWED_MORE, `${bypass[0]} against ${bypass[1]}`)
    : bar('bank bypasses at most the base run\'s plus one', null, 'bankBypassRequests not recorded in one run: by hand'));

  bars.push(bar('encoder restarts at most the base run\'s plus one', restarts[0] <= restarts[1] + ALLOWED_MORE,
    `${restarts[0]} against ${restarts[1]}`));

  const upgraded = 'upgraded time by minute 45 not below the base run\'s';
  const elapsed = [count(run.report.elapsedMs), count(base.report.elapsedMs)];
  if (mine.upgradedByMinute45 === null || theirs.upgradedByMinute45 === null) {
    bars.push(bar(upgraded, null, 'no snapshot by minute 45 in one run: by hand'));
  } else if (!known(elapsed) || elapsed.some((ms) => ms < UPGRADE_BY_MS)) {
    bars.push(bar(upgraded, null, `a run's last report does not reach minute 45 (${elapsed.map((ms) => ms === null ? 'not recorded' : `${Math.floor(ms / 60000)} min`).join(' and ')}): by hand`));
  } else {
    bars.push(bar(upgraded, mine.upgradedByMinute45 >= theirs.upgradedByMinute45,
      `${(mine.upgradedByMinute45 / 1000).toFixed(0)} s against ${(theirs.upgradedByMinute45 / 1000).toFixed(0)} s`));
  }
  return bars;
}

const verdict = (ok) => (ok === true ? 'pass' : ok === false ? 'FAIL' : 'by hand');

/** The lines to print for the bars: one each, and a last line that says whether the flip is held. */
export function barLines(bars) {
  const lines = bars.map((b) => `  ${verdict(b.ok).padEnd(7)} ${b.name}: ${b.text}`);
  const failed = bars.filter((b) => b.ok === false).length;
  const hand = bars.filter((b) => b.ok === null).length;
  lines.push(failed > 0 ? `${noun(failed, 'bar')} missed: the flip is held`
    : hand > 0 ? `no bar missed, ${hand} to read by hand` : 'every bar passed');
  return lines;
}

function loadRun(name, root) {
  if (!isRunName(name)) throw new Error('a run name is letters, digits, dot, dash and underscore');
  const dir = runDir(name, root);
  const health = readJson(dir, 'health.json');
  const report = health?.final?.report;
  if (report === null || typeof report !== 'object' || Array.isArray(report)) throw new Error(`no health report in run ${name}`);
  const list = (file) => {
    const value = readJson(dir, file);
    if (!Array.isArray(value)) throw new Error(`${file} of run ${name} is not a list`);
    return value;
  };
  const upgrades = Array.isArray(health.upgrades) ? health.upgrades.filter((u) => u !== null && typeof u === 'object') : [];
  return { report, samples: list('samples.json'), requests: list('requests.json'), upgrades, steps: readCurve(dir) };
}

/** Reads both runs from `root` (default scripts/replay/out) and returns the lines of their comparison. */
export function compareRuns(runName, baseName, root) {
  const lines = shortBufferBars({ run: loadRun(runName, root), base: loadRun(baseName, root) });
  return [`${runName} against ${baseName}:`, ...barLines(lines)];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length < 4) throw new Error('usage: node scripts/replay/bars.mjs <short-buffer run> <held-upgrade run> [root]');
    for (const line of compareRuns(process.argv[2], process.argv[3], process.argv[4])) console.log(printable(line, LINE_LIMIT));
  } catch (error) {
    console.error(printable(error?.message ?? error, LINE_LIMIT));
    process.exitCode = 1;
  }
}
