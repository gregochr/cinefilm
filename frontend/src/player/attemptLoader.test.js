import { describe, expect, it, vi } from 'vitest';
import { createAttemptLoader } from './attemptLoader.js';
import { createBankLoaders } from './bankLoader.js';

// What hls.js 1.7.4's loaders do that the wrapper relies on: `stats` exists from construction, `loading.first` is set
// when the headers arrive, `loaded` moves with the bytes, and each callback is followed by `destroy()`. The test moves
// `stats` itself.
class StubLoader {
  constructor(config) {
    this.config = config;
    this.stats = { loading: { start: 0, first: 0, end: 0 }, loaded: 0 };
    this.context = null;
    this.callbacks = null;
    this.load = vi.fn((context, config2, callbacks) => {
      this.context = context;
      this.callbacks = callbacks;
    });
    this.abort = vi.fn();
    this.destroy = vi.fn();
    StubLoader.last = this;
  }
}
class CachingStub extends StubLoader {
  getCacheAge() {
    return 7;
  }
  getResponseHeader(name) {
    return `header:${name}`;
  }
}

const frag = { sn: 12 };
const mediaContext = { type: 'media-fragment', frag, url: '/seg.ts' };
const callbacksOf = () => ({
  onSuccess: vi.fn(),
  onError: vi.fn(),
  onTimeout: vi.fn(),
  onAbort: vi.fn(),
});

function setup(Base = StubLoader) {
  const clock = { t: 1000 };
  const onAttempt = vi.fn();
  const attempts = createAttemptLoader(Base, { now: () => clock.t, onAttempt });
  const start = (context = mediaContext) => {
    const loader = new attempts.Loader({ any: 'config' });
    const callbacks = callbacksOf();
    loader.load(context, {}, callbacks);
    return { loader, inner: Base.last, callbacks };
  };
  return { clock, onAttempt, attempts, start };
}

