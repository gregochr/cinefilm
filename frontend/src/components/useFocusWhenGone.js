import { useEffect, useRef } from 'react';

/**
 * For buttons that leave: "Subtitles are wrong" once the download is gone, the timing buttons once no file shows. If
 * they took focus with them (focus fell to the page), `land` places it; focus that is anywhere else stays.
 */
export function useFocusWhenGone(available, land) {
  const had = useRef(Boolean(available));
  useEffect(() => {
    const has = Boolean(available);
    const lost = !document.activeElement || document.activeElement === document.body;
    if (had.current && !has && lost) land();
    had.current = has;
  }, [available, land]);
}
