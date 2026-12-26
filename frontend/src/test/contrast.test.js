import { describe, expect, it } from 'vitest';
import { alphaAt, colour, cssValue, gradients, lengthAt, over, ratio, token } from './contrast.js';

const WHITE = [255, 255, 255, 1];
const BLACK = [0, 0, 0, 1];

describe('the contrast sums', () => {
  it('gives the WCAG ratios, counting a see-through text colour against its ground', () => {
    expect(ratio(WHITE, BLACK)).toBeCloseTo(21, 5);
    expect(ratio(BLACK, BLACK)).toBeCloseTo(1, 5);
    // #767676 on white is the well-known 4.54:1.
    expect(ratio(colour('#767676'), WHITE)).toBeCloseTo(4.54, 2);
    expect(ratio([255, 255, 255, 0], BLACK)).toBeCloseTo(1, 5);
  });

  it('lays one colour on another', () => {
    expect(over([0, 0, 0, 0.5], WHITE)).toEqual([127.5, 127.5, 127.5, 1]);
  });

  it('reads colours and tokens', () => {
    expect(colour('rgba(1, 2, 3, 0.5)')).toEqual([1, 2, 3, 0.5]);
    expect(colour('transparent')).toEqual([0, 0, 0, 0]);
    expect(colour('var(--cf-bg)')).toEqual(colour(token('--cf-bg')));
    expect(() => colour('red')).toThrow('not a colour: red');
  });

  it('reads each layer of a background and finds the alpha between stops', () => {
    const [across, up] = gradients(
      'linear-gradient(90deg, rgba(0, 0, 0, 0.8) 0, rgba(0, 0, 0, 0.4) calc(var(--x) + 10px)), ' +
        'linear-gradient(0deg, var(--cf-bg) 0%, transparent 45%)',
    );
    expect(across.direction).toBe('90deg');
    expect(across.stops.map((stop) => stop.at)).toEqual(['0', 'calc(var(--x) + 10px)']);
    expect(up.stops.map((stop) => stop.at)).toEqual(['0%', '45%']);
    const stops = [
      { colour: [0, 0, 0, 0.8], at: 10 },
      { colour: [0, 0, 0, 0.4], at: 20 },
    ];
    expect(alphaAt(stops, 5)).toBe(0.8);
    expect(alphaAt(stops, 15)).toBeCloseTo(0.6);
    expect(alphaAt(stops, 30)).toBe(0.4);
  });

  it('works out a length for a box of a given width', () => {
    const vars = {
      '--edge': 'max(var(--gap), calc((100% - 1000px) / 2 + var(--gap)))',
      '--gap': '40px',
    };
    expect(lengthAt('var(--edge)', 1600, vars)).toBe(340);
    expect(lengthAt('var(--edge)', 600, vars)).toBe(40);
    expect(lengthAt('calc(var(--edge) + 480px)', 600, vars)).toBe(520);
    expect(lengthAt('2px * 3 - 4px', 0, {})).toBe(2);
    expect(lengthAt('max(min(280px, 100%), 100px)', 200, {})).toBe(200);
    expect(() => lengthAt('var(--nowhere)', 1, {})).toThrow('no value for --nowhere');
  });

  it('finds a value in a media query or outside it, and refuses a rule that is not there', () => {
    expect(cssValue('base.css', '.header__bar', 'height')).toBe('80px');
    expect(cssValue('base.css', '.header__bar', 'height', '(max-width: 600px)')).toBe('64px');
    expect(cssValue('base.css', '.header__link', 'height', '(max-width: 600px)')).toBe('44px');
    expect(() => cssValue('base.css', '.nowhere', 'height')).toThrow(
      'base.css has no height for .nowhere',
    );
    expect(() => gradients('red')).toThrow('not a gradient: red');
  });
});
