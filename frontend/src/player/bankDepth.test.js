import { describe, expect, it } from 'vitest';
import {
  MAX_BUFFER_AHEAD_S,
  MIN_BUFFER_AHEAD_S,
  RELEASE_WITHIN_S as ENGINE_RELEASE_WITHIN_S,
} from './hlsjsEngine.js';
import {
  FULL_DEPTH_S,
  RAISE_SETTLE_S,
  RELEASE_SLACK_S,
  RELEASE_WITHIN_S,
  SHORT_DEPTH_S,
  loweredDepth,
  raisedDepth,
  releaseFull,
  shortWanted,
} from './bankDepth.js';

describe('the constants', () => {
  it('repeat the engine’s and the plan’s figures', () => {
    expect(FULL_DEPTH_S).toBe(MAX_BUFFER_AHEAD_S);
    expect(RELEASE_WITHIN_S).toBe(ENGINE_RELEASE_WITHIN_S);
    expect(SHORT_DEPTH_S).toBe(MIN_BUFFER_AHEAD_S);
    expect(SHORT_DEPTH_S).toBe(120);
    expect(RAISE_SETTLE_S).toBe(30);
    expect(RELEASE_SLACK_S).toBe(8);
  });
});

describe('shortWanted', () => {
  const ok = {
    optionOn: true,
    gear: false,
    pinned: false,
    phase: 'on',
    offDecided: false,
    heldAheadS: 600,
    cutsAnswered: true,
    filmLeftS: 3_000,
    wasShort: false,
  };

  it('is true when every condition holds', () => {
    expect(shortWanted(ok)).toBe(true);
  });

  it.each([
    ['the option is off', { optionOn: false }],
    ['the gear is in charge', { gear: true }],
    ['a rung is pinned', { pinned: true }],
    ['the bank is armed, not on', { phase: 'armed' }],
    ['the bank is turning off', { phase: 'turningOff' }],
    ['the release is decided', { offDecided: true }],
    ['a rung cut cannot be answered', { cutsAnswered: false }],
    ['the held run is short of the edge', { heldAheadS: 539.999 }],
    ['the film is nearly over', { filmLeftS: 580 }],
  ])('is false when %s, and only that', (_name, change) => {
    expect(shortWanted({ ...ok, ...change })).toBe(false);
  });

  it('turns short at 540 s of held run, not 0.001 s before', () => {
    expect(shortWanted({ ...ok, heldAheadS: 540 })).toBe(true);
    expect(shortWanted({ ...ok, heldAheadS: 539.999 })).toBe(false);
    expect(shortWanted({ ...ok, heldAheadS: 540.001 })).toBe(true);
  });

  it('stays short down to 480 s of held run, not 0.001 s below', () => {
    const was = { ...ok, wasShort: true };
    expect(shortWanted({ ...was, heldAheadS: 480 })).toBe(true);
    expect(shortWanted({ ...was, heldAheadS: 480.001 })).toBe(true);
    expect(shortWanted({ ...was, heldAheadS: 479.999 })).toBe(false);
  });

  it('keeps the 60 s between turning short and staying short', () => {
    expect(shortWanted({ ...ok, heldAheadS: 500, wasShort: false })).toBe(false);
    expect(shortWanted({ ...ok, heldAheadS: 500, wasShort: true })).toBe(true);
  });

  it('needs more than 580 s of film left: 580 is not enough, 580.001 is', () => {
    expect(shortWanted({ ...ok, filmLeftS: 580 })).toBe(false);
    expect(shortWanted({ ...ok, filmLeftS: 579.999 })).toBe(false);
    expect(shortWanted({ ...ok, filmLeftS: 580.001 })).toBe(true);
  });

  it.each([
    ['optionOn', undefined],
    ['gear', undefined],
    ['gear', null],
    ['pinned', undefined],
    ['pinned', null],
    ['phase', undefined],
    ['offDecided', undefined],
    ['cutsAnswered', undefined],
    ['heldAheadS', undefined],
    ['heldAheadS', NaN],
    ['heldAheadS', Infinity],
    ['filmLeftS', undefined],
    ['filmLeftS', NaN],
  ])('fails closed when %s is %s', (key, value) => {
    expect(shortWanted({ ...ok, [key]: value })).toBe(false);
  });

  it('counts a missing wasShort as not short: the stricter 540 s applies', () => {
    expect(shortWanted({ ...ok, heldAheadS: 500, wasShort: undefined })).toBe(false);
    expect(shortWanted({ ...ok, heldAheadS: 540, wasShort: undefined })).toBe(true);
  });
});

