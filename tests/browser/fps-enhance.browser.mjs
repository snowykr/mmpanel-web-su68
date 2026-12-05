import assert from 'node:assert/strict';
import { bases } from '../fixtures/j2w68-hardware.mjs';
import { auxLighting } from '../fixtures/j2w68-aux-lighting.mjs';
import { createFakeSu68 } from '../fixtures/fake-su68-hid.mjs';

// Run on a new agent-owned Ego page against the local Studio server at
// 1280 × 720, like verified-writes.browser.mjs. A simulated SU68
// (tests/fixtures/fake-su68-hid.mjs) and its own navigator.hid stand-in are
// installed before navigation; the simulated keyboard reboots on an FPS Enhance
// frame (disconnect after 30 ms, a new device object 300 ms later). No hardware.
//
// applied: set a MixTop colour on E (an unsaved edit), read device settings,
//          ask for FPS Enhance off, check that the confirmation lists the unsaved
//          edit, confirm; Studio must report the reboot as applied, clear the
//          unsaved list and show fps_enhance 0; then set it back on.
// lost:    the keyboard never returns; Studio must report "not confirmed" after
//          one frame and show nothing from the old keyboard.
// performance (verifyPerformanceMode): the same reboot flow for pfm_mode; set
//          Beast (0), check the confirmation and the note, then Eye (1) again.
//          Balance (2) and Energy (3) have no button.
export async function verifyFpsEnhance(page, url) {
  const applied = await run(page, url, 'applied');
  const lost = await run(page, url, 'lost');
  return { applied, lost };
}

export async function verifyPerformanceMode(page, url) {
  return run(page, url, 'performance');
}

