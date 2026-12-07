import test from 'node:test';
import assert from 'node:assert/strict';
import { bases, cases, programmingTokens } from '../fixtures/j2w68-hardware.mjs';
import { decodeJ2w68BankBytes } from '../../protocol/decode_j2w68.ts';
import { decodeJ2w68MixButtom } from '../../protocol/j2w68_protocol.ts';
import * as frames from '../../protocol/j2w68_frames.ts';
import { predictJ2w68Write } from '../../protocol/j2w68_transaction.ts';

const {
  J2w68RebootRequiredError, assertJ2w68SettingsFrameAllowed, encodeJ2w68ComboCommand, encodeJ2w68ComboReset,
  encodeJ2w68ComboTrigger, encodeJ2w68DevConfig, encodeJ2w68DriverEnd, encodeJ2w68G24Speed, encodeJ2w68KeyDks,
  encodeJ2w68KeyFn, encodeJ2w68KeyMedia, encodeJ2w68KeyRemap, encodeJ2w68KeyReset, encodeJ2w68KeySave,
  encodeJ2w68LightConfig, encodeJ2w68MagSave, encodeJ2w68MagSingleSet, encodeJ2w68MixEnterSave, encodeJ2w68Macro, encodeJ2w68MacroHeader,
  encodeJ2w68MacroSteps, encodeJ2w68MbEq, encodeJ2w68MbPreset, j2w68FrameLogical,
} = frames;

const hex = bytes => Buffer.from(bytes).toString('hex');
const unhex = text => Uint8Array.from(Buffer.from(text, 'hex'));
const pad = text => text.padEnd(40, '0');
const logical = frame => hex(j2w68FrameLogical(frame));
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
const before = c => image(c, 'beforePatch');
const after = c => image(c, 'afterPatch');

// ---------------------------------------------------------------------------
// Frame encoders, byte-exact against frames accepted on hardware

test('magnetic single set reproduces every hardware frame from the decoded after-record', () => {
  const bankIndex = { M1: 0, M2: 1, M3: 2 };
  for (const c of cases.filter(c => c.name.startsWith('mag '))) {
    const record = decodeJ2w68BankBytes(after(c))[4 * 15 + 5];
    assert.equal(logical(encodeJ2w68MagSingleSet(bankIndex[c.image], record)), c.frames[0], c.name);
  }
});

// Distinct values for every field: the hardware frames above leave press and release equal.
test('magnetic single set places all six distinct fields and rejects out-of-range input rather than wrapping', () => {
  const record = {
    row: 2, column: 1, rtFlag: 1,
    rtHead: 0x1234, rtPress: 0x5678, rtRelease: 0x9abc,
    fixedPress: 0xdef0, fixedRelease: 0x1357, fixedDead: 0x2468,
  };
  assert.equal(logical(encodeJ2w68MagSingleSet(2, record)), '0831010202010134127856bc9af0de5713682400');
  for (const patch of [
    { row: 5 }, { row: -1 }, { column: 15 }, { column: 1.5 }, { rtFlag: 256 },
    { rtHead: -1 }, { rtPress: 65536 }, { rtRelease: NaN }, { fixedPress: 0.5 },
    { fixedRelease: Infinity }, { fixedDead: undefined },
  ]) assert.throws(() => encodeJ2w68MagSingleSet(0, { ...record, ...patch }), RangeError, JSON.stringify(patch));
  assert.throws(() => encodeJ2w68MagSingleSet(3, record), RangeError);
});

