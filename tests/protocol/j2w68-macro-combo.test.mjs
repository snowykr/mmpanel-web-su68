import test from 'node:test';
import assert from 'node:assert/strict';
import { bases, programmingTokens } from '../fixtures/j2w68-hardware.mjs';
import { createFakeSu68 } from '../fixtures/fake-su68-hid.mjs';
import { classifyJ2w68Status, decodeJ2w68KeyRecord, decodeJ2w68ComboPage } from '../../protocol/j2w68_protocol.ts';
import { expectJ2w68MacroSequenceBlock } from '../../protocol/j2w68_expect.ts';
import {
  J2w68StaleError, runJ2w68SaveOnOpenHidDevice, runJ2w68WriteOnOpenHidDevice, validateJ2w68MacroSteps,
} from '../../protocol/j2w68_transaction.ts';

const unhex = text => Uint8Array.from(Buffer.from(text, 'hex'));
const hex = bytes => Buffer.from(bytes).toString('hex');
const pad = text => text.padEnd(40, '0');
const withPatch = (base, patch) => {
  const bytes = typeof base === 'string' ? unhex(base) : Uint8Array.from(base);
  for (const [offset, value] of patch) bytes[offset] = value;
  return bytes;
};
const programming = token => withPatch(bases.programming, [...unhex(token)].map((value, i) => [i, value]));
const devWith = (index, value) => withPatch(bases.devInit, [[index, value]]);

async function device({ dev = bases.devInit, ...pages } = {}, options = {}, init = {}) {
  const fake = createFakeSu68({
    pages: {
      0x01: dev, 0x19: bases.magBank, 0x1a: bases.magBank, 0x1b: bases.magBank,
      0x02: programming(programmingTokens['02']), 0x04: programming(programmingTokens['04']),
      0x13: programming(programmingTokens['13']), 0x06: bases.mb, 0x11: bases.lightCfg, 0x0d: bases.combo, 0x0f: bases.g24,
      ...pages,
    },
    bankTokens: [0xdac516f4, 0x2f8071f0, 0x33333333], ...init,
  }, options);
  await fake.device.open();
  return fake;
}

const fast = { receiptTimeoutMs: 20, settleMs: 5, saveEndTimeoutMs: 40, interFrameMs: 5 };
const signal = () => AbortSignal.timeout(30_000);
const write = (fake, request, base, extra = {}) =>
  runJ2w68WriteOnOpenHidDevice(fake.device, request, base, { signal: signal(), ...fast, ...extra });
const save = (fake, request, base, extra = {}) =>
  runJ2w68SaveOnOpenHidDevice(fake.device, request, base, { signal: signal(), ...fast, ...extra });

// One-based rows, zero-based columns: X (4,2), Y (2,6) as in claude-phys-macro.
const X = { row: 4, col: 2 };
const Y = { row: 2, col: 6 };
const tap4 = [
  { ...X, down: true, interval: 50 }, { ...X, down: false, interval: 150 },
  { ...Y, down: true, interval: 300 }, { ...Y, down: false, interval: 100 },
];
const T = { layer: 0, row: 1, col: 5 }; // key T, record 20
const macro = (steps = tap4, extra = {}) => ({ kind: 'key-macro', ...T, isRoll: 0, isCombo: 0, rollDelay: 30, steps, ...extra });
const recordOffset = (row, col) => 8 + 64 * (row * 15 + col);
const words = (page, row, col) => {
  const view = new DataView(page.buffer, page.byteOffset);
  return Array.from({ length: 6 }, (_, i) => view.getUint32(recordOffset(row, col) + 28 + 4 * i, true));
};
const noIo = fake => { assert.deepEqual(fake.log.writes, []); };

test('macro set: header and one pack per step, only the last answered; the page is verified, the steps are not', async () => {
  const fake = await device();
  const page = programming(programmingTokens['02']);
  const result = await write(fake, macro(), page);
  assert.equal(result.outcome, 'applied-steps-unverified');
  assert.equal(result.persistence, 'ram');
  assert.equal(result.framesSent, 5);
  assert.deepEqual(fake.log.writes, result.frames.map(hex));
  // 08 03 01 <mem 0> <all_step 4> <row 1> <col 5> 01 <step 4> <is_roll 0> <is_combo 0> <roll_delay 30>
  assert.equal(hex(result.frames[0]), pad('080301000400010501040000001e00'));
  // 08 04 01 <packs 4> <index 0> 01 <col 5> <row 1> <step 4> <interval 50 LE32> <type 0> <step col 2> <step row 4> <down>
  assert.equal(hex(result.frames[1]), '0804010400000001050104003200000000020401');
  assert.equal(hex(result.frames[4]), '0804010400030001050104006400000000060200');
  assert.deepEqual(result.statuses.map(s => s.kind), ['key-receipt']);
  assert.equal(result.receipt, 'present');
  const after = result.after.images.p1;
  const record = decodeJ2w68KeyRecord(after, 1, 5);
  assert.deepEqual([record.mode, record.prog.step, record.prog.isRoll, record.prog.isCombo, record.prog.rollDelay], [1, 4, 0, 0, 30]);
  assert.equal(new DataView(after.buffer).getUint32(4, true), 4);
  assert.ok(words(after, 1, 5).every(word => word >= 0x20000000 && word <= 0x2000ffff));
  // All three layers are read and compared: the step total is bounded across them.
  assert.deepEqual(Object.keys(result.after.images).sort(), ['dev', 'p1', 'p2', 'p3']);
});

