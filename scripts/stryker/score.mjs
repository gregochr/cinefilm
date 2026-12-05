#!/usr/bin/env node
// Adds up the weekly Stryker run's shards (docs/engineering/stryker-shards-plan.md), the `score` job of stryker.yml.
//
//   node scripts/stryker/score.mjs <reports-dir> <shard-count> [summary-json]
//
// <reports-dir> holds one directory per shard, `stryker-report-<n>/`, each with `stryker-incremental.json` (the
// shard's report) and, only when Stryker exited 0, a `complete` marker. Appends the result to $GITHUB_STEP_SUMMARY,
// writes the summary JSON (default `stryker-summary.json`) and exits 1 when a shard has no report or no `complete`
// marker, or the score is under the floor ($STRYKER_BREAK, a whole number; unset means no floor).
// Each file's mutants are taken only from the shard that owns it (shard.mjs's assignment).

import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assignment, compareCodeUnits } from './shard.mjs';

const STATUSES = ['Killed', 'Timeout', 'Survived', 'NoCoverage', 'Ignored', 'RuntimeError', 'CompileError'];

/**
 * Keeps the files of `report` that `owned` (a Set of paths) names; the others belong to another shard and are
 * returned by name, to be ignored and logged.
 * @returns {{files: Object<string, object>, foreign: string[]}}
 */
export function selectOwned(report, owned) {
  const files = {};
  const foreign = [];
  for (const [path, file] of Object.entries(report.files ?? {})) {
    if (owned.has(path)) files[path] = file;
    else foreign.push(path);
  }
  return { files, foreign };
}

/** Mutant counts by status over the files. */
export function countStatuses(files) {
  const counts = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  for (const file of Object.values(files)) {
    for (const mutant of file.mutants ?? []) counts[mutant.status] = (counts[mutant.status] ?? 0) + 1;
  }
  return counts;
}

/** (Killed + Timeout) over (Killed + Timeout + Survived + NoCoverage), as Stryker counts it: the rest are left out. */
export function scoreParts(counts) {
  const detected = counts.Killed + counts.Timeout;
  return { detected, valid: detected + counts.Survived + counts.NoCoverage };
}

/** The score in percent, or null when no mutant counts. */
export function scorePercent(counts) {
  const { detected, valid } = scoreParts(counts);
  return valid === 0 ? null : (100 * detected) / valid;
}

/** The floor as a whole number, or null when unset; throws on anything else (a typo must not switch it off). */
export function parseFloor(raw) {
  if (raw === undefined || raw === '') return null;
  if (!/^\d+$/.test(raw.trim()) || Number(raw) > 100) {
    throw new Error(`STRYKER_BREAK must be a whole number from 0 to 100, got "${raw}"`);
  }
  return Number(raw);
}

/** True when the score reaches the floor (exactly at it passes). No floor always passes; no scored mutant never does. */
export function meetsFloor(counts, floor) {
  if (floor === null) return true;
  const { detected, valid } = scoreParts(counts);
  return valid > 0 && detected * 100 >= floor * valid;
}

/** Each file's total mutant time in ms: the sum of its mutants' `duration` (a mutant without one counts 0). */
export function fileDurations(files) {
  return Object.fromEntries(
    Object.entries(files).map(([path, file]) => [path, (file.mutants ?? []).reduce((sum, m) => sum + (m.duration ?? 0), 0)]),
  );
}

/**
 * The summary JSON: each file's mutants with status, location, mutator and duration. No `testFiles`, `killedBy` or
 * `coveredBy`: test ids are numbered per report, so merged they would point at the wrong tests.
 */
export function summaryFiles(files) {
  const out = {};
  for (const [path, file] of Object.entries(files)) {
    out[path] = {
      mutants: (file.mutants ?? []).map((m) => ({
        id: m.id,
        mutatorName: m.mutatorName,
        status: m.status,
        location: m.location,
        replacement: m.replacement,
        duration: m.duration,
      })),
    };
  }
  return out;
}

function pct(score) {
  return score === null ? 'n/a' : `${score.toFixed(2)}%`;
}