test('KEY single set and reset address keys by zero-based KEY_ROW/KEY_COL', () => {
  assert.equal(logical(encodeJ2w68KeyRemap({ row: 0, col: 5, desRow: 3, desCol: 5, keyMem: 1 })),
    byName('key remap KEY_MEM=1 ignored').frames[0]);
  assert.equal(logical(encodeJ2w68KeyReset({ row: 0, col: 5, keyMem: 1 })), byName('key reset KEY_MEM=1').frames[0]);
  for (const layer of [1, 2, 3]) {
    assert.equal(logical(encodeJ2w68KeyRemap({ row: 2, col: 1, desRow: 4, desCol: 5, keyMem: layer - 1 })),
      byName(`key remap layer ${layer}`).frames[0]);
    assert.equal(logical(encodeJ2w68KeyReset({ row: 2, col: 1, keyMem: layer - 1 })), byName(`key reset layer ${layer}`).frames[0]);
  }
  assert.equal(logical(encodeJ2w68KeyDks({ row: 0, col: 5, desRow: 4, desCol: 2, interval: 20, keyMem: 2 })),
    byName('key dks layer 3').frames[0]);
  // claude-j-macro2: reset of (0,6) that leaves two steps in the page total.
  assert.equal(logical(encodeJ2w68KeyReset({ row: 0, col: 6, allStep: 2 })), pad('0803020002000006'));
  // Earlier stock-replayed FN and media records (docs/PROTOCOL.md, Studio replay on hardware).
  assert.equal(logical(encodeJ2w68KeyFn({ row: 0, col: 5 })), pad('08030100000000050301'));
  assert.equal(logical(encodeJ2w68KeyMedia({ row: 0, col: 5, index: 1, data: 2 })), pad('0803010000000005020102'));
});

const keys = { A: { col: 1, row: 3 }, B: { col: 5, row: 4 }, C: { col: 3, row: 4 }, X: { col: 2, row: 4 } };

test('macro header and one-step KEY_SEQ packs match the hardware macro writes', () => {
  const steps = [
    { ...keys.A, down: true, interval: 1 }, { ...keys.A, down: false, interval: 17 },
    { ...keys.C, down: true, interval: 536 }, { ...keys.C, down: false, interval: 10 },
  ];
  const macro = { row: 0, col: 5, allStep: 4, isRoll: 0, isCombo: 1, rollDelay: 30, steps };
  assert.deepEqual(encodeJ2w68Macro(macro).map(logical), byName('macro write layer 1 (0,5)').frames);
  assert.equal(logical(encodeJ2w68MacroHeader(macro)), byName('macro write layer 1 (0,5)').frames[0]);
  // claude-j-macro2: two records; the header carries the page total (6, then 8).
  const first = {
    row: 0, col: 6, allStep: 6, isRoll: 1, isCombo: 0, rollDelay: 45, steps: [
      { ...keys.A, down: true, interval: 10 }, { ...keys.A, down: false, interval: 20 },
      { row: 4, col: 5, down: true, interval: 30 }, { row: 4, col: 5, down: false, interval: 40 },
      { ...keys.C, down: true, interval: 50 }, { ...keys.C, down: false, interval: 60 },
    ],
  };
  const second = { row: 2, col: 1, allStep: 8, isRoll: 0, isCombo: 0, rollDelay: 30, steps: [
    { ...keys.X, down: true, interval: 5 }, { ...keys.X, down: false, interval: 4464 },
  ] };
  const sent = byName('macro write two records layer 1').frames;
  assert.deepEqual(encodeJ2w68Macro(first).map(logical), sent.slice(0, 7));
  assert.equal(logical(encodeJ2w68MacroHeader(second)), sent[7]);
  // The hardware run sent 70000 (0x11170); the firmware kept only the low 16 bits.
  assert.notEqual(logical(encodeJ2w68MacroSteps(second)[1]), sent[9]);
  assert.equal(logical(encodeJ2w68MacroSteps(second)[0]), sent[8]);
  assert.throws(() => encodeJ2w68MacroSteps({ ...second, steps: [{ ...keys.X, down: false, interval: 70000 }] }), RangeError);
});

