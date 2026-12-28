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
