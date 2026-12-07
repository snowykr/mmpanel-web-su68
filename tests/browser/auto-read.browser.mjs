import assert from 'node:assert/strict';
import { bases } from '../fixtures/j2w68-hardware.mjs';
import { auxLighting } from '../fixtures/j2w68-aux-lighting.mjs';
import { createFakeSu68 } from '../fixtures/fake-su68-hid.mjs';

// Studio reads the keyboard once the user has chosen it in Chrome's chooser,
// without a click on Read keyboard. A simulated SU68
// (tests/fixtures/fake-su68-hid.mjs) is installed before navigation. No hardware.
//
// connect:  "Request HID permission" and nothing else: the top bar shows the
//           firmware and the bank and Read keyboard is enabled again.
//           - exactly one DEV_INFO read;
//           - no settings frame sent.
//           Then the UI Disconnect: no page is read afterwards.
// off:      with `?autoread=0` nothing is read after connecting.
export async function verifyAutoRead(page, url) {
  const connect = await run(page, url, 'connect');
  assert.equal(connect.firmware, '1.5.7', 'the top bar shows the firmware read on connect');
  assert.equal(connect.bank, 'M1', 'the top bar shows the active bank read on connect');
  assert.equal(connect.versionReads, 1, 'DEV_INFO is read once, by the read on connect');
  assert.ok(connect.pagesRead > 0, 'pages are read on connect');
  assert.deepEqual(connect.writes, [], 'reading on connect sends no settings frame');
  assert.deepEqual(connect.afterDisconnect, [connect.pagesRead, 1], 'nothing is read after the UI Disconnect');
  const off = await run(page, url, 'off');
  assert.deepEqual([off.pagesRead, off.versionReads, off.firmware], [0, 0, '—'], '?autoread=0 reads nothing on connect');
  return { connect, off };
}

async function run(page, url, scenario) {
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
  let script;
  try {
    script = await page.cdp('Page.addScriptToEvaluateOnNewDocument', {
      source: `(${installMock.toString()})(${JSON.stringify(origin)}, ${createFakeSu68.toString()}, ${JSON.stringify(bases)}, ${JSON.stringify(auxLighting)});`,
    });
    const target = new URL(url);
    target.searchParams.set('debug', '0');
    if (scenario === 'off') target.searchParams.set('autoread', '0');
    await page.goto(target.href);
    assert.equal(new URL(await page.url()).origin, origin);
    return await page.evaluate(async scenario => {
      const fake = window.su68Fake;
      if (!fake) throw Error('Mock was not installed; stopping before UI interaction');
      const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
      const poll = async (label, read, tries = 400) => {
        for (let i = 0; i < tries; i++) {
          const found = read();
          if (found) return found;
          await wait(50);
        }
        throw Error(`Missing ${label}: ${document.querySelector('[role="alert"]')?.textContent ?? ''}`);
      };
      const button = label => [...document.querySelectorAll('button')].find(el => el.textContent.trim() === label);
      const status = label => [...document.querySelectorAll('.status-item')]
        .find(item => item.querySelector('.status-label')?.textContent.trim().toLowerCase() === label)?.querySelector('.status-value')?.textContent.trim();
      (await poll('Request HID permission', () => button('Request HID permission'))).click();
      await poll('Read keyboard', () => button('Read keyboard'));
      if (scenario === 'off') {
        await wait(800);
        return { pagesRead: fake.log.requests.length, versionReads: fake.log.versionReads, firmware: status('firmware') };
      }
      await poll('the read on connect', () => status('firmware') === '1.5.7' && !button('Read keyboard').disabled);
      const result = { firmware: status('firmware'), bank: status('bank'), versionReads: fake.log.versionReads,
        pagesRead: fake.log.requests.length, writes: [...fake.log.writes] };
      button('Disconnect').click();
      await wait(800);
      return { ...result, afterDisconnect: [fake.log.requests.length, fake.log.versionReads] };
    }, scenario);
  } finally {
    if (script) await page.cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier: script.identifier });
  }
}
