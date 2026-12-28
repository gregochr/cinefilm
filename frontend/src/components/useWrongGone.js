import { useEffect, useRef } from 'react';

/**
 * "Subtitles are wrong" leaves once the download is gone. If it took focus with it (focus fell to the page), `land`
 * places it; when the viewer's focus is anywhere else it stays where it is.
 */
export function useWrongGone(available, land) {
  const had = useRef(Boolean(available));
  useEffect(() => {
    const has = Boolean(available);
    const lost = !document.activeElement || document.activeElement === document.body;
    if (had.current && !has && lost) land();
    had.current = has;
  }, [available, land]);
}
