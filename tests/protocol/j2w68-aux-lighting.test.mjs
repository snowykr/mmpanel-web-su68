import test from 'node:test';
import assert from 'node:assert/strict';
import { bases } from '../fixtures/j2w68-hardware.mjs';
import { auxLighting, mixEnterRecord, mixTopRecord } from '../fixtures/j2w68-aux-lighting.mjs';
import { createFakeSu68 } from '../fixtures/fake-su68-hid.mjs';
import { frameJ2w68Output } from '../../protocol/decode_j2w68.ts';
import {
  classifyJ2w68Status, decodeJ2w68MixEnterHeader, decodeJ2w68MixEnterRecord, decodeJ2w68MixTopRecord, j2w68AuxRecordIndex,
  j2w68MeRecordOffset, j2w68MtRecordOffset,
} from '../../protocol/j2w68_protocol.ts';
import { encodeJ2w68MixEnter, encodeJ2w68MixTop, j2w68FrameLogical } from '../../protocol/j2w68_frames.ts';
import { diffJ2w68Images, expectJ2w68MixEnterAfter, expectJ2w68MixTopAfter, j2w68Crc32 } from '../../protocol/j2w68_expect.ts';
import {
  J2w68FirmwareError, J2w68StaleError, j2w68WriteTarget, runJ2w68SaveOnOpenHidDevice, runJ2w68WriteOnOpenHidDevice,
  runJ2w68WritesOnOpenHidDevice,
} from '../../protocol/j2w68_transaction.ts';

const unhex = text => Uint8Array.from(Buffer.from(text, 'hex'));
const hex = bytes => Buffer.from(bytes).toString('hex');
const pad = text => text.padEnd(40, '0');
const raw = text => frameJ2w68Output(unhex(text));
const E = { row: 1, col: 3 }; // column-major index 16 (claude-x-auxmap)
const A = { row: 2, col: 1 }; // index 7, the record claude-k-auxlight wrote with column 1, row 2

async function device(pages = {}, options = {}, init = {}) {
  const fake = createFakeSu68({
    pages: { 0x01: bases.devInit, 0x11: bases.lightCfg, 0x06: bases.mb, 0x07: auxLighting.mixTop, 0x08: auxLighting.mixEnter, ...pages },
    ...init,
  }, options);
  await fake.device.open();
  return fake;
}

const fast = { receiptTimeoutMs: 20, settleMs: 5, saveEndTimeoutMs: 40 };
const signal = () => AbortSignal.timeout(30_000);
const write = (fake, request, base, extra = {}) =>
  runJ2w68WriteOnOpenHidDevice(fake.device, request, base, { signal: signal(), ...fast, ...extra });
const mt = () => unhex(auxLighting.mixTop);
const me = () => unhex(auxLighting.mixEnter);
const changed = (before, after) => diffJ2w68Images(before, after).map(i => [i, after[i]]);

test('MixTop and MixEnter tables are column-major and decode the reference records', () => {
  assert.equal(j2w68AuxRecordIndex(E.row, E.col), 16);
  assert.equal(j2w68MtRecordOffset(E.row, E.col), 160);
  assert.equal(j2w68MeRecordOffset(E.row, E.col), 140);
  assert.equal(j2w68AuxRecordIndex(A.row, A.col), 7);
  assert.equal(j2w68MeRecordOffset(A.row, A.col), 68); // claude-k-auxlight: page 0x08[68..76)
  assert.equal(j2w68AuxRecordIndex(4, 14), 74);
  assert.throws(() => j2w68AuxRecordIndex(5, 0), RangeError);
  assert.deepEqual(decodeJ2w68MixTopRecord(mt(), A.row, A.col),
    { row: 2, col: 1, index: 7, offset: 70, active: 1, mode: 1, normally: { a: 0xff, r: 0, g: 0xff, b: 0x39 }, breath: { a: 0, r: 0xff, g: 0, b: 0xff } });
  assert.deepEqual(decodeJ2w68MixEnterRecord(me(), A.row, A.col),
    { row: 2, col: 1, index: 7, offset: 68, locked: 0, mode: 3, follow: 1, reserved: 0, custom: 0, r: 0xff, g: 0, b: 0xff });
  assert.equal(decodeJ2w68MixEnterHeader(me()).tokenValue, 0xef026fc1);
  assert.throws(() => decodeJ2w68MixTopRecord(new Uint8Array(749), 0, 0), RangeError);
});

