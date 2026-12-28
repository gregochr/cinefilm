// The folded player's rules: all of them hang on the attribute the posture writes, and none is in player.css.
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { cssValue } from '../test/contrast.js';

const fold = (selector, property) =>
  cssValue('playerFold.css', `html[data-segments='laptop'] ${selector}`, property);

it('hangs every rule on the laptop fold', () => {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(readFileSync('src/styles/playerFold.css', 'utf8'));
  const selectors = [...sheet.cssRules].map((rule) => rule.selectorText);
  expect(selectors.length).toBeGreaterThan(0);
  for (const selector of selectors) {
    expect(selector).toMatch(/^html\[data-segments=['"]laptop['"]\] [^,]*(:is\([^)]*\))?$/);
  }
});

it('gives the film, its still and the tap surface the top half', () => {
  const box = ':is(.player__video, .player__still, .player__surface)';
  expect(fold(box, 'height')).toBe('var(--cf-fold-top)');
  expect(fold(box, 'bottom')).toBe('auto');
});

it('puts the desk, the messages and the cards below the fold', () => {
  expect(fold('.player__desk', 'inset')).toBe('var(--cf-fold-bottom) 0 0');
  expect(fold(':is(.toast, .stepdown)', 'z-index')).toBe('4');
  expect(fold(':is(.toast, .stepdown)', 'top')).toBe('calc(var(--cf-fold-bottom) + 12px)');
  // Its own `top` and `left` of player.css would otherwise hold it over the title.
  expect(fold('.stepdown', 'top')).toBe('auto');
  expect(fold('.stepdown', 'left')).toBe('auto');
  expect(fold('.stepdown', 'bottom')).toBe('max(12px, env(safe-area-inset-bottom))');
  expect(fold('.slow-card', 'top')).toBe('calc(var(--cf-fold-bottom) + 58px)');
  expect(fold('.slow-card', 'max-height')).toContain('100% - var(--cf-fold-bottom) - 58px');
  expect(fold('.slow-card', 'overflow-y')).toBe('auto');
  expect(fold('.end', 'top')).toBe('var(--cf-fold-bottom)');
  // Solid: the desk is under it.
  expect(fold('.end', 'background')).toBe('var(--cf-bg)');
  expect(fold('.player--loading', 'padding-top')).toBe('var(--cf-fold-bottom)');
  expect(fold('.player__top--alone', 'top')).toBe('var(--cf-fold-bottom)');
});

it('is imported after player.css, which it overrides', () => {
  const main = readFileSync('src/main.jsx', 'utf8');
  expect(main.indexOf('./styles/playerFold.css')).toBeGreaterThan(
    main.indexOf('./styles/player.css'),
  );
});
