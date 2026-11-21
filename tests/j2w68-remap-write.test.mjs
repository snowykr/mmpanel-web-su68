import assert from 'node:assert/strict';
import test from 'node:test';
import { remapJ2w68BindingOnOpenHidDevice, writeJ2w68DksOnOpenHidDevice, writeJ2w68ModeOnOpenHidDevice, writeJ2w68TypeOnOpenHidDevice } from '../tools/read_j2w68_webhid.ts';
import { encodeJ2w68FnRecord, encodeJ2w68LayerFrame, lightEffect, lightEffects, readLightWrite, encodeJ2w68MediaRecord, encodeJ2w68ModeFrame, layerPage, readCounterStrakeMode, readDksWrite } from '../tools/encode_j2w68_remap.ts';


const txMask = Buffer.from('8e96ce6af272994858612758e89a7f0195eeed2f', 'hex');
const rxMask = Buffer.from('6a6d64663f2ef0430a41ea8f2bfce0e7d5527ba5', 'hex');

// Minimal SU68 that serves page 0x13 as a fragment stream and applies a record
// only when `accept` is true, so the writer's verify and restore paths can be
// driven deterministically.
class Hid extends EventTarget {
  opened = true;
  fragments;
  fragmentBytes;
  page;
  sends = [];
  listeners = 0;
  pending = null;
  emitted = 0;
  accept;
  offsetRow = 0;
  mutated = false;
  constructor(accept, fragments = 20, fragmentBytes = 12) {
    super(); this.accept = accept; this.fragments = fragments; this.fragmentBytes = fragmentBytes;
    this.page = new Uint8Array(fragments * fragmentBytes);
    this.pages = new Map([[0x02, new Uint8Array(fragments * fragmentBytes)],
      [0x04, new Uint8Array(fragments * fragmentBytes)], [0x13, this.page]]);
    this.reading = 0x13;
  }
  removeEventListener(type, callback) { this.listeners--; super.removeEventListener(type, callback); }
  addEventListener(type, callback) { this.listeners++; super.addEventListener(type, callback); }
  sendReport(_reportId, data) {
    const logical = Array.from(data, (byte, index) => byte ^ txMask[index]);
    this.sends.push(logical);
    if (logical[0] === 0x08 && logical[1] === 0x00) {
      this.reading = logical[2];
      if (this.pages.has(this.reading)) { this.emitted = 0; this.emit(); }
      return Promise.resolve();
    }
    if (logical[0] === 0x04) { this.emit(); return Promise.resolve(); }
    if (logical[0] === 0x08 && logical[1] === 0x02 && logical[2] === 0x05) {
      this.layerSend = logical;
      this.reading = [0x02, 0x04, 0x13][logical[4]];
      return Promise.resolve();
    }
    if (logical[0] === 0x08 && logical[1] === 0x03) {
      const payload = logical.slice(3, 20);
      this.pending = {
        table: logical[2], keyIndex: payload[4], command: payload[5], row: payload[7],
        column: payload[8], mode: payload[13], interval: payload[14],
        typeByte: payload[6], indexByte: payload[7],
      };
      if ((logical[2] === 0x09 || logical[2] === 0x0a || logical[2] === 0x0b) && this.accept) {
        this.page[1328] = logical[2] === 0x0b ? 0x05 : logical[2] === 0x09 ? 0x04 : 0x00;
        if (logical[2] === 0x09) { this.page[732] = 0x04; this.page[1372] = 0x04; }
        if (logical[2] === 0x0a) { this.page[732] = 0x00; this.page[1372] = 0x00; }
      }
      return Promise.resolve();
    }
    if (logical[0] === 0x08 && logical[1] === 0xe2 && this.pending) {
      if (this.accept) {
        const target = this.pages.get(this.reading) ?? this.page;
        const { table, command, keyIndex, row, column, interval } = this.pending;
        const drift = this.mutated ? 0 : this.offsetRow;
        this.mutated = true;
        void keyIndex;
        if (table === 0x0b) target[1328] = 0x05;
        else if (table === 0x0a) { target[1328] = 0x00; }
        else if (command === 0x03) target[220] = 0x03;
        else if (command === 0x02) { target[220] = 0x02; target[222] = this.pending.typeByte; target[223] = this.pending.indexByte; }
        else if (table === 0x0a) target[1328] = 0x00;
        else if (table === 0x02) target[220] = 0;
        else if (command === 0x04) target[220] = 0x04;
        else if (command === 0) { target[225] = row + drift; target[226] = column; }
      }
      this.pending = null;
    }
    return Promise.resolve();
  }
  emit() {
    const index = this.emitted + 1;
    if (index > this.fragments) return;
    const start = this.emitted * this.fragmentBytes;
    const payload = new Uint8Array(20);
    payload.set([8, 0, this.reading]);
    payload[3] = this.fragments & 0xff;
    payload[4] = this.fragments >> 8;
    payload[5] = index & 0xff;
    payload[6] = index >> 8;
    payload[7] = this.fragmentBytes;
    payload.set((this.pages.get(this.reading) ?? this.page).subarray(start, start + this.fragmentBytes), 8);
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


test('encodes the counter-strafe modes as one bare table-selector frame', () => {
  const frame = (mode) => Array.from(encodeJ2w68ModeFrame(mode).data, (byte, i) => byte ^ txMask[i]);
  assert.deepEqual(frame('snap'), [0x08, 0x03, 0x0b, ...Array(17).fill(0)]);
  assert.deepEqual(frame('off'), [0x08, 0x03, 0x0a, ...Array(17).fill(0)]);
  assert.deepEqual(frame('wasdDks'), [0x08, 0x03, 0x09, ...Array(17).fill(0)]);
});

test('turns SNAP on and confirms it from page 0x13', async () => {
  const hid = new Hid(true, 112);
  const result = await writeJ2w68ModeOnOpenHidDevice(hid, 'snap', undefined);
  assert.equal(result.applied, true);
  assert.equal(result.state, 'snap');
  assert.deepEqual(result.changed, [1328]);
  const records = hid.sends.filter(frame => frame[0] === 0x08 && frame[1] === 0x03);
  assert.equal(records.length, 1, 'a SNAP write is a single record frame');
  assert.equal(records[0][2], 0x0b);
});

test('turns SNAP off and confirms it from page 0x13', async () => {
  const hid = new Hid(true, 112);
  hid.page[1328] = 0x05;
  const result = await writeJ2w68ModeOnOpenHidDevice(hid, 'off', undefined);
  assert.equal(result.applied, true);
  assert.equal(result.state, 'off');
  assert.deepEqual(result.changed, [1328]);
  assert.equal(hid.sends.filter(frame => frame[0] === 0x08 && frame[1] === 0x03)[0][2], 0x0a);
});

test('reports an unconfirmed mode write without claiming a state', async () => {
  const hid = new Hid(false, 112);
  const result = await writeJ2w68ModeOnOpenHidDevice(hid, 'snap', undefined);
  assert.equal(result.applied, false);
  assert.equal(result.state, 'off');
});

test('confirms WASD DKS from the three bytes it sets', async () => {
  const hid = new Hid(true, 120);
  const result = await writeJ2w68ModeOnOpenHidDevice(hid, 'wasdDks', undefined);
  assert.equal(result.applied, true);
  assert.deepEqual(result.changed, [732, 1328, 1372]);
  assert.equal(result.state, 'wasdDks');
});

test('reads the counter-strafe mode only from the live key table', () => {
  const body = new Uint8Array(1400);
  body[1328] = 0x05;
  assert.equal(readCounterStrakeMode(0x13, body), 'snap');
  body[1328] = 0x04;
  assert.equal(readCounterStrakeMode(0x13, body), 'wasdDks');
  body[1328] = 0x00;
  assert.equal(readCounterStrakeMode(0x13, body), 'off');
  body[1328] = 0x07;
  assert.equal(readCounterStrakeMode(0x13, body), 'unknown');
  assert.equal(readCounterStrakeMode(0x02, body), null, 'the second copy does not carry the mode');
  assert.equal(readCounterStrakeMode(0x13, new Uint8Array(1328)), null, 'a short page cannot report a mode');
});

test('encodes an FN record as a type-3 command with its constant flag', () => {
  const on = Array.from(encodeJ2w68FnRecord({ keyIndex: 5 }).data, (byte, i) => byte ^ txMask[i]);
  assert.deepEqual(on, [0x08, 0x03, 0x01, 0, 0, 0, 0, 5, 0x03, 0x01, ...Array(10).fill(0)]);
});

test('encodes a media record with its two payload bytes', () => {
  const on = Array.from(encodeJ2w68MediaRecord({ keyIndex: 5, mediaType: 1, mediaIndex: 2 }).data, (byte, i) => byte ^ txMask[i]);
  assert.deepEqual(on, [0x08, 0x03, 0x01, 0, 0, 0, 0, 5, 0x02, 0x01, 0x02, ...Array(9).fill(0)]);
});

test('confirms an FN write from the type byte', async () => {
  const hid = new Hid(true);
  const result = await writeJ2w68TypeOnOpenHidDevice(hid, { keyIndex: 5 }, 'fn', undefined);
  assert.equal(result.applied, true);
  assert.deepEqual(result.changed, [220]);
  assert.equal(hid.page[220], 0x03);
});

test('confirms a media write from the type and payload bytes', async () => {
  const hid = new Hid(true);
  const result = await writeJ2w68TypeOnOpenHidDevice(hid, { keyIndex: 5, mediaType: 1, mediaIndex: 2 }, 'media', undefined);
  assert.equal(result.applied, true);
  assert.deepEqual(result.changed, [220, 222, 223]);
  assert.equal(hid.page[220], 0x02);
});

test('reports an unconfirmed FN write', async () => {
  const hid = new Hid(false);
  const result = await writeJ2w68TypeOnOpenHidDevice(hid, { keyIndex: 5 }, 'fn', undefined);
  assert.equal(result.applied, false);
  assert.deepEqual(result.changed, []);
});

test('confirms a media write whose payload byte already held the requested value', async () => {
  const hid = new Hid(true);
  hid.page[222] = 0x01;
  const result = await writeJ2w68TypeOnOpenHidDevice(hid, { keyIndex: 5, mediaType: 1, mediaIndex: 2 }, 'media', undefined);
  assert.equal(result.applied, true);
  assert.deepEqual(result.changed, [220, 223], 'the payload byte did not need to change');
});

test('encodes one bare layer frame per layer and maps it to that layer page', () => {
  assert.equal(layerPage(1), 0x02);
  assert.equal(layerPage(2), 0x04);
  assert.equal(layerPage(3), 0x13);
  assert.throws(() => layerPage(4), RangeError);
  for (const layer of [1, 2, 3]) {
    const frame = encodeJ2w68LayerFrame(layer);
    const logical = Array.from(frame.data, (byte, index) => byte ^ txMask[index]);
    assert.equal(frame.data.length, 20);
    assert.deepEqual(logical.slice(0, 6), [0x08, 0x02, 0x05, 0x00, layer - 1, 0x01]);
    assert.deepEqual(logical.slice(9, 12), [0x0a, 0x01, 0x37]);
    assert.deepEqual(logical.slice(15), [0, 0, 0, 0, 0]);
  }
});

test('selects the layer first and verifies the write on that layer page', async () => {
  const hid = new Hid(true);
  hid.page[225] = 1;
  hid.page[226] = 5;
  const result = await remapJ2w68BindingOnOpenHidDevice(hid,
    { keyIndex: 6, row: 2, column: 3, mode: 1 }, undefined, { layer: 1 });
  assert.equal(result.applied, true);
  assert.deepEqual(Array.from(hid.layerSend.slice(0, 5)), [0x08, 0x02, 0x05, 0x00, 0x00]);
  const layerOne = hid.pages.get(0x02);
  assert.equal(layerOne[225], 2, 'layer 1 holds the new target');
  assert.equal(layerOne[226], 3);
  assert.equal(hid.page[225], 1, 'layer 3 is untouched');
  assert.equal(hid.page[226], 5);
});

test('restores the previous binding on the selected layer only', async () => {
  const hid = new Hid(true);
  hid.offsetRow = 1;
  const layerTwo = hid.pages.get(0x04);
  layerTwo[225] = 1;
  layerTwo[226] = 5;
  hid.page[225] = 4;
  hid.page[226] = 2;
  const result = await remapJ2w68BindingOnOpenHidDevice(hid,
    { keyIndex: 5, row: 3, column: 7, mode: 1 }, undefined, { layer: 2 });
  assert.equal(result.applied, false);
  assert.equal(result.restored, true);
  assert.equal(layerTwo[225], 1);
  assert.equal(layerTwo[226], 5);
  assert.equal(hid.page[225], 4, 'layer 3 is untouched by the restore');
  assert.deepEqual(Array.from(hid.layerSend.slice(0, 5)), [0x08, 0x02, 0x05, 0x00, 0x01]);
});

test('carries the preset index the stock panel sent for each backlight tile', () => {
  assert.equal(lightEffects.length, 22);
  assert.deepEqual(lightEffects.map(effect => effect.index).sort((a, b) => a - b),
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]);
  assert.equal(lightEffect(8).label, 'Ripple');
  assert.equal(lightEffect(2).label, 'Normal');
  assert.throws(() => lightEffect(13), RangeError);
  for (const effect of lightEffects) {
    assert.equal(effect.frame.length, 20);
    assert.deepEqual(effect.frame.slice(0, 3), [0x08, 0x05, effect.index]);
    assert.equal(effect.frame[19], 0x00);
  }
});

test('confirms a backlight preset only when page 0x06 holds the index', () => {
  const before = Uint8Array.from([0x01, 0x0d, 0xff, 0xff, 0x58, 0x1b]);
  const after = Uint8Array.from([0x08, 0x0d, 0xff, 0xff, 0x58, 0x1b]);
  const applied = readLightWrite(before, after, 8);
  assert.equal(applied.applied, true);
  assert.equal(applied.before, 1);
  assert.equal(applied.after, 8);
  assert.deepEqual(applied.changed, [0]);
  const wrong = readLightWrite(before, after, 2);
  assert.equal(wrong.applied, false);
  const unchanged = readLightWrite(before, before, 8);
  assert.equal(unchanged.applied, false);
});
