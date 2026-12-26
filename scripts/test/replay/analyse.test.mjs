// scripts/replay/analyse.mjs: each sum over a run's data at its edges, and the lines they are told in, all from
// made-up figures; and `analyseRun` over small runs written to a temporary folder (no test reads what is in
// scripts/replay/out).
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { indicatorModel } from '../../../frontend/src/player/indicator.js';
import { rungName } from '../../../frontend/src/player/ladder.js';
import { SAMPLE } from '../../replay/drive.mjs';
import {
  aheadAt, analyseRun, deliveryAgainstTrace, linkFromTrace, describe as describeRun, filmEvents, idleGaps, linkByMinute, notPlaying,
  playheadLag, RUNS_DIR, rungsAndBytes, runDir, safetyLines, safetyListing, samplingGaps, screenAgainstLink, soundness,
  spellFigures, spellsLeftOut, startOf, stepsDownFrom480, holdLines, withFilmInHand, heldUpgradeFigures, restartsByReason, depthOverTime, shortBufferFigures, shortBufferLines,
} from '../../replay/analyse.mjs';
import { writeTrace } from '../../replay/fragments.mjs';
import { loadRecord } from '../../replay/trace.mjs';

// A sample taken `ms` into the replay.
const at = (ms, more = {}) => ({ ms, t: 0, ahead: 0, kbps: 1000, readyState: 4, paused: false, buffering: null, ...more });

describe('startOf', () => {
  test('is the record minute the summary\'s Replay line starts at', () => {
    assert.equal(startOf('Replay of record minutes 24 to 38 (18:20:53 to 18:35:53), sampled trace'), 24);
  });

  test('is found after warning lines, and is null when there is no such line', () => {
    assert.equal(startOf('WARNING: stopped early\nReplay of record minutes 7 to 9 (a)\nrest'), 7);
    assert.equal(startOf('Replay of record minutes 0 to 9 (a)'), 0);
    assert.equal(startOf('nothing of the kind'), null);
    assert.equal(startOf(''), null);
  });
});

describe('linkByMinute and aheadAt', () => {
  test('a sample belongs to the minute it was taken in: 59,999 ms is minute 0, 60,000 ms is minute 1', () => {
    const link = linkByMinute([at(59999, { kbps: 500 }), at(60000, { kbps: 900 })]);
    assert.deepEqual([...link], [[0, 500], [1, 900]]);
  });

  test('the last sample of a minute gives its figure', () => {
    const link = linkByMinute([at(1000, { kbps: 500 }), at(2000, { kbps: 600 })]);
    assert.equal(link.get(0), 600);
  });

  test('aheadAt is the film in hand at the nearest sample, rounded; at a tie, the earlier one', () => {
    const samples = [at(0, { ahead: 10.4 }), at(10000, { ahead: 20.6 })];
    assert.equal(aheadAt(samples, 4999), 10);
    assert.equal(aheadAt(samples, 5001), 21);
    assert.equal(aheadAt(samples, 5000), 10);
    assert.equal(aheadAt(samples, 999999), 21);
  });
});

describe('section 1: was the run sound', () => {
  test('a gap of 6,500 ms between samples is not long, 6,501 ms is; the longest is reported', () => {
    const gaps = samplingGaps([at(0), at(6500), at(13001), at(13002)]);
    assert.deepEqual(gaps, { samples: 4, longest: 6501, long: 1 });
    assert.deepEqual(samplingGaps([at(0), at(5000), at(11500)]), { samples: 3, longest: 6500, long: 0 });
    assert.deepEqual(samplingGaps([at(0)]), { samples: 1, longest: 0, long: 0 });
  });

  test('a sample is "not playing" after the first 20 s when it is buffering, not ready (under 3) or paused', () => {
    const buffering = at(30000, { buffering: 'Buffering' });
    const notReady = at(40000, { readyState: 2 });
    const paused = at(50000, { paused: true });
    const fine = at(60000);
    const noVideo = at(70000, { readyState: undefined });
    assert.deepEqual(notPlaying([buffering, notReady, paused, fine, noVideo]), [buffering, notReady, paused]);
  });

  test('exactly 20 s is still start-up, 20,001 ms is not', () => {
    assert.deepEqual(notPlaying([at(20000, { paused: true })]), []);
    assert.equal(notPlaying([at(20001, { paused: true })]).length, 1);
  });

  test('a pause with 5 s in hand is not a stall for the wrong reason, with 5.1 s it is', () => {
    assert.equal(withFilmInHand([at(1, { ahead: 5 })]), 0);
    assert.equal(withFilmInHand([at(1, { ahead: 5.1 }), at(2, { ahead: 50 }), at(3, { ahead: 0 })]), 2);
  });

  test('the playhead 0.5 s behind the clock in a step is on time, 0.6 s behind is not', () => {
    // Five samples five seconds apart that kept the clock, except that the last one's playhead is `lastT`.
    const run = (lastT) => [0, 5, 10, 15, 20].map((s, i) => at(s * 1000, { t: i === 4 ? lastT : s }));
    assert.equal(playheadLag(run(19.5)).behind, 0);
    assert.ok(Math.abs(playheadLag(run(19.4)).behind - 0.6) < 1e-9);
  });

  test('only the steps from the fourth sample on count, and the third sample to the last is the span', () => {
    const samples = [
      at(0, { t: 0 }), at(5000, { t: 1 }), at(10000, { t: 2 }), at(15000, { t: 7 }), at(20000, { t: 12 }),
    ];
    // The steps into samples 1 and 2 fell 4 s and 4 s behind; into 3 and 4 they kept the clock.
    assert.deepEqual(playheadLag(samples), { behind: 0, behindWithFilm: 0, moved: 10, wall: 10 });
  });

  test('a lag with over 10 s in hand at both ends of the step is counted separately; 10 s exactly is not', () => {
    const base = [at(0), at(5000), at(10000, { t: 10 })];
    const lagging = (before, after) => [
      ...base, at(15000, { t: 11, ahead: before }), at(20000, { t: 12, ahead: after }),
    ];
    // Each of the two steps (into the fourth sample and into the fifth) is 5 s of clock and 1 s of film: 4 s behind.
    // Only the second has film in hand at both ends, because the third sample has none.
    const withFilm = playheadLag(lagging(10.1, 10.1));
    assert.equal(withFilm.behind, 8);
    assert.equal(withFilm.behindWithFilm, 4);
    assert.equal(playheadLag(lagging(10, 10.1)).behindWithFilm, 0);
    assert.equal(playheadLag(lagging(10.1, 10)).behindWithFilm, 0);
  });

  test('fewer than three samples give nothing', () => {
    assert.deepEqual(playheadLag([at(0), at(5000)]), { behind: 0, behindWithFilm: 0, moved: 0, wall: 0 });
  });

  test('a minute is "well above the trace" above 5% and 60 kbit/s over it: 8,325,000 bytes is level, one more is over', () => {
    const link = new Map([[0, 1000], [1, 1000]]);
    const result = deliveryAgainstTrace([8325000, 8325001, 0], link, 0, 2);
    assert.equal(result.over, 1);
    assert.equal(result.delivered, 16650001);
    assert.equal(result.allowed, 15000000);
  });

  test('a thin minute is under 700 kbit/s, named by its record minute with the trace and what arrived', () => {
    const link = new Map([[0, 699], [1, 700], [2, 0]]);
    // 5,240,250 bytes in a minute is 698.7 kbit/s, which is 699 when rounded; 5,250,000 is 700.
    const result = deliveryAgainstTrace([5240250, 5250000, 0, 0], link, 24, 3);
    assert.deepEqual(result.thin, [{ minute: 24, rate: 699, got: 699 }, { minute: 26, rate: 0, got: 0 }]);
  });

  test('a minute the list of counts has no place for counts as 0 bytes', () => {
    const link = new Map([[0, 1000], [1, 1000]]);
    const result = deliveryAgainstTrace([5000], link, 0, 2);
    assert.equal(result.delivered, 5000);
    assert.equal(result.over, 0);
    assert.equal(deliveryAgainstTrace([], link, 0, 2).delivered, 0);
  });

  test('a minute with no sample has a trace of 0', () => {
    const result = deliveryAgainstTrace([1000000, 0], new Map(), 0, 1);
    assert.equal(result.over, 1);
    assert.deepEqual(result.thin, [{ minute: 0, rate: 0, got: 133 }]);
  });

  test('soundness puts the parts together over a run of two minutes', () => {
    const samples = [
      at(5000, { t: 5, kbps: 1000 }), at(10000, { t: 10 }), at(15000, { t: 15 }), at(70000, { t: 70, kbps: 800 }),
    ];
    // What the stand-in counted: 60,000 bytes in minute 0 and no place for minute 1, which counts as 0.
    const result = soundness({ samples, delivered: [60000, 0], start: 0 });
    assert.deepEqual(result.gaps, { samples: 4, longest: 55000, long: 1 });
    assert.deepEqual(result.notPlaying, []);
    assert.equal(result.withFilm, 0);
    assert.deepEqual(result.lag, { behind: 0, behindWithFilm: 0, moved: 55, wall: 55 });
    assert.deepEqual(result.delivery, { delivered: 60000, allowed: 7500000, over: 0, thin: [] });
  });

  test('delivery is compared over the minutes the run completed: 239,999 ms is three of them, 240,000 ms is four', () => {
    // Every minute is thin (100 kbit/s), so the thin list names each minute compared.
    const upTo = (ms) => [at(5000, { kbps: 100 }), at(ms, { kbps: 100 })];
    const delivered = [1, 2, 3, 4, 999]; // the fifth place is what was sent after the end
    const three = soundness({ samples: upTo(239999), delivered, start: 33 }).delivery;
    assert.deepEqual(three.thin.map((t) => t.minute), [33, 34, 35]);
    assert.equal(three.delivered, 6);
    const four = soundness({ samples: upTo(240000), delivered, start: 33 }).delivery;
    assert.deepEqual(four.thin.map((t) => t.minute), [33, 34, 35, 36]);
    assert.equal(four.delivered, 10);
  });
});

describe('section 2: gaps with nothing fetched', () => {
  const seg = (ms, doneMs, rung = '480p') => ({ kind: 'segment', ms, doneMs, rung });
  const samples = [at(0, { ahead: 10 }), at(61000, { ahead: 200 }), at(125000, { ahead: 30 })];
  const link = new Map([[0, 1000], [1, 2000], [2, 3000]]);

  test('a gap of exactly 30 s is not one, 30,001 ms is', () => {
    assert.deepEqual(idleGaps([seg(0, 1000), seg(31000, 500)], samples, link), []);
    assert.equal(idleGaps([seg(0, 1000), seg(31001, 500)], samples, link).length, 1);
  });

  test('a gap says its length, minutes, the rungs either side, the film in hand then and the link in each minute', () => {
    const gaps = idleGaps([seg(0, 1000, '480p'), seg(61500, 500, '240p')], samples, link);
    assert.deepEqual(gaps, [{
      gap: 60500, first: 0, last: 1, before: '480p', after: '240p', aheadBefore: 10, aheadAfter: 200, rates: [1000, 2000],
    }]);
  });

  test('segments are taken in the order they were asked for, and the longest-running one hides what is under it', () => {
    const requests = [seg(61501, 100, 'c'), seg(0, 100000, 'a'), seg(20000, 100, 'b')];
    // a runs to 100,000 ms, so b and c start inside it; the next gap is after c, which ends at 61,601 ms: nothing.
    assert.deepEqual(idleGaps(requests, samples, link), []);
    const late = idleGaps([...requests, seg(131000, 10, 'd')], samples, link);
    assert.equal(late.length, 1);
    assert.equal(late[0].gap, 31000);
    assert.equal(late[0].after, 'd');
  });

  test('a segment with neither an end nor a cut time is read as ending where it began', () => {
    const gaps = idleGaps([seg(0, undefined), seg(30001, 1)], samples, link);
    assert.equal(gaps[0].gap, 30001);
    // One fetched for 40 s with no cut time recorded, asked for again at 41 s: the gap is all of those 41 s.
    assert.equal(idleGaps([seg(0, undefined), seg(41000, 1)], samples, link)[0].gap, 41000);
  });

  test('a segment the player cut ends when it was cut: one fetched for 40 s and asked again at 41 s is no gap', () => {
    const cut = { kind: 'segment', ms: 0, cutMs: 40000, rung: '480p' };
    assert.deepEqual(idleGaps([cut, seg(41000, 500)], samples, link), []);
  });

  test('the end of a cut segment counts to the millisecond: a gap of 30,000 ms after it is none, 30,001 is one', () => {
    const cut = { kind: 'segment', ms: 10000, cutMs: 40000, rung: '480p' }; // cut at 50,000 ms on the replay clock
    assert.deepEqual(idleGaps([cut, seg(80000, 500)], samples, link), []);
    assert.equal(idleGaps([cut, seg(80001, 500)], samples, link)[0].gap, 30001);
  });

  test('a cut time that is not a time is ignored: the segment is read as ending where it began', () => {
    const finished = (ms) => ({ kind: 'segment', ms, doneMs: 1000, rung: '480p' });
    const cutAt = (cutMs) => ({ kind: 'segment', ms: 20000, aborted: true, doneMs: null, cutMs, rung: '480p' });
    const gapsWith = (cutMs) => idleGaps([finished(0), cutAt(cutMs), finished(51000)], samples, link).map((g) => g.gap);
    // Damaged (-15,000): the second ends at its start, 20,000 ms, and the third starts 31 s later. (Taken at its face
    // it would end at 5,000 ms and the gap would be 46,000; read as its size, 35,000 ms, there would be none.)
    assert.deepEqual(gapsWith(-15000), [31000]);
    // No cut time at all: the same.
    assert.deepEqual(gapsWith(undefined), [31000]);
    // A real cut time: it ends at 35,000 ms and the third starts 16 s later, which is no gap.
    assert.deepEqual(gapsWith(15000), []);
  });

  test('a segment that finished ends at its end, whatever a cut time says', () => {
    const odd = { kind: 'segment', ms: 0, doneMs: 1000, cutMs: 90000, rung: '480p' };
    assert.equal(idleGaps([odd, seg(41000, 500)], samples, link)[0].gap, 40000);
  });

  test('a segment with no time among timed ones is left out: it neither hides a gap nor makes one', () => {
    // Taken at its face it would run from 0 to 100,000 ms and hide the gap after the first segment.
    const untimed = { kind: 'segment', ms: null, doneMs: 100000, rung: 'x' };
    const gaps = idleGaps([seg(0, 1000), untimed, seg(31001, 500)], samples, link);
    assert.equal(gaps.length, 1);
    assert.equal(gaps[0].gap, 30001);
  });

  test('requests that are not segments, or that have no time, are not looked at; none at all is no gap', () => {
    assert.deepEqual(idleGaps([{ kind: 'api', ms: 0 }, { kind: 'segment', ms: null }], samples, link), []);
    assert.deepEqual(idleGaps([], samples, link), []);
  });
});