test('macro edit overwrites an existing macro with the new page total; a default record with stale words is accepted', async () => {
  const fake = await device();
  const first = await write(fake, macro(), programming(programmingTokens['02']));
  const two = [{ ...Y, down: true, interval: 0 }, { ...Y, down: false, interval: 20 }];
  const edit = await write(fake, macro(two, { isCombo: 1 }), first.after.images.p1);
  assert.equal(edit.outcome, 'applied-steps-unverified');
  assert.equal(hex(edit.frames[0]), pad('080301000200010501020000011e00'));
  assert.equal(new DataView(edit.after.images.p1.buffer).getUint32(4, true), 2);
  // claude-studio-macro-edit-combo: an edit within the record's allocation kept the words.
  assert.deepEqual(words(edit.after.images.p1, 1, 5), words(first.after.images.p1, 1, 5));
  // A larger macro needs a new allocation; either way only the range is checked.
  const six = [...tap4, { ...X, down: true, interval: 5 }, { ...X, down: false, interval: 5 }];
  const grown = await write(fake, macro(six), edit.after.images.p1);
  assert.equal(grown.outcome, 'applied-steps-unverified');
  assert.notDeepEqual(words(grown.after.images.p1, 1, 5), words(edit.after.images.p1, 1, 5));
  // Measured allocation of one 16-step macro: 0x20003568, …590, …5a8, …5c0, …5d8, …5f0 (claude-w-limits).
  const sixteen = Array.from({ length: 8 }, (_, i) => [
    { row: 3, col: 1 + i, down: true, interval: 10 }, { row: 3, col: 1 + i, down: false, interval: 10 },
  ]).flat();
  const fresh = await device();
  const big = await write(fresh, macro(sixteen), programming(programmingTokens['02']));
  assert.deepEqual(words(big.after.images.p1, 1, 5), [0x20003568, 0x20003590, 0x200035a8, 0x200035c0, 0x200035d8, 0x200035f0]);

  // claude-phys-stale: a default record that still holds stale words from an earlier macro.
  const stale = programming(programmingTokens['02']);
  const view = new DataView(stale.buffer);
  [0x20005430, 0x20005450, 0x20005460, 0x20005470, 0x20005480, 0x20005490]
    .forEach((word, i) => view.setUint32(recordOffset(0, 6) + 28 + 4 * i, word, true));
  const fake2 = await device({ 0x02: stale });
  const onStale = await write(fake2, { ...macro(two), row: 0, col: 6 }, stale);
  assert.equal(onStale.outcome, 'applied-steps-unverified');
});

test('macro clear is the single reset with the remaining page total; it keeps the six words', async () => {
  const fake = await device();
  const set = await write(fake, macro(), programming(programmingTokens['02']));
  const before = words(set.after.images.p1, 1, 5);
  const clear = await write(fake, { kind: 'key-reset', ...T }, set.after.images.p1);
  assert.equal(clear.outcome, 'applied');
  assert.equal(hex(clear.frame), pad('0803020000000105'));
  assert.deepEqual(words(clear.after.images.p1, 1, 5), before);
  const record = clear.after.images.p1.subarray(recordOffset(1, 5), recordOffset(1, 5) + 64);
  const original = programming(programmingTokens['02']).subarray(recordOffset(1, 5), recordOffset(1, 5) + 64);
  assert.deepEqual([...record.subarray(0, 28), ...record.subarray(52)], [...original.subarray(0, 28), ...original.subarray(52)]);
});