test('the MixEnter receipt is classified by class, with any tail', () => {
  // claude-x-auxmap / -memap: byte 2 varied between frames.
  for (const text of ['00c5641401ff01ffff0118181818181818180100', '00c54c1401ff01ffff0118181818181818180100',
    '00c55f1401ff01ffff0118181818181818180100', '00c5641401ff01ffff01181818181818ff180100']) {
    const status = classifyJ2w68Status(unhex(text));
    assert.equal(status?.kind, 'me-receipt', text);
    assert.deepEqual(status.tail, [...unhex(text).subarray(2)]);
  }
  assert.equal(classifyJ2w68Status(unhex('01c5641401ff01ffff0118181818181818180100')), null);
  assert.equal(classifyJ2w68Status(unhex('00c5641401ff01ffff01181818181818181801')), null, '19 bytes');
  // The MixEnter save is still answered by SAVE_END, not by this class.
  assert.equal(classifyJ2w68Status(unhex('00fe000000c800c900000000000000000000ff00'))?.kind, 'save-end');
});

test('MixTop and MixEnter frames match the measured frames', () => {
  assert.equal(hex(j2w68FrameLogical(encodeJ2w68MixTop({ ...E, actived: 1, mode: 1, a: 0x11, r: 0x22, g: 0x33, b: 0x44 }))),
    pad('0808010301010111223344'));
  assert.equal(hex(j2w68FrameLogical(encodeJ2w68MixTop({ ...E, actived: 0xff, mode: 1, a: 0x99, r: 0xaa, g: 0xbb, b: 0xcc }))),
    pad('0808010301ff0199aabbcc'));
  assert.equal(hex(j2w68FrameLogical(encodeJ2w68MixEnter({ ...E, locked: 0, mode: 1, custom: 1, r: 0x10, g: 0x20, b: 0x30 }))),
    pad('0809010000030100010001102030'));
  assert.equal(hex(j2w68FrameLogical(encodeJ2w68MixEnter({ ...E, locked: 1, mode: 3, follow: 2, custom: 1, r: 0xab, g: 0xcd, b: 0xef }))),
    pad('0809010000030101030201abcdef'));
  assert.throws(() => encodeJ2w68MixTop({ ...E, actived: 2, mode: 1, a: 0, r: 0, g: 0, b: 0 }), RangeError);
  assert.throws(() => encodeJ2w68MixTop({ row: 5, col: 0, actived: 1, mode: 1, a: 0, r: 0, g: 0, b: 0 }), RangeError);
  assert.throws(() => encodeJ2w68MixEnter({ ...E, locked: 2, mode: 1, custom: 0, r: 0, g: 0, b: 0 }), RangeError);
  assert.throws(() => encodeJ2w68MixEnter({ ...E, locked: 0, mode: 1, custom: 2, r: 0, g: 0, b: 0 }), RangeError);
  assert.throws(() => encodeJ2w68MixEnter({ ...E, locked: 0, mode: 1, custom: 0, r: 256, g: 0, b: 0 }), RangeError);
});

test('MixTop expectation replays claude-x-auxmap-20261123t073307z byte for byte', () => {
  let page = unhex(mixTopRecord.repeat(75));
  const steps = [
    ['0808010301010111223344', [[160, 1], [162, 0x11], [163, 0x22], [164, 0x33], [165, 0x44]]],
    ['0808010301010255667788', [[161, 2], [167, 0x66], [168, 0x77], [169, 0x88]]],
    ['0808010301000111223344', [[160, 0], [161, 1]]],
    ['0808010301ff0199aabbcc', [[162, 0xff], [163, 0xff], [164, 0], [165, 0xff], [167, 0xff], [168, 0], [169, 0xff]]],
    ['0808010301010001020304', [[160, 1], [161, 0]]],
  ];
  for (const [frame, diff] of steps) {
    const after = expectJ2w68MixTopAfter(page, raw(frame));
    assert.deepEqual(changed(page, after), diff, frame);
    page = after;
  }
  // claude-phys4: E static red, then breathing blue on the now active record.
  page = unhex(mixTopRecord.repeat(75));
  page = expectJ2w68MixTopAfter(page, raw('08080103010101ffff000000'));
  assert.deepEqual([...page.subarray(160, 170)], [1, 1, 0xff, 0xff, 0, 0, 0, 0xff, 0, 0xff]);
  page = expectJ2w68MixTopAfter(page, raw('08080103010102ff0000ff00'));
  assert.deepEqual([...page.subarray(160, 170)], [1, 2, 0xff, 0xff, 0, 0, 0, 0, 0, 0xff]);
});

