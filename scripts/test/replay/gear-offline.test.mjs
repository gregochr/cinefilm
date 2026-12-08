// scripts/replay/gear-offline.mjs: the gear run over a segments.json with the player's own link estimate. The files here
// are made up (invented minutes and speeds, no place, time of day or journey); the gear's own rules are tested in
// frontend/src/player.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { formatMinute, offlineGear, parseArgs, readSegments, run } from '../../replay/gear-offline.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROGRAM = join(HERE, '..', '..', 'replay', 'gear-offline.mjs');
const tmp = mkdtempSync(join(tmpdir(), 'gear-offline-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

const T0 = 1e12;
// A finished 2xx download: 500,000 bytes in 2.2 s, the first byte after 0.2 s (2,000 kbit/s over a 2 s transfer).
const segment = (startMs, more = {}) => ({
  rung: '480p', file: 'seg-1.ts', status: 200, bytes: 500000, startMs, ttfbMs: 200, totalMs: 2200,
  failed: false, canceled: false, unfinished: false, ...more,
});
const failed500 = (startMs) => segment(startMs, { status: 500, bytes: null, ttfbMs: null, totalMs: 1000 });
const fileOf = (segments) => JSON.stringify({ segments });
// `count` downloads of `kbps`, 2 s long with the first byte after 0.1 s, one every 9 s.
const steady = (kbps, count) => Array.from({ length: count }, (_, i) => segment(T0 + i * 9000, {
  bytes: (kbps * 2000) / 8, totalMs: 2000, ttfbMs: 100,
}));

describe('readSegments: each download as an attempt of the player\'s link estimate', () => {
  const one = (more) => readSegments(fileOf([segment(T0, more)]));

  test('a 2xx is completed: wait to the first byte, the rest transfer, bytes on the wire', () => {
    assert.deepEqual(one(), [{
      startMs: T0, endMs: T0 + 2200, waitS: 0.2, transferS: 2, bytes: 500000, cause: 'completed', rung: '480p', firstMs: 200,
    }]);
  });

  test('no first-byte time is no wait; one past the total is the whole time as wait; one under 0 is no wait', () => {
    assert.deepEqual([one({ ttfbMs: null })[0].waitS, one({ ttfbMs: null })[0].transferS], [0, 2.2]);
    assert.deepEqual([one({ ttfbMs: 5000 })[0].waitS, one({ ttfbMs: 5000 })[0].transferS], [2.2, 0]);
    assert.deepEqual([one({ ttfbMs: -5 })[0].waitS, one({ ttfbMs: -5 })[0].transferS], [0, 2.2]);
  });

  test('a failed download that was not cancelled, and any non-2xx answer but a 503, is a failure: 0 bytes, its time as wait', () => {
    const failure = { startMs: T0, endMs: T0 + 1000, waitS: 1, transferS: 0, bytes: 0, cause: 'failure', rung: '480p', firstMs: null };
    assert.deepEqual(one({ failed: true, status: null, bytes: null, ttfbMs: null, totalMs: 1000 }), [failure]);
    for (const status of [300, 404, 500, 502, 599]) assert.deepEqual(one({ status, totalMs: 1000 }), [failure], String(status));
  });

  test('a cancelled download is a timeout of 0 bytes: the wait is the time to the first byte, else the whole time', () => {
    const timeout = (waitS, transferS, firstMs) => [{
      startMs: T0, endMs: T0 + 2200, waitS, transferS, bytes: 0, cause: 'timeout', rung: '480p', firstMs,
    }];
    assert.deepEqual(one({ canceled: true, status: null, bytes: null, ttfbMs: null }), timeout(2.2, 0, null));
    assert.deepEqual(one({ canceled: true, status: null, bytes: null, ttfbMs: 200 }), timeout(0.2, 2, 200));
    assert.deepEqual(one({ canceled: true, status: null, bytes: null, ttfbMs: 9000 }), timeout(2.2, 0, 2200));
    assert.deepEqual(one({ canceled: true, status: null, bytes: null, ttfbMs: 0 }), timeout(0, 2.2, 0));
  });

  test('an unfinished download is running to the file\'s end: it has no end and nothing was received', () => {
    assert.deepEqual(one({ unfinished: true, status: null, bytes: null, totalMs: null, ttfbMs: 300 }), [{
      startMs: T0, endMs: Infinity, waitS: 0, transferS: 0, bytes: 0, cause: 'unfinished', rung: '480p', firstMs: 300,
    }]);
    assert.equal(one({ unfinished: true, ttfbMs: null })[0].firstMs, null);
  });

  test('a 503, a status that is not an answer, no bytes, no time and no start are left out', () => {
    for (const more of [
      { status: 503 }, { status: 199 }, { status: 600 }, { status: null }, { bytes: null }, { bytes: 0 }, { totalMs: 0 },
      { totalMs: null }, { startMs: null }, { canceled: true, totalMs: 0 },
    ]) assert.deepEqual(one(more), [], JSON.stringify(more));
    assert.deepEqual(readSegments(fileOf([null, 5, 'x'])), []);
  });

  test('2xx edges: 200 and 299 count; they are in start order whatever the file\'s', () => {
    assert.equal(one({ status: 299 }).length, 1);
    const both = readSegments(fileOf([segment(T0 + 5000), segment(T0)]));
    assert.deepEqual(both.map((a) => a.startMs), [T0, T0 + 5000]);
  });

  test('a file that is not JSON, has no segments list or too long a one is refused, with no value in the message', () => {
    assert.throws(() => readSegments('{nope secret-value'), { message: 'the segments file cannot be read as JSON' });
    const message = 'the segments file must hold a segments list of 100000 or fewer';
    assert.throws(() => readSegments('{}'), { message });
    assert.throws(() => readSegments('{"segments":"x"}'), { message });
    assert.throws(() => readSegments('null'), { message });
    assert.equal(readSegments(JSON.stringify({ segments: new Array(100000).fill(null) })).length, 0);
    assert.throws(() => readSegments(JSON.stringify({ segments: new Array(100001).fill(null) })), { message });
  });
});

describe('offlineGear: the player\'s own estimate on the real attempts', () => {
  test('a minute with one 2xx and five failures: B is the one transfer x 0.8, W the mean wait x 1.25', () => {
    const rows = offlineGear(readSegments(fileOf([segment(T0), ...[1, 2, 3, 4, 5].map((i) => failed500(T0 + i * 5000))])));
    assert.equal(rows.length, 1);
    // 500,000 bytes over 2 s is 2,000 kbit/s, x 0.8; waits (0.2 + 5 x 1) / 6 s, x 1.25
    for (const id of ['240p', '360p', '480p']) {
      assert.deepEqual(rows[0].links[id], { waitS: (5.2 / 6) * 1.25, kbps: 1600, source: 'long' }, id);
    }
    assert.equal(rows[0].stall, false);
  });

  test('an attempt that spans two minutes is read while it runs, and counted whole in the minute it ends in', () => {
    const rows = offlineGear(readSegments(fileOf([segment(T0, { totalMs: 70000, ttfbMs: 1000, bytes: 3000000 })])));
    assert.deepEqual(rows.map((r) => r.minute), [0, 1]);
    // in flight at 55 s: a 1 s wait, then 54 of its 69 s of transfer and the same share of its bytes (278.26 = x 0.8)
    const spanning = { waitS: 1.25, kbps: 278.26086956521743, source: 'long' };
    assert.deepEqual(rows[0].links['240p'], spanning);
    assert.deepEqual(rows[1].links['240p'], spanning);
    // it is recorded only when it ends: no minute holds a figure for the rung it was asked at before that
    assert.equal(rows[0].real['480p'], null);
    assert.deepEqual(rows[1].real['480p'].long, { waitS: 1.25, kbps: 278.26086956521743 });
  });

  test('a run of cancelled downloads is a run of timeouts: a slump, K at its top and stalls, as failures would be', () => {
    const ok = (t) => segment(t, { bytes: 500000, ttfbMs: 100, totalMs: 2000 });
    const cancelled = (t) => segment(t, { status: null, bytes: null, ttfbMs: null, totalMs: 19000, canceled: true });
    const list = [
      ...Array.from({ length: 20 }, (_, i) => ok(T0 + i * 9000)),
      ...Array.from({ length: 36 }, (_, i) => cancelled(T0 + 180000 + i * 20000)),
      ok(T0 + 180000 + 36 * 20000 + 1000),
    ];
    const rows = offlineGear(readSegments(fileOf(list)), { holdS: 120 });
    assert.equal(rows.length, 16);
    assert.deepEqual(rows.map((r) => r.stall), [...new Array(6).fill(false), ...new Array(10).fill(true)]);
    assert.deepEqual(rows.slice(6).map((r) => [r.kS, Math.round(r.hS)]), new Array(10).fill([240, 0]).map((x, i) => (i === 9 ? [240, 16] : x)));
    assert.deepEqual(rows[4].kS, 180);
    assert.deepEqual(rows[8].played, {});
    assert.deepEqual(rows[8].links['240p'], { waitS: 23.25, kbps: 0, source: 'mid' });
  });

  test('nothing is bought through a dead gap, and a step\'s leftover is a fragment at most: the first minute after it is not a burst', () => {
    const good = (t) => segment(t, { bytes: 150000, ttfbMs: 100, totalMs: 2000 }); // 600 kbit/s
    const bad = (t) => segment(t, { status: 500, bytes: null, ttfbMs: null, totalMs: 4000 });
    const list = [
      ...Array.from({ length: 10 }, (_, i) => good(T0 + i * 9000)),
      ...Array.from({ length: 96 }, (_, i) => bad(T0 + 90000 + i * 5000)),
      ...Array.from({ length: 12 }, (_, i) => good(T0 + 570000 + i * 9000)),
    ];
    const rows = offlineGear(readSegments(fileOf(list)), { holdS: 60 });
    assert.deepEqual(rows.slice(3, 9).map((r) => [r.stall, r.played]), new Array(6).fill([true, {}]));
    assert.deepEqual([rows[9].played, Math.round(rows[9].hS)], [{ '240p': 32 }, 10]); // a burst would be 504 s, to the depth
    assert.deepEqual(rows[10].played, { '240p': 88 });
  });

  test('a download hanging for two minutes drops Now and stops the fetching before it ends', () => {
    const good = (t) => segment(t, { bytes: 750000, ttfbMs: 100, totalMs: 2000 }); // 3,000 kbit/s
    const hang = segment(T0 + 90000, { bytes: 100000, ttfbMs: null, totalMs: 120000 });
    const list = [...Array.from({ length: 10 }, (_, i) => good(T0 + i * 9000)), hang, ...Array.from({ length: 6 }, (_, i) => good(T0 + 230000 + i * 9000))];
    const rows = offlineGear(readSegments(fileOf(list)), { holdS: 60 });
    assert.deepEqual(rows[2].played, {}); // minute 2 is wholly inside the hang (90 s to 210 s)
    assert.equal(Math.round(rows[2].hS), 88);
    assert.equal(rows[1].links['480p'].kbps < rows[0].links['480p'].kbps, true);
  });

  test('each rung\'s Long and Mid come from the downloads made at that rung alone', () => {
    // 480p: 60 downloads at 1,000 kbit/s then 60 at 4,000 (Mid holds the newest 180 s of active time: 90 of them);
    // 240p: 20 at 700. Every download is 2 s with the first byte after 0.1 s: a 1.9 s transfer.
    const at = (i, kbps, rung) => segment(T0 + i * 3000, { rung, bytes: (kbps * 2000) / 8, ttfbMs: 100, totalMs: 2000 });
    const list = [
      ...Array.from({ length: 120 }, (_, i) => at(i, i < 60 ? 1000 : 4000, '480p')),
      ...Array.from({ length: 20 }, (_, i) => ({ ...at(i, 700, '240p'), startMs: T0 + i * 3000 + 1000 })),
    ];
    const last = offlineGear(readSegments(fileOf(list))).at(-1);
    const kbps = (bytes, n) => (bytes * 8 * 0.8) / 1000 / (n * 1.9);
    const near = (actual, expected) => {
      assert.equal(Object.keys(actual).length, 2);
      assert.ok(Math.abs(actual.waitS - expected.waitS) < 1e-9 && Math.abs(actual.kbps - expected.kbps) < 1e-6, JSON.stringify(actual));
    };
    near(last.real['480p'].long, { waitS: 0.125, kbps: kbps(60 * 250000 + 60 * 1000000, 120) });
    near(last.real['480p'].mid, { waitS: 0.125, kbps: kbps(30 * 250000 + 60 * 1000000, 90) });
    near(last.real['240p'].long, { waitS: 0.125, kbps: kbps(20 * 175000, 20) });
    near(last.real['240p'].mid, { waitS: 0.125, kbps: kbps(20 * 175000, 20) });
    assert.equal(last.real['360p'], null);
  });

  test('the band keeps the pair in force after a rise: 1,500 then 2,500 kbit/s plays 360p and 480p whole, never 480p alone', () => {
    const rate = (i) => (i < 10 ? 1500 : 2500);
    const list = Array.from({ length: 30 }, (_, i) => segment(T0 + i * 9000, { bytes: (rate(i) * 2000) / 8, ttfbMs: 100, totalMs: 2000 }));
    const rows = offlineGear(readSegments(fileOf(list)), { holdS: 300 });
    assert.deepEqual(rows.slice(1).map((r) => r.plan), new Array(4).fill({ a: '360p', b: '480p', f: 1 }));
  });

  test('a slow but positive spell does not leave a burst: the first minute after it buys 40 s of film, not the 72 s a leftover would', () => {
    const at = (t, kbps) => segment(t, { bytes: (kbps * 2000) / 8, ttfbMs: 100, totalMs: 2000 });
    const list = [
      ...Array.from({ length: 10 }, (_, i) => at(T0 + i * 9000, 600)),
      ...Array.from({ length: 96 }, (_, i) => at(T0 + 90000 + i * 5000, 8)), // 8 kbit/s for 8 minutes
      ...Array.from({ length: 12 }, (_, i) => at(T0 + 570000 + i * 9000, 600)),
    ];
    const rows = offlineGear(readSegments(fileOf(list)), { holdS: 60 });
    assert.deepEqual(rows[9].played, { '240p': 40 });
    assert.equal(rows[9].hS, 11);
    assert.deepEqual(rows[10].played, { '240p': 88 });
  });

  test('a cancelled download after its first byte leaves its rung\'s B at the completed fragments\': its wait only is counted', () => {
    const fragments = Array.from({ length: 10 }, (_, i) => segment(T0 + i * 3000, { bytes: 250000, ttfbMs: 100, totalMs: 2000 }));
    const cancelled = segment(T0 + 40000, { status: null, bytes: null, ttfbMs: 1200, totalMs: 15000, canceled: true });
    const without = offlineGear(readSegments(fileOf(fragments))).at(-1);
    const withCancelled = offlineGear(readSegments(fileOf([...fragments, cancelled]))).at(-1);
    // 250,000 bytes over a 1.9 s transfer is 1,052.6 kbit/s, x 0.8
    // the mean wait counts all eleven downloads: ten of 0.1 s and the cancelled one's 1.2 s, x 1.25
    const expected = { waitS: ((10 * 0.1 + 1.2) / 11) * 1.25, kbps: (250000 * 8 * 0.8) / 1000 / 1.9 };
    for (const window of ['long', 'mid']) {
      assert.ok(Math.abs(withCancelled.real['480p'][window].kbps - expected.kbps) < 1e-6, window);
      assert.ok(Math.abs(withCancelled.real['480p'][window].waitS - expected.waitS) < 1e-9, window);
      assert.ok(Math.abs(without.real['480p'][window].kbps - expected.kbps) < 1e-6, window);
      assert.ok(Math.abs(without.real['480p'][window].waitS - 0.125) < 1e-9, window);
    }
    // the gear's own estimate keeps the cautious timeout: 13.8 s of transfer (15 s less the 1.2 s wait) with no bytes takes B to 19 / 32.8 of it
    const ratio = withCancelled.links['480p'].kbps / without.links['480p'].kbps;
    assert.ok(Math.abs(ratio - 19 / 32.8) < 1e-6, String(ratio));
  });

  test('the film left advances as it is watched: nothing is fetched past the film\'s end, and the run ends with it', () => {
    // Codex's case: a 1 s film and nothing in hand. 1 s is fetched (the last fragment is the 1 s that is left), not 284.
    const rows = offlineGear(readSegments(fileOf(steady(6000, 8))), { holdS: 0, filmLeftS: 1 });
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0].played, { '240p': 1 });
    // it stood still for the whole first step (nothing to play and the film not over: 5 s), and then for the first fragment's
    // wait on the link as the estimate reads it: 0.1 s x 1.25, and 4 s of 339 kbit/s over 6,000 kbit/s x 0.8 of a 1.9 s
    // transfer. Once that 1 s of film has been played the rest of the step is after the film's end: not a stall.
    const bytesPerS = ((6000 * 2000) / 8 / 1.9) * 8 / 1000;
    assert.ok(Math.abs(rows[0].stalledS - (5 + 0.125 + (4 * 339) / (bytesPerS * 0.8))) < 1e-6, String(rows[0].stalledS));
    // a 400 s film at 1,200 kbit/s with 120 s in hand: all of it is fetched, and not a second more
    const list = readSegments(fileOf(steady(1200, 30)));
    const near = offlineGear(list, { holdS: 120, filmLeftS: 400 });
    const fetched = near.flatMap((r) => Object.values(r.played)).reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(fetched + 120 - 400) < 1e-6, String(fetched));
    // once all of it is fetched nothing more lands: no fragment of 0 s is listed
    assert.ok(near.flatMap((r) => Object.values(r.played)).every((s) => s > 1e-6));
  });

  test('a playhead that has not reached the film\'s end and has nothing to play stalls for the whole minute', () => {
    // Codex's case: two failed downloads a minute apart, nothing in hand, a 1 s film: 60 s stalled in the first minute
    const rows = offlineGear(readSegments(fileOf([failed500(T0), failed500(T0 + 60000)])), { holdS: 0, filmLeftS: 1 });
    assert.equal(rows[0].stall, true);
    assert.equal(rows[0].stalledS, 60);
  });

  test('what is fetched is exactly the film: a fragment near the depth does not lose film, and each minute\'s film adds up', () => {
    // 6,000 kbit/s is far faster than the film plays: h reaches the depth. A 900 s film with 120 s in hand.
    const rows = offlineGear(readSegments(fileOf(steady(6000, 60))), { holdS: 120, filmLeftS: 900 });
    const fetched = rows.flatMap((r) => Object.values(r.played)).reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(fetched + 120 - 900) < 1e-6, String(fetched));
    // fetching stops at the depth (480 s) and a fragment may carry h past it by less than one: the minutes' ends read
    // 260, 420, then the depth while the film is fetched (480 s ahead of the playhead), then it falls to the film's end
    assert.deepEqual(rows.map((r) => Math.round(r.hS)), [260, 420, 480, 480, 480, 480, 480, 420, 360]);
    assert.ok(Math.max(...rows.map((r) => r.hS)) >= 480 && Math.max(...rows.map((r) => r.hS)) < 484);
    // each full minute: h at its start + what it fetched - h at its end + the seconds it stood still = the 60 s it lasted
    rows.slice(0, -1).forEach((row, i) => {
      const start = i === 0 ? 120 : rows[i - 1].hS;
      const minuteFetched = Object.values(row.played).reduce((a, b) => a + b, 0);
      assert.ok(Math.abs(start + minuteFetched - row.hS + row.stalledS - 60) < 1e-6, `minute ${i}`);
    });
  });

  test('a hold longer than the film is the film: nothing is fetched and h is 0 at the end', () => {
    const rows = offlineGear(readSegments(fileOf(steady(6000, 10))), { holdS: 120, filmLeftS: 60 });
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0].played, {});
    assert.equal(rows[0].hS, 0);
    assert.equal(rows[0].stall, false);
  });

  test('the plan changes as the end approaches: the end reserve falls away and the mix climbs to 480p alone', () => {
    const list = readSegments(fileOf(steady(1200, 30)));
    // the share is a bisection's: its resolution moves a rounded percentage by a point, so each is within 1 of its value
    const share = (rows) => rows.map((r) => r.plan.f * 100);
    const within = (actual, expected) => actual.forEach((v, i) => assert.ok(Math.abs(v - expected[i]) <= 1, `${i}: ${v}`));
    const far = offlineGear(list, { holdS: 120, filmLeftS: 7200 });
    within(share(far), [14, 17, 20, 23, 24]);
    const near = offlineGear(list, { holdS: 120, filmLeftS: 400 });
    within(share(near).slice(0, 3), [51, 52, 57]);
    // the end reserve falls away: near the end the mix is 480p whole, and every minute's share is above the far film's
    assert.deepEqual(share(near).slice(3), [100, 100]);
    near.forEach((r, i) => assert.ok(r.plan.f > far[i].plan.f, `minute ${i}`));
    assert.equal(Math.round(near[3].played['480p']), 4);
    assert.equal(far[3].played['480p'], undefined);
  });

  test('a buffer that runs dry before the next fragment lands is a stall: 6 s in hand and a slow first fragment', () => {
    const one = readSegments(fileOf([segment(T0, { bytes: 300000, ttfbMs: 100, totalMs: 2000 })]));
    const [dry] = offlineGear(one, { holdS: 6 });
    assert.equal(dry.stall, true);
    assert.ok(Math.abs(dry.stalledS - 0.5) < 0.05, String(dry.stalledS));
    // the same download with 30 s in hand: the first fragment lands in time
    const [fed] = offlineGear(one, { holdS: 30 });
    assert.equal(fed.stall, false);
    assert.equal(fed.stalledS, 0);
  });

  test('with no attempt that counts there are no minutes', () => {
    assert.deepEqual(offlineGear([]), []);
  });

  const six = readSegments(fileOf(steady(6000, 8)));

  test('train rules by default: the ladder stops at 480p, K is 180 s and the pair is not above it', () => {
    const rows = offlineGear(six);
    assert.deepEqual(rows.map((r) => r.kS), [180, 180]);
    assert.deepEqual(rows.map((r) => r.plan), [{ a: '480p', b: null, f: 0 }, { a: '480p', b: null, f: 0 }]);
    assert.deepEqual(rows.map((r) => r.played), [{ '480p': 200 }, { '480p': 56 }]);
    assert.deepEqual(Object.keys(rows[0].links), ['240p', '360p', '480p']);
    assert.deepEqual(offlineGear(six, { train: true }), rows);
  });

  test('--home turns them off: the whole ladder, K from the slumps (90 s), the pair of 720p and 1080p', () => {
    const rows = offlineGear(six, { train: false });
    assert.deepEqual(rows.map((r) => r.kS), [90, 90]);
    assert.deepEqual(rows.map((r) => r.plan.a + '+' + r.plan.b), ['720p+1080p', '720p+1080p']);
    assert.deepEqual(rows.map((r) => r.played), [{ '720p': 32, '1080p': 28 }, { '1080p': 16 }]);
    assert.deepEqual(Object.keys(rows[0].links), ['240p', '360p', '480p', '720p', '1080p']);
    assert.deepEqual(rows[0].links['1080p'], { waitS: 0.12499999999999999, kbps: 5052.631578947368, source: 'long' });
  });

  test('the floor pair\'s dropped end target decides its fragments: 360p is played; without the flag 240p would be', () => {
    const rows = offlineGear(readSegments(fileOf(steady(460, 10))), { holdS: 450 });
    assert.deepEqual(rows.map((r) => r.plan.a + '+' + r.plan.b), ['240p+360p', '240p+360p']);
    assert.deepEqual(rows.map((r) => r.played), [{ '360p': 24 }, { '360p': 16 }]);
    // a shorter hold does not pass the same test at the same link
    assert.deepEqual(offlineGear(readSegments(fileOf(steady(460, 10))), { holdS: 200 }).map((r) => r.played), [{ '240p': 60 }, { '240p': 32 }]);
  });

  test('h falls a second a second and a link that gives nothing is a stall, not a stall before it', () => {
    const rows = offlineGear(readSegments(fileOf([failed500(T0), failed500(T0 + 30000), failed500(T0 + 70000)])), { holdS: 20 });
    assert.deepEqual(rows.map((r) => r.stall), [true, true]);
    assert.deepEqual(rows.map((r) => r.hS), [0, 0]);
    const calm = offlineGear(six, { holdS: 120 });
    assert.deepEqual(calm.map((r) => r.stall), [false, false]);
  });
});

