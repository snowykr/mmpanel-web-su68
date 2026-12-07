import assert from 'node:assert/strict';
import { bases } from '../fixtures/j2w68-hardware.mjs';
import { auxLighting } from '../fixtures/j2w68-aux-lighting.mjs';
import { createFakeSu68 } from '../fixtures/fake-su68-hid.mjs';

// Run on a new agent-owned Ego page against the local Studio server at
// 1280 × 720, like verified-writes.browser.mjs. A simulated SU68
// (tests/fixtures/fake-su68-hid.mjs, with the reference MixTop/MixEnter pages of
// tests/fixtures/j2w68-aux-lighting.mjs) is installed before navigation; a real
// chooser is never reached and no hardware is used.
//
// clean:      read the per-key lighting pages; on E set a static colour, a
//             breathing colour and a press effect; save MixEnter; batch the static
//             colour on E (breathing until then) and R; read and save the
//             08 f2 group.
// lock:       set the MixEnter locked flag of E to 1 and back to 0.
// collateral: the MixTop write also changes another record; Studio must report
//             "not confirmed" after exactly one frame and drop page 0x07.
export async function verifyPerKeyLighting(page, url) {
  const clean = await run(page, url, 'clean');
  const lock = await run(page, url, 'lock');
  const collateral = await run(page, url, 'collateral');
  return { clean, lock, collateral };
}

