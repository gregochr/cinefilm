// Display helpers for the Fix match panel. No JSX: the Apple TV and native clients reuse them.
import { ApiError } from '../api/client.js';
import { lockText } from './lockText.js';
import { formatRuntime } from '../player/time.js';
import { titleWithYear } from './scanFormat.js';

/** A four-digit year, or null when the box is empty or not a year. */
export function parseYear(text) {
  const trimmed = String(text ?? '').trim();
  return /^\d{4}$/.test(trimmed) ? Number(trimmed) : null;
}

/** What the panel says when a search or an apply fails. */
export function matchProblem(failure) {
  const status = failure instanceof ApiError ? failure.status : 0;
  if (status === 503) return 'TMDB isn’t available right now. Try again in a moment.';
  if (status === 409) return lockText(failure, 'A scan is running. Try again when it finishes.');
  if (status === 400) return 'Type a title to search for.';
  if (status === 404) return 'That film is no longer there. Close this and look again.';
  return 'Something went wrong. Try again.';
}

/** "Dune (1984)". */
export function resultTitle(result) {
  return titleWithYear(result.title, result.year);
}

/** The parts: director, then cast ("Edward Woodward, Christopher Lee"); none when TMDB gave neither. */
export function resultPeople(result) {
  const cast = (result.cast ?? []).join(', ');
  return [result.director, cast].filter(Boolean);
}

/** "1h 33m", or an empty string when TMDB has no runtime. */
export function resultRuntime(result) {
  return result.runtimeMinutes ? formatRuntime(result.runtimeMinutes * 60000) : '';
}

/**
 * The file names as parts, "File: " before the first and, when the server knows it, the file's length in brackets after
 * the last: "File: Enchanted.m4v (1h 47m)".
 */
export function fileLine(files, fileRuntimeMs) {
  const length = fileRuntimeMs ? ` (${formatRuntime(fileRuntimeMs)})` : '';
  return files.map(
    (name, at) => `${at === 0 ? 'File: ' : ''}${name}${at === files.length - 1 ? length : ''}`,
  );
}

/** The note under the suggested result, or an empty string for any other result. */
export function suggestionNote(because) {
  if (because === 'runtime') return 'Same length as your file';
  if (because === 'guess') return 'CineFilm’s best guess';
  return '';
}

/** Why the current match cannot be picked. */
export const CURRENT_NOTE = 'Matched to this now';

/** What the footer says once the picked film is one the library already has. */
export const JOIN_NOTE =
  'You already have this film. The two become one film with separate editions, and watch progress is kept.';

/** The notes under a result, each its own part: that it is the current match, suggested, or already held. */
export function resultNotes(result, { currentTmdbId, suggestedTmdbId, suggestedBecause }) {
  return [
    result.tmdbId === currentTmdbId ? CURRENT_NOTE : '',
    result.tmdbId === suggestedTmdbId ? suggestionNote(suggestedBecause) : '',
    result.inLibrary ? 'Already in your library' : '',
  ].filter(Boolean);
}

/** True when the picked result is a film another in the library holds, so applying joins the two. */
export function joins(results, picked) {
  return results.some((result) => result.tmdbId === picked && result.inLibrary);
}

/** The words on the primary button. */
export function applyLabel(applying, joining) {
  if (applying) return 'Applying…';
  return joining ? 'Join the films' : 'Use this match';
}
