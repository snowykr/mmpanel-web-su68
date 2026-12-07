import test from 'node:test';
import assert from 'node:assert/strict';
import { bases, cases } from '../fixtures/j2w68-hardware.mjs';
import { frameJ2w68Output } from '../../protocol/decode_j2w68.ts';
import {
  encodeJ2w68ComboCommand, encodeJ2w68ComboTrigger, encodeJ2w68DevConfig, encodeJ2w68KeyDks, encodeJ2w68KeyFn, encodeJ2w68KeyMedia,
  encodeJ2w68KeyRemap, encodeJ2w68KeyReset, encodeJ2w68Macro, encodeJ2w68MacroHeader, encodeJ2w68MbPreset, encodeJ2w68McMode,
  encodeJ2w68MagSingleReset, j2w68FrameLogical,
} from '../../protocol/j2w68_frames.ts';
import {
  J2W68_MAG_RESET_DEFAULT, J2W68_MB_STORED_FIELDS, J2W68_MC_STORED_FIELDS, diffJ2w68Images, expectJ2w68MixCircleAfter, expectJ2w68TokenAfter, j2w68Crc32, expectJ2w68ComboAfter, expectJ2w68DevInitAfter, expectJ2w68G24After,
  expectJ2w68LightConfigAfter, expectJ2w68MacroSequenceBlock, expectJ2w68MagBankAfter, expectJ2w68MixButtomAfter,
  expectJ2w68ProgrammingAfter, hasJ2w68MacroLeftovers, maskJ2w68MacroWords,
} from '../../protocol/j2w68_expect.ts';
import { J2W68_MB_LIGHTS } from '../../protocol/j2w68_protocol.ts';
import { predictJ2w68Write } from '../../protocol/j2w68_transaction.ts';

const unhex = text => Uint8Array.from(Buffer.from(text, 'hex'));
const hex = bytes => Buffer.from(bytes).toString('hex');
const image = (c, which) => {
  const bytes = unhex(bases[c.base]);
  for (const [offset, value] of c[which]) bytes[offset] = value;
  return bytes;
};
const before = c => image(c, 'beforePatch');
const after = c => image(c, 'afterPatch');
// notes.json lists the logical frames; mask them as they went out.
const sent = c => c.frames.map(text => frameJ2w68Output(unhex(text)));
const family = prefix => cases.filter(c => c.name.startsWith(prefix));
const byName = name => {
  const found = cases.find(c => c.name === name);
  assert.ok(found, `fixture ${name}`);
  return found;
};

test('magnetic single set predicts every measured bank image, active and inactive', () => {
  const bankIndex = { M1: 0, M2: 1, M3: 2 };
  for (const c of family('mag ')) {
    assert.deepEqual(expectJ2w68MagBankAfter(before(c), bankIndex[c.image], sent(c)[0]), after(c), c.name);
  }
  const c = byName('mag inactive M3 fix_down 190');
  assert.throws(() => expectJ2w68MagBankAfter(before(c), 1, sent(c)[0]), RangeError, 'frame names bank M3');
  assert.throws(() => expectJ2w68MagBankAfter(before(c).subarray(0, 1050), 2, sent(c)[0]), RangeError);
  assert.throws(() => expectJ2w68MagBankAfter(before(c), 2, frameJ2w68Output(unhex('0831030204050000'))), RangeError, 'type-3 frame');
});