test('macro requests that are not measured or not balanced are refused before any I/O', async () => {
  const fake = await device();
  const page = programming(programmingTokens['02']);
  const bad = [
    macro([{ ...X, down: true, interval: 1 }]), // never released
    macro([{ ...X, down: false, interval: 1 }, { ...X, down: true, interval: 1 }]), // release first
    macro([{ ...X, down: true, interval: 1 }, { ...X, down: true, interval: 1 }, { ...X, down: false, interval: 1 }]),
    macro(Array.from({ length: 151 }, () => [{ ...X, down: true, interval: 1 }, { ...X, down: false, interval: 1 }]).flat()), // 302 steps
    macro([{ ...X, down: true, interval: 6001 }, { ...X, down: false, interval: 1 }]),
    macro([{ ...X, down: true, interval: 1.5 }, { ...X, down: false, interval: 1 }]),
    macro([{ row: 0, col: 0, button: 3, down: true, interval: 1 }, { row: 0, col: 0, button: 3, down: false, interval: 1 }]), // mouse button 3
    macro([{ row: 1, col: 0, button: 1, down: true, interval: 1 }, { row: 1, col: 0, button: 1, down: false, interval: 1 }]), // mouse step with a row
    macro([{ row: 0, col: 0, button: 1, down: true, interval: 1 }, { row: 0, col: 0, button: 2, down: false, interval: 1 }]), // other button released
    macro(tap4, { rollDelay: 0 }),
    macro(tap4, { rollDelay: 6001 }),
    { ...macro(), row: 4, col: 10 }, // Fn as the macro key
    { ...macro(), row: 2, col: 12 }, // unbound position
    macro([{ row: 5, col: 10, down: true, interval: 1 }, { row: 5, col: 10, down: false, interval: 1 }]), // Fn step
    macro([{ row: 3, col: 12, down: true, interval: 1 }, { row: 3, col: 12, down: false, interval: 1 }]), // unbound step
    macro([{ row: 0, col: 1, down: true, interval: 1 }, { row: 0, col: 1, down: false, interval: 1 }]), // zero-based row
    macro([{ ...X, down: 1, interval: 1 }, { ...X, down: false, interval: 1 }]),
    macro([]),
  ];
  for (const request of bad) await assert.rejects(write(fake, request, page), RangeError, JSON.stringify(request.steps));
  noIo(fake);
  assert.deepEqual(fake.log.requests, [], 'refused requests read nothing');
  // 300 balanced steps (claude-x-big) and mouse steps are accepted by the validator.
  validateJ2w68MacroSteps(Array.from({ length: 150 }, () => [{ ...X, down: true, interval: 1 }, { ...X, down: false, interval: 1 }]).flat());
  validateJ2w68MacroSteps([{ row: 0, col: 0, button: 4, down: true, interval: 0 }, { ...X, down: true, interval: 1 }, { row: 0, col: 0, button: 4, down: false, interval: 1 }, { ...X, down: false, interval: 1 }]);
});

test('macro set refuses an unmeasured record, an inactive layer and an inconsistent page total before sending', async () => {
  const locked = programming(programmingTokens['02']);
  locked[recordOffset(1, 5) + 1] = 1; // key_t.locked: only the bare unlock frame was measured on it
  const fake = await device({ 0x02: locked });
  await assert.rejects(write(fake, macro(), locked), /locked: unlock it first/);
  const inactive = await device({ dev: devWith(2, 1) });
  await assert.rejects(write(inactive, macro(), programming(programmingTokens['02'])), J2w68StaleError);
  const odd = programming(programmingTokens['02']);
  odd[4] = 3; // page total without macro records
  const total = await device({ 0x02: odd });
  await assert.rejects(write(total, macro(), odd), /differs from its macro records/);
  for (const f of [fake, inactive, total]) noIo(f);
});

test('macro set on layers 2 and 3 uses their pages and receipt ids', async () => {
  for (const [layer, key, selector, id] of [[1, 'p2', 0x04, 0xc2], [2, 'p3', 0x13, 0xc8]]) {
    const fake = await device({ dev: devWith(2, layer) });
    const result = await write(fake, { ...macro(), layer }, Uint8Array.from(fake.pages[selector]));
    assert.equal(result.outcome, 'applied-steps-unverified', key);
    assert.equal(result.statuses[0].keyId, id);
    assert.equal(decodeJ2w68KeyRecord(result.after.images[key], 1, 5).prog.step, 4);
  }
});

test('an answer to an earlier pack stops the sequence: unconfirmed, the rest is never sent', async () => {
  let packs = 0;
  const fake = await device({}, {
    onWrite(logical, f) {
      if (logical[1] === 0x04 && ++packs === 2) return [f.keyReceipt()];
      return undefined;
    },
  });
  const result = await write(fake, macro(), programming(programmingTokens['02']));
  assert.equal(result.outcome, 'unconfirmed');
  assert.equal(result.framesSent, 3);
  assert.equal(fake.log.writes.length, 3);
  assert.match(result.problems.join(' '), /Frame 3 of 5 .* remaining 2 frame\(s\) were not sent/);
});

