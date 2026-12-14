// scripts/replay/bars.mjs: the short buffer's proof bars, from made-up runs (nothing is read from scripts/replay/out).
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { aheadByMinute, aheadGap, barLines, compareRuns, shortBufferBars } from '../../replay/bars.mjs';

// Rows of replay minutes 30 to 59 (rung code 4 is 480p), `share` of which played 480p.
const rowsWith480 = (count) => Array.from({ length: 30 }, (_, i) => [30 + i, 0, i < count ? 4 : 5, 0, 0, 90, 4]);
const sample = (ms, ahead) => ({ ms, ahead });
const samples = (aheads) => aheads.map((ahead, minute) => sample(minute * 60000 + 1000, ahead));
const seg = (restart) => ({ kind: 'segment', rung: '480p', ...(restart && { restart }) });

// A run that passes every bar against `base()`.
const base = () => ({
  report: { stallCount: 2, bankBypassRequests: 3, minutes: rowsWith480(10), heldUpgradedMs: 0 },
  samples: samples([200, 200, 200]), requests: [seg('ahead'), seg()],
  upgrades: [{ ms: 2400000, passes: 4, upgradedMs: 900000 }],
});
const run = (more = {}) => ({
  report: { stallCount: 2, bankBypassRequests: 4, minutes: rowsWith480(25), releaseAheadMinS: 475 },
  samples: samples([200, 150, 141]), requests: [seg('ahead'), seg('behind'), seg()],
  upgrades: [{ ms: 2400000, passes: 4, upgradedMs: 900000 }], ...more,
});
const byName = (bars) => Object.fromEntries(bars.map((b) => [b.name, b]));

describe('aheadByMinute and aheadGap', () => {
  test('the mean of each minute\'s samples, skipping samples with no figure', () => {
    const means = aheadByMinute([sample(0, 100), sample(59999, 200), sample(60000, 50), { ms: 61000 }, { ahead: 9 }]);
    assert.deepEqual([...means], [[0, 150], [1, 50]]);
  });

  test('the worst minute the run was under the base run, never counting a minute it was over, null with no minute in common', () => {
    const gap = aheadGap(samples([100, 50, 300]), samples([90, 120, 200, 500]));
    assert.deepEqual(gap, { worstS: 70, minute: 1, minutes: 3 });
    assert.deepEqual(aheadGap(samples([300]), samples([100])), { worstS: 0, minute: 0, minutes: 1 });
    assert.deepEqual(aheadGap([], samples([100])), { worstS: null, minute: null, minutes: 0 });
  });
});

describe('shortBufferBars', () => {
  test('a run within every bar passes them, with the figures in the words', () => {
    const bars = byName(shortBufferBars({ run: run(), base: base() }));
    assert.deepEqual(Object.values(bars).map((b) => b.ok), [true, true, true, true, true, true, true]);
    assert.equal(bars['no new stall'].text, '2 stalls against 2');
    assert.equal(bars['film ahead within 60 s of the base run'].text, 'at most 59 s under (minute 2), over 3 minutes in common');
    assert.equal(bars['release ahead at least min(480, held) - 8 s'].text, '475 s, over 472 s whatever was held');
    assert.equal(bars['480p on screen 15 points above the base run'].text, '83% against 33% in minutes 30-59');
    assert.equal(bars['bank bypasses at most the base run\'s plus one'].text, '4 against 3');
    assert.equal(bars['encoder restarts at most the base run\'s plus one'].text, '2 against 1');
    assert.equal(bars['upgraded time by minute 45 not below the base run\'s'].text, '900 s against 900 s');
  });

  test('each bar fails at its edge: one more stall, 61 s under, 14 points, two more bypasses, two more restarts, less upgraded', () => {
    const fails = (more) => shortBufferBars({ run: run(more), base: base() }).filter((b) => b.ok === false).map((b) => b.name);
    assert.deepEqual(fails({ report: { ...run().report, stallCount: 3 } }), ['no new stall']);
    assert.deepEqual(fails({ samples: samples([200, 150, 139]) }), ['film ahead within 60 s of the base run']);
    assert.deepEqual(fails({ report: { ...run().report, minutes: rowsWith480(14) } }), ['480p on screen 15 points above the base run']);
    assert.deepEqual(fails({ report: { ...run().report, bankBypassRequests: 5 } }), ['bank bypasses at most the base run\'s plus one']);
    assert.deepEqual(fails({ requests: [seg('ahead'), seg('behind'), seg('stopped')] }), ['encoder restarts at most the base run\'s plus one']);
    assert.deepEqual(fails({ upgrades: [{ ms: 2400000, passes: 1, upgradedMs: 899999 }] }), ['upgraded time by minute 45 not below the base run\'s']);
  });

  test('exactly 15 points above passes, and exactly 60 s under passes', () => {
    const exact = shortBufferBars({
      run: run({ report: { ...run().report, minutes: rowsWith480(15) }, samples: samples([200, 150, 140]) }), base: base(),
    });
    assert.equal(byName(exact)['480p on screen 15 points above the base run'].ok, true);
    assert.equal(byName(exact)['film ahead within 60 s of the base run'].ok, true);
  });

  test('a release under 472 s is read by hand, and one with none recorded too, never passed or failed', () => {
    const low = byName(shortBufferBars({ run: run({ report: { ...run().report, releaseAheadMinS: 120 } }), base: base() }));
    assert.equal(low['release ahead at least min(480, held) - 8 s'].ok, null);
    assert.match(low['release ahead at least min(480, held) - 8 s'].text, /^120 s: under 472 s/);
    assert.equal(byName(shortBufferBars({ run: run({ report: { stallCount: 2 } }), base: base() }))['release ahead at least min(480, held) - 8 s'].ok, null);
  });

  test('a figure a run does not record makes its bar by hand, not a pass', () => {
    const none = byName(shortBufferBars({
      run: { report: {}, samples: [], requests: [], upgrades: [] }, base: { report: {}, samples: [], requests: [], upgrades: [] },
    }));
    assert.deepEqual(Object.values(none).map((b) => b.ok), [null, null, null, null, null, true, null]);
    assert.equal(none['no new stall'].text, 'a stall count is not recorded: by hand');
    assert.equal(none['film ahead within 60 s of the base run'].text, 'no minute in common: by hand');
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
    for (const [file, value] of Object.entries(files)) writeFileSync(join(tmp, name, file), JSON.stringify(value));
  };
  const files = ({ report, samples: s, requests, upgrades }) => ({
    'health.json': { viewings: 1, final: { report }, ...(upgrades && { upgrades }) }, 'samples.json': s, 'requests.json': requests,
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