test('MixTop expectation refuses every unmeasured frame and record', () => {
  const page = unhex(mixTopRecord.repeat(75)); // E: off, mode 1, ff ff 00 ff
  for (const [frame, why] of [
    ['0808010301000111223344', 'actived 0 with a colour other than the stored one'],
    ['0808010301ff0399aabbcc', 'reset with mode 3 in the frame (measured with 1 and 2)'],
    ['0808010301000311223344', 'mode 3 with actived 0'],
    ['0808010301010411223344', 'mode 4 that would change the on/off state'],
    ['0808010301000011223344', 'actived 0 with mode 0'],
    ['0808010301020111223344', 'actived 2'],
    ['0808070301010111223344', 'all-data start'],
    ['080801030101011122334401', 'a nonzero tail'],
  ]) assert.throws(() => expectJ2w68MixTopAfter(page, raw(frame)), RangeError, why);
  // Breathing with actived 0 on an active record (turning it off) was not measured.
  const on = Uint8Array.from(page);
  on[160] = 1;
  assert.throws(() => expectJ2w68MixTopAfter(on, raw('0808010301000255667788')), /Turning a MixTop record off/);
  const odd = Uint8Array.from(page);
  odd[160] = 2;
  assert.throws(() => expectJ2w68MixTopAfter(odd, raw('0808010301010111223344')), /unmeasured active or mode/);
  odd[160] = 0; odd[161] = 5;
  assert.throws(() => expectJ2w68MixTopAfter(odd, raw('0808010301010111223344')), /unmeasured active or mode/);
  // Off with the stored colour is the measured form.
  const after = expectJ2w68MixTopAfter(page, raw('08080103010001ffff00ff'));
  assert.deepEqual(changed(page, after), []);
});

test('MixTop expectation follows claude-x-gaps2: breathing on an off record, modes 3 and 4', () => {
  const page = unhex(mixTopRecord.repeat(75)); // E: off, mode 1, normally ff ff 00 ff, breath 00 ff 00 ff
  const breath = expectJ2w68MixTopAfter(page, raw('0808010301000200556677'));
  assert.deepEqual([...breath.subarray(160, 170)], [0, 2, 0xff, 0xff, 0, 0xff, 0, 0x55, 0x66, 0x77], 'stays off; mode 2 and breath R,G,B');
  const gradient = expectJ2w68MixTopAfter(page, raw('08080103010103ffff00ff'));
  assert.deepEqual([...gradient.subarray(160, 162)], [1, 3], 'actived 1, mode 3: active and mode only');
  assert.deepEqual(changed(page, gradient), [[160, 1], [161, 3]]);
  const four = expectJ2w68MixTopAfter(page, raw('08080103010004ffff00ff'));
  assert.deepEqual(changed(page, four), [[161, 4]], 'mode 4 stores the mode only');
  // A record in mode 3 is accepted as a preimage; the readback decides.
  assert.deepEqual([...expectJ2w68MixTopAfter(gradient, raw('0808010301010111223344')).subarray(160, 166)], [1, 1, 0x11, 0x22, 0x33, 0x44]);
});