async function run(page, url, scenario) {
  const origin = new URL(url).origin;
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  function installMock(origin, createFake, images, aux, scenario) {
    if (location.origin !== origin) return;
    const fake = createFake({
      pages: { 0x01: images.devInit, 0x19: images.magBank, 0x1a: images.magBank, 0x1b: images.magBank,
        0x06: images.mb, 0x11: images.lightCfg, 0x0f: images.g24, 0x0d: images.combo, 0x07: aux.mixTop, 0x08: aux.mixEnter },
    }, { rebootDisconnectMs: 30, rebootReconnectMs: 300, rebootNoReconnect: scenario === 'lost' });
    Object.defineProperty(navigator, 'hid', { value: fake.hid });
    window.su68Fake = fake;
  }

  await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  let script;
  try {
    script = await page.cdp('Page.addScriptToEvaluateOnNewDocument', {
      source: `(${installMock.toString()})(${JSON.stringify(origin)}, ${createFakeSu68.toString()}, ${JSON.stringify(bases)}, ${JSON.stringify(auxLighting)}, ${JSON.stringify(scenario)});`,
    });
    const target = new URL(url);
    target.searchParams.set('debug', '0');
    await page.goto(target.href);
    assert.equal(new URL(await page.url()).origin, origin);
    const result = await page.evaluate(async scenario => {
      const fake = window.su68Fake;
      if (!fake) throw Error('Mock was not installed; stopping before UI interaction');
      const poll = async (label, read, tries = 400) => {
        for (let i = 0; i < tries; i++) {
          const found = read();
          if (found) return found;
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        throw Error(`Missing ${label}: ${document.querySelector('[role="alert"]')?.textContent ?? ''}`);
      };
      const button = label => poll(label, () => [...document.querySelectorAll('button')]
        .find(el => !el.disabled && el.textContent.trim() === label));
      const click = async label => (await button(label)).click();
      const note = text => poll(text, () => [...document.querySelectorAll('[role="status"], [role="alert"]')]
        .find(el => el.textContent.includes(text))?.textContent);
      const unsaved = () => document.querySelector('section[aria-label="Unsaved changes"]')?.textContent ?? '';
      const nav = async name => (await poll(`section ${name}`, () => [...document.querySelectorAll('nav[aria-label="Sections"] button')]
        .find(el => el.textContent.trim().endsWith(name)))).click();
      const tab = async name => (await poll(`tab ${name}`, () => [...document.querySelectorAll('[role="tab"]')]
        .find(el => !el.disabled && el.childNodes[0]?.textContent.trim() === name))).click();
      const text = value => poll(value, () => document.body.textContent.includes(value));
      const notes = [];
      await click('Request HID permission');
      await nav('Lighting');
      await tab('Per-key colours');
      await click('Read per-key lighting');
      await click('Set static colour');
      await note('Static colour on E: verified by complete readback');
      await nav('Device');
      await click('Read device settings');
      if (scenario === 'performance') {
        await note('Performance mode: Eye.');
        const labels = [...document.querySelectorAll('button')].map(el => el.textContent.trim());
        if (labels.some(text => /Balance|Energy/.test(text))) throw Error(`A Balance or Energy button is offered: ${labels}`);
        await click('Switch to Beast');
        notes.push(await note('Reboot the keyboard to switch the performance mode to Beast?'));
        const lost = [...document.querySelectorAll('ul[aria-label="Unsaved edits the reboot discards"] li')].map(li => li.textContent);
        if (!lost.some(text => text.includes('Static colour on E'))) throw Error(`Confirmation does not list the unsaved edit: ${lost}`);
        await click('Reboot and apply');
        notes.push(await note('Performance mode Beast (0): the keyboard saved DEV_INIT and rebooted'));
        await poll('unsaved list cleared', () => unsaved().includes('No unsaved changes recorded'));
        await note('Performance mode: Beast.');
        await click('Switch to Eye');
        await click('Reboot and apply');
        notes.push(await note('Performance mode Eye (1): the keyboard saved DEV_INIT and rebooted'));
        await note('Performance mode: Eye.');
        return { scenario, notes, lost, writes: [...fake.log.writes], reboots: fake.log.reboots,
          opened: fake.device.opened, viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth };
      }
      await note('FPS Enhance: on.');
      await click('Turn FPS Enhance off');
      notes.push(await note('Reboot the keyboard to turn FPS Enhance off?'));
      const lost = [...document.querySelectorAll('ul[aria-label="Unsaved edits the reboot discards"] li')].map(li => li.textContent);
      if (!lost.some(text => text.includes('Static colour on E'))) throw Error(`Confirmation does not list the unsaved edit: ${lost}`);
      await click('Reboot and apply');
      if (scenario === 'lost') {
        notes.push(await note('FPS Enhance 0 was not confirmed'));
        await poll('unsaved list cleared', () => unsaved().includes('No unsaved changes recorded'));
        await note('FPS Enhance: read device settings first.');
      } else {
        notes.push(await note('FPS Enhance 0: the keyboard saved DEV_INIT and rebooted'));
        await poll('unsaved list cleared', () => unsaved().includes('No unsaved changes recorded'));
        await note('FPS Enhance: off.');
        await click('Turn FPS Enhance on');
        await text('No unsaved change is listed in this session.');
        await click('Reboot and apply');
        notes.push(await note('FPS Enhance 1: the keyboard saved DEV_INIT and rebooted'));
        await note('FPS Enhance: on.');
      }
      return { scenario, notes, lost, writes: [...fake.log.writes], reboots: fake.log.reboots,
        opened: fake.device.opened, viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth };
    }, scenario);
    assert.deepEqual(result.viewport, [1280, 720]);
    assert.ok(result.width <= 1280, `no horizontal scroll (${result.width})`);
    assert.equal(result.opened, false);
    assert.equal(result.writes[0], '08080103010101ffff0000000000000000000000');
    if (scenario === 'performance') {
      assert.deepEqual(result.writes.slice(1), [
        '0802050000000100010a01370000010000000000', // DEV as shown, pfm_mode 0 (Beast)
        '0802050000010100010a01370000010000000000', // pfm_mode 1 (Eye)
      ]);
      assert.equal(result.reboots, 2);
      return result;
    }
    assert.equal(result.writes[1], '0802050000010100010a01370000000000000000', 'DEV as shown, fps_enhance 0');
    if (scenario === 'lost') {
      assert.equal(result.writes.length, 2, 'the reboot frame was not resent');
      assert.match(result.notes[1], /not confirmed.*did not come back.*Nothing was retried/);
    } else {
      assert.deepEqual(result.writes.slice(2), ['0802050000010100010a01370000010000000000']);
      assert.equal(result.reboots, 2);
    }
    return result;
  } finally {
    try {
      if (script) await page.cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier: script.identifier });
    } finally { await page.cdp('Emulation.clearDeviceMetricsOverride'); }
  }
}
