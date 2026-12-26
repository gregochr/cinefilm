import { createContext, useContext, useLayoutEffect } from 'react';

/** Provided by Layout: registers a hero on screen and returns the undo. */
export const HeroHeaderContext = createContext(null);

/**
 * A page whose first thing is full-bleed artwork calls this with true, and the header then lies on the artwork,
 * transparent. A layout effect, so the header is right in the first paint, and leaving the page (its unmount) puts
 * the solid header back in the same paint.
 */
export function useHeroHeader(hasHero) {
  const register = useContext(HeroHeaderContext);
  useLayoutEffect(() => {
    if (!hasHero || !register) return undefined;
    return register();
  }, [hasHero, register]);
}
