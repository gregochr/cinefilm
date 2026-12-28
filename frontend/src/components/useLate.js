import { useEffect, useState } from 'react';

/** True once `active` has held for `delay` ms, so that a short stall never flashes words; false again with it. */
export function useLate(active, delay) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!active) return undefined;
    const timer = setTimeout(() => setLate(true), delay);
    return () => {
      clearTimeout(timer);
      setLate(false);
    };
  }, [active, delay]);
  return active && late;
}
