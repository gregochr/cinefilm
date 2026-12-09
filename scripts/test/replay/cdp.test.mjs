// scripts/replay/cdp.mjs: how Chrome's messages are matched to the requests and listeners waiting for them, with
// made-up messages and no socket; Chrome's argument lists, the pipe's framing and page, and `launchChrome` and
// `openWindow` with a made-up spawn and made-up streams. The real Chrome and the real socket are checked by hand.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { describe, test } from 'node:test';
import {
  CHROME, MAX_MESSAGE_BYTES, chromeArgs, failAll, forSession, launchChrome, openPipe, openWindow, pageSocketUrl,
  parseActivePort, routeMessage, splitFrames, stopChrome, track,
} from '../../replay/cdp.mjs';

// A request that is waiting, as `track` and the socket code make it; `log` records how it ended.
function waiter(method, log) {
  return {
    method,
    resolve: (result) => log.push(['resolved', result]),
    reject: (error) => log.push(['rejected', error.message]),
  };
}

describe('routeMessage', () => {
  test('a reply resolves its own request with the result, and only that one', () => {
    const first = [];
    const second = [];
    const pending = new Map([[1, waiter('Page.enable', first)], [2, waiter('Runtime.enable', second)]]);
    const kind = routeMessage('{"id":2,"result":{"ok":true}}', pending, new Map());
    assert.equal(kind, 'reply');
    assert.deepEqual(second, [['resolved', { ok: true }]]);
    assert.deepEqual(first, []);
    assert.deepEqual([...pending.keys()], [1]);
  });

  test('an error reply rejects its request with an error that names the method and holds what Chrome said', () => {
    const log = [];
    const pending = new Map([[7, waiter('Page.navigate', log)]]);
    const kind = routeMessage('{"id":7,"error":{"code":-32000,"message":"Cannot navigate"}}', pending, new Map());
    assert.equal(kind, 'error');
    assert.deepEqual(log, [['rejected', 'Page.navigate: {"code":-32000,"message":"Cannot navigate"}']]);
    assert.equal(pending.size, 0);
  });

  test('an event reaches every listener of its method, in order, with its params, and no other', () => {
    const heard = [];
    const listeners = new Map([
      ['Runtime.consoleAPICalled', [(p) => heard.push(['a', p]), (p) => heard.push(['b', p])]],
      ['Page.loadEventFired', [(p) => heard.push(['other', p])]],
    ]);
    const kind = routeMessage('{"method":"Runtime.consoleAPICalled","params":{"type":"error"}}', new Map(), listeners);
    assert.equal(kind, 'event');
    assert.deepEqual(heard, [['a', { type: 'error' }], ['b', { type: 'error' }]]);
  });

  test('a listener that throws does not stop the ones after it', () => {
    const heard = [];
    const listeners = new Map([['X.y', [() => {
      throw new Error('listener failed');
    }, (p) => heard.push(p)]]]);
    assert.equal(routeMessage('{"method":"X.y","params":{"n":1}}', new Map(), listeners), 'event');
    assert.deepEqual(heard, [{ n: 1 }]);
  });

  test('an event nobody listens to is still an event, and changes nothing', () => {
    const log = [];
    const pending = new Map([[1, waiter('A.b', log)]]);
    assert.equal(routeMessage('{"method":"Nobody.listens","params":{}}', pending, new Map()), 'event');
    assert.equal(pending.size, 1);
    assert.deepEqual(log, []);
  });

  test('a reply with an id nobody waits for is ignored without throwing, and leaves the others waiting', () => {
    const log = [];
    const pending = new Map([[1, waiter('A.b', log)]]);
    assert.equal(routeMessage('{"id":99,"result":{}}', pending, new Map()), 'unknown');
    assert.equal(pending.size, 1);
    assert.deepEqual(log, []);
  });

  test('a message that is not JSON, or is JSON but not an object, is ignored without throwing', () => {
    const log = [];
    const pending = new Map([[1, waiter('A.b', log)]]);
    for (const raw of ['not json', '', '{"id":', 'null', '42', '"text"']) {
      assert.equal(routeMessage(raw, pending, new Map()), 'ignored', raw);
    }
    assert.equal(pending.size, 1);
    assert.deepEqual(log, []);
  });

  test('a reply is used once: the same reply again is unknown', () => {
    const log = [];
    const pending = new Map([[1, waiter('A.b', log)]]);
    assert.equal(routeMessage('{"id":1,"result":3}', pending, new Map()), 'reply');
    assert.equal(routeMessage('{"id":1,"result":3}', pending, new Map()), 'unknown');
    assert.deepEqual(log, [['resolved', 3]]);
  });
});

// A promise that is rejected, after one turn of the event loop, if `promise` has not settled by then: a test that
// waits for something that never comes fails instead of hanging.
const soon = (promise) => Promise.race([
  promise,
  new Promise((_, reject) => setImmediate(reject, new Error('did not settle'))),
]);
const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('track and failAll', () => {
  // The timeouts are mocked timers, so that nothing real is left armed whatever a test does.
  test('a request that is answered resolves, and a reply that comes after it timed out is unknown', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const pending = new Map();
    const answered = track(pending, 1, 'Runtime.evaluate', 60000);
    routeMessage('{"id":1,"result":{"value":5}}', pending, new Map());
    assert.deepEqual(await soon(answered), { value: 5 });
    assert.equal(pending.size, 0);

    const slow = track(pending, 2, 'Page.navigate', 1);
    t.mock.timers.tick(1);
    await assert.rejects(soon(slow), { message: 'Page.navigate: no reply within 1 ms' });
    assert.equal(pending.size, 0, 'a request that was given up on is no longer waiting');
    assert.equal(routeMessage('{"id":2,"result":{}}', pending, new Map()), 'unknown');
  });

  test('a request is waiting from the moment it is tracked', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const pending = new Map();
    const waiting = track(pending, 5, 'Page.enable', 60000);
    assert.deepEqual([...pending.keys()], [5]);
    assert.equal(pending.get(5).method, 'Page.enable');
    failAll(pending, new Error('stop'));
    await assert.rejects(soon(waiting), { message: 'stop' });
  });

  test('failAll rejects every waiting request with the error and forgets them', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const pending = new Map();
    const a = track(pending, 1, 'A.a', 60000);
    const b = track(pending, 2, 'B.b', 60000);
    failAll(pending, new Error('Chrome closed the connection'));
    await assert.rejects(soon(a), { message: 'Chrome closed the connection' });
    await assert.rejects(soon(b), { message: 'Chrome closed the connection' });
    assert.equal(pending.size, 0);
  });
});

