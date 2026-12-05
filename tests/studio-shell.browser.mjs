import assert from 'node:assert/strict';
import { bases, programmingTokens } from './fixtures/j2w68-hardware.mjs';
import { auxLighting } from './fixtures/j2w68-aux-lighting.mjs';
import { createFakeSu68 } from './fixtures/fake-su68-hid.mjs';

// Run on a new agent-owned Ego page against the local Studio Vite server at
// 1280 × 720. A simulated SU68 (tests/fixtures/fake-su68-hid.mjs) is installed
// before navigation; a real chooser is never reached and no hardware is used.
//
// mac:     DEV_INIT[2] = 3 (the firmware's Mac layer, set by Fn+RAlt+M). After
//          Read keyboard the top bar shows "Mac", Keymap shows the Mac layer and
//          refuses every KEY edit, layer selection, counter-strafe and the
//          Programming save; no settings frame of any kind is sent.
//          A restore of a backup that differs in one layer-1 key is refused too.
// saveAll: an M1 edit and Back Light off, then the save bar's one Save runs
//          Save M1 and the 08 f2 save in order and empties the unsaved list.
// saveStop: the same, but Save M1 is not confirmed (a bank byte changes during
//          the save): the queue stops there and the 08 f2 save is never sent.
export async function verifyMacLayer(page, url) {
  return run(page, url, 'mac');
}
export async function verifySaveAll(page, url) {
  return { saveAll: await run(page, url, 'saveAll'), saveStop: await run(page, url, 'saveStop') };
}

const mcPage = '030000ff00ff70170000000000001027000000000000b80b000000000000c409000000000000d4300000000000008813000000ff00ff0000000000ff00ffe803000000ff00ff8813000000ff00ff8813000000ff00ffc409000000ff00ff9411000000ff00ffb0040000';
const programmingPage = token => token + bases.programming.slice(8);
// DEV_INIT with byte 2 (key_layer) set to 3.
const macDevInit = bases.devInit.slice(0, 4) + '03' + bases.devInit.slice(6);

