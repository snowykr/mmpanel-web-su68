import assert from 'node:assert/strict';
import { bases } from '../fixtures/j2w68-hardware.mjs';
import { auxLighting } from '../fixtures/j2w68-aux-lighting.mjs';
import { createFakeSu68 } from '../fixtures/fake-su68-hid.mjs';

// Keymap's Fn map: MMPanel's Fn legend on Studio's board and its three-column list, with
// the state read from the keyboard (simulated SU68, `?autoread=1`). No hardware.
// The tab sends nothing; after a verified Back Light write elsewhere, Fn + Tab shows it off.
export async function verifyFnMap(page, url) {
  const origin = new URL(url).origin;
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  function installMock(origin, createFake, images, aux) {
    if (location.origin !== origin) return;
    const fake = createFake({
      pages: { 0x01: images.devInit, 0x19: images.magBank, 0x1a: images.magBank, 0x1b: images.magBank,
        0x06: images.mb, 0x11: images.lightCfg, 0x0f: images.g24, 0x0d: images.combo, 0x07: aux.mixTop, 0x08: aux.mixEnter },
    });
    Object.defineProperty(navigator, 'hid', { value: fake.hid });
    window.su68Fake = fake;
  }
  await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  const script = await page.cdp('Page.addScriptToEvaluateOnNewDocument', {
    source: `(${installMock.toString()})(${JSON.stringify(origin)}, ${createFakeSu68.toString()}, ${JSON.stringify(bases)}, ${JSON.stringify(auxLighting)});`,
  });
  try {
    const target = new URL(url);
    target.searchParams.set('debug', '0');
    target.searchParams.set('autoread', '1');
    await page.goto(target.href);
    const result = await page.evaluate(async () => {
      const fake = window.su68Fake;
      if (!fake) throw Error('Mock was not installed; stopping before UI interaction');
      const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
      const poll = async (label, read, tries = 400) => {
        for (let i = 0; i < tries; i++) {
          const found = read();
          if (found) return found;
          await wait(50);
        }
        throw Error(`Missing ${label}`);
      };
      const status = label => [...document.querySelectorAll('.status-item')]
        .find(item => item.querySelector('.status-label')?.textContent.trim().toLowerCase() === label)?.querySelector('.status-value')?.textContent.trim();
      const idle = () => status('su68') !== 'Working…';
      const nav = name => [...document.querySelectorAll('nav button, .sidebar button')].find(el => el.textContent.trim().endsWith(name));
      await poll('the read on open', () => status('firmware') === '1.5.7' && idle());
      const openFnMap = async () => {
        (await poll('Keymap', () => nav('Keymap'))).click();
        (await poll('Fn map tab', () => document.querySelector('[role="tab"][data-tab="fnmap"]'))).click();
        return poll('the Fn list', () => document.querySelector('.fn-list'));
      };
      await openFnMap();
      const requests = fake.log.requests.length;
      const cells = [...document.querySelectorAll('.fn-board [role="img"]')];
      const cell = name => cells.find(el => el.getAttribute('aria-label').startsWith(`${name}:`));
      const columns = [...document.querySelectorAll('.fn-list ul')].map(ul => [...ul.querySelectorAll('li')]
        .map(li => `${li.querySelector('kbd').textContent} = ${li.querySelector('.fn-name').textContent}${li.querySelector('.fn-state') ? ` (${li.querySelector('.fn-state').textContent})` : ''}`));
      const before = {
        cells: cells.length,
        rst: cell('Fn + O').getAttribute('aria-label'),
        layer1: [cell('Fn + Right Alt + V').getAttribute('aria-label'), cell('Fn + Right Alt + V').classList.contains('fn-on')],
        tabOn: cell('Fn + Tab').classList.contains('fn-on'),
        tested: [...document.querySelectorAll('.fn-list .fn-tested')].length,
        columns,
      };
      await wait(500);
      const requestsWhileShown = fake.log.requests.length - requests;
      // Back Light off through Lighting (a verified write), then the Fn map again.
      [...document.querySelectorAll('nav button, .sidebar button')].find(el => el.textContent.trim().endsWith('Lighting')).click();
      (await poll('Back Light switch', () => document.querySelector('[role="switch"][aria-label="Back Light"]:not([disabled])'))).click();
      await poll('the write', () => fake.log.writes.length === 1 && idle());
      await openFnMap();
      const tab = [...document.querySelectorAll('.fn-board [role="img"]')].find(el => el.getAttribute('aria-label').startsWith('Fn + Tab:'));
      return { before, requestsWhileShown, after: [tab.getAttribute('aria-label'), tab.classList.contains('fn-on')], writes: fake.log.writes.map(w => w.slice(0, 4)),
        width: document.documentElement.scrollWidth };
    });
    assert.equal(result.before.cells, 48, 'every Fn legend is on the board');
    assert.equal(result.before.rst, 'Fn + O: RST');
    assert.equal(result.requestsWhileShown, 0, 'showing the Fn map reads nothing');
    assert.deepEqual(result.before.layer1, ['Fn + Right Alt + V: Layer1, Active', true], 'layer 1 is active on the simulated keyboard');
    assert.equal(result.before.tabOn, true);
    assert.equal(result.before.tested, 5, 'only the measured combos are marked tested');
    assert.deepEqual(result.before.columns[0].slice(0, 2), ['Tab = Back On/Off (Back Light on)', 'Q = Switch light mode']);
    assert.deepEqual(result.before.columns[1][0], 'O = RST');
    assert.deepEqual(result.before.columns[2].slice(-2), ['Right Alt + M = MAC', 'WIN = WIN Lock (Win lock off)']);
    assert.deepEqual(result.after, ['Fn + Tab: Back On/Off, Back Light off', false], 'the Fn map shows the state after the write');
    assert.deepEqual(result.writes, ['0811'], 'only the Back Light write was sent');
    assert.equal(result.width, 1280, 'no horizontal scroll at 1280 × 720');
    return result;
  } finally {
    await page.cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier: script.identifier });
  }
}