describe('formatMinute', () => {
  const row = (more) => ({
    minute: 3, kS: 180, hS: 211.6, stall: false, plan: { a: '720p', b: '1080p', f: 0.4303 }, played: { '720p': 60 },
    links: { '240p': { kbps: 1600.4, waitS: 1.0833, source: 'long' }, '360p': null },
    real: { '240p': { long: { kbps: 1600.4, waitS: 1.0833 }, mid: { kbps: 1000, waitS: 0.5 } }, '360p': null }, ...more,
  });
  const tail = '  || 240p long 1600 kbit/s w1.08 mid 1000 kbit/s w0.5; 360p none';

  test('K, h, the pair and its share, the film at each rung and each rung\'s estimate', () => {
    assert.equal(formatMinute(row()), '   3 K 180 h 212  720p+1080p f=0.43  720p 60s  | 240p 1600 kbit/s w1.08 long; 360p none' + tail);
    assert.equal(
      formatMinute(row({ played: { '1080p': 20, '720p': 40 } })),
      '   3 K 180 h 212  720p+1080p f=0.43  1080p 20s, 720p 40s  | 240p 1600 kbit/s w1.08 long; 360p none' + tail,
    );
  });

  test('a stall shows the seconds it stood still when the row has them', () => {
    assert.ok(formatMinute(row({ stall: true, stalledS: 3.24 })).includes('STALL 3.2s  |'));
    assert.ok(formatMinute(row({ played: { '720p': 3.9999999999999147, '1080p': 56.05 } })).includes('720p 4s, 1080p 56.1s'));
  });

  test('a rung alone, nothing fetched, and a stall', () => {
    assert.equal(
      formatMinute(row({ plan: { a: '480p', b: null, f: 0 }, played: {}, stall: true })),
      '   3 K 180 h 212  480p               nothing fetched  STALL  | 240p 1600 kbit/s w1.08 long; 360p none' + tail,
    );
  });
});