describe('section 3: the six bad spells', () => {
  // Record minutes 5 to 7 are the first spell. 12 November's stalled ms in them: 1000, 2000, 4000.
  const record = { report: { minutes: [[5, 0, 5, 0, 1000], [6, 0, 5, 0, 2000], [7, 0, 5, 0, 4000]] } };
  // A replay row is [replay minute, kbit/s, rung played, moved, stalled ms, seconds ahead at the minute's end, rung
  // fetched]. Rows for record minutes 4 to 7 of a run that began at record minute `start`.
  const rows = (start) => [
    [4 - start, 0, 4, 0, 0, 90, 4], [5 - start, 0, 5, 0, 500, 60, 5], [6 - start, 0, 5, 0, 700, 20, 6],
    [7 - start, 0, 5, 0, 0, 40, 5],
  ];
  // A report that covers `elapsedMs` of the run.
  const reportOf = (start, elapsedMs = 600000) => ({ elapsedMs, minutes: rows(start) });
  // Samples every 30 s from 1 s in to `minutes` whole minutes (and 1 s) in, 30 s of film in hand in each: that many
  // minutes completed.
  const samplesTo = (minutes) => Array.from({ length: minutes * 2 + 1 }, (_, i) => (
    at(i * 30000 + 1000, { kbps: 100 * (Math.floor(i / 2) + 1), ahead: 30 })
  ));
  const figures = (report, samples, start = 0, rec = record) => spellFigures({ report, samples, record: rec, start });
  const leftOut = (report, samples, start = 0) => spellsLeftOut({ report, samples, start });
  const FIRST = { first: 5, last: 7 };
  // Samples in the order of their time, as the driver takes them.
  const inOrder = (samples) => [...samples].sort((x, y) => x.ms - y.ms);

  test('a spell is described by its mean link, the bank going in, the lowest figure, the stalls now and then', () => {
    const [spell] = figures(reportOf(0), samplesTo(8));
    assert.deepEqual(spell, {
      first: 5, last: 7, meanLink: 700, goingIn: 90, lowest: 30, stalled: 1200, stalledThen: 7000,
      fetched: ['360p', '240p'],
    });
    assert.deepEqual(leftOut(reportOf(0), samplesTo(8)), []);
  });

  test('the lowest point comes from the samples, not from the minute-end figures of the rows', () => {
    const rowsAt40 = [[4, 0, 4, 0, 0, 90, 4], [5, 0, 5, 0, 0, 60, 5], [6, 0, 5, 0, 0, 40, 5], [7, 0, 5, 0, 0, 50, 5]];
    const report = { elapsedMs: 600000, minutes: rowsAt40 };
    const samples = inOrder([...samplesTo(8), at(6 * 60000 + 30000, { ahead: 0.4 })]);
    assert.equal(figures(report, samples)[0].lowest, 0);
    assert.equal(figures(report, samplesTo(8))[0].lowest, 30);
  });

  test('the lowest point can be well above 100 s: it starts from no figure at all', () => {
    const high = samplesTo(8).map((s) => ({ ...s, ahead: 250 }));
    assert.equal(figures(reportOf(0), high)[0].lowest, 250);
    assert.equal(figures(reportOf(0), samplesTo(8).map((s) => ({ ...s, ahead: 2500 })))[0].lowest, 2500);
  });

  test('the lowest point is the least sample, rounded to whole seconds', () => {
    const lowAt = (ahead) => inOrder([...samplesTo(8), at(6 * 60000 + 30000, { ahead })]);
    assert.equal(figures(reportOf(0), lowAt(1.4))[0].lowest, 1);
    assert.equal(figures(reportOf(0), lowAt(1.6))[0].lowest, 2);
  });

  test('a sample counts for a spell from the first millisecond of its first minute to the last of its last', () => {
    const lowAt = (ms) => inOrder([...samplesTo(9), at(ms, { ahead: 1 })]);
    const lowest = (ms) => figures(reportOf(0), lowAt(ms))[0].lowest;
    assert.equal(lowest(5 * 60000 - 1), 30, 'one millisecond before the spell does not count');
    assert.equal(lowest(5 * 60000), 1, 'its first millisecond counts');
    assert.equal(lowest(8 * 60000 - 1), 1, 'the last millisecond of its last minute counts');
    assert.equal(lowest(8 * 60000), 30, 'one millisecond after it does not count');
  });

  test('a sample whose film in hand is not a number is ignored for the lowest point', () => {
    const odd = [null, NaN, '0', undefined, Infinity].map((ahead, i) => at(5 * 60000 + 1000 + i, { ahead }));
    const samples = inOrder([...samplesTo(8), ...odd]);
    assert.equal(figures(reportOf(0), samples)[0].lowest, 30);
  });

  test('a spell whose only samples say nothing of the film in hand is left out, with reason 4', () => {
    const samples = [
      at(1000), at(5 * 60000 + 1000, { ahead: null }), at(7 * 60000, { ahead: NaN }), at(8 * 60000 + 1000),
    ];
    assert.deepEqual(figures(reportOf(0), samples), []);
    assert.deepEqual(leftOut(reportOf(0), samples), [{ ...FIRST, why: 'no sample was taken in it' }]);
  });

  test('a spell needs the minute before it: it is left out when the run began at its first minute, in when one earlier', () => {
    assert.deepEqual(figures(reportOf(5), samplesTo(4), 5), []);
    assert.deepEqual(leftOut(reportOf(5), samplesTo(4), 5), []);
    const [spell] = figures(reportOf(4), samplesTo(5), 4);
    assert.equal(spell.goingIn, 90);
    assert.equal(spell.first, 5);
  });

  test('a record minute with no row counts for 0 stalled seconds on 12 November, not for nothing at all', () => {
    const partial = { report: { minutes: [[5, 0, 5, 0, 1000], [6, 0, 5, 0, 2000]] } };
    assert.equal(figures(reportOf(0), samplesTo(8), 0, partial)[0].stalledThen, 3000);
  });

  test('a minute the samples give no link figure for counts for 0 kbit/s in the mean', () => {
    // Samples in minutes 4, 6 and 7 only: minute 5 has none.
    const samples = [
      at(4 * 60000 + 1000, { kbps: 100, ahead: 30 }), at(6 * 60000 + 1000, { kbps: 700, ahead: 30 }),
      at(7 * 60000 + 1000, { kbps: 800, ahead: 30 }), at(8 * 60000 + 1000, { kbps: 900, ahead: 30 }),
    ];
    assert.equal(figures(reportOf(0), samples)[0].meanLink, 500);
  });

  test('a spell is in the run only when the samples covered all of it: 479,999 ms is short of minutes 5 to 7', () => {
    const upTo = (ms) => [at(1000, { ahead: 30 }), at(5 * 60000 + 1000, { ahead: 30 }), at(ms, { ahead: 30 })];
    assert.deepEqual(figures(reportOf(0), upTo(479999)), []);
    assert.deepEqual(leftOut(reportOf(0), upTo(479999)), []);
    assert.equal(figures(reportOf(0), upTo(480000)).length, 1);
  });

  test('the same edge for a run that began at another record minute: minutes 5 to 7 from 4 need 240,000 ms', () => {
    const upTo = (ms) => [at(1000, { ahead: 30 }), at(60000, { ahead: 30 }), at(ms, { ahead: 30 })];
    assert.deepEqual(figures(reportOf(4), upTo(239999), 4), []);
    assert.equal(figures(reportOf(4), upTo(240000), 4).length, 1);
  });

  test('the report must cover the spell too: 479,999 ms of it leaves minutes 5 to 7 out, 480,000 compares them', () => {
    const short = reportOf(0, 479999);
    assert.deepEqual(figures(short, samplesTo(8)), []);
    assert.deepEqual(leftOut(short, samplesTo(8)), [
      { ...FIRST, why: 'the last health report ends 479 s into the run, before the spell does' },
    ]);
    assert.equal(figures(reportOf(0, 480000), samplesTo(8)).length, 1);
    assert.deepEqual(leftOut(reportOf(0, 480000), samplesTo(8)), []);
  });

  test('the same edge for the report of a run that began at another record minute: 239,999 and 240,000 ms', () => {
    assert.deepEqual(leftOut(reportOf(4, 239999), samplesTo(4), 4), [
      { ...FIRST, why: 'the last health report ends 239 s into the run, before the spell does' },
    ]);
    assert.deepEqual(leftOut(reportOf(4, 240000), samplesTo(4), 4), []);
    assert.equal(figures(reportOf(4, 240000), samplesTo(4), 4).length, 1);
  });

  test('the seconds in the reason are rounded down: 479,999 ms is 479 s', () => {
    const [left] = leftOut(reportOf(0, 479999), samplesTo(8));
    assert.match(left.why, / 479 s /);
  });

  test('a report that does not say how long it covers leaves the spell out, with reason 1', () => {
    const why = 'the last health report does not say how long it covers';
    for (const elapsedMs of [undefined, null, NaN, -1, '480000', Infinity]) {
      const report = { ...reportOf(0), elapsedMs };
      assert.deepEqual(leftOut(report, samplesTo(8)), [{ ...FIRST, why }], String(elapsedMs));
      assert.deepEqual(figures(report, samplesTo(8)), [], String(elapsedMs));
    }
  });

  test('a row missing inside the spell, or for the minute before it, leaves it out naming that record minute', () => {
    const without = (minute) => ({ elapsedMs: 600000, minutes: rows(0).filter((row) => row[0] !== minute) });
    const why = (minute) => `the health report has no row for minute ${minute}`;
    for (const minute of [4, 5, 6, 7]) {
      assert.deepEqual(leftOut(without(minute), samplesTo(8)), [{ ...FIRST, why: why(minute) }], String(minute));
      assert.deepEqual(figures(without(minute), samplesTo(8)), [], String(minute));
    }
  });

  test('a row missing is named by its record minute for a run that began at another one', () => {
    const report = { elapsedMs: 600000, minutes: rows(4).filter((row) => row[0] !== 1) };
    const why = 'the health report has no row for minute 5';
    assert.deepEqual(leftOut(report, samplesTo(4), 4), [{ ...FIRST, why }]);
  });

  test('the first row missing is the one named', () => {
    const report = { elapsedMs: 600000, minutes: rows(0).filter((row) => row[0] !== 4 && row[0] !== 6) };
    assert.equal(leftOut(report, samplesTo(8))[0].why, 'the health report has no row for minute 4');
  });

  test('a row with fewer than seven figures, or any figure not a finite number, is not a row (each place)', () => {
    const why = (minute) => `the health report has no row for minute ${minute}`;
    const bad = [[6, 0, 5, 0, 700, 20], [6, 0, 5, 0, '700', 20, 6], [6, 0, 5, 0, null, 20, 6], [6, 0, 5, 0, NaN, 20, 6],
      [6, 0, 5, 0, 700, Infinity, 6], [6], []];
    for (const row of bad) {
      const minutes = rows(0).map((r) => (r[0] === 6 ? row : r));
      assert.deepEqual(leftOut({ elapsedMs: 600000, minutes }, samplesTo(8)), [{ ...FIRST, why: why(6) }], String(row));
    }
    const before = rows(0).map((r) => (r[0] === 4 ? [4] : r));
    assert.deepEqual(leftOut({ elapsedMs: 600000, minutes: before }, samplesTo(8)), [{ ...FIRST, why: why(4) }]);

    // Every one of the seven places, one bad figure at a time.
    // [index of the one bad figure, its value]; the row is [6, 0, 5, 0, 700, 20, 6] otherwise.
    const cases = [
      [0, '6'], [0, null], [1, '0'], [1, NaN], [2, null], [2, undefined], [3, NaN], [3, '0'], [4, '700'], [4, null],
      [5, Infinity], [5, '20'], [6, '6'], [6, null], [6, NaN],
    ];
    for (const [index, value] of cases) {
      const row = [6, 0, 5, 0, 700, 20, 6];
      row[index] = value;
      const minutes = rows(0).map((r) => (r[0] === 6 ? row : r));
      assert.deepEqual(
        leftOut({ elapsedMs: 600000, minutes }, samplesTo(8)), [{ ...FIRST, why: why(6) }],
        `figure ${index} is ${String(value)}`,
      );
    }
    assert.equal(figures({ elapsedMs: 600000, minutes: rows(0) }, samplesTo(8)).length, 1);
  });

  test('a row that is not a list, and one with more than seven figures, are read for what they are', () => {
    const minutes = [...rows(0).map((r) => (r[0] === 7 ? [...r, 'extra'] : r)), null, 'x', { 0: 1 }];
    assert.equal(figures({ elapsedMs: 600000, minutes }, samplesTo(8)).length, 1);
  });

  test('a rung code that is not a rung adds nothing to the rungs fetched', () => {
    const withRungs = (codes) => rows(0).map((r, i) => (i === 0 ? r : [...r.slice(0, 6), codes[i - 1]]));
    const fetched = (codes) => figures({ elapsedMs: 600000, minutes: withRungs(codes) }, samplesTo(8))[0].fetched;
    assert.deepEqual(fetched([0, 99, 5]), ['360p']);
    assert.deepEqual(fetched([6, 0, 5]), ['240p', '360p']);
    assert.deepEqual(fetched([7, 0, 5]), ['352p', '360p']);
    assert.deepEqual(fetched([5, 5, 5]), ['360p']);
  });

  test('a spell with no sample in its minutes is left out, with reason 4', () => {
    const samples = [at(1000, { ahead: 30 }), at(4 * 60000 + 1000, { ahead: 30 }), at(8 * 60000 + 1000, { ahead: 30 })];
    assert.deepEqual(leftOut(reportOf(0), samples), [{ ...FIRST, why: 'no sample was taken in it' }]);
    assert.deepEqual(figures(reportOf(0), samples), []);
  });

  test('the reasons are checked in order: 1 before 2 and 3, 2 before 3, 3 before 4', () => {
    const noRow = rows(0).filter((row) => row[0] !== 6);
    const noSamples = [at(1000, { ahead: 30 }), at(8 * 60000 + 1000, { ahead: 30 })];
    const why = (report, samples) => leftOut(report, samples)[0].why;
    assert.match(why({ minutes: noRow }, samplesTo(8)), /does not say how long it covers/);
    assert.match(why({ elapsedMs: 100000, minutes: noRow }, samplesTo(8)), /ends 100 s into the run/);
    assert.match(why({ elapsedMs: 600000, minutes: noRow }, noSamples), /no row for minute 6/);
    assert.match(why({ elapsedMs: 600000, minutes: rows(0) }, noSamples), /no sample was taken in it/);
    assert.match(why({ minutes: rows(0) }, noSamples), /does not say how long it covers/);
  });

  test('when the player started more than one viewing every spell in the run is left out, with that reason', () => {
    const report = { elapsedMs: 1500000, minutes: [] };
    const samples = samplesTo(25);
    const why = 'the player started 2 viewings';
    assert.deepEqual(spellsLeftOut({ report, samples, start: 0, viewings: 2 }), [
      { ...FIRST, why }, { first: 12, last: 23, why },
    ]);
    assert.deepEqual(spellFigures({ report: reportOf(0), samples, record, start: 0, viewings: 2 }), []);
    assert.equal(spellsLeftOut({ report, samples, start: 0, viewings: 3 })[0].why, 'the player started 3 viewings');
  });

  test('one viewing compares as before, with it given or not', () => {
    const run = { report: reportOf(0), samples: samplesTo(8), record, start: 0 };
    assert.equal(spellFigures({ ...run, viewings: 1 }).length, 1);
    assert.equal(spellFigures(run).length, 1);
    assert.deepEqual(spellsLeftOut({ report: reportOf(0), samples: samplesTo(8), start: 0, viewings: 1 }), []);
  });

  test('the viewings reason is checked before the other four', () => {
    const noElapsed = { minutes: [] };
    assert.equal(spellsLeftOut({ report: noElapsed, samples: samplesTo(8), start: 0, viewings: 2 })[0].why,
      'the player started 2 viewings');
    assert.match(spellsLeftOut({ report: noElapsed, samples: samplesTo(8), start: 0 })[0].why, /does not say how long/);
  });

  test('a spell the run did not complete is neither compared nor left out', () => {
    assert.deepEqual(figures(reportOf(0), samplesTo(7)), []);
    assert.deepEqual(leftOut(reportOf(0), samplesTo(7)), []);
    assert.equal(figures(reportOf(0), samplesTo(8)).length, 1);
  });
});

