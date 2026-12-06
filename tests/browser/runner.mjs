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
  server = await createServer({ configFile: path.join(root, 'vite.config.ts'), server: { host: '127.0.0.1', port: 0, strictPort: false }, logLevel: 'warn' });
  await server.listen();
  const { port } = server.httpServer.address();
  url = `http://127.0.0.1:${port}/`;
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  await server?.close();
});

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
          goto: href => raw.goto(href),
          url: async () => raw.url(),
          evaluate: (fn, arg) => raw.evaluate(fn, arg),
          cdp: (method, params) => cdp.send(method, params),
        };
        // Checks that take only the page expect Studio to be open already.
        if (check.length < 2) await raw.goto(url);
        await check(page, url);
      } finally {
        await context.close();
      }
    });
  }
}