test('MixEnter expectation replays claude-x-memap-20261123t073414z and the lock rule of claude-x-auxmap', () => {
  let page = unhex('c16f02ef00000100ff00ff00' + mixEnterRecord.repeat(75)); // E: 00 01 01 00 00 ff 00 ff
  const steps = [
    ['0809010000030100020001112233', [[141, 2], [144, 1], [145, 0x11], [146, 0x22], [147, 0x33]]],
    ['0809010000030100020101445566', [[145, 0x44], [146, 0x55], [147, 0x66]]],
    ['0809010000030100050000778899', [[141, 5], [144, 0], [145, 0x77], [146, 0x88], [147, 0x99]]],
    ['0809010000030100010001123456', [[141, 1], [144, 1], [145, 0x12], [146, 0x34], [147, 0x56]]],
    ['0809010000030100010201123456', []],
    ['0809010000030101010201123456', [[140, 1]]],
    ['0809010000030101030201abcdef', [[141, 3], [145, 0xab], [146, 0xcd], [147, 0xef]]],
    ['0809010000030100030201abcdef', [[140, 0]]],
    ['0809010000030100030201abcdef', []],
    ['0809010000030100010201fedcba', [[141, 1], [145, 0xfe], [146, 0xdc], [147, 0xba]]],
    // claude-x-auxmap: a lock change with a different effect stores only the lock.
    ['0809010000030101010100405060', [[140, 1]]],
    ['0809010000030100010001708090', [[140, 0]]],
  ];
  for (const [frame, diff] of steps) {
    const after = expectJ2w68MixEnterAfter(page, raw(frame));
    assert.deepEqual(changed(page, after), diff, frame);
    page = after;
  }
  for (const [frame, why] of [
    ['0809010000030100000001102030', 'mode 0'],
    ['0809010000030100060001102030', 'mode 6'],
    ['0809010000030100010002102030', 'custom 2'],
    ['0809010000030102010001102030', 'locked 2'],
    ['0809020000030100010001102030', 'another sub-command'],
    ['0809010001030100010001102030', 'nonzero byte 4'],
    ['080901000003010001000110203001', 'a nonzero tail'],
  ]) assert.throws(() => expectJ2w68MixEnterAfter(page, raw(frame)), RangeError, why);
});

test('MixTop writes: one frame, no reply, verified against the complete page 0x07 with 0x11 unchanged', async () => {
  const fake = await device();
  const result = await write(fake, { kind: 'mt-static', ...E, a: 0xff, r: 0xff, g: 0, b: 0 }, mt());
  assert.equal(result.outcome, 'applied');
  assert.equal(result.persistence, 'ram');
  assert.equal(result.receipt, 'not-expected');
  assert.deepEqual(fake.log.writes, [pad('08080103010101ffff0000')]);
  assert.deepEqual(Object.keys(result.after.images).sort(), ['light', 'mt']);
  assert.deepEqual(changed(mt(), result.after.images.mt), [[160, 1], [165, 0]]);

  // Breathing on the now active record: the breath A byte is sent from the record and not written.
  const breath = await write(fake, { kind: 'mt-breath', ...E, r: 0, g: 0, b: 0xff }, result.after.images.mt);
  assert.equal(breath.outcome, 'applied');
  assert.equal(fake.log.writes[1], pad('08080103010102000000ff'));
  assert.deepEqual([...breath.after.images.mt.subarray(160, 170)], [1, 2, 0xff, 0xff, 0, 0, 0, 0, 0, 0xff]);

  // Off: actived 0, mode 1 and the stored static colour; the breathing colour is kept.
  const off = await write(fake, { kind: 'mt-off', ...E }, breath.after.images.mt);
  assert.equal(off.outcome, 'applied');
  assert.equal(fake.log.writes[2], pad('08080103010001ffff0000'));
  assert.deepEqual([...off.after.images.mt.subarray(160, 170)], [0, 1, 0xff, 0xff, 0, 0, 0, 0, 0, 0xff]);
  const again = await write(fake, { kind: 'mt-off', ...E }, off.after.images.mt);
  assert.equal(again.outcome, 'unchanged');
  assert.equal(fake.log.writes.length, 3);

  // Reset: actived ff with mode 1 returns the whole record to the default (claude-x-mtreset).
  const reset = await write(fake, { kind: 'mt-reset', ...E }, off.after.images.mt);
  assert.equal(reset.outcome, 'applied');
  assert.equal(fake.log.writes[3], pad('0808010301ff01ffff0000'));
  assert.deepEqual([...reset.after.images.mt.subarray(160, 170)], [...unhex(mixTopRecord)]);
});

