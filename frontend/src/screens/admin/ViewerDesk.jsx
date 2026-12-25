import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SESSION_EXPIRED_EVENT } from '../../api/client.js';
import { useViewerWrites } from '../../state/useViewers.js';
import { ViewerDeskContext } from '../../state/viewerDesk.js';
import NewPasswordDialog from './NewPasswordDialog.jsx';

/**
 * Sits above the routes, so that neither Back nor leaving People can lose a password: the People page's writes run
 * through it, and the password one makes is held here and shown over whatever page is up. `expectPassword(button)` is
 * called before the request and gives the function that shows its answer; `button` gets the focus afterwards if it is
 * on the page. The password goes on Done, and when the sign-in ends (sign-out or a 401): an answer to a request of an
 * ended sign-in is dropped. Reloading or closing the tab asks first while there is a password to lose.
 */
export default function ViewerDesk({ children }) {
  const writes = useViewerWrites();
  const { busy, clearFailure } = writes;
  const [secret, setSecret] = useState(null);
  // How many sign-ins have ended.
  const ended = useRef(0);
  const returnTo = useRef(null);

  useEffect(() => {
    const onEnd = () => {
      ended.current += 1;
      returnTo.current = null;
      setSecret(null);
      clearFailure();
    };
    window.addEventListener(SESSION_EXPIRED_EVENT, onEnd);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, onEnd);
  }, [clearFailure]);

  const expectPassword = useCallback((button) => {
    const asked = ended.current;
    return ({ person, password }) => {
      if (ended.current !== asked) return;
      returnTo.current = button;
      setSecret({ name: person.name, password });
    };
  }, []);

  useEffect(() => {
    if (secret || !returnTo.current) return;
    document.getElementById(returnTo.current)?.focus();
    returnTo.current = null;
  }, [secret]);

  const atRisk = secret !== null || busy?.action === 'add' || busy?.action === 'password';
  useEffect(() => {
    if (!atRisk) return undefined;
    const warn = (event) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [atRisk]);

  const desk = useMemo(() => ({ writes, expectPassword }), [writes, expectPassword]);
  return (
    <ViewerDeskContext.Provider value={desk}>
      {children}
      {secret ? (
        <NewPasswordDialog
          name={secret.name}
          password={secret.password}
          onClose={() => setSecret(null)}
        />
      ) : null}
    </ViewerDeskContext.Provider>
  );
}
