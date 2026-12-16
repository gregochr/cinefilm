// scripts/replay/fragments.mjs: the per-second trace of a viewer run's segment log, every figure made up.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { GAP_S, TRACE_FILE, fragmentTrace, readFragments, writeTrace } from '../../replay/fragments.mjs';

const tmp = mkdtempSync(join(tmpdir(), 'fragments-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

const T0 = 1_800_000_000_000; // an invented wall clock, in ms since 1970
// A fragment that arrived: `bytes` over `totalMs`, starting `at` ms into the run.
const frag = (at, totalMs, bytes, more = {}) => ({
  rung: '480p', file: 'a.ts', status: 200, bytes, startMs: T0 + at, ttfbMs: 50, totalMs, failed: false, canceled: false, ...more,
});
// 125,000 bytes is 1,000 kbit.
const KBIT = 125;

describe('fragmentTrace: one figure a second', () => {
  test('a fragment\'s bytes are spread evenly over its own load window, to the kbit/s of each second', () => {
    const { trace } = fragmentTrace([frag(0, 4000, 4000 * KBIT)]);
    assert.deepEqual(trace, { stepMs: 1000, rates: [1000, 1000, 1000, 1000] });
  });

  test('the run\'s clock starts at the first fragment, however the log is ordered, and the first second is its start', () => {
    const { trace } = fragmentTrace([frag(6000, 1000, 3000 * KBIT), frag(3000, 2000, 2000 * KBIT)]);
    assert.deepEqual(trace.rates, [1000, 1000, 1000, 3000]); // the third second is idle: it takes the one before it
  });

  test('a window that starts and ends inside a second adds its share to that second only', () => {
    const { trace } = fragmentTrace([frag(0, 500, 500 * KBIT), frag(500, 500, 1500 * KBIT)]);
    assert.deepEqual(trace.rates, [2000]);
  });

  test('a window across a second boundary is split by the time on each side, and a second is the rate over the time it was loading', () => {
    // The second fragment (1,000 kbit over 1 s, from 0.5 s) puts 500 kbit in each second; the second second is loading for
    // half of it only, so its rate is 500 kbit over 0.5 s, not 500 kbit/s.
    const { trace } = fragmentTrace([frag(0, 1000, 1000 * KBIT), frag(500, 1000, 1000 * KBIT)]);
    assert.deepEqual(trace.rates, [1500, 1000]);
  });

  test('a fragment ending a sliver into a second gives that second its own rate, not a dilution of it', () => {
    // 2,000.04 ms at 1,000 kbit/s: the third second holds 0.04 ms of it. Then 3 s with nothing loading, then a fragment.
    const { trace } = fragmentTrace([frag(0, 2000.04, 2000.04 * KBIT), frag(5000, 1000, 400 * KBIT)]);
    assert.deepEqual(trace.rates, [1000, 1000, 1000, 1000, 1000, 400]);
  });

  test('a loaded second never rounds to 0', () => {
    const { trace } = fragmentTrace([frag(0, 2000, 10), frag(5000, 1000, 400 * KBIT)]); // 10 bytes in 2 s: 0.04 kbit/s
    assert.deepEqual(trace.rates, [1, 1, 1, 1, 1, 400]);
  });

  test('idle seconds take the summed rate of everything in flight when the last fragment ended, not the last second\'s average', () => {
    // A (0 to 2 s, 1,000 kbit/s) and B (0 to 2 s, 2,000 kbit/s) end together: the idle seconds are 3,000 kbit/s.
    const together = fragmentTrace([frag(0, 2000, 2000 * KBIT), frag(0, 2000, 4000 * KBIT), frag(5000, 1000, 400 * KBIT)]);
    assert.deepEqual(together.trace.rates, [3000, 3000, 3000, 3000, 3000, 400]);
    // B ends first, at 1 s: A's rate at the end of the last to end (A, at 3 s) is its own, 1,000 kbit/s.
    const apart = fragmentTrace([frag(0, 3000, 3000 * KBIT), frag(0, 1000, 2000 * KBIT), frag(6000, 1000, 400 * KBIT)]);
    assert.deepEqual(apart.trace.rates, [3000, 1000, 1000, 1000, 1000, 1000, 400]);
  });

  test('fragments loading at once are summed in the seconds they share', () => {
    const { trace } = fragmentTrace([frag(0, 2000, 2000 * KBIT), frag(0, 2000, 4000 * KBIT)]);
    assert.deepEqual(trace.rates, [3000, 3000]);
  });

  test('one slow fragment among fast ones shows as low seconds, which a minute\'s median would hide', () => {
    // Four fragments of 187,500 bytes in 1 s each (1,500 kbit/s), then one of 700,000 bytes in 25 s: 5,600 kbit over 25 s
    // is 224 kbit/s, for each of its 25 seconds.
    const fast = [0, 1, 2, 3].map((i) => frag(i * 1000, 1000, 187_500));
    const slow = frag(4000, 25_000, 700_000);
    const { trace } = fragmentTrace([...fast, slow]);
    assert.deepEqual(trace.rates, [1500, 1500, 1500, 1500, ...new Array(25).fill(224)]);
  });

  test('seconds with nothing loading take the figure of the nearest loaded second before them', () => {
    const { trace } = fragmentTrace([frag(0, 1000, 800 * KBIT), frag(4000, 1000, 200 * KBIT)]);
    assert.deepEqual(trace.rates, [800, 800, 800, 800, 200]);
  });

  test('a failed, cancelled, unfinished, non-2xx, empty or untimed entry is not a fragment, and cannot start the clock', () => {
    const bad = [
      frag(0, 1000, 1000 * KBIT, { failed: true }),
      frag(0, 1000, 1000 * KBIT, { canceled: true }),
      frag(0, null, null, { unfinished: true }),
      frag(0, 1000, 1000 * KBIT, { status: 503 }),
      frag(0, 1000, 0),
      frag(0, 0, 1000 * KBIT),
      frag(0, 1000, 1000 * KBIT, { startMs: null }),
      null,
      'text',
    ];
    const out = fragmentTrace([...bad, frag(10_000, 1000, 600 * KBIT)]);
    assert.deepEqual(out.trace.rates, [600]);
    assert.equal(out.fragments, 1);
  });

  test('a log with no fragment that arrived is refused', () => {
    assert.throws(() => fragmentTrace([]), { message: 'no fragment in the file arrived: nothing to pace the link by' });
    assert.throws(() => fragmentTrace([frag(0, 1000, 1000, { failed: true })]), { message: /no fragment/ });
  });

  test('a run over a day long is refused', () => {
    assert.throws(() => fragmentTrace([frag(0, 1000, 1000), frag(86_400_000, 2000, 1000)], [], { gapS: 1e9 }), {
      message: 'the fragments span more than a day: the file is damaged',
    });
  });
});

describe('fragmentTrace: a gap ends the trace', () => {
  const run = [frag(0, 1000, 500 * KBIT), frag(1000, 1000, 700 * KBIT)];

  test('120 s with no fragment and no sample is not a gap, 120.001 s is', () => {
    assert.equal(GAP_S, 120);
    const within = fragmentTrace([...run, frag(1999 + 120_000, 1000, 100 * KBIT)]);
    assert.equal(within.stoppedAtS, null);
    assert.equal(within.trace.rates.length, 123);
    const over = fragmentTrace([...run, frag(2001 + 120_000, 1000, 100 * KBIT)]);
    assert.equal(over.stoppedAtS, 2);
    assert.deepEqual(over.trace.rates, [500, 700]);
    assert.equal(over.fragments, 2);
  });

  test('a viewer sample inside the quiet keeps it from being a gap', () => {
    const late = frag(300_000, 1000, 100 * KBIT);
    assert.equal(fragmentTrace([...run, late]).stoppedAtS, 2);
    const samples = [];
    for (let at = 5000; at < 300_000; at += 5000) samples.push(T0 + at);
    const kept = fragmentTrace([...run, late], samples);
    assert.equal(kept.stoppedAtS, null);
    assert.equal(kept.trace.rates.length, 301);
  });

  test('a fragment that hangs longer than the gap is loading the whole time, not a gap', () => {
    const out = fragmentTrace([frag(0, 200_000, 100 * KBIT)]);
    assert.equal(out.stoppedAtS, null);
    assert.equal(out.trace.rates.length, 200);
  });

  test('a failed fragment counts as the player being busy, a sample before the first fragment does not matter', () => {
    const out = fragmentTrace([...run, frag(100_000, 1000, 0, { failed: true, totalMs: 1000 }), frag(200_000, 1000, 100 * KBIT)], [T0 - 500_000]);
    assert.equal(out.stoppedAtS, null);
  });

  test('says which second it stopped at, and the trace runs to it: the end of what came before the gap', () => {
    const out = fragmentTrace([frag(0, 1500, 1500 * KBIT), frag(400_000, 1000, 100 * KBIT)]);
    assert.equal(out.stoppedAtS, 2);
    assert.equal(out.trace.rates.length, out.stoppedAtS);
    assert.deepEqual(out.trace.rates, [1000, 1000]); // the second's rate is its loaded half second's
  });

  test('a stop made by samples running out is reached by idle seconds at the last fragment\'s rate', () => {
    const out = fragmentTrace([frag(0, 1000, 500 * KBIT), frag(400_000, 1000, 100 * KBIT)], [T0 + 100_000, T0 + 200_000]);
    assert.equal(out.stoppedAtS, 200);
    assert.equal(out.trace.rates.length, 200);
    assert.ok(out.trace.rates.every((rate) => rate === 500));
  });
});

describe('readFragments', () => {
  const write = (name, value) => {
    const dir = mkdtempSync(join(tmp, `${name}-`));
    writeFileSync(join(dir, 'segments.json'), typeof value === 'string' ? value : JSON.stringify(value));
    return dir;
  };

  test('reads segments.json and says what it made, with a note that no samples.json was beside it', () => {
    const dir = write('plain', { cap: 20000, segments: [frag(0, 2000, 2000 * KBIT)] });
    const { trace, notes } = readFragments(join(dir, 'segments.json'));
    assert.deepEqual(trace.rates, [1000, 1000]);
    assert.deepEqual(notes, [
      'the link follows 1 fragments over 2 s',
      'no samples.json beside it: a gap is read from the fragments alone',
    ]);
  });

  test('reads the samples.json beside it for the gap rule, and says when a gap ended the trace', () => {
    const dir = write('with', { segments: [frag(0, 1000, 500 * KBIT), frag(400_000, 1000, 500 * KBIT)] });
    writeFileSync(join(dir, 'samples.json'), JSON.stringify([{ at: T0 + 100_000 }, { at: T0 + 200_000 }, { at: null }, 7]));
    const { trace, notes } = readFragments(join(dir, 'segments.json'));
    assert.equal(trace.rates.length, 200); // it runs to the second the note names
    assert.equal(notes[0], 'the link follows 1 fragments over 200 s');
    assert.equal(notes.length, 2);
    assert.match(notes[1], /^the trace stops at run second 200: a gap of more than 120 s with no fragment and no sample/);
  });

  test('a samples.json that is not a list is ignored, as is no file', () => {
    const dir = write('odd', { segments: [frag(0, 1000, 500 * KBIT)] });
    writeFileSync(join(dir, 'samples.json'), '{}');
    assert.equal(readFragments(join(dir, 'segments.json')).trace.rates.length, 1);
  });

  test('refuses a file that is not JSON, or has no list of segments, without saying what is in it', () => {
    assert.throws(() => readFragments(join(write('junk', 'SECRET{'), 'segments.json')), { message: '--fragments cannot be read as JSON' });
    assert.throws(() => readFragments(join(tmp, 'not-there.json')), { message: '--fragments cannot be read as JSON' });
    for (const value of [[], null, { segments: 'x' }, { other: [] }]) {
      assert.throws(() => readFragments(join(write('shape', value), 'segments.json')), {
        message: '--fragments must be a viewer run\'s segments.json: a list under "segments"',
      });
    }
    const dir = write('badsamples', { segments: [frag(0, 1000, 500 * KBIT)] });
    writeFileSync(join(dir, 'samples.json'), 'SECRET{');
    assert.throws(() => readFragments(join(dir, 'segments.json')), { message: 'the samples.json beside --fragments cannot be read as JSON' });
  });
});

describe('writeTrace', () => {
  const stepped = { stepMs: 1000, rates: [100, 200] };

  test('keeps a per-second trace as trace.json, and a per-minute run of the same folder removes it', () => {
    const dir = mkdtempSync(join(tmp, 'trace-'));
    writeTrace(dir, stepped);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, TRACE_FILE), 'utf8')), stepped);
    writeTrace(dir, [600, 700]);
    assert.equal(existsSync(join(dir, TRACE_FILE)), false);
    writeTrace(dir, [600, 700]); // nothing there: no error
  });
});
