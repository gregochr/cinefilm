// scripts/replay/trace.mjs: the 12 November link rebuilt from its minute rows. The rules are tried on made-up
// records with exact figures; the committed record is checked against the figures train-link-plan.md reached.
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import {
  CAUTIOUS_FACTOR, JITTER_SEED, RECORD_PATH, SPELLS, WIRE, BUNDLED_LADDER, LADDERS, STAND_IN_ORIGINAL_KBPS, buildTrace, clockOf, jitterTrace, loadRecord, rowsByMinute, spellAverage, traces,
} from '../../replay/trace.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const TRACE_PROGRAM = join(HERE, '..', '..', 'replay', 'trace.mjs');
const tmp = mkdtempSync(join(tmpdir(), 'replay-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

// A record of the given rows: [minute, median kbit/s, rung code, ms moved, ms stalled].
const recordOf = (rows, startedAt = '2026-11-12T17:56:53.956938Z') => ({ startedAt, report: { minutes: rows } });
const sampled = (rows) => buildTrace(recordOf(rows));
const cautious = (rows) => buildTrace(recordOf(rows), { cleanFactor: CAUTIOUS_FACTOR });

describe('a clean minute', () => {
  test('takes the sampled figure, and the cautious trace 0.6 of it, rounded', () => {
    assert.deepEqual(sampled([[0, 1000, 4, 60000, 0]]), [1000]);
    assert.deepEqual(cautious([[0, 1000, 4, 60000, 0]]), [600]);
    assert.deepEqual(cautious([[0, 1001, 4, 60000, 0]]), [601]); // 600.6
    assert.deepEqual(cautious([[0, 1004, 4, 60000, 0]]), [602]); // 602.4
    assert.equal(CAUTIOUS_FACTOR, 0.6);
  });

  test('that has a sample but little stall is still clean at 4,999 ms stalled', () => {
    assert.deepEqual(sampled([[0, 500, 5, 45001, 4999]]), [500]);
  });
});

describe('a stalled minute', () => {
  test('is the seconds moved over 60 times the rung\'s rate times 1.08: 5,000 ms of 360p is 63', () => {
    assert.equal(WIRE, 1.08);
    assert.deepEqual(sampled([[0, 9999, 5, 5000, 45000]]), [63]); // 5/60 x 696 x 1.08 = 62.64
    assert.deepEqual(cautious([[0, 9999, 5, 5000, 45000]]), [63]);
  });

  test('uses the wire rate of each rung of the old ladder', () => {
    const half = (rung) => sampled([[0, 9999, rung, 30000, 30000]])[0];
    assert.equal(half(1), 5469); // original: 10128 x 1.08 / 2
    assert.equal(half(2), 2769); // 1080p: 5128
    assert.equal(half(3), 1419); // 720p: 2628
    assert.equal(half(4), 609); // 480p: 1128
    assert.equal(half(5), 376); // 360p: 696
    assert.equal(half(6), 268); // 240p: 496
  });

  test('is read as 360p when the rung is not one the old ladder had', () => {
    assert.deepEqual(sampled([[0, 9999, 9, 5000, 45000]]), [63]);
    assert.deepEqual(sampled([[0, 9999, 0, 5000, 45000]]), [63]);
  });

  test('begins at 5,000 ms stalled: 4,999 is clean, 5,000 is stalled', () => {
    assert.deepEqual(sampled([[0, 500, 5, 45001, 4999]]), [500]);
    assert.deepEqual(sampled([[0, 500, 5, 45000, 5000]]), [564]); // 45/60 x 696 x 1.08 = 563.76
  });

  test('is not a paused minute: 49,999 ms moved plus stalled is clean, 50,000 is stalled', () => {
    assert.deepEqual(sampled([[0, 500, 5, 44999, 5000]]), [500]);
    assert.deepEqual(sampled([[0, 500, 5, 45000, 5000]]), [564]);
  });

  test('that moved nothing carried nothing', () => {
    assert.deepEqual(sampled([[0, 9999, 5, 0, 60000]]), [0]);
    assert.deepEqual(sampled([[0, 9999, 5, 0, 50000]]), [0]);
  });

  test('is left alone by the cautious trace, which scales only clean minutes', () => {
    const rows = [[0, 1000, 5, 30000, 30000], [1, 1000, 5, 60000, 0]];
    assert.deepEqual(sampled(rows), [376, 1000]);
    assert.deepEqual(cautious(rows), [376, 600]);
  });
});

describe('minutes with no figure take the lower neighbour', () => {
  test('a clean minute with no sample', () => {
    assert.deepEqual(sampled([[0, 800, 4, 60000, 0], [1, 0, 4, 60000, 0], [2, 300, 4, 60000, 0]]), [800, 300, 300]);
    assert.deepEqual(sampled([[0, 300, 4, 60000, 0], [1, 0, 4, 60000, 0], [2, 800, 4, 60000, 0]]), [300, 300, 800]);
  });

  test('a minute the record has no row for', () => {
    assert.deepEqual(sampled([[0, 800, 4, 60000, 0], [2, 300, 4, 60000, 0]]), [800, 300, 300]);
  });

  test('a run of them takes the nearest figure each side, then the lower', () => {
    assert.deepEqual(sampled([[0, 900, 4, 60000, 0], [3, 400, 4, 60000, 0]]), [900, 400, 400, 400]);
    assert.deepEqual(sampled([[0, 400, 4, 60000, 0], [4, 900, 4, 60000, 0]]), [400, 400, 400, 400, 900]);
  });

  test('with one neighbour, that one', () => {
    assert.deepEqual(sampled([[0, 0, 4, 60000, 0], [1, 500, 4, 60000, 0]]), [500, 500]);
    assert.deepEqual(sampled([[0, 500, 4, 60000, 0], [1, 0, 4, 60000, 0]]), [500, 500]);
  });

  test('with none in the whole record, the record is refused: a trace of zeros would be a dead link it never showed', () => {
    const message = 'no minute of the record has a figure for the link';
    assert.throws(() => sampled([[0, 0, 4, 60000, 0]]), { message });
    assert.throws(() => sampled([[0, 0, 4, 60000, 0], [1, 0, 4, 60000, 0]]), { message });
  });

  test('a stalled minute that carried nothing is a figure of 0 and fills nobody else', () => {
    assert.deepEqual(sampled([[0, 700, 4, 60000, 0], [1, 0, 5, 0, 60000], [2, 0, 4, 60000, 0]]), [700, 0, 0]);
  });
});

describe('clockOf', () => {
  test('gives the clock time of a record minute, across midnight', () => {
    const record = recordOf([], '2026-11-12T23:59:30.000Z');
    assert.equal(clockOf(record, 0), '23:59:30');
    assert.equal(clockOf(record, 1), '00:00:30');
    assert.equal(clockOf(record, 90), '01:29:30');
  });

  test('keeps the record\'s fractions of a second out of the clock', () => {
    assert.equal(clockOf(recordOf([]), 0), '17:56:53');
    assert.equal(clockOf(recordOf([]), 143), '20:19:53');
  });
});

describe('the committed record', () => {
  const record = loadRecord();
  const both = traces(record);
  const sum = (trace) => trace.reduce((a, b) => a + b, 0);

  test('holds exactly what the replay reads and nothing that identifies the viewing', () => {
    assert.deepEqual(Object.keys(record), ['about', 'startedAt', 'report']);
    assert.deepEqual(Object.keys(record.report), [
      'watchedMs', 'stallCount', 'stallMs', 'longestStallMs', 'stepsDown', 'stepsUp', 'timeouts', 'rungMs', 'minutes',
    ]);
    assert.equal(record.startedAt, '2026-11-12T17:56:53.956938Z');
    const text = readFileSync(RECORD_PATH, 'utf8');
    for (const word of ['playbackId', 'filmId', 'filmTitle', 'operator', 'userAgent', 'screen', 'cores', 'client']) {
      assert.equal(text.includes(`"${word}":`), false, word); // as a key
    }
  });

  test('keeps its eight totals as they were', () => {
    assert.deepEqual(record.report.rungMs, { '720p': 16465, '480p': 1806901, '360p': 4507951 });
    assert.equal(record.report.watchedMs, 6331318);
    assert.equal(record.report.stallCount, 155);
    assert.equal(record.report.stallMs, 2011169);
    assert.equal(record.report.longestStallMs, 192100);
    assert.equal(record.report.stepsDown, 39);
    assert.equal(record.report.stepsUp, 38);
    assert.equal(record.report.timeouts, 12);
  });

  test('has 144 minute rows, one a line, and the traces run 152 minutes', () => {
    assert.equal(record.report.minutes.length, 144);
    assert.equal(rowsByMinute(record).size, 144);
    assert.equal(both.sampled.length, 152);
    assert.equal(both.cautious.length, 152);
    const lines = readFileSync(RECORD_PATH, 'utf8').split('\n').filter((line) => /^ {6}\[\d+,/.test(line));
    assert.equal(lines.length, 144);
  });

  test('has the sampled and cautious figures of minutes 0, 5, 34, 111, 112 and 143', () => {
    const minutes = [0, 5, 34, 111, 112, 143];
    assert.deepEqual(minutes.map((n) => both.sampled[n]), [4030, 61, 0, 2687, 2541, 4425]);
    assert.deepEqual(minutes.map((n) => both.cautious[n]), [2418, 61, 0, 1612, 1525, 2655]);
  });

  test('sums to 276,966 and 172,721 kbit/s over its minutes', () => {
    assert.equal(sum(both.sampled), 276966);
    assert.equal(sum(both.cautious), 172721);
  });

  test('averages 303.519 and 290.904 kbit/s inside the six bad spells', () => {
    assert.deepEqual(SPELLS, [[5, 7], [12, 23], [27, 37], [52, 61], [81, 85], [100, 110]]);
    assert.equal(Math.round(spellAverage(both.sampled) * 1000) / 1000, 303.519);
    assert.equal(Math.round(spellAverage(both.cautious) * 1000) / 1000, 290.904);
  });

  test('points RECORD_PATH at the committed file', () => {
    assert.equal(RECORD_PATH, join(HERE, '..', '..', 'replay', 'record', 'train-2026-11-12.json'));
  });
});

describe('run as a program', () => {
  const run = spawnSync(process.execPath, [TRACE_PROGRAM], { cwd: tmp, encoding: 'utf8' });
  const lines = run.stdout.split('\n');

  test('prints both traces, one line a minute, and writes no file', () => {
    assert.equal(run.status, 0);
    assert.equal(run.stderr, '');
    assert.equal(lines.length, 156); // header, 152 minutes, two summaries and the end of the last line
    assert.deepEqual(readdirSync(tmp), []);
  });

  test('prints the header, a minute\'s line and the two summaries', () => {
    assert.equal(lines[0], 'minute clock     moved stalled sampled  ->  sampled-trace cautious-trace (kbit/s)');
    assert.equal(lines[1], '   0   17:56:53    54       0    4030          4030     2418');
    assert.equal(lines[35], '  34   18:30:53     0      60       0             0        0');
    assert.equal(lines[153], 'sampled: mean 1822 kbit/s over 152 minutes; inside the six spells 304 kbit/s (expected about 300)');
    assert.equal(lines[154], 'cautious: mean 1136 kbit/s over 152 minutes; inside the six spells 291 kbit/s (expected about 300)');
  });

  test('prints a dash for a minute the record has no row for', () => {
    assert.equal(lines[144], ' 143   20:19:53     -       -       -          4425     2655');
  });
});

describe('the ladders a record may have been played on', () => {
  const rows = [[0, 1000, 6, 30000, 30000], [1, 1000, 5, 30000, 30000]];

  test('a 240p minute of 30 s moved and 30 s stalled is 268 kbit/s on the 12 November ladder and 170 on the current one', () => {
    assert.deepEqual(buildTrace(recordOf(rows), { ladder: '2026-11-12' }), [268, 376]);
    assert.deepEqual(buildTrace(recordOf(rows), { ladder: 'current' }), [170, 376]);
  });

  test('with no ladder named, the bundled one: the default trace of a record is unchanged', () => {
    assert.equal(BUNDLED_LADDER, '2026-11-12');
    assert.deepEqual(buildTrace(recordOf(rows)), buildTrace(recordOf(rows), { ladder: '2026-11-12' }));
    assert.deepEqual(traces(recordOf(rows)), traces(recordOf(rows), '2026-11-12'));
    assert.notDeepEqual(traces(recordOf(rows), 'current').sampled, traces(recordOf(rows)).sampled);
  });

  test('an unknown ladder is refused', () => {
    assert.throws(() => buildTrace(recordOf(rows), { ladder: 'other' }), { message: 'the ladder must be one of 2026-11-12, current' });
  });

  test('the 12 November ladder is pinned to what the code was before the 240p floor (66cd1232^), not to today\'s', () => {
    // Ladder.java then: TOP_1080 5,000,000, TOP_720 2,500,000, TOP_480 1,000,000, TOP_360 600,000, TOP_240 400,000;
    // Rung.java then: 128,000 of audio, and 96,000 on the 360p and 240p rungs. Video plus audio, in kbit/s.
    assert.deepEqual({ ...LADDERS['2026-11-12'] }, { 2: 5128, 3: 2628, 4: 1128, 5: 696, 6: 496 });
  });

  // The current ladder is read from the producing code, so that it cannot drift from it.
  describe('the current ladder, read from Ladder.java and Rung.java', () => {
    const java = (name) => readFileSync(join(HERE, '..', '..', '..', 'backend', 'src', 'main', 'java', 'gregochr', 'cinefilm', 'transcode', name), 'utf8');
    const ladder = java('Ladder.java');
    const rung = java('Rung.java');
    const figure = (source, pattern) => {
      const found = pattern.exec(source);
      assert.ok(found, `${pattern} is in the source`);
      return Number(found[1].replaceAll('_', ''));
    };
    const top = (name) => figure(ladder, new RegExp(`${name} = new Level\\(Q_\\d+, \\d+, ([\\d_]+)\\)`));
    const audio = (name) => figure(rung, new RegExp(`(?<![A-Z_])${name} = ([\\d_]+)L?;`));
    const kbps = (video, audioBps) => (video + audioBps) / 1000;

    test('which audio goes with which rung is Rung.audioBitrate\'s own rule: asserted here, since parsing a method is not reasonable', () => {
      assert.match(rung, /videoBitrate <= FLOOR_VIDEO_BITRATE\)\s*\{\s*return FLOOR_AUDIO_BITRATE;/);
      assert.match(rung, /Ladder\.Q_360\.equals\(id\) \|\| Ladder\.Q_240\.equals\(id\) \? LOW_AUDIO_BITRATE : AUDIO_BITRATE/);
    });

    test('codes 2 to 5 are the 1080p, 720p, 480p and 360p tops with their rungs\' audio', () => {
      const high = audio('AUDIO_BITRATE');
      const low = audio('LOW_AUDIO_BITRATE');
      const expected = { 2: kbps(top('TOP_1080'), high), 3: kbps(top('TOP_720'), high), 4: kbps(top('TOP_480'), high), 5: kbps(top('TOP_360'), low) };
      for (const [code, rate] of Object.entries(expected)) assert.equal(LADDERS.current[code], rate, `code ${code}`);
    });

    test('the floor rung of the ladder is built from Rung.FLOOR_VIDEO_BITRATE, which code 6 is read from', () => {
      assert.match(ladder, /FLOOR_352 = new Level\(Q_352, 352, Rung\.FLOOR_VIDEO_BITRATE\)/);
      assert.match(ladder, /FLOOR_240 = new Level\(Q_240, 240, Rung\.FLOOR_VIDEO_BITRATE\)/);
      assert.match(ladder, /List<Level> LOWER = List\.of\(TOP_720, TOP_480, TOP_360, FLOOR_352, FLOOR_240\)/);
    });

    test('code 6 is the floor, with the floor\'s own audio', () => {
      assert.equal(LADDERS.current[6], kbps(figure(rung, /FLOOR_VIDEO_BITRATE = ([\d_]+)L?;/), audio('FLOOR_AUDIO_BITRATE')));
    });

    test('code 7, the 352p id, is the floor at code 6\'s rate, and the 12 November ladder has no code 7', () => {
      assert.equal(LADDERS.current[7], LADDERS.current[6]);
      assert.equal(7 in LADDERS['2026-11-12'], false);
    });

    test('a stalled minute on code 7 is weighed as on code 6', () => {
      const minute = (code) => recordOf([[0, 500, code, 20000, 30000, 0, code]]);
      assert.deepEqual(buildTrace(minute(7), { ladder: 'current' }), buildTrace(minute(6), { ladder: 'current' }));
    });

    test('a copied original is the film\'s own rate or 5 Mbit/s when unknown, so no table holds it', () => {
      assert.match(ladder, /new Rung\(ORIGINAL, sourceHeight, sourceBitrate > 0 \? sourceBitrate : DEFAULT_COPY_BITRATE/);
      for (const name of Object.keys(LADDERS)) assert.equal(1 in LADDERS[name], false);
    });
  });

  describe('the original rung (code 1)', () => {
    // Minutes 0 and 2 are clean; minute 1 stalled on the original, 30 s moved.
    const original = [[0, 800, 4, 60000, 0], [1, 1000, 1, 30000, 30000], [2, 2000, 4, 60000, 0]];

    test('the bundled record\'s trace weighs it as the rig\'s own stand-in film: 10,000 kbit/s of video and 128 of audio', () => {
      assert.equal(STAND_IN_ORIGINAL_KBPS, 10_000 + 128);
      assert.deepEqual(buildTrace(recordOf(original)), [800, Math.round(0.5 * 10128 * WIRE), 2000]);
    });

    test('a record from outside has no figure for a stalled minute on it: the lower of its neighbours', () => {
      assert.deepEqual(buildTrace(recordOf(original), { originalKbps: null }), [800, 800, 2000]);
      assert.deepEqual(traces(recordOf(original), '2026-11-12', null).sampled, [800, 800, 2000]);
    });

    test('a clean minute on it keeps the sampled speed either way: the median of the samples does not depend on the rung', () => {
      const clean = [[0, 1500, 1, 60000, 0]];
      assert.deepEqual(buildTrace(recordOf(clean), { originalKbps: null }), [1500]);
      assert.deepEqual(buildTrace(recordOf(clean)), [1500]);
    });

    test('nothing moved is 0 on the original too, whatever its rate: a dead spell is not replayed at the clean speed before it', () => {
      assert.deepEqual(buildTrace(recordOf([[0, 0, 1, 0, 60000], [1, 500, 4, 60000, 0]]), { originalKbps: null }), [0, 500]);
      assert.deepEqual(buildTrace(recordOf([[0, 500, 4, 60000, 0], [1, 0, 1, 0, 60000]]), { originalKbps: null }), [500, 0]);
    });

    test('a record in which no minute has a figure is refused, with no value in the message', () => {
      const message = 'no minute of the record has a figure for the link';
      assert.throws(() => buildTrace(recordOf([[0, 1000, 1, 30000, 30000]]), { originalKbps: null }), { message });
      assert.throws(() => buildTrace(recordOf([[0, 0, 4, 60000, 0]])), { message });
    });
  });
});

describe('jitterTrace', () => {
  test('the seed is a fixed constant, and the same seed gives the same sequence', () => {
    assert.equal(JITTER_SEED, 20261208);
    const first = jitterTrace({ kbps: 3000, spread: 0.5, minutes: 6 });
    assert.deepEqual(first, [3128, 3186, 3846, 3526, 2729, 1818]);
    assert.deepEqual(jitterTrace({ kbps: 3000, spread: 0.5, minutes: 6 }), first);
    assert.deepEqual(jitterTrace({ kbps: 3000, spread: 0.5, minutes: 6, seed: JITTER_SEED }), first);
  });

  test('another seed gives another sequence, and a longer trace begins with the shorter one', () => {
    assert.deepEqual(jitterTrace({ kbps: 3000, spread: 0.5, minutes: 6, seed: 1 }), [3381, 1508, 3082, 4443, 4405, 2343]);
    assert.deepEqual(jitterTrace({ kbps: 3000, spread: 0.5, minutes: 10 }).slice(0, 6), jitterTrace({ kbps: 3000, spread: 0.5, minutes: 6 }));
  });

  test('there is one whole figure a minute', () => {
    for (const minutes of [1, 2, 400]) {
      const trace = jitterTrace({ kbps: 3000, spread: 0.5, minutes });
      assert.equal(trace.length, minutes);
      assert.ok(trace.every(Number.isInteger));
    }
  });

  test('every rate is from kbps x (1 - spread) to kbps x (1 + spread), and the draws reach both ends', () => {
    const trace = jitterTrace({ kbps: 3000, spread: 0.5, minutes: 100000 });
    assert.equal(Math.min(...trace), 1500);
    assert.equal(Math.max(...trace), 4500);
    const narrow = jitterTrace({ kbps: 1000, spread: 0.1, minutes: 20000 });
    assert.equal(Math.min(...narrow), 900);
    assert.equal(Math.max(...narrow), 1100);
  });

  test('the draws are even: each tenth of the range holds about a tenth of them', () => {
    const trace = jitterTrace({ kbps: 3000, spread: 0.5, minutes: 100000 });
    for (let tenth = 0; tenth < 10; tenth += 1) {
      const inTenth = trace.filter((v) => v >= 1500 + tenth * 300 && v < 1800 + tenth * 300 + (tenth === 9 ? 1 : 0)).length;
      assert.ok(inTenth > 9500 && inTenth < 10500, `${tenth}: ${inTenth}`);
    }
  });

  test('a spread of 0 is the rate itself', () => {
    assert.deepEqual(jitterTrace({ kbps: 100, spread: 0, minutes: 3 }), [100, 100, 100]);
  });

  test('a rate under 1, a fractional rate, a spread outside 0 to under 1 and no minutes are refused', () => {
    const base = { kbps: 3000, spread: 0.5, minutes: 3 };
    const rate = { message: 'the jitter rate must be a whole number of kbit/s, 1 or more' };
    assert.throws(() => jitterTrace({ ...base, kbps: 0 }), rate);
    assert.throws(() => jitterTrace({ ...base, kbps: 1.5 }), rate);
    assert.equal(jitterTrace({ ...base, kbps: 1, spread: 0 })[0], 1);
    for (const spread of [-0.01, 1, 1.5, Number.NaN, undefined]) {
      assert.throws(() => jitterTrace({ ...base, spread }), { message: 'the jitter spread must be from 0 to under 1' }, String(spread));
    }
    assert.equal(jitterTrace({ ...base, spread: 0.99 }).length, 3);
    for (const minutes of [0, -1, 1.5]) {
      assert.throws(() => jitterTrace({ ...base, minutes }), { message: 'the jitter trace needs a whole number of minutes, 1 or more' });
    }
  });
});
