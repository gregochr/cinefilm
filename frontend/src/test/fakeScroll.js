import { vi } from 'vitest';

export const VIEWPORT = 800;

/**
 * A window that scrolls, which jsdom does not. The page is as tall as `height()` says at the moment it is read, and
 * the position is pulled back to fit it, as a browser does, so that reading it after the page has changed gets a
 * clamped number. `restore` puts jsdom's own properties back.
 */
export function fakeScroll(height = () => 100_000) {
  let y = 0;
  const root = document.documentElement;
  const max = () => Math.max(0, height() - VIEWPORT);
  const original = Object.getOwnPropertyDescriptor(window, 'scrollY');
  const scrollTo = vi.fn(({ top }) => {
    y = Math.min(top, max());
  });
  const realScrollTo = window.scrollTo;
  window.scrollTo = scrollTo;
  Object.defineProperty(window, 'scrollY', {
    configurable: true,
    get: () => {
      y = Math.min(y, max());
      return y;
    },
  });
  Object.defineProperty(root, 'scrollHeight', { configurable: true, get: height });
  Object.defineProperty(root, 'clientHeight', { configurable: true, get: () => VIEWPORT });
  return {
    scrollTo,
    get y() {
      return window.scrollY;
    },
    /** The viewer scrolls: the position moves, and the event says so. */
    scroll(to) {
      y = to;
      window.dispatchEvent(new Event('scroll'));
    },
    /** Moves with no event, as in the frame before one is sent. */
    drift(to) {
      y = to;
    },
    restore() {
      window.scrollTo = realScrollTo;
      Object.defineProperty(window, 'scrollY', original);
      delete root.scrollHeight;
      delete root.clientHeight;
    },
  };
}

/** What the browser says about how the document was loaded ('navigate', 'reload', 'back_forward'). */
export function navigationType(type) {
  Object.defineProperty(window.performance, 'getEntriesByType', {
    configurable: true,
    value: (kind) => (kind === 'navigation' ? [{ type }] : []),
  });
  return () => delete window.performance.getEntriesByType;
}
