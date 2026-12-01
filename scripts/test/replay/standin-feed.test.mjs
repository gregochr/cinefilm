// scripts/replay/standin.mjs, the part that gives the player a train: the train's feed on its own HTTPS port and the
// link map route. Over real sockets on free ports, the link open; every position is made up (mid-ocean).
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { makeCertificate, parsePositions } from '../../replay/feed.mjs';
import { startStandIn } from '../../replay/standin.mjs';
import { parseFix } from '../../../frontend/src/player/trainFeed.js';
import { FILM_PATH, makeTemplate } from './support.mjs';

const tmp = mkdtempSync(join(tmpdir(), 'replay-feed-standin-'));
const dist = join(tmp, 'dist');
mkdirSync(dist);
writeFileSync(join(dist, 'index.html'), '<!doctype html><title>the app</title>');
const started = [];
const HOST = 'feed.example';
const PATH = '/api/jsonp/position/';
let cert;

before(() => {
  cert = makeCertificate({ host: HOST });
});
after(async () => {
  await Promise.all(started.map((s) => s.stop()));
  rmSync(tmp, { recursive: true, force: true });
});

const fix = (atMs, latitude) => ({
  atMs, latitude, longitude: -30.5, cmg: 90, speed: 40.5, age: 1, time: 1_800_000_000 + Math.round(atMs / 1000), mode: 1,
});
const MAP = {
  tracks: [{
    points: [{ latitude: 0.5, longitude: -30.5, courseDeg: 90, t: 0 }, { latitude: 0.5, longitude: -30, courseDeg: null, t: 60 }],
    stretches: [{ from: 10, to: 20, need: 100 }],
  }],
};

async function start(overrides = {}) {
  const standIn = await startStandIn({
    port: 0, distDir: dist, filmPath: FILM_PATH, template: makeTemplate(), trace: [4000], rttMs: 0, ...overrides,
  });
  started.push(standIn);
  return standIn;
}

const withFeed = (positions) => ({
  feed: { key: cert.key, cert: cert.cert, path: PATH, positions: parsePositions(positions) },
});

// One request to the feed, over TLS, trusting only the run's certificate.
function ask(standIn, { method = 'GET', path = PATH } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request({
      host: '127.0.0.1', port: standIn.feedPort, method, path, ca: cert.cert, servername: HOST, agent: false,
    }, (res) => {
      const parts = [];
      res.on('data', (part) => parts.push(part));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(parts).toString('utf8') }));
    });
    req.on('error', reject);
    req.end();
  });
}

