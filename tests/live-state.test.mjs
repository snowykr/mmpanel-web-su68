import test from 'node:test';
import assert from 'node:assert/strict';
import { bases } from './fixtures/j2w68-hardware.mjs';
import { createFakeSu68 } from './fixtures/fake-su68-hid.mjs';
import {
  readOwnedSu68Scene, readOwnedSu68Session, saveOwnedSu68, writeOwnedSu68, applyOwnedSu68Edit,
} from '../demo/src/liveReadSession.ts';
import {
  adoptScene, adoptSnapshot, afterFailure, afterMagneticEdit, afterSave, afterWrite, clearUnsaved, emptyLiveState,
  hidDisconnected, markUnsaved, saveBase, sessionDisconnected, unsavedFamilyOf, writeBase,
} from '../demo/src/liveState.ts';
import { J2w68StaleError } from '../tools/j2w68_transaction.ts';

const unhex = text => Uint8Array.from(Buffer.from(text, 'hex'));
const signal = () => AbortSignal.timeout(30_000);

function rig(options = {}) {
  const fake = createFakeSu68({
    pages: {
      0x01: bases.devInit, 0x19: bases.magBank, 0x1a: bases.magBank, 0x1b: bases.magBank,
      0x06: bases.mb, 0x11: bases.lightCfg, 0x0f: bases.g24,
    },
  }, options);
  const hid = Object.assign(new EventTarget(), {
    getDevices: async () => [fake.device], requestDevice: async () => { throw new Error('No chooser in tests'); },
  });
  return { fake, hid };
}

const disconnectEvent = device => Object.assign(new Event('disconnect'), { device });

test('the unsaved list follows the save map: banks, layers, the 08 f2 group, nothing for AirRate', () => {
  assert.equal(unsavedFamilyOf({ kind: 'mag', bank: 2, row: 0, col: 0, patch: {} }), 'm3');
  assert.equal(unsavedFamilyOf({ kind: 'key-reset', layer: 1, row: 0, col: 0 }), 'p2');
  assert.equal(unsavedFamilyOf({ kind: 'counter-strafe', mode: 'snap' }), 'p3');
  for (const kind of ['dev', 'light', 'mb', 'mb-eq', 'mc']) assert.equal(unsavedFamilyOf({ kind }), 'driver', kind);
  assert.equal(unsavedFamilyOf({ kind: 'g24', speed: 4 }), null);
  let list = markUnsaved([], 'm1', 'a');
  list = markUnsaved(list, 'm1', 'b');
  list = markUnsaved(list, 'driver', 'c');
  assert.deepEqual(list, [{ family: 'm1', changes: ['a', 'b'] }, { family: 'driver', changes: ['c'] }]);
  assert.deepEqual(clearUnsaved(list, 'm1'), [{ family: 'driver', changes: ['c'] }]);
});

test('a verified edit stays saveable after another bank is read and after activation; the save clears it', async () => {
  const { fake, hid } = rig();
  let state = adoptSnapshot(emptyLiveState, await readOwnedSu68Session(hid, signal(), undefined, { bank: 1 }));
  const record = state.snapshot.records.find(r => r.row === 2 && r.column === 1);
  const edit = await applyOwnedSu68Edit(hid, state.snapshot, { ...record, fixedPress: 150 }, signal());
  ({ state } = afterMagneticEdit(state, edit, 1, 'M1 row 2, column 1', false));
  assert.deepEqual(state.unsaved.map(e => e.family), ['m1']);
  assert.ok(state.previous);

  // Another bank's snapshot keeps M1's last verified image as its save base.
  state = adoptSnapshot(state, await readOwnedSu68Session(hid, signal(), state.snapshot, { bank: 2 }));
  assert.equal(state.snapshot.bank, 2);
  assert.equal(state.previous, null);
  const { base, missing } = saveBase(state, { kind: 'mag', bank: 0 });
  assert.deepEqual(missing, []);
  assert.equal(base.m1[8 + 14 * 31], 150);
  assert.deepEqual(state.unsaved.map(e => e.family), ['m1']);

  const result = await saveOwnedSu68(hid, signal(), { kind: 'mag', bank: 0 }, base, state.scene);
  const saved = afterSave(state, { kind: 'mag', bank: 0 }, result, 'Save M1', ['dev', 'm1', 'm2', 'm3']);
  assert.equal(result.outcome, 'saved');
  assert.deepEqual(saved.state.unsaved, []);
  assert.match(saved.note.text, /Save M1: saved to keyboard/);
  assert.equal(fake.log.writes.length, 2);
});

test('an unconfirmed write forgets the images it read and the snapshot of an affected bank', async () => {
  const { hid } = rig({ onWrite(logical, f) { if (logical[1] === 0x31) f.pages[0x19][0] ^= 1; return undefined; } });
  let state = adoptSnapshot(emptyLiveState, await readOwnedSu68Session(hid, signal(), undefined, { bank: 3 }));
  state = adoptScene(state, await readOwnedSu68Scene(hid, signal(), ['light'], state.snapshot));
  const request = { kind: 'mag', bank: 2, row: 4, col: 5, patch: { fixDownValue: 190 } };
  const result = await writeOwnedSu68(hid, signal(), request, writeBase(state, request, 'm3'), state.snapshot);
  const next = afterWrite(state, request, result, 'Space', ['dev', 'm1', 'm2', 'm3']);
  assert.equal(result.outcome, 'unconfirmed');
  assert.equal(next.note.tone, 'alert');
  assert.match(next.note.text, /not confirmed.*Nothing was retried or restored/);
  assert.equal(next.state.snapshot, null);
  assert.deepEqual(Object.keys(next.state.scene.images), ['light']);
  assert.deepEqual(next.state.unsaved, []);
});

