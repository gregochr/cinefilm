// What a router move does to the scroll position. Pure: no DOM and no storage (`components/useScrollMemory` has both).
// `positions` is a list of `{ key, pathname, y }`, `key` the router's location key, oldest first. An arrival is
// `{ positions, kind, y }`: `top` starts at the top, `keep` leaves the page where it is, `restore` goes to `y`.
import { normalisePath } from './adminRoutes.js';
import { OWNER } from './identity.js';
import { isSearchResults } from './navHistory.js';
import { isSheetOpen } from './searchSheet.js';

export const SCROLL_CAP = 50;
/** The key React Router gives an entry that was opened by address. */
export const ADDRESS_KEY = 'default';

/** The saved position of the entry `key`, only if it was saved on the same path, else null. */
export function recall(positions, key, pathname) {
  const found = positions.find((p) => p.key === key);
  return found && found.pathname === normalisePath(pathname) ? found.y : null;
}

export const forget = (positions, key) => positions.filter((p) => p.key !== key);

/** The list with this position as the newest, the oldest dropped past the cap. */
export function remember(positions, key, pathname, y) {
  const entry = { key, pathname: normalisePath(pathname), y };
  return [...forget(positions, key), entry].slice(-SCROLL_CAP);
}

const isPosition = (p) =>
  typeof p?.key === 'string' && typeof p.pathname === 'string' && Number.isFinite(p.y);

/**
 * `{ holder, positions }` from what was stored, `holder` naming whose they are (null when none is recorded). Anything
 * that is not well formed counts as absent.
 */
export function parseStored(text) {
  try {
    const { holder, positions } = JSON.parse(text);
    return {
      holder: typeof holder === 'string' ? holder : null,
      positions: positions.filter(isPosition).slice(-SCROLL_CAP),
    };
  } catch {
    return { holder: null, positions: [] };
  }
}

/** Who holds the positions: the same name for a person as `networks.js` records. */
export const holderOf = ({ name, role }) => `${role}:${name}`;

/** Whether what `holder` holds is this person's. With no holder recorded it is the owner's, as for the networks. */
export const isTheirs = (holder, person) =>
  holder === null ? person.role === OWNER : holder === holderOf(person);

const query = (search) => new URLSearchParams(search).get('q')?.trim();

/**
 * True for a search made from the header or the phone's sheet: the Library to search results, or one search to
 * another. The Library's own search box replaces the entry with no sheet open, so it is not one.
 */
function isNewSearch(type, from, to) {
  return (
    isSearchResults(to) &&
    query(to.search) !== query(from.search) &&
    (type === 'PUSH' || isSheetOpen(from.search))
  );
}

const arrival = (positions, kind, y = 0) => ({ positions, kind, y });

/**
 * One router move (`type` PUSH, REPLACE or POP) from the entry `from` to `to`, each `{ key, pathname, search }`. The
 * position of `from` is already in `positions`, saved before `to` was drawn.
 */
export function arriveByMove(positions, type, from, to) {
  const samePage = normalisePath(from.pathname) === normalisePath(to.pathname);
  if (type === 'POP') {
    const y = recall(positions, to.key, to.pathname);
    if (y !== null) return arrival(positions, 'restore', y);
    return arrival(positions, samePage ? 'keep' : 'top');
  }
  if (!samePage || isNewSearch(type, from, to)) return arrival(positions, 'top');
  const y = recall(positions, from.key, from.pathname);
  return arrival(y === null ? positions : remember(positions, to.key, to.pathname, y), 'keep');
}

/** The page load. `navigationType` is the browser's: only a reload or Back and Forward restore a position. */
export function arriveByLoad(positions, navigationType, to) {
  if (navigationType !== 'reload' && navigationType !== 'back_forward') {
    return arrival(forget(positions, ADDRESS_KEY), 'top');
  }
  const y = recall(positions, to.key, to.pathname);
  return y === null ? arrival(positions, 'top') : arrival(positions, 'restore', y);
}