test('save commands carry the CRC id, layer and the reported four-byte token', () => {
  const page04Token = unhex(programmingTokens['04']);
  assert.equal(logical(encodeJ2w68KeySave(0, unhex(programmingTokens['02']))), pad('08c100af12a43c'));
  assert.equal(logical(encodeJ2w68KeySave(1, page04Token)), pad('08c2013a30568d'));
  assert.equal(logical(encodeJ2w68KeySave(2, page04Token)), pad('08c8023a30568d'));
  assert.equal(logical(encodeJ2w68KeySave(1, 0x8d56303a)), pad('08c2013a30568d'), 'a number is the LE32 token value');
  // MAG token as readJ2w68MagneticState reports it (LE32 of the CRC_INIT reply).
  // CRC_LAYER equals the bank index (claude-o-persist4, claude-r-restart).
  assert.equal(logical(encodeJ2w68MagSave(1, 0x2f8071f0)), pad('08ca01f071802f'));
  assert.equal(logical(encodeJ2w68MagSave(0, unhex('f416c5da'))), pad('08c900f416c5da'));
  assert.equal(logical(encodeJ2w68MagSave(2, 0x11223344)), pad('08cb0244332211'));
  // claude-l-persist3: the measured MixEnter save.
  assert.equal(logical(encodeJ2w68MixEnterSave(unhex('c16f02ef'))), pad('08c500c16f02ef'));
  assert.throws(() => encodeJ2w68MagSave(3, 0), RangeError);
  assert.equal(logical(encodeJ2w68DriverEnd()), pad('08f2'));
  assert.throws(() => encodeJ2w68KeySave(3, page04Token), RangeError);
  assert.throws(() => encodeJ2w68MagSave(0, unhex('f071802f00')), RangeError);
  assert.throws(() => encodeJ2w68MagSave(0, -1), RangeError);
  assert.throws(() => encodeJ2w68MagSave(0, 2 ** 32), RangeError);
});

// claude-c-settings-20261122t190551z/trace.pcap: one-field trials and restores.
const devOriginal = '050000010100010a013700000100';
const devTrials = [
  ['cbkActived', '0802050000010000010a01370000010000000000'],
  ['isWinLock', '0802050000010101010a01370000010000000000'],
  ['wirelessSleep', '0802050000010100000a01370000010000000000'],
  ['sleepDelay', '0802050000010100010b01370000010000000000'],
  ['fastSleep', '0802050000010100010a00370000010000000000'],
  ['fastSleepDelay', '0802050000010100010a01380000010000000000'],
  ['isFnAltSwap', '0802050000010100010a01370100010000000000'],
];

test('DEV sends 13 dev_cfg_t bytes, reports changed fields and gates fps_enhance', () => {
  const preimage = unhex(devOriginal);
  for (const [field, frame] of devTrials) {
    const image = Uint8Array.from(preimage);
    image.set(unhex(frame).subarray(2, 15), 0);
    const encoded = encodeJ2w68DevConfig(image, preimage);
    assert.equal(logical(encoded), frame, field);
    assert.deepEqual(encoded.changed, [field]);
    assert.equal(encoded.reboots, false);
  }
  assert.equal(logical(encodeJ2w68DevConfig(preimage, preimage)), '0802050000010100010a01370000010000000000');
  for (const c of cases.filter(c => c.name.startsWith('dev '))) {
    assert.equal(logical(encodeJ2w68DevConfig(after(c), before(c))), c.frames[0], c.name);
  }
  // claude-d-persist1: fps_enhance 0 -> 1 rebooted the keyboard.
  const fpsOff = unhex('050000010100010a013700000000');
  assert.throws(() => encodeJ2w68DevConfig(preimage, fpsOff), J2w68RebootRequiredError);
  const reboot = encodeJ2w68DevConfig(preimage, fpsOff, { acknowledgeReboot: true });
  assert.equal(logical(reboot), '0802050000010100010a01370000010000000000');
  assert.deepEqual([reboot.changed, reboot.reboots], [['fpsEnhance'], true]);
});

test('DEV gates pfm_mode 0/1 as a reboot and refuses pfm_mode 2 and 3 even when acknowledged', () => {
  // claude-y-pfm-20261123t171153z: pfm_mode 1 -> 0 rebooted like FPS Enhance; 2 made USB drop after every boot.
  const preimage = unhex(devOriginal);
  const beast = Uint8Array.from(preimage);
  beast[3] = 0;
  assert.throws(() => encodeJ2w68DevConfig(beast, preimage), J2w68RebootRequiredError);
  const reboot = encodeJ2w68DevConfig(beast, preimage, { acknowledgeReboot: true });
  assert.equal(logical(reboot), '0802050000000100010a01370000010000000000');
  assert.deepEqual([reboot.changed, reboot.reboots], [['pfmMode'], true]);
  assert.equal(encodeJ2w68DevConfig(preimage, beast, { acknowledgeReboot: true }).reboots, true, 'Beast back to Eye');
  for (const value of [2, 3, 4, 0xff]) {
    const image = Uint8Array.from(preimage);
    image[3] = value;
    assert.throws(() => encodeJ2w68DevConfig(image, preimage, { acknowledgeReboot: true }), RangeError, `pfm_mode ${value}`);
  }
  const balance = Uint8Array.from(preimage);
  balance[3] = 2;
  assert.throws(() => encodeJ2w68DevConfig(balance, preimage, { acknowledgeReboot: true }), /drop off USB/);
  // A keyboard already reporting another value keeps it in unrelated frames (the byte is not changed).
  const win = Uint8Array.from(balance);
  win[5] = 1;
  assert.equal(encodeJ2w68DevConfig(win, balance).reboots, false);
});

