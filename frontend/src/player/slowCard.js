import { useEffect, useRef, useState } from 'react';

const KEY = 'cinefilm.slowCardShown';

function alreadyShown() {
  try {
    return sessionStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

function remember() {
  try {
    sessionStorage.setItem(KEY, '1');
  } catch {
    // Storage blocked: the card may show again; harmless.
  }
}

/**
 * The slow-connection card shows once per browser session (decision 11). `active` is true while Auto is
 * playing a slow rung on a remote link. Returns whether the card is open, whether it is about to open (`due`: so
 * that nothing else is shown for the same step down, even for one frame) and a function to close it.
 */
export function useSlowCard(active) {
  const [open, setOpen] = useState(false);
  const opened = useRef(false); // storage may be blocked: this player still knows
  useEffect(() => {
    if (!active || alreadyShown()) return;
    opened.current = true;
    remember();
    setOpen(true);
  }, [active]);
  return {
    open,
    due: active && !opened.current && !alreadyShown(),
    close: () => setOpen(false),
  };
}
