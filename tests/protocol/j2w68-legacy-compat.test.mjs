import test from 'node:test';
import assert from 'node:assert/strict';
import { key5TypeOffset } from '../../protocol/encode_j2w68_remap.ts';
import { J2W68_KEY_FIELD, j2w68KeyRecordOffset } from '../../protocol/j2w68_protocol.ts';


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


