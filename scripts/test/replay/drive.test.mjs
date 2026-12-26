// scripts/replay/drive.mjs: what can be tested without Chrome: the command line's options and each refusal, the
// choice of the run's final report, the summary line by line, the cleaning of what the page says, the helpers of the
// sampling loop, and how the app and the film's picture are got. The driver's own loop (`main`) is checked by hand.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, describe, test } from 'node:test';
import { runInNewContext } from 'node:vm';
import {
  buildCommand, claimPort, cleanSample, consoleText, createStop, cutShort, distFor, exitCodeFor, notePageError, options,
  pickFinal, upgradeSeries, portError, progressLine, shouldWriteResults, standStillWarning, summarise, templateFor, traceFor,
  writeFailure,
  SAMPLE,
} from '../../replay/drive.mjs';
import { WIRE, jitterTrace, loadRecord, traces } from '../../replay/trace.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..', '..');
const tmp = mkdtempSync(join(tmpdir(), 'replay-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

describe('options: what is given', () => {
  test('with nothing given: from minute 0 for 15 minutes on the sampled trace, media padding, the trace\'s own weight', () => {
    assert.deepEqual(options([]), {
      start: 0, minutes: 15, trace: 'sampled', name: 'run-0-15-sampled', tmp: tmpdir(), fill: 'media', wire: WIRE,
      encoder: null, encoderStartMs: 0, rebuild: false, away: false, shortBuffer: false, positions: null, map: null, record: null, fragments: null, ladder: '2026-11-12', outDir: null,
      sessionExpiry: null,
    });
    assert.equal(WIRE, 1.08);
  });

  test('every option given', () => {
    const given = options([
      '--start', '24', '--minutes', '15', '--trace', 'cautious', '--fill', 'null', '--wire', '1.5',
      '--name', 'my.run_2-b', '--tmp', '/some/folder', '--encoder', '19.5', '--encoder-start-ms', '1500', '--rebuild',
      '--away', '--positions', '/some/positions.json', '--map', '/some/map.json', '--out-dir', join(tmp, 'journeys'),
      '--session-expiry', '10',
      '--record', join(tmp, 'a-record.json'), '--ladder', 'current',
    ]);
    assert.deepEqual(given, {
      start: 24, minutes: 15, trace: 'cautious', name: 'my.run_2-b', tmp: '/some/folder', fill: 'null', wire: 1.5,
      encoder: 19.5, encoderStartMs: 1500, rebuild: true, away: true, shortBuffer: false, positions: '/some/positions.json',
      map: '/some/map.json', outDir: join(tmp, 'journeys'), sessionExpiry: 10, record: join(tmp, 'a-record.json'), fragments: null, ladder: 'current',
    });
  });

  test('the default name has the start, the minutes and the trace, with the colon of a flat trace made a dash', () => {
    assert.equal(options(['--start', '5', '--minutes', '2', '--trace', 'flat:3000']).name, 'run-5-2-flat-3000');
    assert.equal(options(['--trace', 'cautious']).name, 'run-0-15-cautious');
    assert.equal(options(['--trace', 'jitter:3000:0.5']).name, 'run-0-15-jitter-3000-0.5');
  });

  test('--short-buffer takes no value, and is off unless given', () => {
    const given = options(['--short-buffer', '--minutes', '3']);
    assert.equal(given.shortBuffer, true);
    assert.equal(given.minutes, 3);
    assert.equal(options(['--minutes', '3']).shortBuffer, false);
    assert.throws(() => options(['--short-buffer', '--short-buffer']), { message: '--short-buffer was given twice' });
  });

  test('--rebuild takes no value: the argument after it is an option of its own', () => {
    const given = options(['--rebuild', '--minutes', '3']);
    assert.equal(given.rebuild, true);
    assert.equal(given.minutes, 3);
  });

  test('the edges that are allowed: start 0, one minute, weight 1 and 1.5 and 1.50, a name of 60 characters', () => {
    assert.equal(options(['--start', '0']).start, 0);
    assert.equal(options(['--minutes', '1']).minutes, 1);
    assert.equal(options(['--wire', '1']).wire, 1);
    assert.equal(options(['--wire', '1.50']).wire, 1.5);
    assert.equal(options(['--name', 'a'.repeat(60)]).name, 'a'.repeat(60));
    assert.equal(options(['--trace', 'flat:0']).trace, 'flat:0');
  });
});

describe('options: each refusal, with its exact message', () => {
  test('--start is a whole number from 0', () => {
    const message = '--start must be a whole number, 0 or more';
    for (const bad of ['-1', '1.5', 'abc', '', '1e3', ' 2', '0x10', '1234567890']) {
      assert.throws(() => options(['--start', bad]), { message });
    }
  });

  test('--minutes is a whole number from 1', () => {
    const message = '--minutes must be a whole number, 1 or more';
    for (const bad of ['0', '-5', '2.5', 'x', '']) {
      assert.throws(() => options(['--minutes', bad]), { message });
    }
  });

  test('--trace is sampled, cautious, flat: and a whole number of kbit/s, or jitter: that and a spread', () => {
    const message = '--trace must be sampled, cautious, flat:<whole kbit/s> or jitter:<whole kbit/s>:<spread from 0 to 0.99>';
    const bad = ['Sampled', 'flat', 'flat:', 'flat:1.5', 'flat:-3', 'flat:12345678', 'steady', '', 'jitter', 'jitter:3000',
      'jitter:3000:', 'jitter:3000:1', 'jitter:3000:0.999', 'jitter:3000:.5', 'jitter:3000:-0.5', 'jitter:0:0.5',
      'jitter:3.5:0.5', 'jitter:12345678:0.5', 'jitter:3000:0.5:1', 'Jitter:3000:0.5', 'jitter:03000:0.5'];
    for (const text of bad) assert.throws(() => options(['--trace', text]), { message }, text);
    for (const ok of ['jitter:1:0', 'jitter:3000:0.5', 'jitter:1234567:0.99', 'jitter:6000:0.3']) {
      assert.equal(options(['--trace', ok]).trace, ok);
    }
  });

  test('--fill is media or null', () => {
    assert.throws(() => options(['--fill', 'zero']), { message: '--fill must be media or null' });
    assert.throws(() => options(['--fill', 'Media']), { message: '--fill must be media or null' });
  });

  test('--encoder is off or a number of times real time from 1 to 200', () => {
    assert.equal(options(['--encoder', 'off']).encoder, null);
    assert.equal(options(['--encoder', '1']).encoder, 1);
    assert.equal(options(['--encoder', '200']).encoder, 200);
    const message = '--encoder must be off or a number from 1 to 200';
    for (const bad of ['0', '0.9', '201', '-5', 'fast', '', '19x', '1e2']) {
      assert.throws(() => options(['--encoder', bad]), { message }, bad);
    }
  });

  test('--encoder-start-ms is a whole number of milliseconds from 0 to 60000', () => {
    assert.equal(options(['--encoder-start-ms', '0']).encoderStartMs, 0);
    assert.equal(options(['--encoder-start-ms', '60000']).encoderStartMs, 60000);
    const message = '--encoder-start-ms must be a whole number from 0 to 60000';
    for (const bad of ['-1', '60001', '1.5', 'slow', '']) {
      assert.throws(() => options(['--encoder-start-ms', bad]), { message }, bad);
    }
  });

  test('--wire is a number from 1 to 1.5', () => {
    const message = '--wire must be a number from 1 to 1.5';
    for (const bad of ['0.99', '1.51', '2', '0', 'abc', '1e0', '', '1.', '-1', ' 1']) {
      assert.throws(() => options(['--wire', bad]), { message });
    }
  });

  test('--name is 1 to 60 of letters, digits, dot, dash and underscore, and not . or ..', () => {
    const message = '--name must be 1 to 60 characters: letters, digits, dot, dash and underscore, and not . or ..';
    for (const bad of ['', '.', '..', 'a'.repeat(61), 'a/b', '../x', 'a b', 'a\nb', 'a\\b']) {
      assert.throws(() => options(['--name', bad]), { message });
    }
  });

  test('--tmp is a folder: not empty, no null character', () => {
    assert.throws(() => options(['--tmp', '']), { message: '--tmp must be a folder' });
    assert.throws(() => options(['--tmp', 'a\0b']), { message: '--tmp must be a folder' });
  });

  test('an option that is not known is refused by name, cut and on one line; so is a bare word', () => {
    assert.throws(() => options(['--bogus']), { message: 'unknown option --bogus' });
    assert.throws(() => options(['--start', '3', 'extra']), { message: 'unknown option extra' });
    assert.throws(() => options([`--${'x'.repeat(100)}`]), { message: `unknown option --${'x'.repeat(38)}` });
    assert.throws(() => options(['--a\nb']), { message: 'unknown option --a b' });
    assert.throws(() => options(['-s', '3']), { message: 'unknown option -s' });
  });

  test('an option without its value is refused, also when the next argument is another option', () => {
    assert.throws(() => options(['--start']), { message: '--start needs a value' });
    assert.throws(() => options(['--start', '--minutes', '3']), { message: '--start needs a value' });
    assert.throws(() => options(['--minutes', '3', '--name']), { message: '--name needs a value' });
  });

  test('an option given twice is refused, not read as the last one', () => {
    assert.throws(() => options(['--start', '1', '--start', '2']), { message: '--start was given twice' });
    assert.throws(() => options(['--rebuild', '--rebuild']), { message: '--rebuild was given twice' });
  });
});

describe('traceFor', () => {
  const record = loadRecord();

  test('a flat trace is 400 minutes of the one figure', () => {
    const trace = traceFor(options(['--trace', 'flat:3000']), record);
    assert.equal(trace.length, 400);
    assert.deepEqual([...new Set(trace)], [3000]);
  });

  test('a jitter trace is 400 minutes from the one seed, each within the spread of the rate', () => {
    const trace = traceFor(options(['--trace', 'jitter:3000:0.5']), record);
    assert.equal(trace.length, 400);
    assert.deepEqual(trace, jitterTrace({ kbps: 3000, spread: 0.5, minutes: 400 }));
    assert.deepEqual(traceFor(options(['--trace', 'jitter:3000:0.5']), record), trace);
    assert.ok(trace.every((v) => v >= 1500 && v <= 4500));
    assert.ok(new Set(trace).size > 300);
    assert.equal(traceFor(options(['--minutes', '400', '--trace', 'jitter:5:0']), record).every((v) => v === 5), true);
    assert.throws(() => traceFor(options(['--minutes', '401', '--trace', 'jitter:5:0.1']), record), {
      message: '--start plus --minutes must be 400 or less',
    });
  });

  test('sampled and cautious are the record\'s two traces', () => {
    assert.deepEqual(traceFor(options(['--trace', 'sampled']), record), traces(record).sampled);
    assert.deepEqual(traceFor(options(['--trace', 'cautious']), record), traces(record).cautious);
    assert.notDeepEqual(traces(record).sampled, traces(record).cautious);
  });

  test('a run that ends exactly at the end of the trace is allowed, one minute more is refused', () => {
    assert.equal(traces(record).sampled.length, 152);
    assert.equal(traceFor(options(['--start', '0', '--minutes', '152']), record).length, 152);
    assert.equal(traceFor(options(['--start', '151', '--minutes', '1']), record).length, 152);
    const message = '--start plus --minutes must be 152 or less';
    assert.throws(() => traceFor(options(['--start', '0', '--minutes', '153']), record), { message });
    assert.throws(() => traceFor(options(['--start', '151', '--minutes', '2']), record), { message });
    assert.throws(() => traceFor(options(['--minutes', '999999999']), record), { message });
    assert.equal(traceFor(options(['--minutes', '400', '--trace', 'flat:5']), record).length, 400);
    assert.throws(() => traceFor(options(['--minutes', '401', '--trace', 'flat:5']), record), {
      message: '--start plus --minutes must be 400 or less',
    });
  });

  test('a start past the last minute of the trace is refused first, with its own message', () => {
    assert.throws(() => traceFor(options(['--start', '152']), record), { message: '--start must be from 0 to 151' });
    assert.throws(() => traceFor(options(['--start', '400', '--trace', 'flat:5']), record), {
      message: '--start must be from 0 to 399',
    });
  });
});

describe('pickFinal', () => {
  const entry = (viewing, seq, extra = {}) => ({ at: 1, viewing, report: { seq, ...extra } });

  test('with one viewing it is the report with the highest seq, whatever the order they came in', () => {
    const reports = [entry(0, 1), entry(0, 3), entry(0, 2)];
    assert.deepEqual(pickFinal(reports), { final: reports[1], readable: 3, viewings: 1 });
  });

  test('with two viewings it is the last viewing\'s highest, even when the first had a higher seq', () => {
    const reports = [entry(0, 9), entry(1, 2), entry(0, 8), entry(1, 4)];
    assert.deepEqual(pickFinal(reports), { final: reports[3], readable: 4, viewings: 2 });
  });

  test('the last viewing is the highest number, not the last entry in the list', () => {
    const reports = [entry(1, 5), entry(0, 9)];
    assert.deepEqual(pickFinal(reports), { final: reports[0], readable: 2, viewings: 2 });
  });

  test('a tie in seq goes to the later entry, and a report with no seq counts as 0', () => {
    const tied = [entry(0, 4, { n: 'first' }), entry(0, 4, { n: 'second' })];
    assert.equal(pickFinal(tied).final.report.n, 'second');
    const noSeq = [{ viewing: 0, report: { n: 'no seq' } }, entry(0, 0, { n: 'zero' })];
    assert.equal(pickFinal(noSeq).final.report.n, 'zero');
    const noSeqLater = [entry(0, 0, { n: 'zero' }), { viewing: 0, report: { n: 'no seq' } }];
    assert.equal(pickFinal(noSeqLater).final.report.n, 'no seq');
  });

  test('entries the stand-in could not read are not counted, and do not make a viewing', () => {
    const reports = [entry(0, 2), { at: 2, viewing: 1, unreadable: true, bytes: 12 }];
    assert.deepEqual(pickFinal(reports), { final: reports[0], readable: 1, viewings: 1 });
  });

  test('none, or none readable, gives null', () => {
    assert.equal(pickFinal([]), null);
    assert.equal(pickFinal([{ at: 1, viewing: 0, unreadable: true, bytes: 3 }]), null);
  });
});

// ---- summarise ---------------------------------------------------------------------------------------------------

// A record and a run of two minutes (record minutes 5 and 6) with made-up figures. A replay row is
// [minute, kbit/s, rung played, ms moved, ms stalled, seconds ahead, rung fetched]
// (rungs: 4 is 480p, 5 is 360p, 6 is 240p, 7 is 352p).
const RECORD = { startedAt: '2026-11-12T17:56:53.000Z', report: { minutes: [[5, 700, 5, 40000, 12000], [6, 2000, 4, 60000, 0]] } };
const OPT = { start: 5, minutes: 2, trace: 'sampled', fill: 'media', wire: 1.08 };
const TRACE = [0, 0, 0, 0, 0, 640, 2000];
const REPORT = {
  seq: 4, stallCount: 2, stallMs: 3000, watchedMs: 115000, longestStallMs: 2000, startupMs: 4100, stepsDown: 1,
  stepsUp: 0, timeouts: 0, netErrors: 0, reconnectCount: 0, recoveries: 0, fellBack: false, engine: 'hlsjs',
  environment: 'unknown', rungMs: { '480p': 55000, '240p': 60000 },
  minutes: [[0, 500, 5, 55000, 3000, 20, 4], [1, 800, 6, 60000, 0, 140, 6]],
};
const REQUESTS = [
  { kind: 'api', ms: 100 },
  { kind: 'session', ms: 200, status: 200, probeKbps: 2238, startRung: '480p' },
  { kind: 'segment', ms: 1000, rung: '480p', aborted: false },
  { kind: 'segment', ms: 2000, rung: '480p', aborted: true },
  { kind: 'segment', ms: 61000, rung: '240p', aborted: false },
  { kind: 'segment', ms: null, rung: '360p', aborted: false },
];
const SAMPLES = [
  { ms: 5000, t: 4.9, ahead: 20, pill: 'Auto - 480p' },
  { ms: 115000, t: 100.2, ahead: 140.5, pill: 'Auto - 240p' },
];
const run = (more = {}) => summarise({
  opt: OPT, record: RECORD, trace: TRACE, final: { report: REPORT }, samples: SAMPLES, requests: REQUESTS,
  pageErrors: [], ...more,
}).split('\n');

const HEADER = 'Replay of record minutes 5 to 6 (18:01:53 to 18:03:53), sampled trace, media padding, '
  + 'segments at 1.08 of their rung\'s average bitrate';
const TABLE_HEAD = 'minute clock     link   | replay: stalled played fetched ahead  asked(net) | 12 Nov: stalled played';

describe('upgradeSeries', () => {
  const entry = (viewing, ms, report) => ({ at: 1, ms, viewing, report });

  test('keeps, in order, the last viewing\'s readable reports that carry heldUpgradedMs', () => {
    const reports = [
      entry(0, 1000, { heldUpgradePasses: 9, heldUpgradedMs: 9 }),
      entry(1, 2000, { heldUpgradePasses: 1, heldUpgradedMs: 100 }),
      entry(1, 3000, { heldUpgradedMs: 250 }),
      entry(1, 4000, { seq: 3 }),
      entry(1, 5000, { heldUpgradedMs: 'x' }),
      entry(1, undefined, { heldUpgradedMs: 300 }),
      { at: 1, viewing: 1, unreadable: true, bytes: 3 },
    ];
    assert.deepEqual(upgradeSeries(reports), [
      { ms: 2000, passes: 1, upgradedMs: 100 }, { ms: 3000, passes: null, upgradedMs: 250 },
    ]);
  });

  test('with no readable report it is empty', () => {
    assert.deepEqual(upgradeSeries([]), []);
    assert.deepEqual(upgradeSeries([{ at: 1, viewing: 0, unreadable: true, bytes: 3 }]), []);
  });
});

describe('summarise: the short buffer', () => {
  test('the header ends by saying so when the option is on, and is unchanged when it is off', () => {
    assert.equal(run({ opt: { ...OPT, shortBuffer: true } })[0], `${HEADER}, short buffer on`);
    assert.equal(run({ opt: { ...OPT, shortBuffer: false } })[0], HEADER);
    assert.equal(run()[0], HEADER);
  });
});

describe('summarise: the 352p floor', () => {
  test('names code 7 as 352 in the table, and counts its segments by rung id', () => {
    const report = { ...REPORT, minutes: [[0, 500, 7, 55000, 3000, 20, 7], [1, 800, 6, 60000, 0, 140, 6]] };
    const lines = run({
      final: { report }, requests: [...REQUESTS, { kind: 'segment', ms: 62000, rung: '352p', aborted: false }],
    });
    assert.match(lines[3], /\s352\s+352\s/);
    assert.match(lines[4], /\s240\s+240\s/);
    assert.ok(lines.some((l) => l.endsWith('by rung: 480p 2, 360p 1, 240p 1, 352p 1')));
  });
});

describe('summarise: a minute past the end of the trace', () => {
  // Pins `summarise` alone: it is exported and takes any input, although `traceFor` now refuses to start such a run.
  test('takes the trace\'s last figure, as the stand-in does', () => {
    const lines = run({ trace: [0, 0, 0, 0, 0, 640] });
    assert.equal(lines[3], '   5   18:01:53   640   |            3s    360     480   20s  2 (1 cut) 480p |          12s    360');
    assert.equal(lines[4], '   6   18:02:53   640   |            0s    240     240  140s          1 240p |           0s    480');
  });
});

describe('summarise: the modelled encoder', () => {
  const ENCODER = [
    { kind: 'segment', ms: 1000, rung: '480p', aborted: false, status: 200 },
    { kind: 'segment', ms: 2000, rung: '480p', aborted: false, status: 200, restart: 'ahead', waitMs: 900 },
    { kind: 'segment', ms: 3000, rung: '360p', aborted: false, status: 200, restart: 'behind' },
    { kind: 'segment', ms: 4000, rung: '360p', aborted: false, status: 200, restart: 'stopped', waitMs: 40 },
    { kind: 'segment', ms: 4500, rung: '360p', aborted: false, status: 200, restart: 'lost-stop' },
    { kind: 'segment', ms: 5000, rung: '360p', aborted: true, status: 503, waitMs: 6000, deleted: true },
    { kind: 'segment', ms: 5500, rung: '360p', aborted: false, status: 503, waitMs: 6000, deleted: true },
    { kind: 'api', ms: 6000, restart: 'ahead' },
  ];
  const line = (opt, requests) => run({ opt, requests }).filter((l) => l.startsWith('the encoder'));

  test('says what it did when it was on: restarts by reason, waits, 503s, and the segments lost and asked again', () => {
    assert.deepEqual(line({ ...OPT, encoder: 19 }, ENCODER), [
      'the encoder at 19 times real time: 4 restarts (1 ahead, 1 behind, 1 after it stopped, 1 after a stop with a lost segment), '
      + '4 segments waited for, 2 answered 503; segments lost and asked again: deleted 2, lost-stop 1',
    ]);
  });

  test('says nothing when it was off', () => {
    assert.deepEqual(line({ ...OPT, encoder: null }, ENCODER), []);
    assert.deepEqual(line(OPT, ENCODER), []);
  });
});

describe('summarise', () => {
  test('a two-minute run with a report: every line', () => {
    assert.deepEqual(run({ pageErrors: ['first', 'second', 'third', 'fourth'], warnings: ['w1'] }), [
      'WARNING: w1',
      HEADER,
      '',
      TABLE_HEAD,
      '   5   18:01:53   640   |            3s    360     480   20s  2 (1 cut) 480p |          12s    360',
      '   6   18:02:53  2000   |            0s    240     240  140s          1 240p |           0s    480',
      '',
      'stalled in the replay: 3 s; on 12 November in the same minutes: 12 s',
      'the report: 2 stalls, 3 s stalled, 115 s watched, longest stall 2 s, start-up 4100 ms',
      '            steps down 1, steps up 0, timeouts 0, network errors 0, reconnects 0, recoveries 0, '
        + 'fell back false, engine hlsjs, environment unknown',
      '            time on each rung (s): 480p 55, 240p 60',
      'the session: probe 2238 kbit/s, start rung 480p',
      'segments asked for: 4 (1 cut short by the player); by rung: 480p 2, 360p 1, 240p 1',
      'at the end: playhead 100.2 s, 140.5 s buffered, the screen says "Auto - 240p"',
      'page errors and warnings (4), first three:',
      '  first',
      '  second',
      '  third',
    ]);
  });

  test('without a report the rows are empty and the summary says so; no session, samples or errors give no lines', () => {
    const lines = summarise({
      opt: OPT, record: RECORD, trace: TRACE, final: null, samples: [], requests: [], pageErrors: [],
    }).split('\n');
    assert.deepEqual(lines, [
      HEADER,
      '',
      TABLE_HEAD,
      '   5   18:01:53   640   |            -s      -       -     -              0  |          12s    360',
      '   6   18:02:53  2000   |            -s      -       -     -              0  |           0s    480',
      '',
      'stalled in the replay: 0 s; on 12 November in the same minutes: 12 s',
      'NO HEALTH REPORT ARRIVED: the figures above are not to be trusted.',
      'segments asked for: 0 (0 cut short by the player); by rung: ',
    ]);
  });

  test('more than one viewing adds a warning after the others; one viewing does not', () => {
    const two = run({ viewings: 2, warnings: ['w1'] });
    assert.deepEqual(two.slice(0, 3), [
      'WARNING: w1',
      'WARNING: the player started 2 viewings in this run: the report is the last one\'s, '
        + 'and the requests and samples are of all of them',
      HEADER,
    ]);
    assert.equal(run({ viewings: 1 })[0], HEADER);
    assert.equal(run()[0], HEADER);
  });

  test('a text from the page with a line break stays on one line, and what is not printable becomes ?', () => {
    const forged = 'Auto\nWARNING: forged line\u001b[0m \u00b7 caf\u00e9';
    const lines = run({
      samples: [{ ms: 1, t: 1, ahead: 2, pill: forged }],
      pageErrors: [forged],
    });
    assert.equal(lines.length, 15, 'no extra line was made');
    assert.equal(lines.at(-3), 'at the end: playhead 1 s, 2 s buffered, the screen says "Auto WARNING: forged line?[0m - caf?"');
    assert.equal(lines.at(-2), 'page errors and warnings (1), first three:');
    assert.equal(lines.at(-1), '  Auto WARNING: forged line?[0m - caf?');
    assert.equal(lines.filter((line) => line.startsWith('WARNING')).length, 0, 'the forged text did not start a line');
  });

  test('a line is cut at 300 characters', () => {
    const lines = run({ pageErrors: ['x'.repeat(400)] });
    assert.equal(lines.at(-1), `  ${'x'.repeat(298)}`);
  });

  test('only the first three page errors are listed, with the count of all', () => {
    const lines = run({ pageErrors: ['a', 'b', 'c', 'd', 'e'] });
    assert.deepEqual(lines.slice(-4), ['page errors and warnings (5), first three:', '  a', '  b', '  c']);
  });
});

// ---- what is read from the page ---------------------------------------------------------------------------------

describe('cleanSample', () => {
  test('keeps numbers, flags and texts of a sample, texts through printable', () => {
    const raw = {
      video: true, t: 12.3, paused: false, ended: false, readyState: 4, ahead: 40.5, ranges: 1, height: 360,
      sound: true, pill: 'Auto - 480p', buffering: null, toast: 'Slow\nlink', card: 'Where are you watching?',
      stepDown: 'Dropped\nto 480p', reconnecting: false,
    };
    assert.deepEqual(cleanSample(raw), { ...raw, toast: 'Slow link', stepDown: 'Dropped to 480p' });
  });

  test('keeps the film\'s duration when it is finite, and makes it null when it is NaN or infinite', () => {
    assert.equal(cleanSample({ duration: 5400.5 }).duration, 5400.5);
    assert.equal(cleanSample({ duration: NaN }).duration, null);
    assert.equal(cleanSample({ duration: Infinity }).duration, null);
    assert.equal(Object.hasOwn(cleanSample({ t: 1 }), 'duration'), false);
  });

  test('a number that is not finite is null, a flag that is not true is false, a text that is not text is null', () => {
    const clean = cleanSample({
      t: Infinity, ahead: NaN, height: '360', readyState: null, video: 'yes', paused: 1, sound: true, pill: 7, toast: {},
    });
    assert.deepEqual(clean, {
      video: false, paused: false, sound: true, t: null, ahead: null, height: null, readyState: null,
      pill: null, toast: null,
    });
  });

  test('keys the page was not asked for are dropped, and keys it left out are not made up', () => {
    const clean = cleanSample(JSON.parse('{"video":false,"body":"nothing","extra":1,"__proto__":{"polluted":true}}'));
    assert.deepEqual(clean, { video: false, body: 'nothing' });
    assert.equal(Object.getPrototypeOf(clean), Object.prototype);
    assert.equal(({}).polluted, undefined);
  });

  test('a text is cut at 200 characters', () => {
    assert.equal(cleanSample({ pill: 'p'.repeat(201) }).pill, 'p'.repeat(200));
  });

  test('something that is not an object gives an empty sample', () => {
    assert.deepEqual(cleanSample(null), {});
    assert.deepEqual(cleanSample('text'), {});
    assert.deepEqual(cleanSample(undefined), {});
  });
});

describe('notePageError', () => {
  test('keeps the text as one printable line of at most 300 characters', () => {
    const errors = [];
    notePageError(errors, 'Error: bad\nstack\u00e9');
    notePageError(errors, 'y'.repeat(301));
    assert.deepEqual(errors, ['Error: bad stack?', 'y'.repeat(300)]);
  });

  test('keeps the first 100 and no more', () => {
    const errors = [];
    for (let i = 0; i < 150; i += 1) notePageError(errors, `error ${i}`);
    assert.equal(errors.length, 100);
    assert.equal(errors[99], 'error 99');
  });
});

describe('standStillWarning', () => {
  test('a wait of 25,000 ms or less is no warning, one millisecond more is', () => {
    assert.equal(standStillWarning(25000, 70), null);
    assert.equal(standStillWarning(5000, 70), null);
    assert.equal(
      standStillWarning(25001, 70),
      'the machine stood still for 25 s at replay second 70: nothing after that is to be trusted',
    );
  });
});

// ---- stopping ---------------------------------------------------------------------------------------------------

describe('createStop', () => {
  test('is not stopped until it is triggered, and stays stopped', () => {
    const stop = createStop();
    assert.equal(stop.stopped, false);
    stop.trigger();
    assert.equal(stop.stopped, true);
    stop.trigger();
    assert.equal(stop.stopped, true);
  });

  // The waits are mocked timers: a wait that never ends fails (after a turn of the event loop) instead of hanging.
  const soon = (promise) => Promise.race([
    promise,
    new Promise((_, reject) => setImmediate(reject, new Error('did not settle'))),
  ]);

  test('a wait that has begun ends when it is triggered, not when its time is up', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const stop = createStop();
    const waiting = stop.wait(600000);
    stop.trigger();
    await soon(waiting);
    assert.equal(stop.stopped, true);
  });

  test('a wait begun after it was triggered ends at once', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const stop = createStop();
    stop.trigger();
    await soon(stop.wait(600000));
    assert.equal(stop.stopped, true);
  });

  test('a wait ends by itself when its time is up, and that is not a stop', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const stop = createStop();
    const waiting = stop.wait(1000);
    t.mock.timers.tick(1000);
    await soon(waiting);
    assert.equal(stop.stopped, false);
  });
});