function get(standIn, path, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: standIn.port, method, path, agent: false }, (res) => {
      const parts = [];
      res.on('data', (part) => parts.push(part));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(parts).toString('utf8') }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('the train\'s feed', () => {
  test('there is none unless it was asked for: no port, no counts', async () => {
    const standIn = await start();
    assert.equal(standIn.feedPort, null);
    assert.deepEqual(standIn.feedAnswers(), { fixes: 0, none: 0 });
  });

  test('answers the latest fix at or before the replay clock, as the feed writes it, with the header the frame needs', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const start0 = Date.now();
    const standIn = await start(withFeed([fix(0, 1), fix(60_000, 2), fix(10 ** 9, 3)]));
    standIn.startClock();
    const first = await ask(standIn);
    assert.equal(first.status, 200);
    assert.equal(first.headers['access-control-allow-origin'], '*');
    assert.equal(first.headers['cache-control'], 'no-store');
    assert.equal(first.headers['content-type'], 'text/javascript');
    assert.equal(parseFix(first.text).latitude, 1);
    t.mock.timers.setTime(start0 + 59_999);
    assert.equal(parseFix((await ask(standIn)).text).latitude, 1);
    t.mock.timers.setTime(start0 + 60_000);
    assert.equal(parseFix((await ask(standIn)).text).latitude, 2);
    t.mock.timers.setTime(start0 + 3_600_000);
    assert.equal(parseFix((await ask(standIn)).text).latitude, 2); // the fix a million seconds on is not yet
    assert.deepEqual(standIn.feedAnswers(), { fixes: 4, none: 0 });
  });

  test('its fixes are on the record\'s clock: a replay started at minute 30 answers the fix of minute 30, aged', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const start0 = Date.now();
    const standIn = await start({ ...withFeed([fix(0, 1), fix(1_800_000, 2), fix(2_000_000, 3)]), startMinute: 30 });
    standIn.startClock();
    const first = parseFix((await ask(standIn)).text);
    assert.equal(first.latitude, 2);
    assert.equal(first.ageS, 1);
    t.mock.timers.setTime(start0 + 30_000);
    const later = parseFix((await ask(standIn)).text);
    assert.equal(later.latitude, 2);
    assert.equal(later.ageS, 31); // recorded age 1, and 30 s since the fix
  });

  test('a figure written as text is served correctly and aged exactly', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const start0 = Date.now();
    const text = {
      atMs: 0, latitude: '0.5', longitude: '-30.5', cmg: '90', speed: '40.5', age: '1', time: '1800000000', mode: '1',
    };
    const standIn = await start(withFeed([text]));
    standIn.startClock();
    t.mock.timers.setTime(start0 + 2500);
    const answer = await ask(standIn);
    assert.equal(answer.status, 200);
    assert.equal(parseFix(answer.text).ageS, 3.5);
    assert.deepEqual(standIn.feedAnswers(), { fixes: 1, none: 0 });
    assert.equal(standIn.feedErrors(), 0);
  });

  test('an error the handler did not expect is answered 500 with no value, counted, and the feed goes on', async () => {
    const broken = { ...fix(0, 1), age: 'not a number' }; // handed to the stand-in unchecked, past parsePositions
    const standIn = await start({ feed: { key: cert.key, cert: cert.cert, path: PATH, positions: [broken] } });
    standIn.startClock();
    const answer = await ask(standIn);
    assert.equal(answer.status, 500);
    assert.equal(answer.text, '');
    assert.equal(answer.headers['access-control-allow-origin'], '*');
    assert.equal(standIn.feedErrors(), 1);
    assert.deepEqual(standIn.feedAnswers(), { fixes: 0, none: 0 });
    assert.equal((await ask(standIn)).status, 500); // still answering
    assert.equal(standIn.feedErrors(), 2);
    assert.equal((await get(standIn, '/api/session')).status, 200); // the app's own side is untouched
  });

  test('answers an error, as the real feed does with no position, before the clock starts and before the first fix', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const start0 = Date.now();
    const standIn = await start(withFeed([fix(5000, 1)]));
    const before0 = await ask(standIn); // the clock has not started
    assert.equal(before0.status, 503);
    assert.equal(before0.text, '');
    assert.equal(before0.headers['access-control-allow-origin'], '*'); // the frame sees the error, not a CORS failure
    standIn.startClock();
    assert.equal((await ask(standIn)).status, 503); // the clock is at 0, the first fix is at 5 s
    t.mock.timers.setTime(start0 + 5000);
    assert.equal((await ask(standIn)).status, 200);
    assert.deepEqual(standIn.feedAnswers(), { fixes: 1, none: 2 });
  });

  test('answers nothing but its own address, by GET (and the preflight a browser may send), and counts only that address', async () => {
    const standIn = await start(withFeed([fix(0, 1)]));
    standIn.startClock();
    assert.equal((await ask(standIn, { path: '/other' })).status, 404);
    assert.equal((await ask(standIn, { path: `${PATH}x` })).status, 404);
    assert.equal((await ask(standIn, { method: 'POST' })).status, 404);
    const preflight = await ask(standIn, { method: 'OPTIONS' });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers['access-control-allow-origin'], '*');
    assert.equal(preflight.headers['access-control-allow-methods'], 'GET');
    assert.deepEqual(standIn.feedAnswers(), { fixes: 0, none: 0 });
    assert.equal((await ask(standIn, { path: `${PATH}?x=1` })).status, 200); // a query is not part of the address
    assert.deepEqual(standIn.feedAnswers(), { fixes: 1, none: 0 });
  });

  test('is not in the request log, and does not wait on the link: it answers on a dead one', async () => {
    const standIn = await start({ ...withFeed([fix(0, 1)]), trace: [0], rttMs: 5000 });
    standIn.startClock();
    const answer = await ask(standIn);
    assert.equal(answer.status, 200);
    assert.equal(standIn.requests.length, 0);
  });

  test('is a different port from the app\'s, and is gone when the stand-in stops', async () => {
    const standIn = await start(withFeed([fix(0, 1)]));
    assert.notEqual(standIn.feedPort, standIn.port);
    assert.ok(standIn.feedPort > 0);
    const { feedPort } = standIn;
    await standIn.stop();
    await assert.rejects(new Promise((resolve, reject) => {
      const socket = net.connect(feedPort, '127.0.0.1', () => resolve(socket.destroy()));
      socket.on('error', reject);
    }), { code: 'ECONNREFUSED' });
  });

  test('a client that does not trust the run\'s certificate is refused', async () => {
    const standIn = await start(withFeed([fix(0, 1)]));
    await assert.rejects(new Promise((resolve, reject) => {
      const req = https.get({ host: '127.0.0.1', port: standIn.feedPort, path: PATH, servername: HOST, agent: false }, resolve);
      req.on('error', reject);
    }), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' });
  });

  test('refuses a feed that is not a key, a certificate, an address and a list of fixes', async () => {
    const good = withFeed([fix(0, 1)]).feed;
    for (const bad of [
      null, {}, { ...good, key: 1 }, { ...good, cert: undefined }, { ...good, path: 'no-slash' }, { ...good, path: 5 },
      { ...good, positions: 'x' },
    ]) {
      await assert.rejects(start({ feed: bad }), { message: 'feed is { key, cert, path, positions }' });
    }
  });

  test('a key that is not one stops the start and frees the app\'s port', async () => {
    const taken = await start();
    await assert.rejects(start({ feed: { ...withFeed([fix(0, 1)]).feed, key: 'not a key' } }));
    assert.equal((await get(taken, '/api/session')).status, 200);
  });
});

