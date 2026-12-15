// What the replay needs to give the player a train to look ahead from (train-lookahead-plan.md, PR 4a): the train's
// own position feed and the link map. Nothing here is real data: the files it reads (`--positions`, `--map`) are the
// caller's and stay where they are, and what it keeps of them is counts.
//
//  - The feed's address is the player's own (`TRAIN_FEED_URL`, read from `trainFeed.js`, not copied). The rig's Chrome
//    maps that host to the stand-in (cdp.mjs) and trusts one certificate for it, made here for each run: the key is made
//    in Node and written once, mode 0600, into a private temporary folder for the Mac's own openssl to sign with
//    (the folder is removed at once), and the certificate is read from openssl's standard output. The values are held
//    in memory only, and trusted by their public-key hash for that one Chrome.
//  - A position answer is written the way the feed writes it (JSONP, trailing comma, numbers as text) and checked by
//    the player's own reader, `parseFix`: a fix it cannot read is refused here, not served.
//  - The map is checked by the player's own reader too (`readLinkMap`): it must lose nothing in being read.
import { spawnSync } from 'node:child_process';
import { X509Certificate, createHash, generateKeyPairSync } from 'node:crypto';
import { closeSync, fstatSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readLinkMap } from '../../frontend/src/api/linkMap.js';
import { TRAIN_FEED_URL, parseFix } from '../../frontend/src/player/trainFeed.js';

export const OPENSSL = '/usr/bin/openssl';
const MAX_FILE_BYTES = 64 * 1024 * 1024;
const MAX_FIXES = 200_000;
const HOST = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/i;

/** What a map with no journeys is: what the real server answers when it holds none. */
export const EMPTY_MAP = Object.freeze({ tracks: Object.freeze([]) });

/** The feed's host and path, from its address. Throws when it is not a plain `https://host/path` address. */
export function feedTarget(url = TRAIN_FEED_URL) {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || parsed.port !== '' || parsed.username !== '' || parsed.password !== ''
    || parsed.search !== '' || !HOST.test(parsed.hostname)) {
    throw new Error('the feed\'s address is not a plain https address with a host name');
  }
  return { host: parsed.hostname, path: parsed.pathname };
}

// ---- the certificate --------------------------------------------------------------------------------------------

/** The base64 SHA-256 of a certificate's public key (SPKI): the form `--ignore-certificate-errors-spki-list` takes. */
export function spkiHash(certPem) {
  const der = new X509Certificate(certPem).publicKey.export({ type: 'spki', format: 'der' });
  return createHash('sha256').update(der).digest('base64');
}

/**
 * A key and a self-signed certificate for `host`, good for two days: `{ key, cert, spki }`, all text. The key is made
 * here, in memory (RSA 2048, as PKCS#8 PEM: the Mac's LibreSSL writes an elliptic key's curve out in full, which Chrome
 * refuses), and written once, mode 0600, into a private folder of its own under `dir` for the Mac's own openssl to sign
 * with; the folder is removed before this returns, whatever happens. The certificate is what openssl writes to its
 * standard output (it is given no output file, so it opens no path). Nothing is read back from a file. Throws when
 * openssl fails, its output holds no certificate, or the certificate is not for the key.
 */
