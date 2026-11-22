import { frameJ2w68Output, j2w68ProgrammingPageProfile } from './decode_j2w68.ts';

// Row/column-addressed encoders with the vendor field names live in
// j2w68_frames.ts. The legacy record-index encoders below are kept for Studio;
// each one equals its j2w68_frames.ts counterpart with KEY_ROW = 0.
export {
  encodeJ2w68KeyDks, encodeJ2w68KeyFn, encodeJ2w68KeyMedia, encodeJ2w68KeyRemap, encodeJ2w68KeyReset,
} from './j2w68_frames.ts';

// KEY single set (`08 03 01`, PROG_SINGE_SET). `keyIndex` is KEY_COL (logical
// byte 7, zero-based) with KEY_ROW (byte 6) = 0, so it addresses only the top
// matrix row: "record 21" was (0, 21), outside the 15-column row, which explains
// its collateral bytes. `row` is DES_ROW (byte 10, one-based) and `column`
// DES_COL (byte 11, zero-based); `mode` is MODE (byte 16, stored in mod.mode).
// The live writer permits only measured mappings.
export type RemapBinding = { keyIndex: number; row: number; column: number; mode: 0 | 1 };

export function encodeJ2w68RemapRecord({ keyIndex, row, column, mode }: RemapBinding) {
  if (!Number.isInteger(keyIndex) || keyIndex < 0 || keyIndex > 69) throw new RangeError('Invalid remap record index');
  if (!Number.isInteger(row) || row < 1 || row > 5) throw new RangeError('Invalid remap target row');
  // Column 0 is an ordinary zero-based matrix column: row 4, column 0 is the
  // physical left Shift position, which is why that binding sent a left-Shift
  // modifier byte. Column 15 lies outside the 15-column matrix and is unverified.
  if (!Number.isInteger(column) || column < 0 || column > 15) throw new RangeError('Invalid remap target column');
  if (mode !== 0 && mode !== 1) throw new RangeError('Invalid remap mode');
  const logical = new Uint8Array(20);
  logical.set([0x08, 0x03, 0x01]);
  logical[3 + 4] = keyIndex;
  logical[3 + 7] = row;
  logical[3 + 8] = column;
  logical[3 + 13] = mode;
  return frameJ2w68Output(logical);
}

// Studio's session wraps the record in HOOK_OP (`08 e1`) and HOOK_ED (`08 e2`).
// Firmware 1.5.7 needs no wrapper: a bare record applies and is answered by a
// KEY receipt (see classifyJ2w68Status). Neither the wrapper nor the record
// saves to flash; KEY_M1/M2/M3_CRC does. Confirm by reading the selected layer's page.
export function encodeJ2w68RemapSession(binding: RemapBinding) {
  const begin = frameJ2w68Output(Uint8Array.of(0x08, 0xe1));
  const record = encodeJ2w68RemapRecord(binding);
  const end = frameJ2w68Output(Uint8Array.of(0x08, 0xe2));
  return [begin, record, end];
}

// A DKS assignment is a PROG_SINGE_SET (byte 2 = 0x01) record with KEY_MODE
// (byte 8) = 4, the trigger as DES_ROW/DES_COL (bytes 10 and 11, one-based row,
// zero-based column) and KEY_DKS_INTERVAL (byte 17) in milliseconds. Clearing
// is PROG_SINGE_RESET (byte 2 = 0x02) with only the key set. Both frames were
// verified on firmware 1.5.7: key 5 with trigger (row 4, column 2) made a release
// of 5 inject x for about 18 ms, and the reset stopped the injection.
//
// The trigger is stored in dks_key_t.key_row/key_col (key_t bytes 53 and 54) and
// is readable from the complete page; the advertised projection used by the
// legacy readers below omits it and shows only the mode byte.
export type DksAssignment = { keyIndex: number; row: number; column: number; interval: number };
export type DksClear = { keyIndex: number };
// Vendor PROG_SINGE_SET, PROG_SINGE_RESET and KEY_MODE DKS.
export const dksAssignmentTable = 0x01;
export const dksClearTable = 0x02;
export const dksCommand = 0x04;

function validateKeyIndex(keyIndex: number) {
  if (!Number.isInteger(keyIndex) || keyIndex < 0 || keyIndex > 69) throw new RangeError('Invalid record index');
}

