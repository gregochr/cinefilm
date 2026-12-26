// Replays a stretch of the 12 November journey: the real CineFilm player (built from this checkout) watches the
// stand-in film in a headless Chrome while the stand-in delivers it at the pace the record's link managed.
//
//   node scripts/replay/drive.mjs --start 24 --minutes 15 --trace sampled --name smoke
//
//   --start     the record minute the replay begins at (0 is 17:56:53)            default 0
//   --minutes   how long to run, in minutes of real time                            default 15
//   --trace     sampled (clean minutes at the sampled speed) or cautious (0.6 of it)  default sampled
//               (flat:<kbit/s> is a steady link, for checking the rig itself; jitter:<kbit/s>:<spread> is one figure
//               a minute drawn evenly from kbit/s x (1 - spread) to kbit/s x (1 + spread), from a fixed seed, so two
//               builds meet the same link: spread 0 to 0.99)
//   --name      the folder under scripts/replay/out/ for the results; the default is
//               run-<start>-<minutes>-<trace>, with the colons of a flat or jitter trace written as dashes
//   --tmp       where the browser's throwaway profile is made                       default the system temp folder
//   --fill      media (padding inside the picture's stream, so the browser's buffer weighs what a real rung
//               would) or null (padding the player's demuxer drops)                 default media
//   --wire      how heavy a segment is, as a multiple of its rung's average bitrate (1 to 1.5); the default,
//               1.08, is the MPEG-TS wrapping that the trace's stalled minutes are worked out with
//   --encoder   off, or how many times faster than real time the server's encoder runs (1 to 200; about 19 at 480p
//               on the real one): then the server's one encoder playhead per session is modelled, and a request
//               far from the playhead restarts the encoder there (playhead.mjs)         default off
//   --encoder-start-ms  with --encoder: the time from an encoder run's start (a restart or a new session) to its first
//               segment, in ms (0 to 60000); not measured on the real server                default 0
//   --away      make the run one the player takes to be away from home, so that the train look-ahead runs (the rig's
//               own round trip is 115 ms, over the player's 20 ms line, and the operator lookup fails: the player
//               decides it is away; the summary says what it decided)
//   --positions a JSON file of timed fixes the train's feed answers from, by the record's clock (needs --away); the
//               file stays where it is and only counts are kept (feed.mjs)
//   --map       a JSON file: the link map GET /api/journeys/link-map answers (needs --away), each stretch
//               { from, to, need, durationS } (durationS, optional, is the crossing a moving train takes); without it the
//               answer is a map with no journeys
//   --session-expiry  with --encoder: after this many minutes (1 to 60) with no request a session is rebuilt, as the
//               real server's is after ten (SessionManager): the next segment request restarts the encoder, and the
//               summary counts them                                                          default off
//   --out-dir   a folder, outside any checkout, for the run's folder: needed when the run is given --positions or
//               --map (what follows a journey is never kept in scripts/replay/out); analyse.mjs takes it as its
//               second argument
//   --record    a playback-health record file (the shape of scripts/replay/record/) to pace the link by, in place of the
//               repository's own of 12 November: a real journey's own record, so its bad spells meet its places. It must
//               be outside any checkout and needs --out-dir. The summary then prints minutes, never the record's clock
//               times, and leaves out what is 12 November's (its six spells)
//   --ladder    with --record, needed: the ladder the record's viewing played on, 2026-11-12 (before the 240p floor of #123) or
//               current; the file names none. Refused without --record
//   --fragments a viewer run's segments.json: pace the link second by second from what each fragment of that run
//               carried (fragments.mjs), in place of --trace and --record. --start and --minutes then count minutes of
//               that run; the trace ends at a gap of over 120 s with no fragment and no sample. Outside any checkout, and
//               needs --out-dir. Alongside curve.jsonl the run writes holds.jsonl, the floor hold's trace (holds.mjs), and trace.json, the per-second trace itself
//   --short-buffer  run the app with the player's short buffer on (short-buffer-plan.md): built apart, into
//               scripts/replay/dist-short, with the option's default turned on in memory (short-buffer.mjs); the summary
//               says so, and analyse.mjs shows the record's three figures and the depth
//   --rebuild   build the app again first (do this after the checkout changes)
//
// Ctrl-C (or SIGTERM) ends the replay early. Its results are written once the driver has looked at the film for the
// first time (five seconds in); before that nothing is written, the run's folder is not made, and an earlier run of
// the same name stays as it was. A second Ctrl-C quits at once (code 130), stops Chrome as far as it can and writes
// nothing. The exit code is 0 when the run ran to its end or a stop was asked for, even when the build, the making of
// the picture or Chrome died of the same Ctrl-C (in a terminal it reaches them too); 1 when it failed and no stop
// had been asked for before the failure or within the short wait that follows it (a stop asked for later, during the
// clean-up, does not excuse it): a refused option, a failed build, Chrome not starting or going away part-way.
//
// Output (only once there is something to write): scripts/replay/out/<name>/ holds health.json (the stand-in's
// figures of the viewing's last playback-health report), samples.json (every 5 s: playhead, buffer, what the screen
// says), requests.json (every answer the stand-in sent, with when the player cut one short), delivered.json (the bytes
// the stand-in let through the link in each replay minute, as it counted them) and summary.txt (the table printed at
// the end). Failing to write them is a failure whatever stop was asked for: one line says so, and the exit code is 1.
//
// The options, the choice of the final report, the summary and the small helpers are tested; `main`, which starts
// Chrome and the build, cannot run in CI and is checked by hand (docs/engineering/home-replay.md).
import { spawn, spawnSync } from 'node:child_process';
import { accessSync, mkdirSync, writeFileSync } from 'node:fs';
import { collectCurve, writeCurve } from './curve.mjs';
import { readFragments, writeTrace } from './fragments.mjs';
import { collectHolds, writeHolds } from './holds.mjs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runDir } from './analyse.mjs';
import { launchChrome, sleep } from './cdp.mjs';
import { feedTarget, makeCertificate, readMap, readPositions, EMPTY_MAP, parseMap } from './feed.mjs';
import { minuteRate } from './link.mjs';
import { makeTemplate, TEMPLATE_PATH } from './make-template.mjs';
import { startStandIn } from './standin.mjs';
import { isRunName, printable } from './text.mjs';
import { assertOutsideCheckout, inCheckout } from './outside.mjs';
import { BUNDLED_LADDER, LADDERS, clockOf, jitterTrace, loadRecord, rowsByMinute, traces, WIRE } from './trace.mjs';
import { loadTemplate } from './ts.mjs';
import { isAway } from '../../frontend/src/player/environment.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const FRONTEND = join(HERE, '..', '..', 'frontend');
const VITE = join(FRONTEND, 'node_modules', 'vite', 'bin', 'vite.js');
const DIST = join(HERE, 'dist');
const DIST_SHORT = join(HERE, 'dist-short');
const SHORT_CONFIG = join(HERE, 'vite.short-buffer.config.mjs');
const FILM = join(FRONTEND, 'src', 'test', 'fixtures', 'film-heat.json');
const PORT = 5301;
const SAMPLE_MS = 5000;
const STILL_MS = 20000; // a wait this much longer than a sample's own means the machine stood still
const LINE_LIMIT = 300;
const FLAT_MINUTES = 400;
const NO_RECORD = { startedAt: new Date(0).toISOString(), report: { minutes: [] } };
const MAX_PAGE_ERRORS = 100;
const RUNGS = ['-', 'orig', '1080', '720', '480', '360', '240', '352'];
const RUNG_IDS = ['original', '1080p', '720p', '480p', '360p', '240p', '352p'];

