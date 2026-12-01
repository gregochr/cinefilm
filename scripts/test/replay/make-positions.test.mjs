// scripts/replay/make-positions.mjs and scripts/replay/outside.mjs. Every position, time and id here is made up (mid-ocean,
// invented times); the files are made in a folder under the system's temporary folder.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, describe, test } from 'node:test';
import { parsePositions } from '../../replay/feed.mjs';
import {
  fixesFromLog, lengthOf, makePositions, options, reportLines, zeroOf,
} from '../../replay/make-positions.mjs';
import { CHECKOUT, assertOutsideCheckout, inCheckout } from '../../replay/outside.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'replay-positions-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

// A record of three minutes that began at an invented time.
const START = Date.parse('2026-01-01T10:00:00.000Z');
const RECORD = {
  startedAt: '2026-01-01T10:00:00.000Z',
  report: { minutes: [[0, 1000, 4, 60000, 0], [1, 1000, 4, 60000, 0], [2, 1000, 4, 60000, 0]] },
};
const LENGTH = 180000;

// What the logger writes for a round's position (every figure as text), made up.
const position = (more = {}) => ({
  version: '1.6', time: '1790000000', age: '2', latitude: '0.5', longitude: '-30.5', altitude: '10', speed: '40.5',
  cmg: '90', satellites: '9', mode: '3', ...more,
});
const round = (n, atMs, feed = { position: position() }) => JSON.stringify({ t: START + atMs, round: n, feed });
const text = (...lines) => `${lines.join('\n')}\n`;

describe('zeroOf and lengthOf', () => {
  test('the record\'s minute 0 is its start, and its length is its minutes, to the last row', () => {
    assert.equal(zeroOf(RECORD), START);
    assert.equal(lengthOf(RECORD), LENGTH);
  });
});

describe('fixesFromLog', () => {
  test('a fix is the round\'s wall time on the record\'s clock, with the seven fields as numbers', () => {
    const { fixes, counts } = fixesFromLog(text(round(1, 90000)), START, LENGTH);
    assert.deepEqual(fixes, [{
      atMs: 90000, latitude: 0.5, longitude: -30.5, cmg: 90, speed: 40.5, age: 2, time: 1790000000, mode: 3,
    }]);
    assert.deepEqual(counts, { rounds: 1, unreadable: 0, withoutPosition: 0, outside: 0, refused: 0, written: 1 });
    assert.doesNotThrow(() => parsePositions(fixes));
  });

  test('the clock is the one it is given: a later zero makes the same round earlier', () => {
    const { fixes } = fixesFromLog(text(round(1, 90000)), START + 30000, LENGTH);
    assert.equal(fixes[0].atMs, 60000);
  });

  test('the start and stop lines are not rounds; the fixes come out sorted by time', () => {
    const log = text(
      JSON.stringify({ t: START, event: 'start', tool: 'train-feed-logger' }),
      round(2, 60000), round(1, 30000), round(3, 120000),
      JSON.stringify({ t: START + 200000, event: 'stop', rounds: 3 }),
    );
    const { fixes, counts } = fixesFromLog(log, START, LENGTH);
    assert.deepEqual(fixes.map((f) => f.atMs), [30000, 60000, 120000]);
    assert.equal(counts.rounds, 3);
    assert.equal(counts.unreadable, 0);
  });

  test('a failed round, one with no feed, no position or no time gives no fix and is counted', () => {
    const log = text(
      JSON.stringify({ t: START + 1000, round: 1, error: 'it failed' }),
      round(2, 2000, {}),
      round(3, 3000, { position: null }),
      round(4, 4000, { position: [1, 2] }),
      JSON.stringify({ round: 5, feed: { position: position() } }),
      round(6, 6000),
    );
    const { fixes, counts } = fixesFromLog(log, START, LENGTH);
    assert.equal(fixes.length, 1);
    assert.deepEqual(counts, { rounds: 6, unreadable: 0, withoutPosition: 5, outside: 0, refused: 0, written: 1 });
  });

  test('a round before the record\'s start or at or past its end is outside it', () => {
    const log = text(round(1, -1), round(2, 0), round(3, LENGTH - 1), round(4, LENGTH));
    const { fixes, counts } = fixesFromLog(log, START, LENGTH);
    assert.deepEqual(fixes.map((f) => f.atMs), [0, LENGTH - 1]);
    assert.equal(counts.outside, 2);
  });

  test('a position the player\'s reader refuses is counted apart, whichever field is wrong', () => {
    const log = text(
      round(1, 1000, { position: position({ latitude: '95' }) }),
      round(2, 2000, { position: position({ mode: undefined }) }),
      round(3, 3000, { position: position({ age: '1e3' }) }),
      round(4, 4000, { position: position({ time: '12.5' }) }),
    );
    const { fixes, counts } = fixesFromLog(log, START, LENGTH);
    assert.deepEqual(fixes, []);
    assert.equal(counts.refused, 4);
    assert.equal(counts.withoutPosition, 0);
  });

  test('a line that is not JSON, or not an object, is unreadable, and a blank line is nothing', () => {
    const { counts } = fixesFromLog(text('not json', '[1,2]', 'null', '', '   ', round(1, 5000)), START, LENGTH);
    assert.equal(counts.unreadable, 3);
    assert.equal(counts.rounds, 1);
    assert.equal(counts.written, 1);
  });

  test('a position the logger kept as numbers is read as it is', () => {
    const numbers = position({ latitude: 0.25, longitude: -30.25, speed: 12, age: 0, mode: 1, time: 1790000001, cmg: 359.5 });
    const { fixes } = fixesFromLog(text(round(1, 1000, { position: numbers })), START, LENGTH);
    assert.equal(fixes[0].latitude, 0.25);
    assert.equal(fixes[0].cmg, 359.5);
  });
});

