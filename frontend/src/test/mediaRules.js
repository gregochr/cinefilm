// jsdom applies no media query. This puts the rules of one query of the real stylesheet on the page unwrapped, so a
// test can ask whether an element is visible at that width.
import { readFileSync } from 'node:fs';

/** Applies every `@media <query>` block of `src/styles/<file>`; returns a function that removes them. */
export function applyMediaRules(query, file = 'browse.css') {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(readFileSync(`src/styles/${file}`, 'utf8'));
  const rules = [...sheet.cssRules]
    .filter((rule) => rule.media?.mediaText === query)
    .flatMap((rule) => [...rule.cssRules].map((inner) => inner.cssText));
  const style = document.createElement('style');
  style.textContent = rules.join('\n');
  document.head.appendChild(style);
  return () => style.remove();
}