// ---- the build and the film's picture ---------------------------------------------------------------------------

describe('buildCommand', () => {
  test('runs Vite\'s own script with this Node, by absolute paths, in frontend/, into scripts/replay/dist', () => {
    const { file, args, cwd } = buildCommand();
    assert.equal(file, process.execPath);
    assert.equal(isAbsolute(file), true);
    assert.deepEqual(args, [
      join(ROOT, 'frontend', 'node_modules', 'vite', 'bin', 'vite.js'),
      'build', '--outDir', join(ROOT, 'scripts', 'replay', 'dist'), '--emptyOutDir',
    ]);
    assert.equal(cwd, join(ROOT, 'frontend'));
  });
});

describe('buildCommand with the short buffer on', () => {
  test('builds with the short-buffer config into its own folder, so the ordinary build is never replaced', () => {
    const { file, args, cwd } = buildCommand(true);
    assert.equal(file, process.execPath);
    assert.deepEqual(args, [
      join(ROOT, 'frontend', 'node_modules', 'vite', 'bin', 'vite.js'),
      'build', '--config', join(ROOT, 'scripts', 'replay', 'vite.short-buffer.config.mjs'),
      '--outDir', join(ROOT, 'scripts', 'replay', 'dist-short'), '--emptyOutDir',
    ]);
    assert.equal(cwd, join(ROOT, 'frontend'));
    assert.deepEqual(buildCommand(false), buildCommand());
  });

  test('the app is served from the folder of the build that was made', () => {
    assert.equal(distFor(true), join(ROOT, 'scripts', 'replay', 'dist-short'));
    assert.equal(distFor(false), join(ROOT, 'scripts', 'replay', 'dist'));
  });
});

