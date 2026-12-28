// Everything that reaches a side of the window keeps clear of what is cut out of it (tokens.css).
import { expect, it } from 'vitest';
import { cssValue, token } from '../test/contrast.js';

const PHONE = '(max-width: 440px)';
const SHORT_PHONE = '(max-width: 440px) and (max-height: 500px)';
const SHORT_LANDSCAPE = '(max-height: 500px) and (orientation: landscape)';

it.each(['left', 'right'])('keeps the %s edge at the gutter, or 8px past the inset', (side) => {
  expect(token(`--cf-edge-${side}`)).toBe(
    `max(var(--cf-gutter), calc(env(safe-area-inset-${side}) + 8px))`,
  );
});

// Whole values, so that a side left out, or the two swapped, fails.
it.each([
  ['base.css', '.page', 'padding', '8px var(--cf-edge-right) 0 var(--cf-edge-left)'],
  ['base.css', '.header__bar', 'padding', '0 var(--cf-edge-right) 0 var(--cf-edge-left)'],
  ['base.css', '.header__problem', 'padding', '0 var(--cf-edge-right) 8px var(--cf-edge-left)'],
  [
    'base.css',
    '.app--hero .header__problem',
    'margin-right',
    'calc(max(0px, (100% - var(--cf-content-max)) / 2) + var(--cf-edge-right))',
  ],
  [
    'base.css',
    '.signin',
    'padding',
    'max(var(--cf-gutter), env(safe-area-inset-top)) var(--cf-edge-right) max(var(--cf-gutter), env(safe-area-inset-bottom)) var(--cf-edge-left)',
  ],
  ['base.css', '.tabbar', 'padding-left', 'env(safe-area-inset-left)', PHONE],
  ['base.css', '.tabbar', 'padding-right', 'env(safe-area-inset-right)', PHONE],
  [
    'browse.css',
    '.hero',
    '--cf-hero-edge',
    'calc(max(0px, (100% - var(--cf-content-max)) / 2) + var(--cf-edge-left))',
  ],
  ['browse.css', '.hero__body', 'padding', '96px var(--cf-edge-right) 64px var(--cf-hero-edge)'],
  [
    'browse.css',
    '.app--hero .home__body',
    'padding',
    'var(--cf-row-gap) var(--cf-edge-right) 0 var(--cf-edge-left)',
  ],
  [
    'browse.css',
    '.row__grid--posters',
    'padding',
    '12px var(--cf-edge-right) 8px var(--cf-edge-left)',
    PHONE,
  ],
  [
    'browse.css',
    '.row__grid--posters',
    'margin',
    '-12px calc(var(--cf-edge-right) * -1) 0 calc(var(--cf-edge-left) * -1)',
    PHONE,
  ],
  [
    'browse.css',
    '.row__grid--posters',
    'scroll-padding',
    '0 var(--cf-edge-right) 0 var(--cf-edge-left)',
    PHONE,
  ],
  [
    'browse.css',
    '.admin__nav',
    'padding',
    '8px var(--cf-edge-right) 8px var(--cf-edge-left)',
    PHONE,
  ],
  [
    'browse.css',
    '.admin__nav',
    'margin',
    '-8px calc(var(--cf-edge-right) * -1) -8px calc(var(--cf-edge-left) * -1)',
    PHONE,
  ],
  [
    'browse.css',
    '.admin__nav',
    'scroll-padding-inline',
    'var(--cf-edge-left) var(--cf-edge-right)',
    PHONE,
  ],
  [
    'browse.css',
    '.sheet',
    'padding',
    '0 calc(8px + env(safe-area-inset-right)) calc(8px + env(safe-area-inset-bottom)) calc(8px + env(safe-area-inset-left))',
  ],
  [
    'browse.css',
    '.undo-toast-region',
    'padding',
    '0 env(safe-area-inset-right) 0 env(safe-area-inset-left)',
  ],
  ['detail.css', '.film__body', 'padding', '28px var(--cf-edge-right) 0 var(--cf-edge-left)'],
  [
    'search.css',
    '.search-sheet',
    'padding',
    'env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)',
  ],
  [
    'christmas.css',
    '.xmas-add-sheet',
    'padding',
    'env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)',
  ],
  [
    'christmas.css',
    '.xmas-preview-sheet',
    'padding',
    'env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)',
  ],
  [
    'christmas.css',
    '.xmas-toast-region',
    'padding',
    '0 env(safe-area-inset-right) 0 env(safe-area-inset-left)',
  ],
  [
    'christmas.css',
    '.xmas-toast-region',
    'padding',
    '0 var(--cf-edge-right) 0 var(--cf-edge-left)',
    PHONE,
  ],
  [
    'editeditions.css',
    '.ee',
    'padding',
    '0 env(safe-area-inset-right) 0 env(safe-area-inset-left)',
  ],
  [
    'editeditions.css',
    '.ee__header',
    'padding',
    'max(56px, calc(env(safe-area-inset-top) + 8px)) var(--cf-edge-right) 14px var(--cf-edge-left)',
    PHONE,
  ],
  [
    'editeditions.css',
    '.ee__body',
    'padding',
    '16px var(--cf-edge-right) 24px var(--cf-edge-left)',
    PHONE,
  ],
  [
    'editeditions.css',
    '.ee__footer',
    'padding',
    '12px var(--cf-edge-right) 30px var(--cf-edge-left)',
    PHONE,
  ],
  [
    'editeditions.css',
    '.ee__header',
    'padding',
    'max(12px, calc(env(safe-area-inset-top) + 8px)) max(20px, var(--cf-edge-right)) 8px max(20px, var(--cf-edge-left))',
    SHORT_PHONE,
  ],
  [
    'editeditions.css',
    '.ee__body',
    'padding-inline',
    'max(20px, var(--cf-edge-left)) max(20px, var(--cf-edge-right))',
    SHORT_PHONE,
  ],
  [
    'editeditions.css',
    '.ee__footer',
    'padding',
    '10px max(20px, var(--cf-edge-right)) 10px max(20px, var(--cf-edge-left))',
    SHORT_PHONE,
  ],
  [
    'player.css',
    '.player__top',
    'padding',
    'env(safe-area-inset-top) var(--cf-edge-right) 0 var(--cf-edge-left)',
  ],
  [
    'player.css',
    '.player__bottom',
    'padding',
    '0 var(--cf-edge-right) max(16px, env(safe-area-inset-bottom)) var(--cf-edge-left)',
  ],
  ['player.css', '.menu', 'right', 'var(--cf-edge-right)'],
  [
    'player.css',
    '.desk',
    'padding',
    '12px max(28px, var(--cf-edge-right)) max(14px, env(safe-area-inset-bottom)) max(28px, var(--cf-edge-left))',
  ],
  [
    'player.css',
    '.menu',
    'width',
    'min(840px, calc(100% - var(--cf-edge-left) - var(--cf-edge-right)))',
  ],
  ['player.css', '.buffering', 'padding-left', 'env(safe-area-inset-left)'],
  ['player.css', '.buffering', 'padding-right', 'env(safe-area-inset-right)'],
  ['player.css', '.end', 'padding', '0 env(safe-area-inset-right) 0 env(safe-area-inset-left)'],
  [
    'player.css',
    '.toast',
    'left',
    'calc(50% + (env(safe-area-inset-left) - env(safe-area-inset-right)) / 2)',
  ],
  [
    'player.css',
    '.stepdown',
    'left',
    'calc(50% + (env(safe-area-inset-left) - env(safe-area-inset-right)) / 2)',
  ],
  [
    'player.css',
    '.slow-card',
    'left',
    'calc(50% + (env(safe-area-inset-left) - env(safe-area-inset-right)) / 2)',
  ],
  [
    'player.css',
    '.player__top',
    'padding-left',
    'var(--cf-edge-left)', // where the header has its own, so the back button does not move
    SHORT_LANDSCAPE,
  ],
  [
    'player.css',
    '.player__top',
    'padding-right',
    'var(--cf-edge-right)', // where the header has its own, so the back button does not move
    SHORT_LANDSCAPE,
  ],
  ['player.css', '.player__bottom', 'padding-left', 'var(--cf-edge-left)', SHORT_LANDSCAPE],
  ['player.css', '.player__bottom', 'padding-right', 'var(--cf-edge-right)', SHORT_LANDSCAPE],
  ['player.css', '.menu', 'right', 'var(--cf-edge-right)', SHORT_LANDSCAPE],
  [
    'player.css',
    '.menu',
    'width',
    'min(700px, calc(100% - var(--cf-edge-left) - var(--cf-edge-right)))',
    SHORT_LANDSCAPE,
  ],
])('%s %s has its %s side by side', (file, selector, property, value, media) => {
  expect(cssValue(file, selector, property, media)).toBe(value);
});

