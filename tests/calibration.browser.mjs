import assert from 'node:assert/strict';
import { bases, programmingTokens } from './fixtures/j2w68-hardware.mjs';
import { auxLighting } from './fixtures/j2w68-aux-lighting.mjs';
import { createFakeSu68 } from './fixtures/fake-su68-hid.mjs';

// Run on a new agent-owned Ego page against the local Studio Vite server at
// 1280 × 720. A simulated SU68 (tests/fixtures/fake-su68-hid.mjs) and its
// navigator.hid stand-in are installed before navigation; the simulated keyboard
// streams `08 30 11` frames for the keys the test "presses" and restarts after
// `08 30 02` (30 ms, back 300 ms later). No hardware.
//
// applied:      Back Light off (an unsaved edit), Calibrate…: the confirmation
//               lists it and names the restart and Fn + O; start, press all 68
//               keys, finish: applied, "Calibrated", the unsaved list empty.
// unconfirmed:  page 0x18 is not stored: three keys, finish: not confirmed.
// unplug:       a HID disconnect while keys are pressed: the end frame is never
//               sent and the note says calibration may still be running.
// disconnect:   the UI Disconnect while keys are pressed: the same.
// otherUnit:    a different SU68 comes back with a complete calibration of its
//               own: not confirmed ("may be a different keyboard"), not adopted.
// finishing:    the keyboard leaves after the end frame and does not return; the
//               UI Disconnect during that wait says the outcome is unknown.
export async function verifyCalibration(page, url) {
  const out = {};
  for (const scenario of ['applied', 'unconfirmed', 'otherUnit', 'unplug', 'disconnect', 'finishing']) out[scenario] = await run(page, url, scenario);
  return out;
}

const mcPage = '030000ff00ff70170000000000001027000000000000b80b000000000000c409000000000000d4300000000000008813000000ff00ff0000000000ff00ffe803000000ff00ff8813000000ff00ff8813000000ff00ffc409000000ff00ff9411000000ff00ffb0040000';
const programmingPage = token => token + bases.programming.slice(8);
const START = '0830010000000000000000000000000000000000';
const END = '0830020000000000000000000000000000000000';
const interrupted = 'Calibration may still be running on the keyboard; reconnect and finish or calibrate again.';
const endUnknown = 'Calibration: the end frame was sent, then Studio disconnected; the outcome is unknown. Read the keyboard again.';

