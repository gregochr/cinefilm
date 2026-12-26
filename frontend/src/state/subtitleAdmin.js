// Display and rule helpers for the Admin "Subtitles" panel. No JSX: the Apple TV and native clients reuse them.
import { ApiError } from '../api/client.js';
import { formatClock } from '../player/time.js';
import { lockText } from './lockText.js';
import { formatScanTime } from './scanFormat.js';

/** The server allows a timing offset of this many milliseconds either way. */
export const MAX_OFFSET_MS = 600000;

/** "Play from here" opens the player this long before a cue, so the viewer hears the line arrive. */
export const PLAY_LEAD_MS = 3000;

/** The nudge steps, in the order they were shown; the player's Earlier and Later use the ±0.25 s ones (8b-1). */
export const NUDGES = [
  { key: 'earlier-1', label: '−1 s', delta: -1000, spoken: 'Show lines 1 second earlier' },
  { key: 'earlier-025', label: '−0.25 s', delta: -250, spoken: 'Show lines 0.25 seconds earlier' },
  { key: 'later-025', label: '+0.25 s', delta: 250, spoken: 'Show lines 0.25 seconds later' },
  { key: 'later-1', label: '+1 s', delta: 1000, spoken: 'Show lines 1 second later' },
];

/** The offset after a nudge, kept within what the server allows. */
export function nudgedOffset(current, delta) {
  return Math.max(-MAX_OFFSET_MS, Math.min(MAX_OFFSET_MS, current + delta));
}

/** "+0.25 s", "−1.25 s", "+1 s"; "No timing change" for 0. */
export function formatOffset(ms) {
  if (ms === 0) return 'No timing change';
  const seconds = String(Math.abs(ms) / 1000);
  return `${ms > 0 ? '+' : '−'}${seconds} s`;
}

/** Where "Play from here" starts for a cue: its start minus the lead, never before 0. */
export function playFromHereMs(cue) {
  return Math.max(0, cue.startMs - PLAY_LEAD_MS);
}

/** The player address for a file's film and edition at an edition time. */
export function playerPath(item, atMs) {
  return `/films/${item.filmId}/play?edition=${item.editionId}&at=${atMs}`;
}

/** "00:36:36", the cue's start on the edition's timeline. */
export function cueTime(cue) {
  return formatClock(cue.startMs);
}

/** The file name without its folders. */
export function fileName(path) {
  return path.slice(path.lastIndexOf('/') + 1);
}

const GROUPS = [
  { key: 'unmatched', title: 'Unmatched' },
  { key: 'conflicts', title: 'Conflicts' },
  { key: 'missing', title: 'Missing' },
  { key: 'matched', title: 'Matched' },
];

/** Which group a file is listed under: Missing first (the file is not there), then its state. */
export function groupKey(item) {
  if (item.presence === 'MISSING') return 'missing';
  if (item.state === 'unmatched') return 'unmatched';
  if (item.state === 'conflict') return 'conflicts';
  return 'matched';
}

/** The files grouped as Unmatched, Conflicts, Missing, Matched; a group with no file is left out. */
export function sidecarGroups(items) {
  return GROUPS.map((group) => ({
    ...group,
    items: items.filter((item) => groupKey(item) === group.key),
  })).filter((group) => group.items.length > 0);
}

/**
 * The first `limit` files across the groups, in the order they are drawn (Unmatched, Conflicts, Missing, Matched): a
 * group is cut where the limit falls and a group left with no file is dropped, so a file that belongs under Unmatched
 * is on the first page whatever its place in the server's list.
 */
export function takeFiles(groups, limit) {
  let left = limit;
  const taken = [];
  for (const group of groups) {
    if (left <= 0) break;
    const items = group.items.slice(0, left);
    left -= items.length;
    taken.push({ ...group, items });
  }
  return taken;
}

/** Where a file belongs, as parts: the film, the edition and "whole film" or "part 2"; or that it is unattached. */
export function placement(item) {
  if (item.filmId == null) return ['Not attached to a film'];
  return [item.filmTitle, item.editionName, partWhere(item)].filter(Boolean);
}

/** "whole film", "part 2", or null for a single-file edition: where in its edition a file sits. */
export function partWhere(item) {
  return item.whole ? 'whole film' : item.parts > 1 ? `part ${item.part}` : null;
}

/** The parts "12 cues", "No problems found"; or "1 cue", "3 blocks skipped". */
export function reportLine(item) {
  return [`${item.cueCount} ${item.cueCount === 1 ? 'cue' : 'cues'}`, item.parseReport];
}

