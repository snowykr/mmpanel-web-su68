// The remaining measured gaps (FINDINGS §41–§42, captures claude-x-key2-20261123t150743z,
// claude-x-me2-20261123t145756z, claude-x-mstep-20261123t150848z, claude-x-big-20261123t150946z):
// mouse remaps and DKS, rapid fire, named media, the key lock flag, mouse macro steps,
// 300-step macros, is_roll with is_combo, Combo is_actived and clear, and the MixEnter
// unify header and reset. Frames are compared with the captured OUT frames byte for byte
// and the predictions with the captured page diffs; the transactions run on the
// simulated keyboard (tests/fixtures/fake-su68-hid.mjs) only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { bases, programmingTokens } from '../fixtures/j2w68-hardware.mjs';
import { auxLighting } from '../fixtures/j2w68-aux-lighting.mjs';
import { createFakeSu68 } from '../fixtures/fake-su68-hid.mjs';
import { frameJ2w68Output } from '../../protocol/decode_j2w68.ts';
import {
  encodeJ2w68ComboActive, encodeJ2w68ComboClear, encodeJ2w68ComboCommand, encodeJ2w68ComboReset, encodeJ2w68KeyDksMouse,
  encodeJ2w68KeyLock, encodeJ2w68KeyMedia, encodeJ2w68KeyMouseRemap, encodeJ2w68KeyRemap, encodeJ2w68KeyReset, encodeJ2w68Macro,
  encodeJ2w68MixEnter, encodeJ2w68MixEnterReset, encodeJ2w68MixEnterUnify, j2w68FrameLogical,
} from '../../protocol/j2w68_frames.ts';
import {
  diffJ2w68Images, expectJ2w68ComboAfter, expectJ2w68MacroSequenceBlock, expectJ2w68MixEnterAfter, expectJ2w68MixTopAfter,
  expectJ2w68ProgrammingAfter,
} from '../../protocol/j2w68_expect.ts';
import {
  J2W68_MOUSE_ACTIONS, decodeJ2w68ComboPage, decodeJ2w68KeyRecord, j2w68MouseActionOf, j2w68RapidFireClicks, j2w68RapidFireInterval,
} from '../../protocol/j2w68_protocol.ts';
import { predictJ2w68Write, runJ2w68SaveOnOpenHidDevice, runJ2w68WriteOnOpenHidDevice } from '../../protocol/j2w68_transaction.ts';
import { buildDeviceBackup, deviceBackupKeys, readDeviceBackup } from '../../web/src/deviceBackup.ts';
import { planDeviceRestore } from '../../web/src/restorePlan.ts';
import { readOwnedSu68Scene, runOwnedSu68Steps } from '../../web/src/liveReadSession.ts';

const unhex = text => Uint8Array.from(Buffer.from(text, 'hex'));
const hex = bytes => Buffer.from(bytes).toString('hex');
const logical = frame => hex(j2w68FrameLogical(frame));
const pad = text => text.replace(/ /g, '').padEnd(40, '0');
const programming = token => { const p = unhex(bases.programming); p.set(unhex(token), 0); return p; };
const changes = (before, after) => diffJ2w68Images(before, after).map(i => [i, before[i], after[i]]);
const K7 = { row: 0, col: 7 }; // layer-1 key 7, record 0x02[456..520)
const fast = { receiptTimeoutMs: 20, settleMs: 5, saveEndTimeoutMs: 40, interFrameMs: 1 };
const signal = () => AbortSignal.timeout(60_000);

function pages() {
  return {
    0x01: unhex(bases.devInit), 0x19: unhex(bases.magBank), 0x1a: unhex(bases.magBank), 0x1b: unhex(bases.magBank),
    0x02: programming(programmingTokens['02']), 0x04: programming(programmingTokens['04']), 0x13: programming(programmingTokens['13']),
    0x06: unhex(bases.mb), 0x11: unhex(bases.lightCfg), 0x0d: unhex(bases.combo), 0x0f: unhex(bases.g24),
    0x07: unhex(auxLighting.mixTop), 0x08: unhex(auxLighting.mixEnter),
  };
}
async function device(overrides = {}, options = {}) {
  const fake = createFakeSu68({ pages: { ...pages(), ...overrides } }, options);
  await fake.device.open();
  return fake;
}
const write = (fake, request, base) => runJ2w68WriteOnOpenHidDevice(fake.device, request, base, { signal: signal(), ...fast });

// ---------------------------------------------------------------------------
// Frames: the encoders reproduce the captured OUT frames.

