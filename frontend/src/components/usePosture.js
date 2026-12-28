import { useSyncExternalStore } from 'react';
import { BOOK_QUERY, LAPTOP_QUERY, postureOf } from '../state/posture.js';

function media(query) {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(query)
    : null;
}

function subscribe(onChange) {
  // Whichever of these a browser has tells of a fold; one it lacks, or that takes no listeners, is skipped.
  const sources = [
    [window, 'resize'],
    [media(BOOK_QUERY), 'change'],
    [media(LAPTOP_QUERY), 'change'],
    [window.navigator.devicePosture, 'change'],
  ];
  sources.forEach(([source, type]) => source?.addEventListener?.(type, onChange));
  return () => sources.forEach(([source, type]) => source?.removeEventListener?.(type, onChange));
}

const read = () =>
  postureOf({
    segments: window.viewport?.segments,
    bookQuery: Boolean(media(BOOK_QUERY)?.matches),
    laptopQuery: Boolean(media(LAPTOP_QUERY)?.matches),
    devicePosture: window.navigator.devicePosture?.type,
  });

/** 'book', 'laptop' or 'flat', following the screen. A change that leaves it the same renders nothing. */
export function usePosture() {
  // One line on purpose: Prettier would split out the SSR snapshot as an uncovered line.
  // prettier-ignore
  return useSyncExternalStore(subscribe, read, () => 'flat');
}
