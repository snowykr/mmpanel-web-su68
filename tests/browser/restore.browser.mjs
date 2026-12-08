import assert from 'node:assert/strict';
import { bases, programmingTokens } from '../fixtures/j2w68-hardware.mjs';
import { auxLighting } from '../fixtures/j2w68-aux-lighting.mjs';
import { createFakeSu68 } from '../fixtures/fake-su68-hid.mjs';

// Run on a new agent-owned Ego page against the local Studio Vite server at
// 1280 × 720. A simulated SU68 (tests/fixtures/fake-su68-hid.mjs) is installed
// before navigation; a real chooser is never reached and no hardware is used.
//
// profile: read M2, save it as a profile, change one M2 record on the keyboard,
//          read the banks and apply the profile with "Save M2": exactly one
//          type-1 frame and one 08 ca save, and the bank equals the profile again.
// restore: read the whole keyboard, export the backup, change M1, a layer-1 key,
//          a LIGHT_CFG byte and a Combo slot, import the backup, read again, run
//          the restore with saves; every image equals the backup apart from tokens.
export async function verifyRestore(page, url) {
  const profile = await run(page, url, 'profile');
  const restore = await run(page, url, 'restore');
  return { profile, restore };
}
// restoreUnsaved: the same restore with auto-save on and no save step chosen. The confirmation
//          says the changes stay unsaved, and they do: no save frame follows the run, and the
//          tables are left to the Save button.
// profileUnsaved: the profile apply with auto-save on and without "Save M2": one type-1 frame
//          and no 08 ca afterwards.
// profileUnconfirmed: the same apply, sent and not confirmed. The bank is listed as "outcome
//          unknown"; after Read keyboard and an ordinary M2 edit, auto-save still sends no 08 ca.
// profileCutOff: the apply with "Save M2", and the keyboard leaves during its write, before the
//          save step: the alert says the outcome is unknown and not that M2 may already be saved.
//          profileSaveCutOff: the same, the keyboard leaving as the 08 ca save frame is sent: it says
//          that M2 may already be saved.
export async function verifyRestoreLeavesUnsaved(page, url) {
  return { restore: await run(page, url, 'restoreUnsaved'), profile: await run(page, url, 'profileUnsaved'), unconfirmed: await run(page, url, 'profileUnconfirmed'),
    cutOff: await run(page, url, 'profileCutOff'), saveCutOff: await run(page, url, 'profileSaveCutOff') };
}

// claude-k-auxlight-20261122t194020z page 0x09.
const mcPage = '030000ff00ff70170000000000001027000000000000b80b000000000000c409000000000000d4300000000000008813000000ff00ff0000000000ff00ffe803000000ff00ff8813000000ff00ff8813000000ff00ffc409000000ff00ff9411000000ff00ffb0040000';
const programmingPage = token => token + bases.programming.slice(8);

