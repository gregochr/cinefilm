// scripts/replay/drive.mjs, the part that gives the player a train to look ahead from: the options --away, --positions and
// --map, and the summary's lines about them. Everything here is made up; `main`, which starts Chrome, is checked by hand.
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { describe, test } from 'node:test';
import { lookaheadLines, options, summarise } from '../../replay/drive.mjs';
import { loadRecord, traces } from '../../replay/trace.mjs';

const OUT = join(tmpdir(), 'journeys');

describe('options: --away, --positions and --map', () => {
  test('--away is a flag: it takes no value and the next argument is an option of its own', () => {
    const given = options(['--away', '--minutes', '3']);
    assert.equal(given.away, true);
    assert.equal(given.minutes, 3);
    assert.equal(options([]).away, false);
  });

  test('the two files are made absolute, from where the driver was started, and may be anywhere', () => {
    const given = options([
      '--away', '--positions', 'here/p.json', '--map', '/elsewhere/m.json', '--out-dir', OUT,
    ]);
    assert.equal(given.positions, resolve('here/p.json'));
    assert.equal(isAbsolute(given.positions), true);
    assert.equal(given.map, '/elsewhere/m.json');
    assert.equal(options(['--away']).positions, null);
    assert.equal(options(['--away']).map, null);
  });

  test('each needs --away, wherever it stands in the line', () => {
    for (const name of ['positions', 'map']) {
      const message = `--${name} needs --away: the look-ahead runs only when the player is away`;
      assert.throws(() => options([`--${name}`, '/x.json']), { message });
      assert.throws(() => options(['--minutes', '2', `--${name}`, '/x.json']), { message });
      assert.equal(options([`--${name}`, '/x.json', '--away', '--out-dir', OUT])[name], '/x.json');
    }
  });

  test('a file\'s path is not empty and has no null character; a missing value and a repeat are refused', () => {
    assert.throws(() => options(['--away', '--positions', '']), { message: '--positions must be the path of a file' });
    assert.throws(() => options(['--away', '--map', 'a\0b']), { message: '--map must be the path of a file' });
    assert.throws(() => options(['--away', '--map']), { message: '--map needs a value' });
    assert.throws(() => options(['--away', '--away']), { message: '--away was given twice' });
    assert.throws(() => options(['--away', '--positions', '/p.json', '--positions', '/q.json', '--out-dir', OUT]), {
      message: '--positions was given twice',
    });
  });
});

describe('lookaheadLines and the summary', () => {
  const OPT = { start: 5, minutes: 1, trace: 'sampled', fill: 'media', wire: 1.08, encoder: null, away: false };
  const AWAY = { ...OPT, away: true };
  const REPORT = {
    stallCount: 0, stallMs: 0, watchedMs: 55000, longestStallMs: 0, startupMs: 4000, stepsDown: 0, stepsUp: 0,
    timeouts: 0, netErrors: 0, reconnectCount: 0, recoveries: 0, fellBack: false, engine: 'hlsjs',
    environment: 'unknown', latencyMs: 117, rungMs: { '480p': 55000 }, minutes: [],
  };
  const GIVEN = {
    fixes: 120, feed: { fixes: 7, none: 1 }, mapGiven: true, map: { tracks: 2, points: 9, stretches: 3 },
  };
  const MAP_ASKS = [{ kind: 'link-map' }, { kind: 'api' }, { kind: 'link-map' }];

  test('says nothing for a run without --away', () => {
    assert.deepEqual(lookaheadLines(OPT, REPORT, MAP_ASKS, GIVEN), []);
  });

  test('says what the player decided, how often it was answered and what the map held: counts only', () => {
    assert.deepEqual(lookaheadLines(AWAY, REPORT, MAP_ASKS, GIVEN), [
      'away: yes (the player decided: environment unknown, round trip 117 ms)',
      'the train\'s feed: 120 fixes given; asked 8 times: 7 answered with a fix, 1 with none',
      'the link map: given (--map), 2 tracks and 3 stretches; asked 2 times',
    ]);
  });

  test('a run the player did not take for away carries a warning; with no report it says it does not know', () => {
    const home = { ...REPORT, environment: 'home', latencyMs: 4 };
    assert.equal(
      lookaheadLines(AWAY, home, [], GIVEN)[0],
      'WARNING: NOT AWAY (the player decided: environment home, round trip 4 ms): the look-ahead did not run',
    );
    const quick = { ...REPORT, latencyMs: 5 };
    assert.match(lookaheadLines(AWAY, quick, [], GIVEN)[0], /^WARNING: NOT AWAY/);
    assert.equal(lookaheadLines(AWAY, null, [], GIVEN)[0], 'away: not known, no health report arrived');
  });

  test('with no files the feed line says the asks fail and the map line says a map with no journeys, asked once', () => {
    const none = { fixes: null, feed: { fixes: 0, none: 0 }, mapGiven: false, map: { tracks: 0, points: 0, stretches: 0 } };
    assert.deepEqual(lookaheadLines(AWAY, REPORT, [{ kind: 'link-map' }], none).slice(1), [
      'the train\'s feed: none given (--positions), so the player\'s asks for it fail',
      'the link map: none given, a map with no journeys, 0 tracks and 0 stretches; asked 1 time',
    ]);
  });

  test('warns when the feed was given fixes and none was ever served: there is then no look-ahead', () => {
    const silent = { ...GIVEN, feed: { fixes: 0, none: 3 } };
    const lines = lookaheadLines(AWAY, REPORT, [], silent);
    assert.match(lines[2], /^WARNING: the feed gave no fix: .*no look-ahead.*first fix must be at or before the run's start/);
    assert.equal(lines.length, 4);
    // Fixes given but the feed never asked at all: the same warning.
    const unasked = lookaheadLines(AWAY, REPORT, [], { ...GIVEN, feed: { fixes: 0, none: 0 } });
    assert.match(unasked[2], /^WARNING: the feed gave no fix/);
    assert.equal(lookaheadLines(AWAY, REPORT, [], GIVEN).some((l) => l.startsWith('WARNING')), false);
    const none = { fixes: null, feed: { fixes: 0, none: 0 }, mapGiven: false, map: { tracks: 0, points: 0, stretches: 0 } };
    assert.equal(lookaheadLines(AWAY, REPORT, [], none).some((l) => l.startsWith('WARNING')), false);
  });

  test('summarise puts them after the request lines when given, and leaves them out when not', () => {
    const record = loadRecord();
    const base = {
      opt: AWAY, record, trace: traces(record).sampled, final: { report: REPORT }, samples: [], requests: MAP_ASKS,
      pageErrors: [],
    };
    const lines = summarise({ ...base, lookahead: GIVEN }).split('\n');
    const at = lines.findIndex((line) => line.startsWith('away: yes'));
    assert.ok(at > 0);
    assert.equal(lines[at - 1].startsWith('segments asked for'), true);
    assert.equal(lines.length, at + 3);
    assert.equal(summarise(base).split('\n').some((line) => line.startsWith('away:')), false);
  });
});