test('outcome wording: unverifiable EQ is never "verified"; AirRate is self-saving; tokens that do not change rest on SAVE_END', () => {
  const scene = { images: {}, bankTokens: {} };
  const base = { framesSent: 1, frame: null, target: 'mb', before: scene, expected: new Uint8Array(), statuses: [], receipt: 'not-expected', problems: [] };
  const eq = afterWrite(emptyLiveState, { kind: 'mb-eq' }, { ...base, outcome: 'sent-unverifiable', persistence: 'ram', after: null }, 'EQ', ['mb']);
  assert.doesNotMatch(eq.note.text, /verified/);
  assert.match(eq.note.text, /no readable field can confirm it.*cannot be read back or restored/);
  assert.deepEqual(eq.state.unsaved.map(e => e.family), ['driver']);
  const g24 = afterWrite(emptyLiveState, { kind: 'g24', speed: 4 }, { ...base, outcome: 'applied', persistence: 'self-saved', after: null }, 'AirRate 4', ['g24']);
  assert.match(g24.note.text, /self-saving/);
  assert.deepEqual(g24.state.unsaved, []);
  const saveResult = { outcome: 'saved', framesSent: 1, frame: new Uint8Array(), saveEnd: true, before: scene, after: null, statuses: [], problems: [] };
  const sameToken = afterSave(emptyLiveState, { kind: 'mag', bank: 0 }, { ...saveResult, token: 5, previousToken: 5, restsOnSaveEnd: true }, 'Save M1', []);
  assert.match(sameToken.note.text, /content and token are unchanged, so the result rests on SAVE_END alone/);
  const driver = afterSave(emptyLiveState, { kind: 'driver' }, { ...saveResult, token: null, previousToken: null, restsOnSaveEnd: true }, 'Save device settings and lighting', []);
  assert.match(driver.note.text, /08 f2 carries no token/);
  const unknown = afterSave({ ...emptyLiveState, unsaved: [{ family: 'm1', changes: ['x'] }] }, { kind: 'mag', bank: 0 },
    { ...saveResult, outcome: 'persistence-unknown', saveEnd: false, token: 6, previousToken: 5, restsOnSaveEnd: false }, 'Save M1', []);
  assert.match(unknown.note.text, /persistence is unknown/);
  assert.deepEqual(unknown.state.unsaved.map(e => e.family), ['m1'], 'only a confirmed save clears the entry');
});

test('a pre-send failure changes nothing; any other failure forgets the images', async () => {
  const { hid } = rig();
  const state = adoptSnapshot(emptyLiveState, await readOwnedSu68Session(hid, signal(), undefined, { bank: 1 }));
  const stale = afterFailure(state, new J2w68StaleError('x'), 'Write', ['dev', 'm1', 'm2', 'm3']);
  assert.equal(stale.state, state);
  const other = afterFailure(state, new Error('session lost'), 'Write', ['dev', 'm1', 'm2', 'm3']);
  assert.equal(other.state.snapshot, null);
  assert.match(other.error, /did not complete: session lost/);
});

test('a HID disconnect of the bound device clears images, snapshot, restore handle and unsaved list', async () => {
  const { fake, hid } = rig();
  let state = adoptSnapshot(emptyLiveState, await readOwnedSu68Session(hid, signal(), undefined, { bank: 1 }));
  state = { ...state, unsaved: markUnsaved([], 'm1', 'x'), previous: { record: state.snapshot.records[0], snapshot: state.snapshot } };
  assert.equal(hidDisconnected(state, disconnectEvent({})), state, 'another device');
  assert.deepEqual(hidDisconnected(state, disconnectEvent(fake.device)), emptyLiveState);
  // The UI's own Disconnect keeps the list: the keyboard still holds the RAM edits.
  const ui = sessionDisconnected(state);
  assert.equal(ui.snapshot, null);
  assert.equal(ui.scene, null);
  assert.deepEqual(ui.unsaved, state.unsaved);
});

test('a snapshot from another device starts a new unsaved list', async () => {
  const first = rig();
  const second = rig();
  let state = adoptSnapshot(emptyLiveState, await readOwnedSu68Session(first.hid, signal(), undefined, { bank: 1 }));
  state = { ...state, unsaved: markUnsaved([], 'm1', 'x') };
  state = adoptSnapshot(state, await readOwnedSu68Session(second.hid, signal(), undefined, { bank: 1 }));
  assert.deepEqual(state.unsaved, []);
});

test('the 08 f2 save base needs all five images', async () => {
  const { hid } = rig();
  let state = adoptScene(emptyLiveState, await readOwnedSu68Scene(hid, signal(), ['dev', 'light', 'mb']));
  assert.deepEqual(saveBase(state, { kind: 'driver' }).missing, ['mc', 'mt']);
  state = adoptScene(state, await readOwnedSu68Scene(hid, signal(), ['mc', 'mt'], state.scene));
  assert.deepEqual(saveBase(state, { kind: 'driver' }).missing, []);
});
