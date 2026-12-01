// scripts/replay/drive.mjs, the part that keeps a journey's results outside the checkout (--out-dir, resultsDir) and the
// session expiry's option and summary lines. Every folder is a made-up one under the system's temporary folder.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, describe, test } from 'node:test';
import { followsJourney, options, progressLine, resultsDir, summarise, traceFor } from '../../replay/drive.mjs';
import { loadRecord, traces } from '../../replay/trace.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CHECKOUT = join(HERE, '..', '..', '..');
const tmp = mkdtempSync(join(tmpdir(), 'replay-journey-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

const OUT = join(tmp, 'journeys');
// A made-up record of another journey: an invented day and hour, outside any checkout.
const OTHER = { startedAt: '2031-03-04T05:06:07.000Z', report: { minutes: [[0, 700, 5, 50000, 10000], [1, 2000, 4, 60000, 0]] } };
const RECORD_FILE = join(tmp, 'other-record.json');
writeFileSync(RECORD_FILE, JSON.stringify(OTHER));
const JOURNEY = ['--away', '--positions', '/x/positions.json', '--out-dir', OUT];

describe('options: --out-dir', () => {
  test('a run given a journey\'s positions or map is refused without it, whichever it is given, wherever it stands', () => {
    const message = '--positions, --map and --record need --out-dir: what follows a journey is written outside the checkout only';
    assert.throws(() => options(['--away', '--positions', '/x/p.json']), { message });
    assert.throws(() => options(['--away', '--map', '/x/m.json']), { message });
    assert.throws(() => options(['--map', '/x/m.json', '--minutes', '2', '--away']), { message });
    assert.throws(() => options(['--record', RECORD_FILE, '--ladder', 'current']), { message });
  });

  test('is made absolute, and a run that follows no journey may give it too', () => {
    assert.equal(options(['--out-dir', OUT]).outDir, OUT);
    assert.equal(options(JOURNEY).outDir, OUT);
    assert.equal(options([]).outDir, null);
  });

  test('is refused inside this checkout, inside any other, and through a link into one; empty or with a null is no path', () => {
    const message = '--out-dir must be outside the checkout: what follows a journey is never kept in a repository';
    assert.throws(() => options(['--out-dir', join(CHECKOUT, 'scripts', 'replay', 'out')]), { message });
    assert.throws(() => options(['--out-dir', CHECKOUT]), { message });
    const other = join(tmp, 'other-repo');
    mkdirSync(join(other, 'sub'), { recursive: true });
    writeFileSync(join(other, '.git'), 'gitdir: elsewhere'); // a worktree's file is as good as a folder
    assert.throws(() => options(['--out-dir', join(other, 'sub', 'results')]), { message });
    const link = join(tmp, 'link-into-the-checkout');
    symlinkSync(join(CHECKOUT, 'scripts'), link);
    assert.throws(() => options(['--out-dir', join(link, 'results')]), { message });
    assert.throws(() => options(['--out-dir', '']), { message: '--out-dir must be a path' });
    assert.throws(() => options(['--out-dir', 'a\0b']), { message: '--out-dir must be a path' });
    assert.throws(() => options(['--out-dir']), { message: '--out-dir needs a value' });
  });
});

describe('options: --session-expiry', () => {
  test('is off, or a whole number of minutes from 1 to 60, and needs --encoder', () => {
    assert.equal(options([]).sessionExpiry, null);
    assert.equal(options(['--encoder', '19', '--session-expiry', '10']).sessionExpiry, 10);
    assert.equal(options(['--session-expiry', '1', '--encoder', '19']).sessionExpiry, 1);
    assert.equal(options(['--encoder', '19', '--session-expiry', '60']).sessionExpiry, 60);
    const range = '--session-expiry must be a whole number of minutes, 1 to 60';
    for (const bad of ['0', '61', '1.5', '-1', 'off', '']) {
      assert.throws(() => options(['--encoder', '19', '--session-expiry', bad]), { message: range }, bad);
    }
    assert.throws(() => options(['--session-expiry', '10']), {
      message: '--session-expiry needs --encoder: the rebuilt session\'s encoder is the modelled one',
    });
  });
});

describe('followsJourney and resultsDir', () => {
  const base = options([]);

  test('a run with no positions and no map follows no journey', () => {
    assert.equal(followsJourney(base), false);
    assert.equal(followsJourney({ ...base, positions: '/x/p.json' }), true);
    assert.equal(followsJourney({ ...base, map: '/x/m.json' }), true);
  });

  test('without --out-dir the folder is scripts/replay/out/<name>; with it, <out-dir>/<name>', () => {
    assert.equal(resultsDir({ ...base, name: 'smoke' }), join(CHECKOUT, 'scripts', 'replay', 'out', 'smoke'));
    assert.equal(resultsDir({ ...base, name: 'smoke', outDir: OUT }), join(OUT, 'smoke'));
    assert.equal(resultsDir({ ...base, name: 'smoke', outDir: OUT, positions: '/x/p.json' }), join(OUT, 'smoke'));
  });

  test('a run that follows a journey never gets a folder in a checkout, whatever the options say', () => {
    const message = 'the results of a run that follows a journey are never written inside a checkout';
    assert.throws(() => resultsDir({ ...base, name: 'smoke', positions: '/x/p.json' }), { message });
    assert.throws(() => resultsDir({ ...base, name: 'smoke', map: '/x/m.json' }), { message });
    const inside = join(CHECKOUT, 'scripts', 'replay', 'out');
    assert.throws(() => resultsDir({ ...base, name: 'smoke', positions: '/x/p.json', outDir: inside }), { message });
  });
});

describe('summarise: sessions that went quiet', () => {
  const OPT = { start: 5, minutes: 1, trace: 'sampled', fill: 'media', wire: 1.08, encoder: 19, sessionExpiry: 10 };
  const RECORD = { startedAt: '2026-01-01T10:00:00.000Z', report: { minutes: [[5, 700, 5, 40000, 12000]] } };
  const REQUESTS = [
    { kind: 'playlist', ms: 100, rebuilt: true },
    { kind: 'segment', ms: 200, rung: '480p', status: 503, restart: 'rebuilt', rebuilt: true, waitMs: 6000 },
    { kind: 'segment', ms: 300, rung: '480p', status: 200, restart: 'rebuilt', rebuilt: true },
    { kind: 'segment', ms: 400, rung: '480p', status: 200 },
  ];
  const lines = (opt, requests) => summarise({
    opt, record: RECORD, trace: [0, 0, 0, 0, 0, 640], final: null, samples: [], requests, pageErrors: [],
  }).split('\n');

  test('counts the sessions rebuilt, the encoder restarts after them and those answered 503', () => {
    assert.ok(lines(OPT, REQUESTS).includes(
      'sessions quiet for 10 minutes: 3 rebuilt; the encoder restarted after 2 of them, 1 of those answered 503',
    ));
    assert.ok(lines(OPT, REQUESTS).some((l) => l.includes('2 after a rebuild)')));
  });

  test('the encoder line has the clause about rebuilds only when --session-expiry was given', () => {
    const line = (opt) => lines(opt, REQUESTS).find((l) => l.startsWith('the encoder'));
    assert.ok(line(OPT).includes('after a stop with a lost segment, 2 after a rebuild), '));
    assert.ok(line({ ...OPT, sessionExpiry: null }).includes('after a stop with a lost segment), '));
    assert.equal(line({ ...OPT, sessionExpiry: null }).includes('rebuild'), false);
  });

  test('says nothing about it when it was off', () => {
    assert.equal(lines({ ...OPT, sessionExpiry: null }, REQUESTS).some((l) => l.startsWith('sessions quiet')), false);
  });
});

describe('--record', () => {
  test('is a file outside any checkout, made absolute, and needs --out-dir', () => {
    assert.equal(options(['--record', RECORD_FILE, '--ladder', 'current', '--out-dir', OUT]).record, RECORD_FILE);
    assert.equal(options([]).record, null);
    assert.throws(() => options(['--record', join(CHECKOUT, 'scripts', 'replay', 'record', 'train-2026-11-12.json'), '--out-dir', OUT]), {
      message: '--record must be outside the checkout: what follows a journey is never kept in a repository',
    });
    assert.throws(() => options(['--record', RECORD_FILE, '--ladder', 'current']), { message: /^--positions, --map and --record need --out-dir/ });
  });

  test('a run given one follows a journey: its results go outside the checkout only', () => {
    const opt = options(['--record', RECORD_FILE, '--ladder', 'current', '--out-dir', OUT, '--name', 'ride']);
    assert.equal(followsJourney(opt), true);
    assert.equal(resultsDir(opt), join(OUT, 'ride'));
    assert.throws(() => resultsDir({ ...opt, outDir: null }), { message: /never written inside a checkout/ });
  });

  test('paces the trace: the made-up record\'s two minutes, not the repository\'s', () => {
    const record = loadRecord(RECORD_FILE);
    const opt = options(['--record', RECORD_FILE, '--ladder', 'current', '--out-dir', OUT, '--start', '0', '--minutes', '2']);
    assert.deepEqual(traceFor(opt, record), traces(OTHER).sampled);
    assert.equal(traceFor(opt, record).length, 2);
    assert.throws(() => traceFor({ ...opt, minutes: 3 }, record), { message: '--start plus --minutes must be 2 or less' });
  });

  test('loadRecord refuses a file that is not a record, without a word of it', () => {
    const bad = (name, content) => {
      const path = join(tmp, name);
      writeFileSync(path, content);
      return path;
    };
    const message = 'the record is not in the shape the replay reads: startedAt and report.minutes';
    assert.throws(() => loadRecord(bad('b1.json', 'SECRET not json')), { message: 'the record cannot be read as JSON' });
    assert.throws(() => loadRecord(bad('b2.json', JSON.stringify({ report: { minutes: [[0, 1, 1, 1, 1]] } }))), { message });
    assert.throws(() => loadRecord(bad('b3.json', JSON.stringify({ startedAt: 'SECRET', report: { minutes: [[0, 1, 1, 1, 1]] } }))), { message });
    assert.throws(() => loadRecord(bad('b4.json', JSON.stringify({ startedAt: OTHER.startedAt, report: { minutes: [] } }))), { message });
    assert.throws(() => loadRecord(bad('b5.json', JSON.stringify({ startedAt: OTHER.startedAt, report: { minutes: [[0, 1]] } }))), { message });
    assert.deepEqual(loadRecord(RECORD_FILE), OTHER);
  });
});

describe('summarise: a record from outside', () => {
  const OPT = {
    start: 0, minutes: 2, trace: 'sampled', fill: 'media', wire: 1.08, encoder: null, record: RECORD_FILE,
  };
  const REPORT = {
    seq: 1, stallCount: 1, stallMs: 3000, watchedMs: 115000, longestStallMs: 3000, startupMs: 4000, stepsDown: 0, stepsUp: 0,
    timeouts: 0, netErrors: 0, reconnectCount: 0, recoveries: 0, fellBack: false, engine: 'hlsjs', environment: 'unknown',
    rungMs: { '480p': 115000 }, minutes: [[0, 500, 5, 55000, 3000, 20, 4], [1, 800, 4, 60000, 0, 40, 4]],
  };
  const lines = (opt) => summarise({
    opt, record: OTHER, trace: [640, 2000], final: { report: REPORT }, samples: [], requests: [], pageErrors: [],
  }).split('\n');

  test('prints offsets from the record\'s start and never its day or hour, nor 12 November', () => {
    const all = lines(OPT).join('\n');
    for (const forbidden of ['2031', '05:06', '03-04', '12 Nov']) assert.equal(all.includes(forbidden), false, forbidden);
    assert.equal(lines(OPT)[0], 'Replay of record minutes 0 to 1 (+00:00:00 to +00:02:00), sampled trace, record from outside the checkout, '
      + 'media padding, segments at 1.08 of their rung\'s average bitrate');
    assert.ok(lines(OPT)[2].endsWith('| the record: stalled played'));
    assert.ok(lines(OPT)[3].startsWith('   0   +00:00:00   640'));
    assert.ok(lines(OPT).includes('stalled in the replay: 3 s; in the record in the same minutes: 10 s'));
  });

  test('a progress line carries the offset too', () => {
    const line = progressLine(OTHER, { minute: 61, ms: 5000, kbps: 640, t: 1, ahead: 2, pill: 'Auto' }, OPT);
    assert.ok(line.startsWith('  +01:01:00 +'));
    assert.equal(line.includes('2031'), false);
  });

  test('the default run is unchanged: the record\'s clock and 12 Nov', () => {
    const own = lines({ ...OPT, record: null }).join('\n');
    assert.ok(own.includes('(05:06:07 to 05:08:07), sampled trace, media padding'));
    assert.ok(own.includes('| 12 Nov: stalled played'));
    assert.ok(own.includes('on 12 November in the same minutes'));
    assert.equal(own.includes('record from outside'), false);
  });
});

describe('summarise: which session the summary describes', () => {
  const OPT = { start: 5, minutes: 1, trace: 'sampled', fill: 'media', wire: 1.08, encoder: null };
  const RECORD = { startedAt: '2026-01-01T10:00:00.000Z', report: { minutes: [[5, 700, 5, 40000, 12000]] } };
  const CUT = { kind: 'session', ms: 100, status: null, aborted: true, deferred: true };
  const GOOD = { kind: 'session', ms: 900, status: 200, aborted: false, probeKbps: 2238, startRung: '480p' };
  const sessionLines = (requests) => summarise({
    opt: OPT, record: RECORD, trace: [0, 0, 0, 0, 0, 640], final: null, samples: [], requests, pageErrors: [],
  }).split('\n').filter((l) => l.startsWith('the session'));

  test('a cut session request followed by a good one describes the good one', () => {
    assert.deepEqual(sessionLines([CUT, { ...CUT, ms: 200 }, GOOD]), ['the session: probe 2238 kbit/s, start rung 480p']);
  });

  test('a session answer cut while it was still crossing the link (status 200, aborted) is passed over', () => {
    const slow = { kind: 'session', ms: 100, status: 200, aborted: true, probeKbps: 999, startRung: '240p' };
    assert.deepEqual(sessionLines([slow, GOOD]), ['the session: probe 2238 kbit/s, start rung 480p']);
  });

  test('a refused one is passed over too', () => {
    assert.deepEqual(sessionLines([{ kind: 'session', ms: 50, status: 400 }, GOOD]), ['the session: probe 2238 kbit/s, start rung 480p']);
  });

  test('only cut or refused ones give a fixed line, never undefined; none at all gives no line', () => {
    assert.deepEqual(sessionLines([CUT]), ['the session: none was made (every request for one was cut or refused)']);
    assert.deepEqual(sessionLines([CUT, { kind: 'session', ms: 50, status: 400 }]), [
      'the session: none was made (every request for one was cut or refused)',
    ]);
    assert.deepEqual(sessionLines([]), []);
  });
});

describe('--ladder', () => {
  test('is needed with --record, one of the two ladders, and refused without it', () => {
    const needs = '--record needs --ladder: 2026-11-12 or current';
    assert.throws(() => options(['--record', RECORD_FILE, '--out-dir', OUT]), { message: needs });
    assert.throws(() => options(['--record', RECORD_FILE, '--out-dir', OUT, '--ladder', 'old']), { message: needs });
    assert.throws(() => options(['--ladder', 'current']), {
      message: '--ladder needs --record: the repository\'s own record has its own ladder',
    });
    assert.equal(options(['--record', RECORD_FILE, '--out-dir', OUT, '--ladder', '2026-11-12']).ladder, '2026-11-12');
    assert.equal(options(['--record', RECORD_FILE, '--out-dir', OUT, '--ladder', 'current']).ladder, 'current');
    assert.equal(options([]).ladder, '2026-11-12');
  });

  test('paces the trace by the ladder named: a 240p minute of 30 s moved and 30 s stalled is 268 or 170 kbit/s', () => {
    const record = { startedAt: OTHER.startedAt, report: { minutes: [[0, 1000, 6, 30000, 30000]] } };
    const trace = (ladder) => traceFor({ trace: 'sampled', start: 0, minutes: 1, ladder }, record);
    assert.deepEqual(trace('2026-11-12'), [268]);
    assert.deepEqual(trace('current'), [170]);
    assert.deepEqual(trace(undefined), [268]);
  });
});

describe('--record and the original rung', () => {
  const record = { startedAt: OTHER.startedAt, report: { minutes: [[0, 800, 4, 60000, 0], [1, 1000, 1, 30000, 30000], [2, 2000, 4, 60000, 0]] } };

  test('a record from outside gets no figure for a stalled minute on the original; the bundled one is weighed as ever', () => {
    const base = { trace: 'sampled', start: 0, minutes: 3, ladder: 'current' };
    assert.deepEqual(traceFor({ ...base, record: RECORD_FILE }, record), [800, 800, 2000]);
    assert.deepEqual(traceFor({ ...base, record: null }, record), [800, 5469, 2000]);
    assert.deepEqual(traceFor({ trace: 'sampled', start: 0, minutes: 3 }, record), [800, 5469, 2000]);
  });
});
