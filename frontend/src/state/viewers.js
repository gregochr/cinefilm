// The People page's words and pure rules. No JSX: the Apple TV and native clients reuse it. Who may sign in is the
// server's to decide; this only words what it sent.
import { ApiError, serverText } from '../api/client.js';
import { formatRuntime } from '../player/time.js';

export const peopleCopy = {
  title: 'People',
  lead: 'A viewer is someone else who can sign in and watch. They have their own progress and choices, and never see Admin.',
  addTitle: 'Add a viewer',
  name: 'Name',
  until: 'Access ends (optional)',
  untilHint: 'A date is read as the end of that day, in your local time.',
  halfDate: 'Finish the date, or clear it.',
  pastDate: 'Choose today or a later date.',
  add: 'Add viewer',
  adding: 'Adding…',
  listTitle: 'Viewers',
  listName: 'the viewers',
  loadError: 'Couldn’t load the viewers.',
  empty: 'No viewers yet.',
  disable: 'Sign out and disable',
  disabling: 'Disabling…',
  enable: 'Enable',
  enabling: 'Enabling…',
  disabledNote:
    'Signed out and refused until you enable them. A film already playing in its original file can run to its end.',
  untilOpen: 'Access ends…',
  untilLabel: 'Last day of access',
  untilSave: 'Save date',
  untilClear: 'No end date',
  cancel: 'Cancel',
  saving: 'Saving…',
  gone: 'That viewer has already been removed.',
  removed: (name) => `${name} removed`,
  passwordOpen: 'New password…',
  passwordWords: (name) => ({
    group: `New password for ${name}`,
    sentence: `This signs ${name} out and their old password stops working. A film already playing in its original file can run to its end.`,
    confirm: 'Make a new password',
    busy: 'Making…',
    keep: 'Keep the old one',
  }),
  removeOpen: 'Remove…',
  removeWords: (name) => ({
    group: `Remove ${name}`,
    sentence: `Remove ${name}? Their progress, choices and history are deleted and can’t be brought back. A film already playing in its original file can run to its end.`,
    confirm: `Remove ${name}`,
    busy: 'Removing…',
    keep: 'Keep them',
  }),
};

export const passwordCopy = {
  title: (name) => `Password for ${name}`,
  once: 'This is the only time you can read it: it can’t be shown again. Send it to them before you close this.',
  typing: 'Dashes, spaces and capitals don’t matter when they sign in.',
  label: 'Password',
  copy: 'Copy',
  copied: 'Copied.',
  copyFailed: 'Couldn’t copy. Select the password and copy it yourself.',
  stay: 'Press Done to close. The password can’t be shown again.',
  done: 'Done',
};

const LOST = {
  add: (name) =>
    `The answer didn’t arrive, so ${name} may or may not have been added. If they are in the list, use “New password” to get one you can read.`,
  password: (name) =>
    `The answer didn’t arrive, so ${name}’s password may have changed. Make a new password again to get one you can read.`,
  remove: (name) => `The answer didn’t arrive, so ${name} may or may not have been removed.`,
  clear: () => 'The answer didn’t arrive, so the tries may or may not have been cleared.',
  other: () =>
    'The answer didn’t arrive. This page has been read again to show where things stand.',
};

/**
 * What a failed write means: `{ kind, message }`. `kind` is `signed-out` (the sign-in card takes over), `gone` (the
 * viewer was removed elsewhere), `lost` (no answer, or a server error: the change may have been made) or `refused`
 * (the server's own words, except for a date in the past, which it names by its field). `field` is `until` for that.
 */
export function writeFailure(error, action, name) {
  const status = error instanceof ApiError ? error.status : 0;
  if (status === 401) return { kind: 'signed-out', message: null };
  // Clearing the tries names no viewer who could have gone.
  if (status === 404 && action !== 'clear') return { kind: 'gone', message: peopleCopy.gone };
  if (status === 0 || status >= 500) {
    return { kind: 'lost', message: (LOST[action] ?? LOST.other)(name) };
  }
  const said = serverText(error);
  if (said?.startsWith('accessUntil')) {
    return { kind: 'refused', field: 'until', message: peopleCopy.pastDate };
  }
  return { kind: 'refused', message: said ?? 'That didn’t work. Try again.' };
}

