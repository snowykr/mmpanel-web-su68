import { decodeJ2w68Bank, frameJ2w68Output } from './decode_j2w68.ts';

type Record = ReturnType<typeof decodeJ2w68Bank>[number];

// Host serializer 0x06005e8c / 0x06005ea2, subtype 1 only.
// This pure encoder grants no device access. Preserve the full original record
// when editing one value; no firmware range or physical units are implied.
export function encodeJ2w68KeyEdit(layer: 0 | 1 | 2, record: Record) {
  if (![0, 1, 2].includes(layer) || !Number.isInteger(record.row) || record.row < 0 || record.row >= 5 ||
      !Number.isInteger(record.column) || record.column < 0 || record.column >= 15 ||
      !Number.isInteger(record.rtFlag) || record.rtFlag < 0 || record.rtFlag > 255) {
    throw new RangeError('Invalid J2W68 layer, matrix position, or RT flag');
  }
  const logical = new Uint8Array(20);
  logical.set([8, 0x31, 1, layer, record.row, record.column, record.rtFlag]);
  const view = new DataView(logical.buffer);
  const fields = [record.rtHead, record.rtPress, record.rtRelease,
    record.fixedPress, record.fixedRelease, record.fixedDead];
  fields.forEach((value, index) => {
    if (!Number.isInteger(value) || value < 0 || value > 0xffff) throw new RangeError('Invalid raw magnetic field');
    view.setUint16(7 + index * 2, value, true);
  });
  return frameJ2w68Output(logical);
}