test('a macro whose final pack is not answered, or whose words are not RAM-range words, is unconfirmed', async () => {
  const silent = await device({}, { omitReceipts: true });
  const a = await write(silent, macro(), programming(programmingTokens['02']));
  assert.equal(a.outcome, 'unconfirmed');
  assert.match(a.problems.join(' '), /not answered by a KEY receipt/);
  assert.equal(silent.log.writes.length, 5);

  let sent = 0;
  const zeroWords = await device({}, {
    onRequest(logical, f) {
      // After the last pack: firmware words outside the RAM range.
      if (sent === 5 && logical[0] === 0x08 && logical[1] === 0 && logical[2] === 0x02) f.pages[0x02].fill(0, recordOffset(1, 5) + 28, recordOffset(1, 5) + 52);
    },
    onWrite() { sent++; return undefined; },
  });
  const b = await write(zeroWords, macro(), programming(programmingTokens['02']));
  assert.equal(b.outcome, 'unconfirmed');
  assert.match(b.problems.join(' '), /p1 image differs/);

  const collateral = await device({}, {
    onWrite(logical, f) { if (logical[1] === 0x04 && logical[5] === 3) f.pages[0x02][recordOffset(0, 0) + 2] ^= 1; return undefined; },
  });
  const c = await write(collateral, macro(), programming(programmingTokens['02']));
  assert.equal(c.outcome, 'unconfirmed');
  assert.equal(collateral.log.writes.length, 5, 'never retried');
});

test('a Fn-release SAVE_END during the packs stops the macro as unconfirmed', async () => {
  const fnRelease = unhex('00fe000000c100c900000000ff000000ff00ff00');
  const fake = await device({}, { onWrite: (logical, f) => (logical[1] === 0x03 ? (f.emit(fnRelease), undefined) : undefined) });
  const result = await write(fake, macro(), programming(programmingTokens['02']));
  assert.equal(result.outcome, 'unconfirmed');
  assert.equal(result.framesSent, 1);
});

test('Save Programming layer verifies the saved steps: stale first read, then two identical correct reads', async () => {
  const fake = await device();
  const set = await write(fake, macro(), programming(programmingTokens['02']));
  const result = await save(fake, { kind: 'key', layer: 0, macroSteps: { 20: tap4 } }, { p1: set.after.images.p1 });
  assert.equal(result.outcome, 'saved');
  assert.deepEqual(result.steps, { check: 'verified', records: 1, known: 1, reads: 3, interleaves: 6 });
  assert.equal(fake.log.writes.length, 6, 'one save frame after the five macro frames');
  assert.deepEqual(fake.log.requests.slice(-3), [0x03, 0x03, 0x03]);
  assert.deepEqual(result.statuses.map(s => s.kind), ['save-end'], 'the unsolicited frames are not the save\'s SAVE_END');

  // Without the one-request-behind reply two reads suffice.
  const fresh = await device({}, { sequenceFresh: true, noSequenceInterleave: true });
  const set2 = await write(fresh, macro(), programming(programmingTokens['02']));
  const quick = await save(fresh, { kind: 'key', layer: 0, macroSteps: { 20: tap4 } }, { p1: set2.after.images.p1 });
  assert.deepEqual([quick.outcome, quick.steps.check, quick.steps.reads, quick.steps.interleaves], ['saved', 'verified', 2, 0]);
});

test('the step check: unknown steps are not verified, wrong steps make the save unconfirmed (never resent)', async () => {
  const fake = await device();
  const set = await write(fake, macro(), programming(programmingTokens['02']));
  const unknown = await save(fake, { kind: 'key', layer: 0 }, { p1: set.after.images.p1 });
  assert.equal(unknown.outcome, 'saved');
  assert.equal(unknown.steps.check, 'not-verified');
  assert.equal(unknown.steps.reads, 0);

  const other = await device();
  const set2 = await write(other, macro(), programming(programmingTokens['02']));
  const wrong = tap4.map((step, i) => (i === 2 ? { ...step, interval: 301 } : step));
  const result = await save(other, { kind: 'key', layer: 0, macroSteps: { 20: wrong } }, { p1: set2.after.images.p1 });
  assert.equal(result.outcome, 'unconfirmed');
  assert.equal(result.steps.check, 'failed');
  assert.match(result.problems.join(' '), /not found in two consecutive identical reads/);
  assert.equal(other.log.writes.filter(frame => frame.startsWith('08c1')).length, 1);

  // The save did not reach flash (the sequence still reads zeros): unconfirmed.
  const unsaved = await device({}, { onWrite: (logical, f) => {
    if (logical[1] !== 0xc1) return undefined;
    new DataView(f.pages[0x02].buffer).setUint32(0, new DataView(logical.buffer).getUint32(3, true), true);
    return [f.saveEnd()];
  } });
  const set3 = await write(unsaved, macro(), programming(programmingTokens['02']));
  const stuck = await save(unsaved, { kind: 'key', layer: 0, macroSteps: { 20: tap4 } }, { p1: set3.after.images.p1 });
  assert.equal(stuck.outcome, 'unconfirmed');
  assert.equal(stuck.steps.check, 'failed');

  // A layer without macros needs no step check.
  const none = await device();
  const plain = await save(none, { kind: 'key', layer: 0, macroSteps: { 20: tap4 } }, { p1: programming(programmingTokens['02']) });
  assert.deepEqual([plain.outcome, plain.steps.check], ['saved', 'none']);
});

