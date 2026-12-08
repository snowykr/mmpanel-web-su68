import assert from 'node:assert/strict';
import { bases, programmingTokens } from '../fixtures/j2w68-hardware.mjs';
import { auxLighting } from '../fixtures/j2w68-aux-lighting.mjs';
import { createFakeSu68 } from '../fixtures/fake-su68-hid.mjs';

// Run on a new agent-owned Ego page against the local Studio Vite server at
// 1280 × 720. A simulated SU68 (tests/fixtures/fake-su68-hid.mjs) and its
// navigator.hid stand-in are installed before navigation; the simulated keyboard
// streams `08 30 11` frames for the keys the test "presses" and restarts after
// `08 30 02` (30 ms, back 300 ms later). No hardware.
//
// Every run that finishes: "Calibration sent; the keyboard restarted. Read the
// keyboard to verify.", the session cleared, and Studio does not touch the
// returning keyboard (no read for 600 ms) until the user clicks Read keyboard,
// whose page 0x18 is then checked against the run:
// applied:      Back Light off (an unsaved edit), Calibrate…: the confirmation
//               lists it and names the restart and Fn + O; 68 keys: "Calibration
//               verified (68 of 68 keys match this run)", the unsaved list empty.
//               Another tab's stored hold and the earlier build's plain key stay
//               through the confirmed restart and end with the explicit read.
// unconfirmed:  page 0x18 is not stored, 68 keys: "Does not match the last
//               calibration run" (unchanged).
// otherUnit:    a different SU68 comes back with a complete calibration of its
//               own, 68 keys: "Does not match the last calibration run (0 of 68".
// partial:      three keys: the Finish hint, then "3 of 68 keys pressed; not verifiable".
// none:         Finish with no key pressed (the end frame is the only way out): the
//               zero-key hint, then "0 of 68 keys pressed; not verifiable".
// unplug:       a HID disconnect while keys are pressed: the end frame is never
//               sent and the note says calibration may still be running.
// disconnect:   the UI Disconnect while keys are pressed: the same.
// finishing:    the UI Disconnect after the end frame, before the keyboard leaves
//               (it leaves 2 s later): the outcome is unknown.
// finishingVerified: the same after all 68 keys: the alert is on the connect screen; once the
//               keyboard has restarted, Connect reads it, the check verifies the run and settles
//               the alert.
// auto:         with automatic reads on (`?autoread=1`; the other scenarios run
//               with them off): Studio reads the keyboard on open, a focus and a
//               stray HID connect event during the run read nothing, and after
//               Finish the returning keyboard is read once by itself and checked:
//               "Calibration verified", still only the two frames.
// autoStuck:    the same, but the keyboard does not leave after the end frame
//               (it may still be calibrating): "not confirmed", and nothing is
//               read afterwards, not even for the events during the run or a
//               return to the window while Finish waits or more than 3 s later; an
//               explicit read that fails keeps it so, one that succeeds ends it. Another
//               HID device or another SU68 leaving, or the keyboard itself unplugged and
//               plugged back in after the 10 s watch, does not end it, and it survives a reload (the
//               reloaded page reads nothing by itself).
// noStorage:    the browser refuses site storage: Start sends no frame and says
//               why (the hold could not outlive a reload).
// preReadUnplug: the keyboard leaves during the start's pre-read: no frame, and
//               no hold is left behind.
// preReadOtherTab: the same while another tab stored its own hold: that hold stays.
// autoSlowRestart: the keyboard leaves 4 s after the end frame (after the 3 s
//               wait: not confirmed) and returns: Studio reads it by itself within
//               10 s, shows "Calibration verified" and ends the hold.
// autoTransient: another SU68 (C) stays granted and present; after the calibrated keyboard leaves
//               (and never returns), a third (B) connects and leaves again before the watch
//               probes: C, then the only SU68 present, is never read.
// autoTransientSilent: the same, but B leaves the device list with no disconnect event; the
//               watch checks that the device it saw connect is the one listed.
// autoTransientLate: B connects and stays; the watch's probe sees B alone, and C appears from the
//               next enumeration on (the read's selection): neither is opened.
// autoTwoUnits: the same slow restart with a second granted SU68 present from the
//               end on: neither unit is read (Studio cannot tell which returned), the
//               other is never opened, the hold and alert stay, Read keyboard is offered.
// autoConnectFirst: another SU68 connects after the end but before the calibrated
//               keyboard leaves (4 s), which never comes back: that connect is not
//               its return, so the other unit is never opened; hold and alert stay.
// autoEndRejected: endRejected with automatic reads: the keyboard leaves and returns
//               during the 3 s wait (before the watch starts) and is read by itself;
//               with two keys the check is not verifiable, so the hold and alert stay.
// autoOtherUnit: the slow restart, but the SU68 that returns holds another calibration:
//               read by itself, "Does not match", the hold and alert stay, and a later
//               replug reads nothing.
// autoHiddenProbe: the slow restart, with the tab hidden while the watch's presence
//               check is pending: no read starts; the hold stays.
// autoHiddenSelect: the same, hidden instead while the read's own enumeration (after the watch's
//               check) is pending: the keyboard is not opened.
// autoExplicit: two SU68s during the slow restart (nothing read); the other one goes
//               and the user presses Read keyboard: verified, the hold ends, and the
//               watch reads no more.
// autoInherited: the auto flow with an unresolved hold already stored: after the
//               confirmed restart that hold remains and nothing is read by itself.
// endRejected:  (?autoread=0) the end frame lands and the keyboard restarts, but its send
//               rejects: not confirmed, and the hold stays; Read keyboard then
//               checks the run, settles the alert and ends the hold.
// Two checks, each within the runner's time limit per check.
export async function verifyCalibration(page, url) {
  const out = {};
  for (const scenario of ['applied', 'unconfirmed', 'otherUnit', 'partial', 'none', 'unplug', 'disconnect', 'finishing', 'finishingVerified', 'auto', 'autoStuck', 'noStorage', 'preReadUnplug', 'preReadOtherTab', 'endRejected']) out[scenario] = await run(page, url, scenario);
  return out;
}

// After an end frame whose restart was not confirmed: the return watch.
export async function verifyCalibrationReturn(page, url) {
  const out = {};
  for (const scenario of ['autoInherited', 'autoSlowRestart', 'autoTwoUnits', 'autoConnectFirst', 'autoEndRejected', 'autoHiddenProbe', 'autoExplicit', 'autoOtherUnit', 'autoTransient', 'autoTransientSilent', 'autoTransientLate', 'autoHiddenSelect']) out[scenario] = await run(page, url, scenario);
  return out;
}

const mcPage = '030000ff00ff70170000000000001027000000000000b80b000000000000c409000000000000d4300000000000008813000000ff00ff0000000000ff00ffe803000000ff00ff8813000000ff00ff8813000000ff00ffc409000000ff00ff9411000000ff00ffb0040000';
const programmingPage = token => token + bases.programming.slice(8);
const START = '0830010000000000000000000000000000000000';
const END = '0830020000000000000000000000000000000000';
const interrupted = 'Calibration may still be running on the keyboard; reconnect and finish or calibrate again.';
const endUnknown = 'Calibration: the end frame was sent, then Studio disconnected; the outcome is unknown. Read the keyboard again.';
const sentNote = 'Calibration sent; the keyboard restarted. The next read of the keyboard checks it.';

