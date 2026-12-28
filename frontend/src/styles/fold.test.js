// Where the fold is comes from the browser, with the middle of the window where it does not say (tokens.css).
import { expect, it } from 'vitest';
import { token } from '../test/contrast.js';

// Whole values: the two numbers are the segment's column and row, so a swap would point at the wrong half.
it.each([
  ['left', 'env(viewport-segment-right 0 0, 50vw)'],
  ['right', 'env(viewport-segment-left 1 0, 50vw)'],
  ['top', 'env(viewport-segment-bottom 0 0, 50dvh)'],
  ['bottom', 'env(viewport-segment-top 0 1, 50dvh)'],
])('reads the %s edge of the fold', (edge, value) => {
  expect(token(`--cf-fold-${edge}`)).toBe(value);
});