test('the step check compares only known records; a Fn SAVE_END in a sequence reply is dropped, other input fails it', async () => {
  const fake = await device();
  const first = await write(fake, macro(), programming(programmingTokens['02']));
  const two = [{ ...Y, down: true, interval: 7 }, { ...Y, down: false, interval: 8 }];
  const second = await write(fake, { ...macro(two), row: 2, col: 1 }, first.after.images.p1);
  const partial = await save(fake, { kind: 'key', layer: 0, macroSteps: { 31: two } }, { p1: second.after.images.p1 });
  assert.equal(partial.outcome, 'saved');
  assert.deepEqual([partial.steps.check, partial.steps.records, partial.steps.known], ['partly-verified', 2, 1]);
  assert.equal(new DataView(partial.after.images.p1.buffer).getUint32(4, true), 6);

  // A Fn release's SAVE_END is byte-identical to the unsolicited frames of a sequence
  // reply: it is dropped with them, and the step content still decides.
  let reads = 0;
  const fn = await device({}, { onRequest(logical, f) {
    if (logical[0] === 0x08 && logical[1] === 0 && logical[2] === 0x03 && ++reads === 2) f.fnRelease();
  } });
  const set = await write(fn, macro(), programming(programmingTokens['02']));
  const dropped = await save(fn, { kind: 'key', layer: 0, macroSteps: { 20: tap4 } }, { p1: set.after.images.p1 });
  assert.equal(dropped.outcome, 'saved');
  assert.deepEqual([dropped.steps.check, dropped.steps.interleaves], ['verified', 7]);

  // Any other input inside a sequence reply fails the check, and the save.
  reads = 0;
  const odd = await device({}, { onRequest(logical, f) {
    if (logical[0] === 0x08 && logical[1] === 0 && logical[2] === 0x03 && ++reads === 2) f.emit('1000000000000000010507');
  } });
  const set2 = await write(odd, macro(), programming(programmingTokens['02']));
  const result = await save(odd, { kind: 'key', layer: 0, macroSteps: { 20: tap4 } }, { p1: set2.after.images.p1 });
  assert.equal(result.outcome, 'unconfirmed');
  assert.equal(result.steps.check, 'failed');
  assert.match(result.problems.join(' '), /step check after the save did not complete/);
});

test('sequence blocks of a 16-step macro are 112 bytes (claude-w-limits)', () => {
  const sixteen = Array.from({ length: 8 }, (_, i) => [
    { row: 3, col: 1 + i, down: true, interval: i }, { row: 3, col: 1 + i, down: false, interval: 10 },
  ]).flat();
  assert.equal(expectJ2w68MacroSequenceBlock(sixteen).length, 112);
});

// ---------------------------------------------------------------------------
// Combo

const Z = { row: 4, col: 1 };
const Xc = { row: 4, col: 2 };
const G = { row: 3, col: 5 };

test('Combo: trigger, command and reset are self-saving and verified against page 0x0d (claude-g-combo frames)', async () => {
  const fake = await device({}, { hardwareTimings: true });
  const trigger = await write(fake, { kind: 'combo-trigger', slot: 0, keys: [Z, Xc] }, unhex(bases.combo), { receiptTimeoutMs: 1000 });
  assert.equal(trigger.outcome, 'applied');
  assert.equal(trigger.persistence, 'self-saved');
  assert.equal(hex(trigger.frame), '080d01000104010402ffffffffffff0000000000');
  assert.deepEqual(trigger.statuses.map(s => s.kind), ['save-end']);
  const command = await write(fake, { kind: 'combo-command', slot: 0, keys: [G] }, trigger.after.images.combo, { receiptTimeoutMs: 1000 });
  assert.equal(command.outcome, 'applied');
  assert.equal(hex(command.frame), '080d0200010305ffffffffffffffff0000000000');
  const [slot] = decodeJ2w68ComboPage(command.after.images.combo);
  assert.deepEqual([slot.triggers[0], slot.triggers[1], slot.commands[0]], [Z, Xc, G]);
  const reset = await write(fake, { kind: 'combo-reset', slot: 0 }, command.after.images.combo, { receiptTimeoutMs: 1000 });
  assert.equal(reset.outcome, 'applied');
  assert.equal(hex(reset.frame), pad('080d0300'));
  assert.deepEqual(reset.after.images.combo, unhex(bases.combo));
});