test('MixTop write on A changes column-major record 7 only; Fn is a stock key, unlabelled positions are refused', async () => {
  const fake = await device();
  const result = await write(fake, { kind: 'mt-static', ...A, a: 1, r: 2, g: 3, b: 4 }, mt());
  assert.equal(result.outcome, 'applied');
  assert.equal(fake.log.writes[0], pad('0808010102010101020304'));
  assert.deepEqual(changed(mt(), result.after.images.mt), [[72, 1], [73, 2], [74, 3], [75, 4]]);
  const fn = await write(fake, { kind: 'mt-static', row: 4, col: 10, a: 1, r: 2, g: 3, b: 4 }, result.after.images.mt);
  assert.equal(fn.outcome, 'applied');
  assert.deepEqual(changed(result.after.images.mt, fn.after.images.mt).map(([i]) => i), [(10 * 5 + 4) * 10, (10 * 5 + 4) * 10 + 2,
    (10 * 5 + 4) * 10 + 3, (10 * 5 + 4) * 10 + 4, (10 * 5 + 4) * 10 + 5]);
  const writes = fake.log.writes.length;
  assert.throws(() => j2w68WriteTarget({ kind: 'mt-off', row: 2, col: 12 }), /stock-labelled/);
  await assert.rejects(write(fake, { kind: 'me', row: 4, col: 3, patch: { mode: 4 } }, me()), /stock-labelled/);
  assert.throws(() => j2w68WriteTarget({ kind: 'mt-static', ...E, a: 256, r: 0, g: 0, b: 0 }), RangeError);
  assert.throws(() => j2w68WriteTarget({ kind: 'me', ...E, patch: { mode: 6 } }), RangeError);
  assert.throws(() => j2w68WriteTarget({ kind: 'me', ...E, patch: { follow: 1 } }), /Unknown MixEnter field/);
  assert.equal(fake.log.writes.length, writes);
});

test('MixTop mode-only controls: mode 0 and gradient (3) are sent with on, mode 4 with the stored on/off state; only those bytes change', async () => {
  // claude-x-mtreset: actived 1 + mode 0 stores active 1 and mode 0 only;
  // claude-x-gaps2: actived 1 + mode 3 stores active and mode, mode 4 the mode only.
  const fake = await device();
  const zero = await write(fake, { kind: 'mt-mode', ...E, mode: 0 }, mt());
  assert.equal(zero.outcome, 'applied');
  assert.equal(zero.receipt, 'not-expected');
  assert.equal(fake.log.writes[0], pad('08080103010100ffff00ff'), 'actived 1, mode 0, the stored static colour');
  assert.deepEqual(changed(mt(), zero.after.images.mt), [[160, 1], [161, 0]]);
  assert.deepEqual(Object.keys(zero.after.images).sort(), ['light', 'mt']);

  const gradient = await write(fake, { kind: 'mt-mode', ...E, mode: 3 }, zero.after.images.mt);
  assert.equal(gradient.outcome, 'applied');
  assert.equal(fake.log.writes[1], pad('08080103010103ffff00ff'));
  assert.deepEqual(changed(zero.after.images.mt, gradient.after.images.mt), [[161, 3]]);

  // Mode 4 keeps the on/off state: on a record that is off it is sent with 0 and stays off.
  const off = await device();
  const four = await write(off, { kind: 'mt-mode', ...E, mode: 4 }, mt());
  assert.equal(four.outcome, 'applied');
  assert.equal(off.log.writes[0], pad('08080103010004ffff00ff'));
  assert.deepEqual(changed(mt(), four.after.images.mt), [[161, 4]]);
  // From gradient on an active record: sent with 1, only the mode byte changes.
  const fourOn = await write(fake, { kind: 'mt-mode', ...E, mode: 4 }, gradient.after.images.mt);
  assert.equal(fourOn.outcome, 'applied');
  assert.equal(fake.log.writes[2], pad('08080103010104ffff00ff'));
  assert.deepEqual(changed(gradient.after.images.mt, fourOn.after.images.mt), [[161, 4]]);
  // The same mode again sends nothing.
  const again = await write(fake, { kind: 'mt-mode', ...E, mode: 4 }, fourOn.after.images.mt);
  assert.equal(again.outcome, 'unchanged');
  assert.equal(fake.log.writes.length, 3);
  // Static colour returns the key to mode 1.
  const back = await write(fake, { kind: 'mt-static', ...E, a: 0xff, r: 0xff, g: 0, b: 0xff }, fourOn.after.images.mt);
  assert.equal(back.outcome, 'applied');
  assert.deepEqual([...back.after.images.mt.subarray(160, 162)], [1, 1]);
  // Mode 0 with actived 0 was not measured: a mode-0 frame is always sent with on.
  assert.throws(() => expectJ2w68MixTopAfter(mt(), raw('0808010301000011223344')), RangeError);
  assert.throws(() => j2w68WriteTarget({ kind: 'mt-mode', ...E, mode: 2 }), /modes 0, 3 and 4/);
});