export function encodeJ2w68DksRecord({ keyIndex, row, column, interval }: DksAssignment) {
  validateKeyIndex(keyIndex);
  if (!Number.isInteger(row) || row < 1 || row > 5) throw new RangeError('Invalid DKS trigger row');
  if (!Number.isInteger(column) || column < 1 || column > 15) throw new RangeError('Invalid DKS trigger column');
  if (!Number.isInteger(interval) || interval < 1 || interval > 255) throw new RangeError('Invalid DKS interval');
  const logical = new Uint8Array(20);
  logical.set([0x08, 0x03, dksAssignmentTable]);
  logical[3 + 4] = keyIndex;
  logical[3 + 5] = dksCommand;
  logical[3 + 7] = row;
  logical[3 + 8] = column;
  logical[3 + 14] = interval;
  return frameJ2w68Output(logical);
}

export function encodeJ2w68DksClearRecord({ keyIndex }: DksClear) {
  validateKeyIndex(keyIndex);
  const logical = new Uint8Array(20);
  logical.set([0x08, 0x03, dksClearTable]);
  logical[3 + 4] = keyIndex;
  return frameJ2w68Output(logical);
}

// FN and media are KEY_MODE 3 and 2 in the same record family, captured from
// the stock panel in one session and confirmed by replaying each one. FN sends
// LAYER_NUM (byte 9, layer_key_t.layer_num) = 1; its complete-page effect was
// not measured because the projection omits key_t byte 4. Media sends
// media_key_t { index, data } as MEIDA_BYTE/MEIDA_DATA (bytes 9 and 10). The
// operator's own order in that session was MOD, FN, MEDIA.
export const fnCommand = 0x03;
export const fnFlag = 0x01;
export const mediaCommand = 0x02;

export type FnAssignment = { keyIndex: number };
export type MediaAssignment = { keyIndex: number; mediaType: number; mediaIndex: number };

export function encodeJ2w68FnRecord({ keyIndex }: FnAssignment) {
  validateKeyIndex(keyIndex);
  const logical = new Uint8Array(20);
  logical.set([0x08, 0x03, dksAssignmentTable]);
  logical[3 + 4] = keyIndex;
  logical[3 + 5] = fnCommand;
  logical[3 + 6] = fnFlag;
  return frameJ2w68Output(logical);
}

export function encodeJ2w68MediaRecord({ keyIndex, mediaType, mediaIndex }: MediaAssignment) {
  validateKeyIndex(keyIndex);
  if (!Number.isInteger(mediaType) || mediaType < 0 || mediaType > 255) throw new RangeError('Invalid media type');
  if (!Number.isInteger(mediaIndex) || mediaIndex < 0 || mediaIndex > 255) throw new RangeError('Invalid media index');
  const logical = new Uint8Array(20);
  logical.set([0x08, 0x03, dksAssignmentTable]);
  logical[3 + 4] = keyIndex;
  logical[3 + 5] = mediaCommand;
  logical[3 + 6] = mediaType;
  logical[3 + 7] = mediaIndex;
  return frameJ2w68Output(logical);
}

// Offset of key_t.mode of record (0, 5) in the advertised 3,208-byte projection
// (8 of every 12 page bytes); 222/223 are its media index/data and 262 the low
// byte of dks.interval. Complete-page offsets come from j2w68KeyRecordOffset.
export const key5TypeOffset = 220;

// Check final field values even if a field already held the requested value.
export function readTypeWrite(before: Uint8Array, after: Uint8Array, expectedValues: number[]) {
  const command = expectedValues[0];
  const fields = command === fnCommand ? [key5TypeOffset] : command === mediaCommand ? [key5TypeOffset, 222, 223] : [];
  const changed = bodyDiff(before, after);
  const values = changed.map(index => after[index]);
  const applied = before.length === after.length && changed.length > 0 &&
    fields.length === expectedValues.length && fields.every((offset, i) => after[offset] === expectedValues[i]) &&
    changed.every(offset => fields.includes(offset));
  return { applied, changed, values };
}