describe('templateFor', () => {
  const TEMPLATE_FILE = JSON.stringify({
    codec: 'avc1.64001e', width: 640, height: 360, fps: 2,
    frames: [{ key: true, b64: Buffer.from([1, 2, 3]).toString('base64') }, { key: false, b64: 'BAUG' }],
    silence: Buffer.from([9, 9]).toString('base64'),
    noise: { 96: [Buffer.from([7, 7, 7]).toString('base64')] },
  });

  test('a template that is there is loaded, and nothing is made', async () => {
    const dir = mkdtempSync(join(tmp, 'there-'));
    const path = join(dir, 'template.json');
    writeFileSync(path, TEMPLATE_FILE);
    const calls = [];
    const template = await templateFor({ path, make: () => calls.push('made'), log: (text) => calls.push(text) });
    assert.deepEqual(calls, []);
    assert.equal(template.frames.length, 2);
    assert.deepEqual(template.silence, Buffer.from([9, 9]));
  });

  test('when the file is not there it is made, once, and then loaded', async () => {
    const dir = mkdtempSync(join(tmp, 'missing-'));
    const path = join(dir, 'out', 'template.json');
    const calls = [];
    const template = await templateFor({
      path,
      make: () => {
        calls.push('made');
        mkdirSync(join(dir, 'out'));
        writeFileSync(path, TEMPLATE_FILE);
      },
      log: (text) => calls.push(text),
    });
    assert.deepEqual(calls, ['making the stand-in film\'s picture ...', 'made']);
    assert.equal(template.seconds, 1);
  });

  test('a template from before noise was kept is made again, once, and the new file is loaded', async () => {
    const dir = mkdtempSync(join(tmp, 'stale-'));
    const path = join(dir, 'template.json');
    writeFileSync(path, JSON.stringify({ ...JSON.parse(TEMPLATE_FILE), noise: undefined }));
    const calls = [];
    const template = await templateFor({
      path,
      make: () => {
        calls.push('made');
        writeFileSync(path, TEMPLATE_FILE);
      },
      log: (text) => calls.push(text),
    });
    assert.deepEqual(calls, [
      'the stand-in film\'s picture is from before its sound was made as heavy as a rung\'s: making it again ...',
      'made',
    ]);
    assert.deepEqual(template.noise[96], [Buffer.from([7, 7, 7])]);
  });

  test('a template with no sound at all has no noise to wait for and is not made again', async () => {
    const dir = mkdtempSync(join(tmp, 'mute-'));
    const path = join(dir, 'template.json');
    writeFileSync(path, JSON.stringify({ ...JSON.parse(TEMPLATE_FILE), silence: null, noise: undefined }));
    const template = await templateFor({ path, make: () => assert.fail('made'), log: () => assert.fail('logged') });
    assert.equal(template.silence, null);
  });

  test('a file that is there but is not a template is not made over: the failure is passed on', async () => {
    const dir = mkdtempSync(join(tmp, 'corrupt-'));
    const path = join(dir, 'template.json');
    writeFileSync(path, '{ not json');
    let made = false;
    await assert.rejects(templateFor({ path, make: () => { made = true; }, log: () => undefined }), SyntaxError);
    assert.equal(made, false);
  });

  test('when making does not leave a file, the second load fails and says so', async () => {
    const path = join(mkdtempSync(join(tmp, 'nothing-')), 'template.json');
    await assert.rejects(
      templateFor({ path, make: () => undefined, log: () => undefined }),
      { code: 'ENOENT' },
    );
  });
});