// ---- options -----------------------------------------------------------------------------------------------------

const VALUE_OPTIONS = new Set([
  'start', 'minutes', 'trace', 'name', 'fill', 'wire', 'tmp', 'encoder', 'encoder-start-ms', 'positions', 'map', 'out-dir', 'session-expiry', 'record', 'ladder', 'fragments',
]);
const FLAG_OPTIONS = new Set(['rebuild', 'away', 'short-buffer']);
const WHOLE = /^\d{1,9}$/;
const DECIMAL = /^\d{1,3}(?:\.\d{1,6})?$/;
const FLAT = /^flat:\d{1,7}$/;
const JITTER = /^jitter:([1-9]\d{0,6}):(0(?:\.\d{1,2})?)$/;

// Reads the option at argv[i]: puts its raw text (or `true`, for a flag) in `given` and returns how many
// arguments it took. Refuses what it does not know, a repeat, and an option without its value.
function takeOption(argv, i, given) {
  const arg = argv[i];
  const name = arg.startsWith('--') ? arg.slice(2) : null;
  if (!FLAG_OPTIONS.has(name) && !VALUE_OPTIONS.has(name)) throw new Error(`unknown option ${printable(arg, 40)}`);
  if (given.has(name)) throw new Error(`--${name} was given twice`);
  if (FLAG_OPTIONS.has(name)) {
    given.set(name, true);
    return 1;
  }
  const value = argv[i + 1];
  if (value === undefined || value.startsWith('--')) throw new Error(`--${name} needs a value`);
  given.set(name, value);
  return 2;
}

function readArgs(argv) {
  const given = new Map();
  let i = 0;
  while (i < argv.length) i += takeOption(argv, i, given);
  return given;
}

function whole(given, name, fallback, least) {
  const text = given.get(name);
  if (text === undefined) return fallback;
  if (!WHOLE.test(text) || Number(text) < least) {
    throw new Error(`--${name} must be a whole number, ${least} or more`);
  }
  return Number(text);
}

function oneOf(given, name, fallback, allowed) {
  const text = given.get(name) ?? fallback;
  if (!allowed.includes(text)) throw new Error(`--${name} must be ${allowed.join(' or ')}`);
  return text;
}

function traceOption(given) {
  if (given.has('fragments')) {
    if (['trace', 'record', 'positions', 'map'].some((name) => given.has(name))) {
      throw new Error('--fragments paces the link itself: it takes no --trace, --record, --positions or --map');
    }
    return 'fragments';
  }
  const text = given.get('trace') ?? 'sampled';
  if (text !== 'sampled' && text !== 'cautious' && !FLAT.test(text) && !JITTER.test(text)) {
    throw new Error('--trace must be sampled, cautious, flat:<whole kbit/s> or jitter:<whole kbit/s>:<spread from 0 to 0.99>');
  }
  return text;
}

function wireOption(given) {
  const text = given.get('wire');
  if (text === undefined) return WIRE;
  if (!DECIMAL.test(text) || Number(text) < 1 || Number(text) > 1.5) {
    throw new Error('--wire must be a number from 1 to 1.5');
  }
  return Number(text);
}

// null (off) or a speed in multiples of real time.
function encoderOption(given) {
  const text = given.get('encoder') ?? 'off';
  if (text === 'off') return null;
  if (!DECIMAL.test(text) || Number(text) < 1 || Number(text) > 200) {
    throw new Error('--encoder must be off or a number from 1 to 200');
  }
  return Number(text);
}

function encoderStartOption(given) {
  const text = given.get('encoder-start-ms') ?? '0';
  if (!WHOLE.test(text) || Number(text) > 60000) throw new Error('--encoder-start-ms must be a whole number from 0 to 60000');
  return Number(text);
}

function nameOption(given, fallback) {
  const text = given.get('name') ?? fallback;
  if (!isRunName(text)) {
    throw new Error('--name must be 1 to 60 characters: letters, digits, dot, dash and underscore, and not . or ..');
  }
  return text;
}

function tmpOption(given) {
  const text = given.get('tmp') ?? tmpdir();
  if (text === '' || text.includes('\0')) throw new Error('--tmp must be a folder');
  return text;
}

// A file's path as given, made absolute from where the driver was started; it may be anywhere. Null when not given.
function fileOption(given, name) {
  const text = given.get(name);
  if (text === undefined) return null;
  if (text === '' || text.includes('\0')) throw new Error(`--${name} must be the path of a file`);
  if (!given.has('away')) throw new Error(`--${name} needs --away: the look-ahead runs only when the player is away`);
  return resolve(text);
}

// null (off) or the minutes a session may go quiet before it is rebuilt; it needs the encoder's model.
function sessionExpiryOption(given) {
  const text = given.get('session-expiry');
  if (text === undefined) return null;
  if (!WHOLE.test(text) || Number(text) < 1 || Number(text) > 60) throw new Error('--session-expiry must be a whole number of minutes, 1 to 60');
  if (!given.has('encoder')) throw new Error('--session-expiry needs --encoder: the rebuilt session\'s encoder is the modelled one');
  return Number(text);
}

