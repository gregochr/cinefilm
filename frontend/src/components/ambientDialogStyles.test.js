import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The Ambient look on Christmas films and the dialogs (ambient-restyle-plan.md, A3) lives only in these stylesheets,
// which jsdom cannot lay out: what is checked is what they declare.
const SHEETS = ['christmas.css', 'editeditions.css', 'subtitles.css'];

/** Every `selector { declarations }` block of a stylesheet, those inside media queries included. */
function blocks(file) {
  const css = readFileSync(`src/styles/${file}`, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({
    file,
    selector: selector.trim(),
    declarations: body
      .split(';')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const at = line.indexOf(':');
        return [line.slice(0, at).trim(), line.slice(at + 1).trim()];
      }),
  }));
}

const all = SHEETS.flatMap(blocks);
const broken = (bad) =>
  all.flatMap(({ file, selector, declarations }) =>
    declarations
      .filter(([property, value]) => bad(property, value, selector))
      .map(([property, value]) => `${file} ${selector} { ${property}: ${value} }`),
  );

describe('Christmas films and dialog stylesheets', () => {
  it('draws no hairline, dashed line or outline: a border shows only in forced colours', () => {
    const allowed = ['0', 'none', 'transparent', '1px solid transparent'];
    const lines = broken(
      (property, value) =>
        /^border(-(top|right|bottom|left))?(-(color|width|style))?$/.test(property) &&
        !allowed.includes(value),
    );
    expect(lines).toEqual([]);
  });

  it('never removes a focus outline, except on a field whose wrapper draws the ring', () => {
    const removed = broken(
      (property, value, selector) =>
        property === 'outline' &&
        value !== '2px solid transparent' &&
        !selector.startsWith('.xmas-add__input'),
    );
    expect(removed).toEqual([]);
  });

  it('keeps the ring in forced colours wherever it draws one itself', () => {
    const ringOnly = all
      .filter(({ declarations }) =>
        declarations.some(([p, v]) => p === 'box-shadow' && v === 'var(--cf-focus-ring)'),
      )
      .filter(
        ({ declarations }) =>
          !declarations.some(([p, v]) => p === 'outline' && v === '2px solid transparent'),
      );
    expect(ringOnly.map(({ selector }) => selector)).toEqual([]);
  });
});
