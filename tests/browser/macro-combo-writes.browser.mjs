import assert from 'node:assert/strict';
import { bases } from '../fixtures/j2w68-hardware.mjs';
import { createFakeSu68 } from '../fixtures/fake-su68-hid.mjs';

// Run on a new agent-owned Ego page against the local Studio Vite server at
// 1280 × 720, like verified-writes.browser.mjs. A simulated SU68
// (tests/fixtures/fake-su68-hid.mjs) is installed before navigation; a real
// chooser is never reached and no hardware is used.
//
// macro: read the Programming layers, set a two-step macro (A press, A release)
//        on T (row 1, column 5) of layer 1 under Keymap > Macros, save layer 1 (the save reads the
//        steps back from page 0x03), then clear the macro.
// combo: read the Combo slots, set slot 1 to Z+X → G and reset it.
// stray: the keyboard answers the first step frame; Studio must stop after two
//        frames and report "not confirmed".
// gaps:  remap T to the mouse left button, lock and unlock T, reset it; set slot 1
//        to Z+X → G, disable, enable and clear all Combo slots (claude-x-key2 frames).
export async function verifyMacroComboWrites(page, url) {
  const macro = await run(page, url, 'macro');
  const combo = await run(page, url, 'combo');
  const stray = await run(page, url, 'stray');
  const gaps = await run(page, url, 'gaps');
  return { macro, combo, stray, gaps };
}