// The folder for the run's results, outside any checkout (absolute), or null. A run given a journey's files needs one.
function outDirOption(given) {
  const text = given.get('out-dir');
  if (text === undefined) {
    if (given.has('positions') || given.has('map') || given.has('record')) {
      throw new Error('--positions, --map and --record need --out-dir: what follows a journey is written outside the checkout only');
    }
    if (given.has('fragments')) {
      throw new Error('--fragments needs --out-dir: what follows a journey is written outside the checkout only');
    }
    return null;
  }
  return assertOutsideCheckout(text, '--out-dir');
}

// The ladder a record's viewing played on (`trace.mjs`, `LADDERS`): needed with `--record`, whose file names none, and
// refused without it, because the bundled record has its own.
function ladderOption(given) {
  const text = given.get('ladder');
  if (!given.has('record')) {
    if (text !== undefined) throw new Error('--ladder needs --record: the repository\'s own record has its own ladder');
    return BUNDLED_LADDER;
  }
  if (text === undefined || !Object.hasOwn(LADDERS, text)) {
    throw new Error(`--record needs --ladder: ${Object.keys(LADDERS).join(' or ')}`);
  }
  return text;
}

// A record file outside any checkout, absolute, or null for the repository's own.
function recordOption(given) {
  const text = given.get('record');
  return text === undefined ? null : assertOutsideCheckout(text, '--record');
}

// A viewer run's segments.json outside any checkout, absolute, or null.
function fragmentsOption(given) {
  const text = given.get('fragments');
  return text === undefined ? null : assertOutsideCheckout(text, '--fragments');
}

/** The options from the command line's arguments (without the program's own two), checked. Throws on any refusal. */
export function options(argv) {
  const given = readArgs(argv);
  const start = whole(given, 'start', 0, 0);
  const minutes = whole(given, 'minutes', 15, 1);
  const trace = traceOption(given);
  return {
    start,
    minutes,
    trace,
    name: nameOption(given, `run-${start}-${minutes}-${trace.replaceAll(':', '-')}`),
    tmp: tmpOption(given),
    fill: oneOf(given, 'fill', 'media', ['media', 'null']),
    wire: wireOption(given),
    encoder: encoderOption(given),
    encoderStartMs: encoderStartOption(given),
    rebuild: given.has('rebuild'),
    away: given.has('away'),
    shortBuffer: given.has('short-buffer'),
    positions: fileOption(given, 'positions'),
    map: fileOption(given, 'map'),
    record: recordOption(given),
    fragments: fragmentsOption(given),
    ladder: ladderOption(given),
    outDir: outDirOption(given),
    sessionExpiry: sessionExpiryOption(given),
  };
}

/** Whether the run follows a journey: it was given real positions, a real map or a real record. Its results depend on them. */
export function followsJourney(opt) {
  return opt.positions !== null || opt.map !== null || (opt.record ?? null) !== null || (opt.fragments ?? null) !== null;
}

// A moment of the record as the summary writes it: the record's wall-clock time for the repository's own record (12
// November, already public), and for any other the offset from its start, which says nothing of the day or the hour.
function momentOf(opt, record, minute) {
  if (!opt.record && !opt.fragments) return clockOf(record, minute);
  const total = minute * 60;
  const two = (n) => String(n).padStart(2, '0');
  return `+${two(Math.floor(total / 3600))}:${two(Math.floor(total / 60) % 60)}:${two(total % 60)}`;
}
// What the record is called in the summary's own words.
const recordName = (opt) => (opt.record ? 'the record' : opt.fragments ? 'no record' : '12 Nov');

/**
 * The folder of the run's results: `<out-dir>/<name>` when `--out-dir` was given, else `scripts/replay/out/<name>`,
 * which keeps position-free results only. Throws for a run that follows a journey when its folder is in a checkout
 * (or is the default one), whatever the options said: this is the one place the folder is chosen.
 */
export function resultsDir(opt) {
  const dir = runDir(opt.name, opt.outDir ?? undefined);
  if (followsJourney(opt) && (opt.outDir === null || inCheckout(dir))) {
    throw new Error('the results of a run that follows a journey are never written inside a checkout');
  }
  return dir;
}

/**
 * The trace's kbit/s for each record minute, from the options and the record. Throws when `--start` is past it, or
 * when the run would not end within it (`--start` plus `--minutes` over its length).
 */
export function traceFor(opt, record, fragments = null) {
  if (fragments) {
    // One figure a second: whole minutes only, and the link holds its last figure past the end, so a run may not go there.
    const length = Math.floor(fragments.rates.length / 60);
    if (opt.start >= length) throw new Error(`--start must be from 0 to ${Math.max(length - 1, 0)}: the fragments run ${length} whole minutes`);
    if (opt.start + opt.minutes > length) throw new Error(`--start plus --minutes must be ${length} or less: the fragments run ${length} whole minutes`);
    return fragments;
  }
  const flat = /^flat:(\d+)$/.exec(opt.trace);
  const jitter = JITTER.exec(opt.trace);
  let trace;
  if (flat) {
    trace = new Array(FLAT_MINUTES).fill(Number(flat[1]));
  } else if (jitter) {
    trace = jitterTrace({ kbps: Number(jitter[1]), spread: Number(jitter[2]), minutes: FLAT_MINUTES });
  } else {
    // A record from outside has the film's own rate on the original rung, which it does not carry: no figure there.
    const both = traces(record, opt.ladder, opt.record ? null : undefined);
    trace = opt.trace === 'cautious' ? both.cautious : both.sampled;
  }
  if (opt.start >= trace.length) throw new Error(`--start must be from 0 to ${trace.length - 1}`);
  if (opt.start + opt.minutes > trace.length) {
    throw new Error(`--start plus --minutes must be ${trace.length} or less`);
  }
  return trace;
}

/**
 * What the last viewing's reports said of held-film upgrades, in the order they came: `{ ms, passes, upgradedMs }` for
 * each readable report with a numeric `heldUpgradedMs`, `ms` being the replay clock when the stand-in took it. The
 * minute rows of a report carry no such figure, so the proof's "upgraded by minute 45" is read from these.
 */