describe('releaseFull', () => {
  const base = {
    raised: true,
    heldEndS: 1_000,
    bufferEndS: 1_000,
    t: 500,
    depthS: 480,
    sinceRaiseS: 0,
  };

  it('needs hls.js to hold min(depth, held run) less 8 s: the plan’s 200 s example', () => {
    // Held run 200 s ahead, depth raised to 480: full at 192 s, not before.
    const ex = { ...base, t: 500, heldEndS: 700 };
    expect(releaseFull({ ...ex, bufferEndS: 500 + 192 })).toBe(true);
    expect(releaseFull({ ...ex, bufferEndS: 500 + 191.999 })).toBe(false);
    expect(releaseFull({ ...ex, bufferEndS: 500 + 192.001 })).toBe(true);
    // The short depth's 120 s ahead is not full for that run.
    expect(releaseFull({ ...ex, bufferEndS: 500 + 120 })).toBe(false);
  });

  it('is limited by the depth when the held run is longer than it', () => {
    const ex = { ...base, t: 500, heldEndS: 2_000, depthS: 120 };
    expect(releaseFull({ ...ex, bufferEndS: 500 + 112 })).toBe(true);
    expect(releaseFull({ ...ex, bufferEndS: 500 + 111.999 })).toBe(false);
  });

  it('is false while the depth is not back at full, even with hls.js full', () => {
    expect(releaseFull({ ...base, raised: false })).toBe(false);
  });

  it('releases on the fallback at 30 s after the raise, not 0.001 s before', () => {
    const stuck = { ...base, bufferEndS: 500 };
    expect(releaseFull({ ...stuck, sinceRaiseS: 29.999 })).toBe(false);
    expect(releaseFull({ ...stuck, sinceRaiseS: 30 })).toBe(true);
    expect(releaseFull({ ...stuck, sinceRaiseS: 30.001 })).toBe(true);
  });

  it('has no fallback while the depth is not raised, whatever sinceRaiseS says (a stale raise time)', () => {
    expect(releaseFull({ ...base, raised: false, bufferEndS: 500, sinceRaiseS: 30 })).toBe(false);
    expect(releaseFull({ ...base, raised: false, bufferEndS: 500, sinceRaiseS: 3_000 })).toBe(
      false,
    );
  });

  it.each([
    ['raised', undefined],
    ['raised', 1],
    ['heldEndS', undefined],
    ['heldEndS', NaN],
    ['bufferEndS', undefined],
    ['bufferEndS', NaN],
    ['t', undefined],
    ['t', NaN],
    ['depthS', undefined],
    ['depthS', NaN],
  ])('fails closed when %s is %s', (key, value) => {
    expect(releaseFull(base)).toBe(true);
    expect(releaseFull({ ...base, [key]: value })).toBe(false);
  });

  it.each([undefined, NaN, null])('has no fallback when sinceRaiseS is %s', (sinceRaiseS) => {
    expect(releaseFull({ ...base, bufferEndS: 500, sinceRaiseS })).toBe(false);
  });
});

describe('raisedDepth', () => {
  it('writes the saved value back when hls.js did not reduce the depth', () => {
    expect(raisedDepth({ saved: 480, written: 120, found: 120 })).toEqual({
      depthS: 480,
      reducedByHls: false,
    });
  });

  it('scales the saved value by hls.js’s reduction (found over written) and says so', () => {
    expect(raisedDepth({ saved: 480, written: 120, found: 60 })).toEqual({
      depthS: 240,
      reducedByHls: true,
    });
    expect(raisedDepth({ saved: 400, written: 120, found: 90 })).toEqual({
      depthS: 300,
      reducedByHls: true,
    });
  });

  it('counts a found value above the written one as no reduction', () => {
    expect(raisedDepth({ saved: 480, written: 120, found: 130 })).toEqual({
      depthS: 480,
      reducedByHls: false,
    });
  });

  it.each([
    ['written 0', { saved: 480, written: 0, found: 60 }],
    ['written missing', { saved: 480, written: undefined, found: 60 }],
    ['found NaN', { saved: 480, written: 120, found: NaN }],
    ['found 0', { saved: 480, written: 120, found: 0 }],
  ])('counts %s as no reduction', (_name, input) => {
    expect(raisedDepth(input)).toEqual({ depthS: 480, reducedByHls: false });
  });

  it.each([undefined, NaN, 0, -5])('falls back to the full 480 s when saved is %s', (saved) => {
    expect(raisedDepth({ saved, written: 120, found: 120 })).toEqual({
      depthS: 480,
      reducedByHls: false,
    });
  });
});

describe('loweredDepth', () => {
  it('is the short depth when the found depth is above it', () => {
    expect(loweredDepth(480)).toBe(120);
    expect(loweredDepth(120.001)).toBe(120);
  });

  it('keeps the found depth when it is at or below the short depth', () => {
    expect(loweredDepth(120)).toBe(120);
    expect(loweredDepth(119.999)).toBe(119.999);
    expect(loweredDepth(60)).toBe(60);
  });

  it.each([undefined, NaN, 0, -1])('is the short depth when found is %s', (found) => {
    expect(loweredDepth(found)).toBe(120);
  });
});