test('Combo: slot 9 with five triggers and five commands lands at bytes 200–220', async () => {
  const fake = await device();
  const five = [{ row: 2, col: 1 }, { row: 2, col: 2 }, { row: 2, col: 3 }, { row: 2, col: 4 }, { row: 2, col: 5 }];
  const cmds = [{ row: 3, col: 1 }, { row: 3, col: 2 }, { row: 3, col: 3 }, { row: 3, col: 4 }, { row: 3, col: 5 }];
  const a = await write(fake, { kind: 'combo-trigger', slot: 9, keys: five }, unhex(bases.combo));
  const b = await write(fake, { kind: 'combo-command', slot: 9, keys: cmds }, a.after.images.combo);
  assert.equal(b.outcome, 'applied');
  assert.equal(hex(b.after.images.combo.subarray(198, 220)), '0100' + '0201020202030204' + '0205' + '0301030203030304' + '0305');
  assert.deepEqual(b.after.images.combo.subarray(0, 198), unhex(bases.combo).subarray(0, 198));
  // The same keys again: nothing to send.
  const again = await write(fake, { kind: 'combo-command', slot: 9, keys: cmds }, b.after.images.combo);
  assert.equal(again.outcome, 'unchanged');
  assert.equal(fake.log.writes.length, 2);
});

test('Combo SAVE_END with sticky ids or flags is a save-end; a second (Fn) SAVE_END makes a Combo write unconfirmed', async () => {
  // claude-w-limits: CBK SAVE_END with the sticky KEY and magnetic ids at bytes 5 and 7.
  assert.equal(classifyJ2w68Status(unhex('00fe000000c100c900000000000000000000ff00'))?.kind, 'save-end');
  // After a Fn release (claude-studio-fnspam-*): byte-identical to the Fn release's own frame.
  assert.equal(classifyJ2w68Status(unhex('00fe000000c100c900000000ff000000ff00ff00'))?.kind, 'save-end');
  const fake = await device({}, { onWrite: (logical, f) => (logical[1] === 0x0d ? (f.fnRelease(), undefined) : undefined) });
  const result = await write(fake, { kind: 'combo-trigger', slot: 0, keys: [Z, Xc] }, unhex(bases.combo));
  assert.equal(result.outcome, 'unconfirmed');
  assert.match(result.problems.join(' '), /2 save-end status frames/);
  assert.equal(fake.log.writes.length, 1);

  // Only a Fn SAVE_END and the keyboard's own missing: indistinguishable, so the page readback decides.
  const lone = await device({}, { onWrite: (logical, f) => {
    if (logical[1] !== 0x0d) return undefined;
    f.pages[0x0d].set(logical.subarray(5, 15), 22 * logical[3] + 2);
    f.fnRelease();
    return [];
  } });
  const accepted = await write(lone, { kind: 'combo-trigger', slot: 0, keys: [Z, Xc] }, unhex(bases.combo));
  assert.deepEqual([accepted.outcome, accepted.persistence], ['applied', 'self-saved']);

  // With the sticky flags on, an ordinary Combo write is confirmed.
  const held = withPatch(bases.combo, [[66 + 2, 4], [66 + 3, 1]]);
  const sticky = await device({ 0x0d: held }, { stickyFlags: true });
  const ok = await write(sticky, { kind: 'combo-reset', slot: 3 }, held);
  assert.equal(ok.outcome, 'applied');
  assert.equal(ok.statuses[0].flags, true);
});

test('Combo without its SAVE_END is applied with persistence unknown', async () => {
  const fake = await device({}, { omitReceipts: true, onWrite: (logical, f) => {
    if (logical[1] !== 0x0d) return undefined;
    f.pages[0x0d].set(logical.subarray(5, 15), 22 * logical[3] + 2);
    return [];
  } });
  const result = await write(fake, { kind: 'combo-trigger', slot: 0, keys: [Z, Xc] }, unhex(bases.combo));
  assert.deepEqual([result.outcome, result.persistence, result.receipt], ['applied', 'unknown', 'missing']);
});

