// scripts/replay/link.mjs: the shared allowance, driven with made-up milliseconds and no clock.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { createByteCounter, createLink, minuteAt, minuteRate, rateAt, rateAtMs } from '../../replay/link.mjs';

// A job of `size` bytes that records every send.
function job(size) {
  const sends = [];
  return {
    sends,
    got: () => sends.reduce((a, b) => a + b, 0),
    left() {
      return size - this.got();
    },
    send(n) {
      sends.push(n);
    },
  };
}

// A link whose rate (bits a second) the test can change.
function linkAt(bps) {
  const state = { bps };
  return { state, link: createLink(() => state.bps) };
}

describe('the allowance', () => {
  test('at 800 kbit/s, a hundred advances of 10 ms move 100,000 bytes and no more', () => {
    const { link } = linkAt(800_000);
    const a = job(10_000_000);
    link.add(a);
    for (let i = 0; i < 100; i += 1) link.advance(10);
    assert.equal(a.got(), 100_000);
    assert.equal(a.sends.length, 100);
    assert.ok(a.sends.every((n) => n === 1000));
  });

  test('one advance of a whole second moves only the 5,000 bytes that may be saved', () => {
    const { link } = linkAt(800_000);
    const a = job(10_000_000);
    link.add(a);
    link.advance(1000);
    assert.equal(a.got(), 5000); // a twentieth of a second of 100,000 bytes a second
    link.advance(1000);
    assert.equal(a.got(), 10_000);
  });

  test('on a slow link 3,000 bytes may be saved, not a twentieth of a second', () => {
    const { link } = linkAt(8000); // 1,000 bytes a second: a twentieth of a second is 50 bytes
    link.advance(10_000);
    const a = job(10_000);
    link.add(a);
    assert.equal(a.got(), 3000);
  });

  test('a rate of 0 moves nothing and forgets what was saved', () => {
    const { state, link } = linkAt(800_000);
    link.advance(10); // 1,000 bytes saved, nobody to take them
    state.bps = 0;
    link.advance(10);
    state.bps = 800_000;
    const a = job(10_000);
    link.add(a);
    assert.equal(a.got(), 0);
    link.advance(10);
    assert.equal(a.got(), 1000);
  });

  test('a job on a dead link gets nothing however many advances', () => {
    const { link } = linkAt(0);
    const a = job(10_000);
    link.add(a);
    for (let i = 0; i < 50; i += 1) link.advance(1000);
    assert.equal(a.got(), 0);
    assert.equal(link.size(), 1);
  });

  test('one send is at most 64 KB', () => {
    const { link } = linkAt(800_000_000); // 100 MB a second: 5,000,000 bytes may be saved
    const a = job(100_000_000);
    link.add(a);
    link.advance(1000);
    assert.equal(a.sends[0], 65536);
    assert.equal(Math.max(...a.sends), 65536);
    assert.equal(a.sends.length, 77);
    assert.equal(a.got(), 5_000_000);
  });
});

describe('sharing', () => {
  test('two jobs sharing 1,001 bytes get 501 and 500, the odd byte to the first', () => {
    const { link } = linkAt(8_008_000); // 1,001,000 bytes a second: one millisecond is 1,001 bytes
    const a = job(10_000);
    const b = job(10_000);
    link.add(a);
    link.add(b);
    link.advance(1);
    assert.equal(a.got(), 501);
    assert.equal(b.got(), 500);
  });

  test('a job that needs little leaves the rest to the other', () => {
    const { link } = linkAt(8_000_000); // 1,000 bytes a millisecond
    const small = job(100);
    const big = job(10_000);
    link.add(small);
    link.add(big);
    link.advance(1);
    assert.equal(small.got(), 100);
    assert.equal(big.got(), 900);
    assert.equal(link.size(), 1);
  });

  test('three jobs share equally, a round at a time', () => {
    const { link } = linkAt(8_000_000);
    const jobs = [job(10_000), job(10_000), job(10_000)];
    for (const j of jobs) link.add(j);
    link.advance(1);
    assert.deepEqual(jobs.map((j) => j.got()), [334, 333, 333]);
  });
});

