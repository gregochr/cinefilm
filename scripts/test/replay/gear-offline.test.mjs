// scripts/replay/gear-offline.mjs: the gear run over a segments.json with the player's own link estimate. The files here
// are made up (invented minutes and speeds, no place, time of day or journey); the gear's own rules are tested in
// frontend/src/player.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { formatMinute, offlineGear, parseArgs, readSegments, run } from '../../replay/gear-offline.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROGRAM = join(HERE, '..', '..', 'replay', 'gear-offline.mjs');
const tmp = mkdtempSync(join(tmpdir(), 'gear-offline-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

const T0 = 1e12;
// A finished 2xx download: 500,000 bytes in 2.2 s, the first byte after 0.2 s (2,000 kbit/s over a 2 s transfer).
const segment = (startMs, more = {}) => ({
  rung: '480p', file: 'seg-1.ts', status: 200, bytes: 500000, startMs, ttfbMs: 200, totalMs: 2200,
  failed: false, canceled: false, unfinished: false, ...more,
});
const failed500 = (startMs) => segment(startMs, { status: 500, bytes: null, ttfbMs: null, totalMs: 1000 });
const fileOf = (segments) => JSON.stringify({ segments });
// `count` downloads of `kbps`, 2 s long with the first byte after 0.1 s, one every 9 s.
const steady = (kbps, count) => Array.from({ length: count }, (_, i) => segment(T0 + i * 9000, {
  bytes: (kbps * 2000) / 8, totalMs: 2000, ttfbMs: 100,
}));

describe('readSegments: each download as an attempt of the player\'s link estimate', () => {
  const one = (more) => readSegments(fileOf([segment(T0, more)]));

  test('a 2xx is completed: wait to the first byte, the rest transfer, bytes on the wire', () => {
    assert.deepEqual(one(), [{ startMs: T0, endMs: T0 + 2200, waitS: 0.2, transferS: 2, bytes: 500000, cause: 'completed' }]);
  });

  test('no first-byte time is no wait; one past the total is the whole time as wait; one under 0 is no wait', () => {
    assert.deepEqual([one({ ttfbMs: null })[0].waitS, one({ ttfbMs: null })[0].transferS], [0, 2.2]);
    assert.deepEqual([one({ ttfbMs: 5000 })[0].waitS, one({ ttfbMs: 5000 })[0].transferS], [2.2, 0]);
    assert.deepEqual([one({ ttfbMs: -5 })[0].waitS, one({ ttfbMs: -5 })[0].transferS], [0, 2.2]);
  });

  test('a failed download that was not cancelled, and any non-2xx answer but a 503, is a failure: 0 bytes, its time as wait', () => {
    const failure = { startMs: T0, endMs: T0 + 1000, waitS: 1, transferS: 0, bytes: 0, cause: 'failure' };
    assert.deepEqual(one({ failed: true, status: null, bytes: null, ttfbMs: null, totalMs: 1000 }), [failure]);
    for (const status of [300, 404, 500, 502, 599]) assert.deepEqual(one({ status, totalMs: 1000 }), [failure], String(status));
  });

  test('cancelled and unfinished downloads, a 503, a status that is not an answer, no bytes and no time are left out', () => {
    for (const more of [
      { canceled: true }, { unfinished: true }, { status: 503 }, { status: 199 }, { status: 600 }, { status: null }, { bytes: null },
      { bytes: 0 }, { totalMs: 0 }, { totalMs: null }, { startMs: null }, { failed: true, canceled: true },
    ]) assert.deepEqual(one(more), [], JSON.stringify(more));
    assert.deepEqual(readSegments(fileOf([null, 5, 'x'])), []);
  });

  test('2xx edges: 200 and 299 count; they are in start order whatever the file\'s', () => {
    assert.equal(one({ status: 299 }).length, 1);
    const both = readSegments(fileOf([segment(T0 + 5000), segment(T0)]));
    assert.deepEqual(both.map((a) => a.startMs), [T0, T0 + 5000]);
  });

  test('a file that is not JSON, has no segments list or too long a one is refused, with no value in the message', () => {
    assert.throws(() => readSegments('{nope secret-value'), { message: 'the segments file cannot be read as JSON' });
    const message = 'the segments file must hold a segments list of 100000 or fewer';
    assert.throws(() => readSegments('{}'), { message });
    assert.throws(() => readSegments('{"segments":"x"}'), { message });
    assert.throws(() => readSegments('null'), { message });
    assert.equal(readSegments(JSON.stringify({ segments: new Array(100000).fill(null) })).length, 0);
    assert.throws(() => readSegments(JSON.stringify({ segments: new Array(100001).fill(null) })), { message });
  });
});

describe('offlineGear: the player\'s own estimate on the real attempts', () => {
  test('a minute with one 2xx and five failures: B is the one transfer x 0.8, W the mean wait x 1.25', () => {
    const rows = offlineGear(readSegments(fileOf([segment(T0), ...[1, 2, 3, 4, 5].map((i) => failed500(T0 + i * 5000))])));
    assert.equal(rows.length, 1);
    // 500,000 bytes over 2 s is 2,000 kbit/s, x 0.8; waits (0.2 + 5 x 1) / 6 s, x 1.25
    for (const id of ['240p', '360p', '480p']) {
      assert.deepEqual(rows[0].links[id], { waitS: (5.2 / 6) * 1.25, kbps: 1600, source: 'long' }, id);
    }
    assert.equal(rows[0].stall, false);
  });

  test('an attempt that spans two minutes counts in the minute it ends in, by its active time', () => {
    const rows = offlineGear(readSegments(fileOf([segment(T0, { totalMs: 70000, ttfbMs: 1000, bytes: 3000000 })])));
    assert.deepEqual(rows.map((r) => r.minute), [0, 1]);
    assert.equal(rows[0].links['240p'], null);
    // 3,000,000 bytes over 69 s, x 0.8; one wait of 1 s, x 1.25
    assert.deepEqual(rows[1].links['240p'], { waitS: 1.25, kbps: 278.26086956521743, source: 'long' });
  });

  test('with no attempt that counts there are no minutes', () => {
    assert.deepEqual(offlineGear([]), []);
  });

  const six = readSegments(fileOf(steady(6000, 8)));

  test('train rules by default: the ladder stops at 480p, K is 180 s and the pair is not above it', () => {
    const rows = offlineGear(six);
    assert.deepEqual(rows.map((r) => r.kS), [180, 180]);
    assert.deepEqual(rows.map((r) => r.plan), [{ a: '480p', b: null, f: 0 }, { a: '480p', b: null, f: 0 }]);
    assert.deepEqual(rows.map((r) => r.played), [{ '480p': 220 }, { '480p': 52 }]);
    assert.deepEqual(Object.keys(rows[0].links), ['240p', '360p', '480p']);
    assert.deepEqual(offlineGear(six, { train: true }), rows);
  });

  test('--home turns them off: the whole ladder, K from the slumps (90 s), the pair of 720p and 1080p', () => {
    const rows = offlineGear(six, { train: false });
    assert.deepEqual(rows.map((r) => r.kS), [90, 90]);
    assert.deepEqual(rows.map((r) => r.plan.a + '+' + r.plan.b), ['720p+1080p', '720p+1080p']);
    assert.deepEqual(rows.map((r) => r.played), [{ '720p': 16, '1080p': 44 }, { '1080p': 12 }]);
    assert.deepEqual(Object.keys(rows[0].links), ['240p', '360p', '480p', '720p', '1080p']);
    assert.deepEqual(rows[0].links['1080p'], { waitS: 0.12499999999999999, kbps: 5052.631578947368, source: 'long' });
  });

  test('the floor pair\'s dropped end target decides its fragments: 360p is played; without the flag 240p would be', () => {
    const rows = offlineGear(readSegments(fileOf(steady(460, 10))), { holdS: 450 });
    assert.deepEqual(rows.map((r) => r.plan.a + '+' + r.plan.b), ['240p+360p', '240p+360p']);
    assert.deepEqual(rows.map((r) => r.played), [{ '360p': 28 }, { '360p': 16 }]);
    // a shorter hold does not pass the same test at the same link
    assert.deepEqual(offlineGear(readSegments(fileOf(steady(460, 10))), { holdS: 200 }).map((r) => r.played), [{ '240p': 64 }, { '240p': 32 }]);
  });

  test('h falls a second a second and a link that gives nothing is a stall, not a stall before it', () => {
    const rows = offlineGear(readSegments(fileOf([failed500(T0), failed500(T0 + 30000), failed500(T0 + 70000)])), { holdS: 20 });
    assert.deepEqual(rows.map((r) => r.stall), [true, true]);
    assert.deepEqual(rows.map((r) => r.hS), [0, 0]);
    const calm = offlineGear(six, { holdS: 120 });
    assert.deepEqual(calm.map((r) => r.stall), [false, false]);
  });
});

describe('formatMinute', () => {
  const row = (more) => ({
    minute: 3, kS: 180, hS: 211.6, stall: false, plan: { a: '720p', b: '1080p', f: 0.4303 }, played: { '720p': 60 },
    links: { '240p': { kbps: 1600.4, waitS: 1.0833, source: 'long' }, '360p': null }, ...more,
  });

  test('K, h, the pair and its share, the film at each rung and each rung\'s estimate', () => {
    assert.equal(formatMinute(row()), '   3 K 180 h 212  720p+1080p f=0.43  720p 60s  | 240p 1600 kbit/s w1.08 long; 360p none');
    assert.equal(
      formatMinute(row({ played: { '1080p': 20, '720p': 40 } })),
      '   3 K 180 h 212  720p+1080p f=0.43  1080p 20s, 720p 40s  | 240p 1600 kbit/s w1.08 long; 360p none',
    );
  });

  test('a rung alone, nothing fetched, and a stall', () => {
    assert.equal(
      formatMinute(row({ plan: { a: '480p', b: null, f: 0 }, played: {}, stall: true })),
      '   3 K 180 h 212  480p               nothing fetched  STALL  | 240p 1600 kbit/s w1.08 long; 360p none',
    );
  });
});

describe('parseArgs', () => {
  test('a path and its options, the train rules on unless --home', () => {
    assert.deepEqual(parseArgs(['/x/segments.json']), { path: '/x/segments.json', options: { train: true } });
    assert.deepEqual(parseArgs(['--hold-s', '0', '/x/s.json', '--home', '--film-left-s', '1']), {
      path: '/x/s.json', options: { train: false, holdS: 0, filmLeftS: 1 },
    });
  });

  test('refuses no path, two paths, an unknown or repeated option, and a value that is not a whole number in range', () => {
    assert.throws(() => parseArgs([]), { message: /^usage: / });
    assert.throws(() => parseArgs(['--hold-s', '5']), { message: /^usage: / });
    assert.throws(() => parseArgs(['/a', '/b']), { message: 'give the segments file once' });
    assert.throws(() => parseArgs(['/a', '--wat', '1']), { message: 'unknown option --wat' });
    assert.throws(() => parseArgs(['/a', '--keep-s', '1']), { message: 'unknown option --keep-s' });
    assert.throws(() => parseArgs(['/a', '--hold-s', '1', '--hold-s', '2']), { message: '--hold-s was given twice' });
    assert.throws(() => parseArgs(['/a', '--home', '--home']), { message: '--home was given twice' });
    for (const bad of ['-1', '1.5', 'x', '', '1234567']) {
      assert.throws(() => parseArgs(['/a', '--hold-s', bad]), { message: '--hold-s must be a whole number, 0 or more' }, bad);
    }
    assert.throws(() => parseArgs(['/a', '--hold-s']), { message: '--hold-s must be a whole number, 0 or more' });
    assert.throws(() => parseArgs(['/a', '--film-left-s', '0']), { message: '--film-left-s must be a whole number, 1 or more' });
  });
});

describe('run and the program', () => {
  const write = (name, segments) => {
    const path = join(tmp, name);
    writeFileSync(path, fileOf(segments));
    return path;
  };
  const small = () => steady(6000, 3);

  test('one line a minute from a file outside any checkout; --home is another ladder', () => {
    const train = run([write('a.json', small())]);
    assert.equal(train.length, 1);
    assert.match(train[0], /^ {3}0 K 180 h \d+ {2}480p +480p \d+s {2}\| 240p 5053 kbit\/s w0\.13 long; 360p [^;]+; 480p /);
    const home = run([write('a.json', small()), '--home']);
    assert.match(home[0], /^ {3}0 K 90 h \d+ {2}720p\+1080p f=/);
    assert.match(home[0], /1080p 5053 kbit\/s/);
  });

  test('a file inside a checkout is refused before it is read', () => {
    const inside = join(HERE, 'trace.test.mjs');
    const reader = () => assert.fail('the file must not be read');
    assert.throws(() => run([inside], reader), { message: /^the segments file must be outside the checkout/ });
    assert.throws(() => run([join(HERE, 'not-made-yet.json')], reader), { message: /must be outside the checkout/ });
  });

  test('a file with no download that counts is refused', () => {
    assert.throws(() => run([write('empty.json', [])]), { message: 'the segments file holds no download that counts' });
  });

  test('the program prints the lines, and exits 1 with one printable line for a refusal', () => {
    const ok = spawnSync(process.execPath, [PROGRAM, write('b.json', small())], { encoding: 'utf8' });
    assert.equal(ok.status, 0);
    assert.match(ok.stdout, /^ {3}0 K 180 h \d+ {2}480p .*\n$/);
    const bad = spawnSync(process.execPath, [PROGRAM, join(HERE, 'trace.test.mjs')], { encoding: 'utf8' });
    assert.equal(bad.status, 1);
    assert.equal(bad.stdout, '');
    assert.match(bad.stderr, /^the segments file must be outside the checkout: .*\n$/);
    assert.equal(bad.stderr.includes(HERE), false);
  });
});