test('MixTop refusals send nothing: an unmeasured record or mode, a stale base, other firmware', async () => {
  const fake = await device();
  await assert.rejects(write(fake, { kind: 'mt-mode', ...E, mode: 5 }, mt()), /modes 0, 3 and 4/);
  const odd = mt();
  odd[161] = 5; // no measured mode
  const oddFake = await device({ 0x07: odd });
  await assert.rejects(write(oddFake, { kind: 'mt-static', ...E, a: 1, r: 2, g: 3, b: 4 }, odd), /unmeasured active or mode/);
  const shown = mt();
  shown[165] = 0;
  await assert.rejects(write(fake, { kind: 'mt-static', ...E, a: 1, r: 2, g: 3, b: 4 }, shown), J2w68StaleError);
  const old = await device({}, {}, { firmware: [1, 5, 6] });
  await assert.rejects(write(old, { kind: 'mt-static', ...E, a: 1, r: 2, g: 3, b: 4 }, mt()), J2w68FirmwareError);
  await assert.rejects(write(old, { kind: 'me', ...E, patch: { mode: 4 } }, me()), J2w68FirmwareError);
  for (const f of [fake, oddFake, old]) assert.deepEqual(f.log.writes, []);
});

test('MixTop unconfirmed paths: any status, a Fn release, a collateral change; one frame, no retry', async () => {
  const stray = await device({}, { onWrite: (logical, f) => logical[1] === 0x08 ? [f.saveEnd()] : undefined });
  const a = await write(stray, { kind: 'mt-static', ...E, a: 1, r: 2, g: 3, b: 4 }, mt());
  assert.equal(a.outcome, 'unconfirmed');
  assert.match(a.problems.join(' '), /Unexpected status frame class: save-end/);
  assert.equal(stray.log.writes.length, 1);

  const fn = await device({}, { onWrite: (logical, f) => { if (logical[1] === 0x08) f.fnRelease(); return undefined; } });
  const b = await write(fn, { kind: 'mt-static', ...E, a: 1, r: 2, g: 3, b: 4 }, mt());
  assert.equal(b.outcome, 'unconfirmed');
  assert.equal(fn.log.writes.length, 1);
  // The record itself did land; only the stray SAVE_END makes it unconfirmed.
  assert.deepEqual([...b.after.images.mt.subarray(160, 166)], [1, 1, 1, 2, 3, 4]);

  const collateral = await device({}, { onWrite: (logical, f) => { if (logical[1] === 0x08) f.pages[0x07][0] ^= 1; return undefined; } });
  const c = await write(collateral, { kind: 'mt-static', ...E, a: 1, r: 2, g: 3, b: 4 }, mt());
  assert.equal(c.outcome, 'unconfirmed');
  assert.match(c.problems.join(' '), /mt image differs from the exact expected image/);

  const light = await device({}, { onWrite: (logical, f) => { if (logical[1] === 0x08) f.pages[0x11][6] ^= 1; return undefined; } });
  const d = await write(light, { kind: 'mt-off', ...A }, mt());
  assert.equal(d.outcome, 'unconfirmed');
  assert.match(d.problems.join(' '), /light image changed/);
  assert.equal(light.log.writes.length, 1);
});

