// Everything that reaches a side of the window keeps clear of what is cut out of it (tokens.css).
import { expect, it } from 'vitest';
import { cssValue, token } from '../test/contrast.js';

const PHONE = '(max-width: 440px)';
const SHORT_LANDSCAPE = '(max-height: 500px) and (orientation: landscape)';

it.each(['left', 'right'])('keeps the %s edge at the gutter, or 8px past the inset', (side) => {
  expect(token(`--cf-edge-${side}`)).toBe(
    `max(var(--cf-gutter), calc(env(safe-area-inset-${side}) + 8px))`,
  );
});

it.each([
  ['base.css', '.page', 'padding'],
  ['base.css', '.header__bar', 'padding'],
  ['base.css', '.header__problem', 'padding'],
  ['base.css', '.signin', 'padding'],
  ['browse.css', '.app--hero .home__body', 'padding'],
  ['browse.css', '.row__grid--posters', 'padding', PHONE],
  ['browse.css', '.row__grid--posters', 'margin', PHONE],
  ['browse.css', '.admin__nav', 'padding', PHONE],
  ['browse.css', '.admin__nav', 'margin', PHONE],
  ['detail.css', '.film__body', 'padding'],
  ['search.css', '.search-panel', 'max-width'],
  ['editeditions.css', '.ee__header', 'padding', PHONE],
  ['editeditions.css', '.ee__body', 'padding', PHONE],
  ['editeditions.css', '.ee__footer', 'padding', PHONE],
  ['christmas.css', '.xmas-toast-region', 'padding', PHONE],
  ['player.css', '.player__top', 'padding'],
  ['player.css', '.player__bottom', 'padding'],
  ['player.css', '.menu', 'width'],
])('%s %s keeps to both edges in its %s', (file, selector, property, media) => {
  const value = cssValue(file, selector, property, media);
  expect(value).toContain('var(--cf-edge-left)');
  expect(value).toContain('var(--cf-edge-right)');
});

it.each([
  ['base.css', '.tabbar', 'padding-left', PHONE],
  ['browse.css', '.sheet', 'padding'],
  ['browse.css', '.undo-toast-region', 'padding'],
  ['search.css', '.search-sheet', 'padding'],
  ['christmas.css', '.xmas-add-sheet', 'padding'],
  ['christmas.css', '.xmas-preview-sheet', 'padding'],
  ['christmas.css', '.xmas-toast-region', 'padding'],
  ['editeditions.css', '.ee', 'padding'],
  ['player.css', '.buffering', 'padding-left'],
  ['player.css', '.end', 'padding'],
  ['player.css', '.toast', 'left'],
  ['player.css', '.stepdown', 'left'],
  ['player.css', '.slow-card', 'left'],
  ['player.css', '.player__top', 'padding-left', SHORT_LANDSCAPE],
  ['player.css', '.menu', 'right', SHORT_LANDSCAPE],
])('%s %s keeps clear of the side insets', (file, selector, property, media) => {
  expect(cssValue(file, selector, property, media)).toMatch(/env\(safe-area-inset-(left|right)\)/);
});

it('starts a hero’s words at the left edge and ends them at the right one', () => {
  expect(cssValue('browse.css', '.hero', '--cf-hero-edge')).toContain('var(--cf-edge-left)');
  expect(cssValue('browse.css', '.hero__body', 'padding')).toContain('var(--cf-edge-right)');
});

it('takes the top inset above the header, and above a hero’s words', () => {
  expect(cssValue('base.css', '.header', 'padding-top')).toBe('env(safe-area-inset-top)');
  expect(cssValue('browse.css', '.hero::before', 'height')).toBe('env(safe-area-inset-top)');
});