/** `YYYY-MM-DD` (a date input's value) as the last moment of that day here, as an ISO instant; null for no date. */
export function endOfDay(value) {
  if (!value) return null;
  const [year, month, day] = value.split('-').map(Number);
  const end = new Date(year, month - 1, day, 23, 59, 59, 999);
  return end.toISOString();
}

/** An instant as the local date a date input shows, or '' for none. */
export function dateValue(instant) {
  if (!instant) return '';
  const d = new Date(instant);
  const two = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

/** "3 January 2027", in local time. */
export function dayText(instant) {
  return new Date(instant).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

/** The line under a viewer's name, as parts. `now` is epoch ms. */
export function viewerLine(person, now) {
  const { disabled, accessUntil, signedIn, createdAt } = person;
  const ended = accessUntil !== null && new Date(accessUntil).getTime() <= now;
  let state = signedIn ? 'Signed in' : 'Not signed in';
  if (ended) state = `Access ended ${dayText(accessUntil)}`;
  if (disabled) state = 'Disabled';
  const parts = [state];
  if (accessUntil && !ended) parts.push(`Access ends ${dayText(accessUntil)}`);
  parts.push(`Added ${dayText(createdAt)}`);
  return parts;
}

export const signInCopy = {
  open: 'Sign-ins',
  close: 'Hide sign-ins',
  otherTitle: 'Other refused tries',
  otherLead:
    'What matches no viewer: unknown names, your own name with a wrong password, or tried from outside, and every time a source was made to wait.',
  kept: 'Up to 90 days, newest first. After very many tries, the oldest go sooner.',
  listName: 'the sign-ins',
  loadError: 'Couldn’t load the sign-ins.',
  empty: 'Nothing recorded.',
  more: 'Show more',
  loading: 'Loading…',
  refresh: 'Show the newest',
  newer: 'Newer entries have arrived since this list was read.',
  restarted: 'The log changed while you were reading, so it starts again from the newest.',
  noAddress: 'Address not recorded',
  outcomes: { SIGNED_IN: 'Signed in', REFUSED: 'Refused', LOCKED_OUT: 'Made to wait' },
  todoTitle: 'Refused sign-in tries',
  todoLine: (n) => `${n} refused tries at your viewers’ names in the last 24 hours.`,
  todoLink: 'See sign-ins',
};

export const clearTriesCopy = {
  open: 'Clear…',
  name: 'Clear… other refused tries',
  done: 'Refused tries cleared',
  words: {
    group: 'Clear the other refused tries',
    sentence:
      'Clear all of these refused tries, older ones not shown included? They can’t be brought back.',
    confirm: 'Clear',
    busy: 'Clearing…',
    keep: 'Cancel',
  },
};

export const activityCopy = {
  open: 'Activity',
  close: 'Hide activity',
  listName: 'the activity',
  loadError: 'Couldn’t load the activity.',
  empty: 'Nothing watched yet.',
  watched: 'Watched',
  marked: 'Marked as watched',
  started: 'Started',
  most: (shown, total) => `The ${shown} most recent of ${total}.`,
};

/**
 * How far a viewer is in an edition. A position says part way even when it is watched: they are watching it again.
 * Played with no position and not watched is one they marked as not watched afterwards, or only just began.
 */
export function howFar({ positionMs, runtimeMs, watched, played }) {
  if (positionMs > 0) {
    const at = formatRuntime(positionMs);
    return runtimeMs === null ? `${at} in` : `${at} of ${formatRuntime(runtimeMs)}`;
  }
  if (!played) return activityCopy.marked;
  return watched ? activityCopy.watched : activityCopy.started;
}

/** "25 Dec 2026, 14:03:09", in local time. */
export function momentText(instant) {
  return new Date(instant).toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}