describe('section 4: screen, rungs and bytes', () => {
  test('the floor on screen counts five seconds a sample, and the link at 2,000 kbit/s is good, 1,999 is not', () => {
    const screen = screenAgainstLink([
      at(0, { pill: 'Auto - 240p', kbps: 1999 }), at(5000, { pill: 'Auto - 240p', kbps: 2000 }),
      at(10000, { pill: 'Auto - 480p', kbps: 5000 }), at(15000, { pill: null, kbps: 5000 }),
    ]);
    assert.equal(screen.floorShown, 10);
    assert.equal(screen.floorOnGoodLink, 5);
    assert.equal(screen.holdOnGoodLink, 0);
  });

  test('the floor is 352p now and 240p in a record made before it: both count, and nothing else does', () => {
    const screen = screenAgainstLink([
      at(0, { pill: 'Auto - 352p', kbps: 1999 }), at(5000, { pill: 'Auto - 352p', kbps: 2000 }),
      at(10000, { pill: 'Auto - 240p', kbps: 2000 }), at(15000, { pill: 'Auto - 360p', kbps: 5000 }),
      at(20000, { pill: 'Auto - 3520p', kbps: 5000 }),
    ]);
    assert.equal(screen.floorShown, 15);
    assert.equal(screen.floorOnGoodLink, 10);
    assert.equal(screen.holdOnGoodLink, 5);
  });

  test('360p on screen with the link at 2,000 kbit/s or more is the hold on a good link', () => {
    const screen = screenAgainstLink([
      at(0, { pill: 'Auto - 360p', kbps: 2000 }), at(5000, { pill: 'Auto - 360p', kbps: 1999 }),
      at(10000, { pill: 'Auto - 360p', kbps: 4000 }),
    ]);
    assert.equal(screen.holdOnGoodLink, 10);
    assert.equal(screen.floorShown, 0);
  });

  test('the toasts caught are counted by their text, in the order first seen', () => {
    const screen = screenAgainstLink([
      at(0, { toast: 'Slow link' }), at(5000), at(10000, { toast: 'Back' }), at(15000, { toast: 'Slow link' }),
    ]);
    assert.deepEqual(screen.toasts, [['Slow link', 2], ['Back', 1]]);
  });

  test('the step-down messages caught are counted the same way, apart from the toasts', () => {
    const screen = screenAgainstLink([
      at(0, { stepDown: 'to 480p' }), at(5000, { stepDown: 'to 480p', toast: 'Back' }), at(10000, { stepDown: null }),
      at(15000, { stepDown: 'to 360p' }),
    ]);
    assert.deepEqual(screen.stepDowns, [['to 480p', 2], ['to 360p', 1]]);
    assert.deepEqual(screen.toasts, [['Back', 1]]);
  });

  test('samples from before the step-down field count none', () => {
    assert.deepEqual(screenAgainstLink([at(0, { toast: 'Switching to 480p' }), at(5000)]).stepDowns, []);
  });

  test('segments are summed by rung in the order met, and those the player cut short are counted apart', () => {
    const requests = [
      { kind: 'api', sent: 999, rung: '480p' },
      { kind: 'segment', rung: '480p', sent: 600000, aborted: false },
      { kind: 'segment', rung: '240p', sent: 100, aborted: false },
      { kind: 'segment', rung: '480p', sent: 400000, aborted: true },
    ];
    assert.deepEqual(rungsAndBytes(requests), {
      bytes: [['480p', 1000000], ['240p', 100]], count: 3, cut: 1, cutBytes: 400000,
    });
    assert.deepEqual(rungsAndBytes([]), { bytes: [], count: 0, cut: 0, cutBytes: 0 });
  });
});

describe('describe: the lines of an analysis', () => {
  const record = {
    report: {
      stallCount: 155, stallMs: 2011000, longestStallMs: 192000, watchedMs: 6331000, stepsDown: 39, stepsUp: 38,
      timeouts: 3, rungMs: { '480p': 1800000, '360p': 4500000 },
      minutes: [[5, 0, 5, 0, 1000], [6, 0, 5, 0, 2000], [7, 0, 5, 0, 4000]],
    },
  };
  const report = {
    stallCount: 2, stallMs: 5000, longestStallMs: 3500, watchedMs: 470000, stepsDown: 1, stepsUp: 1, timeouts: 0,
    elapsedMs: 480000, rungMs: { '480p': 400000, '240p': 70000 },
    minutes: [[4, 0, 4, 0, 0, 90, 4], [5, 0, 5, 0, 500, 60, 5], [6, 0, 5, 0, 700, 20, 6], [7, 0, 5, 0, 0, 40, 5]],
  };
  const samples = [];
  for (let s = 5; s <= 480; s += 5) {
    samples.push({
      ms: s * 1000, t: s - 1, ahead: 30, kbps: 1500, readyState: 4, paused: false, buffering: null,
      pill: s < 400 ? 'Auto - 480p' : 'Auto - 240p', toast: s === 100 ? 'Slow link' : null,
    });
  }
  const requests = [
    { kind: 'segment', rung: '480p', ms: 0, firstByteMs: 100, doneMs: 1000, sent: 600000, aborted: false },
    { kind: 'segment', rung: '240p', ms: 70000, firstByteMs: 100, doneMs: 1000, sent: 300000, aborted: true },
  ];

  test('every line, in order', () => {
    const delivered = [600000, 300000]; // as the stand-in counted them: 600,000 bytes in minute 0, 300,000 in minute 1
    const lines = describeRun({
      name: 'demo', heading: 'Replay of record minutes 0 to 7', samples, requests, delivered, report, record, start: 0,
    });
    assert.deepEqual(lines, [
      'demo: Replay of record minutes 0 to 7',
      '',
      '== 1. Was the run sound? ==',
      '  samples: 96, longest gap 5000 ms, gaps over 6.5 s: 0 (a long gap is a busy or sleeping machine)',
      '  samples not playing after the first 20 s: 0',
      '  of those, with more than 5 s of film in hand: 0 (anything but 0 is a stall for the wrong reason)',
      '  playhead: 465.0 s of film in 465 s of clock; fell behind by 0.0 s in all, 0.0 s of it with over 10 s in hand',
      '  delivered 1 MB of the 90 MB the trace allowed; minutes delivered well above the trace: 0',
      '  thin minutes (trace under 700 kbit/s), minute:trace/delivered: ',
      '',
      '== 2. Gaps of over 30 s with no segment being fetched ==',
      '    69 s, minutes 0-1: fetched 480p before and 240p after, ahead 30 s -> 30 s, link 1500, 1500',
      '  in all: 69 s',
      '',
      '== 3. The six bad spells ==',
      '  minutes 5-7: mean link 1500 kbit/s, banked going in 90 s, lowest 30 s, stalled 1 s (12 Nov 7 s), '
        + 'fetched 360p, 240p',
      '',
      '== 4. Screen, rungs and bytes ==',
      '  floor rung (352p or 240p) on screen 85 s, 0 s of it with the link at 2 Mbit/s or more; 360p on screen with the link at 2 Mbit/s or more: 0 s',
      '  toasts caught by the five-second samples: 1 x "Slow link"',
      '  step-down messages caught by the five-second samples: none',
      '  replay: 2 stalls, 5 s stalled, longest 3.5 s, 470 s watched, steps down 1, up 1, timeouts 0',
      '          seconds on each rung: 480p 400, 240p 70',
      '  12 Nov: 155 stalls, 2011 s stalled, longest 192.0 s, 6331 s watched, steps down 39, up 38, timeouts 3',
      '          seconds on each rung: 480p 1800, 360p 4500',
      '  fetched: 480p 1 MB, 240p 0 MB; 2 segments, 1 cut short by the player (0.3 MB thrown away)',
      '  encoder restarts: 0 (0 ahead, 0 behind, 0 stopped, 0 lost-stop, 0 rebuilt, 0 other)',
      '  held-film upgrades: not in the report passes, not in the report upgraded in all; by minute 45: not in the report',
      '  480p on screen in minutes 30-59: not in the report',
      '',
      '== 6. The short buffer ==',
      '  playback with the depth lowered (the report): not recorded',
      '  least film hls.js had ahead at a bank release: not recorded',
      '  reductions by hls.js met at a raise: not recorded',
      "  hls.js's depth over time (the curve's steps): not recorded",
    ]);
  });

  test('with upgrade figures, restarts and minutes 30 to 59, the three lines carry them', () => {
    const rows = [[29, 0, 4, 0, 0, 90, 4], [30, 0, 4, 0, 0, 90, 4], [31, 0, 5, 0, 0, 90, 5], [59, 0, 4, 0, 0, 90, 4], [60, 0, 4, 0, 0, 90, 4]];
    const lines = describeRun({
      name: 'demo', heading: 'Replay of record minutes 0 to 7', samples, delivered: [600000, 300000], record: null, start: 0,
      report: { ...report, heldUpgradePasses: 7, heldUpgradedMs: 1500000, minutes: rows },
      requests: [...requests, { kind: 'segment', rung: '480p', restart: 'ahead' }, { kind: 'segment', rung: '480p', restart: 'ahead' },
        { kind: 'segment', rung: '480p', restart: 'stopped' }],
      upgrades: [{ ms: 600000, passes: 1, upgradedMs: 100000 }, { ms: 2700000, passes: 5, upgradedMs: 1200000 },
        { ms: 2700001, passes: 6, upgradedMs: 1400000 }],
    });
    assert.deepEqual(lines.slice(-9, -6), [
      '  encoder restarts: 3 (2 ahead, 0 behind, 1 stopped, 0 lost-stop, 0 rebuilt, 0 other)',
      '  held-film upgrades: 7 passes, 1500 s upgraded in all; by minute 45: 1200 s',
      '  480p on screen in minutes 30-59: 67% of 3 minutes',
    ]);
  });
});

