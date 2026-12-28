// The player's words over its picture, worked out on a pure white one from the stylesheets themselves: 4.5:1 for text
// (3:1 for the title) where each piece reaches furthest from the shaded edge, with and without a phone's insets.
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
const LANDSCAPE = '(max-height: 500px) and (orientation: landscape)';
const PHONE = '(max-width: 440px)';
const css = (selector, property, media) => cssValue('player.css', selector, property, media);
const px = (value) => Number(/(\d+(?:\.\d+)?)px/.exec(value)[1]);
const LINE = Number(cssValue('base.css', 'body', 'line-height'));
const ink = (selector) => colour(css(selector, 'color'));
const white = colour(token('--cf-text'));

/** The shade's alpha `distance` px in from its edge, with that edge's inset. */
function shadeAlpha(edge, distance, inset, media) {
  const layer = gradients(css('.player__chrome', 'background', media)).find(
    (gradient) => gradient.direction === `to ${edge === 'top' ? 'bottom' : 'top'}`,
  );
  const stops = layer.stops.map(({ colour: c, at }) => ({
    colour: c,
    at: at === '0' ? 0 : lengthAt(at.replace(/env\([^)]*\)/g, `${inset}px`), 0, {}),
  }));
  return alphaAt(stops, distance);
}
const shaded = (edge, distance, inset, media) =>
  over([0, 0, 0, shadeAlpha(edge, distance, inset, media)], WHITE);

/** How far down the top bar's words reach: the title and the line under it, centred in the bar. */
function topReach(inset, media) {
  const bar = px(css('.player__top', 'height', media));
  const title = px(css('.player__name', 'font-size')) * Number(css('.player__name', 'line-height'));
  const quality = px(token('--cf-size-ui')) * LINE;
  return inset + bar / 2 + (title + quality) / 2;
}

/** How far up the bottom bar's words reach: the clock, or a button's words, over whatever lies under it. */
function bottomReach(inset, layout) {
  const padding = Math.max(px(css('.player__bottom', 'padding')), inset);
  const row = px(css('.player .pbtn', 'height'));
  const word = px(css('.player__clock', 'font-size')) * LINE;
  const gap = px(css('.player__bottom', 'gap'));
  // The hint line wraps to two on a narrow desktop window.
  const hints = 2 * px(token('--cf-size-label')) * LINE + px(css('.player__hints', 'gap'));
  if (layout === 'desktop') return padding + hints + gap + (row + word) / 2;
  // Upright, the clock has a line of its own over the row.
  if (layout === 'upright') return padding + row + px(css('.player__row', 'gap')) + word;
  return padding + (row + word) / 2;
}

describe.each([
  ['desktop', '', 0, 0],
  ['upright', PHONE, 47, 34],
  ['sideways', LANDSCAPE, 0, 21],
  ['desktop', '', 47, 34],
])(
  'the player’s bars over a white picture: %s, insets %ipx and %ipx',
  (layout, media, top, bottom) => {
    const topGround = () => shaded('top', topReach(top, media), top, media);
    const bottomGround = () =>
      shaded('bottom', bottomReach(bottom, layout), bottom, media === LANDSCAPE ? media : '');

    it('keeps the title at 3:1, and the year and the quality line at 4.5:1', () => {
      expect(ratio(white, topGround())).toBeGreaterThanOrEqual(3);
      expect(ratio(ink('.player__year'), topGround())).toBeGreaterThanOrEqual(4.5);
      expect(ratio(ink('.player__quality'), topGround())).toBeGreaterThanOrEqual(4.5);
    });

    it('keeps the back button’s word at 4.5:1 on its own fill', () => {
      const fill = over(colour(token('--cf-chip')), topGround());
      expect(ratio(white, fill)).toBeGreaterThanOrEqual(4.5);
    });

    it('keeps both halves of the clock at 4.5:1', () => {
      expect(ratio(white, bottomGround())).toBeGreaterThanOrEqual(4.5);
      expect(ratio(ink('.player__length'), bottomGround())).toBeGreaterThanOrEqual(4.5);
    });

    it('keeps the panel button’s words and the hints at 4.5:1', () => {
      const fill = over(colour(css('.player .pbtn--text', 'background')), bottomGround());
      expect(ratio(white, fill)).toBeGreaterThanOrEqual(4.5);
      expect(ratio(ink('.player__hints'), bottomGround())).toBeGreaterThanOrEqual(4.5);
    });

    it('is gone again soon after the words, leaving the middle of the picture alone', () => {
      expect(shadeAlpha('top', top + 128, top, media)).toBe(0);
      expect(shadeAlpha('bottom', bottom + 176, bottom, media === LANDSCAPE ? media : '')).toBe(0);
    });
  },
);

describe('the player’s messages over a white picture', () => {
  const wash = () => over(colour(css('.buffering', 'background')), WHITE);
  const panel = () => over(colour(css('.stepdown', 'background')), WHITE);

  it('keeps the words under the buffering mark at 4.5:1 on its wash', () => {
    expect(ratio(white, wash())).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps the step-down message and its button, resting or hovered, at 4.5:1', () => {
    expect(ratio(white, panel())).toBeGreaterThanOrEqual(4.5);
    for (const fill of ['--cf-button', '--cf-button-hover']) {
      expect(ratio(white, over(colour(token(fill)), panel()))).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('the folded laptop’s buttons', () => {
  const pressed = ".desk__pill[aria-pressed='true']";

  it.each([`${pressed}:disabled`, `${pressed}[aria-disabled='true']`])(
    'keeps dark words on the white fill of %s',
    (selector) => {
      expect(css(selector, 'color')).toBe('var(--cf-on-primary)');
      expect(css(selector, 'background', '(forced-colors: active)')).toBe('Highlight');
    },
  );

  it('rings the focused choice in forced colours, where its fill is already the highlight', () => {
    expect(css(`${pressed}:focus-visible`, 'outline-color', '(forced-colors: active)')).toBe(
      'CanvasText',
    );
  });

  it('holds a row’s scroll sideways only, so that the choices still scroll over it', () => {
    expect(css('.desk__list', 'overscroll-behavior')).toBe('contain auto');
  });
});
