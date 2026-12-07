import assert from 'node:assert/strict';
import { bases, programmingTokens } from '../fixtures/j2w68-hardware.mjs';
import { auxLighting } from '../fixtures/j2w68-aux-lighting.mjs';
import { createFakeSu68 } from '../fixtures/fake-su68-hid.mjs';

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
// layout: Keymap's Windows / Mac toggle on layer 1: Mac sends the two LWin/LAlt
//          remaps, Windows the two single resets, each a verified KEY write.
// tabs:    the shared Tabs control (WAI-ARIA tabs pattern): roving tabIndex,
//          ArrowLeft/ArrowRight with wrap-around, Home and End, the hidden Raw
//          fields tab skipped, every tab's aria-controls naming the tabpanel
//          that is labelled by the selected tab; before any read, every tablist
//          has exactly one selected tab and its tabpanel (no Layer tablist
//          until a layer is known); a real Tab key from the selected Debug ›
//          Capabilities tab focuses its tabpanel; no frame is sent.
// keepBank: the Key travel board is above the key editor and shows millimetres.
//          M1 is active; the user reads M2, edits a key there, then presses
//          Read keyboard: the M2 tab, its snapshot and "Restore previous" stay.
export async function verifyMacLayer(page, url) {
  return run(page, url, 'mac');
}
export async function verifyLayoutToggle(page, url) {
  return run(page, url, 'layout');
}
export async function verifyTabs(page, url) {
  return run(page, url, 'tabs');
}
export async function verifyReadKeepsBank(page, url) {
  return run(page, url, 'keepBank');
}
export async function verifySaveAll(page, url) {
  return { saveAll: await run(page, url, 'saveAll'), saveStop: await run(page, url, 'saveStop') };
}
// auto:        auto-save is on by default; a run of edits is saved once when the edits stop, the toggle
//              switches it off (nothing is saved) and on again, and the choice is stored.
// autoFail:    a save that is not confirmed is not repeated, not even after Read keyboard; a new
//              change of that table is one new attempt.
// autoUnknown: a direct edit that was sent and not confirmed lists its bank as "outcome unknown";
//              after Read keyboard and a later edit of that bank auto-save sends no save, and the
//              Save button does.
// autoGap:     an edit made right after one automatic save, while the queue moves on, is not saved
//              by that queue, even one made without pointer or key input: it waits for its own
//              quiet period. (It passes trivially if the click lands after the queue ended.)
// autoActive:  input while an automatic queue runs holds the queue's next table for a quiet period.
// autoEq:      an EQ send that changes nothing readable ("sent, but not confirmed") is listed as
//              "outcome unknown" too: a later confirmed write of that table is not auto-saved, and
//              the Save button saves. (An EQ send that changes the preset is verified and saved.)
// autoBlocked: a table that cannot be saved (a layer that is not active) is left alone with its
//              reason: no save frame for it and no layer selection.
export async function verifyAutoSave(page, url) {
  return { auto: await run(page, url, 'auto'), autoFail: await run(page, url, 'autoFail'), autoBlocked: await run(page, url, 'autoBlocked'),
    autoUnknown: await run(page, url, 'autoUnknown'), autoEq: await run(page, url, 'autoEq'), autoGap: await run(page, url, 'autoGap'),
    autoActive: await run(page, url, 'autoActive') };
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
    let magWrites = 0;
    const fake = createFake({ pages }, {
      onWrite(logical, f) {
        if ((scenario === 'saveStop' || scenario === 'autoFail') && logical[1] === 0xc9) f.pages[0x19][14 * 16 + 9] ^= 1;
        if (scenario === 'autoActive' && logical[1] === 0xc9) {
          setTimeout(() => { document.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); window.su68ActiveAt = performance.now(); }, 0);
        }
        if (scenario === 'autoActive' && logical[1] === 0xf2) window.su68F2At = performance.now();
        // autoUnknown: the first M1 edit reaches the keyboard and another record changes with it.
        if (scenario === 'autoUnknown' && logical[1] === 0x31 && ++magWrites === 1) f.pages[0x19][14 * 20 + 8] ^= 1;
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
    // These scenarios start from the unread state: no read on connect.
    target.searchParams.set('autoread', '0');
    // No value: Studio's own default (on). The runner switches auto-save off for every other check.
    if (scenario.startsWith('auto')) target.searchParams.set('autosave', scenario === 'auto' ? '' : '1');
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
      // In the permission-only preview, before any read: every tablist on every section has exactly one selected tab and its tabpanel.
      const preRead = [];
      if (scenario === 'tabs') {
        for (const section of ['Keymap', 'Lighting', 'Key travel', 'Profiles & backup']) {
          await nav(section);
          await new Promise(resolve => setTimeout(resolve, 100));
          for (const tablist of document.querySelectorAll('[role="tablist"]')) {
            const chosen = [...tablist.querySelectorAll('[role="tab"]')].filter(el => el.getAttribute('aria-selected') === 'true');
            const panel = chosen.length === 1 && document.getElementById(chosen[0].getAttribute('aria-controls'));
            preRead.push({ section, label: tablist.getAttribute('aria-label'), selected: chosen.length,
              panel: !!panel && panel.getAttribute('role') === 'tabpanel' && panel.getAttribute('aria-labelledby') === chosen[0].id });
          }
        }
        await nav('Keymap');
        for (const tab of ['Assign', 'Macros', 'Counter-strafe']) {
          [...document.querySelectorAll('[role="tab"]')].find(el => el.childNodes[0]?.textContent.trim() === tab)?.click();
          await new Promise(resolve => setTimeout(resolve, 50));
          for (const tablist of document.querySelectorAll('[role="tablist"]')) {
            const chosen = [...tablist.querySelectorAll('[role="tab"]')].filter(el => el.getAttribute('aria-selected') === 'true');
            preRead.push({ section: `Keymap ${tab}`, label: tablist.getAttribute('aria-label'), selected: chosen.length,
              panel: chosen.length === 1 && document.getElementById(chosen[0].getAttribute('aria-controls'))?.getAttribute('aria-labelledby') === chosen[0].id });
          }
        }
        [...document.querySelectorAll('[role="tab"]')].find(el => el.childNodes[0]?.textContent.trim() === 'Assign')?.click();
      }
      await click('Read keyboard');
      await idle();

      if (scenario === 'mac') {
        const layer = await poll('Mac in the top bar', () => [...document.querySelectorAll('.status-item')]
          .find(el => el.textContent.startsWith('Layer') && el.textContent.includes('Mac'))?.textContent);
        await nav('Keymap');
        notes.push(await note("Mac layer active: edits can't be verified."));
        notes.push(await note("Mac layer can't be read yet"));
        const macActive = !!document.querySelector('[role="tab"][data-tab="mac"] .tab-marker');
        await tab('Layer 1');
        const layoutDisabled = [...document.querySelectorAll('.segmented button')].length === 2
          && [...document.querySelectorAll('.segmented button')].every(el => el.disabled);
        const layoutWhy = document.querySelector('.layout-toggle [role="status"]')?.textContent;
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
          // The caveat sits behind the Info icon beside the Backup heading.
          await poll('backup note', () => document.querySelector('section[aria-label="Backup"] .card-head [role="tooltip"]')
            ?.textContent.includes('does not include the Mac layer\'s keys') ?? false));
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
        // The reboot settings stay offered; their confirmation says the Mac layer stays selected.
        await nav('Device');
        await click('Turn FPS Enhance off');
        const fpsConfirm = await note('Reboot the keyboard to turn FPS Enhance off?');
        await click('Cancel');
        await click('Switch to Beast');
        const pfmConfirm = await note('Reboot the keyboard to switch the performance mode to Beast?');
        await click('Cancel');
        const refusedWrites = [...fake.log.writes];
        // Selecting a layer is a verified DEV write and stays allowed: leave the Mac layer, then return to it.
        await nav('Keymap');
        await tab('Assign');
        await tab('Layer 2');
        await click('Use layer 2');
        await idle();
        await poll('layer 2 active', () => [...document.querySelectorAll('.status-item')]
          .find(el => el.textContent.startsWith('Layer') && el.textContent.includes('2')));
        await tab('Mac');
        await click('Use Mac layer');
        await idle();
        const layerAfter = await poll('Mac again', () => [...document.querySelectorAll('.status-item')]
          .find(el => el.textContent.startsWith('Layer') && el.textContent.includes('Mac'))?.textContent);
        return { scenario, layer, layerAfter, refusedWrites, fpsConfirm, pfmConfirm, layoutDisabled, layoutWhy, notes, macActive, macroOffered, strafeDisabled, layerSaveDisabled, backupNote, restoreRefusal,
          writes: [...fake.log.writes], opened: fake.device.opened, viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth };
      }

      if (scenario === 'tabs') {
        const list = label => document.querySelector(`[role="tablist"][aria-label="${label}"]`);
        const tabsOf = label => [...list(label).querySelectorAll('[role="tab"]')];
        const selected = label => tabsOf(label).find(el => el.getAttribute('aria-selected') === 'true')?.dataset.tab;
        const press = key => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
        const step = async (label, key, expected) => {
          press(key);
          await poll(`${label} ${key} → ${expected}`, () => selected(label) === expected && document.activeElement?.dataset.tab === expected);
          return [key, expected, tabsOf(label).map(el => el.tabIndex).join(',')];
        };
        // Every tablist on the page: labelled; every tab with an id and aria-controls naming a tabpanel labelled by the selected tab.
        const wiring = () => [...document.querySelectorAll('[role="tablist"]')].map(tablist => {
          const tabs = [...tablist.querySelectorAll('[role="tab"]')];
          const chosen = tabs.find(el => el.getAttribute('aria-selected') === 'true');
          const panel = chosen && document.getElementById(chosen.getAttribute('aria-controls'));
          return { label: tablist.getAttribute('aria-label'), ids: tabs.every(el => el.id && el.getAttribute('aria-controls')),
            roving: tabs.filter(el => el.tabIndex === 0).length === 1 && chosen?.tabIndex === 0,
            panel: panel?.getAttribute('role') === 'tabpanel' && panel.getAttribute('aria-labelledby') === chosen.id };
        });
        await nav('Keymap');
        await poll('Keymap tabs', () => list('Keymap'));
        const keymapWiring = wiring();
        tabsOf('Keymap')[0].focus();
        const keymapSteps = [
          await step('Keymap', 'ArrowRight', 'macros'),
          await step('Keymap', 'ArrowLeft', 'assign'),
          await step('Keymap', 'ArrowLeft', 'strafe'),
          await step('Keymap', 'ArrowRight', 'assign'),
          await step('Keymap', 'End', 'strafe'),
          await step('Keymap', 'Home', 'assign'),
        ];
        await nav('Lighting');
        await poll('Lighting tabs', () => list('Lighting zone'));
        const lightingWiring = wiring();
        const rawHidden = !tabsOf('Lighting zone').some(el => el.dataset.tab === 'raw');
        tabsOf('Lighting zone')[0].focus();
        const lightingSteps = [await step('Lighting zone', 'ArrowLeft', 'press'), await step('Lighting zone', 'ArrowRight', 'backlight')];
        const panelText = document.querySelector('[role="tabpanel"][aria-labelledby$="-tab-backlight"]')?.textContent.slice(0, 40) ?? '';
        const otherWiring = [];
        for (const [section, label] of [['Key travel', 'Magnetic bank'], ['Profiles & backup', 'Profiles and backup']]) {
          await nav(section);
          await poll(`${label} tabs`, () => list(label));
          otherWiring.push(...wiring());
        }
        // The shared Info control (here beside the Profiles heading): a labelled button that describes its tooltip. The note
        // stays in the DOM, hidden until hover or keyboard focus, and opens inside the viewport.
        const infoButton = await poll('Info icon', () => document.querySelector('section[aria-label="Profile library list"] .card-head .info > button'));
        const infoTip = document.getElementById(infoButton.getAttribute('aria-describedby'));
        const tipShown = () => getComputedStyle(infoTip).visibility;
        const info = { tag: infoButton.tagName, type: infoButton.type, label: infoButton.getAttribute('aria-label'), role: infoTip.getAttribute('role'),
          text: infoTip.textContent, before: tipShown() };
        infoButton.focus();
        const tipRect = infoTip.getBoundingClientRect();
        Object.assign(info, { focused: tipShown(), inside: tipRect.width > 100 && tipRect.left >= 0 && tipRect.right <= document.documentElement.clientWidth,
          widthFocused: document.documentElement.scrollWidth });
        // Escape closes the note while the focus stays on the icon; it opens again on the next focus.
        // (Sent on every poll: the control listens from the render after the focus.)
        info.escaped = await poll('note closed by Escape', () => {
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          return tipShown() === 'hidden' && document.activeElement === infoButton && 'hidden';
        });
        infoButton.blur();
        await poll('note reset after blur', () => !infoButton.parentElement.classList.contains('info-closed'));
        infoButton.focus();
        info.again = await poll('note shown again', () => tipShown() === 'visible' && 'visible');
        infoButton.blur();
        info.after = tipShown();
        // Debug › Capabilities: the selected tab is focused; a real Tab key (sent below) must reach its panel.
        document.querySelector('button.debug-toggle[aria-pressed="false"]')?.click();
        await nav('Debug');
        await tab('Capabilities');
        (await poll('Capabilities tab', () => document.querySelector('[role="tab"][aria-selected="true"][data-tab="capabilities"]'))).focus();
        return { scenario, preRead, keymapWiring, keymapSteps, lightingWiring, lightingSteps, rawHidden, panelText, otherWiring, info,
          writes: [...fake.log.writes], opened: fake.device.opened, viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth };
      }

      if (scenario === 'layout') {
        const segment = name => [...document.querySelectorAll('.segmented button')].find(el => el.textContent === name);
        await nav('Keymap');
        await poll('Windows shown', () => segment('Windows')?.getAttribute('aria-pressed') === 'true');
        segment('Mac').click();
        notes.push(await note('Layer 1: Mac layout'));
        await idle();
        const macShown = await poll('Mac shown', () => segment('Mac')?.getAttribute('aria-pressed') === 'true');
        const tags = [...document.querySelectorAll('button[aria-label^="WIN, row 4"], button[aria-label^="ALT, row 4, column 2"]')].map(el => el.textContent);
        const pending = unsaved();
        segment('Windows').click();
        notes.push(await note('Layer 1: Windows layout'));
        await idle();
        const windowsShown = await poll('Windows shown', () => segment('Windows')?.getAttribute('aria-pressed') === 'true');
        return { scenario, notes, macShown, windowsShown, tags, pending, writes: [...fake.log.writes], opened: fake.device.opened,
          viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth };
      }
      const editor = () => document.querySelector('section[aria-label="Key editor"]');
      // Types a millimetre value into a Key travel field and leaves it, which writes the change.
      const setTravel = async (label, mm) => {
        const field = await poll(label, () => editor()?.querySelector(`input[type="number"][aria-label="${label} (mm)"]:not([disabled])`));
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, mm);
        field.dispatchEvent(new Event('input', { bubbles: true }));
        field.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
      };
      if (scenario.startsWith('auto')) {
        const frames = prefix => fake.log.writes.filter(frame => frame.startsWith(prefix)).length;
        const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
        const toggle = () => document.querySelector('.autosave-toggle');
        const count = () => document.querySelector('.unsaved-toggle').textContent;
        const why = () => [...document.querySelectorAll('.save-why')].map(el => el.textContent);
        // The editor's fields are drawn for a key once the board shows it selected.
        const key = async name => {
          const cell = await poll(`${name} key`, () => document.querySelector(`button[aria-label^="${name}, row 1"]`));
          cell.click();
          await poll(`${name} selected`, () => cell.getAttribute('aria-pressed') === 'true');
        };
        const initial = [toggle().textContent, toggle().getAttribute('aria-pressed')];
        const shared = () => ({ scenario, opened: fake.device.opened, viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth });
        await poll('M1 editor', () => editor()?.querySelector('h3')?.textContent.includes('M1'));
        if (scenario === 'auto') {
          // One edit, then a value typed and not yet committed: nothing is saved while it is being
          // typed, and it is still there. Leaving the field writes it, and M1 is then saved once.
          await key('Q');
          await setTravel('Actuation point', '0.850');
          await note('M1 row 1, column 1');
          await idle();
          const pending = why();
          await wait(1000);
          const early = frames('08c9');
          const typing = await poll('RT press', () => editor()?.querySelector('input[type="number"][aria-label="RT press (mm)"]:not([disabled])'));
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(typing, '0.2');
          typing.dispatchEvent(new Event('input', { bubbles: true }));
          await wait(3500);
          const whileTyping = [frames('08c9'), typing.value, typing.disabled, why()];
          typing.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
          await poll('M1 saved', () => frames('08c9') === 1 && count().includes('All saved'));
          await idle();
          const order = fake.log.writes.map(frame => frame.slice(0, 4));
          // The save keeps "Restore previous" of the last edit.
          const restoreAfterSave = buttons('Restore previous').some(el => !el.disabled);
          await nav('Lighting');
          (await poll('Back Light', () => document.querySelector('[role="switch"][aria-label="Back Light"]:not([disabled])'))).click();
          await poll('settings saved', () => frames('08f2') === 1 && count().includes('All saved'));
          await idle();
          await wait(2500);
          const settled = [frames('08c9'), frames('08f2')];
          // An open confirmation holds the save: what it lists stays true. Cancel lets it go on.
          await nav('Key travel');
          await key('Q');
          await setTravel('Actuation point', '0.900');
          await note('M1 row 1, column 1');
          await idle();
          await nav('Device');
          await click('Turn FPS Enhance off');
          await note('Reboot the keyboard to turn FPS Enhance off?');
          const confirm = document.querySelector('.confirm').textContent;
          await wait(3500);
          const whileConfirming = [frames('08c9'), count(), why()];
          await click('Cancel');
          await poll('saved after Cancel', () => frames('08c9') === 2 && count().includes('All saved'));
          await idle();
          // Off: the change stays unsaved. On again: it is saved.
          toggle().click();
          await poll('switched off', () => toggle().getAttribute('aria-pressed') === 'false' && localStorage.getItem('su68.autosave') === '0');
          const off = [toggle().textContent, localStorage.getItem('su68.autosave')];
          await nav('Key travel');
          await key('Q');
          await setTravel('Actuation point', '0.850');
          await note('M1 row 1, column 1');
          await idle();
          await wait(3000);
          const whileOff = [frames('08c9'), count()];
          toggle().click();
          await poll('saved after switching on', () => frames('08c9') === 3 && count().includes('All saved'));
          return { ...shared(), initial, pending, early, whileTyping, order, restoreAfterSave, settled, confirm, whileConfirming, off, whileOff,
            stored: localStorage.getItem('su68.autosave') };
        }
        if (scenario === 'autoFail') {
          await key('Q');
          await setTravel('Actuation point', '0.850');
          const alert = await note('Save M1 was not confirmed');
          await idle();
          await wait(4500);
          const afterFail = [frames('08c9'), why()];
          await click('Read keyboard');
          await idle();
          await wait(3000);
          const afterRead = [frames('08c9'), count(), why()];
          // The UI Disconnect keeps the unsaved list, and with it the fact that M1 was attempted.
          await click('Disconnect');
          await poll('disconnected', () => [...document.querySelectorAll('.status-value')].some(el => el.textContent.includes('Not read')));
          await click('Read keyboard');
          await idle();
          await wait(3000);
          const afterReconnect = [frames('08c9'), count()];
          // Another table's change is saved; M1 is still left to the Save button.
          await nav('Lighting');
          (await poll('Back Light', () => document.querySelector('[role="switch"][aria-label="Back Light"]:not([disabled])'))).click();
          await poll('settings saved', () => frames('08f2') === 1 && count().startsWith('1 unsaved'));
          await idle();
          await wait(3000);
          const afterOther = [frames('08c9'), frames('08f2'), why()];
          await nav('Key travel');
          await poll('M1 editor', () => editor()?.querySelector('h3')?.textContent.includes('M1'));
          await key('W');
          await setTravel('Actuation point', '0.800');
          await poll('one new attempt', () => frames('08c9') === 2);
          await idle();
          await wait(4500);
          return { ...shared(), alert, afterFail, afterRead, afterReconnect, afterOther, attempts: frames('08c9') };
        }
        if (scenario === 'autoUnknown') {
          await key('Q');
          await setTravel('Actuation point', '0.850');
          const alert = await note('was not confirmed');
          await idle();
          const listed = count();
          // The re-read the alert asks for, then an ordinary edit of the same bank.
          await click('Read keyboard');
          await idle();
          await poll('M1 editor', () => editor()?.querySelector('h3')?.textContent.includes('M1'));
          await key('W');
          await setTravel('Actuation point', '0.800');
          await note('M1 row 1, column 2');
          await idle();
          await wait(4500);
          const afterEdit = [frames('0831'), frames('08c9'), count(), why()];
          // The Save button resolves it.
          await click('Save');
          await poll('saved by the button', () => frames('08c9') === 1 && count().includes('All saved'));
          return { ...shared(), alert, listed, afterEdit };
        }
        if (scenario === 'autoGap') {
          // An M1 edit, then Lighting: the queue saves M1 once edits pause.
          await key('Q');
          await setTravel('Actuation point', '0.850');
          await nav('Lighting');
          const backLight = () => document.querySelector('[role="switch"][aria-label="Back Light"]:not([disabled])');
          await poll('M1 saved', () => frames('08c9') === 1, 8000);
          // Right after that save, while the queue moves on, the user switches Back Light.
          let clicked = 0;
          for (let i = 0; i < 400 && !clicked; i++) {
            const button = backLight();
            // A bare click, with no pointerdown or keydown (as assistive technology may send).
            if (button) { button.click(); clicked = performance.now(); } else await wait(5);
          }
          await poll('settings saved', () => frames('08f2') === 1, 8000);
          const gap = Math.round(performance.now() - clicked);
          await idle();
          return { ...shared(), gap, saves: [frames('08c9'), frames('08f2')], final: count() };
        }
        if (scenario === 'autoActive') {
          // Two tables due: M1 and the settings table. While the M1 save is on its way, the user
          // presses something (the fake sends a pointerdown when the 08 c9 frame arrives).
          await key('Q');
          await setTravel('Actuation point', '0.850');
          await nav('Lighting');
          (await poll('Back Light', () => document.querySelector('[role="switch"][aria-label="Back Light"]:not([disabled])'))).click();
          await poll('two unsaved', () => count().startsWith('2 unsaved'));
          await poll('settings saved', () => frames('08f2') === 1);
          await idle();
          return { ...shared(), after: Math.round(window.su68F2At - window.su68ActiveAt), saves: [frames('08c9'), frames('08f2')], final: count() };
        }
        if (scenario === 'autoEq') {
          await nav('Lighting');
          (await poll('EQ preset', () => document.querySelector('[aria-label="Backlight preset"] button[aria-label^="EQ"]:not([disabled])'))).click();
          // The first send changes the preset, which the readback confirms: saved like any edit.
          await click('Send EQ');
          await poll('first send saved', () => frames('08f2') === 1 && count().includes('All saved'));
          await idle();
          // The same values again change nothing readable: sent, and nothing can confirm it.
          await click('Send EQ');
          const alert = await note('sent, but not confirmed');
          await idle();
          const listed = count();
          // A confirmed write of the same table ends the alert; auto-save still leaves the table alone.
          (await poll('Back Light', () => document.querySelector('[role="switch"][aria-label="Back Light"]:not([disabled])'))).click();
          await poll('second entry', () => count().startsWith('2 unsaved'));
          await idle();
          await wait(4500);
          const afterWrite = [frames('08f2'), count(), why()];
          await click('Save');
          await poll('saved by the button', () => frames('08f2') === 2 && count().includes('All saved'));
          return { ...shared(), alert, listed, afterWrite };
        }
        // autoBlocked: with auto-save off, leave an unsaved key on layer 2 and make layer 1 active again.
        toggle().click();
        await poll('switched off', () => toggle().getAttribute('aria-pressed') === 'false');
        await nav('Keymap');
        await tab('Assign');
        await tab('Layer 2');
        await click('Use layer 2');
        await idle();
        await poll('layer 2 active', () => [...document.querySelectorAll('.status-item')].find(el => el.textContent.startsWith('Layer') && el.textContent.includes('2')));
        (await poll('T key', () => document.querySelector('button[aria-label^="T, row 1, column 5"]'))).click();
        await click('Disable key');
        await idle();
        await tab('Layer 1');
        await click('Use layer 1');
        await idle();
        await poll('two tables pending', () => unsaved().includes('Layer 2:') && unsaved().includes('Device settings & lighting:'));
        const before = fake.log.writes.length;
        toggle().click();
        await poll('settings saved', () => frames('08f2') === 1);
        await idle();
        await wait(4500);
        const left = { sent: fake.log.writes.slice(before).map(frame => frame.slice(0, 4)), count: count(), why: why(), list: unsaved() };
        // Once the user makes layer 2 active, it is saved by itself, and so is the layer selection.
        const then = fake.log.writes.length;
        await tab('Layer 2');
        await click('Use layer 2');
        await poll('layer 2 and settings saved', () => frames('08c2') === 1 && frames('08f2') === 2 && count().includes('All saved'));
        return { ...shared(), ...left, afterUse: fake.log.writes.slice(then).map(frame => frame.slice(0, 4)) };
      }
      if (scenario === 'keepBank') {
        await poll('M1 editor', () => editor()?.querySelector('h3')?.textContent.includes('M1'));
        // The board sits above the key editor, which spans the content width and is in view at 1280 × 720.
        const box = el => { const { top, bottom, left, right, width } = el.getBoundingClientRect(); return { top, bottom, left, right, width }; };
        const layout = { board: box(document.querySelector('[aria-label="Live key map"]')), editor: box(editor()),
          boardValue: document.querySelector('button[aria-label^="Q, row 1, column 1"] .key-value')?.textContent };
        await tab('M2');
        await click('Read M2');
        await idle();
        await poll('M2 editor', () => editor()?.querySelector('h3')?.textContent.includes('M2'));
        { const cell = await poll('Q key', () => document.querySelector('button[aria-label^="Q, row 1, column 1"]')); cell.click(); await poll('Q key selected', () => cell.getAttribute('aria-pressed') === 'true'); }
        // The field is disabled while its write runs; the keyboard focus returns to it afterwards.
        (await poll('M2 field', () => editor()?.querySelector('input[aria-label="Actuation point (mm)"]:not([disabled])'))).focus();
        await setTravel('Actuation point', '0.850');
        notes.push(await note('M2 row 1, column 1'));
        await idle();
        const focusAfter = await poll('focus back', () => document.activeElement?.getAttribute('aria-label'));
        const restoreBefore = buttons('Restore previous').some(el => !el.disabled);
        const writesBefore = fake.log.writes.length;
        await click('Read keyboard');
        await idle();
        await new Promise(resolve => setTimeout(resolve, 300));
        const selected = document.querySelector('[role="tab"][aria-selected="true"][data-tab="2"]') !== null;
        return { scenario, notes, restoreBefore, selected, layout, focusAfter, heading: editor()?.querySelector('h3')?.textContent,
          restoreAfter: buttons('Restore previous').some(el => !el.disabled), readWrites: fake.log.writes.length - writesBefore,
          bankItem: [...document.querySelectorAll('.status-item')].find(el => el.textContent.startsWith('Bank'))?.textContent,
          writes: [...fake.log.writes], opened: fake.device.opened, viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth };
      }

      // saveAll
      await poll('M1 editor', () => editor()?.querySelector('h3')?.textContent.includes('M1'));
      { const cell = await poll('Q key', () => document.querySelector('button[aria-label^="Q, row 1, column 1"]')); cell.click(); await poll('Q key selected', () => cell.getAttribute('aria-pressed') === 'true'); }
      await setTravel('Actuation point', '0.850');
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
    if (scenario === 'tabs') {
      for (const type of ['keyDown', 'keyUp']) {
        await page.cdp('Input.dispatchKeyEvent', { type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
      }
      result.tabFromCapabilities = await page.evaluate(() => {
        const tab = document.querySelector('[role="tab"][data-tab="capabilities"]');
        const focused = document.activeElement;
        queueMicrotask(() => document.querySelector('button.debug-toggle[aria-pressed="true"]')?.click());
        return { role: focused?.getAttribute('role'), labelled: focused?.getAttribute('aria-labelledby') === tab?.id,
          controls: focused?.id === tab?.getAttribute('aria-controls') };
      });
    }

    assert.deepEqual(result.viewport, [1280, 720]);
    assert.ok(result.width <= 1280, `no horizontal scroll (${result.width})`);
    assert.equal(result.opened, false);
    if (scenario === 'mac') {
      assert.match(result.layer, /Mac/);
      assert.equal(result.macActive, true, 'the Mac tab is marked active');
      assert.equal(result.macroOffered, false, 'no macro write is offered');
      assert.equal(result.strafeDisabled, true, 'counter-strafe is refused');
      assert.equal(result.layerSaveDisabled, true, 'no Programming save is offered');
      assert.equal(result.backupNote, true);
      assert.ok(/refused/.test(result.restoreRefusal) || result.restoreRefusal === 'plan not offered', result.restoreRefusal);
      assert.deepEqual(result.refusedWrites, [], 'no settings frame was sent for the refused edits or the cancelled reboots');
      assert.match(result.fpsConfirm, /The Mac layer stays selected after the reboot\./);
      assert.match(result.pfmConfirm, /The Mac layer stays selected after the reboot\./);
      assert.match(result.layerAfter, /Mac/);
      assert.equal(result.layoutDisabled, true, 'the Windows / Mac toggle is refused while the Mac layer is active');
      assert.match(result.layoutWhy, /Mac layer active/);
      assert.deepEqual(result.writes.map(frame => [frame.slice(0, 4), frame.slice(8, 10)]), [['0802', '01'], ['0802', '03']],
        'Use layer 2 then Use Mac layer: two one-field DEV writes of key_layer');
    } else if (scenario === 'tabs') {
      assert.deepEqual(result.otherWiring.map(entry => entry.label), ['Magnetic bank', 'Selection', 'Profiles and backup']);
      assert.ok(result.preRead.length > 0);
      for (const entry of result.preRead) assert.deepEqual(entry, { ...entry, selected: 1, panel: true }, `${entry.section} ${entry.label} before a read`);
      assert.ok(!result.preRead.some(entry => entry.label === 'Layer'), 'no Layer tablist before a layer is known');
      for (const entry of [...result.keymapWiring, ...result.lightingWiring, ...result.otherWiring]) {
        assert.ok(entry.label, 'every tablist has an aria-label');
        assert.deepEqual(entry, { label: entry.label, ids: true, roving: true, panel: true }, entry.label);
      }
      assert.deepEqual(result.keymapSteps, [
        ['ArrowRight', 'macros', '-1,0,-1,-1'], ['ArrowLeft', 'assign', '0,-1,-1,-1'], ['ArrowLeft', 'strafe', '-1,-1,-1,0'],
        ['ArrowRight', 'assign', '0,-1,-1,-1'], ['End', 'strafe', '-1,-1,-1,0'], ['Home', 'assign', '0,-1,-1,-1'],
      ]);
      assert.equal(result.rawHidden, true);
      assert.deepEqual(result.lightingSteps, [['ArrowLeft', 'press', '-1,-1,-1,0'], ['ArrowRight', 'backlight', '0,-1,-1,-1']],
        'wraps over the hidden Raw fields tab');
      assert.ok(result.panelText.length > 0, 'the Backlight content is inside its tabpanel');
      assert.deepEqual(result.info, { tag: 'BUTTON', type: 'button', label: 'More information', role: 'tooltip',
        text: 'A profile holds one magnetic bank (key travel), stored in this browser.', before: 'hidden',
        focused: 'visible', inside: true, widthFocused: 1280, escaped: 'hidden', again: 'visible', after: 'hidden' }, 'the Info note shows on focus only');
      assert.deepEqual(result.tabFromCapabilities, { role: 'tabpanel', labelled: true, controls: true },
        'Tab from the selected Capabilities tab reaches its panel');
      assert.deepEqual(result.writes, []);
    } else if (scenario === 'layout') {
      assert.equal(result.macShown, true);
      assert.equal(result.windowsShown, true);
      assert.deepEqual(result.tags, ['WIN→ ALT', 'ALT→ WIN']);
      assert.match(result.pending, /Layer 1:/);
      assert.deepEqual(result.writes, [
        '0803010000000401000005020000000001000000', // LWin (4,1) → row 5, column 2 (LAlt cell)
        '0803010000000402000005010000000001000000', // LAlt (4,2) → row 5, column 1 (LWin cell)
        '0803020000000401000000000000000000000000', // single reset of LWin
        '0803020000000402000000000000000000000000', // single reset of LAlt
      ]);
    } else if (scenario === 'auto') {
      assert.deepEqual(result.initial, ['Auto-save on', 'true'], 'auto-save is on by default');
      assert.deepEqual(result.pending, ['Saving when you pause…']);
      assert.equal(result.early, 0, 'no save one second after an edit');
      assert.deepEqual(result.whileTyping, [0, '0.2', false, ['Auto-save waits for the value being edited.']], 'a value being typed holds the save and is kept');
      assert.deepEqual(result.order, ['0831', '0831', '08c9'], 'two edits, then one Save M1');
      assert.equal(result.restoreAfterSave, true, 'Restore previous survives the automatic save');
      assert.deepEqual(result.settled, [1, 1], 'each table was saved once and nothing follows');
      assert.match(result.confirm, /M1/, 'the confirmation lists the unsaved M1 edit');
      assert.deepEqual(result.whileConfirming, [1, '1 unsaved ▾', ['Auto-save waits for the open confirmation.']], 'an open confirmation holds the save');
      assert.deepEqual(result.off, ['Auto-save off', '0']);
      assert.deepEqual(result.whileOff, [2, '1 unsaved ▾'], 'nothing is saved while auto-save is off');
      assert.equal(result.stored, '1');
    } else if (scenario === 'autoFail') {
      assert.match(result.alert, /Save M1 was not confirmed/);
      assert.deepEqual(result.afterFail, [1, ['Read M1 first.', 'Auto-save waits after a problem.']], 'the save is not repeated');
      assert.deepEqual(result.afterRead, [1, '1 unsaved ▾', ['Auto-save waits after a problem.']], 'nor after Read keyboard');
      assert.deepEqual(result.afterReconnect, [1, '1 unsaved ▾'], 'nor after Disconnect and a new read');
      assert.deepEqual(result.afterOther, [1, 1, ['Not saved automatically (M1): press Save.']], 'another table is saved, M1 is not retried');
      assert.equal(result.attempts, 2, 'a new change of the table is one new attempt');
    } else if (scenario === 'autoUnknown') {
      assert.match(result.alert, /was not confirmed/);
      assert.equal(result.listed, '1 unsaved ▾', 'the bank of the unconfirmed edit is listed');
      assert.deepEqual(result.afterEdit, [2, 0, '2 unsaved ▾', ['Not saved automatically (M1): press Save.']],
        'after the re-read and a later edit of the bank, auto-save still sends no save');
    } else if (scenario === 'autoGap') {
      assert.ok(result.gap >= 1900, `an edit made between two automatic saves waits for its own quiet period (saved after ${result.gap} ms)`);
      assert.deepEqual(result.saves, [1, 1]);
      assert.equal(result.final, 'All saved ▾');
    } else if (scenario === 'autoActive') {
      assert.ok(result.after >= 1900, `input during an automatic queue holds its next table for a quiet period (saved ${result.after} ms after it)`);
      assert.deepEqual(result.saves, [1, 1]);
      assert.equal(result.final, 'All saved ▾');
    } else if (scenario === 'autoEq') {
      assert.match(result.alert, /sent, but not confirmed/);
      assert.equal(result.listed, '1 unsaved ▾');
      assert.deepEqual(result.afterWrite, [1, '2 unsaved ▾', ['Not saved automatically (Device settings & lighting): press Save.']],
        'an EQ send leaves its table to the Save button, also after a confirmed write of that table');
    } else if (scenario === 'autoBlocked') {
      assert.deepEqual(result.sent, ['08f2'], 'only the settings save; no Layer 2 save and no layer selection');
      assert.match(result.count, /^1 unsaved/);
      assert.deepEqual(result.why, ['Use layer 2 to save it.']);
      assert.match(result.list, /Layer 2:.*Use layer 2 to save it\./);
      assert.deepEqual(result.afterUse, ['0802', '08c2', '08f2'], 'using layer 2 lets its save and the settings save follow');
    } else if (scenario === 'keepBank') {
      assert.equal(result.restoreBefore, true);
      assert.equal(result.focusAfter, 'Actuation point (mm)', 'the edited field has the focus again after its write');
      assert.equal(result.selected, true, 'the M2 tab stays selected');
      assert.match(result.heading, /M2/);
      assert.equal(result.restoreAfter, true, 'Restore previous survives Read keyboard');
      assert.match(result.bankItem, /M1/, 'M1 stays the active bank');
      assert.equal(result.readWrites, 0);
      assert.deepEqual(result.writes.map(frame => frame.slice(0, 6)), ['083101'], 'one type-1 M2 edit');
      const { board, editor, boardValue } = result.layout;
      assert.ok(board.bottom <= editor.top, `the board (bottom ${board.bottom}) is above the key editor (top ${editor.top})`);
      assert.ok(editor.width > board.width, `the key editor (${editor.width}) is wider than the board (${board.width})`);
      assert.ok(editor.bottom <= 720, `the key editor ends in view (${editor.bottom})`);
      assert.equal(boardValue, '0.900', 'the board shows each key\'s actuation point in millimetres');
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