test('DEV refuses dev_mode, trans_mode and the untransmitted byte, and validates ranges', () => {
  const preimage = unhex(devOriginal);
  const variant = (offset, value) => { const image = Uint8Array.from(preimage); image[offset] = value; return image; };
  for (const offset of [0, 1, 13]) assert.throws(() => encodeJ2w68DevConfig(variant(offset, preimage[offset] ^ 1), preimage), RangeError);
  assert.equal(encodeJ2w68DevConfig(variant(2, 3), preimage).changed.join(), 'keyLayer', 'key_layer 3 is the Mac layer');
  assert.throws(() => encodeJ2w68DevConfig(variant(2, 4), preimage), RangeError, 'key_layer 4');
  assert.throws(() => encodeJ2w68DevConfig(variant(11, 3), preimage), RangeError, 'mag_cfg_layer 3');
  assert.throws(() => encodeJ2w68DevConfig(variant(5, 2), preimage), RangeError, 'is_win_lock is a flag');
  assert.throws(() => encodeJ2w68DevConfig(preimage.subarray(0, 13), preimage), RangeError);
  assert.throws(() => encodeJ2w68DevConfig(preimage, preimage.subarray(0, 13)), RangeError);
});

test('LIGHT_CFG sends the complete 18-byte image', () => {
  for (const c of cases.filter(c => c.name.startsWith('light_cfg'))) {
    assert.equal(logical(encodeJ2w68LightConfig(after(c))), c.frames[0], c.name);
  }
  assert.throws(() => encodeJ2w68LightConfig(new Uint8Array(17)), RangeError);
});

test('MB preset frames reproduce the per-preset trials and stored-record restorations', () => {
  const s0 = decodeJ2w68MixButtom(unhex(bases.mb));
  for (const light of s0.lights) {
    const trial = {
      mode: light.mode, dir: light.dir ^ 1, isCustomRgb: light.isCustomRgb ^ 1, r: 0x12, g: 0x34, b: 0x56,
      speed1: (light.speed1 + 0x0101) & 0xffff, speed2: (light.speed2 + 0x0203) & 0xffff,
    };
    assert.equal(logical(encodeJ2w68MbPreset(trial)), byName(`mb set ${light.mode}`).frames[0], light.name);
    // A preset request without a patch rewrites the stored record as read from page 0x06.
    assert.equal(hex(predictJ2w68Write({ kind: 'mb', mode: light.mode }, { images: { mb: unhex(bases.mb) } }).frames[0]),
      byName(`mb stored record ${light.mode}`).frames[0]);
  }
  assert.equal(logical(encodeJ2w68MbEq({ mode: 2, backMode: 5, backSpeed: 500, specStyle: 1, mainGain: 0x47, specGains: [1, 2, 3, 4, 5, 6] })),
    byName('mb eq distinctive gains').frames[0]);
  assert.equal(logical(encodeJ2w68MbEq({ mode: 3, backMode: 4, backSpeed: 501, specStyle: 2, mainGain: 0x46, specGains: [0, 0, 0, 0, 0, 0] })),
    byName('mb eq configuration').frames[0]);
  const base = { dir: 0, speed1: 0, speed2: 0, isCustomRgb: 0, r: 0, g: 0, b: 0 };
  for (const mode of [1, 24, 253, 255]) assert.throws(() => encodeJ2w68MbPreset({ ...base, mode }), RangeError, `mode ${mode}`);
  // NONE, ASSOCIATE and DARK carry only the mode (claude-x-gaps-20261123t144133z).
  for (const mode of [0, 13, 254]) assert.equal(logical(encodeJ2w68MbPreset({ ...base, mode })), `0805${mode.toString(16).padStart(2, '0')}`.padEnd(40, '0'));
  assert.throws(() => encodeJ2w68MbPreset({ ...base, mode: 2, isCustomRgb: 2 }), RangeError);
  assert.throws(() => encodeJ2w68MbPreset({ ...base, mode: 2, speed1: 0x10000 }), RangeError);
  assert.throws(() => encodeJ2w68MbEq({ mode: 2, backMode: 5, backSpeed: 500, specStyle: 1, mainGain: 0, specGains: [0] }), RangeError);
});