describe('jobs', () => {
  test('a job added to a link with something saved is served at once', () => {
    const { link } = linkAt(800_000);
    link.advance(1000); // 5,000 bytes saved
    const a = job(20_000);
    link.add(a);
    assert.equal(a.got(), 5000);
  });

  test('a finished job leaves the link', () => {
    const { link } = linkAt(800_000);
    link.advance(1000);
    const a = job(1500);
    link.add(a);
    assert.equal(a.got(), 1500);
    assert.equal(link.size(), 0);
    link.advance(1000);
    assert.equal(a.got(), 1500);
  });

  test('a removed job gets nothing more', () => {
    const { link } = linkAt(800_000);
    const kept = job(10_000);
    const removed = job(10_000);
    link.add(kept);
    link.add(removed);
    assert.equal(link.size(), 2);
    link.remove(removed);
    assert.equal(link.size(), 1);
    link.advance(10);
    assert.equal(removed.got(), 0);
    assert.equal(kept.got(), 1000);
  });

  test('removing a job that is not there is harmless', () => {
    const { link } = linkAt(800_000);
    link.remove(job(10));
    assert.equal(link.size(), 0);
  });

  test('a job that closed itself (nothing left) is dropped without being sent anything', () => {
    const { link } = linkAt(800_000);
    link.advance(1000);
    const closed = job(0);
    const live = job(1000);
    link.add(closed);
    link.add(live);
    assert.deepEqual(closed.sends, []);
    assert.equal(live.got(), 1000);
    assert.equal(link.size(), 0);
  });
});

describe('whenAlive', () => {
  test('runs at once on a live link', () => {
    const { link } = linkAt(1000);
    let calls = 0;
    link.whenAlive(() => {
      calls += 1;
    });
    assert.equal(calls, 1);
  });

  test('on a dead link waits, and runs at the first advance after the rate rises', () => {
    const { state, link } = linkAt(0);
    let calls = 0;
    link.whenAlive(() => {
      calls += 1;
    });
    assert.equal(calls, 0);
    link.advance(10);
    link.advance(10);
    assert.equal(calls, 0);
    state.bps = 1000;
    assert.equal(calls, 0); // nothing happens until the link is advanced
    link.advance(10);
    assert.equal(calls, 1);
    link.advance(10);
    assert.equal(calls, 1);
  });

  test('every waiting callback runs, in the order they were added', () => {
    const { state, link } = linkAt(0);
    const order = [];
    link.whenAlive(() => order.push('a'));
    link.whenAlive(() => order.push('b'));
    link.whenAlive(() => order.push('c'));
    state.bps = 8;
    link.advance(10);
    assert.deepEqual(order, ['a', 'b', 'c']);
  });

  test('a cancelled callback never runs, and the others still do', () => {
    const { state, link } = linkAt(0);
    const order = [];
    const cancel = link.whenAlive(() => order.push('a'));
    link.whenAlive(() => order.push('b'));
    cancel();
    state.bps = 8;
    link.advance(10);
    assert.deepEqual(order, ['b']);
  });
});

describe('minuteAt', () => {
  test('is the start minute until 60,000 ms have passed, then one more', () => {
    assert.equal(minuteAt(5, 0), 5);
    assert.equal(minuteAt(5, 59_999), 5);
    assert.equal(minuteAt(5, 60_000), 6);
    assert.equal(minuteAt(24, 180_000), 27);
    assert.equal(minuteAt(0, 119_999), 1);
  });
});

describe('rateAt', () => {
  const trace = [100, 200, 300];

  test('is the trace\'s figure inside it and at its last minute', () => {
    assert.equal(rateAt(trace, 0), 100);
    assert.equal(rateAt(trace, 1), 200);
    assert.equal(rateAt(trace, 2), 300);
  });

  test('is the last figure past the end of the trace', () => {
    assert.equal(rateAt(trace, 3), 300);
    assert.equal(rateAt(trace, 500), 300);
  });

  test('is 0 for a minute with no figure', () => {
    assert.equal(rateAt([100, undefined, 300], 1), 0);
    assert.equal(rateAt([], 0), 0);
    assert.equal(rateAt(trace, -1), 0);
  });
});

