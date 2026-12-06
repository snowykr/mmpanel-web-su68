// Pure "expected after-image" helpers for verifying J2W68 writes by complete
// readback. Each helper takes the complete before-image and the frame(s) that
// were sent and returns the exact image firmware 1.5.7 produced in the
// measured cases. Cases that were not measured throw instead of guessing, so a
// caller can never confirm a write against an invented expectation.
//
// These describe RAM state right after the write. Persistence needs the save
// commands (KEY/MAG CRC, DRIVER_ED); see j2w68_frames.ts.
import { j2w68FrameLogical, type J2w68Frame, type J2w68MacroStep } from './j2w68_frames.ts';
import {
  J2W68_CBK_CMD, J2W68_COMBO_PAIRS, J2W68_COMBO_RECORD_BYTES, J2W68_DEV_CFG_FIELDS, J2W68_IMAGE_BYTES, J2W68_KEY_FIELD,
  J2W68_KEY_MODE, J2W68_KEY_RECORD_BYTES, J2W68_MACRO_WORD_BYTES, J2W68_MACRO_WORD_COUNT, J2W68_MACRO_WORD_MAX,
  J2W68_MACRO_WORD_MIN, J2W68_MASTER_CMD, J2W68_PROGRAMMING_HEADER_BYTES, J2W68_SEQUENCE_BYTES_PER_STEP,
  J2W68_MB_LIGHTS, J2W68_MB_MODE, J2W68_MC_LIGHTS, J2W68_ME_MODE, J2W68_ME_RECORD_BYTES, J2W68_MT_MODE, J2W68_MT_RECORD_BYTES,
  J2W68_PROG_CMD, J2W68_SEQ_CMD, j2w68FactoryKeyRecord, j2w68KeyRecordOffset, j2w68MagRecordOffset, j2w68MbLightOffset,
  j2w68McLightOffset, j2w68MeRecordOffset, j2w68MtRecordOffset, J2W68_KEY_TYPE, J2W68_ME_CMD, J2W68_ME_UNIFY_ADDRESS,
  J2W68_REMAP_MODE, J2W68_STEP_TYPE, j2w68MouseActionOf, type J2w68DevCfgField,
  type J2w68MbLightName, type J2w68McLightName,
} from './j2w68_protocol.ts';

function requireImage(bytes: Uint8Array, length: number, name: string) {
  if (!(bytes instanceof Uint8Array) || bytes.length !== length) {
    throw new RangeError(`${name} must be a complete ${length}-byte image`);
  }
}

function logicalOf(frame: J2w68Frame, command: number, name: string) {
  const logical = j2w68FrameLogical(frame);
  if (logical[0] !== 0x08 || logical[1] !== command) throw new RangeError(`Not a ${name} frame`);
  return logical;
}

const le16 = (bytes: Uint8Array, offset: number) => bytes[offset] | (bytes[offset + 1] << 8);

export function diffJ2w68Images(before: Uint8Array, after: Uint8Array) {
  if (before.length !== after.length) throw new RangeError('Images differ in length');
  const changed: number[] = [];
  for (let i = 0; i < before.length; i++) if (before[i] !== after[i]) changed.push(i);
  return changed;
}

