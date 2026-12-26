// Words on the film page, worked out from the stylesheets: over the hero on a pure white picture, and further down on
// the lightest tint the server gives. 4.5:1 for text, 3:1 for the title.
import { describe, expect, it } from 'vitest';
import { alphaAt, colour, cssValue, gradients, over, ratio, token } from '../test/contrast.js';
import { DEFAULT_TINT } from '../state/tint.js';

const WHITE = [255, 255, 255, 1];
const PHONE = '(max-width: 600px)';
const DESKTOP = '(min-width: 601px)';
const px = (value) => Number(/^(-?[\d.]+)px$/.exec(value)[1]);
const text = (name) => colour(token(name));
const fill = (file, selector) => colour(cssValue(file, selector, 'background'));

/** `BackdropTint.java`: a saturation of at most 0.35 and a lightness of 0.14, whatever the hue. */
const SATURATION = 0.35;
const LIGHTNESS = 0.14;
const tintOfHue = (hue) => {
  const chroma = (1 - Math.abs(2 * LIGHTNESS - 1)) * SATURATION;
  const channel = (n) => {
    const k = (n + hue / 30) % 12;
    return Math.ceil(255 * (LIGHTNESS - (chroma / 2) * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return [channel(0), channel(8), channel(4), 1];
};
/** Every tint the server can give, a degree apart, and the colour used when there is none. */
const TINTS = [...Array.from({ length: 360 }, (_, hue) => tintOfHue(hue)), colour(DEFAULT_TINT)];
const worst = (words, groundOn) => Math.min(...TINTS.map((tint) => ratio(words, groundOn(tint))));

describe('the desktop film hero', () => {
  const [across] = gradients(cssValue('browse.css', '.hero__scrim', 'background'));
  const stops = across.stops.map(({ colour: c, at }) => ({
    colour: c,
    at: at === '0' ? 0 : Number(/^calc\(var\(--cf-hero-edge\) \+ (\d+)px\)$/.exec(at)[1]),
  }));
  const groundAt = (offset) =>
    over([...stops[0].colour.slice(0, 3), alphaAt(stops, offset)], WHITE);
  const titleEnd = px(cssValue('detail.css', '.film .film__title', 'max-width', DESKTOP));
  const detailsEnd = px(cssValue('browse.css', '.hero__details', 'max-width'));

  it('keeps the title, wider than Home’s, at 3:1 to its far edge', () => {
    expect(ratio(text('--cf-text'), groundAt(titleEnd))).toBeGreaterThanOrEqual(3);
  });

  it('keeps the meta row and the ratings tags, readable to their far edge', () => {
    const ground = groundAt(detailsEnd);
    expect(ratio(text('--cf-text-2'), ground)).toBeGreaterThanOrEqual(4.5);
    const tag = over(fill('detail.css', '.ratings__tag'), ground);
    const label = colour(cssValue('detail.css', '.film__hero .ratings__label', 'color'));
    expect(ratio(text('--cf-text'), tag)).toBeGreaterThanOrEqual(4.5);
    expect(ratio(label, tag)).toBeGreaterThanOrEqual(4.5);
  });

  it('only darkens with its fade into the page: the tint is darker than what a white picture leaves', () => {
    const lightest = Math.min(...TINTS.map((tint) => ratio(text('--cf-text-2'), tint)));
    expect(lightest).toBeGreaterThanOrEqual(ratio(text('--cf-text-2'), groundAt(detailsEnd)));
  });
});

describe('the phone film hero', () => {
  const background = cssValue('detail.css', '.film__hero .hero__body', 'background', PHONE);
  const [up] = gradients(background.replace('var(--film-tint)', DEFAULT_TINT));
  const top = px(cssValue('browse.css', '.hero__body', 'padding').split(' ')[0]);

  it('has its darkening in place where the words start, and ends in the tint', () => {
    expect(up.stops[1].at).toBe(`${top}px`);
    expect(up.stops.at(-1).at).toBe('100%');
    expect(background).toContain('var(--film-tint) 100%');
  });

  it('keeps white and muted text readable on a white picture and on every tint', () => {
    const ground = over(up.stops[1].colour, WHITE);
    for (const name of ['--cf-text', '--cf-text-2', '--cf-text-muted']) {
      expect(ratio(text(name), ground), name).toBeGreaterThanOrEqual(4.5);
      expect(
        worst(text(name), (tint) => tint),
        name,
      ).toBeGreaterThanOrEqual(4.5);
    }
    const label = colour(cssValue('detail.css', '.film__hero .ratings__label', 'color'));
    const tag = over(fill('detail.css', '.ratings__tag'), ground);
    expect(ratio(label, tag)).toBeGreaterThanOrEqual(4.5);
  });
});

describe('the page on the film’s tint', () => {
  it('starts at the tint and ends at the page’s ground', () => {
    expect(cssValue('detail.css', '.film__under', 'background')).toBe(
      'linear-gradient(180deg, var(--film-tint) 0, var(--cf-bg) min(900px, 100%))',
    );
  });

  it.each([
    ['text on the bare tint', null, ['--cf-text', '--cf-text-2', '--cf-text-muted']],
    ['an edition', ['.edition'], ['--cf-text', '--cf-text-muted']],
    ['the chosen edition', [".edition[aria-pressed='true']"], ['--cf-text', '--cf-text-muted']],
  ])('keeps %s readable on every tint', (_what, surface, names) => {
    const on = surface ? (tint) => over(fill('detail.css', surface[0]), tint) : (tint) => tint;
    for (const name of names) {
      expect(worst(text(name), on), name).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('keeps the secondary button, the icon button and a list readable', () => {
    for (const [file, selector] of [
      ['base.css', '.btn'],
      ['base.css', '.btn--icon'],
      ['base.css', '.picker'],
    ]) {
      const on = (tint) => over(fill(file, selector), tint);
      expect(worst(text('--cf-text'), on), selector).toBeGreaterThanOrEqual(4.5);
    }
  });
});
