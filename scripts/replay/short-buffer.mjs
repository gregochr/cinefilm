// Turns the player's short-buffer option on for a replay build (short-buffer-plan.md: "the proof runs on a branch that
// sets it on and is never merged"). The option is an engine argument no caller sets, so the rig builds the app with a
// Vite plugin that changes its default in `hlsjsEngine.js` from false to true, in memory, and never touches the file.
// A build whose engine has no such default fails, so a run called "short buffer" can never quietly run with it off.
import { join } from 'node:path';

/** The engine file whose default is changed, as the end of its path. */
export const ENGINE_FILE = join('src', 'player', 'hlsjsEngine.js');

const DEFAULT_OFF = /^( {2}shortBuffer = )false(,)$/gm;

/** The engine's source with `shortBuffer` defaulting to true. Throws unless its one default is found as `shortBuffer = false,`. */
export function turnOnShortBuffer(code) {
  const found = code.match(DEFAULT_OFF);
  if (found === null || found.length !== 1) {
    throw new Error('the engine has no single `shortBuffer = false,` default to turn on (is short buffer S2 in this checkout?)');
  }
  return code.replace(DEFAULT_OFF, '$1true$2');
}

/** The Vite plugin: changes the engine's source as it is loaded for the build. */
export function shortBufferPlugin() {
  return {
    name: 'replay-short-buffer-on',
    enforce: 'pre',
    transform(code, id) {
      const path = id.split('?')[0];
      return path.endsWith(ENGINE_FILE) ? { code: turnOnShortBuffer(code), map: null } : null;
    },
  };
}
