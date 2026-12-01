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
  // The clock starts on a trace of a live minute, `dead` minutes at `rate` and a live one after. A request sent while the
  // trace's rate is 0 does not reach the server: it is held (`held` in the stand-in's state), taken up in the order it was
  // sent when the link is back, and never if its client has gone.
  const masterPath = (id) => `/api/sessions/${id}/master.m3u8`; // a small answer: nothing waits long on a slow link for it
  const NEW_SESSION = '/api/editions/11/sessions';

  async function ride(t, dead, { rate = 0, ...more } = {}) {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const standIn = await start({ trace: [4000, ...new Array(dead).fill(rate), 4000], ...more });
    const id = await newSession(standIn);
    standIn.startClock();
    const ask = asker(t, standIn);
    const began = Date.now();
    return { standIn, id, ask, at: (ms) => t.mock.timers.setTime(began + ms) };
  }

  // A request left open, to be abandoned or answered later; the stand-in's own log says what it did.
  function send(standIn, path, { method = 'GET', body } = {}) {
    const req = http.request({ host: '127.0.0.1', port: standIn.port, path, method, agent: false }, (res) => res.resume());
    req.on('error', () => {});
    pending.add(req);
    req.end(body);
    return req;
  }

  // Waits, on real time, until `check` holds: an event of the stand-in (a request held or let go, an answer logged).
  async function until(check, what) {
    const deadline = performance.now() + 4000;
    while (!(await check())) {
      if (performance.now() > deadline) throw new Error(`gave up waiting for ${what}`);
      await new Promise((resolve) => { setTimeout(resolve, 2); });
    }
  }
  const heldIs = (standIn, n) => async () => (await stateOf(standIn)).held === n;
  // Sends a request and waits until the stand-in holds one more, so that the order of several is the order sent.
  async function sendHeld(standIn, path, more) {
    const before = (await stateOf(standIn)).held;
    const req = send(standIn, path, more);
    await until(heldIs(standIn, before + 1), 'the request to be held');
    return req;
  }

  test('11 minutes at 0 with a 10-minute expiry: one rebuild, taken up first, and the encoder restarts there', async (t) => {
    const { standIn, id, ask, at } = await ride(t, 11);
    await ask(masterPath(id), 59000); // the last request that gets through before the spell
    const served = standIn.requests.length;
    at(5 * MINUTE);
    await sendHeld(standIn, segmentPath(id, 9));
    assert.equal(standIn.requests.length, served, 'nothing reached the server in the spell');
    // The link is back. A request that comes in before the link's own timer has woken the held one must not pass it.
    await ask(masterPath(id), 12 * MINUTE + 1000);
    at(12 * MINUTE + 1100); // the encoder's clock passes the segment's
    await until(() => segments(standIn).length === 1, 'the held segment request');
    assert.deepEqual(standIn.requests.filter((r) => r.rebuilt).map((r) => r.kind), ['segment']);
    assert.equal(segments(standIn)[0].restart, 'rebuilt');
    assert.equal(segments(standIn).filter((r) => r.restart).length, 1);
    assert.equal(playlists(standIn).length, 0);
    assert.equal(standIn.requests.filter((r) => r.kind === 'master').at(-1).rebuilt, undefined);
  });

  test('9 minutes at 0: no rebuild, and a ping-pong sent into the spell restarts nothing until the link is back', async (t) => {
    const { standIn, id, ask, at } = await ride(t, 9, { encoderSpeed: 0.0001, waitMaxMs: 40 }); // a run that makes nothing
    await ask(segmentPath(id, 0), 59000); // 503 after its short wait: the run is at 0
    const served = standIn.requests.length;
    at(5 * MINUTE);
    for (const n of [100, 50, 100, 50]) await sendHeld(standIn, segmentPath(id, n)); // the bank's and the player's
    assert.equal(standIn.requests.length, served, 'no restart and no log entry: none reached the server');
    at(10 * MINUTE + 1000); // the link is back, 9 minutes and 2 seconds after the last request that got through
    await until(async () => (await stateOf(standIn)).waiting === 4, 'the four held requests to be taken up');
    at(10 * MINUTE + 1100);
    await until(() => segments(standIn).length === 5, 'their answers');
    assert.equal(standIn.requests.some((r) => r.rebuilt), false);
    assert.deepEqual(segments(standIn).map((r) => r.restart), [undefined, 'ahead', 'behind', 'ahead', 'behind']);
  });

  test('a request whose client has gone is never taken up: it is logged as cut, and moves nothing', async (t) => {
    const { standIn, id, ask, at } = await ride(t, 11);
    await ask(masterPath(id), 59000);
    at(5 * MINUTE);
    const abandoned = await sendHeld(standIn, segmentPath(id, 50));
    at(5 * MINUTE + 3000);
    abandoned.destroy();
    await until(heldIs(standIn, 0), 'the request to be let go');
    const [cut] = segments(standIn);
    assert.equal(segments(standIn).length, 1);
    assert.equal(cut.aborted, true);
    assert.equal(cut.deferred, true);
    assert.equal(cut.rung, '480p');
    assert.equal(cut.segment, 50);
    assert.equal(Math.floor(cut.ms / MINUTE), 5, 'it keeps the clock it was sent at');
    assert.equal(cut.status, null);
    assert.ok(cut.cutMs >= 0 && !('servedMs' in cut) && !('waitMs' in cut) && !('restart' in cut));
    await ask(masterPath(id), 12 * MINUTE + 1000);
    assert.equal(segments(standIn).length, 1, 'nothing more was made of it');
    // It did not find the session quiet: the later request did.
    assert.deepEqual(standIn.requests.filter((r) => r.rebuilt).map((r) => r.kind), ['master']);
  });

  test('a request still held when the stand-in stops is logged as cut too', async (t) => {
    const { standIn, id, ask, at } = await ride(t, 11);
    await ask(masterPath(id), 59000);
    at(5 * MINUTE);
    await sendHeld(standIn, masterPath(id));
    await standIn.stop();
    const entry = standIn.requests.at(-1);
    assert.deepEqual([entry.kind, entry.aborted, entry.deferred], ['master', true, true]);
  });

  test('a segment sent into the spell restarts the encoder when the link is back, and waits from there', async (t) => {
    const { standIn, id, ask, at } = await ride(t, 9, { encoderSpeed: 0.0001, waitMaxMs: 40 });
    await ask(segmentPath(id, 0), 59000);
    at(5 * MINUTE);
    await sendHeld(standIn, segmentPath(id, 100));
    at(10 * MINUTE + 1000);
    await until(async () => (await stateOf(standIn)).waiting === 1, 'the held request to be taken up');
    at(10 * MINUTE + 1100);
    await until(() => segments(standIn).length === 2, 'its answer');
    const entry = segments(standIn)[1];
    assert.equal(entry.restart, 'ahead');
    assert.equal(entry.status, 503);
    assert.equal(entry.waitMs, 100, 'counted from when it was taken up, not from when it was sent');
    assert.ok(entry.ms < 6 * MINUTE, 'it keeps the time it was sent at');
    assert.ok(entry.servedMs >= 10 * MINUTE, 'and says when it was taken up');
  });

  test('a session asked for in the spell is made when the link is back; one whose client has gone is never made', async (t) => {
    const { standIn, id, ask, at } = await ride(t, 9);
    const sessions = () => standIn.requests.filter((r) => r.kind === 'session');
    await ask(masterPath(id), 59000);
    at(5 * MINUTE);
    const body = JSON.stringify({ quality: 'auto', probeKbps: 5000 });
    const kept = await sendHeld(standIn, NEW_SESSION, { method: 'POST', body });
    const abandoned = await sendHeld(standIn, NEW_SESSION, { method: 'POST', body });
    assert.equal(sessions().length, 1, 'only the one made before the spell');
    abandoned.destroy();
    await until(heldIs(standIn, 1), 'the abandoned one to be let go');
    assert.deepEqual(sessions().slice(1).map((r) => [r.aborted, r.deferred, r.status]), [[true, true, null]]);
    at(10 * MINUTE + 1000);
    await until(() => sessions().length === 3, 'the kept one to be answered');
    const made = sessions()[2];
    assert.equal(made.status, 200);
    assert.ok(made.servedMs >= 10 * MINUTE && made.ms < 6 * MINUTE);
    assert.ok(kept);
  });

  test('ending a session in the spell takes effect when the link is back', async (t) => {
    const { standIn, id, ask, at } = await ride(t, 9);
    await ask(masterPath(id), 59000);
    at(5 * MINUTE);
    await sendHeld(standIn, `/api/sessions/${id}`, { method: 'DELETE' });
    at(10 * MINUTE + 1000);
    await until(() => standIn.requests.some((r) => r.kind === 'session-end'), 'the end to be taken up');
    assert.ok(standIn.requests.find((r) => r.kind === 'session-end').servedMs >= 10 * MINUTE);
    assert.equal((await ask(masterPath(id), 10 * MINUTE + 2000)).status, 404);
  });

  test('a rate above 0 keeps the session alive: requests through 11 slow minutes are taken up as they come and rebuild nothing', async (t) => {
    const { standIn, id, ask } = await ride(t, 11, { rate: 50 });
    await ask(masterPath(id), 59000);
    await ask(masterPath(id), 5 * MINUTE);
    await ask(masterPath(id), 10 * MINUTE + 59000);
    await ask(masterPath(id), 12 * MINUTE + 1000);
    assert.equal(standIn.requests.some((r) => r.rebuilt || 'servedMs' in r), false);
  });

  test('without the encoder model nothing is held, whatever the rate', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const standIn = await start({ encoderSpeed: null, sessionExpiryMs: null, trace: [0] });
    const id = await newSession(standIn);
    standIn.startClock();
    send(standIn, masterPath(id));
    await until(() => standIn.requests.length === 2, 'the request, logged at once though the link is dead');
    assert.equal('servedMs' in standIn.requests[1], false);
    assert.equal((await stateOf(standIn)).held, 0);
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
