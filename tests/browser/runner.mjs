// Runs every exported check of tests/browser/*.browser.mjs in headless Chromium
// against the SU68 Studio Vite dev server. Checks that use a keyboard install
// the simulated SU68 (tests/fixtures/fake-su68-hid.mjs) before navigation. Each
// check gets a fresh browser context, which holds no WebHID permission, and
// nothing answers a chooser, so a real keyboard is never reachable from here.
// Run with `npm run test:browser`.
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const root = path.resolve(import.meta.dirname, '..', '..');
const files = readdirSync(import.meta.dirname).filter(name => name.endsWith('.browser.mjs')).sort();
let server, browser, url;

before(async () => {
  // No file watching and no HMR: on macOS the watcher can report a source change made just before
  // the server started, and Vite then reloads the page in the middle of a check ("Execution context
  // was destroyed").
  server = await createServer({ configFile: path.join(root, 'vite.config.ts'),
    server: { host: '127.0.0.1', port: 0, strictPort: false, watch: null, hmr: false }, logLevel: 'warn' });
  await server.listen();
  const { port } = server.httpServer.address();
  url = `http://127.0.0.1:${port}/`;
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  await server?.close();
});

// Auto-save and automatic reads are on by default in Studio. The checks drive each save and read
// themselves, so both are off for every page unless the check asks for them in its own URL.
function autoSaveOff(href) {
  const target = new URL(href);
  if (!target.searchParams.has('autosave')) target.searchParams.set('autosave', '0');
  if (!target.searchParams.has('autoread')) target.searchParams.set('autoread', '0');
  return target.href;
}

for (const file of files) {
  const checks = Object.entries(await import(path.join(import.meta.dirname, file))).filter(([, value]) => typeof value === 'function');
  for (const [name, check] of checks) {
    test(`${file} ${name}`, { timeout: 180_000 }, async () => {
      const context = await browser.newContext();
      try {
        const raw = await context.newPage();
        const cdp = await context.newCDPSession(raw);
        // Scripts added through Page.addScriptToEvaluateOnNewDocument on this
        // session run only after Page.enable.
        await cdp.send('Page.enable');
        const page = {
          goto: href => raw.goto(autoSaveOff(href)),
          url: async () => raw.url(),
          evaluate: (fn, arg) => raw.evaluate(fn, arg),
          cdp: (method, params) => cdp.send(method, params),
        };
        // Checks that take only the page expect Studio to be open already.
        if (check.length < 2) await raw.goto(autoSaveOff(url));
        await check(page, url);
      } finally {
        await context.close();
      }
    });
  }
}
