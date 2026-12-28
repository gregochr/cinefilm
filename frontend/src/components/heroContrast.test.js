// Words over artwork, worked out on a pure white picture from the stylesheets themselves: 4.5:1 for text (3:1 for the
// title) where each piece reaches furthest into the light.
import { describe, expect, it } from 'vitest';
import {
  alphaAt,
  colour,
  cssValue,
  gradients,
  lengthAt,
  over,
  ratio,
  token,
} from '../test/contrast.js';

const WHITE = [255, 255, 255, 1];
const text = (name) => colour(token(name));
const PHONE = '(max-width: 440px)';
const WIDE = '(min-width: 1200px)';
const px = (value) => Number(/^(-?[\d.]+)px$/.exec(value)[1]);
const rule = (selector, property, media) => cssValue('browse.css', selector, property, media);
/** A text's colour as its own rule gives it. */
const inkOf = (selector, file = 'browse.css') => colour(cssValue(file, selector, 'color'));
/** The dark of the hero's gradients, at this alpha, on the white picture. */
const darkened = (alpha) => over([...colour(token('--cf-bg')).slice(0, 3), alpha], WHITE);

const [down] = gradients(rule('.hero__body::before', 'background'));
/** The alpha below the top of the block of words. Stops in px are exact; anything later only darkens. */
const downAlphaAt = (y) =>
  alphaAt(
    down.stops.slice(0, 3).map(({ colour: c, at }) => ({ colour: c, at: at === '0' ? 0 : px(at) })),
    y,
  );
const padding = rule('.hero__body', 'padding').split(/ (?![^(]*\))/);
const wordsTop = px(padding[0]);
const widthOf = (selector) => px(rule(selector, 'max-width'));

const [mask] = gradients(rule('.hero__body::before', 'mask-image', WIDE));
const variables = (width) => ({
  '--cf-hero-edge': rule('.hero', '--cf-hero-edge'),
  // With nothing cut out of the sides the edges are the gutter (styles/edges.test.js).
  '--cf-edge-left': token('--cf-gutter'),
  '--cf-gutter': token('--cf-gutter'),
  '--cf-content-max': token('--cf-content-max'),
  width,
});
const maskStops = (width) =>
  mask.stops.map(({ colour: c, at }) => ({ colour: c, at: lengthAt(at, width, variables(width)) }));
const wordsStart = (width) => lengthAt(padding[3], width, variables(width));

describe('the darkening behind the words', () => {
  it('grows downwards from nothing, in place where the first word is, however tall the block', () => {
    expect(down.direction).toBe('180deg');
    expect(down.stops[0].colour[3]).toBe(0);
    // Measured in px from the top, not in shares of a height that changes with the title.
    expect(down.stops[1].at).toBe(`${wordsTop}px`);
    const alphas = down.stops.map((stop) => stop.colour[3]);
    expect(alphas).toEqual([...alphas].sort((a, b) => a - b));
  });

  it('adds only a fade up from the bottom of the hero', () => {
    for (const media of ['', '(max-width: 1199px)']) {
      const [up, ...others] = gradients(rule('.hero__scrim', 'background', media));
      expect(others).toEqual([]);
      expect(up.direction).toBe('0deg');
      expect(up.stops[0].colour).toEqual(colour(token('--cf-bg')));
      expect(up.stops.at(-1).colour[3]).toBe(0);
      const alphas = up.stops.map((stop) => stop.colour[3]);
      expect(alphas).toEqual([...alphas].sort((a, b) => b - a));
    }
  });

  it('fades away only to the right, and only past the words, on wide windows', () => {
    expect(mask.direction).toBe('90deg');
    const alphas = mask.stops.map((stop) => stop.colour[3]);
    expect(alphas).toEqual([...alphas].sort((a, b) => b - a));
    expect(alphas[0]).toBe(1);
    expect(() => rule('.hero__body::before', 'mask-image')).toThrow();
  });

  it.each([441, 760, 761, 1199, 1200, 1320, 1920])(
    'is measured from where the words start, at %ipx',
    (width) => {
      const firstStop = /calc\(var\(--cf-hero-edge\) \+ (\d+)px\)/.exec(mask.stops[0].at)[1];
      expect(maskStops(width)[0].at - Number(firstStop)).toBe(wordsStart(width));
    },
  );
});

describe.each([
  ['a phone or tablet', null],
  ['a 1320px window', 1320],
  ['a 1920px window', 1920],
])('words on a white picture, %s', (name, width) => {
  /** The alpha at y in the block, for words reaching `reach` px from where they start. */
  const groundAt = (y, reach) => {
    const across = width ? alphaAt(maskStops(width), wordsStart(width) + reach) : 1;
    return darkened(downAlphaAt(y) * across);
  };

  it('keeps the label, details and time left at 4.5:1 at their top and far edge', () => {
    const ground = groundAt(wordsTop, widthOf('.hero__details'));
    for (const selector of ['.hero__label', '.hero__meta', '.hero__left']) {
      expect(ratio(inkOf(selector), ground), selector).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('keeps the title at 3:1 at its top and far edge, on one line or several', () => {
    const ground = groundAt(wordsTop, widthOf('.hero__title'));
    expect(ratio(colour(token('--cf-text')), ground)).toBeGreaterThanOrEqual(3);
  });

  it('keeps the secondary button readable on its own fill', () => {
    // The highest the buttons can be: the label, one line of the smallest title and the margins above them.
    const smallest = 320 * 0.115 * Number(rule('.hero__title', 'line-height'));
    const highest =
      wordsTop +
      px(token('--cf-size-eyebrow')) +
      smallest +
      px(rule('.hero__title', 'margin-bottom')) +
      px(rule('.hero__actions', 'margin-top', PHONE));
    const at = down.stops[2].at;
    expect(highest).toBeGreaterThanOrEqual(px(at));
    const fill = over(colour(token('--cf-button')), groundAt(px(at), widthOf('.hero__details')));
    expect(ratio(colour(token('--cf-text')), fill)).toBeGreaterThanOrEqual(4.5);
  });
});

describe.each([
  ['desktop', ''],
  ['phone', PHONE],
  ['open Duo upright', '(min-width: 441px) and (max-width: 760px)'],
  ['phone on its side', '(max-height: 500px) and (orientation: landscape)'],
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
  const under = (tall) =>
    over([...stops[0].colour.slice(0, 3), alphaAt(stops, (bar + tall) / 2)], WHITE);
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
    const hint = over(fillOf('.searchbox__hint'), field);
    expect(
      ratio(colour(cssValue('base.css', '.searchbox__hint', 'color')), hint),
    ).toBeGreaterThanOrEqual(4.5);
  });

  it('gives a viewer’s sign-out error, which hangs below the shade, its own ground', () => {
    const own = colour(cssValue('base.css', '.app--hero .header__problem', 'background'));
    const colourOfText = colour(cssValue('base.css', '.header__problem', 'color'));
    expect(ratio(colourOfText, over(own, WHITE))).toBeGreaterThanOrEqual(4.5);
  });

  it.each([441, 760, 761, 1199, 1200, 1320, 1920])(
    'ends that error where the bar ends, at %ipx',
    (width) => {
      const right = cssValue('base.css', '.app--hero .header__problem', 'margin-right');
      const gutter = token('--cf-gutter');
      const vars = { '--cf-edge-right': gutter, '--cf-content-max': token('--cf-content-max') };
      const barEnds = Math.max(px(gutter), (width - px(vars['--cf-content-max'])) / 2 + px(gutter));
      expect(lengthAt(right, width, vars)).toBe(barEnds);
    },
  );
});
