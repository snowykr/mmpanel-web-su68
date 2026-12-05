// Pure J2W68 protocol dictionary, wire-structure decoders and status-frame
// classifiers. This module never opens a device or sends a report.
//
// Names follow the MMPanel 5.4.1.0 metadata (namespace MMPanel.Keyboard.J2W68),
// including its spelling (PROG_SINGE_SET, MEIDA_BYTE, buttom). Only commands
// that were actually used on firmware 1.5.7 are listed in the command tables;
// destructive commands are listed separately so guards can refuse them.

// Logical byte 0 of a 20-byte settings report (after unmasking).
export const J2W68_HEAD = {
  HAND: 0x04,
  MASTER_PROC: 0x08,
  DEV_INFO: 0x10,
} as const;

// Logical byte 1 after MASTER_PROC.
export const J2W68_MASTER_CMD = {
  DRIVER_INIT: 0x00, // the `08 00 <INIT_CMD>` page-read family
  DEV: 0x02,
  KEY: 0x03,
  KEY_SEQ: 0x04,
  MB: 0x05,
  MT: 0x08,
  ME: 0x09,
  MC: 0x0b,
  CBK: 0x0d,
  G24_SET: 0x0f,
  LIGHT_CFG: 0x11,
  MAG_CFG: 0x31,
  KEY_M1_CRC: 0xc1,
  KEY_M2_CRC: 0xc2,
  ME_CRC: 0xc5,
  KEY_M3_CRC: 0xc8,
  MAG_CFG_M1_CRC: 0xc9,
  MAG_CFG_M2_CRC: 0xca,
  MAG_CFG_M3_CRC: 0xcb,
  HOOK_OP: 0xe1,
  HOOK_ED: 0xe2,
  DRIVER_ED: 0xf2,
  SAVE_END: 0xfe, // byte 1 of a device→host status frame
} as const;

// Refused by the settings guard (j2w68_frames.ts). Of these, only the manual
// calibration start and end (`08 30 01`, `08 30 02`) are encoded, by the two
// argument-less encoders of j2w68_calibration.ts; nothing else is.
export const J2W68_FORBIDDEN_MASTER_CMD = {
  MAG_CAL: 0x30,
  MAG_MODEL: 0x33,
  FACTORY_RESET: 0xcc,
  IAP_MODE: 0xdd,
  LAG_TEST: 0xde,
} as const;

// Subtype 7 of KEY (APPLY_TO_ALL) and of MAG_CFG (the stock "Apply to all,
// and restart" aggregate) is refused by the guards as well.
export const J2W68_FORBIDDEN_SUBTYPE = 0x07;

// Logical byte 2 of `08 00 xx` (read selectors). The *_CRC_INIT values are
// read selectors and must not be confused with the MASTER_CMD save commands
// that share some byte values (0xc1, 0xc2, 0xc8, 0xc9).
export const J2W68_INIT_CMD = {
  INIT_START: 0x00,
  DEV_INIT: 0x01,
  KEY_M1_INIT: 0x02,
  KEY_M1_SEQ_INIT: 0x03,
  KEY_M2_INIT: 0x04,
  KEY_M2_SEQ_INIT: 0x05,
  MB_INIT: 0x06,
  MT_INIT: 0x07,
  ME_INIT: 0x08,
  MC_INIT: 0x09,
  CBK_M1_INIT: 0x0d,
  G24_INIT: 0x0f,
  LIGHT_INIT: 0x11,
  KEY_M3_INIT: 0x13,
  KEY_M3_SEQ_INIT: 0x14,
  MAG_CAL_INIT: 0x18,
  MAG_CFG_M1_INIT: 0x19,
  MAG_CFG_M2_INIT: 0x1a,
  MAG_CFG_M3_INIT: 0x1b,
  KEY_M1_CRC_INIT: 0xc1,
  KEY_M2_CRC_INIT: 0xc2,
  ME_CRC_INIT: 0xc5,
  KEY_M3_CRC_INIT: 0xc6,
  MAG_CFG_M1_CRC_INIT: 0xc7,
  MAG_CFG_M2_CRC_INIT: 0xc8,
  MAG_CFG_M3_CRC_INIT: 0xc9,
} as const;

// KEY (`08 03`) byte 2. APPLY_TO_ALL (7) and the bulk commands are omitted.
export const J2W68_PROG_CMD = {
  PROG_SINGE_SET: 0x01,
  PROG_SINGE_RESET: 0x02,
  WASD_DKS_SET_ON: 0x09,
  WASD_DKS_SNAP_SET_OFF: 0x0a,
  SNAP_TAB_SET_ON: 0x0b,
} as const;

// key_t.mode and KEY byte 8 (KEY_MODE).
export const J2W68_KEY_MODE = {
  MOD: 0,
  PROG: 1,
  MEDIA: 2,
  FN: 3,
  DKS: 4,
  SNAP: 5,
} as const;

// MAG_CFG (`08 31`) byte 2: the single-key set and the single-key reset
// (`08 31 02 <bank> <row> <col>`, claude-m-subcommands-20261122t194424z). The
// apply-to-all aggregate (7) stays forbidden.
export const J2W68_MAG_CFG_CMD = { SINGLE_SET: 0x01, SINGLE_RESET: 0x02 } as const;

// KEY_SEQ (`08 04`) byte 2. The vendor name of this value was not recovered.
export const J2W68_SEQ_CMD = { SET: 0x01 } as const;

// CBK (`08 0d`) byte 2. The import commands (4–7) are not encoded.
// CBK_CLEAR clears the pairs of every slot (claude-x-key2-20261123t150743z).
export const J2W68_CBK_CMD = {
  CBK_TRIG_SET: 0x01,
  CBK_CMD_SET: 0x02,
  CBK_RESET: 0x03,
  CBK_CLEAR: 0x08,
} as const;