async function run(page, url, scenario) {
  const origin = new URL(url).origin;
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  function installMock(origin, createFake, pages, scenario) {
    if (location.origin !== origin) return;
    const fake = createFake({ pages }, { rebootDisconnectMs: scenario === 'finishing' || scenario === 'finishingVerified' ? 2000 : scenario === 'autoConnectFirst' || scenario.startsWith('autoTransient') ? 5000 : ['autoSlowRestart', 'autoTwoUnits', 'autoHiddenProbe', 'autoHiddenSelect', 'autoExplicit', 'autoOtherUnit'].includes(scenario) ? 4000 : 30, rebootReconnectMs: 300, rebootNoDisconnect: scenario === 'autoStuck', rebootNoReconnect: scenario === 'autoConnectFirst' || scenario.startsWith('autoTransient'), calibrationNoStore: scenario === 'unconfirmed',  calibrationOtherUnit: scenario === 'otherUnit' || scenario === 'autoOtherUnit' });
    Object.defineProperty(navigator, 'hid', { value: fake.hid });
    window.su68Fake = fake;
    // noStorage: the browser refuses site storage (writes throw).
    if (scenario === 'noStorage') Storage.prototype.setItem = () => { throw new DOMException('Storage blocked', 'SecurityError'); };
  }
  const pages = {
    0x01: bases.devInit, 0x19: bases.magBank, 0x1a: bases.magBank, 0x1b: bases.magBank,
    0x02: programmingPage(programmingTokens['02']), 0x04: programmingPage(programmingTokens['04']), 0x13: programmingPage(programmingTokens['13']),
    0x06: bases.mb, 0x11: bases.lightCfg, 0x0d: bases.combo, 0x0f: bases.g24, 0x09: mcPage, 0x07: auxLighting.mixTop, 0x08: auxLighting.mixEnter,
    0x18: '0000fc08c409'.repeat(75),
  };
  await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  let script;
  try {
    script = await page.cdp('Page.addScriptToEvaluateOnNewDocument', {
      source: `(${installMock.toString()})(${JSON.stringify(origin)}, ${createFakeSu68.toString()}, ${JSON.stringify(pages)}, ${JSON.stringify(scenario)});`,
    });
    // Each scenario starts without the hold an earlier one left (it is kept across reloads on purpose).
    await page.evaluate(() => { try { for (const key of Object.keys(localStorage)) if (key.startsWith('su68.calibrationHold')) localStorage.removeItem(key); } catch { /* about:blank */ } });
    const target = new URL(url);
    target.searchParams.set('debug', '0');
    if (scenario.startsWith('auto')) target.searchParams.set('autoread', '1');
    await page.goto(target.href);
    assert.equal(new URL(await page.url()).origin, origin);
    const result = await page.evaluate(async ({ scenario, interrupted, endUnknown, sentNote }) => {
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
      const idle = () => poll('idle', () => ![...document.querySelectorAll('.status-value')].some(el => el.textContent.includes('Working')));
      const unsaved = () => document.querySelector('section[aria-label="Unsaved changes"]')?.textContent ?? '';
      const doneKeys = () => document.querySelectorAll('[aria-label="Calibration keys"] [data-done="true"]').length;
      // The readings shown inside a key of the calibration board, top to bottom.
      const keyValues = name => [...document.querySelectorAll(`[aria-label="Calibration keys"] [aria-label^="${name},"] .key-value`)].map(el => el.textContent);
      const notes = [];
      if (scenario.startsWith('auto')) {
        await poll('the read on open', () => fake.log.versionReads === 1 && document.body.textContent.includes('1.5.7'));
        // autoInherited: an unresolved hold from the earlier build is stored (as after a reload with it).
        if (scenario === 'autoInherited') localStorage.setItem('su68.calibrationHold', '1');
      } else {
        await click('Request HID permission');
        await click('Read keyboard');
      }
      await idle();
      if (scenario === 'applied') {
        // Another tab's calibration holds, and so does an unresolved one from the earlier build
        // (its plain key): this calibration neither overwrites nor ends either hold.
        localStorage.setItem('su68.calibrationHold:other-tab', '1');
        localStorage.setItem('su68.calibrationHold', '1');
        await nav('Lighting');
        (await poll('Back Light', () => document.querySelector('[role="switch"][aria-label="Back Light"]:not([disabled])'))).click();
        notes.push(await note('Back Light off'));
        await idle();
      }
      await nav('Calibration');
      const before = await note('Not calibrated');
      // Before a run each key shows its stored rest reading above its fully pressed one (here the uncalibrated default).
      const storedBefore = keyValues('ESC');
      await click('Calibrate…');
      const confirmation = await note('Calibrate the keys?');
      const lost = document.querySelector('ul[aria-label="Unsaved edits the restart discards"]')?.textContent ?? '';
      const exportOffered = buttons('Export backup first').some(el => !el.disabled);
      const writesBefore = fake.log.writes.length;
      if (scenario === 'preReadUnplug' || scenario === 'preReadOtherTab') {
        // The keyboard leaves during the start's pre-read, before any calibration frame. In
        // preReadOtherTab another tab's calibration has meanwhile stored its own hold.
        const send = fake.device.sendReport;
        fake.device.sendReport = async (...args) => {
          fake.device.sendReport = send;
          if (scenario === 'preReadOtherTab') localStorage.setItem('su68.calibrationHold:other-tab', '1');
          fake.unplug();
          return send.apply(fake.device, args);
        };
      }
      await click('Start calibration');
      if (scenario === 'preReadUnplug' || scenario === 'preReadOtherTab') {
        await poll('the disconnect', () => !fake.device.opened);
        await idle();
        await new Promise(resolve => setTimeout(resolve, 500));
        return { scenario, notes, writes: fake.log.writes.slice(writesBefore), calibrating: fake.calibrating,
          held: Object.keys(localStorage).filter(key => key.startsWith('su68.calibrationHold')).sort(), viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth };
      }
      if (scenario === 'noStorage') {
        notes.push(await note('Calibration not started'));
        await idle();
        await new Promise(resolve => setTimeout(resolve, 300));
        return { scenario, notes, writes: fake.log.writes.slice(writesBefore), calibrating: fake.calibrating,
          startOffered: buttons('Calibrate…').some(el => !el.disabled), viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth };
      }
      await poll('calibrating', () => fake.calibrating);
      await note('Calibrating');
      const readButtons = buttons('Read keyboard').every(el => el.disabled);
      const finishBefore = buttons('Finish calibration').some(el => !el.disabled);
      const zeroHint = document.body.textContent.match(/No key pressed yet\.[^.]*\./)?.[0] ?? '';
      const requestsAtStart = fake.log.requests.length;
      if (scenario.startsWith('auto')) {
        // Neither a focus nor a HID connect event reads anything while calibrating.
        window.dispatchEvent(new Event('focus'));
        fake.hid.dispatchEvent(Object.assign(new Event('connect'), { device: fake.device }));
        await new Promise(resolve => setTimeout(resolve, 300));
      }
      const pressed = ['applied', 'otherUnit', 'unconfirmed', 'auto', 'autoStuck', 'autoInherited', 'autoSlowRestart', 'autoTwoUnits', 'autoConnectFirst', 'autoHiddenProbe', 'autoExplicit', 'autoOtherUnit', 'finishingVerified', 'autoTransient', 'autoTransientSilent', 'autoTransientLate', 'autoHiddenSelect'].includes(scenario) ? 68 : scenario === 'partial' || scenario === 'finishing' ? 3 : scenario === 'none' ? 0 : 2;
      for (let i = 0; i < pressed; i++) fake.pressCalibrationKey(i);
      const count = await note(`${pressed} of 68 done`);
      await poll('done keys', () => doneKeys() === pressed);
      // During the run a pressed key shows only its lowest streamed reading (ESC, index 0, falls to 1400 and rises again).
      const runLow = pressed === 0 ? keyValues('ESC') : await poll('ESC lowest reading', () => keyValues('ESC').join() === '1400' && keyValues('ESC'));
      const unpressedInRun = keyValues('SPACE');
      const missingHint = document.body.textContent.match(/\d+ keys? not pressed yet\.[^.]*\./)?.[0] ?? '';
      const quiet = fake.log.requests.length - requestsAtStart;
      if (scenario === 'unplug' || scenario === 'disconnect') {
        if (scenario === 'unplug') fake.unplug(); else await click('Disconnect');
        notes.push(await note(interrupted));
        await new Promise(resolve => setTimeout(resolve, 500));
        // The UI Disconnect shows the connect screen, with the alert on it.
        const connectScreen = [...document.querySelectorAll('.onboarding [role="alert"]')].filter(el => el.checkVisibility()).map(el => el.textContent);
        return { scenario, notes, before, confirmation, lost, exportOffered, readButtons, finishBefore, zeroHint, count, quiet, missingHint, storedBefore, runLow, unpressedInRun, connectScreen,
          writes: fake.log.writes.slice(writesBefore), viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth };
      }
      if (scenario === 'endRejected' || scenario === 'autoEndRejected') {
        // The end frame lands (the keyboard restarts), but its send rejects: not confirmed.
        const send = fake.device.sendReport;
        fake.device.sendReport = async (...args) => {
          await send.apply(fake.device, args);
          if (fake.log.writes.at(-1) === '0830020000000000000000000000000000000000') throw new DOMException('simulated rejection', 'NetworkError');
        };
      }
      await click('Finish calibration');
      if (scenario === 'autoOtherUnit') {
        notes.push(await note('Calibration was not confirmed'));
        const check = await poll('the check of the returning SU68', () => [...document.querySelectorAll('[role="status"], [role="alert"]')]
          .find(el => !el.closest('.inspector') && el.textContent.startsWith('Does not match'))?.textContent);
        await idle();
        await new Promise(resolve => setTimeout(resolve, 500));
        const shownAlerts = () => [...document.querySelectorAll('[role="alert"]')].filter(el => el.checkVisibility()).map(el => el.textContent);
        const heldAfterCheck = Object.keys(localStorage).filter(key => key.startsWith('su68.calibrationHold')).sort();
        const alertKept = shownAlerts().some(text => text.startsWith('Calibration was not confirmed'));
        // A later replug (the calibrated keyboard coming back, say) reads nothing by itself.
        const requestsBefore = fake.log.requests.length;
        fake.unplug();
        await new Promise(resolve => setTimeout(resolve, 200));
        fake.replug();
        window.dispatchEvent(new Event('focus'));
        await new Promise(resolve => setTimeout(resolve, 1500));
        const replugRequests = fake.log.requests.length - requestsBefore;
        const readOffered = buttons('Read keyboard').some(el => !el.disabled);
        // The user's own Read keyboard checks the run again: "Does not match" replaces the alert.
        await click('Read keyboard');
        await idle();
        for (let i = 0; i < 40 && shownAlerts().some(text => text.startsWith('Calibration was not confirmed')); i++) await new Promise(resolve => setTimeout(resolve, 50));
        return { scenario, notes: [...notes, check], heldAfterCheck, alertKept, replugRequests, readOffered,
          explicit: { alerts: shownAlerts(), held: Object.keys(localStorage).filter(key => key.startsWith('su68.calibrationHold')).sort() }, writes: fake.log.writes.slice(writesBefore),
          viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth };
      }
      if (scenario === 'autoHiddenProbe') {
        // The keyboard leaves after the 3 s wait and returns; the tab is hidden while the watch's
        // presence check is pending: no read starts, then or later in the window; the hold stays.
        notes.push(await note('Calibration was not confirmed'));
        let returned = false;
        fake.hid.addEventListener('connect', () => { returned = true; });
        const getDevices = fake.hid.getDevices;
        let pending = 0;
        fake.hid.getDevices = async () => { pending++; await new Promise(resolve => setTimeout(resolve, 900)); pending--; return getDevices(); };
        await poll('the return', () => returned);
        await poll('the watch\'s presence check', () => pending > 0);
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
        const requestsBefore = fake.log.requests.length;
        await new Promise(resolve => setTimeout(resolve, 9000));
        const result = { scenario, notes, requests: fake.log.requests.length - requestsBefore, held: Object.keys(localStorage).filter(key => key.startsWith('su68.calibrationHold')).sort(), versionReads: fake.log.versionReads,
          writes: fake.log.writes.slice(writesBefore), viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth };
        delete document.visibilityState;
        fake.hid.getDevices = getDevices;
        return result;
      }
      if (scenario === 'autoHiddenSelect') {
        // The keyboard leaves and returns; the watch's check finds it, and the tab is hidden while the
        // read's own enumeration is pending: the keyboard is not opened, then or later in the window.
        notes.push(await note('Calibration was not confirmed'));
        const getDevices = fake.hid.getDevices;
        let probed = false;
        let selecting = false;
        fake.hid.getDevices = async () => {
          // (The read's selection runs under the probe too, so its stack names probeReturn as well.)
          const stack = new Error().stack ?? '';
          if (!/requestSu68Device/.test(stack)) { if (/probeReturn/.test(stack)) probed = true; return getDevices(); }
          if (!probed || selecting) return getDevices();
          selecting = true;
          Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
          await new Promise(resolve => setTimeout(resolve, 300));
          return getDevices();
        };
        const requestsBefore = fake.log.requests.length;
        await poll('the read\'s enumeration', () => selecting);
        await new Promise(resolve => setTimeout(resolve, 9000));
        const result = { scenario, notes, probed, selecting, opened: fake.device.opened, requests: fake.log.requests.length - requestsBefore,
          held: Object.keys(localStorage).filter(key => key.startsWith('su68.calibrationHold')).sort(),
          writes: fake.log.writes.slice(writesBefore), viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth };
        delete document.visibilityState;
        fake.hid.getDevices = getDevices;
        return result;
      }
      if (scenario === 'autoExplicit') {
        // Two SU68s while the keyboard leaves and returns (nothing read); then the other one goes and
        // the user reads at once: that read checks the run and ends the watch, which reads no more.
        notes.push(await note('Calibration was not confirmed'));
        const { vendorId, productId, productName, collections } = fake.device;
        const other = Object.assign(new EventTarget(), { vendorId, productId, productName, collections, opened: false,
          open: async () => { throw new DOMException('Other unit', 'NotAllowedError'); }, close: async () => {}, sendReport: async () => {},
          sendFeatureReport: async () => {}, receiveFeatureReport: async () => new DataView(new ArrayBuffer(64)) });
        const getDevices = fake.hid.getDevices;
        fake.hid.getDevices = async () => [...await getDevices(), other];
        let returned = false;
        fake.hid.addEventListener('connect', () => { returned = true; });
        await poll('the return', () => returned);
        await new Promise(resolve => setTimeout(resolve, 300));
        fake.hid.getDevices = getDevices;
        await click('Read keyboard');
        const check = await poll('the check', () => [...document.querySelectorAll('[role="status"], [role="alert"]')]
          .find(el => !el.closest('.inspector') && el.textContent.includes('Calibration verified'))?.textContent);
        await idle();
        const readsAfterCheck = fake.log.versionReads;
        await new Promise(resolve => setTimeout(resolve, 3000));
        return { scenario, notes: [...notes, check], readsAfterCheck, versionReads: fake.log.versionReads, held: Object.keys(localStorage).filter(key => key.startsWith('su68.calibrationHold')).sort(),
          writes: fake.log.writes.slice(writesBefore), viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth };
      }
      if (scenario.startsWith('autoTransient')) {
        await poll('the end frame', () => fake.log.writes.includes('0830020000000000000000000000000000000000'));
        const { vendorId, productId, productName, collections } = fake.device;
        const unit = name => Object.assign(new EventTarget(), { vendorId, productId, productName, collections, opened: false,
          open: async () => { window.su68Used = [...(window.su68Used ?? []), name]; throw new DOMException('Other unit', 'NotAllowedError'); },
          close: async () => {}, sendReport: async () => { window.su68Used = [...(window.su68Used ?? []), name]; },
          sendFeatureReport: async () => {}, receiveFeatureReport: async () => new DataView(new ArrayBuffer(64)) });
        const unitC = unit('C');
        const unitB = unit('B');
        const getDevices = fake.hid.getDevices;
        let left = false;
        fake.hid.addEventListener('disconnect', event => { if (event.device === fake.device) left = true; });
        fake.hid.getDevices = async () => [...await getDevices(), unitC];
        notes.push(await note('Calibration was not confirmed'));
        // The calibrated keyboard leaves (5 s after the end frame) and does not return.
        await poll('the leave', () => left);
        await new Promise(resolve => setTimeout(resolve, 300));
        const requestsBefore = fake.log.requests.length;
        let probed = false;
        let selected = 0;
        if (scenario === 'autoTransientLate') {
          fake.hid.getDevices = async () => {
            const base = await getDevices();
            // (The read's selection runs under the probe too, so its stack names probeReturn as well.)
            const stack = new Error().stack ?? '';
            if (/requestSu68Device/.test(stack) && probed) { selected++; return [...base, unitB, unitC]; }
            if (/probeReturn/.test(stack)) probed = true;
            return [...base, unitB];
          };
          fake.hid.dispatchEvent(Object.assign(new Event('connect'), { device: unitB }));
          await new Promise(resolve => setTimeout(resolve, 3000));
          await idle();
          return { scenario, notes, used: window.su68Used ?? [], requests: fake.log.requests.length - requestsBefore, probed, selected,
            held: Object.keys(localStorage).filter(key => key.startsWith('su68.calibrationHold')).sort(),
            writes: fake.log.writes.slice(writesBefore), viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth };
        }
        // B connects and leaves within 150 ms, before the watch's next probe.
        let bListed = true;
        fake.hid.getDevices = async () => [...await getDevices(), unitC, ...(bListed ? [unitB] : [])];
        fake.hid.dispatchEvent(Object.assign(new Event('connect'), { device: unitB }));
        await new Promise(resolve => setTimeout(resolve, 150));
        bListed = false;
        if (scenario === 'autoTransient') fake.hid.dispatchEvent(Object.assign(new Event('disconnect'), { device: unitB }));
        await new Promise(resolve => setTimeout(resolve, 6000));
        await idle();
        return { scenario, notes, used: window.su68Used ?? [], requests: fake.log.requests.length - requestsBefore,
          held: Object.keys(localStorage).filter(key => key.startsWith('su68.calibrationHold')).sort(),
          writes: fake.log.writes.slice(writesBefore), viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth };
      }
      if (scenario === 'autoTwoUnits' || scenario === 'autoConnectFirst') {
        // autoConnectFirst: the other unit connects before the calibrated keyboard leaves, and the
        // calibrated keyboard does not come back: that connect is not its return, so the other unit
        // (then the only SU68 present) is never read.
        // autoTwoUnits: a second granted SU68 is present from the end on; the calibrated keyboard leaves after the
        // 3 s wait and returns. Studio cannot tell which one returned (two present), and the other
        // unit is never opened: the hold and the alert stay, and Read keyboard is offered.
        // The other unit arrives as soon as the end frame is written, well before the leave (4–5 s).
        await poll('the end frame', () => fake.log.writes.includes('0830020000000000000000000000000000000000'));
        const { vendorId, productId, productName, collections } = fake.device;
        const other = Object.assign(new EventTarget(), { vendorId, productId, productName, collections, opened: false,
          open: async () => { window.su68OtherUsed = (window.su68OtherUsed ?? 0) + 1; throw new DOMException('Other unit', 'NotAllowedError'); },
          close: async () => {}, sendReport: async () => { window.su68OtherUsed = (window.su68OtherUsed ?? 0) + 1; },
          sendFeatureReport: async () => {}, receiveFeatureReport: async () => new DataView(new ArrayBuffer(64)) });
        const getDevices = fake.hid.getDevices;
        // autoConnectFirst: the connect must come while the calibrated keyboard is still present.
        const presentAtConnect = (await getDevices()).includes(fake.device);
        fake.hid.getDevices = async () => [...await getDevices(), other];
        if (scenario === 'autoConnectFirst') fake.hid.dispatchEvent(Object.assign(new Event('connect'), { device: other }));
        notes.push(await note('Calibration was not confirmed'));
        const requestsBefore = fake.log.requests.length;
        await new Promise(resolve => setTimeout(resolve, 11000));
        await idle();
        return { scenario, notes, presentAtConnect, otherUsed: window.su68OtherUsed ?? 0, requests: fake.log.requests.length - requestsBefore, held: Object.keys(localStorage).filter(key => key.startsWith('su68.calibrationHold')).sort(),
          alerts: [...document.querySelectorAll('[role="alert"]')].filter(el => el.checkVisibility()).map(el => el.textContent),
          readOffered: buttons('Read keyboard').some(el => !el.disabled), writes: fake.log.writes.slice(writesBefore),
          viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth };
      }
      if (scenario === 'autoSlowRestart') {
        // The keyboard leaves only after the 3 s wait (not confirmed), then returns: within 10 s of
        // the end Studio reads it by itself, checks it and ends the hold.
        notes.push(await note('Calibration was not confirmed'));
        const heldAtEnd = Object.keys(localStorage).filter(key => key.startsWith('su68.calibrationHold')).sort();
        const check = await poll('the check of the returning keyboard', () => [...document.querySelectorAll('[role="status"], [role="alert"]')]
          .find(el => !el.closest('.inspector') && el.textContent.includes('Calibration verified'))?.textContent);
        await idle();
        await new Promise(resolve => setTimeout(resolve, 500));
        const alerts = [...document.querySelectorAll('[role="alert"]')].filter(el => el.checkVisibility()).map(el => el.textContent);
        const statuses = [...document.querySelectorAll('[role="status"]')].filter(el => el.checkVisibility()).map(el => el.textContent);
        return { scenario, alerts, statuses, notes: [...notes, check], heldAtEnd, held: Object.keys(localStorage).filter(key => key.startsWith('su68.calibrationHold')).sort(), versionReads: fake.log.versionReads,
          writes: fake.log.writes.slice(writesBefore), viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth };
      }
      if (scenario === 'autoEndRejected') {
        // The same with automatic reads: the keyboard leaves (30 ms) and returns (300 ms) during the
        // 3 s wait, before the watch starts; it is read by itself, but with two keys pressed its check
        // cannot show it is the keyboard calibrated: the hold and the alert stay.
        notes.push(await note('Calibration was not confirmed'));
        const check = await poll('the automatic check', () => [...document.querySelectorAll('[role="status"], [role="alert"]')]
          .find(el => !el.closest('.inspector') && el.textContent.includes('not verifiable'))?.textContent);
        await idle();
        const shownAlerts = () => [...document.querySelectorAll('[role="alert"]')].filter(el => el.checkVisibility()).map(el => el.textContent);
        await new Promise(resolve => setTimeout(resolve, 2000));
        const auto = { check, alerts: shownAlerts(), held: Object.keys(localStorage).filter(key => key.startsWith('su68.calibrationHold')).sort(), versionReads: fake.log.versionReads,
          readOffered: buttons('Read keyboard').some(el => !el.disabled) };
        // The user's own Read keyboard checks the run again, settles the alert and ends the hold.
        await click('Read keyboard');
        await idle();
        for (let i = 0; i < 40 && shownAlerts().some(text => text.startsWith('Calibration was not confirmed')); i++) await new Promise(resolve => setTimeout(resolve, 50));
        const explicit = { alerts: shownAlerts(), held: Object.keys(localStorage).filter(key => key.startsWith('su68.calibrationHold')).sort() };
        return { scenario, notes, ...auto, explicit,
          writes: fake.log.writes.slice(writesBefore), viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth };
      }
      if (scenario === 'endRejected') {
        await poll('the end frame', () => fake.log.writes.includes('0830020000000000000000000000000000000000'));
        await poll('the restart', () => !fake.device.opened);
        await idle();
        await new Promise(resolve => setTimeout(resolve, 800));
        const shownAlerts = () => [...document.querySelectorAll('[role="alert"]')].filter(el => el.checkVisibility()).map(el => el.textContent);
        const notesAtEnd = [...document.querySelectorAll('[role="status"], [role="alert"]')].map(el => el.textContent);
        const heldAtEnd = Object.keys(localStorage).filter(key => key.startsWith('su68.calibrationHold')).sort();
        const alertAtEnd = shownAlerts().some(text => text.startsWith('Calibration was not confirmed'));
        // With ?autoread=0 nothing reads it by itself; an explicit Read keyboard checks the run and
        // settles the alert.
        await new Promise(resolve => setTimeout(resolve, 800)); // the keyboard returns 300 ms after leaving
        await click('Read keyboard');
        const check = await poll('the calibration check', () => [...document.querySelectorAll('[role="status"], [role="alert"]')]
          .find(el => !el.closest('.inspector') && el.textContent.includes('not verifiable'))?.textContent);
        await idle();
        // The alert list updates a render after the check note (at most 2 s).
        for (let i = 0; i < 40 && shownAlerts().some(text => text.startsWith('Calibration was not confirmed')); i++) await new Promise(resolve => setTimeout(resolve, 50));
        return { scenario, notes: notesAtEnd, heldAtEnd, alertAtEnd, check, alertAfterRead: shownAlerts().some(text => text.startsWith('Calibration was not confirmed')), alertsAfter: shownAlerts(),
          writes: fake.log.writes.slice(writesBefore), held: Object.keys(localStorage).filter(key => key.startsWith('su68.calibrationHold')).sort(),
          viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth };
      }
      if (scenario === 'autoStuck') {
        // Returning to the window while Finish waits for the restart reads nothing, then or later.
        await new Promise(resolve => setTimeout(resolve, 1000));
        window.dispatchEvent(new Event('focus'));
        fake.hid.dispatchEvent(Object.assign(new Event('connect'), { device: fake.device }));
        notes.push(await note('Calibration was not confirmed'));
        await idle();
        const requestsAfterEnd = fake.log.requests.length;
        // Another HID device (not an SU68) leaving the bus does not end the hold, nor is it taken
        // for the calibrated keyboard leaving during the 10 s watch.
        fake.hid.dispatchEvent(Object.assign(new Event('disconnect'), { device: { vendorId: 0x1234, productId: 1, productName: 'Other', collections: [] } }));
        // Nor another SU68 (the same IDs, a different device) leaving: the hold and the watch are
        // that keyboard's, and the one still present may still be calibrating.
        const { vendorId, productId, productName, collections } = fake.device;
        fake.hid.dispatchEvent(Object.assign(new Event('disconnect'), { device: { vendorId, productId, productName, collections } }));
        await new Promise(resolve => setTimeout(resolve, 800));
        // Nor does a later return to the window (past the 3 s interval), nor the 10 s watch for a
        // returning keyboard (it never left the bus): the keyboard may still be calibrating. The
        // checks below run after that window.
        await new Promise(resolve => setTimeout(resolve, 9500));
        window.dispatchEvent(new Event('focus'));
        document.dispatchEvent(new Event('visibilitychange'));
        await new Promise(resolve => setTimeout(resolve, 800));
        const readAfterEnd = fake.log.requests.length - requestsAfterEnd;
        const otherDevice = readAfterEnd;
        const versionReadsAtEnd = fake.log.versionReads;
        const readOffered = buttons('Read keyboard').some(el => !el.disabled);
        // Nor does the keyboard itself leaving and returning after the 10 s watch (it may still be calibrating).
        const requestsBeforeReplug = fake.log.requests.length;
        fake.unplug();
        await new Promise(resolve => setTimeout(resolve, 200));
        fake.replug();
        window.dispatchEvent(new Event('focus'));
        await new Promise(resolve => setTimeout(resolve, 1000));
        const ownReplug = fake.log.requests.length - requestsBeforeReplug;
        return { scenario, notes, before, otherDevice, ownReplug, held: Object.keys(localStorage).filter(key => key.startsWith('su68.calibrationHold')).sort(), confirmation, lost, exportOffered, readButtons, finishBefore, zeroHint, count, quiet, missingHint,
          storedBefore, runLow, unpressedInRun, readAfterEnd, versionReads: versionReadsAtEnd, readOffered,
          writes: fake.log.writes.slice(writesBefore), viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth };
      }
      if (scenario === 'finishing') {
        await note('Finishing: the keyboard saves the calibration and restarts');
        await click('Disconnect');
        notes.push(await note(endUnknown));
        await new Promise(resolve => setTimeout(resolve, 300));
        const stray = document.body.textContent.includes(interrupted);
        return { scenario, notes, before, confirmation, lost, exportOffered, readButtons, finishBefore, zeroHint, count, quiet, missingHint, storedBefore, runLow, unpressedInRun, stray,
          writes: fake.log.writes.slice(writesBefore), viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth };
      }
      if (scenario === 'finishingVerified') {
        await note('Finishing: the keyboard saves the calibration and restarts');
        await click('Disconnect');
        notes.push(await note(endUnknown));
        const shownAlerts = () => [...document.querySelectorAll('[role="alert"]')].filter(el => el.checkVisibility()).map(el => el.textContent);
        const connectScreen = [...document.querySelectorAll('.onboarding [role="alert"]')].filter(el => el.checkVisibility()).map(el => el.textContent);
        // The keyboard restarts (it leaves 2 s after the end frame) before the user connects.
        await new Promise(resolve => setTimeout(resolve, 3000));
        await click('Request HID permission');
        notes.push(await note('Calibration verified'));
        // The alert list updates a render later.
        let alertsAfter = shownAlerts();
        for (let i = 0; i < 20 && alertsAfter.some(text => text.includes(endUnknown)); i++) { await new Promise(resolve => setTimeout(resolve, 50)); alertsAfter = shownAlerts(); }
        return { scenario, notes, before, confirmation, lost, exportOffered, readButtons, finishBefore, zeroHint, count, quiet, missingHint, storedBefore, runLow, unpressedInRun, connectScreen, alertsAfter, writes: fake.log.writes.slice(writesBefore), viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth };
      }
      notes.push(await note(sentNote));
      if (scenario === 'autoInherited') {
        // This calibration's confirmed restart ends only its own hold: the inherited one keeps the
        // returning keyboard unread.
        await poll('the restart', () => !fake.device.opened);
        await new Promise(resolve => setTimeout(resolve, 1500));
        return { scenario, notes, versionReads: fake.log.versionReads, held: Object.keys(localStorage).filter(key => key.startsWith('su68.calibrationHold')).sort(),
          writes: fake.log.writes.slice(writesBefore), viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth };
      }
      if (scenario === 'auto') {
        const check = await poll('the check of the returning keyboard', () => [...document.querySelectorAll('[role="status"], [role="alert"]')]
          .find(el => !el.closest('.inspector') && el.textContent.includes('Calibration verified'))?.textContent);
        await idle();
        await new Promise(resolve => setTimeout(resolve, 500));
        return { scenario, notes: [...notes, check], before, confirmation, lost, exportOffered, readButtons, finishBefore, zeroHint, count, quiet, missingHint,
          storedBefore, runLow, unpressedInRun, versionReads: fake.log.versionReads, after: await note('Calibrated'), storedAfter: keyValues('ESC'),
          writes: fake.log.writes.slice(writesBefore), viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth };
      }
      await idle();
      const holdsAfterRestart = Object.keys(localStorage).filter(key => key.startsWith('su68.calibrationHold')).sort();
      // Studio leaves the returning keyboard alone until the user reads it.
      const requestsAfterEnd = fake.log.requests.length;
      await new Promise(resolve => setTimeout(resolve, 600));
      const untouched = fake.log.requests.length === requestsAfterEnd && !fake.device.opened;
      const top = [...document.querySelectorAll('.status-item')].map(el => el.textContent).join(' | ');
      const pending = await note('Last run:');
      await click('Read keyboard');
      await idle();
      const checkText = scenario === 'applied' ? 'Calibration verified' : scenario === 'partial' || scenario === 'none' ? 'not verifiable' : 'Does not match the last calibration run';
      // The note under the save bar, not the section's own line with the same sentence: an alert
      // reaches the save bar one render after the section shows its line.
      notes.push(await poll(checkText, () => [...document.querySelectorAll('[role="status"], [role="alert"]')]
        .find(el => !el.closest('.inspector') && el.textContent.includes(checkText))?.textContent));
      const sectionCheck = [...document.querySelectorAll('.inspector [role="status"]')].map(el => el.textContent).find(text => text.includes(checkText)) ?? '';
      const after = await note(scenario === 'applied' || scenario === 'otherUnit' ? 'Calibrated' : scenario === 'partial' || scenario === 'none' ? 'Incomplete calibration' : 'Not calibrated');
      const unsavedAfter = unsaved();
      const storedAfter = keyValues('ESC');
      // The check belongs to the page it was computed on: after Disconnect and another read it is gone.
      let checkAfterReread = null;
      if (scenario === 'applied') {
        await click('Disconnect');
        await click('Request HID permission');
        await idle();
        await note('Calibrated');
        checkAfterReread = [...document.querySelectorAll('.inspector [role="status"]')].map(el => el.textContent)
          .filter(text => /Calibration verified|Does not match|not verifiable|Last run/.test(text));
      }
      return { scenario, notes, before, after, confirmation, lost, exportOffered, readButtons, finishBefore, zeroHint, count, quiet, missingHint, storedBefore, runLow, unpressedInRun,
        untouched, top, pending, sectionCheck, checkAfterReread, holdsAfterRestart, holdsAfterRead: Object.keys(localStorage).filter(key => key.startsWith('su68.calibrationHold')).sort(), storedAfter, unsaved: unsavedAfter, writes: fake.log.writes.slice(writesBefore),
        viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth };
    }, { scenario, interrupted, endUnknown, sentNote });

    if (scenario === 'preReadUnplug' || scenario === 'preReadOtherTab') {
      assert.deepEqual(result.writes, [], 'no calibration frame');
      assert.equal(result.calibrating, false);
      assert.deepEqual(result.held, scenario === 'preReadUnplug' ? [] : ['su68.calibrationHold:other-tab'],
        'a start that failed before its start frame leaves no hold of its own, and keeps another tab\'s');
      return result;
    }
    if (scenario === 'disconnect') assert.deepEqual(result.connectScreen, [interrupted], 'the connect screen shows the interrupted-calibration alert');
    if (scenario === 'unplug') assert.deepEqual(result.connectScreen, [], 'a cable unplug keeps Studio');
    if (scenario === 'autoOtherUnit') {
      assert.deepEqual(result.writes, [START, END], 'each frame once');
      assert.match(result.notes.at(-1), /^Does not match the last calibration run/);
      assert.equal(result.heldAfterCheck.length, 1, 'a returning SU68 that does not match keeps the hold');
      assert.equal(result.alertKept, true, 'and the alert');
      assert.equal(result.replugRequests, 0, 'a later replug reads nothing');
      assert.equal(result.readOffered, true, 'Read keyboard is offered');
      assert.ok(!result.explicit.alerts.some(text => text.startsWith('Calibration was not confirmed')), 'Read keyboard checks the run again and settles the alert');
      assert.ok(result.explicit.alerts.some(text => text.startsWith('Does not match')), 'with its own check');
      assert.deepEqual(result.explicit.held, [], 'and ends the hold');
      return result;
    }
    if (scenario === 'autoHiddenProbe') {
      assert.deepEqual(result.writes, [START, END], 'each frame once');
      assert.equal(result.requests, 0, 'hidden during the presence check: no read starts');
      assert.equal(result.held.length, 1, 'the hold stays');
      return result;
    }
    if (scenario === 'autoHiddenSelect') {
      assert.deepEqual(result.writes, [START, END], 'each frame once');
      assert.ok(result.probed && result.selecting, 'the watch found the keyboard and the read enumerated');
      assert.equal(result.opened, false, 'hidden during the read\'s enumeration: the keyboard is not opened');
      assert.equal(result.requests, 0, 'nothing is read');
      assert.equal(result.held.length, 1, 'the hold stays');
      return result;
    }
    if (scenario === 'autoExplicit') {
      assert.deepEqual(result.writes, [START, END], 'each frame once');
      assert.equal(result.notes.at(-1), 'Calibration verified (68 of 68 keys match this run)');
      assert.deepEqual(result.held, [], 'the explicit read ends the hold');
      assert.equal(result.versionReads, result.readsAfterCheck, 'and the watch, which reads no more');
      return result;
    }
    if (scenario.startsWith('autoTransient')) {
      assert.deepEqual(result.writes, [START, END], 'each frame once');
      assert.deepEqual(result.used, [], 'neither the transient SU68 nor the one still present is opened');
      assert.equal(result.requests, 0, 'nothing is read');
      assert.equal(result.held.length, 1, 'the hold stays');
      if (scenario === 'autoTransientLate') assert.ok(result.probed && result.selected > 0, 'the probe saw B alone and the selection enumerated again');
      return result;
    }
    if (scenario === 'autoTwoUnits' || scenario === 'autoConnectFirst') {
      assert.deepEqual(result.writes, [START, END], 'each frame once');
      assert.equal(result.presentAtConnect, true, 'the other unit arrives before the calibrated keyboard leaves');
      assert.equal(result.otherUsed, 0, 'the other SU68 is never opened');
      assert.equal(result.requests, 0, 'nor the calibrated keyboard read (two present)');
      assert.equal(result.held.length, 1, 'the hold stays');
      assert.ok(result.alerts.some(text => text.includes('Calibration may still be running')), 'the alert stays');
      assert.equal(result.readOffered, true, 'Read keyboard is offered');
      return result;
    }
    if (scenario === 'autoSlowRestart') {
      assert.deepEqual(result.writes, [START, END], 'each frame once');
      assert.equal(result.heldAtEnd.length, 1, 'held while the restart is not confirmed');
      assert.equal(result.notes.at(-1), 'Calibration verified (68 of 68 keys match this run)');
      assert.deepEqual(result.held, [], 'the read of the returning keyboard ends the hold');
      assert.ok(!result.alerts.some(text => text.includes('Calibration may still be running')), 'the read of the returning keyboard settles the calibration alert');
      assert.equal(result.versionReads, 3, 'the read on open, the start gate, the returning keyboard');
      return result;
    }
    if (scenario === 'autoInherited') {
      assert.deepEqual(result.writes, [START, END], 'each frame once');
      assert.equal(result.versionReads, 2, 'the returning keyboard is not read while an inherited hold remains');
      assert.deepEqual(result.held, ['su68.calibrationHold'], 'only this calibration\'s own hold ended');
      return result;
    }
    if (scenario === 'autoEndRejected') {
      assert.deepEqual(result.writes, [START, END], 'each frame once');
      assert.match(result.check, /^2 of 68 keys pressed; not verifiable(Details.*may be another unit)?/, 'the returning keyboard is read by itself and checked');
      assert.ok(result.alerts.some(text => text.startsWith('Calibration was not confirmed')), 'not verified: the alert stays');
      assert.equal(result.held.length, 1, 'and the hold');
      assert.equal(result.readOffered, true, 'Read keyboard is offered');
      assert.equal(result.versionReads, 3, 'the read on open, the start gate, the returning keyboard');
      assert.ok(!result.explicit.alerts.some(text => text.startsWith('Calibration was not confirmed')), 'Read keyboard then settles the alert');
      assert.deepEqual(result.explicit.held, [], 'and ends the hold');
      return result;
    }
    if (scenario === 'endRejected') {
      assert.deepEqual(result.writes, [START, END], 'each frame once');
      assert.ok(result.notes.some(text => /not confirmed/i.test(text)), `not confirmed (${result.notes.join(' | ')})`);
      assert.equal(result.heldAtEnd.length, 1, 'an unconfirmed end keeps the hold, even though the keyboard left the bus');
      assert.equal(result.alertAtEnd, true);
      assert.equal(result.check, '2 of 68 keys pressed; not verifiable', 'Read keyboard shows the check of the run (two keys)');
      assert.equal(result.alertAfterRead, false, 'the explicit read\'s calibration check settles the alert ' + JSON.stringify(result.alertsAfter));
      assert.deepEqual(result.held, [], 'and ends the hold');
      return result;
    }
    if (scenario === 'noStorage') {
      assert.deepEqual(result.writes, [], 'no frame without a stored hold');
      assert.equal(result.calibrating, false);
      assert.match(result.notes.at(-1), /Calibration not started: this browser refuses site storage.*No frame was sent\./);
      assert.equal(result.startOffered, true, 'Calibrate is offered again');
      return result;
    }

    if (scenario === 'autoStuck') {
      // A reload does not end the hold: the reloaded page reads nothing by itself. An explicit read
      // that fails (as one to a keyboard still calibrating would) keeps it; one that succeeds ends it.
      await page.goto(target.href);
      result.hold = await page.evaluate(async () => {
        const fake = window.su68Fake;
        const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
        const poll = async (label, read) => {
          for (let i = 0; i < 600; i++) { const found = read(); if (found) return found; await sleep(50); }
          throw Error(`Missing ${label}`);
        };
        const readButton = () => [...document.querySelectorAll('button')].find(el => el.textContent.trim() === 'Read keyboard' && !el.disabled);
        const idle = () => poll('idle', () => ![...document.querySelectorAll('.status-value')].some(el => el.textContent.includes('Working')));
        const fullReads = () => fake.log.requests.join(',').split('2,4,19,').length - 1;
        await poll('Read keyboard after the reload', readButton);
        await sleep(1500);
        window.dispatchEvent(new Event('focus'));
        await sleep(800);
        const onReload = fake.log.requests.length;
        const reloadNote = [...document.querySelectorAll('[role="alert"]')].some(el => el.textContent.includes('Calibration may still be running on the keyboard'));
        const send = fake.device.sendReport;
        let failOnce = true;
        fake.device.sendReport = async (...args) => { if (failOnce) { failOnce = false; throw Error('simulated send failure'); } return send.apply(fake.device, args); };
        (await poll('Read keyboard', readButton)).click();
        await idle();
        await sleep(3100);
        let reads = fullReads();
        window.dispatchEvent(new Event('focus'));
        await sleep(800);
        const afterFailedRead = fullReads() - reads;
        const heldAfterFailure = Object.keys(localStorage).filter(key => key.startsWith('su68.calibrationHold')).sort().length > 0;
        (await poll('Read keyboard again', () => readButton() ?? [...document.querySelectorAll('button')].find(el => el.textContent.trim() === 'Read again' && !el.disabled))).click();
        await poll('the explicit read', () => fullReads() === reads + 1);
        await idle();
        await sleep(3100);
        reads = fullReads();
        window.dispatchEvent(new Event('focus'));
        await poll('the automatic read after the hold', () => fullReads() === reads + 1);
        return { onReload, reloadNote, afterFailedRead, heldAfterFailure, afterSuccess: fullReads() - reads, held: Object.keys(localStorage).filter(key => key.startsWith('su68.calibrationHold')).sort() };
      });
    }

    assert.deepEqual(result.viewport, [1280, 720]);
    assert.ok(result.width <= 1280, `no horizontal scroll (${result.width})`);
    assert.match(result.confirmation, /restarts: unsaved changes on the keyboard are lost \(pressing Fn during calibration may save device settings and lighting first; not measured\)/);
    assert.match(result.confirmation, /calibrating again, or by Fn \+ O, which resets every setting/);
    assert.equal(result.exportOffered, true);
    assert.equal(result.readButtons, true, 'reads are blocked while calibrating');
    assert.equal(result.finishBefore, true, 'Finish is offered before any key: the end frame is the only way out');
    assert.equal(result.zeroHint, "No key pressed yet. Finishing still saves and restarts; the result can't be verified.");
    assert.deepEqual(result.storedBefore, ['2500', '2300'], 'a key shows its stored rest reading above its pressed one');
    assert.deepEqual(result.runLow, scenario === 'none' ? [] : ['1400'], 'a pressed key shows its lowest streamed reading during the run');
    if (!['applied', 'otherUnit', 'unconfirmed', 'auto', 'autoStuck', 'finishingVerified'].includes(scenario)) assert.deepEqual(result.unpressedInRun, [], 'an unpressed key shows no reading during the run');
    if (scenario === 'applied') assert.deepEqual(result.storedAfter, ['2600', '1400'], 'the next read shows the saved rest and pressed readings');
    if (scenario === 'unconfirmed') assert.deepEqual(result.storedAfter, ['2500', '2300'], 'an unchanged page still shows the old readings');
    assert.equal(result.quiet, 0, 'no read while keys are pressed');
    if (['applied', 'unconfirmed', 'otherUnit', 'partial', 'none'].includes(scenario)) {
      assert.deepEqual(result.writes, [START, END], 'each frame once, never retried');
      assert.equal(result.untouched, true, 'the returning keyboard is not read or opened before Read keyboard');
      assert.match(result.top, /Not read/, 'the session is cleared');
      assert.doesNotMatch(result.top, /1\.5\.7/);
    }
    if (scenario === 'autoStuck') {
      assert.deepEqual(result.writes, [START, END], 'each frame once');
      assert.match(result.notes.at(-1), /may still be running on the keyboard/);
      assert.equal(result.readAfterEnd, 0, 'nothing is read while the keyboard may still be calibrating');
      assert.equal(result.otherDevice, 0, 'another HID device or another SU68 leaving does not end the hold');
      assert.equal(result.ownReplug, 0, 'the keyboard itself leaving and returning does not end the hold');
      assert.equal(result.held.length, 1, 'the hold is kept for a reload');
      assert.deepEqual(result.hold, { onReload: 0, reloadNote: true, afterFailedRead: 0, heldAfterFailure: true, afterSuccess: 1, held: [] },
        'after a reload nothing is read by itself; a failed explicit read keeps the hold, a successful one ends it');
      assert.equal(result.readOffered, true, 'Read keyboard is offered outside debug mode while part of the keyboard is not shown');
      assert.equal(result.versionReads, 2, 'the read on open and the start\'s firmware gate only');
    }
    if (scenario === 'auto') {
      assert.deepEqual(result.writes, [START, END], 'each frame once; the automatic reads send no frame');
      // DEV_INFO: the read on open, the start's firmware gate, then once when the keyboard returned.
      assert.equal(result.versionReads, 3, 'the returning keyboard is read once');
      assert.equal(result.notes.at(-1), 'Calibration verified (68 of 68 keys match this run)');
      assert.match(result.after, /Calibrated/);
      assert.deepEqual(result.storedAfter, ['2600', '1400'], 'the automatic read shows the saved readings');
    }
    if (scenario === 'applied') {
      assert.deepEqual(result.holdsAfterRestart, ['su68.calibrationHold', 'su68.calibrationHold:other-tab'], 'a confirmed restart ends only this calibration\'s hold');
      assert.deepEqual(result.holdsAfterRead, [], 'an explicit read that succeeds ends every hold');
      assert.match(result.lost, /Back Light off/);
      assert.equal(result.missingHint, '');
      assert.match(result.pending, /Last run: 68 of 68 keys\. The next read of the keyboard checks it\./);
      assert.equal(result.notes.at(-1), 'Calibration verified (68 of 68 keys match this run)');
      assert.equal(result.sectionCheck, 'Calibration verified (68 of 68 keys match this run).');
      assert.deepEqual(result.checkAfterReread, [], 'a later read of the page does not carry the check');
      assert.match(result.unsaved, /No unsaved changes recorded/, 'the restart discarded the unsaved edit');
    } else if (scenario === 'unconfirmed') {
      assert.match(result.notes.at(-1), /^Does not match the last calibration run \(\d+ of 68 keys match; page 0x18 is unchanged since before the run/);
    } else if (scenario === 'otherUnit') {
      assert.equal(result.notes.at(-1), "Does not match the last calibration run (0 of 68 keys match; 68 of 68 keys hold a min other than this run's)");
    } else if (scenario === 'partial') {
      assert.equal(result.missingHint, "65 keys not pressed yet. Finish now: the result can't be verified.");
      assert.match(result.pending, /Last run: 3 of 68 keys pressed; not verifiable/);
      assert.equal(result.notes.at(-1), '3 of 68 keys pressed; not verifiable');
    } else if (scenario === 'none') {
      assert.equal(result.missingHint, '');
      assert.match(result.pending, /Last run: 0 of 68 keys pressed; not verifiable/);
      assert.equal(result.notes.at(-1), '0 of 68 keys pressed; not verifiable');
    } else if (scenario === 'finishingVerified') {
      assert.deepEqual(result.writes, [START, END], 'each frame once');
      assert.ok(result.connectScreen.some(text => text.includes(endUnknown)), `the alert is on the connect screen (${result.connectScreen})`);
      assert.match(result.notes.at(-1), /Calibration verified \(68 of 68 keys match this run\)/);
      assert.ok(!result.alertsAfter.some(text => text.includes(endUnknown)), `the verified check settles the alert (${result.alertsAfter})`);
    } else if (scenario === 'finishing') {
      assert.deepEqual(result.writes, [START, END], 'each frame once');
      assert.equal(result.stray, false, 'not the "still calibrating" note: the end frame was sent');
    } else if (!scenario.startsWith('auto')) {
      assert.deepEqual(result.writes, [START], 'the end frame is never sent');
    }
    return result;
  } finally {
    try {
      if (script) await page.cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier: script.identifier });
    } finally { await page.cdp('Emulation.clearDeviceMetricsOverride'); }
  }
}
