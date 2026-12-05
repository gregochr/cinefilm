// Tests of scripts/stryker/shard.mjs: run by scripts/test/stryker.test.sh with `node --test`.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  assertEnoughFiles,
  assignment,
  compareCodeUnits,
  dealFiles,
  expandMutate,
  fsGlob,
  parseArgs,
  realFiles,
} from '../../stryker/shard.mjs';

const SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), '../../stryker/shard.mjs');

function sized(sizes) {
  return Object.entries(sizes).map(([path, size]) => ({ path, size }));
}

function allPaths(shards) {
  return shards.flatMap((s) => s.files);
}

test('every file lands in exactly one of 16 shards for a fixture set', () => {
  const files = sized(Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`src/f${String(i).padStart(2, '0')}.js`, 100 + ((i * 37) % 91)])));
  const shards = dealFiles(files, 16);
  assert.equal(shards.length, 16);
  assert.deepEqual(allPaths(shards).sort(compareCodeUnits), files.map((f) => f.path).sort(compareCodeUnits));
  assert.ok(shards.every((s) => s.files.length >= 1));
});

test('the same input gives the same answer twice, whatever its order', () => {
  const files = sized({ 'a.js': 5, 'b.js': 9, 'c.js': 5, 'd.js': 1, 'e.js': 9 });
  const once = dealFiles(files, 3);
  assert.deepEqual(dealFiles(files, 3), once);
  assert.deepEqual(dealFiles([...files].reverse(), 3), once);
});

test('files are dealt largest first to the shard with the fewest bytes', () => {
  const shards = dealFiles(sized({ big: 10, mid: 6, small: 4, tiny: 3, least: 1 }), 2);
  // big -> 1 (10); mid -> 2 (6); small -> 2 (10); tiny -> 1 (13) (shard 1 and 2 tie at 10: lowest number);
  // least -> 2 (11).
  assert.deepEqual(shards.map((s) => s.files), [['big', 'tiny'], ['mid', 'small', 'least']]);
  assert.deepEqual(shards.map((s) => s.bytes), [13, 11]);
});

test('equal sizes are ordered by path and ties between shards go to the lowest number', () => {
  const shards = dealFiles(sized({ 'z.js': 7, 'a.js': 7, 'm.js': 7 }), 3);
  assert.deepEqual(shards.map((s) => s.files), [['a.js'], ['m.js'], ['z.js']]);
  const four = dealFiles(sized({ 'b.js': 7, 'a.js': 7, 'c.js': 7 }), 2);
  assert.deepEqual(four.map((s) => s.files), [['a.js', 'c.js'], ['b.js']]);
});

test('a file bigger than a share is alone in its shard', () => {
  const shards = dealFiles(sized({ 'huge.js': 100, 'a.js': 10, 'b.js': 10, 'c.js': 10, 'd.js': 10 }), 3);
  assert.deepEqual(shards[0].files, ['huge.js']);
  assert.equal(allPaths(shards.slice(1)).length, 4);
});

test('! entries are stripped, passed as exclude and honoured, and never used as patterns', () => {
  const calls = [];
  const listing = ['src/api/a.js', 'src/api/fixtureServer.js', 'src/api/a.test.js', 'src/state/s.js'];
  const glob = (pattern, excludes) => {
    calls.push({ pattern, excludes });
    const prefix = pattern.replace('*.js', '');
    return listing.filter((f) => f.startsWith(prefix) && !excludes.includes(f));
  };
  const files = expandMutate(['src/api/*.js', '!src/api/fixtureServer.js', 'src/state/*.js', '!src/api/a.test.js'], glob);
  assert.deepEqual(files, ['src/api/a.js', 'src/state/s.js']);
  assert.ok(calls.every((c) => !c.pattern.startsWith('!')));
  assert.ok(calls.every((c) => c.excludes.length === 2 && c.excludes.every((e) => !e.startsWith('!'))));
});

test('expandMutate lists a file matched by two patterns once, sorted', () => {
  const glob = (pattern) => (pattern === 'x' ? ['b.js', 'a.js'] : ['a.js']);
  assert.deepEqual(expandMutate(['x', 'y'], glob), ['a.js', 'b.js']);
});

test('the real fs.globSync honours the excluded path where a ! pattern in the list would not', () => {
  const dir = mkdtempSync(join(tmpdir(), 'shard-glob-'));
  try {
    mkdirSync(join(dir, 'src/api'), { recursive: true });
    for (const name of ['keep.js', 'fixtureServer.js', 'keep.test.js']) writeFileSync(join(dir, 'src/api', name), 'x');
    const files = expandMutate(['src/api/*.js', '!src/api/fixtureServer.js', '!src/**/*.test.js'], fsGlob(dir));
    assert.deepEqual(files, ['src/api/keep.js']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the real expansion of the config is dealt to 16 shards, each file once', async () => {
  const files = await realFiles();
  const paths = files.map((f) => f.path);
  assert.ok(paths.length >= 16);
  assert.ok(!paths.some((p) => p.endsWith('.test.js') || p.endsWith('fixtureServer.js') || p.endsWith('fixtureSearchIndex.js')));
  assert.ok(paths.includes('src/player/hlsjsEngine.js'));
  const shards = await assignment(16);
  assert.deepEqual(allPaths(shards).sort(compareCodeUnits), [...paths].sort(compareCodeUnits));
  assert.ok(shards.every((s) => s.files.length >= 1));
});

test('parseArgs accepts a shard within its count', () => {
  assert.deepEqual(parseArgs(['3', '16']), { shard: 3, count: 16 });
  assert.deepEqual(parseArgs(['16', '16']), { shard: 16, count: 16 });
});

test('parseArgs rejects 0, a shard past the count, a non-number and a wrong number of arguments', () => {
  assert.throws(() => parseArgs(['0', '16']), /between 1 and 16/);
  assert.throws(() => parseArgs(['17', '16']), /between 1 and 16/);
  assert.throws(() => parseArgs(['1', '0']), /at least 1/);
  assert.throws(() => parseArgs(['one', '16']), /not a whole number/);
  assert.throws(() => parseArgs(['1', '1.5']), /not a whole number/);
  assert.throws(() => parseArgs(['1']), /usage/);
});

test('more shards than files is an error', () => {
  assert.throws(() => assertEnoughFiles(5, 6), /would be empty/);
  assert.doesNotThrow(() => assertEnoughFiles(6, 6));
});

function run(...args) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', timeout: 30000 });
}

test('the command prints the shard comma-separated and exits 0', () => {
  const result = run('1', '16');
  assert.equal(result.status, 0);
  assert.match(result.stdout, /^src\/[^\n,]+(,src\/[^\n,]+)*\n$/);
});

test('the command exits 2 with a message on bad arguments and on more shards than files', () => {
  for (const args of [['0', '16'], ['17', '16'], ['x', '16'], ['1', '100000'], []]) {
    const result = run(...args);
    assert.equal(result.status, 2, `args ${JSON.stringify(args)}`);
    assert.match(result.stderr, /^shard\.mjs: /);
    assert.equal(result.stdout, '');
  }
});