describe('parseArgs', () => {
  test('a path and its options, the train rules on unless --home', () => {
    assert.deepEqual(parseArgs(['/x/segments.json']), { path: '/x/segments.json', options: { train: true } });
    assert.deepEqual(parseArgs(['--hold-s', '0', '/x/s.json', '--home', '--film-left-s', '1']), {
      path: '/x/s.json', options: { train: false, holdS: 0, filmLeftS: 1 },
    });
  });

  test('refuses no path, two paths, an unknown or repeated option, and a value that is not a whole number in range', () => {
    assert.throws(() => parseArgs([]), { message: /^usage: / });
    assert.throws(() => parseArgs(['--hold-s', '5']), { message: /^usage: / });
    assert.throws(() => parseArgs(['/a', '/b']), { message: 'give the segments file once' });
    assert.throws(() => parseArgs(['/a', '--wat', '1']), { message: 'unknown option --wat' });
    assert.throws(() => parseArgs(['/a', '--keep-s', '1']), { message: 'unknown option --keep-s' });
    assert.throws(() => parseArgs(['/a', '--hold-s', '1', '--hold-s', '2']), { message: '--hold-s was given twice' });
    assert.throws(() => parseArgs(['/a', '--home', '--home']), { message: '--home was given twice' });
    for (const bad of ['-1', '1.5', 'x', '', '1234567']) {
      assert.throws(() => parseArgs(['/a', '--hold-s', bad]), { message: '--hold-s must be a whole number, 0 or more' }, bad);
    }
    assert.throws(() => parseArgs(['/a', '--hold-s']), { message: '--hold-s must be a whole number, 0 or more' });
    assert.throws(() => parseArgs(['/a', '--film-left-s', '0']), { message: '--film-left-s must be a whole number, 1 or more' });
  });
});

