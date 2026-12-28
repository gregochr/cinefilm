// Words on the film page, worked out from the stylesheets: over the hero on a pure white picture, and further down on
// the lightest tint the server gives. 4.5:1 for text, 3:1 for the title.
import { describe, expect, it } from 'vitest';
import { alphaAt, colour, cssValue, gradients, over, ratio, token } from '../test/contrast.js';
import { DEFAULT_TINT } from '../state/tint.js';
import { QUERIES } from '../state/tiers.js';

const WHITE = [255, 255, 255, 1];
const WIDE = '(min-width: 1200px)';
const DESKTOP = '(min-width: 441px)';
const COLUMNS = '(min-width: 441px) and (max-width: 760px) and (min-height: 621px)';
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

// The darkening is Home's own (heroContrast.test.js works it out, the title and its width included), so these hold the
// film page to it and add what only this page has.
/** A value as one line, however the formatter has broken it. */
const tidy = (value) => value.replaceAll('( ', '(').replaceAll(' )', ')');

describe.each([
  ['a phone or tablet', null],
  ['a wide window', WIDE],
])('the film hero, %s', (_what, media) => {
  const home = cssValue('browse.css', '.hero__body::before', 'background');
  const film = cssValue('detail.css', '.film__hero .hero__body::before', 'background');

  it('is darkened as Home is, ending in the tint', () => {
    expect(tidy(film)).toBe(tidy(home).replace('var(--cf-bg) 100%', 'var(--film-tint) 100%'));
    for (const at of media ? [''] : ['', '(max-width: 1199px)']) {
      const ours = cssValue('detail.css', '.film__hero .hero__scrim', 'background', at);
      const theirs = cssValue('browse.css', '.hero__scrim', 'background', at);
      expect(tidy(ours)).toBe(tidy(theirs).replaceAll('var(--cf-bg)', 'var(--film-tint)'));
    }
  });

  const [down] = gradients(home);
  const dark = colour(token('--cf-bg')).slice(0, 3);
  const stops = down.stops
    .slice(0, 3)
    .map(({ colour: c, at }) => ({ colour: c, at: at === '0' ? 0 : px(at) }));
  /** The white picture under the darkening, y px below the top of the words. The mask is whole this far across. */
  const groundAt = (y) => over([...dark, alphaAt(stops, y)], WHITE);

  it('keeps the year, director and genres readable where the words start', () => {
    const meta = colour(cssValue('detail.css', '.film__meta', 'color'));
    expect(ratio(meta, groundAt(stops[1].at))).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps the ratings tags readable as high as they can be: one line of the smallest title above', () => {
    const smallest = 320 * 0.1 * Number(cssValue('browse.css', '.hero__title', 'line-height'));
    const highest =
      stops[1].at + smallest + px(cssValue('browse.css', '.hero__title', 'margin-bottom'));
    const tag = over(fill('detail.css', '.ratings__tag'), groundAt(highest));
    const label = colour(cssValue('detail.css', '.film__hero .ratings__label', 'color'));
    expect(ratio(label, tag)).toBeGreaterThanOrEqual(4.5);
    expect(ratio(text('--cf-text'), tag)).toBeGreaterThanOrEqual(4.5);
  });
});

it.each([
  ['a short window', '(min-width: 441px) and (max-height: 500px)', '96px'],
  // The header is 64px there, not 80, so the words start 16px higher.
  ['a phone on its side', '(max-height: 500px) and (orientation: landscape)', '80px'],
])('fades the short hero of %s in one even run from where the words start', (_name, media, top) => {
  const fade = cssValue('detail.css', '.film__hero .hero__body::before', 'background', media);
  // 0.6 where the words start is as dark as Home's where its title starts.
  expect(tidy(fade)).toBe(
    `linear-gradient(180deg, rgba(11, 11, 12, 0) 0, rgba(11, 11, 12, 0.6) ${top}, var(--film-tint) 100%)`,
  );
  expect(cssValue('detail.css', '.film__hero .hero__body', 'padding-top', media)).toBe(top);
});

it('keeps the title no wider than Home’s, whose darkening is worked out for it', () => {
  expect(() => cssValue('detail.css', '.film .film__title', 'max-width', DESKTOP)).toThrow();
});

it('keeps white and muted text readable on every tint the hero fades into', () => {
  for (const name of ['--cf-text', '--cf-text-muted']) {
    expect(
      worst(text(name), (tint) => tint),
      name,
    ).toBeGreaterThanOrEqual(4.5);
  }
});

describe('the page on the film’s tint', () => {
  it('starts at the tint and ends at the page’s ground', () => {
    expect(cssValue('detail.css', '.film__under', 'background')).toBe(
      'linear-gradient(180deg, var(--film-tint) 0, var(--cf-bg) min(900px, 100%))',
    );
  });

  it('lies on the same tint under Medium’s two columns, words, header and all', () => {
    expect(cssValue('detail.css', '.film', 'background', COLUMNS)).toBe(
      cssValue('detail.css', '.film__under', 'background'),
    );
  });

  it('lies on it under the closed screen’s header too', () => {
    expect(cssValue('detail.css', '.film', 'background', QUERIES.closed)).toBe(
      cssValue('detail.css', '.film__under', 'background'),
    );
  });

  it.each([
    ['text on the bare tint', null, ['--cf-text', '--cf-text-2', '--cf-text-muted']],
    ['the details list', ['.facts'], ['--cf-text', '--cf-text-muted']],
    ['an edition', ['.edition'], ['--cf-text', '--cf-text-muted']],
    ['the chosen edition', [".edition[aria-pressed='true']"], ['--cf-text', '--cf-text-muted']],
    // Under the picture in two columns, where the tags lie on the tint; their names are white there as on artwork.
    ['a ratings tag', ['.ratings__tag'], ['--cf-text']],
  ])('keeps %s readable on every tint', (_what, surface, names) => {
    // Read once, not once a hue: parsing the stylesheet 361 times outlasts a test on a busy machine.
    const paint = surface && fill('detail.css', surface[0]);
    const on = paint ? (tint) => over(paint, tint) : (tint) => tint;
    for (const name of names) {
      expect(worst(text(name), on), name).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('keeps the secondary button, the icon button, a list and an initial readable', () => {
    for (const [file, selector] of [
      ['base.css', '.btn'],
      ['base.css', '.btn--icon'],
      ['base.css', '.picker'],
      ['detail.css', '.cast__face'],
    ]) {
      const paint = fill(file, selector);
      const on = (tint) => over(paint, tint);
      expect(worst(text('--cf-text'), on), selector).toBeGreaterThanOrEqual(4.5);
    }
  });
});
