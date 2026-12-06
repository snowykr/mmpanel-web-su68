// Pure J2W68 host→device frame encoders. Nothing here opens a device or sends
// a report; every function returns the masked `{ reportId, data }` shape of
// `frameJ2w68Output`. Ranges are validated and never wrapped.
//
// Frames that would reach calibration, firmware, factory reset, lag test or an
// apply-to-all aggregate cannot be produced here: there is no encoder for them
// and the shared guard refuses their command bytes. The only exception is the
// operator-authorized manual calibration start and end (`08 30 01`, `08 30 02`),
// encoded without arguments in j2w68_calibration.ts; cancel, reset and
// MAG_MODEL stay unencodable.
import { decodeJ2w68Output, frameJ2w68Output } from './decode_j2w68.ts';
import { encodeJ2w68KeyEdit } from './encode_j2w68_edit.ts';
import {
  J2W68_CBK_CMD, J2W68_COLUMNS, J2W68_COMBO_PAIRS, J2W68_COMBO_SLOTS, J2W68_DEV_CFG_FIELDS, J2W68_FORBIDDEN_MASTER_CMD,
  J2W68_FORBIDDEN_SUBTYPE, J2W68_HEAD, J2W68_IMAGE_BYTES, J2W68_KEY_CRC_IDS, J2W68_KEY_MODE, J2W68_MAG_CFG_CMD, J2W68_MAG_CRC_IDS,
  J2W68_MASTER_CMD, J2W68_MB_LIGHTS, J2W68_MB_MODE, J2W68_PROG_CMD, J2W68_ROWS, J2W68_SEQ_CMD, j2w68MbLightOffset,
  j2w68McLightOffset, J2W68_KEY_LOCK_BIT, J2W68_KEY_TYPE, J2W68_ME_CMD, J2W68_ME_UNIFY_ADDRESS, J2W68_RAPID_FIRE_MAX_INTERVAL,
  J2W68_RAPID_FIRE_MIN_INTERVAL, J2W68_REMAP_MODE, J2W68_STEP_TYPE, j2w68MouseActionOf,
  requireJ2w68KeyPosition, type J2w68DevCfgField, type J2w68MouseFields,
} from './j2w68_protocol.ts';

export type J2w68Frame = ReturnType<typeof frameJ2w68Output>;

const forbiddenCommands: readonly number[] = Object.values(J2W68_FORBIDDEN_MASTER_CMD);

// Throws unless `logical` is a MASTER_PROC frame outside the forbidden set.
export function assertJ2w68SettingsFrameAllowed(logical: Uint8Array) {
  if (logical.length < 2 || logical.length > 20 || logical[0] !== J2W68_HEAD.MASTER_PROC) {
    throw new RangeError('Not a J2W68 MASTER_PROC settings frame');
  }
  const command = logical[1];
  if (forbiddenCommands.includes(command)) throw new RangeError('Refusing a calibration, firmware, reset or lag-test command');
  if ((command === J2W68_MASTER_CMD.KEY || command === J2W68_MASTER_CMD.MAG_CFG) && logical[2] === J2W68_FORBIDDEN_SUBTYPE) {
    throw new RangeError('Refusing an apply-to-all aggregate (subtype 7)');
  }
  // KEY single set: byte 8 is (locked << 4) | KEY_MODE. Modes 5 and above (SNAP
  // and the values after it) are stored but inert (claude-phys7-20261124t134449z);
  // SNAP is set only by the counter-strafe selector. Never send one.
  if (command === J2W68_MASTER_CMD.KEY && logical[2] === J2W68_PROG_CMD.PROG_SINGE_SET && ((logical[8] ?? 0) & 0x0f) > J2W68_KEY_MODE.DKS) {
    throw new RangeError(`Refusing a KEY set with key mode ${logical[8] & 0x0f}: modes 5 and above are stored but inert`);
  }
}

function settingsFrame(logical: Uint8Array): J2w68Frame {
  assertJ2w68SettingsFrameAllowed(logical);
  return frameJ2w68Output(logical);
}

// The unmasked 20-byte logical payload of a frame produced here.
export function j2w68FrameLogical(frame: J2w68Frame) {
  return decodeJ2w68Output(frame.reportId, new DataView(frame.data.buffer, frame.data.byteOffset, frame.data.byteLength));
}

function int(name: string, value: number, min: number, max: number) {
  if (!Number.isInteger(value) || value < min || value > max) throw new RangeError(`Invalid ${name}`);
  return value;
}
const u8 = (name: string, value: number) => int(name, value, 0, 0xff);
const u16 = (name: string, value: number) => int(name, value, 0, 0xffff);
const flag = (name: string, value: number) => int(name, value, 0, 1);
const desRow = (value: number) => int('one-based destination row', value, 1, J2W68_ROWS);
const desCol = (value: number) => int('zero-based destination column', value, 0, J2W68_COLUMNS - 1);
const layerIndex = (name: string, value: number) => int(name, value, 0, 2);

function writeU16(logical: Uint8Array, offset: number, value: number) {
  logical[offset] = value & 0xff;
  logical[offset + 1] = value >> 8;
}

// ---------------------------------------------------------------------------
// MAG_CFG (`08 31 01`): one mag_key_cfg_t. Byte 3 selects the target bank
// (0 = M1, 1 = M2, 2 = M3) independently of the active bank; verified on the
// Space record for all three banks, active and inactive.
export const encodeJ2w68MagSingleSet: typeof encodeJ2w68KeyEdit = encodeJ2w68KeyEdit;

