// What the replay needs to give the player a train to look ahead from (train-lookahead-plan.md, PR 4a): the train's
// own position feed and the link map. Nothing here is real data: the files it reads (`--positions`, `--map`) are the
// caller's and stay where they are, and what it keeps of them is counts.
//
//  - The feed's address is the player's own (`TRAIN_FEED_URL`, read from `trainFeed.js`, not copied). The rig's Chrome
//    maps that host to the stand-in (cdp.mjs) and trusts one certificate for it, made here with the Mac's own
//    openssl for each run, held in memory only and trusted by its public-key hash for that one Chrome.
//  - A position answer is written the way the feed writes it (JSONP, trailing comma, numbers as text) and checked by
//    the player's own reader, `parseFix`: a fix it cannot read is refused here, not served.
//  - The map is checked by the player's own reader too (`readLinkMap`): it must lose nothing in being read.
import { spawnSync } from 'node:child_process';
import { X509Certificate, createHash } from 'node:crypto';
import { closeSync, fstatSync, openSync, readFileSync } from 'node:fs';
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
 * A key and a self-signed certificate for `host`, good for two days, made with the Mac's own openssl: `{ key, cert,
 * spki }`, all text. The key is RSA: the Mac's LibreSSL writes an elliptic key's curve out in full, which Chrome
 * refuses. openssl is asked to write both to its standard output (`/dev/stdout`, which both LibreSSL and OpenSSL 3
 * accept), so nothing is written to a file at all and the key lives in memory only. Throws when openssl fails or its
 * output holds no key or no certificate.
 */
export function makeCertificate({ host, run = spawnSync, openssl = OPENSSL }) {
  if (typeof host !== 'string' || !HOST.test(host)) throw new Error('the certificate needs a host name');
  const made = run(openssl, [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256',
    '-keyout', '/dev/stdout', '-out', '/dev/stdout', '-days', '2', '-subj', `/CN=${host}`,
    '-addext', `subjectAltName=DNS:${host}`,
  ], { stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8' });
  const output = typeof made?.stdout === 'string' ? made.stdout : '';
  const key = /-----BEGIN PRIVATE KEY-----[\s\S]*?-----END PRIVATE KEY-----\n?/.exec(output)?.[0];
  const cert = /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----\n?/.exec(output)?.[0];
  if (made?.status !== 0 || !key || !cert) throw new Error('openssl could not make the feed\'s certificate');
  try {
    return { key, cert, spki: spkiHash(cert) };
  } catch {
    throw new Error('openssl could not make the feed\'s certificate');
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
    const fix = { atMs };
    for (const name of FIX_FIELDS) fix[name] = entry[name];
    if (parseFix(answerText(fix)) === null) throw new Error(`position ${i}: the player's reader refuses it`);
    // The reader accepts a figure written as text, as the real feed writes them; the rig does arithmetic on them (the
    // age grows), so each is kept as a number.
    for (const name of FIX_FIELDS) fix[name] = Number(fix[name]);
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
const stretchesOf = (track) => (Array.isArray(track?.stretches) ? track.stretches.length : 0);

/**
 * A link-map answer (`{ tracks: [{ points, stretches }] }`) that the player reads whole, as `{ answer, tracks, points,
 * stretches }` (the answer as it is, and its counts). Throws when it is not an answer with a list of tracks, or when the player's reader (`readLinkMap`) would drop a
 * track, a point or a stretch of it: a map that loses something in being read is not the shape it reads.
 */
export function parseMap(value) {
  if (!Array.isArray(value?.tracks)) throw new Error('the map is not an answer with a list of tracks');
  const read = readLinkMap(value);
  const rawTracks = value.tracks;
  const points = count(rawTracks, pointsOf);
  const stretches = count(rawTracks, stretchesOf);
  if (read.length !== rawTracks.length || count(read, pointsOf) !== points || count(read, stretchesOf) !== stretches) {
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

function readJsonFile(path, what) {
  const read = readWhole(path, what);
  if (read.tooBig) throw new Error(`${what}: the file is over ${MAX_FILE_BYTES / 1024 / 1024} MB`);
  try {
    return JSON.parse(read.text);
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