test('KEY frames reproduce claude-x-key2 byte for byte', () => {
  const action = name => J2W68_MOUSE_ACTIONS.find(entry => entry.action === name).fields;
  assert.equal(logical(encodeJ2w68KeyMouseRemap({ ...K7, mouse: action('left') })), '0803010000000007000101000000000001000000');
  assert.equal(logical(encodeJ2w68KeyMouseRemap({ ...K7, mouse: action('wheel-up') })), '0803010000000007000100000000000101000000');
  assert.equal(logical(encodeJ2w68KeyMouseRemap({ ...K7, mouse: action('move-up') })), '08030100000000070001000000f8ff0001000000');
  assert.equal(logical(encodeJ2w68KeyRemap({ ...K7, desRow: 1, desCol: 7, mode: 2, interval: 20 })), '0803010000000007000001070000000002140000');
  assert.equal(logical(encodeJ2w68KeyDksMouse({ ...K7, button: 1, interval: 20 })), '0803010000000007040101000000000000140000');
  assert.equal(logical(encodeJ2w68KeyMedia({ ...K7, index: 0xff, data: 1 })), '080301000000000702ff01000000000000000000');
  assert.equal(logical(encodeJ2w68KeyLock({ ...K7, locked: 1 })), '0803010000000007100000000000000000000000');
  assert.equal(logical(encodeJ2w68KeyLock({ ...K7, locked: 0 })), '0803010000000007000000000000000000000000');
  // Every stock mouse target round-trips through the record decoder.
  for (const { action: name, fields } of J2W68_MOUSE_ACTIONS) {
    assert.equal(j2w68MouseActionOf({ ...fields, x: fields.x & 0xffff, y: fields.y & 0xffff }), name);
  }
  assert.throws(() => encodeJ2w68KeyMouseRemap({ ...K7, mouse: { button: 3, x: 0, y: 0, wheel: 0 } }), /stock mouse target/);
  assert.throws(() => encodeJ2w68KeyMouseRemap({ ...K7, mouse: { button: 1, x: 8, y: 0, wheel: 0 } }), /stock mouse target/);
  assert.throws(() => encodeJ2w68KeyRemap({ ...K7, desRow: 1, desCol: 7, mode: 2, interval: 14 }), /rapid-fire interval/);
  assert.throws(() => encodeJ2w68KeyRemap({ ...K7, desRow: 1, desCol: 7, mode: 1, interval: 20 }), /Only a rapid-fire remap/);
  assert.throws(() => encodeJ2w68KeyDksMouse({ ...K7, button: 8, interval: 20 }), /button 1, 2 or 4/);
  // The stock converter: interval = 500 / clicks − 1; the default 20 shows as 23.
  assert.deepEqual([j2w68RapidFireInterval(1), j2w68RapidFireInterval(30), Math.floor(j2w68RapidFireClicks(20))], [499, 15, 23]);
});

test('Combo, MixEnter and macro frames reproduce claude-x-key2, -me2, -mstep and -big', () => {
  const ff = { row: 0xff, col: 0xff };
  assert.equal(logical(encodeJ2w68ComboActive({ slot: 0, actived: 0, pairs: [{ row: 4, col: 1 }, { row: 4, col: 2 }, ff, ff, ff] })),
    '080d01000004010402ffffffffffff0000000000');
  assert.equal(logical(encodeJ2w68ComboActive({ slot: 0, actived: 1, pairs: [{ row: 3, col: 5 }, ff, ff, ff, ff] })),
    '080d0200010305ffffffffffffffff0000000000');
  assert.equal(logical(encodeJ2w68ComboCommand({ slot: 0, keys: [{ row: 3, col: 5 }] })), '080d0200010305ffffffffffffffff0000000000');
  assert.equal(logical(encodeJ2w68ComboClear()), pad('080d08'));
  assert.equal(logical(encodeJ2w68ComboReset(0)), pad('080d0300'));
  assert.throws(() => encodeJ2w68ComboActive({ slot: 0, actived: 0, pairs: [ff, ff, ff, ff, ff] }), /no trigger keys/);
  assert.equal(logical(encodeJ2w68MixEnterUnify({ mode: 4, custom: 1, r: 0x11, g: 0x22, b: 0x33 })), '0809010000ffff00040001112233000000000000');
  assert.equal(logical(encodeJ2w68MixEnterUnify({ mode: 2, custom: 0, r: 0x44, g: 0x55, b: 0x66 })), '0809010000ffff00020000445566000000000000');
  assert.equal(logical(encodeJ2w68MixEnterReset({ row: 1, col: 3 })), pad('0809020000030100'));
  assert.equal(logical(encodeJ2w68MixEnterReset('header')), pad('0809020000ffff'));
  assert.throws(() => encodeJ2w68MixEnterUnify({ mode: 5, custom: 0, r: 0, g: 0, b: 0 }), RangeError);
  // claude-x-mstep: two mouse-left steps on key 7.
  const mouse = encodeJ2w68Macro({ ...K7, allStep: 2, isRoll: 0, isCombo: 0, rollDelay: 30,
    steps: [{ row: 0, col: 0, button: 1, down: true, interval: 0 }, { row: 0, col: 0, button: 1, down: false, interval: 50 }] });
  assert.deepEqual(mouse.map(logical), ['080301000200000701020000001e000000000000',
    '0804010200000001070002000000000001010001', '0804010200010001070002003200000001010000']);
  // claude-x-big: the 300-step header and its first pack, and is_roll + is_combo.
  const steps = Array.from({ length: 300 }, (_, i) => ({ col: 1 + ((i >> 1) % 9), row: 3, down: i % 2 === 0, interval: 5 }));
  const big = encodeJ2w68Macro({ ...K7, allStep: 300, isRoll: 0, isCombo: 0, rollDelay: 30, steps });
  assert.equal(big.length, 301);
  assert.equal(logical(big[0]), '080301002c010007012c0100001e000000000000');
  assert.equal(logical(big[1]), '0804012c0100000107002c010500000000010301');
  assert.equal(logical(big[300]), '0804012c012b010107002c010500000000060300');
  const both = encodeJ2w68Macro({ row: 0, col: 8, allStep: 302, isRoll: 1, isCombo: 1, rollDelay: 40,
    steps: [{ col: 1, row: 3, down: true, interval: 10 }, { col: 1, row: 3, down: false, interval: 20 }] });
  assert.equal(logical(both[0]), '080301002e010008010200010128000000000000');
});

