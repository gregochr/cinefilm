import { useCallback, useEffect, useState } from 'react';

export const AUTOHIDE_MS = 3000;

/** Controls may hide only while playing with no menu open, the film not ended and nothing pinning them. */
export function canAutoHide({ playing, menuOpen, ended = false, pinned = false }) {
  return Boolean(playing) && !menuOpen && !ended && !pinned;
}

/**
 * Visibility of the player chrome. Any activity (`poke`) shows it and restarts the 3 s idle
 * timer; it never hides while paused, while a menu is open or while `pinned` (the controls of a folded screen).
 */
export function useAutoHide({
  playing,
  menuOpen,
  ended = false,
  pinned = false,
  delay = AUTOHIDE_MS,
}) {
  const [visible, setVisible] = useState(true);
  const [activity, setActivity] = useState(0);
  const poke = useCallback(() => {
    setVisible(true);
    setActivity((n) => n + 1);
  }, []);

  const allowed = canAutoHide({ playing, menuOpen, ended, pinned });
  useEffect(() => {
    if (!allowed) {
      setVisible(true);
      return undefined;
    }
    const id = setTimeout(() => setVisible(false), delay);
    return () => clearTimeout(id);
  }, [allowed, activity, delay]);

  return { visible, poke };
}