test('MixEnter writes: effect and lock are separate; the 00 c5 receipt is optional and at most one', async () => {
  const fake = await device();
  const effect = await write(fake, { kind: 'me', ...E, patch: { mode: 4, custom: 1, r: 0xff, g: 0, b: 0 } }, me());
  assert.equal(effect.outcome, 'applied');
  assert.equal(effect.persistence, 'ram');
  assert.deepEqual(fake.log.writes, [pad('0809010000030100040001ff0000')]);
  assert.deepEqual(effect.statuses.map(s => s.kind), ['me-receipt']);
  assert.equal(effect.receipt, 'present');
  assert.deepEqual(changed(me(), effect.after.images.me), [[141, 4], [144, 1], [147, 0]]);
  assert.deepEqual(Object.keys(effect.after.images).sort(), ['light', 'me']);

  // Mode 5 is not answered on hardware: still applied, receipt missing.
  const custom = await write(fake, { kind: 'me', ...E, patch: { mode: 5 } }, effect.after.images.me);
  assert.equal(custom.outcome, 'applied');
  assert.equal(custom.receipt, 'missing');
  assert.equal(fake.log.writes[1], pad('0809010000030100050001ff0000'));

  // A lock change carries the stored effect and changes only the flag.
  const lock = await write(fake, { kind: 'me', ...E, patch: { locked: 1 } }, custom.after.images.me);
  assert.equal(lock.outcome, 'applied');
  assert.equal(fake.log.writes[2], pad('0809010000030101050001ff0000'));
  assert.deepEqual(changed(custom.after.images.me, lock.after.images.me), [[140, 1]]);
  // An effect change on a locked record keeps locked 1 in the frame.
  const locked = await write(fake, { kind: 'me', ...E, patch: { mode: 1 } }, lock.after.images.me);
  assert.equal(fake.log.writes[3], pad('0809010000030101010001ff0000'));
  assert.deepEqual(changed(lock.after.images.me, locked.after.images.me), [[141, 1]]);

  const writes = fake.log.writes.length;
  await assert.rejects(write(fake, { kind: 'me', ...E, patch: { locked: 0, mode: 4 } }, locked.after.images.me), /lock and the effect separately/);
  const same = await write(fake, { kind: 'me', ...E, patch: { locked: 1, mode: 1 } }, locked.after.images.me);
  assert.equal(same.outcome, 'unchanged');
  assert.equal(fake.log.writes.length, writes);

  const twice = await device({}, { onWrite: (logical, f) => logical[1] === 0x09 ? [f.meReceipt(), f.meReceipt()] : undefined });
  const two = await write(twice, { kind: 'me', ...E, patch: { mode: 4 } }, me());
  assert.equal(two.outcome, 'unconfirmed');
  assert.match(two.problems.join(' '), /2 me-receipt status frames/);
  const keyed = await device({}, { onWrite: (logical, f) => logical[1] === 0x09 ? [f.keyReceipt()] : undefined });
  const k = await write(keyed, { kind: 'me', ...E, patch: { mode: 4 } }, me());
  assert.equal(k.outcome, 'unconfirmed');
  assert.match(k.problems.join(' '), /Unexpected status frame class: key-receipt/);
  for (const f of [twice, keyed]) assert.equal(f.log.writes.length, 1);

  // After a Fn release (sticky flags on every later status) a MixEnter write is
  // still confirmed; a Fn release during it makes it unconfirmed.
  const sticky = await device({}, { stickyFlags: true });
  assert.equal((await write(sticky, { kind: 'me', ...E, patch: { mode: 4 } }, me())).outcome, 'applied');
  const fn = await device({}, { onWrite: (logical, f) => { if (logical[1] === 0x09) f.fnRelease(); return undefined; } });
  const during = await write(fn, { kind: 'me', ...E, patch: { mode: 4 } }, me());
  assert.equal(during.outcome, 'unconfirmed');
  assert.match(during.problems.join(' '), /Unexpected status frame class: save-end/);
});

test('MixEnter refuses an unmeasured record before any frame', async () => {
  const page = me();
  page[140 + 1] = 0; // mode 0
  const fake = await device({ 0x08: page });
  await assert.rejects(write(fake, { kind: 'me', ...E, patch: { mode: 4 } }, page), /unmeasured locked, mode or custom/);
  assert.deepEqual(fake.log.writes, []);
});

