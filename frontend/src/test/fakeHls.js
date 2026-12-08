// A stand-in for hls.js at its event API: tests emit the events hls.js would and read what the player asked it.
import { vi } from 'vitest';

export class FakeHls {
  static instances = [];
  static supported = true;
  // Opt in: `error()` runs hls.js's own error controller (`onErrorOut`) before the engine's handler, as the real
  // one is registered first: an error whose `errorAction.flags` carry the reset flag (16) is recovered, then a fatal
  // one stops loading. Off, `error()` only emits, which is what most tests mean.
  static errorController = false;
  static Events = {
    MANIFEST_PARSED: 'hlsManifestParsed',
    LEVEL_SWITCHING: 'hlsLevelSwitching',
    LEVEL_SWITCHED: 'hlsLevelSwitched',
    LEVEL_LOADED: 'hlsLevelLoaded',
    FRAG_LOADING: 'hlsFragLoading',
    FRAG_LOAD_EMERGENCY_ABORTED: 'hlsFragLoadEmergencyAborted',
    FRAG_LOADED: 'hlsFragLoaded',
    FRAG_BUFFERED: 'hlsFragBuffered',
    BUFFER_FLUSHING: 'hlsBufferFlushing',
    BUFFER_FLUSHED: 'hlsBufferFlushed',
    ERROR: 'hlsError',
  };
  static ErrorTypes = {
    NETWORK_ERROR: 'networkError',
    MEDIA_ERROR: 'mediaError',
    OTHER_ERROR: 'otherError',
  };
  // hls.js 1.7.4's real strings (`src/errors.ts`) for the details the engine reads.
  static ErrorDetails = {
    MANIFEST_LOAD_ERROR: 'manifestLoadError',
    MANIFEST_LOAD_TIMEOUT: 'manifestLoadTimeOut',
    MANIFEST_PARSING_ERROR: 'manifestParsingError',
    LEVEL_EMPTY_ERROR: 'levelEmptyError',
    LEVEL_LOAD_ERROR: 'levelLoadError',
    LEVEL_LOAD_TIMEOUT: 'levelLoadTimeOut',
    LEVEL_PARSING_ERROR: 'levelParsingError',
    FRAG_LOAD_ERROR: 'fragLoadError',
    FRAG_LOAD_TIMEOUT: 'fragLoadTimeOut',
    INTERNAL_ABORTED: 'aborted',
    MEDIA_SOURCE_REQUIRES_RESET: 'mediaSourceRequiresReset',
  };
  // The loader hls.js uses when no `fLoader` is set: a stub class, so tests can tell it from the wrapper.
  static DefaultConfig = {
    loader: class DefaultLoader {},
  };
  static isSupported() {
    return FakeHls.supported;
  }
  static reset() {
    FakeHls.instances = [];
    FakeHls.supported = true;
    FakeHls.errorController = false;
  }
  static get last() {
    return FakeHls.instances[FakeHls.instances.length - 1];
  }

  constructor(config) {
    this.config = { minAutoBitrate: 0, maxBufferHole: 0.1, ...config }; // hls.js's default hole
    this.currentLevel = -1; // the level last switched to, by the engine's `loadLevel` or by Auto
    this.handlers = {};
    this.levels = [];
    this._cap = -1;
    this.capWrites = []; // every `autoLevelCapping` written, in order
    this.writes = []; // every cap and level write, in order: { kind: 'cap' | 'level', value }
    this.levelWrites = []; // every `loadLevel` written: { level, switching } (inside a LEVEL_SWITCHING dispatch)
    this.switching = 0; // LEVEL_SWITCHING dispatches in progress
    this.manualLevel = -1; // hls.js's `manualLevel`: what `loadLevel` was last set to
    this.loadSource = vi.fn();
    this.video = null;
    this.startPosition = -1; // hls.js's `startPosition`: what `startLoad` was last given
    this.attachMedia = vi.fn((video) => {
      this.video = video;
    });
    this.started = true; // loading runs from the start (`autoStartLoad`) until `stopLoad`
    this.startLoad = vi.fn((position = -1) => {
      this.started = true;
      this.startPosition = position;
    });
    this.stopLoad = vi.fn(() => {
      this.started = false;
    });
    // hls.ts `recoverMediaError`: reads the playhead and whether loading had started, detaches (which stops
    // loading) and attaches, and restarts loading from the time it read when it had started and the time is not 0.
    this.recoverMediaError = vi.fn(() => {
      const time = this.video?.currentTime;
      const { started } = this;
      this.stopLoad();
      if (started && time) this.startLoad(time);
    });
    this.destroy = vi.fn();
    this.idleTicks = 0; // stream-controller IDLE-and-tick after an emergency abort (`onFragLoadEmergencyAborted`)
    // What the engine asks hls.js to do (the buffer flush). hls.js's `trigger` emits to every listener at once; only the
    // emergency abort is modelled: `stream-controller.ts:1087-1096` goes IDLE and `tickImmediate`s, with no retry and no
    // backoff (the state and the error controller's counts are not touched).
    this.trigger = vi.fn((event, data) => {
      if (event !== FakeHls.Events.FRAG_LOAD_EMERGENCY_ABORTED) return;
      this.idleTicks += 1;
      this.emit(event, data);
    });
    FakeHls.instances.push(this);
  }