describe('pageSocketUrl', () => {
  const PAGE = { type: 'page', webSocketDebuggerUrl: 'ws://127.0.0.1:9999/devtools/page/AB12-cd' };

  test('is rebuilt from the port given and the target id, not taken from what Chrome sent', () => {
    assert.equal(pageSocketUrl([PAGE], 9334), 'ws://127.0.0.1:9334/devtools/page/AB12-cd');
  });

  test('skips targets that are not pages, and takes the first page', () => {
    const worker = { type: 'service_worker', webSocketDebuggerUrl: 'ws://127.0.0.1:9334/devtools/page/WORKER' };
    const second = { type: 'page', webSocketDebuggerUrl: 'ws://127.0.0.1:9334/devtools/page/SECOND' };
    assert.equal(pageSocketUrl([worker, PAGE, second], 9334), 'ws://127.0.0.1:9334/devtools/page/AB12-cd');
  });

  test('a target whose address is not a page socket is not used, whatever host it names', () => {
    const elsewhere = { type: 'page', webSocketDebuggerUrl: 'ws://host.invalid:80/devtools/page/X/../../y' };
    const noId = { type: 'page', webSocketDebuggerUrl: 'ws://127.0.0.1:9334/devtools/page/' };
    const notText = { type: 'page', webSocketDebuggerUrl: 42 };
    const missing = { type: 'page' };
    assert.equal(pageSocketUrl([elsewhere, noId, notText, missing], 9334), null);
  });

  test('a list that holds null, or a target that is not an object, is stepped over', () => {
    assert.equal(pageSocketUrl([null, undefined, 'text', PAGE], 9334), 'ws://127.0.0.1:9334/devtools/page/AB12-cd');
  });

  test('no page, or something that is not a list, gives null', () => {
    assert.equal(pageSocketUrl([], 9334), null);
    assert.equal(pageSocketUrl({ type: 'page' }, 9334), null);
    assert.equal(pageSocketUrl(null, 9334), null);
  });
});

describe('track: its timer', () => {
  // The timeout is a mocked timer, so that advancing it is an event and not a wait.
  test('is cleared when the reply comes: advancing past the timeout does not reject or touch pending', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const pending = new Map();
    const answered = track(pending, 1, 'A.b', 1000);
    routeMessage('{"id":1,"result":7}', pending, new Map());
    assert.equal(await answered, 7);
    const sentinel = { method: 'later', resolve: () => undefined, reject: () => undefined };
    pending.set(1, sentinel);
    t.mock.timers.tick(5000);
    assert.equal(pending.get(1), sentinel);
  });

  test('is cleared when an error reply comes', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const pending = new Map();
    const failed = track(pending, 1, 'A.b', 1000);
    routeMessage('{"id":1,"error":{"message":"no"}}', pending, new Map());
    await assert.rejects(failed, { message: 'A.b: {"message":"no"}' });
    const sentinel = { method: 'later', resolve: () => undefined, reject: () => undefined };
    pending.set(1, sentinel);
    t.mock.timers.tick(5000);
    assert.equal(pending.get(1), sentinel);
  });

  test('fires after its time when nothing came, and one tick short of it does not', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const pending = new Map();
    const slow = track(pending, 3, 'Page.navigate', 1000);
    t.mock.timers.tick(999);
    assert.equal(pending.size, 1);
    t.mock.timers.tick(1);
    await assert.rejects(slow, { message: 'Page.navigate: no reply within 1000 ms' });
    assert.equal(pending.size, 0);
  });

  test('is cleared when failAll rejects the request', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const pending = new Map();
    const waiting = track(pending, 1, 'A.b', 1000);
    failAll(pending, new Error('gone'));
    await assert.rejects(waiting, { message: 'gone' });
    const sentinel = { method: 'later', resolve: () => undefined, reject: () => undefined };
    pending.set(1, sentinel);
    t.mock.timers.tick(5000);
    assert.equal(pending.get(1), sentinel);
  });
});

describe('parseActivePort', () => {
  const SECOND = '\n/devtools/browser/abc-123\n';

  test('is the first line of the file when it is a whole number from 1 to 65535 and the second line is there', () => {
    assert.equal(parseActivePort(`41773${SECOND}`), 41773);
    assert.equal(parseActivePort(`1${SECOND}`), 1);
    assert.equal(parseActivePort(`65535${SECOND}`), 65535);
    assert.equal(parseActivePort('41773\r\n/devtools/browser/x'), 41773);
  });

  test('is null for an empty file, a port of 0, 65536, text, a fraction or a sign', () => {
    const bad = ['', '0', '65536', '123456', 'abc', '12.5', '-5', '+5', '80 80', '9334abc'];
    for (const first of bad) assert.equal(parseActivePort(`${first}${SECOND}`), null, JSON.stringify(first));
    assert.equal(parseActivePort(''), null);
  });

  test('is null while the file holds the first line alone: it may be half written', () => {
    assert.equal(parseActivePort('41773'), null);
    assert.equal(parseActivePort('41773\n'), null);
    assert.equal(parseActivePort('41773\n/devtools/bro'), null);
  });

  test('is null when the second line is something else', () => {
    assert.equal(parseActivePort('41773\n/devtools/page/abc'), null);
    assert.equal(parseActivePort('41773\nhello'), null);
    assert.equal(parseActivePort('41773\n \n/devtools/browser/x'), null);
    assert.equal(parseActivePort('41773\nx/devtools/browser/y'), null);
  });

  test('only the first line counts: a number on the second line is not the port', () => {
    assert.equal(parseActivePort('/devtools/browser/x\n41773'), null);
  });
});