describe('rateAtMs and minuteRate', () => {
  const minutes = [100, 200, 300];
  const seconds = { stepMs: 1000, rates: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120, 130] };

  test('a minute trace is read as rateAt reads it from the start minute and the time since', () => {
    for (const [start, ms] of [[0, 0], [0, 59_999], [0, 60_000], [1, 0], [1, 60_000], [2, 600_000], [0, 119_999]]) {
      assert.equal(rateAtMs(minutes, start, ms), rateAt(minutes, minuteAt(start, ms)), `${start} ${ms}`);
    }
    assert.equal(rateAtMs([100, undefined, 300], 1, 0), 0);
  });

  test('a stepped trace changes at each step: 999 ms is the first figure, 1,000 ms the second', () => {
    assert.equal(rateAtMs(seconds, 0, 0), 10);
    assert.equal(rateAtMs(seconds, 0, 999), 10);
    assert.equal(rateAtMs(seconds, 0, 1000), 20);
    assert.equal(rateAtMs(seconds, 0, 12_999), 130);
  });

  test('a stepped trace starts the run\'s minutes where the start minute says, and holds its last figure past the end', () => {
    const long = { stepMs: 1000, rates: Array.from({ length: 180 }, (_, i) => i) };
    assert.equal(rateAtMs(long, 1, 0), 60);
    assert.equal(rateAtMs(long, 1, 5000), 65);
    assert.equal(rateAtMs(long, 1, 59_999), 119);
    assert.equal(rateAtMs(long, 1, 60_000), 120);
    assert.equal(rateAtMs(long, 0, 10_000_000), 179);
    assert.equal(rateAtMs({ stepMs: 1000, rates: [] }, 0, 0), 0);
    assert.equal(rateAtMs(long, -1, 0), 0);
  });

  test('a minute\'s figure for a table is a minute trace\'s own, or a stepped trace\'s mean over that minute', () => {
    assert.equal(minuteRate(minutes, 1), 200);
    assert.equal(minuteRate(minutes, 9), 300);
    const long = { stepMs: 1000, rates: [...new Array(60).fill(100), ...new Array(30).fill(10).map((v, i) => (i % 2 ? 11 : 10))] };
    assert.equal(minuteRate(long, 0), 100);
    assert.equal(minuteRate(long, 1), 11); // 15 x 10 and 15 x 11, rounded
    assert.equal(minuteRate(long, 5), 11); // past the end: the last figure
    assert.equal(minuteRate({ stepMs: 1000, rates: [] }, 0), 0);
  });
});

describe('createByteCounter', () => {
  test('nothing counted is an empty list', () => {
    assert.deepEqual(createByteCounter().list(), []);
  });

  test('59,999 ms is in minute 0 and 60,000 ms is in minute 1', () => {
    const counter = createByteCounter();
    counter.add(59999, 5);
    counter.add(60000, 7);
    assert.deepEqual(counter.list(), [5, 7]);
  });

  test('bytes in the same minute add up, and 0 ms is the start of minute 0', () => {
    const counter = createByteCounter();
    counter.add(0, 100);
    counter.add(30000, 200);
    counter.add(59999, 1);
    assert.deepEqual(counter.list(), [301]);
  });

  test('minutes in between with nothing sent are 0, not missing', () => {
    const counter = createByteCounter();
    counter.add(10, 5);
    counter.add(4 * 60000 + 1, 9);
    assert.deepEqual(counter.list(), [5, 0, 0, 0, 9]);
  });

  test('a time that is not usable, or bytes that are not above 0, are ignored', () => {
    const counter = createByteCounter();
    for (const ms of [null, undefined, NaN, Infinity, -1, '5']) counter.add(ms, 10);
    for (const bytes of [0, -5, NaN, undefined]) counter.add(0, bytes);
    assert.deepEqual(counter.list(), []);
  });

  test('list() is a copy: changing it does not change what is counted', () => {
    const counter = createByteCounter();
    counter.add(0, 5);
    counter.list()[0] = 99;
    assert.deepEqual(counter.list(), [5]);
  });
});