describe('depthOverTime', () => {
  const at = (atMs, hlsDepthS) => ({ atMs, hlsDepthS });

  test('no step with a depth is null, whatever else the steps carry', () => {
    assert.equal(depthOverTime([]), null);
    assert.equal(depthOverTime([{ atMs: 0 }, { atMs: 5000, hlsDepthS: 'x' }, { atMs: 6000, hlsDepthS: null }]), null);
  });

  test('runs of one depth end where the next begins; time below 480 s counts the short runs only', () => {
    const steps = [at(20000, 120), at(0, 480), at(5000, 480), at(10000, 120), at(15000, 120), at(25000, 480), at(30000, 480)];
    assert.deepEqual(depthOverTime(steps), {
      runs: [
        { fromMs: 0, toMs: 10000, depthS: 480 },
        { fromMs: 10000, toMs: 25000, depthS: 120 },
        { fromMs: 25000, toMs: 30000, depthS: 480 },
      ],
      shortMs: 15000, leastS: 120, steps: 7,
    });
  });

  test('a single step is a run of no length, and a depth of 480 is not short', () => {
    assert.deepEqual(depthOverTime([at(7000, 480)]), { runs: [{ fromMs: 7000, toMs: 7000, depthS: 480 }], shortMs: 0, leastS: 480, steps: 1 });
    assert.equal(depthOverTime([at(0, 479), at(1000, 479)]).shortMs, 1000);
  });
});

describe('shortBufferFigures and shortBufferLines', () => {
  test('a report with none of the fields reads as not recorded, never 0', () => {
    const figures = shortBufferFigures({ report: {}, steps: [] });
    assert.deepEqual(figures, { shortMs: null, releaseAheadMinS: null, noRelease: false, reducedByHls: null, depth: null });
    assert.deepEqual(shortBufferLines(figures), [
      '', '== 6. The short buffer ==',
      '  playback with the depth lowered (the report): not recorded',
      '  least film hls.js had ahead at a bank release: not recorded',
      '  reductions by hls.js met at a raise: not recorded',
      "  hls.js's depth over time (the curve's steps): not recorded",
    ]);
  });

  test('zeros the player sent are shown as zeros, and a field that is not a number is not recorded', () => {
    const f = shortBufferFigures({ report: { shortBufferMs: 0, depthReducedByHls: 0, releaseAheadMinS: 'x' } });
    assert.deepEqual([f.shortMs, f.reducedByHls, f.releaseAheadMinS], [0, 0, null]);
    assert.equal(shortBufferLines(f)[2], '  playback with the depth lowered (the report): 0 s');
    assert.equal(shortBufferLines(f)[4], '  reductions by hls.js met at a raise: 0');
  });

  test('time lowered with no release figure says no release came; with a figure it shows it', () => {
    const none = shortBufferFigures({ report: { shortBufferMs: 300000 } });
    assert.equal(none.noRelease, true);
    assert.equal(shortBufferLines(none)[3], '  least film hls.js had ahead at a bank release: none: no bank release came while the option was on');
    const some = shortBufferFigures({ report: { shortBufferMs: 300000, releaseAheadMinS: 95, depthReducedByHls: 3 } });
    assert.equal(some.noRelease, false);
    assert.deepEqual(shortBufferLines(some).slice(2, 5), [
      '  playback with the depth lowered (the report): 300 s',
      '  least film hls.js had ahead at a bank release: 95 s',
      '  reductions by hls.js met at a raise: 3',
    ]);
  });

  test('the depth lists its runs, and says how many more when there are over thirty', () => {
    const steps = Array.from({ length: 40 }, (_, i) => ({ atMs: i * 5000, hlsDepthS: i % 2 === 0 ? 480 : 120 }));
    const lines = shortBufferLines(shortBufferFigures({ report: {}, steps }));
    assert.equal(lines[5], "  hls.js's depth over time (the curve's 40 steps): 95 s below 480 s, least 120 s");
    assert.equal(lines[6], '      0:00 to   0:05: 480 s');
    assert.equal(lines[7], '      0:05 to   0:10: 120 s');
    assert.equal(lines.length, 6 + 30 + 1);
    assert.equal(lines.at(-1), '    and 10 more');
  });
});

describe('restartsByReason', () => {
  test('counts segment requests by their restart reason, and anything else as other', () => {
    const requests = [
      { kind: 'segment', restart: 'ahead' }, { kind: 'segment', restart: 'behind' }, { kind: 'segment', restart: 'behind' },
      { kind: 'segment', restart: 'stopped' }, { kind: 'segment', restart: 'lost-stop' }, { kind: 'segment', restart: 'rebuilt' },
      { kind: 'segment', restart: 'odd' }, { kind: 'segment' }, { kind: 'segment', restart: null },
      { kind: 'api', restart: 'ahead' },
    ];
    assert.deepEqual(restartsByReason(requests), {
      total: 7, byReason: { ahead: 1, behind: 2, stopped: 1, 'lost-stop': 1, rebuilt: 1, other: 1 },
    });
    assert.deepEqual(restartsByReason([]).total, 0);
  });
});

describe('heldUpgradeFigures', () => {
  const row = (minute, rung) => [minute, 0, rung, 0, 0, 0, rung];
  const upgrades = [
    { ms: 2699999, passes: 2, upgradedMs: 900000 }, { ms: 2700000, passes: 3, upgradedMs: 1000000 },
    { ms: 2700001, passes: 4, upgradedMs: 1100000 }, { ms: 100, passes: 1, upgradedMs: 5 },
  ];

  test('the figure by minute 45 is the latest snapshot at or before 2,700,000 ms, whatever the order', () => {
    const f = heldUpgradeFigures({ report: { heldUpgradePasses: 9, heldUpgradedMs: 2000000 }, upgrades });
    assert.deepEqual(f, { passes: 9, upgradedMs: 2000000, upgradedByMinute45: 1000000, share480p: null, minutesRead: 0, lastMinute: null });
  });

  test('no snapshot by minute 45, or none with a figure, is null', () => {
    assert.equal(heldUpgradeFigures({ report: {}, upgrades: [{ ms: 2700001, upgradedMs: 1 }] }).upgradedByMinute45, null);
    assert.equal(heldUpgradeFigures({ report: {}, upgrades: [{ ms: 5, upgradedMs: 'x' }] }).upgradedByMinute45, null);
    assert.equal(heldUpgradeFigures({ report: {} }).upgradedByMinute45, null);
  });

  test('the share counts the rows of minutes 30 to 59 inclusive that played 480p (code 4)', () => {
    const minutes = [row(29, 4), row(30, 4), row(31, 5), row(45, 4), row(59, 5), row(60, 4)];
    const f = heldUpgradeFigures({ report: { minutes } });
    assert.equal(f.share480p, 0.5);
    assert.equal(f.minutesRead, 4);
    assert.equal(f.lastMinute, 60);
    assert.equal(f.passes, null);
    assert.equal(f.upgradedMs, null);
  });
});

describe('describe: section 3 with a spell that is compared and one that is left out', () => {
  const record = {
    report: {
      stallCount: 1, stallMs: 1000, longestStallMs: 1000, watchedMs: 1000, stepsDown: 0, stepsUp: 0, timeouts: 0,
      rungMs: {}, minutes: [[5, 0, 5, 0, 1000], [6, 0, 5, 0, 2000], [7, 0, 5, 0, 4000]],
    },
  };
  // Samples every 5 s to 25 minutes, 30 s of film in hand and a link of 1,500 kbit/s; the report covers them all but
  // has rows only for record minutes 4 to 7, so the spell at minutes 12 to 23 has none for minute 11.
  const samples = Array.from({ length: 300 }, (_, i) => ({
    ms: (i + 1) * 5000, t: i, ahead: 30, kbps: 1500, readyState: 4, paused: false, buffering: null,
  }));
  const report = {
    stallCount: 0, stallMs: 0, longestStallMs: 0, watchedMs: 0, stepsDown: 0, stepsUp: 0, timeouts: 0, rungMs: {},
    elapsedMs: 1500000,
    minutes: [[4, 0, 4, 0, 0, 90, 4], [5, 0, 5, 0, 500, 60, 5], [6, 0, 5, 0, 700, 20, 6], [7, 0, 5, 0, 0, 40, 5]],
  };

  test('the lines follow the order of the spells even when an earlier one is left out and a later one compared', () => {
    const later = { ...report, minutes: Array.from({ length: 13 }, (_, i) => [11 + i, 0, 5, 0, 0, 60, 5]) };
    const lines = describeRun({
      name: 'order', heading: 'h', samples, requests: [], delivered: [], report: later, record, start: 0,
    });
    const at3 = lines.indexOf('== 3. The six bad spells ==');
    assert.deepEqual(lines.slice(at3 + 1, at3 + 3), [
      '  minutes 5-7: not compared: the health report has no row for minute 4',
      '  minutes 12-23: mean link 1500 kbit/s, banked going in 60 s, lowest 30 s, stalled 0 s (12 Nov 0 s), '
        + 'fetched 360p',
    ]);
  });

  test('with more than one viewing section 1 says so and every spell is left out; with one it does not', () => {
    const run = { name: 'v', heading: 'h', samples, requests: [], delivered: [], report, record, start: 0 };
    const two = describeRun({ ...run, viewings: 2 });
    const at1 = two.indexOf('== 1. Was the run sound? ==');
    assert.equal(
      two[at1 + 1],
      '  the player started 2 viewings: the report is the last one\'s alone, so no spell is compared '
        + 'and the totals of the replay in section 4 are that viewing\'s only',
    );
    const at3 = two.indexOf('== 3. The six bad spells ==');
    assert.deepEqual(two.slice(at3 + 1, at3 + 3), [
      '  minutes 5-7: not compared: the player started 2 viewings',
      '  minutes 12-23: not compared: the player started 2 viewings',
    ]);
    for (const lines of [describeRun({ ...run, viewings: 1 }), describeRun(run)]) {
      assert.equal(lines.some((line) => line.includes('viewings: the report')), false);
      assert.equal(lines[lines.indexOf('== 1. Was the run sound? ==') + 1].startsWith('  samples:'), true);
    }
  });

  test('each spell in the run has one line, in the order of the spells, the left-out one as specified', () => {
    const lines = describeRun({
      name: 'two', heading: 'h', samples, requests: [], delivered: [], report, record, start: 0,
    });
    const at3 = lines.indexOf('== 3. The six bad spells ==');
    assert.deepEqual(lines.slice(at3, at3 + 3), [
      '== 3. The six bad spells ==',
      '  minutes 5-7: mean link 1500 kbit/s, banked going in 90 s, lowest 30 s, stalled 1 s (12 Nov 7 s), '
        + 'fetched 360p, 240p',
      '  minutes 12-23: not compared: the health report has no row for minute 11',
    ]);
    assert.equal(lines[at3 + 3], '', 'no spell beyond the two that are in the run');
  });
});

