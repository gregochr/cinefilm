// scripts/replay/feed.mjs: the train's feed and the link map the replay gives the player. Every position, place and
// time here is made up (mid-ocean); the certificate is made by the Mac's own openssl, as in a run.
import assert from 'node:assert/strict';
import { X509Certificate, createPrivateKey } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import https from 'node:https';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, test } from 'node:test';
import {
  EMPTY_MAP, answerText, feedTarget, fixAt, makeCertificate, parseMap, parsePositions, readMap, readPositions,
  fixNow, spkiHash,
} from '../../replay/feed.mjs';
import { matchFix } from '../../../frontend/src/player/trackMatch.js';
import { TRAIN_FEED_URL, parseAnswer, parseFix } from '../../../frontend/src/player/trainFeed.js';

const tmp = mkdtempSync(join(tmpdir(), 'replay-feed-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

const FIX = { atMs: 5000, latitude: 0.5, longitude: -30.5, cmg: 90, speed: 40.5, age: 1, time: 1_800_000_000, mode: 1 };
const POINT = { latitude: 0.5, longitude: -30.5, courseDeg: 90, t: 0 };
const MAP = {
  tracks: [{
    points: [POINT, { latitude: 0.5, longitude: -30, courseDeg: null, t: 600 }],
    stretches: [{ from: 100, to: 200, need: 120, durationS: 48 }],
  }],
};

describe('feedTarget', () => {
  test('is the host and path of the player\'s own feed address, read from trainFeed.js', () => {
    const { host, path } = feedTarget();
    assert.equal(`https://${host}${path}`, TRAIN_FEED_URL);
  });

  test('refuses an address that is not a plain https host and path', () => {
    for (const bad of [
      'http://feed.example/x', 'https://feed.example:8443/x', 'https://u:p@feed.example/x', 'https://feed.example/x?a=1',
      'not an address',
    ]) {
      assert.throws(() => feedTarget(bad), /./, bad);
    }
    assert.deepEqual(feedTarget('https://feed.example/a/b/'), { host: 'feed.example', path: '/a/b/' });
  });
});

describe('the certificate', () => {
  test('is for the host, lasts two days, and its key matches it: a client that trusts only it reaches a server using it', async () => {
    const { key, cert, spki } = makeCertificate({ host: 'feed.example' });
    const parsed = new X509Certificate(cert);
    assert.match(parsed.subject, /CN=feed\.example/);
    assert.match(parsed.subjectAltName, /DNS:feed\.example/);
    const days = (new Date(parsed.validTo) - new Date(parsed.validFrom)) / 86_400_000;
    assert.ok(days > 1.9 && days < 2.1, `${days} days`);
    assert.equal(spki, spkiHash(cert));
    assert.match(spki, /^[A-Za-z0-9+/]{43}=$/);
    const server = https.createServer({ key, cert }, (req, res) => res.end('hello'));
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const body = await new Promise((resolve, reject) => {
        https.get({
          host: '127.0.0.1', port: server.address().port, ca: cert, servername: 'feed.example', path: '/',
        }, (res) => {
          let text = '';
          res.on('data', (part) => { text += part; });
          res.on('end', () => resolve(text));
        }).on('error', reject);
      });
      assert.equal(body, 'hello');
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test('is made afresh each time: the key and the certificate are PEM, and the certificate is for the key', () => {
    const first = makeCertificate({ host: 'feed.example' });
    const second = makeCertificate({ host: 'feed.example' });
    assert.notEqual(first.key, second.key);
    assert.notEqual(first.spki, second.spki);
    assert.match(first.key, /^-----BEGIN PRIVATE KEY-----\n[\s\S]*-----END PRIVATE KEY-----\n?$/);
    assert.match(first.cert, /^-----BEGIN CERTIFICATE-----\n[\s\S]*-----END CERTIFICATE-----\n?$/);
    assert.equal(new X509Certificate(first.cert).checkPrivateKey(createPrivateKey(first.key)), true);
  });

  test('openssl is given the key in a private file and no output file, so the certificate comes on its standard output', () => {
    const dir = join(tmp, 'asked');
    mkdirSync(dir);
    const calls = [];
    const run = (file, args, options) => {
      const keyFile = args[args.indexOf('-key') + 1];
      calls.push({ file, args, options, mode: statSync(keyFile).mode & 0o777, folder: dirname(keyFile) });
      return spawnSync(file, args, options);
    };
    const made = makeCertificate({ host: 'feed.example', dir, run });
    assert.equal(calls.length, 1);
    const [call] = calls;
    assert.equal(call.file, '/usr/bin/openssl');
    assert.equal(call.mode, 0o600);
    assert.equal(dirname(call.folder), dir);
    assert.equal(call.args.includes('-out'), false);
    assert.equal(call.args.includes('-keyout'), false);
    assert.equal(call.args.includes('-newkey'), false);
    assert.deepEqual(call.options.stdio, ['ignore', 'pipe', 'ignore']);
    assert.equal(new X509Certificate(made.cert).checkPrivateKey(createPrivateKey(made.key)), true);
  });

  test('the private folder is gone afterwards, whether openssl worked or not', () => {
    const dir = join(tmp, 'folders');
    mkdirSync(dir);
    makeCertificate({ host: 'feed.example', dir });
    assert.deepEqual(readdirSync(dir), []);
    assert.throws(() => makeCertificate({ host: 'feed.example', dir, run: () => ({ status: 1 }) }));
    assert.throws(() => makeCertificate({ host: 'feed.example', dir, run: () => { throw new Error('boom'); } }), {
      message: 'boom',
    });
    assert.deepEqual(readdirSync(dir), []);
  });

  test('a failing openssl, no certificate in its output, or a certificate that is not for the key throws the same error', () => {
    const other = makeCertificate({ host: 'feed.example' });
    const message = 'openssl could not make the feed\'s certificate';
    const attempts = [
      { status: 1, stdout: other.cert },
      { status: 0, stdout: '' },
      { status: 0, stdout: undefined },
      { status: 0, stdout: 'garbled' },
      { status: 0, stdout: other.key },
      { status: 0, stdout: '-----BEGIN CERTIFICATE-----\nnot a certificate\n-----END CERTIFICATE-----\n' },
      { status: 0, stdout: other.cert }, // a real certificate, but of another key
      null,
    ];
    for (const made of attempts) {
      assert.throws(() => makeCertificate({ host: 'feed.example', run: () => made }), { message }, JSON.stringify(made));
    }
  });

  test('a host that is no host name is refused at once', () => {
    for (const bad of ['', 'a b', '/etc', 'x;y', undefined, 42]) {
      assert.throws(() => makeCertificate({ host: bad }), { message: 'the certificate needs a host name' });
    }
  });
});

describe('the position answer', () => {
  test('is written as the feed writes it, and the player\'s own reader reads it back', () => {
    const text = answerText(FIX);
    assert.equal(
      text,
      'cb({"latitude":"0.5","longitude":"-30.5","cmg":"90","speed":"40.5","age":"1","time":"1800000000","mode":"1",});',
    );
    assert.deepEqual(parseFix(text), {
      latitude: 0.5, longitude: -30.5, courseDeg: 90, speedMps: 40.5, ageS: 1, feedAtS: 1_800_000_000,
    });
  });

  test('carries the seven fields and nothing else', () => {
    const text = answerText({ ...FIX, place: 'somewhere', extra: 1 });
    assert.equal(text.includes('place'), false);
    assert.equal(text.includes('atMs'), false);
    assert.deepEqual(Object.keys(parseAnswer(text)), ['latitude', 'longitude', 'cmg', 'speed', 'age', 'time', 'mode']);
  });
});

describe('parsePositions', () => {
  test('keeps the seven fields and the time, and sorts by time', () => {
    const later = { ...FIX, atMs: 9000, latitude: 1 };
    const sooner = { ...FIX, atMs: 100, latitude: 2, place: 'left out' };
    assert.deepEqual(parsePositions([later, sooner]), [
      { atMs: 100, latitude: 2, longitude: -30.5, cmg: 90, speed: 40.5, age: 1, time: 1_800_000_000, mode: 1 },
      { atMs: 9000, latitude: 1, longitude: -30.5, cmg: 90, speed: 40.5, age: 1, time: 1_800_000_000, mode: 1 },
    ]);
  });

  test('refuses what is not a list of fixes, saying which, and never a value', () => {
    for (const bad of [null, {}, 'x', 1, []]) {
      assert.throws(() => parsePositions(bad), { message: 'the positions must be a non-empty list of fixes' });
    }
    assert.throws(() => parsePositions(new Array(200_001).fill(FIX)), { message: /more than 200000 fixes/ });
    for (const atMs of [undefined, -1, Number.NaN, '5', null]) {
      assert.throws(() => parsePositions([FIX, { ...FIX, atMs }]), { message: 'position 1: atMs must be a number of 0 or more' });
    }
    assert.throws(() => parsePositions([null]), { message: 'position 0: atMs must be a number of 0 or more' });
  });

  test('refuses a fix the player\'s reader refuses: a field missing, out of range or of the wrong kind', () => {
    const refused = { message: /^position 0: the player's reader refuses it$/ };
    for (const change of [
      { latitude: undefined }, { latitude: 91 }, { longitude: -181 }, { cmg: 361 }, { speed: -1 }, { speed: 'fast' },
      { age: undefined }, { time: 100 }, { time: 1.5 }, { mode: 10 }, { mode: undefined },
    ]) {
      assert.throws(() => parsePositions([{ ...FIX, ...change }]), refused, JSON.stringify(change));
    }
  });
});

describe('fixNow: a fix is as old as it is now', () => {
  const FIXES = parsePositions([
    { ...FIX, atMs: 1000, latitude: 1, age: 2 }, { ...FIX, atMs: 11_000, latitude: 3, age: 0 },
  ]);
  const ageAt = (ms) => parseFix(answerText(fixNow(FIXES, ms))).ageS;

  test('adds the time since the fix to its recorded age, at each edge', () => {
    assert.equal(ageAt(1000), 2); // as it was recorded
    assert.equal(ageAt(1001), 2.001); // just after
    assert.equal(ageAt(10_999), 11.999); // just before the next fix
    assert.equal(ageAt(11_000), 0); // the next fix, fresh again
    assert.equal(fixNow(FIXES, 999), null);
    assert.equal(fixNow(FIXES, Number.NaN), null);
  });

  test('keeps the fix\'s other fields and does not change the list', () => {
    const aged = fixNow(FIXES, 5000);
    assert.equal(aged.latitude, 1);
    assert.equal(aged.age, 6);
    assert.equal(FIXES[0].age, 2);
  });

  test('61 s past the last fix the player\'s matcher refuses it as stale; at 59 s it matches', () => {
    const tracks = [{
      points: [{ latitude: 1, longitude: -30.5, courseDeg: 90, t: 0 }, { latitude: 1, longitude: -30.4, courseDeg: 90, t: 60 }],
      stretches: [],
    }];
    const fix = { ...FIX, atMs: 0, latitude: 1, speed: 20, age: 0 };
    const at = (ms) => parseFix(answerText(fixNow(parsePositions([fix]), ms)));
    const stale = at(61_000);
    assert.equal(stale.ageS, 61);
    assert.equal(matchFix(tracks, stale, null).match, null);
    // The same fix as the same place but fresh is matched, so it was the age that made the matcher refuse the stale one.
    assert.notEqual(matchFix(tracks, { ...stale, ageS: 0 }, null).match, null);
    assert.equal(at(59_000).ageS, 59);
  });
});

describe('parsePositions: figures written as text, as the real feed writes them', () => {
  const TEXT = {
    atMs: 5000, latitude: '0.5', longitude: '-30.5', cmg: '90', speed: '40.5', age: '1', time: '1800000000', mode: '1',
  };

  test('each is kept as a number, and the same fix as numbers is the same fix', () => {
    const [kept] = parsePositions([TEXT]);
    for (const name of ['latitude', 'longitude', 'cmg', 'speed', 'age', 'time', 'mode']) {
      assert.equal(typeof kept[name], 'number', name);
    }
    assert.deepEqual(kept, parsePositions([FIX])[0]);
  });

  test('its age grows by the time since, as a number: the exact value is in the answer', () => {
    const [kept] = parsePositions([TEXT]);
    assert.equal(fixNow([kept], 7500).age, 3.5);
    assert.equal(parseFix(answerText(fixNow([kept], 7500))).ageS, 3.5);
    assert.equal(parseFix(answerText(fixNow([kept], 5000))).ageS, 1);
  });
});

describe('parsePositions: each field is checked on its own value', () => {
  const refused = { message: /^position 0: the player's reader refuses it$/ };

  test('a value that carries a quote, and so would add a key to the answer, is refused', () => {
    for (const latitude of ['x","latitude":"0.5', '0.5"', '"0.5', '0.5\\', '0.5,"mode":"1']) {
      assert.throws(() => parsePositions([{ ...FIX, latitude }]), refused, latitude);
    }
  });

  test('NaN, Infinity, empty and blank text, and text that is not a plain figure are refused, in every field', () => {
    for (const name of ['latitude', 'longitude', 'cmg', 'speed', 'age', 'time', 'mode']) {
      for (const bad of [Number.NaN, Infinity, -Infinity, '', ' ', ' 1', '1 ', 'NaN', 'Infinity', '1e2', '0x10', '+1', null, true, [1], {}]) {
        assert.throws(() => parsePositions([{ ...FIX, [name]: bad }]), refused, `${name} ${String(bad)}`);
      }
    }
  });

  test('time and mode are whole numbers, as the reader takes them: a point or an exponent is refused, text or number', () => {
    for (const name of ['time', 'mode']) {
      const good = name === 'time' ? 1_800_000_000 : 2;
      for (const bad of [`${good}.0`, good + 0.5, `${good}e0`, '1e3', 1e3 + 0.5, `${good}.5`]) {
        assert.throws(() => parsePositions([{ ...FIX, [name]: bad }]), refused, `${name} ${bad}`);
      }
      assert.equal(parsePositions([{ ...FIX, [name]: String(good) }])[0][name], good);
      assert.equal(parsePositions([{ ...FIX, [name]: good }])[0][name], good);
    }
    assert.equal(parsePositions([{ ...FIX, latitude: '0.25' }])[0].latitude, 0.25); // a decimal string still goes for the others
    assert.equal(parsePositions([{ ...FIX, cmg: '90.5' }])[0].cmg, 90.5);
  });

  test('the rig takes a text figure exactly when the reader does, in every field, over a table of edge values', () => {
    const base = { latitude: '0.5', longitude: '-30.5', cmg: '90', speed: '40.5', age: '1', time: '1800000000', mode: '1' };
    const table = [
      '1', '0', '-0', '00', '07', '1.0', '1.5', '.5', '5.', '1e3', '1E3', '+1', ' 1', '1 ', '', ' ', '-', '--1', '0x1',
      '9', '10', '45.25', '90.5', '359.999', '360', '361', '-1', '-0.5', '12345678901234', '123456789012345',
      '1234567890123456', '1800000000', '1800000000.0', '1800000000.5', '4102444800', '1577836800', '1577836799',
      '1.1234567890123456', '0.123456789012345', 'NaN', 'Infinity', '1,5', '1_0',
    ];
    for (const name of Object.keys(base)) {
      for (const text of table) {
        const answer = answerText({ ...base, [name]: text });
        const readerTakes = parseFix(answer) !== null;
        let rigTakes = true;
        try {
          parsePositions([{ ...FIX, ...base, [name]: text }]);
        } catch {
          rigTakes = false;
        }
        assert.equal(rigTakes, readerTakes, `${name} ${JSON.stringify(text)}`);
      }
    }
  });

  test('text that is a plain figure is taken for the number it says', () => {
    assert.equal(parsePositions([{ ...FIX, latitude: '-0.25', age: '3' }])[0].latitude, -0.25);
    assert.equal(parsePositions([{ ...FIX, latitude: '-0.25', age: '3' }])[0].age, 3);
  });
});

describe('fixAt', () => {
  const FIXES = parsePositions([{ ...FIX, atMs: 1000, latitude: 1 }, { ...FIX, atMs: 3000, latitude: 3 }]);

  test('is the latest fix at or before the clock', () => {
    assert.equal(fixAt(FIXES, 1000).latitude, 1);
    assert.equal(fixAt(FIXES, 2999).latitude, 1);
    assert.equal(fixAt(FIXES, 3000).latitude, 3);
    assert.equal(fixAt(FIXES, 10 ** 9).latitude, 3);
  });

  test('is null before the first fix, and when there is no clock yet', () => {
    assert.equal(fixAt(FIXES, 999), null);
    assert.equal(fixAt(FIXES, 0), null);
    for (const clock of [null, undefined, Number.NaN, 'x']) assert.equal(fixAt(FIXES, clock), null);
  });
});

describe('parseMap', () => {
  test('takes a map the player reads whole, and counts its tracks, points and stretches', () => {
    assert.deepEqual(parseMap(MAP), { answer: MAP, tracks: 1, points: 2, stretches: 1 });
    assert.deepEqual(parseMap(EMPTY_MAP), { answer: EMPTY_MAP, tracks: 0, points: 0, stretches: 0 });
  });

  test('the empty map is what the real server answers with no journeys', () => {
    assert.equal(JSON.stringify(EMPTY_MAP), '{"tracks":[]}');
  });

  test('refuses a map the player would drop something from', () => {
    const message = 'the map is not in the shape the player reads: something in it would be dropped';
    const point = (change) => ({ tracks: [{ ...MAP.tracks[0], points: [POINT, { ...POINT, t: 5, ...change }] }] });
    const stretch = (change) => ({ tracks: [{ ...MAP.tracks[0], stretches: [{ from: 1, to: 2, need: 3, ...change }] }] });
    for (const bad of [null, {}, { tracks: 'x' }, [], 'x']) {
      assert.throws(() => parseMap(bad), { message: 'the map is not an answer with a list of tracks' }, JSON.stringify(bad));
    }
    for (const bad of [
      { tracks: [null] }, { tracks: [{ points: [POINT], stretches: [] }] },
      point({ latitude: 91 }), point({ longitude: 'x' }), point({ t: -1 }), point({ courseDeg: undefined }),
      stretch({ durationS: 0 }), stretch({ durationS: undefined }), stretch({ duration: 240 }), stretch({ from: -1 }), stretch({ to: 0 }), stretch({ need: 0 }), stretch({ need: 'x' }),
    ]) {
      assert.throws(() => parseMap(bad), { message }, JSON.stringify(bad));
    }
  });
});

describe('the files', () => {
  const file = (name, text) => {
    const path = join(tmp, name);
    writeFileSync(path, text);
    return path;
  };

  test('read the positions and the map from where they are', () => {
    assert.equal(readPositions(file('p.json', JSON.stringify([FIX]))).length, 1);
    assert.equal(readMap(file('m.json', JSON.stringify(MAP))).stretches, 1);
  });

  test('a file that is missing, a folder, not JSON or not right is refused with the option\'s name and no content', () => {
    assert.throws(() => readPositions(join(tmp, 'missing.json')), { message: '--positions: the file cannot be read' });
    assert.throws(() => readMap(tmp), { message: '--map: the file cannot be read' });
    assert.throws(() => readPositions(file('bad.json', 'SECRET {')), { message: '--positions: the file is not JSON' });
    assert.throws(() => readMap(file('empty.json', '')), { message: '--map: the file is not JSON' });
    assert.throws(() => readPositions(file('none.json', '[]')), { message: /non-empty list/ });
    assert.throws(() => readMap(file('odd.json', '{"tracks":[1]}')), { message: /would be dropped/ });
    for (const call of [() => readPositions(file('s.json', '"SECRET"')), () => readMap(file('s2.json', '"SECRET"'))]) {
      assert.throws(call, (error) => !error.message.includes('SECRET'));
    }
  });

  test('a file over the size cap is refused without being read; one at the cap is not refused for size', () => {
    const big = file('big.json', '');
    truncateSync(big, 64 * 1024 * 1024 + 1); // sparse: no real disk
    assert.throws(() => readPositions(big), { message: '--positions: the file is over 64 MB' });
    assert.throws(() => readMap(big), { message: '--map: the file is over 64 MB' });
    const atCap = file('cap.json', '');
    truncateSync(atCap, 64 * 1024 * 1024);
    assert.throws(() => readMap(atCap), { message: '--map: the file is not JSON' });
  });

  test('the file is opened once and its descriptor is closed on every path: success, folder, too big, not JSON, absent', () => {
    const open = () => readdirSync('/dev/fd').length;
    const good = file('fd.json', JSON.stringify([FIX]));
    const big = file('fdbig.json', '');
    truncateSync(big, 64 * 1024 * 1024 + 1);
    const bad = file('fdbad.json', '{');
    readPositions(good); // settle anything lazily opened
    const before = open();
    for (let i = 0; i < 20; i += 1) {
      readPositions(good);
      for (const path of [tmp, big, bad, join(tmp, 'absent.json')]) assert.throws(() => readPositions(path));
    }
    assert.equal(open(), before);
  });

  test('the file\'s own content is not copied anywhere by reading it', () => {
    const path = file('keep.json', JSON.stringify([FIX]));
    const before = readFileSync(path, 'utf8');
    readPositions(path);
    assert.equal(readFileSync(path, 'utf8'), before);
  });
});

// The map's shape is the server's record's (LinkMap.java); a component added, renamed or retyped there must show here.
describe('the map\'s shape against the server\'s records', () => {
  const source = readFileSync(
    new URL('../../../backend/src/main/java/gregochr/cinefilm/journey/LinkMap.java', import.meta.url), 'utf8',
  );
  const code = source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');

  // `record Name(type name, ...)` -> [{ type, name }], generics kept in one piece.
  function components(name) {
    const at = code.search(new RegExp(`record ${name}\\(`));
    assert.ok(at >= 0, `LinkMap.java no longer declares the record ${name} in the form this test reads`);
    const open = code.indexOf('(', at);
    const close = code.indexOf(')', open);
    return code.slice(open + 1, close).split(',').map((piece) => {
      const [, type, field] = /^\s*(\S+(?:<[^>]*>)?)\s+(\w+)\s*$/.exec(piece.replace(/\s+/g, ' ')) ?? [];
      assert.ok(type && field, `could not read a component of ${name}`);
      return { type, name: field };
    });
  }

  test('the answer, a track, a point and a stretch have the components the stand-in\'s map has, of the kinds it has', () => {
    assert.deepEqual(components('LinkMap'), [{ type: 'List<Track>', name: 'tracks' }]);
    assert.deepEqual(components('Track'), [
      { type: 'List<Point>', name: 'points' }, { type: 'List<Stretch>', name: 'stretches' },
    ]);
    const point = components('Point');
    assert.deepEqual(point, [
      { type: 'double', name: 'latitude' }, { type: 'double', name: 'longitude' },
      { type: 'Double', name: 'courseDeg' }, { type: 'long', name: 't' },
    ]);
    const stretch = components('Stretch');
    assert.deepEqual(stretch, [
      { type: 'long', name: 'from' }, { type: 'long', name: 'to' }, { type: 'double', name: 'need' },
      { type: 'double', name: 'durationS' },
    ]);
    // What the stand-in answers has exactly these names, a number for each primitive and a number or null for a Double.
    const kindOf = (type) => (type === 'Double' ? 'number or null' : 'number');
    const made = parseMap(MAP).answer.tracks[0];
    assert.deepEqual(Object.keys(made).sort(), ['points', 'stretches']);
    for (const [list, shape] of [[made.points, point], [made.stretches, stretch]]) {
      for (const item of list) {
        assert.deepEqual(Object.keys(item).sort(), shape.map(({ name }) => name).sort());
        for (const { type, name } of shape) {
          const value = item[name];
          assert.ok(kindOf(type) === 'number' ? typeof value === 'number' : value === null || typeof value === 'number');
        }
      }
    }
    assert.deepEqual(Object.keys(MAP), ['tracks']);
  });

  test('a Java name the player\'s reader would not find makes the shape check fail', () => {
    const renamed = { tracks: [{ points: [{ ...POINT, lat: POINT.latitude, latitude: undefined }], stretches: [] }] };
    assert.throws(() => parseMap(renamed), /would be dropped/);
  });
});
