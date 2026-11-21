import { frameJ2w68Output } from './decode_j2w68.ts';

// A remap record as observed on firmware 1.5.7. `keyIndex` is the record slot the
// device addresses through payload byte 4 and equals the 1-based key number, so
// key 21 (row 2, column 6) lives in block 21. `row`/`column` are the target key
// coordinates; `mode` 1 stores a binding and 0 is not decoded. Every other
// payload byte is zero exactly as the stock client sends it.
export type RemapBinding = { keyIndex: number; row: number; column: number; mode: 0 | 1 };

export const remapRecordStride = 44;
export const remapRecordBase = 4;

// Records are packed per key and their field offsets are not constant: key 5 kept
// its (row, column) pair at +1/+2 while key 21 kept it at 909/910 with its mode
// byte at 913. Address a binding by key index and target only, and verify a write
// by diffing the page for the pair the device actually stored.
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
// acknowledgement even when the record lands, so the caller must re-read page
// 0x13 to judge the result.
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

// FN and media are confirmed by the values the write left behind, because the
// packed layout puts each key's fields at its own offsets. A field that already
// held the requested value cannot appear in the diff, so the check accepts a
// subset but requires the command's own type value to be present.
export function readTypeWrite(before: Uint8Array, after: Uint8Array, expectedValues: number[]) {
  const command = expectedValues[0];
  const expected = [...expectedValues].sort((a, b) => a - b);
  const changed = bodyDiff(before, after);
  const values = changed.map(index => after[index]).sort((a, b) => a - b);
  const applied = values.includes(command) && values.every(value => expected.includes(value));
  return { applied, changed, values, expected };
}

// The counter-strafe segment is an immediate global mode, not a per-key record:
// the stock client sends one bare record that carries only a table selector,
// with no begin/end wrapper and no payload. The three selectors match the stock
// command enum — WASD_DKS_ON, WASD_DKS_SNAP_OFF, SNAP_TAB_ON — and each was
// replayed on firmware 1.5.7 with a page diff:
//
//   0x09 sets page[732], page[1328] and page[1372] to 0x04
//   0x0b sets page[1328] to 0x05
//   0x0a returns all three to 0x00
//
// Because the selector is the whole message, this is the one mode this client
// can set *and* read back.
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

// A mode write is confirmed by every byte it changed holding the requested
// value: SNAP touches one byte, WASD DKS touches three, and off zeroes whichever
// of them the previous mode had set.
export function readModeWrite(before: Uint8Array, after: Uint8Array, mode: CounterStrakeMode) {
  const changed = bodyDiff(before, after);
  const expected = counterStrakeValues[mode];
  const applied = changed.length > 0 && changed.every(index => after[index] === expected);
  return { applied, changed, expected };
}

// The mode byte is a fixed position in the live key table. Unlike the packed
// per-key records, this offset is global and was confirmed by toggling all three
// modes, so it is safe to read directly after any page 0x13 read.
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
// verdict is that the clear changed something and left no command byte behind,
// and the caller reports the offsets instead of a computed address.
export function readAssignmentClear(before: Uint8Array, after: Uint8Array) {
  const changed = bodyDiff(before, after);
  const commandBytes = new Set([0x02, 0x03, 0x04]);
  const applied = changed.length > 0 && changed.every(index => !commandBytes.has(after[index]));
  return { applied, changed };
}

// A DKS write is confirmed when the page's only content change is the command
// byte, optionally plus the interval byte when the pulse length was changed too.
// The offset is discovered from the diff because the packed layout has no address
// formula, and the trigger itself never appears in the page at all.
export function readDksWrite(before: Uint8Array, after: Uint8Array, expectedCommand: number, interval?: number) {
  const changed = bodyDiff(before, after);
  const allowed = new Set<number>([expectedCommand]);
  if (interval !== undefined) allowed.add(interval);
  const typeOffset = changed.find(index => after[index] === expectedCommand) ?? null;
  const unexpected = changed.filter(index => !allowed.has(after[index]));
  const applied = typeOffset !== null && unexpected.length === 0;
  return { applied, typeOffset, changed, unexpected };
}

export function remapPageDiff(before: Uint8Array, after: Uint8Array) {
  const length = Math.min(before.length, after.length);
  const changed: number[] = [];
  for (let index = 0; index < length; index++) if (before[index] !== after[index]) changed.push(index);
  return changed;
}

// Locate the requested pair at an offset that the write actually moved. Because
// the packed layout differs per key, the offset is discovered from the diff and
// never computed from the key index.
export function readRemapWrite(before: Uint8Array, after: Uint8Array, binding: RemapBinding) {
  const changed = remapPageDiff(before, after);
  const touched = new Set(changed);
  for (const offset of changed) {
    for (const candidate of [offset, offset - 1]) {
      if (candidate < 0 || candidate + 1 >= after.length) continue;
      if (!touched.has(candidate) && !touched.has(candidate + 1)) continue;
      if (after[candidate] === binding.row && after[candidate + 1] === binding.column) {
        return { applied: true, offset: candidate, changed };
      }
    }
  }
  return { applied: false, offset: null as number | null, changed };
}

// The binding that must be replayed if a write is not confirmed. It comes from
// the same offsets the diff reported, so it is the value the device actually held.
export function previousRemapBinding(before: Uint8Array, offset: number, keyIndex: number): RemapBinding | null {
  if (offset < 0 || offset + 1 >= before.length) return null;
  return { keyIndex, row: before[offset], column: before[offset + 1], mode: 1 };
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

// One bare frame, no begin/end wrapper, exactly as the stock client sent it.
export function encodeJ2w68LayerFrame(layer: number) {
  layerPage(layer);
  return frameJ2w68Output(Uint8Array.of(
    0x08, 0x02, 0x05, 0x00, layer - 1, 0x01, 0x01, 0x00, 0x01, 0x0a,
    0x01, 0x37, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00,
  ));
}
