import test from 'node:test';
import assert from 'node:assert/strict';
import { bases } from '../fixtures/j2w68-hardware.mjs';
import { auxLighting } from '../fixtures/j2w68-aux-lighting.mjs';
import { createFakeSu68 } from '../fixtures/fake-su68-hid.mjs';
import { J2w68FirmwareError, J2w68StaleError, planJ2w68DevReboot, runJ2w68DevRebootOnOpenHidDevice } from '../../protocol/j2w68_transaction.ts';
import { j2w68FrameLogical } from '../../protocol/j2w68_frames.ts';
import { readOwnedSu68Scene, setOwnedSu68DevReboot, writeOwnedSu68 } from '../../web/src/liveReadSession.ts';
import {
  adoptScene, afterDevReboot, afterWrite, emptyLiveState, pfmModeLabel, rebootConfirmation, rebootSettingLabel,
} from '../../web/src/liveState.ts';
// A note's one-line text and its details, as the Studio notice shows both.
const full = note => `${note.text} ${note.detail ?? ''}`;

// Performance mode (pfm_mode, DEV_INIT[3]; claude-y-pfm-20261123t171153z): a DEV
// frame that changes it to 0 (Beast) saves DEV and reboots exactly like FPS
// Enhance. 2 (Balance) made the wired SU68 drop off USB after every boot; 3
// (Energy) was not tried. Studio sends only 0 and 1. The simulated keyboard
// models the measured reboot; its physical effect is unmeasured.

const unhex = text => Uint8Array.from(Buffer.from(text, 'hex'));
const hex = bytes => Buffer.from(bytes).toString('hex');
const signal = () => AbortSignal.timeout(30_000);
const fast = { rebootDisconnectMs: 5, rebootReconnectMs: 30 };
const timeouts = { disconnectTimeoutMs: 300, reconnectTimeoutMs: 1000 };

function rig(options = {}, init = {}) {
  return createFakeSu68({
    pages: { 0x01: bases.devInit, 0x11: bases.lightCfg, 0x06: bases.mb, 0x07: auxLighting.mixTop, 0x08: auxLighting.mixEnter },
    ...init,
  }, { ...fast, ...options });
}

async function shown(fake, keys = ['dev', 'mt', 'light']) {
  return adoptScene(emptyLiveState, await readOwnedSu68Scene(fake.hid, signal(), keys));
}

const pfm = (fake, state, value, extra = {}) =>
  setOwnedSu68DevReboot(fake.hid, signal(), 'pfmMode', value, state.scene.images.dev, state.scene, { ...timeouts, ...extra });

test('the reboot frame is the fresh DEV_INIT with only pfm_mode changed; 2 and 3 are refused', () => {
  const dev = unhex(bases.devInit); // pfm_mode 1 (Eye)
  assert.equal(dev[3], 1);
  const { frame, expected, changes } = planJ2w68DevReboot(dev, 'pfmMode', 0);
  assert.equal(changes, true);
  // The frame of claude-y-pfm-20261123t171153z (the reference image with byte 3 = 0).
  assert.equal(hex(j2w68FrameLogical(frame)), '0802050000000100010a01370000010000000000');
  assert.deepEqual([...expected].map((byte, i) => byte === dev[i] ? null : [i, byte]).filter(Boolean), [[3, 0]]);
  assert.equal(planJ2w68DevReboot(dev, 'pfmMode', 1).changes, false);
  assert.throws(() => planJ2w68DevReboot(dev, 'pfmMode', 2), /Balance\) is never sent.*drop off USB/);
  assert.throws(() => planJ2w68DevReboot(dev, 'pfmMode', 3), /Energy\) is never sent.*not tried/);
  assert.throws(() => planJ2w68DevReboot(dev, 'pfmMode', 4), RangeError);
  assert.throws(() => planJ2w68DevReboot(dev, 'pfmMode', -1), RangeError);
  assert.throws(() => planJ2w68DevReboot(dev, 'devMode', 0), RangeError);
  const balance = Uint8Array.from(dev);
  balance[3] = 2;
  assert.throws(() => planJ2w68DevReboot(balance, 'pfmMode', 1), /unmeasured pfm_mode value \(2\)/);
});