async function run(page, url, scenario) {
  const origin = new URL(url).origin;
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  function installMock(origin, createFake, images, aux, scenario) {
    if (location.origin !== origin) return;
    const fake = createFake({
      pages: { 0x01: images.devInit, 0x19: images.magBank, 0x1a: images.magBank, 0x1b: images.magBank,
        0x06: images.mb, 0x11: images.lightCfg, 0x0f: images.g24, 0x0d: images.combo, 0x07: aux.mixTop, 0x08: aux.mixEnter },
    }, {
      onWrite(logical, f) {
        if (scenario === 'collateral' && logical[1] === 0x08) f.pages[0x07][0] ^= 1;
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
      source: `(${installMock.toString()})(${JSON.stringify(origin)}, ${createFakeSu68.toString()}, ${JSON.stringify(bases)}, ${JSON.stringify(auxLighting)}, ${JSON.stringify(scenario)});`,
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
      const check = async name => (await poll(`batch key ${name}`, () =>
        document.querySelector(`button[aria-label="${name}, per-key lighting batch"]:not([disabled])`))).click();
      const unsaved = () => document.querySelector('section[aria-label="Unsaved changes"]')?.textContent ?? '';
      const nav = async name => (await poll(`section ${name}`, () => [...document.querySelectorAll('nav[aria-label="Sections"] button')]
        .find(el => el.textContent.trim().endsWith(name)))).click();
      const tab = async name => (await poll(`tab ${name}`, () => [...document.querySelectorAll('[role="tab"]')]
        .find(el => !el.disabled && el.childNodes[0]?.textContent.trim() === name))).click();
      const switchOn = name => poll(`${name} on`, () => document.querySelector(`[role="switch"][aria-label="${name}"][aria-checked="true"]`));
      const notes = [];
      await click('Request HID permission');
      await nav('Lighting');
      await tab('Per-key colours');
      await click('Read per-key lighting');
      await switchOn('Single Light');
      notes.push('Single Light on');
      // What the selected key holds is the pill beside its name.
      const pill = text => poll(`E: ${text}`, () => [...document.querySelectorAll('.card-head')]
        .some(head => head.querySelector('h3')?.textContent === 'E' && head.querySelector('.pill')?.textContent === text));
      await pill('Off, static colour');
      if (scenario === 'collateral') {
        await click('Set static colour');
        notes.push(await note('was not confirmed'));
        await note('Read the per-key lighting to edit this key.');
      } else if (scenario === 'lock') {
        await tab('Press effects');
        await switchOn('Enter Light');
        await pill('Single key, rainbow');
        await click('Lock press effect');
        notes.push(await note('Press effect locked on E: verified by complete readback'));
        await pill('Single key, rainbow, locked');
        await click('Unlock press effect');
        notes.push(await note('Press effect unlocked on E: verified by complete readback'));
      } else {
        await click('Set static colour');
        notes.push(await note('Static colour on E: verified by complete readback'));
        await pill('On, static colour');
        await click('Set breathing colour');
        notes.push(await note('Breathing colour on E: verified by complete readback'));
        await tab('Press effects');
        // The effect is a tile; choosing it only picks, Set writes it.
        const before = fake.log.writes.length;
        const ripple = await poll('Ripple tile', () => document.querySelector('[role="group"][aria-labelledby] button.preset-card[aria-label="Ripple"]'));
        const pressTiles = [...document.querySelectorAll('[role="group"][aria-labelledby] button.preset-card')];
        if (pressTiles.length !== 9 || pressTiles.some(tile => !tile.querySelector('svg.effect-icon') || tile.querySelector('svg.effect-icon[data-fallback]')))
          throw Error(`press effect tiles ${pressTiles.length}, some without their own icon`);
        ripple.click();
        await new Promise(resolve => setTimeout(resolve, 100));
        if (fake.log.writes.length !== before) throw Error('choosing a press effect tile wrote');
        await click('Set press effect');
        notes.push(await note('Press effect on E: verified by complete readback'));
        await poll('unsaved MixTop entry', () => unsaved().includes('Device settings & lighting: Static colour on E'));
        await poll('unsaved MixEnter entry', () => unsaved().includes('Press effects (MixEnter): Press effect on E'));
        await click('Save press effects');
        notes.push(await note('Save MixEnter: saved to keyboard'));
        await poll('MixEnter entry cleared', () => !unsaved().includes('Press effects (MixEnter):'));
        // E holds a breathing colour now; the batch sets the static colour on E and R.
        await tab('Per-key colours');
        await tab('Several keys');
        await check('E, row 1, column 3');
        await check('R, row 1, column 4');
        await note('Batch keys: E, R.');
        await click('Apply to checked keys (2)');
        notes.push(await note('Static colour on 2 checked key(s): 2 of 2 key(s) verified by complete readback'));
        await click('Read device settings and lighting');
        await click('Save settings & lighting');
        notes.push(await note('Save device settings and lighting: saved to keyboard'));
        await poll('unsaved list empty', () => unsaved().includes('No unsaved changes recorded'));
      }
      return { scenario, notes, writes: [...fake.log.writes], opened: fake.device.opened,
        viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth };
    }, scenario);
    assert.deepEqual(result.viewport, [1280, 720]);
    assert.ok(result.width <= 1280, `no horizontal scroll (${result.width})`);
    assert.equal(result.opened, false);
    if (scenario === 'collateral') {
      assert.deepEqual(result.writes, ['08080103010101ffff0000000000000000000000']);
      assert.match(result.notes[1], /not confirmed.*mt image differs.*Nothing was retried or restored/);
    } else if (scenario === 'lock') {
      // E's stored effect (SINGLE, custom 0, R ff G 00 B ff) rides along; only locked differs.
      assert.deepEqual(result.writes, ['0809010000030101010000ff00ff000000000000', '0809010000030100010000ff00ff000000000000']);
    } else {
      assert.deepEqual(result.writes.slice(0, 3), [
        '08080103010101ffff0000000000000000000000', // static colour: on, mode 1, A ff R ff G 00 B 00
        '08080103010102000000ff000000000000000000', // breathing: mode 2, stored breath A 00, R 00 G 00 B ff
        '0809010000030100040001ff0000000000000000', // press effect: RIPPLE (byte 8 = 4, its tile), custom 1, R ff G 00 B 00
      ]);
      assert.match(result.writes[3], /^08c500/);
      assert.deepEqual(result.writes.slice(4), [
        '08080103010101ffff0000000000000000000000', // E back to static colour
        '08080104010101ffff0000000000000000000000', // R (column 4, row 1)
        '08f2000000000000000000000000000000000000',
      ]);
    }
    return result;
  } finally {
    try {
      if (script) await page.cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier: script.identifier });
    } finally { await page.cdp('Emulation.clearDeviceMetricsOverride'); }
  }
}
