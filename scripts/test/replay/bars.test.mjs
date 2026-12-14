// scripts/replay/bars.mjs: the short buffer's proof bars, from made-up runs (nothing is read from scripts/replay/out).
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { aheadGap, recordStart, barLines, compareRuns, shortBufferBars } from '../../replay/bars.mjs';

// Rows of replay minutes 30 to 59 (rung code 4 is 480p), `share` of which played 480p.
const rowsWith480 = (count) => Array.from({ length: 30 }, (_, i) => [30 + i, 0, i < count ? 4 : 5, 0, 0, 90, 4]);
const sample = (ms, ahead, start = 0) => ({ ms, minute: start + Math.floor(ms / 60000), ahead });
const samples = (aheads) => aheads.map((ahead, minute) => sample(minute * 60000 + 1000, ahead));
const seg = (restart) => ({ kind: 'segment', rung: '480p', ...(restart && { restart }) });

// The curve's steps for samples: the total film ahead (`filmAheadS`) on the samples' clock (`rigMs`). A sample's own
// `ahead` is only what the browser has buffered, which the bars never read.
const stepsOf = (list) => list.map((x) => ({ atMs: x.ms, rigMs: x.ms, filmAheadS: x.ahead }));
const withSteps = (r) => ({ ...r, steps: r.steps ?? stepsOf(r.samples) });

// A run that passes every bar against `base()`.
const base = () => withSteps({
  report: { stallCount: 2, bankBypassRequests: 3, minutes: rowsWith480(10), heldUpgradedMs: 0, elapsedMs: 3600000 },
  samples: samples([200, 200, 200]), requests: [seg('ahead'), seg()],
  upgrades: [{ ms: 2400000, passes: 4, upgradedMs: 900000 }],
});
const baseOn = (list) => withSteps({ ...base(), samples: list, steps: undefined });
const run = (more = {}) => withSteps({
  report: { stallCount: 2, bankBypassRequests: 4, minutes: rowsWith480(25), releaseAheadMinS: 475, elapsedMs: 3600000 },
  samples: samples([200, 150, 141]), requests: [seg('ahead'), seg('behind'), seg()],
  upgrades: [{ ms: 2400000, passes: 4, upgradedMs: 900000 }], ...(more.samples && !more.steps ? { steps: undefined } : {}), ...more,
});
const byName = (bars) => Object.fromEntries(bars.map((b) => [b.name, b]));

describe('aheadGap', () => {
  // Samples every 5 s from 5 s on, with the film ahead given for each.
  const every5 = (aheads) => aheads.map((ahead, i) => sample((i + 1) * 5000, ahead));

  test('compares each sample with the base sample at its own time, never a mean: the worst one and when', () => {
    const gap = aheadGap(every5([100, 50, 300]), every5([90, 120, 200]));
    assert.deepEqual(gap, { worstS: 70, atMs: 10000, compared: 3, skipped: 0 });
    assert.deepEqual(aheadGap(every5([300]), every5([100])), { worstS: 0, atMs: 5000, compared: 1, skipped: 0 });
  });

  test('one sample 61 s under inside a minute whose mean is within 60 s is seen', () => {
    const flat = Array.from({ length: 12 }, () => 200);
    const drop = [...flat.slice(0, 5), 139, ...flat.slice(6)];
    assert.deepEqual(aheadGap(every5(drop), every5(flat)), { worstS: 61, atMs: 30000, compared: 12, skipped: 0 });
    assert.equal(drop.reduce((a, b) => a + b) / 12 > 200 - 60, true);
  });

  test('an exact tie takes the earlier base sample, whatever order the base samples come in', () => {
    const early = sample(10000, 300);
    const late = sample(15000, 100); // 2.5 s either side of a run sample at 12.5 s: 200 s ahead of the later one, 0 of the earlier
    const run = [sample(12500, 240)];
    assert.deepEqual(aheadGap(run, [early, late]), { worstS: 60, atMs: 12500, compared: 1, skipped: 0 });
    assert.deepEqual(aheadGap(run, [late, early]), { worstS: 60, atMs: 12500, compared: 1, skipped: 0 });
  });

  test('the base sample nearest in time is the counterpart, within one interval; one further off is skipped and counted', () => {
    const run = [sample(12000, 100), sample(60000, 100), sample(5000, undefined), { ahead: 5 }];
    const base = [sample(10000, 150), sample(13000, 120), sample(70000, 500)];
    assert.deepEqual(aheadGap(run, base), { worstS: 20, atMs: 12000, compared: 1, skipped: 1 });
    assert.deepEqual(aheadGap(every5([1]), []), { worstS: null, atMs: null, compared: 0, skipped: 1 });
    assert.deepEqual(aheadGap([], every5([1])), { worstS: null, atMs: null, compared: 0, skipped: 0 });
    assert.equal(aheadGap([sample(10000, 0)], [sample(15000, 60)]).worstS, 60);
    assert.equal(aheadGap([sample(10000, 0)], [sample(15001, 60)]).compared, 0);
  });
});

