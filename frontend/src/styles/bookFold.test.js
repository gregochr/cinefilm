// The book-folded pages' rules: all of them hang on the attribute the posture writes, and sit in Medium's queries.
// What they do to the pages is measured in e2e/book.spec.js.
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const sheet = () => {
  const parsed = new CSSStyleSheet();
  parsed.replaceSync(readFileSync('src/styles/bookFold.css', 'utf8'));
  return [...parsed.cssRules];
};

it('hangs every rule on the book fold, so that nothing changes flat', () => {
  const rules = sheet().flatMap((media) => [...media.cssRules]);
  expect(rules.length).toBeGreaterThan(0);
  for (const rule of rules) {
    // Each selector of a list on its own; a comma inside :is() is not between two of them.
    for (const selector of rule.selectorText.split(/,(?![^(]*\))/)) {
      expect(selector.trim()).toMatch(/^html\[data-segments=['"]book['"]\]( |$)/);
    }
  }
});

// A book is the open Duo upright: at another width these rules would fight that tier's layout.
it('applies at Medium only, the film page’s columns only where it has two', () => {
  const medium = '(min-width: 441px) and (max-width: 760px)';
  expect(sheet().map((rule) => rule.media?.mediaText)).toEqual([
    medium,
    `${medium} and (min-height: 621px)`,
  ]);
});

it('is imported after the stylesheets it overrides', () => {
  const main = readFileSync('src/main.jsx', 'utf8');
  const at = main.indexOf('./styles/bookFold.css');
  for (const before of ['base', 'browse', 'detail']) {
    expect(at).toBeGreaterThan(main.indexOf(`./styles/${before}.css`));
  }
});

/** `selector property` → value, for the Christmas screen's rules; a later rule wins, as in the cascade. */
const christmas = (rules) => {
  const found = new Map();
  for (const rule of rules) {
    // The book's extra class only outranks christmas.css.
    const selector = rule.selectorText
      .replace(/^html\[data-segments=['"]book['"]\] /, '')
      .replace(/^\.xmas-row (?=\.)/, '');
    if (!/xmas|christmas/.test(selector)) continue;
    for (const property of rule.style) {
      found.set(`${selector} ${property}`, rule.style.getPropertyValue(property));
    }
  }
  return found;
};

// A container query could not share these with the phone, so they are a copy: this is what keeps it one.
it('lays the Christmas screen out as christmas.css does on a phone', () => {
  const parsed = new CSSStyleSheet();
  parsed.replaceSync(readFileSync('src/styles/christmas.css', 'utf8'));
  const narrow = [...parsed.cssRules].filter((rule) =>
    /^\(max-width: (440|360)px\)$/.test(rule.media?.mediaText),
  );
  const phone = christmas(narrow.flatMap((media) => [...media.cssRules]));
  const book = christmas(sheet().flatMap((media) => [...media.cssRules]));

  for (const [declaration, value] of book) {
    if (phone.has(declaration))
      expect(`${declaration}: ${value}`).toBe(`${declaration}: ${phone.get(declaration)}`);
  }
  // What only one side has is listed, so that a declaration added or dropped on one side fails too. Left to the
  // phone: what the half does without (the controls' column, two grid places, widths a grid or a wrap gives anyway),
  // and the toast and preview button that only a phone has.
  const only = (one, other) => [
    ...new Set(
      [...one.keys()]
        .filter((key) => !other.has(key))
        .map((key) =>
          key.replace(/ (flex)-(grow|shrink|basis)$| (padding)-(top|right|bottom|left)$/, ' $1$3'),
        )
        .map((key) => key.replace(/ grid-(row|column)-\w+$/, ' grid-area'))
        .sort(),
    ),
  ];
  expect(only(phone, book)).toEqual([
    '.xmas-add flex',
    '.xmas-add max-width',
    '.xmas-add width',
    '.xmas-add-row .xmas-row__action min-width',
    '.xmas-add-row__text flex',
    '.xmas-chip grid-area',
    '.xmas-controls align-items',
    '.xmas-controls flex-direction',
    '.xmas-preview--phone padding',
    '.xmas-preview__open width',
    '.xmas-row__action width',
    '.xmas-row__text grid-area',
    '.xmas-toast justify-content',
    '.xmas-toast width',
    '.xmas-toast-region bottom',
    '.xmas-toast-region padding',
  ]);
  expect(only(book, phone)).toEqual([
    '.row__grid--christmas grid-template-columns',
    '.xmas-add__panel width',
  ]);
});