test('magnetic single reset predicts the firmware default record (claude-m-subcommands)', () => {
  // `08 31 02 02 04 05` on M3 Space: from the factory record only rt_on changed 0 -> 1 (M3[910]).
  const c = byName('mag inactive M3 fix_down 190');
  const bank = before(c);
  const space = (4 * 15 + 5) * 14;
  assert.equal(hex(bank.subarray(space, space + 14)), '000032001e001e00b4001e000000', 'the measured preimage');
  const frame = encodeJ2w68MagSingleReset(2, 4, 5);
  assert.equal(hex(j2w68FrameLogical(frame)), '0831020204050000000000000000000000000000');
  const after = expectJ2w68MagBankAfter(bank, 2, frame);
  assert.deepEqual(diffJ2w68Images(bank, after), [space], 'only rt_on of M3 Space');
  assert.equal(after[space], 1);
  // On a record with other values the prediction is all seven fields at the default
  // (rt_on 1, 50, 30, 30, 180, 30, 0); the reserved byte is kept.
  const edited = Uint8Array.from(bank);
  edited.set([0, 0, 60, 0, 40, 0, 40, 0, 190, 0, 31, 0, 5, 0], space);
  assert.equal(hex(expectJ2w68MagBankAfter(edited, 2, frame).subarray(space, space + 14)), '010032001e001e00b4001e000000');
  assert.deepEqual(J2W68_MAG_RESET_DEFAULT, { rtOn: 1, rtHeadValue: 50, rtDownValue: 30, rtUpValue: 30, fixDownValue: 180, fixUpValue: 30, fixDeadValue: 0 });
  // Refused: a reserved byte other than 0 (unmeasured), another bank, a tail after the column.
  const reserved = Uint8Array.from(bank);
  reserved[space + 1] = 1;
  assert.throws(() => expectJ2w68MagBankAfter(reserved, 2, frame), /reserved byte/);
  assert.throws(() => expectJ2w68MagBankAfter(bank, 1, frame), /different magnetic bank/);
  assert.throws(() => expectJ2w68MagBankAfter(bank, 2, frameJ2w68Output(unhex('08310202040501'))), /nothing after the column/);
  assert.throws(() => encodeJ2w68MagSingleReset(3, 4, 5), RangeError);
  assert.throws(() => encodeJ2w68MagSingleReset(0, 5, 0), RangeError);
});

test('KEY remap, DKS and single reset predict the complete Programming page on every layer', () => {
  for (const c of [...family('key '), byName('macro reset keeps words')]) {
    const expectation = expectJ2w68ProgrammingAfter(before(c), sent(c));
    assert.deepEqual(expectation.expected, after(c), c.name);
    assert.deepEqual(expectation.macroRecords, []);
    assert.equal(expectation.matches(after(c)), true);
  }
  // KEY_MEM=1 with layer 1 active still changed page 0x02 (the active layer decides).
  const mem = byName('key remap KEY_MEM=1 ignored');
  assert.deepEqual(diffJ2w68Images(before(mem), after(mem)), [337, 345]);
});

test('macro writes are predicted with the six RAM-address words masked', () => {
  for (const name of ['macro write layer 1 (0,5)', 'macro write two records layer 1']) {
    const c = byName(name);
    const expectation = expectJ2w68ProgrammingAfter(before(c), sent(c));
    assert.equal(expectation.matches(after(c)), true, name);
    assert.notDeepEqual(expectation.expected, after(c), 'the words are firmware addresses');
    assert.deepEqual(maskJ2w68MacroWords(expectation.expected), maskJ2w68MacroWords(after(c)));
  }
  const two = byName('macro write two records layer 1');
  assert.deepEqual(expectJ2w68ProgrammingAfter(before(two), sent(two)).macroRecords, [{ row: 0, col: 6 }, { row: 2, col: 1 }]);
  // A content change outside the masked words still fails.
  const c = byName('macro write layer 1 (0,5)');
  const wrong = after(c);
  wrong[348] = 3;
  assert.equal(expectJ2w68ProgrammingAfter(before(c), sent(c)).matches(wrong), false);
  const otherWords = after(c);
  otherWords[8 + 64 * 6 + 28] = 1;
  assert.equal(expectJ2w68ProgrammingAfter(before(c), sent(c)).matches(otherWords), false, 'only the written record is masked');
  // The reset keeps the previous words: compared without any mask.
  const reset = byName('macro reset keeps words');
  assert.deepEqual(expectJ2w68ProgrammingAfter(before(reset), sent(reset)).expected, after(reset));
});

