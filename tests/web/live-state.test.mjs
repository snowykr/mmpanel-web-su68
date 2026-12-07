import test from 'node:test';
import assert from 'node:assert/strict';
import { bases } from '../fixtures/j2w68-hardware.mjs';
import { createFakeSu68 } from '../fixtures/fake-su68-hid.mjs';
import {
  readOwnedSu68Scene, readOwnedSu68Session, saveOwnedSu68, writeOwnedSu68, applyOwnedSu68Edit, applyOwnedSu68MagneticBatch,
} from '../../web/src/liveReadSession.ts';
import {
  adoptScene, adoptSnapshot, afterBatch, afterBatchFailure, afterFailure, afterMagneticEdit, afterSave, afterWrite,
  clearUnsaved, emptyLiveState, hidDisconnected, markUnsaved, saveBase, sessionDisconnected,
  knownMacroSteps, stepCheckNote, unconfirmedMacroRecords, unsavedFamilyOf, writeBase,
} from '../../web/src/liveState.ts';
import { J2w68StaleError } from '../../protocol/j2w68_transaction.ts';
// A note's one-line text and its details, as the Studio notice shows both.
const full = note => `${note.text} ${note.detail ?? ''}`;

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
  assert.match(full(saved.note), /Save M1: saved to keyboard/);
  assert.equal(fake.log.writes.length, 2);
});

test('an unconfirmed write forgets the images it read and the snapshot of an affected bank', async () => {
  // The second magnetic write reaches the keyboard and another bank changes with it.
  let writes = 0;
  const { hid } = rig({ onWrite(logical, f) { if (logical[1] === 0x31 && ++writes === 2) f.pages[0x19][0] ^= 1; return undefined; } });
  let state = adoptSnapshot(emptyLiveState, await readOwnedSu68Session(hid, signal(), undefined, { bank: 3 }));
  state = adoptScene(state, await readOwnedSu68Scene(hid, signal(), ['light'], state.snapshot));
  const first = { kind: 'mag', bank: 2, row: 4, col: 4, patch: { fixDownValue: 185 } };
  const confirmed = await writeOwnedSu68(hid, signal(), first, writeBase(state, first, 'm3'), state.snapshot);
  assert.equal(confirmed.outcome, 'applied');
  state = afterWrite(state, first, confirmed, 'Right Alt', ['dev', 'm1', 'm2', 'm3']).state;
  const request = { kind: 'mag', bank: 2, row: 4, col: 5, patch: { fixDownValue: 190 } };
  const result = await writeOwnedSu68(hid, signal(), request, writeBase(state, request, 'm3'), state.scene);
  const next = afterWrite(state, request, result, 'Space', ['dev', 'm1', 'm2', 'm3']);
  assert.equal(result.outcome, 'unconfirmed');
  assert.equal(next.note.tone, 'alert');
  assert.match(full(next.note), /not confirmed.*Nothing was retried or restored/);
  assert.equal(next.state.snapshot, null);
  assert.deepEqual(Object.keys(next.state.scene.images), ['light']);
  // The frame was sent, so the bank may hold the edit: it is listed as "outcome unknown", which
  // auto-save leaves to the Save button.
  // The confirmed edit's entry stays beside it.
  assert.deepEqual(next.state.unsaved, [{ family: 'm3', changes: ['Right Alt', 'Space: outcome unknown (not confirmed)'] }]);
});