// ---------------------------------------------------------------------------
// Predictions: the captured page diffs.

test('claude-x-key2: the KEY chain on layer-1 key 7 predicts every captured page diff', () => {
  const action = name => J2W68_MOUSE_ACTIONS.find(entry => entry.action === name).fields;
  const chain = [
    [encodeJ2w68KeyMouseRemap({ ...K7, mouse: action('left') }), [[464, 0, 1], [467, 0, 1], [473, 0, 1]]],
    [encodeJ2w68KeyMouseRemap({ ...K7, mouse: action('wheel-up') }), [[467, 1, 0], [472, 0, 1]]],
    [encodeJ2w68KeyMouseRemap({ ...K7, mouse: action('move-up') }), [[470, 0, 0xf8], [471, 0, 0xff], [472, 1, 0]]],
    [encodeJ2w68KeyRemap({ ...K7, desRow: 1, desCol: 7, mode: 2, interval: 20 }), [[464, 1, 0], [470, 0xf8, 0], [471, 0xff, 0], [473, 1, 2], [474, 0, 20]]],
    [encodeJ2w68KeyDksMouse({ ...K7, button: 1, interval: 20 }), [[456, 0, 4], [473, 2, 0], [474, 20, 0], [508, 0, 1], [511, 0, 1]]],
    [encodeJ2w68KeyMedia({ ...K7, index: 0xff, data: 1 }), [[456, 4, 2], [458, 1, 0xff], [459, 0, 1], [508, 1, 0], [511, 1, 0]]],
    [encodeJ2w68KeyLock({ ...K7, locked: 1 }), [[457, 0, 1]]],
    [encodeJ2w68KeyLock({ ...K7, locked: 0 }), [[457, 1, 0]]],
    [encodeJ2w68KeyReset(K7), [[456, 2, 0], [458, 0xff, 1], [459, 1, 0]]],
  ];
  let page = unhex(bases.programming);
  for (const [frame, diff] of chain) {
    const next = expectJ2w68ProgrammingAfter(page, frame).expected;
    assert.deepEqual(changes(page, next), diff, logical(frame));
    page = next;
  }
  assert.deepEqual(page, unhex(bases.programming));
});

test('the lock flag: only the bare frame on a record with the other lock bit; a locked record takes nothing else', () => {
  const page = unhex(bases.programming);
  const locked = expectJ2w68ProgrammingAfter(page, encodeJ2w68KeyLock({ ...K7, locked: 1 })).expected;
  // A lock keeps a macro and the page total.
  const withMacro = expectJ2w68ProgrammingAfter(page, encodeJ2w68Macro({ ...K7, allStep: 2, isRoll: 0, isCombo: 1, rollDelay: 30,
    steps: [{ row: 2, col: 1, down: true, interval: 0 }, { row: 2, col: 1, down: false, interval: 20 }] })).expected;
  const lockedMacro = expectJ2w68ProgrammingAfter(withMacro, encodeJ2w68KeyLock({ ...K7, allStep: 2, locked: 1 })).expected;
  assert.deepEqual(changes(withMacro, lockedMacro), [[457, 0, 1]]);
  for (const frame of [
    encodeJ2w68KeyRemap({ ...K7, desRow: 2, desCol: 2 }), encodeJ2w68KeyMedia({ ...K7, index: 1, data: 2 }), encodeJ2w68KeyReset(K7),
    encodeJ2w68KeyLock({ ...K7, locked: 1 }), // the same lock bit: an unmeasured set
  ]) assert.throws(() => expectJ2w68ProgrammingAfter(locked, frame), /locked|unlock/, logical(frame));
  // A lock change together with fields (a remap with the lock bit) was not measured.
  assert.throws(() => expectJ2w68ProgrammingAfter(page, frameJ2w68Output(unhex(pad('08030100000000071000020200000000000100')))), /bare stock LOCK frame/);
});

// claude-phys7: set frames with modes 5–7 were stored but inert. The settings guard refuses
// to build them; the prediction refuses a raw one too and names the mode it was given.
test('a KEY set with key mode 5 or above has no prediction', () => {
  const page = unhex(bases.programming);
  for (const [mode, name] of [[5, /key mode 5 \(SNAP\) has no complete-page measurement/], [6, /key mode 6 has/], [7, /key mode 7 has/]]) {
    const frame = frameJ2w68Output(unhex(pad(`0803010000000007${mode.toString(16).padStart(2, '0')}`)));
    assert.throws(() => expectJ2w68ProgrammingAfter(page, frame), name, String(mode));
    if (mode !== 5) assert.throws(() => expectJ2w68ProgrammingAfter(page, frame), error => !/SNAP/.test(error.message));
  }
});