// Counter-strafe changes key_t.mode of W (1,2), A (2,1), S (2,2) and D (2,3) on
// layer 3 to KEY_MODE DKS (4) or SNAP (5). The frames are the bare PROG_CMD
// WASD_DKS_SET_ON (0x09), WASD_DKS_SNAP_SET_OFF (0x0a) and SNAP_TAB_SET_ON (0x0b).
// D, at full offset 2120, is omitted by the advertised projection.
const wasdModeOffsets = [1096, 1992, 2056, 2120] as const;
const snapModeOffsets = [1992, 2120] as const;
const modePageBytes = j2w68ProgrammingPageProfile.headerBytes + 75 * j2w68ProgrammingPageProfile.recordBytes;
// Vendor PROG_CMD WASD_DKS_SNAP_SET_OFF, WASD_DKS_SET_ON and SNAP_TAB_SET_ON.
export const modeOffTable = 0x0a;
export const wasdDksTable = 0x09;
export const snapOnTable = 0x0b;
export const modeOffValue = 0x00;
export const wasdDksValue = 0x04;
export const snapOnValue = 0x05;

export type CounterStrakeMode = 'off' | 'wasdDks' | 'snap';

export const counterStrakeTables: Record<CounterStrakeMode, number> = {
  off: modeOffTable, wasdDks: wasdDksTable, snap: snapOnTable,
};

export const counterStrakeValues: Record<CounterStrakeMode, number> = {
  off: modeOffValue, wasdDks: wasdDksValue, snap: snapOnValue,
};

export function encodeJ2w68ModeFrame(mode: CounterStrakeMode) {
  const logical = new Uint8Array(20);
  logical.set([0x08, 0x03, counterStrakeTables[mode]]);
  return frameJ2w68Output(logical);
}

export function isCounterStrafePreimage(bytes: Uint8Array | null): bytes is Uint8Array {
  if (bytes?.length !== modePageBytes) return false;
  const [w, a, s, d] = wasdModeOffsets;
  const side = bytes[w];
  const middle = bytes[a];
  return side === bytes[s] && middle === bytes[d] &&
    ((side === 0 && (middle === 0 || middle === snapOnValue)) ||
      (side === wasdDksValue && (middle === wasdDksValue || middle === snapOnValue)));
}

export function readModeWrite(before: Uint8Array, after: Uint8Array, mode: CounterStrakeMode) {
  const expected = counterStrakeValues[mode];
  const changed: number[] = [];
  if (!isCounterStrafePreimage(before) || after.length !== modePageBytes) return { applied: false, changed, expected };
  const fields: readonly number[] = mode === 'snap' ? snapModeOffsets : wasdModeOffsets;
  let unrelatedChange = false;
  for (let i = 0; i < before.length; i++) {
    if (after[i] === before[i]) continue;
    changed.push(i);
    if (!fields.includes(i)) unrelatedChange = true;
  }
  const applied = !unrelatedChange && changed.length > 0 && fields.every(offset => after[offset] === expected);
  return { applied, changed, expected };
}

export const modePageSelector = 0x13;

export function readCounterStrakeMode(selector: number, body: Uint8Array | null): CounterStrakeMode | 'unknown' | null {
  if (selector !== modePageSelector || body?.length !== modePageBytes) return null;
  if (!isCounterStrafePreimage(body)) return 'unknown';
  const value = body[snapModeOffsets[0]];
  return value === snapOnValue ? 'snap' : value === wasdDksValue ? 'wasdDks' : 'off';
}

export function encodeJ2w68DksSession(record: ReturnType<typeof frameJ2w68Output>) {
  const begin = frameJ2w68Output(Uint8Array.of(0x08, 0xe1));
  const end = frameJ2w68Output(Uint8Array.of(0x08, 0xe2));
  return [begin, record, end];
}

// The first four body bytes are the page token, which every save rewrites.
export function bodyDiff(before: Uint8Array, after: Uint8Array) {
  return remapPageDiff(before, after).filter(index => index >= 4);
}