test('CBK trigger, command and reset frames match the combo trial', () => {
  assert.equal(logical(encodeJ2w68ComboTrigger({ slot: 0, keys: [{ row: 4, col: 1 }, { row: 4, col: 2 }] })), byName('cbk trigger set').frames[0]);
  assert.equal(logical(encodeJ2w68ComboCommand({ slot: 0, keys: [{ row: 3, col: 5 }] })), byName('cbk command set').frames[0]);
  assert.equal(logical(encodeJ2w68ComboReset(0)), byName('cbk reset').frames[0]);
  assert.throws(() => encodeJ2w68ComboReset(10), RangeError);
  assert.throws(() => encodeJ2w68ComboTrigger({ slot: 0, keys: [] }), RangeError);
  assert.throws(() => encodeJ2w68ComboTrigger({ slot: 0, keys: Array(6).fill({ row: 1, col: 0 }) }), RangeError);
  assert.throws(() => encodeJ2w68ComboCommand({ slot: 0, keys: [{ row: 0, col: 5 }] }), RangeError, 'rows are one-based');
  assert.throws(() => encodeJ2w68ComboCommand({ slot: 0, actived: 2, keys: [{ row: 1, col: 5 }] }), RangeError);
});

test('G24_SET sends the raw AirRate value', () => {
  assert.equal(logical(encodeJ2w68G24Speed(4)), byName('g24 speed 4').frames[0]);
  assert.equal(logical(encodeJ2w68G24Speed(1)), byName('g24 speed 1').frames[0]);
  for (const speed of [0, 5, 1.5]) assert.throws(() => encodeJ2w68G24Speed(speed), RangeError);
});

test('KEY encoders reject out-of-range addresses and fields instead of wrapping', () => {
  const remap = { row: 0, col: 5, desRow: 3, desCol: 5 };
  for (const patch of [{ row: 5 }, { row: -1 }, { col: 15 }, { col: 21 }, { desRow: 0 }, { desRow: 6 }, { desCol: 15 },
    { mode: 2 }, { keyMem: 3 }, { row: 0.5 }]) {
    assert.throws(() => encodeJ2w68KeyRemap({ ...remap, ...patch }), RangeError, JSON.stringify(patch));
  }
  for (const interval of [0, 256, 1.5]) assert.throws(() => encodeJ2w68KeyDks({ ...remap, interval }), RangeError);
  assert.throws(() => encodeJ2w68KeyMedia({ row: 0, col: 5, index: 256, data: 0 }), RangeError);
  assert.throws(() => encodeJ2w68KeyMedia({ row: 0, col: 5, index: 1, data: 2, upClear: 2 }), RangeError);
  assert.throws(() => encodeJ2w68KeyFn({ row: 0, col: 5, layerNum: -1 }), RangeError);
  assert.throws(() => encodeJ2w68KeyReset({ row: 0, col: 5, allStep: 0x10000 }), RangeError);
  const macro = { row: 0, col: 5, allStep: 1, isRoll: 0, isCombo: 1, rollDelay: 30, steps: [{ row: 3, col: 1, down: true, interval: 1 }] };
  assert.throws(() => encodeJ2w68MacroHeader({ ...macro, steps: [] }), RangeError);
  assert.throws(() => encodeJ2w68MacroHeader({ ...macro, allStep: 0 }), RangeError, 'the page total includes this record');
  assert.throws(() => encodeJ2w68MacroHeader({ ...macro, isRoll: 2 }), RangeError);
  assert.throws(() => encodeJ2w68MacroSteps({ ...macro, steps: [{ row: 0, col: 1, down: true, interval: 1 }] }), RangeError);
  assert.throws(() => encodeJ2w68MacroSteps({ ...macro, steps: [{ row: 3, col: 1, down: 1, interval: 1 }] }), RangeError);
});