test('unmeasured transitions inside one family are refused: mouse over a remap elsewhere, rapid fire ended by a set', () => {
  const page = unhex(bases.programming);
  const remapped = expectJ2w68ProgrammingAfter(page, encodeJ2w68KeyRemap({ ...K7, desRow: 3, desCol: 2 })).expected;
  assert.throws(() => expectJ2w68ProgrammingAfter(remapped, encodeJ2w68KeyMouseRemap({ ...K7, mouse: J2W68_MOUSE_ACTIONS[0].fields })),
    /mouse target over a remap to another key/);
  const rapid = expectJ2w68ProgrammingAfter(page, encodeJ2w68KeyRemap({ ...K7, desRow: 3, desCol: 2, mode: 2, interval: 30 })).expected;
  assert.throws(() => expectJ2w68ProgrammingAfter(rapid, encodeJ2w68KeyRemap({ ...K7, desRow: 3, desCol: 2 })), /Replacing rapid fire/);
  // Rapid fire over rapid fire stores the new interval; a mouse target over a self remap is fine.
  const faster = expectJ2w68ProgrammingAfter(rapid, encodeJ2w68KeyRemap({ ...K7, desRow: 3, desCol: 2, mode: 2, interval: 15 })).expected;
  assert.deepEqual(changes(rapid, faster), [[474, 30, 15]]);
  const dksPair = expectJ2w68ProgrammingAfter(page, { ...encodeJ2w68KeyDksMouse({ ...K7, button: 2, interval: 20 }) }).expected;
  assert.deepEqual(changes(page, dksPair), [[456, 0, 4], [508, 0, 1], [511, 0, 2]]);
});

test('claude-x-key2 and -me2: Combo is_actived and clear, MixEnter unify header and resets', () => {
  let combo = unhex(bases.combo);
  const ff = { row: 0xff, col: 0xff };
  const steps = [
    [encodeJ2w68ComboActive({ slot: 0, actived: 0, pairs: [{ row: 4, col: 1 }, { row: 4, col: 2 }, ff, ff, ff] }), [[0, 1, 0], [2, 0xff, 4], [3, 0xff, 1], [4, 0xff, 4], [5, 0xff, 2]]],
    [encodeJ2w68ComboCommand({ slot: 0, keys: [{ row: 3, col: 5 }] }), [[0, 0, 1], [12, 0xff, 3], [13, 0xff, 5]]],
    [encodeJ2w68ComboClear(), [[2, 4, 0xff], [3, 1, 0xff], [4, 4, 0xff], [5, 2, 0xff], [12, 3, 0xff], [13, 5, 0xff]]],
    [encodeJ2w68ComboReset(0), []],
  ];
  for (const [frame, diff] of steps) {
    const next = expectJ2w68ComboAfter(combo, frame);
    assert.deepEqual(changes(combo, next), diff, logical(frame));
    combo = next;
  }
  // Unmeasured is_actived changes and a reset or clear with a disabled slot are refused.
  const disabled = Uint8Array.from(combo);
  disabled[0] = 0;
  assert.throws(() => expectJ2w68ComboAfter(disabled, encodeJ2w68ComboReset(0)), /enable the slot first/);
  assert.throws(() => expectJ2w68ComboAfter(disabled, encodeJ2w68ComboClear()), /every slot enabled/);
  // A trigger set with is_actived 1 over 0, and a command set with 0, were not measured.
  assert.throws(() => expectJ2w68ComboAfter(disabled, frameJ2w68Output(unhex('080d01000104010402ffffffffffff0000000000'))), /is_actived was not measured/);
  assert.throws(() => expectJ2w68ComboAfter(combo, frameJ2w68Output(unhex('080d0200000305ffffffffffffffff0000000000'))), /is_actived was not measured/);

  // MixEnter (the x-me2 reference header and E (1,3) at bytes 140–147).
  let me = unhex(auxLighting.mixEnter);
  const meSteps = [
    [encodeJ2w68MixEnterUnify({ mode: 4, custom: 1, r: 0x11, g: 0x22, b: 0x33 }), [[6, 1, 4], [7, 0, 1], [8, 0xff, 0x11], [9, 0, 0x22], [10, 0xff, 0x33]]],
    [encodeJ2w68MixEnterUnify({ mode: 2, custom: 0, r: 0x44, g: 0x55, b: 0x66 }), [[6, 4, 2], [7, 1, 0], [8, 0x11, 0x44], [9, 0x22, 0x55], [10, 0x33, 0x66]]],
    [encodeJ2w68MixEnter({ row: 1, col: 3, locked: 0, mode: 1, custom: 1, r: 0, g: 0xff, b: 0 }), [[144, 0, 1], [145, 0xff, 0], [146, 0, 0xff], [147, 0xff, 0]]],
    [encodeJ2w68MixEnterReset({ row: 1, col: 3 }), [[144, 1, 0], [145, 0, 0xff], [146, 0xff, 0], [147, 0, 0xff]]],
    [encodeJ2w68MixEnter({ row: 1, col: 3, locked: 1, mode: 1, custom: 0, r: 0xff, g: 0, b: 0xff }), [[140, 0, 1]]],
    [encodeJ2w68MixEnterReset({ row: 1, col: 3 }), [[140, 1, 0]]],
    [encodeJ2w68MixEnterReset('header'), [[6, 2, 1], [8, 0x44, 0xff], [9, 0x55, 0], [10, 0x66, 0xff]]],
  ];
  for (const [frame, diff] of meSteps) {
    const next = expectJ2w68MixEnterAfter(me, frame);
    assert.deepEqual(changes(me, next), diff, logical(frame));
    me = next;
  }
  const custom = expectJ2w68MixEnterAfter(me, encodeJ2w68MixEnterUnify({ mode: 1, custom: 1, r: 1, g: 2, b: 3 }));
  assert.throws(() => expectJ2w68MixEnterAfter(custom, encodeJ2w68MixEnterReset('header')), /custom colour flag 0/);
});

