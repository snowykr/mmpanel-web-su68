import assert from 'node:assert/strict';
import test from 'node:test';
import { remapJ2w68BindingOnOpenHidDevice } from '../tools/read_j2w68_webhid.ts';
import { remapPageOffsets } from '../tools/encode_j2w68_remap.ts';

const txMask = Buffer.from('8e96ce6af272994858612758e89a7f0195eeed2f', 'hex');
const rxMask = Buffer.from('6a6d64663f2ef0430a41ea8f2bfce0e7d5527ba5', 'hex');
const fragments = 20;
const fragmentBytes = 12;

// Minimal SU68 that serves page 0x13 as a fragment stream and applies a record
// only when `accept` is true, so the writer's verify and restore paths can be
// driven deterministically.
class Hid extends EventTarget {
  opened = true;
  page = new Uint8Array(fragments * fragmentBytes);
  sends = [];
  listeners = 0;
  pending = null;
  emitted = 0;
  accept;
  constructor(accept) { super(); this.accept = accept; }
  removeEventListener(type, callback) { this.listeners--; super.removeEventListener(type, callback); }
  addEventListener(type, callback) { this.listeners++; super.addEventListener(type, callback); }
  sendReport(_reportId, data) {
    const logical = Array.from(data, (byte, index) => byte ^ txMask[index]);
    this.sends.push(logical);
    if (logical[0] === 0x08 && logical[1] === 0x00 && logical[2] === 0x13) { this.emitted = 0; this.emit(); return Promise.resolve(); }
    if (logical[0] === 0x04) { this.emit(); return Promise.resolve(); }
    if (logical[0] === 0x08 && logical[1] === 0x03) {
      const payload = logical.slice(3, 20);
      this.pending = { keyIndex: payload[4], row: payload[7], column: payload[8], mode: payload[13] };
      return Promise.resolve();
    }
    if (logical[0] === 0x08 && logical[1] === 0xe2 && this.pending) {
      if (this.accept) {
        const { keyIndex, row, column } = this.pending;
        const offsets = remapPageOffsets(keyIndex);
        this.page[offsets.row] = row;
        this.page[offsets.column] = column;
      }
      this.pending = null;
    }
    return Promise.resolve();
  }
  emit() {
    const index = this.emitted + 1;
    if (index > fragments) return;
    const start = this.emitted * fragmentBytes;
    const payload = new Uint8Array(20);
    payload.set([8, 0, 0x13]);
    payload[3] = fragments & 0xff;
    payload[4] = fragments >> 8;
    payload[5] = index & 0xff;
    payload[6] = index >> 8;
    payload[7] = fragmentBytes;
    payload.set(this.page.subarray(start, start + fragmentBytes), 8);
    const masked = payload.map((byte, i) => byte ^ rxMask[i]);
    this.emitted = index;
    const event = Object.assign(new Event('inputreport'), {
      reportId: 4, data: new DataView(masked.buffer, masked.byteOffset, masked.byteLength),
    });
    this.dispatchEvent(event);
  }
}

test('reports a confirmed remap write after re-reading the page', async () => {
  const hid = new Hid(true);
  hid.page[remapPageOffsets(5).row] = 1;
  hid.page[remapPageOffsets(5).column] = 5;
  const result = await remapJ2w68BindingOnOpenHidDevice(hid,
    { keyIndex: 5, row: 3, column: 7, mode: 1 }, undefined);
  assert.equal(result.applied, true);
  assert.equal(result.restored, false);
  assert.equal(result.page[remapPageOffsets(5).row], 3);
  const session = hid.sends.filter(logical => logical[0] === 0x08 && logical[1] === 0xe1);
  assert.equal(session.length, 1);
  assert.equal(hid.listeners, 0);
});

test('restores the previous binding when the record does not land', async () => {
  const hid = new Hid(false);
  hid.page[remapPageOffsets(5).row] = 1;
  hid.page[remapPageOffsets(5).column] = 5;
  const result = await remapJ2w68BindingOnOpenHidDevice(hid,
    { keyIndex: 5, row: 3, column: 7, mode: 1 }, undefined);
  assert.equal(result.applied, false);
  assert.equal(result.restored, true);
  const records = hid.sends.filter(logical => logical[0] === 0x08 && logical[1] === 0x03);
  assert.equal(records.length, 2, 'the requested record and the restoration record');
  assert.equal(records[0][3 + 7], 3);
  assert.equal(records[1][3 + 7], 1, 'restoration replays the previous row');
  assert.equal(records[1][3 + 8], 5, 'restoration replays the previous column');
  assert.equal(hid.listeners, 0);
});