// MAG_CFG single reset (`08 31 02 <bank> <row> <col>`, nothing after byte 5):
// the stock "reset" of one key (claude-m-subcommands-20261122t194424z, M3 Space,
// receipt `00 c9` with M1 active). It is not a restoration: it writes the
// firmware default record (see expectJ2w68MagBankAfter).
export function encodeJ2w68MagSingleReset(bank: 0 | 1 | 2, row: number, col: number) {
  requireJ2w68KeyPosition(row, col);
  return settingsFrame(Uint8Array.of(J2W68_HEAD.MASTER_PROC, J2W68_MASTER_CMD.MAG_CFG, J2W68_MAG_CFG_CMD.SINGLE_RESET,
    layerIndex('magnetic bank', bank), row, col));
}

// ---------------------------------------------------------------------------
// KEY (`08 03`). The source key is (KEY_ROW, KEY_COL), both zero-based. KEY_MEM
// (byte 3) is ignored by firmware 1.5.7: the active dev_cfg_t.key_layer picks
// the page. It defaults to 0; stock writes the layer index there.
// `allStep` (KEY_ALL_STEP, bytes 4–5) is the page's total macro step count.
// Every KEY frame except the bare lock toggle stores bytes 4–5 into the active
// page's all_step (the sibling-firmware `08 03` handler; on the SU68 measured
// for sets, resets and the counter-strafe selectors, claude-x-cs-allstep-
// 20261123t181817z). A caller that builds from a fresh page therefore passes
// that page's current total (or the remaining total after a reset or a set
// over a macro); 0 on a layer that holds macros destroys its total.

type KeyAddress = { row: number; col: number; keyMem?: number; allStep?: number };

function keyFrame(command: number, { row, col, keyMem = 0, allStep = 0 }: KeyAddress) {
  requireJ2w68KeyPosition(row, col);
  const logical = new Uint8Array(20);
  logical.set([J2W68_HEAD.MASTER_PROC, J2W68_MASTER_CMD.KEY, command, layerIndex('KEY_MEM', keyMem)]);
  writeU16(logical, 4, u16('KEY_ALL_STEP', allStep));
  logical[6] = row;
  logical[7] = col;
  return logical;
}

// MOD: bind the key to the key at (desRow one-based, desCol zero-based).
// `mode` is the raw mod.mode byte (MODE, frame byte 16); stock remaps send 1,
// and 2 (rapid fire, stock "IsHot") with `interval` (LE16 at 17, mod.interval).
// DES_ROW 4 / DES_COL 0 is the physical left Shift position, not a special slot.
// Byte 8 carries the lock bit 0: the record must be unlocked (J2W68_KEY_LOCK_BIT).
export type J2w68KeyRemap = KeyAddress & { desRow: number; desCol: number; mode?: 0 | 1 | 2; interval?: number };

function remapMode(mode: number, interval: number) {
  int('remap mode', mode, 0, 2);
  if (mode === J2W68_REMAP_MODE.RAPID_FIRE) int('rapid-fire interval', interval, J2W68_RAPID_FIRE_MIN_INTERVAL, J2W68_RAPID_FIRE_MAX_INTERVAL);
  else if (interval !== 0) throw new RangeError('Only a rapid-fire remap (mode 2) carries an interval');
}

export function encodeJ2w68KeyRemap({ desRow: row1, desCol: col0, mode = 1, interval = 0, ...address }: J2w68KeyRemap) {
  remapMode(mode, interval);
  const logical = keyFrame(J2W68_PROG_CMD.PROG_SINGE_SET, address);
  logical[8] = J2W68_KEY_MODE.MOD;
  logical[9] = J2W68_KEY_TYPE.KEY;
  logical[10] = desRow(row1);
  logical[11] = desCol(col0);
  logical[16] = mode;
  writeU16(logical, 17, interval);
  return settingsFrame(logical);
}

// The mouse fields of KEY_TYPE 1 (frame bytes 10–15, the same layout for MOD
// and DKS): exactly one stock target (J2W68_MOUSE_ACTIONS), the rest zero.
function writeMouse(logical: Uint8Array, fields: J2w68MouseFields) {
  if (j2w68MouseActionOf({ ...fields, x: fields.x & 0xffff, y: fields.y & 0xffff }) === null) {
    throw new RangeError('Not a stock mouse target (button 1/2/4, wheel 1/ff or a ±8 move)');
  }
  logical[9] = J2W68_KEY_TYPE.MOUSE;
  logical[10] = fields.button;
  writeU16(logical, 11, fields.x & 0xffff);
  writeU16(logical, 13, fields.y & 0xffff);
  logical[15] = fields.wheel;
}

// MOD with KEY_TYPE 1: a mouse target (claude-x-key2-20261123t150743z: left
// click → type 1, ms_button 1, mode 1; wheel up; move up y −8). Every frame
// rewrites all four mouse fields; the type-0 target row/column stay as they are.
export type J2w68KeyMouseRemap = KeyAddress & { mouse: J2w68MouseFields; mode?: 1 | 2; interval?: number };

export function encodeJ2w68KeyMouseRemap({ mouse, mode = 1, interval = 0, ...address }: J2w68KeyMouseRemap) {
  if (mode !== 1 && mode !== 2) throw new RangeError('A mouse remap uses mode 1 or 2 (rapid fire)');
  remapMode(mode, interval);
  const logical = keyFrame(J2W68_PROG_CMD.PROG_SINGE_SET, address);
  logical[8] = J2W68_KEY_MODE.MOD;
  writeMouse(logical, mouse);
  logical[16] = mode;
  writeU16(logical, 17, interval);
  return settingsFrame(logical);
}

