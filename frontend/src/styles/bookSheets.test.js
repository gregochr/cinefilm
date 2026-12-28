// What opens over a book-folded page: its rules hang on the attribute the posture writes, so nothing changes flat or
// in a laptop fold. What they do is measured in e2e/bookSheets.spec.js.
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { declarations, keysOnlyIn } from '../test/cssRules.js';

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

const parse = (file) => {
  const parsed = new CSSStyleSheet();
  parsed.replaceSync(readFileSync(`src/styles/${file}`, 'utf8'));
  return [...parsed.cssRules];
};

/** The dialogs' selectors, under the name the phone's rules give them. */
const dialogs = (rules) =>
  declarations(rules, (selector) => {
    const bare = selector
      .replace(/^html\[data-segments=['"]book['"]\] /, '')
      .replace(/^\.ee__dialog (?!\.btn)/, '');
    return /^\.(ee($|[ _:])|sp__|fixmatch|subs__cue|fix__|action-hint)/.test(bare) ? bare : null;
  });

/** What a phone's rules under these media queries say of the dialogs, in main.jsx's order. */
const phoneUnder = (...queries) =>
  dialogs(
    ['browse.css', 'editeditions.css', 'subtitles.css']
      .flatMap(parse)
      .filter((rule) => queries.includes(rule.media?.mediaText))
      .flatMap((media) => [...media.cssRules]),
  );

const oneSided = (one, other) =>
  keysOnlyIn(one, other)
    .map((key) => `${key}: ${one.get(key)}`.replace(/\s+/g, ' '))
    .sort();

/** Where the two differ: each side's own declarations, and those both make with another value. */
const differences = (phone, book) => ({
  phoneOnly: oneSided(phone, book),
  bookOnly: oneSided(book, phone),
  changed: [...book]
    .filter(([key, value]) => phone.has(key) && phone.get(key) !== value)
    .map(([key, value]) => `${key}: ${phone.get(key)} -> ${value}`.replace(/\s+/g, ' '))
    .sort(),
});

// The half is narrow while the window is not, so these are a copy of the phone's rules: this is what keeps it one, in
// the states the layout check does not open too. Every way the two differ is listed.
it('lays the dialogs out as their phone rules do', () => {
  const rules = parse('bookSheets.css');
  // The top-level rules and the container query's.
  const book = dialogs(rulesOf(rules.filter((rule) => !rule.media)));
  const phone = phoneUnder('(max-width: 440px)', '(max-width: 360px)');
  expect(differences(phone, book)).toEqual({
    // Left to the phone: what the half gets anyway (a grid or a column stretches its items, the half is under the
    // hint's widest, the dialog fills its side and so casts no shadow), rows that no dialog has, and what the
    // container query of editeditions.css already does.
    phoneOnly: [
      '.action-hint .btn width: 100%',
      '.action-hint margin-left: 0px',
      '.action-hint max-width: none',
      '.action-hint--line align-items: stretch',
      '.action-hint--line margin-left: 0px',
      '.action-hint--line max-width: none',
      '.action-hint--line width: 100%',
      '.action-hint--row align-items: stretch',
      '.action-hint--row margin-left: 0px',
      '.action-hint--row max-width: none',
      '.action-hint--row width: 100%',
      '.action-hint__text--row text-align-all: left',
      '.action-hint__text--row text-align-last: auto',
      '.ee padding-bottom: 0px',
      '.ee padding-left: 0px',
      '.ee padding-right: 0px',
      '.ee padding-top: 0px',
      '.ee__dialog box-shadow-blur: 0px',
      '.ee__dialog box-shadow-color: transparent',
      '.ee__dialog box-shadow-offset: none',
      '.ee__dialog box-shadow-position: outset',
      '.ee__dialog box-shadow-spread: 0px',
      '.ee__not-cell padding-top: 0px',
      '.fix__actions align-items: stretch',
      '.fix__actions flex-direction: column',
      '.fix__forced align-items: stretch',
      '.sp__choose width: 100%',
    ],
    // The fold's own: the dialog's place, and what a half narrower than any phone needs.
    bookOnly: [
      '.ee padding: 0 0 0 var(--cf-fold-right)',
      '.ee__edition-name overflow-wrap: anywhere',
      '.ee__foot-buttons flex-wrap: wrap',
      '.ee__group-name overflow-wrap: anywhere',
      '.ee__title > * overflow-wrap: anywhere',
      '.fixmatch__text overflow-wrap: anywhere',
    ],
    // 16px at the fold's side, the inset under the buttons; the title is not cut, so it need not be 18px.
    changed: [
      '.ee__body padding: 16px var(--cf-edge-right) 24px var(--cf-edge-left) -> 16px var(--cf-edge-right) 24px 16px',
      '.ee__footer padding: 12px var(--cf-edge-right) 30px var(--cf-edge-left) -> 12px var(--cf-edge-right) max(30px, calc(env(safe-area-inset-bottom) + 8px)) 16px',
      '.ee__header padding: max(56px, calc(env(safe-area-inset-top) + 8px)) var(--cf-edge-right) 14px var(--cf-edge-left) -> max(56px, calc(env(safe-area-inset-top) + 8px)) var(--cf-edge-right) 14px 16px',
      '.ee__title font-size: 18px -> 22px',
    ],
  });
});

it('closes them up in a short window as a short phone does', () => {
  const short = parse('bookSheets.css')
    .filter((rule) => rule.media?.mediaText === '(max-height: 500px)')
    .flatMap((media) => [...media.cssRules]);
  const phone = phoneUnder('(max-height: 500px)', '(max-width: 440px) and (max-height: 500px)');
  expect(differences(phone, dialogs(short))).toEqual({
    // The body keeps its tall sides.
    phoneOnly: [
      '.ee__body padding-inline-end: 20px',
      '.ee__body padding-inline-start: 20px',
      '.ee__body padding-inline: max(20px, var(--cf-edge-left)) max(20px, var(--cf-edge-right))',
      '.ee__footer padding-bottom: 10px',
      '.ee__footer padding-left: 20px',
      '.ee__footer padding-right: 20px',
      '.ee__footer padding-top: 10px',
      '.ee__header padding-bottom: 8px',
      '.ee__header padding-left: 20px',
      '.ee__header padding-right: 20px',
      '.ee__header padding-top: 12px',
    ],
    bookOnly: ['.ee__footer column-gap: 6px', '.ee__footer row-gap: 6px'],
    changed: [
      '.ee__footer padding: 10px max(20px, var(--cf-edge-right)) 10px max(20px, var(--cf-edge-left)) -> 10px var(--cf-edge-right) max(10px, env(safe-area-inset-bottom)) 16px',
      '.ee__header padding: max(12px, calc(env(safe-area-inset-top) + 8px)) max(20px, var(--cf-edge-right)) 8px max(20px, var(--cf-edge-left)) -> max(12px, calc(env(safe-area-inset-top) + 8px)) var(--cf-edge-right) 8px 16px',
    ],
  });
});