// Clearing is one PROG_SINGE_RESET record for every assignment family. On a
// complete page it restores the factory key_t (except the six macro words);
// through the projection only the key-5 fields below are visible: a DKS record
// loses its mode byte (the trigger reset is outside the projection), while a
// binding has its row and column returned to the key's defaults.
export function readAssignmentClear(before: Uint8Array, after: Uint8Array) {
  const changed = bodyDiff(before, after);
  const wasCommand = [fnCommand, mediaCommand, dksCommand].includes(before[key5TypeOffset]);
  const clearedType = wasCommand && changed.length === 1 && changed[0] === key5TypeOffset;
  const defaultPair = before[key5TypeOffset] === 0 && after[225] === 1 && after[226] === 5 &&
    changed.length > 0 && changed.every(i => i === 225 || i === 226);
  const applied = before.length === after.length && after[key5TypeOffset] === 0 && (clearedType || defaultPair);
  return { applied, changed };
}

// A DKS write is confirmed when the page's only content change is the command
// byte, optionally plus the interval byte when the pulse length was changed too.
// These fields do not identify the trigger or confirm playback behavior.
export function readDksWrite(before: Uint8Array, after: Uint8Array, expectedCommand: number, interval?: number) {
  const changed = bodyDiff(before, after);
  const typeOffset = after[key5TypeOffset] === expectedCommand ? key5TypeOffset : null;
  const unexpected = changed.filter(index => index !== key5TypeOffset && !(index === 262 && interval !== undefined));
  const applied = before.length === after.length && changed.length > 0 && typeOffset !== null &&
    (interval === undefined || after[262] === interval) && unexpected.length === 0;
  return { applied, typeOffset, changed, unexpected };
}

export function remapPageDiff(before: Uint8Array, after: Uint8Array) {
  const length = Math.min(before.length, after.length);
  const changed: number[] = [];
  for (let index = 0; index < length; index++) if (before[index] !== after[index]) changed.push(index);
  return changed;
}

// Allow only key/page pairs with an observed binding location and no known
// collateral write. In particular, the key-21 run addressed KEY_COL 21 of row 0,
// beyond its 15 columns, and also changed bytes of another record.
export function remapPairOffset(selector: number, keyIndex: number): number | null {
  if (keyIndex === 5 && [0x02, 0x04, 0x13].includes(selector)) return 225;
  if (keyIndex === 6 && selector === 0x02) return 269;
  return null;
}

// Mode and macro step count are separate from the target row/column. A
// stored macro can retain the ordinary pair even when pressing the key no
// longer uses it. Require the measured full shape before trusting the record.
export function isOrdinaryProgrammingRecord(candidate: Uint8Array | null, keyIndex: number) {
  const { headerBytes, recordBytes } = j2w68ProgrammingPageProfile;
  const start = headerBytes + keyIndex * recordBytes;
  return candidate?.length === 4808 && candidate[start] === 0 &&
    candidate[start + 20] === 0 && candidate[start + 21] === 0;
}

export type ProgrammingBindingReadback = { keyIndex: number } & (
  | { kind: 'target'; row: number; column: number }
  | { kind: 'media'; mediaType: number; mediaIndex: number }
  | { kind: 'fn' | 'dks' | 'unknown' }
);

export function readProgrammingBindings({ selector, bytes, candidateFullBytes }: {
  selector: number; bytes: Uint8Array; candidateFullBytes: Uint8Array | null;
}): ProgrammingBindingReadback[] | null {
  if (remapPairOffset(selector, 5) === null || bytes.length !== 3208 || candidateFullBytes?.length !== 4808) return null;

  return (selector === 0x02 ? [5, 6] : [5]).map(keyIndex => {
    // Only record 5 on page 0x13 has a verified assignment discriminator.
    // A stale target pair can remain in a record after another type is set.
    if (selector === 0x13) {
      switch (bytes[key5TypeOffset]) {
        case fnCommand: return { keyIndex, kind: 'fn' };
        case mediaCommand: return { keyIndex, kind: 'media', mediaType: bytes[222], mediaIndex: bytes[223] };
        case dksCommand: return { keyIndex, kind: 'dks' };
        case 0: break;
        default: return { keyIndex, kind: 'unknown' };
      }
    }
    const offset = remapPairOffset(selector, keyIndex);
    if (offset === null || !isOrdinaryProgrammingRecord(candidateFullBytes, keyIndex)) return { keyIndex, kind: 'unknown' };
    const row = bytes[offset];
    const column = bytes[offset + 1];
    if (row < 1 || row > 5 || column > 15) return { keyIndex, kind: 'unknown' };
    return { keyIndex, kind: 'target', row, column };
  });
}