// LOCK (stock "disable", 禁用): byte 8 = locked << 4 and nothing from byte 9 on.
// A frame whose lock bit differs from the record's changes only key_t.locked
// (claude-x-key2, both directions). Physical effect not observed.
export type J2w68KeyLock = KeyAddress & { locked: 0 | 1 };

export function encodeJ2w68KeyLock({ locked, ...address }: J2w68KeyLock) {
  const logical = keyFrame(J2W68_PROG_CMD.PROG_SINGE_SET, address);
  logical[8] = flag('key lock flag', locked) ? J2W68_KEY_LOCK_BIT : 0;
  return settingsFrame(logical);
}

// FN: KEY_MODE 3 with LAYER_NUM at byte 9. Stock sends 1. A complete-page
// effect of LAYER_NUM (layer_key_t.layer_num) has not been measured.
export type J2w68KeyFn = KeyAddress & { layerNum?: number };

export function encodeJ2w68KeyFn({ layerNum = 1, ...address }: J2w68KeyFn) {
  const logical = keyFrame(J2W68_PROG_CMD.PROG_SINGE_SET, address);
  logical[8] = J2W68_KEY_MODE.FN;
  logical[9] = u8('FN layer number', layerNum);
  return settingsFrame(logical);
}

// MEDIA: KEY_MODE 2 with media_key_t { index, data } at bytes 9 and 10
// (MEIDA_BYTE, MEIDA_DATA) and MEIDA_UP_CLEAR at byte 11 (stock sends 0).
export type J2w68KeyMedia = KeyAddress & { index: number; data: number; upClear?: number };

export function encodeJ2w68KeyMedia({ index, data, upClear = 0, ...address }: J2w68KeyMedia) {
  const logical = keyFrame(J2W68_PROG_CMD.PROG_SINGE_SET, address);
  logical[8] = J2W68_KEY_MODE.MEDIA;
  logical[9] = u8('media index', index);
  logical[10] = u8('media data', data);
  logical[11] = flag('media up-clear flag', upClear);
  return settingsFrame(logical);
}

// DKS: KEY_MODE 4; the trigger (desRow one-based, desCol zero-based) lands in
// dks_key_t.key_row/key_col and KEY_DKS_INTERVAL (LE16 at 17) in dks.interval.
// KEY_DKS_INTERVAL_TO_ALL (byte 19) is 1 only with `intervalToAll`, as stock
// MMPanel sends its DKS "apply to all": the target takes the DKS assignment and
// every one of the 75 records of the active page takes dks.interval (record
// +62, LE16) (claude-x-dksall-20261123t181930z, interval 42 on layer 1).
export type J2w68KeyDks = KeyAddress & { desRow: number; desCol: number; interval: number; intervalToAll?: boolean };

export function encodeJ2w68KeyDks({ desRow: row1, desCol: col0, interval, intervalToAll = false, ...address }: J2w68KeyDks) {
  if (typeof intervalToAll !== 'boolean') throw new RangeError('intervalToAll must be true or false');
  const logical = keyFrame(J2W68_PROG_CMD.PROG_SINGE_SET, address);
  logical[8] = J2W68_KEY_MODE.DKS;
  logical[10] = desRow(row1);
  logical[11] = desCol(col0);
  writeU16(logical, 17, int('DKS interval', interval, 1, 0xff));
  logical[19] = intervalToAll ? 1 : 0;
  return settingsFrame(logical);
}

// DKS with KEY_TYPE 1 and a mouse button (claude-x-key2: DKS mouse left →
// dks type 1, dks ms_button 1; the DKS pair row/column stay as they are).
// The stock DKS mouse method stores the same codes as the remap; Studio offers
// the three buttons only.
export type J2w68KeyDksMouse = KeyAddress & { button: 1 | 2 | 4; interval: number };

export function encodeJ2w68KeyDksMouse({ button, interval, ...address }: J2w68KeyDksMouse) {
  if (button !== 1 && button !== 2 && button !== 4) throw new RangeError('A DKS mouse target is button 1, 2 or 4');
  const logical = keyFrame(J2W68_PROG_CMD.PROG_SINGE_SET, address);
  logical[8] = J2W68_KEY_MODE.DKS;
  writeMouse(logical, { button, x: 0, y: 0, wheel: 0 });
  writeU16(logical, 17, int('DKS interval', interval, 1, 0xff));
  return settingsFrame(logical);
}

// PROG_SINGE_RESET: restores the key_t to its factory default except the six
// macro words. `allStep` is the page's total macro step count that remains
// after the reset (stock ResetKey writes it at bytes 4–5).
export type J2w68KeyReset = KeyAddress;

export function encodeJ2w68KeyReset(address: J2w68KeyReset) {
  return settingsFrame(keyFrame(J2W68_PROG_CMD.PROG_SINGE_RESET, address));
}

// Counter-strafe selectors: the bare KEY frames WASD_DKS_SET_ON (`08 03 09`),
// WASD_DKS_SNAP_SET_OFF (`08 03 0a`) and SNAP_TAB_SET_ON (`08 03 0b`), measured
// with Programming layer 3 active (page 0x13); see expectJ2w68CounterStrafeAfter.
// Like every KEY frame they store bytes 4–5 into the active page's all_step:
// with zeros there (as stock MMPanel and Studio before this fix sent them) a
// layer-3 page holding a 4-step macro lost its total (4 → 0,
// claude-x-cs-allstep-20261123t181817z); with the current total (`04 00`) only
// the markers changed (claude-x-cs-allstep2-20261123t181851z). `allStep` is
// therefore required: the active page's current total from a fresh preimage.
export type J2w68CounterStrafeMode = 'off' | 'wasdDks' | 'snap';
const counterStrafeCommands: Record<J2w68CounterStrafeMode, number> = {
  off: J2W68_PROG_CMD.WASD_DKS_SNAP_SET_OFF, wasdDks: J2W68_PROG_CMD.WASD_DKS_SET_ON, snap: J2W68_PROG_CMD.SNAP_TAB_SET_ON,
};

