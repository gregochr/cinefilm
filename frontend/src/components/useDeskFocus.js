import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

const CHOICES = 'Audio and subtitles';

// Behind a modal (the sign-in card) nothing is to be given focus.
const modal = () => document.querySelector('[aria-modal="true"]') !== null;
const onPage = () => !document.activeElement || document.activeElement === document.body;

/** The control of that name among `controls`. */
const named = (controls, label) =>
  [...controls.querySelectorAll('[aria-label]')].find(
    (element) => element.getAttribute('aria-label') === label,
  );

/**
 * Focus across the change between the player's bars and the desk of a screen folded like a laptop. `controlsRef` is
 * whichever of the two is on screen, `playerRef` the player itself, `menu` the request that opened the panel, or null,
 * and `covered` whether a card lies over the desk. The desk has no panel: folding closes it, and asking for a column
 * only moves focus to its row. Only focus that was lost is placed: a card or the sign-in card keeps its own.
 *
 * Returns `focusRow` for PlayerDesk, `openColumn(column)` and `remember`, the player's own onFocus.
 */
export function useDeskFocus({ laptop, controlsRef, playerRef, menu, setMenu, covered }) {
  const [focusRow, setFocusRow] = useState(null);
  const held = useRef(null);
  const was = useRef(laptop);

  useLayoutEffect(() => {
    if (was.current === laptop) return;
    was.current = laptop;
    // A request kept past unfolding would be replayed by the next desk.
    if (!laptop) setFocusRow(null);
    const node = held.current;
    const closing = laptop && menu;
    if (closing) setMenu(null);
    // Only what left with the old controls, or the panel, is put back: focus anywhere else stays where it is.
    if (!onPage() || modal() || (!closing && (!node || node.isConnected))) return;
    if (laptop && covered) {
      playerRef.current.focus();
      return;
    }
    // The bars' one button for the choices is the desk's rows, and back again.
    if (closing || (laptop && node.getAttribute('aria-label') === CHOICES)) {
      // The column the focus was in, which need not be the one the panel was opened at.
      const column = node?.closest('[data-column]')?.dataset.column ?? menu?.column ?? 'audio';
      setFocusRow({ column });
      return;
    }
    const controls = controlsRef.current;
    const same = named(controls, node.getAttribute('aria-label'));
    // What has no counterpart: the desk's choices are behind one button in the bars; the bars' Mute (the desk has
    // only Unmute, while muted), volume and fullscreen are not on the desk.
    const fallback = laptop
      ? (named(controls, 'Pause') ?? named(controls, 'Play'))
      : named(controls, CHOICES);
    (same ?? fallback).focus();
  }, [laptop, menu, setMenu, covered, controlsRef, playerRef]);

  // A card has come over a row that had focus, and took none itself (its own effect has run by now). Also on a row
  // asked for: one card can give way to the next in one render, which leaves `covered` as it was.
  useEffect(() => {
    const held = onPage() || document.activeElement.closest('[inert]');
    if (covered && held && !modal()) playerRef.current.focus();
  }, [covered, focusRow, playerRef]);

  const openColumn = useCallback(
    (column) => (laptop ? setFocusRow({ column }) : setMenu({ column })),
    [laptop, setMenu],
  );
  const remember = useCallback((event) => {
    held.current = event.target;
  }, []);
  return { focusRow, openColumn, remember };
}