async function run(page, url, scenario) {
  const origin = new URL(url).origin;
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  function installMock(origin, createFake, pages) {
    if (location.origin !== origin) return;
    // The scenario may set hooks on the options later (window.su68FakeOptions).
    const options = {};
    const fake = createFake({ pages }, options);
    window.su68FakeOptions = options;
    Object.defineProperty(navigator, 'hid', { value: Object.assign(new EventTarget(), {
      getDevices: async () => [fake.device],
      requestDevice: async () => { throw Error('Real chooser is not allowed in this fixture'); },
    }) });
    window.su68Fake = fake;
  }
  const pages = {
    0x01: bases.devInit, 0x19: bases.magBank, 0x1a: bases.magBank, 0x1b: bases.magBank,
    0x02: programmingPage(programmingTokens['02']), 0x04: programmingPage(programmingTokens['04']), 0x13: programmingPage(programmingTokens['13']),
    0x06: bases.mb, 0x11: bases.lightCfg, 0x0d: bases.combo, 0x0f: bases.g24, 0x09: mcPage, 0x07: auxLighting.mixTop, 0x08: auxLighting.mixEnter,
  };

  await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  let script;
  try {
    script = await page.cdp('Page.addScriptToEvaluateOnNewDocument', {
      source: `(${installMock.toString()})(${JSON.stringify(origin)}, ${createFakeSu68.toString()}, ${JSON.stringify(pages)});`,
    });
    const target = new URL(url);
    target.searchParams.set('debug', '0');
    if (scenario.endsWith('Unsaved') || scenario === 'profileUnconfirmed') target.searchParams.set('autosave', '1');
    await page.goto(target.href);
    assert.equal(new URL(await page.url()).origin, origin);
    const result = await page.evaluate(async scenario => {
      const fake = window.su68Fake;
      if (!fake) throw Error('Mock was not installed; stopping before UI interaction');
      const hex = bytes => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
      const poll = async (label, read) => {
        for (let i = 0; i < 600; i++) {
          const found = read();
          if (found) return found;
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        throw Error(`Missing ${label}: ${[...document.querySelectorAll('[role="alert"]')].map(el => el.textContent).join(' | ')}`);
      };
      const button = (label, starts = false) => poll(label, () => [...document.querySelectorAll('button')]
        .find(el => !el.disabled && (starts ? el.textContent.trim().startsWith(label) : el.textContent.trim() === label)));
      const click = async (label, starts) => (await button(label, starts)).click();
      const note = text => poll(text, () => [...document.querySelectorAll('[role="status"], [role="alert"]')]
        .find(el => el.textContent.includes(text))?.textContent);
      const field = label => poll(label, () => [...document.querySelectorAll('label')]
        .find(el => el.firstElementChild?.textContent === label)?.querySelector('input, select'));
      const setValue = (input, value) => {
        const proto = input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(input, String(value));
        input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
      };
      const checkbox = text => poll(text, () => [...document.querySelectorAll('label')]
        .find(el => el.textContent.trim() === text)?.querySelector('input[type="checkbox"]'));
      const nav = async name => (await poll(`section ${name}`, () => [...document.querySelectorAll('nav[aria-label="Sections"] button')]
        .find(el => el.textContent.trim().endsWith(name)))).click();
      const tab = async name => (await poll(`tab ${name}`, () => [...document.querySelectorAll('[role="tab"]')]
        .find(el => !el.disabled && el.childNodes[0]?.textContent.trim() === name))).click();
      const notes = [];
      await click('Request HID permission');

      if (scenario === 'profile' || scenario === 'profileUnsaved' || scenario === 'profileUnconfirmed' || scenario === 'profileCutOff' || scenario === 'profileSaveCutOff') {
        await tab('M2');
        await click('Read M2');
        await poll('M2 editor', () => document.querySelector('section[aria-label="Key editor"] h3')?.textContent.includes('M2'));
        await nav('Profiles & backup');
        setValue(await field('Profile name'), 'M2 before');
        await click('Save current snapshot');
        (await poll('Open M2 before', () => document.querySelector('button[aria-label="Open M2 before"]'))).click();
        const saved = Uint8Array.from(fake.pages[0x1a]);
        // Q (row 1, column 1) fixed press changes on the keyboard.
        fake.pages[0x1a][14 * 16 + 8] = 99;
        await click('Read banks for apply');
        notes.push(await note('Apply profile M2 before to M2: 1 write(s) and 0 save(s)'));
        if (scenario === 'profileUnconfirmed') {
          // The profile write reaches the keyboard, and another M2 record changes with it, so
          // the readback is not the predicted image: sent, not confirmed.
          window.su68FakeOptions.onWrite = logical => {
            if (logical[1] === 0x31) { fake.pages[0x1a][14 * 17 + 8] ^= 1; window.su68FakeOptions.onWrite = undefined; }
            return undefined;
          };
          await click('Apply profile to M2 (1 transactions)');
          await click('Start apply');
          notes.push(await note('did not complete'));
          const listed = document.querySelector('.unsaved-toggle').textContent;
          // The re-read the alert asks for, then an ordinary edit of the same bank.
          await click('Read keyboard');
          await poll('idle', () => ![...document.querySelectorAll('.status-value')].some(el => el.textContent.includes('Working')));
          await nav('Key travel');
          await tab('M2');
          await click('Read M2');
          const editor = () => document.querySelector('section[aria-label="Key editor"]');
          await poll('M2 editor', () => editor()?.querySelector('h3')?.textContent.includes('M2'));
          { const cell = await poll('W key', () => document.querySelector('button[aria-label^="W, row 1, column 2"]')); cell.click(); await poll('W key selected', () => cell.getAttribute('aria-pressed') === 'true'); }
          const travel = await poll('M2 field', () => editor()?.querySelector('input[type="number"][aria-label="Actuation point (mm)"]:not([disabled])'));
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(travel, '0.850');
          travel.dispatchEvent(new Event('input', { bubbles: true }));
          travel.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
          notes.push(await note('M2 row 1, column 2'));
          await new Promise(resolve => setTimeout(resolve, 4500));
          (await poll('unsaved menu', () => document.querySelector('.unsaved-toggle'))).click();
          return { scenario, notes, listed, why: [...document.querySelectorAll('.save-why')].map(el => el.textContent),
            count: document.querySelector('.unsaved-toggle').textContent, toggle: document.querySelector('.autosave-toggle').textContent,
            entries: document.querySelector('section[aria-label="Unsaved changes"]')?.textContent ?? '',
            writes: [...fake.log.writes], opened: fake.device.opened, viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth };
        }
        if (scenario === 'profileUnsaved') {
          await click('Apply profile to M2 (1 transactions)');
          const confirm = document.querySelector('.confirm').textContent;
          await click('Start apply');
          notes.push(await note('Apply profile M2 before to M2: 1 of 1 step(s) confirmed'));
          await new Promise(resolve => setTimeout(resolve, 4500));
          return { scenario, notes, confirm, why: [...document.querySelectorAll('.save-why')].map(el => el.textContent),
            count: document.querySelector('.unsaved-toggle').textContent, toggle: document.querySelector('.autosave-toggle').textContent,
            writes: [...fake.log.writes], opened: fake.device.opened, viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth };
        }
        (await checkbox('Save M2 after the writes')).click();
        notes.push(await note('Apply profile M2 before to M2: 1 write(s) and 1 save(s), 2 verified transaction(s)'));
        if (scenario === 'profileCutOff' || scenario === 'profileSaveCutOff') {
          // The keyboard leaves the bus as the profile write (or the save frame) is sent: nothing more
          // reaches it.
          const at = scenario === 'profileCutOff' ? 0x31 : 0xca;
          window.su68FakeOptions.onWrite = logical => {
            if (logical[1] === at) {
              window.su68FakeOptions.onWrite = undefined;
              fake.device.opened = false;
              fake.device.sendReport = async () => { throw new DOMException('The device was disconnected.', 'NotFoundError'); };
              navigator.hid.getDevices = async () => [];
              navigator.hid.dispatchEvent(Object.assign(new Event('disconnect'), { device: fake.device }));
            }
            return undefined;
          };
          await click('Apply profile to M2 (2 transactions)');
          await click('Start apply');
          const alert = await poll('the cut-off alert', () => [...document.querySelectorAll('[role="alert"]')].map(el => el.textContent).find(text => text.includes('outcome unknown (the keyboard disconnected')));
          await new Promise(resolve => setTimeout(resolve, 500));
          return { scenario, notes, alert, writes: [...fake.log.writes], opened: fake.device.opened, viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth };
        }
        await click('Apply profile to M2 (2 transactions)');
        await click('Start apply');
        notes.push(await note('Apply profile M2 before to M2: 2 of 2 step(s) confirmed'));
        return { scenario, notes, writes: [...fake.log.writes], equal: hex(fake.pages[0x1a]) === hex(saved), opened: fake.device.opened,
          viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth };
      }

      // restore
      await nav('Profiles & backup');
      await tab('Backup & restore');
      await click('Read keyboard');
      notes.push(await note('All 14 images are shown (firmware 1.5.7)'));
      let exported = null;
      const originalClick = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function () { exported = this.href; };
      try { await click('Export full-device backup JSON'); } finally { HTMLAnchorElement.prototype.click = originalClick; }
      const text = await (await fetch(await poll('backup download', () => exported))).text();
      const backup = JSON.parse(text);
      if (backup.schema !== 'su68.backup.v1' || backup.firmware !== '1.5.7') throw Error('Unexpected backup file');
      // Change the keyboard (RAM): M1 Q fixed press, layer-1 key 7 remap, Back Light brightness, Combo slot 1.
      fake.pages[0x19][14 * 16 + 8] = 77;
      const k7 = 8 + 64 * 7;
      fake.pages[0x02][k7 + 9] = 5; fake.pages[0x02][k7 + 10] = 5; fake.pages[0x02][k7 + 17] = 1;
      fake.pages[0x11][3] = 0x41;
      fake.pages[0x0d].set([1, 0, 4, 1, 4, 2], 0);
      const input = await field('Import backup JSON');
      const transfer = new DataTransfer();
      transfer.items.add(new File([text], 'su68-backup.json', { type: 'application/json' }));
      input.files = transfer.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      notes.push(await note('Backup su68-backup.json: made'));
      await click('Read keyboard');
      notes.push(await note('Restore plan: 4 write(s) and 0 save(s)'));
      if (scenario === 'restoreUnsaved') {
        await click('Restore from backup (4 transactions)');
        const confirm = document.querySelector('.confirm').textContent;
        await click('Start restore');
        notes.push(await note('Restore from backup: 4 of 4 step(s) confirmed'));
        await new Promise(resolve => setTimeout(resolve, 4500));
        return { scenario, notes, confirm, why: [...document.querySelectorAll('.save-why')].map(el => el.textContent),
          count: document.querySelector('.unsaved-toggle').textContent, toggle: document.querySelector('.autosave-toggle').textContent,
          writes: [...fake.log.writes], opened: fake.device.opened, viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth };
      }
      for (const label of ['Save M1', 'Save Programming layer 1', 'Save device settings and lighting (08 f2)']) (await checkbox(label)).click();
      notes.push(await note('Restore plan: 4 write(s) and 3 save(s), 7 verified transaction(s)'));
      const list = document.querySelector('ul[aria-label="Restore plan: not restored"]')?.textContent ?? '';
      await click('Restore from backup (7 transactions)');
      await click('Start restore');
      notes.push(await note('Restore from backup: 7 of 7 step(s) confirmed'));
      const selectors = { dev: 0x01, m1: 0x19, m2: 0x1a, m3: 0x1b, p1: 0x02, p2: 0x04, p3: 0x13, light: 0x11, mb: 0x06, mt: 0x07, me: 0x08, mc: 0x09, combo: 0x0d, g24: 0x0f };
      const differs = Object.entries(selectors).filter(([key, selector]) => {
        const skip = ['p1', 'p2', 'p3', 'me'].includes(key) ? 8 : 0;
        return hex(fake.pages[selector]).slice(skip) !== backup.images[key].slice(skip);
      }).map(([key]) => key);
      const unsaved = document.querySelector('section[aria-label="Unsaved changes"]')?.textContent ?? '';
      return { scenario, notes, list, differs, unsaved, writes: [...fake.log.writes], opened: fake.device.opened,
        viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth };
    }, scenario);
    assert.deepEqual(result.viewport, [1280, 720]);
    assert.ok(result.width <= 1280, `no horizontal scroll (${result.width})`);
    assert.equal(result.opened, false);
    if (scenario === 'restoreUnsaved') {
      assert.equal(result.toggle, 'Auto-save on');
      assert.match(result.confirm, /Nothing is saved: every change stays unsaved\. Auto-save leaves them alone/);
      assert.deepEqual(result.writes.map(frame => frame.slice(0, 4)), ['0831', '0803', '080d', '0811'], 'the four restore writes and no save frame');
      assert.match(result.count, /^3 unsaved/);
      assert.deepEqual(result.why, ['Not saved automatically (M1, Layer 1, Device settings & lighting): press Save.']);
    } else if (scenario === 'profileCutOff') {
      assert.match(result.alert, /^Apply profile M2 before to M2: outcome unknown \(the keyboard disconnected while it was in progress\)\. Unsaved RAM edits/);
      assert.doesNotMatch(result.alert, /may already be saved/, 'the save step was never reached');
      assert.deepEqual(result.writes.map(frame => frame.slice(0, 4)), ['0831'], 'the profile write and no save frame');
    } else if (scenario === 'profileSaveCutOff') {
      assert.match(result.alert, /^Apply profile M2 before to M2: outcome unknown \(the keyboard disconnected while it was in progress\)\. It may already be saved\. Unsaved RAM edits/);
      assert.deepEqual(result.writes.map(frame => frame.slice(0, 4)), ['0831', '08ca'], 'the profile write and the save frame');
    } else if (scenario === 'profileUnconfirmed') {
      assert.equal(result.toggle, 'Auto-save on');
      assert.match(result.listed, /^1 unsaved/, 'the bank of the unconfirmed write is listed');
      assert.match(result.entries, /outcome unknown \(not confirmed\).*M2 row 1, column 2/s, 'the entry is kept through the re-read and the later edit');
      assert.deepEqual(result.writes.map(frame => frame.slice(0, 4)), ['0831', '0831'], 'the profile write, the later edit and no Save M2');
      assert.deepEqual(result.why, ['Not saved automatically (M2): press Save.']);
    } else if (scenario === 'profileUnsaved') {
      assert.equal(result.toggle, 'Auto-save on');
      assert.match(result.confirm, /The bank stays unsaved until you press Save; auto-save leaves it alone\./);
      assert.deepEqual(result.writes.map(frame => frame.slice(0, 4)), ['0831'], 'the one profile write and no Save M2');
      assert.match(result.count, /^1 unsaved/);
      assert.deepEqual(result.why, ['Not saved automatically (M2): press Save.']);
    } else if (scenario === 'profile') {
      assert.equal(result.equal, true, 'M2 equals the profile again');
      assert.equal(result.writes.length, 2);
      assert.match(result.writes[0], /^083101010101/, 'one type-1 frame for M2 Q');
      assert.match(result.writes[1], /^08ca01/);
    } else {
      assert.deepEqual(result.differs, []);
      // Only the archived key calibration, which a restore never writes.
      assert.equal(result.list, 'not restored: Key calibration (page 0x18) — calibration is written only by calibrating; the backup keeps it as read-only data (the keyboard holds the same calibration)',
        'nothing else is listed as not restored');
      assert.match(result.unsaved, /No unsaved changes recorded/);
      assert.deepEqual(result.writes.map(frame => frame.slice(0, 4)), ['0831', '08c9', '0803', '08c1', '080d', '0811', '08f2'],
        'type-1, Save M1, reset of the remapped key, Save layer 1, Combo reset, LIGHT_CFG, 08 f2');
    }
    return result;
  } finally {
    try {
      if (script) await page.cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier: script.identifier });
    } finally { await page.cdp('Emulation.clearDeviceMetricsOverride'); }
  }
}