export function makeCertificate({ host, dir = tmpdir(), run = spawnSync, openssl = OPENSSL }) {
  if (typeof host !== 'string' || !HOST.test(host)) throw new Error('the certificate needs a host name');
  const failure = () => new Error('openssl could not make the feed\'s certificate');
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const key = pair.privateKey.export({ type: 'pkcs8', format: 'pem' });
  const folder = mkdtempSync(join(dir, 'replay-feed-key-'));
  try {
    const keyFile = join(folder, 'key.pem');
    writeFileSync(keyFile, key, { mode: 0o600 });
    const made = run(openssl, [
      'req', '-x509', '-new', '-key', keyFile, '-sha256', '-days', '2', '-subj', `/CN=${host}`,
      '-addext', `subjectAltName=DNS:${host}`,
    ], { stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8' });
    const output = typeof made?.stdout === 'string' ? made.stdout : '';
    const cert = /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----\n?/.exec(output)?.[0];
    if (made?.status !== 0 || !cert) throw failure();
    let spki;
    try {
      spki = spkiHash(cert);
    } catch {
      throw failure();
    }
    const own = createHash('sha256').update(pair.publicKey.export({ type: 'spki', format: 'der' })).digest('base64');
    if (spki !== own) throw failure();
    return { key, cert, spki };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

// ---- the positions ----------------------------------------------------------------------------------------------

// The fields of a fix, as the feed names them (`trainFeed.js` reads these seven).
const FIX_FIELDS = ['latitude', 'longitude', 'cmg', 'speed', 'age', 'time', 'mode'];

/**
 * A position answer as the feed writes it: JSONP with a trailing comma, every figure written as text. `fix` holds the
 * seven fields of `FIX_FIELDS` as numbers; any other key is left out.
 */
export function answerText(fix) {
  const body = FIX_FIELDS.map((name) => `"${name}":"${fix[name]}"`).join(',');
  return `cb({${body},});`;
}

// The reader's own patterns (`trainFeed.js` does not export them: a test holds these copies to its behaviour): `time`
// and `mode` are whole numbers, every other field a decimal.
const WHOLE = /^-?\d{1,15}$/;
const DECIMAL = /^-?\d{1,15}(\.\d{1,15})?$/;
const WHOLE_FIELDS = new Set(['time', 'mode']);

// The field's value as a number when the reader would take its text for one, else NaN. A number is judged by the text
// it prints as, which is what the answer carries.
function figure(name, value) {
  const pattern = WHOLE_FIELDS.has(name) ? WHOLE : DECIMAL;
  const text = typeof value === 'number' ? String(value) : value;
  return (typeof value === 'number' || typeof value === 'string') && pattern.test(text) ? Number(text) : Number.NaN;
}

/**
 * The timed fixes in a file's parsed text, sorted by `atMs` (milliseconds on the record's clock): a list of objects with
 * `atMs` (a number, 0 or more) and the seven fields of the feed, each of which the player's reader must accept. Throws,
 * saying which entry, when the list is not one, is empty or too long, or an entry is not. Never echoes a value.
 */
export function parsePositions(value) {
  if (!Array.isArray(value) || value.length === 0) throw new Error('the positions must be a non-empty list of fixes');
  if (value.length > MAX_FIXES) throw new Error(`the positions hold more than ${MAX_FIXES} fixes`);
  const fixes = value.map((entry, i) => {
    const atMs = entry?.atMs;
    if (!Number.isFinite(atMs) || atMs < 0) throw new Error(`position ${i}: atMs must be a number of 0 or more`);
    // Each field on its own value, before any text is built: a finite number, or text the player's reader takes for a
    // figure (digits, a sign and a point: no quote, space or exponent).
    const fix = { atMs };
    for (const name of FIX_FIELDS) fix[name] = figure(name, entry[name]);
    if (FIX_FIELDS.some((name) => !Number.isFinite(fix[name])) || parseFix(answerText(fix)) === null) {
      throw new Error(`position ${i}: the player's reader refuses it`);
    }
    return fix;
  });
  return fixes.sort((a, b) => a.atMs - b.atMs);
}

/** The latest fix at or before `clockMs` (the record's clock), or null: before the first, or no clock yet. */
export function fixAt(fixes, clockMs) {
  if (!Number.isFinite(clockMs)) return null;
  let found = null;
  for (const fix of fixes) {
    if (fix.atMs > clockMs) break;
    found = fix;
  }
  return found;
}

/**
 * What the feed answers at `recordMs` on the record's clock (the replay clock plus the minutes it started at): the
 * latest fix at or before it, with its `age` grown by the time since, as a real feed's current fix is: its age is how
 * old it is now. Null when there is none. The player trusts `age` (it moves the position on by speed times age and
 * refuses a fix older than 60 s), so a recorded age must not be served as fresh.
 */
export function fixNow(fixes, recordMs) {
  const fix = fixAt(fixes, recordMs);
  if (fix === null) return null;
  return { ...fix, age: Number((fix.age + (recordMs - fix.atMs) / 1000).toFixed(3)) };
}

// ---- the map ----------------------------------------------------------------------------------------------------

const count = (list, pick) => (Array.isArray(list) ? list.reduce((sum, item) => sum + pick(item), 0) : 0);
const pointsOf = (track) => (Array.isArray(track?.points) ? track.points.length : 0);
const STRETCH_KEYS = ['from', 'to', 'need', 'durationS'];
// Stretches carrying a durationS key (the reader keeps a stretch whose durationS is bad, and leaves the field out) and
// stretches with a key the reader does not know (a misnamed durationS): both would replay as an uncapped map.
const durationsOf = (track) =>
  Array.isArray(track?.stretches) ? track.stretches.filter((s) => s !== null && typeof s === 'object' && 'durationS' in s).length : 0;
const strangeOf = (track) =>
  Array.isArray(track?.stretches)
    ? track.stretches.filter((s) => s !== null && typeof s === 'object' && Object.keys(s).some((k) => !STRETCH_KEYS.includes(k))).length
    : 0;
const stretchesOf = (track) => (Array.isArray(track?.stretches) ? track.stretches.length : 0);

/**
 * A link-map answer (`{ tracks: [{ points, stretches }] }`) that the player reads whole, as `{ answer, tracks, points,
 * stretches }` (the answer as it is, and its counts). Throws when it is not an answer with a list of tracks, or when the player's reader (`readLinkMap`) would drop a
 * track, a point, a stretch or a stretch's `durationS` (or a stretch has a key it does not know): a map that loses something in being read is not the shape it reads.
 */
export function parseMap(value) {
  if (!Array.isArray(value?.tracks)) throw new Error('the map is not an answer with a list of tracks');
  const read = readLinkMap(value);
  const rawTracks = value.tracks;
  const points = count(rawTracks, pointsOf);
  const stretches = count(rawTracks, stretchesOf);
  if (
    read.length !== rawTracks.length ||
    count(read, pointsOf) !== points ||
    count(read, stretchesOf) !== stretches ||
    count(read, durationsOf) !== count(rawTracks, durationsOf) ||
    count(rawTracks, strangeOf) !== 0
  ) {
    throw new Error('the map is not in the shape the player reads: something in it would be dropped');
  }
  return { answer: value, tracks: read.length, points, stretches };
}

// ---- the files --------------------------------------------------------------------------------------------------

// The file is opened once and the checks and the read go through that one descriptor, so what is checked is what is read.
function readWhole(path, what) {
  let fd = null;
  try {
    fd = openSync(path, 'r');
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error('not a file');
    if (stat.size > MAX_FILE_BYTES) return { tooBig: true };
    return { text: readFileSync(fd, 'utf8') };
  } catch {
    throw new Error(`${what}: the file cannot be read`);
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/** The text of a file of at most 64 MB, read through one descriptor; throws, saying `what`, when it cannot be read. */
export function readText(path, what) {
  const read = readWhole(path, what);
  if (read.tooBig) throw new Error(`${what}: the file is over ${MAX_FILE_BYTES / 1024 / 1024} MB`);
  return read.text;
}

function readJsonFile(path, what) {
  const text = readText(path, what);
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${what}: the file is not JSON`);
  }
}

/** The fixes in a positions file (`--positions`); see `parsePositions`. */
export function readPositions(path) {
  return parsePositions(readJsonFile(path, '--positions'));
}

/** The map in a map file (`--map`); see `parseMap`. */
export function readMap(path) {
  return parseMap(readJsonFile(path, '--map'));
}
