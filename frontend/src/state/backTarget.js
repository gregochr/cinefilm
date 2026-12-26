// Whether a screen has a back button, what it reads and what pressing it does. Pure: no DOM and no router.
// Films, people, collections, search results, the player and Admin's sub-pages have one. Home, the Library and its
// Collections tab, and the Admin sections in the rail don't.
import {
  ADMIN_SECTIONS,
  CREDITS_PATH,
  FILE_LISTS,
  JOURNEYS_PATH,
  normalisePath,
} from './adminRoutes.js';
import { currentEntry, isPlayerPath, isSearchResults, previousEntry } from './navHistory.js';

/** A name longer than this is not written on the button, which reads "Back". */
export const NAME_LIMIT = 18;

/** The section each Admin sub-page belongs to, by path. */
const SUB_PAGES = new Map([
  ...FILE_LISTS.map((list) => [list.path, '/admin/library']),
  [CREDITS_PATH, '/admin/library'],
  [JOURNEYS_PATH, '/admin/playback'],
]);

const sectionAt = (path) => ADMIN_SECTIONS.find((section) => section.to === path);

const SUFFIXES = /^(jr\.?|sr\.?|ii|iii|iv)$/i;

/** A person's surname, with any small words before it: "Robert De Niro" is "De Niro", "Ana de Armas" "de Armas". */
export function shortName(name) {
  const words = name.trim().split(/\s+/);
  while (words.length > 1 && SUFFIXES.test(words.at(-1))) words.pop();
  let from = words.length - 1;
  while (from > 1 && /^(de|del|della|der|den|da|di|du|la|le|van|von)$/i.test(words[from - 1])) {
    from -= 1;
  }
  return words.slice(from).join(' ');
}

const fitted = (name) => (name && name.length <= NAME_LIMIT ? name : 'Back');

/** What the button reads for the entry it goes back to. */
export function labelFor(entry) {
  const path = normalisePath(entry.pathname);
  if (path === '/') return 'Home';
  if (isSearchResults(entry)) return 'Search';
  if (path === '/library') return 'Library';
  if (path === '/library/collections') return 'Collections';
  const section = sectionAt(path);
  if (section) return section.label;
  if (/^\/people\/[^/]+$/.test(path)) return fitted(entry.label && shortName(entry.label));
  if (/^\/collections\/[^/]+$/.test(path)) return fitted(entry.label);
  return 'Back';
}

/** True for a screen inside a section, apart from the player and Admin's sub-pages. */
const isInner = (entry) =>
  /^\/(films|people|collections)\/[^/]+$/.test(normalisePath(entry.pathname)) ||
  isSearchResults(entry);

/**
 * The back button of the screen on view, or null when it has none (the player draws its own). `{ label, steps }` goes
 * back that many history entries; `{ label, to }` opens `to` in the place of this entry. `ownerOnly` marks Admin's.
 */
export function backTarget(history) {
  const current = currentEntry(history);
  if (!current || isPlayerPath(current.pathname)) return null;
  const section = sectionAt(SUB_PAGES.get(normalisePath(current.pathname)));
  const previous = previousEntry(history);
  if (section) {
    const known = previous && normalisePath(previous.entry.pathname) === section.to;
    return {
      label: section.label,
      ownerOnly: true,
      ...(known ? { steps: previous.steps } : { to: section.to }),
    };
  }
  if (!isInner(current)) return null;
  return previous
    ? { label: labelFor(previous.entry), steps: previous.steps }
    : { label: 'Library', to: '/library' };
}