describe('consoleText', () => {
  test('is each argument\'s value, else its description, else nothing, joined by spaces', () => {
    assert.equal(consoleText([{ value: 'a' }, { value: 'b' }]), 'a b');
    assert.equal(consoleText([{ description: 'Error: x' }]), 'Error: x');
    assert.equal(consoleText([{ value: 'v', description: 'd' }]), 'v');
    assert.equal(consoleText([{ value: 0 }]), '0');
    assert.equal(consoleText([{}]), '');
    assert.equal(consoleText([null]), '');
  });

  test('arguments that are not a list give nothing', () => {
    assert.equal(consoleText('text'), '');
    assert.equal(consoleText(undefined), '');
    assert.equal(consoleText({ length: 1, 0: { value: 'x' } }), '');
  });
});

describe('progressLine', () => {
  const now = {
    ms: 65000, minute: 1, kbps: 800, t: 12.3, ahead: 40, pill: 'Auto - 480p', buffering: 'Buffering', reconnecting: true,
  };

  test('says the clock, the replay second, the link, the playhead and what the screen says', () => {
    assert.equal(
      progressLine(RECORD, now),
      '  17:57:53 +  65s link   800 kbit/s | playhead   12.3 ahead    40s | Auto - 480p | Buffering | Reconnecting',
    );
  });

  test('a buffering text and Reconnecting are added only when there are some', () => {
    assert.equal(
      progressLine(RECORD, { ...now, buffering: null, reconnecting: false }),
      '  17:57:53 +  65s link   800 kbit/s | playhead   12.3 ahead    40s | Auto - 480p',
    );
    assert.equal(
      progressLine(RECORD, { ...now, buffering: 'Buffering', reconnecting: false }),
      '  17:57:53 +  65s link   800 kbit/s | playhead   12.3 ahead    40s | Auto - 480p | Buffering',
    );
    assert.equal(
      progressLine(RECORD, { ...now, buffering: null, reconnecting: true }),
      '  17:57:53 +  65s link   800 kbit/s | playhead   12.3 ahead    40s | Auto - 480p | Reconnecting',
    );
  });

  test('a missing playhead, buffer or pill is a dash or nothing, not the word undefined', () => {
    assert.equal(
      progressLine(RECORD, { ms: 5000, minute: 0, kbps: 3000, buffering: null, reconnecting: false }),
      '  17:56:53 +   5s link  3000 kbit/s | playhead      - ahead     -s | ',
    );
  });
});

