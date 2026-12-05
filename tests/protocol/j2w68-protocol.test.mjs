import test from 'node:test';
import assert from 'node:assert/strict';
import { bases, cases, programmingTokens } from '../fixtures/j2w68-hardware.mjs';
import {
  J2W68_FORBIDDEN_MASTER_CMD, J2W68_INIT_CMD, J2W68_KEY_CRC_IDS, J2W68_KEY_MODE, J2W68_MAG_CRC_IDS, J2W68_MASTER_CMD,
  J2W68_MB_LIGHTS, J2W68_MB_MODE, classifyJ2w68Status, decodeJ2w68ComboPage, decodeJ2w68DevConfig, decodeJ2w68G24Config,
  decodeJ2w68KeyRecord, decodeJ2w68LightConfig, decodeJ2w68MagBank, decodeJ2w68MixButtom, decodeJ2w68ProgrammingPage,
  isJ2w68SaveEnd, j2w68FactoryKeyRecord, j2w68KeyRecordOffset, j2w68MbLightOffset,
} from '../../protocol/j2w68_protocol.ts';

const hex = bytes => Buffer.from(bytes).toString('hex');
const unhex = text => Uint8Array.from(Buffer.from(text, 'hex'));
const byName = name => {
  const found = cases.find(c => c.name === name);
  assert.ok(found, `fixture ${name}`);
  return found;
};
const image = (c, which) => {
  const bytes = unhex(bases[c.base]);
  for (const [offset, value] of c[which]) bytes[offset] = value;
  return bytes;
};
const after = c => image(c, 'afterPatch');

// ---------------------------------------------------------------------------
// Dictionary

test('names the measured command dictionary and keeps destructive commands separate', () => {
  assert.equal(J2W68_MASTER_CMD.DEV, 0x02);
  assert.equal(J2W68_MASTER_CMD.KEY, 0x03);
  assert.equal(J2W68_MASTER_CMD.MAG_CFG, 0x31);
  assert.equal(J2W68_MASTER_CMD.DRIVER_ED, 0xf2);
  assert.deepEqual([...J2W68_KEY_CRC_IDS], [0xc1, 0xc2, 0xc8]);
  assert.deepEqual([...J2W68_MAG_CRC_IDS], [0xc9, 0xca, 0xcb]);
  assert.equal(J2W68_INIT_CMD.KEY_M3_INIT, 0x13);
  assert.equal(J2W68_INIT_CMD.MAG_CFG_M1_CRC_INIT, 0xc7);
  assert.equal(J2W68_KEY_MODE.DKS, 4);
  assert.equal(J2W68_MB_MODE.FPS, 22);
  const used = new Set(Object.values(J2W68_MASTER_CMD));
  for (const value of Object.values(J2W68_FORBIDDEN_MASTER_CMD)) assert.equal(used.has(value), false);
  assert.deepEqual(J2W68_MB_LIGHTS.map(light => light.mode), [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]);
});

// ---------------------------------------------------------------------------
// Structure decoders over real images

test('the factory key_t generator reproduces all 75 records of the three factory Programming pages', () => {
  const page02 = unhex(bases.programming);
  for (const [selector, token] of Object.entries(programmingTokens)) {
    const page = Uint8Array.from(page02);
    page.set(unhex(token), 0);
    for (let row = 0; row < 5; row++) {
      for (let col = 0; col < 15; col++) {
        const offset = j2w68KeyRecordOffset(row, col);
        assert.deepEqual(page.subarray(offset, offset + 64), j2w68FactoryKeyRecord(row, col), `${selector} (${row},${col})`);
      }
    }
  }
});