it('takes the top inset above the header, and above a hero’s words', () => {
  expect(cssValue('base.css', '.header', 'padding-top')).toBe('env(safe-area-inset-top)');
  expect(cssValue('browse.css', '.hero::before', 'height')).toBe('env(safe-area-inset-top)');
});

it('clears the player’s bar with the card where the clock has its own line', () => {
  const medium = '(min-width: 441px) and (max-width: 760px)';
  expect(cssValue('player.css', '.slow-card', 'bottom', medium)).toBe(
    'calc(160px + max(16px, env(safe-area-inset-bottom)))',
  );
});

it('keeps the card low over a short window’s one-row bar', () => {
  expect(cssValue('player.css', '.slow-card', 'bottom', SHORT_LANDSCAPE)).toBe(
    'calc(92px + max(16px, env(safe-area-inset-bottom)))',
  );
});

it('keeps that card under the top bar, scrolling what will not fit', () => {
  const height = cssValue('player.css', '.slow-card', 'max-height', SHORT_LANDSCAPE);
  expect(height.replace(/\( | \)/g, (paren) => paren.trim())).toBe(
    'calc(100dvh - 92px - max(16px, env(safe-area-inset-bottom)) - 64px - env(safe-area-inset-top))',
  );
  expect(cssValue('player.css', '.slow-card', 'overflow-y', SHORT_LANDSCAPE)).toBe('auto');
});

it('lets the player’s six buttons stay on one line down to 44px each', () => {
  expect(cssValue('player.css', '.player__row', 'gap')).toBe(
    '8px clamp(2px, calc((100% - 264px) / 6), 8px)',
  );
  for (const [selector, media] of [
    ['.player .pbtn:not(.pbtn--text)', ''],
    ['.player .pbtn--text', '(max-width: 1199px)'],
  ]) {
    expect(cssValue('player.css', selector, 'flex', media)).toBe('1 1 44px');
    expect(cssValue('player.css', selector, 'min-width', media)).toBe('44px');
    expect(cssValue('player.css', selector, 'max-width', media)).toBe('48px');
  }
});
