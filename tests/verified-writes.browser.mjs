import assert from 'node:assert/strict';
import { bases } from './fixtures/j2w68-hardware.mjs';
import { createFakeSu68 } from './fixtures/fake-su68-hid.mjs';

// Run on a new agent-owned Ego page against the local Studio Vite server at
// 1280 × 720. A simulated SU68 (tests/fixtures/fake-su68-hid.mjs) is installed
// before navigation; a real chooser is never reached and no hardware is used.
//
// clean:      read M3 while M1 is active, edit Space fixed press on M3, save M3,
//             activate M2, toggle Back Light and save the DEV/lighting group.
// collateral: the magnetic write also changes an M1 byte; Studio must report
//             "not confirmed", send exactly one frame and drop the snapshot.
// additions:  the controls added from todo.md group A: reset M3 Space to the
//             firmware default and restore it, backlight preset DARK, MixCircle
//             mode 15, a raw switch value 2 on enter_unify, AirRate 2.
export async function verifyVerifiedWrites(page, url) {
  const clean = await run(page, url, 'clean');
  const collateral = await run(page, url, 'collateral');
  const additions = await run(page, url, 'additions');
  return { clean, collateral, additions };
}

// Page 0x09 with MixCircle mode 3 (breath) active and zero records.
const mixCircle = '03'.padEnd(212, '0');
const magResetLabel = 'Reset to firmware default (RT on, head 50, press 30, release 30, fixed press 180, release 30, dead 0)';

