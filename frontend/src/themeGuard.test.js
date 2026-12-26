// The Ambient look's rules, checked against the source files on disk: no capitals styling, no accent colour, no
// pill radius, no fixed-width face, none of the retired fonts and no middle dot as a separator. Every banned word is
// put together from pieces, so this file passes its own scan.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, extname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = dirname(fileURLToPath(import.meta.url));
const TEXT = new Set([
  '.css',
  '.js',
  '.jsx',
  '.mjs',
  '.ts',
  '.tsx',
  '.json',
  '.html',
  '.svg',
  '.txt',
]);

const word = (...pieces) => pieces.join('');
const INTER = word('In', 'ter');

// A font declared by property, shorthand or JSX attribute, with the named face anywhere in its value.
const declaring = (face) => `[Ff]ont(-?[Ff]amily)?\\s*[:=][^;\\n]*\\b(${face})\\b`;
const FIXED_FACES = word('Men', 'lo|Conso', 'las|Cour', 'ier|Mon', 'aco|SF ?', 'Mono');
const removed = (name) => ({
  rule: `the removed token ${name}`,
  pattern: new RegExp(`${word('--cf', '-', name)}\\b`),
});

// The middle dot and the marks that look like it, by code point, so none of them is typed here.
const DOTS = [0xb7, 0x387, 0x2022, 0x2027, 0x2219, 0x22c5, 0x30fb, 0xff65];
const hex = DOTS.map((code) => code.toString(16));
const either = (values) => `(?:${values.join('|')})`;

// Every way to write one without typing it: an HTML entity (named or numbered), a script or CSS escape, a percent
// escape, and a character made from its number.
const SPELT = [
  `&${either([word('mid', 'dot'), word('center', 'dot'), word('bull', '(?:et)?'), 'sdot'])};`,
  `&#0*${either(DOTS)};`,
  `&#x0*${either(hex)};`,
  `\\\\u(?:\\{0*${either(hex)}\\}|${either(hex.map((h) => h.padStart(4, '0')))})`,
  `\\\\x${either([word('b', '7')])}`,
  `\\\\0{0,4}${either(hex)}(?![0-9a-f])`,
  `%c2%${word('b', '7')}`,
  `from(?:CharCode|CodePoint)\\([^)]*\\b${either([...DOTS, ...hex.map((h) => `0x0*${h}`)])}\\b`,
].join('|');

