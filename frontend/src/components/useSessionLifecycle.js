import { useEffect } from 'react';

/**
 * The window event the session cares about, kept here so `state/` stays free of the DOM: the link coming back asks
 * at once who is signed in, if that is still unknown.
 */
export function useSessionLifecycle({ askAgain }) {
  useEffect(() => {
    window.addEventListener('online', askAgain);
    return () => window.removeEventListener('online', askAgain);
  }, [askAgain]);
}
