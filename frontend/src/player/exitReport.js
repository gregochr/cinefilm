import { useEffect, useRef, useState } from 'react';
import { editionsApi } from '../api/resources.js';
import { identityEpoch } from '../state/identity.js';

/**
 * Reports progress when the page is hidden or closed, using a keepalive request so it
 * survives the tab closing. DOM listeners live here, keeping src/state DOM-free.
 */
export function usePageExitReport({ editionId, getPositionMs }) {
  const getRef = useRef(getPositionMs);
  const [viewer] = useState(identityEpoch);
  useEffect(() => {
    getRef.current = getPositionMs;
  });

  useEffect(() => {
    const send = () => {
      if (viewer !== identityEpoch()) return; // somebody else is signed in now
      const positionMs = Math.round(getRef.current());
      if (!editionId || !Number.isFinite(positionMs) || positionMs <= 0) return;
      editionsApi.reportProgress(editionId, positionMs, { keepalive: true }).catch(() => {});
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') send();
    };
    window.addEventListener('pagehide', send);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', send);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [editionId, viewer]);
}
