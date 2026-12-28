// What opens over a book-folded page: its rules hang on the attribute the posture writes, so nothing changes flat or
// in a laptop fold. What they do is measured in e2e/bookSheets.spec.js.
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

// The rules inside media and container queries too.
const rulesOf = (list) =>
  [...list].flatMap((rule) => (rule.cssRules?.length ? rulesOf(rule.cssRules) : [rule]));

it('hangs every rule on the book fold', () => {
  const parsed = new CSSStyleSheet();
  parsed.replaceSync(readFileSync('src/styles/bookSheets.css', 'utf8'));
  const rules = rulesOf(parsed.cssRules);
  expect(rules.length).toBeGreaterThan(0);
  for (const rule of rules) {
    // Each selector of a list on its own; a comma inside brackets is not between two of them.
    let selectors = rule.selectorText;
    while (/\([^()]*\)/.test(selectors)) selectors = selectors.replace(/\([^()]*\)/g, '');
    for (const selector of selectors.split(',')) {
      expect(selector.trim()).toMatch(/^html\[data-segments=['"]book['"]\]( |$)/);
    }
  }
});

it('is imported after the stylesheets it overrides', () => {
  const main = readFileSync('src/main.jsx', 'utf8');
  const at = main.indexOf('./styles/bookSheets.css');
  for (const before of ['base', 'browse', 'search', 'editeditions', 'subtitles', 'christmas']) {
    expect(at).toBeGreaterThan(main.indexOf(`./styles/${before}.css`));
  }
});