describe('analyseRun', () => {
  test('refuses a name that is not a run name before looking at any file, with a usage message', () => {
    const usage = 'usage: node scripts/replay/analyse.mjs <run name> (letters, digits, dot, dash and underscore)';
    for (const bad of [undefined, '', '..', '../x', 'a/b', 'a b']) {
      assert.throws(() => analyseRun(bad), { message: usage }, String(bad));
    }
  });

  test('called as the program calls it, with no root, a run that has no folder is refused as a missing file', () => {
    // A name that cannot exist: this reads no run that is there.
    const name = `no-such-run-${process.pid}`;
    assert.throws(() => analyseRun(name), { message: 'requests.json is not in this run\'s folder' });
  });

  test('the default folder of runs is scripts/replay/out in this checkout, a folder git ignores', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    assert.equal(RUNS_DIR, join(here, '..', '..', 'replay', 'out'));
  });

  test('a run\'s folder is under the runs folder unless another root is given: the one place the driver also uses', () => {
    assert.equal(runDir('smoke'), join(RUNS_DIR, 'smoke'));
    assert.equal(runDir('smoke', '/some/root'), join('/some/root', 'smoke'));
  });
});

describe('analyseRun on a run\'s files', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'replay-'));
  after(() => rmSync(tmp, { recursive: true, force: true }));

  // A thin link (300 kbit/s), so that the thin-minutes line names the record minute the run began at.
  const samples = [5, 10, 15, 20, 60].map((s) => at(s * 1000, { t: s, ahead: 30, kbps: 300 }));
  const requests = [{ kind: 'segment', rung: '480p', ms: 0, firstByteMs: 10, doneMs: 500, sent: 1000, aborted: false }];
  const report = {
    stallCount: 0, stallMs: 0, longestStallMs: 0, watchedMs: 20000, stepsDown: 0, stepsUp: 0, timeouts: 0,
    rungMs: { '480p': 20000 }, minutes: [],
  };
  const HEADING = 'Replay of record minutes 24 to 24 (18:20:53 to 18:21:53), sampled trace';
  const NO_SUMMARY = 'WARNING: no summary line in this run: it is read as starting at record minute 0';
  let counter = 0;

  // Writes a run's files under the temporary root, a text for each file given (a missing one is not written), and
  // returns its name.
  function writeRun(files) {
    counter += 1;
    const name = `run-${counter}`;
    mkdirSync(join(tmp, name));
    for (const [file, text] of Object.entries(files)) {
      if (text !== undefined) writeFileSync(join(tmp, name, file), text);
    }
    return name;
  }

  const good = {
    'requests.json': JSON.stringify(requests),
    'delivered.json': JSON.stringify([1000]),
    'samples.json': JSON.stringify(samples),
    'health.json': JSON.stringify({ viewings: 1, final: { report } }),
    'summary.txt': `${HEADING}\nrest\n`,
  };
  const expected = (name, heading, start) => describeRun({
    name, heading, samples, requests, delivered: [1000], report, record: loadRecord(), start,
  });

  const THIN = '  thin minutes (trace under 700 kbit/s), minute:trace/delivered: ';

  test('reads the run, and its start minute from its summary: the thin minute is named by its record minute', () => {
    const name = writeRun(good);
    const lines = analyseRun(name, tmp);
    assert.deepEqual(lines, expected(name, HEADING, 24));
    assert.ok(lines.includes(`${THIN}24:300/0`), 'minute 24 is named');
  });

  test('reads the upgrade snapshots the driver kept in health.json, and leaves a malformed list out', () => {
    const upgrades = [{ ms: 600000, passes: 2, upgradedMs: 321000 }];
    const name = writeRun({ ...good, 'health.json': JSON.stringify({ viewings: 1, final: { report }, upgrades }) });
    assert.deepEqual(analyseRun(name, tmp), describeRun({
      name, heading: HEADING, samples, requests, delivered: [1000], report, record: loadRecord(), start: 24, upgrades,
    }));
    assert.ok(analyseRun(name, tmp).includes('  held-film upgrades: not in the report passes, not in the report upgraded in all; by minute 45: 321 s'));
    const bad = writeRun({ ...good, 'health.json': JSON.stringify({ viewings: 1, final: { report }, upgrades: 'x' }) });
    assert.deepEqual(analyseRun(bad, tmp), expected(bad, HEADING, 24));
  });

  // The step reader is the frontend's own (curveStep.js): since the short buffer's engine (S2) it keeps `hlsDepthS`.
  test('reads the depth from the run\'s curve steps and the record\'s figures from its report, and draws the chart with the depth panel', () => {
    const step = (atMs, hlsDepthS) => ({ atMs, filmAheadS: 100, requiredS: 30, ceiling: 4, rung: 4, bankState: 'on', growth: 1, stretches: [], hlsDepthS });
    const curve = [step(0, 480), step(5000, 120), step(10000, 120), step(15000, 480)].map((x) => JSON.stringify(x)).join('\n');
    const withReport = { ...report, shortBufferMs: 10000, releaseAheadMinS: 470, depthReducedByHls: 1 };
    const name = writeRun({ ...good, 'curve.jsonl': curve, 'health.json': JSON.stringify({ viewings: 1, final: { report: withReport } }) });
    const lines = analyseRun(name, tmp);
    const at6 = lines.indexOf('== 6. The short buffer ==');
    assert.deepEqual(lines.slice(at6 + 1, at6 + 8), [
      '  playback with the depth lowered (the report): 10 s',
      '  least film hls.js had ahead at a bank release: 470 s',
      '  reductions by hls.js met at a raise: 1',
      "  hls.js's depth over time (the curve's 4 steps): 10 s below 480 s, least 120 s",
      '      0:00 to   0:05: 480 s',
      '      0:05 to   0:15: 120 s',
      '      0:15 to   0:15: 480 s',
    ]);
    assert.ok(readFileSync(join(tmp, name, 'chart.html'), 'utf8').includes('depth s</text>'));
  });

  test('a run that followed another record has no 12 November spells or totals, and says so', () => {
    const heading = 'Replay of record minutes 24 to 24 (+00:24:00 to +00:25:00), sampled trace, record from outside the checkout, media padding';
    const name = writeRun({ ...good, 'summary.txt': `${heading}\nrest\n` });
    const lines = analyseRun(name, tmp);
    assert.deepEqual(lines, describeRun({ name, heading, samples, requests, delivered: [1000], report, record: null, start: 24 }));
    assert.ok(lines.includes('  not compared: the six spells are the 12 November record\'s, and this run follows another record'));
    assert.equal(lines.some((line) => line.includes('12 Nov:') || line.startsWith('  minutes ')), false);
  });

  test('a run in which the player started more than one viewing says so in section 1', () => {
    const name = writeRun({ ...good, 'health.json': JSON.stringify({ viewings: 2, final: { report } }) });
    const lines = analyseRun(name, tmp);
    assert.ok(lines.some((line) => line.startsWith('  the player started 2 viewings: the report is the last one')));
  });

  test('a health.json that does not say how many viewings is refused', () => {
    const message = 'health.json does not say how many viewings the player started';
    for (const viewings of [undefined, 0, 1.5, -1, '1', null, true]) {
      const health = JSON.stringify({ viewings, final: { report } });
      assert.throws(() => analyseRun(writeRun({ ...good, 'health.json': health }), tmp), { message }, String(viewings));
    }
    const name = writeRun({ ...good, 'health.json': JSON.stringify({ viewings: 3, final: { report } }) });
    assert.doesNotThrow(() => analyseRun(name, tmp));
  });

  test('a run with no summary file is read from record minute 0, and says so in a first line of its own', () => {
    const name = writeRun({ ...good, 'summary.txt': undefined });
    const lines = analyseRun(name, tmp);
    assert.deepEqual(lines, [NO_SUMMARY, ...expected(name, '(no summary line)', 0)]);
    assert.ok(lines.includes(`${THIN}0:300/0`), 'minute 0 is named');
  });

  test('a run whose summary has no Replay line says so too', () => {
    const name = writeRun({ ...good, 'summary.txt': 'WARNING: stopped early\n' });
    const lines = analyseRun(name, tmp);
    assert.equal(lines[0], NO_SUMMARY);
    assert.equal(lines[1], `${name}: (no summary line)`);
    assert.ok(lines.includes(`${THIN}0:300/0`));
  });

  test('a run with a summary does not get the warning', () => {
    assert.notEqual(analyseRun(writeRun(good), tmp)[0], NO_SUMMARY);
  });

  test('a run with no health report, or a health file that says null, has nothing to analyse', () => {
    const message = 'no health report in this run: nothing to analyse';
    assert.throws(() => analyseRun(writeRun({ ...good, 'health.json': '{"final":null}' }), tmp), { message });
    assert.throws(() => analyseRun(writeRun({ ...good, 'health.json': '{}' }), tmp), { message });
    assert.throws(() => analyseRun(writeRun({ ...good, 'health.json': 'null' }), tmp), { message });
  });

  test('a run with no samples has nothing to analyse', () => {
    const message = 'no samples in this run: nothing to analyse';
    assert.throws(() => analyseRun(writeRun({ ...good, 'samples.json': '[]' }), tmp), { message });
  });

  test('a report that is not a plain object is refused: a list, a number, text', () => {
    const message = 'no health report in this run: nothing to analyse';
    for (const report of ['[]', '5', '"text"', '[{"minutes":[]}]']) {
      const health = `{"final":{"report":${report}}}`;
      assert.throws(() => analyseRun(writeRun({ ...good, 'health.json': health }), tmp), { message }, report);
    }
  });

  test('a report with no minute rows is read as having none', () => {
    const bare = { ...report };
    delete bare.minutes;
    const name = writeRun({ ...good, 'health.json': JSON.stringify({ viewings: 1, final: { report: bare } }) });
    assert.deepEqual(analyseRun(name, tmp), expected(name, HEADING, 24));
  });

  test('minute rows that are not lists are left out, and a sample with no time is refused', () => {
    const odd = { ...report, minutes: [null, 5, 'x', { 0: 1 }] };
    const name = writeRun({ ...good, 'health.json': JSON.stringify({ viewings: 1, final: { report: odd } }) });
    assert.deepEqual(analyseRun(name, tmp), expected(name, HEADING, 24));
    const message = 'samples.json holds a sample with no time, or one out of range';
    for (const bad of ['[{"kbps":1}]', '[{"ms":"5"}]', '[{"ms":null}]', '[{"ms":-1}]', '[{"ms":1000000001}]']) {
      assert.throws(() => analyseRun(writeRun({ ...good, 'samples.json': bad }), tmp), { message }, bad);
    }
  });

  test('a sample at 0 ms and one at 1,000,000,000 ms are the edges of what is accepted', () => {
    for (const ms of [0, 1000000000]) {
      const sample = JSON.stringify([{ ms, t: 0, ahead: 0, kbps: 300 }]);
      const name = writeRun({ ...good, 'samples.json': sample });
      assert.doesNotThrow(() => analyseRun(name, tmp), String(ms));
    }
  });

  test('samples.json or requests.json that is not a list of objects is refused by name', () => {
    const samplesMessage = 'samples.json is not a list of objects';
    for (const bad of ['{}', '[null]', '[1, 2]', '["x"]', '[[1]]', 'null']) {
      const name = writeRun({ ...good, 'samples.json': bad });
      assert.throws(() => analyseRun(name, tmp), { message: samplesMessage }, bad);
    }
    const requestsMessage = 'requests.json is not a list of objects';
    for (const bad of ['{}', '[null]', '[1, 2]', '["x"]', '[[1]]']) {
      const name = writeRun({ ...good, 'requests.json': bad });
      assert.throws(() => analyseRun(name, tmp), { message: requestsMessage }, bad);
    }
  });

  test('the delivery line is made from delivered.json: what it holds is what is delivered', () => {
    const name = writeRun({ ...good, 'delivered.json': '[999999999999]' });
    const lines = analyseRun(name, tmp);
    assert.ok(lines.includes('  delivered 1000000 MB of the 2 MB the trace allowed; minutes delivered well above the trace: 1'));
  });

  test('a run with no delivered.json is refused as a missing file', () => {
    const name = writeRun({ ...good, 'delivered.json': undefined });
    assert.throws(() => analyseRun(name, tmp), { message: 'delivered.json is not in this run\'s folder' });
  });

  test('a delivered.json that is not a list of byte counts of 0 or more is refused', () => {
    const message = 'delivered.json is not a list of byte counts';
    for (const bad of ['{}', 'null', '5', '[-1]', '["5"]', '[null]', '[1, "x"]', '[[1]]']) {
      const name = writeRun({ ...good, 'delivered.json': bad });
      assert.throws(() => analyseRun(name, tmp), { message }, bad);
    }
    const name = writeRun({ ...good, 'delivered.json': '[0, 5]' });
    assert.doesNotThrow(() => analyseRun(name, tmp));
  });

  test('a file that is not there, one that is not JSON and one that cannot be read are told apart', () => {
    assert.throws(() => analyseRun(writeRun({ ...good, 'requests.json': undefined }), tmp), {
      message: 'requests.json is not in this run\'s folder',
    });
    assert.throws(() => analyseRun(writeRun({ ...good, 'samples.json': '{ nope' }), tmp), {
      message: 'samples.json is not JSON',
    });
    const name = writeRun({ ...good, 'health.json': undefined });
    mkdirSync(join(tmp, name, 'health.json'));
    assert.throws(() => analyseRun(name, tmp), { message: 'health.json cannot be read' });
  });

  test('a run that has no folder is a missing file', () => {
    assert.throws(() => analyseRun('no-such-run', tmp), { message: 'requests.json is not in this run\'s folder' });
  });

  test('a run with a curve.jsonl gets a chart.html and its path as the last line; one without gets neither', () => {
    const step = {
      atMs: 5000, filmAheadS: 20, requiredS: 15, ceiling: 3, rung: 3, bankState: 'on', growth: 1.2, stretches: [],
    };
    const withCurve = writeRun({ ...good, 'curve.jsonl': `${JSON.stringify(step)}\n` });
    const lines = analyseRun(withCurve, tmp);
    assert.equal(lines[lines.length - 1], `chart: ${join(tmp, withCurve, 'chart.html')}`);
    assert.ok(existsSync(join(tmp, withCurve, 'chart.html')));
    const without = writeRun(good);
    assert.equal(analyseRun(without, tmp).some((l) => l.startsWith('chart:')), false);
    assert.equal(existsSync(join(tmp, without, 'chart.html')), false);
  });

  test('a chart.html left by an earlier run of the same name is removed when there is no curve', () => {
    const name = writeRun({ ...good, 'chart.html': 'old' });
    analyseRun(name, tmp);
    assert.equal(existsSync(join(tmp, name, 'chart.html')), false);
  });
});