// claude-x-mtreset-20261123t160417z (`7e4ce9a5d32649f5`): actived ff returns the whole
// MixTop record E (page 0x07[160..170)) to the default, whatever the frame's mode and
// the record's active/mode; the measured frames and diffs in order.
test('claude-x-mtreset: the MixTop reset frame returns the whole record to the default', () => {
  let mt = unhex(auxLighting.mixTop);
  const steps = [
    ['08080103010002000000ff', [[161, 1, 2], [167, 0xff, 0]]], // inactive breath blue
    ['0808010301ff02ffff00ff', [[161, 2, 1], [167, 0, 0xff]]], // reset, mode 2 (the old Studio frame)
    ['0808010301ff01ffff00ff', []], // reset, mode 1, on the default record
    ['08080103010101ffff0000', [[160, 0, 1], [165, 0xff, 0]]], // active static red
    ['0808010301ff0100000000', [[160, 1, 0], [165, 0, 0xff]]], // reset, mode 1 (active)
    ['080801030101020000ff00', [[160, 0, 1], [161, 1, 2], [167, 0xff, 0], [168, 0, 0xff], [169, 0xff, 0]]], // active breath green
    ['0808010301ff0200000000', [[160, 1, 0], [161, 2, 1], [167, 0, 0xff], [168, 0xff, 0], [169, 0, 0xff]]], // reset, mode 2 (active breath)
  ];
  for (const [frame, diff] of steps) {
    const next = expectJ2w68MixTopAfter(mt, frameJ2w68Output(unhex(frame)));
    assert.deepEqual(changes(mt, next), diff, frame);
    mt = next;
  }
  assert.deepEqual(mt, unhex(auxLighting.mixTop));
});

test('restore reaches a default MixTop record from a breathing key with one reset frame (claude-studio-restore-factory)', async () => {
  const fake = await device();
  const breath = await write(fake, { kind: 'mt-breath', row: 1, col: 3, r: 0, g: 0, b: 0xff }, unhex(auxLighting.mixTop));
  assert.equal(breath.outcome, 'applied');
  const reset = await write(fake, { kind: 'mt-reset', row: 1, col: 3 }, breath.after.images.mt);
  assert.equal(reset.outcome, 'applied', reset.problems.join(' '));
  assert.equal(fake.log.writes.at(-1), pad('0808010301ff01ffff00ff'));
  assert.deepEqual(reset.after.images.mt, unhex(auxLighting.mixTop));
  // An active record too: the planner uses the single reset to reach the default record.
  const active = await write(fake, { kind: 'mt-static', row: 1, col: 3, a: 0xff, r: 0xff, g: 0, b: 0 }, reset.after.images.mt);
  const scene = { images: { mt: active.after.images.mt }, bankTokens: {}, firmware: '1.5.7' };
  const predicted = predictJ2w68Write({ kind: 'mt-reset', row: 1, col: 3 }, scene);
  assert.deepEqual(predicted.expected, unhex(auxLighting.mixTop));
});

test('claude-x-mstep: mouse steps land in the mouse array with column and row 0', () => {
  const key7 = expectJ2w68MacroSequenceBlock([
    { row: 0, col: 0, button: 1, down: true, interval: 0 }, { row: 0, col: 0, button: 1, down: false, interval: 50 }]);
  const key8 = expectJ2w68MacroSequenceBlock([
    { row: 3, col: 1, down: true, interval: 20 }, { row: 0, col: 0, button: 2, down: true, interval: 20 },
    { row: 0, col: 0, button: 2, down: false, interval: 20 }, { row: 3, col: 1, down: false, interval: 20 }]);
  assert.equal(hex(key7) + hex(key8), '000032000101000000000101010014001400140014000001010001000001030000030002020001010000');
});

// ---------------------------------------------------------------------------
// Transactions on the simulated keyboard.

test('simulated keyboard: mouse remap, rapid fire, DKS mouse, named media and lock are verified by complete readback', async () => {
  const fake = await device();
  let page = programming(programmingTokens['02']);
  const run = async (request, outcome = 'applied') => {
    const result = await write(fake, request, page);
    assert.equal(result.outcome, outcome, `${request.kind}: ${result.problems.join(' ')}`);
    page = result.after?.images.p1 ?? page;
    return result;
  };
  const layer = { layer: 0, ...K7 };
  await run({ kind: 'key-mouse', ...layer, mouse: 'left' });
  assert.equal(fake.log.writes.at(-1), '0803010000000007000101000000000001000000');
  await run({ kind: 'key-mouse', ...layer, mouse: 'wheel-down', rapidFire: 20 });
  assert.deepEqual([page[464], page[467], page[472], page[473], page[474]], [1, 0, 0xff, 2, 20]);
  await run({ kind: 'key-remap', ...layer, desRow: 1, desCol: 7, rapidFire: 499 });
  assert.equal(decodeJ2w68KeyRecord(page, 0, 7).mod.interval, 499);
  await run({ kind: 'key-dks-mouse', ...layer, button: 4, interval: 30 });
  await run({ kind: 'key-media', ...layer, index: 0xff, data: 6 });
  await run({ kind: 'key-lock', ...layer, locked: 1 });
  assert.equal(page[457], 1);
  assert.equal((await run({ kind: 'key-lock', ...layer, locked: 1 }, 'unchanged')).framesSent, 0);
  await assert.rejects(write(fake, { kind: 'key-reset', ...layer }, page), /locked/);
  await assert.rejects(write(fake, { kind: 'key-macro', ...layer, isRoll: 0, isCombo: 0, rollDelay: 30,
    steps: [{ row: 3, col: 1, down: true, interval: 0 }, { row: 3, col: 1, down: false, interval: 0 }] }, page), /locked/);
  await run({ kind: 'key-lock', ...layer, locked: 0 });
  await run({ kind: 'key-reset', ...layer });
  assert.deepEqual(page.subarray(456, 520), unhex(bases.programming).subarray(456, 520));
  // Requests outside the stock targets are refused before any I/O.
  const writes = fake.log.writes.length;
  for (const request of [
    { kind: 'key-mouse', ...layer, mouse: 'back' }, { kind: 'key-remap', ...layer, desRow: 1, desCol: 1, rapidFire: 10 },
    { kind: 'key-dks-mouse', ...layer, button: 3, interval: 20 }, { kind: 'key-lock', ...layer, locked: 2 },
  ]) await assert.rejects(write(fake, request, page), RangeError, request.kind);
  assert.equal(fake.log.writes.length, writes);
});