async function run(page, url, scenario) {
  const origin = new URL(url).origin;
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  function installMock(origin, createFake, images, scenario) {
    if (location.origin !== origin) return;
    const fake = createFake({
      pages: { 0x01: images.devInit, 0x19: images.magBank, 0x1a: images.magBank, 0x1b: images.magBank,
        0x06: images.mb, 0x11: images.lightCfg, 0x0f: images.g24, 0x0d: images.combo, 0x09: images.mixCircle },
    }, {
      onWrite(logical, f) {
        if (scenario === 'collateral' && logical[1] === 0x31) f.pages[0x19][0] ^= 1;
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
      source: `(${installMock.toString()})(${JSON.stringify(origin)}, ${createFakeSu68.toString()}, ${JSON.stringify({ ...bases, mixCircle })}, ${JSON.stringify(scenario)});`,
    });
    await page.goto(url);
    assert.equal(new URL(await page.url()).origin, origin);
    const result = await page.evaluate(async ([scenario, magResetLabel]) => {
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
      const setInput = (input, value) => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, String(value));
        input.dispatchEvent(new Event('input', { bubbles: true }));
      };
      // A select is disabled until its page is read; a change made before that is
      // bound to no image and is dropped once the page arrives. Wait for an
      // enabled select, then for the controlled value to hold after the render.
      const selectOf = label => [...document.querySelectorAll('label')]
        .find(el => el.firstElementChild?.textContent === label)?.querySelector('select');
      const select = async (label, value) => {
        const el = await poll(`enabled ${label}`, () => { const found = selectOf(label); return found && !found.disabled ? found : null; });
        el.value = String(value);
        el.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise(resolve => setTimeout(resolve, 100));
        await poll(`${label} = ${value}`, () => selectOf(label)?.value === String(value));
      };
      const notes = [];
      await click('Request HID permission');
      const picker = await poll('Magnetic bank picker', () => [...document.querySelectorAll('label')]
        .find(el => el.firstElementChild?.textContent === 'Magnetic bank')?.querySelector('select'));
      picker.value = '3';
      picker.dispatchEvent(new Event('change', { bubbles: true }));
      await click('Read M3 snapshot');
      await note('M3 snapshot available');
      await note('Active magnetic bank: M1.');
      (await poll('Space key', () => document.querySelector('button[aria-label="SPACE, row 4, column 5"]'))).click();
      if (scenario === 'additions') {
        await click(magResetLabel);
        notes.push(await note('reset to the firmware default: verified against all three banks and DEV_INIT'));
        await click('Restore previous record');
        notes.push(await note('M3 row 4, column 5: verified against all three banks and DEV_INIT'));
        await click('Read lighting pages');
        await note('Active backlight preset: Normal (2).');
        await note('Active MixCircle mode: 3.');
        await select('Backlight preset', 254);
        await click('Apply preset');
        notes.push(await note('Backlight preset DARK: verified by complete readback'));
        await select('MixCircle mode', 15);
        await click('Apply MixCircle mode');
        notes.push(await note('MixCircle mode 15: verified by complete readback'));
        await select('Lighting field', 8);
        (await poll('raw switch control', () => [...document.querySelectorAll('label')]
          .find(el => el.textContent.includes('Raw value: allow a switch value'))?.querySelector('input'))).click();
        const value = await poll('raw switch field', () => [...document.querySelectorAll('label')]
          .find(el => el.firstElementChild?.textContent === 'Lighting field value (raw switch value, 0–255)')?.querySelector('input'));
        setInput(value, 2);
        await click('Apply lighting field');
        notes.push(await note('Enter unify (enter_unify: one header effect for all keys; physical effect not observed): verified by complete readback'));
        await click('Read device settings');
        await click('Set AirRate to 2 (stored; no effect on the wired-only SU68)');
        notes.push(await note('AirRate 2: applied and verified'));
        return { scenario, notes, writes: [...fake.log.writes], opened: fake.device.opened,
          viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth };
      }
      const field = await poll('Fixed press field', () => [...document.querySelectorAll('label')]
        .find(el => el.firstElementChild?.textContent === 'Fixed press (raw)')?.querySelector('input'));
      setInput(field, 190);
      await click('Apply key edit');
      if (scenario === 'collateral') {
        notes.push(await note('was not confirmed'));
        await poll('snapshot dropped', () => [...document.querySelectorAll('[role="status"]')]
          .find(el => el.textContent.includes('No magnetic snapshot')));
        return { scenario, notes, writes: [...fake.log.writes], opened: fake.device.opened,
          viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth };
      }
      notes.push(await note('verified against all three banks and DEV_INIT'));
      const unsaved = () => document.querySelector('section[aria-label="Unsaved changes"]')?.textContent ?? '';
      await poll('unsaved M3 entry', () => unsaved().includes('Magnetic bank M3: M3 row 4, column 5'));
      await click('Save M3 to keyboard');
      notes.push(await note('Save M3: saved to keyboard'));
      await poll('M3 entry cleared', () => !unsaved().includes('Magnetic bank M3'));
      await click('Activate M2');
      await note('Active magnetic bank: M2.');
      await click('Read lighting pages');
      await click('Turn off Back Light');
      notes.push(await note('Back Light off: verified by complete readback'));
      await poll('unsaved 08 f2 group', () => unsaved().includes('Device settings and lighting (08 f2)'));
      // 08 f2 persists DEV, LIGHT_CFG, MB, MC and MT: all five must be read first.
      if ([...document.querySelectorAll('button')].some(el => !el.disabled &&
        el.textContent.trim() === 'Save device settings and lighting to keyboard')) throw Error('08 f2 offered without MixTop');
      await click('Read device settings and lighting');
      await click('Save device settings and lighting to keyboard');
      notes.push(await note('Save device settings and lighting: saved to keyboard'));
      await poll('unsaved list empty', () => unsaved().includes('No verified RAM-only change is recorded'));
      return { scenario, notes, writes: [...fake.log.writes], opened: fake.device.opened,
        viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth };
    }, [scenario, magResetLabel]);
    assert.deepEqual(result.viewport, [1280, 720]);
    assert.ok(result.width <= 1280, `no horizontal scroll (${result.width})`);
    assert.equal(result.opened, false);
    if (scenario === 'additions') {
      const raw = Buffer.from(bases.lightCfg, 'hex');
      raw[8] = 2;
      assert.deepEqual(result.writes, [
        '0831020204050000000000000000000000000000', // MAG_CFG single reset of M3 Space
        '0831010204050032001e001e00b4001e00000000', // Restore previous record: the factory record, type 1
        '0805fe0000000000000000000000000000000000', // DARK: mode byte only
        '080b000f00000000000000000000000000000000', // MixCircle mode 15: mode byte only
        `0811${raw.toString('hex')}`, // enter_unify 2
        '080f020000000000000000000000000000000000', // AirRate 2
      ]);
    } else if (scenario === 'collateral') {
      assert.deepEqual(result.writes, ['0831010204050032001e001e00be001e00000000']);
      assert.match(result.notes[0], /not confirmed.*m1 image changed.*Nothing was retried or restored/);
    } else {
      assert.equal(result.writes.length, 5);
      assert.equal(result.writes[0], '0831010204050032001e001e00be001e00000000');
      assert.match(result.writes[1], /^08cb02/);
      assert.equal(result.writes[2], '0802050000010100010a01370001010000000000');
      assert.equal(result.writes[3], '0811ffffff40000001010000400000010a070850', 'only buttom_actived changes');
      assert.equal(result.writes[4], '08f2000000000000000000000000000000000000');
    }
    return result;
  } finally {
    try {
      if (script) await page.cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier: script.identifier });
    } finally { await page.cdp('Emulation.clearDeviceMetricsOverride'); }
  }
}
