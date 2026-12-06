import test from 'node:test';
import assert from 'node:assert/strict';
import { bases, programmingTokens } from '../fixtures/j2w68-hardware.mjs';
import { auxLighting } from '../fixtures/j2w68-aux-lighting.mjs';
import { createFakeSu68 } from '../fixtures/fake-su68-hid.mjs';
import { readOwnedSu68Scene, runOwnedSu68Steps } from '../../web/src/liveReadSession.ts';
import { buildDeviceBackup, readDeviceBackup, deviceBackupKeys } from '../../web/src/deviceBackup.ts';
import { planDeviceRestore, planProfileApply, planStaleWordClean, staleWordRecords } from '../../web/src/restorePlan.ts';
import { exportSnapshot } from '../../web/src/snapshotProfile.ts';
import { decodeJ2w68BankBytes } from '../../protocol/decode_j2w68.ts';
import { adoptScene, afterRun, emptyLiveState } from '../../web/src/liveState.ts';
// A note's one-line text and its details, as the Studio notice shows both.
const full = note => `${note.text} ${note.detail ?? ''}`;

const unhex = text => Uint8Array.from(Buffer.from(text, 'hex'));
const signal = () => AbortSignal.timeout(60_000);
// claude-k-auxlight-20261122t194020z page 0x09.
const mcPage = '030000ff00ff70170000000000001027000000000000b80b000000000000c409000000000000d4300000000000008813000000ff00ff0000000000ff00ffe803000000ff00ff8813000000ff00ff8813000000ff00ffc409000000ff00ff9411000000ff00ffb0040000';
const programming = token => { const p = unhex(bases.programming); p.set(unhex(token), 0); return p; };
const record = (row, col) => 8 + 64 * (row * 15 + col);
const mag = (row, col) => 14 * (row * 15 + col);

function pages() {
  return {
    0x01: unhex(bases.devInit), 0x19: unhex(bases.magBank), 0x1a: unhex(bases.magBank), 0x1b: unhex(bases.magBank),
    0x02: programming(programmingTokens['02']), 0x04: programming(programmingTokens['04']), 0x13: programming(programmingTokens['13']),
    0x06: unhex(bases.mb), 0x11: unhex(bases.lightCfg), 0x0d: unhex(bases.combo), 0x0f: unhex(bases.g24), 0x09: unhex(mcPage),
    0x07: unhex(auxLighting.mixTop), 0x08: unhex(auxLighting.mixEnter),
  };
}

// The shown images as a full read returns them (no device needed).
function shownFrom(p, bankTokens = [0x11111111, 0x22222222, 0x33333333]) {
  return {
    images: {
      dev: p[0x01], m1: p[0x19], m2: p[0x1a], m3: p[0x1b], p1: p[0x02], p2: p[0x04], p3: p[0x13], mb: p[0x06], light: p[0x11],
      combo: p[0x0d], g24: p[0x0f], mc: p[0x09], mt: p[0x07], me: p[0x08],
    },
    bankTokens: { m1: bankTokens[0], m2: bankTokens[1], m3: bankTokens[2] },
  };
}

function backupOf(shown, { macroSteps = [{}, {}, {}], firmware = '1.5.7' } = {}) {
  const images = Object.fromEntries(Object.entries(shown.images).map(([key, bytes]) => [key, Uint8Array.from(bytes)]));
  return readDeviceBackup(JSON.parse(JSON.stringify(buildDeviceBackup({
    images, bankTokens: shown.bankTokens, firmware, macroSteps, createdAt: new Date('2026-11-24T00:00:00Z'),
  }))));
}

const writes = plan => plan.steps.filter(step => step.kind === 'write');
const kinds = plan => plan.steps.map(step => step.kind === 'save' ? `save:${step.request.kind}` : step.request.kind);
const reasonFor = (plan, pattern) => plan.notRestored.find(entry => pattern.test(entry.item))?.reason ?? '';

