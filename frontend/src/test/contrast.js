// WCAG contrast sums over values read from the real stylesheets, so that a change to the CSS can fail a test.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const STYLES = join(dirname(fileURLToPath(import.meta.url)), '..', 'styles');

/** Splits at top-level commas, leaving those inside brackets. */
export function commaList(text) {
  const parts = [''];
  let depth = 0;
  for (const char of text) {
    if (char === '(') depth += 1;
    if (char === ')') depth -= 1;
    if (char === ',' && depth === 0) parts.push('');
    else parts[parts.length - 1] += char;
  }
  return parts.map((part) => part.trim());
}

/** Every rule of a stylesheet as { media, selectors, declarations }; `media` is '' outside any @media. */
function parse(css) {
  const rules = [];
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const stack = [];
  let start = 0;
  for (let at = 0; at < text.length; at += 1) {
    if (text[at] === '{') {
      stack.push({ head: text.slice(start, at).trim(), from: at + 1, nested: false });
      if (stack.length > 1) stack[stack.length - 2].nested = true;
      start = at + 1;
    } else if (text[at] === '}') {
      const block = stack.pop();
      if (!block.nested) {
        const declarations = {};
        for (const line of text.slice(block.from, at).split(';')) {
          const colon = line.indexOf(':');
          if (colon > 0) {
            declarations[line.slice(0, colon).trim()] = line
              .slice(colon + 1)
              .replace(/\s+/g, ' ')
              .trim();
          }
        }
        const media = stack.map((outer) => outer.head.replace(/^@media /, '')).join(' and ');
        rules.push({ media, selectors: commaList(block.head.replace(/\s+/g, ' ')), declarations });
      }
      start = at + 1;
    } else if (text[at] === ';' && stack.length === 0) {
      start = at + 1;
    }
  }
  return rules;
}

/**
 * The value of a property for exactly this selector in a stylesheet, the last declaration winning. With `media`, the
 * value inside that query, else the one outside any. Throws when there is none, so a renamed rule cannot pass.
 */
export function cssValue(file, selector, property, media = '') {
  const found = parse(readFileSync(join(STYLES, file), 'utf8')).filter(
    (rule) => rule.selectors.includes(selector) && property in rule.declarations,
  );
  const inMedia = found.filter((rule) => rule.media === media);
  const rule = (inMedia.length ? inMedia : found.filter((r) => r.media === '')).at(-1);
  if (!rule) throw new Error(`${file} has no ${property} for ${selector}`);
  return rule.declarations[property];
}

/** A token's value from tokens.css, following `var()` once. */
export function token(name) {
  const value = cssValue('tokens.css', ':root', name);
  const inner = /^var\((--[a-z0-9-]+)\)$/.exec(value);
  return inner ? token(inner[1]) : value;
}

/** `#RRGGBB`, `rgba(r, g, b, a)`, `transparent` or `var(--token)` as [r, g, b, a]. */
export function colour(value) {
  if (value === 'transparent') return [0, 0, 0, 0];
  const variable = /^var\((--[a-z0-9-]+)\)$/.exec(value);
  if (variable) return colour(token(variable[1]));
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(value);
  if (hex) return [...hex.slice(1).map((pair) => parseInt(pair, 16)), 1];
  const rgba = /^rgba?\(([^)]+)\)$/.exec(value);
  if (!rgba) throw new Error(`not a colour: ${value}`);
  const [r, g, b, a = 1] = rgba[1].split(',').map(Number);
  return [r, g, b, a];
}

/** `top` laid on the solid colour `under`. */
export function over(top, under) {
  const [r, g, b, a] = top;
  return [...[r, g, b].map((channel, at) => channel * a + under[at] * (1 - a)), 1];
}

function luminance([r, g, b]) {
  const [x, y, z] = [r, g, b].map((channel) => {
    const share = channel / 255;
    return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * x + 0.7152 * y + 0.0722 * z;
}

/** The WCAG ratio of a text colour (which may be see-through) on a solid ground. */
export function ratio(text, ground) {
  const [high, low] = [luminance(over(text, ground)), luminance(ground)].sort((a, b) => b - a);
  return (high + 0.05) / (low + 0.05);
}

/**
 * The stops of each `linear-gradient` in a background value: { direction, stops: [{ colour, at }] }, where `at` is
 * the stop as written (`0`, `60%`, `96px`, `calc(var(--x) + 480px)`).
 */
export function gradients(value) {
  return commaList(value).map((layer) => {
    const body = /^linear-gradient\(([\s\S]*)\)$/.exec(layer);
    if (!body) throw new Error(`not a gradient: ${layer}`);
    const [direction, ...rest] = commaList(body[1]);
    const stops = rest.map((stop) => {
      const found = /^((?:rgba?|var)\([^()]*\)|#[0-9a-f]{6}|transparent)\s*(.*)$/i.exec(stop);
      if (!found) throw new Error(`not a stop: ${stop}`);
      return { colour: colour(found[1]), at: found[2] };
    });
    return { direction, stops };
  });
}

/** The alpha at a position along stops whose positions are numbers, in rising order. */
export function alphaAt(stops, position) {
  const next = stops.findIndex((stop) => stop.at >= position);
  if (next === -1) return stops.at(-1).colour[3];
  if (next === 0) return stops[0].colour[3];
  const [from, to] = [stops[next - 1], stops[next]];
  const share = (position - from.at) / (to.at - from.at);
  return from.colour[3] + (to.colour[3] - from.colour[3]) * share;
}

/** Splits a length expression into numbers with units, names and symbols. */
const lex = (text) => text.match(/[\d.]+(?:px|%)?|max|min|calc|[()+\-*/,]/g);

/**
 * A CSS length in px for a box `width` px wide: px, %, + - * /, `max()`, `min()`, `calc()` and `var()`, whose values come from
 * `variables` (name to CSS text).
 */
export function lengthAt(value, width, variables) {
  let text = value;
  while (text.includes('var(')) {
    text = text.replace(/var\((--[a-z0-9-]+)\)/g, (_, name) => {
      if (!(name in variables)) throw new Error(`no value for ${name}`);
      return `(${variables[name]})`;
    });
  }
  const parts = lex(text.replace(/\s+/g, ' '));
  let at = 0;
  const next = () => parts[at++];
  function sum() {
    let total = product();
    while (parts[at] === '+' || parts[at] === '-') {
      total += (next() === '+' ? 1 : -1) * product();
    }
    return total;
  }
  function product() {
    let total = single();
    while (parts[at] === '*' || parts[at] === '/') {
      total = next() === '*' ? total * single() : total / single();
    }
    return total;
  }
  function single() {
    const part = next();
    if (part === 'calc') return single();
    if (part === 'max' || part === 'min') {
      next();
      const values = [sum()];
      while (next() === ',') values.push(sum());
      return Math[part](...values);
    }
    if (part === '(') {
      const inner = sum();
      next();
      return inner;
    }
    const number = parseFloat(part);
    return part.endsWith('%') ? (number / 100) * width : number;
  }
  return sum();
}
