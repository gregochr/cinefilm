// Turns a train-feed-logger log (`scripts/train-feed-logger.py`) into a `--positions` file for the replay, on the
// record's clock (`feed.mjs`, `parsePositions`).
//
//   node scripts/replay/make-positions.mjs --log <log.jsonl> --out <positions.json> [--record <record.json>]
//                                          [--zero <ISO time>]
//
// The clock. A record's minute n is its viewing's `startedAt` plus n minutes (`trace.mjs`, `clockOf`), and the stand-in
// feeds the player the latest fix at or before `startMinute x 60,000 + the replay's clock`, in milliseconds from that
// start (`standin.mjs`, `fixNow`). So a fix's `atMs` is its round's wall time (`t`, milliseconds since 1970, as the
// logger writes it) minus the record's `startedAt`. `--zero` names another wall time as the record's minute 0, for a
// record made on another day than the log or by a viewing that started later; the default is the record's own.
//
// Rounds. A line of the log is a round when it has a `round` number; the start and stop lines are not. A round gives
// a fix when its `feed.position` holds the seven fields the player's reader needs (a failed round has no `feed`, or
// no `position` in it, and gives none). A round before the record's start or after its last minute is left out.
//
// The file made holds real positions: it is written, mode 0600, outside any checkout, and never over a file that is
// there. The log may be anywhere and is only read. Nothing but counts is printed: no position, place, time or id.
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parsePositions, readText } from './feed.mjs';
import { assertOutsideCheckout } from './outside.mjs';
import { printable } from './text.mjs';
import { RECORD_PATH, loadRecord, traces } from './trace.mjs';

// The fields of a position answer the player's reader takes (`trainFeed.js`, `parseFix`).
const FIELDS = ['latitude', 'longitude', 'cmg', 'speed', 'age', 'time', 'mode'];
const LINE_LIMIT = 300;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * The record's minute 0 as milliseconds since 1970: `zero` (an ISO time with its zone) when given, else the record's
 * `startedAt`. Throws, never echoing the text, when it is not a time.
 */
export function zeroOf(record, zero) {
  if (zero !== undefined && !ISO.test(zero)) throw new Error('--zero must be an ISO time with its zone, like 2026-01-01T09:00:00Z');
  const at = Date.parse(zero ?? record?.startedAt);
  if (!Number.isFinite(at)) throw new Error('the record has no start time: give --zero');
  return at;
}

/** The record's length in milliseconds: the minutes of its traces. */
export function lengthOf(record) {
  return traces(record).sampled.length * 60000;
}

// The round's fix on the record's clock, or why it gives none: 'none' (no position in it), 'outside' or 'refused'.
function fixOf(round, zeroMs, lengthMs) {
  const position = round.feed?.position;
  if (position === null || typeof position !== 'object' || Array.isArray(position)) return { why: 'none' };
  if (!Number.isFinite(round.t)) return { why: 'none' };
  const atMs = round.t - zeroMs;
  if (atMs < 0 || atMs >= lengthMs) return { why: 'outside' };
  const entry = { atMs };
  for (const name of FIELDS) entry[name] = position[name];
  try {
    return { fix: parsePositions([entry])[0] };
  } catch {
    return { why: 'refused' };
  }
}

/**
 * The fixes in a log's text, on the clock of `zeroMs` (milliseconds since 1970), for a record `lengthMs` long, sorted:
 * `{ fixes, counts }`. `counts` holds `rounds` (lines that are rounds), `unreadable` (lines that are not JSON or not an
 * object), `withoutPosition`, `outside` (before the record's start or past its end), `refused` (a position the player's
 * reader would not take) and `written` (the fixes). Never echoes a value.
 */
export function fixesFromLog(text, zeroMs, lengthMs) {
  const counts = { rounds: 0, unreadable: 0, withoutPosition: 0, outside: 0, refused: 0, written: 0 };
  const fixes = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    let round;
    try {
      round = JSON.parse(line);
    } catch {
      round = null;
    }
    if (round === null || typeof round !== 'object' || Array.isArray(round)) {
      counts.unreadable += 1;
    } else if (Number.isFinite(round.round)) {
      counts.rounds += 1;
      const { fix, why } = fixOf(round, zeroMs, lengthMs);
      if (fix) fixes.push(fix);
      else counts[why === 'none' ? 'withoutPosition' : why] += 1;
    }
  }
  counts.written = fixes.length;
  return { fixes: fixes.sort((a, b) => a.atMs - b.atMs), counts };
}

/** The lines to print for a run's counts, and a warning when the first fix is after the record's start. */
export function reportLines({ fixes, counts }) {
  const lines = [
    `rounds read: ${counts.rounds}`,
    `fixes written: ${counts.written}`,
    `rounds without a position: ${counts.withoutPosition}`,
    `rounds with a position the player's reader refuses: ${counts.refused}`,
    `rounds outside the record: ${counts.outside}`,
    `lines that are not rounds and not readable: ${counts.unreadable}`,
  ];
  if (fixes.length === 0) lines.push('WARNING: no fix was written: the replay would have no position');
  else if (fixes[0].atMs > 0) {
    lines.push('WARNING: the first fix is after the record\'s start: a replay must start at or after it (--start)');
  }
  return lines;
}

const OPTIONS = new Set(['log', 'out', 'record', 'zero']);

/** The options of the command line: `{ log, out, record, zero }` (`record` and `zero` may be undefined). */
export function options(argv) {
  const given = new Map();
  for (let i = 0; i < argv.length; i += 2) {
    const name = argv[i]?.startsWith('--') ? argv[i].slice(2) : null;
    if (!OPTIONS.has(name)) throw new Error('unknown option');
    if (given.has(name)) throw new Error(`--${name} was given twice`);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`--${name} needs a value`);
    given.set(name, value);
  }
  for (const name of ['log', 'out']) if (!given.has(name)) throw new Error(`--${name} is needed`);
  return {
    log: given.get('log'), out: assertOutsideCheckout(given.get('out'), '--out'), record: given.get('record'), zero: given.get('zero'),
  };
}

/** Makes the file; returns the lines to print. Throws when the log cannot be read or the output is already there. */
export function makePositions(opt) {
  const record = loadRecord(opt.record ?? RECORD_PATH);
  const result = fixesFromLog(readText(opt.log, '--log'), zeroOf(record, opt.zero), lengthOf(record));
  if (result.fixes.length > 0) {
    try {
      writeFileSync(opt.out, JSON.stringify(result.fixes), { flag: 'wx', mode: 0o600 });
    } catch {
      throw new Error('--out cannot be written (a file may be there already: it is never written over)');
    }
  }
  return reportLines(result);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    for (const line of makePositions(options(process.argv.slice(2)))) console.log(printable(line, LINE_LIMIT));
  } catch (error) {
    console.error(printable(error?.message ?? error, LINE_LIMIT));
    process.exitCode = 1;
  }
}
