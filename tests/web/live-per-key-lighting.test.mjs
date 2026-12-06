import test from 'node:test';
import assert from 'node:assert/strict';
import { bases } from '../fixtures/j2w68-hardware.mjs';
import { auxLighting } from '../fixtures/j2w68-aux-lighting.mjs';
import { createFakeSu68 } from '../fixtures/fake-su68-hid.mjs';
import { runJ2w68WriteOnOpenHidDevice } from '../../protocol/j2w68_transaction.ts';
import { adoptScene, afterWrite, afterWriteBatch, emptyLiveState, unsavedFamilyOf } from '../../web/src/liveState.ts';
import { readOwnedSu68Scene, writeOwnedSu68Steps } from '../../web/src/liveReadSession.ts';
// A note's one-line text and its details, as the Studio notice shows both.
const full = note => `${note.text} ${note.detail ?? ''}`;

// Studio state for the per-key lighting writer (tests/protocol/j2w68-aux-lighting.test.mjs covers the transaction).
const unhex = text => Uint8Array.from(Buffer.from(text, 'hex'));
const E = { row: 1, col: 3 };
const A = { row: 2, col: 1 };
async function device() {
  const fake = createFakeSu68({
    pages: { 0x01: bases.devInit, 0x11: bases.lightCfg, 0x06: bases.mb, 0x07: auxLighting.mixTop, 0x08: auxLighting.mixEnter },
  });
  await fake.device.open();
  return fake;
}
const signal = () => AbortSignal.timeout(30_000);
const write = (fake, request, base) =>
  runJ2w68WriteOnOpenHidDevice(fake.device, request, base, { signal: signal(), receiptTimeoutMs: 20, settleMs: 5 });
const me = () => unhex(auxLighting.mixEnter);

test('Studio state: MixTop is listed under the 08 f2 group, MixEnter under its own save; batches report counts', async () => {
  assert.equal(unsavedFamilyOf({ kind: 'mt-static', ...E, a: 0, r: 0, g: 0, b: 0 }), 'driver');
  assert.equal(unsavedFamilyOf({ kind: 'mt-reset', ...E }), 'driver');
  assert.equal(unsavedFamilyOf({ kind: 'me', ...E, patch: { mode: 4 } }), 'me');
  const fake = await device();
  const result = await write(fake, { kind: 'me', ...E, patch: { mode: 4 } }, me());
  const single = afterWrite(emptyLiveState, { kind: 'me', ...E, patch: { mode: 4 } }, result, 'MixEnter press effect on E', ['me', 'light']);
  assert.deepEqual(single.state.unsaved, [{ family: 'me', changes: ['MixEnter press effect on E'] }]);
  assert.match(full(single.note), /Save MixEnter.*does not save MixEnter/);

  // The Studio path binds every scene to its keyboard, so the list stays one keyboard's.
  const batch = await device();
  batch.device.opened = false;
  const hid = Object.assign(new EventTarget(), {
    getDevices: async () => [batch.device], requestDevice: async () => { throw new Error('No chooser in tests'); },
  });
  const shown = adoptScene(emptyLiveState, await readOwnedSu68Scene(hid, signal(), ['mt', 'me', 'light']));
  const steps = [E, A].map((key, i) => ({ request: { kind: 'mt-static', ...key, a: 1, r: 2, g: 3, b: 4 },
    base: i === 0 ? shown.scene.images.mt : scene => scene.images.mt }));
  const { results, failure } = await writeOwnedSu68Steps(hid, signal(), steps, shown.scene);
  assert.equal(failure, undefined);
  const labelled = steps.map((step, i) => ({ request: step.request, label: `key ${i}` }));
  const done = afterWriteBatch(shown, labelled, { results }, 'MixTop static colour on 2 checked key(s)');
  assert.equal(done.note.tone, 'status');
  assert.match(full(done.note), /2 of 2 key\(s\) verified by complete readback, 0 already held it/);
  assert.deepEqual(done.state.unsaved, [{ family: 'driver', changes: ['key 0', 'key 1'] }]);
  assert.deepEqual(done.state.scene.images.mt, results[1].after.images.mt);

  const refused = afterWriteBatch(shown, labelled, { results: results.slice(0, 1), failure: new RangeError('Breathing was measured only on a key whose MixTop layer is on') }, 'Batch');
  assert.equal(refused.note.tone, 'alert');
  assert.match(full(refused.note), /1 of 2 key\(s\) verified.*stopped before key 1: Breathing/);
  assert.deepEqual(refused.state.unsaved, [{ family: 'driver', changes: ['key 0'] }]);
  assert.ok(refused.state.scene.images.mt, 'a refusal keeps the verified images');

  const lost = afterWriteBatch(shown, labelled, { results: results.slice(0, 1), failure: new Error('No SU68 reply') }, 'Batch', shown.scene);
  assert.equal(lost.state.scene?.images.mt, undefined, 'a failed pre-read forgets the images it read');
  // The key that failed after its pre-send checks is listed as "outcome unknown" after the verified one.
  assert.deepEqual(lost.state.unsaved, [{ family: 'driver', changes: ['key 0', 'key 1: outcome unknown (not confirmed)'] }]);
});