async function run(page, url, scenario) {
  const origin = new URL(url).origin;
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  function installMock(origin, createFake, pages, scenario) {
    if (location.origin !== origin) return;
    const fake = createFake({ pages }, { rebootDisconnectMs: 30, rebootReconnectMs: 300, calibrationNoStore: scenario === 'unconfirmed', rebootNoReconnect: scenario === 'finishing', calibrationOtherUnit: scenario === 'otherUnit' });
    Object.defineProperty(navigator, 'hid', { value: fake.hid });
    window.su68Fake = fake;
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
    const target = new URL(url);
    target.searchParams.set('debug', '0');
    await page.goto(target.href);
    assert.equal(new URL(await page.url()).origin, origin);
    const result = await page.evaluate(async ({ scenario, interrupted, endUnknown }) => {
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
      const notes = [];
      await click('Request HID permission');
      await click('Read keyboard');
      await idle();
      if (scenario === 'applied') {
        await nav('Lighting');
        (await poll('Back Light', () => document.querySelector('[role="switch"][aria-label="Back Light"]:not([disabled])'))).click();
        notes.push(await note('Back Light off'));
        await idle();
      }
      await nav('Calibration');
      const before = await note('Not calibrated');
      await click('Calibrate…');
      const confirmation = await note('Calibrate the keys?');
      const lost = document.querySelector('ul[aria-label="Unsaved edits the restart discards"]')?.textContent ?? '';
      const exportOffered = buttons('Export backup first').some(el => !el.disabled);
      const writesBefore = fake.log.writes.length;
      await click('Start calibration');
      await poll('calibrating', () => fake.calibrating);
      await note('Calibrating');
      const readButtons = buttons('Read keyboard').every(el => el.disabled);
      const finishBefore = buttons('Finish calibration').every(el => el.disabled);
      const requestsAtStart = fake.log.requests.length;
      const pressed = scenario === 'applied' || scenario === 'otherUnit' ? 68 : scenario === 'unconfirmed' || scenario === 'finishing' ? 3 : 2;
      for (let i = 0; i < pressed; i++) fake.pressCalibrationKey(i);
      const count = await note(`${pressed} of 68 done`);
      await poll('done keys', () => doneKeys() === pressed);
      const missingHint = document.body.textContent.match(/\d+ keys? not pressed yet\.[^.]*\./)?.[0] ?? '';
      const quiet = fake.log.requests.length - requestsAtStart;
      if (scenario === 'unplug' || scenario === 'disconnect') {
        if (scenario === 'unplug') fake.unplug(); else await click('Disconnect');
        notes.push(await note(interrupted));
        await new Promise(resolve => setTimeout(resolve, 500));
        return { scenario, notes, before, confirmation, lost, exportOffered, readButtons, finishBefore, count, quiet, missingHint,
          writes: fake.log.writes.slice(writesBefore), viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth };
      }
      await click('Finish calibration');
      if (scenario === 'finishing') {
        notes.push(await note('left the bus as expected'));
        await click('Disconnect');
        notes.push(await note(endUnknown));
        await new Promise(resolve => setTimeout(resolve, 300));
        const stray = document.body.textContent.includes(interrupted);
        return { scenario, notes, before, confirmation, lost, exportOffered, readButtons, finishBefore, count, quiet, missingHint, stray,
          writes: fake.log.writes.slice(writesBefore), viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth };
      }
      notes.push(await note(scenario === 'applied' ? 'Calibration · saved' : 'Calibration was not confirmed'));
      await idle();
      if (scenario === 'otherUnit') {
        const top = [...document.querySelectorAll('.status-item')].map(el => el.textContent).join(' | ');
        return { scenario, notes, before, confirmation, lost, exportOffered, readButtons, finishBefore, count, quiet, missingHint, top,
          state: document.querySelector('[aria-label="Calibration keys"]')?.closest('.section-body')?.querySelector('[role="status"]')?.textContent,
          writes: fake.log.writes.slice(writesBefore), viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth };
      }
      // An unconfirmed run adopts nothing of the returning keyboard: the section shows it as not read.
      const after = await note(scenario === 'applied' ? 'Calibrated' : 'Not read');
      return { scenario, notes, before, after, confirmation, lost, exportOffered, readButtons, finishBefore, count, quiet, missingHint,
        unsaved: unsaved(), writes: fake.log.writes.slice(writesBefore), viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth };
    }, { scenario, interrupted, endUnknown });

    assert.deepEqual(result.viewport, [1280, 720]);
    assert.ok(result.width <= 1280, `no horizontal scroll (${result.width})`);
    assert.match(result.confirmation, /restarts: unsaved changes on the keyboard are lost \(pressing Fn during calibration may save device settings and lighting first; not measured\)/);
    assert.match(result.confirmation, /calibrating again, or by Fn \+ O, which resets every setting/);
    assert.equal(result.exportOffered, true);
    assert.equal(result.readButtons, true, 'reads are blocked while calibrating');
    assert.equal(result.finishBefore, true, 'Finish needs at least one key');
    assert.equal(result.quiet, 0, 'no read while keys are pressed');
    if (scenario === 'applied') {
      assert.match(result.lost, /Back Light off/);
      assert.equal(result.missingHint, '');
      assert.deepEqual(result.writes, [START, END]);
      assert.match(result.unsaved, /No unsaved changes recorded/, 'the restart discarded the unsaved edit');
    } else if (scenario === 'unconfirmed') {
      assert.equal(result.missingHint, "65 keys not pressed yet. Finish now: Studio won't reconnect automatically.");
      assert.deepEqual(result.writes, [START, END], 'never retried');
      assert.match(result.notes[0], /Page 0x18 is unchanged/);
    } else if (scenario === 'otherUnit') {
      assert.deepEqual(result.writes, [START, END]);
      assert.match(result.notes[0], /does not match this run; it may be a different keyboard\. Studio did not use it/);
      assert.equal(result.state, 'Not read', 'nothing of the returning keyboard is shown');
      assert.match(result.top, /Not read/);
      assert.doesNotMatch(result.top, /1\.5\.7/, 'the firmware of the old session is cleared too');
    } else if (scenario === 'finishing') {
      assert.deepEqual(result.writes, [START, END], 'each frame once');
      assert.equal(result.stray, false, 'not the "still calibrating" note: the end frame was sent');
    } else {
      assert.deepEqual(result.writes, [START], 'the end frame is never sent');
    }
    return result;
  } finally {
    try {
      if (script) await page.cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier: script.identifier });
    } finally { await page.cdp('Emulation.clearDeviceMetricsOverride'); }
  }
}
