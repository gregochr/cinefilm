import { useCallback, useMemo, useState } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';
import { NavHistoryContext } from '../state/navContext.js';
import { EMPTY_HISTORY, nameEntry, recordMove, startHistory } from '../state/navHistory.js';

/**
 * The one place router moves are fed into the navigation history. It records while rendering, so that everything under
 * it (the back button, the player) reads a history that already holds the screen being drawn; recording the same move
 * twice does nothing, which also covers strict mode. `person` goes up when somebody else signs in: the history then
 * keeps only the entry they are on.
 */
export default function NavHistoryProvider({ person, children }) {
  const location = useLocation();
  const type = useNavigationType();
  const move = { type, key: location.key, pathname: location.pathname, search: location.search };
  const [state, setState] = useState(() => ({
    person,
    history: recordMove(EMPTY_HISTORY, move),
  }));
  const history =
    state.person === person ? recordMove(state.history, move) : startHistory(location);
  if (history !== state.history || person !== state.person) setState({ person, history });
  const name = useCallback((key, label) => {
    setState((s) => {
      const named = nameEntry(s.history, key, label);
      return named === s.history ? s : { ...s, history: named };
    });
  }, []);
  const value = useMemo(() => ({ history, name }), [history, name]);
  return <NavHistoryContext.Provider value={value}>{children}</NavHistoryContext.Provider>;
}
