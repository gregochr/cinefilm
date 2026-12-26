import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The Ambient look on Christmas films and the dialogs (ambient-restyle-plan.md, A3) has no lines: what the stylesheets
// declare is checked, as jsdom cannot lay them out.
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

// Fix match's own rules live in browse.css, among every other screen's.
const all = [
  ...SHEETS.flatMap(blocks),
  ...blocks('browse.css').filter(({ selector }) => selector.startsWith('.fixmatch')),
];

// A field in error is the one thing these draw a line round (editeditions.css says why).
const ERROR_BORDER = '2px solid var(--cf-problem)';
const isErrorField = (selector) => /^\.ee__select--bad,\s*\.ee__input--bad$/.test(selector);

describe('Christmas films and dialog stylesheets', () => {
  // A guard over the source, like themeGuard.test.js: it keeps a line from coming back. It is not a test of behaviour;
  // focus rings and forced colours are looked at in a browser.
  it('draws no hairline, dashed line or outline round anything but a field in error', () => {
    const allowed = ['0', 'none', 'transparent', '1px solid transparent'];
    const lines = all.flatMap(({ file, selector, declarations }) =>
      declarations
        .filter(
          ([property, value]) =>
            /^border(-(top|right|bottom|left))?(-(color|width|style))?$/.test(property) &&
            !allowed.includes(value) &&
            !(value === ERROR_BORDER && isErrorField(selector)),
        )
        .map(([property, value]) => `${file} ${selector} { ${property}: ${value} }`),
    );
    expect(all.map(({ selector }) => selector)).toContain('.fixmatch__input');
    expect(lines).toEqual([]);
  });
});

// The same for what the screen phases left from the old look (Z0): the film page's pickers and their phone rows, the
// player's panel, the search footer, the phone's tab bar and the sign-in field.
const TIDIED = {
  'base.css': ['.picker', '.picker--inert', '.tabbar', '.signin__input'],
  'detail.css': ['.settings', '.settings .field', '.settings .picker', '.settings .picker--inert'],
  'player.css': ['.menu__footer', '.menu__item--action', '.menu__timing', '.menu__empty'],
  'search.css': ['.search-footer'],
};

describe('pickers, player panel, search footer, tab bar and sign-in stylesheets', () => {
  // A clear border is allowed: it is what gives a field or a group its edge in forced colours.
  it('draw no hairline or dashed line', () => {
    const seen = new Set();
    const lines = Object.entries(TIDIED).flatMap(([file, selectors]) =>
      blocks(file)
        .filter(({ selector }) => selector.split(/,\s*/).some((one) => selectors.includes(one)))
        .flatMap(({ selector, declarations }) => {
          selector.split(/,\s*/).forEach((one) => seen.add(`${file} ${one}`));
          return declarations
            .filter(
              ([property, value]) =>
                /^border(-(top|right|bottom|left))?(-(color|width|style))?$/.test(property) &&
                !['0', 'none', '1px solid transparent'].includes(value),
            )
            .map(([property, value]) => `${file} ${selector} { ${property}: ${value} }`);
        }),
    );
    // Every selector is still there to be looked at.
    expect([...seen]).toEqual(
      expect.arrayContaining(
        Object.entries(TIDIED).flatMap(([file, all]) => all.map((one) => `${file} ${one}`)),
      ),
    );
    expect(lines).toEqual([]);
  });
});

describe('film page settings on a phone', () => {
  // A guard over the source: jsdom lays nothing out, so how much of a value shows is looked at in a browser.
  it('give the value all the room its label leaves, capped by nothing', () => {
    const settings = blocks('detail.css').filter(({ selector }) =>
      selector.startsWith('.settings '),
    );
    const all = settings.flatMap(({ selector, declarations }) =>
      declarations.map(([property, value]) => `${selector} { ${property}: ${value} }`),
    );
    expect(all).toContain('.settings .field { grid-template-columns: auto minmax(0, 1fr) }');
    expect(all).toContain('.settings .settings__fix { grid-column: 1 / -1 }');
    expect(all.filter((line) => line.includes('max-width'))).toEqual([]);
  });
});