  /**
   * Gives `frag` hls.js's `abortRequests()` (`fragment.ts:397`): the loader's abort, which sets `stats.aborted` and
   * reaches the attempt loader's `onAbort` at once, and whose promise rejection raises the non-fatal `aborted` error
   * (`fragment-loader.ts:133-146`, `base-stream-controller.ts:1244-1253`) a microtask later, after whatever the caller
   * does in the same task. No error controller action follows it: no `fragmentError` count, no retry.
   */
  abortable(frag) {
    return Object.assign(frag, {
      abortRequests: vi.fn(() => {
        frag.stats.aborted = true;
        Promise.resolve().then(() =>
          this.emit(FakeHls.Events.ERROR, {
            type: FakeHls.ErrorTypes.NETWORK_ERROR,
            details: FakeHls.ErrorDetails.INTERNAL_ABORTED,
            fatal: false,
            frag,
          }),
        );
      }),
    });
  }

  // hls.ts `loadingEnabled`: whether loading is running.
  get loadingEnabled() {
    return this.started;
  }

  // hls.js 1.7.4 (`level-controller.ts`): the level last switched to; setting a level other than -1 that is not
  // the current one fires LEVEL_SWITCHING at once. A manual level is only remembered here.
  get loadLevel() {
    return this.currentLevel;
  }

  set loadLevel(level) {
    this.levelWrites.push({ level, switching: this.switching > 0 });
    this.writes.push({ kind: 'level', value: level });
    this.manualLevel = level;
    if (level !== -1 && level !== this.currentLevel) this.fetchLevel(level);
  }

  get autoLevelCapping() {
    return this._cap;
  }

  set autoLevelCapping(level) {
    this.capWrites.push(level);
    this.writes.push({ kind: 'cap', value: level });
    this._cap = level;
  }

  // Every handler is kept, in the order added, as hls.js does.
  on(event, handler) {
    this.handlers[event] = [...(this.handlers[event] ?? []), handler];
  }

  emit(event, data) {
    (this.handlers[event] ?? []).forEach((handler) => handler(event, data));
  }

  /** The manifest arrives: `levels` lowest bitrate first, `firstLevel` the one the master listed first. */
  manifest(levels, firstLevel) {
    // hls.js's own level objects carry its error marks: a level the test gives none starts with none.
    this.levels = levels.map((l) => ({ fragmentError: 0, loadError: 0, ...l }));
    this.emit(FakeHls.Events.MANIFEST_PARSED, { levels, firstLevel });
  }

  /** hls.js starts to fetch `level` (automatic choice or not). */
  fetchLevel(level) {
    this.currentLevel = level;
    this.switching += 1;
    try {
      this.emit(FakeHls.Events.LEVEL_SWITCHING, { level });
    } finally {
      this.switching -= 1;
    }
  }

  /**
   * hls.js's next idle tick (`stream-controller.ts` `doTickIdle`, :261 and :298): it reads `nextLoadLevel`, which is the
   * manual level when there is one, and sets it again. A bounce (`fetchLevel(lower)`) is undone here, so the retry
   * loads at the manual level.
   */
  tickIdle() {
    if (this.manualLevel !== -1 && this.manualLevel !== this.currentLevel) {
      this.fetchLevel(this.manualLevel);
    }
  }

  /** The playhead reaches `level`. */
  switchTo(level) {
    this.emit(FakeHls.Events.LEVEL_SWITCHED, { level });
  }

  /** hls.js starts to load a fragment; its `stats` are the live ones the loader updates. */
  fragLoading(frag) {
    this.emit(FakeHls.Events.FRAG_LOADING, { frag, targetBufferTime: 0 });
  }

  /** hls.js abandons the fragment in flight for another level. */
  fragAborted(frag) {
    this.emit(FakeHls.Events.FRAG_LOAD_EMERGENCY_ABORTED, { frag, stats: frag.stats });
  }

  /** hls.js 1.7 FRAG_LOADED payload: { frag, part, payload, networkDetails }; the stats live on `frag.stats`. */
  fragLoaded(stats) {
    this.emit(FakeHls.Events.FRAG_LOADED, {
      frag: { stats },
      part: null,
      payload: new ArrayBuffer(0),
      networkDetails: null,
    });
  }

  /** A media fragment is in the buffer. */
  fragBuffered(frag) {
    this.emit(FakeHls.Events.FRAG_BUFFERED, { frag, part: null, stats: frag.stats, id: 'main' });
  }

  /** A flush of `start` to `end` has finished (hls.js's error path sends 0 and 0). */
  bufferFlushed({ start = 0, end = 0, type = 'video' } = {}) {
    this.emit(FakeHls.Events.BUFFER_FLUSHED, { type, start, end });
  }

  /** The media element has been attached again after a reset: hls.js reloads, from its configured start position,
   * when loading is stopped (`base-stream-controller.ts` `onMediaAttached`, `autoStartLoad`). */
  mediaAttached() {
    if (!this.loadingEnabled) this.startLoad(this.config.startPosition);
  }

  error(data) {
    if (FakeHls.errorController) {
      // hls.js 1.7.4 `onErrorOut` (error-controller.ts): the reset flag recovers, then a fatal error stops loading.
      if (((data.errorAction?.flags ?? 0) & 16) !== 0) this.recoverMediaError();
      if (data.fatal) this.stopLoad();
    }
    this.emit(FakeHls.Events.ERROR, data);
  }
}