test('simulated keyboard: a mouse-step macro with is_roll and is_combo, saved, verifies its steps on the sequence page', async () => {
  const fake = await device({}, { sequenceFresh: true, noSequenceInterleave: true });
  const page = programming(programmingTokens['02']);
  const steps = [{ row: 3, col: 1, down: true, interval: 20 }, { row: 0, col: 0, button: 2, down: true, interval: 20 },
    { row: 0, col: 0, button: 2, down: false, interval: 20 }, { row: 3, col: 1, down: false, interval: 20 }];
  const result = await write(fake, { kind: 'key-macro', layer: 0, row: 0, col: 8, isRoll: 1, isCombo: 1, rollDelay: 40, steps }, page);
  assert.equal(result.outcome, 'applied-steps-unverified', result.problems.join(' '));
  assert.deepEqual(fake.log.writes.slice(1).map(text => text.slice(32, 40)), ['00010301', '01020001', '01020000', '00010300']);
  const record = decodeJ2w68KeyRecord(result.after.images.p1, 0, 8);
  assert.deepEqual([record.prog.step, record.prog.isRoll, record.prog.isCombo, record.prog.rollDelay], [4, 1, 1, 40]);
  const saved = await runJ2w68SaveOnOpenHidDevice(fake.device, { kind: 'key', layer: 0, macroSteps: { 8: steps } },
    { p1: result.after.images.p1 }, { signal: signal(), ...fast });
  assert.equal(saved.outcome, 'saved', saved.problems.join(' '));
  assert.equal(saved.steps.check, 'verified');
});

test('simulated keyboard: a 300-step macro is accepted, the layer reaches 300; Combo enable, disable and clear save themselves', async () => {
  const fake = await device();
  const steps = Array.from({ length: 300 }, (_, i) => ({ col: 1 + ((i >> 1) % 9), row: 3, down: i % 2 === 0, interval: 5 }));
  const big = await write(fake, { kind: 'key-macro', layer: 0, ...K7, isRoll: 0, isCombo: 0, rollDelay: 30, steps }, programming(programmingTokens['02']));
  assert.equal(big.outcome, 'applied-steps-unverified', big.problems.join(' '));
  assert.equal(big.framesSent, 301);
  assert.equal(new DataView(big.after.images.p1.buffer).getUint32(4, true), 300);

  let combo = unhex(bases.combo);
  const step = async (request, outcome = 'applied') => {
    const result = await write(fake, request, combo);
    assert.equal(result.outcome, outcome, `${request.kind}: ${result.problems.join(' ')}`);
    if (result.after) combo = result.after.images.combo;
    return result;
  };
  await step({ kind: 'combo-trigger', slot: 3, keys: [{ row: 4, col: 1 }, { row: 4, col: 2 }] });
  await step({ kind: 'combo-command', slot: 3, keys: [{ row: 3, col: 5 }] });
  const off = await step({ kind: 'combo-active', slot: 3, actived: 0 });
  assert.equal(off.persistence, 'self-saved');
  assert.equal(fake.log.writes.at(-1), '080d01030004010402ffffffffffff0000000000');
  assert.equal(decodeJ2w68ComboPage(combo)[3].isActived, 0);
  // A trigger write keeps the slot disabled; a reset and clear-all are refused while it is.
  await step({ kind: 'combo-trigger', slot: 3, keys: [{ row: 4, col: 3 }, { row: 4, col: 2 }] });
  assert.equal(decodeJ2w68ComboPage(combo)[3].isActived, 0);
  await assert.rejects(write(fake, { kind: 'combo-reset', slot: 3 }, combo), /enable the slot first/);
  await assert.rejects(write(fake, { kind: 'combo-clear' }, combo), /every slot enabled/);
  await step({ kind: 'combo-active', slot: 3, actived: 0 }, 'unchanged');
  await step({ kind: 'combo-active', slot: 3, actived: 1 });
  assert.equal(fake.log.writes.at(-1), '080d0203010305ffffffffffffffff0000000000');
  const cleared = await step({ kind: 'combo-clear' });
  assert.equal(fake.log.writes.at(-1), pad('080d08'));
  assert.ok(decodeJ2w68ComboPage(cleared.after.images.combo).every(slot => slot.isActived === 1 &&
    [...slot.triggers, ...slot.commands].every(pair => pair.row === 0xff && pair.col === 0xff)));
});