async function run(page, url, scenario) {
  const origin = new URL(url).origin;
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  function installMock(origin, createFake, pages, scenario) {
    if (location.origin !== origin) return;
    const fake = createFake({ pages }, {
      onWrite(logical, f) {
        if (scenario === 'saveStop' && logical[1] === 0xc9) f.pages[0x19][14 * 16 + 9] ^= 1;
        return undefined;
      },
    });
    Object.defineProperty(navigator, 'hid', { value: Object.assign(new EventTarget(), {
      getDevices: async () => [fake.device],
      requestDevice: async () => { throw Error('Real chooser is not allowed in this fixture'); },
    }) });
    window.su68Fake = fake;
  }
  const pages = {
    0x01: scenario === 'mac' ? macDevInit : bases.devInit, 0x19: bases.magBank, 0x1a: bases.magBank, 0x1b: bases.magBank,
    0x02: programmingPage(programmingTokens['02']), 0x04: programmingPage(programmingTokens['04']), 0x13: programmingPage(programmingTokens['13']),
    0x06: bases.mb, 0x11: bases.lightCfg, 0x0d: bases.combo, 0x0f: bases.g24, 0x09: mcPage, 0x07: auxLighting.mixTop, 0x08: auxLighting.mixEnter,
  };
  await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  let script;
  try {
    script = await page.cdp('Page.addScriptToEvaluateOnNewDocument', {
      source: `(${installMock.toString()})(${JSON.stringify(origin)}, ${createFakeSu68.toString()}, ${JSON.stringify(pages)}, ${JSON.stringify(scenario)});`,
    });
    const target = new URL(url);
    target.searchParams.set('debug', '0');
    await page.goto(target.href);
    assert.equal(new URL(await page.url()).origin, origin);
    const result = await page.evaluate(async scenario => {
      const fake = window.su68Fake;
      if (!fake) throw Error('Mock was not installed; stopping before UI interaction');
      const poll = async (label, read) => {
        for (let i = 0; i < 600; i++) {
          const found = read();
          if (found) return found;
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        throw Error(`Missing ${label}: ${[...document.querySelectorAll('[role="alert"]')].map(el => el.textContent).join(' | ')}`);
      };
      const buttons = label => [...document.querySelectorAll('button')].filter(el => el.textContent.trim() === label);
      const click = async label => (await poll(label, () => buttons(label).find(el => !el.disabled))).click();
      const note = text => poll(text, () => [...document.querySelectorAll('[role="status"], [role="alert"]')]
        .find(el => el.textContent.includes(text))?.textContent);
      const nav = async name => (await poll(`section ${name}`, () => [...document.querySelectorAll('nav[aria-label="Sections"] button')]
        .find(el => el.textContent.trim().endsWith(name)))).click();
      const tab = async name => (await poll(`tab ${name}`, () => [...document.querySelectorAll('[role="tab"]')]
        .find(el => !el.disabled && el.childNodes[0]?.textContent.trim() === name))).click();
      const idle = () => poll('idle', () => ![...document.querySelectorAll('.status-value')].some(el => el.textContent.includes('Working')));
      const unsaved = () => document.querySelector('section[aria-label="Unsaved changes"]')?.textContent ?? '';
      const notes = [];
      await click('Request HID permission');
      await click('Read keyboard');
      await idle();

      if (scenario === 'mac') {
        const layer = await poll('Mac in the top bar', () => [...document.querySelectorAll('.status-item')]
          .find(el => el.textContent.startsWith('Layer') && el.textContent.includes('Mac'))?.textContent);
        await nav('Keymap');
        notes.push(await note("Mac layer active: edits can't be verified."));
        notes.push(await note("Mac layer can't be read yet"));
        const macActive = !!document.querySelector('[role="tab"][data-tab="mac"] .tab-marker');
        // Every layer tab only shows that the layer is not active; selecting a layer is refused.
        await tab('Layer 2');
        const useLayer = buttons('Use layer 2');
        const useLayerDisabled = useLayer.length === 1 && useLayer[0].disabled;
        useLayer.forEach(el => el.click());
        await tab('Macros');
        const macroOffered = buttons('Set macro').some(el => !el.disabled);
        await tab('Counter-strafe');
        const strafe = ['Off', 'WASD DKS', 'SNAP'].flatMap(buttons);
        const strafeDisabled = strafe.length === 3 && strafe.every(el => el.disabled);
        strafe.forEach(el => el.click());
        // The save bar offers no layer save.
        const layerSaves = [...document.querySelectorAll('section[aria-label="Unsaved changes"] button')]
          .filter(el => /^Save layer/.test(el.textContent.trim()));
        const layerSaveDisabled = layerSaves.length > 0 && layerSaves.every(el => el.disabled);
        layerSaves.forEach(el => el.click());
        await new Promise(resolve => setTimeout(resolve, 300));
        const backupNote = (await nav('Profiles & backup'), await tab('Backup & restore'),
          await poll('backup note', () => document.body.textContent.includes('except the Mac layer')));
        // A backup that differs from the keyboard in one layer-1 key (record 7 remapped on the keyboard).
        let exported = null;
        const originalClick = HTMLAnchorElement.prototype.click;
        HTMLAnchorElement.prototype.click = function () { exported = this.href; };
        try { await click('Export full-device backup JSON'); } finally { HTMLAnchorElement.prototype.click = originalClick; }
        const text = await (await fetch(await poll('backup download', () => exported))).text();
        const k7 = 8 + 64 * 7;
        fake.pages[0x02][k7 + 9] = 5; fake.pages[0x02][k7 + 10] = 5; fake.pages[0x02][k7 + 17] = 1;
        await click('Read keyboard');
        await idle();
        const input = await poll('import', () => [...document.querySelectorAll('label')]
          .find(el => el.firstElementChild?.textContent === 'Import backup JSON')?.querySelector('input'));
        const files = new DataTransfer();
        files.items.add(new File([text], 'mac.json', { type: 'application/json' }));
        input.files = files.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
        const restore = await poll('restore button', () => [...document.querySelectorAll('button')].find(el => el.textContent.startsWith('Restore from backup')));
        let restoreRefusal = 'plan not offered';
        if (!restore.disabled) {
          restore.click();
          await click('Start restore');
          restoreRefusal = await note('Restore from backup refused.');
        }
        await new Promise(resolve => setTimeout(resolve, 300));
        return { scenario, layer, notes, macActive, useLayerDisabled, macroOffered, strafeDisabled, layerSaveDisabled, backupNote, restoreRefusal,
          writes: [...fake.log.writes], opened: fake.device.opened, viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth };
      }

      // saveAll
      const editor = () => document.querySelector('section[aria-label="Key editor"]');
      await poll('M1 editor', () => editor()?.querySelector('h3')?.textContent.includes('M1'));
      (await poll('Q key', () => document.querySelector('button[aria-label^="Q, row 1, column 1"]'))).click();
      const field = await poll('Actuation point', () => [...editor().querySelectorAll('label')]
        .find(el => el.firstElementChild?.textContent === 'Actuation point')?.querySelector('input'));
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, '170');
      field.dispatchEvent(new Event('input', { bubbles: true }));
      await click('Apply');
      notes.push(await note('M1 row 1, column 1'));
      await nav('Lighting');
      (await poll('Back Light', () => document.querySelector('[role="switch"][aria-label="Back Light"]:not([disabled])'))).click();
      notes.push(await note('Back Light off'));
      await poll('two tables pending', () => unsaved().includes('M1:') && unsaved().includes('Device settings & lighting:'));
      const count = document.querySelector('.unsaved-toggle').textContent;
      await click('Save');
      if (scenario === 'saveStop') {
        notes.push(await note('Save M1 was not confirmed'));
        notes.push(await poll('queue stopped', () => document.querySelector('.save-why.alert')?.textContent));
        await new Promise(resolve => setTimeout(resolve, 1000));
        await idle();
        return { scenario, notes, writes: [...fake.log.writes], opened: fake.device.opened,
          viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth };
      }
      await poll('unsaved list empty', () => unsaved().includes('No unsaved changes recorded'));
      await idle();
      const allSaved = document.querySelector('.unsaved-toggle').textContent;
      const alerts = [...document.querySelectorAll('[role="alert"]')].map(el => el.textContent);
      return { scenario, notes, count, allSaved, alerts, writes: [...fake.log.writes], opened: fake.device.opened,
        viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth };
    }, scenario);

    assert.deepEqual(result.viewport, [1280, 720]);
    assert.ok(result.width <= 1280, `no horizontal scroll (${result.width})`);
    assert.equal(result.opened, false);
    if (scenario === 'mac') {
      assert.match(result.layer, /Mac/);
      assert.equal(result.macActive, true, 'the Mac tab is marked active');
      assert.equal(result.useLayerDisabled, true, 'layer selection is refused');
      assert.equal(result.macroOffered, false, 'no macro write is offered');
      assert.equal(result.strafeDisabled, true, 'counter-strafe is refused');
      assert.equal(result.layerSaveDisabled, true, 'no Programming save is offered');
      assert.equal(result.backupNote, true);
      assert.ok(/refused/.test(result.restoreRefusal) || result.restoreRefusal === 'plan not offered', result.restoreRefusal);
      assert.deepEqual(result.writes, [], 'no settings frame (KEY or any other) was sent');
    } else if (scenario === 'saveStop') {
      assert.match(result.notes[2], /Save M1 was not confirmed/);
      assert.match(result.notes[3], /Stopped at M1/);
      assert.deepEqual(result.writes.map(frame => frame.slice(0, 4)), ['0831', '0811', '08c9'],
        'Save M1 is sent once and nothing follows it');
    } else {
      assert.match(result.count, /2 unsaved/);
      assert.match(result.allSaved, /All saved/);
      assert.deepEqual(result.alerts, []);
      assert.deepEqual(result.writes.map(frame => frame.slice(0, 4)), ['0831', '0811', '08c9', '08f2'],
        'type-1 M1 edit, LIGHT_CFG, then Save M1 and 08 f2 in that order');
    }
    return result;
  } finally {
    try {
      if (script) await page.cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier: script.identifier });
    } finally { await page.cdp('Emulation.clearDeviceMetricsOverride'); }
  }
}
