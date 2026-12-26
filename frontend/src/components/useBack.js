import { useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { backTarget } from '../state/backTarget.js';
import { useIsOwner } from '../state/identity.js';
import { useNavHistory } from '../state/navContext.js';

/** The header's back button for the screen on view: `{ label, goBack }`, or null when it has none. */
export function useBack() {
  const history = useNavHistory()?.history;
  const navigate = useNavigate();
  const { key } = useLocation();
  const owner = useIsOwner();
  // Going back is not immediate: a second press before the screen changes would go back again.
  const pressed = useRef(false);
  useLayoutEffect(() => {
    pressed.current = false;
  }, [key]);
  const target = history ? backTarget(history) : null;
  if (!target || (target.ownerOnly && !owner)) return null;
  const goBack = () => {
    if (pressed.current) return;
    pressed.current = true;
    if (target.steps) navigate(-target.steps);
    else navigate(target.to, { replace: true });
  };
  return { label: target.label, goBack };
}