describe('the attempt loader', () => {
  it('reports a completed attempt split at the first byte', () => {
    const { clock, onAttempt, start } = setup();
    const { inner, callbacks } = start();
    clock.t = 3000;
    inner.stats.loading.first = 3000; // the first byte after 2 s
    inner.stats.loaded = 500000;
    clock.t = 5000;
    inner.callbacks.onSuccess({ data: 1 }, inner.stats, mediaContext, null);
    expect(onAttempt).toHaveBeenCalledExactlyOnceWith({
      startMs: 1000,
      endMs: 5000,
      waitS: 2,
      transferS: 2,
      bytes: 500000,
      cause: 'completed',
      generation: 0,
    });
    expect(callbacks.onSuccess).toHaveBeenCalledExactlyOnceWith(
      { data: 1 },
      inner.stats,
      mediaContext,
      null,
    );
  });

  it('splits a timeout after the first byte, and counts one with no byte as all wait', () => {
    const { clock, onAttempt, start } = setup();
    const withBytes = start();
    withBytes.inner.stats.loading.first = 2000;
    withBytes.inner.stats.loaded = 1000;
    clock.t = 13000;
    withBytes.inner.callbacks.onTimeout(withBytes.inner.stats, mediaContext, null);
    expect(onAttempt).toHaveBeenLastCalledWith({
      startMs: 1000,
      endMs: 13000,
      waitS: 1,
      transferS: 11,
      bytes: 1000,
      cause: 'timeout',
      generation: 0,
    });
    expect(withBytes.callbacks.onTimeout).toHaveBeenCalledTimes(1);
    const silent = start();
    clock.t = 23000;
    silent.inner.callbacks.onTimeout(silent.inner.stats, mediaContext, null);
    expect(onAttempt).toHaveBeenLastCalledWith({
      startMs: 13000,
      endMs: 23000,
      waitS: 10,
      transferS: 0,
      bytes: 0,
      cause: 'timeout',
      generation: 0,
    });
  });

  it('reports an error with no answer as a failure', () => {
    const { clock, onAttempt, start } = setup();
    const { inner, callbacks } = start();
    clock.t = 4000;
    inner.callbacks.onError({ code: 0, text: '' }, mediaContext, null, inner.stats);
    expect(onAttempt).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ cause: 'failure', waitS: 3, bytes: 0 }),
    );
    expect(callbacks.onError).toHaveBeenCalledTimes(1);
  });

  it('reports a 503 with Retry-After as retry-after (an XHR) and (a fetch response), and one without it as a failure', () => {
    const { onAttempt, start } = setup();
    const xhr = start();
    xhr.inner.callbacks.onError(
      { code: 503 },
      mediaContext,
      { getResponseHeader: () => '1' },
      xhr.inner.stats,
    );
    expect(onAttempt).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'retry-after' }));
    const fetched = start();
    fetched.inner.callbacks.onError(
      { code: 503 },
      mediaContext,
      { headers: { get: () => '1' } },
      fetched.inner.stats,
    );
    expect(onAttempt).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'retry-after' }));
    const plain = start();
    plain.inner.callbacks.onError(
      { code: 503 },
      mediaContext,
      { getResponseHeader: () => null },
      plain.inner.stats,
    );
    expect(onAttempt).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'failure' }));
    const other = start();
    other.inner.callbacks.onError(
      { code: 500 },
      mediaContext,
      { getResponseHeader: () => '1' },
      other.inner.stats,
    );
    expect(onAttempt).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'failure' }));
  });

  it('reports an abort for a seek or a flush as aborted, and the gear’s own abort as abandoned', () => {
    const { clock, onAttempt, attempts, start } = setup();
    const seeked = start();
    clock.t = 2000;
    seeked.inner.callbacks.onAbort(seeked.inner.stats, mediaContext, null);
    expect(onAttempt).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'aborted' }));
    expect(seeked.callbacks.onAbort).toHaveBeenCalledTimes(1);
    const dropped = start();
    attempts.abandon(frag);
    dropped.inner.callbacks.onAbort(dropped.inner.stats, mediaContext, null);
    expect(onAttempt).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'abandoned' }));
  });

  it('reports nothing for a fragment the bank answers from held film, through the real bank loaders', async () => {
    const { onAttempt, attempts } = setup();
    const bank = {
      armed: () => false,
      fragmentRequest: () => ({
        action: 'answer',
        bytes: new ArrayBuffer(8),
        timings: { start: 0, first: 1, end: 2 },
      }),
      fragmentLoaded: vi.fn(),
      playlistText: () => null,
    };
    const loaders = createBankLoaders({
      InnerF: attempts.Loader,
      InnerP: StubLoader,
      bank,
      now: () => 5,
    });
    const loader = new loaders.fLoader({});
    const callbacks = callbacksOf();
    loader.load({ ...mediaContext, frag: { sn: 12, level: 0 } }, {}, callbacks);
    await Promise.resolve();
    expect(callbacks.onSuccess).toHaveBeenCalledTimes(1);
    expect(onAttempt).not.toHaveBeenCalled();
    expect(attempts.inFlight()).toEqual([]);
  });

  it('marks only the attempts in flight for a fragment as abandoned, never a later one on the same fragment', () => {
    const { onAttempt, attempts, start } = setup();
    const first = start();
    attempts.abandon(frag);
    first.inner.callbacks.onAbort(first.inner.stats, mediaContext, null);
    expect(onAttempt).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'abandoned' }));
    const second = start(); // hls.js reuses the Fragment object
    second.inner.callbacks.onAbort(second.inner.stats, mediaContext, null);
    expect(onAttempt).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'aborted' }));
  });

  it('leaves no mark when the fragment is not loading', () => {
    const { onAttempt, attempts, start } = setup();
    attempts.abandon(frag);
    const { inner } = start();
    inner.callbacks.onAbort(inner.stats, mediaContext, null);
    expect(onAttempt).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'aborted' }));
  });

  it('stamps the network generation the attempt began on', () => {
    const clock = { t: 1000, g: 4 };
    const onAttempt = vi.fn();
    const attempts = createAttemptLoader(StubLoader, {
      now: () => clock.t,
      onAttempt,
      generation: () => clock.g,
    });
    const loader = new attempts.Loader({});
    loader.load(mediaContext, {}, callbacksOf());
    clock.g = 5;
    StubLoader.last.callbacks.onTimeout(StubLoader.last.stats, mediaContext, null);
    expect(onAttempt).toHaveBeenCalledWith(expect.objectContaining({ generation: 4 }));
  });

  it('reports one attempt only, whatever callbacks follow', () => {
    const { onAttempt, start } = setup();
    const { inner } = start();
    inner.callbacks.onTimeout(inner.stats, mediaContext, null);
    inner.callbacks.onAbort(inner.stats, mediaContext, null);
    expect(onAttempt).toHaveBeenCalledTimes(1);
  });

  it('passes a playlist, an init segment and a context with no fragment through, unreported', () => {
    const { onAttempt, attempts, start } = setup();
    for (const context of [
      { type: 'level', url: '/p.m3u8' },
      { type: 'media-fragment', frag: { sn: 'initSegment' } },
      { type: 'media-fragment' },
    ]) {
      const { inner, callbacks } = start(context);
      expect(inner.load).toHaveBeenCalledWith(context, {}, callbacks);
      expect(attempts.inFlight()).toEqual([]);
    }
    expect(onAttempt).not.toHaveBeenCalled();
  });

  it('lists the attempts in flight with their start, first byte and bytes so far', () => {
    const { clock, attempts, start } = setup();
    const first = start();
    expect(attempts.inFlight()).toEqual([{ startMs: 1000, firstMs: 0, bytes: 0, generation: 0 }]);
    first.inner.stats.loading.first = 1800;
    first.inner.stats.loaded = 4096;
    clock.t = 2000;
    const second = start();
    expect(attempts.inFlight()).toEqual([
      { startMs: 1000, firstMs: 1800, bytes: 4096, generation: 0 },
      { startMs: 2000, firstMs: 0, bytes: 0, generation: 0 },
    ]);
    first.inner.callbacks.onSuccess({}, first.inner.stats, mediaContext, null);
    expect(attempts.inFlight()).toEqual([{ startMs: 2000, firstMs: 0, bytes: 0, generation: 0 }]);
    second.loader.destroy();
    expect(attempts.inFlight()).toEqual([]);
  });

  it('counts no bytes before the first byte even when `loaded` says otherwise', () => {
    const { clock, onAttempt, start } = setup();
    const { inner } = start();
    inner.stats.loaded = 99;
    clock.t = 2000;
    inner.callbacks.onTimeout(inner.stats, mediaContext, null);
    expect(onAttempt).toHaveBeenCalledWith(expect.objectContaining({ bytes: 0, transferS: 0 }));
  });

  it('shares stats and context with the inner loader and delegates abort and destroy', () => {
    const { start } = setup();
    const { loader, inner } = start();
    const stats = { loading: { start: 1, first: 0, end: 0 }, loaded: 0 };
    loader.stats = stats;
    expect(inner.stats).toBe(stats);
    expect(loader.stats).toBe(stats);
    loader.context = { url: '/x' };
    expect(loader.context).toBe(inner.context);
    loader.abort();
    expect(inner.abort).toHaveBeenCalledTimes(1);
    loader.destroy();
    expect(inner.destroy).toHaveBeenCalledTimes(1);
  });

  it('destroys a loader that never loaded', () => {
    const { attempts } = setup();
    const loader = new attempts.Loader({});
    loader.destroy();
    expect(StubLoader.last.destroy).toHaveBeenCalledTimes(1);
  });

  it('offers the cache age and the response header only when the inner loader has them', () => {
    const plain = new (setup().attempts.Loader)({});
    expect(plain.getCacheAge).toBeUndefined();
    expect(plain.getResponseHeader).toBeUndefined();
    const caching = new (setup(CachingStub).attempts.Loader)({});
    expect(caching.getCacheAge()).toBe(7);
    expect(caching.getResponseHeader('x')).toBe('header:x');
  });
});