describe('run and the program', () => {
  const write = (name, segments) => {
    const path = join(tmp, name);
    writeFileSync(path, fileOf(segments));
    return path;
  };
  const small = () => steady(6000, 3);

  test('one line a minute from a file outside any checkout; --home is another ladder', () => {
    const train = run([write('a.json', small())]);
    assert.equal(train.length, 1);
    assert.match(train[0], /^ {3}0 K 180 h \d+ {2}480p +480p \d+s {2}\| 240p 5053 kbit\/s w0\.13 long; 360p [^;]+; 480p /);
    const home = run([write('a.json', small()), '--home']);
    assert.match(home[0], /^ {3}0 K 90 h \d+ {2}720p\+1080p f=/);
    assert.match(home[0], /1080p 5053 kbit\/s/);
  });

  test('a file inside a checkout is refused before it is read', () => {
    const inside = join(HERE, 'trace.test.mjs');
    const reader = () => assert.fail('the file must not be read');
    assert.throws(() => run([inside], reader), { message: /^the segments file must be outside the checkout/ });
    assert.throws(() => run([join(HERE, 'not-made-yet.json')], reader), { message: /must be outside the checkout/ });
  });

  test('a file with no download that counts is refused', () => {
    assert.throws(() => run([write('empty.json', [])]), { message: 'the segments file holds no download that counts' });
  });

  test('the program prints the lines, and exits 1 with one printable line for a refusal', () => {
    const ok = spawnSync(process.execPath, [PROGRAM, write('b.json', small())], { encoding: 'utf8' });
    assert.equal(ok.status, 0);
    assert.match(ok.stdout, /^ {3}0 K 180 h \d+ {2}480p .*\n$/);
    const bad = spawnSync(process.execPath, [PROGRAM, join(HERE, 'trace.test.mjs')], { encoding: 'utf8' });
    assert.equal(bad.status, 1);
    assert.equal(bad.stdout, '');
    assert.match(bad.stderr, /^the segments file must be outside the checkout: .*\n$/);
    assert.equal(bad.stderr.includes(HERE), false);
  });
});
