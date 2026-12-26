// What a page may ask about how it was arrived at; `components/ScrollMemory` answers. No JSX.
import { createContext, useContext } from 'react';

const never = () => false;

export const ScrollContext = createContext(never);

/**
 * A function, to be called from an effect: true when this entry's saved scroll position is being restored (Back,
 * Forward or a reload), so a page must not scroll itself. False outside the app's provider.
 */
export const useRestoredArrival = () => useContext(ScrollContext);