describe('stopChrome', () => {
  // How long a wait may be when all goes well: it is never reached then, and a broken run fails in seconds.
  const WAIT = 2000;
  const timers = () => process.getActiveResourcesInfo().filter((name) => name === 'Timeout').length;

  // A process that has not gone, and a way to make it go.
  function fake({ goesOn }) {
    const calls = [];
    let go;
    const exited = new Promise((resolve) => {
      go = resolve;
    });
    return {
      calls,
      exited,
      go,
      kill: (signal) => {
        calls.push(`kill ${signal}`);
        if (signal === goesOn) go();
      },
      removeProfile: () => calls.push('remove'),
    };
  }

  test('a process that goes on the first kill is not killed again; then the profile is removed', async () => {
    const p = fake({ goesOn: 'SIGTERM' });
    const before = timers();
    await stopChrome({ ...p, graceMs: WAIT });
    assert.deepEqual(p.calls, ['kill SIGTERM', 'remove']);
    assert.equal(timers(), before, 'the grace period\'s timer was cleared');
  });

  test('a process that is slow to go is killed for good and waited for; then the profile is removed', async () => {
    const p = fake({ goesOn: 'SIGKILL' });
    const before = timers();
    await stopChrome({ ...p, graceMs: 1, hardMs: WAIT });
    assert.deepEqual(p.calls, ['kill SIGTERM', 'kill SIGKILL', 'remove']);
    assert.equal(timers(), before, 'the wait after SIGKILL\'s timer was cleared');
  });

  test('after SIGKILL the profile is not removed until the process has gone, however long that takes', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const p = fake({ goesOn: 'never' });
    let seen;
    const sigkillSeen = new Promise((resolve) => {
      seen = resolve;
    });
    const stopping = stopChrome({
      ...p,
      kill: (signal) => {
        p.calls.push(`kill ${signal}`);
        if (signal === 'SIGKILL') seen();
      },
      graceMs: 1000,
      hardMs: 600000,
    });
    try {
      await flush(); // stopChrome has sent its first kill and is waiting out the grace period
      t.mock.timers.tick(1000);
      await soon(sigkillSeen);
      await flush();
      t.mock.timers.tick(599999); // all but the last millisecond of the wait after SIGKILL
      await flush();
      assert.deepEqual(p.calls, ['kill SIGTERM', 'kill SIGKILL']);
    } finally {
      p.go();
    }
    await soon(stopping);
    assert.deepEqual(p.calls, ['kill SIGTERM', 'kill SIGKILL', 'remove']);
  });

  test('a process that ignores SIGKILL too is not waited for ever; the profile is still removed', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const p = fake({ goesOn: 'never' });
    const stopping = stopChrome({ ...p, graceMs: 1000, hardMs: 5000 });
    await flush();
    t.mock.timers.tick(1000);
    await flush();
    t.mock.timers.tick(5000);
    await soon(stopping);
    assert.deepEqual(p.calls, ['kill SIGTERM', 'kill SIGKILL', 'remove']);
  });

  test('a profile that cannot be removed does not make it throw', async () => {
    const p = fake({ goesOn: 'SIGTERM' });
    const failing = () => {
      p.calls.push('remove');
      throw new Error('EBUSY');
    };
    await stopChrome({ ...p, removeProfile: failing, graceMs: WAIT });
    assert.deepEqual(p.calls, ['kill SIGTERM', 'remove']);
  });

  test('the profile is removed after the process has gone, not before', async () => {
    const calls = [];
    let go;
    const exited = new Promise((resolve) => {
      go = resolve;
    });
    const stopping = stopChrome({
      kill: () => calls.push('kill'),
      exited,
      removeProfile: () => calls.push('remove'),
      graceMs: WAIT,
    });
    try {
      await flush();
      assert.deepEqual(calls, ['kill']);
    } finally {
      go();
    }
    await soon(stopping);
    assert.deepEqual(calls, ['kill', 'remove']);
  });

  test('with no removeProfile (a kept profile) it still stops the process and removes nothing', async () => {
    const p = fake({ goesOn: 'SIGTERM' });
    await stopChrome({ kill: p.kill, exited: p.exited, graceMs: WAIT });
    assert.deepEqual(p.calls, ['kill SIGTERM']);
  });
});

