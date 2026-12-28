// The tiers are literal media queries, so nothing but this keeps the stylesheets on them (state/tiers.js).
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { allowedQueries } from '../state/tiers.js';

const ALLOWED = new Set(allowedQueries());

/** The `@media` queries of a stylesheet that mention a width or a height and are not one of the tiers'. */
function badQueries(css) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  return [...text.matchAll(/@media\s+([^{]+)\{/g)]
    .map(([, query]) => query.replace(/\s+/g, ' ').trim())
    .filter((query) => /width|height/.test(query) && !ALLOWED.has(query));
}

/** A width or height query written out in a script, where `QUERIES` belongs. */
const LITERAL =
  /\(\s*(?:(?:min|max)-(?:device-)?(?:width|height)\s*:|(?:width|height)\s*[<>=]+\s*\d+px)/;

const files = (folder, pattern) =>
  readdirSync(folder, { recursive: true })
    .filter((name) => pattern.test(name))
    .map((name) => `${folder}/${name}`);

describe('the checker', () => {
  it.each([
    '(max-width: 600px)',
    '(min-width: 1024px)',
    '(min-width: 441px) and (max-width: 999px)',
    '(width < 500px)',
    'screen and (max-width: 440px)',
  ])('refuses %s', (query) => {
    expect(badQueries(`@media ${query} {\n  a {\n    color: red;\n  }\n}`)).toEqual([query]);
  });

  it('passes the tiers, and queries that measure nothing', () => {
    const css = [
      '(max-width: 440px)',
      '(min-width: 441px)\n  and (max-height: 500px)',
      '(hover: none)',
      '(prefers-reduced-motion: reduce)',
      '(orientation: portrait)',
    ]
      .map((query) => `@media ${query} {\n}`)
      .join('\n');
    expect(
      badQueries(`/* @media (max-width: 1px) { */\n${css}\n@container (max-width: 2px) {}`),
    ).toEqual([]);
  });

  it('sees a query written out in a script', () => {
    expect("matchMedia('(max-width: 600px)')").toMatch(LITERAL);
    expect("matchMedia('(width <= 600px)')").toMatch(LITERAL);
    expect("style={{ maxWidth: 600 }}; matchMedia('(hover: none)')").not.toMatch(LITERAL);
    expect('if (!width || (height < rungHeight)) return null;').not.toMatch(LITERAL);
  });
});

describe('the app', () => {
  const sheets = files('src/styles', /\.css$/);
  const scripts = files('src', /(?<!\.test)\.jsx?$/).filter(
    (name) => !name.startsWith('src/test/') && name !== 'src/state/tiers.js',
  );

  it('has stylesheets and scripts to check', () => {
    expect(sheets).toContain('src/styles/browse.css');
    expect(scripts).toContain('src/components/usePhoneLayout.js');
  });

  it.each(sheets)('keeps %s on the tiers', (name) => {
    expect(badQueries(readFileSync(name, 'utf8'))).toEqual([]);
  });

  it('writes no width or height query outside state/tiers.js', () => {
    expect(scripts.filter((name) => LITERAL.test(readFileSync(name, 'utf8')))).toEqual([]);
  });
});
