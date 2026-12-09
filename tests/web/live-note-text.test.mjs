// The Studio notice shows a note's `text` as one line and its `detail` behind
// "Details": failures stay prominent in `text` (with their reason), successes are
// short, and the protocol detail they used to carry is still in `detail`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { bases } from '../fixtures/j2w68-hardware.mjs';
import { createFakeSu68 } from '../fixtures/fake-su68-hid.mjs';
import { readOwnedSu68Session, writeOwnedSu68 } from '../../web/src/liveReadSession.ts';
import {
  adoptSnapshot, afterDevReboot, afterFailure, afterMagneticEdit, afterRun, afterSave, afterWrite, afterWriteBatch,
  disconnectedFlightNote, emptyLiveState, writeBase,
} from '../../web/src/liveState.ts';
import { J2w68StaleError } from '../../protocol/j2w68_transaction.ts';

const signal = () => AbortSignal.timeout(30_000);
const scene = { images: {}, bankTokens: {} };
const base = { framesSent: 1, frame: null, before: scene, expected: new Uint8Array(), statuses: [], receipt: 'not-expected', problems: [], after: null };
const applied = { ...base, outcome: 'applied', persistence: 'ram', target: 'dev' };
const unchanged = { ...base, framesSent: 0, outcome: 'unchanged', persistence: null, target: 'dev' };
const problem = 'The dev image differs from the exact expected image.';
const unconfirmed = { ...base, outcome: 'unconfirmed', persistence: null, target: 'dev', problems: [problem] };
const saveResult = { outcome: 'saved', framesSent: 1, frame: new Uint8Array(), saveEnd: true, before: scene, after: null, statuses: [], problems: [] };
const dev = { kind: 'dev', field: 'isWinLock', value: 1 };
const failureWords = /not confirmed|did not complete|refused/;
const protocolWords = /08 f2|SAVE_END|DEV_INIT|token/i;

function assertAlert(note, reason) {
  assert.equal(note.tone, 'alert', note.text);
  assert.match(note.text, failureWords);
  if (reason) assert.ok(note.text.includes(reason), `${note.text} should name ${reason}`);
}

function assertShortStatus(note) {
  assert.equal(note.tone, 'status', note.text);
  assert.ok(note.text.length <= 90, `${note.text} (${note.text.length} chars)`);
  assert.doesNotMatch(note.text, protocolWords);
  assert.ok(note.detail, 'the full account stays in detail');
}

test('single writes: short success lines, the RAM-only and save explanations in detail', () => {
  const lighting = afterWrite(emptyLiveState, { kind: 'light', field: 'swBright', value: 65 }, { ...applied, target: 'light' }, 'Back Light off', ['light']);
  assertShortStatus(lighting.note);
  assert.equal(lighting.note.text, 'Back Light off · applied in RAM');
  assert.match(lighting.note.detail, /Back Light off: verified by complete readback/);

  const key = afterWrite(emptyLiveState, { kind: 'key-reset', layer: 0, row: 0, col: 7 }, { ...applied, target: 'p1' }, 'Reset T', ['p1']);
  assertShortStatus(key.note);
  assert.match(key.note.detail, /lost on reconnect or power cycle until it is saved/);

  const g24 = afterWrite(emptyLiveState, { kind: 'g24', speed: 4 }, { ...applied, persistence: 'self-saved', target: 'g24' }, 'AirRate 4', ['g24']);
  assertShortStatus(g24.note);
  assert.equal(g24.note.text, 'AirRate 4 · saved by the keyboard');
  assert.match(g24.note.detail, /G24_SET is self-saving/);

  const combo = afterWrite(emptyLiveState, { kind: 'combo-active', slot: 0, value: 1 }, { ...applied, persistence: 'self-saved', target: 'combo' }, 'Enable Combo slot 1', ['combo']);
  assertShortStatus(combo.note);
  assert.match(combo.note.detail, /Combo writes save themselves/);

  const selfUnknown = afterWrite(emptyLiveState, { kind: 'g24', speed: 4 }, { ...applied, persistence: 'unknown', target: 'g24' }, 'AirRate 4', ['g24']);
  assertShortStatus(selfUnknown.note);
  assert.match(selfUnknown.note.detail, /persistence is unknown/);

  const same = afterWrite(emptyLiveState, dev, unchanged, 'Windows-key lock on', ['dev']);
  assertShortStatus(same.note);
  assert.match(same.note.detail, /already holds this value; no settings frame was sent/);

  const steps = [{ kind: 'key', code: 4, down: true }, { kind: 'key', code: 4, down: false }];
  const macro = afterWrite(emptyLiveState, { kind: 'key-macro', layer: 0, row: 1, col: 5, steps },
    { ...applied, outcome: 'applied-steps-unverified', target: 'p1' }, 'Macro on T', ['p1']);
  assertShortStatus(macro.note);
  assert.match(macro.note.detail, /2 steps.*cannot report unsaved macro steps/);
});