describe('chromeArgs', () => {
  const PROFILE = '/tmp/p';
  // The list the replay passed to Chrome before the viewer existed, written out: a change to it is a change to every
  // replay already recorded.
  const REPLAY = [
    '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    '--disable-component-update', '--disable-sync', '--mute-audio',
    '--disable-features=HardwareMediaKeyHandling,MediaSessionService',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    '--autoplay-policy=no-user-gesture-required',
    '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1 , EXCLUDE localhost',
    '--window-size=1280,800',
    '--user-data-dir=/tmp/p', '--remote-debugging-port=0',
    '--extra', 'about:blank',
  ];

  const VIEWER_ONLY = ['--disable-audio-output'];
  const NO_MEDIA_KEYS = '--disable-features=HardwareMediaKeyHandling,MediaSessionService';

  test('the replay\'s list is word for word, in this order', () => {
    assert.deepEqual(chromeArgs('replay', { profile: PROFILE, extraArgs: ['--extra'] }), REPLAY);
  });

  test('the viewer\'s list is the replay\'s with every host resolving and the pipe in place of the port', () => {
    const expected = REPLAY.filter((arg) => !arg.startsWith('--host-resolver-rules'))
      .map((arg) => (arg === '--remote-debugging-port=0' ? '--remote-debugging-pipe' : arg))
      .filter((arg) => !VIEWER_ONLY.includes(arg));
    const actual = chromeArgs('viewer', { profile: PROFILE, extraArgs: ['--extra'] });
    assert.deepEqual(actual.filter((arg) => !VIEWER_ONLY.includes(arg)), expected);
  });

  test('the replay and the viewer both take no media keys, exactly once', () => {
    for (const kind of ['replay', 'viewer']) {
      const args = chromeArgs(kind, { profile: PROFILE });
      assert.equal(args.filter((a) => a === NO_MEDIA_KEYS).length, 1, kind);
      assert.equal(args.filter((a) => a.startsWith('--disable-features')).length, 1, kind);
    }
  });

  test('the sign-in window keeps its media keys', () => {
    const args = chromeArgs('window', { profile: PROFILE, address: 'https://a.example' });
    assert.equal(args.some((a) => a.startsWith('--disable-features')), false);
  });

  test('only the viewer opens no audio output, exactly once', () => {
    const viewer = chromeArgs('viewer', { profile: PROFILE });
    for (const arg of VIEWER_ONLY) {
      assert.equal(viewer.filter((a) => a === arg).length, 1, arg);
      assert.equal(chromeArgs('replay', { profile: PROFILE }).includes(arg), false, arg);
      assert.equal(chromeArgs('window', { profile: PROFILE, address: 'https://a.example' }).includes(arg), false, arg);
    }
    assert.ok(viewer.includes('--mute-audio'));
  });

  test('the sign-in window\'s list has no headless, debugging or muting switch and ends with the address', () => {
    const args = chromeArgs('window', { profile: PROFILE, address: 'https://site.example' });
    assert.deepEqual(args, [
      '--no-first-run', '--no-default-browser-check', '--disable-sync', '--user-data-dir=/tmp/p',
      'https://site.example',
    ]);
    assert.equal(args.some((arg) => arg.startsWith('--headless') || arg.startsWith('--remote-debugging')), false);
    assert.equal(args.includes('--mute-audio'), false);
  });

  test('no list ever holds --use-mock-keychain', () => {
    for (const kind of ['replay', 'viewer', 'window']) {
      const args = chromeArgs(kind, { profile: PROFILE, address: 'https://a.example', extraArgs: [] });
      assert.equal(args.includes('--use-mock-keychain'), false, kind);
    }
  });

  describe('with a feed', () => {
    const SPKI = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789+/AbCdE=';
    const FEED = { host: 'feed.example', port: 5302, spki: SPKI };

    test('the replay\'s list is the same but for its host rules, which map one host first, and one trusted key', () => {
      const plain = chromeArgs('replay', { profile: PROFILE, extraArgs: ['--extra'] });
      const fed = chromeArgs('replay', { profile: PROFILE, extraArgs: ['--extra'], feed: FEED });
      const rules = fed.indexOf(
        '--host-resolver-rules=MAP feed.example 127.0.0.1:5302 , MAP * ~NOTFOUND , EXCLUDE 127.0.0.1 , EXCLUDE localhost',
      );
      assert.ok(rules >= 0);
      assert.equal(fed[rules + 1], `--ignore-certificate-errors-spki-list=${SPKI}`);
      const rest = fed.filter((arg, i) => i !== rules && i !== rules + 1);
      assert.deepEqual(rest, plain.filter((arg) => !arg.startsWith('--host-resolver-rules=')));
    });

    test('never a blanket ignore of certificate errors, and the host\'s rule comes before the rule that blocks every host', () => {
      const fed = chromeArgs('replay', { profile: PROFILE, feed: FEED });
      assert.equal(fed.some((arg) => arg === '--ignore-certificate-errors' || arg.startsWith('--ignore-certificate-errors=')), false);
      assert.equal(fed.filter((arg) => arg.startsWith('--ignore-certificate-errors')).length, 1);
      const rules = fed.find((arg) => arg.startsWith('--host-resolver-rules='));
      assert.ok(rules.indexOf('MAP feed.example') < rules.indexOf('MAP * ~NOTFOUND'));
    });

    test('is refused for the viewer and the window, and when a part of it is missing or is not what it should be', () => {
      assert.throws(() => chromeArgs('viewer', { profile: PROFILE, feed: FEED }), { message: /only the replay/ });
      assert.throws(() => chromeArgs('window', { profile: PROFILE, address: 'https://a.example', feed: FEED }), {
        message: /only the replay/,
      });
      for (const bad of ['', 'a b', 'x;y', undefined, 5]) {
        assert.throws(() => chromeArgs('replay', { profile: PROFILE, feed: { ...FEED, host: bad } }), { message: 'the feed needs a host name' });
      }
      for (const bad of [0, 65536, 1.5, '5302', undefined]) {
        assert.throws(() => chromeArgs('replay', { profile: PROFILE, feed: { ...FEED, port: bad } }), { message: 'the feed needs a port' });
      }
      for (const bad of ['', 'short=', `${SPKI}x`, 'A'.repeat(44), undefined, null]) {
        assert.throws(() => chromeArgs('replay', { profile: PROFILE, feed: { ...FEED, spki: bad } }), {
          message: 'the feed needs its certificate\'s public-key hash',
        });
      }
      assert.throws(() => chromeArgs('replay', { profile: PROFILE, feed: null }), TypeError);
    });
  });

  test('a way of starting that does not exist is refused', () => {
    assert.throws(() => chromeArgs('other', { profile: PROFILE }), /unknown way of starting Chrome/);
  });
});

