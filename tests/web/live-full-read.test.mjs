import test from 'node:test';
import assert from 'node:assert/strict';
import { bases } from '../fixtures/j2w68-hardware.mjs';
import { createFakeSu68 } from '../fixtures/fake-su68-hid.mjs';
import { readOwnedSu68Scene, readOwnedSu68Session, applyOwnedSu68Edit, isSameLiveDevice } from '../../web/src/liveReadSession.ts';
import { adoptFullRead, adoptSnapshot, afterMagneticEdit, emptyLiveState, forget } from '../../web/src/liveState.ts';

const signal = () => AbortSignal.timeout(30_000);
const fullKeys = ['dev', 'm1', 'm2', 'm3'];

function rig(activeBank = null) {
  const devInit = activeBank === null ? bases.devInit
    : bases.devInit.slice(0, 22) + activeBank.toString(16).padStart(2, '0') + bases.devInit.slice(24);
  const fake = createFakeSu68({ pages: { 0x01: devInit, 0x19: bases.magBank, 0x1a: bases.magBank, 0x1b: bases.magBank } });
  const hid = Object.assign(new EventTarget(), {
    getDevices: async () => [fake.device], requestDevice: async () => { throw new Error('No chooser in tests'); },
  });
  return { fake, hid };
}

test('a full read adopts the active bank snapshot when none is shown, bound to the device', async () => {
  const { fake, hid } = rig(1);
  const scene = await readOwnedSu68Scene(hid, signal(), fullKeys, undefined);
  const state = adoptFullRead(emptyLiveState, scene);
  assert.equal(state.snapshot.bank, 2);
  assert.equal(state.snapshot.activeMagneticLayer, 1);
  assert.equal(state.snapshot.rawBank, scene.images.m2);
  assert.ok(isSameLiveDevice(state.snapshot, scene));
  assert.equal(state.scene.images.m1, scene.images.m1);
  assert.equal(fake.log.writes.length, 0);
});

test('a full read without a viewed bank replaces a snapshot of another bank with the active bank', async () => {
  const { hid } = rig(0);
  let state = adoptSnapshot(emptyLiveState, await readOwnedSu68Session(hid, signal(), undefined, { bank: 3 }));
  assert.equal(state.snapshot.bank, 3);
  state = adoptFullRead(state, await readOwnedSu68Scene(hid, signal(), fullKeys, state.snapshot));
  assert.equal(state.snapshot.bank, 1);
  assert.equal(state.previous, null);
});

test('a full read keeps the viewed non-active bank snapshot and its restore handle', async () => {
  const { fake, hid } = rig(0);
  let state = adoptSnapshot(emptyLiveState, await readOwnedSu68Session(hid, signal(), undefined, { bank: 2 }));
  const record = state.snapshot.records.find(r => r.row === 2 && r.column === 1);
  const edit = await applyOwnedSu68Edit(hid, state.snapshot, { ...record, fixedPress: 150 }, signal());
  ({ state } = afterMagneticEdit(state, edit, 2, 'M2 row 2, column 1', false));
  const previous = state.previous;
  assert.ok(previous);
  const writes = fake.log.writes.length;
  state = adoptFullRead(state, await readOwnedSu68Scene(hid, signal(), fullKeys, state.snapshot), 2);
  assert.equal(state.snapshot.bank, 2, 'M1 is active, but M2 is viewed and stays');
  assert.equal(state.previous, previous);
  assert.equal(state.snapshot.records.find(r => r.row === 2 && r.column === 1).fixedPress, 150);
  assert.deepEqual(state.unsaved.map(entry => entry.family), ['m2']);
  assert.equal(fake.log.writes.length, writes, 'the read sends no settings frame');
});

test('a full read fills the viewed bank when the shown snapshot is of another bank', async () => {
  const { hid } = rig(0);
  let state = adoptSnapshot(emptyLiveState, await readOwnedSu68Session(hid, signal(), undefined, { bank: 1 }));
  const scene = await readOwnedSu68Scene(hid, signal(), fullKeys, state.snapshot);
  state = adoptFullRead(state, scene, 3);
  assert.equal(state.snapshot.bank, 3);
  assert.equal(state.snapshot.rawBank, scene.images.m3);
  assert.equal(state.previous, null);
});

test('the first full read adopts the active bank whatever tab is shown', async () => {
  const { hid } = rig(2);
  const state = adoptFullRead(emptyLiveState, await readOwnedSu68Scene(hid, signal(), fullKeys, undefined), 1);
  assert.equal(state.snapshot.bank, 3);
});

test('a full read keeps a same-bank snapshot and its restore handle', async () => {
  const { hid } = rig(0);
  let state = adoptSnapshot(emptyLiveState, await readOwnedSu68Session(hid, signal(), undefined, { bank: 1 }));
  const record = state.snapshot.records.find(r => r.row === 2 && r.column === 1);
  const edit = await applyOwnedSu68Edit(hid, state.snapshot, { ...record, fixedPress: 150 }, signal());
  ({ state } = afterMagneticEdit(state, edit, 1, 'M1 row 2, column 1', false));
  const previous = state.previous;
  assert.ok(previous);
  state = adoptFullRead(state, await readOwnedSu68Scene(hid, signal(), fullKeys, state.snapshot));
  assert.equal(state.snapshot.bank, 1);
  assert.equal(state.previous, previous);
  assert.equal(state.snapshot.records.find(r => r.row === 2 && r.column === 1).fixedPress, 150);
  assert.deepEqual(state.unsaved.map(entry => entry.family), ['m1']);
});

test('a full read adopts no snapshot when the active bank byte is outside M1-M3', async () => {
  const { hid } = rig(3);
  const state = adoptFullRead(emptyLiveState, await readOwnedSu68Scene(hid, signal(), fullKeys, undefined));
  assert.equal(state.snapshot, null);
  assert.ok(state.scene.images.dev);
});

test('a later full read keeps the viewed bank after its snapshot was dropped; a first one does not', async () => {
  const { hid } = rig(0);
  let state = adoptFullRead(emptyLiveState, await readOwnedSu68Scene(hid, signal(), fullKeys, undefined));
  assert.equal(state.snapshot.bank, 1);
  // An unconfirmed magnetic write forgets the banks and DEV_INIT, and with them the snapshot.
  state = forget(state, ['dev', 'm1', 'm2', 'm3']);
  assert.equal(state.snapshot, null);
  const scene = await readOwnedSu68Scene(hid, signal(), fullKeys, state.scene);
  assert.equal(adoptFullRead(state, scene, 3, true).snapshot.bank, 3, 'the automatic read after it keeps the viewed bank');
  assert.equal(adoptFullRead(state, scene, 3).snapshot.bank, 1, 'without an earlier full read in effect the active bank is shown');
});