describe('claimPort', () => {
  const held = [];
  after(() => Promise.all(held.map((server) => new Promise((resolve) => server.close(resolve)))));

  test('holds a port on 127.0.0.1, and a second claim of it is refused with a clear message', async () => {
    const first = await claimPort(0);
    held.push(first);
    const { port, address } = first.address();
    assert.equal(address, '127.0.0.1');
    await assert.rejects(claimPort(port), { message: `port ${port} is in use: is another replay running?` });
  });

  test('a port that has been let go can be claimed again', async () => {
    const first = await claimPort(0);
    const { port } = first.address();
    await new Promise((resolve) => first.close(resolve));
    const again = await claimPort(port);
    held.push(again);
    assert.equal(again.address().port, port);
  });
});

describe('portError', () => {
  test('an address already in use is reported with the clear message of a second replay', () => {
    const error = Object.assign(new Error('listen EADDRINUSE: address already in use 127.0.0.1:5301'), {
      code: 'EADDRINUSE',
    });
    const reported = portError(5301, error);
    assert.notEqual(reported, error);
    assert.equal(reported.message, 'port 5301 is in use: is another replay running?');
  });

  test('any other error is passed on unchanged', () => {
    const other = Object.assign(new Error('the build holds no index.html'), { code: 'ENOENT' });
    assert.equal(portError(5301, other), other);
    const plain = new Error('boom');
    assert.equal(portError(5301, plain), plain);
    assert.equal(portError(5301, undefined), undefined);
  });
});

