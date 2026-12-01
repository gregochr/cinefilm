// scripts/replay/standin.mjs, the session that goes quiet and is rebuilt (`sessionExpiryMs`, mirroring SessionManager's
// expire and revive). Over real sockets on free ports, the link open. The clock the stand-in reads (`Date`) is the one
// each test sets; waits end on the real timers. Nothing here is real data.
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { after, describe, test } from 'node:test';
import { startStandIn } from '../../replay/standin.mjs';
import { FILM_PATH, makeTemplate } from './support.mjs';

const tmp = mkdtempSync(join(tmpdir(), 'replay-expiry-'));
const dist = join(tmp, 'dist');
mkdirSync(dist);
writeFileSync(join(dist, 'index.html'), '<!doctype html><title>the app</title>');
const started = [];
const pending = new Set();
const MINUTE = 60000;
const EXPIRY = 10 * MINUTE; // the real server's

after(async () => {
  for (const req of pending) req.destroy();
  await Promise.all(started.map((s) => s.stop()));
  rmSync(tmp, { recursive: true, force: true });
});

async function start(overrides = {}) {
  const standIn = await startStandIn({
    port: 0, distDir: dist, filmPath: FILM_PATH, template: makeTemplate(), trace: [4000], rttMs: 0,
    encoderSpeed: 200_000, sessionExpiryMs: EXPIRY, ...overrides,
  });
  started.push(standIn);
  return standIn;
}

function request(port, { method = 'GET', path = '/', body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, agent: false }, (res) => {
      const parts = [];
      res.on('data', (part) => parts.push(part));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(parts) }));
      res.on('error', reject);
    });
    pending.add(req);
    req.on('error', reject);
    req.end(body);
  });
}

async function newSession(standIn) {
  const answer = await request(standIn.port, {
    method: 'POST', path: '/api/editions/11/sessions', body: JSON.stringify({ quality: 'auto', probeKbps: 5000 }),
  });
  return JSON.parse(answer.body.toString('utf8')).sessionId;
}

const segmentPath = (id, n, rung = '480p') => `/api/sessions/${id}/${rung}/seg-${n}.ts`;
const playlistPath = (id) => `/api/sessions/${id}/480p/index.m3u8`;
const playlists = (standIn) => standIn.requests.filter((r) => r.kind === 'playlist');
const segments = (standIn) => standIn.requests.filter((r) => r.kind === 'segment');
const stateOf = async (standIn) => JSON.parse((await request(standIn.port, { path: '/__replay/state' })).body.toString('utf8'));

// The test's clock is set to `at` (milliseconds after the test began), the request is sent, and once the stand-in holds
// it the clock moves 100 ms on, so the encoder has made the segment by the next poll (a request already answerable
// ends at once and the extra time does no harm).
function asker(t, standIn) {
  const began = Date.now();
  return async (path, at) => {
    t.mock.timers.setTime(began + at);
    const before = standIn.requests.length;
    const answered = request(standIn.port, { path });
    for (let i = 0; i < 2000 && standIn.requests.length === before && (await stateOf(standIn)).waiting === 0; i += 1) await nextTurn();
    t.mock.timers.setTime(began + at + 100);
    return answered;
  };
}