export function readRemapWrite(before: Uint8Array, after: Uint8Array, binding: RemapBinding, selector: number) {
  const offset = remapPairOffset(selector, binding.keyIndex);
  const changed = bodyDiff(before, after);
  const applied = before.length === after.length && offset !== null &&
    after[offset] === binding.row && after[offset + 1] === binding.column &&
    changed.length > 0 && changed.every(i => i === offset || i === offset + 1);
  return { applied, offset, changed };
}

// The key table has three layers and each layer is a different page: layer 1 is
// selector 0x02, layer 2 is 0x04 and layer 3 is 0x13. The stock client switches
// layer with one bare DEV frame that carries the zero-based index at byte 4
// (dev_cfg_t.key_layer), and every record written afterwards lands in whichever
// table is live: firmware 1.5.7 ignores the record's KEY_MEM byte. That is why
// the same record frame reads back from a different page per layer, and it is
// the only reason page 0x02 looked like a stale copy of 0x13 before the layers
// were switched on purpose.
//
// Verified on firmware 1.5.7: selecting layer 1 and writing key 5 and key 6
// changed page 0x02, selecting layer 2 and writing key 5 changed page 0x04, and
// only layer 3 changed page 0x13. Each clear restored the page byte for byte.
export type J2w68Layer = 1 | 2 | 3;
export const layerPages: Record<J2w68Layer, number> = { 1: 0x02, 2: 0x04, 3: 0x13 };
// MASTER_CMD DEV. The "subcommand" is dev_cfg_t.dev_mode (DEV_INIT[0]), which
// the DEV frame carries at byte 2 like every other dev_cfg_t field.
export const layerSelectCommand = 0x02;
export const layerSelectSubcommand = 0x05;

export function layerPage(layer: number): number {
  const page = layerPages[layer as J2w68Layer];
  if (page === undefined) throw new RangeError('Invalid layer');
  return page;
}

// The stock selector carries the whole measured DEV_INIT image, not just
// the Programming index. This profile has magnetic bank M1 (byte 11 = 0).
export function programmingLayerConfigImage(layer: number) {
  layerPage(layer);
  return Uint8Array.of(0x05, 0x00, layer - 1, 0x01, 0x01, 0x00, 0x01, 0x0a, 0x01, 0x37, 0x00, 0x00, 0x01, 0x00);
}

// One bare frame, no begin/end wrapper, as in the measured Studio write path.
export function encodeJ2w68LayerFrame(layer: number) {
  return frameJ2w68Output(Uint8Array.of(0x08, layerSelectCommand, ...programmingLayerConfigImage(layer), 0, 0, 0, 0));
}

// The backlight preset is one bare MB frame (`08 05`): MODE (byte 2, the
// MB_MODE_CMD id), DIR (3), SPEED1 and SPEED2 (LE16 at 4 and 6), IS_CUSTOM_RGB
// (8) and R/G/B (9-11). The preset index is page 0x06 (mix_buttom) byte 0. Each
// frame came from the stock tile grid, so a write replays the parameters the
// panel itself applied rather than inventing them. Only some fields are stored
// per preset (J2W68_MB_STORED_FIELDS in j2w68_expect.ts).
//
// Id 13 is ASSOCIATE and has no tile. UI labels differ from vendor names:
// Seagull is WAVE (10), Wave is WV (16) and Horse is BLINK (18).
export const lightPageSelector = 0x06;
export const lightOffset = 0;
export const eqLightPresetIndex = 1;

export type LightEffect = {
  readonly index: number;
  readonly label: string;
  readonly frame: readonly number[];
};