test('outcome wording: unverifiable EQ is never "verified"; AirRate is self-saving; tokens that do not change rest on SAVE_END', () => {
  const scene = { images: {}, bankTokens: {} };
  const base = { framesSent: 1, frame: null, target: 'mb', before: scene, expected: new Uint8Array(), statuses: [], receipt: 'not-expected', problems: [] };
  const eq = afterWrite(emptyLiveState, { kind: 'mb-eq' }, { ...base, outcome: 'sent-unverifiable', persistence: 'ram', after: null }, 'EQ', ['mb']);
  assert.doesNotMatch(full(eq.note), /verified/);
  assert.match(full(eq.note), /no readable field can confirm it.*cannot be read back or restored/);
  // Sent and unconfirmable: listed as "outcome unknown", which auto-save leaves to the Save button.
  assert.deepEqual(eq.state.unsaved, [{ family: 'driver', changes: ['EQ: outcome unknown (not confirmed)'] }]);
  const g24 = afterWrite(emptyLiveState, { kind: 'g24', speed: 4 }, { ...base, outcome: 'applied', persistence: 'self-saved', after: null }, 'AirRate 4', ['g24']);
  assert.match(full(g24.note), /self-saving/);
  assert.deepEqual(g24.state.unsaved, []);
  const saveResult = { outcome: 'saved', framesSent: 1, frame: new Uint8Array(), saveEnd: true, before: scene, after: null, statuses: [], problems: [] };
  const sameToken = afterSave(emptyLiveState, { kind: 'mag', bank: 0 }, { ...saveResult, token: 5, previousToken: 5, restsOnSaveEnd: true }, 'Save M1', []);
  assert.match(full(sameToken.note), /content and token are unchanged, so the result rests on SAVE_END alone/);
  const driver = afterSave(emptyLiveState, { kind: 'driver' }, { ...saveResult, token: null, previousToken: null, restsOnSaveEnd: true }, 'Save device settings and lighting', []);
  assert.match(full(driver.note), /08 f2 carries no token/);
  const unknown = afterSave({ ...emptyLiveState, unsaved: [{ family: 'm1', changes: ['x'] }] }, { kind: 'mag', bank: 0 },
    { ...saveResult, outcome: 'persistence-unknown', saveEnd: false, token: 6, previousToken: 5, restsOnSaveEnd: false }, 'Save M1', []);
  assert.match(full(unknown.note), /persistence is unknown/);
  assert.deepEqual(unknown.state.unsaved.map(e => e.family), ['m1'], 'only a confirmed save clears the entry');
});

test('outcome wording: DEV and lighting notes say a Fn release saves them; magnetic and KEY notes do not', () => {
  const scene = { images: {}, bankTokens: {} };
  const base = { framesSent: 1, frame: null, before: scene, expected: new Uint8Array(), statuses: [], problems: [], after: null };
  const applied = { ...base, outcome: 'applied', persistence: 'ram', receipt: 'not-expected' };
  for (const request of [{ kind: 'dev', field: 'isWinLock', value: 1 }, { kind: 'light', field: 'swBright', value: 65 }, { kind: 'mc', mode: 3 }]) {
    const { note } = afterWrite(emptyLiveState, request, { ...applied, target: request.kind }, 'x', [request.kind]);
    assert.match(full(note), /any Fn release on the keyboard also saves device settings and lighting/, request.kind);
  }
  const eq = afterWrite(emptyLiveState, { kind: 'mb-eq' }, { ...applied, outcome: 'sent-unverifiable', target: 'mb' }, 'EQ', ['mb']);
  assert.match(full(eq.note), /Fn release/);
  for (const request of [{ kind: 'mag', bank: 0, row: 4, col: 5, patch: {} }, { kind: 'key-reset', layer: 0, row: 0, col: 7 }]) {
    const { note } = afterWrite(emptyLiveState, request, { ...applied, target: 'm1' }, 'x', ['m1']);
    assert.doesNotMatch(full(note), /Fn/, request.kind);
    assert.match(full(note), /lost on reconnect or power cycle until it is saved/);
  }
});