describe('a session that went quiet', () => {
  test('is rebuilt by the first request after the expiry: logged `rebuilt`, answered as ever, and the next segment restarts the encoder', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const standIn = await start();
    const id = await newSession(standIn);
    const ask = asker(t, standIn);
    assert.equal((await ask(segmentPath(id, 3), 1000)).status, 200);
    assert.equal((await ask(playlistPath(id), EXPIRY + 1000)).status, 200); // 10 minutes quiet: the session is rebuilt
    assert.equal((await ask(segmentPath(id, 3), EXPIRY + 2000)).status, 200); // made again from nothing
    assert.equal((await ask(segmentPath(id, 4), EXPIRY + 3000)).status, 200); // inside the new run
    const playlist = standIn.requests.find((r) => r.kind === 'playlist');
    assert.equal(playlist.rebuilt, true);
    assert.deepEqual(segments(standIn).map((r) => r.rebuilt), [undefined, undefined, undefined]);
    assert.deepEqual(segments(standIn).map((r) => r.restart), [undefined, 'rebuilt', undefined]);
  });

  test('is not rebuilt one millisecond short of the expiry; every request counts as the last', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const standIn = await start();
    const id = await newSession(standIn);
    const ask = asker(t, standIn);
    await ask(playlistPath(id), 6 * MINUTE);
    await ask(playlistPath(id), 12 * MINUTE); // 6 minutes after the last, though 12 after the session began
    await ask(playlistPath(id), 12 * MINUTE + EXPIRY - 1);
    assert.equal(playlists(standIn).some((r) => r.rebuilt), false);
    await ask(playlistPath(id), 12 * MINUTE + 2 * EXPIRY);
    assert.deepEqual(playlists(standIn).map((r) => r.rebuilt), [undefined, undefined, undefined, true]);
  });

  test('the first request after it may be a segment: one request, `rebuilt` and a restart, and it waits for the segment', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const standIn = await start({ encoderSpeed: 0.0001, waitMaxMs: 40 });
    const id = await newSession(standIn);
    const ask = asker(t, standIn);
    const answer = await ask(segmentPath(id, 7), EXPIRY);
    assert.equal(answer.status, 503); // the six seconds (shortened here) end before the new run has made it
    const [entry] = segments(standIn);
    assert.equal(entry.rebuilt, true);
    assert.equal(entry.restart, 'rebuilt');
    assert.equal(entry.status, 503);
    assert.ok(entry.waitMs >= 39, `waited ${entry.waitMs} ms`);
  });

  test('has lost what it had made: a segment asked for again waits for a new run, and the usual rules go on from there', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const standIn = await start({ encoderSpeed: 0.0001, waitMaxMs: 40 }); // a run that never makes anything: it never stops
    const id = await newSession(standIn);
    const ask = asker(t, standIn);
    await ask(segmentPath(id, 0), 0);
    await ask(segmentPath(id, 1), 100);
    await ask(segmentPath(id, 5), EXPIRY + 1000); // rebuilt: the run starts at 5
    await ask(segmentPath(id, 2), EXPIRY + 1500); // before the run's first: the encoder restarts as it would
    await ask(segmentPath(id, 900), EXPIRY + 2000); // far ahead of it: again
    assert.deepEqual(segments(standIn).map((r) => r.restart), [undefined, undefined, 'rebuilt', 'behind', 'ahead']);
  });

  test('is its own: another session\'s quiet time does not rebuild it, and an ended one is gone, not rebuilt', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const standIn = await start();
    const quiet = await newSession(standIn);
    const busy = await newSession(standIn);
    const ask = asker(t, standIn);
    await ask(playlistPath(busy), 8 * MINUTE);
    await ask(playlistPath(busy), 16 * MINUTE); // the other one has been quiet for 16 minutes; this one for 8
    assert.equal(playlists(standIn).some((r) => r.rebuilt), false);
    await ask(playlistPath(quiet), 16 * MINUTE + 100);
    assert.deepEqual(playlists(standIn).map((r) => r.rebuilt), [undefined, undefined, true]);
    const ended = await request(standIn.port, { method: 'DELETE', path: `/api/sessions/${busy}` });
    assert.equal(ended.status, 204);
    const gone = await ask(playlistPath(busy), 40 * MINUTE);
    assert.equal(gone.status, 404);
  });

  test('is never rebuilt when no expiry was given, however long it is quiet', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const standIn = await start({ sessionExpiryMs: null });
    const id = await newSession(standIn);
    const ask = asker(t, standIn);
    await ask(segmentPath(id, 3), 0);
    await ask(segmentPath(id, 4), 3 * 60 * MINUTE);
    assert.equal(standIn.requests.some((r) => 'rebuilt' in r), false);
    assert.deepEqual(segments(standIn).map((r) => r.restart), [undefined, undefined]);
  });

  test('is never rebuilt without the encoder model: every segment is there at once, as before', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const standIn = await start({ encoderSpeed: null, sessionExpiryMs: null });
    const id = await newSession(standIn);
    t.mock.timers.setTime(Date.now() + 3 * 60 * MINUTE);
    assert.equal((await request(standIn.port, { path: segmentPath(id, 2) })).status, 200);
    assert.equal(standIn.requests.some((r) => 'rebuilt' in r || 'restart' in r), false);
  });
});

describe('a dead link', () => {
  // The clock has started on a trace of a live minute, `dead` minutes at 0 and a live one after: a request that arrives in
  // the dead minutes did not reach the server, so it is not the session's last.
  async function ride(t, dead, rate = 0) {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const standIn = await start({ trace: [4000, ...new Array(dead).fill(rate), 4000] });
    const id = await newSession(standIn);
    standIn.startClock();
    const ask = asker(t, standIn);
    await ask(playlistPath(id), 59000); // the last request that gets through before the spell
    // Sent in the middle of the spell and left to the link: it is held, and never answered before the test ends.
    t.mock.timers.setTime(Date.now() + 5 * MINUTE);
    const sent = standIn.requests.length;
    request(standIn.port, { path: playlistPath(id) }).catch(() => {});
    for (let i = 0; i < 2000 && standIn.requests.length === sent; i += 1) await nextTurn(); // it has arrived once it is logged
    return { standIn, id, ask };
  }

  test('11 minutes at 0 with a 10-minute expiry: one rebuild, and the first segment after it restarts the encoder there', async (t) => {
    const { standIn, id, ask } = await ride(t, 11);
    await ask(segmentPath(id, 9), 12 * MINUTE + 1000); // the link is back: 722 s since the last request that got through
    const rebuilt = standIn.requests.filter((r) => r.rebuilt);
    assert.equal(rebuilt.length, 1);
    assert.equal(rebuilt[0].kind, 'segment');
    assert.equal(rebuilt[0].restart, 'rebuilt');
    assert.equal(segments(standIn).length, 1);
  });

  test('9 minutes at 0: no rebuild, though a request was sent in the spell', async (t) => {
    const { standIn, id, ask } = await ride(t, 9);
    await ask(segmentPath(id, 9), 10 * MINUTE + 1000);
    assert.equal(standIn.requests.some((r) => r.rebuilt), false);
    assert.equal(segments(standIn)[0].restart, undefined);
  });

  test('a rate above 0 keeps the session alive: a request every 6 minutes through 11 slow minutes rebuilds nothing', async (t) => {
    const { standIn, id, ask } = await ride(t, 11, 50); // that request of the 5th minute was counted
    await ask(playlistPath(id), 10 * MINUTE + 59000);
    await ask(segmentPath(id, 9), 12 * MINUTE + 1000);
    assert.equal(standIn.requests.some((r) => r.rebuilt), false);
  });
});

describe('the expiry setting', () => {
  test('is null or a number above 0, and needs the encoder\'s model', async () => {
    const message = 'sessionExpiryMs is null or a number above 0, and needs encoderSpeed';
    for (const bad of [0, -1, Number.NaN, Infinity, '600000']) {
      await assert.rejects(start({ sessionExpiryMs: bad }), { message }, String(bad));
    }
    await assert.rejects(start({ encoderSpeed: null, sessionExpiryMs: EXPIRY }), { message });
    assert.ok(await start({ sessionExpiryMs: 1 }));
  });
});