describe('reportLines', () => {
  const counts = { rounds: 5, unreadable: 1, withoutPosition: 2, outside: 3, refused: 4, written: 6 };

  test('are counts, in a fixed order', () => {
    assert.deepEqual(reportLines({ fixes: [{ atMs: 0 }], counts }), [
      'rounds read: 5',
      'fixes written: 6',
      'rounds without a position: 2',
      'rounds with a position the player\'s reader refuses: 4',
      'rounds outside the record: 3',
      'lines that are not rounds and not readable: 1',
    ]);
  });

  test('warn when there is no fix, or the first is after the record\'s start, and say no figure', () => {
    assert.match(reportLines({ fixes: [], counts }).at(-1), /^WARNING: no fix was written/);
    const late = reportLines({ fixes: [{ atMs: 12345 }], counts }).at(-1);
    assert.match(late, /^WARNING: the first fix is after the record's start/);
    assert.equal(late.includes('12345'), false);
    assert.equal(reportLines({ fixes: [{ atMs: 0 }], counts }).length, 6);
  });
});

describe('options', () => {
  const OUT = join(tmp, 'out', 'positions.json');

  test('--log and --out are needed; --record is not', () => {
    const record = join(tmp, 'a-record.json');
    assert.deepEqual(options(['--log', '/a/log.jsonl', '--out', OUT]), { log: '/a/log.jsonl', out: OUT, record: undefined });
    assert.deepEqual(options(['--log', '/a/l', '--out', OUT, '--record', record]), { log: '/a/l', out: OUT, record });
    assert.throws(() => options(['--out', OUT]), { message: '--log is needed' });
    assert.throws(() => options(['--log', '/a/l']), { message: '--out is needed' });
  });

  test('--zero is gone, and the record must be outside every checkout too', () => {
    assert.throws(() => options(['--log', '/a', '--out', OUT, '--zero', '2026-01-01T10:00Z']), { message: 'unknown option' });
    assert.throws(() => options(['--log', '/a', '--out', OUT, '--record', join(CHECKOUT, 'record.json')]), {
      message: '--record must be outside the checkout: what follows a journey is never kept in a repository',
    });
  });

  test('refuses an unknown option, a repeat and a missing value; the output must be outside every checkout', () => {
    assert.throws(() => options(['--bogus', '1']), { message: 'unknown option' });
    assert.throws(() => options(['stray']), { message: 'unknown option' });
    assert.throws(() => options(['--log', '/a', '--log', '/b']), { message: '--log was given twice' });
    assert.throws(() => options(['--log']), { message: '--log needs a value' });
    assert.throws(() => options(['--log', '--out', OUT]), { message: '--log needs a value' });
    assert.throws(() => options(['--log', '/a', '--out', join(CHECKOUT, 'positions.json')]), {
      message: '--out must be outside the checkout: what follows a journey is never kept in a repository',
    });
  });
});

describe('makePositions', () => {
  const dir = join(tmp, 'make');
  mkdirSync(dir, { recursive: true });
  const recordPath = join(dir, 'record.json');
  writeFileSync(recordPath, JSON.stringify(RECORD));
  const logPath = join(dir, 'log.jsonl');
  writeFileSync(logPath, text(
    JSON.stringify({ t: START - 5000, event: 'start' }), round(1, 0), round(2, 30000), JSON.stringify({ t: START + 40000, round: 3, error: 'x' }),
    round(4, 60000), round(5, 999999),
  ));

  test('writes the fixes as a file the replay reads, mode 0600, and prints counts only', () => {
    const out = join(dir, 'positions.json');
    const lines = makePositions({ log: logPath, out, record: recordPath });
    assert.deepEqual(lines, [
      'rounds read: 5', 'fixes written: 3', 'rounds without a position: 1',
      'rounds with a position the player\'s reader refuses: 0', 'rounds outside the record: 1',
      'lines that are not rounds and not readable: 0',
    ]);
    assert.deepEqual(parsePositions(JSON.parse(readFileSync(out, 'utf8'))).map((f) => f.atMs), [0, 30000, 60000]);
    assert.equal(statSync(out).mode & 0o777, 0o600);
    const printed = lines.join('\n');
    for (const secret of ['0.5', '-30.5', '1790000000', '2026']) assert.equal(printed.includes(secret), false, secret);
  });

  test('a record with no speed figure in any minute still gets its positions file, of its own length', () => {
    const silent = { ...RECORD, report: { minutes: [[0, 0, 4, 60000, 0], [1, 0, 4, 60000, 0], [2, 0, 4, 60000, 0]] } };
    assert.equal(lengthOf(silent), LENGTH);
    const silentPath = join(dir, 'silent-record.json');
    writeFileSync(silentPath, JSON.stringify(silent));
    const out = join(dir, 'silent.json');
    makePositions({ log: logPath, out, record: silentPath });
    assert.deepEqual(JSON.parse(readFileSync(out, 'utf8')).map((f) => f.atMs), [0, 30000, 60000]);
  });

  test('the record\'s own start is minute 0: a record that began later puts the same rounds earlier', () => {
    const later = join(dir, 'later-record.json');
    writeFileSync(later, JSON.stringify({ ...RECORD, startedAt: new Date(START + 30000).toISOString() }));
    const out = join(dir, 'later.json');
    makePositions({ log: logPath, out, record: later });
    // The round at 0 is before the later record's start: outside. The others come 30 s earlier.
    assert.deepEqual(JSON.parse(readFileSync(out, 'utf8')).map((f) => f.atMs), [0, 30000]);
  });

  test('never writes over a file that is there', () => {
    const out = join(dir, 'there.json');
    writeFileSync(out, 'KEPT');
    assert.throws(() => makePositions({ log: logPath, out, record: recordPath }), {
      message: '--out cannot be written (a file may be there already: it is never written over)',
    });
    assert.equal(readFileSync(out, 'utf8'), 'KEPT');
  });

  test('writes no file when there is no fix, and says so', () => {
    const empty = join(dir, 'empty.jsonl');
    writeFileSync(empty, text(JSON.stringify({ t: START, round: 1, error: 'x' })));
    const out = join(dir, 'none.json');
    const lines = makePositions({ log: empty, out, record: recordPath });
    assert.equal(existsSync(out), false);
    assert.match(lines.at(-1), /^WARNING: no fix was written/);
  });

  test('a log that is not there is refused without a path in the message', () => {
    assert.throws(() => makePositions({ log: join(dir, 'missing.jsonl'), out: join(dir, 'x.json'), record: recordPath }), {
      message: '--log: the file cannot be read',
    });
  });

  test('as a program: counts on standard output, nothing else, and a refusal on standard error with code 1', () => {
    const script = join(HERE, '..', '..', 'replay', 'make-positions.mjs');
    const out = join(dir, 'program.json');
    const ran = spawnSync(process.execPath, [script, '--log', logPath, '--out', out, '--record', recordPath], { encoding: 'utf8' });
    assert.equal(ran.status, 0);
    assert.equal(ran.stdout.split('\n')[0], 'rounds read: 5');
    assert.equal(ran.stderr, '');
    const refused = spawnSync(process.execPath, [script, '--log', logPath], { encoding: 'utf8' });
    assert.equal(refused.status, 1);
    assert.equal(refused.stderr.trim(), '--out is needed');
    assert.equal(refused.stdout, '');
  });
});

describe('outside.mjs', () => {
  test('this checkout, and a path in it that is not made yet, are in it; a temporary folder is not', () => {
    assert.equal(inCheckout(CHECKOUT), true);
    assert.equal(inCheckout(join(CHECKOUT, 'scripts', 'replay', 'out', 'not-yet', 'x.json')), true);
    assert.equal(inCheckout(join(tmp, 'not-yet', 'x.json')), false);
  });

  test('a folder under another repository, or a worktree, is in a checkout', () => {
    const repo = join(tmp, 'a-repo');
    mkdirSync(join(repo, '.git'), { recursive: true });
    assert.equal(inCheckout(join(repo, 'deep', 'er')), true);
  });

  test('assertOutsideCheckout returns the absolute path or refuses without echoing it', () => {
    assert.equal(assertOutsideCheckout(join(tmp, 'ok.json'), '--x'), join(tmp, 'ok.json'));
    assert.throws(() => assertOutsideCheckout(join(CHECKOUT, 'SECRET-NAME'), '--x'), (error) => {
      assert.equal(error.message, '--x must be outside the checkout: what follows a journey is never kept in a repository');
      return true;
    });
    for (const bad of ['', 5, null, 'a\0b']) assert.throws(() => assertOutsideCheckout(bad, '--x'), { message: '--x must be a path' });
  });
});