export function encodeJ2w68CounterStrafe(mode: J2w68CounterStrafeMode, allStep: number) {
  const command = Object.hasOwn(counterStrafeCommands, mode) ? counterStrafeCommands[mode] : undefined;
  if (command === undefined) throw new RangeError('Unknown counter-strafe mode');
  const logical = new Uint8Array(20);
  logical.set([J2W68_HEAD.MASTER_PROC, J2W68_MASTER_CMD.KEY, command]);
  writeU16(logical, 4, u16('KEY_ALL_STEP (the page\'s current macro step total)', allStep));
  return settingsFrame(logical);
}

// ---------------------------------------------------------------------------
// Macro: one KEY header with KEY_MODE = PROG, then one KEY_SEQ pack per step.
// `allStep` is the page's new total step count including this record's steps.
// Steps address keys by one-based row and zero-based column. The firmware
// stores a 16-bit interval, so wider values are refused rather than truncated.

// A step with `button` (1, 2 or 4) is a mouse step: STEP_TYPE 1, the button at
// byte 17, byte 18 not written; `row` and `col` are then 0 (claude-x-mstep-20261123t150848z).
export type J2w68MacroStep = { row: number; col: number; down: boolean; interval: number; button?: 1 | 2 | 4 };

export const isJ2w68MouseStep = (step: { button?: number }) => step.button !== undefined && step.button !== 0;
export type J2w68Macro = KeyAddress & {
  allStep: number; isRoll: 0 | 1; isCombo: 0 | 1; rollDelay: number; steps: readonly J2w68MacroStep[];
};

export function encodeJ2w68MacroHeader({ allStep, isRoll, isCombo, rollDelay, steps, ...address }: J2w68Macro) {
  const count = int('macro step count', steps.length, 1, 0xffff);
  const logical = keyFrame(J2W68_PROG_CMD.PROG_SINGE_SET,
    { ...address, allStep: int('macro total step count', allStep, count, 0xffff) });
  logical[8] = J2W68_KEY_MODE.PROG;
  writeU16(logical, 9, count);
  logical[11] = flag('macro roll flag', isRoll);
  logical[12] = flag('macro combo flag', isCombo);
  writeU16(logical, 13, u16('macro roll delay', rollDelay));
  return settingsFrame(logical);
}

export function encodeJ2w68MacroSteps({ row, col, steps }: Pick<J2w68Macro, 'row' | 'col' | 'steps'>) {
  requireJ2w68KeyPosition(row, col);
  const count = int('macro step count', steps.length, 1, 0xffff);
  return steps.map((step, index) => {
    const logical = new Uint8Array(20);
    logical.set([J2W68_HEAD.MASTER_PROC, J2W68_MASTER_CMD.KEY_SEQ, J2W68_SEQ_CMD.SET]);
    writeU16(logical, 3, count); // ALL_PACK_CNT
    writeU16(logical, 5, index); // CUR_PACK_NUM, zero-based
    logical[7] = 1; // LAST_PACK_STEP: one step per pack
    logical[8] = col; // KEY_COL precedes KEY_ROW in this frame
    logical[9] = row;
    writeU16(logical, 10, count); // ALL_STEP: this record's step count
    writeU16(logical, 12, u16('macro step interval', step.interval)); // LE32 field, bytes 14–15 stay 0
    if (isJ2w68MouseStep(step)) {
      if (step.button !== 1 && step.button !== 2 && step.button !== 4) throw new RangeError('A mouse step uses button 1, 2 or 4');
      if (step.row !== 0 || step.col !== 0) throw new RangeError('A mouse step has row and column 0');
      logical[16] = J2W68_STEP_TYPE.MOUSE;
      logical[17] = step.button; // STEP_MOUSE shares byte 17 with STEP_COL; byte 18 stays 0
    } else {
      logical[16] = J2W68_STEP_TYPE.KEY;
      logical[17] = desCol(step.col);
      logical[18] = desRow(step.row);
    }
    if (typeof step.down !== 'boolean') throw new RangeError('Invalid macro step state');
    logical[19] = step.down ? 1 : 0;
    return settingsFrame(logical);
  });
}

export function encodeJ2w68Macro(macro: J2w68Macro) {
  return [encodeJ2w68MacroHeader(macro), ...encodeJ2w68MacroSteps(macro)];
}

// ---------------------------------------------------------------------------
// Save commands: `08 <crc id> <layer> <token LE32>`. The command id selects the
// table written to flash; CRC_LAYER (byte 2) selects whose token slot receives
// the value, by index. A mismatched pair (for example `08 ca 00`) stores the
// token in another table's slot, so each encoder derives CRC_LAYER from the
// same index as the command id: a mismatched pair cannot be produced.
// Verified on firmware 1.5.7 across a restart: KEY c1 00 / c2 01 / c8 02, MAG
// c9 00 / ca 01 / cb 02, ME c5 00. A token different from the stored one is
// accepted and persists. The token is the opaque crc_value (Programming and
// MixEnter page bytes 0–3, or the bank's *_CRC_INIT reply bytes 8–11); a number
// is taken as that LE32 value. Each save is answered by SAVE_END after ~615 ms
// (KEY), ~340 ms (ME) or ~175 ms (MAG).

