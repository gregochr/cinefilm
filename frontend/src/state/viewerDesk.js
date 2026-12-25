// The People page's writes and the password they make, held above the routes (`ViewerDesk`). No JSX.
import { createContext, useContext } from 'react';

export const ViewerDeskContext = createContext(null);

export function useViewerDesk() {
  const desk = useContext(ViewerDeskContext);
  if (!desk) throw new Error('useViewerDesk must be used inside ViewerDesk');
  return desk;
}
