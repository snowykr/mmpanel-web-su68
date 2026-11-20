import { frameJ2w68Output } from './decode_j2w68.ts';

// A remap record as observed on firmware 1.5.7. `keyIndex` is the record slot the
// device addresses through payload byte 4, and `row`/`column` are the target key
// coordinates that land in page 0x13 as `page[4 + 44 * keyIndex + 1]` and `+ 2`.
// `mode` 1 stores a binding; 0 leaves the record cleared. No layout rule beyond
// those four bytes was proven, and every other payload byte is zero as captured.
export type RemapBinding = { keyIndex: number; row: number; column: number; mode: 0 | 1 };

export const remapRecordStride = 44;
export const remapRecordBase = 4;

export function remapPageOffsets(keyIndex: number) {
  if (!Number.isInteger(keyIndex) || keyIndex < 0 || keyIndex > 69) throw new RangeError('Invalid remap record index');
  const start = remapRecordBase + remapRecordStride * keyIndex;
  return { start, row: start + 1, column: start + 2 };
}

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

// True when page 0x13 carries exactly the requested binding at the record slot.
export function isRemapBindingApplied(page: Uint8Array, binding: RemapBinding) {
  const { row, column } = remapPageOffsets(binding.keyIndex);
  if (page.length <= column) return false;
  return page[row] === binding.row && page[column] === binding.column;
}