export function upgradeSeries(healthReports) {
  const readable = healthReports.filter((entry) => entry.report);
  if (readable.length === 0) return [];
  const last = Math.max(...readable.map((entry) => entry.viewing));
  return readable
    .filter((entry) => entry.viewing === last && Number.isFinite(entry.report.heldUpgradedMs) && Number.isFinite(entry.ms))
    .map((entry) => ({ ms: entry.ms, passes: entry.report.heldUpgradePasses ?? null, upgradedMs: entry.report.heldUpgradedMs }));
}

// ---- the viewing's report -----------------------------------------------------------------------------------------

/**
 * The run's report from what the stand-in kept: among the entries that hold a report, the one with the highest `seq`
 * in the last viewing (the highest `viewing` number); a later entry wins a tie, and a report without a `seq` counts
 * as 0. Returns `{ final, readable, viewings }` (that entry, how many reports there were, how many viewings sent
 * one), or null when none was readable.
 */
export function pickFinal(healthReports) {
  const readable = healthReports.filter((entry) => entry.report);
  if (readable.length === 0) return null;
  const viewings = new Set(readable.map((entry) => entry.viewing));
  const last = Math.max(...viewings);
  let final = null;
  for (const entry of readable) {
    if (entry.viewing === last && (final === null || (entry.report.seq ?? 0) >= (final.report.seq ?? 0))) final = entry;
  }
  return { final, readable: readable.length, viewings: viewings.size };
}

// ---- the summary --------------------------------------------------------------------------------------------------

const pad = (value, width) => String(value).padStart(width);
const rungName = (code) => RUNGS[code] ?? '-';
const secondsOf = (ms) => Math.round(ms / 1000);

function headerLine(opt, record) {
  const span = `${momentOf(opt, record, opt.start)} to ${momentOf(opt, record, opt.start + opt.minutes)}`;
  const last = opt.start + opt.minutes - 1;
  const other = opt.record ? ', record from outside the checkout' : opt.fragments ? ', fragments from outside the checkout' : '';
  return `Replay of record minutes ${opt.start} to ${last} (${span}), ${opt.trace} trace${other}, ${opt.fill} padding, `
    + `segments at ${opt.wire} of their rung's average bitrate${opt.shortBuffer ? ', short buffer on' : ''}`;
}

function minuteLine({ opt, m, record, trace, row, old, asked }) {
  const cut = asked.filter((r) => r.aborted).length;
  const cutNote = cut ? ` (${cut} cut)` : '';
  const rungs = [...new Set(asked.map((r) => r.rung))].join(',');
  const replayed = row
    ? [`${secondsOf(row[4])}`, rungName(row[2]), rungName(row[6]), `${row[5]}s`]
    : ['-', '-', '-', '-'];
  const before = old ? [`${secondsOf(old[4])}s`, rungName(old[2])] : ['-', '-'];
  const left = `${pad(m, 4)}   ${momentOf(opt, record, m)} ${pad(minuteRate(trace, m), 5)}   |`;
  const middle = `${pad(replayed[0], 5)}s ${pad(replayed[1], 6)} ${pad(replayed[2], 7)} ${pad(replayed[3], 5)}`;
  const asking = pad(`${asked.length}${cutNote} ${rungs}`, 14);
  return `${left}        ${middle}  ${asking} |        ${pad(before[0], 5)} ${pad(before[1], 6)}`;
}

function minuteLines({ opt, record, trace, report, requests }) {
  const original = rowsByMinute(record);
  const replayRows = new Map((report?.minutes ?? []).map((row) => [row[0], row]));
  const segments = requests.filter((r) => r.kind === 'segment');
  const lines = [];
  let replayStalled = 0;
  let originalStalled = 0;
  for (let i = 0; i < opt.minutes; i += 1) {
    const m = opt.start + i;
    const row = replayRows.get(i);
    const old = original.get(m);
    const asked = segments.filter((r) => r.ms !== null && Math.floor(r.ms / 60000) === i);
    lines.push(minuteLine({ opt, m, record, trace, row, old, asked }));
    replayStalled += row ? row[4] : 0;
    originalStalled += old ? old[4] : 0;
  }
  lines.push('', `stalled in the replay: ${secondsOf(replayStalled)} s; `
    + (opt.fragments ? 'no record to compare' : `${opt.record ? 'in the record' : 'on 12 November'} in the same minutes: ${secondsOf(originalStalled)} s`));
  return lines;
}

function reportLines(report) {
  if (!report) return ['NO HEALTH REPORT ARRIVED: the figures above are not to be trusted.'];
  const rungs = Object.entries(report.rungMs ?? {}).map(([id, ms]) => `${id} ${secondsOf(ms)}`).join(', ');
  return [
    `the report: ${report.stallCount} stalls, ${secondsOf(report.stallMs)} s stalled, `
      + `${secondsOf(report.watchedMs)} s watched, longest stall ${secondsOf(report.longestStallMs)} s, `
      + `start-up ${report.startupMs} ms`,
    `            steps down ${report.stepsDown}, steps up ${report.stepsUp}, timeouts ${report.timeouts}, `
      + `network errors ${report.netErrors}, reconnects ${report.reconnectCount}, recoveries ${report.recoveries}, `
      + `fell back ${report.fellBack}, engine ${report.engine}, environment ${report.environment}`,
    `            time on each rung (s): ${rungs}`,
  ];
}

function requestLines(requests) {
  const lines = [];
  // The first session that was made: one cut while held in a dead link, or refused, has no probe or start rung.
  const sessions = requests.filter((r) => r.kind === 'session');
  const session = sessions.find((r) => !r.aborted && r.status === 200);
  if (session) lines.push(`the session: probe ${session.probeKbps} kbit/s, start rung ${session.startRung}`);
  else if (sessions.length > 0) lines.push('the session: none was made (every request for one was cut or refused)');
  const segments = requests.filter((r) => r.kind === 'segment');
  const cut = segments.filter((r) => r.aborted).length;
  const byRung = RUNG_IDS
    .map((id) => ({ id, n: segments.filter((r) => r.rung === id).length }))
    .filter((entry) => entry.n > 0)
    .map((entry) => `${entry.id} ${entry.n}`)
    .join(', ');
  lines.push(`segments asked for: ${segments.length} (${cut} cut short by the player); by rung: ${byRung}`);
  return lines;
}

