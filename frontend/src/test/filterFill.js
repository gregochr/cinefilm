import { readFileSync } from 'node:fs';

const WHITE = 'rgb(255, 255, 255)';

/**
 * Loads base.css with the two fills of a filter button written out (jsdom resolves no custom property). `filled(face)`
 * says whether the face is white; `remove()` takes the stylesheet away again.
 */
export function loadFilterFills() {
  const style = document.createElement('style');
  style.textContent = readFileSync('src/styles/base.css', 'utf8')
    .replaceAll('var(--cf-primary)', WHITE)
    .replaceAll('var(--cf-surface-2)', 'rgb(1, 2, 3)');
  document.head.appendChild(style);
  return {
    filled: (face) => getComputedStyle(face).backgroundColor === WHITE,
    remove: () => style.remove(),
  };
}