export const lightEffects: readonly LightEffect[] = [
  { index: eqLightPresetIndex, label: 'EQ', frame: [0x08, 0x05, 0x01, 0x00, 0xf4, 0x01, 0x01, 0x00, 0x02, 0x05, 0x46, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00] },
  { index: 2, label: 'Normal', frame: [0x08, 0x05, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0xff, 0xff, 0xff, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00] },
  { index: 3, label: 'Breath', frame: [0x08, 0x05, 0x03, 0x00, 0x58, 0x1b, 0x00, 0x00, 0x01, 0xff, 0x00, 0xff, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00] },
  { index: 4, label: 'Gradient', frame: [0x08, 0x05, 0x04, 0x00, 0x10, 0x27, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00] },
  { index: 5, label: 'Stream', frame: [0x08, 0x05, 0x05, 0x00, 0xb8, 0x0b, 0x00, 0x00, 0x00, 0xff, 0x00, 0xff, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00] },
  { index: 6, label: 'Star', frame: [0x08, 0x05, 0x06, 0x00, 0xb8, 0x0b, 0x00, 0x00, 0x00, 0xff, 0xff, 0xff, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00] },
  { index: 7, label: 'Roll', frame: [0x08, 0x05, 0x07, 0x00, 0xa0, 0x0f, 0x00, 0x00, 0x00, 0xff, 0xff, 0xff, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00] },
  { index: 8, label: 'Ripple', frame: [0x08, 0x05, 0x08, 0x00, 0xf4, 0x01, 0x00, 0x00, 0x02, 0x05, 0x46, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00] },
  { index: 9, label: 'Wind', frame: [0x08, 0x05, 0x09, 0x00, 0xac, 0x0d, 0x00, 0x00, 0x00, 0xff, 0xff, 0xff, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00] },
  { index: 10, label: 'Seagull', frame: [0x08, 0x05, 0x0a, 0x00, 0x88, 0x13, 0x00, 0x00, 0x00, 0xff, 0x00, 0xff, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00] },
  { index: 11, label: 'Ladder', frame: [0x08, 0x05, 0x0b, 0x00, 0x88, 0x13, 0x00, 0x00, 0x00, 0xff, 0x00, 0xff, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00] },
  { index: 12, label: 'Rain', frame: [0x08, 0x05, 0x0c, 0x00, 0x88, 0x13, 0x00, 0x00, 0x00, 0xff, 0x00, 0xff, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00] },
  { index: 14, label: 'Cross', frame: [0x08, 0x05, 0x0e, 0x00, 0x70, 0x17, 0x00, 0x00, 0x00, 0xff, 0x00, 0xff, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00] },
  { index: 15, label: 'Bump', frame: [0x08, 0x05, 0x0f, 0x00, 0x10, 0x27, 0x00, 0x00, 0x00, 0xff, 0x00, 0xff, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00] },
  { index: 16, label: 'Wave', frame: [0x08, 0x05, 0x10, 0x00, 0xe8, 0x03, 0x00, 0x00, 0x00, 0xff, 0x00, 0xff, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00] },
  { index: 17, label: 'Rotation', frame: [0x08, 0x05, 0x11, 0x00, 0xa0, 0x0f, 0x00, 0x00, 0x00, 0xff, 0x00, 0xff, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00] },
  { index: 18, label: 'Horse', frame: [0x08, 0x05, 0x12, 0x00, 0x10, 0x27, 0x00, 0x00, 0x00, 0xff, 0x00, 0xff, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00] },
  { index: 19, label: 'Donut', frame: [0x08, 0x05, 0x13, 0x00, 0x10, 0x27, 0x00, 0x00, 0x00, 0xff, 0x00, 0xff, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00] },
  { index: 20, label: 'Love', frame: [0x08, 0x05, 0x14, 0x00, 0x10, 0x27, 0x00, 0x00, 0x01, 0xff, 0x00, 0xff, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00] },
  { index: 21, label: 'MOBA', frame: [0x08, 0x05, 0x15, 0x00, 0x10, 0x27, 0x00, 0x00, 0x01, 0xff, 0xff, 0xff, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00] },
  { index: 22, label: 'FPS', frame: [0x08, 0x05, 0x16, 0x00, 0x10, 0x27, 0x00, 0x00, 0x01, 0xff, 0xff, 0xff, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00] },
  { index: 23, label: 'Helix', frame: [0x08, 0x05, 0x17, 0x00, 0x10, 0x27, 0x00, 0x00, 0x00, 0xff, 0x00, 0xff, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00] },
];

export function lightEffect(index: number): LightEffect {
  const effect = lightEffects.find(candidate => candidate.index === index);
  if (!effect) throw new RangeError('Unknown backlight preset');
  return effect;
}