// What the modelled encoder did (playhead.mjs), only when it was on. Segments lost and asked again (a request for a
// segment made and then deleted, which the server only waits for, then answers 503; a restart after a stop with such a
// segment asked for) come from a fight between fetchers or from a reload that threw the player's buffer away.
function encoderLines(opt, requests) {
  if (!opt.encoder) return [];
  const segments = requests.filter((r) => r.kind === 'segment');
  const why = (reason) => segments.filter((r) => r.restart === reason).length;
  const restarts = segments.filter((r) => r.restart).length;
  const lines = [`the encoder at ${opt.encoder} times real time: ${restarts} restarts (${why('ahead')} ahead, ${why('behind')} behind, `
    + `${why('stopped')} after it stopped, ${why('lost-stop')} after a stop with a lost segment${opt.sessionExpiry ? `, ${why('rebuilt')} after a rebuild` : ''}), `
    + `${segments.filter((r) => r.waitMs).length} segments waited for, ${segments.filter((r) => r.status === 503).length} answered 503; `
    + `segments lost and asked again: deleted ${segments.filter((r) => r.deleted).length}, lost-stop ${why('lost-stop')}`];
  if (opt.sessionExpiry) {
    const rebuilt = requests.filter((r) => r.rebuilt).length;
    const first = segments.filter((r) => r.restart === 'rebuilt');
    lines.push(`sessions quiet for ${opt.sessionExpiry} minutes: ${rebuilt} rebuilt; the encoder restarted after ${first.length} of them, `
      + `${first.filter((r) => r.status === 503).length} of those answered 503`);
  }
  return lines;
}

const times = (n) => `${n} time${n === 1 ? '' : 's'}`;

/**
 * What the train look-ahead was given, only for a run with `--away`: whether the player decided it was away (its own
 * `isAway` on what its last report says), the feed's answers and the map's. `lookahead` holds `fixes` (how many the
 * positions file had, or null when none was given), `feed` (`{ fixes, none }`, the answers by whether they held a
 * fix), `map` (`{ tracks, points, stretches }`) and `mapGiven`. Counts only: no position, place or time.
 */
export function lookaheadLines(opt, report, requests, lookahead) {
  if (!opt.away) return [];
  const lines = [];
  if (report) {
    const away = isAway({ environment: report.environment, latencyMs: report.latencyMs });
    const said = `the player decided: environment ${report.environment}, round trip ${report.latencyMs} ms`;
    lines.push(away ? `away: yes (${said})` : `WARNING: NOT AWAY (${said}): the look-ahead did not run`);
  } else {
    lines.push('away: not known, no health report arrived');
  }
  if (lookahead.fixes === null) {
    lines.push('the train\'s feed: none given (--positions), so the player\'s asks for it fail');
  } else {
    const asked = lookahead.feed.fixes + lookahead.feed.none;
    lines.push(`the train's feed: ${lookahead.fixes} fixes given; asked ${times(asked)}: `
      + `${lookahead.feed.fixes} answered with a fix, ${lookahead.feed.none} with none`);
  }
  if (lookahead.fixes !== null && lookahead.feed.fixes === 0) {
    lines.push('WARNING: the feed gave no fix: the player asks once for each network change before its first fix, so '
      + 'there was no look-ahead (the first fix must be at or before the run\'s start)');
  }
  const answers = requests.filter((r) => r.kind === 'link-map').length;
  const { tracks, stretches } = lookahead.map;
  lines.push(`the link map: ${lookahead.mapGiven ? 'given (--map)' : 'none given, a map with no journeys'}, `
    + `${tracks} tracks and ${stretches} stretches; asked ${times(answers)}`);
  return lines;
}

function endLines(samples, pageErrors) {
  const lines = [];
  const last = samples[samples.length - 1];
  if (last) lines.push(`at the end: playhead ${last.t} s, ${last.ahead} s buffered, the screen says "${last.pill ?? ''}"`);
  if (pageErrors.length) {
    lines.push(`page errors and warnings (${pageErrors.length}), first three:`);
    for (const error of pageErrors.slice(0, 3)) lines.push(`  ${error}`);
  }
  return lines;
}

function warningLines(warnings, viewings) {
  const lines = warnings.map((warning) => `WARNING: ${warning}`);
  if (viewings > 1) {
    lines.push(`WARNING: the player started ${viewings} viewings in this run: the report is the last one's, `
      + 'and the requests and samples are of all of them');
  }
  return lines;
}

/** The text of summary.txt: one printable line per line, none longer than 300 characters. */
export function summarise({
  opt, record, trace, final, viewings = 1, samples, requests, pageErrors, warnings = [], lookahead = null,
}) {
  const report = final?.report ?? null;
  const lines = [
    ...warningLines(warnings, viewings),
    headerLine(opt, record),
    '',
    `minute clock     link   | replay: stalled played fetched ahead  asked(net) | ${recordName(opt)}: stalled played`,
    ...minuteLines({ opt, record, trace, report, requests }),
    ...reportLines(report),
    ...requestLines(requests),
    ...encoderLines(opt, requests),
    ...(lookahead ? lookaheadLines(opt, report, requests, lookahead) : []),
    ...endLines(samples, pageErrors),
  ];
  return lines.map((line) => printable(line, LINE_LIMIT)).join('\n');
}

// ---- what is read from the page ----------------------------------------------------------------------------------

// What is read from the page every five seconds. It only looks: the player is not touched.
export const SAMPLE = `(() => {
  const v = document.querySelector('video');
  const text = (selector) => document.querySelector(selector)?.textContent?.trim() ?? null;
  if (!v) return { video: false, body: document.body.innerText.slice(0, 160) };
  // The quality line under the title, part by part (not the words for a screen reader before them). The controls only
  // fade when they hide, so it is read then too. Kept as \`pill\`, the name older records use.
  const quality = [...document.querySelectorAll('.player__quality [data-testid="meta-part"]')]
    .map((part) => part.textContent.trim()).join(', ');
  let ahead = 0;
  const b = v.buffered;
  const t = v.currentTime;
  for (let i = 0; i < b.length; i += 1) {
    if (b.start(i) <= t + 0.5 && b.end(i) >= t) {
      let end = b.end(i);
      for (let j = i + 1; j < b.length && b.start(j) - end <= 0.5; j += 1) end = b.end(j);
      ahead = end - t;
      break;
    }
  }
  return {
    video: true, t: Math.round(t * 10) / 10, paused: v.paused, ended: v.ended, duration: Math.round(v.duration * 10) / 10, readyState: v.readyState,
    ahead: Math.round(ahead * 10) / 10, ranges: b.length, height: v.videoHeight,
    sound: (v.webkitAudioDecodedByteCount ?? 0) > 0,
    // The viewer (viewer.mjs --film) runs this on the live site, which may hold an older release, or be rolled back to
    // one, where the corner indicator is still \`.pill\`.
    pill: quality || text('.pill'), buffering: text('.buffering__text'), toast: text('.toast'),
    stepDown: text('.stepdown__text'),
    card: text('.slow-card__title'), reconnecting: /Reconnecting/.test(document.body.innerText),
  };
})()`;

