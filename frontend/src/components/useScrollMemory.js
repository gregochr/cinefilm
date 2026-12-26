// The browser half of `state/scrollMemory.js`: scroll events, `sessionStorage`, the navigation type and waiting for a
// page to be tall enough. Entries are those React has drawn, never `window.history.state`: the router moves the
// address first and renders afterwards, and the page on screen until then is still the old one.
import { useLayoutEffect, useState } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';
import {
  arriveByLoad,
  arriveByMove,
  holderOf,
  isTheirs,
  parseStored,
  remember,
} from '../state/scrollMemory.js';

export const SCROLL_STORE_KEY = 'cinefilm.scroll';
export const RESTORE_LIMIT_MS = 2000;
export const WRITE_DELAY_MS = 200;
const RESTORE_POLL_MS = 50;

// Storage may be refused or full: the positions then live only as long as the page.
function readStored() {
  try {
    return parseStored(window.sessionStorage.getItem(SCROLL_STORE_KEY));
  } catch {
    return parseStored(null);
  }
}

function writeStored(stored) {
  try {
    window.sessionStorage.setItem(SCROLL_STORE_KEY, JSON.stringify(stored));
  } catch {
    // Kept in memory.
  }
}

/** Whether the page is tall enough to be scrolled to `y`. */
function fits(y) {
  const root = document.documentElement;
  return root.scrollHeight - root.clientHeight >= y - 1;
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
  let { holder, positions } = readStored();
  let here = null; // the entry drawn
  let holding = null; // `{ y, reached }` while a restore's window is open: two seconds, or until the viewer acts
  let pending = false; // that position is out of reach: the page has to grow
  let lost = null; // the position a given-up restore never reached, while the page may still be too short for it
  let still = 0; // where the window was when it was given up
  let placed = null; // where this entry's restore put the window, until the viewer scrolls away
  let last = 0; // where a waiting restore last left the window, or a shorter page pulled it to
  let restored = false;
  let disarm = () => {};
  let writing; // the timer of a write to come

  const flush = () => {
    window.clearTimeout(writing);
    writing = undefined;
    writeStored({ holder, positions });
  };

  // A page that got shorter after the position was reached, with the viewer still not having acted: the browser
  // pulled the window back, and the restore waits for the height again.
  const noticeClamp = () => {
    if (!holding || pending) return;
    if (window.scrollY < holding.y - 1 && !fits(holding.y)) {
      pending = true;
      last = window.scrollY;
    }
  };

  // While a restore is waiting, or one was given up and the page still cannot hold it, the window's position is not the
  // viewer's. Once the page can, whatever they are looking at is theirs, scrolled to or not.
  const record = () => {
    noticeClamp();
    if (lost !== null && fits(lost)) lost = null;
    if (here && !pending && lost === null) {
      positions = remember(positions, here.key, here.pathname, window.scrollY);
    }
  };

  const save = () => {
    record();
    flush();
  };

  const end = () => {
    if (pending) {
      lost = holding.y;
      still = window.scrollY;
    }
    disarm();
    holding = null;
    pending = false;
  };

  /** Ends any restore and everything that came of one: what follows is the viewer's, or another page's. */
  const settle = () => {
    end();
    lost = null;
  };

  const reach = () => {
    noticeClamp();
    if (!pending || !fits(holding.y)) return;
    pending = false;
    holding.reached = true;
    placed = holding.y;
    jump(placed);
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
    // Out of time without ever getting there: the page was not restored, so it may scroll itself.
    const timeUp = () => {
      if (pending && !holding.reached) restored = false;
      end();
    };
    root.style.overflowAnchor = 'none';
    const poll = window.setInterval(reach, RESTORE_POLL_MS);
    const limit = window.setTimeout(timeUp, RESTORE_LIMIT_MS);
    VIEWER_EVENTS.forEach((type) => window.addEventListener(type, giveUp, LISTENING));
    disarm = () => {
      root.style.overflowAnchor = '';
      window.clearInterval(poll);
      window.clearTimeout(limit);
      VIEWER_EVENTS.forEach((type) => window.removeEventListener(type, giveUp, LISTENING));
      disarm = () => {};
    };
  };

  // A screen reader's gesture scrolls with no wheel, touch, pointer or key event: a position this hook did not put
  // there is the viewer's. A shorter page pulling the window back is not.
  const followRestore = () => {
    const y = window.scrollY;
    if (!pending) {
      if (Math.abs(y - holding.y) > 1) settle();
      return;
    }
    const root = document.documentElement;
    const clamped = y < last && y >= root.scrollHeight - root.clientHeight - 1;
    if (y !== last && !clamped && y > 0) settle();
    last = y;
  };

  // Further down than the restore put it, or back up on a page still tall enough: not a shorter page's doing.
  const noticeViewer = () => {
    if (placed === null) return;
    const y = window.scrollY;
    if (y > placed + 1 || (y < placed - 1 && fits(placed))) placed = null;
  };

  const onScroll = () => {
    if (lost !== null && window.scrollY === still && !fits(lost)) return;
    lost = null;
    noticeViewer();
    noticeClamp();
    if (holding) followRestore();
    record();
    writing ??= window.setTimeout(flush, WRITE_DELAY_MS);
  };

  const onHidden = () => {
    if (document.visibilityState === 'hidden') save();
  };

  return {
    save,
    restored: () => restored,

    /** The positions are this person's from now on; somebody else's are dropped. */
    hold(person) {
      if (!isTheirs(holder, person) && positions.length > 0) {
        settle();
        restored = false;
        positions = [];
        // Only a position of theirs on screen is taken back: one the viewer scrolled to is the viewer's own.
        if (placed !== null) jump(0);
        placed = null;
      }
      holder = holderOf(person);
      flush();
    },

    move(type, to) {
      const from = here;
      // Strict mode runs an effect twice: the same entry again is not a move.
      if (from?.key === to.key && from.pathname === to.pathname && from.search === to.search) {
        return;
      }
      here = to;
      placed = null;
      const outcome = from
        ? arriveByMove(positions, type, from, to)
        : arriveByLoad(positions, window.performance.getEntriesByType?.('navigation')[0]?.type, to);
      positions = outcome.positions;
      flush();
      // A page left alone keeps waiting for the restore it was waiting for.
      if (outcome.kind === 'keep') {
        restored = pending;
        return;
      }
      settle();
      restored = outcome.kind === 'restore';
      if (!restored) {
        jump(0);
        return;
      }
      holding = { y: outcome.y, reached: false };
      pending = true;
      arm();
      reach();
      if (pending) {
        jump(0);
        last = window.scrollY;
      }
    },

    listen() {
      if ('scrollRestoration' in window.history) window.history.scrollRestoration = 'manual';
      window.addEventListener('scroll', onScroll, { passive: true });
      window.addEventListener('pagehide', save);
      document.addEventListener('visibilitychange', onHidden);
      if (holding) arm();
      return () => {
        window.removeEventListener('scroll', onScroll);
        window.removeEventListener('pagehide', save);
        document.removeEventListener('visibilitychange', onHidden);
        disarm();
        flush();
      };
    },
  };
}

/**
 * Scrolls as the router moves. `name` and `role` are who is signed in (`role` null until the server has said):
 * positions saved for somebody else are dropped. `beforeLeave` must be called before the next route's DOM is in place.
 */
export function useScrollMemory(name, role) {
  const { key, pathname, search } = useLocation();
  const type = useNavigationType();
  const [scroller] = useState(createScroller);
  // Before the move, so that somebody else's position is never restored when the person is already known.
  useLayoutEffect(() => {
    if (role !== null) scroller.hold({ name, role });
  }, [name, role, scroller]);
  useLayoutEffect(() => {
    scroller.move(type, { key, pathname, search });
  }, [type, key, pathname, search, scroller]);
  useLayoutEffect(() => scroller.listen(), [scroller]);
  return { entry: key, beforeLeave: scroller.save, restored: scroller.restored };
}