test('single write failures keep "not confirmed" and the reason in text; what was not done is in detail', () => {
  const { note } = afterWrite(emptyLiveState, dev, unconfirmed, 'Windows-key lock on', ['dev']);
  assertAlert(note, problem);
  assert.match(note.text, /Read the keyboard again/);
  assert.match(note.detail, /Nothing was retried or restored/);

  const eq = afterWrite(emptyLiveState, { kind: 'mb-eq' }, { ...applied, outcome: 'sent-unverifiable', target: 'mb' }, 'EQ', ['mb']);
  assertAlert(eq.note);
  assert.match(eq.note.detail, /EQ gains cannot be read back or restored/);

  const failed = afterFailure(emptyLiveState, new Error('session lost'), 'Windows-key lock on', ['dev']);
  assert.match(failed.error, /^Windows-key lock on did not complete: session lost/);
  assert.match(failed.error, /Read the keyboard again/);
});

test('a real unconfirmed write on the simulated keyboard names its problem in text', async () => {
  const fake = createFakeSu68({
    pages: { 0x01: bases.devInit, 0x19: bases.magBank, 0x1a: bases.magBank, 0x1b: bases.magBank, 0x06: bases.mb, 0x11: bases.lightCfg, 0x0f: bases.g24 },
  }, { onWrite(logical, f) { if (logical[1] === 0x31) f.pages[0x19][0] ^= 1; return undefined; } });
  const hid = Object.assign(new EventTarget(), { getDevices: async () => [fake.device], requestDevice: async () => { throw new Error('No chooser in tests'); } });
  const state = adoptSnapshot(emptyLiveState, await readOwnedSu68Session(hid, signal(), undefined, { bank: 3 }));
  const request = { kind: 'mag', bank: 2, row: 4, col: 5, patch: { fixDownValue: 190 } };
  const result = await writeOwnedSu68(hid, signal(), request, writeBase(state, request, 'm3'), state.snapshot);
  assert.equal(result.outcome, 'unconfirmed');
  assert.ok(result.problems.length);
  const { note } = afterWrite(state, request, result, 'Space', ['dev', 'm1', 'm2', 'm3']);
  assertAlert(note, result.problems.join(' '));
  assert.match(note.detail, /Nothing was retried or restored/);
});

test('saves: short success, SAVE_END and token detail moved; a missing SAVE_END or an unconfirmed save stays prominent', () => {
  const saved = afterSave(emptyLiveState, { kind: 'mag', bank: 2 }, { ...saveResult, token: 6, previousToken: 5, restsOnSaveEnd: false }, 'Save M3', []);
  assertShortStatus(saved.note);
  assert.equal(saved.note.text, 'Save M3 · saved to keyboard');
  assert.match(saved.note.detail, /SAVE_END received/);
  assert.match(saved.note.detail, /New token 0x00000006/);

  const driver = afterSave(emptyLiveState, { kind: 'driver' }, { ...saveResult, token: null, previousToken: null, restsOnSaveEnd: true }, 'Save device settings and lighting', []);
  assertShortStatus(driver.note);
  assert.match(driver.note.detail, /08 f2 carries no token/);

  const noEnd = afterSave(emptyLiveState, { kind: 'mag', bank: 2 },
    { ...saveResult, outcome: 'persistence-unknown', saveEnd: false, token: 6, previousToken: 5, restsOnSaveEnd: false }, 'Save M3', []);
  assertAlert(noEnd.note);
  assert.doesNotMatch(noEnd.note.text, protocolWords);
  assert.match(noEnd.note.detail, /did not answer with SAVE_END in time/);

  const saveProblem = 'SAVE_END did not arrive.';
  const lost = afterSave(emptyLiveState, { kind: 'mag', bank: 2 }, { ...saveResult, outcome: 'unconfirmed', problems: [saveProblem], token: null }, 'Save M3', []);
  assertAlert(lost.note, saveProblem);
  assert.match(lost.note.detail, /The save was not resent/);
});