async function run(page, url, scenario) {
  const origin = new URL(url).origin;
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  function installMock(origin, createFake, images, scenario) {
    if (location.origin !== origin) return;
    let packs = 0;
    const fake = createFake({
      pages: { 0x01: images.devInit, 0x19: images.magBank, 0x1a: images.magBank, 0x1b: images.magBank,
        0x02: images.programming, 0x04: images.programming, 0x13: images.programming,
        0x06: images.mb, 0x11: images.lightCfg, 0x0f: images.g24, 0x0d: images.combo },
    }, {
      onWrite(logical, f) {
        if (scenario === 'stray' && logical[1] === 0x04 && ++packs === 1) return [f.keyReceipt()];
        return undefined;
      },
    });
    Object.defineProperty(navigator, 'hid', { value: Object.assign(new EventTarget(), {
      getDevices: async () => [fake.device],
      requestDevice: async () => { throw Error('Real chooser is not allowed in this fixture'); },
    }) });
    window.su68Fake = fake;
  }

  await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  let script;
  try {
    script = await page.cdp('Page.addScriptToEvaluateOnNewDocument', {
      source: `(${installMock.toString()})(${JSON.stringify(origin)}, ${createFakeSu68.toString()}, ${JSON.stringify(bases)}, ${JSON.stringify(scenario)});`,
    });
    const target = new URL(url);
    target.searchParams.set('debug', '0');
    await page.goto(target.href);
    assert.equal(new URL(await page.url()).origin, origin);
    const result = await page.evaluate(async scenario => {
      const fake = window.su68Fake;
      if (!fake) throw Error('Mock was not installed; stopping before UI interaction');
      const poll = async (label, read) => {
        for (let i = 0; i < 200; i++) {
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
      // A Studio dropdown: open it, then click the option (its list is drawn only while open).
      const select = async (label, optionPrefix) => {
        const combobox = await poll(label, () => [...document.querySelectorAll('.field')]
          .find(el => el.firstElementChild?.textContent === label)?.querySelector('[role="combobox"]:not([disabled])'));
        combobox.click();
        const option = await poll(`${label}: ${optionPrefix}`, () => [...(document.getElementById(combobox.getAttribute('aria-controls'))
          ?.querySelectorAll('[role="option"]') ?? [])].find(o => o.textContent.startsWith(optionPrefix)));
        option.click();
      };
      const unsaved = () => document.querySelector('section[aria-label="Unsaved changes"]')?.textContent ?? '';
      const nav = async name => (await poll(`section ${name}`, () => [...document.querySelectorAll('nav[aria-label="Sections"] button')]
        .find(el => el.textContent.trim().endsWith(name)))).click();
      const tab = async name => (await poll(`tab ${name}`, () => [...document.querySelectorAll('[role="tab"]')]
        .find(el => !el.disabled && el.childNodes[0]?.textContent.trim() === name))).click();
      const readLayers = async () => {
        await click('Read layers');
        await poll('layer 1 active', () => document.querySelector('[role="tab"][data-tab="0"] .tab-marker'));
      };
      const notes = [];
      await click('Request HID permission');
      await nav('Keymap');
      if (scenario === 'gaps') {
        await readLayers();
        (await poll('T key', () => document.querySelector('button[aria-label^="T, row 1, column 5"]'))).click();
        await tab('Mouse');
        await select('Mouse action', 'Left button');
        await click('Assign mouse action');
        notes.push(await note('Remap T to mouse left button: verified by complete readback'));
        await note('Mouse left button');
        await click('Disable key');
        notes.push(await note('Lock T: verified by complete readback'));
        // A locked key shows "locked" and takes only Unlock: assigning is disabled, and the Info note beside it says why.
        await note('Mouse left button · locked');
        await poll('locked key: assign disabled with its reason', () => {
          const assign = [...document.querySelectorAll('button')].find(el => el.textContent.trim() === 'Assign mouse action');
          return assign?.disabled && assign.parentElement.querySelector('[role="tooltip"]')?.textContent === 'Unlock the key first.';
        });
        await click('Unlock key');
        notes.push(await note('Unlock T: verified by complete readback'));
        await click('Reset key to default');
        notes.push(await note('Reset T: verified by complete readback'));
        await tab('Combos');
        await click('Read Combo slots');
        await click('Set trigger keys');
        await note('Combo slot 1 trigger keys: applied and verified');
        await click('Set command keys');
        await note('Combo slot 1 command keys: applied and verified');
        await click('Disable combo slot');
        notes.push(await note('Disable Combo slot 1: applied and verified'));
        await note('command G; disabled');
        await click('Enable combo slot');
        notes.push(await note('Enable Combo slot 1: applied and verified'));
        await click('Clear all Combo slots');
        notes.push(await note('Clear all Combo slots: applied and verified'));
      } else if (scenario === 'combo') {
        await tab('Combos');
        await click('Read Combo slots');
        await note('Combo slot 1 holds trigger');
        await click('Set trigger keys');
        notes.push(await note('Combo slot 1 trigger keys: applied and verified'));
        await click('Set command keys');
        notes.push(await note('Combo slot 1 command keys: applied and verified'));
        await note('Combo slot 1 holds trigger Z + X and command G');
        if (!unsaved().includes('No unsaved changes recorded')) throw Error('Combo entered the unsaved list');
        await click('Reset combo slot');
        notes.push(await note('Reset Combo slot 1: applied and verified'));
      } else {
        await readLayers();
        await tab('Macros');
        // A default key has no line of its own: the editor names the key and layer, and Set macro is offered.
        await poll('macro editor on T', () => document.querySelector('section[aria-label="Macro"] h3')?.textContent === 'Macro on T · Layer 1'
          && ![...document.querySelectorAll('section[aria-label="Macro"] [role="status"]')].some(el => el.textContent.includes('on layer 1:')));
        await click('Set macro');
        if (scenario === 'stray') {
          notes.push(await note('was not confirmed'));
        } else {
          notes.push(await note('Macro on T: the page was verified'));
          await poll('unsaved layer 1 entry', () => unsaved().includes('Layer 1: Macro on T'));
          await note('Steps written in this session: 0 ms → A press, 20 ms → A release');
          await click('Save layer 1');
          notes.push(await note('Macro steps verified on the sequence page'));
          await poll('layer 1 entry cleared', () => !unsaved().includes('Layer 1:'));
          await click('Clear macro');
          notes.push(await note('Clear macro on T: verified by complete readback'));
        }
      }
      return { scenario, notes, writes: [...fake.log.writes], opened: fake.device.opened,
        viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth };
    }, scenario);
    assert.deepEqual(result.viewport, [1280, 720]);
    assert.ok(result.width <= 1280, `no horizontal scroll (${result.width})`);
    assert.equal(result.opened, false);
    if (scenario === 'macro') {
      assert.equal(result.writes.length, 5);
      assert.equal(result.writes[0], '080301000200010501020000001e000000000000');
      assert.equal(result.writes[1], '0804010200000001050102000000000000010301');
      assert.equal(result.writes[2], '0804010200010001050102001400000000010300');
      assert.match(result.writes[3], /^08c100/);
      assert.equal(result.writes[4], '0803020000000105000000000000000000000000');
      assert.match(result.notes[1], /saved to keyboard.*Macro steps verified/);
    } else if (scenario === 'gaps') {
      assert.deepEqual(result.writes, [
        '0803010000000105000101000000000001000000', '0803010000000105100000000000000000000000',
        '0803010000000105000000000000000000000000', '0803020000000105000000000000000000000000',
        '080d01000104010402ffffffffffff0000000000', '080d0200010305ffffffffffffffff0000000000',
        '080d01000004010402ffffffffffff0000000000', '080d0200010305ffffffffffffffff0000000000',
        '080d080000000000000000000000000000000000',
      ]);
    } else if (scenario === 'combo') {
      assert.deepEqual(result.writes, [
        '080d01000104010402ffffffffffff0000000000', '080d0200010305ffffffffffffffff0000000000', '080d030000000000000000000000000000000000',
      ]);
    } else {
      assert.equal(result.writes.length, 2, 'the second step frame was never sent');
      assert.match(result.notes[0], /not confirmed.*Frame 2 of 3.*Nothing was retried or restored/);
    }
    return result;
  } finally {
    try {
      if (script) await page.cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier: script.identifier });
    } finally { await page.cdp('Emulation.clearDeviceMetricsOverride'); }
  }
}
