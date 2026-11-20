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
  if (!Number.isInteger(column) || column < 1 || column > 15) throw new RangeError('Invalid remap target column');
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
