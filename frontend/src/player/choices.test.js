import { describe, expect, it, vi } from 'vitest';
import { qualityNote, readoutText, subtitleChoices, timingActions } from './choices.js';

const online = [
  { id: 'auto', available: true },
  { id: '720p', available: true },
];
const offline = [
  { id: 'auto', available: false },
  { id: 'original', available: true },
];

describe('the note under the qualities', () => {
  it('is nothing while all is well', () => {
    expect(qualityNote(online, false)).toBeNull();
  });

  it('says the worker is offline', () => {
    expect(qualityNote(offline, false)).toBe(
      'Lower qualities unavailable right now — the transcode worker is offline. Pre-made versions still play.',
    );
  });

  it('says the playback is stopped, over anything else', () => {
    expect(qualityNote(offline, true)).toBe('Quality can’t change while playback is stopped.');
    expect(qualityNote(online, true)).toBe('Quality can’t change while playback is stopped.');
  });
});

describe('the subtitle choices', () => {
  const none = { streams: [], hasForced: false, hasFull: false };
  const labels = (choices) => choices.options.map((o) => o.label);

  it('is empty, and says so, with nothing to choose or act on', () => {
    expect(subtitleChoices(none)).toEqual({ options: [], empty: true });
    expect(
      subtitleChoices({ ...none, timing: { available: false }, wrong: { available: false } }),
    ).toEqual({ options: [], empty: true });
  });

  it('is not empty while there is something to act on', () => {
    expect(subtitleChoices({ ...none, timing: { available: true } })).toEqual({
      options: [],
      empty: false,
    });
    expect(subtitleChoices({ ...none, wrong: { available: true } })).toEqual({
      options: [],
      empty: false,
    });
  });

  it('offers Off for a forced file alone, and the full file and streams when there are any', () => {
    expect(labels(subtitleChoices({ ...none, hasForced: true }))).toEqual(['Off']);
    expect(
      labels(subtitleChoices({ ...none, streams: [{ id: 1, language: 'French' }], hasFull: true })),
    ).toEqual(['Off', 'English (full)', 'French']);
  });
});

describe('the timing readout', () => {
  it('reads saving while a change is on its way', () => {
    expect(readoutText({ busy: true, offsets: [250] })).toBe('Saving…');
    expect(readoutText({ loading: true, offsets: [250] })).toBe('Saving…');
  });

  it('reads the offset, or nothing while it is not known', () => {
    expect(readoutText({ offsets: [250] })).toBe('Timing: +0.25 s');
    expect(readoutText({ offsets: null })).toBeNull();
    expect(readoutText(undefined)).toBeNull();
  });
});

describe('the timing actions', () => {
  const timing = { onEarlier: vi.fn(), onLater: vi.fn(), onReset: vi.fn() };
  const blocked = (extra) => timingActions({ ...timing, ...extra }).map((a) => a.blocked);

  it('names the three and hands on their handlers', () => {
    const actions = timingActions(timing);
    expect(actions.map((a) => a.label)).toEqual(['Earlier', 'Later', 'Reset timing']);
    expect(actions.map((a) => a.onPress)).toEqual([
      timing.onEarlier,
      timing.onLater,
      timing.onReset,
    ]);
  });

  it('blocks all three while saving or frozen, else only what would move nothing', () => {
    expect(blocked({})).toEqual([false, false, false]);
    expect(blocked({ busy: true })).toEqual([true, true, true]);
    expect(blocked({ frozen: true })).toEqual([true, true, true]);
    expect(blocked({ atEarliest: true })).toEqual([true, false, false]);
    expect(blocked({ atLatest: true })).toEqual([false, true, false]);
    expect(blocked({ atZero: true })).toEqual([false, false, true]);
  });
});