test('Combo requests outside the measured scope are refused before sending', async () => {
  const fake = await device();
  const page = unhex(bases.combo);
  for (const request of [
    { kind: 'combo-trigger', slot: 0, keys: [Z] }, // one trigger
    { kind: 'combo-trigger', slot: 0, keys: [Z, Xc, G, { row: 2, col: 1 }, { row: 2, col: 2 }, { row: 2, col: 3 }] },
    { kind: 'combo-trigger', slot: 0, keys: [Z, Z] },
    { kind: 'combo-trigger', slot: 0, keys: [Z, { row: 5, col: 10 }] }, // Fn
    { kind: 'combo-command', slot: 0, keys: [{ row: 5, col: 3 }] }, // unbound
    { kind: 'combo-command', slot: 0, keys: [] },
    { kind: 'combo-command', slot: 0, keys: [{ row: 0, col: 3 }] }, // zero-based row
    { kind: 'combo-reset', slot: 10 },
    { kind: 'combo-trigger', slot: -1, keys: [Z, Xc] },
  ]) await assert.rejects(write(fake, request, page), RangeError, JSON.stringify(request));
  noIo(fake);
  // After the slot holds Z+X → G: G cannot become a trigger, fewer triggers need a reset first.
  const set = withPatch(bases.combo, [[2, 4], [3, 1], [4, 4], [5, 2], [12, 3], [13, 5]]);
  const held = await device({ 0x0d: set });
  await assert.rejects(write(held, { kind: 'combo-trigger', slot: 0, keys: [Z, G] }, set), /both a trigger and a command/);
  await assert.rejects(write(held, { kind: 'combo-trigger', slot: 0, keys: [{ row: 2, col: 1 }] }, set), RangeError);
  await assert.rejects(write(held, { kind: 'combo-command', slot: 0, keys: [Z] }, set), /both a trigger and a command/);
  const inactive = withPatch(bases.combo, [[0, 0]]);
  const off = await device({ 0x0d: inactive });
  await assert.rejects(write(off, { kind: 'combo-reset', slot: 0 }, inactive), /enable the slot first/);
  await assert.rejects(write(off, { kind: 'combo-active', slot: 0, actived: 1 }, inactive), /no command keys/);
  await assert.rejects(write(off, { kind: 'combo-clear' }, inactive), /every slot enabled/);
  for (const f of [held, off]) noIo(f);
  // Fewer triggers than stored: explained.
  const three = withPatch(bases.combo, [[2, 4], [3, 1], [4, 4], [5, 2], [6, 4], [7, 3]]);
  const more = await device({ 0x0d: three });
  await assert.rejects(write(more, { kind: 'combo-trigger', slot: 0, keys: [Z, Xc] }, three), /reset the slot first/);
});

// ---------------------------------------------------------------------------
// Review fixes: totals, timing, step-check reasons, measured step behaviour

// Mode-1 records with the given step counts and a matching (or overridden) page total.
function withMacros(page, records, total) {
  const copy = Uint8Array.from(page);
  const view = new DataView(copy.buffer);
  let sum = 0;
  for (const [row, col, count] of records) {
    const o = recordOffset(row, col);
    copy[o] = 1;
    view.setUint16(o + 20, count, true);
    [0, 0x28, 0x40, 0x58, 0x70, 0x88].forEach((gap, i) => view.setUint32(o + 28 + 4 * i, 0x20004000 + 0xa0 * (row * 15 + col) + gap, true));
    sum += count;
  }
  view.setUint32(4, total ?? sum, true);
  return copy;
}
const sixteenSteps = Array.from({ length: 8 }, (_, i) => [
  { row: 3, col: 1 + i, down: true, interval: 10 }, { row: 3, col: 1 + i, down: false, interval: 10 },
]).flat();

test('every KEY write refuses a page whose total disagrees with its macro records, before any frame', async () => {
  const odd = withMacros(programming(programmingTokens['02']), [[1, 5, 4]], 6);
  const fake = await device({ 0x02: odd });
  for (const request of [
    { kind: 'key-reset', ...T }, // Clear would send a computed remaining total
    { kind: 'key-remap', layer: 0, row: 0, col: 7, desRow: 4, desCol: 5 },
    { kind: 'key-dks', layer: 0, row: 0, col: 7, desRow: 1, desCol: 8, interval: 20 },
    { kind: 'key-fn', layer: 0, row: 0, col: 7, layerNum: 1 },
    { kind: 'key-media', layer: 0, row: 0, col: 7, index: 3, data: 2 },
    macro(),
  ]) await assert.rejects(write(fake, request, odd), /differs from its macro records/, request.kind);
  const layer3 = withMacros(programming(programmingTokens['13']), [], 2);
  const strafe = await device({ dev: devWith(2, 2), 0x13: layer3 });
  await assert.rejects(write(strafe, { kind: 'counter-strafe', mode: 'snap' }, layer3), /differs from its macro records/);
  for (const f of [fake, strafe]) noIo(f);
});

test('macro totals: at most 300 steps on a layer and 300 across the three layers (claude-x-big)', async () => {
  // 288 steps on layer 1: a 12-step macro reaches 300 (measured: one 300-step macro); more is refused.
  const twelve = sixteenSteps.slice(0, 12);
  const base = withMacros(programming(programmingTokens['02']), [[0, 1, 96], [0, 2, 96], [0, 3, 96]]);
  const fake = await device({ 0x02: base });
  const ok = await write(fake, macro(twelve), base);
  assert.equal(ok.outcome, 'applied-steps-unverified');
  assert.equal(new DataView(ok.after.images.p1.buffer).getUint32(4, true), 300);
  // An edit at the limit that keeps the total is accepted; anything more is refused.
  const edit = await write(fake, macro(twelve, { isRoll: 1 }), ok.after.images.p1);
  assert.equal(edit.outcome, 'applied-steps-unverified');
  await assert.rejects(write(fake, { ...macro(tap4.slice(0, 2)), row: 0, col: 4 }, edit.after.images.p1), /302 macro steps on the layer/);
  // Across layers: 288 on layer 2 leaves room for 12 on layer 1.
  const layer2 = withMacros(programming(programmingTokens['04']), [[0, 1, 96], [0, 2, 96], [0, 3, 96]]);
  const across = await device({ 0x04: layer2 });
  const at300 = await write(across, macro(twelve), programming(programmingTokens['02']));
  assert.equal(at300.outcome, 'applied-steps-unverified');
  await assert.rejects(write(across, { ...macro(tap4), row: 0, col: 7 }, at300.after.images.p1), /304 macro steps across the three layers/);
  assert.equal(across.log.writes.length, 13, 'only the accepted macro was sent');
});

