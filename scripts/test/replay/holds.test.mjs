// scripts/replay/holds.mjs: the event's checks, the driver's binding and the file, from invented events.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import * as binding from '../../../frontend/src/player/curveBinding.js';
import { HOLD_BINDING, HOLDS_FILE, MAX_EVENTS, collectHolds, parseCall, parseHold, readHolds, writeHolds } from '../../replay/holds.mjs';

const tmp = mkdtempSync(join(tmpdir(), 'holds-test-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

const event = (at, more = {}) => ({
  at, tier: '480p', armed: true, engaged: true, aheadS: 431.3, armKbps: 2200, releaseKbps: 90.5, hungZeros: 1, rateKbps: 1328,
  troubled: false, gateCap: 4, applied: 3, fetched: 2, rebank: null, cause: null, ...more,
});

describe('parseHold and parseCall', () => {
  test('the binding is the player\'s own name', () => {
    assert.equal(HOLD_BINDING, binding.HOLD_BINDING);
    assert.equal(HOLD_BINDING, '__cinefilmHold');
  });

  test('keeps an event whole, and a rigMs of 0 or more', () => {
    assert.deepEqual(parseHold(event(5)), event(5));
    assert.deepEqual(parseHold({ ...event(5), rigMs: 0 }), { ...event(5), rigMs: 0 });
    assert.deepEqual(parseHold({ ...event(5), rigMs: 1200.5 }), { ...event(5), rigMs: 1200.5 });
    assert.equal('rigMs' in parseHold({ ...event(5), rigMs: -1 }), false);
    assert.equal('rigMs' in parseHold({ ...event(5), rigMs: '7' }), false);
  });

  test('keeps only its own fields, and a number it lacks is null', () => {
    const { gateCap: _g, ...without } = event(5);
    assert.equal(parseHold({ ...without, extra: 'x', position: 'y' }).gateCap, null);
    assert.deepEqual(Object.keys(parseHold({ ...event(5), extra: 1 })).sort(), Object.keys(event(5)).sort());
  });

  test('keeps the hung-fragment zeros, null when missing or null, and refuses a non-number', () => {
    assert.equal(parseHold(event(5)).hungZeros, 1);
    assert.equal(parseCall(JSON.stringify(event(5))).hungZeros, 1);
    assert.equal(parseHold(event(5, { hungZeros: null })).hungZeros, null);
    const { hungZeros: _h, ...without } = event(5);
    assert.equal(parseHold(without).hungZeros, null);
    assert.equal(parseHold(event(5, { hungZeros: '1' })), null);
  });

  test('takes the re-bank words and a short cause', () => {
    for (const rebank of ['start', 'undo', 'done']) assert.equal(parseHold(event(1, { rebank })).rebank, rebank);
    assert.equal(parseHold(event(1, { cause: 'x'.repeat(40) })).cause.length, 40);
  });

  test('refuses what is not an event', () => {
    const bad = [
      null, 'x', 7, [], {}, event(-1), event(NaN), event('1'), event(1, { tier: '720p' }), event(1, { armed: 1 }),
      event(1, { engaged: 'yes' }), event(1, { troubled: null }), event(1, { aheadS: '5' }), event(1, { fetched: Infinity }),
      event(1, { rebank: 'begin' }), event(1, { cause: 7 }), event(1, { cause: 'x'.repeat(41) }),
    ];
    for (const value of bad) assert.equal(parseHold(value), null, JSON.stringify(value));
  });

  test('a call is the event as JSON text; text that is not JSON is no event', () => {
    assert.deepEqual(parseCall(JSON.stringify(event(2))), event(2));
    assert.equal(parseCall('{nope'), null);
    assert.equal(parseCall('null'), null);
  });
});

describe('collectHolds and writeHolds', () => {
  function fakePage() {
    const listeners = new Map();
    const sent = [];
    return {
      sent,
      send: async (method, params) => { sent.push([method, params]); },
      on: (method, fn) => listeners.set(method, fn),
      call: (params) => listeners.get('Runtime.bindingCalled')(params),
    };
  }

  test('binds the name and keeps the events called, in order; other bindings and bad payloads are dropped', async () => {
    const page = fakePage();
    const events = [];
    await collectHolds(page, events);
    assert.deepEqual(page.sent, [['Runtime.addBinding', { name: HOLD_BINDING }]]);
    page.call({ name: HOLD_BINDING, payload: JSON.stringify(event(0)) });
    page.call({ name: '__cinefilmCurve', payload: JSON.stringify(event(1)) });
    page.call({ name: HOLD_BINDING, payload: 'garbage' });
    page.call({ name: HOLD_BINDING, payload: JSON.stringify(event(5000)) });
    assert.deepEqual(events.map((e) => e.at), [0, 5000]);
  });

  test('stamps each event with the stand-in\'s clock, never believing one the page sent, and none before the clock starts', async () => {
    const page = fakePage();
    const events = [];
    let clock = null;
    await collectHolds(page, events, { clockMs: () => clock });
    page.call({ name: HOLD_BINDING, payload: JSON.stringify({ ...event(0), rigMs: 999 }) });
    clock = 4200;
    page.call({ name: HOLD_BINDING, payload: JSON.stringify({ ...event(1), rigMs: 999 }) });
    clock = 0;
    page.call({ name: HOLD_BINDING, payload: JSON.stringify(event(2)) });
    assert.deepEqual(events.map((e) => e.rigMs), [undefined, 4200, 0]);
  });

  test('at most MAX_EVENTS are kept', async () => {
    const payload = JSON.stringify(event(0));
    for (const [calls, kept] of [[MAX_EVENTS - 1, MAX_EVENTS - 1], [MAX_EVENTS, MAX_EVENTS], [MAX_EVENTS + 1, MAX_EVENTS]]) {
      const page = fakePage();
      const events = [];
      await collectHolds(page, events);
      for (let i = 0; i < calls; i += 1) page.call({ name: HOLD_BINDING, payload });
      assert.equal(events.length, kept, String(calls));
    }
  });

  test('writes one event a line, and an empty file, not none, when nothing changed', () => {
    const dir = mkdtempSync(join(tmp, 'w-'));
    writeHolds(dir, [{ ...event(0), rigMs: 10 }, { ...event(5000), rigMs: 5010 }]);
    const text = readFileSync(join(dir, HOLDS_FILE), 'utf8');
    assert.equal(text.split('\n').length, 3);
    assert.deepEqual(readHolds(text).map((e) => e.rigMs), [10, 5010]);
    writeHolds(dir, []);
    assert.equal(existsSync(join(dir, HOLDS_FILE)), true);
    assert.equal(readFileSync(join(dir, HOLDS_FILE), 'utf8'), '');
    assert.deepEqual(readHolds(''), []);
  });

  test('a written file is read back in the order written, a line that is not an event skipped', () => {
    const dir = mkdtempSync(join(tmp, 'r-'));
    writeFileSync(join(dir, HOLDS_FILE), `${JSON.stringify(event(2))}\nnot json\n\n${JSON.stringify(event(1))}\n`);
    assert.deepEqual(readHolds(readFileSync(join(dir, HOLDS_FILE), 'utf8')).map((e) => e.at), [2, 1]);
  });
});
