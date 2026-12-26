// The browser half of `state/scrollMemory.js`: scroll events, `sessionStorage`, the navigation type and waiting for a
// page to be tall enough. Entries are those React has drawn, never `window.history.state`: the router moves the
// address first and renders afterwards, and the page on screen until then is still the old one.
import { useLayoutEffect, useRef, useState } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';
import { arriveByLoad, arriveByMove, parsePositions, remember } from '../state/scrollMemory.js';

export const SCROLL_STORE_KEY = 'cinefilm.scroll';
export const RESTORE_LIMIT_MS = 2000;
const RESTORE_POLL_MS = 50;

// Storage may be refused or full: the positions then live only as long as the page.
function readStored() {
  try {
    return parsePositions(window.sessionStorage.getItem(SCROLL_STORE_KEY));
  } catch {
    return [];
  }
}

function writeStored(positions) {
  try {
    window.sessionStorage.setItem(SCROLL_STORE_KEY, JSON.stringify(positions));
  } catch {
    // Kept in memory.
  }
}

/** At once, never smoothly, and not at all when the page is already there. */
function jump(y) {
  if (window.scrollY !== y) window.scrollTo({ top: y, left: 0, behavior: 'instant' });
}

/** A sideways wheel is a row being moved, or the trackpad's swipe back still running: not the viewer scrolling. */
const isSideways = (event) =>
  event.type === 'wheel' && Math.abs(event.deltaX) > Math.abs(event.deltaY);

const VIEWER_EVENTS = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
const LISTENING = { capture: true, passive: true };

function createScroller() {
  let positions = readStored();
  let here = null; // the entry drawn
  let holding = null; // `{ y }` while a restore's window is open: two seconds, or until the viewer acts
  let pending = false; // that position is still out of reach: the page has to grow
  let restored = false;
  let disarm = () => {};

  const keep = (next) => {
    positions = next;
    writeStored(positions);
  };

  // While a restore is waiting, the window's position is not the viewer's: the page is too short to hold it.
  const save = () => {
    if (here && !pending) keep(remember(positions, here.key, here.pathname, window.scrollY));
  };

  const end = () => {
    disarm();
    holding = null;
    pending = false;
  };

  const reach = () => {
    const root = document.documentElement;
    if (!pending || root.scrollHeight - root.clientHeight < holding.y - 1) return;
    pending = false;
    jump(holding.y);
  };

  // Watches the open window. Scroll anchoring is off meanwhile: a page tall enough as a skeleton is filled in after
  // the jump, and the browser would move the viewer to keep what was below the skeleton where it was. The wait is
  // polled on a timer, not on animation frames: a tab that is not being painted gets none.
  const arm = () => {
    disarm();
    const root = document.documentElement;
    const giveUp = (event) => {
      if (!isSideways(event)) end();
    };
    root.style.overflowAnchor = 'none';
    const poll = window.setInterval(reach, RESTORE_POLL_MS);
    const limit = window.setTimeout(end, RESTORE_LIMIT_MS);
    VIEWER_EVENTS.forEach((type) => window.addEventListener(type, giveUp, LISTENING));
    disarm = () => {
      root.style.overflowAnchor = '';
      window.clearInterval(poll);
      window.clearTimeout(limit);
      VIEWER_EVENTS.forEach((type) => window.removeEventListener(type, giveUp, LISTENING));
      disarm = () => {};
    };
  };

  return {
    save,
    restored: () => restored,

    move(type, to) {
      const from = here;
      // Strict mode runs an effect twice: the same entry again is not a move.
      if (from?.key === to.key && from.pathname === to.pathname && from.search === to.search) {
        return;
      }
      here = to;
      const outcome = from
        ? arriveByMove(positions, type, from, to)
        : arriveByLoad(positions, window.performance.getEntriesByType?.('navigation')[0]?.type, to);
      keep(outcome.positions);
      // A page left alone keeps waiting for the restore it was waiting for.
      if (outcome.kind === 'keep') {
        restored = pending;
        return;
      }
      end();
      restored = outcome.kind === 'restore';
      if (!restored) {
        jump(0);
        return;
      }
      holding = { y: outcome.y };
      pending = true;
      arm();
      reach();
      if (pending) jump(0);
    },

    forgetAll() {
      end();
      restored = false;
      keep([]);
      jump(0);
    },

    listen() {
      if ('scrollRestoration' in window.history) window.history.scrollRestoration = 'manual';
      window.addEventListener('scroll', save, { passive: true });
      window.addEventListener('pagehide', save);
      if (holding) arm();
      return () => {
        window.removeEventListener('scroll', save);
        window.removeEventListener('pagehide', save);
        disarm();
      };
    },
  };
}

/**
 * Scrolls as the router moves. `person` goes up when somebody else signs in, and every position is then forgotten.
 * `beforeLeave` must be called before the next route's DOM is in place.
 */
export function useScrollMemory(person) {
  const { key, pathname, search } = useLocation();
  const type = useNavigationType();
  const [scroller] = useState(createScroller);
  const seen = useRef(person);
  useLayoutEffect(() => {
    if (seen.current === person) return;
    seen.current = person;
    scroller.forgetAll();
  }, [person, scroller]);
  useLayoutEffect(() => {
    scroller.move(type, { key, pathname, search });
  }, [type, key, pathname, search, scroller]);
  useLayoutEffect(() => scroller.listen(), [scroller]);
  return { entry: key, beforeLeave: scroller.save, restored: scroller.restored };
}