export type J2w68Token = Uint8Array | number;

function tokenBytes(token: J2w68Token) {
  if (token instanceof Uint8Array) {
    if (token.length !== 4) throw new RangeError('A J2W68 token is exactly four bytes');
    return Uint8Array.from(token);
  }
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, int('token', token, 0, 0xffffffff), true);
  return bytes;
}

function saveFrame(command: number, layer: number, token: J2w68Token) {
  const logical = new Uint8Array(20);
  logical.set([J2W68_HEAD.MASTER_PROC, command, layer]);
  logical.set(tokenBytes(token), 3);
  return settingsFrame(logical);
}

// KEY_M1/M2/M3_CRC for Programming layer 0, 1 or 2 (pages 0x02, 0x04, 0x13).
export function encodeJ2w68KeySave(layer: 0 | 1 | 2, token: J2w68Token) {
  return saveFrame(J2W68_KEY_CRC_IDS[layerIndex('Programming layer', layer)], layer, token);
}

// MAG_CFG_M1/M2/M3_CRC for bank 0, 1 or 2, with CRC_LAYER equal to the bank.
export function encodeJ2w68MagSave(bank: 0 | 1 | 2, token: J2w68Token) {
  return saveFrame(J2W68_MAG_CRC_IDS[layerIndex('magnetic bank', bank)], bank, token);
}

// ME_CRC (`08 c5 00`): saves the MixEnter table (page 0x08).
export function encodeJ2w68MixEnterSave(token: J2w68Token) {
  return saveFrame(J2W68_MASTER_CMD.ME_CRC, 0, token);
}

// DRIVER_ED (`08 f2`): saves DEV, LIGHT_CFG, MB, MC and MT (SAVE_END after
// ~200–370 ms). It does not save KEY, MAG or ME tables.
export function encodeJ2w68DriverEnd() {
  return settingsFrame(Uint8Array.of(J2W68_HEAD.MASTER_PROC, J2W68_MASTER_CMD.DRIVER_ED));
}

// ---------------------------------------------------------------------------
// DEV (`08 02`): bytes 2–14 are dev_cfg_t bytes 0–12; the unnamed byte 13 is
// not sent. dev_mode and trans_mode must equal the preimage. A changed
// fps_enhance or pfm_mode makes the keyboard save DEV, drop off USB ~180 ms
// later and re-enumerate (claude-y-fps-20261123t074257z,
// claude-y-pfm-20261123t171153z), so either is refused unless
// `acknowledgeReboot` is set, and the result always reports `reboots`.
// pfm_mode may change only to 0 (Beast) or 1 (Eye): 2 (Balance) made the wired
// SU68 drop off USB again after every boot until the original DEV image was
// sent in a brief enumeration window, and 3 (Energy) was never tried.

const frozenDevFields: readonly J2w68DevCfgField[] = ['devMode', 'transMode'];
export const J2W68_REBOOT_DEV_FIELDS = ['fpsEnhance', 'pfmMode'] as const satisfies readonly J2w68DevCfgField[];
export type J2w68RebootDevField = typeof J2W68_REBOOT_DEV_FIELDS[number];
const devFlagFields: readonly J2w68DevCfgField[] = [
  'cbkActived', 'isWinLock', 'wirelessSleep', 'fastSleep', 'isFnAltSwap', 'fpsEnhance',
];

// Why a pfm_mode value is never sent (null for the two offered values).
export function j2w68PfmModeRefusal(value: number) {
  if (value === 0 || value === 1) return null;
  if (value === 2) return 'pfm_mode 2 (Balance) is never sent: on the wired SU68 it was saved in flash and made the keyboard drop off USB again after every boot (claude-y-pfm-20261123t171153z).';
  if (value === 3) return 'pfm_mode 3 (Energy) is never sent: it was not tried after pfm_mode 2 made the wired SU68 drop off USB repeatedly.';
  return `pfm_mode ${value} is not a stock performance mode.`;
}

export class J2w68RebootRequiredError extends Error {
  constructor() {
    super('Changing fps_enhance or pfm_mode reboots the keyboard; pass acknowledgeReboot to encode it.');
    this.name = 'J2w68RebootRequiredError';
  }
}

export function encodeJ2w68DevConfig(
  image: Uint8Array, preimage: Uint8Array, { acknowledgeReboot = false }: { acknowledgeReboot?: boolean } = {},
) {
  for (const candidate of [image, preimage]) {
    if (!(candidate instanceof Uint8Array) || candidate.length !== J2W68_IMAGE_BYTES.DEV_INIT) {
      throw new RangeError('DEV requires complete 14-byte dev_cfg_t images');
    }
  }
  const changed: J2w68DevCfgField[] = [];
  J2W68_DEV_CFG_FIELDS.forEach((name, i) => {
    u8(name, image[i]);
    if (image[i] !== preimage[i]) changed.push(name);
  });
  const frozen = changed.filter(name => frozenDevFields.includes(name));
  if (frozen.length) throw new RangeError(`Refusing to change ${frozen.join(', ')}`);
  if (changed.includes('reserved')) throw new RangeError('dev_cfg_t byte 13 is not transmitted and cannot change');
  if (changed.includes('pfmMode')) {
    const refusal = j2w68PfmModeRefusal(image[3]);
    if (refusal) throw new RangeError(refusal);
  }
  J2W68_DEV_CFG_FIELDS.forEach((name, i) => { if (devFlagFields.includes(name)) flag(name, image[i]); });
  // key_layer 3 is the firmware's Mac layer (Fn + RAlt + M), measured 2026-12-05.
  int('key_layer', image[2], 0, 3);
  layerIndex('mag_cfg_layer', image[11]);
  const reboots = changed.some(name => (J2W68_REBOOT_DEV_FIELDS as readonly string[]).includes(name));
  if (reboots && !acknowledgeReboot) throw new J2w68RebootRequiredError();
  const logical = new Uint8Array(20);
  logical.set([J2W68_HEAD.MASTER_PROC, J2W68_MASTER_CMD.DEV]);
  logical.set(image.subarray(0, 13), 2);
  return { ...settingsFrame(logical), changed, reboots };
}

