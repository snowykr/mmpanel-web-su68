import test from 'node:test';
import assert from 'node:assert/strict';
import { bases } from '../fixtures/j2w68-hardware.mjs';
import { createFakeSu68 } from '../fixtures/fake-su68-hid.mjs';
import { runJ2w68WriteOnOpenHidDevice } from '../../protocol/j2w68_transaction.ts';
import { J2W68_MB_MODE } from '../../protocol/j2w68_protocol.ts';
import {
  adoptScene, afterWrite, emptyLiveState, measuredMixCircleModes, pickedOrDevice, shownBacklightPreset, shownMixCircleMode,
} from '../../web/src/liveState.ts';
import { readOwnedSu68Scene } from '../../web/src/liveReadSession.ts';

// The lighting selects show the keyboard's active preset and MixCircle mode
// (claude-studio-coverage-20261123t083955z: the "Backlight preset" select showed
// FPS 22 after a read while page 0x06 byte 0 was Normal 2, and the round
// re-applied 22 as "the original"; docs/PROTOCOL.md#studio-hardware-rounds).
const NORMAL = 2;
const MC_NORMALLY = 7;
const signal = () => AbortSignal.timeout(30_000);

function mcPage(mode) {
  const page = new Uint8Array(106);
  page[0] = mode;
  return page;
}

async function readLighting(pages) {
  const fake = createFakeSu68({ pages: { 0x01: bases.devInit, 0x11: bases.lightCfg, 0x06: bases.mb, ...pages } });
  const hid = Object.assign(new EventTarget(), {
    getDevices: async () => [fake.device], requestDevice: async () => { throw new Error('No chooser in tests'); },
  });
  const state = adoptScene(emptyLiveState, await readOwnedSu68Scene(hid, signal(), ['light', 'mb', 'mc']));
  return { fake, state };
}

test('Lighting selects: a read shows the active backlight preset and MixCircle mode, not a default', async () => {
  const { state } = await readLighting({ 0x09: mcPage(MC_NORMALLY) });
  const { mb, mc } = state.scene.images;
  assert.equal(mb[0], NORMAL, 'the fixture page 0x06 holds preset Normal (2)');
  // The old select kept useState(J2W68_MB_MODE.FPS) = 22 and useState(3) (breath).
  assert.notEqual(J2W68_MB_MODE.FPS, NORMAL);
  assert.equal(shownBacklightPreset(null, mb), NORMAL);
  assert.equal(shownMixCircleMode(null, mc), MC_NORMALLY);
  // Before any read the selects fall back to the former defaults.
  assert.equal(shownBacklightPreset(null, undefined), J2W68_MB_MODE.FPS);
  assert.equal(shownMixCircleMode(null, undefined), measuredMixCircleModes[0]);
  // Every mode with a record (claude-x-gaps2-20261123t144238z), in page record order.
  assert.deepEqual(measuredMixCircleModes, [3, 4, 5, 6, 1, 2, 7, 8, 9, 10, 11, 12, 13]);
  // A mode without a record (0, 14, 15) is offered too (mode byte only), so the select shows it.
  const modeOnly = await readLighting({ 0x09: mcPage(14) });
  assert.equal(shownMixCircleMode(null, modeOnly.state.scene.images.mc), 14);
  // A mode byte outside 0–15 is not offered; the select falls back to breath.
  const unmeasured = await readLighting({ 0x09: mcPage(16) });
  assert.equal(shownMixCircleMode(null, unmeasured.state.scene.images.mc), 3);
});

test('Lighting selects: a choice holds on its image and a re-read or verified write returns to the device value', async () => {
  const { fake, state } = await readLighting({ 0x09: mcPage(MC_NORMALLY) });
  const { mb, light } = state.scene.images;
  const pick = { page: mb, value: J2W68_MB_MODE.FPS };
  assert.equal(shownBacklightPreset(pick, mb), J2W68_MB_MODE.FPS, 'the choice holds while the same image is shown');

  // A fresh read of the same keyboard replaces the image: the select shows the active preset again.
  const hid = Object.assign(new EventTarget(), { getDevices: async () => [fake.device], requestDevice: async () => { throw new Error('none'); } });
  fake.device.opened = false;
  const reread = adoptScene(state, await readOwnedSu68Scene(hid, signal(), ['light', 'mb', 'mc']));
  assert.notEqual(reread.scene.images.mb, mb);
  assert.equal(shownBacklightPreset(pick, reread.scene.images.mb), NORMAL);

  // A raw field draft follows the same rule.
  const brightness = 3; // LIGHT_CFG sw_bright
  assert.equal(pickedOrDevice({ page: light, value: 10 }, light, light[brightness]), 10);
  assert.equal(pickedOrDevice({ page: light, value: 10 }, reread.scene.images.light, reread.scene.images.light[brightness]), light[brightness]);
  assert.equal(pickedOrDevice({ page: light, value: NaN }, light, light[brightness]), light[brightness], 'a cleared field shows the device value');

  // After a verified lighting write the shown page is the after-image and the select shows its active preset.
  await fake.device.open();
  const request = { kind: 'light', field: 'swBright', value: light[brightness] === 0 ? 1 : light[brightness] - 1 };
  const result = await runJ2w68WriteOnOpenHidDevice(fake.device, request, reread.scene.images.light, { signal: signal(), receiptTimeoutMs: 20, settleMs: 5 });
  assert.equal(result.outcome, 'applied');
  const written = afterWrite(reread, request, result, 'Back Light brightness', ['light', 'mb']);
  assert.notEqual(written.state.scene.images.mb, reread.scene.images.mb, 'the verified write re-read page 0x06');
  assert.equal(shownBacklightPreset({ page: reread.scene.images.mb, value: J2W68_MB_MODE.FPS }, written.state.scene.images.mb), NORMAL);
});

test('Lighting selects: an automatic re-read that finds the same bytes keeps the image and the choice; a changed page does not', async () => {
  const { fake, state } = await readLighting({ 0x09: mcPage(MC_NORMALLY) });
  const { mb } = state.scene.images;
  const pick = { page: mb, value: J2W68_MB_MODE.FPS };
  const hid = Object.assign(new EventTarget(), { getDevices: async () => [fake.device], requestDevice: async () => { throw new Error('none'); } });
  fake.device.opened = false;
  const same = adoptScene(state, await readOwnedSu68Scene(hid, signal(), ['light', 'mb', 'mc']), true);
  assert.equal(same.scene.images.mb, mb, 'unchanged bytes keep the image');
  assert.equal(shownBacklightPreset(pick, same.scene.images.mb), J2W68_MB_MODE.FPS);
  // Changed on the keyboard meanwhile: the page is a new image and the select shows the device's preset.
  fake.pages[0x06][0] = J2W68_MB_MODE.FPS === 3 ? 4 : 3;
  fake.device.opened = false;
  const changed = adoptScene(same, await readOwnedSu68Scene(hid, signal(), ['light', 'mb', 'mc']), true);
  assert.notEqual(changed.scene.images.mb, mb);
  assert.equal(shownBacklightPreset(pick, changed.scene.images.mb), fake.pages[0x06][0]);
});