// The manual calibration start and end are the one exception, encoded without arguments in
// protocol/j2w68_calibration.ts (tests/web/calibration.test.mjs); the settings guard still refuses 08 30 and 08 33.
test('no settings encoder exists for calibration, firmware, reset, lag test or apply-to-all, and the guard refuses them', () => {
  for (const name of Object.keys(frames)) {
    assert.doesNotMatch(name, /Factory|Iap|LagTest|MagCal|Calibrat|Model|ApplyToAll|AllSet|AllReset/, name);
  }
  for (const bad of ['08cc', '08dd', '08de', '0830', '0833', '080307', '083107', '0400', '1000']) {
    assert.throws(() => assertJ2w68SettingsFrameAllowed(unhex(bad)), RangeError, bad);
  }
  assert.doesNotThrow(() => assertJ2w68SettingsFrameAllowed(unhex('080301')));
  assert.doesNotThrow(() => assertJ2w68SettingsFrameAllowed(unhex('083101')));
});

// claude-phys7: set frames with key mode 5, 6 or 7 were stored but inert. The guard
// refuses them on its own, whatever builds the frame; the lock bit does not hide the mode.
test('the settings guard refuses KEY set frames with key mode 5 and above', () => {
  const keySet = byte8 => {
    const logical = new Uint8Array(20);
    logical.set([0x08, 0x03, 0x01, 0x00, 0x00, 0x00, 2, 1, byte8]);
    return logical;
  };
  for (const mode of [5, 6, 7, 0x0f, 0x15, 0x17]) {
    assert.throws(() => assertJ2w68SettingsFrameAllowed(keySet(mode)), /key mode \d+: modes 5 and above/, mode.toString(16));
  }
  // Modes 0–4 and the bare lock and unlock frames stay allowed.
  for (const byte8 of [0, 1, 2, 3, 4, 0x10]) assert.doesNotThrow(() => assertJ2w68SettingsFrameAllowed(keySet(byte8)), byte8.toString(16));
  // Byte 8 is only the key mode of a single set: resets and the counter-strafe selectors (SNAP included) pass.
  for (const command of [0x02, 0x09, 0x0a, 0x0b]) {
    const logical = keySet(5);
    logical[2] = command;
    assert.doesNotThrow(() => assertJ2w68SettingsFrameAllowed(logical), command.toString(16));
  }
  // Every KEY set encoder the app uses still passes the guard, with the byte 8 it sends.
  const address = { row: 2, col: 1 };
  const steps = [{ row: 3, col: 1, down: true, interval: 1 }, { row: 3, col: 1, down: false, interval: 1 }];
  for (const [frame, byte8] of [
    [encodeJ2w68KeyRemap({ ...address, desRow: 3, desCol: 2 }), 0],
    [frames.encodeJ2w68KeyMouseRemap({ ...address, mouse: { button: 1, x: 0, y: 0, wheel: 0 } }), 0],
    [frames.encodeJ2w68KeyLock({ ...address, locked: 1 }), 0x10], [frames.encodeJ2w68KeyLock({ ...address, locked: 0 }), 0],
    [encodeJ2w68KeyFn({ ...address, layerNum: 1 }), 3], [encodeJ2w68KeyMedia({ ...address, index: 1, data: 0xe2 }), 2],
    [encodeJ2w68KeyDks({ ...address, desRow: 3, desCol: 2, interval: 20 }), 4],
    [frames.encodeJ2w68KeyDksMouse({ ...address, button: 1, interval: 20 }), 4],
    [encodeJ2w68MacroHeader({ ...address, allStep: 2, isRoll: 0, isCombo: 0, rollDelay: 1, steps }), 1],
  ]) assert.equal(j2w68FrameLogical(frame)[8], byte8);
});