test('simulated keyboard: MixEnter unify header and resets', async () => {
  const fake = await device();
  let me = unhex(auxLighting.mixEnter);
  const step = async request => {
    const result = await write(fake, request, me);
    assert.equal(result.outcome, 'applied', `${request.kind}: ${result.problems.join(' ')}`);
    assert.equal(result.receipt, 'present');
    me = result.after.images.me;
  };
  await step({ kind: 'me-unify', mode: 3, custom: 1, r: 1, g: 2, b: 3 });
  assert.deepEqual([...me.subarray(6, 11)], [3, 1, 1, 2, 3]);
  await assert.rejects(write(fake, { kind: 'me-unify-reset' }, me), /custom colour flag 0/);
  await step({ kind: 'me-unify', mode: 2, custom: 0, r: 9, g: 9, b: 9 });
  await step({ kind: 'me-unify-reset' });
  assert.deepEqual([...me.subarray(6, 11)], [1, 0, 0xff, 0, 0xff]);
  await step({ kind: 'me', row: 1, col: 3, patch: { locked: 1 } });
  await step({ kind: 'me-reset', row: 1, col: 3 });
  assert.deepEqual([me[140], me[141], me[144], me[145], me[146], me[147]], [0, 1, 0, 0xff, 0, 0xff]);
  await assert.rejects(write(fake, { kind: 'me-unify', mode: 5, custom: 0, r: 0, g: 0, b: 0 }, me), RangeError);
});

// ---------------------------------------------------------------------------
// Restore: the new writes recreate what the planner used to list as not restored.

test('restore uses the new writes: locked keys, mouse remaps, rapid fire, DKS mouse, Combo is_actived and the MixEnter header', async () => {
  const fake = createFakeSu68({ pages: pages() });
  const hid = Object.assign(new EventTarget(), { getDevices: async () => [fake.device], requestDevice: async () => { throw new Error('No chooser'); } });
  // Build the backup state on the keyboard with verified writes, then back it up.
  await fake.device.open();
  let p1 = programming(programmingTokens['02']);
  const apply = async (request, base) => {
    const result = await write(fake, request, base);
    assert.ok(['applied', 'applied-steps-unverified'].includes(result.outcome), `${request.kind}: ${result.problems.join(' ')}`);
    return result.after.images;
  };
  p1 = (await apply({ kind: 'key-mouse', layer: 0, row: 0, col: 7, mouse: 'move-left' }, p1)).p1;
  p1 = (await apply({ kind: 'key-remap', layer: 0, row: 0, col: 8, desRow: 3, desCol: 2, rapidFire: 49 }, p1)).p1;
  p1 = (await apply({ kind: 'key-dks-mouse', layer: 0, row: 0, col: 9, button: 2, interval: 20 }, p1)).p1;
  p1 = (await apply({ kind: 'key-media', layer: 0, row: 1, col: 5, index: 0xff, data: 2 }, p1)).p1;
  p1 = (await apply({ kind: 'key-lock', layer: 0, row: 1, col: 5, locked: 1 }, p1)).p1;
  p1 = (await apply({ kind: 'key-lock', layer: 0, row: 1, col: 6, locked: 1 }, p1)).p1;
  let combo = (await apply({ kind: 'combo-trigger', slot: 2, keys: [{ row: 4, col: 1 }, { row: 4, col: 2 }] }, unhex(bases.combo))).combo;
  combo = (await apply({ kind: 'combo-command', slot: 2, keys: [{ row: 3, col: 5 }] }, combo)).combo;
  combo = (await apply({ kind: 'combo-active', slot: 2, actived: 0 }, combo)).combo;
  await apply({ kind: 'me-unify', mode: 4, custom: 1, r: 0x10, g: 0x20, b: 0x30 }, unhex(auxLighting.mixEnter));
  await apply({ kind: 'mt-breath', row: 1, col: 3, r: 0, g: 0, b: 0xff }, unhex(auxLighting.mixTop)); // E: inactive, breathing blue
  await fake.device.close();
  const first = await readOwnedSu68Scene(hid, signal(), deviceBackupKeys, undefined, { firmware: true });
  const backup = readDeviceBackup(JSON.parse(JSON.stringify(buildDeviceBackup({
    images: first.images, bankTokens: first.bankTokens, firmware: '1.5.7', macroSteps: [{}, {}, {}], createdAt: new Date(),
  }))));
  // Return the keyboard to the reference pages (a restart without saving would do the same).
  for (const [selector, bytes] of Object.entries(pages())) fake.pages[selector].set(bytes);
  const scene = await readOwnedSu68Scene(hid, signal(), deviceBackupKeys, first, { firmware: true });
  const plan = planDeviceRestore(backup, scene, { families: ['p1', 'combo', 'me', 'mt'], saves: ['p1', 'me'] });
  assert.equal(plan.refused, null);
  assert.deepEqual(plan.notRestored.filter(entry => !/token/.test(entry.item)), []);
  const kinds = plan.steps.map(entry => entry.kind === 'save' ? `save:${entry.request.kind}` : entry.request.kind);
  for (const kind of ['key-mouse', 'key-remap', 'key-dks-mouse', 'key-media', 'key-lock', 'combo-active', 'me-unify']) {
    assert.ok(kinds.includes(kind), kind);
  }
  // The locked media key: media first, then the lock.
  const at = (kind, row, col) => plan.steps.findIndex(entry => entry.kind === 'write' && entry.request.kind === kind && entry.request.row === row && entry.request.col === col);
  assert.ok(at('key-media', 1, 5) < at('key-lock', 1, 5));
  const outcome = await runOwnedSu68Steps(hid, signal(), plan.steps, plan.shown, scene);
  assert.equal(outcome.failure, undefined);
  assert.equal(outcome.results.length, plan.steps.length);
  const final = await readOwnedSu68Scene(hid, signal(), deviceBackupKeys, first, { firmware: true });
  for (const key of ['p1', 'combo', 'me', 'mt']) {
    const mask = bytes => ['p1', 'me'].includes(key) ? bytes.subarray(4) : bytes;
    assert.deepEqual(mask(final.images[key]), mask(backup.images[key]), key);
  }
  // claude-studio-restore-factory-20261123t160056z: the factory backup back over the
  // feature state; MixTop E (inactive breathing) reaches its default record with one reset.
  const factory = readDeviceBackup(JSON.parse(JSON.stringify(buildDeviceBackup({
    images: scene.images, bankTokens: scene.bankTokens, firmware: '1.5.7', macroSteps: [{}, {}, {}], createdAt: new Date(),
  }))));
  const back = planDeviceRestore(factory, final, { families: ['p1', 'combo', 'me', 'mt'] });
  assert.deepEqual(back.notRestored.filter(entry => !/token/.test(entry.item)), []);
  assert.deepEqual(back.steps.filter(entry => entry.family === 'mt').map(entry => entry.request.kind), ['mt-reset']);
  const undo = await runOwnedSu68Steps(hid, signal(), back.steps, back.shown, final);
  assert.equal(undo.failure, undefined);
  assert.ok(undo.results.every(entry => ['applied', 'unchanged'].includes(entry.result.outcome)), JSON.stringify(undo.results.map(entry => entry.result.problems)));
  const clean = await readOwnedSu68Scene(hid, signal(), deviceBackupKeys, first, { firmware: true });
  for (const key of ['p1', 'combo', 'me', 'mt']) {
    const mask = bytes => ['p1', 'me'].includes(key) ? bytes.subarray(4) : bytes;
    assert.deepEqual(mask(clean.images[key]), mask(factory.images[key]), key);
  }
});

