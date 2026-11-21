import assert from 'node:assert/strict';
import test from 'node:test';
import { remapJ2w68BindingOnOpenHidDevice, writeJ2w68DksOnOpenHidDevice, writeJ2w68ModeOnOpenHidDevice, writeJ2w68TypeOnOpenHidDevice } from '../tools/read_j2w68_webhid.ts';
import { encodeJ2w68FnRecord, encodeJ2w68LayerFrame, lightEffect, lightEffects, readLightWrite, encodeJ2w68MediaRecord, encodeJ2w68ModeFrame, layerPage, readCounterStrakeMode, readDksWrite } from '../tools/encode_j2w68_remap.ts';


const txMask = Buffer.from('8e96ce6af272994858612758e89a7f0195eeed2f', 'hex');
const rxMask = Buffer.from('6a6d64663f2ef0430a41ea8f2bfce0e7d5527ba5', 'hex');

// Minimal SU68 serving the three layer pages as fragment streams. Reads do not
// select a layer; any accepted record affects the currently selected page.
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
  selectedPage = 0x13;
  columnDrift = 0;
  remapSideEffect = null;
  rewriteToken = false;
  constructor(accept, fragments = 24, fragmentBytes = 12) {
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
      this.selectedPage = [0x02, 0x04, 0x13][logical[4]];
      return Promise.resolve();
    }
    if (logical[0] === 0x08 && logical[1] === 0x03) {
      const table = logical[2];
      if (table === 0x09 || table === 0x0a || table === 0x0b) {
        if (this.accept) {
          const target = this.pages.get(this.selectedPage);
          target[1328] = table === 0x0b ? 0x05 : table === 0x09 ? 0x04 : 0x00;
          if (table !== 0x0b) target[732] = target[1372] = target[1328];
        }
      } else {
        const payload = logical.slice(3, 20);
        this.pending = {
          table, keyIndex: payload[4], command: payload[5], row: payload[7],
          column: payload[8], interval: payload[14], typeByte: payload[6], indexByte: payload[7],
        };
      }
      return Promise.resolve();
    }
    if (logical[0] === 0x08 && logical[1] === 0xe2 && this.pending) {
      if (this.accept) {
        const target = this.pages.get(this.selectedPage);
        const { table, command, keyIndex, row, column, interval, typeByte, indexByte } = this.pending;
        if (table === 0x02) {
          if (target[220] === 0) { target[225] = 1; target[226] = 5; }
          target[220] = 0;
        } else if (command === 0x03) target[220] = 0x03;
        else if (command === 0x02) { target[220] = 0x02; target[222] = typeByte; target[223] = indexByte; }
        else if (command === 0x04) { target[220] = 0x04; target[262] = interval; }
        else if (command === 0) {
          const offset = keyIndex === 6 ? 269 : 225;
          target[offset] = row;
          target[offset + 1] = column + this.columnDrift;
          if (this.rewriteToken) target[0]++;
          if (this.remapSideEffect) target[this.remapSideEffect[0]] = this.remapSideEffect[1];
        }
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

const settingsFrames = hid => hid.sends.filter(([head, command]) => head === 0x08 && [0xe1, 0x03, 0xe2].includes(command));

test('selects layer 3 by default and confirms the remap pair after re-reading its page', async () => {
  const hid = new Hid(true);
  hid.selectedPage = 0x02;
  hid.page[225] = 1;
  hid.page[226] = 5;
  const result = await remapJ2w68BindingOnOpenHidDevice(hid,
    { keyIndex: 5, row: 3, column: 7, mode: 1 }, undefined);
  assert.equal(result.applied, true);
  assert.deepEqual(result.changed, [225, 226]);
  assert.deepEqual(result.page.slice(225, 227), Uint8Array.of(3, 7));
  assert.deepEqual(hid.sends[0].slice(0, 5), [0x08, 0x02, 0x05, 0x00, 0x02]);
  assert.deepEqual(settingsFrames(hid).map(frame => frame[1]), [0xe1, 0x03, 0xe2]);
  assert.equal(hid.pages.get(0x02)[225], 0);
  assert.equal(hid.listeners, 0);
});

test('reports an unconfirmed write when page content did not change', async () => {
  const hid = new Hid(false);
  hid.page[225] = 1;
  hid.page[226] = 5;
  const result = await remapJ2w68BindingOnOpenHidDevice(hid,
    { keyIndex: 5, row: 3, column: 7, mode: 1 }, undefined);
  assert.equal(result.applied, false);
  assert.deepEqual(result.changed, []);
  const records = hid.sends.filter(logical => logical[0] === 0x08 && logical[1] === 0x03);
  assert.equal(records.length, 1, 'no restoration is attempted when the page did not move');
  assert.equal(hid.listeners, 0);
});

test('does not confirm a token-only remap change or send a second record', async () => {
  const hid = new Hid(true);
  hid.rewriteToken = true;
  hid.page.set([3, 7], 225);
  const result = await remapJ2w68BindingOnOpenHidDevice(hid,
    { keyIndex: 5, row: 3, column: 7, mode: 1 });
  assert.equal(result.applied, false);
  assert.deepEqual(result.changed, []);
  assert.equal(result.page[0], 1);
  assert.deepEqual(settingsFrames(hid).map(frame => frame[1]), [0xe1, 0x03, 0xe2]);
  assert.equal(hid.listeners, 0);
});

test('rejects a matching remap pair with an unrelated change without replaying any bytes', async () => {
  const hid = new Hid(true);
  hid.rewriteToken = true;
  hid.remapSideEffect = [17, 0x7f];
  hid.page.set([1, 5], 225);
  await assert.rejects(remapJ2w68BindingOnOpenHidDevice(hid,
    { keyIndex: 5, row: 3, column: 7, mode: 1 }),
  /page 0x13 changed unexpectedly\. The keyboard may have changed; no second write was sent\./);
  assert.deepEqual(settingsFrames(hid).map(frame => frame[1]), [0xe1, 0x03, 0xe2]);
  assert.deepEqual(hid.page.slice(225, 227), Uint8Array.of(3, 7));
  assert.equal(hid.page[17], 0x7f);
  assert.equal(hid.listeners, 0);
});

test('selects layer 3 and confirms the DKS command and interval there', async () => {
  const hid = new Hid(true);
  hid.selectedPage = 0x02;
  const result = await writeJ2w68DksOnOpenHidDevice(hid, { keyIndex: 5, row: 4, column: 2, interval: 20 }, undefined);
  assert.equal(result.applied, true);
  assert.equal(result.cleared, false);
  assert.equal(result.typeOffset, 220);
  assert.equal(result.page[220], 0x04);
  assert.equal(result.page[262], 20);
  assert.deepEqual(result.changed, [220, 262]);
  assert.deepEqual(hid.sends[0].slice(0, 5), [0x08, 0x02, 0x05, 0x00, 0x02]);
  assert.equal(hid.pages.get(0x02)[220], 0);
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
  hid.selectedPage = 0x04;
  hid.page[220] = 0x04;
  hid.page[262] = 20;
  const result = await writeJ2w68DksOnOpenHidDevice(hid, { keyIndex: 5 }, undefined);
  assert.equal(result.applied, true);
  assert.equal(result.cleared, true);
  assert.equal(result.page[220], 0x00);
  assert.equal(result.page[262], 20);
  assert.deepEqual(result.changed, [220]);
  const records = hid.sends.filter(logical => logical[0] === 0x08 && logical[1] === 0x03);
  assert.equal(records.length, 1);
  assert.equal(records[0][2], 0x02, 'the clear uses table 0x02');
  assert.equal(records[0][3 + 4], 5, 'the clear addresses key 5');
  assert.equal(records[0][3 + 5], 0, 'the clear sends no command');
  assert.equal(hid.listeners, 0);
});

test('checks the plain-binding clear against the default target pair', async () => {
  const hid = new Hid(true);
  hid.page.set([4, 0], 225);
  const result = await writeJ2w68DksOnOpenHidDevice(hid, { keyIndex: 5 });
  assert.equal(result.cleared, true);
  assert.deepEqual(result.changed, [225, 226]);
  assert.deepEqual(result.page.slice(225, 227), Uint8Array.of(1, 5));
});

const advancedAssignmentWrites = [
  (hid, keyIndex) => writeJ2w68DksOnOpenHidDevice(hid, { keyIndex, row: 4, column: 2, interval: 20 }),
  (hid, keyIndex) => writeJ2w68DksOnOpenHidDevice(hid, { keyIndex }),
  (hid, keyIndex) => writeJ2w68TypeOnOpenHidDevice(hid, { keyIndex }, 'fn'),
  (hid, keyIndex) => writeJ2w68TypeOnOpenHidDevice(hid, { keyIndex, mediaType: 1, mediaIndex: 2 }, 'media'),
];

test('rejects advanced assignments to any slot other than record 5 before sending reports', async () => {
  const hid = new Hid(true);
  for (const write of advancedAssignmentWrites) await assert.rejects(write(hid, 6), /only supported for record 5/);
  assert.deepEqual(hid.sends, []);
});

test('refuses to overwrite or clear a macro or unknown assignment type', async () => {
  for (const type of [1, 5]) {
    const hid = new Hid(true);
    hid.page[220] = type;
    for (const write of advancedAssignmentWrites) await assert.rejects(write(hid, 5), /macro or unknown assignment type/);
    assert.deepEqual(settingsFrames(hid), []);
    assert.equal(hid.page[220], type);
    assert.equal(hid.listeners, 0);
  }
});

test('does not send DKS when the baseline is too short for the interval', async () => {
  const hid = new Hid(true, 20);
  await assert.rejects(writeJ2w68DksOnOpenHidDevice(hid,
    { keyIndex: 5, row: 4, column: 2, interval: 20 }), /too short to verify the assignment/);
  assert.deepEqual(settingsFrames(hid), []);
  assert.equal(hid.listeners, 0);
});

test('flags a DKS page change outside the command and interval bytes', () => {
  const before = new Uint8Array(320);
  before[262] = 20;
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
  before[262] = 20;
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

test('selects layer 3 and confirms the SNAP marker on page 0x13', async () => {
  const hid = new Hid(true, 112);
  hid.selectedPage = 0x02;
  const result = await writeJ2w68ModeOnOpenHidDevice(hid, 'snap', undefined);
  assert.equal(result.applied, true);
  assert.equal(result.state, 'snap');
  assert.deepEqual(result.changed, [1328]);
  assert.deepEqual(hid.sends[0].slice(0, 5), [0x08, 0x02, 0x05, 0x00, 0x02]);
  assert.equal(hid.pages.get(0x02)[1328], 0);
  const records = hid.sends.filter(frame => frame[0] === 0x08 && frame[1] === 0x03);
  assert.equal(records.length, 1, 'a SNAP write is a single record frame');
  assert.equal(records[0][2], 0x0b);
});

test('checks all three known markers after switching from WASD DKS to off', async () => {
  const hid = new Hid(true, 120);
  hid.page[732] = hid.page[1328] = hid.page[1372] = 0x04;
  const result = await writeJ2w68ModeOnOpenHidDevice(hid, 'off', undefined);
  assert.equal(result.applied, true);
  assert.equal(result.state, 'off');
  assert.deepEqual(result.changed, [732, 1328, 1372]);
  assert.equal(hid.sends.filter(frame => frame[0] === 0x08 && frame[1] === 0x03)[0][2], 0x0a);
});

test('reports an unconfirmed mode write and the marker it actually read', async () => {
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

test('refuses to set a mode when the existing marker is unknown', async () => {
  const hid = new Hid(true, 120);
  hid.page[1328] = 0x07;
  await assert.rejects(writeJ2w68ModeOnOpenHidDevice(hid, 'snap'), /unrecognized counter-strafe marker/);
  assert.deepEqual(settingsFrames(hid), []);
  assert.equal(hid.page[1328], 0x07);
});

test('does not send Off if the last known marker cannot be read', async () => {
  const hid = new Hid(true, 112);
  hid.page[1328] = 0x05;
  await assert.rejects(writeJ2w68ModeOnOpenHidDevice(hid, 'off'), /too short to verify the requested mode/);
  assert.deepEqual(settingsFrames(hid), []);
  assert.equal(hid.page[1328], 0x05);
});

test('reads the counter-strafe marker only from layer 3', () => {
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

test('selects layer 3 and confirms an FN write from its type byte', async () => {
  const hid = new Hid(true);
  hid.selectedPage = 0x04;
  const result = await writeJ2w68TypeOnOpenHidDevice(hid, { keyIndex: 5 }, 'fn', undefined);
  assert.equal(result.applied, true);
  assert.deepEqual(result.changed, [220]);
  assert.equal(hid.page[220], 0x03);
  assert.deepEqual(hid.sends[0].slice(0, 5), [0x08, 0x02, 0x05, 0x00, 0x02]);
  assert.equal(hid.pages.get(0x04)[220], 0);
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
  assert.equal(layerOne[269], 2, 'layer 1 holds the new target');
  assert.equal(layerOne[270], 3);
  assert.deepEqual(result.changed, [269, 270]);
  assert.equal(hid.page[225], 1, 'layer 3 is untouched');
  assert.equal(hid.page[226], 5);
});

test('reports a column-only mismatch on the selected layer without a second write', async () => {
  const hid = new Hid(true);
  hid.columnDrift = 1;
  const layerTwo = hid.pages.get(0x04);
  layerTwo.set([3, 5], 225);
  hid.page.set([4, 2], 225);
  await assert.rejects(remapJ2w68BindingOnOpenHidDevice(hid,
    { keyIndex: 5, row: 3, column: 7, mode: 1 }, undefined, { layer: 2 }),
  /page 0x4 changed unexpectedly\. The keyboard may have changed; no second write was sent\./);
  assert.deepEqual(settingsFrames(hid).map(frame => frame[1]), [0xe1, 0x03, 0xe2]);
  assert.deepEqual(layerTwo.slice(225, 227), Uint8Array.of(3, 8));
  assert.deepEqual(hid.page.slice(225, 227), Uint8Array.of(4, 2), 'layer 3 is untouched');
  assert.deepEqual(hid.layerSend.slice(0, 5), [0x08, 0x02, 0x05, 0x00, 0x01]);
});

test('rejects unmapped remap slots before sending any reports', async () => {
  const hid = new Hid(true);
  for (const [keyIndex, layer] of [[6, 2], [6, 3], [21, 3]]) {
    await assert.rejects(remapJ2w68BindingOnOpenHidDevice(hid,
      { keyIndex, row: 3, column: 7, mode: 1 }, undefined, { layer }), /not supported on layer/);
  }
  assert.deepEqual(hid.sends, []);
});

test('does not send a remap record when the baseline page lacks the target pair', async () => {
  const hid = new Hid(true, 20);
  await assert.rejects(remapJ2w68BindingOnOpenHidDevice(hid,
    { keyIndex: 6, row: 3, column: 7, mode: 1 }, undefined, { layer: 1 }), /Remap page is too short/);
  assert.deepEqual(settingsFrames(hid), []);
  assert.equal(hid.listeners, 0);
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