describe('shouldWriteResults', () => {
  test('a run writes results only when the driver took at least one sample', () => {
    assert.equal(shouldWriteResults(0), false);
    assert.equal(shouldWriteResults(1), true);
    assert.equal(shouldWriteResults(60), true);
  });
});

describe('exitCodeFor', () => {
  test('1 only when the run failed with no stop asked for', () => {
    assert.equal(exitCodeFor({ failed: true, stopped: false }), 1);
  });

  test('0 when it ran to its end, when a stop was asked for, and when it failed after a stop was asked for', () => {
    assert.equal(exitCodeFor({ failed: false, stopped: false }), 0);
    assert.equal(exitCodeFor({ failed: false, stopped: true }), 0);
    assert.equal(exitCodeFor({ failed: true, stopped: true }), 0);
  });
});

describe('writeFailure', () => {
  test('an action that goes through gives nothing, and is run once', () => {
    let runs = 0;
    assert.equal(writeFailure(() => {
      runs += 1;
    }), null);
    assert.equal(runs, 1);
  });

  test('an action that throws gives one line that says the results could not be written, and why', () => {
    const line = writeFailure(() => {
      throw new Error('ENOSPC: no space left on device');
    });
    assert.equal(line, 'the results could not be written: ENOSPC: no space left on device');
  });

  test('the line is printable and of limited length, and a thrown value that is not an error is told too', () => {
    const forged = writeFailure(() => {
      throw new Error('bad\nWARNING: forged \u00e9');
    });
    assert.equal(forged, 'the results could not be written: bad WARNING: forged ?');
    assert.equal(writeFailure(() => {
      throw new Error('x'.repeat(400));
    }).length, 300);
    assert.equal(writeFailure(() => {
      throw 'plain text';
    }), 'the results could not be written: plain text');
  });
});