describe('splitFrames', () => {
  const buf = (text) => Buffer.from(text, 'utf8');
  const EMPTY = Buffer.alloc(0);

  test('one message ending with its NUL is complete, and nothing is left', () => {
    const { messages, rest } = splitFrames(EMPTY, buf('{"a":1}\0'));
    assert.deepEqual(messages, ['{"a":1}']);
    assert.equal(rest.length, 0);
  });

  test('a message split across chunks is given only when its NUL has come', () => {
    const first = splitFrames(EMPTY, buf('{"id"'));
    assert.deepEqual(first.messages, []);
    const second = splitFrames(first.rest, buf(':1}\0'));
    assert.deepEqual(second.messages, ['{"id":1}']);
  });

  test('two messages in one chunk are both given, in order; what follows the last NUL is kept', () => {
    const { messages, rest } = splitFrames(EMPTY, buf('one\0two\0thr'));
    assert.deepEqual(messages, ['one', 'two']);
    assert.equal(rest.toString(), 'thr');
  });

  test('an empty chunk changes nothing: what was held is still held', () => {
    const { messages, rest } = splitFrames(buf('half'), EMPTY);
    assert.deepEqual(messages, []);
    assert.equal(rest.toString(), 'half');
  });

  test('a multi-byte character cut between two chunks is whole in the message', () => {
    const bytes = buf('"é"\0');
    const first = splitFrames(EMPTY, bytes.subarray(0, 2));
    assert.deepEqual(splitFrames(first.rest, bytes.subarray(2)).messages, ['"é"']);
  });

  test('a message over the limit, with no NUL yet, throws; one at the limit does not', () => {
    assert.throws(() => splitFrames(EMPTY, Buffer.alloc(11, 0x61), 10), /too long/);
    assert.equal(splitFrames(EMPTY, Buffer.alloc(10, 0x61), 10).rest.length, 10);
  });

  test('a complete message over the limit throws too, and the limit is 16 MB', () => {
    assert.throws(() => splitFrames(EMPTY, Buffer.concat([Buffer.alloc(11, 0x61), Buffer.alloc(1)]), 10), /too long/);
    assert.equal(MAX_MESSAGE_BYTES, 16 * 1024 * 1024);
  });
});

// A fake Chrome at the far end of a pipe: it reads commands, answers what `reply` makes of them (nothing when it
// returns undefined), and can send anything on its own.
function fakeChrome(reply) {
  const fromChrome = new PassThrough();
  const sent = [];
  const toChrome = new Writable({
    write(chunk, _encoding, done) {
      for (const text of chunk.toString().split('\0').filter(Boolean)) {
        const command = JSON.parse(text);
        sent.push(command);
        const answer = reply(command);
        if (answer !== undefined) fromChrome.write(`${JSON.stringify({ id: command.id, ...answer })}\0`);
      }
      done();
    },
  });
  return { toChrome, fromChrome, sent, say: (message) => fromChrome.write(`${JSON.stringify(message)}\0`) };
}

const PAGE_TARGET = { targetId: 'T1', type: 'page' };
const TARGETS = { targetInfos: [{ targetId: 'B', type: 'browser' }, PAGE_TARGET] };
function standardReply(command) {
  if (command.method === 'Target.getTargets') return { result: TARGETS };
  if (command.method === 'Target.attachToTarget') return { result: { sessionId: 'S1' } };
  return { result: { echoed: command.method } };
}
// As `standardReply`, but a command of `silent`'s method is never answered (it stays waiting).
const silentOn = (method) => (command) => (command.method === method ? undefined : standardReply(command));

describe('openPipe', () => {
  test('attaches to the first page target with flatten; every command after that carries the session id', async () => {
    const chrome = fakeChrome(standardReply);
    const page = await openPipe(chrome.toChrome, chrome.fromChrome);
    assert.deepEqual(chrome.sent.map((c) => c.method), ['Target.getTargets', 'Target.attachToTarget']);
    assert.deepEqual(chrome.sent[1].params, { targetId: 'T1', flatten: true });
    assert.equal(chrome.sent[0].sessionId, undefined, 'the browser is asked without a session');
    assert.deepEqual(await page.send('Page.enable'), { echoed: 'Page.enable' });
    assert.equal(chrome.sent.at(-1).sessionId, 'S1');
    page.close();
  });

  test('keeps asking for a page until one is there, and gives up after the tries it was given', async () => {
    let asks = 0;
    const late = fakeChrome((command) => {
      if (command.method !== 'Target.getTargets') return standardReply(command);
      asks += 1;
      return { result: { targetInfos: asks < 3 ? [] : [PAGE_TARGET] } };
    });
    const page = await openPipe(late.toChrome, late.fromChrome, { tries: 5, delayMs: 1 });
    assert.equal(asks, 3);
    page.close();
    const never = fakeChrome(() => ({ result: { targetInfos: [] } }));
    await assert.rejects(openPipe(never.toChrome, never.fromChrome, { tries: 2, delayMs: 1 }), /did not start/);
    assert.equal(never.sent.length, 2, 'it asked once for each try');
  });

  test('an event with the session\'s id reaches a listener; one with another id, or none, does not', async () => {
    const chrome = fakeChrome(standardReply);
    const page = await openPipe(chrome.toChrome, chrome.fromChrome);
    const heard = [];
    page.on('Fetch.requestPaused', (params) => heard.push(params.n));
    chrome.say({ method: 'Fetch.requestPaused', params: { n: 1 }, sessionId: 'S1' });
    chrome.say({ method: 'Fetch.requestPaused', params: { n: 2 }, sessionId: 'OTHER' });
    chrome.say({ method: 'Fetch.requestPaused', params: { n: 3 } });
    chrome.say({ method: 'Fetch.requestPaused', params: { n: 4 }, sessionId: 'S1' });
    await flush();
    assert.deepEqual(heard, [1, 4]);
    page.close();
  });

  test('text that is not JSON is skipped, and the pipe goes on working', async () => {
    const chrome = fakeChrome(standardReply);
    const page = await openPipe(chrome.toChrome, chrome.fromChrome);
    chrome.fromChrome.write('not json\0');
    assert.deepEqual(await page.send('Runtime.enable'), { echoed: 'Runtime.enable' });
    assert.equal(page.closed, false);
    page.close();
  });

  test('evaluate returns the value, and throws what the page threw', async () => {
    const chrome = fakeChrome((command) => {
      if (command.method !== 'Runtime.evaluate') return standardReply(command);
      return command.params.expression === 'bad'
        ? { result: { exceptionDetails: { exception: { description: 'ReferenceError: x' } } } }
        : { result: { result: { value: 42 } } };
    });
    const page = await openPipe(chrome.toChrome, chrome.fromChrome);
    assert.equal(await page.evaluate('6*7'), 42);
    await assert.rejects(page.evaluate('bad'), /page: "ReferenceError: x"/);
    page.close();
  });

  test('a pipe that ends rejects every waiting request and sets closed; a later command is refused', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const chrome = fakeChrome(silentOn('Runtime.enable'));
    const page = await openPipe(chrome.toChrome, chrome.fromChrome);
    const first = page.send('Runtime.enable');
    const second = page.send('Runtime.enable');
    assert.equal(page.closed, false);
    chrome.fromChrome.end();
    await assert.rejects(soon(first), { message: 'Chrome closed the connection' });
    await assert.rejects(soon(second), { message: 'Chrome closed the connection' });
    assert.equal(page.closed, true);
    await assert.rejects(page.send('Page.enable'), /Chrome is not connected/);
  });

  test('a message over 16 MB with no NUL fails the channel: the waiting request is rejected', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const chrome = fakeChrome(silentOn('Runtime.enable'));
    const page = await openPipe(chrome.toChrome, chrome.fromChrome);
    const waiting = page.send('Runtime.enable');
    chrome.fromChrome.write(Buffer.alloc(MAX_MESSAGE_BYTES + 1, 0x61));
    await assert.rejects(soon(waiting), /too long/);
    assert.equal(page.closed, true);
  });

  test('close() rejects what is waiting and closes the page', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const chrome = fakeChrome(silentOn('Runtime.enable'));
    const page = await openPipe(chrome.toChrome, chrome.fromChrome);
    const waiting = page.send('Runtime.enable');
    page.close();
    await assert.rejects(soon(waiting), { message: 'Chrome closed the connection' });
    assert.equal(page.closed, true);
  });
});