test('decodes full_key_prog_t with every key_t sub-record and the six macro words', () => {
  const factory = decodeJ2w68ProgrammingPage(unhex(bases.programming));
  assert.equal(hex(factory.token), programmingTokens['02']);
  assert.equal(factory.tokenValue, 0x3ca412af);
  assert.equal(factory.allStep, 0);
  assert.equal(factory.keys.length, 75);
  const w = factory.keys[1 * 15 + 2];
  assert.deepEqual({ row: w.row, col: w.col, offset: w.offset }, { row: 1, col: 2, offset: 1096 });
  assert.deepEqual(w.media, { index: 1, data: 0 });
  assert.deepEqual(w.layer, { layerNum: 0xff, reserved: [0, 0, 0] });
  assert.deepEqual([w.mod.keyRow, w.mod.keyCol, w.mod.mode], [2, 2, 0]);
  assert.deepEqual([w.dks.keyRow, w.dks.keyCol, w.dks.interval], [3, 2, 20], 'W defaults to S as DKS target');
  assert.deepEqual([w.prog.isCombo, w.prog.rollDelay, w.prog.reserved], [1, 30, [0, 0]]);

  const ram = decodeJ2w68ProgrammingPage(after(byName('macro write layer 1 (0,5)')));
  assert.equal(ram.allStep, 4);
  const macro = ram.keys[5];
  assert.equal(macro.mode, J2W68_KEY_MODE.PROG);
  assert.deepEqual([macro.prog.step, macro.prog.isRoll, macro.prog.isCombo, macro.prog.rollDelay], [4, 0, 1, 30]);
  assert.deepEqual(macro.prog.words, [0x20003568, 0x20003578, 0x20003588, 0x20003598, 0x200035a8, 0x200035b8]);

  const two = decodeJ2w68ProgrammingPage(after(byName('macro write two records layer 1')));
  assert.equal(two.allStep, 8);
  const roll = decodeJ2w68KeyRecord(after(byName('macro write two records layer 1')), 0, 6);
  assert.deepEqual([roll.mode, roll.prog.step, roll.prog.isRoll, roll.prog.isCombo, roll.prog.rollDelay], [1, 6, 1, 0, 45]);

  const dks = decodeJ2w68KeyRecord(after(byName('key dks layer 3')), 0, 5);
  assert.deepEqual([dks.mode, dks.dks.keyRow, dks.dks.keyCol, dks.dks.interval], [4, 4, 2, 20], 'the DKS trigger is readable');
  assert.throws(() => decodeJ2w68ProgrammingPage(new Uint8Array(3208)), RangeError);
});

test('decodes a magnetic bank with its reserved bytes and trailer', () => {
  const bank = decodeJ2w68MagBank(unhex(bases.magBank));
  const space = bank.records[4 * 15 + 5];
  assert.deepEqual(space, {
    row: 4, col: 5, offset: 910, rtOn: 0, reserved: 0, rtHeadValue: 50, rtDownValue: 30, rtUpValue: 30,
    fixDownValue: 180, fixUpValue: 30, fixDeadValue: 0,
  });
  assert.equal(bank.trailer.length, 2);
  const changed = decodeJ2w68MagBank(after(byName('mag active M3 rt_on 1'))).records[65];
  assert.deepEqual([changed.rtOn, changed.fixDownValue], [1, 190]);
  assert.throws(() => decodeJ2w68MagBank(new Uint8Array(1050)), RangeError);
});

test('decodes dev_cfg_t, light_cfg_t and g24_config by vendor field name', () => {
  assert.deepEqual(decodeJ2w68DevConfig(unhex(bases.devInit)), {
    devMode: 5, transMode: 0, keyLayer: 0, pfmMode: 1, cbkActived: 1, isWinLock: 0, wirelessSleep: 1, sleepDelay: 10,
    fastSleep: 1, fastSleepDelay: 0x37, isFnAltSwap: 0, magCfgLayer: 0, fpsEnhance: 1, reserved: 0,
  });
  const light = decodeJ2w68LightConfig(unhex(bases.lightCfg));
  assert.deepEqual([light.baoheR, light.swBright, light.buttomActived, light.topActived, light.enterActived, light.circleActived],
    [0xff, 0x40, 1, 1, 1, 0]);
  assert.equal(light.meSpreadSpeed, 0x50);
  assert.equal(decodeJ2w68LightConfig(after(byName('light_cfg byte 9'))).circleActived, 1);
  assert.deepEqual(decodeJ2w68G24Config(unhex(bases.g24)), { speed: 1, address: 0xab20cd09 });
  assert.equal(decodeJ2w68G24Config(after(byName('g24 speed 4'))).speed, 4);
  assert.throws(() => decodeJ2w68DevConfig(new Uint8Array(13)), RangeError);
  assert.throws(() => decodeJ2w68LightConfig(new Uint8Array(6)), RangeError, 'the advertised projection is refused');
});