// ---- the gear's safety net and low-h spells ----------------------------------------------------------------------

// A made-up gear run: a step every 5 s from 5 s to 600 s, with 200 s in hand, the safety net off, the keep 60 s, the lowest
// rung's path under 45 s at 240 s, a slack of 8 s and the pair of levels 1 and 2 at a share of 0.4. `shape(second)` changes a step.
const gearRun = (shape = () => ({}), seconds = 600) => {
  const steps = [];
  for (let s = 5; s <= seconds; s += 5) {
    steps.push({
      atMs: s * 1000, filmAheadS: 200, requiredS: 0, ceiling: null, rung: 2, bankState: 'off', growth: null, stretches: [],
      keepS: 60, under45AtS: 240, slackS: 8, lower: 1, upper: 2, share: 0.4, safety: false, safetyDrops: 0, forcedSafety: 0, ...shape(s),
    });
  }
  return steps;
};
// One entry at 300 s (h 40 from 300 to 310, a spell too) and one low-h spell from 400 to 420 s (h 70, the net not entered).
const entryAndSpell = (s) => {
  if (s >= 300 && s <= 310) return { filmAheadS: 40, safety: true, keepS: 61, safetyDrops: 1, forcedSafety: 1 };
  if (s >= 400 && s <= 420) return { filmAheadS: 70 };
  if (s === 295) return { under45AtS: 12, slackS: 8, keepS: 62, lower: 0, upper: null, share: null };
  if (s === 395) return { keepS: 63, under45AtS: null, slackS: null };
  return {};
};

// The film left at a step when the film is over `endMs` on the steps' clock and nothing paused.
const leftIn = (endMs) => (atMs) => (endMs - atMs) / 1000;

describe('safetyListing', () => {
  test('lists one safety-net entry, the low-h spell it fell in, and a second spell, each with the last step before it: keep, under 45 s at, slack and rung or pair', () => {
    const listing = safetyListing({ steps: gearRun(entryAndSpell) });

    assert.deepEqual(listing, [
      {
        kind: 'entry', atMs: 300000, count: 1, forcedCount: 1, forced: true, keepS: 62, under45AtS: 12, slackS: 8, lower: 0, upper: null, share: null,
      },
      {
        kind: 'spell', atMs: 300000, toMs: 310000, minAheadS: 40, keepS: 62, under45AtS: 12, slackS: 8, lower: 0, upper: null, share: null,
      },
      {
        kind: 'spell', atMs: 400000, toMs: 420000, minAheadS: 70, keepS: 63, under45AtS: null, slackS: null,
        lower: 1, upper: 2, share: 0.4,
      },
    ]);
  });

  test('an entry is forced when the driver\'s forcedSafety rose since the step before it, whatever under45AtS says', () => {
    const entryAt = (before, after) => safetyListing({
      steps: gearRun((s) => (s === 295 ? before : s >= 300 && s <= 305 ? { filmAheadS: 40, safety: true, safetyDrops: 1, ...after } : {})),
    })[0];

    assert.equal(entryAt({ under45AtS: null }, { forcedSafety: 1 }).forced, true); // the time rule would say avoidable
    assert.equal(entryAt({ under45AtS: 13, slackS: 8 }, { forcedSafety: 0 }).forced, false); // and here forced
    assert.equal(entryAt({ forcedSafety: 3 }, { forcedSafety: 3 }).forced, false);
    assert.equal(entryAt({ forcedSafety: 3 }, { forcedSafety: 4 }).forced, true);
  });

  test('a run that is never low has nothing listed, and one on the old rules (no safety field) has nothing', () => {
    assert.deepEqual(safetyListing({ steps: gearRun() }), []);
    const old = gearRun((s) => (s >= 300 && s <= 310 ? { filmAheadS: 40 } : {})).map(({ safety: _s, ...step }) => step);
    assert.deepEqual(safetyListing({ steps: old }), []);
  });

  test('a spell in the film\'s last 45 s is not listed, and one at 46 s from the end is', () => {
    const lowFrom = (from) => (s) => (s >= from ? { filmAheadS: 30 } : {});
    // The film ends at 600 s: 555 s is 45 s from the end.
    assert.deepEqual(safetyListing({ steps: gearRun(lowFrom(555)), leftAt: leftIn(600000) }), []);
    const listed = safetyListing({ steps: gearRun(lowFrom(550)), leftAt: leftIn(600000) });
    assert.equal(listed.length, 1);
    assert.equal(listed[0].atMs, 550000);
    assert.equal(listed[0].toMs, 550000); // 555 s and after are left out
  });

  test('h is low under 90 s, or under the film left when that is less: 80 s in hand with 70 s left is not low, 60 s is', () => {
    const at200 = (h) => gearRun((s) => (s === 200 ? { filmAheadS: h } : {}), 200);

    assert.equal(safetyListing({ steps: at200(80), leftAt: leftIn(270000) }).length, 0); // 70 s left
    assert.equal(safetyListing({ steps: at200(60), leftAt: leftIn(270000) }).length, 1);
    assert.equal(safetyListing({ steps: at200(80), leftAt: () => null }).length, 1); // the end unknown: under 90 s
    assert.equal(safetyListing({ steps: at200(90), leftAt: () => null }).length, 0);
  });

  test('a spell in the minute after a seek is not listed, nor one in the minute after the start; the minute is 60 s', () => {
    const low = (from, to) => (s) => (s >= from && s <= to ? { filmAheadS: 30 } : {});
    // A seek at 300 s: 300 to 359 s is left out, 360 s is not.
    assert.deepEqual(safetyListing({ steps: gearRun(low(300, 359)), seeks: [300000] }), []);
    assert.equal(safetyListing({ steps: gearRun(low(300, 360)), seeks: [300000] })[0].atMs, 360000);
    // The start: 5 to 55 s is left out, 60 s is not.
    assert.deepEqual(safetyListing({ steps: gearRun(low(5, 55)) }), []);
    assert.equal(safetyListing({ steps: gearRun(low(5, 60)) })[0].atMs, 60000);
  });

  test('a spell with no step before it has no figures, not zeros', () => {
    const [spell] = safetyListing({ steps: [{ ...gearRun()[0], atMs: 70000, filmAheadS: 10 }] });

    assert.deepEqual(
      [spell.keepS, spell.under45AtS, spell.slackS, spell.lower, spell.upper, spell.share],
      [null, null, null, null, null, null],
    );
  });
});

describe('filmEvents', () => {
  const sample = (ms, t, more = {}) => ({ ms, t, paused: false, ...more });

  test('puts a seek and the film\'s end on the steps\' clock, shifted by the median of atMs less rigMs', () => {
    const steps = [{ atMs: 10000, rigMs: 4000 }, { atMs: 15000, rigMs: 9000 }, { atMs: 20000, rigMs: 14000 }];
    const samples = [sample(5000, 100), sample(10000, 105), sample(15000, 300), sample(20000, 305, { ended: true })];

    const events = filmEvents({ steps, samples });
    assert.deepEqual(events.seeks, [21000]);
    assert.equal(events.leftAt(26000), 0); // the playhead at the `ended` sample is the duration
    assert.equal(events.leftAt(10000), 205); // the nearest sample (11,000 on the steps' clock) has the playhead at 100 s
  });

  test('a playhead 10 s from what the clock allows is not a seek, 10.1 s is; so is one made while paused', () => {
    const steps = [{ atMs: 10000, rigMs: 0 }];
    const jump = (by, more) => filmEvents({ steps, samples: [sample(0, 0, more), sample(5000, 5 + by)] }).seeks.length;

    assert.equal(jump(10), 0);
    assert.equal(jump(10.1), 1);
    assert.equal(jump(-10.1), 1);
    assert.equal(jump(100, { paused: true }), 1); // a jump made while paused is a seek
  });

  test('a stall across a long sampling gap (the playhead stood still) is not a seek, and the spell after it is listed', () => {
    const steps = [{ atMs: 10000, rigMs: 0 }];
    const samples = [sample(0, 100), sample(5000, 105), sample(17000, 105), sample(22000, 110)]; // 12 s gap, frozen
    const { seeks } = filmEvents({ steps, samples });
    assert.deepEqual(seeks, []);

    const low = (s) => (s >= 100 && s <= 110 ? { filmAheadS: 30 } : {});
    assert.equal(safetyListing({ steps: gearRun(low), seeks })[0].atMs, 100000);
  });

  test('a 30 s pause (the playhead frozen) and the resume are not a seek', () => {
    const steps = [{ atMs: 10000, rigMs: 0 }];
    const samples = [sample(0, 100), sample(30000, 100, { paused: true }), sample(35000, 105)];

    assert.deepEqual(filmEvents({ steps, samples }).seeks, []);
  });

  test('a step back of 0.5 s is not a seek and one of 0.6 s is', () => {
    const steps = [{ atMs: 10000, rigMs: 0 }];
    const back = (to) => filmEvents({ steps, samples: [sample(0, 100), sample(1000, to)] }).seeks.length;

    assert.equal(back(99.5), 0);
    assert.equal(back(99.4), 1);
  });

  describe('leftAt', () => {
    const steps = [{ atMs: 0, rigMs: 0 }];
    const left = (samples, atMs) => filmEvents({ steps, samples }).leftAt(atMs);

    test('reads the playhead at the nearest sample, not the last one before', () => {
      const samples = [sample(0, 100, { duration: 600 }), sample(10000, 110, { duration: 600 })];

      assert.equal(left(samples, 7000), 490); // nearer the later sample
      assert.equal(left(samples, 3000), 500);
    });

    test('uses the last duration the samples gave', () => {
      const samples = [sample(0, 0, { duration: 500 }), sample(5000, 5, { duration: 600 })];

      assert.equal(left(samples, 0), 600);
    });

    test('skips an ended sample with no playhead, and a duration of 0', () => {
      const ended = [sample(0, 0), sample(5000, null, { ended: true }), sample(10000, 3, { ended: true })];
      assert.equal(left(ended, 0), 3);
      const zero = [sample(0, 0, { duration: 0 }), sample(5000, 50, { ended: true, duration: 0 })];
      assert.equal(left(zero, 0), 50);
    });
  });

  test('knows nothing with no stamped step or no samples', () => {
    const knows = ({ steps, samples }) => {
      const { seeks, leftAt } = filmEvents({ steps, samples });
      return [seeks, leftAt(1000)];
    };
    assert.deepEqual(knows({ steps: [{ atMs: 1000 }], samples: [sample(0, 0), sample(5000, 500)] }), [[], null]);
    assert.deepEqual(knows({ steps: [{ atMs: 1000, rigMs: 0 }], samples: null }), [[], null]);
    assert.deepEqual(knows({ steps: [{ atMs: 1000, rigMs: 0 }], samples: [] }), [[], null]);
    assert.deepEqual(knows({ steps: [{ atMs: 1000, rigMs: 0 }], samples: [sample(0, 0)] }), [[], null]); // no duration, no end
  });
});

