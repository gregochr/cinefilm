import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { useNavHistory } from '../state/navContext.js';

/**
 * A page whose name arrives with its data (a person, a collection) gives it here, and the history keeps it on this
 * entry, for the back button of the pages opened from it. Until it arrives, that button reads "Back".
 */
export function usePageName(name) {
  const { key } = useLocation();
  const nameEntry = useNavHistory()?.name;
  useEffect(() => {
    if (name) nameEntry?.(key, name);
  }, [key, name, nameEntry]);
}
