import { describe, expect, it } from 'vitest';
import { indicatorModel } from './indicator.js';

const model = (over) =>
  indicatorModel({ quality: 'auto', rung: 'original', top: 'original', kbps: null, ...over });

describe('the quality line parts', () => {
  it('reads only the quality for Auto at the top rung at home', () => {
    expect(model({ kbps: 30000 }).parts).toEqual(['Quality Auto (Original)']);
  });

  it('reads Quality Original when Original is chosen', () => {
    expect(model({ quality: 'original', kbps: 30000 }).parts).toEqual(['Quality Original']);
  });

  it('reads 720p and Remote for a pinned 720p on a link under 20 Mbps', () => {
    expect(model({ quality: '720p', rung: '720p', kbps: 8000 }).parts).toEqual([
      'Quality 720p',
      'Remote',
    ]);
  });

  it('reads 480p, Remote and Slow for a pinned 480p', () => {
    expect(model({ quality: '480p', rung: '480p', kbps: 2000 }).parts).toEqual([
      'Quality 480p',
      'Remote',
      'Slow',
    ]);
  });

  it('names Auto with its rung when Auto has stepped down', () => {
    expect(model({ rung: '480p', kbps: 2000 }).parts).toEqual([
      'Quality Auto (480p)',
      'Remote',
      'Slow',
    ]);
  });

  it('calls 360p and 240p slow too, and 720p not', () => {
    expect(model({ quality: '360p', rung: '360p', kbps: 900 }).parts).toEqual([
      'Quality 360p',
      'Remote',
      'Slow',
    ]);
    expect(model({ quality: '240p', rung: '240p', kbps: 900 }).parts).toEqual([
      'Quality 240p',
      'Remote',
      'Slow',
    ]);
    expect(model({ quality: '720p', rung: '720p', kbps: 900 }).slow).toBe(false);
  });
});

describe('Home is a median of 20 Mbps or more', () => {
  it('19,999 kbit/s is Remote and 20,000 is home, which is not said', () => {
    expect(model({ kbps: 19999 }).parts).toEqual(['Quality Auto (Original)', 'Remote']);
    expect(model({ kbps: 20000 }).parts).toEqual(['Quality Auto (Original)']);
  });

  it('with nothing measured yet, only the top rung counts as home', () => {
    expect(model({ kbps: null }).parts).toEqual(['Quality Auto (Original)']);
    expect(model({ rung: '720p', kbps: null }).parts).toEqual(['Quality Auto (720p)', 'Remote']);
  });
});

describe('the limited flag (spoken)', () => {
  it('is off at home on the top rung', () => {
    expect(model({ kbps: 30000 }).limited).toBe(false);
  });

  it('is on when remote, even on the top rung', () => {
    expect(model({ kbps: 5000 }).limited).toBe(true);
  });

  it('is on when Auto sits below the top rung, even on a fast link', () => {
    expect(model({ rung: '720p', kbps: 30000 }).limited).toBe(true);
  });

  it('is off for a pinned lower rung on a fast link (a choice, not a degradation)', () => {
    expect(model({ quality: '720p', rung: '720p', kbps: 30000 }).limited).toBe(false);
  });

  it('is on for a slow rung however it got there', () => {
    expect(model({ quality: '480p', rung: '480p', kbps: 30000 }).limited).toBe(true);
  });
});

describe('measuredSlow: the slow-connection card needs a measured speed below home', () => {
  it('is true for 480p at 19,999 kbit/s and false at 20,000', () => {
    expect(model({ rung: '480p', kbps: 19999 }).measuredSlow).toBe(true);
    expect(model({ rung: '480p', kbps: 20000 }).measuredSlow).toBe(false);
  });

  it('is false for 480p with nothing measured, though the rung is slow', () => {
    const slow = model({ rung: '480p', kbps: null });
    expect(slow.slow).toBe(true);
    expect(slow.measuredSlow).toBe(false);
  });

  it('is false for 720p at 2,000 kbit/s: the rung is not slow', () => {
    expect(model({ rung: '720p', kbps: 2000 }).measuredSlow).toBe(false);
  });
});