describe('safetyLines', () => {
  test('is nothing for a run with no gear steps, and says so for a gear run with nothing listed', () => {
    const old = gearRun().map(({ safety: _s, ...step }) => step);
    assert.deepEqual(safetyLines([], old), []);
    assert.deepEqual(safetyLines([], gearRun()), ['safety net: no entries and no low-h spells']);
  });

  test('tells each entry and spell in one line with the last step\'s figures and the rung or pair', () => {
    const steps = gearRun(entryAndSpell);

    assert.deepEqual(safetyLines(safetyListing({ steps }), steps), [
      'safety net entries and low-h spells (the last step before each: keep, under 45 s at, slack, rung):',
      '  entry at 5:00 (forced): keep 62 s, under 45 at 12 s, slack 8 s, level 0',
      '  low-h spell 5:00 to 5:10, h down to 40 s: keep 62 s, under 45 at 12 s, slack 8 s, level 0',
      '  low-h spell 6:40 to 7:00, h down to 70 s: keep 63 s, under 45 at -, slack -, levels 1 and 2, share 0.4',
    ]);
  });

  test('names an entry with no plan before it', () => {
    const steps = gearRun((s) => (s === 295 ? { lower: null, upper: null, share: null } : s === 300 ? { filmAheadS: 40, safety: true, safetyDrops: 1 } : {}));

    assert.match(safetyLines(safetyListing({ steps }), steps)[1], /^ {2}entry at 5:00 \(avoidable\).*no plan$/);
  });
});

describe('analyseRun and the safety net', () => {
  let tmp;
  before(() => {
    tmp = mkdtempSync(join(tmpdir(), 'analyse-safety-'));
  });
  after(() => rmSync(tmp, { recursive: true, force: true }));

  test('a run whose curve has the gear\'s steps lists its entry and spell before the chart line', () => {
    const dir = join(tmp, 'gear-run');
    mkdirSync(dir);
    const files = {
      'requests.json': '[]',
      'samples.json': JSON.stringify([{ ms: 1000, t: 0, ahead: 0, kbps: 1000, readyState: 4, paused: false, buffering: null }]),
      'delivered.json': '[0]',
      'health.json': JSON.stringify({ viewings: 1, final: { report: { minutes: [] } } }),
      'curve.jsonl': gearRun(entryAndSpell).map((s) => JSON.stringify(s)).join('\n') + '\n',
    };
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);

    const lines = analyseRun('gear-run', tmp);

    assert.ok(lines.some((l) => l.startsWith('  entry at 5:00 (forced)')));
    assert.ok(lines.some((l) => l.startsWith('  low-h spell 6:40 to 7:00')));
    assert.equal(lines[lines.length - 1], `chart: ${join(dir, 'chart.html')}`);
  });
});

// A run played from `sample` times (ms on the rig's clock = the steps' clock): the playhead is `playhead(ms)`.
const played = (playhead, until, more = () => ({})) => {
  const samples = [];
  for (let ms = 0; ms <= until; ms += 5000) samples.push({ ms, t: playhead(ms), paused: false, ...more(ms) });
  return samples;
};
const stamped = (steps) => steps.map((step) => ({ ...step, rigMs: step.atMs }));

describe('the film left comes from the playback', () => {
  test('a 30 s pause does not make the last minute look 30 s longer: 70 s in hand with 60 s left is not low-h', () => {
    // The playhead stands still from 560 s to 590 s; the film ends at playhead 600 s, at 630 s on the clock.
    const t = (ms) => (ms <= 560000 ? ms / 1000 : ms <= 590000 ? 560 : ms / 1000 - 30);
    const samples = played(t, 630000, (ms) => ({ ended: ms === 630000 }));
    const steps = stamped(gearRun((s) => (s === 540 ? { filmAheadS: 70 } : {}), 600));
    const events = filmEvents({ steps, samples });

    assert.equal(events.leftAt(540000), 60); // by the wall clock it would be 90
    assert.deepEqual(safetyListing({ steps, ...events }), []);
    assert.equal(safetyListing({ steps: stamped(gearRun((s) => (s === 540 ? { filmAheadS: 50 } : {}), 600)), ...events }).length, 1);
  });

  test('an unfinished run with a recorded duration gets the last-45 s exclusion and the film-left threshold', () => {
    const samples = played((ms) => ms / 1000, 570000, () => ({ duration: 600 }));
    const low = (s) => (s === 540 || s === 560 ? { filmAheadS: 30 } : {});
    const steps = stamped(gearRun(low, 570));
    const events = filmEvents({ steps, samples });

    assert.equal(events.leftAt(560000), 40);
    assert.deepEqual(safetyListing({ steps, ...events }).map((i) => i.atMs), [540000]); // 560 s is 40 s from the end
  });

  test('a seek near the end: the film left follows the playhead, and the minute after the seek is left out', () => {
    // The playhead jumps from 100 s to 400 s at 105 s on the clock; the film is 600 s long.
    const t = (ms) => (ms <= 100000 ? ms / 1000 : ms / 1000 + 295);
    const samples = played(t, 300000, () => ({ duration: 600 }));
    const steps = stamped(gearRun((s) => (s === 110 ? { filmAheadS: 30 } : s === 250 ? { filmAheadS: 60 } : s === 255 ? { filmAheadS: 50 } : {}), 300));
    const events = filmEvents({ steps, samples });

    assert.deepEqual(events.seeks, [105000]);
    assert.equal(events.leftAt(250000), 55); // playhead 545 s
    // 110 s is inside the minute after the seek; 60 s in hand with 55 s left is not low, 50 s with 50 s left is not
    // either (50 is not under 50)...
    assert.deepEqual(safetyListing({ steps, ...events }), []);
    const lower = stamped(gearRun((s) => (s === 255 ? { filmAheadS: 49 } : {}), 300));
    assert.deepEqual(safetyListing({ steps: lower, ...events }).map((i) => i.atMs), [255000]);
  });
});

describe('entries from the counter', () => {
  const run = (shape) => gearRun(shape, 100);

  test('an entry that came and went between two steps (the flag false at both) is listed from the counter', () => {
    const steps = run((s) => (s >= 50 ? { safetyDrops: 1, forcedSafety: 1 } : {}));

    const entries = safetyListing({ steps }).filter((i) => i.kind === 'entry');

    assert.equal(entries.length, 1);
    assert.deepEqual([entries[0].atMs, entries[0].count, entries[0].forcedCount, entries[0].forced], [50000, 1, 1, true]);
  });

  test('a rise of 2 in one gap is one item with a count of 2, forced as far as forcedSafety rose, and the line says so', () => {
    const steps = run((s) => (s >= 50 ? { safetyDrops: 2, forcedSafety: 1 } : {}));
    const [entry] = safetyListing({ steps });

    assert.deepEqual([entry.count, entry.forcedCount], [2, 1]);
    assert.match(safetyLines([entry], steps)[1], /^ {2}entry at 0:50 \(2 entries, 1 forced\)/);
  });

  test('an entry the driver did not count (an unplanned state) is listed from the flag, unplanned and never forced, also in the minute after the start', () => {
    const steps = run((s) => (s >= 20 && s <= 30 ? { filmAheadS: 40, safety: true } : {}));

    const [entry] = safetyListing({ steps });

    assert.deepEqual([entry.kind, entry.atMs, entry.count, entry.forced, entry.unplanned], ['entry', 20000, 0, false, true]);
    assert.match(safetyLines([entry], steps)[1], /^ {2}entry at 0:20 \(unplanned\)/);
  });

  test('the forced count is never more than the entries in the gap', () => {
    const [entry] = safetyListing({ steps: run((s) => (s >= 50 ? { safetyDrops: 1, forcedSafety: 3 } : {})) });

    assert.deepEqual([entry.count, entry.forcedCount], [1, 1]);
  });

  test('a rebuilt engine whose counter falls back to 0 counts for nothing, and its next entry counts from the new baseline', () => {
    const steps = run((s) => (s >= 40 && s < 60 ? { safetyDrops: 3, forcedSafety: 1 } : s >= 70 ? { safetyDrops: 1 } : {}));

    const entries = safetyListing({ steps }).filter((i) => i.kind === 'entry');

    assert.deepEqual(entries.map((e) => [e.atMs, e.count]), [[40000, 3], [70000, 1]]);
  });

  test('a step with no counters falls back to the rising edge of the safety flag, never forced', () => {
    const bare = run((s) => (s >= 50 && s <= 60 ? { filmAheadS: 40, safety: true } : {})).map(
      ({ safetyDrops: _a, forcedSafety: _b, ...step }) => step,
    );

    const [entry] = safetyListing({ steps: bare });

    assert.deepEqual([entry.kind, entry.atMs, entry.count, entry.forced], ['entry', 50000, 1, false]);
  });
});

describe('the steps down from 480p', () => {
  const ask = (ms, rung) => ({ kind: 'segment', rung, ms });
  const holdAt = (rigMs, more = {}) => ({
    at: rigMs, rigMs, tier: '480p', armed: false, engaged: false, troubled: false, aheadS: 431, armKbps: 2200, releaseKbps: 90.5,
    rateKbps: 1328, gateCap: 4, applied: 3, fetched: 2, rebank: null, cause: 'rate', ...more,
  });
  const samples = [at(0, { ahead: 440 }), at(60_000, { ahead: 431 }), at(120_000, { ahead: 300 })];

  test('is each request of a lower rung straight after one of 480p, with the film in hand and the hold event before it', () => {
    const requests = [ask(1000, '480p'), ask(2000, '480p'), ask(61_000, '352p'), ask(62_000, '352p')];
    const found = stepsDownFrom480({ requests, holds: [holdAt(5000), holdAt(60_500, { cause: 'ahead' })], samples });
    assert.equal(found.length, 1);
    assert.deepEqual({ ...found[0], hold: undefined }, {
      ms: 61_000, minute: 1, aheadS: 431, from: '480p', to: '352p', hold: undefined,
    });
    assert.equal(found[0].hold.cause, 'ahead');
  });

  test('counts each step down, the climbs between them and an unsorted log notwithstanding', () => {
    const requests = [ask(70_000, '360p'), ask(1000, '480p'), ask(2000, '352p'), ask(3000, '480p'), ask(4000, '360p'), ask(30_000, '480p')];
    const found = stepsDownFrom480({ requests, holds: [], samples });
    assert.deepEqual(found.map((f) => [f.ms, f.from, f.to]), [[2000, '480p', '352p'], [4000, '480p', '360p'], [70_000, '480p', '360p']]);
  });

  test('is not a step from 720p to 480p, from 480p to 480p or up to 720p or the original, nor from any other rung', () => {
    const requests = [ask(1, '720p'), ask(2, '480p'), ask(3, '480p'), ask(4, '720p'), ask(5, '360p'), ask(6, 'original'), ask(7, '480p'), ask(8, 'original')];
    assert.deepEqual(stepsDownFrom480({ requests, holds: [], samples }), []);
  });

  test('ignores what is not a timed segment of a known rung, and does not let it end a run of 480p', () => {
    const requests = [
      ask(1000, '480p'), { kind: 'playlist', rung: '352p', ms: 1500 }, ask(null, '352p'), ask(1800, 'huge'), ask(2000, '352p'),
    ];
    const found = stepsDownFrom480({ requests, holds: [], samples });
    assert.deepEqual(found.map((f) => [f.ms, f.to, f.hold]), [[2000, '352p', null]]);
  });

  test('takes the last hold event stamped at or before the request, none stamped, or none before it, or no sample', () => {
    const requests = [ask(1000, '480p'), ask(2000, '352p')];
    const unstamped = { ...holdAt(0), rigMs: undefined };
    assert.equal(stepsDownFrom480({ requests, holds: [holdAt(2000, { cause: 'a' }), holdAt(2001, { cause: 'b' })], samples })[0].hold.cause, 'a');
    assert.equal(stepsDownFrom480({ requests, holds: [unstamped, holdAt(2001)], samples })[0].hold, null);
    assert.equal(stepsDownFrom480({ requests, holds: [], samples: [] })[0].aheadS, null);
  });

  test('takes the 480p tier\'s last event, a re-bank\'s too: a 360p event after it is passed over, and at one time the later written wins', () => {
    const requests = [ask(1000, '480p'), ask(2000, '352p')];
    const holds = [
      holdAt(1500, { cause: 'first' }),
      holdAt(1800, { cause: 'undo', rebank: 'undo' }),
      holdAt(1800, { cause: 'same time, written later' }),
      holdAt(1900, { tier: '360p', cause: 'not 480p' }),
    ];
    assert.equal(stepsDownFrom480({ requests, holds, samples })[0].hold.cause, 'same time, written later');
    assert.equal(stepsDownFrom480({ requests, holds: [holds[1], holds[3]], samples })[0].hold.rebank, 'undo');
    assert.equal(stepsDownFrom480({ requests, holds: [holdAt(1900, { tier: '360p' })], samples })[0].hold, null);
  });

  test('holdLines gives the count, then each step with the film in hand and the hold event before it', () => {
    assert.deepEqual(holdLines([]), ['  steps down from 480p in the request log: 0']);
    const step = { ms: 61_000, minute: 1, aheadS: 431, from: '480p', to: '352p', hold: holdAt(60_500, { cause: 'rate' }) };
    assert.deepEqual(holdLines([step, { ...step, ms: 90_000, hold: null, aheadS: null }]), [
      '  steps down from 480p in the request log: 2',
      '    at 1:01 (run minute 1), 431 s in hand, 480p -> 352p; the hold before it: 480p let go (rate) at 1:00, release 91 kbit/s, 431 s in hand',
      '    at 1:30 (run minute 1), no s in hand, 480p -> 352p; no hold event before it',
    ]);
  });

  test('says what state the event before was: engaged, armed, a re-bank step, or no cause', () => {
    const line = (more) => holdLines([{ ms: 1000, minute: 0, aheadS: 5, from: '480p', to: '360p', hold: holdAt(500, more) }])[1];
    assert.ok(line({ engaged: true, armed: true, cause: null, releaseKbps: null }).includes('480p engaged at 0:00, release none kbit/s'));
    assert.ok(line({ armed: true, cause: 'level' }).includes('480p armed (level) at 0:00'));
    assert.ok(line({ rebank: 'undo', cause: 'tier-lost' }).includes('480p re-bank undo (tier-lost) at 0:00'));
  });
});