test('decodes mix_buttom with the active mode, EQ record and 21 named mb_light records', () => {
  const page = decodeJ2w68MixButtom(unhex(bases.mb));
  assert.equal(page.mode, J2W68_MB_MODE.NORMALLY);
  assert.deepEqual(page.associate, { mode: 0x0d });
  assert.deepEqual(page.eq, { mode: 2, backMode: 5, backSpeed: 500, specStyle: 1 });
  assert.equal(page.lights.length, 21);
  const normally = page.lights[0];
  assert.deepEqual([normally.name, normally.offset, normally.isCustomRgb, normally.r, normally.g, normally.b], ['normally', 8, 1, 0xc5, 0, 0xff]);
  const fps = page.lights.find(light => light.name === 'fps');
  assert.deepEqual([fps.offset, fps.speed1, fps.isCustomRgb, fps.r, fps.g, fps.b], [198, 10000, 1, 0xff, 0xff, 0xff]);
  const stream = decodeJ2w68MixButtom(after(byName('mb set 5'))).lights[3];
  assert.deepEqual([stream.dir, stream.isCustomRgb, stream.r, stream.speed1, stream.speed2], [1, 1, 0x12, 0x0cb9, 0]);
  assert.equal(j2w68MbLightOffset(23), 208);
  assert.throws(() => j2w68MbLightOffset(13), RangeError);
});

test('decodes the ten combo_key_t records with raw trigger and command pairs', () => {
  const empty = decodeJ2w68ComboPage(unhex(bases.combo));
  assert.equal(empty.length, 10);
  assert.ok(empty.every(slot => slot.isActived === 1 && slot.reserved === 0 &&
    [...slot.triggers, ...slot.commands].every(pair => pair.row === 0xff && pair.col === 0xff)));
  const [slot] = decodeJ2w68ComboPage(after(byName('cbk command set')));
  assert.deepEqual(slot.triggers.slice(0, 3), [{ row: 4, col: 1 }, { row: 4, col: 2 }, { row: 0xff, col: 0xff }]);
  assert.deepEqual(slot.commands.slice(0, 2), [{ row: 3, col: 5 }, { row: 0xff, col: 0xff }]);
});

// ---------------------------------------------------------------------------
// Status frames, exactly as received in the claude-* hid logs

