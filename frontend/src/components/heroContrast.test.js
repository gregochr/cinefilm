// Words over artwork, worked out on a pure white picture from the stylesheets themselves: 4.5:1 for text (3:1 for the
// title) where each piece reaches furthest into the light.
import { describe, expect, it } from 'vitest';
import { alphaAt, colour, cssValue, gradients, over, ratio, token } from '../test/contrast.js';

const WHITE = [255, 255, 255, 1];
const PHONE = '(max-width: 600px)';
const px = (value) => Number(/^(-?[\d.]+)px$/.exec(value)[1]);
const text = (name) => colour(token(name));
/** The gradient's own colour at this alpha, on the white picture. */
const darkened = (stop, alpha) => over([...stop.colour.slice(0, 3), alpha], WHITE);

describe('the desktop hero', () => {
  const [across] = gradients(cssValue('browse.css', '.hero__scrim', 'background'));
  // Each stop is measured from where the words start, so one set of sums holds at every width.
  const stops = across.stops.map(({ colour: c, at }) => ({
    colour: c,
    at: at === '0' ? 0 : Number(/^calc\(var\(--cf-hero-edge\) \+ (\d+)px\)$/.exec(at)[1]),
  }));
  const groundAt = (offset) => darkened(stops[0], alphaAt(stops, offset));
  const widthOf = (selector) => px(cssValue('browse.css', selector, 'max-width'));

  it('darkens from the left, and the bottom fade only adds to it', () => {
    expect(across.direction).toBe('90deg');
    expect(cssValue('browse.css', '.hero__body', 'padding')).toBe('96px var(--cf-gutter) 64px');
  });

  it('keeps white and muted text readable to the far edge of the details', () => {
    const ground = groundAt(widthOf('.hero__details'));
    for (const name of ['--cf-text', '--cf-text-2', '--cf-text-muted']) {
      expect(ratio(text(name), ground), name).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('keeps the title at 3:1 to its far edge', () => {
    const ground = groundAt(widthOf('.hero__title'));
    expect(ratio(text('--cf-text'), ground)).toBeGreaterThanOrEqual(3);
  });

  it('keeps the secondary button readable on its own fill', () => {
    const fill = over(text('--cf-button'), groundAt(widthOf('.hero__details')));
    expect(ratio(text('--cf-text'), fill)).toBeGreaterThanOrEqual(4.5);
  });
});

describe('the phone hero', () => {
  const [up] = gradients(cssValue('browse.css', '.hero__body', 'background', PHONE));
  const top = px(cssValue('browse.css', '.hero__body', 'padding').split(' ')[0]);

  it('has its darkening in place where the words start, whatever their height', () => {
    expect(up.direction).toBe('180deg');
    expect(up.stops[1].at).toBe(`${top}px`);
    // Nothing below the first word is lighter than at it.
    const alphas = up.stops.slice(1).map((stop) => stop.colour[3]);
    expect(alphas).toEqual([...alphas].sort((a, b) => a - b));
  });

  it('keeps white and muted text, and the secondary button, readable across the whole width', () => {
    const ground = darkened(up.stops[1], up.stops[1].colour[3]);
    for (const name of ['--cf-text', '--cf-text-2', '--cf-text-muted']) {
      expect(ratio(text(name), ground), name).toBeGreaterThanOrEqual(4.5);
    }
    expect(ratio(text('--cf-text'), over(text('--cf-button'), ground))).toBeGreaterThanOrEqual(4.5);
  });
});

describe.each([
  ['desktop', ''],
  ['phone', PHONE],
])('the header over a hero, %s', (name, media) => {
  const [shade] = gradients(token('--cf-header-shade'));
  const bar = px(cssValue('base.css', '.header__bar', 'height', media));
  const height =
    (parseFloat(cssValue('base.css', '.app--hero .header::before', 'height')) / 100) * bar;
  const stops = shade.stops.map(({ colour: c, at }) => ({
    colour: c,
    at: (parseFloat(at) / 100) * height,
  }));
  /** The ground under something `tall` px high, centred in the bar, at its bottom edge (the shade's thinnest). */
  const under = (tall) => darkened(stops[0], alphaAt(stops, (bar + tall) / 2));
  const tall = (selector, file = 'base.css') => px(cssValue(file, selector, 'height', media));
  const fillOf = (selector, file = 'base.css') =>
    colour(cssValue(file, selector, 'background', media));

  it('shades from the top', () => {
    expect(shade.direction).toBe('180deg');
  });

  it('keeps the wordmark and the icon buttons readable', () => {
    const wordmark = px(cssValue('base.css', '.wordmark', 'min-height'));
    expect(ratio(text('--cf-text'), under(wordmark))).toBeGreaterThanOrEqual(4.5);
    const button = over(fillOf('.header__button'), under(tall('.header__button')));
    expect(ratio(text('--cf-text'), button)).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps the back button readable', () => {
    const ground = over(fillOf('.back'), under(tall('.back')));
    expect(ratio(text('--cf-text'), ground)).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps the nav readable, its current item too', () => {
    const nav = over(fillOf('.header__nav'), under(tall('.header__link') + 4));
    expect(
      ratio(colour(cssValue('base.css', '.header__link', 'color')), nav),
    ).toBeGreaterThanOrEqual(4.5);
    const current = over(fillOf(".header__link[aria-current='page']"), nav);
    expect(ratio(text('--cf-text'), current)).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps the search field’s text, placeholder and hint readable', () => {
    const field = over(
      fillOf('.app--hero .header__search .searchbox', 'search.css'),
      under(tall('.searchbox')),
    );
    expect(ratio(text('--cf-text'), field)).toBeGreaterThanOrEqual(4.5);
    expect(
      ratio(colour(cssValue('base.css', '.searchbox', 'color')), field),
    ).toBeGreaterThanOrEqual(4.5);
  });

  it('gives a viewer’s sign-out error, which hangs below the shade, its own ground', () => {
    const own = colour(cssValue('base.css', '.app--hero .header__problem', 'background'));
    const colourOfText = colour(cssValue('base.css', '.header__problem', 'color'));
    expect(ratio(colourOfText, over(own, WHITE))).toBeGreaterThanOrEqual(4.5);
  });
});