// ME (`08 09`) byte 2: 1 sets a record (or, at column/row ff ff, the unify
// header), 2 resets one (claude-x-me2-20261123t145756z). The import commands
// 3 and 5 are not encoded.
export const J2W68_ME_CMD = { SET: 0x01, RESET: 0x02 } as const;
// Column and row ff ff address the MixEnter unify header instead of a key.
export const J2W68_ME_UNIFY_ADDRESS = 0xff;

// KEY byte 8 is `(key.locked << 4) | family mode` in every stock set builder
// (static, MMPanel 5.4.1.0). A frame whose lock bit differs from the record's
// changes only key_t.locked (claude-x-key2-20261123t150743z, both directions).
// The stock label of this flag is the "disable" (禁用) LOCK command; its
// physical effect has not been observed.
export const J2W68_KEY_LOCK_BIT = 0x10;

// mod_key_t.type / dks_key_t.type (key_type_t).
export const J2W68_KEY_TYPE = { KEY: 0, MOUSE: 1 } as const;

// The stock mouse targets (ModMouseCmd_Execute / DKSMouseCmd_Execute): one of
// ms_button 1/2/4, ms_wheel 1/0xff or ms_x/ms_y ±8, the other fields zero.
// claude-x-key2: left click, wheel up and move up (y −8) on a remap, left on DKS.
export type J2w68MouseAction =
  | 'left' | 'right' | 'middle' | 'wheel-up' | 'wheel-down' | 'move-up' | 'move-down' | 'move-left' | 'move-right';
export type J2w68MouseFields = { button: number; x: number; y: number; wheel: number };
export const J2W68_MOUSE_BUTTONS = { left: 1, right: 2, middle: 4 } as const;
export const J2W68_MOUSE_STOCK_STEP = 8;
export const J2W68_MOUSE_ACTIONS: readonly { action: J2w68MouseAction; label: string; fields: J2w68MouseFields }[] = [
  { action: 'left', label: 'Left button', fields: { button: 1, x: 0, y: 0, wheel: 0 } },
  { action: 'right', label: 'Right button', fields: { button: 2, x: 0, y: 0, wheel: 0 } },
  { action: 'middle', label: 'Middle button', fields: { button: 4, x: 0, y: 0, wheel: 0 } },
  { action: 'wheel-up', label: 'Wheel up', fields: { button: 0, x: 0, y: 0, wheel: 1 } },
  { action: 'wheel-down', label: 'Wheel down', fields: { button: 0, x: 0, y: 0, wheel: 0xff } },
  { action: 'move-up', label: 'Move up (y −8)', fields: { button: 0, x: 0, y: -8, wheel: 0 } },
  { action: 'move-down', label: 'Move down (y +8)', fields: { button: 0, x: 0, y: 8, wheel: 0 } },
  { action: 'move-left', label: 'Move left (x −8)', fields: { button: 0, x: -8, y: 0, wheel: 0 } },
  { action: 'move-right', label: 'Move right (x +8)', fields: { button: 0, x: 8, y: 0, wheel: 0 } },
];

// The stock action of mouse fields as a record stores them (ms_x/ms_y as LE16
// two's complement), or null when they are not exactly one stock target.
export function j2w68MouseActionOf({ button, x, y, wheel }: J2w68MouseFields): J2w68MouseAction | null {
  const signed = (value: number) => value >= 0x8000 ? value - 0x10000 : value;
  const found = J2W68_MOUSE_ACTIONS.find(({ fields }) => fields.button === button && fields.x === signed(x) &&
    fields.y === signed(y) && fields.wheel === wheel);
  return found?.action ?? null;
}

// Rapid fire (stock "IsHot"): remap MODE 2 with the interval at frame bytes
// 17–18 (mod_key_t.interval). The stock slider shows 1–30 clicks per second
// through IntervalToFreConverter: interval = 500 / f − 1 (integer division),
// shown back as min(500 / (interval + 1), 30); IsHot resets the interval to 20.
// That is the host's model, not a measured firmware unit (claude-x-key2 stored
// mode 2 and interval 20 as sent).
export const J2W68_REMAP_MODE = { SELF: 0, REMAP: 1, RAPID_FIRE: 2 } as const;
export const J2W68_RAPID_FIRE_DEFAULT_INTERVAL = 20;
export const J2W68_RAPID_FIRE_MIN_INTERVAL = 15; // 30 clicks/s
export const J2W68_RAPID_FIRE_MAX_INTERVAL = 499; // 1 click/s
export const j2w68RapidFireInterval = (clicksPerSecond: number) => Math.floor(500 / clicksPerSecond) - 1;
export const j2w68RapidFireClicks = (interval: number) => Math.min(500 / (interval + 1), 30);

// media_key_t { index, data } named commands (MeidaKeyCmd_Execute, static):
// index 1 and 2 are bit-coded consumer keys, index 0xff an enumeration
// (claude-x-key2 stored index ff data 1 as sent). Index 1 data 0 is the default record.
export const J2W68_MEDIA_COMMANDS: readonly { index: number; data: number; label: string }[] = [
  { index: 1, data: 1, label: 'Mute' }, { index: 1, data: 2, label: 'Volume up' }, { index: 1, data: 4, label: 'Volume down' },
  { index: 1, data: 8, label: 'My Computer' }, { index: 1, data: 16, label: 'Calculator' }, { index: 1, data: 32, label: 'Play/Pause' },
  { index: 1, data: 64, label: 'Previous track' }, { index: 1, data: 128, label: 'Next track' },
  { index: 2, data: 2, label: 'Browser home' }, { index: 2, data: 4, label: 'Browser back' }, { index: 2, data: 8, label: 'Browser forward' },
  { index: 0xff, data: 1, label: 'Copy' }, { index: 0xff, data: 2, label: 'Paste' }, { index: 0xff, data: 3, label: 'Undo' },
  { index: 0xff, data: 4, label: 'Cut' }, { index: 0xff, data: 5, label: 'Save' }, { index: 0xff, data: 6, label: 'Redo' },
];
export const j2w68MediaLabel = (index: number, data: number) =>
  J2W68_MEDIA_COMMANDS.find(entry => entry.index === index && entry.data === data)?.label ?? null;