test('classifies SAVE_END and KEY/MAG receipts with their raw ids', () => {
  const statuses = [
    ['00fe0000000000c900000000000000000000ff00', { kind: 'save-end', keyId: null, magId: 0xc9, hookId: null, flags: false }],
    ['00fe000000c200c900000000000000000000ff00', { kind: 'save-end', keyId: 0xc2, magId: 0xc9, hookId: null, flags: false }],
    ['00fe000000c1000000000000000000000000ff00', { kind: 'save-end', keyId: 0xc1, magId: null, hookId: null, flags: false }],
    ['00fe00000000000000000000000000000000ff00', { kind: 'save-end', keyId: null, magId: null, hookId: null, flags: false }],
    // After a Fn release every later status carries ff flags until a restart (claude-fn-save-*,
    // claude-studio-fnspam-20261123t064623z): the Fn release's own unsolicited SAVE_END, and
    // Studio's own 08 c1 save answered by 00fe000000c1…ff000000ff00ff00 (+622 ms). All are SAVE_END.
    ['00fe00000000000000000000ff000000ff00ff00', { kind: 'save-end', keyId: null, magId: null, hookId: null, flags: true }],
    ['00fe000000c100c900000000ff000000ff00ff00', { kind: 'save-end', keyId: 0xc1, magId: 0xc9, hookId: null, flags: true }],
    ['00fe0000000000000000e200ff000000ff00ff00', { kind: 'save-end', keyId: null, magId: null, hookId: 0xe2, flags: true }],
    ['00fe000000c1000000000000ff000000ff00ff00', { kind: 'save-end', keyId: 0xc1, magId: null, hookId: null, flags: true }],
    // The KEY single reset in the same session: ff at 8, 12 and 14 instead of 14 alone.
    ['00c1000000000000ff000000ff00ff0000000000', { kind: 'key-receipt', keyId: 0xc1, magId: null, flags: true, tail: [0, 0, 0, 0] }],
    ['00c900000000ff000000ff00ff00000000000000', { kind: 'mag-receipt', magId: 0xc9, flags: true, tail: [0, 0, 0, 0, 0, 0] }],
    ['00cb00000000ff000000ff00ff00000000000000', { kind: 'mag-receipt', magId: 0xcb, flags: true, tail: [0, 0, 0, 0, 0, 0] }],
    ['00c900000000000000000000ff00000000000000', { kind: 'mag-receipt', magId: 0xc9, flags: false, tail: [0, 0, 0, 0, 0, 0] }],
    ['00c900000000000000000000ff00000801001900', { kind: 'mag-receipt', magId: 0xc9, flags: false, tail: [0, 0x08, 0x01, 0, 0x19, 0] }],
    ['00c100ca00000000ff000000ff00ff0000000000', { kind: 'key-receipt', keyId: 0xc1, magId: 0xca, flags: true, tail: [0, 0, 0, 0] }],
    ['00c800ca00000000ff000000ff00ff0000000000', { kind: 'key-receipt', keyId: 0xc8, magId: 0xca, flags: true, tail: [0, 0, 0, 0] }],
    ['00c200c900000000000000000000ff0000000000', { kind: 'key-receipt', keyId: 0xc2, magId: 0xc9, flags: false, tail: [0, 0, 0, 0] }],
    ['00c1000000000000000000000000ff003d080000', { kind: 'key-receipt', keyId: 0xc1, magId: null, flags: false, tail: [0x3d, 0x08, 0, 0] }],
    // The counter-strafe status accepted by read_j2w68_webhid.ts.
    ['00c8000000000000ff000000ff00ff0000000000', { kind: 'key-receipt', keyId: 0xc8, magId: null, flags: true, tail: [0, 0, 0, 0] }],
  ];
  for (const [text, expected] of statuses) assert.deepEqual(classifyJ2w68Status(unhex(text)), expected, text);
  assert.equal(isJ2w68SaveEnd(unhex('00fe00000000000000000000000000000000ff00')), true);
  assert.equal(isJ2w68SaveEnd(unhex('00c900000000000000000000ff00000000000000')), false);
});

test('rejects page fragments, version replies and malformed status frames', () => {
  for (const text of [
    '0800020100010008000000000000000000000000', // page fragment
    '1000000000000000010507000000000000000000', // device information
    '00fe00000000000000000000000000000000ff', // 19 bytes
    '00fe00000000000000000000000000000000fe00', // terminator missing
    '00fe00000055000000000000000000000000ff00', // unknown key id
    '00fe000000c100c100000000000000000000ff00', // key id in the mag position
    '00fe00000000000000010000000000000000ff00', // stray byte
    '00c900000000ff0000000000ff00000000000000', // flags disagree
    '00c900000000ff000000ffffff00000000000000', // stray byte inside the flag area
    '00ca000000000000000000000000000000000000', // terminator missing
    '00c100c900000000000000000000000000000000', // terminator missing
    '00c1005500000000000000000000ff0000000000', // unknown mag id
    '00c100c90000000000000000000eff0000000000', // stray byte
    '01c900000000000000000000ff00000000000000', // nonzero head
    '00c300000000000000000000ff00000000000000', // unknown id
    '00fe00000000000000000000ff0000000000ff00', // SAVE_END flags disagree (12 without 16)
    '00fe00000000000000000000fe000000fe00ff00', // SAVE_END flag value neither 00 nor ff
    '00fe00000000000000005500ff000000ff00ff00', // unknown id at byte 10
  ]) assert.equal(classifyJ2w68Status(unhex(text)), null, text);
  assert.equal(classifyJ2w68Status([0, 0xfe]), null);
});
