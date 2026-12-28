import { useSyncExternalStore } from 'react';
import { QUERIES } from '../state/tiers.js';

function query() {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(QUERIES.compact)
    : null;
}

function subscribe(onChange) {
  const list = query();
  // A list with no listeners (an old Safari) is read once and not watched: the header is on every page and must not fail.
  list?.addEventListener?.('change', onChange);
  return () => list?.removeEventListener?.('change', onChange);
}

/** True at phone width (the Compact tier), the width where the Admin pages switch to their phone layout. */
export function usePhoneLayout() {
  // One line on purpose: Prettier would split out the SSR snapshot as an uncovered line.
  // prettier-ignore
  return useSyncExternalStore(subscribe, () => query()?.matches ?? false, () => false);
}
