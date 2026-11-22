import test from 'node:test';
import assert from 'node:assert/strict';
import {
  encodeJ2w68DksClearRecord, encodeJ2w68DksRecord, encodeJ2w68FnRecord, encodeJ2w68KeyDks, encodeJ2w68KeyFn,
  encodeJ2w68KeyMedia, encodeJ2w68KeyRemap, encodeJ2w68KeyReset, encodeJ2w68LayerFrame, encodeJ2w68MediaRecord,
  encodeJ2w68RemapRecord, key5TypeOffset, lightingZones,
} from '../tools/encode_j2w68_remap.ts';
import { encodeJ2w68DevConfig } from '../tools/j2w68_frames.ts';
import { J2W68_KEY_FIELD, J2W68_LIGHT_CFG_FIELDS, j2w68KeyRecordOffset } from '../tools/j2w68_protocol.ts';

const hex = frame => Buffer.from(frame.data).toString('hex');

test('the legacy record index is KEY_COL with KEY_ROW = 0', () => {
  for (let keyIndex = 0; keyIndex < 15; keyIndex++) {
    for (const [row, column] of [[1, 0], [3, 5], [4, 0], [5, 14]]) {
      assert.equal(hex(encodeJ2w68RemapRecord({ keyIndex, row, column, mode: 1 })),
        hex(encodeJ2w68KeyRemap({ row: 0, col: keyIndex, desRow: row, desCol: column, mode: 1 })));
    }
    assert.equal(hex(encodeJ2w68DksRecord({ keyIndex, row: 4, column: 2, interval: 20 })),
      hex(encodeJ2w68KeyDks({ row: 0, col: keyIndex, desRow: 4, desCol: 2, interval: 20 })));
    assert.equal(hex(encodeJ2w68DksClearRecord({ keyIndex })), hex(encodeJ2w68KeyReset({ row: 0, col: keyIndex })));
    assert.equal(hex(encodeJ2w68FnRecord({ keyIndex })), hex(encodeJ2w68KeyFn({ row: 0, col: keyIndex })));
    assert.equal(hex(encodeJ2w68MediaRecord({ keyIndex, mediaType: 4, mediaIndex: 5 })),
      hex(encodeJ2w68KeyMedia({ row: 0, col: keyIndex, index: 4, data: 5 })));
  }
  // The new encoders cannot address the out-of-row "record 21".
  assert.throws(() => encodeJ2w68KeyRemap({ row: 0, col: 21, desRow: 3, desCol: 5 }), RangeError);
});

test('legacy projection offsets map to key_t fields of record (0, 5)', () => {
  // The advertised projection keeps the first 8 of every 12 page bytes.
  const projected = offset => Math.floor(offset / 12) * 8 + (offset % 12);
  const record = j2w68KeyRecordOffset(0, 5);
  assert.equal(projected(record + J2W68_KEY_FIELD.mode), key5TypeOffset);
  assert.equal(projected(record + J2W68_KEY_FIELD.mediaIndex), 222);
  assert.equal(projected(record + J2W68_KEY_FIELD.mediaData), 223);
  assert.equal(projected(record + J2W68_KEY_FIELD.modKeyRow), 225);
  assert.equal(projected(record + J2W68_KEY_FIELD.dksInterval), 262);
  assert.equal((record + J2W68_KEY_FIELD.dksKeyRow) % 12 >= 8, true, 'the DKS trigger is outside the projection');
});

test('legacy lighting zone offsets are the vendor light_cfg_t switches', () => {
  assert.equal(J2W68_LIGHT_CFG_FIELDS[lightingZones.back.offset], 'buttomActived');
  assert.equal(J2W68_LIGHT_CFG_FIELDS[lightingZones.single.offset], 'topActived');
  assert.equal(J2W68_LIGHT_CFG_FIELDS[lightingZones.enter.offset], 'enterActived');
  assert.equal(J2W68_LIGHT_CFG_FIELDS[lightingZones.under.offset], 'circleActived');
});

test('the legacy layer selector is the DEV frame of the measured active-M1 image', () => {
  const image = layer => Uint8Array.of(0x05, 0x00, layer - 1, 0x01, 0x01, 0x00, 0x01, 0x0a, 0x01, 0x37, 0x00, 0x00, 0x01, 0x00);
  for (const layer of [1, 2, 3]) {
    assert.equal(hex(encodeJ2w68LayerFrame(layer)), hex(encodeJ2w68DevConfig(image(layer), image(1))));
  }
});