test('restore from a locked or rapid-fire keyboard record: unlock first, reset where a set over it was not measured', () => {
  const page = programming(programmingTokens['02']);
  const shown = {
    images: { dev: unhex(bases.devInit), p1: page, p2: programming(programmingTokens['04']), p3: programming(programmingTokens['13']) },
    bankTokens: {},
  };
  // Keyboard: key 7 locked rapid fire to (3,2); backup: key 7 a plain remap to (3,2).
  const kb = Uint8Array.from(page);
  let scene = { images: { ...shown.images, p1: kb }, bankTokens: {}, firmware: '1.5.7' };
  const set = request => { scene.images.p1 = predictJ2w68Write(request, scene).expected; };
  set({ kind: 'key-remap', layer: 0, ...K7, desRow: 3, desCol: 2, rapidFire: 20 });
  set({ kind: 'key-lock', layer: 0, ...K7, locked: 1 });
  const target = Uint8Array.from(page);
  scene = { images: { ...shown.images, p1: target }, bankTokens: {}, firmware: '1.5.7' };
  set({ kind: 'key-remap', layer: 0, ...K7, desRow: 3, desCol: 2 });
  const backupImages = Object.fromEntries(deviceBackupKeysFor(shown.images, scene.images.p1));
  const backup = { firmware: '1.5.7', images: backupImages, bankTokens: { m1: 0, m2: 0, m3: 0 }, macroSteps: [{}, {}, {}] };
  const current = { images: { ...backupImages, p1: (() => {
    const s2 = { images: { ...shown.images, p1: Uint8Array.from(page) }, bankTokens: {}, firmware: '1.5.7' };
    s2.images.p1 = predictJ2w68Write({ kind: 'key-remap', layer: 0, ...K7, desRow: 3, desCol: 2, rapidFire: 20 }, s2).expected;
    s2.images.p1 = predictJ2w68Write({ kind: 'key-lock', layer: 0, ...K7, locked: 1 }, s2).expected;
    return s2.images.p1;
  })() }, bankTokens: { m1: 0, m2: 0, m3: 0 } };
  const plan = planDeviceRestore(backup, current, { families: ['p1'] });
  assert.deepEqual(plan.notRestored.filter(entry => !/token/.test(entry.item)), []);
  assert.deepEqual(plan.steps.map(entry => entry.request.kind), ['key-lock', 'key-reset', 'key-remap']);
  assert.equal(plan.steps[0].request.locked, 0);
});

// Every backup image: the shown ones, with the others from the reference pages.
function deviceBackupKeysFor(images, p1) {
  const p = pages();
  const all = {
    dev: p[0x01], m1: p[0x19], m2: p[0x1a], m3: p[0x1b], p1, p2: images.p2, p3: images.p3, light: p[0x11], mb: p[0x06],
    mt: p[0x07], me: p[0x08], mc: new Uint8Array(106), combo: p[0x0d], g24: p[0x0f],
  };
  return deviceBackupKeys.map(key => [key, all[key]]);
}