test('a pre-send failure changes nothing; any other failure forgets the images', async () => {
  const { hid } = rig();
  const state = adoptSnapshot(emptyLiveState, await readOwnedSu68Session(hid, signal(), undefined, { bank: 1 }));
  const stale = afterFailure(state, new J2w68StaleError('x'), 'Write', ['dev', 'm1', 'm2', 'm3']);
  assert.equal(stale.state, state);
  const other = afterFailure(state, new Error('session lost'), 'Write', ['dev', 'm1', 'm2', 'm3']);
  assert.equal(other.state.snapshot, null);
  assert.match(other.error, /did not complete: session lost/);
  assert.deepEqual(other.state.unsaved, []);
  // With the table the write may have changed: a failure after the pre-send checks lists it as
  // "outcome unknown"; a pre-send failure still changes nothing.
  const table = { family: 'm1', owner: state.snapshot };
  assert.equal(afterFailure(state, new J2w68StaleError('x'), 'Write', ['dev', 'm1', 'm2', 'm3'], table).state, state);
  const listed = afterFailure(state, new Error('session lost'), 'Write', ['dev', 'm1', 'm2', 'm3'], table);
  assert.deepEqual(listed.state.unsaved, [{ family: 'm1', changes: ['Write: outcome unknown (not confirmed)'] }]);
  // A magnetic batch that stopped: the verified records and then the unknown one.
  const stopped = afterBatchFailure(state, Object.assign(new Error('record 2 was not confirmed'), { applied: [1], baseline: state.snapshot }), 'Batch', 1);
  assert.deepEqual(stopped.state.unsaved, [{ family: 'm1', changes: ['Batch (1 record(s), then stopped)', 'Batch: outcome unknown (not confirmed)'] }]);
});

