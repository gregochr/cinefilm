// A segment loader that reports each network attempt of film (gearing-plan.md, decision 2) and the attempts in
// flight. It wraps one `Base` loader (hls.js builds one per attempt, `fragment-loader.ts`), passes everything
// through unchanged and only watches. It relies on hls.js 1.7.4's loader contract: `stats` read and written before
// `load`, `stats.loading` `{ start, first, end }` and `stats.loaded` filled as the data arrives, `onError`'s third
// argument the network details (the XHR or the fetch response), `abort()` reported through `onAbort`, and each
// callback followed by `destroy()`. A version bump must re-read them.
//
// One report per attempt, `{ startMs, endMs, waitS, transferS, bytes, cause }`, with the wait (to the first byte, or
// the whole attempt when no byte came) and the transfer split. `cause` is `completed`, `timeout`, `failure` (an
// error), `retry-after` (a 503 asking the player to wait: the encoder after a start or seek), `abandoned` (an abort
// the gear asked for, `abandon(frag)`) or `aborted` (any other: a seek, a flush, a release). Init segments and
// playlists are not attempts of film and are not reported.

const MEDIA_FRAGMENT = 'media-fragment';

const retryAfter = (details) =>
  Boolean(details?.getResponseHeader?.('Retry-After') ?? details?.headers?.get?.('Retry-After'));

/**
 * `now()` is the clock the attempt is stamped in, the same one hls.js stamps `stats.loading` with.
 * `onAttempt(report)` hears every ended attempt. Returns `{ Loader, inFlight, abandon }`: the loader class;
 * `inFlight()`, `[{ startMs, firstMs, bytes }]` for the attempts running now (`firstMs` 0 before the first byte);
 * `abandon(frag)`, which makes the abort of that fragment's attempt `abandoned`.
 */
export function createAttemptLoader(Base, { now, onAttempt }) {
  const live = new Set();
  const abandoned = new WeakSet();

  class AttemptLoader {
    constructor(config) {
      // In the constructor: hls.js reads and writes `loader.stats` before it calls `load`.
      this.inner = new Base(config);
      this.attempt = null;
      if (typeof this.inner.getCacheAge === 'function') {
        this.getCacheAge = () => this.inner.getCacheAge();
      }
      if (typeof this.inner.getResponseHeader === 'function') {
        this.getResponseHeader = (name) => this.inner.getResponseHeader(name);
      }
    }

    get stats() {
      return this.inner.stats;
    }

    set stats(value) {
      this.inner.stats = value;
    }

    get context() {
      return this.inner.context;
    }

    set context(value) {
      this.inner.context = value;
    }

    load(context, config, callbacks) {
      const frag = context.frag;
      if (context.type !== MEDIA_FRAGMENT || typeof frag?.sn !== 'number') {
        this.inner.load(context, config, callbacks);
        return;
      }
      const attempt = { startMs: now(), loader: this };
      this.attempt = attempt;
      live.add(attempt);
      const end = (cause, stats) => {
        if (!live.delete(attempt)) return;
        const endMs = now();
        const first = stats?.loading?.first > 0 ? stats.loading.first : null;
        onAttempt({
          startMs: attempt.startMs,
          endMs,
          waitS: Math.max(0, (first ?? endMs) - attempt.startMs) / 1000,
          transferS: first === null ? 0 : Math.max(0, endMs - first) / 1000,
          bytes: first === null ? 0 : (stats.loaded ?? 0),
          cause,
        });
      };
      this.inner.load(context, config, {
        ...callbacks,
        onSuccess: (response, stats, ctx, details) => {
          // A held answer (the bank's) never reached the network: no attempt.
          if (stats?.bankAnswered) live.delete(attempt);
          else end('completed', stats);
          callbacks.onSuccess(response, stats, ctx, details);
        },
        onError: (error, ctx, details, stats) => {
          end(error?.code === 503 && retryAfter(details) ? 'retry-after' : 'failure', stats);
          callbacks.onError(error, ctx, details, stats);
        },
        onTimeout: (stats, ctx, details) => {
          end('timeout', stats);
          callbacks.onTimeout(stats, ctx, details);
        },
        onAbort: (stats, ctx, details) => {
          end(abandoned.has(frag) ? 'abandoned' : 'aborted', stats);
          callbacks.onAbort?.(stats, ctx, details);
        },
      });
    }

    abort() {
      this.inner.abort();
    }

    destroy() {
      // A destroy with no callback before it ends the attempt silently: it is no longer in flight.
      live.delete(this.attempt);
      this.inner.destroy();
    }
  }

  return {
    Loader: AttemptLoader,
    inFlight: () =>
      [...live].map((a) => {
        const stats = a.loader.inner.stats;
        const first = stats?.loading?.first;
        return { startMs: a.startMs, firstMs: first > 0 ? first : 0, bytes: stats?.loaded ?? 0 };
      }),
    abandon: (frag) => abandoned.add(frag),
  };
}