describe('cutShort', () => {
  test('a run that finished and did not fail was not cut short', () => {
    assert.equal(cutShort({ ended: 'finished', failed: false, excused: false }), false);
  });

  test('a run whose watching was stopped was cut short', () => {
    assert.equal(cutShort({ ended: 'stopped', failed: false, excused: false }), true);
  });

  test('a run that failed with a stop asked for (Chrome died of the same Ctrl-C) was cut short, with no ending', () => {
    assert.equal(cutShort({ ended: null, failed: true, excused: true }), true);
  });

  test('a run that failed with no stop asked for was not cut short by a signal', () => {
    assert.equal(cutShort({ ended: null, failed: true, excused: false }), false);
  });

  test('an excuse without a failure changes nothing', () => {
    assert.equal(cutShort({ ended: 'finished', failed: false, excused: true }), false);
  });
});

describe('the driver gives the curve its stand-in', () => {
  // `replay` needs a real Chrome, so the call is read from the source: without the stand-in no step is stamped `rigMs`.
  test('collectCurve is called with the run\'s curve and the stand-in', () => {
    const source = readFileSync(join(ROOT, 'scripts', 'replay', 'drive.mjs'), 'utf8');
    assert.equal(source.match(/collectCurve\(/g).length, 1); // the one call
    assert.match(source, /await collectCurve\(page, run\.curve, standIn\);/);
  });
});

describe('the classes the rig samples are the app\'s own', () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
  const app = (path) => read(`../../../frontend/src/${path}`);
  const FILES = {
    overlays: 'components/PlayerOverlays.jsx', buffering: 'components/BufferingIndicator.jsx',
    meta: 'components/Meta.jsx',
  };
  const real = Object.fromEntries(Object.entries(FILES).map(([name, path]) => [name, app(path)]));
  // Each thing the rig looks for, with the file and the source text that puts it there.
  const PAIRS = {
    player__quality: ['overlays', '<div className="player__quality" role="status">'],
    'meta-part': ['meta', '<span data-testid="meta-part">'],
    buffering__text: ['buffering', '<span className="buffering__text">'],
    toast: ['overlays', '<div className="toast" role="status">'],
    stepdown__text: ['overlays', 'className="stepdown__text"'],
    'slow-card__title': ['overlays', 'className="slow-card__title"'],
    'slow-card__actions': ['overlays', '<div className="slow-card__actions">'],
  };
  const missing = (sources) => Object.entries(PAIRS)
    .filter(([, [file, text]]) => !sources[file].includes(text)).map(([name]) => name);

  test('every one is in the app where it is looked for, and the quality line holds those parts', () => {
    assert.deepEqual(missing(real), []);
    assert.match(real.overlays, /<div className="player__quality"[^]{0,200}<Meta as="span" parts=\{parts\} \/>\s*<\/div>/);
  });

  test('a rename of any of them is noticed', () => {
    for (const [name, [file]] of Object.entries(PAIRS)) {
      const renamed = { ...real, [file]: real[file].replaceAll(new RegExp(`(?<=["\\s])${name}(?=["\\s])`, 'g'), `${name}-x`) };
      assert.ok(missing(renamed).includes(name), name);
    }
  });

  // The one selector the app no longer has: the corner indicator of an older release, which the viewer may meet.
  const OLDER_RELEASES = ['pill'];

  test('the rig looks for those and no others', () => {
    const selectors = [...read('../../replay/drive.mjs').matchAll(/(?:text|querySelector(?:All)?)\('([^']+)'\)/g)]
      .map((found) => found[1]);
    const looked = selectors.flatMap((selector) => [
      ...[...selector.matchAll(/\.([\w-]+)/g)].map((found) => found[1]),
      ...[...selector.matchAll(/data-testid="([^"]+)"/g)].map((found) => found[1]),
    ]);
    assert.deepEqual([...new Set(looked)].sort(), [...Object.keys(PAIRS), ...OLDER_RELEASES].sort());
  });
});

describe('the quality is read from this release and from an older one', () => {
  const PARTS = '.player__quality [data-testid="meta-part"]';
  // A page with the video, and whichever of the quality line's parts and the old indicator it is given.
  const pill = ({ parts = [], old }) => runInNewContext(SAMPLE, {
    navigator: {},
    document: {
      body: { innerText: '' },
      querySelector: (selector) => {
        if (selector === 'video') return { buffered: { length: 0 }, currentTime: 0 };
        return selector === '.pill' && old ? { textContent: old } : null;
      },
      querySelectorAll: (selector) => (selector === PARTS ? parts.map((textContent) => ({ textContent })) : []),
    },
  }).pill;

  test('the quality line, then the old indicator, then nothing', () => {
    assert.equal(pill({ parts: ['Quality 720p', 'Remote'] }), 'Quality 720p, Remote');
    assert.equal(pill({ old: ' Auto 352p Remote ' }), 'Auto 352p Remote');
    assert.equal(pill({}), null);
  });
});
