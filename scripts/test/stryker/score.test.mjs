// Tests of scripts/stryker/score.mjs: run by scripts/test/stryker.test.sh with `node --test`.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import {
  countStatuses,
  evaluate,
  fileDurations,
  loadShards,
  meetsFloor,
  parseFloor,
  scorePercent,
  selectOwned,
  shardLine,
  summaryFiles,
} from '../../stryker/score.mjs';
import { assignment, compareCodeUnits } from '../../stryker/shard.mjs';

function mutant(status, extra = {}) {
  return {
    id: '1',
    mutatorName: 'ConditionalExpression',
    status,
    location: { start: { line: 1, column: 1 }, end: { line: 1, column: 2 } },
    replacement: 'true',
    killedBy: ['7'],
    coveredBy: ['7', '8'],
    duration: 10,
    ...extra,
  };
}

function fileOf(...statuses) {
  return { language: 'javascript', source: 'x', mutants: statuses.map((s) => mutant(s)) };
}

function reportOf(files) {
  return { schemaVersion: '2', testFiles: { 'a.test.js': {} }, files };
}

// Shard 1 owns a.js and b.js, shard 2 owns c.js; a.js: 3 killed + 1 survived, b.js: 1 timeout + 1 no coverage + 1
// ignored, c.js: 2 killed + 1 runtime error + 1 compile error.
function twoShards() {
  const owners = [new Set(['src/a.js', 'src/b.js']), new Set(['src/c.js'])];
  const reports = [
    reportOf({
      'src/a.js': fileOf('Killed', 'Killed', 'Killed', 'Survived'),
      'src/b.js': fileOf('Timeout', 'NoCoverage', 'Ignored'),
    }),
    reportOf({ 'src/c.js': fileOf('Killed', 'Killed', 'RuntimeError', 'CompileError') }),
  ];
  return reports.map((report, i) => ({ shard: i + 1, report, complete: true, ...selectOwned(report, owners[i]) }));
}

test('the score and counts of a two-shard fixture are exact', () => {
  const result = evaluate(twoShards(), 50);
  assert.deepEqual(result.counts, {
    Killed: 5, Timeout: 1, Survived: 1, NoCoverage: 1, Ignored: 1, RuntimeError: 1, CompileError: 1,
  });
  // (5 + 1) / (5 + 1 + 1 + 1) = 75%; Ignored, RuntimeError and CompileError are left out.
  assert.equal(result.score, 75);
  assert.ok(result.ok);
  assert.match(result.markdown, /Score \*\*75\.00%\*\*: 5 killed, 1 survived, 1 timed out, 1 no coverage, 1 ignored\. Floor 50%\./);
});

test('shard lines give files, mutants, survivors and whether the shard completed', () => {
  const [one, two] = twoShards();
  assert.equal(shardLine(one), '- Shard 1: 2 files, 7 mutants, 1 survived, complete');
  assert.equal(shardLine({ ...two, complete: false }), '- Shard 2: 1 files, 4 mutants, 0 survived, NOT complete (partial counts)');
});

test('a file in a report of a shard that does not own it is ignored, and named', () => {
  const owners = new Set(['src/a.js']);
  const { files, foreign } = selectOwned(reportOf({ 'src/a.js': fileOf('Killed'), 'src/z.js': fileOf('Survived') }), owners);
  assert.deepEqual(Object.keys(files), ['src/a.js']);
  assert.deepEqual(foreign, ['src/z.js']);
  const shard = { shard: 1, report: {}, complete: true, files, foreign };
  assert.match(shardLine(shard), /ignored 1 file\(s\) of another shard: src\/z\.js/);
  assert.equal(countStatuses(files).Survived, 0);
});

test('under the floor fails, at the floor passes', () => {
  const shards = twoShards();
  const under = evaluate(shards, 76);
  assert.equal(under.ok, false);
  assert.match(under.failures.join(), /75\.00% is under the floor of 76%/);
  assert.equal(evaluate(shards, 75).ok, true);
  assert.equal(evaluate(shards, null).ok, true);
  assert.equal(meetsFloor({ Killed: 0, Timeout: 0, Survived: 0, NoCoverage: 0 }, 95), false);
  assert.equal(meetsFloor({ Killed: 0, Timeout: 0, Survived: 0, NoCoverage: 0 }, null), true);
  assert.equal(scorePercent({ Killed: 0, Timeout: 0, Survived: 0, NoCoverage: 0 }), null);
});

