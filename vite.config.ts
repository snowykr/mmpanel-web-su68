import { defineConfig } from 'vite';

// SU68 Studio lives in web/ and imports the device library from protocol/.
// Relative base so web/dist can be served from any path. The dependency cache
// sits under the Vite root (web/node_modules/.vite), so pre-bundled modules keep
// their /node_modules/.vite/deps/ URLs, which tests/browser/ looks up.
export default defineConfig({
  root: 'web',
  base: './',
  cacheDir: 'node_modules/.vite',
  build: { outDir: 'dist', emptyOutDir: true },
});
