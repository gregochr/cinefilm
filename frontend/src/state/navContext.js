// The React context of the navigation history (`navHistory.js`), which `components/NavHistoryProvider` feeds. No JSX.
import { createContext, useContext } from 'react';

/** `{ history, name(key, label) }`; null outside the app's provider, where there is no history. */
export const NavHistoryContext = createContext(null);

export const useNavHistory = () => useContext(NavHistoryContext);
