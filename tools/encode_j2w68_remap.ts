import { frameJ2w68Output, j2w68ProgrammingPageProfile } from './decode_j2w68.ts';

// Payload byte 4 identifies the source record. Row and column identify its
// target, not a byte offset. The live writer permits only measured mappings.
export type RemapBinding = { keyIndex: number; row: number; column: number; mode: 0 | 1 };

export function encodeJ2w68RemapRecord({ keyIndex, row, column, mode }: RemapBinding) {
  if (!Number.isInteger(keyIndex) || keyIndex < 0 || keyIndex > 69) throw new RangeError('Invalid remap record index');
  if (!Number.isInteger(row) || row < 1 || row > 5) throw new RangeError('Invalid remap target row');
  // Column 0 targets a modifier slot rather than a physical key: the stock panel
  // writes it for a MOD assignment, and key 5 bound to row 4, column 0 sent a
  // left-Shift modifier byte with no keycode when pressed.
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

// The stock save is one session: begin, one record, end. The device sends no
// acknowledgement even when the record lands; read the selected layer's page.
export function encodeJ2w68RemapSession(binding: RemapBinding) {
  const begin = frameJ2w68Output(Uint8Array.of(0x08, 0xe1));
  const record = encodeJ2w68RemapRecord(binding);
  const end = frameJ2w68Output(Uint8Array.of(0x08, 0xe2));
  return [begin, record, end];
}

// The stock client writes a DKS assignment as a command-type record in table
// 0x01: payload byte 5 carries the command (4 = DKS), bytes 7 and 8 the trigger
// key's row and column, and byte 14 the pulse length in milliseconds. Clearing
// uses table 0x02 with only the key index set. Both frames were verified on
// firmware 1.5.7: key 5 with trigger (row 4, column 2) made a release of 5 inject
// x for about 18 ms, and the table-0x02 clear stopped the injection.
//
// The device never serialises the trigger back, so a stored assignment cannot be
// read, displayed, or backed up: the page exposes only the command byte.
export type DksAssignment = { keyIndex: number; row: number; column: number; interval: number };
export type DksClear = { keyIndex: number };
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

// FN and media are two more command types in the same record family, captured
// from the stock panel in one session and confirmed by replaying each one:
// type 3 sets only the per-key type byte and carries no serialised payload,
// while type 2 writes two payload bytes. The operator's own order in that
// session was MOD, FN, MEDIA, which is what fixes these labels.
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

export const key5TypeOffset = 220;

// These are measured offsets for key 5 on Programming page 0x13, not a stride.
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

// Counter-strafe changes mode bytes at the start of four layer-3 records.
// The fourth byte, at full offset 2120, is omitted by the advertised projection.
const wasdModeOffsets = [1096, 1992, 2056, 2120] as const;
const snapModeOffsets = [1992, 2120] as const;
const modePageBytes = j2w68ProgrammingPageProfile.headerBytes + 75 * j2w68ProgrammingPageProfile.recordBytes;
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

// Decode the marker only on the page used by the layer-3 mode verifier.
// Offset 1328 on layer 1 also changed during a macro write.
export const modePageSelector = 0x13;
export const modeOffset = 1328;

export function readCounterStrakeMode(selector: number, body: Uint8Array): CounterStrakeMode | 'unknown' | null {
  if (selector !== modePageSelector || body.length <= modeOffset) return null;
  const value = body[modeOffset];
  if (value === modeOffValue) return 'off';
  if (value === wasdDksValue) return 'wasdDks';
  if (value === snapOnValue) return 'snap';
  return 'unknown';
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

// Clearing is one table-0x02 record for every assignment family. What it leaves
// behind depends on what was there: a DKS record loses its command byte, while a
// plain binding has its row and column returned to the key's defaults. So the
// readback must show the observed transition at the key-5 fields only.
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
// collateral write. In particular, the key-21 run also changed a side entry.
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
// layer with one bare frame that carries the zero-based index at byte 4, and
// every record written afterwards lands in whichever table is live. That is why
// the same record frame reads back from a different page per layer, and it is
// the only reason page 0x02 looked like a stale copy of 0x13 before the layers
// were switched on purpose.
//
// Verified on firmware 1.5.7: selecting layer 1 and writing key 5 and key 6
// changed page 0x02, selecting layer 2 and writing key 5 changed page 0x04, and
// only layer 3 changed page 0x13. Each clear restored the page byte for byte.
export type J2w68Layer = 1 | 2 | 3;
export const layerPages: Record<J2w68Layer, number> = { 1: 0x02, 2: 0x04, 3: 0x13 };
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

// The backlight preset is one bare frame of its own family: "08 05" followed by
// the preset index and that preset's own parameters (speed, colour phases). The
// captures bracket opening and leaving each stock settings view; departure
// is not established as the producer. The preset index is verified at page
// 0x06 byte 0. Each frame came from the stock tile grid, so a write replays the parameters
// the panel itself applied rather than inventing them.
//
// Index 13 is unused by any tile on firmware 1.5.7; the tiles occupy 1..12 and
// 14..23. Two presets were confirmed twice, independently of the tile order —
// Ripple as 8 and Normal as 2 — which is what validates this mapping.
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

// MB_INIT packs EQ separately, then the ten-byte records for indices 2–12
// and 14–23. Compare only fields represented in the readback; e.g. this does
// not verify EQ gain bytes outside the six-byte EQ record.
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

// Page 0x11 returns 18 bytes and carries the four named lighting switches.
// The stock capture covers all sixteen combinations of the four switches:
// 0x01 is on and 0x00 is off. Every other byte must match the baseline.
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
