// scripts/replay/short-buffer.mjs: the plugin that builds the player with the short buffer on, for the replay only.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'node:test';
import { ENGINE_FILE, shortBufferPlugin, turnOnShortBuffer } from '../../replay/short-buffer.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ENGINE = join(HERE, '..', '..', '..', 'frontend', ENGINE_FILE);
const SOURCE = ['export function startHlsJs({', '  heldUpgrade = true,', '  shortBuffer = false,', '  gearMemory = null,', '}) {}'].join('\n');

describe('turnOnShortBuffer', () => {
  test('changes the one default from false to true and nothing else', () => {
    assert.equal(turnOnShortBuffer(SOURCE), SOURCE.replace('shortBuffer = false,', 'shortBuffer = true,'));
  });

  test('refuses an engine with no such default, so a run never goes on with the option off', () => {
    assert.throws(() => turnOnShortBuffer('export const x = 1;'), /no single `shortBuffer = false,` default/);
    assert.throws(() => turnOnShortBuffer(SOURCE.replace('false', 'true')), /no single/);
  });

  test('refuses two defaults, and a mention in a comment or a different indent is not a default', () => {
    assert.throws(() => turnOnShortBuffer(`${SOURCE}\n${SOURCE}`), /no single/);
    assert.throws(() => turnOnShortBuffer(' * `shortBuffer = false,` in a comment\n    shortBuffer = false,'), /no single/);
  });

  test('the engine in this checkout has its default as the pattern expects (a rename there fails here, not a run)', () => {
    const code = readFileSync(ENGINE, 'utf8');
    const changed = turnOnShortBuffer(code);
    assert.equal(changed.split('\n').length, code.split('\n').length);
    assert.match(changed, /^ {2}shortBuffer = true,$/m);
  });
});

describe('shortBufferPlugin', () => {
  const plugin = shortBufferPlugin();

  test('runs before the others, and changes the engine file only, by its path with or without a query', () => {
    assert.equal(plugin.enforce, 'pre');
    const path = join('/app', ENGINE_FILE);
    assert.deepEqual(plugin.transform(SOURCE, path), { code: turnOnShortBuffer(SOURCE), map: null });
    assert.deepEqual(plugin.transform(SOURCE, `${path}?v=1`), { code: turnOnShortBuffer(SOURCE), map: null });
    assert.equal(plugin.transform(SOURCE, join('/app', 'src', 'player', 'other.js')), null);
    assert.equal(plugin.transform(SOURCE, join('/app', 'src', 'player', 'hlsjsEngine.js.test.js')), null);
  });
});
