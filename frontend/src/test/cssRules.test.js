import { expect, it } from 'vitest';
import { declarations, keysOnlyIn } from './cssRules.js';

const rules = (css) => {
  const parsed = new CSSStyleSheet();
  parsed.replaceSync(css);
  return [...parsed.cssRules];
};

const plain = (selector) => (selector === 'p' ? null : selector);

it('reads each selector of a list, the later rule winning, without the ones left out', () => {
  const found = declarations(rules('a, p, b:is(i, u) { color: red; } a { color: blue; }'), plain);
  expect([...found]).toEqual([
    ['a color', 'blue'],
    ['b:is(i, u) color', 'red'],
  ]);
});

it('keeps a shorthand that holds a var() as it is written', () => {
  const found = declarations(rules('a { padding: 1px var(--x); }'), plain);
  expect([...found]).toEqual([['a padding', '1px var(--x)']]);
});

it.each([
  ['gap: var(--x)', 'gap'],
  ['background: var(--x)', 'background'],
  ['border-radius: var(--x)', 'border-radius'],
  ['flex: var(--x)', 'flex'],
  ['inset: var(--x)', 'inset'],
  ['padding-inline: var(--x)', 'padding-inline'],
])('keeps "%s" as it is written', (declaration, name) => {
  expect([...declarations(rules(`a { ${declaration}; }`), plain)]).toEqual([
    [`a ${name}`, 'var(--x)'],
  ]);
});

it('throws where there is no value to compare', () => {
  expect(() => declarations(rules('a { grid-area: var(--x); }'), plain)).toThrow(
    /no value to compare/,
  );
});

it('lists what only one side has', () => {
  const one = declarations(rules('a { color: red; width: 1px; }'), plain);
  const other = declarations(rules('a { color: blue; }'), plain);
  expect(keysOnlyIn(one, other)).toEqual(['a width']);
  expect(keysOnlyIn(other, one)).toEqual([]);
});