// The "Where are you watching?" card cannot be answered by the app (the browser reaches no outside host, so it
// cannot name the network). A viewer would answer or wave it away: it is waved away once with "Not now".
const DISMISS = `(() => {
  const b = [...document.querySelectorAll('.slow-card__actions button')].find((x) => /not now/i.test(x.textContent));
  if (b) b.click();
  return !!b;
})()`;

const SAMPLE_NUMBERS = ['t', 'duration', 'ahead', 'ranges', 'height', 'readyState'];
const SAMPLE_FLAGS = ['video', 'paused', 'ended', 'sound', 'reconnecting'];
const SAMPLE_TEXTS = ['pill', 'buffering', 'toast', 'stepDown', 'card', 'body', 'error'];

/**
 * One sample as it is kept, rebuilt field by field from what the page said: numbers that are finite (else null),
 * flags that are true (else false), and texts through `printable` (200 characters). Anything else is dropped.
 */
export function cleanSample(raw) {
  const source = raw !== null && typeof raw === 'object' ? raw : {};
  const clean = {};
  copyKeys(clean, source, SAMPLE_FLAGS, (value) => value === true);
  copyKeys(clean, source, SAMPLE_NUMBERS, (value) => (Number.isFinite(value) ? value : null));
  copyKeys(clean, source, SAMPLE_TEXTS, (value) => (typeof value === 'string' ? printable(value, 200) : null));
  return clean;
}

// Copies the keys of `keys` that `source` has, each turned by `convert`. No key is made up, none but these is copied.
function copyKeys(clean, source, keys, convert) {
  for (const key of keys) {
    if (Object.hasOwn(source, key)) clean[key] = convert(source[key]);
  }
}

/** Keeps a text from the page (an exception, a console error) as a printable line of at most 300 characters. */
export function notePageError(errors, text) {
  if (errors.length < MAX_PAGE_ERRORS) errors.push(printable(text, 300));
}

/** The text of a console call's arguments: each one's value, else its description, else nothing; joined by spaces. */
export function consoleText(args) {
  const list = Array.isArray(args) ? args : [];
  return list.map((arg) => String(arg?.value ?? arg?.description ?? '')).join(' ');
}

/** The warning for a wait that took far longer than a sample's own (the machine slept), or null. */
export function standStillWarning(elapsedMs, replaySecond) {
  if (elapsedMs <= SAMPLE_MS + STILL_MS) return null;
  return `the machine stood still for ${Math.round(elapsedMs / 1000)} s at replay second ${replaySecond}: `
    + 'nothing after that is to be trusted';
}

// ---- stopping -----------------------------------------------------------------------------------------------------

/** A flag that a signal sets, and a wait that it cuts short. */
export function createStop() {
  let stopped = false;
  let wake = null;
  return {
    get stopped() {
      return stopped;
    },
    trigger() {
      stopped = true;
      if (wake) wake();
    },
    wait(ms) {
      return new Promise((resolve) => {
        const done = () => {
          clearTimeout(timer);
          wake = null;
          resolve();
        };
        const timer = setTimeout(done, ms);
        wake = done;
        if (stopped) done();
      });
    },
  };
}

