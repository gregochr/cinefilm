import { useSyncExternalStore } from 'react';
import { QUERIES } from '../state/tiers.js';

/** The tiers that are asked about, narrowest first; a window that is none of them is Desktop. */
const BELOW_DESKTOP = ['compact', 'medium', 'wide'];

function list(name) {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(QUERIES[name])
    : null;
}

function subscribe(onChange) {
  // A list with no listeners (an old Safari) is read once and not watched, as in usePhoneLayout.
  const lists = BELOW_DESKTOP.map(list);
  lists.forEach((each) => each?.addEventListener?.('change', onChange));
  return () => lists.forEach((each) => each?.removeEventListener?.('change', onChange));
}

const read = () => BELOW_DESKTOP.find((name) => list(name)?.matches) ?? 'desktop';

/** The window's tier, following it as it changes. Desktop where `matchMedia` is missing. */
export function useTier() {
  // One line on purpose: Prettier would split out the SSR snapshot as an uncovered line.
  // prettier-ignore
  return useSyncExternalStore(subscribe, read, () => 'desktop');
}