/** The warnings shown for a file, in plain words. */
export function warningsFor(item) {
  const warnings = [];
  if (item.presence === 'MISSING') warnings.push('The last scan did not find this file.');
  if (item.state === 'conflict') {
    warnings.push(
      // planner, 8b-2: names an action that is still reachable (Admin's Attach to… is gone)
      'Another file competes for the same place, so neither plays. Move one of them with Add my own file… in the film’s Fix… panel.',
    );
  }
  if (item.endsAfterRuntime) warnings.push('Ends after the film: wrong film or cut?');
  return warnings;
}

/** The radio choices for where in an edition a file goes: the whole film, and each part of a split one. */
export function partOptions(edition) {
  const whole = { value: null, label: 'Whole film' };
  if (!(edition.parts > 1)) return [whole];
  const parts = Array.from({ length: edition.parts }, (_, i) => ({
    value: i + 1,
    label: `Part ${i + 1}`,
  }));
  return [whole, ...parts];
}

/** The parts "Extended Edition", and "2 files" for a split edition. */
export function editionLabel(edition) {
  return edition.parts > 1 ? [edition.name, `${edition.parts} files`] : [edition.name];
}

/** What the panel says when an action fails. The server's own message is shown for a rejected request. */
export function subtitleProblem(failure) {
  const status = failure instanceof ApiError ? failure.status : 0;
  if (status === 400)
    return failure.body?.error ?? 'That was not accepted. Check it and try again.';
  if (status === 404) return 'That is no longer there. Reload the list and look again.';
  if (status === 409) return lockText(failure, 'A scan is running. Try again when it finishes.');
  return 'Something went wrong. Try again.';
}

/** Whether this is a full English subtitle file (the server says so in `kind`); anything else is forced-only. */
export function isFull(item) {
  return item.kind === 'FULL';
}

/** Whether playback serves this file (the server says): only those are compared with OpenSubtitles. */
export function isServed(item) {
  return item.served === true;
}

/**
 * What a file's check says, in words: `{ kind, label, lines, reference }`, or null for a file that is not served
 * (nothing to compare). `kind` is `agrees`, `check` or `unchecked`; `lines` are the server's reasons (a timing hint
 * for AGREES) or the quiet explanation (unchecked); `reference` is the muted line's parts ("Compared with ...", "checked ..."), or null.
 */
export function checkSummary(item) {
  // A full file is only found and served for now, never compared with OpenSubtitles' forced files.
  if (isFull(item)) return null;
  const check = item.check;
  if (!check) {
    if (!isServed(item)) return null;
    return {
      kind: 'unchecked',
      label: 'Unchecked',
      lines: ['No OpenSubtitles file to compare with yet'],
      reference: null,
    };
  }
  const reasons = check.reasons ?? [];
  const when = check.checkedAt ? `checked ${formatScanTime(check.checkedAt)}` : null;
  const compared = check.referenceRelease ? `Compared with ${check.referenceRelease}` : null;
  const referenceParts = [compared, when].filter(Boolean);
  const reference = referenceParts.length > 0 ? referenceParts : null;
  if (check.verdict === 'CHECK') {
    return { kind: 'check', label: 'Needs checking', lines: reasons, reference };
  }
  // The server words the reasons, a timing hint included ("OpenSubtitles' file is 1.2 s later"); nothing is derived here.
  return { kind: 'agrees', label: 'Agrees with OpenSubtitles', lines: reasons, reference };
}

/** Whether the file is an OpenSubtitles download (the server says so in `origin`); anything else is the owner's file. */
export function isDownload(item) {
  return item.origin === 'OPENSUBTITLES';
}

/**
 * Where a file came from, as words: `{ kind: 'download', title: 'Downloaded from OpenSubtitles', release }` for a
 * download (`release` is the muted release name, or null), or `{ kind: 'file', title: <path>, release: null }` for the
 * owner's own file.
 */
export function originLine(item) {
  if (isDownload(item)) {
    return {
      kind: 'download',
      title: 'Downloaded from OpenSubtitles',
      release: item.release ?? null,
    };
  }
  return { kind: 'file', title: item.path, release: null };
}

/**
 * What a file is called where a name is needed (a button's spoken name, a list's label): the owner's file by its file
 * name, a download by its release name ("download" when it has none), never its made-up path.
 */
export function displayName(item) {
  return isDownload(item) ? (originLine(item).release ?? 'download') : fileName(item.path);
}

/** The server's own sentence on what playback does with this file, shown exactly as sent (null when it sends none). */
export function servedLine(item) {
  return item.servedReason || null;
}

/** "+1.2 s" or "−0.4 s": the fitted offset with its sign and one decimal. */
export function formatFittedOffset(ms) {
  return `${ms < 0 ? '−' : '+'}${(Math.abs(ms) / 1000).toFixed(1)} s`;
}