test('backup file: every image, tokens, firmware and known macro steps round-trip; damaged files are refused', () => {
  const shown = shownFrom(pages());
  const steps = [{ row: 3, col: 1, down: true, interval: 0 }, { row: 3, col: 1, down: false, interval: 20 }];
  shown.images.p1[record(1, 5)] = 1;
  shown.images.p1[record(1, 5) + 20] = 2;
  new DataView(shown.images.p1.buffer).setUint32(4, 2, true);
  const backup = backupOf(shown, { macroSteps: [{ 20: steps }, {}, {}] });
  for (const key of deviceBackupKeys) assert.deepEqual(backup.images[key], shown.images[key], key);
  assert.deepEqual(backup.macroSteps[0][20], steps);
  assert.equal(backup.firmware, '1.5.7');
  const file = buildDeviceBackup({ images: shown.images, bankTokens: shown.bankTokens, firmware: '1.5.7', macroSteps: [{ 20: steps }], createdAt: new Date() });
  assert.equal(file.schema, 'su68.backup.v1');
  assert.equal(file.images.p1.length, 2 * 4808);
  assert.throws(() => readDeviceBackup({ ...file, images: { ...file.images, mb: 'ff' } }), /mb image/);
  assert.throws(() => readDeviceBackup({ ...file, macroSteps: { p1: { 21: steps } } }), /do not match the macro record/);
  assert.throws(() => readDeviceBackup({ ...file, schema: 'su68.matrix.v1' }), /Not a su68.backup.v1/);
  const { mt: _mt, ...partial } = shown.images;
  assert.throws(() => buildDeviceBackup({ images: partial, bankTokens: shown.bankTokens, firmware: '1.5.7', macroSteps: [], createdAt: new Date() }), /missing mt/);
});

test('profile apply: one type-1 write per differing record with only its changed fields; unwritable bytes are refused per record', () => {
  const shown = shownFrom(pages());
  const profileBank = Uint8Array.from(shown.images.m2);
  profileBank[mag(1, 1) + 8] = 190; // Q fixed press
  profileBank[mag(4, 5)] = 1 - profileBank[mag(4, 5)]; // Space RT flag
  profileBank[mag(4, 5) + 2] = 77; // Space RT head
  profileBank[mag(2, 2) + 1] = 9; // S: reserved byte the frame cannot set
  profileBank[mag(4, 9) + 0] = 2; // RAlt: RT flag 2 was never measured
  profileBank[mag(4, 3) + 8] = 5; // an unlabelled position
  profileBank[1050] ^= 1; // trailer
  const profile = exportSnapshot({ bank: 2, crc: 1, activeMagneticLayer: 0, rawBank: profileBank, records: decodeJ2w68BankBytes(profileBank) });
  const plan = planProfileApply(profile, 1, shown.images, { save: true });
  assert.equal(plan.refused, null);
  assert.deepEqual(writes(plan).map(step => [step.request.row, step.request.col, step.request.patch]), [
    [1, 1, { fixDownValue: 190 }],
    [4, 5, { rtOn: profileBank[mag(4, 5)], rtHeadValue: 77 }],
  ]);
  assert.deepEqual(kinds(plan), ['mag', 'mag', 'save:mag']);
  assert.equal(plan.steps[2].request.bank, 1);
  // Plan lines name the fields as the Key travel editor does and give millimetres.
  assert.deepEqual(writes(plan).map(step => step.label), [
    'M2 Q (row 1, column 1): actuation point 0.900 mm → 0.950 mm',
    'M2 SPACE (row 4, column 5): rapid trigger off → on, RT head 0.250 mm → 0.385 mm',
  ]);
  assert.match(reasonFor(plan, /^M2 S /), /reserved.*cannot set this byte/);
  assert.match(reasonFor(plan, /^M2 ALT \(row 4, column 9\)/), /RT flag 2/);
  assert.match(reasonFor(plan, /row 4, column 3/), /not a stock-labelled position/);
  assert.match(reasonFor(plan, /trailing bytes/), /no frame sets them/);
  // Applying the same profile to another bank plans the same writes against that bank.
  const other = planProfileApply(profile, 2, shown.images);
  assert.deepEqual(writes(other).map(step => step.request.bank), [2, 2]);
  assert.deepEqual(kinds(other), ['mag', 'mag']);
  // Equal records send nothing; a missing bank is refused.
  assert.equal(planProfileApply(exportSnapshot({ bank: 1, crc: 1, activeMagneticLayer: 0, rawBank: shown.images.m1, records: decodeJ2w68BankBytes(shown.images.m1) }), 0, shown.images).steps.length, 0);
  const { m3: _m3, ...noM3 } = shown.images;
  assert.match(planProfileApply(profile, 2, noM3).refused, /Read M3 first/);
});

