import { defineConfig } from 'vite';

// SU68 Studio lives in web/ and imports the device library from protocol/.
// Relative base so web/dist can be served from any path.
export default defineConfig({
  root: 'web',
  base: './',
  build: { outDir: 'dist', emptyOutDir: true },
});