// The first signal ends the replay (see the header for what is then written); a second one quits at once. (While the
// app is being built the process is waiting for the build, so a signal then is seen when the build has ended.)
function watchSignals(stop, held) {
  const onSignal = () => {
    if (stop.stopped) {
      if (held.kill) held.kill();
      process.exit(130);
    }
    say('stopping (a second Ctrl-C quits at once)');
    stop.trigger();
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
}

/**
 * Takes `port` on 127.0.0.1 and holds it until the caller closes the server it returns, so that a second replay
 * stops here, with an error, before it builds, makes a picture or starts a browser.
 */
export function claimPort(port) {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', (error) => reject(portError(port, error)));
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

/**
 * The error to report for a failure to listen on `port`: for EADDRINUSE, the clear message of a second replay;
 * any other error as it is.
 */
export function portError(port, error) {
  if (error?.code === 'EADDRINUSE') return new Error(`port ${port} is in use: is another replay running?`);
  return error;
}

// The stand-in's own bind can still lose the port in the moment after the claim was let go.
async function startOnPort(settings) {
  try {
    return await startStandIn(settings);
  } catch (error) {
    throw portError(PORT, error);
  }
}

// ---- the build, the film's picture, the Mac ---------------------------------------------------------------------

function say(text) {
  console.log(printable(text, LINE_LIMIT));
}

/**
 * What builds the app: this Node running Vite's own script, by absolute paths, in `frontend/`. With `shortBuffer` the
 * build is into its own folder, by the config that turns the player's short buffer on (short-buffer.mjs).
 */
export function buildCommand(shortBuffer = false) {
  return {
    file: process.execPath,
    args: shortBuffer
      ? [VITE, 'build', '--config', SHORT_CONFIG, '--outDir', DIST_SHORT, '--emptyOutDir']
      : [VITE, 'build', '--outDir', DIST, '--emptyOutDir'],
    cwd: FRONTEND,
  };
}

/** The folder the app is served from: the short-buffer build's own, or the ordinary one. */
export const distFor = (shortBuffer) => (shortBuffer ? DIST_SHORT : DIST);

function ensureBuild(rebuild, shortBuffer) {
  if (!rebuild) {
    try {
      accessSync(join(distFor(shortBuffer), 'index.html'));
      return;
    } catch {
      // Not built yet.
    }
  }
  say(`building the app into scripts/replay/${shortBuffer ? 'dist-short, with the short buffer on' : 'dist'} ...`);
  const { file, args, cwd } = buildCommand(shortBuffer);
  const built = spawnSync(file, args, { cwd, stdio: 'ignore' });
  if (built.status !== 0) throw new Error('the app did not build (run `npm ci` in frontend/ first)');
}

/**
 * The film's picture: loaded from `path`; made by `make` when loading fails because the file is not there, and
 * again when it is one made before templates held noise at each audio rate (its audio would then weigh nothing, and
 * a run on it would read as lighter than the real server's). Any other failure (a file that is not a template) is
 * the caller's.
 */
export async function templateFor({ path, make, load = loadTemplate, log = say }) {
  try {
    const found = load(path);
    if (!found.silence || found.noise) return found;
    log('the stand-in film\'s picture is from before its sound was made as heavy as a rung\'s: making it again ...');
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
    log('making the stand-in film\'s picture ...');
  }
  await make();
  return load(path);
}

// A replay runs on the wall clock, so the Mac must not doze off part-way: caffeinate ends by itself with this process.
export function keepAwake() {
  const awake = spawn('/usr/bin/caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' });
  awake.on('error', () => {
    // No caffeinate here: a sleep is still noticed by the warning in the summary.
  });
  awake.unref(); // it waits for this process to end, so this process must not wait for it
}

// ---- the replay ---------------------------------------------------------------------------------------------------

async function observe(page, standIn) {
  let sample;
  try {
    sample = cleanSample(await page.evaluate(SAMPLE));
  } catch (error) {
    sample = cleanSample({ video: false, error: String(error?.message ?? error) });
  }
  return { ms: standIn.clockMs(), minute: standIn.minute(), kbps: standIn.kbps(), ...sample };
}

async function dismissCard(page, sample, run) {
  if (run.cardDismissed || !/Where are you watching/.test(sample.card ?? '')) return;
  run.cardDismissed = true;
  await page.evaluate(DISMISS).catch(() => false);
}

/** The line printed every 30 s: the clock, the link, the playhead and what the screen says. */
export function progressLine(record, now, opt = {}) {
  let text = now.pill ?? '';
  if (now.buffering) text += ` | ${now.buffering}`;
  if (now.reconnecting) text += ' | Reconnecting';
  return `  ${momentOf(opt, record, now.minute)} +${pad(Math.round(now.ms / 1000), 4)}s link ${pad(now.kbps, 5)} kbit/s | `
    + `playhead ${pad(now.t ?? '-', 6)} ahead ${pad(now.ahead ?? '-', 5)}s | ${text}`;
}

function listenToPage(page, run) {
  page.on('Runtime.exceptionThrown', (p) => {
    notePageError(run.pageErrors, p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text);
  });
  page.on('Runtime.consoleAPICalled', (p) => {
    if (p.type === 'error' || p.type === 'warning') notePageError(run.pageErrors, `${p.type}: ${consoleText(p.args)}`);
  });
}

// Looks at the page every five seconds until the time is up or a signal comes. Says how it ended: `finished` when
// the time was up, `stopped` when a signal cut it short. It throws when Chrome goes away.
async function watch({ page, standIn, record, opt, stop, run }) {
  const endAt = Date.now() + opt.minutes * 60000;
  let lastLine = 0;
  let lastLoop = Date.now();
  while (Date.now() < endAt && !stop.stopped) {
    await stop.wait(Math.min(SAMPLE_MS, endAt - Date.now()));
    if (stop.stopped) break;
    const warning = standStillWarning(Date.now() - lastLoop, Math.round(standIn.clockMs() / 1000));
    if (warning) run.warnings.push(warning);
    lastLoop = Date.now();
    const now = await observe(page, standIn);
    run.samples.push(now);
    if (page.closed) throw new Error('Chrome went away');
    await dismissCard(page, now, run);
    if (Date.now() - lastLine >= 30000) {
      lastLine = Date.now();
      say(progressLine(record, now, opt));
    }
  }
  return stop.stopped && Date.now() < endAt ? 'stopped' : 'finished';
}

// The end: let the last report through whatever the link is doing, then leave the page so the player sends it.
async function sendLastReport(page, standIn) {
  standIn.finish();
  try {
    await page.send('Page.navigate', { url: `http://127.0.0.1:${standIn.port}/__replay/blank` });
    await sleep(3000);
  } catch {
    // The browser has gone (Ctrl-C reaches it too): the last report the player sent by itself is used.
  }
}

// Returns how the watching ended (`finished` or `stopped`), or null when it never began.
async function replay({ opt, record, standIn, stop, run, held, secure, target }) {
  if (stop.stopped) return null;
  // The feed's host resolves to the stand-in, and this Chrome alone trusts the one certificate made for it.
  const feed = secure ? { host: target.host, port: standIn.feedPort, spki: secure.spki } : undefined;
  held.chrome = await launchChrome({ profileRoot: opt.tmp, feed, onSpawn: (kill) => { held.kill = kill; } });
  if (stop.stopped) return null;
  const { page } = held.chrome;
  await page.send('Page.enable');
  await page.send('Runtime.enable');
  listenToPage(page, run);
  await collectCurve(page, run.curve, standIn);
  await collectHolds(page, run.holds, standIn);
  const last = opt.start + opt.minutes;
  say(`replaying record minutes ${opt.start} to ${last - 1} (${momentOf(opt, record, opt.start)} to `
    + `${momentOf(opt, record, last)}), ${opt.trace} trace, ${opt.minutes} minutes of real time`);
  standIn.startClock();
  await page.send('Page.navigate', { url: `http://127.0.0.1:${standIn.port}/films/1/play?start=0` });
  const ended = await watch({ page, standIn, record, opt, stop, run });
  // With no sample nothing will be written, so there is no last report to wait for.
  if (shouldWriteResults(run.samples.length)) await sendLastReport(page, standIn);
  return ended;
}

/** Whether a run has anything to write: only when the driver took at least one sample of the page. */
export function shouldWriteResults(sampleCount) {
  return sampleCount > 0;
}

/**
 * The exit code: 1 only when the run failed with no stop asked for; 0 when it ran to its end, or a stop was asked
 * for (an error after that, such as Chrome dying of the same Ctrl-C, is part of stopping).
 */
export function exitCodeFor({ failed, stopped }) {
  return failed && !stopped ? 1 : 0;
}

/**
 * Whether the run was cut short by a signal, so that its summary says so: the watching was stopped (`ended` is
 * `stopped`), or the replay failed and that failure was excused by a stop (Chrome dying of the same Ctrl-C).
 */
export function cutShort({ ended, failed, excused }) {
  return ended === 'stopped' || (failed && excused);
}

/**
 * Runs `action` (the making of the summary and the writing of the results). Returns null when it went through, or one
 * printable line saying the results could not be written, with the reason, when it threw.
 */
export function writeFailure(action) {
  try {
    action();
    return null;
  } catch (error) {
    return printable(`the results could not be written: ${error?.message ?? error}`, LINE_LIMIT);
  }
}

// Whether a stop was asked for. The wait lets a signal that arrived while the process was blocked (the build) or
// while a child died of the same Ctrl-C reach its handler first.
async function stopAsked(stop) {
  await sleep(100);
  return stop.stopped;
}

function writeResults({ outDir, picked, standIn, run, summary, trace }) {
  mkdirSync(outDir, { recursive: true });
  const health = { sent: picked?.readable ?? 0, viewings: picked?.viewings ?? 0, final: picked?.final ?? null, upgrades: upgradeSeries(standIn.healthReports) };
  writeFileSync(join(outDir, 'health.json'), JSON.stringify(health, null, 1));
  writeFileSync(join(outDir, 'samples.json'), JSON.stringify(run.samples));
  writeFileSync(join(outDir, 'requests.json'), JSON.stringify(standIn.requests));
  writeFileSync(join(outDir, 'delivered.json'), JSON.stringify(standIn.delivered));
  writeFileSync(join(outDir, 'summary.txt'), summary);
  writeCurve(outDir, run.curve);
  writeHolds(outDir, run.holds);
  // A per-second trace is kept with the results: the link's allowance in a minute is its integral, not one figure (analyse.mjs).
  writeTrace(outDir, trace);
}

// Runs one replay and, if the driver looked at the film at least once, writes its results. Returns the exit code
// (see `exitCodeFor` and the header). `stop` and `held` belong to the caller, which installed the signal handlers.
async function main(argv, stop, held) {
  const opt = options(argv);
  // A run paced by fragments has no record: an empty one stands in, so that nothing is compared with 12 November.
  const record = opt.fragments ? NO_RECORD : loadRecord(opt.record ?? undefined);
  const fragments = opt.fragments ? readFragments(opt.fragments) : null;
  for (const note of fragments?.notes ?? []) say(note);
  const trace = traceFor(opt, record, fragments?.trace ?? null);
  const fixes = opt.positions ? readPositions(opt.positions) : null;
  const map = opt.map ? readMap(opt.map) : parseMap(EMPTY_MAP);
  const claim = await claimPort(PORT);
  ensureBuild(opt.rebuild, opt.shortBuffer);
  const template = await templateFor({
    path: TEMPLATE_PATH,
    make: () => makeTemplate({ profileRoot: opt.tmp, onSpawn: (kill) => { held.kill = kill; } }),
  });
  held.kill = null; // the template's Chrome has gone
  // The key stays in memory: it is made in Node, written once to a private folder that is removed at once, and the stand-in is the only one to hold it.
  const target = feedTarget();
  const secure = fixes ? makeCertificate({ host: target.host }) : null;
  keepAwake();
  const run = { samples: [], pageErrors: [], warnings: [], cardDismissed: false, curve: [], holds: [] };
  await new Promise((resolve) => claim.close(resolve));
  const standIn = await startOnPort({
    port: PORT, distDir: distFor(opt.shortBuffer), filmPath: FILM, template, trace, startMinute: opt.start, fill: opt.fill, wire: opt.wire,
    encoderSpeed: opt.encoder,
    sessionExpiryMs: opt.sessionExpiry === null ? undefined : opt.sessionExpiry * 60000,
    encoderStartMs: opt.encoderStartMs,
    linkMap: opt.away ? map.answer : undefined,
    feed: secure ? { key: secure.key, cert: secure.cert, path: target.path, positions: fixes } : undefined,
  });
  let failed = false;
  // A failure is excused by a stop asked for before it, or within the short wait that follows it (see `stopAsked`);
  // a stop asked for later, during the clean-up, does not excuse it.
  let excused = false;
  let ended = null;
  try {
    ended = await replay({ opt, record, standIn, stop, run, held, secure, target });
  } catch (error) {
    failed = true;
    excused = await stopAsked(stop);
    if (!excused) console.error(printable(`the replay ended early: ${error?.message ?? error}`, LINE_LIMIT));
  } finally {
    if (held.chrome) await held.chrome.close();
    await standIn.stop();
  }
  const code = exitCodeFor({ failed, stopped: excused });
  if (!shouldWriteResults(run.samples.length)) {
    say('nothing was written: the film had not started');
    return code;
  }
  if (cutShort({ ended, failed, excused })) {
    run.warnings.push(`stopped early by a signal at replay second ${secondsOf(standIn.clockMs() ?? 0)}`);
  }
  if (standIn.feedErrors() > 0) run.warnings.push(`the train's feed failed ${standIn.feedErrors()} times and answered 500`);
  const outDir = resultsDir(opt);
  let summary = '';
  const failure = writeFailure(() => {
    const picked = pickFinal(standIn.healthReports);
    summary = summarise({
      opt, record, trace, final: picked?.final ?? null, viewings: picked?.viewings ?? 1, samples: run.samples,
      requests: standIn.requests, pageErrors: run.pageErrors, warnings: run.warnings,
      lookahead: {
        fixes: fixes ? fixes.length : null, feed: standIn.feedAnswers(), mapGiven: opt.map !== null,
        map: { tracks: map.tracks, points: map.points, stretches: map.stretches },
      },
    });
    writeResults({ outDir, picked, standIn, run, summary, trace });
  });
  // Before a failure's line, so a long run's table is not lost (if making it threw there is none).
  if (summary) {
    for (const line of summary.split('\n')) say(line);
  }
  if (failure) {
    console.error(failure);
    return 1;
  }
  say(`results: ${outDir}`);
  return code;
}

// Leave at once when the work is done: nothing started here may hold the process open.
async function runDriver(argv) {
  const stop = createStop();
  const held = { chrome: null, kill: null };
  watchSignals(stop, held);
  try {
    return await main(argv, stop, held);
  } catch (error) {
    const stopped = await stopAsked(stop);
    if (!stopped) console.error(printable(error?.message ?? error, LINE_LIMIT));
    return exitCodeFor({ failed: true, stopped });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exit(await runDriver(process.argv.slice(2)));
}
