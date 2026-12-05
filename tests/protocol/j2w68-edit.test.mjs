import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeJ2w68KeyEdit } from '../../protocol/encode_j2w68_edit.ts';
import { decodeJ2w68Output } from '../../protocol/decode_j2w68.ts';

const original = {
  row: 2, column: 1, rtFlag: 1,
  rtHead: 0x1234, rtPress: 0x5678, rtRelease: 0x9abc,
  fixedPress: 0xdef0, fixedRelease: 0x1357, fixedDead: 0x2468,
};
function decode(frame) {
  return decodeJ2w68Output(frame.reportId, new DataView(frame.data.buffer));
}

test('serializes all six fields and per-key subtype without changing the original', () => {
  const bytes = decode(encodeJ2w68KeyEdit(2, original));
  assert.equal(Buffer.from(bytes).toString('hex'), '0831010202010134127856bc9af0de5713682400');
  assert.equal(original.fixedPress, 0xdef0);
  assert.equal(original.column, 1);
});

test('a fixed-press edit and its rollback preserve every unrelated raw field', () => {
  const before = decode(encodeJ2w68KeyEdit(0, original));
  const after = decode(encodeJ2w68KeyEdit(0, { ...original, fixedPress: 500 }));
  const changed = [...after.keys()].filter(index => before[index] !== after[index]);
  assert.deepEqual(changed, [13, 14]);
  assert.equal(new DataView(after.buffer).getUint16(13, true), 500);
  assert.deepEqual(decode(encodeJ2w68KeyEdit(0, original)), before);
});

test('rejects invalid coordinates, layers and overflowing raw values rather than wrapping', () => {
  for (const patch of [
    {row: 5}, {row: -1}, {column: 15}, {column: 1.5}, {rtFlag: 256},
    {rtHead: -1}, {rtPress: 65536}, {rtRelease: NaN}, {fixedPress: 0.5},
    {fixedRelease: Infinity}, {fixedDead: undefined},
  ]) assert.throws(() => encodeJ2w68KeyEdit(0, { ...original, ...patch }), RangeError);
  assert.throws(() => encodeJ2w68KeyEdit(3, original), RangeError);
});