// MB_MODE_CMD: backlight preset ids (page 0x06 byte 0 and MB byte 2).
export const J2W68_MB_MODE = {
  NONE: 0,
  EQ: 1,
  NORMALLY: 2,
  BREATH: 3,
  GRADIENT: 4,
  STREAM: 5,
  STAR: 6,
  ROLL: 7,
  RIPPLE: 8,
  WIND: 9,
  WAVE: 10,
  LADDER: 11,
  RAIN: 12,
  ASSOCIATE: 13,
  CROSS: 14,
  BUMP: 15,
  WV: 16,
  ROTATION: 17,
  BLINK: 18,
  DONUT: 19,
  LOVE: 20,
  MOBA: 21,
  FPS: 22,
  HELIX: 23,
  DARK: 254,
} as const;

export type J2w68MbLightName =
  | 'normally' | 'breath' | 'gradient' | 'stream' | 'star' | 'roll' | 'ripple' | 'wind' | 'wave'
  | 'ladder' | 'rain' | 'cross' | 'bump' | 'wv' | 'rotation' | 'blink' | 'donut' | 'love' | 'moba'
  | 'fps' | 'helix';

// The 21 mb_light records of page 0x06, in page order, with their MB ids.
export const J2W68_MB_LIGHTS: readonly { readonly name: J2w68MbLightName; readonly mode: number }[] = [
  { name: 'normally', mode: 2 }, { name: 'breath', mode: 3 }, { name: 'gradient', mode: 4 },
  { name: 'stream', mode: 5 }, { name: 'star', mode: 6 }, { name: 'roll', mode: 7 },
  { name: 'ripple', mode: 8 }, { name: 'wind', mode: 9 }, { name: 'wave', mode: 10 },
  { name: 'ladder', mode: 11 }, { name: 'rain', mode: 12 }, { name: 'cross', mode: 14 },
  { name: 'bump', mode: 15 }, { name: 'wv', mode: 16 }, { name: 'rotation', mode: 17 },
  { name: 'blink', mode: 18 }, { name: 'donut', mode: 19 }, { name: 'love', mode: 20 },
  { name: 'moba', mode: 21 }, { name: 'fps', mode: 22 }, { name: 'helix', mode: 23 },
];

// Logical field positions of the host→device frames (vendor *_INDEX enums).
export const J2W68_DEV_INDEX = {
  DEV_MODE: 2, TRANS_MODE: 3, KEY_LAYER: 4, PFM_MODE: 5, CBK_ACTIVED: 6, WIN_LOCK: 7,
  WIRELESS_SLEEP: 8, SLEEP_DELAY: 9, FAST_SLEEP: 10, FAST_SLEEP_DELAY: 11, IS_FN_ALT_SWAP: 12,
  MAG_CFG_LAYER: 13, DYN_SCAN: 14,
} as const;

export const J2W68_LIGHT_CFG_INDEX = {
  BAOHE_R: 2, BAOHE_G: 3, BAOHE_B: 4, SW_BRIGHT: 5, DYN_BRIGHT: 6, BUTTOM_ACTIVED: 7, TOP_ACTIVED: 8,
  ENTER_ACTIVED: 9, ENTER_UNIFY: 10, CIRCLE_ACTIVED: 11, CIRCLE_BRIGHT: 12, CIRCLE_SYNC_ACTIVED: 13,
  PLATE_SYNC_ACTIVED: 14, MONITOR_ACTIVED: 15, MT_BREATH_SPEED: 16, MT_GRADIENT_SPEED: 17,
  ME_ARGB_SPEED: 18, ME_SPREAD_SPEED: 19,
} as const;

export const J2W68_MB_INDEX = {
  MODE: 2, DIR: 3, SPEED1: 4, SPEED2: 6, IS_CUSTOM_RGB: 8, R: 9, G: 10, B: 11,
  // EQ form (MODE = 1). SPEED1/SPEED2 carry back_speed/spec_style.
  EQ_MODE: 8, EQ_BUTTOM_MODE: 9, EQ_MAIN_GAIN: 10, EQ_SPEC_GAIN: 11,
} as const;

export const J2W68_KEY_PROG_INDEX = {
  KEY_CMD_TYPE: 2, KEY_MEM: 3, KEY_ALL_STEP: 4, KEY_ROW: 6, KEY_COL: 7, KEY_MODE: 8, KEY_TYPE: 9,
  DES_ROW: 10, DES_COL: 11, MODE: 16, KEY_DKS_INTERVAL: 17, KEY_DKS_INTERVAL_TO_ALL: 19,
  KEY_STEP: 9, KEY_IS_ROLL: 11, KEY_IS_COMBO_MODE: 12, KEY_ROLL_DELAY: 13,
  MEIDA_BYTE: 9, MEIDA_DATA: 10, MEIDA_UP_CLEAR: 11, LAYER_NUM: 9,
} as const;

export const J2W68_SEQ_INDEX = {
  SEQ_CMD: 2, ALL_PACK_CNT: 3, CUR_PACK_NUM: 5, LAST_PACK_STEP: 7, KEY_COL: 8, KEY_ROW: 9,
  ALL_STEP: 10, STEP_INTERVAL: 12, STEP_TYPE: 16, STEP_COL: 17, STEP_ROW: 18, STEP_STATUS: 19,
} as const;