// mix_buttom: mode, mb_associate, the six-byte mb_eq record at 2..8, then the
// ten-byte mb_light records { dir, reserved, isCustomRgb, r, g, b, speed1,
// speed2 } for ids 2-12 and 14-23. Every captured frame has DIR = 0 and
// SPEED2 = 0, so the record comparison below amounts to dir = 0, reserved = 0,
// isCustomRgb, r, g, b and speed1 equal to the frame, and speed2 = 0: record
// bytes 0-1 are compared with the zero frame bytes 6-7 and record speed2 with
// the zero frame bytes 12-13. EQ gains have no readback.
export function matchesStoredLightPreset(body: Uint8Array, { index, frame }: LightEffect) {
  if (body.length !== 218) return false;
  const matches = (stored: number, start: number, end: number) => {
    for (let i = start; i < end; i++) if (body[stored + i - start] !== frame[i]) return false;
    return true;
  };
  if (index === eqLightPresetIndex) return matches(2, 8, 10) && matches(4, 4, 8);
  const offset = 8 + 10 * (index - 2 - (index > 13 ? 1 : 0));
  return matches(offset, 6, 12) && matches(offset + 6, 4, 6) && matches(offset + 8, 12, 14);
}

export function readLightEffect(body: Uint8Array): number | null {
  return body.length > lightOffset ? body[lightOffset] : null;
}

// Confirm only an index-only change in the complete preset page; the 38-byte
// projection can hide other changed parameters. No rollback is inferred.
export function readLightWrite(before: Uint8Array, after: Uint8Array, index: number) {
  // Page 0x06 keeps its index in byte 0, so this page has no leading token to
  // skip; every offset on it is content.
  const changed = remapPageDiff(before, after);
  const applied = before.length === 218 && after.length === 218 &&
    changed.length === 1 && changed[0] === lightOffset && readLightEffect(after) === index;
  return { applied, changed, before: readLightEffect(before), after: readLightEffect(after) };
}

export type FpsSpeed = 10000 | 10426;

const fpsSpeedOffset = 204;
// Full page 0x06 image from fps-speed-stock-drag.pcap, request 319.
const fpsSpeedBaseline = Uint8Array.from(`
  160d0205f4010100000001ffffff00000000000001ff00ff581b00000000000000001027
  0000000000ff00ffb80b0000000000ffffffb80b0000000000ffffffa00f000000000205
  4600f4010000000000ffffffac0d0000000000ff00ff88130000000000ff00ff88130000
  000000ff00ff88130000000000ff00ff70170000000000ff00ff10270000000000ff00ff
  e8030000000000ff00ffa00f0000000000ff00ff10270000000000ff00ff102700000000
  01ff00ff10270000000001ffffff10270000000001ffffff10270000000000ff00ff1027
  0000
`.matchAll(/[0-9a-f]{2}/g), ([byte]) => Number.parseInt(byte, 16));

export function readFpsSpeed(body: Uint8Array | null): FpsSpeed | null {
  if (body === null || body.byteLength !== fpsSpeedBaseline.length) return null;
  const speed = body[fpsSpeedOffset] | (body[fpsSpeedOffset + 1] << 8);
  if (speed !== 10000 && speed !== 10426) return null;
  for (let index = 0; index < fpsSpeedBaseline.length; index++) {
    if (index !== fpsSpeedOffset && index !== fpsSpeedOffset + 1 && body[index] !== fpsSpeedBaseline[index]) return null;
  }
  return speed;
}

export function encodeJ2w68FpsSpeedFrame(speed: FpsSpeed) {
  if (speed !== 10000 && speed !== 10426) throw new RangeError('Unknown FPS speed; no write was sent.');
  const speedBytes = [speed & 0xff, speed >> 8];
  const payload = fpsSpeedBaseline.slice();
  payload.set(speedBytes, fpsSpeedOffset);
  // The stock OUT frames (701 and 703) differ only in the speed bytes.
  const frame = frameJ2w68Output(Uint8Array.of(0x08, 0x05, 0x16, 0x00, ...speedBytes, 0x00, 0x00, 0x01, 0xff, 0xff, 0xff));
  return { frame, payload };
}

// Page 0x11 is light_cfg_t (18 bytes). The four named switches are vendor
// buttom_actived (Back, 5), top_actived (Single, 6), enter_actived (Enter, 7)
// and circle_actived (Under, 9); brightness is sw_bright (3). The stock capture
// covers all sixteen combinations of the four switches: 0x01 is on and 0x00 is
// off. Every other byte must match the baseline.
export const lightingZonePageSelector = 0x11;

