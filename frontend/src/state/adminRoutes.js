import { trimTrailingSlashes } from './paths.js';

/** The seven Admin sections, in the order the rail and the phone row list them. `end` keeps To do from matching all. */
// Stryker disable ArrayDeclaration, ObjectLiteral, BooleanLiteral: module-level, built when the test file imports it, before Stryker's runtime activation (ignoreStatic, stryker.config.mjs)
export const ADMIN_SECTIONS = [
  { key: 'todo', to: '/admin', label: 'To do', end: true },
  { key: 'subtitles', to: '/admin/subtitles', label: 'Subtitles', end: false },
  { key: 'library', to: '/admin/library', label: 'Library', end: false },
  { key: 'christmas', to: '/admin/christmas', label: 'Christmas films', end: false },
  { key: 'playback', to: '/admin/playback', label: 'Playback', end: false },
  { key: 'people', to: '/admin/people', label: 'People', end: false },
  { key: 'settings', to: '/admin/settings', label: 'Settings', end: false },
];
// Stryker restore ArrayDeclaration, ObjectLiteral, BooleanLiteral

/**
 * The plain lists the Library scan tiles link to: the files the scan could not make playable. `tile` is the
 * `countTiles` key, `kind` the attention kind the list shows (`GET /api/admin/attention`), `path` the address.
 */
// Stryker disable ArrayDeclaration, ObjectLiteral: module-level, built when the test file imports it, before Stryker's runtime activation (ignoreStatic, stryker.config.mjs)
export const FILE_LISTS = [
  {
    tile: 'protectedFiles',
    kind: 'protected',
    path: '/admin/library/files/protected',
    title: 'Protected files',
  },
  {
    tile: 'needsConversion',
    kind: 'needs-conversion',
    path: '/admin/library/files/needs-conversion',
    title: 'Files that need converting',
  },
  {
    tile: 'unreadable',
    kind: 'unreadable',
    path: '/admin/library/files/unreadable',
    title: 'Files that could not be read',
  },
];
// Stryker restore ArrayDeclaration, ObjectLiteral

/** The End credits list, a sub-list of Library like the file lists. */
export const CREDITS_PATH = '/admin/library/credits';

/** The Train journeys page, a sub-page of Playback like End credits is one of Library. */
export const JOURNEYS_PATH = '/admin/playback/journeys';

/** The old address of the Library scan card, before Admin had sections. */
export const OLD_SCAN_HASH = '#library-scan';

/** Where the old scan address now lives. */
export const SCAN_ROUTE = '/admin/library#scan';

/** A path as the router matches it: no trailing slash and no case. */
export function normalisePath(pathname) {
  const path = pathname.length > 1 ? trimTrailingSlashes(pathname) : pathname;
  return path.toLowerCase();
}

/**
 * True on the Admin pages, the three file lists under Library (`FILE_LISTS`), End credits and Train journeys, where the phone replaces the
 * app header and tab bar with Admin's own "Home" link and section row. An unknown address under /admin is the
 * "Nothing here" page and keeps the app chrome.
 */
export function bareOnPhone(pathname) {
  const path = normalisePath(pathname);
  return (
    ADMIN_SECTIONS.some((section) => section.to === path) ||
    FILE_LISTS.some((list) => list.path === path) ||
    path === CREDITS_PATH ||
    path === JOURNEYS_PATH
  );
}
