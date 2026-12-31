import { describe, expect, it } from 'vitest';
import { ApiError } from '../api/client.js';
import {
  applyLabel,
  fileLine,
  joins,
  matchProblem,
  parseYear,
  resultNotes,
  resultPeople,
  resultRuntime,
  resultTitle,
  suggestionNote,
} from './fixMatch.js';
import { changeLabel } from './scanFormat.js';

describe('fixMatch helpers', () => {
  it('reads only a four-digit year', () => {
    expect(parseYear('1973')).toBe(1973);
    expect(parseYear(' 2006 ')).toBe(2006);
    expect(parseYear('')).toBeNull();
    expect(parseYear('73')).toBeNull();
    expect(parseYear('abcd')).toBeNull();
    expect(parseYear(undefined)).toBeNull();
  });

  it('words each failure for the panel', () => {
    expect(matchProblem(new ApiError(503))).toMatch(/TMDB isn.t available/);
    expect(matchProblem(new ApiError(409))).toBe('A scan is running. Try again when it finishes.');
    expect(
      matchProblem(
        new ApiError(409, undefined, { error: 'The library is busy; try again in a moment' }),
      ),
    ).toBe('The library is busy; try again in a moment.');
    expect(matchProblem(new ApiError(409, undefined, { error: 'A scan is running' }))).toBe(
      'A scan is running. Try again when it finishes.',
    );
    expect(matchProblem(new ApiError(400))).toBe('Type a title to search for.');
    expect(matchProblem(new ApiError(404))).toMatch(/no longer there/);
    expect(matchProblem(new ApiError(500))).toBe('Something went wrong. Try again.');
    expect(matchProblem(new Error('network'))).toBe('Something went wrong. Try again.');
  });

  it('describes a result', () => {
    const result = {
      title: 'The Wicker Man',
      year: 1973,
      runtimeMinutes: 88,
      director: 'Robin Hardy',
      cast: ['Edward Woodward', 'Christopher Lee'],
    };
    expect(resultTitle(result)).toBe('The Wicker Man (1973)');
    expect(resultPeople(result)).toEqual(['Robin Hardy', 'Edward Woodward, Christopher Lee']);
    expect(resultRuntime(result)).toBe('1h 28m');
    expect(resultPeople({ director: null, cast: ['A'] })).toEqual(['A']);
    expect(resultPeople({ director: 'B' })).toEqual(['B']);
    expect(resultPeople({ director: null })).toEqual([]);
    expect(resultRuntime({ runtimeMinutes: null })).toBe('');
    expect(resultTitle({ title: 'X', year: null })).toBe('X');
  });

  it('labels grouping changes', () => {
    expect(changeLabel('split')).toBe('Split');
    expect(changeLabel('join')).toBe('Joined');
    expect(changeLabel('flag')).toBe('Check');
    expect(changeLabel('other')).toBe('other');
  });

  it('puts the file length after the names, and leaves it out when unknown', () => {
    expect(fileLine(['Enchanted.m4v'], 6420000)).toEqual(['File: Enchanted.m4v (1h 47m)']);
    expect(fileLine(['A.m4v', 'B.m4v'], 3300000)).toEqual(['File: A.m4v', 'B.m4v (55m)']);
    expect(fileLine(['Enchanted.m4v'], null)).toEqual(['File: Enchanted.m4v']);
    expect(fileLine(['Enchanted.m4v'], 0)).toEqual(['File: Enchanted.m4v']);
  });

  it('words the suggestion note for each reason and gives none otherwise', () => {
    expect(suggestionNote('runtime')).toBe('Same length as your file');
    expect(suggestionNote('guess')).toBe('CineFilm’s best guess');
    expect(suggestionNote(null)).toBe('');
    expect(suggestionNote(undefined)).toBe('');
  });
});

describe('fixMatch notes and join', () => {
  const search = { currentTmdbId: 1, suggestedTmdbId: 2, suggestedBecause: 'guess' };

  it('notes the current match, the suggestion and a film already held, each on its own', () => {
    expect(resultNotes({ tmdbId: 1, inLibrary: false }, search)).toEqual(['Matched to this now']);
    expect(resultNotes({ tmdbId: 2, inLibrary: true }, search)).toEqual([
      'CineFilm’s best guess',
      'Already in your library',
    ]);
    expect(resultNotes({ tmdbId: 3, inLibrary: false }, search)).toEqual([]);
    expect(resultNotes({ tmdbId: 3 }, { currentTmdbId: null, suggestedTmdbId: null })).toEqual([]);
  });

  it('joins only when the picked result is held by another film', () => {
    const results = [
      { tmdbId: 1, inLibrary: false },
      { tmdbId: 2, inLibrary: true },
    ];
    expect(joins(results, 2)).toBe(true);
    expect(joins(results, 1)).toBe(false);
    expect(joins(results, null)).toBe(false);
  });

  it('words the primary button, applying first', () => {
    expect(applyLabel(false, false)).toBe('Use this match');
    expect(applyLabel(false, true)).toBe('Join the films');
    expect(applyLabel(true, true)).toBe('Applying…');
  });
});
