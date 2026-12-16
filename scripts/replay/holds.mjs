// The floor hold's trace, as the replay rig logs it (docs/engineering/buffer-led-rung-plan.md, step 0). The player calls
// `window.__cinefilmHold(JSON.stringify(event))` whenever a hold tier's state changes and at each re-bank's start,
// undo and end (the engine's `onHold`; the event's shape and writer are frontend/src/player/holdTrace.js); the driver
// binds that name on the page, stamps each event with the stand-in's clock (`rigMs`, the clock `requests.json`'s `ms` is
// on) and writes them to `holds.jsonl`; `analyse.mjs` reads that file.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { HOLD_BINDING } from '../../frontend/src/player/curveBinding.js';

export { HOLD_BINDING };
export const HOLDS_FILE = 'holds.jsonl';
// A run of hours changes state a few thousand times at most: more is a runaway page, and is not kept.
export const MAX_EVENTS = 100000;

const TIERS = ['360p', '480p'];
const REBANKS = ['start', 'undo', 'done'];
const NUMBERS = ['aheadS', 'armKbps', 'releaseKbps', 'hungZeros', 'rateKbps', 'gateCap', 'applied', 'fetched'];
const MAX_CAUSE = 40;
const isNumberOrNull = (value) => value === null || (typeof value === 'number' && Number.isFinite(value));

/**
 * One event as the rig keeps it, or null when `value` is not one: `at` (ms on the engine's clock), a tier, `armed`,
 * `engaged` and `troubled` as booleans, the numbers (a number or null each), `rebank` (a word or null) and `cause`
 * (a short word or null). Only those fields are kept, and a `rigMs` of 0 or more.
 */
export function parseHold(value) {
  if (value === null || typeof value !== 'object') return null;
  const ok = typeof value.at === 'number' && Number.isFinite(value.at) && value.at >= 0
    && TIERS.includes(value.tier)
    && ['armed', 'engaged', 'troubled'].every((key) => typeof value[key] === 'boolean')
    && NUMBERS.every((key) => isNumberOrNull(value[key] ?? null))
    && (value.rebank === null || REBANKS.includes(value.rebank))
    && (value.cause === null || (typeof value.cause === 'string' && value.cause.length <= MAX_CAUSE));
  if (!ok) return null;
  const event = {
    at: value.at, tier: value.tier, armed: value.armed, engaged: value.engaged, troubled: value.troubled,
    rebank: value.rebank, cause: value.cause,
  };
  for (const key of NUMBERS) event[key] = value[key] ?? null;
  if (typeof value.rigMs === 'number' && Number.isFinite(value.rigMs) && value.rigMs >= 0) event.rigMs = value.rigMs;
  return event;
}

/** Parses a binding call's payload, or one line of `holds.jsonl` (text); null when it is not an event. */
export function parseCall(payload) {
  try {
    return parseHold(JSON.parse(payload));
  } catch {
    return null;
  }
}

/**
 * Binds the name on the page and appends each event it is called with to `events`, stamped `rigMs` with
 * `standIn.clockMs()` at the call (null before the stand-in's clock starts, then no stamp); a `rigMs` the page sent is
 * never believed. Call after `Runtime.enable`. A call that is not an event is dropped.
 */
export async function collectHolds(page, events, standIn = null) {
  page.on('Runtime.bindingCalled', (p) => {
    if (p?.name !== HOLD_BINDING || events.length >= MAX_EVENTS) return;
    const event = parseCall(p.payload);
    if (event === null) return;
    const { rigMs: _own, ...own } = event;
    const rigMs = standIn?.clockMs();
    events.push(Number.isFinite(rigMs) && rigMs >= 0 ? { ...own, rigMs } : own);
  });
  await page.send('Runtime.addBinding', { name: HOLD_BINDING });
}

/**
 * Writes `holds.jsonl` into `dir`, one event a line: an empty file when there is none, which says the run traced the
 * hold and it never changed (a run with no file is one made before the trace, or by a player that does not call it).
 */
export function writeHolds(dir, events) {
  writeFileSync(join(dir, HOLDS_FILE), events.map((e) => `${JSON.stringify(e)}\n`).join(''));
}

/** The events of a `holds.jsonl` text, in the order written; a line that is not an event is skipped. */
export function readHolds(text) {
  return text.split('\n').filter((line) => line.trim() !== '').map(parseCall).filter((event) => event !== null);
}
