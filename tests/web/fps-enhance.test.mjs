import test from 'node:test';
import assert from 'node:assert/strict';
import { bases } from '../fixtures/j2w68-hardware.mjs';
import { auxLighting } from '../fixtures/j2w68-aux-lighting.mjs';
import { createFakeSu68 } from '../fixtures/fake-su68-hid.mjs';
import { J2w68FirmwareError, J2w68StaleError, planJ2w68DevReboot } from '../../protocol/j2w68_transaction.ts';
import { j2w68FrameLogical } from '../../protocol/j2w68_frames.ts';
import { readOwnedSu68Scene, setOwnedSu68DevReboot, writeOwnedSu68 } from '../../web/src/liveReadSession.ts';
import {
  adoptScene, afterDevReboot, afterWrite, emptyLiveState, rebootConfirmation, rebootedState,
} from '../../web/src/liveState.ts';
// A note's one-line text and its details, as the Studio notice shows both.
const full = note => `${note.text} ${note.detail ?? ''}`;

// FPS Enhance (claude-y-fps-20261123t074257z): a DEV frame whose fps_enhance
// differs gets no reply, the keyboard leaves the bus (~181 ms), saves the frame's
// DEV image, reloads everything else as saved and returns (~1.7 s) as a new device.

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

const fps = (fake, state, value, extra = {}) =>
  setOwnedSu68DevReboot(fake.hid, signal(), 'fpsEnhance', value, state.scene.images.dev, state.scene, { ...timeouts, ...extra });

test('the reboot frame is the fresh DEV_INIT with only fps_enhance changed', () => {
  const dev = unhex(bases.devInit); // fps_enhance 1
  const { frame, expected, changes } = planJ2w68DevReboot(dev, 'fpsEnhance', 0);
  assert.equal(changes, true);
  assert.equal(hex(j2w68FrameLogical(frame)), '0802050000010100010a013700000000000000'.padEnd(40, '0'));
  assert.deepEqual([...expected].map((byte, i) => byte === dev[i] ? null : [i, byte]).filter(Boolean), [[12, 0]]);
  assert.equal(planJ2w68DevReboot(dev, 'fpsEnhance', 1).changes, false);
  assert.throws(() => planJ2w68DevReboot(dev, 'fpsEnhance', 2), RangeError);
  const odd = Uint8Array.from(dev);
  odd[12] = 2;
  assert.throws(() => planJ2w68DevReboot(odd, 'fpsEnhance', 0), /unmeasured fps_enhance/);
});

test('applied: one frame, the expected disconnect, the same keyboard back with DEV_INIT exactly as sent; RAM edits are gone', async () => {
  const fake = rig();
  let state = await shown(fake);
  const original = fake.device;
  // Unsaved RAM edits: a DEV field (saved with the reboot frame) and a MixTop record (discarded).
  const win = await writeOwnedSu68(fake.hid, signal(), { kind: 'dev', field: 'isWinLock', value: 1 }, state.scene.images.dev, state.scene);
  ({ state } = afterWrite(state, { kind: 'dev', field: 'isWinLock', value: 1 }, win, 'Windows-key lock', ['dev']));
  const top = await writeOwnedSu68(fake.hid, signal(), { kind: 'mt-static', row: 1, col: 3, a: 1, r: 2, g: 3, b: 4 }, state.scene.images.mt, state.scene);
  ({ state } = afterWrite(state, { kind: 'mt-static', row: 1, col: 3, a: 1, r: 2, g: 3, b: 4 }, top, 'MixTop static colour on E', ['mt', 'light']));
  assert.equal(state.unsaved.length, 1);
  const confirmation = rebootConfirmation(state, 'fpsEnhance', 0);
  assert.match(confirmation.text, /saved as it is, with only fps_enhance changed: .*isWinLock 1.*fpsEnhance 1 → 0/);
  assert.deepEqual(confirmation.lost, ['Device settings and lighting (08 f2): Windows-key lock; MixTop static colour on E']);

  let sentAt = null;
  const writesBefore = fake.log.writes.length;
  const result = await fps(fake, state, 0, { onSent: () => { sentAt = fake.log.writes.length; } });
  assert.equal(result.outcome, 'applied', result.problems.join(' '));
  assert.equal(sentAt, writesBefore, 'onSent runs right before the frame');
  assert.equal(result.framesSent, 1);
  assert.deepEqual(fake.log.writes.slice(writesBefore), ['0802050000010101010a013700000000000000'.padEnd(40, '0')]);
  assert.equal(fake.log.reboots, 1);
  assert.equal(result.disconnected, true);
  assert.notEqual(result.reconnected, original);
  assert.equal(result.reconnected, fake.device);
  assert.equal(fake.device.opened, false, 'the returning device is closed again');
  assert.equal(result.after.firmware, '1.5.7');
  const expected = unhex(bases.devInit);
  expected[5] = 1;
  expected[12] = 0;
  assert.deepEqual(result.after.images.dev, expected);
  assert.deepEqual(fake.saved[0x01], expected, 'the whole DEV image of the frame was saved');
  assert.deepEqual(fake.pages[0x07], unhex(auxLighting.mixTop), 'the unsaved MixTop edit was discarded');

  const after = afterDevReboot(state, result, 0);
  assert.equal(after.note.tone, 'status');
  assert.match(full(after.note), /saved DEV_INIT and rebooted.*read back exactly as sent/);
  assert.deepEqual(after.state.unsaved, []);
  assert.equal(after.state.snapshot, null);
  assert.deepEqual(Object.keys(after.state.scene.images), ['dev']);
  // The new scene is bound to the returning device: a later read uses it.
  const again = await readOwnedSu68Scene(fake.hid, signal(), ['dev'], after.state.scene);
  assert.deepEqual(again.images.dev, expected);
});