test('a HID disconnect of the bound device clears images, snapshot, restore handle and unsaved list', async () => {
  const { fake, hid } = rig();
  let state = adoptSnapshot(emptyLiveState, await readOwnedSu68Session(hid, signal(), undefined, { bank: 1 }));
  state = { ...state, unsaved: markUnsaved([], 'm1', 'x'), previous: { record: state.snapshot.records[0], snapshot: state.snapshot } };
  assert.equal(hidDisconnected(state, disconnectEvent({})), state, 'another device');
  assert.deepEqual(hidDisconnected(state, disconnectEvent(fake.device)), { ...emptyLiveState, generation: state.generation + 1 });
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
  state = { ...state, unsaved: markUnsaved([], 'm1', 'x'), unsavedDevice: state.snapshot };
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

async function withUnsavedM1(r) {
  let state = adoptSnapshot(emptyLiveState, await readOwnedSu68Session(r.hid, signal(), undefined, { bank: 1 }));
  const record = state.snapshot.records.find(x => x.row === 2 && x.column === 1);
  const edit = await applyOwnedSu68Edit(r.hid, state.snapshot, { ...record, fixedPress: 150 }, signal());
  ({ state } = afterMagneticEdit(state, edit, 1, 'M1 row 2, column 1', false));
  assert.deepEqual(state.unsaved.map(e => e.family), ['m1']);
  return state;
}

test('UI Disconnect keeps the list bound to its device: a later HID disconnect of it clears the list', async () => {
  const a = rig();
  let state = sessionDisconnected(await withUnsavedM1(a));
  assert.equal(state.scene, null);
  assert.deepEqual(state.unsaved.map(e => e.family), ['m1']);
  state = hidDisconnected(state, disconnectEvent(a.fake.device));
  assert.deepEqual(state.unsaved, []);
  assert.equal(state.unsavedDevice, null);
});

test('UI Disconnect, then reading a different keyboard (snapshot or scene) resets the list', async () => {
  const a = rig();
  const kept = sessionDisconnected(await withUnsavedM1(a));
  const b = rig();
  const viaSnapshot = adoptSnapshot(kept, await readOwnedSu68Session(b.hid, signal(), undefined, { bank: 1 }));
  assert.deepEqual(viaSnapshot.unsaved, []);
  const viaScene = adoptScene(kept, await readOwnedSu68Scene(b.hid, signal(), ['dev']));
  assert.deepEqual(viaScene.unsaved, []);
  // The same keyboard read again keeps it.
  const same = adoptScene(kept, await readOwnedSu68Scene(a.hid, signal(), ['dev'], kept.unsavedDevice));
  assert.deepEqual(same.unsaved.map(e => e.family), ['m1']);
});

test('a save of another keyboard cannot clear the list', async () => {
  const a = rig();
  const state = await withUnsavedM1(a);
  const b = rig();
  const other = adoptSnapshot(emptyLiveState, await readOwnedSu68Session(b.hid, signal(), undefined, { bank: 1 }));
  const result = await saveOwnedSu68(b.hid, signal(), { kind: 'mag', bank: 0 }, { m1: other.snapshot.rawBank }, other.snapshot);
  assert.equal(result.outcome, 'saved');
  // The device gate alone: a confirmed save of keyboard B does not mark keyboard A's entry saved.
  const after = afterSave(state, { kind: 'mag', bank: 0 }, { ...result, after: null }, 'Save M1', []);
  assert.deepEqual(after.state.unsaved.map(e => e.family), ['m1']);
  // Showing B's readback instead resets the list (it no longer describes the keyboard shown).
  assert.deepEqual(afterSave(state, { kind: 'mag', bank: 0 }, result, 'Save M1', []).state.unsaved, []);
});

test('UI Disconnect while a write is in flight lists its family with an unknown outcome', async () => {
  const a = rig();
  const state = adoptSnapshot(emptyLiveState, await readOwnedSu68Session(a.hid, signal(), undefined, { bank: 1 }));
  const next = sessionDisconnected(state, { families: ['m2'], label: 'M2 row 0, column 0', owner: state.snapshot });
  assert.equal(next.generation, state.generation + 1);
  assert.deepEqual(next.unsaved, [{ family: 'm2', changes: ['M2 row 0, column 0: outcome unknown (Disconnect was pressed while it was in progress; read the keyboard again)'] }]);
  assert.equal(hidDisconnected(next, disconnectEvent(a.fake.device)).unsaved.length, 0);
});

test('a batch that finishes after a HID disconnect puts nothing back', async () => {
  let n = 0;
  const r = rig({ onWrite(logical) {
    if (logical[1] === 0x31 && ++n === 2) setTimeout(() => r.hid.dispatchEvent(disconnectEvent(r.fake.device)), 0);
    return undefined;
  } });
  let state = adoptSnapshot(emptyLiveState, await readOwnedSu68Session(r.hid, signal(), undefined, { bank: 1 }));
  const generation = state.generation;
  r.hid.addEventListener('disconnect', event => { state = hidDisconnected(state, event); });
  const failure = await applyOwnedSu68MagneticBatch(r.hid, state.snapshot, [{ row: 2, column: 1 }, { row: 2, column: 2 }, { row: 2, column: 3 }],
    { field: 'fixedPress', value: 150 }, signal()).then(() => null, error => error);
  assert.ok(failure);
  // useLiveRead applies a task's outcome only while the generation it started with is current.
  assert.notEqual(state.generation, generation);
  assert.deepEqual(state.unsaved, []);
  assert.equal(state.snapshot, null);
});

test('an unconfirmed DEV write drops the snapshot DEV_INIT too, and an all-skipped batch adopts nothing', async () => {
  const r = rig({ onWrite(logical, f) {
    if (logical[1] !== 0x02) return undefined;
    f.pages[0x01].set(logical.subarray(2, 15), 0);
    f.pages[0x01][9] ^= 1; // collateral
    return [];
  } });
  let state = adoptSnapshot(emptyLiveState, await readOwnedSu68Session(r.hid, signal(), undefined, { bank: 1 }));
  const request = { kind: 'dev', field: 'isWinLock', value: 1 };
  const result = await writeOwnedSu68(r.hid, signal(), request, state.scene.images.dev, state.snapshot);
  state = afterWrite(state, request, result, 'Win lock', ['dev']).state;
  assert.equal(result.outcome, 'unconfirmed');
  assert.equal(state.scene.images.dev, undefined);
  assert.equal(state.snapshot.configuration, undefined, 'activation now needs a re-read');
  const record = state.snapshot.records.find(x => x.row === 2 && x.column === 1);
  const batch = await applyOwnedSu68MagneticBatch(r.hid, state.snapshot, [{ row: 2, column: 1 }], { field: 'fixedPress', value: record.fixedPress }, signal());
  assert.equal(batch.applied.length, 0);
  const after = afterBatch(state, batch, 'Batch', 1).state;
  assert.equal(after, state);
  assert.equal(after.scene.images.dev, undefined);
  assert.deepEqual(saveBase(after, { kind: 'driver' }).missing.includes('dev'), true);
});

test('macros: the page-verified write lists the layer as unsaved and keeps its steps for the save, which verifies them', async () => {
  const { fake, hid } = rig();
  fake.pages[0x02].set(unhex(bases.programming));
  let state = adoptScene(emptyLiveState, await readOwnedSu68Scene(hid, signal(), ['dev', 'p1']));
  const steps = [{ row: 3, col: 1, down: true, interval: 0 }, { row: 3, col: 1, down: false, interval: 20 }];
  const request = { kind: 'key-macro', layer: 0, row: 1, col: 5, isRoll: 0, isCombo: 0, rollDelay: 30, steps };
  assert.equal(unsavedFamilyOf(request), 'p1');
  const result = await writeOwnedSu68(hid, signal(), request, writeBase(state, request, 'p1'), state.scene);
  assert.equal(result.outcome, 'applied-steps-unverified');
  const written = afterWrite(state, request, result, 'Macro on T', ['dev', 'p1']);
  assert.match(full(written.note), /page was verified.*cannot report unsaved macro steps/);
  assert.doesNotMatch(full(written.note), /steps (were )?verified/);
  state = written.state;
  assert.deepEqual(state.unsaved.map(e => e.family), ['p1']);
  assert.deepEqual(knownMacroSteps(state, 0, state.scene), { 20: steps });
  assert.deepEqual(knownMacroSteps(state, 1, state.scene), {});

  // The UI Disconnect keeps the steps (the keyboard keeps its RAM); an in-flight macro write on the record
  // marks them unknown, and a later save of that layer says so instead of "did not write".
  const kept = sessionDisconnected(state);
  assert.deepEqual(kept.macroSteps, state.macroSteps);
  const flight = sessionDisconnected(state, { families: ['p1'], label: 'Macro on T', owner: state.scene, macro: { layer: 0, row: 1, col: 5 } });
  assert.deepEqual(flight.macroSteps, { '0:20': 'unconfirmed' });
  assert.deepEqual(knownMacroSteps(flight, 0, state.scene), {});
  assert.deepEqual(unconfirmedMacroRecords(flight, 0, state.scene), [20]);
  const lostNote = afterSave(flight, { kind: 'key', layer: 0 }, { outcome: 'saved', framesSent: 1, frame: new Uint8Array(), token: 1,
    previousToken: 2, restsOnSaveEnd: false, saveEnd: true, before: state.scene, after: null, statuses: [], problems: [],
    steps: { check: 'not-verified', reason: 'unknown-steps', records: 1, known: 0, reads: 0, interleaves: 0 } }, 'Save Programming layer 1', ['dev', 'p1']);
  assert.match(full(lostNote.note), /A macro write on row 1, column 5 was not confirmed in this page session/);
  assert.doesNotMatch(full(lostNote.note), /did not write/);

  const save = { kind: 'key', layer: 0, macroSteps: knownMacroSteps(state, 0, state.scene) };
  const saved = await saveOwnedSu68(hid, signal(), save, saveBase(state, save).base, state.scene);
  const after = afterSave(state, save, saved, 'Save Programming layer 1', ['dev', 'p1']);
  assert.equal(saved.outcome, 'saved');
  assert.match(full(after.note), /Macro steps verified on the sequence page for all 1 macro/);
  assert.deepEqual(after.state.unsaved, []);
  assert.deepEqual(knownMacroSteps(after.state, 0, after.state.scene), { 20: steps }, 'the saved steps stay known');

  // Clear forgets them; a HID disconnect forgets everything.
  const clear = { kind: 'key-reset', layer: 0, row: 1, col: 5 };
  const cleared = await writeOwnedSu68(hid, signal(), clear, writeBase(after.state, clear, 'p1'), after.state.scene);
  const next = afterWrite(after.state, clear, cleared, 'Clear macro', ['dev', 'p1']).state;
  assert.deepEqual(next.macroSteps, {});
  assert.deepEqual(hidDisconnected(after.state, disconnectEvent(fake.device)).macroSteps, {});
});

test('Combo writes never enter the unsaved list and say they saved themselves', () => {
  const scene = { images: {}, bankTokens: {} };
  const applied = { framesSent: 1, frame: null, frames: [], target: 'combo', before: scene, after: null, expected: new Uint8Array(),
    statuses: [], receipt: 'present', problems: [], outcome: 'applied', persistence: 'self-saved' };
  for (const request of [{ kind: 'combo-trigger', slot: 0, keys: [] }, { kind: 'combo-command', slot: 0, keys: [] }, { kind: 'combo-reset', slot: 0 }]) {
    assert.equal(unsavedFamilyOf(request), null);
    const { state, note } = afterWrite(emptyLiveState, request, applied, 'Combo', ['combo', 'dev']);
    assert.deepEqual(state.unsaved, []);
    assert.match(full(note), /Combo writes save themselves/);
  }
});

test('a self-saving write in progress at the UI Disconnect is listed as "may already be saved", not as a RAM edit', async () => {
  const { fake, hid } = rig();
  fake.pages[0x0d].set(unhex(bases.combo));
  const state = adoptScene(emptyLiveState, await readOwnedSu68Scene(hid, signal(), ['combo', 'dev']));
  const next = sessionDisconnected(state, { families: [], label: 'Combo slot 1 trigger keys', owner: state.scene, selfSaving: 'combo' });
  assert.deepEqual(next.unsaved, [], 'not an unsaved RAM edit');
  assert.equal(next.selfSavedUnknown.length, 1);
  assert.match(next.selfSavedUnknown[0].text, /outcome unknown.*may already be saved/);
  // Reading the Combo page again shows what the write left: the notice goes, and so does the binding.
  const reread = adoptScene(next, await readOwnedSu68Scene(hid, signal(), ['combo'], state.scene));
  assert.deepEqual(reread.selfSavedUnknown, []);
  assert.equal(reread.unsavedDevice, null);
  // A HID disconnect of that keyboard clears it with everything else.
  assert.deepEqual(hidDisconnected(next, disconnectEvent(fake.device)).selfSavedUnknown, []);
});

test('step-check wording names the reason: layout, unconfirmed save, unknown steps, count mismatch', () => {
  const base = { records: 2, known: 0, reads: 0, interleaves: 0 };
  assert.match(stepCheckNote({ ...base, check: 'not-verified', reason: 'layout', records: 0 }), /page total disagrees with its macro records/);
  assert.doesNotMatch(stepCheckNote({ ...base, check: 'not-verified', reason: 'layout', records: 0 }), /0 macro/);
  assert.match(stepCheckNote({ ...base, check: 'not-verified', reason: 'save-unconfirmed' }), /save itself was not confirmed/);
  assert.match(stepCheckNote({ ...base, check: 'not-verified', reason: 'unknown-steps' }), /did not write the 2 macro/);
  assert.match(stepCheckNote({ ...base, check: 'failed', reason: 'count-mismatch' }), /step count other than the one this page session wrote/);
  assert.match(stepCheckNote({ ...base, check: 'partly-verified', known: 1 }, [31]), /row 2, column 1 was not confirmed/);
});
