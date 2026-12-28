// The fold must be on the page before any screen's own layout effect measures it.
import { useLayoutEffect } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { BOOK, installFold } from './test/fakeFold.js';
import { installFetch, renderApp } from './test/mockApi.jsx';

const seen = vi.hoisted(() => []);

// A stand-in screen that only looks at the page, as a screen that measures it would. The player's route, because it
// is outside Layout.
vi.mock('./screens/Player.jsx', () => ({
  default: function Probe() {
    useLayoutEffect(() => {
      seen.push(document.documentElement.getAttribute('data-segments'));
    }, []);
    return null;
  },
}));

let fold;
afterEach(() => {
  fold.restore();
});

it('has written the fold when a screen first lays out', () => {
  fold = installFold({ segments: BOOK });
  installFetch();
  renderApp('/films/1/play');
  expect(seen).toEqual(['book']);
});
