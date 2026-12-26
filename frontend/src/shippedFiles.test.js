// The files the browser and the home screen take as they are: they carry the mark, not a retired colour.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path) => readFileSync(join(ROOT, path), 'utf8');
/** Every colour written in a text, upper case. */
const colours = (text) => [
  ...new Set((text.match(/#[0-9a-f]{3,8}\b|rgba?\([^)]*\)/gi) ?? []).map((c) => c.toUpperCase())),
];

describe('the shipped files', () => {
  it('draws the favicon in the page black and white only', () => {
    expect(colours(read('public/favicon.svg')).sort()).toEqual(['#0B0B0C', '#FFFFFF']);
  });

  it('gives the manifest and the page the same black', () => {
    expect(colours(read('public/manifest.webmanifest'))).toEqual(['#0B0B0C']);
    expect(colours(read('index.html'))).toEqual(['#0B0B0C']);
  });
});