describe('shortBufferBars', () => {
  test('a run within every bar passes them, with the figures in the words', () => {
    const bars = byName(shortBufferBars({ run: run(), base: base() }));
    assert.deepEqual(Object.values(bars).map((b) => b.ok), [true, true, true, true, true, true, true]);
    assert.equal(bars['no new stall'].text, '2 stalls against 2');
    assert.equal(bars['film ahead never over 60 s under the base run'].text, 'at most 59 s under (at 2:01), over 3 samples, 0 with no base sample skipped');
    assert.equal(bars['release ahead at least min(480, held) - 8 s'].text, '475 s, over 472 s whatever was held');
    assert.equal(bars['480p on screen 15 points above the base run'].text, '83% against 33% in minutes 30-59');
    assert.equal(bars['bank bypasses at most the base run\'s plus one'].text, '4 against 3');
    assert.equal(bars['encoder restarts at most the base run\'s plus one'].text, '2 against 1');
    assert.equal(bars['upgraded time by minute 45 not below the base run\'s'].text, '900 s against 900 s');
  });

  test('each bar fails at its edge: one more stall, 61 s under, 14 points, two more bypasses, two more restarts, less upgraded', () => {
    const fails = (more) => shortBufferBars({ run: run(more), base: base() }).filter((b) => b.ok === false).map((b) => b.name);
    assert.deepEqual(fails({ report: { ...run().report, stallCount: 3 } }), ['no new stall']);
    assert.deepEqual(fails({ samples: samples([200, 150, 139]) }), ['film ahead never over 60 s under the base run']);
    assert.deepEqual(fails({ report: { ...run().report, minutes: rowsWith480(14) } }), ['480p on screen 15 points above the base run']);
    assert.deepEqual(fails({ report: { ...run().report, bankBypassRequests: 5 } }), ['bank bypasses at most the base run\'s plus one']);
    assert.deepEqual(fails({ requests: [seg('ahead'), seg('behind'), seg('stopped')] }), ['encoder restarts at most the base run\'s plus one']);
    assert.deepEqual(fails({ upgrades: [{ ms: 2400000, passes: 1, upgradedMs: 899999 }] }), ['upgraded time by minute 45 not below the base run\'s']);
  });

  test('one sample 61 s under fails the bar though its minute\'s mean is within 60 s; exactly 60 s under passes; no counterpart is skipped', () => {
    const at = sample;
    const flat = Array.from({ length: 12 }, (_, i) => at((i + 1) * 5000, 200));
    const dropped = (ahead) => flat.map((x, i) => (i === 5 ? at(x.ms, ahead) : x));
    const gapBar = (samples) => byName(shortBufferBars({ run: run({ samples }), base: baseOn(flat) }))['film ahead never over 60 s under the base run'];
    assert.equal(gapBar(dropped(139)).ok, false);
    assert.equal(gapBar(dropped(140)).ok, true);
    const lone = gapBar([at(500000, 0)]);
    assert.equal(lone.ok, null);
    assert.equal(gapBar([...dropped(140), at(500000, 0)]).text, 'at most 60 s under (at 0:30), over 12 samples, 1 with no base sample skipped');
  });

  test('the bar is judged only when 90% of the run\'s samples have a base counterpart: exactly 90% passes, under it is by hand', () => {
    const flat = Array.from({ length: 10 }, (_, i) => sample((i + 1) * 5000, 200));
    const gapBar = (samples) => byName(shortBufferBars({ run: run({ samples }), base: baseOn(flat) }))['film ahead never over 60 s under the base run'];
    const far = (n) => Array.from({ length: n }, (_, i) => sample(500000 + i * 5000, 200));
    assert.equal(gapBar([...flat.slice(0, 9), ...far(1)]).ok, true);
    const under = gapBar([...flat.slice(0, 8), ...far(2)]);
    assert.equal(under.ok, null);
    assert.equal(under.text, 'only 8 of 10 samples have a base sample within 5 s (under 90%): by hand; worst so far 0 s');
    assert.equal(gapBar([...far(700), flat[0]]).ok, null);
    assert.equal(gapBar([...far(3)]).text, 'only 0 of 3 samples have a base sample within 5 s (under 90%): by hand; worst so far none');
  });

  test('runs that began at different record minutes are not matched: by hand, naming both; one with no record minute too', () => {
    const flat = Array.from({ length: 4 }, (_, i) => sample((i + 1) * 5000, 200));
    const barFor = (mine, theirs) => byName(shortBufferBars({
      run: run({ samples: mine }), base: baseOn(theirs),
    }))['film ahead never over 60 s under the base run'];
    const later = flat.map((x) => sample(x.ms, 0, 24));
    const different = barFor(later, flat);
    assert.equal(different.ok, null);
    assert.equal(different.text, 'the runs start at different record minutes (24 and 0): by hand');
    assert.equal(barFor(later.map((x) => ({ ...x, ahead: 300 })), later).ok, true);
    assert.equal(barFor(flat.map(({ minute: _m, ...x }) => x), flat).ok, null);
  });

  test('recordStart is the first sample\'s record minute less the minutes the run had run, null with none', () => {
    assert.equal(recordStart([{ ms: 1 }, { ms: 125000, minute: 26 }, { ms: 130000, minute: 99 }]), 24);
    assert.equal(recordStart([sample(5000, 1, 7)]), 7);
    assert.equal(recordStart([{ ahead: 1 }]), null);
    assert.equal(recordStart([]), null);
  });

  test('exactly 15 points above passes, and exactly 60 s under passes', () => {
    const exact = shortBufferBars({
      run: run({ report: { ...run().report, minutes: rowsWith480(15) }, samples: samples([200, 150, 140]) }), base: base(),
    });
    assert.equal(byName(exact)['480p on screen 15 points above the base run'].ok, true);
    assert.equal(byName(exact)['film ahead never over 60 s under the base run'].ok, true);
  });

  test('the film ahead is the curve\'s total, not the browser\'s buffer: 120 s buffered against 480 s passes when the totals are equal', () => {
    const buffered = (list, ahead) => list.map((x) => ({ ...x, ahead }));
    const total = stepsOf(samples([300, 300, 300]));
    const gapBar = (mine, theirs) => byName(shortBufferBars({ run: mine, base: theirs }))['film ahead never over 60 s under the base run'];
    const mine = run({ samples: buffered(samples([0, 0, 0]), 120), steps: total });
    const theirs = { ...base(), samples: buffered(samples([0, 0, 0]), 480), steps: total };
    assert.equal(gapBar(mine, theirs).ok, true);
    // a real deficit of the total over 60 s fails whatever the buffers say
    const deficit = run({ samples: buffered(samples([0, 0, 0]), 480), steps: stepsOf(samples([300, 239, 300])) });
    assert.equal(gapBar(deficit, { ...theirs, samples: buffered(samples([0, 0, 0]), 120) }).ok, false);
    // no step with a total, or none on the rig's clock, is by hand
    assert.equal(gapBar(run({ steps: [{ atMs: 0, filmAheadS: 200 }] }), base()).ok, null);
    assert.equal(gapBar(run({ steps: [] }), base()).ok, null);
  });

  test('the 480p bar needs both reports to cover minutes 30 to 59: a short run, a stale final report and a missing row read by hand', () => {
    const share = (r, b = base()) => byName(shortBufferBars({ run: r, base: b }))['480p on screen 15 points above the base run'];
    const rows = (upTo) => rowsWith480(25).filter((row) => row[0] <= upTo);
    assert.equal(share(run()).ok, true);
    const short = share(run({ report: { ...run().report, minutes: rows(45) } }));
    assert.equal(short.ok, null);
    assert.equal(short.text, 'minutes 30-59 are not all in both reports (16 and 30 of 30 rows, last minute 45 and 59): by hand');
    assert.equal(share(run(), { ...base(), report: { ...base().report, minutes: rowsWith480(10).filter((row) => row[0] <= 58) } }).ok, null);
    const gap = rowsWith480(25).filter((row) => row[0] !== 40);
    assert.equal(share(run({ report: { ...run().report, minutes: gap } })).ok, null);
  });

  test('the upgraded-by-45 bar needs both reports to reach minute 45: 44 minutes, or no elapsed figure, reads by hand', () => {
    const upg = (r, b = base()) => byName(shortBufferBars({ run: r, base: b }))['upgraded time by minute 45 not below the base run\'s'];
    assert.equal(upg(run()).ok, true);
    const stale = upg(run({ report: { ...run().report, elapsedMs: 2699999 } }));
    assert.equal(stale.ok, null);
    assert.equal(stale.text, 'a run\'s last report does not reach minute 45 (44 min and 60 min): by hand');
    assert.equal(upg(run(), { ...base(), report: { ...base().report, elapsedMs: 2699999 } }).ok, null);
    assert.match(upg(run({ report: { ...run().report, elapsedMs: undefined } })).text, /not recorded and 60 min/);
    assert.equal(upg(run({ report: { ...run().report, elapsedMs: 2700000 } })).ok, true);
  });

  test('a release under 472 s is read by hand, and one with none recorded too, never passed or failed', () => {
    const low = byName(shortBufferBars({ run: run({ report: { ...run().report, releaseAheadMinS: 120 } }), base: base() }));
    assert.equal(low['release ahead at least min(480, held) - 8 s'].ok, null);
    assert.match(low['release ahead at least min(480, held) - 8 s'].text, /^120 s: under 472 s/);
    assert.equal(byName(shortBufferBars({ run: run({ report: { stallCount: 2 } }), base: base() }))['release ahead at least min(480, held) - 8 s'].ok, null);
  });

  test('a figure a run does not record makes its bar by hand, not a pass', () => {
    const none = byName(shortBufferBars({
      run: { report: {}, samples: [], requests: [], upgrades: [], steps: [] }, base: { report: {}, samples: [], requests: [], upgrades: [], steps: [] },
    }));
    assert.deepEqual(Object.values(none).map((b) => b.ok), [null, null, null, null, null, true, null]);
    assert.equal(none['no new stall'].text, 'a stall count is not recorded: by hand');
    assert.equal(none['film ahead never over 60 s under the base run'].text, 'a run has no curve steps with filmAheadS and rigMs (the total film ahead): by hand');
  });
});