test('macro sequence blocks match the step bytes read back after save and reboot', () => {
  // claude-f-macro: 0x03 after reboot.
  assert.equal(Buffer.from(expectJ2w68MacroSequenceBlock([
    { row: 3, col: 1, down: true, interval: 1 }, { row: 3, col: 1, down: false, interval: 17 },
    { row: 4, col: 3, down: true, interval: 536 }, { row: 4, col: 3, down: false, interval: 10 },
  ])).toString('hex'), '0100110018020a000000000001010303030304040000000001000100');
  // claude-j-macro2: 0x05 (layer 2, record (0,5)) after reboot.
  assert.equal(Buffer.from(expectJ2w68MacroSequenceBlock([
    { row: 4, col: 1, down: true, interval: 7 }, { row: 4, col: 1, down: false, interval: 8 },
  ])).toString('hex'), '0700080000000101040400000100');
});

test('Programming expectations refuse unmeasured cases', () => {
  const page = unhex(bases.programming);
  assert.throws(() => expectJ2w68ProgrammingAfter(page, frameJ2w68Output(unhex('0803010000000005050000'))), RangeError, 'SNAP');
  const withSteps = after(byName('macro write layer 1 (0,5)'));
  assert.throws(() => expectJ2w68ProgrammingAfter(withSteps, encodeJ2w68KeyRemap({ row: 2, col: 1, desRow: 3, desCol: 5 })), RangeError,
    'a KEY frame that would reset the page step total');
  assert.throws(() => expectJ2w68ProgrammingAfter(withSteps, encodeJ2w68KeyRemap({ row: 0, col: 5, desRow: 1, desCol: 5, allStep: 6 })), RangeError,
    'a set over a macro that keeps the macro in the page total');
  const header = encodeJ2w68MacroHeader({ row: 0, col: 5, allStep: 1, isRoll: 0, isCombo: 1, rollDelay: 30,
    steps: [{ row: 3, col: 1, down: true, interval: 1 }] });
  assert.throws(() => expectJ2w68ProgrammingAfter(page, header), RangeError, 'a header without its packs');
  const locked = Uint8Array.from(page);
  locked[8 + 64 * 5 + 1] = 1;
  assert.throws(() => expectJ2w68ProgrammingAfter(locked, frameJ2w68Output(unhex('0803020000000005'))), RangeError,
    'a reset of a record with an unmeasured field');
  assert.throws(() => expectJ2w68ProgrammingAfter(locked, encodeJ2w68KeyFn({ row: 0, col: 5 })), RangeError,
    'FN over a record with an unmeasured field');
  assert.throws(() => expectJ2w68ProgrammingAfter(page.subarray(0, 3208), header), RangeError);
});

test('DEV_INIT expectations cover measured one-field changes and refuse the rest', () => {
  for (const c of family('dev ')) assert.deepEqual(expectJ2w68DevInitAfter(before(c), sent(c)[0]), after(c), c.name);
  const devInit = unhex(bases.devInit);
  const fpsOff = Uint8Array.from(devInit);
  fpsOff[12] = 0;
  const reboot = encodeJ2w68DevConfig(fpsOff, devInit, { acknowledgeReboot: true });
  assert.throws(() => expectJ2w68DevInitAfter(devInit, reboot), RangeError);
  const two = Uint8Array.from(devInit);
  two[5] = 1;
  two[10] = 1;
  assert.throws(() => expectJ2w68DevInitAfter(devInit, encodeJ2w68DevConfig(two, devInit)), RangeError);
  assert.throws(() => expectJ2w68DevInitAfter(devInit, frameJ2w68Output(unhex('0802060000010100010a01370000010000000000'))), RangeError,
    'dev_mode change');
});

test('LIGHT_CFG, CBK and G24 expectations match every measured transition', () => {
  for (const c of family('light_cfg')) assert.deepEqual(expectJ2w68LightConfigAfter(before(c), sent(c)[0]), after(c), c.name);
  for (const c of family('cbk ')) assert.deepEqual(expectJ2w68ComboAfter(before(c), sent(c)[0]), after(c), c.name);
  for (const c of family('g24 ')) assert.deepEqual(expectJ2w68G24After(before(c), sent(c)[0]), after(c), c.name);
  const trig = after(byName('cbk trigger set'));
  assert.throws(() => expectJ2w68ComboAfter(trig, encodeJ2w68ComboTrigger({ slot: 0, keys: [{ row: 4, col: 1 }] })), RangeError,
    'dropping a used pair by omission');
  assert.throws(() => expectJ2w68ComboAfter(trig, encodeJ2w68ComboCommand({ slot: 0, actived: 0, keys: [{ row: 3, col: 5 }] })), RangeError);
});