test('counter-strafe selectors are KEY frames 08 03 09 / 0a / 0b carrying the page total in bytes 4–5', async () => {
  const { encodeJ2w68CounterStrafe } = await import('../../protocol/j2w68_frames.ts');
  const { expectJ2w68CounterStrafeAfter, readJ2w68CounterStrafe } = await import('../../protocol/j2w68_expect.ts');
  assert.equal(logical(encodeJ2w68CounterStrafe('wasdDks', 0)), pad('080309'));
  assert.equal(logical(encodeJ2w68CounterStrafe('off', 0)), pad('08030a'));
  assert.equal(logical(encodeJ2w68CounterStrafe('snap', 0)), pad('08030b'));
  // claude-x-cs-allstep2-20261123t181851z: `04 00` (the current total of 4) kept all_step.
  assert.equal(logical(encodeJ2w68CounterStrafe('snap', 4)), pad('08030b000400'));
  assert.throws(() => encodeJ2w68CounterStrafe('socd', 0), RangeError);
  for (const bad of [undefined, -1, 0x10000, 1.5]) assert.throws(() => encodeJ2w68CounterStrafe('off', bad), RangeError, String(bad));
  const page = unhex(bases.programming);
  assert.equal(readJ2w68CounterStrafe(page), 'off');
  const wasd = expectJ2w68CounterStrafeAfter(page, encodeJ2w68CounterStrafe('wasdDks', 0));
  assert.equal(readJ2w68CounterStrafe(wasd), 'wasdDks');
  assert.equal(readJ2w68CounterStrafe(expectJ2w68CounterStrafeAfter(wasd, encodeJ2w68CounterStrafe('snap', 0))), 'mixed');
  assert.deepEqual(expectJ2w68CounterStrafeAfter(wasd, encodeJ2w68CounterStrafe('off', 0)), page);
  const odd = Uint8Array.from(page);
  odd[1096] = 4; // W without S: not a measured marker state
  assert.throws(() => expectJ2w68CounterStrafeAfter(odd, encodeJ2w68CounterStrafe('off', 0)), RangeError);
  // A page with a total of 4: only a selector carrying 4 is predicted, and all_step stays 4.
  const withTotal = Uint8Array.from(page);
  new DataView(withTotal.buffer).setUint32(4, 4, true);
  const kept = expectJ2w68CounterStrafeAfter(withTotal, encodeJ2w68CounterStrafe('snap', 4));
  assert.equal(new DataView(kept.buffer).getUint32(4, true), 4);
  assert.throws(() => expectJ2w68CounterStrafeAfter(withTotal, encodeJ2w68CounterStrafe('snap', 0)), /overwrite all_step/);
});

test('DKS interval to all: byte 19 = 1, and the interval goes to all 75 records of the page (claude-x-dksall)', async () => {
  const { expectJ2w68ProgrammingAfter } = await import('../../protocol/j2w68_expect.ts');
  const frame = encodeJ2w68KeyDks({ row: 0, col: 7, desRow: 1, desCol: 8, interval: 42, intervalToAll: true });
  assert.equal(logical(frame), '08030100000000070400010800000000002a0001');
  assert.equal(logical(encodeJ2w68KeyDks({ row: 0, col: 7, desRow: 1, desCol: 8, interval: 42 })).slice(-2), '00');
  assert.throws(() => encodeJ2w68KeyDks({ row: 0, col: 7, desRow: 1, desCol: 8, interval: 42, intervalToAll: 1 }), RangeError);
  const page = unhex(bases.programming);
  const after = expectJ2w68ProgrammingAfter(page, frame).expected;
  // Key 7: mode 4 and its pair (row 1, column 8); every record: interval 42 (from the default 20).
  const manual = Uint8Array.from(page);
  const target = 8 + 64 * 7;
  manual.set([4], target);
  manual.set([1, 8], target + 53);
  for (let i = 0; i < 75; i++) manual.set([42, 0], 8 + 64 * i + 62);
  assert.deepEqual(after, manual);
  // Byte 19 = 1 on a remap is not a measured frame.
  const remap = logical(encodeJ2w68KeyRemap({ row: 0, col: 7, desRow: 3, desCol: 5 }));
  const bad = unhex(remap.slice(0, -2) + '01');
  const { frameJ2w68Output } = await import('../../protocol/decode_j2w68.ts');
  assert.throws(() => expectJ2w68ProgrammingAfter(page, frameJ2w68Output(bad)), /Byte 19/);
});
