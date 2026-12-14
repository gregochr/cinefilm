// Vite's config for the replay build with the short buffer on (drive.mjs, `--short-buffer`): the app's own config and
// one plugin more (short-buffer.mjs). Loaded by `vite build --config`, never by the app.
import { shortBufferPlugin } from './short-buffer.mjs';

const { default: app } = await import('../../frontend/vite.config.js');

export default { ...app, plugins: [...app.plugins, shortBufferPlugin()] };