test('MB expectations follow the measured per-preset stored-field table, including EQ', () => {
  for (const c of family('mb ')) assert.deepEqual(expectJ2w68MixButtomAfter(before(c), sent(c)[0]), after(c), c.name);
  assert.deepEqual(Object.keys(J2W68_MB_STORED_FIELDS), J2W68_MB_LIGHTS.map(light => light.name));
  assert.deepEqual(J2W68_MB_STORED_FIELDS.normally, ['rgb']);
  assert.deepEqual(J2W68_MB_STORED_FIELDS.wind, ['dir', 'rgb', 'speed1']);
  const page = unhex(bases.mb);
  // NONE, ASSOCIATE and DARK change only the active preset byte (claude-x-gaps-20261123t144133z).
  for (const mode of [0, 13, 254]) {
    assert.deepEqual(diffJ2w68Images(page, expectJ2w68MixButtomAfter(page, frameJ2w68Output(Uint8Array.of(8, 5, mode)))), [0]);
  }
  assert.throws(() => expectJ2w68MixButtomAfter(page, frameJ2w68Output(unhex('080518'))), RangeError, 'preset 24');
  assert.throws(() => expectJ2w68MixButtomAfter(page.subarray(0, 38), encodeJ2w68MbPreset({
    mode: 2, dir: 0, speed1: 0, speed2: 0, isCustomRgb: 1, r: 0xc5, g: 0, b: 0xff,
  })), RangeError, 'the 38-byte projection');
});

// claude-x-keyover-20261123t144443z: on layer-1 key 7 (record 7, offset 456) a set
// over another assignment returns the old mode's fields to their defaults.
test('a set over another assignment replaces it; a set over a macro ends it, zeroes its words and keeps its count and flags', () => {
  const page = unhex(bases.programming);
  const o = 456;
  const steps = [
    encodeJ2w68KeyDks({ row: 0, col: 7, desRow: 3, desCol: 4, interval: 30 }),
    encodeJ2w68KeyRemap({ row: 0, col: 7, desRow: 5, desCol: 5 }),
    encodeJ2w68KeyRemap({ row: 0, col: 7, desRow: 5, desCol: 6 }),
    encodeJ2w68KeyFn({ row: 0, col: 7, layerNum: 3 }),
    encodeJ2w68KeyMedia({ row: 0, col: 7, index: 3, data: 0xe9 }),
    encodeJ2w68KeyDks({ row: 0, col: 7, desRow: 2, desCol: 2, interval: 30 }),
  ];
  let current = page;
  const seen = [];
  for (const frame of steps) {
    current = expectJ2w68ProgrammingAfter(current, frame).expected;
    seen.push(diffJ2w68Images(page, current).map(i => [i - o, current[i]]));
  }
  assert.deepEqual(seen, [
    [[0, 4], [53, 3], [54, 4], [62, 30]],
    [[9, 5], [10, 5], [17, 1]], // DKS pair back to (1,7), interval back to 20
    [[9, 5], [10, 6], [17, 1]], // a remap over a remap changes only the target
    [[0, 3], [4, 3]], // mod target back to (1,7); layer_num 3 stored as sent
    [[0, 2], [3, 0xe9], [2, 3]].sort((a, b) => a[0] - b[0]), // layer_num back to ff
    [[0, 4], [53, 2], [54, 2], [62, 30]], // media back to 1/0
  ]);
  // A remap over a macro: mode and target written, all six words zero, page total
  // from the frame, but step count, is_roll, is_combo and roll_delay stay
  // (claude-studio-clean-stale-20261123t152141z).
  const macro = after(byName('macro write layer 1 (0,5)'));
  const record = 8 + 64 * 5;
  const held = macro[record + 20];
  const total = new DataView(macro.buffer).getUint32(4, true);
  const over = expectJ2w68ProgrammingAfter(macro, encodeJ2w68KeyRemap({ row: 0, col: 5, desRow: 1, desCol: 5, allStep: total - held }));
  assert.equal(new DataView(over.expected.buffer).getUint32(4, true), total - held);
  assert.deepEqual([...over.expected.subarray(record + 28, record + 52)], new Array(24).fill(0));
  assert.equal(over.expected[record], 0);
  assert.deepEqual([...over.expected.subarray(record + 20, record + 28)], [...macro.subarray(record + 20, record + 28)]);
  assert.equal(over.expected[record + 20], held);
  assert.equal(hasJ2w68MacroLeftovers(over.expected, 0, 5), true);
  // A further set over those remains was not measured.
  assert.throws(() => expectJ2w68ProgrammingAfter(over.expected, encodeJ2w68KeyRemap({ row: 0, col: 5, desRow: 2, desCol: 5, allStep: total - held })),
    /ended macro.*reset the key first/);
  // Then a reset leaves the factory record byte for byte (claude-x-wipe2-…144608z).
  const reset = expectJ2w68ProgrammingAfter(over.expected, frameJ2w68Output(unhex(`08030200${(total - held).toString(16).padStart(2, '0')}000005`)));
  assert.deepEqual([...reset.expected.subarray(record, record + 64)], [...page.subarray(record, record + 64)]);
});