export const J2W68_MAG_CFG_INDEX = {
  MAG_CFG_CMD_TYPE: 2, MAG_CFG_KEY_LAYER: 3, MAG_CFG_KEY_ROW: 4, MAG_CFG_KEY_COL: 5, RT_ON: 6,
  RT_HEAD_VALUE: 7, RT_DOWN_VALUE: 9, RT_UP_VALUE: 11, FIX_DOWN_VALUE: 13, FIX_UP_VALUE: 15,
  FIX_DEAD_VALUE: 17,
} as const;

export const J2W68_CRC_INDEX = { CRC_LAYER: 2, CRC_VALUE: 3 } as const;
export const J2W68_CBK_CFG_INDEX = { CBK_CMD: 2, CBK_NUM: 3, CBK_KEY_ACTIVED: 4, CBK_DATA: 5 } as const;
export const J2W68_G24_INDEX = { G24_SPEED: 2 } as const;

// KEY_M1/M2/M3_CRC by Programming layer index, MAG_CFG_M1/M2/M3_CRC by bank index.
export const J2W68_KEY_CRC_IDS = [0xc1, 0xc2, 0xc8] as const;
export const J2W68_MAG_CRC_IDS = [0xc9, 0xca, 0xcb] as const;

export const J2W68_ROWS = 5;
export const J2W68_COLUMNS = 15;

// Complete page images as the generic INIT reader assembles them.
export const J2W68_IMAGE_BYTES = {
  DEV_INIT: 14,
  PROGRAMMING: 4808,
  MAG_BANK: 1052,
  MB: 218,
  LIGHT_CFG: 18,
  CBK: 220,
  G24: 5,
  MC: 106,
  MT: 750,
  ME: 612,
} as const;

