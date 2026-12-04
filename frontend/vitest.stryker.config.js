import { defineConfig, mergeConfig } from 'vitest/config';
import viteConfig from './vite.config.js';

// The weekly Stryker run only (stryker.config.mjs): its instrumentation makes tests several times slower, so the
// test, hook and async-wait limits are longer here. The normal suite (`npm test`, CI) keeps vite.config.js as it is.
export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      testTimeout: 30000,
      hookTimeout: 30000,
      setupFiles: ['./src/test/strykerSetup.js'],
    },
  }),
);