test('macro steps may press the macro key itself or a rebound key: they emit the default code (claude-phys3)', async () => {
  const remapped = programming(programmingTokens['02']);
  remapped[recordOffset(0, 10) + 9] = 4; // key 0 remapped
  const fake = await device({ 0x02: remapped });
  const own = await write(fake, { ...macro([{ row: 1, col: 9, down: true, interval: 0 }, { row: 1, col: 9, down: false, interval: 30 }]), row: 0, col: 9 }, remapped);
  assert.equal(own.outcome, 'applied-steps-unverified');
  const rebound = await write(fake, { ...macro([{ row: 1, col: 10, down: true, interval: 0 }, { row: 1, col: 10, down: false, interval: 30 }]), row: 0, col: 11 }, own.after.images.p1);
  assert.equal(rebound.outcome, 'applied-steps-unverified');
});

test('a Combo command set on a slot without trigger keys is refused; Combo and AirRate wait for a late SAVE_END', async () => {
  const fake = await device();
  await assert.rejects(write(fake, { kind: 'combo-command', slot: 2, keys: [G] }, unhex(bases.combo)), /set the trigger keys first/);
  noIo(fake);
  for (const [request, base] of [[{ kind: 'combo-trigger', slot: 0, keys: [Z, Xc] }, bases.combo], [{ kind: 'g24', speed: 4 }, bases.g24]]) {
    const late = await device({}, { saveEndDelayMs: 1700 });
    const started = Date.now();
    const result = await write(late, request, unhex(base));
    assert.deepEqual([result.outcome, result.persistence, result.receipt], ['applied', 'self-saved', 'present'], request.kind);
    assert.ok(Date.now() - started >= 1700);
  }
});

test('a final-pack KEY receipt 1.7 s late still confirms the macro (it must not land after the readback)', async () => {
  const fake = await device({}, { receiptDelayMs: 1700 });
  const started = Date.now();
  const result = await write(fake, macro(), programming(programmingTokens['02']));
  assert.equal(result.outcome, 'applied-steps-unverified');
  assert.equal(result.receipt, 'present');
  assert.ok(Date.now() - started >= 1700);
});

test('the saved-step check reads 0x05 and 0x14 on layers 2 and 3, also with the 1.7 s reply delay', async () => {
  for (const [layer, key, selector] of [[1, 'p2', 0x05], [2, 'p3', 0x14]]) {
    const fake = await device({ dev: devWith(2, layer) }, { sequenceDelayMs: 1700 });
    const set = await write(fake, { ...macro(), layer }, Uint8Array.from(fake.pages[[0x02, 0x04, 0x13][layer]]));
    const started = Date.now();
    const saved = await save(fake, { kind: 'key', layer, macroSteps: { 20: tap4 } }, { [key]: set.after.images[key] });
    assert.deepEqual([saved.outcome, saved.steps.check, saved.steps.reads], ['saved', 'verified', 3], key);
    assert.deepEqual(fake.log.requests.slice(-3), [selector, selector, selector]);
    assert.ok(Date.now() - started >= 3400, 'two delayed replies');
  }
});

test('step-check reasons: a known record with another step count fails the save; an inconsistent page is not verified', async () => {
  const fake = await device();
  const set = await write(fake, macro(), programming(programmingTokens['02']));
  const two = [{ ...Y, down: true, interval: 0 }, { ...Y, down: false, interval: 20 }];
  const result = await save(fake, { kind: 'key', layer: 0, macroSteps: { 20: two } }, { p1: set.after.images.p1 });
  assert.equal(result.outcome, 'unconfirmed');
  assert.deepEqual([result.steps.check, result.steps.reason, result.steps.reads], ['failed', 'count-mismatch', 0]);
  assert.match(result.problems.join(' '), /4 step\(s\) for record 20, where this session wrote 2/);

  const odd = withMacros(programming(programmingTokens['02']), [[1, 5, 4]], 6);
  const inconsistent = await device({ 0x02: odd });
  const saved = await save(inconsistent, { kind: 'key', layer: 0, macroSteps: { 20: tap4 } }, { p1: odd });
  assert.deepEqual([saved.outcome, saved.steps.check, saved.steps.reason], ['saved', 'not-verified', 'layout']);
});