test('magnetic edits and reboot settings', () => {
  const where = 'M1 row 2, column 1';
  const same = afterMagneticEdit(emptyLiveState, { result: unchanged, snapshot: null, original: {} }, 1, where, false);
  assertShortStatus(same.note);
  const edited = afterMagneticEdit(emptyLiveState, { result: { ...applied, target: 'm1' }, snapshot: { bank: 1 }, original: {} }, 1, where, false);
  assertShortStatus(edited.note);
  assert.equal(edited.note.text, `${where} · applied in RAM`);
  assert.match(edited.note.detail, /verified against all three banks and DEV_INIT.*lost on reconnect or power cycle/);
  const lost = afterMagneticEdit(emptyLiveState, { result: unconfirmed, snapshot: null, original: {} }, 1, where, false);
  assertAlert(lost.note, problem);
  assert.match(lost.note.detail, /Nothing was retried or restored/);

  const reboot = { field: 'pfmMode', framesSent: 1, frame: new Uint8Array(), before: scene, after: null, problems: [] };
  const already = afterDevReboot(emptyLiveState, { ...reboot, outcome: 'unchanged', framesSent: 0 }, 1);
  assertShortStatus(already.note);
  assert.match(already.note.detail, /did not reboot/);
  const rebooted = afterDevReboot(emptyLiveState, { ...reboot, outcome: 'applied', after: { ...scene, firmware: '1.5.7' } }, 0);
  assertShortStatus(rebooted.note);
  assert.match(rebooted.note.text, /^Performance mode Beast \(0\) · saved; keyboard rebooted, other unsaved edits discarded$/);
  assert.match(rebooted.note.detail, /saved DEV_INIT and rebooted.*firmware 1\.5\.7.*Every other unsaved edit was discarded/);
  const left = afterDevReboot(emptyLiveState, { ...reboot, outcome: 'unconfirmed', disconnected: true, problems: ['The keyboard did not come back within 120 ms.'] }, 0);
  assertAlert(left.note, 'The keyboard did not come back within 120 ms.');
  assert.match(left.note.detail, /left the bus, so its unsaved RAM edits are gone/);
  const stayed = afterDevReboot(emptyLiveState, { ...reboot, outcome: 'unconfirmed', disconnected: false, problems: ['No reply.'] }, 0);
  assertAlert(stayed.note, 'No reply.');
  assert.match(stayed.note.detail, /may still reboot/);
});

