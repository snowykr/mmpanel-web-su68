import test from 'node:test';
import assert from 'node:assert/strict';
import { bases, cases } from './fixtures/j2w68-hardware.mjs';
import { frameJ2w68Output } from '../tools/decode_j2w68.ts';
import {
  encodeJ2w68ComboCommand, encodeJ2w68ComboTrigger, encodeJ2w68DevConfig, encodeJ2w68KeyFn, encodeJ2w68KeyMedia,
  encodeJ2w68KeyRemap, encodeJ2w68MacroHeader, encodeJ2w68MbPreset,
} from '../tools/j2w68_frames.ts';
import {
  J2W68_MB_STORED_FIELDS, diffJ2w68Images, expectJ2w68ComboAfter, expectJ2w68DevInitAfter, expectJ2w68G24After,
  expectJ2w68LightConfigAfter, expectJ2w68MacroSequenceBlock, expectJ2w68MagBankAfter, expectJ2w68MixButtomAfter,
  expectJ2w68ProgrammingAfter, maskJ2w68MacroWords,
} from '../tools/j2w68_expect.ts';
import { J2W68_MB_LIGHTS } from '../tools/j2w68_protocol.ts';

const unhex = text => Uint8Array.from(Buffer.from(text, 'hex'));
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
  assert.throws(() => expectJ2w68MagBankAfter(before(c), 2, frameJ2w68Output(unhex('0831020204050000'))), RangeError, 'type-2 reset');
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
  assert.throws(() => expectJ2w68ProgrammingAfter(page, encodeJ2w68KeyFn({ row: 0, col: 5 })), RangeError);
  assert.throws(() => expectJ2w68ProgrammingAfter(page, encodeJ2w68KeyMedia({ row: 0, col: 5, index: 1, data: 2 })), RangeError);
  const remapped = after(byName('key remap layer 1'));
  assert.throws(() => expectJ2w68ProgrammingAfter(remapped, encodeJ2w68KeyRemap({ row: 2, col: 1, desRow: 3, desCol: 5 })), RangeError,
    'a remap over a non-default record');
  const withSteps = after(byName('macro write layer 1 (0,5)'));
  assert.throws(() => expectJ2w68ProgrammingAfter(withSteps, encodeJ2w68KeyRemap({ row: 2, col: 1, desRow: 3, desCol: 5 })), RangeError,
    'a KEY frame that would reset the page step total');
  const header = encodeJ2w68MacroHeader({ row: 0, col: 5, allStep: 1, isRoll: 0, isCombo: 1, rollDelay: 30,
    steps: [{ row: 3, col: 1, down: true, interval: 1 }] });
  assert.throws(() => expectJ2w68ProgrammingAfter(page, header), RangeError, 'a header without its packs');
  const media = Uint8Array.from(page);
  media[8 + 64 * 5 + 3] = 7;
  assert.throws(() => expectJ2w68ProgrammingAfter(media, frameJ2w68Output(unhex('0803020000000005'))), RangeError,
    'a reset of a media record');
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
  assert.throws(() => expectJ2w68MixButtomAfter(page, frameJ2w68Output(unhex('08050d'))), RangeError, 'ASSOCIATE');
  assert.throws(() => expectJ2w68MixButtomAfter(page.subarray(0, 38), encodeJ2w68MbPreset({
    mode: 2, dir: 0, speed1: 0, speed2: 0, isCustomRgb: 1, r: 0xc5, g: 0, b: 0xff,
  })), RangeError, 'the 38-byte projection');
});
