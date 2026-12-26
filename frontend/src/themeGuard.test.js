// The Ambient look's rules, checked against the source files on disk: no capitals styling, no accent colour, no
// pill radius, no fixed-width face and none of the retired fonts. Every banned word is put together from pieces,
// so this file passes its own scan.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, extname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = dirname(fileURLToPath(import.meta.url));
const TEXT = new Set(['.css', '.js', '.jsx', '.json', '.html', '.svg']);

const word = (...pieces) => pieces.join('');
const token = (name) => new RegExp(word('--cf', '-', name));
const INTER = word('In', 'ter');

const RULES = [
  {
    rule: 'capitals styling',
    pattern: new RegExp(word('text-?', 'transform\\s*:\\s*[\'"]?', 'upper', 'case'), 'i'),
  },
  { rule: 'the accent colour token', pattern: token(word('am', 'ber')) },
  { rule: 'the fixed-width font token', pattern: token(word('font-', 'mono')) },
  { rule: 'the pill radius token', pattern: token(word('radius-', 'pill')) },
  { rule: 'a retired serif', pattern: new RegExp(word('instrument', '[ -]serif'), 'i') },
  { rule: 'a retired fixed-width font', pattern: new RegExp(word('ibm', '[ -]plex'), 'i') },
  {
    rule: 'the retired sans font',
    pattern: new RegExp(
      [
        `fontsource/${INTER.toLowerCase()}\\b`,
        `['"]${INTER}['"]`,
        `\\b${INTER}\\s*,\\s*(system-ui|-apple-system|sans-serif)`,
        `[Ff]ont-?[Ff]amily\\b[^;\\n]*\\b${INTER}\\b`,
      ].join('|'),
    ),
  },
  { rule: 'a fixed-width face', pattern: new RegExp(word('mono', 'space'), 'i') },
];

/** Every broken rule in one file's text, as "path:line: rule". */
function violations(path, text) {
  return text
    .split('\n')
    .flatMap((line, at) =>
      RULES.filter(({ pattern }) => pattern.test(line)).map(
        ({ rule }) => `${path}:${at + 1}: ${rule}`,
      ),
    );
}

const sourceFiles = () =>
  readdirSync(SRC, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && TEXT.has(extname(entry.name)))
    .map((entry) => join(entry.parentPath, entry.name));

describe('the Ambient look guard', () => {
  it('reads the stylesheets, the components and itself', () => {
    const found = sourceFiles().map((file) => relative(SRC, file));
    expect(found).toEqual(
      expect.arrayContaining([
        join('styles', 'tokens.css'),
        join('components', 'LogoMark.jsx'),
        'themeGuard.test.js',
      ]),
    );
  });

  it('finds nothing banned under src', () => {
    const found = sourceFiles().flatMap((file) =>
      violations(join('src', relative(SRC, file)), readFileSync(file, 'utf8')),
    );
    expect(found).toEqual([]);
  });

  it.each([
    ['capitals styling', word('  text-transform: ', 'uppercase;')],
    ['capitals styling', word("  style={{ textTransform: '", "uppercase' }}")],
    ['the accent colour token', word('  color: var(--cf-', 'amber);')],
    ['the fixed-width font token', word('  font-family: var(--cf-font-', 'mono);')],
    ['the pill radius token', word('  border-radius: var(--cf-radius-', 'pill);')],
    ['a retired serif', word("import '@fontsource/instrument-", "serif/400.css';")],
    ['a retired serif', word("  font-family: 'Instrument ", "Serif', serif;")],
    ['a retired fixed-width font', word("  font-family: 'IBM ", "Plex Mono';")],
    ['the retired sans font', `import '@fontsource/${INTER.toLowerCase()}/400.css';`],
    ['the retired sans font', `  --cf-font-ui: ${INTER}, system-ui;`],
    ['the retired sans font', `  fontFamily="${INTER}"`],
    ['the retired sans font', `  font-family: ${INTER};`],
    ['a fixed-width face', word('  font-family: ui-mono', 'space;')],
  ])('names the file and line of %s', (rule, line) => {
    expect(violations('a.css', `.a {\n${line}\n}`)).toEqual([`a.css:2: ${rule}`]);
  });

  it('leaves ordinary code alone', () => {
    const text = [
      '  text-transform: none;',
      '  pointer-events: none; // the interval between polls',
      "  font-family: 'Archivo Variable', system-ui, sans-serif;",
      '  font-variant-numeric: tabular-nums;',
    ].join('\n');
    expect(violations('a.css', text)).toEqual([]);
  });
});