test('the floor is a whole number from 0 to 100, or unset', () => {
  assert.equal(parseFloor(undefined), null);
  assert.equal(parseFloor(''), null);
  assert.equal(parseFloor('95'), 95);
  for (const bad of ['9.5', 'abc', '101', '-1']) assert.throws(() => parseFloor(bad), /whole number/);
});

test('a missing report fails and is named, and the others still count', () => {
  const [one] = twoShards();
  const missing = { shard: 2, report: null, problem: 'no stryker-incremental.json downloaded', complete: false, files: {}, foreign: [] };
  const result = evaluate([one, missing], null);
  assert.equal(result.ok, false);
  assert.match(result.failures.join(), /shard 2 has no report/);
  assert.match(result.markdown, /Shard 2: \*\*no report\*\*/);
  assert.equal(result.counts.Killed, 3);
});

test('a missing complete marker fails and is named, and its partial counts reach the summary', () => {
  const [one, two] = twoShards();
  const result = evaluate([one, { ...two, complete: false }], null);
  assert.equal(result.ok, false);
  assert.match(result.failures.join(), /shard 2 is not complete/);
  assert.match(result.markdown, /Shard 2: 1 files, 4 mutants, 0 survived, NOT complete/);
  assert.equal(result.counts.Killed, 5);
  assert.equal(result.summary.shards[1].complete, false);
  assert.equal(result.summary.shards[1].counts.Killed, 2);
});

test('a file with no mutants is not an error', () => {
  const shards = twoShards();
  shards[0].report.files = {};
  const owned = selectOwned(shards[0].report, new Set(['src/a.js']));
  const result = evaluate([{ ...shards[0], ...owned }, shards[1]], null);
  assert.ok(result.ok);
  assert.equal(result.score, 100);
  const empty = evaluate([{ shard: 1, report: {}, complete: true, files: { 'src/e.js': { mutants: [] } }, foreign: [] }], null);
  assert.ok(empty.ok);
  assert.equal(empty.score, null);
});

test('a score of nothing under a floor fails', () => {
  const result = evaluate([{ shard: 1, report: {}, complete: true, files: {}, foreign: [] }], 95);
  assert.equal(result.ok, false);
  assert.match(result.failures.join(), /n\/a is under the floor of 95%/);
});

test('each file total mutant duration is the sum of its mutants, a missing one counting 0', () => {
  const files = {
    'src/a.js': { mutants: [mutant('Killed', { duration: 100 }), mutant('Survived', { duration: 260 })] },
    'src/b.js': { mutants: [mutant('Killed', { duration: undefined })] },
    'src/c.js': { mutants: [] },
  };
  assert.deepEqual(fileDurations(files), { 'src/a.js': 360, 'src/b.js': 0, 'src/c.js': 0 });
  const result = evaluate([{ shard: 1, report: {}, complete: true, files, foreign: [] }], null);
  assert.match(result.markdown, /- src\/a\.js: 0\.4\n/);
  assert.deepEqual(result.summary.fileDurationMs, { 'src/a.js': 360, 'src/b.js': 0, 'src/c.js': 0 });
});

test('the summary JSON keeps status, location, mutator and duration and drops testFiles, killedBy and coveredBy', () => {
  const result = evaluate(twoShards(), null);
  const text = JSON.stringify(result.summary);
  for (const dropped of ['testFiles', 'killedBy', 'coveredBy']) assert.ok(!text.includes(dropped), dropped);
  const first = result.summary.files['src/a.js'].mutants[0];
  assert.deepEqual(Object.keys(first).sort(compareCodeUnits), ['duration', 'id', 'location', 'mutatorName', 'replacement', 'status']);
  assert.equal(first.duration, 10);
  assert.deepEqual(Object.keys(summaryFiles({ 'x.js': {} })['x.js']), ['mutants']);
});