// A stand-in for a spawned Chrome: it records how it was started and what it was sent.
// `reply` is what its pipe's Chrome answers; with `exitOnKill` the process ends when it is signalled, as Chrome does.
function fakeSpawn({ pipe = false, reply = standardReply, exitOnKill = false } = {}) {
  const made = { calls: [], proc: null, chrome: null };
  const spawnProcess = (file, args, spawnOptions) => {
    const proc = new EventEmitter();
    proc.pid = 4242;
    proc.signals = [];
    proc.kill = (signal) => {
      proc.signals.push(signal);
      if (exitOnKill) setImmediate(() => proc.emit('exit'));
    };
    if (pipe) {
      made.chrome = fakeChrome(reply);
      proc.stdio = [null, null, null, made.chrome.toChrome, made.chrome.fromChrome];
    }
    made.calls.push({ file, args, spawnOptions });
    made.proc = proc;
    return proc;
  };
  return { made, spawnProcess };
}

describe('launchChrome: the pipe, a kept profile and its own group', () => {
  const KEPT = '/kept/profile';

  test('the viewer\'s way: pipe arguments, five descriptors, the kept profile, not detached unless asked', async () => {
    const { made, spawnProcess } = fakeSpawn({ pipe: true });
    const chrome = await launchChrome({ profile: KEPT, channel: 'pipe', spawnProcess });
    const [call] = made.calls;
    assert.equal(call.file, CHROME);
    assert.deepEqual(call.args, chromeArgs('viewer', { profile: KEPT }));
    assert.deepEqual(call.spawnOptions, { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], detached: false });
    assert.deepEqual(await chrome.page.send('Page.enable'), { echoed: 'Page.enable' });
    chrome.page.close();
  });

  test('called as the replay calls it, it starts with the replay\'s arguments and a port', async () => {
    const { made, spawnProcess } = fakeSpawn();
    const root = mkdtempSync(join(tmpdir(), 'cdp-'));
    try {
      const starting = launchChrome({ profileRoot: root, spawnProcess });
      const [call] = made.calls;
      assert.equal(call.args.includes('--remote-debugging-port=0'), true);
      assert.equal(call.args.some((arg) => arg.startsWith('--host-resolver-rules=')), true);
      assert.deepEqual(call.spawnOptions, { stdio: 'ignore', detached: false });
      made.proc.emit('exit');
      await assert.rejects(starting, /did not start/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('given a feed, it starts Chrome with that feed\'s host rules and trust, and with none it starts as before', async () => {
    const feed = { host: 'feed.example', port: 5302, spki: 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789+/AbCdE=' };
    const root = mkdtempSync(join(tmpdir(), 'cdp-'));
    try {
      const fed = fakeSpawn();
      const starting = launchChrome({ profileRoot: root, feed, spawnProcess: fed.spawnProcess });
      const [call] = fed.made.calls;
      assert.deepEqual(call.args, chromeArgs('replay', { profile: call.args.find((a) => a.startsWith('--user-data-dir=')).slice(16), feed }));
      assert.equal(call.args.includes(`--ignore-certificate-errors-spki-list=${feed.spki}`), true);
      fed.made.proc.emit('exit');
      await assert.rejects(starting, /did not start/);
      const plain = fakeSpawn();
      const starting2 = launchChrome({ profileRoot: root, spawnProcess: plain.spawnProcess });
      assert.equal(plain.made.calls[0].args.some((a) => a.startsWith('--ignore-certificate-errors')), false);
      plain.made.proc.emit('exit');
      await assert.rejects(starting2, /did not start/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('a kept profile is not removed by close() or by the hard stop; a throwaway one is', async () => {
    const root = mkdtempSync(join(tmpdir(), 'cdp-'));
    try {
      const kept = join(root, 'kept');
      mkdirSync(kept);
      const first = fakeSpawn({ pipe: true });
      let hardStop;
      const chrome = await launchChrome({
        profile: kept, channel: 'pipe', spawnProcess: first.spawnProcess, onSpawn: (kill) => {
          hardStop = kill;
        },
      });
      hardStop();
      assert.equal(existsSync(kept), true, 'the hard stop left it');
      first.made.proc.emit('exit');
      await chrome.close();
      assert.equal(existsSync(kept), true, 'close() left it');

      const second = fakeSpawn();
      let kill;
      const starting = launchChrome({
        profileRoot: root, spawnProcess: second.spawnProcess, onSpawn: (k) => {
          kill = k;
        },
      });
      const made = second.made.calls[0].args.find((arg) => arg.startsWith('--user-data-dir=')).slice(16);
      assert.equal(existsSync(made), true);
      kill();
      assert.equal(existsSync(made), false, 'a throwaway profile is removed by the hard stop');
      second.made.proc.emit('exit');
      await assert.rejects(starting);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('ownGroup spawns detached and the hard stop signals the group; a group that has gone is no error', async () => {
    const { made, spawnProcess } = fakeSpawn({ pipe: true });
    const signalled = [];
    let hardStop;
    const chrome = await launchChrome({
      profile: KEPT, channel: 'pipe', ownGroup: true, spawnProcess,
      signalProcess: (pid, signal) => signalled.push([pid, signal]),
      onSpawn: (kill) => {
        hardStop = kill;
      },
    });
    assert.equal(made.calls[0].spawnOptions.detached, true);
    hardStop();
    assert.deepEqual(signalled, [[-4242, 'SIGKILL']]);
    assert.deepEqual(made.proc.signals, [], 'the process itself was not signalled on its own');
    chrome.page.close();

    const gone = fakeSpawn({ pipe: true });
    let stopGone;
    const second = await launchChrome({
      profile: KEPT, channel: 'pipe', ownGroup: true, spawnProcess: gone.spawnProcess,
      signalProcess: () => {
        throw Object.assign(new Error('no such process'), { code: 'ESRCH' });
      },
      onSpawn: (kill) => {
        stopGone = kill;
      },
    });
    assert.doesNotThrow(() => stopGone());
    second.page.close();
  });
});

describe('openWindow', () => {
  test('starts a normal window: the window\'s arguments, no output read, nothing detached', () => {
    const { made, spawnProcess } = fakeSpawn();
    openWindow({ profile: '/kept', address: 'https://site.example', spawnProcess });
    assert.equal(made.calls[0].file, CHROME);
    assert.deepEqual(made.calls[0].args, chromeArgs('window', { profile: '/kept', address: 'https://site.example' }));
    assert.deepEqual(made.calls[0].spawnOptions, { stdio: 'ignore' });
  });

  test('exited settles when that Chrome has gone, by exit or by error, and not before', async () => {
    for (const event of ['exit', 'error']) {
      const { made, spawnProcess } = fakeSpawn();
      const win = openWindow({ profile: '/kept', address: 'a', spawnProcess });
      let settled = false;
      win.exited.then(() => {
        settled = true;
      });
      await flush();
      assert.equal(settled, false, `${event}: not before`);
      made.proc.emit(event);
      await soon(win.exited);
      assert.equal(settled, true, event);
    }
  });

  test('stop() ends it with SIGTERM and waits for it to go; kill() is a SIGKILL', async () => {
    const { made, spawnProcess } = fakeSpawn();
    const win = openWindow({ profile: '/kept', address: 'a', spawnProcess });
    const stopping = win.stop();
    await flush();
    assert.deepEqual(made.proc.signals, ['SIGTERM']);
    made.proc.emit('exit');
    await soon(stopping);
    win.kill();
    assert.deepEqual(made.proc.signals, ['SIGTERM', 'SIGKILL']);
  });

  test('a window with no address is refused, not started with "undefined" in its arguments', () => {
    const { made, spawnProcess } = fakeSpawn();
    assert.throws(() => openWindow({ profile: '/kept', spawnProcess }), /needs an address/);
    assert.throws(() => chromeArgs('window', { profile: '/kept', address: '' }), /needs an address/);
    assert.equal(made.calls.length, 0);
  });
});

describe('launchChrome: stopping', () => {
  const KEPT = '/kept/profile';

  test('without ownGroup the hard stop kills the process itself and signals no group', async () => {
    const { made, spawnProcess } = fakeSpawn({ pipe: true });
    const signalled = [];
    let hardStop;
    const chrome = await launchChrome({
      profile: KEPT, channel: 'pipe', spawnProcess, signalProcess: (...args) => signalled.push(args),
      onSpawn: (kill) => {
        hardStop = kill;
      },
    });
    hardStop();
    assert.deepEqual(made.proc.signals, ['SIGKILL']);
    assert.deepEqual(signalled, []);
    chrome.page.close();
  });

  test('with ownGroup, SIGTERM goes to the process alone: only the hard kill goes to the group', async () => {
    const { made, spawnProcess } = fakeSpawn({ pipe: true, exitOnKill: true });
    const signalled = [];
    const chrome = await launchChrome({
      profile: KEPT, channel: 'pipe', ownGroup: true, spawnProcess, signalProcess: (...args) => signalled.push(args),
    });
    await chrome.close();
    assert.deepEqual(made.proc.signals, ['SIGTERM']);
    assert.deepEqual(signalled, []);
  });

  test('a pipe that never lists a page fails the launch, and the Chrome that was started is stopped', async () => {
    const { made, spawnProcess } = fakeSpawn({
      pipe: true, exitOnKill: true, reply: (command) => (command.method === 'Target.getTargets'
        ? { result: { targetInfos: [] } } : standardReply(command)),
    });
    await assert.rejects(
      launchChrome({
        profile: KEPT, channel: 'pipe', spawnProcess, pipeOptions: { tries: 2, delayMs: 1 },
      }),
      /did not start/,
    );
    assert.deepEqual(made.proc.signals, ['SIGTERM']);
    const asked = made.chrome.sent.filter((command) => command.method === 'Target.getTargets').length;
    assert.equal(asked, 2, 'it asked once for each try it was given (pipeOptions reached the pipe)');
  });

  test('a pipe that ends before it answers fails the launch, and the Chrome that was started is stopped', async () => {
    const { made, spawnProcess } = fakeSpawn({ pipe: true, exitOnKill: true, reply: () => undefined });
    const starting = launchChrome({ profile: KEPT, channel: 'pipe', spawnProcess });
    await flush();
    made.chrome.fromChrome.end();
    await assert.rejects(starting, { message: 'Chrome closed the connection' });
    assert.deepEqual(made.proc.signals, ['SIGTERM']);
  });
});

describe('launchChrome: what it refuses before it starts anything', () => {
  // The launch is asked and the spawn looked at straight away: a launch that did not refuse would have started Chrome.
  async function refused(settings, message) {
    const { made, spawnProcess } = fakeSpawn({ pipe: true, exitOnKill: true });
    const starting = launchChrome({ ...settings, spawnProcess, pipeOptions: { tries: 1, delayMs: 1 } });
    starting.catch(() => undefined);
    await flush();
    made.proc?.emit('exit'); // a launch that wrongly went ahead ends at once, so the test fails now, not in 30 s
    assert.equal(made.calls.length, 0, 'nothing was spawned');
    await assert.rejects(starting, message);
  }

  test('a channel that is neither port nor pipe', async () => {
    await refused({ profileRoot: tmpdir(), channel: 'socket' }, /unknown channel: socket/);
    await refused({ profile: '/kept', channel: 'Pipe' }, /unknown channel: Pipe/);
  });

  test('a kept profile without the pipe: it is a signed-in one and never gets a debugging port', async () => {
    await refused({ profile: '/kept' }, /kept profile is a signed-in one/);
    await refused({ profile: '/kept', channel: 'port' }, /kept profile is a signed-in one/);
  });

  test('a kept profile that is an empty string, or not a string, is refused, not taken for none', async () => {
    for (const profile of ['', null, 42, {}]) {
      await refused({ profile, profileRoot: tmpdir() }, /must be the name of a folder/);
      await refused({ profile, channel: 'pipe' }, /must be the name of a folder/);
    }
  });
});

describe('forSession', () => {
  test('before the page is attached no event is for it, whatever session id it carries', () => {
    assert.equal(forSession('{"method":"X.y","sessionId":null}', null), false);
    assert.equal(forSession('{"method":"X.y"}', null), false);
    assert.equal(forSession('{"method":"X.y","sessionId":"S1"}', null), false);
  });

  test('after it, only an event with the session id; a reply, or text that is not JSON, always', () => {
    assert.equal(forSession('{"method":"X.y","sessionId":"S1"}', 'S1'), true);
    assert.equal(forSession('{"method":"X.y","sessionId":"S2"}', 'S1'), false);
    assert.equal(forSession('{"method":"X.y"}', 'S1'), false);
    assert.equal(forSession('{"id":3,"result":{}}', null), true);
    assert.equal(forSession('not json', 'S1'), true);
  });
});

describe('openPipe: how it fails, and what it does when it is closed', () => {
  // A pipe that is open, a request that waits on it, and the way to break it.
  async function waiting(t, makeToChrome) {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const chrome = fakeChrome(silentOn('Page.enable'));
    const toChrome = makeToChrome ? makeToChrome(chrome) : chrome.toChrome;
    const page = await openPipe(toChrome, chrome.fromChrome);
    return { chrome, page, request: page.send('Page.enable') };
  }

  test('fromChrome emitting an error rejects a waiting request and sets closed', async (t) => {
    const { chrome, page, request } = await waiting(t);
    chrome.fromChrome.emit('error', new Error('EIO'));
    await assert.rejects(soon(request), { message: 'Chrome closed the connection' });
    assert.equal(page.closed, true);
  });

  test('fromChrome closing rejects a waiting request and sets closed', async (t) => {
    const { chrome, page, request } = await waiting(t);
    chrome.fromChrome.emit('close');
    await assert.rejects(soon(request), { message: 'Chrome closed the connection' });
    assert.equal(page.closed, true);
  });

  test('toChrome emitting an error rejects a waiting request and sets closed', async (t) => {
    const { chrome, page, request } = await waiting(t);
    chrome.toChrome.emit('error', new Error('EPIPE'));
    await assert.rejects(soon(request), { message: 'Chrome closed the connection' });
    assert.equal(page.closed, true);
  });

  test('a write that reports an error rejects what waits, and the command that was being written', async (t) => {
    // A writer that takes the first commands and fails the next one, through the write's own callback.
    let writes = 0;
    const failing = (chrome) => ({
      on: () => undefined,
      destroy: () => undefined,
      write: (text, done) => {
        writes += 1;
        if (writes <= 3) chrome.toChrome.write(text, done);
        else done(new Error('EPIPE'));
      },
    });
    const { page, request } = await waiting(t, failing);
    const second = page.send('Runtime.enable');
    await assert.rejects(soon(second), { message: 'EPIPE' });
    await assert.rejects(soon(request), { message: 'EPIPE' });
    assert.equal(page.closed, true);
  });

  test('close() destroys both streams', async () => {
    const chrome = fakeChrome(standardReply);
    const page = await openPipe(chrome.toChrome, chrome.fromChrome);
    assert.equal(chrome.toChrome.destroyed, false);
    assert.equal(chrome.fromChrome.destroyed, false);
    page.close();
    assert.equal(chrome.toChrome.destroyed, true);
    assert.equal(chrome.fromChrome.destroyed, true);
  });

  test('once the channel has failed, nothing more is read: no listener hears what follows', async () => {
    const chrome = fakeChrome(standardReply);
    const page = await openPipe(chrome.toChrome, chrome.fromChrome);
    const heard = [];
    page.on('X.y', () => heard.push('heard'));
    chrome.fromChrome.write(Buffer.alloc(MAX_MESSAGE_BYTES + 1, 0x61));
    await flush();
    assert.equal(page.closed, true);
    chrome.fromChrome.write('{"method":"X.y","sessionId":"S1","params":{}}\0');
    await flush();
    assert.deepEqual(heard, []);
  });
});

describe('splitFrames: the limit\'s edge', () => {
  const EMPTY = Buffer.alloc(0);
  const message = (length, withNul) => Buffer.concat([Buffer.alloc(length, 0x61), Buffer.alloc(withNul ? 1 : 0)]);

  test('a message of exactly the limit is accepted, with its NUL and without', () => {
    assert.equal(splitFrames(EMPTY, message(10, true), 10).messages[0].length, 10);
    assert.equal(splitFrames(EMPTY, message(10, false), 10).rest.length, 10);
  });

  test('a message one byte over the limit is refused, with its NUL and without', () => {
    assert.throws(() => splitFrames(EMPTY, message(11, true), 10), /too long/);
    assert.throws(() => splitFrames(EMPTY, message(11, false), 10), /too long/);
  });
});