/** The label of a fit to a full English file from OpenSubtitles that lines up (it is not proof, so not "aligned"). */
export const REFERENCE_MATCH_LABEL = 'Lines match a full English file from OpenSubtitles';

/** What a fit to an OpenSubtitles file was checked against, and that it was not the film itself. */
export function referenceSourceLine(release) {
  const file = release
    ? `a full English file from OpenSubtitles (${release})`
    : 'a full English file from OpenSubtitles';
  return `Checked against ${file}, not yet against the film`;
}

/**
 * What fitting the file to the film's own English track, or to a full English file from OpenSubtitles when the film
 * has none, says in words: `{ kind, label, lines, note, source? }` or null when there is no result. `kind` is `aligned`
 * (the film's own track only), `reference` (lines match an OpenSubtitles file: shown, not proof), `check` or
 * `unchecked`; `lines` are the server's reasons; `note` is the "Timing set automatically (+1.2 s)" line of an applied
 * fit; `source` is the line saying what an OpenSubtitles fit was checked against. The verdict itself is the server's;
 * nothing is derived.
 */
export function alignmentSummary(item) {
  const fit = item.alignment;
  if (!fit) return null;
  const lines = fit.reasons ?? [];
  // A fit to an OpenSubtitles file is not a check against the film (it never counts as proof): it is shown with what
  // it was checked against, never as "aligned".
  if (fit.source === 'OPENSUBTITLES' && (fit.verdict === 'ALIGNED' || fit.verdict === 'CHECK')) {
    const source = referenceSourceLine(fit.referenceRelease);
    if (fit.verdict === 'ALIGNED') {
      // With a release the server's sentence repeats the label and the release, which the source line already
      // tells; without one it names "file <id>", the only place the owner sees which file matched.
      const reasons = fit.referenceRelease ? [] : lines;
      return {
        kind: 'reference',
        label: REFERENCE_MATCH_LABEL,
        lines: reasons,
        note: null,
        source,
      };
    }
    return { kind: 'check', label: 'Timing needs checking', lines, note: null, source };
  }
  if (fit.source === 'OPENSUBTITLES') {
    return { kind: 'unchecked', label: 'Timing not checked', lines, note: null };
  }
  if (fit.verdict === 'ALIGNED') {
    const note = fit.applied
      ? `Timing set automatically (${formatFittedOffset(fit.fittedOffsetMs)})`
      : null;
    return { kind: 'aligned', label: "Lines up with the film's English track", lines, note };
  }
  if (fit.verdict === 'CHECK') {
    return { kind: 'check', label: 'Timing needs checking', lines, note: null };
  }
  return { kind: 'unchecked', label: 'Timing not checked', lines, note: null };
}

/** "Timing set by you" when the owner's own nudge set the offset, else null. */
export function ownerTimingLine(item) {
  return item.offsetSource === 'OWNER' ? 'Timing set by you' : null;
}

/** What the inline confirmation says before a download is removed. */
export const REMOVE_CONFIRM =
  "Remove this download? CineFilm won't use this file for this edition again.";

/** What the panel says once a download is gone. */
export const REMOVED_NOTICE = "Download removed. CineFilm won't use it for this edition again.";

/**
 * The filter chips on the file list, in order; `matches` says which files a chip lists. Forced and Full split the list
 * by kind; the chips after them count forced files only (a full file is never checked), so "Full" is where the full
 * owner files and full downloads are listed together.
 */
export const FILE_FILTERS = [
  { key: 'all', label: 'All', matches: () => true },
  { key: 'forced', label: 'Forced', matches: (item) => !isFull(item) },
  { key: 'full', label: 'Full', matches: (item) => isFull(item) },
  {
    key: 'check',
    label: 'Needs checking',
    matches: (item) => !isFull(item) && item.check?.verdict === 'CHECK',
  },
  {
    key: 'unchecked',
    label: 'Unchecked',
    matches: (item) => !isFull(item) && !item.check && isServed(item),
  },
  {
    key: 'downloads',
    label: 'Downloads',
    matches: (item) => !isFull(item) && isDownload(item),
  },
];

/** The files a chip lists (all of them for an unknown key), only those of one film when `filmId` is given. */
export function filterSidecars(items, key, filmId = null) {
  const filter = FILE_FILTERS.find((f) => f.key === key) ?? FILE_FILTERS[0];
  return items.filter(
    (item) => filter.matches(item) && (filmId === null || item.filmId === filmId),
  );
}

/** How many files each chip lists, by chip key. */
export function fileFilterCounts(items) {
  return Object.fromEntries(FILE_FILTERS.map((f) => [f.key, items.filter(f.matches).length]));
}