// claude-studio-clean-stale-20261123t152141z (Studio on the real keyboard, layer-1
// key 7 = record 0x02[456..520)): a 2-step macro (is_combo 0) and a remap to (1,7)
// mode 1 with all_step 0 left exactly [473] 00->01 [476] 00->02 [479] 01->00 against
// the factory record, words zero; the reset then gave the factory record.
test('a remap over a macro keeps the step count and flags; the reset clears them (claude-studio-clean-stale)', () => {
  const page = unhex(bases.programming);
  const steps = [{ row: 1, col: 7, down: true, interval: 0 }, { row: 1, col: 7, down: false, interval: 20 }];
  const macro = expectJ2w68ProgrammingAfter(page, encodeJ2w68Macro({ row: 0, col: 7, allStep: 2, isRoll: 0, isCombo: 0, rollDelay: 30, steps }));
  const written = Uint8Array.from(macro.expected);
  written.set([0x68, 0x35, 0, 0x20, 0x78, 0x35, 0, 0x20, 0x88, 0x35, 0, 0x20, 0x98, 0x35, 0, 0x20, 0xa8, 0x35, 0, 0x20, 0xb8, 0x35, 0, 0x20], 456 + 28);
  assert.ok(macro.matches(written));
  const remap = expectJ2w68ProgrammingAfter(written, encodeJ2w68KeyRemap({ row: 0, col: 7, desRow: 1, desCol: 7, allStep: 0 }));
  assert.deepEqual(diffJ2w68Images(page, remap.expected).map(i => [i, page[i], remap.expected[i]]), [[473, 0, 1], [476, 0, 2], [479, 1, 0]]);
  const reset = expectJ2w68ProgrammingAfter(remap.expected, encodeJ2w68KeyReset({ row: 0, col: 7, allStep: 0 }));
  assert.deepEqual(reset.expected, page);
});

test('FN and MEDIA sets and their single resets predict the complete page (claude-m-subcommands)', () => {
  const page = unhex(bases.programming);
  for (const layerNum of [1, 2]) {
    const fn = expectJ2w68ProgrammingAfter(page, encodeJ2w68KeyFn({ row: 0, col: 7, layerNum }));
    assert.deepEqual(diffJ2w68Images(page, fn.expected), [456, 460]);
    assert.deepEqual([fn.expected[456], fn.expected[460]], [3, layerNum]);
    const reset = expectJ2w68ProgrammingAfter(fn.expected, frameJ2w68Output(unhex('0803020000000007')));
    assert.deepEqual(reset.expected, page);
  }
  const media = expectJ2w68ProgrammingAfter(page, encodeJ2w68KeyMedia({ row: 0, col: 7, index: 3, data: 0xe9, upClear: 1 }));
  assert.deepEqual(diffJ2w68Images(page, media.expected), [456, 458, 459]);
  assert.deepEqual([...media.expected.subarray(456, 460)], [2, 0, 3, 0xe9]);
  assert.deepEqual(expectJ2w68ProgrammingAfter(media.expected, frameJ2w68Output(unhex('0803020000000007'))).expected, page);
});