function requireImage(bytes: Uint8Array, length: number, name: string) {
  if (!(bytes instanceof Uint8Array) || bytes.length !== length) {
    throw new RangeError(`${name} must be a complete ${length}-byte image`);
  }
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

export function requireJ2w68KeyPosition(row: number, col: number) {
  if (!Number.isInteger(row) || row < 0 || row >= J2W68_ROWS || !Number.isInteger(col) || col < 0 || col >= J2W68_COLUMNS) {
    throw new RangeError('Invalid zero-based J2W68 key row or column');
  }
}

// The seven matrix positions the stock layout leaves unbound (zero-based row,
// column); the operator's calibration left exactly these records empty on page
// 0x18 (claude-cal-after-20261123t051826z). The other 68 are stock-labelled keys.
const unboundPositions = new Set(['2,12', '3,11', '4,3', '4,4', '4,6', '4,7', '4,8']);
// Fn (zero-based row 4, column 10). Every Fn release makes the firmware save
// DEV and lighting on its own, so Fn is never used as a macro or Combo key.
export const J2W68_FN_POSITION = { row: 4, col: 10 } as const;

export function isJ2w68StockKey(row: number, col: number) {
  return Number.isInteger(row) && row >= 0 && row < J2W68_ROWS && Number.isInteger(col) && col >= 0 && col < J2W68_COLUMNS &&
    !unboundPositions.has(`${row},${col}`);
}

// A stock-labelled key other than Fn: the keys macro steps and Combo slots may use.
export function isJ2w68MacroOrComboKey(row: number, col: number) {
  return isJ2w68StockKey(row, col) && !(row === J2W68_FN_POSITION.row && col === J2W68_FN_POSITION.col);
}

// ---------------------------------------------------------------------------
// Programming pages 0x02 / 0x04 / 0x13: full_key_prog_t.

export const J2W68_KEY_RECORD_BYTES = 64;
export const J2W68_PROGRAMMING_HEADER_BYTES = 8;

// Offsets inside one 64-byte key_t.
export const J2W68_KEY_FIELD = {
  mode: 0, locked: 1,
  mediaIndex: 2, mediaData: 3,
  layerNum: 4, layerReserved: 5,
  modType: 8, modKeyRow: 9, modKeyCol: 10, modMsButton: 11, modMsX: 12, modMsY: 14, modMsWheel: 16,
  modMode: 17, modInterval: 18,
  progStep: 20, progIsRoll: 22, progIsCombo: 23, progRollDelay: 24, progReserved: 26, progWords: 28,
  dksType: 52, dksKeyRow: 53, dksKeyCol: 54, dksMsButton: 55, dksMsX: 56, dksMsY: 58, dksMsWheel: 60,
  dksReserved: 61, dksInterval: 62,
} as const;

// prog_key_t ends with six u4 words. They are firmware RAM addresses of the
// macro step arrays, saved and reloaded as plain bytes; never compare them.
export const J2W68_MACRO_WORD_COUNT = 6;
export const J2W68_MACRO_WORD_BYTES = J2W68_MACRO_WORD_COUNT * 4;
// Every word a macro write produced on firmware 1.5.7 lay in this range
// (claude-f-macro, claude-j-macro2, claude-phys-stale, claude-w-limits). Their
// spacing follows the array sizes but is not uniform, so only the range is required.
export const J2W68_MACRO_WORD_MIN = 0x20000000;
export const J2W68_MACRO_WORD_MAX = 0x2000ffff;

// Sequence pages KEY_M1/M2/M3_SEQ_INIT, by Programming layer index.
export const J2W68_SEQUENCE_SELECTORS = [0x03, 0x05, 0x14] as const;
export const J2W68_SEQUENCE_BYTES_PER_STEP = 7;
// The vendor interval box (按键前摇, delay before the key) limits a step interval to 0–6000 ms.
export const J2W68_MACRO_INTERVAL_MAX = 6000;
// Measured macro sizes: 2, 4, 6 and 16 steps (claude-w-limits-20261123t053348z)
// and one 300-step macro (claude-x-big-20261123t150946z: page total 300, words
// 0x20003568 … 0x20008f18). Stock allows 600 steps per macro and per layer
// (prog_key.MAX_PROG_STEP, static); Studio keeps the measured 300.
export const J2W68_MACRO_MAX_STEPS = 300;
export const J2W68_MACRO_STOCK_MAX_STEPS = 600;
// Macro steps: type 0 presses a key (one-based row, zero-based column), type 1
// a mouse button (step byte 17; byte 18 not written), which the sequence page
// stores in its mouse array with column and row 0 (claude-x-mstep-20261123t150848z).
export const J2W68_STEP_TYPE = { KEY: 0, MOUSE: 1 } as const;

export function j2w68KeyRecordOffset(row: number, col: number) {
  requireJ2w68KeyPosition(row, col);
  return J2W68_PROGRAMMING_HEADER_BYTES + J2W68_KEY_RECORD_BYTES * (row * J2W68_COLUMNS + col);
}

// Default DKS targets that are not the key itself: W↔S, A↔D, Up↔Down and
// Left↔Right, read from the factory pages (zero-based row, column).
const factoryDksPartners = new Map<number, readonly [number, number]>([
  [1 * 15 + 2, [2, 2]], [2 * 15 + 2, [1, 2]], [2 * 15 + 1, [2, 3]], [2 * 15 + 3, [2, 1]],
  [3 * 15 + 13, [4, 13]], [4 * 15 + 13, [3, 13]], [4 * 15 + 12, [4, 14]], [4 * 15 + 14, [4, 12]],
]);

// Factory-default key_t for a position, as read from all three pages of a
// factory-state SU68 on firmware 1.5.7 (the six macro words are zero there).
export function j2w68FactoryKeyRecord(row: number, col: number) {
  requireJ2w68KeyPosition(row, col);
  const f = J2W68_KEY_FIELD;
  const record = new Uint8Array(J2W68_KEY_RECORD_BYTES);
  const view = new DataView(record.buffer);
  record[f.mediaIndex] = 1;
  record[f.layerNum] = 0xff;
  record[f.modKeyRow] = row + 1;
  record[f.modKeyCol] = col;
  record[f.progIsCombo] = 1;
  view.setUint16(f.progRollDelay, 30, true);
  const [dksRow, dksCol] = factoryDksPartners.get(row * J2W68_COLUMNS + col) ?? [row, col];
  record[f.dksKeyRow] = dksRow + 1;
  record[f.dksKeyCol] = dksCol;
  view.setUint16(f.dksInterval, 20, true);
  return record;
}

export type J2w68KeyRecord = {
  row: number; col: number; offset: number;
  mode: number; locked: number;
  media: { index: number; data: number };
  layer: { layerNum: number; reserved: number[] };
  mod: {
    type: number; keyRow: number; keyCol: number; msButton: number; msX: number; msY: number;
    msWheel: number; mode: number; interval: number;
  };
  prog: { step: number; isRoll: number; isCombo: number; rollDelay: number; reserved: number[]; words: number[] };
  dks: {
    type: number; keyRow: number; keyCol: number; msButton: number; msX: number; msY: number;
    msWheel: number; reserved: number; interval: number;
  };
};

export function decodeJ2w68KeyRecord(page: Uint8Array, row: number, col: number): J2w68KeyRecord {
  const view = requireImage(page, J2W68_IMAGE_BYTES.PROGRAMMING, 'Programming page');
  const offset = j2w68KeyRecordOffset(row, col);
  const f = J2W68_KEY_FIELD;
  const u8 = (field: number) => page[offset + field];
  const u16 = (field: number) => view.getUint16(offset + field, true);
  return {
    row, col, offset,
    mode: u8(f.mode), locked: u8(f.locked),
    media: { index: u8(f.mediaIndex), data: u8(f.mediaData) },
    layer: { layerNum: u8(f.layerNum), reserved: Array.from(page.subarray(offset + f.layerReserved, offset + f.modType)) },
    mod: {
      type: u8(f.modType), keyRow: u8(f.modKeyRow), keyCol: u8(f.modKeyCol), msButton: u8(f.modMsButton),
      msX: u16(f.modMsX), msY: u16(f.modMsY), msWheel: u8(f.modMsWheel), mode: u8(f.modMode),
      interval: u16(f.modInterval),
    },
    prog: {
      step: u16(f.progStep), isRoll: u8(f.progIsRoll), isCombo: u8(f.progIsCombo), rollDelay: u16(f.progRollDelay),
      reserved: Array.from(page.subarray(offset + f.progReserved, offset + f.progWords)),
      words: Array.from({ length: J2W68_MACRO_WORD_COUNT }, (_, i) => view.getUint32(offset + f.progWords + 4 * i, true)),
    },
    dks: {
      type: u8(f.dksType), keyRow: u8(f.dksKeyRow), keyCol: u8(f.dksKeyCol), msButton: u8(f.dksMsButton),
      msX: u16(f.dksMsX), msY: u16(f.dksMsY), msWheel: u8(f.dksMsWheel), reserved: u8(f.dksReserved),
      interval: u16(f.dksInterval),
    },
  };
}

// The token is the opaque leading u4 (`crc_value`); the save commands carry it
// back unchanged. `tokenValue` is the same four bytes read as LE32.
export function decodeJ2w68ProgrammingPage(page: Uint8Array) {
  const view = requireImage(page, J2W68_IMAGE_BYTES.PROGRAMMING, 'Programming page');
  const keys: J2w68KeyRecord[] = [];
  for (let row = 0; row < J2W68_ROWS; row++) {
    for (let col = 0; col < J2W68_COLUMNS; col++) keys.push(decodeJ2w68KeyRecord(page, row, col));
  }
  return {
    token: Uint8Array.from(page.subarray(0, 4)),
    tokenValue: view.getUint32(0, true),
    allStep: view.getUint32(4, true),
    keys,
  };
}

// ---------------------------------------------------------------------------
// Magnetic banks (MAG_CFG_M1/M2/M3_INIT): 75 × mag_key_cfg_t + a 2-byte trailer.
// The u4 crc_value of mag_cfg_t is read separately with *_CRC_INIT.

export const J2W68_MAG_RECORD_BYTES = 14;

export function j2w68MagRecordOffset(row: number, col: number) {
  requireJ2w68KeyPosition(row, col);
  return J2W68_MAG_RECORD_BYTES * (row * J2W68_COLUMNS + col);
}

export function decodeJ2w68MagBank(bank: Uint8Array) {
  const view = requireImage(bank, J2W68_IMAGE_BYTES.MAG_BANK, 'Magnetic bank');
  const records = Array.from({ length: J2W68_ROWS * J2W68_COLUMNS }, (_, slot) => {
    const offset = slot * J2W68_MAG_RECORD_BYTES;
    return {
      row: Math.floor(slot / J2W68_COLUMNS), col: slot % J2W68_COLUMNS, offset,
      rtOn: bank[offset], reserved: bank[offset + 1],
      rtHeadValue: view.getUint16(offset + 2, true), rtDownValue: view.getUint16(offset + 4, true),
      rtUpValue: view.getUint16(offset + 6, true), fixDownValue: view.getUint16(offset + 8, true),
      fixUpValue: view.getUint16(offset + 10, true), fixDeadValue: view.getUint16(offset + 12, true),
    };
  });
  const trailerOffset = J2W68_ROWS * J2W68_COLUMNS * J2W68_MAG_RECORD_BYTES;
  return { records, trailer: Array.from(bank.subarray(trailerOffset)) };
}

// ---------------------------------------------------------------------------
// DEV_INIT (0x01): dev_cfg_t. DEV frame byte i + 2 is image byte i for i < 13.

export const J2W68_DEV_CFG_FIELDS = [
  'devMode', 'transMode', 'keyLayer', 'pfmMode', 'cbkActived', 'isWinLock', 'wirelessSleep',
  'sleepDelay', 'fastSleep', 'fastSleepDelay', 'isFnAltSwap', 'magCfgLayer', 'fpsEnhance', 'reserved',
] as const;
export type J2w68DevCfgField = typeof J2W68_DEV_CFG_FIELDS[number];

// Raw reported values only; delay units and physical effects are not implied.
export function decodeJ2w68DevConfig(image: Uint8Array) {
  requireImage(image, J2W68_IMAGE_BYTES.DEV_INIT, 'DEV_INIT');
  return Object.fromEntries(J2W68_DEV_CFG_FIELDS.map((name, i) => [name, image[i]])) as Record<J2w68DevCfgField, number>;
}

// ---------------------------------------------------------------------------
// LIGHT_INIT (0x11): light_cfg_t. LIGHT_CFG frame byte i + 2 is image byte i.

export const J2W68_LIGHT_CFG_FIELDS = [
  'baoheR', 'baoheG', 'baoheB', 'swBright', 'highlight', 'buttomActived', 'topActived', 'enterActived',
  'enterUnify', 'circleActived', 'circleBright', 'circleSync', 'plateSyncActived', 'monitorActived',
  'mtBreathSpeed', 'mtGradientSpeed', 'meArgbSpeed', 'meSpreadSpeed',
] as const;
export type J2w68LightCfgField = typeof J2W68_LIGHT_CFG_FIELDS[number];

export function decodeJ2w68LightConfig(image: Uint8Array) {
  requireImage(image, J2W68_IMAGE_BYTES.LIGHT_CFG, 'LIGHT_INIT');
  return Object.fromEntries(J2W68_LIGHT_CFG_FIELDS.map((name, i) => [name, image[i]])) as Record<J2w68LightCfgField, number>;
}

// ---------------------------------------------------------------------------
// MB_INIT (0x06): mix_buttom.

export const J2W68_MB_LIGHT_BYTES = 10;
export const J2W68_MB_LIGHTS_OFFSET = 8;

export function j2w68MbLightOffset(mode: number) {
  const index = J2W68_MB_LIGHTS.findIndex(light => light.mode === mode);
  if (index < 0) throw new RangeError('Not a J2W68 mb_light preset id');
  return J2W68_MB_LIGHTS_OFFSET + J2W68_MB_LIGHT_BYTES * index;
}

export function decodeJ2w68MixButtom(page: Uint8Array) {
  const view = requireImage(page, J2W68_IMAGE_BYTES.MB, 'MB_INIT page');
  return {
    mode: page[0],
    associate: { mode: page[1] },
    eq: { mode: page[2], backMode: page[3], backSpeed: view.getUint16(4, true), specStyle: view.getUint16(6, true) },
    lights: J2W68_MB_LIGHTS.map(({ name, mode }) => {
      const offset = j2w68MbLightOffset(mode);
      return {
        name, mode, offset,
        dir: page[offset], reserved: page[offset + 1], isCustomRgb: page[offset + 2],
        r: page[offset + 3], g: page[offset + 4], b: page[offset + 5],
        speed1: view.getUint16(offset + 6, true), speed2: view.getUint16(offset + 8, true),
      };
    }),
  };
}

// ---------------------------------------------------------------------------
// MC_INIT (0x09): MixCircle { mode, nullA, 13 × mc_light } with
// mc_light { isCustomRGB, r, g, b, u2 speed1, u2 speed2 } (8 bytes). Record
// order and MC_MODE_CMD ids follow the MMPanel 5.4.1.0 metadata.

export type J2w68McLightName =
  | 'breath' | 'gradient' | 'stream' | 'star' | 'apmGradient' | 'apmStream' | 'normally' | 'blink'
  | 'apmReptile' | 'timer' | 'bump' | 'lazer' | 'horse';

export const J2W68_MC_LIGHTS: readonly { readonly name: J2w68McLightName; readonly mode: number }[] = [
  { name: 'breath', mode: 3 }, { name: 'gradient', mode: 4 }, { name: 'stream', mode: 5 }, { name: 'star', mode: 6 },
  { name: 'apmGradient', mode: 1 }, { name: 'apmStream', mode: 2 }, { name: 'normally', mode: 7 },
  { name: 'blink', mode: 8 }, { name: 'apmReptile', mode: 9 }, { name: 'timer', mode: 10 }, { name: 'bump', mode: 11 },
  { name: 'lazer', mode: 12 }, { name: 'horse', mode: 13 },
];

export const J2W68_MC_LIGHT_BYTES = 8;
export const J2W68_MC_LIGHTS_OFFSET = 2;

export function j2w68McLightOffset(mode: number) {
  const index = J2W68_MC_LIGHTS.findIndex(light => light.mode === mode);
  if (index < 0) throw new RangeError('Not a J2W68 MixCircle mode id');
  return J2W68_MC_LIGHTS_OFFSET + J2W68_MC_LIGHT_BYTES * index;
}

export function decodeJ2w68MixCircle(page: Uint8Array) {
  const view = requireImage(page, J2W68_IMAGE_BYTES.MC, 'MC_INIT page');
  return {
    mode: page[0],
    lights: J2W68_MC_LIGHTS.map(({ name, mode }) => {
      const offset = j2w68McLightOffset(mode);
      return {
        name, mode, offset, isCustomRgb: page[offset], r: page[offset + 1], g: page[offset + 2], b: page[offset + 3],
        speed1: view.getUint16(offset + 4, true), speed2: view.getUint16(offset + 6, true),
      };
    }),
  };
}

// ---------------------------------------------------------------------------
// MT_INIT (0x07) and ME_INIT (0x08): the per-key lighting tables. Both are
// COLUMN-MAJOR: record i = col × 5 + row (zero-based), unlike the row-major KEY
// and MAG tables (claude-k-auxlight, claude-x-auxmap-20261123t073307z).
//
// MixTop: 75 × mt_led { actived, mode, mt_light normally, mt_light breath } with
// mt_light { a, r, g, b }. MixEnter: mix_enter_t { u4 crc, u2 pad, unifyMode,
// unifyCustomRGB, unifyR/G/B, one unnamed } then 75 × me_key_t { locked, mode,
// is_follow, pad, is_custom_rgb, r, g, b }. Physically (claude-phys4-*), MixTop is
// a per-key resting backlight layer and MixEnter a per-key press-reactive effect;
// both need LIGHT_CFG top_actived / enter_actived on.

export const J2W68_MT_RECORD_BYTES = 10;
export const J2W68_ME_RECORD_BYTES = 8;
export const J2W68_ME_HEADER_BYTES = 12;

// MT_MODE_CMD and ME_MODE_CMD (vendor names). MixTop GRADIENT and mode 0 have
// no measured effect; MixEnter AREA, LAZER and CUSTOM were stored but not seen.
export const J2W68_MT_MODE = { NORMALLY: 1, BREATH: 2, GRADIENT: 3 } as const;
export const J2W68_ME_MODE = { SINGLE: 1, AREA: 2, LAZER: 3, RIPPLE: 4, CUSTOM: 5 } as const;

export function j2w68AuxRecordIndex(row: number, col: number) {
  requireJ2w68KeyPosition(row, col);
  return col * J2W68_ROWS + row;
}

export function j2w68MtRecordOffset(row: number, col: number) {
  return J2W68_MT_RECORD_BYTES * j2w68AuxRecordIndex(row, col);
}

export function j2w68MeRecordOffset(row: number, col: number) {
  return J2W68_ME_HEADER_BYTES + J2W68_ME_RECORD_BYTES * j2w68AuxRecordIndex(row, col);
}

export function decodeJ2w68MixTopRecord(page: Uint8Array, row: number, col: number) {
  requireImage(page, J2W68_IMAGE_BYTES.MT, 'MT_INIT page');
  const offset = j2w68MtRecordOffset(row, col);
  const light = (at: number) => ({ a: page[at], r: page[at + 1], g: page[at + 2], b: page[at + 3] });
  return {
    row, col, index: j2w68AuxRecordIndex(row, col), offset,
    active: page[offset], mode: page[offset + 1], normally: light(offset + 2), breath: light(offset + 6),
  };
}

export function decodeJ2w68MixEnterRecord(page: Uint8Array, row: number, col: number) {
  requireImage(page, J2W68_IMAGE_BYTES.ME, 'ME_INIT page');
  const offset = j2w68MeRecordOffset(row, col);
  return {
    row, col, index: j2w68AuxRecordIndex(row, col), offset,
    locked: page[offset], mode: page[offset + 1], follow: page[offset + 2], reserved: page[offset + 3],
    custom: page[offset + 4], r: page[offset + 5], g: page[offset + 6], b: page[offset + 7],
  };
}

export function decodeJ2w68MixEnterHeader(page: Uint8Array) {
  const view = requireImage(page, J2W68_IMAGE_BYTES.ME, 'ME_INIT page');
  return {
    tokenValue: view.getUint32(0, true), reserved: [page[4], page[5]], unifyMode: page[6], unifyCustomRgb: page[7],
    unifyR: page[8], unifyG: page[9], unifyB: page[10], unnamed: page[11],
  };
}

// ---------------------------------------------------------------------------
// CBK_M1_INIT (0x0d): 10 × combo_key_t. Pairs are (one-based row, zero-based
// column); 0xff 0xff marks an unused pair. Physical combo behaviour is unverified.

export const J2W68_COMBO_SLOTS = 10;
export const J2W68_COMBO_RECORD_BYTES = 22;
export const J2W68_COMBO_PAIRS = 5;

export function decodeJ2w68ComboPage(page: Uint8Array) {
  requireImage(page, J2W68_IMAGE_BYTES.CBK, 'CBK_M1_INIT page');
  const pairs = (start: number) => Array.from({ length: J2W68_COMBO_PAIRS }, (_, i) =>
    ({ row: page[start + 2 * i], col: page[start + 2 * i + 1] }));
  return Array.from({ length: J2W68_COMBO_SLOTS }, (_, slot) => {
    const offset = slot * J2W68_COMBO_RECORD_BYTES;
    return {
      slot, offset, isActived: page[offset], reserved: page[offset + 1],
      triggers: pairs(offset + 2), commands: pairs(offset + 12),
    };
  });
}

// ---------------------------------------------------------------------------
// G24_INIT (0x0f): five bytes, g24_speed then the u4 address of g24_config
// (the host struct's three leading pad bytes are not transmitted).

export function decodeJ2w68G24Config(page: Uint8Array) {
  const view = requireImage(page, J2W68_IMAGE_BYTES.G24, 'G24_INIT page');
  return { speed: page[0], address: view.getUint32(1, true) };
}

// ---------------------------------------------------------------------------
// Device→host status frames (unmasked 20-byte logical input).
//
// Observed shapes on firmware 1.5.7 (captures claude-*):
//   SAVE_END     00 fe 00 00 00 <0|c1|c2|c8> 00 <0|c9|ca|cb> 00×10 ff 00
//   MAG receipt  00 <c9|ca|cb> 00 00 00 00 <f> 00 00 00 <f> 00 ff 00 <tail 14..20>
//   KEY receipt  00 <c1|c2|c8> 00 <0|c9|ca|cb> 00 00 00 00 <f> 00 00 00 <f> 00 ff 00 <tail 16..20>
// where both <f> are 00 or both ff. The ids are reported raw: they are not
// established as "active" or "dirty" markers, and the tail bytes vary between
// otherwise identical requests. A classification identifies a status frame;
// it never confirms that a write landed — only a complete readback does.
//
// After the first Fn release of a power session every later status frame
// carries the ff flags until the keyboard restarts (claude-studio-fnspam-*):
// SAVE_END then reads 00 fe 00 00 00 <k> 00 <m> 00 00 <0|e2> 00 ff 00 00 00 ff 00 ff 00
// (byte 10 is a sticky HOOK_ED id) and KEY receipts have ff at 8, 12 and 14.
// The Fn release's own unsolicited SAVE_END is byte-identical to any other
// SAVE_END of that session, so it can only be recognised as an extra or
// unexpected status, never by its bytes.
//
// MixEnter receipt  00 c5 <xx> 14 01 ff 01 ff ff 01 18×8 01 00, about 1 ms after an
// `08 09 01` record frame, byte 2 varying (4c, 55, 57, 5c, 5f, 61, 64); frames
// with mode 5 got no reply (claude-x-auxmap/-memap-20261123t07*). It is
// classified by class (byte 1 = ME_CRC id) and its other bytes are kept as
// `tail` without being matched, so a variant after a Fn release (not captured)
// is still recognised as this class.

export type J2w68Status =
  | { kind: 'save-end'; keyId: number | null; magId: number | null; hookId: number | null; flags: boolean }
  | { kind: 'key-receipt'; keyId: number; magId: number | null; flags: boolean; tail: number[] }
  | { kind: 'mag-receipt'; magId: number; flags: boolean; tail: number[] }
  | { kind: 'me-receipt'; tail: number[] };

const keyIds: readonly number[] = J2W68_KEY_CRC_IDS;
const magIds: readonly number[] = J2W68_MAG_CRC_IDS;

function zeroExcept(logical: Uint8Array, start: number, end: number, allowed: readonly number[]) {
  for (let i = start; i < end; i++) if (!allowed.includes(i) && logical[i] !== 0) return false;
  return true;
}

export function classifyJ2w68Status(logical: Uint8Array): J2w68Status | null {
  if (!(logical instanceof Uint8Array) || logical.length !== 20 || logical[0] !== 0) return null;
  const id = logical[1];
  if (id === J2W68_MASTER_CMD.SAVE_END) {
    const keyId = logical[5];
    const magId = logical[7];
    const hookId = logical[10];
    const flag = logical[12];
    if (!zeroExcept(logical, 2, 20, [5, 7, 10, 12, 16, 18]) || logical[18] !== 0xff ||
        flag !== logical[16] || (flag !== 0 && flag !== 0xff) || (hookId !== 0 && hookId !== J2W68_MASTER_CMD.HOOK_ED) ||
        (keyId !== 0 && !keyIds.includes(keyId)) || (magId !== 0 && !magIds.includes(magId))) return null;
    return { kind: 'save-end', keyId: keyId || null, magId: magId || null, hookId: hookId || null, flags: flag === 0xff };
  }
  if (magIds.includes(id)) {
    const flag = logical[6];
    if (!zeroExcept(logical, 2, 14, [6, 10, 12]) || logical[12] !== 0xff ||
        flag !== logical[10] || (flag !== 0 && flag !== 0xff)) return null;
    return { kind: 'mag-receipt', magId: id, flags: flag === 0xff, tail: Array.from(logical.subarray(14)) };
  }
  if (keyIds.includes(id)) {
    const magId = logical[3];
    const flag = logical[8];
    if (!zeroExcept(logical, 2, 16, [3, 8, 12, 14]) || logical[14] !== 0xff ||
        flag !== logical[12] || (flag !== 0 && flag !== 0xff) || (magId !== 0 && !magIds.includes(magId))) return null;
    return { kind: 'key-receipt', keyId: id, magId: magId || null, flags: flag === 0xff, tail: Array.from(logical.subarray(16)) };
  }
  if (id === J2W68_MASTER_CMD.ME_CRC) return { kind: 'me-receipt', tail: Array.from(logical.subarray(2)) };
  return null;
}

export function isJ2w68SaveEnd(logical: Uint8Array) {
  return classifyJ2w68Status(logical)?.kind === 'save-end';
}
