import { useLayoutEffect } from 'react';
import { usePosture } from './usePosture.js';

/**
 * Writes the fold to `<html data-segments="book|laptop">`, which all folded CSS hangs on; no attribute when flat.
 * Mount it once, ahead of everything that reads the posture: it then listens first and its layout effect runs first,
 * so the attribute is there when their own layout effects measure the page.
 */
export default function PostureAttribute() {
  const posture = usePosture();
  useLayoutEffect(() => {
    if (posture === 'flat') return undefined;
    document.documentElement.dataset.segments = posture;
    return () => delete document.documentElement.dataset.segments;
  }, [posture]);
  return null;
}