describe('analyseRun and the hold trace', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'replay-holds-'));
  after(() => rmSync(tmp, { recursive: true, force: true }));
  const samples = [5, 10, 15, 20, 60].map((s) => at(s * 1000, { t: s, ahead: 400, kbps: 300 }));
  const requests = [
    { kind: 'segment', rung: '480p', ms: 1000, firstByteMs: 10, doneMs: 500, sent: 1000, aborted: false },
    { kind: 'segment', rung: '352p', ms: 20_000, firstByteMs: 10, doneMs: 500, sent: 1000, aborted: false },
  ];
  const report = {
    stallCount: 0, stallMs: 0, longestStallMs: 0, watchedMs: 20000, stepsDown: 0, stepsUp: 0, timeouts: 0, rungMs: { '480p': 20000 }, minutes: [],
  };
  const HEADING = 'Replay of record minutes 0 to 0 (+00:00:00 to +00:01:00), fragments trace, fragments from outside the checkout, media padding';
  let counter = 0;
  function writeRun(more) {
    counter += 1;
    const name = `holds-${counter}`;
    mkdirSync(join(tmp, name));
    const files = {
      'requests.json': JSON.stringify(requests), 'delivered.json': JSON.stringify([1000]), 'samples.json': JSON.stringify(samples),
      'health.json': JSON.stringify({ viewings: 1, final: { report } }), 'summary.txt': `${HEADING}\nrest\n`, ...more,
    };
    for (const [file, text] of Object.entries(files)) writeFileSync(join(tmp, name, file), text);
    return name;
  }
  const held = {
    at: 19_000, rigMs: 19_500, tier: '480p', armed: false, engaged: false, troubled: false, aheadS: 400, armKbps: 900,
    releaseKbps: 120, rateKbps: 1328, gateCap: 4, applied: 3, fetched: 2, rebank: null, cause: 'rate',
  };

  test('a run with a holds.jsonl reports the steps down, each with the hold event before it; a fragments run has no 12 Nov spells', () => {
    const name = writeRun({ 'holds.jsonl': `${JSON.stringify(held)}\n` });
    const lines = analyseRun(name, tmp);
    const at4 = lines.indexOf('  steps down from 480p in the request log: 1');
    assert.ok(at4 > 0);
    assert.equal(lines[at4 + 1], '    at 0:20 (run minute 0), 400 s in hand, 480p -> 352p; the hold before it: 480p let go (rate) at 0:19, release 120 kbit/s, 400 s in hand');
    assert.ok(lines.includes('  not compared: the six spells are the 12 November record\'s, and this run follows another record'));
  });

  test('an empty holds.jsonl still counts the steps: no hold event before them', () => {
    const lines = analyseRun(writeRun({ 'holds.jsonl': '' }), tmp);
    const at4 = lines.indexOf('  steps down from 480p in the request log: 1');
    assert.ok(lines[at4 + 1].endsWith('; no hold event before it'));
  });

  test('a run made before the trace has no holds.jsonl and no such lines', () => {
    const lines = analyseRun(writeRun({}), tmp);
    assert.equal(lines.some((line) => line.includes('steps down from 480p')), false);
  });
});

describe('a per-second trace: the minute\'s allowance is its integral', () => {
  // 30 s at 2,000 kbit/s then 30 s at 200 kbit/s: 1,100 kbit/s over the minute, 8,250,000 bytes.
  const half = { stepMs: 1000, rates: [...new Array(30).fill(2000), ...new Array(30).fill(200)] };

  test('linkFromTrace is the mean of the steps in each replay minute, from the start minute, the last figure held past the end', () => {
    assert.deepEqual([...linkFromTrace(half, 0, 3)], [[0, 1100], [1, 200], [2, 200]]);
    assert.deepEqual([...linkFromTrace(half, 1, 1)], [[0, 200]]);
    assert.equal(linkFromTrace({ stepMs: 1000, rates: [1, 2] }, 0, 1).get(0), (1 + 2 + 58 * 2) / 60);
    assert.equal(linkFromTrace({ stepMs: 5000, rates: [600, 1200, ...new Array(10).fill(0)] }, 0, 1).get(0), 150);
  });

  test('the delivery against it allows 8,250,000 bytes, not the last sample\'s 1,500,000', () => {
    const link = linkFromTrace(half, 0, 1);
    const delivered = deliveryAgainstTrace([8_000_000], link, 0, 1);
    assert.equal(delivered.allowed, 8_250_000);
    assert.equal(delivered.over, 0);
    const lastSample = deliveryAgainstTrace([8_000_000], linkByMinute([at(5000, { kbps: 2000 }), at(55000, { kbps: 200 })]), 0, 1);
    assert.equal(lastSample.allowed, 1_500_000);
    assert.equal(lastSample.over, 1);
  });

  test('the thin-minutes and idle-gap lines print a fractional mean rounded, the allowance keeping it', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'replay-shown-'));
    const odd = { stepMs: 1000, rates: [...new Array(30).fill(100), ...new Array(30).fill(201)] }; // 150.5 over the minute
    const samples = [at(5000, { t: 5, ahead: 30, kbps: 100 }), at(60500, { t: 60, ahead: 30, kbps: 201 })];
    const report = { stallCount: 0, stallMs: 0, longestStallMs: 0, watchedMs: 60000, stepsDown: 0, stepsUp: 0, timeouts: 0, rungMs: {}, minutes: [] };
    const requests = [
      { kind: 'segment', rung: '480p', ms: 1000, doneMs: 500, aborted: false },
      { kind: 'segment', rung: '480p', ms: 50_000, doneMs: 500, aborted: false },
    ];
    const heading = 'Replay of record minutes 0 to 0 (+00:00:00 to +00:01:00), fragments trace, fragments from outside the checkout, media padding';
    mkdirSync(join(tmp, 'odd'));
    const files = {
      'requests.json': JSON.stringify(requests), 'delivered.json': '[0]', 'samples.json': JSON.stringify(samples),
      'health.json': JSON.stringify({ viewings: 1, final: { report } }), 'summary.txt': `${heading}\nrest\n`,
      'trace.json': JSON.stringify(odd),
    };
    for (const [file, text] of Object.entries(files)) writeFileSync(join(tmp, 'odd', file), text);
    try {
      const lines = analyseRun('odd', tmp);
      assert.ok(lines.includes('  thin minutes (trace under 700 kbit/s), minute:trace/delivered: 0:151/0'), lines.join('\n'));
      assert.ok(lines.some((l) => l.endsWith(', link 151')), lines.join('\n'));
      assert.equal(lines.join('\n').includes('150.5'), false);
      assert.equal(linkFromTrace(odd, 0, 1).get(0), 150.5); // the allowance keeps the fraction
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('a fragments run then a per-minute run in the same folder: the old trace.json is gone and the new run is read per minute', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'replay-stale-'));
    const dir = join(tmp, 'same');
    mkdirSync(dir);
    const samples = [at(5000, { t: 5, ahead: 30, kbps: 2000 }), at(55000, { t: 55, ahead: 30, kbps: 200 }), at(60500, { t: 60, ahead: 30, kbps: 200 })];
    const report = { stallCount: 0, stallMs: 0, longestStallMs: 0, watchedMs: 60000, stepsDown: 0, stepsUp: 0, timeouts: 0, rungMs: {}, minutes: [] };
    const files = {
      'requests.json': '[]', 'delivered.json': '[8000000]', 'samples.json': JSON.stringify(samples),
      'health.json': JSON.stringify({ viewings: 1, final: { report } }),
      'summary.txt': 'Replay of record minutes 0 to 0 (+00:00:00 to +00:01:00), fragments trace, fragments from outside the checkout, media padding\nrest\n',
    };
    for (const [file, text] of Object.entries(files)) writeFileSync(join(dir, file), text);
    const above = () => analyseRun('same', tmp).find((l) => l.startsWith('  delivered ')).split(': ').pop();
    try {
      writeTrace(dir, { stepMs: 1000, rates: [...new Array(30).fill(2000), ...new Array(30).fill(200)] });
      assert.equal(above(), '0'); // read against the first run's seconds
      writeTrace(dir, [200]); // the next run, of the same name, is per minute
      assert.equal(above(), '1'); // read per minute again, not against the old rates
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('analyseRun reads trace.json: the minute is not flagged; without it (a minute trace) the same run is, as it always was', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'replay-trace-'));
    const samples = [at(5000, { t: 5, ahead: 30, kbps: 2000 }), at(55000, { t: 55, ahead: 30, kbps: 200 }), at(60500, { t: 60, ahead: 30, kbps: 200 })];
    const report = { stallCount: 0, stallMs: 0, longestStallMs: 0, watchedMs: 60000, stepsDown: 0, stepsUp: 0, timeouts: 0, rungMs: {}, minutes: [] };
    const heading = 'Replay of record minutes 0 to 0 (+00:00:00 to +00:01:00), fragments trace, fragments from outside the checkout, media padding';
    const write = (name, more) => {
      mkdirSync(join(tmp, name));
      const files = {
        'requests.json': '[]', 'delivered.json': '[8000000]', 'samples.json': JSON.stringify(samples),
        'health.json': JSON.stringify({ viewings: 1, final: { report } }), 'summary.txt': `${heading}\nrest\n`, ...more,
      };
      for (const [file, text] of Object.entries(files)) writeFileSync(join(tmp, name, file), text);
      return analyseRun(name, tmp);
    };
    try {
      const flagged = (lines) => lines.find((l) => l.startsWith('  delivered '));
      assert.match(flagged(write('with', { 'trace.json': JSON.stringify(half) })), /minutes delivered well above the trace: 0$/);
      assert.match(flagged(write('without', {})), /minutes delivered well above the trace: 1$/);
      for (const bad of ['not json', '{}', JSON.stringify({ stepMs: 7000, rates: [1] }), JSON.stringify({ stepMs: 1000, rates: [] }), JSON.stringify({ stepMs: 1000, rates: [-1] })]) {
        assert.match(flagged(write(`bad-${bad.length}`, { 'trace.json': bad })), /minutes delivered well above the trace: 1$/, bad);
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('the floor and 360p are counted from the words the app says, and from those of older records', () => {
  const RUNGS = ['original', '1080p', '720p', '480p', '360p', '352p', '240p'];
  // The line as the rig reads it off a page that shows the app's own parts.
  const line = (parts) => runInNewContext(SAMPLE, {
    navigator: {},
    document: {
      body: { innerText: '' },
      querySelector: (selector) => (selector === 'video' ? { buffered: { length: 0 }, currentTime: 0 } : null),
      querySelectorAll: (selector) => (selector === '.player__quality [data-testid="meta-part"]'
        ? parts.map((textContent) => ({ textContent })) : []),
    },
  }).pill;
  const counted = (pill) => {
    const screen = screenAgainstLink([at(0, { pill, kbps: 5000 })]);
    return [screen.floorShown > 0, screen.holdOnGoodLink > 0];
  };
  const expected = (rung) => [rung === '352p' || rung === '240p', rung === '360p'];

  test('the line is the parts joined by commas, and nothing when there are none', () => {
    const { parts } = indicatorModel({ quality: 'auto', rung: '352p', top: 'original', kbps: 800 });
    assert.equal(line(parts), 'Quality Auto (352p), Remote, Slow');
    assert.equal(line([]), null);
  });

  for (const rung of RUNGS) {
    test(`at ${rung}, whether Auto or chosen, at home or away`, () => {
      for (const quality of ['auto', rung]) {
        for (const kbps of [800, 25000]) {
          const { parts } = indicatorModel({ quality, rung, top: 'original', kbps });
          assert.deepEqual(counted(line(parts)), expected(rung), parts.join(', '));
        }
      }
      // The corner indicator's words, as records made before the quality line hold them.
      for (const old of [`Connection is limited. Auto ${rungName(rung)} Remote slow`, `Auto - ${rungName(rung)} - Home`]) {
        assert.deepEqual(counted(old), expected(rung), old);
      }
    });
  }

  test('a longer number that ends like a rung is not that rung', () => {
    for (const pill of ['Quality Auto (1360p)', 'Quality Auto (1240p)', 'Quality Auto (3520p)', 'Quality Auto (1352p)']) {
      assert.deepEqual(counted(pill), [false, false], pill);
    }
  });
});