const RULES = [
  // A middle dot belongs only inside a word, as in a film's own title: a letter on each side.
  {
    rule: 'a middle dot as a separator',
    pattern: new RegExp(
      `(?<!\\p{L})[${String.fromCodePoint(...DOTS)}]|[${String.fromCodePoint(...DOTS)}](?!\\p{L})`,
      'u',
    ),
  },
  { rule: 'a spelt-out middle dot', pattern: new RegExp(SPELT, 'i') },
  {
    // Any way of asking for capitals: a declaration, a style object, a JSX attribute or a condition.
    rule: 'capitals styling',
    pattern: new RegExp(word('text-?', 'transform\\s*[:=][^;\\n]*', 'upper', 'case'), 'i'),
  },
  removed(word('am', 'ber')),
  removed(word('on-', 'amber')),
  removed(word('du', 'st')),
  removed(word('o', 'k')),
  removed(word('font-', 'mono')),
  removed(word('radius-', 'pill')),
  { rule: 'a retired serif', pattern: new RegExp(word('instrument', '[ -]serif'), 'i') },
  { rule: 'a retired fixed-width font', pattern: new RegExp(word('ibm', '[ -]plex'), 'i') },
  {
    rule: 'the retired sans font',
    pattern: new RegExp(
      [
        `fontsource(-variable)?/${INTER.toLowerCase()}\\b`,
        `['"]${INTER}( Variable)?['"]`,
        `\\b${INTER}( Variable)?\\s*,\\s*(system-ui|-apple-system|sans-serif)`,
        declaring(INTER),
      ].join('|'),
    ),
  },
  {
    rule: 'a fixed-width face',
    pattern: new RegExp(`${word('[Mm]ono', 'space')}|${declaring(FIXED_FACES)}`),
  },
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

/** The variables a file declares (in a rule or a style object) or sets at run time. */
const declared = (text) =>
  [...text.matchAll(/(?:(--cf-[a-z0-9-]+)['"]?\s*:|setProperty\(\s*['"](--cf-[a-z0-9-]+))/g)].map(
    (match) => match[1] ?? match[2],
  );

/** Every use of a variable that nothing declares, as "path:line: name". */
function undeclared(path, text, known) {
  return text
    .split('\n')
    .flatMap((line, at) =>
      [...line.matchAll(/var\(\s*(--cf-[a-z0-9-]*[a-z0-9])\s*[,)]/g)]
        .filter(([, name]) => !known.has(name))
        .map(([, name]) => `${path}:${at + 1}: ${name}`),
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
    ['capitals styling', word('  text-transform: ', 'upp', 'ercase;')],
    ['capitals styling', word("  style={{ textTransform: '", 'upp', "ercase' }}")],
    ['capitals styling', word('  <text textTransform="', 'upp', 'ercase">')],
    ['capitals styling', word("  textTransform: on ? '", 'upp', "ercase' : 'none',")],
    [`the removed token ${word('am', 'ber')}`, word('  color: var(--cf-', 'amber);')],
    [`the removed token ${word('on-', 'amber')}`, word('  color: var(--cf-on-', 'amber);')],
    [`the removed token ${word('du', 'st')}`, word('  fill: var(--cf-', 'dust);')],
    [`the removed token ${word('o', 'k')}`, word('  color: var(--cf-', 'ok);')],
    [`the removed token ${word('font-', 'mono')}`, word('  font-family: var(--cf-font-', 'mono);')],
    [
      `the removed token ${word('radius-', 'pill')}`,
      word('  border-radius: var(--cf-radius-', 'pill);'),
    ],
    ['a retired serif', word("import '@fontsource/instrument-", "serif/400.css';")],
    ['a retired serif', word("  font-family: 'Instrument ", "Serif', serif;")],
    ['a retired fixed-width font', word("  font-family: 'IBM ", "Plex Mono';")],
    ['the retired sans font', `import '@fontsource/${INTER.toLowerCase()}/400.css';`],
    ['the retired sans font', `  --cf-font-ui: ${INTER}, system-ui;`],
    ['the retired sans font', `  fontFamily="${INTER}"`],
    ['the retired sans font', `  font-family: ${INTER};`],
    ['the retired sans font', `import '@fontsource-variable/${INTER.toLowerCase()}';`],
    ['the retired sans font', `  --cf-font-ui: '${INTER} Variable';`],
    ['the retired sans font', `  font: 500 14px ${INTER};`],
    ['a fixed-width face', word('  font-family: ui-mono', 'space;')],
    ['a fixed-width face', word('  font: 13px Men', 'lo;')],
    ['a fixed-width face', word("  fontFamily: 'Cour", "ier New',")],
  ])('names the file and line of %s', (rule, line) => {
    expect(violations('a.css', `.a {\n${line}\n}`)).toEqual([`a.css:2: ${rule}`]);
  });

  const DOT = String.fromCodePoint(...DOTS.slice(0, 1));
  const BULLET = String.fromCodePoint(DOTS[2]);
  const separator = 'a middle dot as a separator';
  const spelt = 'a spelt-out middle dot';

  it.each([
    [separator, `  return parts.join(' ${DOT} ');`],
    [separator, `  <p>{year} ${DOT} {director}</p>`],
    [separator, '  const line = `${title}' + DOT + '${year}`;'],
    [separator, `${DOT} a list item`],
    [separator, `  a list item ${DOT}`],
    [separator, `  'a ${DOT}b'`],
    [separator, `  'a${DOT} b'`],
    [separator, `  '1${DOT}5'`],
    [separator, `  .x::after { content: '${DOT}'; }`],
    [separator, `  // "Heat ${DOT} 1995"`],
    [separator, `  "label": "4K ${BULLET} HDR"`],
    [separator, `  'x ${String.fromCodePoint(DOTS[4])} y'`],
    [spelt, word('  <span>&', 'middot;</span>')],
    [spelt, word('  <span>Snap&', 'middot;on</span>')],
    [spelt, word('  <span>&', 'centerdot;</span>')],
    [spelt, word('  <span>&', 'CenterDot;</span>')],
    [spelt, word('  <span>&', 'bull;</span>')],
    [spelt, word('  <span>&#', '183;</span>')],
    [spelt, word('  <span>&#x', 'B7;</span>')],
    [spelt, word("  const sep = '\\u", "00b7';")],
    [spelt, word("  const sep = '\\u", "00B7';")],
    [spelt, word("  const sep = '\\u", "{b7}';")],
    [spelt, word("  const sep = '\\u", "2022';")],
    [spelt, word("  const sep = '\\x", "b7';")],
    [spelt, word("  content: '\\", "00b7';")],
    [spelt, word("  content: '\\", "b7';")],
    [spelt, word("  content: '\\", "2022';")],
    [spelt, word('  <a href="?q=a%C2%', 'B7b">')],
    [spelt, word('  String.fromChar', 'Code(183)')],
    [spelt, word('  String.fromChar', 'Code(32, 0xB7, 32)')],
    [spelt, word('  String.fromCode', 'Point(0x00b7)')],
  ])('names the file and line of %s: %s', (rule, line) => {
    expect(violations('a.test.jsx', `const a = 1;\n${line}\n`)).toEqual([`a.test.jsx:2: ${rule}`]);
  });

  it('allows a middle dot inside a word, as in a film title, and ordinary escapes and numbers', () => {
    const text = [
      `  [201, 'WALL${DOT}E', 2008],`,
      `  'Paral${DOT}lel', 'é${DOT}É'`,
      '  const gap = 183;',
      "  const nbsp = '\\u00a0';",
      '  String.fromCharCode(65, 1830);',
      '  <span>&amp;&#1830;</span>',
    ].join('\n');
    expect(violations('a.js', text)).toEqual([]);
  });

  it('finds no variable under src that nothing declares', () => {
    const texts = sourceFiles().map((file) => [
      join('src', relative(SRC, file)),
      readFileSync(file, 'utf8'),
    ]);
    const known = new Set(
      texts.filter(([path]) => !path.includes('.test.')).flatMap(([, text]) => declared(text)),
    );
    expect(known).toContain('--cf-bg');
    expect(texts.flatMap(([path, text]) => undeclared(path, text, known))).toEqual([]);
  });

  it('names the file and line of a variable that nothing declares', () => {
    const name = word('--cf-', 'nowhere');
    const text = `.a {\n  color: var(--cf-bg);\n  border-color: var(${name}, red);\n}`;
    const known = new Set(declared(':root { --cf-bg: #000; }'));
    expect(undeclared('a.css', text, known)).toEqual([`a.css:3: ${name}`]);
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