test('restore refuses another firmware and an incomplete read before planning anything', () => {
  const shown = shownFrom(pages());
  assert.match(planDeviceRestore(backupOf(shown, { firmware: '1.5.6' }), shown).refused, /firmware 1\.5\.6/);
  const { light: _light, ...partial } = shown.images;
  assert.match(planDeviceRestore(backupOf(shown), { images: partial, bankTokens: shown.bankTokens }).refused, /missing light/);
  const same = planDeviceRestore(backupOf(shown), shown, { saves: ['m1', 'p1', 'driver', 'me'] });
  assert.equal(same.refused, null);
  assert.equal(same.steps.length, 0, 'an identical keyboard needs no frame and no save');
  assert.deepEqual(same.notRestored, []);
});

test('restore Programming: sets replace other assignments without a reset, layers are selected, the active layer is restored', () => {
  const p = pages();
  const backupShown = shownFrom(pages());
  // Backup: layer 1 key 7 remapped to (5,5); layer 2 key Q is FN layer 3; layer 3 W/A/S/D in SNAP.
  const b1 = backupShown.images.p1;
  b1[record(0, 7) + 9] = 5; b1[record(0, 7) + 10] = 5; b1[record(0, 7) + 17] = 1;
  const b2 = backupShown.images.p2;
  b2[record(1, 1)] = 3; b2[record(1, 1) + 4] = 3;
  const b3 = backupShown.images.p3;
  b3[record(2, 1)] = 5; b3[record(2, 3)] = 5;
  const backup = backupOf(backupShown);
  // Keyboard: layer 1 key 7 holds DKS; layer 2 key Q is default; layer 3 is off. Layer 1 active.
  p[0x02][record(0, 7)] = 4; p[0x02][record(0, 7) + 53] = 3; p[0x02][record(0, 7) + 54] = 4;
  const plan = planDeviceRestore(backup, shownFrom(p), { saves: ['p1', 'p2', 'p3', 'driver'] });
  assert.equal(plan.refused, null);
  assert.deepEqual(plan.steps.map(step => step.label.replace(/ \((with the|KEY frames|08 f2).*$/, '')), [
    'Layer 1 7 (row 0, column 7): remap to row 5 (one-based), column 5',
    'Save Programming layer 1',
    'Select Programming layer 2',
    'Layer 2 Q (row 1, column 1): FN layer 3',
    'Save Programming layer 2',
    'Select Programming layer 3',
    'Counter-strafe SNAP on layer 3',
    'Save Programming layer 3',
    'Select Programming layer 1',
    'Save device settings and lighting',
  ]);
  assert.ok(!plan.steps.some(step => step.request.kind === 'key-reset'), 'no reset before a set over DKS');
  assert.equal(plan.steps.at(-1).request.kind, 'driver', 'the layer selections are DEV edits saved by 08 f2');
});

test('restore Programming: unknown macros, stale words and the optional clean', () => {
  const p = pages();
  const backupShown = shownFrom(pages());
  // Backup: a 2-step macro on layer 1 T (1,5) without steps, a 2-step macro on Y (1,6) with steps.
  for (const [row, col] of [[1, 5], [1, 6]]) {
    backupShown.images.p1[record(row, col)] = 1;
    backupShown.images.p1[record(row, col) + 20] = 2;
    backupShown.images.p1[record(row, col) + 23] = 0;
    backupShown.images.p1.set([0x68, 0x35, 0, 0x20], record(row, col) + 28);
  }
  new DataView(backupShown.images.p1.buffer).setUint32(4, 4, true);
  // Backup: E (1,3) holds stale words (cannot be reproduced).
  backupShown.images.p1.set([1, 2, 3, 4], record(1, 3) + 28);
  const steps = [{ row: 3, col: 1, down: true, interval: 0 }, { row: 3, col: 1, down: false, interval: 20 }];
  const backup = backupOf(backupShown, { macroSteps: [{ 21: steps }, {}, {}] });
  // Keyboard: R (1,4) has stale words the backup does not have.
  p[0x02].set([0x68, 0x35, 0, 0x20], record(1, 4) + 28);
  const plain = planDeviceRestore(backup, shownFrom(p), { families: ['p1'] });
  assert.match(reasonFor(plain, /T \(row 1, column 5\)/), /does not carry/);
  assert.match(reasonFor(plain, /E \(row 1, column 3\)/), /cannot be reproduced/);
  assert.match(reasonFor(plain, /R \(row 1, column 4\)/), /Clean stale macro words/);
  assert.match(reasonFor(plain, /step total/), /2 after the plan, 4 in the backup/);
  assert.deepEqual(kinds(plain), ['key-macro']);
  assert.equal(plain.steps[0].request.row, 1);
  assert.equal(plain.steps[0].request.col, 6);
  assert.deepEqual(plain.macros, [{ layer: 0, row: 1, col: 6 }]);

  const clean = planDeviceRestore(backup, shownFrom(p), { families: ['p1'], cleanStaleWords: true, saves: ['p1'] });
  assert.equal(reasonFor(clean, /R \(row 1, column 4\)/), '');
  assert.deepEqual(kinds(clean), ['key-macro', 'key-remap', 'key-reset', 'key-macro', 'save:key'],
    'the stale record first (its target is the default record), then the macro with known steps');
  assert.deepEqual(clean.steps.at(-1).request.macroSteps, { 21: steps });
});

test('restore lighting, Combo, AirRate, MixTop, MixEnter and DEV: measured writes only, the rest listed', () => {
  const p = pages();
  const backupShown = shownFrom(pages());
  const b = backupShown.images;
  b.light[6] = 2; // top_actived 2 is stored as sent
  b.mb[0] = 13; // ASSOCIATE: mode byte only
  b.mb[8 + 3] = 0x12; // Normally red
  b.mb[1] = 7; // associate byte: no frame
  b.mc[0] = 14; // MixCircle 14: mode byte only
  b.mc[2 + 8 * 1 + 4] = 0x44; // gradient speed1
  b.g24[0] = 3;
  b.g24[1] ^= 1;
  b.combo.set([1, 0, 4, 1, 4, 2, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 3, 5, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff], 22 * 2);
  b.dev[5] = 1; // is_win_lock
  b.dev[12] = 1 - b.dev[12]; // fps_enhance
  b.dev[0] ^= 1; // dev_mode
  // MixTop E (1,3): off with mode 2 and a breathing colour.
  b.mt.set([0, 2, 0xff, 0xff, 0, 0xff, 0, 0x10, 0x20, 0x30], (3 * 5 + 1) * 10);
  // MixEnter R (1,4): AREA red, and Q (1,1): follow byte set (no frame stores it).
  b.me.set([0, 2, 1, 0, 1, 0xff, 0, 0], 12 + (4 * 5 + 1) * 8);
  b.me[12 + (1 * 5 + 1) * 8 + 2] = 0;
  const backup = backupOf(backupShown);
  const plan = planDeviceRestore(backup, shownFrom(p), { saves: ['me', 'driver'] });
  assert.equal(plan.refused, null);
  const order = plan.steps.map(step => step.family);
  assert.deepEqual([...new Set(order)], ['combo', 'g24', 'me', 'light', 'mb', 'mc', 'mt', 'dev']);
  assert.deepEqual(writes(plan).filter(step => step.family === 'combo').map(step => step.request.kind), ['combo-trigger', 'combo-command']);
  assert.deepEqual(writes(plan).find(step => step.family === 'g24').request, { kind: 'g24', speed: 3 });
  assert.match(reasonFor(plan, /G24_INIT bytes/), /no frame writes it/);
  assert.deepEqual(writes(plan).filter(step => step.family === 'mb').map(step => step.request.mode), [2, 13], 'record first, then the active preset');
  assert.match(reasonFor(plan, /associate byte/), /no measured frame/);
  assert.deepEqual(writes(plan).filter(step => step.family === 'mc').map(step => step.request.mode), [4, 14]);
  assert.deepEqual(writes(plan).filter(step => step.family === 'mt').map(step => step.request.kind), ['mt-breath'],
    'an off record takes mode 2 and the colour without turning on');
  assert.deepEqual(writes(plan).filter(step => step.family === 'me').map(step => step.request.patch), [{ mode: 2, custom: 1, r: 0xff, g: 0, b: 0 }]);
  assert.match(reasonFor(plan, /MixEnter Q/), /follow, reserved/);
  assert.deepEqual(writes(plan).filter(step => step.family === 'dev').map(step => step.request.field), ['isWinLock']);
  assert.match(reasonFor(plan, /fpsEnhance/), /reboots the keyboard/);
  assert.match(reasonFor(plan, /devMode/), /refused/);
  assert.equal(writes(plan).find(step => step.family === 'light').request.value, 2);
  // Saves come after their family: MixEnter after its records, 08 f2 last.
  assert.deepEqual(plan.steps.filter(step => step.kind === 'save').map(step => step.request.kind), ['mix-enter', 'driver']);
  assert.ok(plan.steps.findIndex(step => step.request.kind === 'mix-enter') < plan.steps.findIndex(step => step.family === 'light'));
  assert.deepEqual(plan.saveOptions, ['me', 'driver']);

  // EQ active in the backup is not restored; non-active preset records are then not written either.
  const eq = shownFrom(pages());
  eq.images.mb[0] = 1;
  eq.images.mb[8 + 3] = 0x34;
  const noEq = planDeviceRestore(backupOf(eq), shownFrom(pages()), { families: ['mb'] });
  assert.match(reasonFor(noEq, /Active backlight preset/), /EQ gains/);
  assert.deepEqual(writes(noEq).map(step => step.request.mode), [2], 'Normal (the keyboard\'s own active preset) keeps it active');
});

test('restore reproduces a MixTop record the Studio mode-0 control made (active 1, mode 0, colours kept)', () => {
  const backupShown = shownFrom(pages());
  backupShown.images.mt.set([1, 0], (3 * 5 + 1) * 10); // E: on, mode 0 (claude-x-mtreset)
  const plan = planDeviceRestore(backupOf(backupShown), shownFrom(pages()), { families: ['mt'] });
  assert.equal(plan.refused, null);
  assert.deepEqual(writes(plan).map(step => step.request), [{ kind: 'mt-mode', row: 1, col: 3, mode: 0 }]);
  assert.equal(reasonFor(plan, /MixTop/), '');
});

test('clean stale macro words on the active layer: macro, remap over it, reset, and the assignment again', () => {
  const p = pages();
  p[0x02].set([0x68, 0x35, 0, 0x20, 1, 1, 1, 1], record(1, 4) + 28); // R: default record with stale words
  p[0x02].set([0x68, 0x35, 0, 0x20], record(1, 5) + 28); // T: a remap with stale words
  p[0x02][record(1, 5) + 9] = 3; p[0x02][record(1, 5) + 10] = 2; p[0x02][record(1, 5) + 17] = 1;
  p[0x02].set([1], record(4, 10) + 28); // Fn: cannot hold a macro
  const shown = shownFrom(p);
  assert.deepEqual(staleWordRecords(shown.images.p1), [{ row: 1, col: 4 }, { row: 1, col: 5 }, { row: 4, col: 10 }]);
  const plan = planStaleWordClean(shown.images);
  assert.deepEqual(kinds(plan), ['key-macro', 'key-remap', 'key-reset', 'key-macro', 'key-remap', 'key-reset', 'key-remap']);
  assert.deepEqual(plan.steps.at(-1).request, { kind: 'key-remap', layer: 0, row: 1, col: 5, desRow: 3, desCol: 2 });
  assert.match(reasonFor(plan, /FN/), /cannot hold a macro/);
});

// End to end on the simulated keyboard: back up, change the keyboard, restore, compare.
test('simulated keyboard: backup, changes, restore with saves; the readback equals the backup apart from the tokens', async () => {
  const fake = createFakeSu68({ pages: pages(), bankTokens: [0x11111111, 0x22222222, 0x33333333] });
  const hid = Object.assign(new EventTarget(), { getDevices: async () => [fake.device], requestDevice: async () => { throw new Error('No chooser'); } });
  const first = await readOwnedSu68Scene(hid, signal(), deviceBackupKeys, undefined, { firmware: true });
  assert.equal(first.firmware, '1.5.7');
  const backup = backupOf(first);
  // Change the keyboard in RAM: an M2 record, a layer-2 remap, a Combo slot, MixEnter, LIGHT_CFG, MB, DEV.
  fake.pages[0x1a][mag(1, 1) + 8] = 99;
  fake.pages[0x04][record(0, 7) + 9] = 5; fake.pages[0x04][record(0, 7) + 10] = 6; fake.pages[0x04][record(0, 7) + 17] = 1;
  fake.pages[0x0d].set([1, 0, 4, 1, 4, 2], 0);
  fake.pages[0x08][12 + (3 * 5 + 1) * 8 + 1] = 4;
  fake.pages[0x11][3] = 0x20;
  fake.pages[0x06][0] = 22;
  fake.pages[0x01][5] = 1;
  const scene = await readOwnedSu68Scene(hid, signal(), deviceBackupKeys, first, { firmware: true });
  let state = adoptScene(emptyLiveState, scene);
  const plan = planDeviceRestore(backup, scene, { saves: ['m2', 'p2', 'me', 'driver'], restoreTokens: true });
  assert.equal(plan.refused, null);
  assert.deepEqual(plan.notRestored.filter(entry => !/token/.test(entry.item)), []);
  const progress = [];
  const outcome = await runOwnedSu68Steps(hid, signal(), plan.steps, plan.shown, scene, { onResult: (_, index) => progress.push(index) });
  assert.equal(outcome.failure, undefined);
  assert.equal(outcome.results.length, plan.steps.length);
  assert.deepEqual(progress, plan.steps.map((_, i) => i));
  const after = afterRun(state, plan, outcome, 'Restore');
  assert.match(full(after.note), new RegExp(`${plan.steps.length} of ${plan.steps.length} step`));
  state = after.state;
  assert.deepEqual(state.unsaved, [], 'every changed table was saved in the run');
  const final = await readOwnedSu68Scene(hid, signal(), deviceBackupKeys, first, { firmware: true });
  for (const key of deviceBackupKeys) {
    const mask = bytes => ['p1', 'p2', 'p3', 'me'].includes(key) ? bytes.subarray(4) : bytes;
    assert.deepEqual(mask(final.images[key]), mask(backup.images[key]), key);
  }
  // The bank and the MixEnter page ended byte-identical, so they were saved with the backup's tokens.
  assert.equal(final.bankTokens.m2, backup.bankTokens.m2);
  assert.deepEqual(final.images.me.subarray(0, 4), backup.images.me.subarray(0, 4));
  const saves = outcome.results.filter(entry => entry.kind === 'save');
  assert.ok(saves.every(entry => entry.result.outcome === 'saved'));
  assert.ok(saves.filter(entry => entry.result.tokenSource !== null).every(entry => entry.result.tokenSource === 'restored'));
});

test('simulated keyboard: a run stops at the first unconfirmed step and reports k of n', async () => {
  let n = 0;
  const fake = createFakeSu68({ pages: pages() }, {
    onWrite(logical, f) { if (logical[1] === 0x31 && ++n === 2) f.pages[0x19][0] ^= 1; return undefined; },
  });
  const hid = Object.assign(new EventTarget(), { getDevices: async () => [fake.device], requestDevice: async () => { throw new Error('No chooser'); } });
  const scene = await readOwnedSu68Scene(hid, signal(), ['dev', 'm1', 'm2', 'm3']);
  const target = Uint8Array.from(scene.images.m2);
  for (const col of [1, 2, 3]) target[mag(1, col) + 8] = 150 + col;
  const plan = planProfileApply({ bank: 2, rawBank: target }, 1, scene.images, { save: true });
  assert.deepEqual(kinds(plan), ['mag', 'mag', 'mag', 'save:mag']);
  const outcome = await runOwnedSu68Steps(hid, signal(), plan.steps, plan.shown, scene);
  assert.deepEqual(outcome.results.map(entry => entry.result.outcome), ['applied', 'unconfirmed']);
  assert.equal(fake.log.writes.length, 2, 'nothing after the unconfirmed write, no save');
  const { state, note } = afterRun(adoptScene(emptyLiveState, scene), plan, outcome, 'Apply profile');
  assert.equal(note.tone, 'alert');
  assert.match(full(note), /1 of 4 step\(s\) confirmed/);
  assert.match(full(note), /2 step\(s\) were not attempted/);
  assert.equal(state.scene.images.m2, undefined, 'the unconfirmed write forgets the images it read');
  // The confirmed step's entry stays, and the step that was sent and not confirmed is listed after
  // it as "outcome unknown", which auto-save leaves to the Save button.
  assert.deepEqual(state.unsaved, [{ family: 'm2', changes: [plan.steps[0].label, `${plan.steps[1].label}: outcome unknown (not confirmed)`] }]);
});

test('simulated keyboard: a remap over a macro clears it (words zero, remaining total), and cleaning stale words leaves the factory record', async () => {
  const p = pages();
  p[0x02].set([0x68, 0x35, 0, 0x20, 0x78, 0x35, 0, 0x20], record(1, 4) + 28); // R: stale words, default record
  const fake = createFakeSu68({ pages: p });
  const hid = Object.assign(new EventTarget(), { getDevices: async () => [fake.device], requestDevice: async () => { throw new Error('No chooser'); } });
  const scene = await readOwnedSu68Scene(hid, signal(), ['dev', 'p1', 'p2', 'p3']);
  const plan = planStaleWordClean(scene.images);
  assert.deepEqual(kinds(plan), ['key-macro', 'key-remap', 'key-reset']);
  const outcome = await runOwnedSu68Steps(hid, signal(), plan.steps, plan.shown, scene);
  assert.deepEqual(outcome.results.map(entry => entry.result.outcome), ['applied-steps-unverified', 'applied', 'applied']);
  assert.equal(fake.log.writes[3].slice(0, 12), '080301000000', 'the remap over the 2-step macro carries the remaining total 0');
  const page = outcome.results[2].result.after.images.p1;
  assert.deepEqual(page.subarray(record(1, 4), record(1, 4) + 64), unhex(bases.programming).subarray(record(1, 4), record(1, 4) + 64));
  assert.equal(new DataView(page.buffer, page.byteOffset).getUint32(4, true), 0);
  const { state, note } = afterRun(adoptScene(emptyLiveState, scene), plan, outcome, 'Clean stale macro words');
  assert.equal(note.tone, 'status');
  assert.deepEqual(state.macroSteps, {}, 'the macro written and cleared in the run leaves no known steps');
  assert.equal(state.unsaved[0].family, 'p1');
});

// claude-x-cs-allstep-20261123t181817z (digest §51): a counter-strafe selector stores frame
// bytes 4–5 into all_step. Restoring the markers on a layer 3 that holds a macro must keep
// the page total (the planner builds every selector from the predicted preimage).
test('simulated keyboard: restoring counter-strafe on a layer 3 holding a macro keeps its macro step total', async () => {
  const p = pages();
  p[0x01][2] = 2; // layer 3 active
  const o = record(0, 7);
  const view = new DataView(p[0x13].buffer);
  p[0x13][o] = 1;
  view.setUint16(o + 20, 4, true);
  p[0x13][o + 23] = 0;
  [0, 0x10, 0x20, 0x30, 0x40, 0x50].forEach((gap, i) => view.setUint32(o + 28 + 4 * i, 0x20004000 + gap, true));
  view.setUint32(4, 4, true);
  const steps = [{ row: 3, col: 1, down: true, interval: 0 }, { row: 3, col: 2, down: true, interval: 10 },
    { row: 3, col: 1, down: false, interval: 10 }, { row: 3, col: 2, down: false, interval: 10 }];
  const backupShown = shownFrom(p);
  backupShown.images.p3 = Uint8Array.from(p[0x13]);
  backupShown.images.p3[record(2, 1)] = 5; backupShown.images.p3[record(2, 3)] = 5; // SNAP
  const backup = backupOf(backupShown, { macroSteps: [{}, {}, { 7: steps }] });
  const fake = createFakeSu68({ pages: p });
  const hid = Object.assign(new EventTarget(), { getDevices: async () => [fake.device], requestDevice: async () => { throw new Error('No chooser'); } });
  const scene = await readOwnedSu68Scene(hid, signal(), deviceBackupKeys, undefined, { firmware: true });
  const plan = planDeviceRestore(backup, scene, { families: ['p3'], sessionSteps: [{}, {}, { 7: steps }] });
  assert.equal(plan.refused, null);
  assert.deepEqual(kinds(plan), ['counter-strafe']);
  assert.deepEqual(plan.notRestored.filter(entry => !/token/.test(entry.item)), []);
  const outcome = await runOwnedSu68Steps(hid, signal(), plan.steps, plan.shown, scene);
  assert.deepEqual(outcome.results.map(entry => entry.result.outcome), ['applied']);
  assert.equal(fake.log.writes.at(-1).slice(0, 12), '08030b000400', 'the selector carries the page total 4');
  const after = outcome.results[0].result.after.images.p3;
  assert.equal(new DataView(after.buffer, after.byteOffset).getUint32(4, true), 4);
  assert.deepEqual(after, backup.images.p3);
});

// claude-studio-clean-stale-20261123t152141z: a set over a macro keeps the macro's
// step count and flags, so restoring a remap over a macro record plans set, reset, set.
test('restore a remap over a macro record: remap, reset (clears the count and flags it leaves), remap again', () => {
  const current = shownFrom(pages());
  const p1 = current.images.p1;
  p1[record(1, 5)] = 1;
  p1[record(1, 5) + 20] = 2;
  p1[record(1, 5) + 23] = 0;
  p1.set([0x68, 0x35, 0, 0x20, 0x78, 0x35, 0, 0x20, 0x88, 0x35, 0, 0x20, 0x98, 0x35, 0, 0x20, 0xa8, 0x35, 0, 0x20, 0xb8, 0x35, 0, 0x20], record(1, 5) + 28);
  new DataView(p1.buffer).setUint32(4, 2, true);
  const backupShown = shownFrom(pages());
  backupShown.images.p1[record(1, 5) + 9] = 3;
  backupShown.images.p1[record(1, 5) + 10] = 2;
  backupShown.images.p1[record(1, 5) + 17] = 1;
  const plan = planDeviceRestore(backupOf(backupShown), current, { families: ['p1'] });
  assert.deepEqual(kinds(plan), ['key-remap', 'key-reset', 'key-remap']);
  assert.deepEqual(plan.notRestored.filter(entry => !/token/.test(entry.item)), []);
  assert.equal(plan.steps[0].request.desRow, 3);
});

test('restore and the Mac layer (key_layer 3): its selection is restored last with DEV_INIT; its keys are not in the backup', () => {
  const label = step => step.label.replace(/ \((KEY frames|08 f2).*$/, '');
  // A backup taken on the Mac layer, restored onto a keyboard on layer 1.
  const macShown = shownFrom(pages());
  macShown.images.dev[2] = 3;
  macShown.images.p2[record(1, 1)] = 3; macShown.images.p2[record(1, 1) + 4] = 3;
  const fromMac = planDeviceRestore(backupOf(macShown), shownFrom(pages()), { saves: ['p2', 'driver'] });
  assert.equal(fromMac.refused, null);
  assert.deepEqual(fromMac.steps.map(label), [
    'Select Programming layer 2',
    'Layer 2 Q (row 1, column 1): FN layer 3',
    'Save Programming layer 2',
    'DEV_INIT keyLayer: 1 → 3',
    'Save device settings and lighting',
  ], 'the Programming layers first, then the Mac layer selected as in the backup');
  assert.deepEqual(fromMac.steps.at(-2).request, { kind: 'dev', field: 'keyLayer', value: 3 });
  // A layer-1 backup planned for a keyboard on the Mac layer: the planner leaves the Mac layer
  // first, but Studio refuses every plan with KEY steps or a layer selection while the Mac layer
  // is active (DeviceStudio, tests/browser/studio-shell.browser.mjs), so this plan is never sent.
  const backupShown = shownFrom(pages());
  backupShown.images.p2[record(1, 1)] = 3; backupShown.images.p2[record(1, 1) + 4] = 3;
  const onMac = shownFrom(pages());
  onMac.images.dev[2] = 3;
  const toMac = planDeviceRestore(backupOf(backupShown), onMac, { saves: ['p2', 'driver'] });
  assert.deepEqual(toMac.steps.map(label), [
    'Select Programming layer 2',
    'Layer 2 Q (row 1, column 1): FN layer 3',
    'Save Programming layer 2',
    'Select Programming layer 1',
    'Save device settings and lighting',
  ]);
});

test('the key calibration is archived as read-only data, never restored; older files without it stay valid', () => {
  const shown = shownFrom(pages());
  const cal = Uint8Array.from({ length: 450 }, (_, i) => i % 7);
  const withCal = { ...shown, images: { ...shown.images, cal } };
  const file = JSON.parse(JSON.stringify(buildDeviceBackup({
    images: withCal.images, bankTokens: shown.bankTokens, firmware: '1.5.7', macroSteps: [{}, {}, {}], createdAt: new Date('2026-12-06T00:00:00Z'),
  })));
  assert.equal(file.calibration, Buffer.from(cal).toString('hex'));
  assert.equal(Object.keys(file.images).includes('cal'), false, 'not one of the restorable images');
  const backup = readDeviceBackup(file);
  assert.deepEqual(backup.calibration, cal);

  // The planner lists it and sends nothing for it, whatever the keyboard holds.
  const same = planDeviceRestore(backup, withCal);
  assert.equal(same.steps.length, 0);
  assert.deepEqual(same.notRestored, [{ family: 'cal', item: 'Key calibration (page 0x18)',
    reason: 'calibration is written only by calibrating; the backup keeps it as read-only data (the keyboard holds the same calibration)' }]);
  const other = Uint8Array.from(cal); other[0] ^= 1;
  assert.match(planDeviceRestore(backup, { ...shown, images: { ...shown.images, cal: other } }).notRestored[0].reason, /calibration differs from the backup\)$/);
  assert.match(planDeviceRestore(backup, shown).notRestored[0].reason, /calibration was not read\)$/);

  // An older file (no field) is valid and lists nothing; a damaged field is refused.
  const { calibration: _gone, ...older } = file;
  assert.equal(readDeviceBackup(older).calibration, undefined);
  assert.deepEqual(planDeviceRestore(readDeviceBackup(older), withCal).notRestored, []);
  assert.throws(() => readDeviceBackup({ ...file, calibration: 'abcd' }), /not a complete 450-byte page 0x18/);
});