test('applied: Beast and back to Eye, one frame each, DEV_INIT read back after the reboot; RAM edits are gone', async () => {
  const fake = rig();
  let state = await shown(fake);
  const top = await writeOwnedSu68(fake.hid, signal(), { kind: 'mt-static', row: 1, col: 3, a: 1, r: 2, g: 3, b: 4 }, state.scene.images.mt, state.scene);
  ({ state } = afterWrite(state, { kind: 'mt-static', row: 1, col: 3, a: 1, r: 2, g: 3, b: 4 }, top, 'MixTop static colour on E', ['mt', 'light']));
  const confirmation = rebootConfirmation(state, 'pfmMode', 0);
  assert.match(confirmation.text, /^Setting Performance mode to Beast \(0\) sends one DEV frame/);
  assert.match(confirmation.text, /saved as it is, with only pfm_mode changed: .*pfmMode 1 → 0/);
  assert.match(confirmation.text, /physical effect of the performance mode is not measured; Balance \(2\) and Energy \(3\) are never sent/);
  assert.deepEqual(confirmation.lost, ['Device settings and lighting (08 f2): MixTop static colour on E']);
  assert.equal(rebootConfirmation(state, 'pfmMode', 1).changes, false);

  let sent = 0;
  const writesBefore = fake.log.writes.length;
  const result = await pfm(fake, state, 0, { onSent: () => { sent++; } });
  assert.equal(result.outcome, 'applied', result.problems.join(' '));
  assert.equal(result.field, 'pfmMode');
  assert.equal(sent, 1);
  assert.deepEqual(fake.log.writes.slice(writesBefore), ['0802050000000100010a01370000010000000000']);
  assert.equal(fake.log.reboots, 1);
  const expected = unhex(bases.devInit);
  expected[3] = 0;
  assert.deepEqual(result.after.images.dev, expected);
  assert.deepEqual(fake.saved[0x01], expected);
  assert.deepEqual(fake.pages[0x07], unhex(auxLighting.mixTop), 'the unsaved MixTop edit was discarded');
  const after = afterDevReboot(state, result, 0);
  assert.equal(after.note.tone, 'status');
  assert.match(after.note.detail, /^Performance mode Beast \(0\): the keyboard saved DEV_INIT and rebooted.*read back exactly as sent/);
  assert.deepEqual(after.state.unsaved, []);
  assert.deepEqual(Object.keys(after.state.scene.images), ['dev']);

  // Back to Eye (the factory value) from the returned keyboard.
  const back = await pfm(fake, after.state, 1);
  assert.equal(back.outcome, 'applied', back.problems.join(' '));
  assert.equal(hex(back.frame), '0802050000010100010a01370000010000000000');
  assert.deepEqual(back.after.images.dev, unhex(bases.devInit));
  assert.equal(fake.log.reboots, 2);
});

test('unchanged: Eye already; no frame, no reboot', async () => {
  const fake = rig();
  const state = await shown(fake, ['dev']);
  const result = await pfm(fake, state, 1);
  assert.equal(result.outcome, 'unchanged');
  assert.deepEqual(fake.log.writes, []);
  assert.match(afterDevReboot(state, result, 1).note.detail, /^Performance mode is already Eye \(1\); no settings frame was sent/);
});

test('refusals before any I/O or frame: Balance, Energy, a stale shown DEV_INIT and other firmware', async () => {
  const fake = rig();
  const state = await shown(fake, ['dev']);
  const requests = fake.log.requests.length;
  for (const value of [2, 3]) {
    await assert.rejects(pfm(fake, state, value), RangeError);
    await assert.rejects(runJ2w68DevRebootOnOpenHidDevice(fake.device, 'pfmMode', value, state.scene.images.dev,
      { waitForDisconnect: async () => true, reconnect: async () => null }, { signal: signal() }), RangeError);
  }
  assert.equal(fake.log.requests.length, requests, 'refused values read nothing');
  const stale = Uint8Array.from(state.scene.images.dev);
  stale[5] = 1;
  await assert.rejects(setOwnedSu68DevReboot(fake.hid, signal(), 'pfmMode', 0, stale, state.scene, timeouts), J2w68StaleError);
  const old = rig({}, { firmware: [1, 5, 6] });
  await assert.rejects(pfm(old, await shown(old, ['dev']), 0), J2w68FirmwareError);
  for (const f of [fake, old]) { assert.deepEqual(f.log.writes, []); assert.equal(f.device.opened, false); }
});

test('unconfirmed: the keyboard does not come back, or DEV_INIT differs after the reboot; nothing is resent', async () => {
  const lost = rig({ rebootNoReconnect: true });
  const result = await pfm(lost, await shown(lost), 0, { reconnectTimeoutMs: 120 });
  assert.equal(result.outcome, 'unconfirmed');
  assert.match(result.problems.join(' '), /did not come back within 120 ms/);
  assert.equal(lost.log.writes.length, 1);
  assert.match(full(afterDevReboot(emptyLiveState, result, 0).note), /^Performance mode Beast \(0\) was not confirmed/);
  const odd = rig({ onReboot: api => { api.pages[0x01][3] = 1; } });
  const differs = await pfm(odd, await shown(odd, ['dev']), 0);
  assert.equal(differs.outcome, 'unconfirmed');
  assert.match(differs.problems.join(' '), /DEV_INIT differs from the image that was sent/);
  assert.equal(odd.log.writes.length, 1);
});

test('labels', () => {
  assert.deepEqual([0, 1, 2, 3].map(pfmModeLabel), ['Beast (0)', 'Eye (1)', 'Balance (2)', 'Energy (3)']);
  assert.equal(rebootSettingLabel('fpsEnhance', 0), 'FPS Enhance 0');
  assert.equal(rebootSettingLabel('pfmMode', 1), 'Performance mode Eye (1)');
});

test('Mac layer (key_layer 3): the performance-mode reboot frame keeps key_layer 3', () => {
  const dev = unhex(bases.devInit);
  dev[2] = 3;
  const { frame, expected, changes } = planJ2w68DevReboot(dev, 'pfmMode', 0);
  assert.equal(changes, true);
  assert.equal(hex(j2w68FrameLogical(frame)), '0802050003000100010a013700000100000000'.padEnd(40, '0'));
  assert.equal(expected[2], 3, 'the Mac layer stays selected after the reboot');
  assert.deepEqual([...expected].map((byte, i) => byte === dev[i] ? null : [i, byte]).filter(Boolean), [[3, 0]]);
});