test('loadShards reads each shard directory, and names a missing report, a bad one and a missing marker', () => {
  const dir = mkdtempSync(join(tmpdir(), 'score-load-'));
  try {
    const owners = [new Set(['src/a.js']), new Set(['src/c.js']), new Set(['src/d.js']), new Set(['src/e.js'])];
    // shard 1: report and marker; shard 2: report, no marker; shard 3: unreadable report; shard 4: no directory
    mkdirSync(join(dir, 'stryker-report-1'));
    writeFileSync(join(dir, 'stryker-report-1/stryker-incremental.json'), JSON.stringify(reportOf({ 'src/a.js': fileOf('Killed'), 'src/x.js': fileOf('Killed') })));
    writeFileSync(join(dir, 'stryker-report-1/complete'), '');
    mkdirSync(join(dir, 'stryker-report-2'));
    writeFileSync(join(dir, 'stryker-report-2/stryker-incremental.json'), JSON.stringify(reportOf({ 'src/c.js': fileOf('Survived') })));
    mkdirSync(join(dir, 'stryker-report-3'));
    writeFileSync(join(dir, 'stryker-report-3/stryker-incremental.json'), '{not json');
    const shards = loadShards(dir, owners);
    assert.equal(shards[0].complete, true);
    assert.deepEqual(Object.keys(shards[0].files), ['src/a.js']);
    assert.deepEqual(shards[0].foreign, ['src/x.js']);
    assert.equal(shards[1].complete, false);
    assert.equal(shards[1].report !== null, true);
    assert.equal(shards[2].report, null);
    assert.match(shards[2].problem, /unreadable/);
    assert.equal(shards[3].report, null);
    assert.match(shards[3].problem, /no stryker-incremental\.json/);
    const result = evaluate(shards, null);
    assert.equal(result.failures.length, 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// The command itself, spawned: fixtures come from the real assignment of 2 shards and a temp reports directory.
const SCORE = resolve(dirname(fileURLToPath(import.meta.url)), '../../stryker/score.mjs');

function runScore(args, env = {}) {
  const clean = { ...process.env };
  delete clean.STRYKER_BREAK;
  delete clean.GITHUB_STEP_SUMMARY;
  return spawnSync(process.execPath, [SCORE, ...args], { encoding: 'utf8', timeout: 30000, env: { ...clean, ...env } });
}

// Writes shard `n`'s directory: a report holding exactly its owned files, each with two mutants of `status`.
function writeShard(dir, shards, n, status, { complete = true } = {}) {
  const base = join(dir, `stryker-report-${n}`);
  mkdirSync(base, { recursive: true });
  const files = Object.fromEntries(shards[n - 1].files.map((path) => [path, fileOf(status, status)]));
  writeFileSync(join(base, 'stryker-incremental.json'), JSON.stringify(reportOf(files)));
  if (complete) writeFileSync(join(base, 'complete'), '');
}

function withTemp(body) {
  const dir = mkdtempSync(join(tmpdir(), 'score-main-'));
  try {
    return body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('the command with only shard 1 present exits 1 naming shard 2, and still writes the summary files', async () => {
  const shards = await assignment(2);
  withTemp((dir) => {
    writeShard(dir, shards, 1, 'Killed');
    const out = join(dir, 'summary.json');
    const step = join(dir, 'step.md');
    const result = runScore([dir, '2', out], { GITHUB_STEP_SUMMARY: step });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /shard 2 has no report/);
    const summary = JSON.parse(readFileSync(out, 'utf8'));
    assert.equal(summary.shards[1].report, false);
    assert.equal(summary.shards[0].complete, true);
    assert.match(readFileSync(step, 'utf8'), /### Stryker mutation testing[\s\S]*Shard 2: \*\*no report\*\*/);
  });
});

test('the command with both shards complete and every mutant killed exits 0 at a floor of 95', async () => {
  const shards = await assignment(2);
  withTemp((dir) => {
    writeShard(dir, shards, 1, 'Killed');
    writeShard(dir, shards, 2, 'Killed');
    const out = join(dir, 'summary.json');
    const result = runScore([dir, '2', out], { STRYKER_BREAK: '95' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(readFileSync(out, 'utf8')).score, 100);
  });
});

test('the command with both shards complete and every mutant surviving exits 1 naming the floor', async () => {
  const shards = await assignment(2);
  withTemp((dir) => {
    writeShard(dir, shards, 1, 'Survived');
    writeShard(dir, shards, 2, 'Survived');
    const result = runScore([dir, '2', join(dir, 'summary.json')], { STRYKER_BREAK: '95' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /under the floor of 95%/);
  });
});

test('the command exits 2 with a usage message on no arguments and on a shard count of 0', () => {
  for (const args of [[], ['reports', '0']]) {
    const result = runScore(args);
    assert.equal(result.status, 2, `args ${JSON.stringify(args)}`);
    assert.match(result.stderr, /usage: score\.mjs/);
  }
});