// ---------------------------------------------------------------------------
// LIGHT_CFG (`08 11`): the 18-byte light_cfg_t image at bytes 2–19. Every byte
// was verified to land alone at page 0x11[i - 2]. Not persistent without DRIVER_ED.
export function encodeJ2w68LightConfig(image: Uint8Array) {
  if (!(image instanceof Uint8Array) || image.length !== J2W68_IMAGE_BYTES.LIGHT_CFG) {
    throw new RangeError('LIGHT_CFG requires a complete 18-byte light_cfg_t image');
  }
  const logical = new Uint8Array(20);
  logical.set([J2W68_HEAD.MASTER_PROC, J2W68_MASTER_CMD.LIGHT_CFG]);
  logical.set(image, 2);
  return settingsFrame(logical);
}

// ---------------------------------------------------------------------------
// MB (`08 05`): activates a preset and stores some of its fields (see
// J2W68_MB_STORED_FIELDS in j2w68_expect.ts). NONE, ASSOCIATE and DARK are
// not encoded. Not persistent without DRIVER_ED.

export type J2w68MbPreset = {
  mode: number; dir: number; speed1: number; speed2: number; isCustomRgb: number; r: number; g: number; b: number;
};
const presetModes: readonly number[] = J2W68_MB_LIGHTS.map(light => light.mode);
// NONE, ASSOCIATE and DARK have no mb_light record: the frame changes only the
// active preset byte (claude-x-gaps-20261123t144133z). Their other bytes are sent as 0.
export const J2W68_MB_MODE_ONLY: readonly number[] = [J2W68_MB_MODE.NONE, J2W68_MB_MODE.ASSOCIATE, J2W68_MB_MODE.DARK];

export function encodeJ2w68MbPreset({ mode, dir, speed1, speed2, isCustomRgb, r, g, b }: J2w68MbPreset) {
  if (!presetModes.includes(mode) && !J2W68_MB_MODE_ONLY.includes(mode)) throw new RangeError('Unknown or unencodable MB preset');
  const logical = new Uint8Array(20);
  logical.set([J2W68_HEAD.MASTER_PROC, J2W68_MASTER_CMD.MB, mode, u8('direction', dir)]);
  writeU16(logical, 4, u16('speed1', speed1));
  writeU16(logical, 6, u16('speed2', speed2));
  logical.set([flag('custom RGB flag', isCustomRgb), u8('red', r), u8('green', g), u8('blue', b)], 8);
  return settingsFrame(logical);
}

// The frame that writes a preset's stored record back as read from page 0x06.
// Hardware: this restored every one of the 21 records and activated the preset.
export function encodeJ2w68MbPresetFromPage(page: Uint8Array, mode: number) {
  if (!(page instanceof Uint8Array) || page.length !== J2W68_IMAGE_BYTES.MB) {
    throw new RangeError('MB restoration requires a complete 218-byte page 0x06');
  }
  const o = j2w68MbLightOffset(mode);
  const view = new DataView(page.buffer, page.byteOffset, page.byteLength);
  return encodeJ2w68MbPreset({
    mode, dir: page[o], isCustomRgb: page[o + 2], r: page[o + 3], g: page[o + 4], b: page[o + 5],
    speed1: view.getUint16(o + 6, true), speed2: view.getUint16(o + 8, true),
  });
}

// EQ variant (MODE 1). back_speed and spec_style ride in the SPEED1/SPEED2
// positions; the main and six spectrum gains are sent but no readable page
// reflects them, so they cannot be verified or restored from the device.
export type J2w68MbEq = {
  mode: number; backMode: number; backSpeed: number; specStyle: number; mainGain: number; specGains: readonly number[];
};

export function encodeJ2w68MbEq({ mode, backMode, backSpeed, specStyle, mainGain, specGains }: J2w68MbEq) {
  if (!Array.isArray(specGains) || specGains.length !== 6) throw new RangeError('EQ requires six spectrum gains');
  const logical = new Uint8Array(20);
  logical.set([J2W68_HEAD.MASTER_PROC, J2W68_MASTER_CMD.MB, J2W68_MB_MODE.EQ, 0]);
  writeU16(logical, 4, u16('EQ back speed', backSpeed));
  writeU16(logical, 6, u16('EQ spectrum style', specStyle));
  logical.set([u8('EQ mode', mode), u8('EQ back mode', backMode), u8('EQ main gain', mainGain)], 8);
  logical.set(specGains.map((gain, i) => u8(`EQ spectrum gain ${i}`, gain)), 11);
  return settingsFrame(logical);
}

// ---------------------------------------------------------------------------
// MC (`08 0b 00`): MixCircle. Activates `mode` (page 0x09[0]) and stores some of
// that mode's mc_light fields (J2W68_MC_STORED_FIELDS in j2w68_expect.ts).
// Frame: mode at 3, speed1 LE16 at 4, speed2 LE16 at 6, custom, r, g, b at 8–11.
// Not persistent without DRIVER_ED.

