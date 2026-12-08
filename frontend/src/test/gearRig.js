// A closed loop for the gear (gearing-plan.md, G4a1): the real driver, the real search and mix and the real link
// estimate against a fake hls.js, a fake link and a playhead that plays 1 s a second. Nothing here is stubbed that the
// plan's numbers depend on. The link is `{ waitS, kbps }` and is reported to the estimate with the estimate's own
// caution taken off (wait / 1.25, rate / 0.8), so the cautious estimate the gear plans on IS the link: the plan's
// "fluid figures" are then the figures of the test.
import { FakeHls } from './fakeHls.js';
import { createGearDriver } from '../player/gearDriver.js';
import { createGearMemory } from '../player/gearMemory.js';

export const RENDITIONS = [
  { id: '240p', height: 240, bitrate: 324000 },
  { id: '360p', height: 360, bitrate: 702000 },
  { id: '480p', height: 480, bitrate: 1220400 },
];
// r(c) = averageBitrate × 1.08: 324, 702 and 1,220.4 kbit/s.
export const LEVELS = [
  { height: 240, bitrate: 324000, averageBitrate: 300000, maxBitrate: 324000 },
  { height: 360, bitrate: 702000, averageBitrate: 650000, maxBitrate: 702000 },
  { height: 480, bitrate: 1220400, averageBitrate: 1130000, maxBitrate: 1220400 },
];
export const RATE_KBPS = [324, 702, 1220.4];
// The same ladder with 720p above it (r 3,024 kbit/s, hls.js's depth 258 s): a home and hotel rung, off the train.
export const RENDITIONS_720 = [...RENDITIONS, { id: '720p', height: 720, bitrate: 3100000 }];
export const LEVELS_720 = [
  ...LEVELS,
  { height: 720, bitrate: 3100000, averageBitrate: 2800000, maxBitrate: 3100000 },
];
export const HLS_CONFIG = {
  maxMaxBufferLength: 480,
  maxBufferLength: 120,
  maxBufferSize: 100_000_000,
};
export const FRAGMENT_S = 4;

/** The train's figures (plan, decision 6): B 1,000.7 kbit/s makes γ(480p) 0.82 and γ(360p) 1.43. */
export const TRAIN_KBPS = 1000.7;

/**
 * Plays `seconds` of wall time. `h0` is the film in hand at the start, `link` `{ waitS, kbps }` the true link,
 * `onTrain` the place answer. Returns the fragment-by-fragment `trace` of `{ tS, hS, level, f, a, b }` (one entry per
 * landed fragment, `f` the search's share at that moment), `stalls` (seconds with nothing in hand) and the parts.
 */
export function closedLoop({ h0, seconds, link, onTrain = true }) {
  let t = 0;
  const hls = new FakeHls({ ...HLS_CONFIG });
  const video = { currentTime: 600, duration: 7200 };
  let end = video.currentTime + h0;
  const memory = createGearMemory({ now: () => t * 1000, generation: () => 0 });
  memory.onTrain = onTrain;
  const filmInHandS = () => end - video.currentTime;
  const driver = createGearDriver({
    hls,
    video,
    memory,
    clock: () => t * 1000,
    renditions: RENDITIONS,
    filmAheadS: filmInHandS,
    stretches: () => [],
  });
  hls.manifest(LEVELS, 2);
  driver.onManifest(2);
  const report = (startS, endS, waitS, transferS, bytes) =>
    memory.supply.record({
      startMs: startS * 1000,
      endMs: endS * 1000,
      waitS: waitS / 1.25,
      transferS: transferS * 0.8,
      bytes,
      cause: 'completed',
    });
  // Forty seconds of the link before the film starts, so the estimate is usable.
  for (let i = 0; i < 10; i += 1) {
    const bytes = (link.kbps * 1000 * FRAGMENT_S) / 8;
    report(t, t + FRAGMENT_S, 0, FRAGMENT_S, bytes);
    t += FRAGMENT_S;
  }
  const trace = [];
  let stalls = 0;
  const advance = (dtS) => {
    let left = dtS;
    while (left > 1e-9) {
      const slice = Math.min(1, left);
      t += slice;
      video.currentTime += slice;
      if (filmInHandS() < 0) {
        stalls += 1;
        video.currentTime = end;
      }
      left -= slice;
      driver.step();
    }
  };
  const origin = t;
  while (t - origin < seconds) {
    if (filmInHandS() >= HLS_CONFIG.maxMaxBufferLength) {
      advance(filmInHandS() - HLS_CONFIG.maxMaxBufferLength + 1); // hls.js idles until it is a second under its depth
      continue;
    }
    const level = hls.loadLevel;
    const transferS = (FRAGMENT_S * RATE_KBPS[level]) / link.kbps;
    const bytes = (RATE_KBPS[level] * 1000 * FRAGMENT_S) / 8;
    const startedS = t;
    driver.onFragLoading({ level, sn: 1, type: 'main' });
    advance(link.waitS + transferS);
    end += FRAGMENT_S;
    report(startedS, t, link.waitS, transferS, bytes);
    driver.onFragLoaded({ level, duration: FRAGMENT_S, stats: { loaded: bytes } });
    const { f, a, b } = driver.snapshot();
    trace.push({ tS: t - origin, hS: filmInHandS(), level, f, a, b });
  }
  return { trace, stalls, hls, driver, memory };
}