function sameBytes(a: Uint8Array, b: Uint8Array) {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

// ---------------------------------------------------------------------------
// Magnetic bank: MAG_CFG single set. The frame's bank byte must name the bank
// whose image is supplied; the reserved byte and all other records are kept.

// The firmware default a MAG_CFG single reset writes: rt_on 1, head 50, down
// (RT press) 30, up (RT release) 30, fix_down 180, fix_up 30, dead 0 — not the
// host MagCfgReset literals 0/50/50/50/200/100/10. Measured on M3 Space
// (claude-m-subcommands-20261122t194424z): from the factory record
// `00 00 | 50 30 30 180 30 0` only rt_on changed 0 → 1, so the six LE16 fields
// were already these values. Through Studio (claude-studio-controls-20261123t164555z)
// M1 Space at fix_down 190 read back rt_on 1 and fix_down 180: the firmware
// rewrites the stored values, not only the flag; and claude-studio-last-20261123t165246z
// reset a record with every field moved (rt_on 0, 60, 40, 45, 190, 35, 5) to exactly
// this record, so the firmware rewrites all seven fields.
// The reserved byte (record byte 1) was 0 and is kept; a record with another
// reserved value is refused.
export const J2W68_MAG_RESET_DEFAULT = {
  rtOn: 1, rtHeadValue: 50, rtDownValue: 30, rtUpValue: 30, fixDownValue: 180, fixUpValue: 30, fixDeadValue: 0,
} as const;

export function expectJ2w68MagBankAfter(bank: Uint8Array, bankIndex: 0 | 1 | 2, frame: J2w68Frame) {
  requireImage(bank, J2W68_IMAGE_BYTES.MAG_BANK, 'Magnetic bank');
  const logical = logicalOf(frame, J2W68_MASTER_CMD.MAG_CFG, 'MAG_CFG');
  if (logical[2] !== 0x01 && logical[2] !== 0x02) throw new RangeError('Only the MAG_CFG single set and single reset have a measured effect');
  if (logical[3] !== bankIndex) throw new RangeError('The frame targets a different magnetic bank');
  const offset = j2w68MagRecordOffset(logical[4], logical[5]);
  const after = Uint8Array.from(bank);
  if (logical[2] === 0x02) {
    if (logical.subarray(6).some(byte => byte !== 0)) throw new RangeError('The measured MAG_CFG reset carries nothing after the column');
    if (bank[offset + 1] !== 0) throw new RangeError('A MAG_CFG reset was measured only on a record whose reserved byte is 0');
    const d = J2W68_MAG_RESET_DEFAULT;
    after[offset] = d.rtOn;
    const view = new DataView(after.buffer, after.byteOffset, after.byteLength);
    [d.rtHeadValue, d.rtDownValue, d.rtUpValue, d.fixDownValue, d.fixUpValue, d.fixDeadValue]
      .forEach((value, i) => view.setUint16(offset + 2 + 2 * i, value, true));
    return after;
  }
  after[offset] = logical[6];
  after.set(logical.subarray(7, 19), offset + 2);
  return after;
}

// ---------------------------------------------------------------------------
// Programming pages. The six u4 words at key_t[28..52) are firmware RAM
// addresses of the macro step arrays: a macro write assigns new ones, a reset
// keeps them, and a save + reboot relocates them. Compare macro records only
// with the words masked.

const wordsOffset = J2W68_KEY_FIELD.progWords;

export function maskJ2w68MacroWords(page: Uint8Array) {
  requireImage(page, J2W68_IMAGE_BYTES.PROGRAMMING, 'Programming page');
  const masked = Uint8Array.from(page);
  for (let row = 0; row < 5; row++) {
    for (let col = 0; col < 15; col++) {
      const start = j2w68KeyRecordOffset(row, col) + wordsOffset;
      masked.fill(0, start, start + J2W68_MACRO_WORD_BYTES);
    }
  }
  return masked;
}

function recordWithoutWords(page: Uint8Array, offset: number) {
  const record = Uint8Array.from(page.subarray(offset, offset + J2W68_KEY_RECORD_BYTES));
  record.fill(0, wordsOffset, wordsOffset + J2W68_MACRO_WORD_BYTES);
  return record;
}

function requireFactoryRecord(page: Uint8Array, row: number, col: number, what: string) {
  const offset = j2w68KeyRecordOffset(row, col);
  if (!sameBytes(recordWithoutWords(page, offset), j2w68FactoryKeyRecord(row, col))) {
    throw new RangeError(`${what} was only measured on a default record`);
  }
  return offset;
}

// Fields that a reset, or a set of another family, returns to the factory value:
// those of the measured reset preimages (remap, DKS, FN, MEDIA and macro
// records) and the mouse type, mouse fields and rapid-fire interval that a set
// of another family cleared (claude-x-key2-20261123t150743z: DKS over a
// rapid-fire remap cleared mod mode and interval, media over a DKS mouse cleared
// the DKS type and button). dks.interval is included because a DKS write with a
// non-default interval stores it there. A reset of a mouse or rapid-fire record
// and of a non-default DKS interval is an extrapolation of these that only the
// complete readback confirms. key_t.locked is not included: a locked record
// takes nothing but the bare unlock frame.
const f0 = J2W68_KEY_FIELD;
const resettableFields = new Set<number>([
  f0.mode, f0.mediaIndex, f0.mediaData, f0.layerNum,
  f0.modType, f0.modKeyRow, f0.modKeyCol, f0.modMsButton, f0.modMsX, f0.modMsX + 1, f0.modMsY, f0.modMsY + 1, f0.modMsWheel,
  f0.modMode, f0.modInterval, f0.modInterval + 1,
  f0.progStep, f0.progStep + 1, f0.progIsRoll, f0.progIsCombo, f0.progRollDelay, f0.progRollDelay + 1,
  f0.dksType, f0.dksKeyRow, f0.dksKeyCol, f0.dksMsButton, f0.dksMsX, f0.dksMsX + 1, f0.dksMsY, f0.dksMsY + 1, f0.dksMsWheel,
  f0.dksInterval, f0.dksInterval + 1,
]);

// True when PROG_SINGE_RESET of this record has a predicted after-image.
export function isJ2w68KeyRecordResettable(page: Uint8Array, row: number, col: number) {
  requireImage(page, J2W68_IMAGE_BYTES.PROGRAMMING, 'Programming page');
  const offset = j2w68KeyRecordOffset(row, col);
  const factory = j2w68FactoryKeyRecord(row, col);
  return recordWithoutWords(page, offset).every((byte, i) => byte === factory[i] || resettableFields.has(i));
}

// True when the record (macro words ignored) equals its factory default, the
// only preimage on which set frames were measured.
export function isJ2w68KeyRecordDefault(page: Uint8Array, row: number, col: number) {
  requireImage(page, J2W68_IMAGE_BYTES.PROGRAMMING, 'Programming page');
  return sameBytes(recordWithoutWords(page, j2w68KeyRecordOffset(row, col)), j2w68FactoryKeyRecord(row, col));
}

// Bytes a macro header writes into key_t: mode and prog_key_t step, is_roll,
// is_combo and roll_delay (the six words are firmware-assigned).
const macroFields = new Set<number>([
  J2W68_KEY_FIELD.mode, J2W68_KEY_FIELD.progStep, J2W68_KEY_FIELD.progStep + 1, J2W68_KEY_FIELD.progIsRoll,
  J2W68_KEY_FIELD.progIsCombo, J2W68_KEY_FIELD.progRollDelay, J2W68_KEY_FIELD.progRollDelay + 1,
]);

// True when the record holds a macro (mode PROG) and differs from its factory
// default only in the fields a macro header writes (macro words ignored): the
// record a macro "edit" may overwrite. Overwriting an existing macro was not
// measured on hardware; only the complete readback can confirm it.
export function isJ2w68KeyRecordMacro(page: Uint8Array, row: number, col: number) {
  requireImage(page, J2W68_IMAGE_BYTES.PROGRAMMING, 'Programming page');
  const record = recordWithoutWords(page, j2w68KeyRecordOffset(row, col));
  const factory = j2w68FactoryKeyRecord(row, col);
  return record[J2W68_KEY_FIELD.mode] === J2W68_KEY_MODE.PROG && record.every((byte, i) => byte === factory[i] || macroFields.has(i));
}

// The six LE32 words of a record lie in the firmware RAM range a macro write produced.
export function hasJ2w68MacroRamWords(page: Uint8Array, row: number, col: number) {
  const start = j2w68KeyRecordOffset(row, col) + wordsOffset;
  const view = new DataView(page.buffer, page.byteOffset, page.byteLength);
  for (let i = 0; i < J2W68_MACRO_WORD_COUNT; i++) {
    const word = view.getUint32(start + 4 * i, true);
    if (word < J2W68_MACRO_WORD_MIN || word > J2W68_MACRO_WORD_MAX) return false;
  }
  return true;
}

// prog_key_t step count, is_roll, is_combo, roll_delay and its two pad bytes:
// what a set over a macro record leaves behind (claude-studio-clean-stale-
// 20261123t152141z: after macro + remap the record differed from the factory
// record only in mod.mode, step count and is_combo, with zero words).
const macroLeftoverStart = J2W68_KEY_FIELD.progStep;
const macroLeftoverEnd = J2W68_KEY_FIELD.progWords;

// True when a record that is not a macro (mode other than PROG) still holds
// prog_key_t values other than the factory ones: the remains of a set over a
// macro. Only a reset (or a new macro) was measured on such a record.
export function hasJ2w68MacroLeftovers(page: Uint8Array, row: number, col: number) {
  requireImage(page, J2W68_IMAGE_BYTES.PROGRAMMING, 'Programming page');
  const offset = j2w68KeyRecordOffset(row, col);
  if (page[offset + J2W68_KEY_FIELD.mode] === J2W68_KEY_MODE.PROG) return false;
  const factory = j2w68FactoryKeyRecord(row, col);
  for (let i = macroLeftoverStart; i < macroLeftoverEnd; i++) if (page[offset + i] !== factory[i]) return true;
  return false;
}

// Returns a resettable record to its factory image in place, keeping or zeroing its six words.
function clearToFactory(page: Uint8Array, row: number, col: number, words: 'keep' | 'zero') {
  const offset = j2w68KeyRecordOffset(row, col);
  const factory = j2w68FactoryKeyRecord(row, col);
  if (words === 'keep') factory.set(page.subarray(offset + wordsOffset, offset + wordsOffset + J2W68_MACRO_WORD_BYTES), wordsOffset);
  page.set(factory, offset);
  return offset;
}

function allStepOf(page: Uint8Array) {
  return new DataView(page.buffer, page.byteOffset, page.byteLength).getUint32(4, true);
}

// The page's all_step (u4 at bytes 4–7): the value every KEY frame other than
// the bare lock toggle must carry in bytes 4–5 to keep it.
export function j2w68ProgrammingAllStep(page: Uint8Array) {
  requireImage(page, J2W68_IMAGE_BYTES.PROGRAMMING, 'Programming page');
  return allStepOf(page);
}

function setAllStep(page: Uint8Array, value: number) {
  new DataView(page.buffer, page.byteOffset, page.byteLength).setUint32(4, value, true);
}

// The target bytes 9–19 of a MOD or DKS set, checked against the measured
// shapes and the record before the set. mod_key_t and dks_key_t share the
// layout type, key_row, key_col, ms_button, ms_x, ms_y, ms_wheel; frame bytes
// 10–15 carry key_row/key_col for type 0 and the mouse fields for type 1.
// Transitions inside one family that only the readback could decide are refused:
// a mouse target over a target other than the key's default one (would the
// firmware keep it?), and a remap without rapid fire over a stored interval.
function checkTargetFrame(page: Uint8Array, row: number, col: number, family: number, logical: Uint8Array) {
  const f = J2W68_KEY_FIELD;
  const o = j2w68KeyRecordOffset(row, col);
  const type = logical[9];
  if (type === J2W68_KEY_TYPE.KEY) {
    if (logical[10] < 1 || logical[10] > 5 || logical[11] > 14 || logical.subarray(12, 16).some(byte => byte !== 0)) {
      throw new RangeError('Not a measured key target');
    }
  } else if (type === J2W68_KEY_TYPE.MOUSE) {
    if (j2w68MouseActionOf({ button: logical[10], x: le16(logical, 11), y: le16(logical, 13), wheel: logical[15] }) === null) {
      throw new RangeError('Not a stock mouse target (button 1/2/4, wheel 1/ff or a ±8 move)');
    }
  } else {
    throw new RangeError('Unmeasured target type');
  }
  // Byte 19 (KEY_DKS_INTERVAL_TO_ALL) = 1 was measured only on a DKS set with a
  // key pair (claude-x-dksall-20261123t181930z).
  if (logical[19] !== 0 && !(logical[19] === 1 && family === J2W68_KEY_MODE.DKS && type === J2W68_KEY_TYPE.KEY)) {
    throw new RangeError('Byte 19 (DKS interval to all) was measured only as 0, or as 1 on a DKS set with a key pair');
  }
  if (family === J2W68_KEY_MODE.MOD) {
    const mode = logical[16];
    const interval = le16(logical, 17);
    if (mode > J2W68_REMAP_MODE.RAPID_FIRE) throw new RangeError('Unmeasured remap mode');
    if (mode === J2W68_REMAP_MODE.RAPID_FIRE ? interval === 0 : interval !== 0) throw new RangeError('Only a rapid-fire remap (mode 2) carries an interval');
    if (page[o + f.mode] === J2W68_KEY_MODE.MOD) {
      if (type === J2W68_KEY_TYPE.MOUSE && page[o + f.modType] === J2W68_KEY_TYPE.KEY &&
          (page[o + f.modKeyRow] !== row + 1 || page[o + f.modKeyCol] !== col)) {
        throw new RangeError('A mouse target over a remap to another key was not measured: reset the key first');
      }
      if (mode !== J2W68_REMAP_MODE.RAPID_FIRE && le16(page, o + f.modInterval) !== 0) {
        throw new RangeError('Replacing rapid fire by a remap without it was not measured: reset the key first');
      }
    }
    return;
  }
  if (logical[16] !== 0) throw new RangeError('DKS byte 16 was measured only as 0');
  if (page[o + f.mode] === J2W68_KEY_MODE.DKS && type === J2W68_KEY_TYPE.MOUSE && page[o + f.dksType] === J2W68_KEY_TYPE.KEY) {
    const factory = j2w68FactoryKeyRecord(row, col);
    if (page[o + f.dksKeyRow] !== factory[f.dksKeyRow] || page[o + f.dksKeyCol] !== factory[f.dksKeyCol]) {
      throw new RangeError('A DKS mouse button over a DKS pair other than the default was not measured: reset the key first');
    }
  }
}

// Writes the frame's target into a record whose family fields are at their
// defaults; `typeAt` is the offset of mod_key_t.type or dks_key_t.type.
function writeTarget(after: Uint8Array, typeAt: number, logical: Uint8Array) {
  if (logical[9] === J2W68_KEY_TYPE.KEY) {
    after[typeAt + 1] = logical[10];
    after[typeAt + 2] = logical[11];
  } else {
    after[typeAt + 3] = logical[10];
    after.set(logical.subarray(11, 15), typeAt + 4);
    after[typeAt + 8] = logical[15];
  }
}

export type J2w68ProgrammingExpectation = {
  // The expected page; words of `macroRecords` are copied from the preimage.
  expected: Uint8Array;
  // Records whose six words the firmware reassigns and that are masked by matches().
  macroRecords: { row: number; col: number }[];
  matches(actual: Uint8Array): boolean;
};

// Applies a sequence of KEY / KEY_SEQ frames, all sent while the page's layer
// was active. Measured: MOD remap (key and mouse targets, rapid fire), DKS (key
// and mouse button), FN and MEDIA sets with an unchanged total step count, on a
// default record or over another assignment (claude-x-keyover, claude-x-key2);
// PROG_SINGE_RESET of remap, DKS, FN, MEDIA and macro records; macro headers
// (each followed by its KEY_SEQ packs); and the bare LOCK frame, which changes
// only key_t.locked. Key modes 5 and above and every unmeasured transition throw.
export function expectJ2w68ProgrammingAfter(
  page: Uint8Array, frames: J2w68Frame | readonly J2w68Frame[],
): J2w68ProgrammingExpectation {
  requireImage(page, J2W68_IMAGE_BYTES.PROGRAMMING, 'Programming page');
  const queue = (Array.isArray(frames) ? frames : [frames]).map(frame => j2w68FrameLogical(frame));
  const after = Uint8Array.from(page);
  const macroRecords: { row: number; col: number }[] = [];
  const f = J2W68_KEY_FIELD;
  for (let index = 0; index < queue.length; index++) {
    const logical = queue[index];
    if (logical[0] !== 0x08 || logical[1] !== J2W68_MASTER_CMD.KEY) throw new RangeError('Not a KEY frame');
    const row = logical[6];
    const col = logical[7];
    const allStep = le16(logical, 4);
    const at = j2w68KeyRecordOffset(row, col);
    const locked = after[at + f.locked];
    if (locked > 1) throw new RangeError('This record holds an unmeasured lock value');
    if (logical[2] === J2W68_PROG_CMD.PROG_SINGE_RESET) {
      if (locked) throw new RangeError('A reset of a locked key was not measured: unlock the key first');
      const offset = at;
      const factory = j2w68FactoryKeyRecord(row, col);
      const current = recordWithoutWords(after, offset);
      if (current.some((byte, i) => byte !== factory[i] && !resettableFields.has(i))) {
        throw new RangeError('A reset was only measured on remap, DKS and macro records');
      }
      factory.set(after.subarray(offset + wordsOffset, offset + wordsOffset + J2W68_MACRO_WORD_BYTES), wordsOffset);
      after.set(factory, offset);
      setAllStep(after, allStep);
      continue;
    }
    if (logical[2] !== J2W68_PROG_CMD.PROG_SINGE_SET) throw new RangeError('Only single set and single reset were measured');
    // Byte 8 = (locked << 4) | family. A lock bit that differs from the record's
    // changes only key_t.locked (claude-x-key2-20261123t150743z: 0x10 locked a
    // media record without touching mode or media, 0x00 unlocked it), measured
    // with the bare stock LOCK frame (nothing from byte 9 on).
    const lockBit = logical[8] >> 4;
    const bare = (logical[8] & 0x0f) === 0 && logical.subarray(9).every(byte => byte === 0);
    if (lockBit > 1) throw new RangeError('Unmeasured KEY lock bits');
    if (locked && !(lockBit === 0 && bare)) {
      throw new RangeError('This key is locked: only the bare unlock frame was measured on a locked record; unlock it first');
    }
    if (lockBit !== locked) {
      if (!bare) throw new RangeError('A lock change was measured only with the bare stock LOCK frame');
      if (allStep !== allStepOf(after)) throw new RangeError('A KEY frame that changes the total step count was not measured');
      after[at + f.locked] = lockBit;
      continue;
    }
    const mode = logical[8];
    if (mode === J2W68_KEY_MODE.PROG) {
      // A default record (stale words allowed: claude-phys-stale), an existing macro
      // record (edit), or another assignment, whose fields return to their defaults
      // first (a macro over a remap reset the mod target: claude-x-keyover-20261123t144443z).
      let offset: number;
      if (isJ2w68KeyRecordMacro(after, row, col)) offset = j2w68KeyRecordOffset(row, col);
      else if (isJ2w68KeyRecordResettable(after, row, col)) offset = clearToFactory(after, row, col, 'keep');
      else offset = requireFactoryRecord(after, row, col, 'A macro write');
      const steps = le16(logical, 9);
      const packs = queue.slice(index + 1, index + 1 + steps);
      if (packs.length !== steps || packs.some((pack, i) => pack[0] !== 0x08 || pack[1] !== J2W68_MASTER_CMD.KEY_SEQ ||
          pack[2] !== J2W68_SEQ_CMD.SET || le16(pack, 3) !== steps || le16(pack, 5) !== i || pack[7] !== 1 ||
          pack[8] !== col || pack[9] !== row || le16(pack, 10) !== steps)) {
        throw new RangeError('A macro header must be followed by its one-step KEY_SEQ packs');
      }
      index += steps;
      after[offset + f.mode] = J2W68_KEY_MODE.PROG;
      after.set(logical.subarray(9, 11), offset + f.progStep);
      after[offset + f.progIsRoll] = logical[11];
      after[offset + f.progIsCombo] = logical[12];
      after.set(logical.subarray(13, 15), offset + f.progRollDelay);
      setAllStep(after, allStep);
      macroRecords.push({ row, col });
      continue;
    }
    const names: Record<number, string> = {
      [J2W68_KEY_MODE.MOD]: 'A remap', [J2W68_KEY_MODE.DKS]: 'A DKS write',
      [J2W68_KEY_MODE.FN]: 'An FN write', [J2W68_KEY_MODE.MEDIA]: 'A MEDIA write',
    };
    if (!(mode in names)) {
      // Set frames with key modes 5 and above were stored but inert (claude-phys7-20261124t134449z);
      // SNAP (5) is written only by the counter-strafe selector.
      throw new RangeError(`A KEY set with key mode ${mode}${mode === J2W68_KEY_MODE.SNAP ? ' (SNAP)' : ''} has no complete-page measurement`);
    }
    if (mode === J2W68_KEY_MODE.MOD || mode === J2W68_KEY_MODE.DKS) checkTargetFrame(after, row, col, mode, logical);
    // claude-x-keyover-20261123t144443z: a set over another assignment returns the
    // previous mode's fields to their defaults and writes the new ones (DKS → remap,
    // remap → FN, FN → media, media → DKS, remap over remap). A set over a macro
    // record ends the macro: the record takes the new mode and fields, its six
    // words become zero and the page total is the frame's KEY_ALL_STEP (the
    // remaining total), but prog_key_t step count, is_roll, is_combo and
    // roll_delay keep their macro values until a reset (measured with a remap,
    // claude-x-keyover and claude-studio-clean-stale-20261123t152141z; the same
    // rule is predicted for DKS, FN and media).
    let offset: number;
    if (isJ2w68KeyRecordMacro(after, row, col) && le16(after, j2w68KeyRecordOffset(row, col) + f.progStep) > 0) {
      const remaining = allStepOf(after) - le16(after, j2w68KeyRecordOffset(row, col) + f.progStep);
      if (allStep !== remaining) throw new RangeError('A set over a macro must carry the layer total without that macro');
      const start = j2w68KeyRecordOffset(row, col);
      const leftover = Uint8Array.from(after.subarray(start + macroLeftoverStart, start + macroLeftoverEnd));
      offset = clearToFactory(after, row, col, 'zero');
      after.set(leftover, offset + macroLeftoverStart);
      setAllStep(after, allStep);
    } else {
      if (hasJ2w68MacroLeftovers(after, row, col)) {
        throw new RangeError('This key keeps the step count and flags of an ended macro; a set over them was not measured: reset the key first');
      }
      offset = isJ2w68KeyRecordDefault(after, row, col) || !isJ2w68KeyRecordResettable(after, row, col)
        ? requireFactoryRecord(after, row, col, names[mode]) : clearToFactory(after, row, col, 'keep');
      if (allStep !== allStepOf(after)) throw new RangeError('A KEY frame that changes the total step count was not measured');
    }
    if (mode === J2W68_KEY_MODE.MOD) {
      // claude-x-key2: type 0 stores the target row/column, type 1 the four mouse
      // fields (the type-0 target stays); every frame stores type, mode and interval.
      after[offset + f.modType] = logical[9];
      writeTarget(after, offset + f.modType, logical);
      after[offset + f.modMode] = logical[16];
      after.set(logical.subarray(17, 19), offset + f.modInterval);
    } else if (mode === J2W68_KEY_MODE.FN) {
      // claude-m-subcommands: mode 0→3 and layer.layer_num ff→n.
      after[offset + f.mode] = J2W68_KEY_MODE.FN;
      after[offset + f.layerNum] = logical[9];
    } else if (mode === J2W68_KEY_MODE.MEDIA) {
      // claude-m-subcommands: mode 0→2 and media { index, data } as sent; the
      // MEIDA_UP_CLEAR byte left no visible field.
      after[offset + f.mode] = J2W68_KEY_MODE.MEDIA;
      after[offset + f.mediaIndex] = logical[9];
      after[offset + f.mediaData] = logical[10];
    } else {
      // claude-x-key2: DKS mouse left → dks type 1 and dks ms_button 1, the pair kept.
      after[offset + f.mode] = J2W68_KEY_MODE.DKS;
      after[offset + f.dksType] = logical[9];
      writeTarget(after, offset + f.dksType, logical);
      after.set(logical.subarray(17, 19), offset + f.dksInterval);
      // claude-x-dksall-20261123t181930z: byte 19 = 1 also gives every one of the
      // 75 records of the active page that dks.interval; nothing else changes.
      if (logical[19] === 1) {
        for (let index = 0; index < 75; index++) {
          after.set(logical.subarray(17, 19), J2W68_PROGRAMMING_HEADER_BYTES + J2W68_KEY_RECORD_BYTES * index + f.dksInterval);
        }
      }
    }
  }
  const maskRecords = (image: Uint8Array) => {
    const copy = Uint8Array.from(image);
    for (const { row, col } of macroRecords) {
      const start = j2w68KeyRecordOffset(row, col) + wordsOffset;
      copy.fill(0, start, start + J2W68_MACRO_WORD_BYTES);
    }
    return copy;
  };
  const maskedExpected = maskRecords(after);
  return {
    expected: after,
    macroRecords,
    // Every byte is fixed except the six words of each written macro record,
    // which must be six words in the firmware RAM range.
    matches: actual => actual instanceof Uint8Array && actual.length === after.length && sameBytes(maskRecords(actual), maskedExpected) &&
      macroRecords.every(({ row, col }) => hasJ2w68MacroRamWords(actual, row, col)),
  };
}

// The expected KEY_M*_SEQ_INIT content of a layer: the mode-1 records of the
// page in row-major order, each as its sequence block. `known` gives the steps
// of the records whose content is known (by record index); the others are null
// and cannot be compared. Returns null when the page total disagrees with the
// sum of its macro records (an unmeasured layout).
export type J2w68MacroStepValue = J2w68MacroStep;
export function expectJ2w68LayerSequence(page: Uint8Array, known: Readonly<Record<number, readonly J2w68MacroStepValue[]>>) {
  requireImage(page, J2W68_IMAGE_BYTES.PROGRAMMING, 'Programming page');
  const records: { recordIndex: number; offset: number; count: number; block: Uint8Array | null }[] = [];
  // Known records whose step count on the page differs from the steps written: a mismatch.
  const conflicts: { recordIndex: number; count: number; known: number }[] = [];
  let offset = 0;
  for (let index = 0; index < 75; index++) {
    const base = J2W68_PROGRAMMING_HEADER_BYTES + J2W68_KEY_RECORD_BYTES * index;
    if (page[base + J2W68_KEY_FIELD.mode] !== J2W68_KEY_MODE.PROG) continue;
    const count = le16(page, base + J2W68_KEY_FIELD.progStep);
    const steps = Object.hasOwn(known, index) ? known[index] : undefined;
    if (steps && steps.length !== count) conflicts.push({ recordIndex: index, count, known: steps.length });
    const block = steps && steps.length === count ? expectJ2w68MacroSequenceBlock(steps) : null;
    records.push({ recordIndex: index, offset, count, block });
    offset += J2W68_SEQUENCE_BYTES_PER_STEP * count;
  }
  if (offset !== J2W68_SEQUENCE_BYTES_PER_STEP * allStepOf(page)) return null;
  return {
    length: offset, records, conflicts,
    // True when every known block is at its place in `actual`.
    matches(actual: Uint8Array) {
      return actual.length === offset && records.every(({ offset: at, block }) =>
        !block || sameBytes(actual.subarray(at, at + block.length), block));
    },
  };
}

// Counter-strafe on page 0x13 (layer 3 active). All twelve transitions between
// the four consistent states were measured (claude-t-counter-20261122t213636z):
// OFF writes key_t.mode 0 to W (1,2), A (2,1), S (2,2) and D (2,3), WASD_ON
// writes 4 to all four, SNAP_ON writes 5 to A and D only, and no other byte of
// the page changes. The W/A/S/D records were otherwise at their default records,
// so that is required here too. The frame must carry the page's all_step in
// bytes 4–5 (see encodeJ2w68CounterStrafe), which then stays unchanged.
const counterStrafeKeys = { w: [1, 2], a: [2, 1], s: [2, 2], d: [2, 3] } as const;
const modeAt = (row: number, col: number) => j2w68KeyRecordOffset(row, col) + J2W68_KEY_FIELD.mode;

// True when the W/A/S/D records equal their default records apart from the mode
// byte (macro words ignored), the only case the counter-strafe matrix covers.
export function isJ2w68CounterStrafeBaseDefault(page: Uint8Array) {
  requireImage(page, J2W68_IMAGE_BYTES.PROGRAMMING, 'Programming page');
  return Object.values(counterStrafeKeys).every(([row, col]) => {
    const record = recordWithoutWords(page, j2w68KeyRecordOffset(row, col));
    record[J2W68_KEY_FIELD.mode] = 0;
    return sameBytes(record, j2w68FactoryKeyRecord(row, col));
  });
}

export function readJ2w68CounterStrafe(page: Uint8Array): 'off' | 'wasdDks' | 'snap' | 'mixed' | null {
  requireImage(page, J2W68_IMAGE_BYTES.PROGRAMMING, 'Programming page');
  const [w, a, s, d] = (['w', 'a', 's', 'd'] as const).map(key => page[modeAt(counterStrafeKeys[key][0], counterStrafeKeys[key][1])]);
  if (w !== s || a !== d) return null;
  if (w === 0 && a === 0) return 'off';
  if (w === J2W68_KEY_MODE.DKS && a === J2W68_KEY_MODE.DKS) return 'wasdDks';
  if ((w === 0 || w === J2W68_KEY_MODE.DKS) && a === J2W68_KEY_MODE.SNAP) return w === 0 ? 'snap' : 'mixed';
  return null;
}

export function expectJ2w68CounterStrafeAfter(page: Uint8Array, frame: J2w68Frame) {
  const logical = logicalOf(frame, J2W68_MASTER_CMD.KEY, 'KEY');
  if (readJ2w68CounterStrafe(page) === null) throw new RangeError('The counter-strafe markers of this page are not in a measured state');
  if (!isJ2w68CounterStrafeBaseDefault(page)) {
    throw new RangeError('The W, A, S or D record differs from its default record apart from the mode byte');
  }
  const values: Record<number, [number, readonly (readonly [number, number])[]]> = {
    [J2W68_PROG_CMD.WASD_DKS_SNAP_SET_OFF]: [0, Object.values(counterStrafeKeys)],
    [J2W68_PROG_CMD.WASD_DKS_SET_ON]: [J2W68_KEY_MODE.DKS, Object.values(counterStrafeKeys)],
    [J2W68_PROG_CMD.SNAP_TAB_SET_ON]: [J2W68_KEY_MODE.SNAP, [counterStrafeKeys.a, counterStrafeKeys.d]],
  };
  const entry = values[logical[2]];
  if (!entry || logical[3] !== 0 || logical.subarray(6).some(byte => byte !== 0)) throw new RangeError('Not a measured counter-strafe frame');
  // The selector stores bytes 4–5 into all_step (claude-x-cs-allstep-20261123t181817z:
  // zeros took a layer-3 total of 4 to 0); only the page's current total keeps it
  // (claude-x-cs-allstep2-20261123t181851z), so nothing else is predicted.
  if (allStepOf(page) > 0xffff || le16(logical, 4) !== allStepOf(page)) {
    throw new RangeError(`A counter-strafe selector must carry the page's macro step total (${allStepOf(page)}) in bytes 4–5; it would overwrite all_step`);
  }
  const after = Uint8Array.from(page);
  for (const [row, col] of entry[1]) after[modeAt(row, col)] = entry[0];
  return after;
}

// KEY_M1/M2/M3_SEQ_INIT block for one record: LE16 intervals, then types,
// columns, one-based rows, mouse buttons and states, one byte per step each.
// A mouse step (type 1) has column and row 0 and its button in the mouse array
// (claude-x-mstep-20261123t150848z: key 8 = types 0,1,1,0 / columns 1,0,0,1 /
// rows 3,0,0,3 / mouse 0,2,2,0). The page holds the blocks of all macro records
// in record order. Before a save and reboot firmware 1.5.7 returned zeros
// instead of the RAM steps.
export function expectJ2w68MacroSequenceBlock(steps: readonly J2w68MacroStepValue[]) {
  const n = steps.length;
  const block = new Uint8Array(7 * n);
  steps.forEach(({ row, col, down, interval, button }, i) => {
    block[2 * i] = interval & 0xff;
    block[2 * i + 1] = interval >> 8;
    const mouse = button !== undefined && (button as number) !== 0;
    block[2 * n + i] = mouse ? J2W68_STEP_TYPE.MOUSE : J2W68_STEP_TYPE.KEY;
    block[3 * n + i] = mouse ? 0 : col;
    block[4 * n + i] = mouse ? 0 : row;
    block[5 * n + i] = mouse ? button : 0;
    block[6 * n + i] = down ? 1 : 0;
  });
  return block;
}

// ---------------------------------------------------------------------------
// DEV_INIT. Only one-field changes were measured (key_layer, mag_cfg_layer
// and each of the seven settings fields); a changed fps_enhance or pfm_mode
// reboots the keyboard instead of producing a RAM after-image.

export function expectJ2w68DevInitAfter(devInit: Uint8Array, frame: J2w68Frame) {
  requireImage(devInit, J2W68_IMAGE_BYTES.DEV_INIT, 'DEV_INIT');
  const logical = logicalOf(frame, J2W68_MASTER_CMD.DEV, 'DEV');
  const after = Uint8Array.from(devInit);
  after.set(logical.subarray(2, 15), 0);
  const changed = diffJ2w68Images(devInit, after).map(i => J2W68_DEV_CFG_FIELDS[i]);
  const frozen: readonly J2w68DevCfgField[] = ['devMode', 'transMode'];
  if (changed.some(name => frozen.includes(name))) throw new RangeError('dev_mode and trans_mode changes are not supported');
  if (changed.includes('fpsEnhance') || changed.includes('pfmMode')) {
    throw new RangeError('A changed fps_enhance or pfm_mode reboots the keyboard; there is no RAM after-image');
  }
  if (changed.length > 1) throw new RangeError('Only one-field DEV changes were measured');
  return after;
}

// ---------------------------------------------------------------------------
// LIGHT_INIT: the frame's 18 bytes replace the page.

export function expectJ2w68LightConfigAfter(page: Uint8Array, frame: J2w68Frame) {
  requireImage(page, J2W68_IMAGE_BYTES.LIGHT_CFG, 'LIGHT_INIT page');
  return Uint8Array.from(logicalOf(frame, J2W68_MASTER_CMD.LIGHT_CFG, 'LIGHT_CFG').subarray(2, 20));
}

// ---------------------------------------------------------------------------
// MB_INIT. Sending a preset activates it (page[0]) and stores only these frame
// fields into its mb_light record; speed2 is never stored. EQ stores mode,
// back_mode, back_speed and spec_style at page[2..8); its gains are not readable.

export type J2w68MbStoredField = 'dir' | 'isCustomRgb' | 'rgb' | 'speed1';
const allStored: readonly J2w68MbStoredField[] = ['dir', 'isCustomRgb', 'rgb', 'speed1'];
const colourStored: readonly J2w68MbStoredField[] = ['isCustomRgb', 'rgb', 'speed1'];

export const J2W68_MB_STORED_FIELDS: Readonly<Record<J2w68MbLightName, readonly J2w68MbStoredField[]>> = {
  normally: ['rgb'],
  breath: colourStored,
  gradient: ['speed1'],
  stream: allStored,
  star: ['rgb', 'speed1'],
  roll: allStored,
  ripple: colourStored,
  wind: ['dir', 'rgb', 'speed1'],
  wave: colourStored,
  ladder: allStored,
  rain: colourStored,
  cross: colourStored,
  bump: colourStored,
  wv: colourStored,
  rotation: colourStored,
  blink: allStored,
  donut: colourStored,
  love: colourStored,
  moba: colourStored,
  fps: colourStored,
  helix: colourStored,
};

export function expectJ2w68MixButtomAfter(page: Uint8Array, frame: J2w68Frame) {
  requireImage(page, J2W68_IMAGE_BYTES.MB, 'MB_INIT page');
  const logical = logicalOf(frame, J2W68_MASTER_CMD.MB, 'MB');
  const mode = logical[2];
  const after = Uint8Array.from(page);
  after[0] = mode;
  if (mode === J2W68_MB_MODE.EQ) {
    after[2] = logical[8];
    after[3] = logical[9];
    after.set(logical.subarray(4, 8), 4);
    return after;
  }
  // NONE, ASSOCIATE and DARK change only the active preset byte (claude-x-gaps-20261123t144133z).
  if (mode === J2W68_MB_MODE.NONE || mode === J2W68_MB_MODE.ASSOCIATE || mode === J2W68_MB_MODE.DARK) return after;
  const light = J2W68_MB_LIGHTS.find(candidate => candidate.mode === mode);
  if (!light) throw new RangeError('This MB mode has no measured effect');
  const offset = j2w68MbLightOffset(mode);
  for (const field of J2W68_MB_STORED_FIELDS[light.name]) {
    if (field === 'dir') after[offset] = logical[3];
    if (field === 'isCustomRgb') after[offset + 2] = logical[8];
    if (field === 'rgb') after.set(logical.subarray(9, 12), offset + 3);
    if (field === 'speed1') after.set(logical.subarray(4, 6), offset + 6);
  }
  return after;
}

// ---------------------------------------------------------------------------
// MC_INIT (claude-k-auxlight, claude-x-gaps2). Sending a mode activates it
// (page[0]) and stores only these fields of its mc_light record; speed2 is never
// stored. Modes 0, 14 and 15 change only page[0]; other mode ids throw.

export type J2w68McStoredField = 'isCustomRgb' | 'rgb' | 'speed1';

// Every mode measured natively (claude-x-gaps2-20261123t144238z); speed2 is never
// stored. Modes 0, 14 and 15 have no record and change only the mode byte.
const mcColour: readonly J2w68McStoredField[] = ['isCustomRgb', 'rgb', 'speed1'];
export const J2W68_MC_STORED_FIELDS: Readonly<Partial<Record<J2w68McLightName, readonly J2w68McStoredField[]>>> = {
  breath: mcColour,
  gradient: ['speed1'],
  stream: ['speed1'],
  star: ['speed1'],
  apmGradient: ['speed1'],
  apmStream: ['speed1'],
  normally: ['rgb'],
  blink: mcColour,
  apmReptile: mcColour,
  timer: mcColour,
  bump: mcColour,
  lazer: mcColour,
  horse: mcColour,
};
export const J2W68_MC_MODE_ONLY_MODES: readonly number[] = [0, 14, 15];

export function expectJ2w68MixCircleAfter(page: Uint8Array, frame: J2w68Frame) {
  requireImage(page, J2W68_IMAGE_BYTES.MC, 'MC_INIT page');
  const logical = logicalOf(frame, J2W68_MASTER_CMD.MC, 'MC');
  if (logical[2] !== 0) throw new RangeError('Only the MC mode frame was measured');
  const mode = logical[3];
  if (J2W68_MC_MODE_ONLY_MODES.includes(mode)) {
    const after = Uint8Array.from(page);
    after[0] = mode;
    return after;
  }
  const light = J2W68_MC_LIGHTS.find(candidate => candidate.mode === mode);
  const stored = light && J2W68_MC_STORED_FIELDS[light.name];
  if (!stored) throw new RangeError('This MixCircle mode has no measured effect');
  const offset = j2w68McLightOffset(mode);
  const after = Uint8Array.from(page);
  after[0] = mode;
  for (const field of stored) {
    if (field === 'isCustomRgb') after[offset] = logical[8];
    if (field === 'rgb') after.set(logical.subarray(9, 12), offset + 1);
    if (field === 'speed1') after.set(logical.subarray(4, 6), offset + 4);
  }
  return after;
}

// ---------------------------------------------------------------------------
// MT_INIT (0x07), one `08 08 01` frame (claude-x-auxmap-20261123t073307z, record
// E; claude-k-auxlight, claude-phys4-20261123t073518z). Record = actived, mode,
// normally A,R,G,B, breath A,R,G,B; index col × 5 + row. Measured:
//   actived 1, mode 1: active 1, mode 1, normally A,R,G,B as sent;
//   actived 0, mode 1: active 0, mode 1 (measured with the stored normally
//     colour in the frame; other colours are refused);
//   mode 2 sent with the record's own on/off state: mode 2, breath R,G,B as
//     sent, active unchanged; the breath A byte is not written (active record:
//     claude-x-auxmap; inactive record with actived 0: claude-x-gaps2);
//   actived 1, mode 0: active 1, mode 0, colours unchanged;
//   actived 1, mode 3: active 1, mode 3, colours unchanged; mode 4 with the
//     record's own on/off state: mode 4 only (claude-x-gaps2-20261123t144238z);
//   actived ff (with mode 1 or 2): the whole record returns to the default
//     record, active 0, mode 1, normally ff ff 00 ff, breath 00 ff 00 ff, whatever
//     the frame's mode and colours and the record's active and mode were
//     (claude-x-mtreset-20261123t160417z: inactive breathing, active static and
//     active breathing records, frames with mode 1 and 2). The earlier reading
//     "active and mode kept" was measured only on a record already at active 0,
//     mode 1, and made a Studio restore stop (claude-studio-restore-factory-…).
// Anything else throws. Only the target record changes. A record in mode 3 or 4
// is accepted as a preimage (the frames above were measured on modes 0–2 only;
// the complete readback decides).

export const J2W68_MT_DEFAULT_NORMALLY = [0xff, 0xff, 0x00, 0xff] as const;
export const J2W68_MT_DEFAULT_BREATH = [0x00, 0xff, 0x00, 0xff] as const;
// The default MixTop record: active 0, mode 1, normally A,R,G,B, breath A,R,G,B.
export const J2W68_MT_DEFAULT_RECORD = [0x00, J2W68_MT_MODE.NORMALLY, ...J2W68_MT_DEFAULT_NORMALLY, ...J2W68_MT_DEFAULT_BREATH] as const;

export function expectJ2w68MixTopAfter(page: Uint8Array, frame: J2w68Frame) {
  requireImage(page, J2W68_IMAGE_BYTES.MT, 'MT_INIT page');
  const logical = logicalOf(frame, J2W68_MASTER_CMD.MT, 'MT');
  if (logical[2] !== 0x01 || logical.subarray(11).some(byte => byte !== 0)) throw new RangeError('Only the MixTop single-record frame was measured');
  const [col, row, actived, mode] = logical.subarray(3, 7);
  const offset = j2w68MtRecordOffset(row, col);
  const record = page.subarray(offset, offset + J2W68_MT_RECORD_BYTES);
  if ((record[0] !== 0 && record[0] !== 1) || record[1] > 4) {
    throw new RangeError('This MixTop record holds an unmeasured active or mode value');
  }
  const after = Uint8Array.from(page);
  if (actived === 0xff) {
    if (mode !== J2W68_MT_MODE.NORMALLY && mode !== J2W68_MT_MODE.BREATH) throw new RangeError('A MixTop reset was measured only with mode 1 or 2 in the frame');
    after.set(J2W68_MT_DEFAULT_RECORD, offset);
    return after;
  }
  if (actived !== 0 && actived !== 1) throw new RangeError('Unmeasured MixTop actived byte');
  if (mode === J2W68_MT_MODE.NORMALLY) {
    if (actived === 0 && !sameBytes(logical.subarray(7, 11), record.subarray(2, 6))) {
      throw new RangeError('Turning MixTop off was measured only with the stored static colour');
    }
    after[offset] = actived;
    after[offset + 1] = mode;
    after.set(logical.subarray(7, 11), offset + 2);
    return after;
  }
  if (mode === J2W68_MT_MODE.BREATH) {
    // On an inactive record (frame actived 0) mode 2 and the breath R,G,B are
    // stored and the record stays inactive (claude-x-gaps2-20261123t144238z). With
    // actived 1 on an inactive record it is turned on as well (claude-x-mtreset-
    // 20261123t160417z, "active breath green"); actived 0 on an active record was not measured.
    if (actived !== record[0] && !(actived === 1 && record[0] === 0)) {
      throw new RangeError('Turning a MixTop record off with a breathing colour was not measured');
    }
    after[offset] = actived;
    after[offset + 1] = mode;
    after.set(logical.subarray(8, 11), offset + 7);
    return after;
  }
  if (mode === 0 && actived === 1) {
    after[offset] = 1;
    after[offset + 1] = 0;
    return after;
  }
  // claude-x-gaps2: actived 1 with mode 3 stores active and mode only; mode 4
  // stores the mode only (sent with the record's own on/off state).
  if (mode === J2W68_MT_MODE.GRADIENT && actived === 1) {
    after[offset] = 1;
    after[offset + 1] = mode;
    return after;
  }
  if (mode === 4 && actived === record[0]) {
    after[offset + 1] = mode;
    return after;
  }
  throw new RangeError('This MixTop mode has no measured effect');
}

// ---------------------------------------------------------------------------
// ME_INIT (0x08), one `08 09 01` frame (claude-x-memap-20261123t073414z, record
// E; claude-x-auxmap, claude-k-auxlight). Record = locked, mode, is_follow, pad,
// custom, R, G, B at 12 + 8 × (col × 5 + row). Measured: when the frame's locked
// equals the record's, mode (1–5), custom (0/1) and R,G,B are stored as sent;
// when it differs, only locked changes. The follow byte is never stored.

// claude-x-me2-20261123t145756z adds: column/row ff ff with cmd 1 writes the
// unify header (mode [6], custom [7], R,G,B [8..11) as sent; modes 4 and 2,
// locked and follow bytes 0); cmd 2 resets a record to locked 0, mode 1, custom
// 0, R,G,B ff 00 ff (also from locked 1), and at ff ff the header to mode 1,
// R,G,B ff 00 ff (measured with custom 0, which stayed 0).
export const J2W68_ME_DEFAULT_RGB = [0xff, 0x00, 0xff] as const;

export function expectJ2w68MixEnterAfter(page: Uint8Array, frame: J2w68Frame) {
  requireImage(page, J2W68_IMAGE_BYTES.ME, 'ME_INIT page');
  const logical = logicalOf(frame, J2W68_MASTER_CMD.ME, 'ME');
  const header = logical[5] === J2W68_ME_UNIFY_ADDRESS && logical[6] === J2W68_ME_UNIFY_ADDRESS;
  if (logical[2] === J2W68_ME_CMD.RESET) {
    if (logical[3] !== 0 || logical[4] !== 0 || logical.subarray(7).some(byte => byte !== 0)) throw new RangeError('Not the measured MixEnter reset frame');
    const after = Uint8Array.from(page);
    if (header) {
      if (page[7] !== 0) throw new RangeError('A unify header reset was measured only with the custom colour flag 0');
      after[6] = J2W68_ME_MODE.SINGLE;
      after.set(J2W68_ME_DEFAULT_RGB, 8);
      return after;
    }
    const offset = j2w68MeRecordOffset(logical[6], logical[5]);
    const record = page.subarray(offset, offset + J2W68_ME_RECORD_BYTES);
    if (record[0] > 1 || record[1] < J2W68_ME_MODE.SINGLE || record[1] > J2W68_ME_MODE.CUSTOM || record[4] > 1) {
      throw new RangeError('This MixEnter record holds an unmeasured locked, mode or custom value');
    }
    after[offset] = 0;
    after[offset + 1] = J2W68_ME_MODE.SINGLE;
    after[offset + 4] = 0;
    after.set(J2W68_ME_DEFAULT_RGB, offset + 5);
    return after;
  }
  if (logical[2] !== J2W68_ME_CMD.SET || logical[3] !== 0 || logical[4] !== 0 || logical.subarray(14).some(byte => byte !== 0)) {
    throw new RangeError('Only the MixEnter single-record frame was measured');
  }
  if (header) {
    const [, , locked, mode, follow, custom] = logical.subarray(5, 11);
    if (locked !== 0 || follow !== 0) throw new RangeError('The unify header frame was measured with locked and follow bytes 0');
    if (mode < J2W68_ME_MODE.SINGLE || mode > J2W68_ME_MODE.RIPPLE || custom > 1) throw new RangeError('Unmeasured MixEnter unify mode or custom value');
    const after = Uint8Array.from(page);
    after[6] = mode;
    after[7] = custom;
    after.set(logical.subarray(11, 14), 8);
    return after;
  }
  const [col, row, locked, mode, , custom] = logical.subarray(5, 11);
  const offset = j2w68MeRecordOffset(row, col);
  const record = page.subarray(offset, offset + J2W68_ME_RECORD_BYTES);
  if (record[0] > 1 || record[1] < J2W68_ME_MODE.SINGLE || record[1] > J2W68_ME_MODE.CUSTOM || record[4] > 1) {
    throw new RangeError('This MixEnter record holds an unmeasured locked, mode or custom value');
  }
  if (locked > 1 || custom > 1 || mode < J2W68_ME_MODE.SINGLE || mode > J2W68_ME_MODE.CUSTOM) {
    throw new RangeError('Unmeasured MixEnter locked, mode or custom value');
  }
  const after = Uint8Array.from(page);
  if (locked !== record[0]) {
    after[offset] = locked;
    return after;
  }
  after[offset + 1] = mode;
  after[offset + 4] = custom;
  after.set(logical.subarray(11, 14), offset + 5);
  return after;
}

// ---------------------------------------------------------------------------
// Save tokens. A save carries a four-byte crc_value; the device stores any
// value and reports it back (Programming and MixEnter page bytes 0–3, the
// bank's *_CRC_INIT reply). Studio derives a fresh token from the content it
// saves, so a vendor host cache keyed by the old token is invalidated rather
// than left silently stale. This is a client choice, not the firmware's
// checksum algorithm.

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

// CRC-32 (IEEE 802.3, reflected) as an unsigned number.
export function j2w68Crc32(bytes: Uint8Array) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

// The page with its leading LE32 token replaced (Programming and MixEnter saves).
export function expectJ2w68TokenAfter(page: Uint8Array, token: number) {
  if (!(page instanceof Uint8Array) || page.length < 4) throw new RangeError('A token page is at least four bytes');
  const after = Uint8Array.from(page);
  new DataView(after.buffer).setUint32(0, token >>> 0, true);
  return after;
}

// ---------------------------------------------------------------------------
// CBK_M1_INIT. Trigger and command sets overwrite the slot's five trigger or
// five command pairs with the frame's pairs; reset returns the slot to the
// empty factory record `01 00 ff×20` (measured on an enabled slot). Only
// measured with ff ff in every pair the frame leaves unused. is_actived
// (claude-x-key2-20261123t150743z): a trigger set stores 0 as sent, a command
// set with 1 sets a disabled slot back to 1; an unchanged is_actived stays.
// CBK_CLEAR sets every slot's pairs to ff and keeps is_actived and byte 1
// (measured with every slot enabled).

export function expectJ2w68ComboAfter(page: Uint8Array, frame: J2w68Frame) {
  requireImage(page, J2W68_IMAGE_BYTES.CBK, 'CBK_M1_INIT page');
  const logical = logicalOf(frame, J2W68_MASTER_CMD.CBK, 'CBK');
  const slots = page.length / J2W68_COMBO_RECORD_BYTES;
  const after = Uint8Array.from(page);
  if (logical[2] === J2W68_CBK_CMD.CBK_CLEAR) {
    if (logical.subarray(3).some(byte => byte !== 0)) throw new RangeError('Not the measured Combo clear frame');
    for (let slot = 0; slot < slots; slot++) {
      const offset = slot * J2W68_COMBO_RECORD_BYTES;
      if (page[offset] !== 1) throw new RangeError('Clearing every slot was measured only with every slot enabled');
      after.fill(0xff, offset + 2, offset + J2W68_COMBO_RECORD_BYTES);
    }
    return after;
  }
  const slot = logical[3];
  if (slot >= slots) throw new RangeError('Invalid combo slot');
  const offset = slot * J2W68_COMBO_RECORD_BYTES;
  if (page[offset] > 1) throw new RangeError('This slot holds an unmeasured is_actived value');
  if (logical[2] === J2W68_CBK_CMD.CBK_RESET) {
    if (page[offset] !== 1) throw new RangeError('A reset of a disabled slot was not measured: enable the slot first');
    after.set([1, 0], offset);
    after.fill(0xff, offset + 2, offset + J2W68_COMBO_RECORD_BYTES);
    return after;
  }
  if (logical[2] !== J2W68_CBK_CMD.CBK_TRIG_SET && logical[2] !== J2W68_CBK_CMD.CBK_CMD_SET) {
    throw new RangeError('This CBK command has no measured effect');
  }
  const actived = logical[4];
  if (actived !== page[offset]) {
    const disable = logical[2] === J2W68_CBK_CMD.CBK_TRIG_SET && actived === 0;
    const enable = logical[2] === J2W68_CBK_CMD.CBK_CMD_SET && actived === 1;
    if (!disable && !enable) throw new RangeError('This change of is_actived was not measured');
    after[offset] = actived;
  }
  const start = offset + (logical[2] === J2W68_CBK_CMD.CBK_TRIG_SET ? 2 : 12);
  for (let pair = 0; pair < J2W68_COMBO_PAIRS; pair++) {
    const unused = logical[5 + 2 * pair] === 0xff && logical[6 + 2 * pair] === 0xff;
    if (unused && (page[start + 2 * pair] !== 0xff || page[start + 2 * pair + 1] !== 0xff)) {
      throw new RangeError('Clearing a used combo pair by omission was not measured');
    }
  }
  after.set(logical.subarray(5, 15), start);
  return after;
}

// ---------------------------------------------------------------------------
// G24_INIT: G24_SET changes only the speed byte.

export function expectJ2w68G24After(page: Uint8Array, frame: J2w68Frame) {
  requireImage(page, J2W68_IMAGE_BYTES.G24, 'G24_INIT page');
  const after = Uint8Array.from(page);
  after[0] = logicalOf(frame, J2W68_MASTER_CMD.G24_SET, 'G24_SET')[2];
  return after;
}