export type J2w68McMode = {
  mode: number; speed1: number; speed2: number; isCustomRgb: number; r: number; g: number; b: number;
};

// Modes 0, 14 and 15 have no mc_light record: the frame changes only the mode
// byte (claude-x-gaps2-20261123t144238z).
export const J2W68_MC_MODE_ONLY: readonly number[] = [0, 14, 15];

export function encodeJ2w68McMode({ mode, speed1, speed2, isCustomRgb, r, g, b }: J2w68McMode) {
  if (!J2W68_MC_MODE_ONLY.includes(mode)) j2w68McLightOffset(mode);
  const logical = new Uint8Array(20);
  logical.set([J2W68_HEAD.MASTER_PROC, J2W68_MASTER_CMD.MC, 0, mode]);
  writeU16(logical, 4, u16('speed1', speed1));
  writeU16(logical, 6, u16('speed2', speed2));
  logical.set([flag('custom RGB flag', isCustomRgb), u8('red', r), u8('green', g), u8('blue', b)], 8);
  return settingsFrame(logical);
}

// The frame that writes a mode's mc_light record back as read from page 0x09.
export function encodeJ2w68McModeFromPage(page: Uint8Array, mode: number) {
  if (!(page instanceof Uint8Array) || page.length !== J2W68_IMAGE_BYTES.MC) {
    throw new RangeError('MC restoration requires a complete 106-byte page 0x09');
  }
  const o = j2w68McLightOffset(mode);
  const view = new DataView(page.buffer, page.byteOffset, page.byteLength);
  return encodeJ2w68McMode({
    mode, isCustomRgb: page[o], r: page[o + 1], g: page[o + 2], b: page[o + 3],
    speed1: view.getUint16(o + 4, true), speed2: view.getUint16(o + 6, true),
  });
}

// ---------------------------------------------------------------------------
// MT (`08 08 01 <col> <row> <actived> <mode> <a> <r> <g> <b>`): one MixTop record
// (single set; the all-data start 7 is not encoded). No reply frame. actived is
// 0, 1 or ff (ff resets both colours). ME (`08 09 01 00 00 <col> <row> <locked>
// <mode> <follow> <custom> <r> <g> <b>`): one MixEnter record, answered by a
// `00 c5` receipt. Columns and rows are zero-based; the tables are column-major
// (record col × 5 + row). Which fields a frame stores is in j2w68_expect.ts.
// MT and MC/MB are saved by DRIVER_ED, ME by ME_CRC.

export type J2w68MixTopFrame = { row: number; col: number; actived: number; mode: number; a: number; r: number; g: number; b: number };

export function encodeJ2w68MixTop({ row, col, actived, mode, a, r, g, b }: J2w68MixTopFrame) {
  requireJ2w68KeyPosition(row, col);
  if (actived !== 0 && actived !== 1 && actived !== 0xff) throw new RangeError('Invalid MixTop actived byte (0, 1 or ff)');
  const logical = new Uint8Array(20);
  logical.set([J2W68_HEAD.MASTER_PROC, J2W68_MASTER_CMD.MT, 0x01, col, row, actived, u8('MixTop mode', mode),
    u8('alpha', a), u8('red', r), u8('green', g), u8('blue', b)]);
  return settingsFrame(logical);
}

export type J2w68MixEnterFrame = {
  row: number; col: number; locked: number; mode: number; follow?: number; custom: number; r: number; g: number; b: number;
};

export function encodeJ2w68MixEnter({ row, col, locked, mode, follow = 0, custom, r, g, b }: J2w68MixEnterFrame) {
  requireJ2w68KeyPosition(row, col);
  const logical = new Uint8Array(20);
  logical.set([J2W68_HEAD.MASTER_PROC, J2W68_MASTER_CMD.ME, J2W68_ME_CMD.SET, 0, 0, col, row, flag('MixEnter locked flag', locked),
    u8('MixEnter mode', mode), u8('MixEnter follow byte', follow), flag('MixEnter custom RGB flag', custom),
    u8('red', r), u8('green', g), u8('blue', b)]);
  return settingsFrame(logical);
}

// The unify header of page 0x08 (stock "all keys", 全部按键): column and row
// ff ff. claude-x-me2-20261123t145756z: mode → [6], custom → [7], R,G,B →
// [8..11), all as sent (modes 4 and 2); the locked byte is sent as 0 (stock
// skips it for ff ff). LIGHT_CFG enter_unify selects the header effect for all
// keys (static; physical effect not observed). Modes 1–4 (stock me_mode_t).
export type J2w68MixEnterUnify = { mode: number; custom: number; r: number; g: number; b: number };

export function encodeJ2w68MixEnterUnify({ mode, custom, r, g, b }: J2w68MixEnterUnify) {
  const logical = new Uint8Array(20);
  logical.set([J2W68_HEAD.MASTER_PROC, J2W68_MASTER_CMD.ME, J2W68_ME_CMD.SET, 0, 0, J2W68_ME_UNIFY_ADDRESS, J2W68_ME_UNIFY_ADDRESS, 0,
    int('MixEnter unify mode', mode, 1, 4), 0, flag('MixEnter unify custom RGB flag', custom), u8('red', r), u8('green', g), u8('blue', b)]);
  return settingsFrame(logical);
}