describe('barLines', () => {
  const bar = (ok) => ({ name: 'a bar', ok, text: 'its figure' });

  test('each bar says pass, FAIL or by hand, and the last line holds the flip for any miss', () => {
    assert.deepEqual(barLines([bar(true), bar(false), bar(null)]), [
      '  pass    a bar: its figure', '  FAIL    a bar: its figure', '  by hand a bar: its figure', '1 bar missed: the flip is held',
    ]);
    assert.equal(barLines([bar(false), bar(false)]).at(-1), '2 bars missed: the flip is held');
  });

  test('with no miss it says what is left to read by hand, or that every bar passed', () => {
    assert.equal(barLines([bar(true), bar(null)]).at(-1), 'no bar missed, 1 to read by hand');
    assert.equal(barLines([bar(true)]).at(-1), 'every bar passed');
  });
});

describe('compareRuns on two runs\' files', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'bars-'));
  after(() => rmSync(tmp, { recursive: true, force: true }));
  const write = (name, files) => {
    mkdirSync(join(tmp, name));
    for (const [file, value] of Object.entries(files)) {
      writeFileSync(join(tmp, name, file), file.endsWith('.jsonl') ? value.map((x) => JSON.stringify(x)).join('\n') : JSON.stringify(value));
    }
  };
  const files = ({ report, samples: s, requests, upgrades, steps }) => ({
    'health.json': { viewings: 1, final: { report }, ...(upgrades && { upgrades }) }, 'samples.json': s, 'requests.json': requests,
    ...(steps && { 'curve.jsonl': steps.map((x) => ({ requiredS: 0, ceiling: null, rung: 1, bankState: 'off', growth: null, stretches: [], ...x })) }),
  });
  write('short', files(run()));
  write('held', files(base()));

  test('reads both runs and prints the heading, the bars and the verdict', () => {
    const lines = compareRuns('short', 'held', tmp);
    assert.equal(lines[0], 'short against held:');
    assert.equal(lines[1], '  pass    no new stall: 2 stalls against 2');
    assert.equal(lines.at(-1), 'every bar passed');
    assert.equal(lines.length, 1 + 7 + 1);
  });

  test('refuses a bad name, a missing file, a run with no report and a file that is not a list', () => {
    assert.throws(() => compareRuns('../x', 'held', tmp), { message: 'a run name is letters, digits, dot, dash and underscore' });
    assert.throws(() => compareRuns('short', 'nowhere', tmp), { message: 'health.json is not in this run\'s folder' });
    write('empty', { 'health.json': { final: null }, 'samples.json': [], 'requests.json': [] });
    assert.throws(() => compareRuns('empty', 'held', tmp), { message: 'no health report in run empty' });
    write('odd', files({ ...run(), samples: { not: 'a list' } }));
    assert.throws(() => compareRuns('odd', 'held', tmp), { message: 'samples.json of run odd is not a list' });
  });
});
