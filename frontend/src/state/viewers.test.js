import { describe, expect, it } from 'vitest';
import { ApiError } from '../api/client.js';
import { dateValue, dayText, endOfDay, viewerLine, writeFailure, howFar } from './viewers.js';

process.env.TZ = 'Europe/London';

const NOW = new Date(2026, 11, 25, 12).getTime();
const viewer = (over) => ({
  disabled: false,
  accessUntil: null,
  signedIn: false,
  createdAt: new Date(2026, 11, 1, 12).toISOString(),
  ...over,
});

describe('writeFailure', () => {
  it('leaves a 401 to the sign-in card and names a viewer who has gone', () => {
    expect(writeFailure(new ApiError(401), 'add', 'A')).toEqual({
      kind: 'signed-out',
      message: null,
    });
    expect(writeFailure(new ApiError(404), 'disable', 'A')).toEqual({
      kind: 'gone',
      message: 'That viewer has already been removed.',
    });
  });

  it('shows the server’s own words for a refusal, else its own', () => {
    const taken = new ApiError(409, undefined, { error: 'That name is taken' });
    expect(writeFailure(taken, 'add', 'A').message).toBe('That name is taken');
    expect(writeFailure(new ApiError(400), 'add', 'A')).toEqual({
      kind: 'refused',
      message: 'That didn’t work. Try again.',
    });
  });

  it('words a date in the past for the owner, and names its field', () => {
    const past = new ApiError(400, undefined, { error: 'accessUntil must be in the future' });
    expect(writeFailure(past, 'until', 'A')).toEqual({
      kind: 'refused',
      field: 'until',
      message: 'Choose today or a later date.',
    });
  });

  it.each([new TypeError('offline'), new ApiError(502)])(
    'treats no answer or a server error as possibly done (%s)',
    (error) => {
      expect(writeFailure(error, 'add', 'Robin').kind).toBe('lost');
      expect(writeFailure(error, 'add', 'Robin').message).toContain('Robin may or may not');
      expect(writeFailure(error, 'password', 'Robin').message).toContain(
        'Robin’s password may have',
      );
      expect(writeFailure(error, 'remove', 'Robin').message).toContain('Robin may or may not');
      expect(writeFailure(error, 'disable', 'Robin').message).toContain('where things stand');
    },
  );
});

describe('dates, in London', () => {
  it.each([
    ['2027-07-03', '2027-07-03T22:59:59.999Z'],
    ['2027-01-03', '2027-01-03T23:59:59.999Z'],
  ])('reads %s as the last moment of that day here', (day, instant) => {
    expect(endOfDay(day)).toBe(instant);
    expect(dateValue(instant)).toBe(day);
    expect(endOfDay('')).toBeNull();
  });

  it('shows an instant late on a summer evening (UTC) as the next day', () => {
    expect(dateValue('2027-07-03T23:30:00Z')).toBe('2027-07-04');
    expect(dayText('2027-07-03T23:30:00Z')).toBe('4 July 2027');
    expect(dateValue(null)).toBe('');
  });
});

describe('viewerLine', () => {
  it('says whether they are signed in and when they were added', () => {
    expect(viewerLine(viewer(), NOW)).toEqual(['Not signed in', 'Added 1 December 2026']);
    expect(viewerLine(viewer({ signedIn: true }), NOW)).toEqual([
      'Signed in',
      'Added 1 December 2026',
    ]);
  });

  it('says when access ends, or that it has', () => {
    expect(viewerLine(viewer({ accessUntil: endOfDay('2027-01-03') }), NOW)).toEqual([
      'Not signed in',
      'Access ends 3 January 2027',
      'Added 1 December 2026',
    ]);
    expect(viewerLine(viewer({ accessUntil: new Date(NOW).toISOString() }), NOW)).toEqual([
      'Access ended 25 December 2026',
      'Added 1 December 2026',
    ]);
  });

  it('puts disabled before everything, keeping a future end', () => {
    const line = viewerLine(
      viewer({ disabled: true, signedIn: true, accessUntil: endOfDay('2027-01-03') }),
      NOW,
    );
    expect(line).toEqual(['Disabled', 'Access ends 3 January 2027', 'Added 1 December 2026']);
  });
});

describe('howFar', () => {
  const row = (over) => ({
    positionMs: 0,
    runtimeMs: 6_600_000,
    watched: false,
    played: true,
    ...over,
  });

  it.each([
    [{ positionMs: 2_520_000 }, '42m of 1h 50m'],
    [{ positionMs: 2_520_000, watched: true }, '42m of 1h 50m'],
    [{ positionMs: 1, runtimeMs: null }, '0m in'],
    [{ watched: true }, 'Watched'],
    [{ watched: true, played: false }, 'Marked as watched'],
    [{}, 'Started'],
  ])('words %o', (over, words) => {
    expect(howFar(row(over))).toBe(words);
  });
});

describe('writeFailure when clearing the tries', () => {
  it('never says a viewer has gone, and says a lost answer in its own words', () => {
    expect(writeFailure(new ApiError(404, 'nope'), 'clear', '').kind).toBe('refused');
    expect(writeFailure(new ApiError(502, ''), 'clear', '')).toEqual({
      kind: 'lost',
      message: 'The answer didn’t arrive, so the tries may or may not have been cleared.',
    });
  });
});