test('batches and runs: counts in detail, the stop reason with its problem in text', () => {
  const steps = [{ request: dev, label: 'key 1' }, { request: { ...dev, value: 0 }, label: 'key 2' }, { request: dev, label: 'key 3' }];
  const done = afterWriteBatch(emptyLiveState, steps, { results: [applied, unchanged, applied] }, 'Static colour on 3 checked key(s)');
  assertShortStatus(done.note);
  assert.match(done.note.detail, /2 of 3 key\(s\) verified by complete readback, 1 already held it/);

  const stopped = afterWriteBatch(emptyLiveState, steps, { results: [applied, unconfirmed] }, 'Batch');
  assertAlert(stopped.note, problem);
  assert.match(stopped.note.detail, /1 of 3 key\(s\) verified.*stopped: key 2 was not confirmed.*Nothing was retried or restored.* 1 key\(s\) were not attempted/);

  const refusal = 'Breathing was refused on a key whose MixTop layer is off';
  const refused = afterWriteBatch(emptyLiveState, steps, { results: [applied], failure: new RangeError(refusal) }, 'Batch');
  assertAlert(refused.note, refusal);
  assert.match(refused.note.detail, /stopped before key 2: .* 1 more key\(s\) were not attempted/);

  const late = afterWriteBatch(emptyLiveState, steps, { results: [applied, applied, applied], failure: new Error('No SU68 reply') }, 'Batch');
  assertAlert(late.note, 'No SU68 reply');

  const plan = { steps: steps.map(({ request, label }) => ({ kind: 'write', request, label })) };
  const ran = afterRun(emptyLiveState, plan, { results: plan.steps.map(() => ({ kind: 'write', result: applied })) }, 'Apply profile');
  assertShortStatus(ran.note);
  assert.match(ran.note.detail, /3 of 3 step\(s\) confirmed \(3 written and verified/);

  const halted = afterRun(emptyLiveState, plan, { results: [{ kind: 'write', result: applied }, { kind: 'write', result: unconfirmed }] }, 'Apply profile');
  assertAlert(halted.note, problem);
  assert.match(halted.note.text, /Read the keyboard again/);
  assert.match(halted.note.detail, /stopped at step 2 \(key 2\): key 2 was not confirmed.*Nothing was retried or rolled back/);
  // The write that was sent and not confirmed leaves its table listed as "outcome unknown":
  // auto-save leaves such a table to the Save button. (These fixture images carry no device
  // binding; the browser check restore.browser.mjs follows the list on one keyboard.)
  const unknownOf = state => state.unsaved.flatMap(entry => entry.changes.filter(change => change.includes('outcome unknown')).map(change => [entry.family, change]));
  assert.deepEqual(unknownOf(halted.state), [['driver', 'key 2: outcome unknown (not confirmed)']]);

  const stale = afterRun(emptyLiveState, plan, { results: [{ kind: 'write', result: applied }], failure: new J2w68StaleError('The shown dev image is stale.') }, 'Restore');
  assertAlert(stale.note, 'The shown dev image is stale.');
  assert.match(halted.note.text, /\(1 of 3 step\(s\) confirmed\), stopped at step 2/);
  // useLiveRead shows a failed run's `text` alone as its error: it keeps the count.
  assert.match(stale.note.text, /\(1 of 3 step\(s\) confirmed\), stopped before step 2 \(key 2\)/);
  assert.match(stale.note.detail, /1 more step\(s\) were not attempted/);
  // Refused before its frame: nothing was sent, so nothing is unknown.
  assert.deepEqual(unknownOf(stale.state), []);
  // A step that threw after its frame may have been sent.
  const threw = afterRun(emptyLiveState, plan, { results: [{ kind: 'write', result: applied }], failure: new Error('No SU68 reply') }, 'Restore', scene);
  assert.deepEqual(unknownOf(threw.state), [['driver', 'key 2: outcome unknown (not confirmed)']]);
  assert.deepEqual(unknownOf(ran.state), []);

  const broke = afterRun(emptyLiveState, plan, { results: plan.steps.map(() => ({ kind: 'write', result: applied })), failure: new Error('closing failed') }, 'Restore');
  assertAlert(broke.note, 'closing failed');
  assert.match(broke.note.text, /\(3 of 3 step\(s\) confirmed\), the session failed/);
  assert.match(broke.note.text, /Read the keyboard again/);
});

test('the UI Disconnect during an operation: an alert that its outcome is unknown, naming a self-saving one', () => {
  const owner = {};
  const write = disconnectedFlightNote({ families: ['dev'], label: 'Back Light', owner });
  assert.equal(write.tone, 'alert');
  assert.equal(write.text, 'Back Light: outcome unknown (Disconnect was pressed while it was in progress). Read this keyboard again before using another one.');
  const combo = disconnectedFlightNote({ families: [], label: 'Combo slot 1', owner, selfSaving: 'combo' });
  assert.equal(combo.tone, 'alert');
  assert.equal(combo.text, 'Combo slot 1: outcome unknown (Disconnect was pressed while it was in progress). It saves itself, so it may already be saved. Read this keyboard again before using another one.');
});

test('the keyboard leaving the bus during an operation: an alert that its outcome is unknown, naming a self-saving one', () => {
  const owner = {};
  const write = disconnectedFlightNote({ families: ['dev'], label: 'Back Light', owner }, true);
  assert.equal(write.tone, 'alert');
  assert.equal(write.text, 'Back Light: outcome unknown (the keyboard disconnected while it was in progress). Unsaved RAM edits on it are gone, except device settings and lighting saved by a Fn release; the next read shows what it holds.');
  const combo = disconnectedFlightNote({ families: [], label: 'Combo slot 1', owner, selfSaving: 'combo' }, true);
  assert.equal(combo.text, 'Combo slot 1: outcome unknown (the keyboard disconnected while it was in progress). It saves itself, so it may already be saved. Unsaved RAM edits on it are gone, except device settings and lighting saved by a Fn release; the next read shows what it holds.');
  const save = disconnectedFlightNote({ families: ['m1'], label: 'Save M1', owner, saving: true }, true);
  assert.equal(save.text, 'Save M1: outcome unknown (the keyboard disconnected while it was in progress). It may already be saved. Unsaved RAM edits on it are gone, except device settings and lighting saved by a Fn release; the next read shows what it holds.');
  assert.match(disconnectedFlightNote({ families: ['m1'], label: 'Save M1', owner, saving: true }).text, /\(Disconnect was pressed while it was in progress\)\. It may already be saved\. Read this keyboard/);
});
