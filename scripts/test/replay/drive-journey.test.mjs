// scripts/replay/drive.mjs, the part that keeps a journey's results outside the checkout (--out-dir, resultsDir) and the
// session expiry's option and summary lines. Every folder is a made-up one under the system's temporary folder.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, describe, test } from 'node:test';
import { followsJourney, options, resultsDir, summarise } from '../../replay/drive.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CHECKOUT = join(HERE, '..', '..', '..');
const tmp = mkdtempSync(join(tmpdir(), 'replay-journey-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

const OUT = join(tmp, 'journeys');
const JOURNEY = ['--away', '--positions', '/x/positions.json', '--out-dir', OUT];

describe('options: --out-dir', () => {
  test('a run given a journey\'s positions or map is refused without it, whichever it is given, wherever it stands', () => {
    const message = '--positions and --map need --out-dir: what follows a journey is written outside the checkout only';
    assert.throws(() => options(['--away', '--positions', '/x/p.json']), { message });
    assert.throws(() => options(['--away', '--map', '/x/m.json']), { message });
    assert.throws(() => options(['--map', '/x/m.json', '--minutes', '2', '--away']), { message });
  });

  test('is made absolute, and a run that follows no journey may give it too', () => {
    assert.equal(options(['--out-dir', OUT]).outDir, OUT);
    assert.equal(options(JOURNEY).outDir, OUT);
    assert.equal(options([]).outDir, null);
  });

  test('is refused inside this checkout, inside any other, and through a link into one; empty or with a null is no path', () => {
    const message = '--out-dir must be outside the checkout: what follows a journey is never kept in a repository';
    assert.throws(() => options(['--out-dir', join(CHECKOUT, 'scripts', 'replay', 'out')]), { message });
    assert.throws(() => options(['--out-dir', CHECKOUT]), { message });
    const other = join(tmp, 'other-repo');
    mkdirSync(join(other, 'sub'), { recursive: true });
    writeFileSync(join(other, '.git'), 'gitdir: elsewhere'); // a worktree's file is as good as a folder
    assert.throws(() => options(['--out-dir', join(other, 'sub', 'results')]), { message });
    const link = join(tmp, 'link-into-the-checkout');
    symlinkSync(join(CHECKOUT, 'scripts'), link);
    assert.throws(() => options(['--out-dir', join(link, 'results')]), { message });
    assert.throws(() => options(['--out-dir', '']), { message: '--out-dir must be a path' });
    assert.throws(() => options(['--out-dir', 'a\0b']), { message: '--out-dir must be a path' });
    assert.throws(() => options(['--out-dir']), { message: '--out-dir needs a value' });
  });
});

describe('options: --session-expiry', () => {
  test('is off, or a whole number of minutes from 1 to 60, and needs --encoder', () => {
    assert.equal(options([]).sessionExpiry, null);
    assert.equal(options(['--encoder', '19', '--session-expiry', '10']).sessionExpiry, 10);
    assert.equal(options(['--session-expiry', '1', '--encoder', '19']).sessionExpiry, 1);
    assert.equal(options(['--encoder', '19', '--session-expiry', '60']).sessionExpiry, 60);
    const range = '--session-expiry must be a whole number of minutes, 1 to 60';
    for (const bad of ['0', '61', '1.5', '-1', 'off', '']) {
      assert.throws(() => options(['--encoder', '19', '--session-expiry', bad]), { message: range }, bad);
    }
    assert.throws(() => options(['--session-expiry', '10']), {
      message: '--session-expiry needs --encoder: the rebuilt session\'s encoder is the modelled one',
    });
  });
});

describe('followsJourney and resultsDir', () => {
  const base = options([]);

  test('a run with no positions and no map follows no journey', () => {
    assert.equal(followsJourney(base), false);
    assert.equal(followsJourney({ ...base, positions: '/x/p.json' }), true);
    assert.equal(followsJourney({ ...base, map: '/x/m.json' }), true);
  });

  test('without --out-dir the folder is scripts/replay/out/<name>; with it, <out-dir>/<name>', () => {
    assert.equal(resultsDir({ ...base, name: 'smoke' }), join(CHECKOUT, 'scripts', 'replay', 'out', 'smoke'));
    assert.equal(resultsDir({ ...base, name: 'smoke', outDir: OUT }), join(OUT, 'smoke'));
    assert.equal(resultsDir({ ...base, name: 'smoke', outDir: OUT, positions: '/x/p.json' }), join(OUT, 'smoke'));
  });

  test('a run that follows a journey never gets a folder in a checkout, whatever the options say', () => {
    const message = 'the results of a run that follows a journey are never written inside a checkout';
    assert.throws(() => resultsDir({ ...base, name: 'smoke', positions: '/x/p.json' }), { message });
    assert.throws(() => resultsDir({ ...base, name: 'smoke', map: '/x/m.json' }), { message });
    const inside = join(CHECKOUT, 'scripts', 'replay', 'out');
    assert.throws(() => resultsDir({ ...base, name: 'smoke', positions: '/x/p.json', outDir: inside }), { message });
  });
});

describe('summarise: sessions that went quiet', () => {
  const OPT = { start: 5, minutes: 1, trace: 'sampled', fill: 'media', wire: 1.08, encoder: 19, sessionExpiry: 10 };
  const RECORD = { startedAt: '2026-01-01T10:00:00.000Z', report: { minutes: [[5, 700, 5, 40000, 12000]] } };
  const REQUESTS = [
    { kind: 'playlist', ms: 100, rebuilt: true },
    { kind: 'segment', ms: 200, rung: '480p', status: 503, restart: 'rebuilt', rebuilt: true, waitMs: 6000 },
    { kind: 'segment', ms: 300, rung: '480p', status: 200, restart: 'rebuilt', rebuilt: true },
    { kind: 'segment', ms: 400, rung: '480p', status: 200 },
  ];
  const lines = (opt, requests) => summarise({
    opt, record: RECORD, trace: [0, 0, 0, 0, 0, 640], final: null, samples: [], requests, pageErrors: [],
  }).split('\n');

  test('counts the sessions rebuilt, the encoder restarts after them and those answered 503', () => {
    assert.ok(lines(OPT, REQUESTS).includes(
      'sessions quiet for 10 minutes: 3 rebuilt; the encoder restarted after 2 of them, 1 of those answered 503',
    ));
    assert.ok(lines(OPT, REQUESTS).some((l) => l.includes('2 after a rebuild)')));
  });

  test('says nothing about it when it was off', () => {
    assert.equal(lines({ ...OPT, sessionExpiry: null }, REQUESTS).some((l) => l.startsWith('sessions quiet')), false);
  });
});