test('unchanged: the keyboard already holds the value; no frame, no reboot', async () => {
  const fake = rig();
  const state = await shown(fake, ['dev']);
  const result = await fps(fake, state, 1);
  assert.equal(result.outcome, 'unchanged');
  assert.deepEqual(fake.log.writes, []);
  assert.equal(fake.log.reboots, 0);
  assert.match(full(afterDevReboot(state, result, 1).note), /already 1; no settings frame was sent/);
});

test('refusals before any frame: a stale shown DEV_INIT and other firmware', async () => {
  const fake = rig();
  const state = await shown(fake, ['dev']);
  const stale = Uint8Array.from(state.scene.images.dev);
  stale[5] = 1; // a DEV difference the keyboard does not hold
  await assert.rejects(setOwnedSu68DevReboot(fake.hid, signal(), 'fpsEnhance', 0, stale, state.scene, timeouts), J2w68StaleError);
  const old = rig({}, { firmware: [1, 5, 6] });
  const oldState = await shown(old, ['dev']);
  await assert.rejects(fps(old, oldState, 0), J2w68FirmwareError);
  for (const f of [fake, old]) { assert.deepEqual(f.log.writes, []); assert.equal(f.device.opened, false); }
});

test('unconfirmed: no disconnect within the window; the frame is not resent and the unsaved list stays', async () => {
  const fake = rig({ rebootNoDisconnect: true });
  let state = await shown(fake);
  const top = await writeOwnedSu68(fake.hid, signal(), { kind: 'mt-off', row: 2, col: 1 }, state.scene.images.mt, state.scene);
  ({ state } = afterWrite(state, { kind: 'mt-off', row: 2, col: 1 }, top, 'MixTop off on A', ['mt', 'light']));
  const before = fake.log.writes.length;
  const result = await fps(fake, state, 0, { disconnectTimeoutMs: 60 });
  assert.equal(result.outcome, 'unconfirmed');
  assert.equal(result.disconnected, false);
  assert.match(result.problems.join(' '), /did not leave the bus within 60 ms/);
  assert.equal(fake.log.writes.length, before + 1);
  assert.equal(fake.device.opened, false, 'the handle is closed');
  const after = afterDevReboot(state, result, 0);
  assert.equal(after.note.tone, 'alert');
  assert.equal(after.state.scene.images.dev, undefined, 'DEV_INIT can no longer serve as a base');
  assert.equal(after.state.unsaved.length, 1);
});

test('unconfirmed: the keyboard does not come back in time; state is cleared as after a restart', async () => {
  const fake = rig({ rebootNoReconnect: true });
  const state = await shown(fake);
  const result = await fps(fake, state, 0, { reconnectTimeoutMs: 120 });
  assert.equal(result.outcome, 'unconfirmed');
  assert.equal(result.disconnected, true);
  assert.equal(result.reconnected, null);
  assert.match(result.problems.join(' '), /did not come back within 120 ms/);
  assert.equal(fake.log.writes.length, 1);
  const after = afterDevReboot(state, result, 0);
  assert.equal(after.note.tone, 'alert');
  assert.match(full(after.note), /left the bus, so its unsaved RAM edits are gone/);
  assert.equal(after.state.scene, null);
  assert.deepEqual(after.state.unsaved, []);
  assert.equal(after.state.generation, state.generation);
});

test('unconfirmed: DEV_INIT after the reboot differs, or the returning keyboard fails the firmware gate', async () => {
  const fake = rig({ onReboot: api => { api.pages[0x01][9] ^= 1; } });
  const result = await fps(fake, await shown(fake, ['dev']), 0);
  assert.equal(result.outcome, 'unconfirmed');
  assert.match(result.problems.join(' '), /DEV_INIT differs from the image that was sent/);
  assert.ok(result.after.images.dev);
  const other = rig({ firmwareAfterReboot: [1, 5, 8] });
  const gated = await fps(other, await shown(other, ['dev']), 0);
  assert.equal(gated.outcome, 'unconfirmed');
  assert.match(gated.problems.join(' '), /firmware 1\.5\.8, not 1\.5\.7/);
  for (const f of [fake, other]) assert.equal(f.log.writes.length, 1);
});

test('the reboot discards unsaved state as a restart does, and keeps what was saved', () => {
  const state = { ...emptyLiveState, generation: 4, unsaved: [{ family: 'm1', changes: ['x'] }], unsavedDevice: {} };
  assert.deepEqual(rebootedState(state), { ...emptyLiveState, generation: 4 });
});

test('Mac layer (key_layer 3): the reboot frame saves DEV_INIT with key_layer 3 kept, as a Fn release would', async () => {
  const macDev = bases.devInit.slice(0, 4) + '03' + bases.devInit.slice(6);
  const fake = rig({}, { pages: { 0x01: macDev, 0x11: bases.lightCfg, 0x06: bases.mb, 0x07: auxLighting.mixTop, 0x08: auxLighting.mixEnter } });
  const state = await shown(fake);
  assert.match(rebootConfirmation(state, 'fpsEnhance', 0).text, /keyLayer 3,.*fpsEnhance 1 → 0/);
  const result = await fps(fake, state, 0);
  assert.equal(result.outcome, 'applied', result.problems.join(' '));
  assert.deepEqual(fake.log.writes, ['0802050003010100010a013700000000000000'.padEnd(40, '0')]);
  assert.equal(result.after.images.dev[2], 3, 'the Mac layer stays selected after the reboot');
  assert.equal(result.after.images.dev[12], 0);
});