/** One shard's line for the step summary. */
export function shardLine(shard) {
  if (!shard.report) return `- Shard ${shard.shard}: **no report** (${shard.problem})`;
  const counts = countStatuses(shard.files);
  const mutants = Object.values(counts).reduce((a, b) => a + b, 0);
  const state = shard.complete ? 'complete' : 'NOT complete (partial counts)';
  const ignored = shard.foreign.length ? `; ignored ${shard.foreign.length} file(s) of another shard: ${shard.foreign.join(', ')}` : '';
  return (
    `- Shard ${shard.shard}: ${Object.keys(shard.files).length} files, ${mutants} mutants, ` +
    `${counts.Survived} survived, ${state}${ignored}`
  );
}

/**
 * Adds up the shards.
 * @param {{shard: number, report: object|null, problem?: string, complete: boolean, files: object, foreign: string[]}[]} shards
 * @param {number|null} floor
 * @returns {{ok: boolean, failures: string[], counts: object, score: number|null, markdown: string, summary: object}}
 */
export function evaluate(shards, floor) {
  const allFiles = {};
  const failures = [];
  for (const shard of shards) {
    Object.assign(allFiles, shard.files);
    if (!shard.report) failures.push(`shard ${shard.shard} has no report (${shard.problem})`);
    else if (!shard.complete) failures.push(`shard ${shard.shard} is not complete (no complete marker: stopped or failed)`);
  }
  const counts = countStatuses(allFiles);
  const score = scorePercent(counts);
  if (!meetsFloor(counts, floor)) failures.push(`the score ${pct(score)} is under the floor of ${floor}%`);

  const durations = fileDurations(allFiles);
  const slowest = Object.entries(durations).sort((a, b) => b[1] - a[1] || compareCodeUnits(a[0], b[0]));
  const markdown = [
    '### Stryker mutation testing',
    '',
    `Score **${pct(score)}**: ${counts.Killed} killed, ${counts.Survived} survived, ${counts.Timeout} timed out, ` +
      `${counts.NoCoverage} no coverage, ${counts.Ignored} ignored. Floor ${floor === null ? 'none' : `${floor}%`}.`,
    '',
    ...shards.map(shardLine),
    ...(failures.length ? ['', '**Failed:**', ...failures.map((f) => `- ${f}`)] : []),
    '',
    '<details><summary>Total mutant time per file (seconds)</summary>',
    '',
    ...slowest.map(([path, ms]) => `- ${path}: ${(ms / 1000).toFixed(1)}`),
    '',
    '</details>',
    '',
  ].join('\n');

  const summary = {
    score,
    floor,
    counts,
    shards: shards.map((s) => ({
      shard: s.shard,
      report: Boolean(s.report),
      complete: s.complete,
      files: Object.keys(s.files).length,
      counts: countStatuses(s.files),
    })),
    fileDurationMs: durations,
    files: summaryFiles(allFiles),
  };
  return { ok: failures.length === 0, failures, counts, score, markdown, summary };
}

/**
 * Reads the downloaded artifact directories. A shard's report is read for the files `owners[n - 1]` names only.
 * @param {string} dir
 * @param {Set<string>[]} owners the files each shard owns, index 0 is shard 1
 */
export function loadShards(dir, owners) {
  return owners.map((owned, index) => {
    const shard = index + 1;
    const base = join(dir, `stryker-report-${shard}`);
    const file = join(base, 'stryker-incremental.json');
    const complete = existsSync(join(base, 'complete'));
    if (!existsSync(file)) {
      return { shard, report: null, problem: 'no stryker-incremental.json downloaded', complete, files: {}, foreign: [] };
    }
    let report;
    try {
      report = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      return { shard, report: null, problem: `unreadable: ${error.message}`, complete, files: {}, foreign: [] };
    }
    return { shard, report, complete, ...selectOwned(report, owned) };
  });
}

export async function main(argv, env = process.env) {
  const [dir, rawCount, out = 'stryker-summary.json'] = argv;
  const count = Number(rawCount);
  if (!dir || !Number.isInteger(count) || count < 1) {
    process.stderr.write('usage: score.mjs <reports-dir> <shard-count> [summary-json]\n');
    process.exitCode = 2;
    return;
  }
  const dealt = await assignment(count);
  const result = evaluate(loadShards(dir, dealt.map((s) => new Set(s.files))), parseFloor(env.STRYKER_BREAK));
  process.stdout.write(result.markdown);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, result.markdown);
  writeFileSync(out, JSON.stringify(result.summary));
  if (!result.ok) {
    process.stderr.write(`score.mjs: ${result.failures.join('; ')}\n`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main(process.argv.slice(2));
}
