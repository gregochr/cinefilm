// What the To do page lists, and how: which attention kinds go in which group, the cap of rows, the footers and the
// small lines under each row. Pure, no JSX: the Apple TV and native clients reuse it. The server decides every rule
// (kind, `confident`, `unresolved`); nothing here re-derives one.
import { ApiError, serverText } from '../api/client.js';
import { lockText } from './lockText.js';
import { todoRow } from './adminCopy.js';
import { titleWithYear } from './scanFormat.js';

/** The most rows a group shows until "Show all {n}". */
export const TODO_ROW_CAP = 5;

/** The groups in the order they are drawn. */
export const TODO_GROUP_KEYS = ['pickFilm', 'severalFiles', 'fullMissing', 'forcedQuestion'];

// Attention kinds that are To do items; every other kind (protected, needs-conversion, unreadable, …) is not.
const KIND_GROUP = {
  'needs-match': 'pickFilm',
  'multiple-files': 'severalFiles',
  'parts-mismatch': 'severalFiles',
};

/** The group an attention kind belongs to, or null when it is not a To do item. */
export function groupOfKind(kind) {
  return KIND_GROUP[kind] ?? null;
}

/** The server's best candidate (`candidates` are ranked best first), or null when there is none. */
export function bestGuess(item) {
  return item.candidates?.[0] ?? null;
}

/**
 * The non-empty groups, in order: `{ key, rows, total }`. `attention` is the attention list's items; `full` and
 * `forced` are the rows of the two need lists (a source that has not loaded is null and adds nothing). Subtitle rows
 * are those the server flagged `unresolved`, in the server's order.
 */
export function buildTodoGroups({ attention, full, forced }) {
  const rows = { pickFilm: [], severalFiles: [] };
  // Stryker disable next-line ArrayDeclaration: a stand-in text for the missing list has no `kind`, so it joins no group, as an empty list adds none
  for (const item of attention ?? []) {
    const key = groupOfKind(item.kind);
    if (key) rows[key].push(item);
  }
  // Stryker disable next-line ArrayDeclaration: a stand-in text for the missing list has no `unresolved`, so the filter drops it, as it does an empty list
  rows.fullMissing = (full ?? []).filter((row) => row.unresolved);
  // Stryker disable next-line ArrayDeclaration: a stand-in text for the missing list has no `unresolved`, so the filter drops it, as it does an empty list
  rows.forcedQuestion = (forced ?? []).filter((row) => row.unresolved);
  return TODO_GROUP_KEYS.filter((key) => rows[key].length > 0).map((key) => ({
    key,
    rows: rows[key],
    total: rows[key].length,
  }));
}

// The groups whose full list "Show all" opens; the other two link to Subtitles instead.
const EXPANDS = new Set(['pickFilm', 'severalFiles']);

/** The rows of a group on screen: all of them when `expanded`, else the first {@link TODO_ROW_CAP}. */
export function visibleRows(group, expanded) {
  return expanded ? group.rows : group.rows.slice(0, TODO_ROW_CAP);
}

/**
 * The footer under a group: `{ shown, total, control }` where `control` is "show-all" (a `pickFilm` or `severalFiles`
 * group with more than the cap), "show-fewer" (the same, expanded), "subtitles" (a `fullMissing` or `forcedQuestion`
 * group, always), or null for no footer.
 */
export function footerFor(group, expanded) {
  const shown = visibleRows(group, expanded).length;
  const { total } = group;
  if (!EXPANDS.has(group.key)) return { shown, total, control: 'subtitles' };
  if (total <= TODO_ROW_CAP) return null;
  return { shown, total, control: expanded ? 'show-fewer' : 'show-all' };
}

/** The best guess of a needs-match row as words: "Heat (1995)", or null when there is no candidate. */
export function guessTitle(item) {
  const guess = bestGuess(item);
  return guess ? titleWithYear(guess.title, guess.year) : null;
}

/** The small line under a needs-match row: "{file} · best guess: Heat (1995)", or "… · best guess: none". */
export function matchLine(item) {
  const guess = guessTitle(item);
  return `${item.files.join(' · ')} · ${guess ? todoRow.bestGuess(guess) : todoRow.noGuess}`;
}

/** The small line under a several-files row: "3 files · {the scanner's suggestion}". */
export function filesLine(item) {
  return `${todoRow.files(item.files.length)} · ${item.detail}`;
}

/**
 * A row's title and its muted year: `{ title, year }`, year a string or null. A needs-match film with no year of its
 * own shows the best guess's year marked with a question mark (AR1: "Heat · 1995?").
 */
export function rowTitle(row) {
  if (row.year) return { title: row.title, year: String(row.year) };
  const guess = row.kind === 'needs-match' ? bestGuess(row) : null;
  return guess?.year
    ? { title: row.title, year: todoRow.guessedYear(guess.year) }
    : { title: row.title, year: null };
}

/**
 * What a failed "Yes, it's …" says on its row: `{ message, gone }`. `gone` (404) means the film has left the library,
 * so the caller reads the lists again; the other statuses keep the row and say what to do.
 */
export function confirmProblem(failure) {
  const status = failure instanceof ApiError ? failure.status : 0;
  const copy = todoRow.confirmProblems;
  if (status === 404) return { message: copy.gone, gone: true };
  if (status === 409) return { message: lockText(failure, copy.scan), gone: false };
  if (status === 503) return { message: copy.tmdb, gone: false };
  return { message: copy.other, gone: false };
}

/**
 * What a failed "Leave unmatched" says on its row. A 404 (the film is gone) and the 409 "not waiting for a match" (the
 * row is stale) ask for a re-read, as for a confirm; any other 409 says what holds the library lock (the bare scan
 * line gets this screen's own words).
 */
export function leaveProblem(failure) {
  const status = failure instanceof ApiError ? failure.status : 0;
  if (status === 404) return { message: todoRow.confirmProblems.gone, gone: true };
  if (status === 409) {
    // Not waiting for a match (already left, or matched meanwhile): the row is stale, so read the lists again.
    if (serverText(failure) === 'This film is not waiting for a match') {
      return { message: todoRow.leaveProblems.stale, gone: true };
    }
    return { message: lockText(failure, todoRow.leaveProblems.scan), gone: false };
  }
  return { message: todoRow.leaveProblems.other, gone: false };
}

/**
 * What a failed "Put back" says on its row. A 404 (the film is gone) and the 409 "not left unmatched" (the row is stale:
 * the film was put back or matched meanwhile) ask for a re-read; any other 409 says what holds the library lock (the
 * bare scan line gets this screen's own words).
 */
export function putBackProblem(failure) {
  const status = failure instanceof ApiError ? failure.status : 0;
  const copy = todoRow.putBackProblems;
  if (status === 404) return { message: todoRow.confirmProblems.gone, gone: true };
  if (status === 409) {
    if (serverText(failure) === 'This film is not left unmatched') {
      return { message: copy.stale, gone: true };
    }
    return { message: lockText(failure, copy.scan), gone: false };
  }
  return { message: copy.other, gone: false };
}
