import assert from 'node:assert/strict';
import test from 'node:test';
import { remapJ2w68BindingOnOpenHidDevice, writeJ2w68DksOnOpenHidDevice } from '../tools/read_j2w68_webhid.ts';
import { readDksWrite } from '../tools/encode_j2w68_remap.ts';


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
  offsetRow = 0;
  mutated = false;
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
      this.pending = {
        table: logical[2], keyIndex: payload[4], command: payload[5], row: payload[7],
        column: payload[8], mode: payload[13], interval: payload[14],
      };
      return Promise.resolve();
    }
    if (logical[0] === 0x08 && logical[1] === 0xe2 && this.pending) {
      if (this.accept) {
        const { table, command, keyIndex, row, column, interval } = this.pending;
        const drift = this.mutated ? 0 : this.offsetRow;
        this.mutated = true;
        void keyIndex;
        if (table === 0x02) this.page[220] = 0;
        else if (command === 0x04) this.page[220] = 0x04;
        else if (command === 0) { this.page[225] = row + drift; this.page[226] = column; }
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
  hid.page[225] = 1;
  hid.page[226] = 5;
  const result = await remapJ2w68BindingOnOpenHidDevice(hid,
    { keyIndex: 5, row: 3, column: 7, mode: 1 }, undefined);
  assert.equal(result.applied, true);
  assert.equal(result.restored, false);
  assert.equal(result.page[225], 3);
  const session = hid.sends.filter(logical => logical[0] === 0x08 && logical[1] === 0xe1);
  assert.equal(session.length, 1);
  assert.equal(hid.listeners, 0);
});

test('reports an unapplied write without claiming a restore when nothing changed', async () => {
  const hid = new Hid(false);
  hid.page[225] = 1;
  hid.page[226] = 5;
  const result = await remapJ2w68BindingOnOpenHidDevice(hid,
    { keyIndex: 5, row: 3, column: 7, mode: 1 }, undefined);
  assert.equal(result.applied, false);
  assert.equal(result.restored, false);
  assert.deepEqual(result.changed, []);
  const records = hid.sends.filter(logical => logical[0] === 0x08 && logical[1] === 0x03);
  assert.equal(records.length, 1, 'no restoration is attempted when the page did not move');
  assert.equal(hid.listeners, 0);
});

test('restores the previous binding when the device stores a different value', async () => {
  const hid = new Hid(true);
  hid.offsetRow = 1;
  hid.page[225] = 1;
  hid.page[226] = 5;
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

test('writes a DKS assignment and confirms it from the command byte', async () => {
  const hid = new Hid(true);
  const result = await writeJ2w68DksOnOpenHidDevice(hid, { keyIndex: 5, row: 4, column: 2, interval: 20 }, undefined);
  assert.equal(result.applied, true);
  assert.equal(result.cleared, false);
  assert.equal(result.typeOffset, 220);
  assert.equal(result.page[220], 0x04);
  const records = hid.sends.filter(logical => logical[0] === 0x08 && logical[1] === 0x03);
  assert.equal(records.length, 1);
  assert.equal(records[0][2], 0x01, 'the assignment uses table 0x01');
  assert.equal(records[0][3 + 5], 0x04, 'payload byte 5 marks a DKS command');
  assert.equal(records[0][3 + 7], 4, 'payload byte 7 carries the trigger row');
  assert.equal(records[0][3 + 8], 2, 'payload byte 8 carries the trigger column');
  assert.equal(records[0][3 + 14], 20, 'payload byte 14 carries the interval');
  assert.equal(hid.listeners, 0);
});

test('clears a DKS assignment with the table 0x02 frame', async () => {
  const hid = new Hid(true);
  hid.page[220] = 0x04;
  const result = await writeJ2w68DksOnOpenHidDevice(hid, { keyIndex: 5 }, undefined);
  assert.equal(result.applied, true);
  assert.equal(result.cleared, true);
  assert.equal(result.page[220], 0x00);
  const records = hid.sends.filter(logical => logical[0] === 0x08 && logical[1] === 0x03);
  assert.equal(records.length, 1);
  assert.equal(records[0][2], 0x02, 'the clear uses table 0x02');
  assert.equal(records[0][3 + 4], 5, 'the clear addresses key 5');
  assert.equal(records[0][3 + 5], 0, 'the clear sends no command');
  assert.equal(hid.listeners, 0);
});

test('flags a DKS page change outside the command and interval bytes', () => {
  const before = new Uint8Array(320);
  const after = before.slice();
  after[220] = 0x04;
  after[300] = 0x77;
  const result = readDksWrite(before, after, 0x04, 20);
  assert.equal(result.applied, false, 'an unrelated byte change must not be reported as applied');
  assert.deepEqual(result.unexpected, [300]);
  assert.equal(result.typeOffset, 220);
});

test('accepts a DKS write that also updates the interval byte', () => {
  const before = new Uint8Array(320);
  const after = before.slice();
  after[220] = 0x04;
  after[262] = 50;
  assert.equal(readDksWrite(before, after, 0x04, 50).applied, true);
  assert.equal(readDksWrite(before, after, 0x04, 20).applied, false, 'an interval mismatch is not a confirmation');
});

test('ignores the page token when judging a DKS write', () => {
  const before = new Uint8Array(320);
  const after = before.slice();
  after.set([0xde, 0xad, 0xbe, 0xef], 0);
  after[220] = 0x04;
  assert.equal(readDksWrite(before, after, 0x04, 20).applied, true);
});