// claude-k-auxlight-20261122t194020z page 0x09 before the MC trials.
const mcPage = unhex('030000ff00ff70170000000000001027000000000000b80b000000000000c409000000000000d4300000000000008813000000ff00ff0000000000ff00ffe803000000ff00ff8813000000ff00ff8813000000ff00ffc409000000ff00ff9411000000ff00ffb0040000');

test('MC expectations reproduce the measured MixCircle modes (claude-k-auxlight, claude-x-gaps2)', () => {
  const patch = (changes) => { const p = Uint8Array.from(mcPage); for (const [i, v] of changes) p[i] = v; return p; };
  const cases = [
    ['080b000371180302011234560000000000000000', [[2, 1], [3, 18], [4, 52], [5, 86], [6, 113], [7, 24]]],
    ['080b000701010302011234560000000000000000', [[0, 7], [51, 18], [52, 52], [53, 86]]],
    ['080b0001d5310302011234560000000000000000', [[0, 1], [38, 213], [39, 49]]],
  ];
  for (const [frame, changes] of cases) {
    assert.deepEqual(expectJ2w68MixCircleAfter(mcPage, frameJ2w68Output(unhex(frame))), patch(changes), frame);
  }
  // The restoration frames written in the run reproduce the original records: a MixCircle
  // request without a patch rewrites the mode's stored record as read from page 0x09.
  const restore = mode => Buffer.from(predictJ2w68Write({ kind: 'mc', mode }, { images: { mc: mcPage } }).frames[0]).toString('hex');
  assert.equal(restore(3), '080b00037017000000ff00ff0000000000000000');
  assert.equal(restore(1), '080b0001d4300000000000000000000000000000');
  // gradient (record k1 at 10) stores speed1 only; blink (k7 at 58) custom, r, g, b and speed1.
  assert.deepEqual(diffJ2w68Images(mcPage, expectJ2w68MixCircleAfter(mcPage, encodeJ2w68McMode({ mode: 4, speed1: 0x0201, speed2: 9, isCustomRgb: 1, r: 1, g: 2, b: 3 }))),
    [0, 14, 15]);
  assert.deepEqual(diffJ2w68Images(mcPage, expectJ2w68MixCircleAfter(mcPage, encodeJ2w68McMode({ mode: 8, speed1: 0x0201, speed2: 9, isCustomRgb: 1, r: 1, g: 2, b: 3 }))).slice(0, 1), [0]);
  // Modes 0, 14 and 15 change only the mode byte; 16 is not a mode.
  for (const mode of [0, 14, 15]) {
    assert.deepEqual(diffJ2w68Images(mcPage, expectJ2w68MixCircleAfter(mcPage, encodeJ2w68McMode({ mode, speed1: 1, speed2: 0, isCustomRgb: 0, r: 0, g: 0, b: 0 }))), [0]);
  }
  assert.throws(() => encodeJ2w68McMode({ mode: 16, speed1: 1, speed2: 0, isCustomRgb: 0, r: 0, g: 0, b: 0 }), RangeError);
  assert.equal(Object.keys(J2W68_MC_STORED_FIELDS).length, 13);
});

test('save tokens are a CRC-32 of the saved content and replace only the leading four bytes', () => {
  assert.equal(j2w68Crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  const page = unhex(bases.programming);
  const token = j2w68Crc32(page.subarray(4));
  const after = expectJ2w68TokenAfter(page, token);
  assert.deepEqual(diffJ2w68Images(page, after).every(i => i < 4), true);
  assert.equal(new DataView(after.buffer).getUint32(0, true), token);
});
