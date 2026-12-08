// scripts/floor-speed/read.mjs: speeds, windows, seeks, the gate and tainted runs, from invented films and times.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { firstSegment, gate, loadTimes, main, measure, wholeSpeed } from '../../floor-speed/read.mjs';

const tmp = mkdtempSync(join(tmpdir(), 'floor-speed-read-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

// Five segments of 60 s: a 300 s film.
const FILM = { durationMs: 300_000, cuts: [0, 60_000, 120_000, 180_000, 240_000], hardwareDecode: true };
const run = (more = {}) => ({
  run: 'F1-c-whole', film: 'F1', variant: 'c', kind: 'whole', seekPercent: null, gate: true, floorRung: '352p',
  rungs: ['original', '352p'], startSegment: 0, ...more,
});
const segs = (rung, pairs) => new Map([[rung, new Map(pairs)]]);
const times = (launch, appearances, exit, exitCode = 0) => ({ launch, exit, exitCode: exit === null ? null : exitCode, tainted: false, segments: segs('352p', appearances.map((t, n) => [n, t])) });

describe('wholeSpeed', () => {
  test('a segment finishes when the next one appears and the last at exit: mean and slowest window', () => {
    // Film time 0, 60, 120, 180, 240, 300 s reached at wall time 100, 110, 150, 160, 170, 180.
    const result = wholeSpeed(FILM, run(), times(100, [100, 110, 150, 160, 170], 180));

    assert.equal(result.mean, 300 / 80);
    // The 120 s windows: 120/50, 120/50, 120/20 and 120/20: the slowest is 2.4x.
    assert.equal(result.window, 2.4);
  });

  test('the speed keeps the fraction of the times', () => {
    const result = wholeSpeed(FILM, run(), times(100.25, [100.25, 115.25, 130.25, 145.25, 160.25], 175.75));

    assert.equal(result.mean, 300 / 75.5);
  });

  test('a film shorter than the window has its mean as the window', () => {
    const short = { durationMs: 100_000, cuts: [0, 50_000], hardwareDecode: true };

    const result = wholeSpeed(short, run(), times(10, [10, 20], 30));

    assert.equal(result.mean, 5);
    assert.equal(result.window, 5);
  });

  test('the window only counts spans of at least its length and skips a short tail', () => {
    // Film time 0..300 s at wall time 0, 10, 20, 30, 140, 150: the windows from 240 s and 300 s have no 120 s to run.
    const result = wholeSpeed(FILM, run(), times(0, [0, 10, 20, 30, 140], 150));

    assert.equal(result.window, 120 / 120);
    assert.equal(result.mean, 2);
  });

  test('spans just under the window are skipped: the window runs on to a longer span', () => {
    // Segments of 59 s, at wall time 0, 10, 60, 70, 80. No 118 s span counts, so the slow 118/60 is not the window.
    const film = { durationMs: 236_000, cuts: [0, 59_000, 118_000, 177_000], hardwareDecode: true };

    const result = wholeSpeed(film, run(), times(0, [0, 10, 60, 70], 80));

    assert.equal(result.window, 177 / 70);
    assert.equal(result.mean, 236 / 80);
  });

  test('a whole-film run whose ffmpeg exited non-zero is incomplete', () => {
    assert.deepEqual(wholeSpeed(FILM, run(), times(1, [1, 2, 3, 4, 5], 6, 1)), { incomplete: 'ffmpeg failed (exit code 1)' });
  });

  test('says what is missing: launch, exit, or a segment', () => {
    assert.deepEqual(wholeSpeed(FILM, run(), { ...times(1, [1, 2, 3, 4, 5], 6), launch: null }), { incomplete: 'no launch time' });
    assert.deepEqual(wholeSpeed(FILM, run(), times(1, [1, 2, 3, 4, 5], null)), { incomplete: 'no exit time' });
    assert.deepEqual(wholeSpeed(FILM, run(), times(1, [1, 2, 3, 4], 6)), { incomplete: 'segment 4 of 352p never appeared' });
    assert.deepEqual(wholeSpeed(FILM, run(), times(10, [], 10.1)), { incomplete: 'segment 0 of 352p never appeared' });
    assert.deepEqual(wholeSpeed(FILM, run({ floorRung: '240p' }), times(1, [1, 2, 3, 4, 5], 6)), { incomplete: 'segment 0 of 240p never appeared' });
  });
});

describe('firstSegment', () => {
  const seek = (more = {}) => run({ run: 'F1-c-seek50', kind: 'seek', seekPercent: 50, startSegment: 2, rungs: ['original', '352p'], ...more });
  const both = (a, b, launch = 103, exit = null, exitCode = 0) => ({
    launch, exit, exitCode: exit === null ? null : exitCode, tainted: false,
    segments: new Map([['original', new Map([[3, a]])], ['352p', new Map([[3, b]])]]),
  });

  test('is the time until every rung has the second segment, from the launch', () => {
    assert.deepEqual(firstSegment(FILM, seek(), both(103.2, 104.55)), { seconds: 104.55 - 103 });
  });

  test('a run that starts at the last segment ends at its exit, with code 0 and its segment on every rung', () => {
    const last = seek({ startSegment: 4 });
    const at = (code, rungs = ['original', '352p']) => ({
      launch: 10, exit: 12.5, exitCode: code, tainted: false, segments: new Map(rungs.map((rung) => [rung, new Map([[4, 11]])])),
    });

    assert.deepEqual(firstSegment(FILM, last, at(0)), { seconds: 2.5 });
    assert.deepEqual(firstSegment(FILM, last, both(0, 0, 10, null)), { incomplete: 'no exit time' });
    assert.deepEqual(firstSegment(FILM, last, at(1)), { incomplete: 'ffmpeg failed (exit code 1)' });
    assert.deepEqual(firstSegment(FILM, last, at(0, ['original'])), { incomplete: 'segment 4 of 352p never appeared' });
  });

  test('a seek run that the kit stopped is killed, so its exit code is ignored', () => {
    assert.deepEqual(firstSegment(FILM, seek(), both(103.2, 104.55, 103, 105, 137)), { seconds: 104.55 - 103 });
  });

  test('says what is missing: launch, or a rung with no second segment', () => {
    assert.deepEqual(firstSegment(FILM, seek(), { ...both(1, 2), launch: null }), { incomplete: 'no launch time' });
    assert.deepEqual(firstSegment(FILM, seek(), { launch: 1, exit: null, exitCode: null, tainted: false, segments: segs('original', [[3, 2]]) }), {
      incomplete: 'segment 3 of 352p never appeared',
    });
  });
});

describe('loadTimes', () => {
  const dir = join(tmp, 'times-a');
  const write = (name, files) => {
    mkdirSync(join(dir, name), { recursive: true });
    for (const [file, text] of Object.entries(files)) writeFileSync(join(dir, name, file), text);
  };

  test('reads launch, exit, segments and the tainted flag; a run with no folder is null', () => {
    write('ok', { launch: '100.5\n', exit: '180.25 0\n', segments: '352p 0 100.75\n352p 1 110.5\noriginal 0 100.5\n' });
    write('foreign', { launch: '1', tainted: '' });

    assert.deepEqual(loadTimes(dir, 'ok'), {
      launch: 100.5, exit: 180.25, exitCode: 0, tainted: false,
      segments: new Map([['352p', new Map([[0, 100.75], [1, 110.5]])], ['original', new Map([[0, 100.5]])]]),
    });
    assert.deepEqual(loadTimes(dir, 'foreign'), { launch: 1, exit: null, exitCode: null, tainted: true, segments: new Map() });
    assert.equal(loadTimes(dir, 'nothing'), null);
  });

  test('a file that is not what it should be gives an error, not a number', () => {
    write('bad-launch', { launch: 'soon' });
    write('bad-line', { segments: '352p 0\n' });
    write('bad-extra', { segments: '352p 0 1 2\n' });
    write('empty-exit', { exit: '  \n' });
    write('no-code', { exit: '180.25\n' });
    write('hex-code', { exit: '180.25 0x0\n' });
    write('twice', { segments: '352p 1 5\n352p 1 6\n' });

    assert.match(loadTimes(dir, 'bad-launch').error, /launch is not a number/);
    assert.match(loadTimes(dir, 'bad-line').error, /segments line/);
    assert.match(loadTimes(dir, 'bad-extra').error, /segments line/);
    assert.match(loadTimes(dir, 'empty-exit').error, /exit is not "<time> <exit code>"/);
    assert.match(loadTimes(dir, 'hex-code').error, /exit code is not an integer/);
    assert.match(loadTimes(dir, 'twice').error, /segment 1 of 352p appears twice/);
    assert.match(loadTimes(dir, 'no-code').error, /exit is not "<time> <exit code>"/);
  });
});

describe('measure', () => {
  const plans = { films: { F1: FILM }, runs: [run(), run({ run: 'F1-today-whole', variant: 'today' }), run({ run: 'F1-e-whole', variant: 'e' }), run({ run: 'F1-x', variant: 'x' })] };

  test('marks a run ok, tainted, missing or incomplete, and a tainted run is not measured', () => {
    const by = {
      'F1-c-whole': times(100, [100, 110, 150, 160, 170], 180),
      'F1-today-whole': { ...times(100, [100, 110, 150, 160, 170], 180), tainted: true },
      'F1-x': { error: 'a segments line is not "<rung> <n> <time>"' },
    };

    const { runs } = measure(plans, (name) => by[name] ?? null);

    assert.deepEqual(runs.map((r) => r.status), ['ok', 'tainted', 'missing', 'incomplete']);
    assert.equal(runs[0].mean, 3.75);
    assert.equal(runs[1].mean, undefined);
    assert.match(runs[2].why, /no times/);
    assert.match(runs[3].why, /segments line/);
  });
});

describe('the gate', () => {
  const films = { F1: FILM, F2: { ...FILM, hardwareDecode: false } };
  const whole = (film, variant, mean, window = 3, more = {}) => ({ film, variant, kind: 'whole', seekPercent: null, gate: true, status: 'ok', mean, window, ...more });
  const seek = (variant, percent, seconds, more = {}) => ({ film: more.film ?? 'F1', variant, kind: 'seek', seekPercent: percent, gate: true, status: 'ok', seconds, ...more });
  const good = () => [whole('F1', 'c', 4.21), whole('F1', 'today', 6.4), whole('F2', 'c', 3.9), whole('F2', 'today', 4.0)];
  const verdict = (runs) => gate({ films }, { runs });
  const check = (result, name) => result.checks.find((c) => c.name.startsWith(name));

  test('passes when every bar is met: 4.0x on the hardware-decode film exactly, 95% of today on the software one', () => {
    const result = verdict(good().map((r) => (r.film === 'F1' && r.variant === 'c' ? { ...r, mean: 4.0 } : r)));

    assert.equal(result.verdict, 'PASS');
    assert.equal(check(result, 'F1 whole-film mean').verdict, 'pass');
    assert.equal(check(result, 'F2 whole-film mean (software decode)').verdict, 'pass');
    assert.match(check(result, 'F2 whole-film mean').detail, /3\.80x/);
  });

  test('the mean bar is 4.0x on a hardware-decode film', () => {
    const result = verdict(good().map((r) => (r.film === 'F1' && r.variant === 'c' ? { ...r, mean: 3.99 } : r)));

    assert.equal(result.verdict, 'FAIL');
    assert.equal(check(result, 'F1 whole-film mean').verdict, 'fail');
  });

  test('the software-decode bar is the lower of 4.0x and 95% of today: 95% of 3.0 is 2.85, and 4.0 caps a fast today', () => {
    const slowToday = (c) => verdict([whole('F1', 'c', 4.2), whole('F2', 'c', c), whole('F2', 'today', 3.0)]);
    const fastToday = (c) => verdict([whole('F1', 'c', 4.2), whole('F2', 'c', c), whole('F2', 'today', 5.0)]);

    assert.equal(slowToday(2.85).verdict, 'PASS');
    assert.equal(slowToday(2.8).verdict, 'FAIL');
    assert.equal(fastToday(4.0).verdict, 'PASS');
    assert.equal(fastToday(3.9).verdict, 'FAIL');
  });

  test('the slowest window must be 2.0x or more on every film, the software-decode film too', () => {
    assert.equal(verdict(good().map((r) => (r.film === 'F1' && r.variant === 'c' ? { ...r, window: 2.0 } : r))).verdict, 'PASS');
    const f1 = verdict(good().map((r) => (r.film === 'F1' && r.variant === 'c' ? { ...r, window: 1.99 } : r)));
    const f2 = verdict(good().map((r) => (r.film === 'F2' && r.variant === 'c' ? { ...r, window: 1.5 } : r)));

    assert.equal(check(f1, 'F1 slowest 120 s window').verdict, 'fail');
    assert.equal(f1.verdict, 'FAIL');
    assert.equal(check(f2, 'F2 slowest 120 s window').verdict, 'fail');
  });

  // Five seeks on F1, today at 1.0 s, C at 1.0 s plus each difference.
  const seeksWith = (diffs) => [10, 25, 50, 75, 90].flatMap((p, i) => [seek('c', p, 1 + diffs[i]), seek('today', p, 1)]);

  test('a seek is judged pair by pair: C minus today, no seek over 1.0 s', () => {
    const ok = verdict([...good(), ...seeksWith([0.2, 0.5, 0.3, 0.6, 0.9])]);

    assert.equal(ok.verdict, 'PASS');
    assert.match(check(ok, 'first segment').name, /5 seeks/);
    assert.match(check(ok, 'first segment').detail, /median 0\.50 s \(information\), worst 0\.90 s/);
  });

  test('the worst seek passes at exactly today plus 1.0 s and fails at plus 1.01 s', () => {
    assert.equal(check(verdict([...good(), ...seeksWith([0, 0, 0, 0, 1])]), 'first segment').verdict, 'pass');
    const over = verdict([...good(), ...seeksWith([0, 0, 0, 0, 1.01])]);

    assert.equal(check(over, 'first segment').verdict, 'fail');
    assert.equal(over.verdict, 'FAIL');
  });

  test('a slow software-decode film does not widen the bar for the others', () => {
    const percents = [10, 25, 50, 75, 90];
    const h264 = ['F1', 'F2', 'F3'].flatMap((film) => percents.flatMap((p) => [
      seek('today', p, 0.8, { film }), seek('c', p, film === 'F1' && p === 10 ? 3.4 : 1.3, { film }),
    ]));
    const hevc = percents.flatMap((p) => [seek('today', p, 2.5, { film: 'F4' }), seek('c', p, 2.6, { film: 'F4' })]);

    const result = verdict([...good(), ...h264, ...hevc]);

    assert.match(check(result, 'first segment').detail, /worst 2\.60 s/);
    assert.equal(check(result, 'first segment').verdict, 'fail');
    assert.equal(result.verdict, 'FAIL');
  });

  test('an even number of seeks prints the mean of the middle two as the median', () => {
    const result = verdict([...good(), ...[10, 25, 50, 75].flatMap((p, i) => [seek('c', p, 1 + [0, 0.2, 0.6, 2][i]), seek('today', p, 1)])]);

    assert.match(check(result, 'first segment').detail, /median 0\.40 s \(information\), worst 2\.00 s/);
    assert.equal(result.verdict, 'FAIL');
  });

  test('a tainted run gets no verdict: its checks are none and the gate cannot pass', () => {
    const result = verdict(good().map((r) => (r.film === 'F1' && r.variant === 'c' ? { ...r, status: 'tainted' } : r)));

    assert.equal(check(result, 'F1 whole-film mean').verdict, 'none');
    assert.equal(check(result, 'F1 slowest 120 s window').verdict, 'none');
    assert.equal(result.verdict, 'INCOMPLETE');
  });

  test('a failure elsewhere still fails the gate when another run is tainted', () => {
    const result = verdict(good().map((r) => (r.film === 'F1' && r.variant === 'c' ? { ...r, status: 'tainted' } : r.film === 'F2' && r.variant === 'c' ? { ...r, window: 1 } : r)));

    assert.equal(result.verdict, 'FAIL');
  });

  test('a software-decode film with no usable today run cannot be decided', () => {
    const result = verdict(good().map((r) => (r.film === 'F2' && r.variant === 'today' ? { ...r, status: 'tainted' } : r)));

    assert.equal(check(result, 'F2 whole-film mean').verdict, 'none');
    assert.equal(check(result, 'F2 slowest 120 s window').verdict, 'pass');
    assert.equal(result.verdict, 'INCOMPLETE');
  });

  test('a seek pair with a tainted or missing run is left out, and the gate is incomplete', () => {
    const runs = [...good(), seek('c', 10, 1), seek('today', 10, 1, { status: 'tainted' }), seek('c', 25, 1), seek('today', 25, 1)];
    const result = verdict(runs);

    assert.match(check(result, 'first segment').name, /1 seeks/);
    assert.equal(check(result, 'first segment').verdict, 'pass');
    assert.equal(result.verdict, 'INCOMPLETE');
    assert.equal(check(verdict([...good(), seek('c', 10, 1, { status: 'tainted' }), seek('today', 10, 1)]), 'first segment').verdict, 'none');
  });

  test('information runs (E and software) never count, tainted or not', () => {
    const result = verdict([...good(), whole('F1', 'e', 1, 0.5, { gate: false, status: 'tainted' }), whole('F1', 'software', 0.5, 0.2, { gate: false })]);

    assert.equal(result.verdict, 'PASS');
  });

  test('a plan with no gate run cannot be decided', () => {
    assert.equal(verdict([]).verdict, 'INCOMPLETE');
    assert.equal(verdict([whole('F1', 'e', 9, 9, { gate: false })]).verdict, 'INCOMPLETE');
  });
});

describe('format and main', () => {
  const plans = {
    films: { F1: FILM },
    runs: [
      run(), run({ run: 'F1-today-whole', variant: 'today' }), run({ run: 'F1-e-whole', variant: 'e', gate: false }),
      run({ run: 'F1-c-seek50', kind: 'seek', seekPercent: 50, startSegment: 2 }),
      run({ run: 'F1-today-seek50', variant: 'today', kind: 'seek', seekPercent: 50, startSegment: 2 }),
    ],
  };
  const uniform = (speedX, rung = '352p') => {
    const launch = 1000;
    const finish = [60, 120, 180, 240, 300].map((s) => launch + s / speedX);
    return { launch, exit: finish[4], segments: [[rung, 0, launch + 0.25], ...[1, 2, 3, 4].map((n) => [rung, n, finish[n - 1]])] };
  };
  const writeRun = (dir, name, { launch, exit, segments, tainted = false }) => {
    mkdirSync(join(dir, name), { recursive: true });
    writeFileSync(join(dir, name, 'launch'), `${launch}\n`);
    if (exit !== null) writeFileSync(join(dir, name, 'exit'), `${exit} 0\n`);
    writeFileSync(join(dir, name, 'segments'), segments.map((s) => s.join(' ')).join('\n'));
    if (tainted) writeFileSync(join(dir, name, 'tainted'), '');
  };
  const seekRun = (dir, name, seconds) => writeRun(dir, name, {
    launch: 50, exit: null,
    segments: [['original', 3, 50 + seconds - 0.1], ['352p', 3, 50 + seconds]],
  });
  const lines = (fn) => {
    const out = [];
    const code = fn((text) => out.push(text));
    return { code, text: out.join('\n') };
  };
  const setup = (name, cSpeed, { cTainted = false, seekC = 1.2 } = {}) => {
    const dir = join(tmp, name);
    writeFileSync(join(tmp, `${name}.json`), JSON.stringify(plans));
    mkdirSync(dir, { recursive: true });
    writeRun(dir, 'F1-c-whole', { ...uniform(cSpeed), tainted: cTainted });
    writeRun(dir, 'F1-today-whole', uniform(6.4));
    writeRun(dir, 'F1-e-whole', uniform(4.5));
    seekRun(dir, 'F1-c-seek50', seekC);
    seekRun(dir, 'F1-today-seek50', 0.8);
    return [join(tmp, `${name}.json`), dir];
  };

  test('reads plans.json and the times folders, prints the table and exits 0 on a pass', () => {
    const { code, text } = lines((out) => main(setup('pass', 4.2), out));

    assert.equal(code, 0);
    assert.match(text, /F1-c-whole\s+4\.20x\s+4\.20x/);
    assert.match(text, /F1-e-whole\s+4\.50x\s+4\.50x\s+information only/);
    assert.match(text, /F1-c-seek50\s+1\.20 s/);
    assert.match(text, /PASS\s+F1 whole-film mean: 4\.20x, bar 4\.0x/);
    assert.match(text, /Verdict: PASS/);
  });

  test('exits 1 on a failure', () => {
    const { code, text } = lines((out) => main(setup('fail', 3.5), out));

    assert.equal(code, 1);
    assert.match(text, /FAIL\s+F1 whole-film mean: 3\.50x/);
    assert.match(text, /Verdict: FAIL/);
  });

  test('a tainted run is shown as tainted with no speed, and the gate exits 3', () => {
    const { code, text } = lines((out) => main(setup('tainted', 4.2, { cTainted: true }), out));

    assert.equal(code, 3);
    assert.match(text, /F1-c-whole\s+-\s+-\s+TAINTED, no verdict/);
    assert.match(text, /NONE\s+F1 whole-film mean/);
    assert.match(text, /Verdict: INCOMPLETE/);
  });

  test('a seek tainted or incomplete is listed with its reason', () => {
    const [plansFile, dir] = setup('seekless', 4.2);
    writeFileSync(join(dir, 'F1-c-seek50', 'tainted'), '');
    rmSync(join(dir, 'F1-today-seek50', 'segments'));

    const { text } = lines((out) => main([plansFile, dir], out));

    assert.match(text, /F1-c-seek50\s+-\s+TAINTED, no verdict/);
    assert.match(text, /F1-today-seek50\s+-\s+incomplete: segment 3 of original never appeared/);
  });

  test('a wrong number of arguments or an unreadable plans.json exits 2 and says so', () => {
    const errors = [];
    const err = (text) => errors.push(text);
    writeFileSync(join(tmp, 'shape.json'), '{"films": 1}');
    writeFileSync(join(tmp, 'text.json'), 'nope');

    assert.equal(main([], () => {}, err), 2);
    assert.equal(main([join(tmp, 'absent.json'), tmp], () => {}, err), 2);
    assert.equal(main([join(tmp, 'text.json'), tmp], () => {}, err), 2);
    assert.equal(main([join(tmp, 'shape.json'), tmp], () => {}, err), 2);
    assert.match(errors[0], /usage/);
    assert.match(errors[1], /cannot read .*absent\.json/);
    assert.match(errors[3], /no "films" and "runs"/);
  });

  test('run as a command it prints to stdout and exits with the gate code', () => {
    const [plansFile, dir] = setup('cli', 4.2);
    const read = join(dirname(fileURLToPath(import.meta.url)), '../../floor-speed/read.mjs');

    const passed = execFileSync('node', [read, plansFile, dir], { encoding: 'utf8', timeout: 20_000 });
    const usage = spawnSync('node', [read], { encoding: 'utf8', timeout: 20_000 });

    assert.match(passed, /Verdict: PASS/);
    assert.equal(usage.status, 2);
    assert.match(usage.stderr, /usage/);
  });
});
