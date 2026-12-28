import { useCallback, useLayoutEffect, useRef, useState } from 'react';

const CHOICES = 'Audio and subtitles';

/** The control of that name among `controls`. */
const named = (controls, label) =>
  [...controls.querySelectorAll('[aria-label]')].find(
    (element) => element.getAttribute('aria-label') === label,
  );

/**
 * Focus across the change between the player's bars and the desk of a screen folded like a laptop. `controlsRef` is
 * whichever of the two is on screen, and `menu` the request that opened the panel, or null. The desk has no panel:
 * folding closes it, and asking for a column only moves focus to its row.
 *
 * Returns `panel` (the menu to show and to reckon with), `focusRow` for PlayerDesk, `openColumn(column)` and
 * `remember`, the player's own onFocus.
 */
export function useDeskFocus({ laptop, controlsRef, menu, setMenu }) {
  const [focusRow, setFocusRow] = useState(null);
  const held = useRef(null);
  const was = useRef(laptop);

  useLayoutEffect(() => {
    if (was.current === laptop) return;
    was.current = laptop;
    // A request kept past unfolding would be replayed by the next desk.
    if (!laptop) setFocusRow(null);
    const node = held.current;
    if (laptop && menu) {
      // The column the focus was in, which need not be the one the panel was opened at.
      setFocusRow({ column: node?.closest('[data-column]')?.dataset.column ?? menu.column });
      setMenu(null);
      return;
    }
    // Only what left with the old controls is put back: focus anywhere else stays where it is.
    const lost = !document.activeElement || document.activeElement === document.body;
    if (!lost || !node || node.isConnected) return;
    // The bars' one button for the choices is the desk's rows, and back again.
    if (laptop && node.getAttribute('aria-label') === CHOICES) {
      setFocusRow({ column: 'audio' });
      return;
    }
    const controls = controlsRef.current;
    const same = named(controls, node.getAttribute('aria-label'));
    // What has no counterpart: the desk's choices are behind one button in the bars; the bars' mute, volume and
    // fullscreen are not on the desk.
    const fallback = laptop
      ? (named(controls, 'Pause') ?? named(controls, 'Play'))
      : named(controls, CHOICES);
    (same ?? fallback).focus();
  }, [laptop, menu, setMenu, controlsRef]);

  const openColumn = useCallback(
    (column) => (laptop ? setFocusRow({ column }) : setMenu({ column })),
    [laptop, setMenu],
  );
  const remember = useCallback((event) => {
    held.current = event.target;
  }, []);
  return { panel: laptop ? null : menu, focusRow, openColumn, remember };
}