test('saves: MixTop goes with 08 f2, MixEnter with 08 c5 and a token over the edited page', async () => {
  const fake = await device({ 0x09: new Uint8Array(106) });
  // onWriteSend runs once, after the pre-read and checks, just before the write's frame is sent; a write
  // refused before any frame never calls it.
  const writeSendAt = [];
  const writesAtStart = fake.log.writes.length;
  const top = await write(fake, { kind: 'mt-static', ...E, a: 1, r: 2, g: 3, b: 4 }, mt(), { onWriteSend: () => writeSendAt.push(fake.log.writes.length) });
  assert.deepEqual(writeSendAt, [writesAtStart], 'called once, before the frame');
  let refusedWriteSend = false;
  await assert.rejects(write(fake, { kind: 'mt-static', ...E, a: 1, r: 2, g: 3, b: 4 }, mt(), { onWriteSend: () => { refusedWriteSend = true; } }), /no longer matches/);
  assert.equal(refusedWriteSend, false, 'a write refused at its pre-read never calls onWriteSend');
  const enter = await write(fake, { kind: 'me', ...E, patch: { mode: 4 } }, me());
  const base = { dev: unhex(bases.devInit), light: unhex(bases.lightCfg), mb: unhex(bases.mb), mc: new Uint8Array(106), mt: top.after.images.mt };
  // onSaveSend runs once, after the pre-read and checks, just before the save frame is sent.
  const sendAt = [];
  const writesBefore = fake.log.writes.length;
  const driver = await runJ2w68SaveOnOpenHidDevice(fake.device, { kind: 'driver' }, base, { signal: signal(), ...fast, onSaveSend: () => sendAt.push(fake.log.writes.length) });
  assert.equal(driver.outcome, 'saved');
  assert.deepEqual(sendAt, [writesBefore], 'called once, before the save frame');
  assert.equal(fake.log.writes.length, writesBefore + 1);
  assert.deepEqual(driver.after.images.mt, top.after.images.mt);
  // The 08 f2 save refuses a stale MixTop image.
  let refusedSend = false;
  await assert.rejects(runJ2w68SaveOnOpenHidDevice(fake.device, { kind: 'driver' }, { ...base, mt: mt() }, { signal: signal(), ...fast, onSaveSend: () => { refusedSend = true; } }),
    /mt image no longer matches/);
  assert.equal(refusedSend, false, 'a save refused at its pre-read sends nothing and never calls onSaveSend');
  const saved = await runJ2w68SaveOnOpenHidDevice(fake.device, { kind: 'mix-enter' }, { me: enter.after.images.me }, { signal: signal(), ...fast });
  assert.equal(saved.outcome, 'saved');
  const token = j2w68Crc32(enter.after.images.me.subarray(4));
  assert.equal(new DataView(saved.after.images.me.buffer).getUint32(0, true), token);
  assert.deepEqual(saved.after.images.me.subarray(4), enter.after.images.me.subarray(4));
  // A MixEnter receipt during a save is a status of another class.
  const odd = await device({}, { onWrite: (logical, f) => logical[1] === 0xc5 ? [f.saveEnd(), f.meReceipt()] : undefined });
  const bad = await runJ2w68SaveOnOpenHidDevice(odd.device, { kind: 'mix-enter' }, { me: me() }, { signal: signal(), ...fast });
  assert.equal(bad.outcome, 'unconfirmed');
  assert.match(bad.problems.join(' '), /Unexpected status frame class: me-receipt/);
});

test('a per-key batch runs one transaction per key and stops at the first refusal or unconfirmed key', async () => {
  const keys = [E, A, { row: 0, col: 0 }];
  const steps = keys.map((key, i) => ({
    request: { kind: 'mt-static', ...key, a: 0xff, r: 0x10, g: 0x20, b: 0x30 },
    base: i === 0 ? mt() : scene => scene.images.mt,
  }));
  const fake = await device();
  const results = await runJ2w68WritesOnOpenHidDevice(fake.device, steps, { signal: signal(), ...fast });
  assert.deepEqual(results.map(r => r.outcome), ['applied', 'applied', 'applied']);
  assert.equal(fake.log.writes.length, 3);
  // One DEV_INFO read: later steps use the previous readback as their fresh preimage.
  assert.equal(fake.log.versionReads, 1);
  const page = results[2].after.images.mt;
  for (const { row, col } of keys) assert.deepEqual([...page.subarray((col * 5 + row) * 10, (col * 5 + row) * 10 + 6)], [1, 1, 0xff, 0x10, 0x20, 0x30]);

  // A refusal before the first frame: no MixTop write on an unmeasured mode.
  const refused = keys.map((key, i) => ({ request: { kind: 'mt-mode', ...key, mode: 7 }, base: i === 0 ? mt() : scene => scene.images.mt }));
  const onE = await device();
  const partial = [];
  await assert.rejects(runJ2w68WritesOnOpenHidDevice(onE.device, refused, { signal: signal(), ...fast }, partial), /modes 0, 3 and 4/);
  assert.deepEqual(partial, []);
  assert.deepEqual(onE.log.writes, []);

  // An unconfirmed second key stops the batch; the third is not attempted.
  let n = 0;
  const flaky = await device({}, { onWrite: (logical, f) => logical[1] === 0x08 && ++n === 2 ? [f.saveEnd()] : undefined });
  const stopped = await runJ2w68WritesOnOpenHidDevice(flaky.device, steps, { signal: signal(), ...fast });
  assert.deepEqual(stopped.map(r => r.outcome), ['applied', 'unconfirmed']);
  assert.equal(flaky.log.writes.length, 2);
});
