// The app's own list of the browser history entries it has seen, so that the back button can say where it goes.
// Pure: no DOM and no router. An entry is `{ key, pathname, search, label }`, `key` the router's location key and
// `label` the page's own name once it has loaded (a person, a collection). `index` is the entry on screen. It lives in
// memory only: after a reload it holds just the entry the viewer is on.
import { normalisePath } from './adminRoutes.js';

export const EMPTY_HISTORY = { entries: [], index: -1 };

const entryOf = ({ key, pathname, search }) => ({ key, pathname, search, label: undefined });

/** A history that knows only the entry given: a load, an entry never seen, or another person signing in. */
export const startHistory = (location) => ({ entries: [entryOf(location)], index: 0 });

/** The entry on screen, or undefined before any. */
export const currentEntry = (history) => history.entries[history.index];

/**
 * The history after one router move (`type` PUSH, REPLACE or POP, as `useNavigationType`). The same move twice (React's
 * strict mode, or a re-render) changes nothing and returns the history given.
 */
export function recordMove(history, { type, key, pathname, search }) {
  const move = { key, pathname, search };
  const current = currentEntry(history);
  if (current?.key === key && current.pathname === pathname && current.search === search) {
    return history;
  }
  if (!current) return startHistory(move);
  if (type === 'PUSH') {
    const entries = [...history.entries.slice(0, history.index + 1), entryOf(move)];
    return { entries, index: entries.length - 1 };
  }
  if (type === 'REPLACE') {
    const entries = [...history.entries];
    const label = current.pathname === pathname ? current.label : undefined;
    entries[history.index] = { ...move, label };
    return { entries, index: history.index };
  }
  const at = history.entries.findIndex((e) => e.key === key && e.pathname === pathname);
  return at < 0 ? startHistory(move) : { entries: history.entries, index: at };
}

/** The history with `label` on the entry `key`. */
export function nameEntry(history, key, label) {
  const at = history.entries.findIndex((e) => e.key === key);
  if (at < 0 || history.entries[at].label === label) return history;
  const entries = [...history.entries];
  entries[at] = { ...entries[at], label };
  return { entries, index: history.index };
}

export const isPlayerPath = (pathname) => /^\/films\/[^/]+\/play$/.test(normalisePath(pathname));

/** True for the Library with a search (`/library?q=`), which is the Search results screen, not the Library. */
export const isSearchResults = ({ pathname, search }) =>
  normalisePath(pathname) === '/library' && Boolean(new URLSearchParams(search).get('q')?.trim());

/** What makes two entries one screen: the path, and whether the Library is showing a search. */
const screenOf = (entry) => `${normalisePath(entry.pathname)}${isSearchResults(entry) ? '?q' : ''}`;

/**
 * The nearest earlier entry that is neither the player nor the screen already shown, with `steps`, how many entries
 * back it is (what the back button goes back by, so its label and its destination agree). Null when there is none.
 */
export function previousEntry(history) {
  const current = currentEntry(history);
  if (!current) return null;
  const here = screenOf(current);
  for (let at = history.index - 1; at >= 0; at -= 1) {
    const entry = history.entries[at];
    if (!isPlayerPath(entry.pathname) && screenOf(entry) !== here) {
      return { entry, steps: history.index - at };
    }
  }
  return null;
}

/**
 * How the player leaves for its film's page: `true` when the entry just before it is that page (go back to it),
 * false when it is not (the player's entry is replaced with it).
 */
export function filmIsBehind(history, filmId) {
  const before = history?.entries[history.index - 1];
  return before !== undefined && normalisePath(before.pathname) === `/films/${filmId}`;
}