describe('the link map route', () => {
  test('is not there unless the run has a map: the route is as unknown as before', async () => {
    const standIn = await start();
    const answer = await get(standIn, '/api/journeys/link-map');
    assert.equal(answer.status, 404);
    assert.equal(standIn.requests[0].kind, 'other');
  });

  test('answers the map it was given, as JSON, never cached, and logs it as its own kind', async () => {
    const standIn = await start({ linkMap: MAP });
    const answer = await get(standIn, '/api/journeys/link-map');
    assert.equal(answer.status, 200);
    assert.equal(answer.headers['content-type'], 'application/json');
    assert.equal(answer.headers['cache-control'], 'no-store');
    assert.deepEqual(JSON.parse(answer.text), MAP);
    assert.equal(standIn.requests[0].kind, 'link-map');
    assert.equal(standIn.requests[0].bytes, answer.text.length);
  });

  test('answers a map with no journeys as the real server does with none, also with a query', async () => {
    const standIn = await start({ linkMap: { tracks: [] } });
    const answer = await get(standIn, '/api/journeys/link-map?excludeJourney=3');
    assert.equal(answer.text, '{"tracks":[]}');
  });

  test('answers GET only, and goes through the link like any API answer (after the round trip)', async () => {
    const standIn = await start({ linkMap: MAP });
    assert.equal(standIn.requests.length, 0);
    assert.equal((await get(standIn, '/api/journeys/link-map', 'POST')).text, 'null'); // another route's answer
    assert.equal(standIn.requests[0].kind, 'other');
    const slow = await start({ linkMap: MAP, rttMs: 60 });
    const began = performance.now();
    await get(slow, '/api/journeys/link-map');
    assert.ok(performance.now() - began >= 55, `answered after ${performance.now() - began} ms`);
  });

  test('refuses a map that is not an answer with a list of tracks', async () => {
    for (const bad of [null, {}, { tracks: 'x' }, []]) {
      await assert.rejects(start({ linkMap: bad }), { message: 'linkMap is an answer with a list of tracks' });
    }
  });
});