export const lightingZones = {
  back: { label: 'Back Light', offset: 5 },
  under: { label: 'Under Light', offset: 9 },
  enter: { label: 'Enter Light', offset: 7 },
  single: { label: 'Single Light', offset: 6 },
} as const;

export type LightingZone = keyof typeof lightingZones;
export type BacklightBrightness = 216 | 255;

const backlightBrightnessOffset = 3;
const lightingBaseline = [
  0xff, 0xff, 0xff, 0xff, 0x00, 0x01, 0x01, 0x01, 0x00,
  0x01, 0x40, 0x01, 0x00, 0x01, 0x0a, 0x07, 0x08, 0x50,
] as const;

const lightingZoneOffsets: readonly number[] = Object.values(lightingZones).map(({ offset }) => offset);

function decodeLightingZoneStates(bytes: Uint8Array): Record<LightingZone, boolean> | null {
  if (lightingZoneOffsets.some(offset => bytes[offset] > 1)) return null;
  return {
    back: bytes[lightingZones.back.offset] === 1,
    under: bytes[lightingZones.under.offset] === 1,
    enter: bytes[lightingZones.enter.offset] === 1,
    single: bytes[lightingZones.single.offset] === 1,
  };
}

function matchesLightingZonePreimage(bytes: Uint8Array) {
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] !== lightingBaseline[i] && !lightingZoneOffsets.includes(i)) return false;
  }
  return true;
}

// A complete page can report raw settings even when no measured write applies.
export function readReportedLightingPage(bytes: Uint8Array | null) {
  if (bytes?.length !== lightingBaseline.length) return null;
  const states = decodeLightingZoneStates(bytes);
  return { brightness: bytes[backlightBrightnessOffset], states, zoneWritable: states !== null && matchesLightingZonePreimage(bytes) };
}

export function readLightingZoneStates(bytes: Uint8Array | null): Record<LightingZone, boolean> | null {
  if (bytes?.length !== lightingBaseline.length || !matchesLightingZonePreimage(bytes)) return null;
  return decodeLightingZoneStates(bytes);
}

// The stock Back Light brightness slider was measured only with all four
// switches on. The zone decoder still accepts only its sixteen 0xff states.
export function readBacklightBrightness(candidateFullBytes: Uint8Array | null): BacklightBrightness | null {
  if (candidateFullBytes === null || candidateFullBytes.byteLength !== lightingBaseline.length) return null;
  const brightness = candidateFullBytes[backlightBrightnessOffset];
  if (brightness !== 216 && brightness !== 255) return null;
  for (let index = 0; index < lightingBaseline.length; index++) {
    if (index !== backlightBrightnessOffset && candidateFullBytes[index] !== lightingBaseline[index]) return null;
  }
  return brightness;
}

function encodeLightingPayload(payload: Uint8Array) {
  const frame = new Uint8Array(20);
  frame.set([0x08, lightingZonePageSelector]);
  frame.set(payload, 2);
  return frameJ2w68Output(frame);
}

export function encodeJ2w68BacklightBrightnessFrame(brightness: BacklightBrightness) {
  if (brightness !== 216 && brightness !== 255) {
    throw new RangeError('Unknown Back Light brightness; no write was sent.');
  }
  const payload = Uint8Array.from(lightingBaseline);
  payload[backlightBrightnessOffset] = brightness;
  return { frame: encodeLightingPayload(payload), payload };
}

// Only a measured stock preimage is writable, and the frame changes only the
// requested switch byte.
export function encodeJ2w68LightingZoneFrame(before: Uint8Array, zone: LightingZone, enabled: boolean) {
  if (!Object.hasOwn(lightingZones, zone)) throw new RangeError('Unknown lighting zone; no frame was sent.');
  if (readLightingZoneStates(before) === null) {
    throw new Error('Page 0x11 is not a recognized lighting zone preimage; no frame was sent.');
  }
  const payload = Uint8Array.from(before);
  payload[lightingZones[zone].offset] = enabled ? 0x01 : 0x00;
  return encodeLightingPayload(payload);
}