// RESET (cmd 2, `08 09 02 00 00 <col> <row>`): the key's record returns to
// locked 0, mode 1, custom 0, R,G,B ff 00 ff (also unlocking it in one frame);
// with `header` the unify header returns to mode 1, R,G,B ff 00 ff
// (claude-x-me2-20261123t145756z).
export function encodeJ2w68MixEnterReset(at: { row: number; col: number } | 'header') {
  const logical = new Uint8Array(20);
  let col: number = J2W68_ME_UNIFY_ADDRESS;
  let row: number = J2W68_ME_UNIFY_ADDRESS;
  if (at !== 'header') {
    requireJ2w68KeyPosition(at.row, at.col);
    ({ row, col } = at);
  }
  logical.set([J2W68_HEAD.MASTER_PROC, J2W68_MASTER_CMD.ME, J2W68_ME_CMD.RESET, 0, 0, col, row]);
  return settingsFrame(logical);
}

// ---------------------------------------------------------------------------
// CBK (`08 0d`): Combo slot 0–9. Keys use one-based row and zero-based column;
// unused pairs are sent as ff ff. Each command is answered by SAVE_END after
// ~170 ms. The physical effect of a combo has not been tested.

export type J2w68ComboKey = { row: number; col: number };
export type J2w68ComboSet = { slot: number; actived?: 0 | 1; keys: readonly J2w68ComboKey[] };

function comboFrame(command: number, { slot, actived = 1, keys }: J2w68ComboSet) {
  if (!Array.isArray(keys) || keys.length < 1 || keys.length > J2W68_COMBO_PAIRS) {
    throw new RangeError('A combo frame carries one to five keys');
  }
  const logical = new Uint8Array(20);
  logical.set([J2W68_HEAD.MASTER_PROC, J2W68_MASTER_CMD.CBK, command,
    int('combo slot', slot, 0, J2W68_COMBO_SLOTS - 1), flag('combo active flag', actived)]);
  logical.fill(0xff, 5, 15);
  keys.forEach(({ row, col }, i) => logical.set([desRow(row), desCol(col)], 5 + 2 * i));
  return settingsFrame(logical);
}

export function encodeJ2w68ComboTrigger(set: J2w68ComboSet) {
  return comboFrame(J2W68_CBK_CMD.CBK_TRIG_SET, set);
}

export function encodeJ2w68ComboCommand(set: J2w68ComboSet) {
  return comboFrame(J2W68_CBK_CMD.CBK_CMD_SET, set);
}

export function encodeJ2w68ComboReset(slot: number) {
  return settingsFrame(Uint8Array.of(J2W68_HEAD.MASTER_PROC, J2W68_MASTER_CMD.CBK, J2W68_CBK_CMD.CBK_RESET,
    int('combo slot', slot, 0, J2W68_COMBO_SLOTS - 1)));
}

// is_actived (byte 4) of a slot, rewritten with the slot's own five pairs as the
// page holds them (unused pairs ff ff), so nothing but is_actived changes.
// claude-x-key2-20261123t150743z: a trigger set with is_actived 0 stored 0 with
// its pairs, and a command set with is_actived 1 set it back to 1. So 0 goes
// out as CBK_TRIG_SET with the trigger pairs and 1 as CBK_CMD_SET with the
// command pairs; a trigger set with 1 over 0 and a command set with 0 were not
// measured and cannot be produced here. No stock frame carries is_actived 0.
export type J2w68ComboPair = { row: number; col: number };
export function encodeJ2w68ComboActive({ slot, actived, pairs }: { slot: number; actived: 0 | 1; pairs: readonly J2w68ComboPair[] }) {
  if (!Array.isArray(pairs) || pairs.length !== J2W68_COMBO_PAIRS) throw new RangeError('The slot\'s five stored pairs are required');
  const unused = ({ row, col }: J2w68ComboPair) => row === 0xff && col === 0xff;
  if (pairs.every(unused)) throw new RangeError(actived ? 'The slot has no command keys to carry is_actived 1' : 'The slot has no trigger keys to carry is_actived 0');
  const logical = new Uint8Array(20);
  logical.set([J2W68_HEAD.MASTER_PROC, J2W68_MASTER_CMD.CBK, flag('combo active flag', actived) ? J2W68_CBK_CMD.CBK_CMD_SET : J2W68_CBK_CMD.CBK_TRIG_SET,
    int('combo slot', slot, 0, J2W68_COMBO_SLOTS - 1), actived]);
  pairs.forEach((pair, i) => logical.set(unused(pair) ? [0xff, 0xff] : [desRow(pair.row), desCol(pair.col)], 5 + 2 * i));
  return settingsFrame(logical);
}

// CBK_CLEAR (`08 0d 08`): every slot's trigger and command pairs become ff,
// is_actived and byte 1 stay (claude-x-key2; stock "clear" sends it after ten
// CBK_RESET frames). Self-saving, answered by SAVE_END.
export function encodeJ2w68ComboClear() {
  return settingsFrame(Uint8Array.of(J2W68_HEAD.MASTER_PROC, J2W68_MASTER_CMD.CBK, J2W68_CBK_CMD.CBK_CLEAR));
}

// ---------------------------------------------------------------------------
// G24_SET (`08 0f <speed>`): the raw 2.4 GHz AirRate value (G24_INIT[0]), not
// wired polling. Answered by SAVE_END after ~170–180 ms. 1 and 4 were sent from
// Studio on hardware, 2 and 3 natively (stored as sent, claude-airrate-02/03-…);
// values outside 1–4 are refused. The SU68 is wired-only, so no effect is expected.
export function encodeJ2w68G24Speed(speed: number) {
  return settingsFrame(Uint8Array.of(J2W68_HEAD.MASTER_PROC, J2W68_MASTER_CMD.G24_SET, int('AirRate', speed, 1, 4)));
}
