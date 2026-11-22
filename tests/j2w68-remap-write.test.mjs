import assert from 'node:assert/strict';
import test from 'node:test';
import { readJ2w68MacroDescriptor } from '../tools/decode_j2w68.ts';
import { readJ2w68PageOnOpenHidDevice, remapJ2w68BindingOnOpenHidDevice, writeJ2w68DksOnOpenHidDevice, writeJ2w68BacklightBrightnessOnOpenHidDevice, writeJ2w68FpsSpeedOnOpenHidDevice, writeJ2w68LightingZoneOnOpenHidDevice, writeJ2w68LightOnOpenHidDevice, writeJ2w68ModeOnOpenHidDevice, writeJ2w68TypeOnOpenHidDevice } from '../tools/read_j2w68_webhid.ts';
import { encodeJ2w68FnRecord, encodeJ2w68LayerFrame, encodeJ2w68LightingZoneFrame, lightEffect, lightEffects, lightingZonePageSelector, lightingZones, matchesStoredLightPreset, readBacklightBrightness, readFpsSpeed, readLightingZoneStates, readLightWrite, encodeJ2w68MediaRecord, encodeJ2w68ModeFrame, layerPage, readCounterStrakeMode, readDksWrite, readProgrammingBindings } from '../tools/encode_j2w68_remap.ts';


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
  config = Uint8Array.from(Buffer.from('050002010100010a013700000100', 'hex'));
  configAdvertisedBytes = 2;
  applyLayerSelection = true;
  selectorSideEffect = null;
  selectorPageSideEffect = null;
  get selectedPage() { return [0x02, 0x04, 0x13][this.config[2]]; }
  set selectedPage(page) { this.config[2] = [0x02, 0x04, 0x13].indexOf(page); }
  columnDrift = 0;
  remapSideEffect = null;
  remapTailSideEffect = null;
  tailChange = null;
  modeTailByte = 0;
  modeTailSideEffect = false;
  modeApplied = false;
  emitModeStatus = () => this.emitInput(Buffer.from('00c8000000000000ff000000ff00ff0000000000', 'hex'));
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
      if (this.reading === 0x01 || this.pages.has(this.reading)) { this.emitted = 0; this.emit(); }
      return Promise.resolve();
    }
    if (logical[0] === 0x04) { this.emit(); return Promise.resolve(); }
    if (logical[0] === 0x08 && logical[1] === 0x02 && logical[2] === 0x05) {
      this.layerSend = logical;
      if (this.applyLayerSelection) this.config.set(logical.slice(2, 16));
      if (this.selectorSideEffect) this.config[this.selectorSideEffect[0]] = this.selectorSideEffect[1];
      this.selectorPageSideEffect?.(this.pages.get(this.selectedPage));
      return Promise.resolve();
    }
    if (logical[0] === 0x08 && logical[1] === 0x03) {
      const table = logical[2];
      if (table === 0x09 || table === 0x0a || table === 0x0b) {
        if (this.accept) {
          const target = this.pages.get(this.selectedPage);
          target[1328] = table === 0x0b ? 0x05 : table === 0x09 ? 0x04 : 0x00;
          if (table !== 0x0b) target[732] = target[1372] = target[1328];
          this.modeTailByte = target[1328];
          this.modeApplied = true;
        }
        this.emitModeStatus();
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
          if (this.remapTailSideEffect) this.tailChange = [this.selectedPage, ...this.remapTailSideEffect];
        }
      }
      this.pending = null;
    }
    return Promise.resolve();
  }
  emit() {
    const index = this.emitted + 1;
    const config = this.reading === 0x01;
    const count = config ? 2 : this.fragments;
    if (index > count) return;
    const stride = config ? 12 : this.fragmentBytes;
    const start = this.emitted * stride;
    const payload = new Uint8Array(20);
    payload.set([8, 0, this.reading]);
    payload[3] = count & 0xff;
    payload[4] = count >> 8;
    payload[5] = index & 0xff;
    payload[6] = index >> 8;
    payload[7] = config ? this.configAdvertisedBytes : this.fragmentBytes;
    payload.set((config ? this.config : this.pages.get(this.reading)).subarray(start, start + stride), 8);
    if (this.reading === 0x13 && this.fragments === 401 && index === 177) {
      payload[16] = this.modeTailByte; // Full offset 2120, outside the advertised eight bytes.
      if (this.modeApplied && this.modeTailSideEffect) payload[17] = 0x77;
    }
    if (this.tailChange) {
      const [page, offset, value] = this.tailChange;
      if (page === this.reading && Math.floor(offset / 12) + 1 === index) {
        payload[8 + offset % 12] = value;
      }
    }
    this.emitted = index;
    this.emitInput(payload);
  }
  emitInput(payload) {
    const masked = payload.map((byte, i) => byte ^ rxMask[i]);
    const event = Object.assign(new Event('inputreport'), {
      reportId: 4, data: new DataView(masked.buffer, masked.byteOffset, masked.byteLength),
    });
    this.dispatchEvent(event);
  }
}

const settingsFrames = hid => hid.sends.filter(([head, command]) => head === 0x08 && [0xe1, 0x03, 0xe2].includes(command));

test('reads all three Programming pages without a layer selection or write', async () => {
  const hid = new Hid(false, 401, 8);
  hid.selectedPage = 0x04;
  const stepCounts = new Map([[0x02, 0], [0x04, 3], [0x13, 0x0102]]);
  for (const [selector, bytes] of hid.pages) {
    const count = stepCounts.get(selector);
    bytes.set([count & 0xff, count >> 8], 4);
    bytes.set([4, 0], 225);
    bytes.set([1, 6], 269);
    if (selector === 0x13) bytes.set([2, 0, 7, 9], 220);
    const target = { keyIndex: 5, kind: 'target', row: 4, column: 0 };
    const expected = selector === 0x02 ? [target, { keyIndex: 6, kind: 'target', row: 1, column: 6 }]
      : selector === 0x04 ? [target] : [{ keyIndex: 5, kind: 'media', mediaType: 7, mediaIndex: 9 }];
    const page = await readJ2w68PageOnOpenHidDevice(hid, selector);
    assert.deepEqual(readProgrammingBindings(page), expected);
    assert.equal(readJ2w68MacroDescriptor(page.selector, page.candidateFullBytes)?.allStepCount, count);
  }
  assert.equal(hid.selectedPage, 0x04);
  assert.deepEqual(hid.sends.filter(frame => frame[0] !== 4).map(frame => frame.slice(0, 3)), [[8, 0, 2], [8, 0, 4], [8, 0, 0x13]]);
  assert.equal(hid.listeners, 0);
});

test('reads only mode-1 counts across the complete descriptor, without wrapping the sum', () => {
  const bytes = new Uint8Array(4812).subarray(2, 4810);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  view.setUint16(4, 0xffff, true);
  bytes[8] = 1;
  view.setUint16(28, 0xffff, true);
  bytes[72] = 2;
  view.setUint16(92, 0xffff, true); // Different assignment mode.
  bytes[4744] = 1; // Last record, beyond the 3,208-byte advertised projection.
  view.setUint16(4764, 2, true);
  assert.deepEqual(readJ2w68MacroDescriptor(0x13, bytes), {
    allStepCount: 0xffff,
    recordStepTotal: 0x10001,
    records: [{ recordIndex: 0, stepCount: 0xffff }, { recordIndex: 74, stepCount: 2 }],
  });
  assert.equal(readJ2w68MacroDescriptor(0x13, bytes.subarray(0, 3208)), null);
});

test('withholds macro descriptor diagnostics for an unmeasured fragment shape', async () => {
  const hid = new Hid(false, 401, 9);
  hid.pages.get(0x04).set([0x02, 0x01], 4);
  const page = await readJ2w68PageOnOpenHidDevice(hid, 0x04);
  assert.deepEqual(page.bytes.slice(4, 6), Uint8Array.of(0x02, 0x01));
  assert.equal(readJ2w68MacroDescriptor(page.selector, page.candidateFullBytes), null);
  assert.equal(readJ2w68MacroDescriptor(0x06, new Uint8Array(4808)), null);
});

test('does not mistake stale target bytes for an advanced Programming assignment', () => {
  const bytes = new Uint8Array(3208);
  bytes.set([4, 0], 225);
  const page = { selector: 0x13, bytes, candidateFullBytes: new Uint8Array(4808) };
  for (const [type, result] of [[0, { kind: 'target', row: 4, column: 0 }], [3, { kind: 'fn' }],
    [4, { kind: 'dks' }], [1, { kind: 'unknown' }], [255, { kind: 'unknown' }]]) {
    bytes[220] = type;
    assert.deepEqual(readProgrammingBindings(page), [{ keyIndex: 5, ...result }]);
  }
  bytes[220] = 0;
  for (const invalid of [[0, 0], [6, 0], [1, 16]]) {
    bytes.set(invalid, 225);
    assert.deepEqual(readProgrammingBindings(page), [{ keyIndex: 5, kind: 'unknown' }]);
  }
  for (const invalid of [{ selector: 0x06 }, { candidateFullBytes: null }, { bytes: bytes.subarray(1) }]) {
    assert.equal(readProgrammingBindings({ ...page, ...invalid }), null);
  }
});

test('selects layer 3 by default and confirms the remap pair after re-reading its page', async () => {
  const hid = new Hid(true, 401, 8);
  hid.selectedPage = 0x02;
  hid.page[225] = 1;
  hid.page[226] = 5;
  hid.remapTailSideEffect = [345, 1]; // Observed stock record-5 mod.mode change, omitted by the legacy projection.
  const result = await remapJ2w68BindingOnOpenHidDevice(hid,
    { keyIndex: 5, row: 3, column: 7, mode: 1 }, undefined);
  assert.equal(result.applied, true);
  assert.deepEqual(result.changed, [225, 226]);
  assert.deepEqual(result.page.slice(225, 227), Uint8Array.of(3, 7));
  assert.deepEqual(hid.layerSend.slice(0, 5), [0x08, 0x02, 0x05, 0x00, 0x02]);
  assert.deepEqual(settingsFrames(hid).map(frame => frame[1]), [0xe1, 0x03, 0xe2]);
  assert.equal(hid.pages.get(0x02)[225], 0);
  assert.deepEqual(hid.sends.filter(frame => frame[0] !== 4).map(frame => frame.slice(0, 3)), [
    [8, 0, 0x13], [8, 0, 1], [8, 2, 5], [8, 0, 1], [8, 0, 0x13], [8, 0xe1, 0], [8, 3, 1], [8, 0xe2, 0], [8, 0, 0x13],
  ]);
  assert.equal(hid.listeners, 0);
});

test('blocks a Programming selector on mismatched or incomplete DEV_INIT before any edit', async () => {
  for (const [name, alter] of [
    ['active M2', hid => { hid.config[11] = 1; }],
    ['active M3', hid => { hid.config[11] = 2; }],
    ['unrecognized Programming index', hid => { hid.config[2] = 3; }],
    ['unprojected settings byte', hid => { hid.config[6] ^= 1; }],
    ['unrecognized page shape', hid => { hid.configAdvertisedBytes = 3; }],
  ]) {
    const hid = new Hid(true, 401, 8);
    alter(hid);
    await assert.rejects(remapJ2w68BindingOnOpenHidDevice(hid, { keyIndex: 5, row: 3, column: 7, mode: 1 }),
      /require the complete measured active-M1 device configuration; no selector or edit was sent/, name);
    assert.deepEqual(hid.sends.filter(frame => frame[0] !== 4).map(frame => frame.slice(0, 3)), [[8, 0, 0x13], [8, 0, 1]], name);
    assert.equal(hid.listeners, 0, name);
  }
});

test('stops without a Programming edit or retry when selector state is unconfirmed', async () => {
  for (const [name, alter] of [
    ['ignored selector', hid => { hid.applyLayerSelection = false; }],
    ['magnetic drift', hid => { hid.selectorSideEffect = [11, 2]; }],
    ['unprojected settings drift', hid => { hid.selectorSideEffect = [6, 0]; }],
  ]) {
    const hid = new Hid(true, 401, 8);
    hid.selectedPage = 0x02;
    alter(hid);
    await assert.rejects(remapJ2w68BindingOnOpenHidDevice(hid, { keyIndex: 5, row: 3, column: 7, mode: 1 }),
      /Programming selection was not confirmed.*no edit or restoration was sent/, name);
    assert.deepEqual(hid.sends.filter(frame => frame[0] !== 4).map(frame => frame.slice(0, 3)),
      [[8, 0, 0x13], [8, 0, 1], [8, 2, 5], [8, 0, 1]], name);
    assert.equal(hid.listeners, 0, name);
  }
});

test('reports an unconfirmed write when page content did not change', async () => {
  const hid = new Hid(false, 401, 8);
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
  const hid = new Hid(true, 401, 8);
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
  const hid = new Hid(true, 401, 8);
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

test('rejects a matching layer-2 remap when unprojected descriptor bytes changed unexpectedly', async () => {
  for (const [offset, value] of [[80, 0x7f], [344, 0x7f], [345, 2]]) {
    const hid = new Hid(true, 401, 8);
    const layerTwo = hid.pages.get(0x04);
    layerTwo.set([1, 5], 225);
    hid.remapTailSideEffect = [offset, value];
    await assert.rejects(remapJ2w68BindingOnOpenHidDevice(hid,
      { keyIndex: 5, row: 3, column: 7, mode: 1 }, undefined, { layer: 2 }),
    /page 0x4 changed unexpectedly\. The keyboard may have changed; no second write was sent\./);
    assert.deepEqual(layerTwo.slice(225, 227), Uint8Array.of(3, 7), `projected pair at full offset ${offset}`);
    assert.deepEqual(settingsFrames(hid).map(frame => frame[1]), [0xe1, 0x03, 0xe2]);
  }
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
  assert.deepEqual(hid.layerSend.slice(0, 5), [0x08, 0x02, 0x05, 0x00, 0x02]);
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

test('selects layer 3 and confirms both SNAP markers in the full page', async () => {
  const hid = new Hid(true, 401, 8);
  hid.selectedPage = 0x02;
  const result = await writeJ2w68ModeOnOpenHidDevice(hid, 'snap', undefined);
  assert.equal(result.applied, true);
  assert.equal(result.state, 'snap');
  assert.deepEqual(result.changed, [1992, 2120]);
  assert.deepEqual(hid.layerSend.slice(0, 5), [0x08, 0x02, 0x05, 0x00, 0x02]);
  assert.equal(hid.pages.get(0x02)[1328], 0);
  const records = hid.sends.filter(frame => frame[0] === 0x08 && frame[1] === 0x03);
  assert.equal(records.length, 1, 'a SNAP write is a single record frame');
  assert.equal(records[0][2], 0x0b);
});

test('clears all four WASD DKS markers, including the unprojected record', async () => {
  const hid = new Hid(true, 401, 8);
  hid.page[732] = hid.page[1328] = hid.page[1372] = hid.modeTailByte = 0x04;
  const result = await writeJ2w68ModeOnOpenHidDevice(hid, 'off', undefined);
  assert.equal(result.applied, true);
  assert.equal(result.state, 'off');
  assert.deepEqual(result.changed, [1096, 1992, 2056, 2120]);
  assert.equal(hid.sends.filter(frame => frame[0] === 0x08 && frame[1] === 0x03)[0][2], 0x0a);
});

test('reports an unconfirmed mode write and the marker it actually read', async () => {
  const hid = new Hid(false, 401, 8);
  const result = await writeJ2w68ModeOnOpenHidDevice(hid, 'snap', undefined);
  assert.equal(result.applied, false);
  assert.equal(result.state, 'off');
});

test('confirms WASD DKS from the four full-page bytes it sets', async () => {
  const hid = new Hid(true, 401, 8);
  const result = await writeJ2w68ModeOnOpenHidDevice(hid, 'wasdDks', undefined);
  assert.equal(result.applied, true);
  assert.deepEqual(result.changed, [1096, 1992, 2056, 2120]);
  assert.equal(result.state, 'wasdDks');
});

test('waits for the delayed WASD status before beginning the complete page readback', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const hid = new Hid(true, 401, 8);
  const { promise: sent, resolve } = Promise.withResolvers();
  const emitStatus = hid.emitModeStatus;
  hid.emitModeStatus = () => resolve(hid.sends.length);
  const result = writeJ2w68ModeOnOpenHidDevice(hid, 'wasdDks');
  const sendCount = await sent;
  t.mock.timers.tick(2013);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(hid.sends.length, sendCount, 'verification must not race the mode status');
  emitStatus();
  assert.equal((await result).state, 'wasdDks');
  assert.deepEqual(settingsFrames(hid).map(frame => frame[2]), [0x09]);
});

test('stops after a different mode status without another write or page request', async () => {
  const hid = new Hid(true, 401, 8);
  hid.emitModeStatus = () => hid.emitInput(Buffer.from('00c8000000000001ff000000ff00ff0000000000', 'hex'));
  await assert.rejects(writeJ2w68ModeOnOpenHidDevice(hid, 'wasdDks'), /status was not confirmed/);
  assert.equal(hid.sends.at(-1)[2], 0x09);
  assert.deepEqual(settingsFrames(hid).map(frame => frame[2]), [0x09]);
});

test('accepts the second observed status for WASD and Off, still requiring full readback', async () => {
  for (const mode of ['off', 'wasdDks', 'snap']) {
    const hid = new Hid(true, 401, 8);
    if (mode === 'off') hid.page[732] = hid.page[1328] = hid.page[1372] = hid.modeTailByte = 4;
    hid.emitModeStatus = () => hid.emitInput(Buffer.from('00c800c900000000ff000000ff00ff0000000000', 'hex'));
    const result = writeJ2w68ModeOnOpenHidDevice(hid, mode);
    if (mode !== 'snap') assert.equal((await result).applied, true);
    else await assert.rejects(result, /status was not confirmed/);
  }
});

test('refuses a mode change when the fourth marker disagrees with the projected marker', async () => {
  const hid = new Hid(true, 401, 8);
  hid.page[1328] = 0x05;
  await assert.rejects(writeJ2w68ModeOnOpenHidDevice(hid, 'snap'), /recognized four-byte mode preimage/);
  assert.deepEqual(hid.sends.filter(([head, command]) => head === 8 && command !== 0), []);
});

test('rejects a projected-only page before sending even a layer selector', async () => {
  const hid = new Hid(true, 120);
  await assert.rejects(writeJ2w68ModeOnOpenHidDevice(hid, 'off'), /complete page 0x13/);
  assert.deepEqual(hid.sends.filter(([head, command]) => head === 8 && command !== 0), []);
});

test('does not send a mode frame if layer selection changes the full page', async () => {
  const hid = new Hid(true, 401, 8);
  hid.selectedPage = 0x02;
  hid.selectorPageSideEffect = () => { hid.modeTailByte = 0x05; };
  await assert.rejects(writeJ2w68ModeOnOpenHidDevice(hid, 'snap'), /changed during layer selection/);
  assert.deepEqual(settingsFrames(hid), []);
});

test('rejects a matching SNAP marker pair with unrelated unprojected drift', async () => {
  const hid = new Hid(true, 401, 8);
  hid.modeTailSideEffect = true;
  const result = await writeJ2w68ModeOnOpenHidDevice(hid, 'snap');
  assert.equal(result.applied, false);
  assert.deepEqual(result.changed, [1992, 2120, 2121]);
  assert.deepEqual(settingsFrames(hid).map(frame => frame[2]), [0x0b]);
});

test('identifies counter-strafe only from consistent markers in a complete layer-3 image', () => {
  const body = new Uint8Array(4808);
  assert.equal(readCounterStrakeMode(0x13, body), 'off');
  body[1992] = body[2120] = 5;
  assert.equal(readCounterStrakeMode(0x13, body), 'snap');
  body[1096] = body[2056] = 4;
  assert.equal(readCounterStrakeMode(0x13, body), 'snap', 'A/D SNAP may leave W/S markers');
  body[1992] = body[2120] = 4;
  assert.equal(readCounterStrakeMode(0x13, body), 'wasdDks');
  body[2120] = 0;
  assert.equal(readCounterStrakeMode(0x13, body), 'unknown', 'the projected A marker alone cannot confirm D');
  assert.equal(readCounterStrakeMode(0x02, body), null, 'a layer-1 marker does not identify the mode');
  assert.equal(readCounterStrakeMode(0x13, new Uint8Array(3208)), null, 'the advertised projection is not a full page');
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
  assert.deepEqual(hid.layerSend.slice(0, 5), [0x08, 0x02, 0x05, 0x00, 0x02]);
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
    assert.equal(Buffer.from(logical).toString('hex'), `080205000${layer - 1}010100010a01370000010000000000`);
  }
});

test('selects the layer first and verifies the write on that layer page', async () => {
  const hid = new Hid(true, 401, 8);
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
  const hid = new Hid(true, 401, 8);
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

test('protects stored assignments and stale macro steps from ordinary remaps', async () => {
  for (const [selector, layer, mode, steps] of [[2, 1, 1, 4], [4, 2, 0, 4], [19, 3, 3, 0]]) {
    const hid = new Hid(true, 401, 8);
    const bytes = hid.pages.get(selector);
    bytes[220] = mode;
    bytes[232] = steps;
    bytes.set([1, 5], 225);
    const page = await readJ2w68PageOnOpenHidDevice(hid, selector);
    assert.equal(readProgrammingBindings(page)[0].kind, mode === 3 ? 'fn' : 'unknown');
    await assert.rejects(remapJ2w68BindingOnOpenHidDevice(hid,
      { keyIndex: 5, row: 3, column: 7, mode: 1 }, undefined, { layer }), /ordinary binding without stored steps/);
    assert.ok(hid.sends.every(frame => frame[0] === 4 || frame[0] === 8 && frame[1] === 0));
    assert.equal(hid.listeners, 0);
  }
});

test('stops before the assignment if layer selection changed the Programming page', async () => {
  const hid = new Hid(true, 401, 8);
  hid.selectorPageSideEffect = page => { page[91] ^= 1; };
  await assert.rejects(remapJ2w68BindingOnOpenHidDevice(hid,
    { keyIndex: 5, row: 3, column: 7, mode: 1 }, undefined, { layer: 2 }), /page changed during layer selection/);
  assert.deepEqual(settingsFrames(hid), []);
  assert.equal(hid.listeners, 0);
});

test('does not send a remap record when the baseline page lacks the target pair', async () => {
  const hid = new Hid(true, 20);
  await assert.rejects(remapJ2w68BindingOnOpenHidDevice(hid,
    { keyIndex: 6, row: 3, column: 7, mode: 1 }, undefined, { layer: 1 }), /requires a complete Programming page/);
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

test('confirms a preset only when the complete page changes at the requested index', () => {
  const before = new Uint8Array(218);
  before.set([0x01, 0x0d, 0xff, 0xff, 0x58, 0x1b]);
  const after = before.slice();
  after[0] = 8;
  const applied = readLightWrite(before, after, 8);
  assert.equal(applied.applied, true);
  assert.equal(applied.before, 1);
  assert.equal(applied.after, 8);
  assert.deepEqual(applied.changed, [0]);
  const wrong = readLightWrite(before, after, 2);
  assert.equal(wrong.applied, false);
  const unchanged = readLightWrite(before, before, 8);
  assert.equal(unchanged.applied, false);
  assert.equal(readLightWrite(before.subarray(0, 38), after.subarray(0, 38), 8).applied, false);
});

// Only the four switch offsets differ across the sixteen stock page 0x11
// payloads. Bytes 6–11 are omitted from the generic page projection, so a full
// readback must retain twelve bytes from the first advertised six-byte fragment.
const lightingAllOn = Uint8Array.from(Buffer.from('ffffffff000101010001400100010a070850', 'hex'));
const lightingZoneOrder = ['back', 'under', 'enter', 'single'];
const lightingStockPayload = mask => {
  const bytes = Uint8Array.from(lightingAllOn);
  [5, 9, 7, 6].forEach((offset, bit) => { bytes[offset] = (mask >> bit) & 1; });
  return bytes;
};
const lightingSingleOff = zone => lightingStockPayload(0b1111 ^ (1 << lightingZoneOrder.indexOf(zone)));
const lightingWire = payload => [0x08, lightingZonePageSelector, ...payload];

class LightingZoneHid extends EventTarget {
  opened = true;
  listeners = 0;
  sends = [];
  requests = [];
  writes = [];
  reads = 0;
  candidate;
  constructor(candidate, { shapes = [], acceptWrite = true, collateral = null } = {}) {
    super();
    this.candidate = Uint8Array.from(candidate);
    this.shapes = shapes;
    this.acceptWrite = acceptWrite;
    this.collateral = collateral;
  }
  addEventListener(type, callback) {
    assert.equal(type, 'inputreport');
    this.listeners++;
    super.addEventListener(type, callback);
  }
  removeEventListener(type, callback) {
    this.listeners--;
    super.removeEventListener(type, callback);
  }
  get unexpectedFrames() {
    return this.sends.filter(([head, command]) => head === 0x08 && command !== 0x00 && command !== lightingZonePageSelector);
  }
  emitNext() {
    const index = ++this.index;
    const advertised = index === 1 ? this.shape[0] : this.shape[1];
    const payload = Buffer.alloc(20);
    payload.set([0x08, 0, lightingZonePageSelector]);
    payload.writeUInt16LE(this.total, 3);
    payload.writeUInt16LE(index, 5);
    payload[7] = advertised;
    // The wire carries twelve bytes in the first fragment even though it
    // advertises six; only the final advertised bytes belong to that fragment.
    payload.set(this.candidate.subarray((index - 1) * 12, index * 12), 8);
    const masked = payload.map((byte, offset) => byte ^ rxMask[offset]);
    this.dispatchEvent(Object.assign(new Event('inputreport'), {
      reportId: 4, data: new DataView(masked.buffer, masked.byteOffset, masked.byteLength),
    }));
  }
  sendReport(_reportId, data) {
    const logical = Array.from(data, (byte, offset) => byte ^ txMask[offset]);
    this.sends.push(logical);
    if (logical[0] === 0x08 && logical[1] === 0x00) {
      assert.equal(logical[2], lightingZonePageSelector);
      this.requests.push(logical);
      const [first = 6, final = 6] = this.shapes[this.reads] ?? [];
      this.reads++;
      this.total = 2;
      this.index = 0;
      this.shape = [first, final];
      this.emitNext();
      return Promise.resolve();
    }
    if (logical[0] === 0x04) {
      if (this.index > 0 && this.index < this.total) this.emitNext();
      return Promise.resolve();
    }
    if (logical[0] === 0x08 && logical[1] === lightingZonePageSelector) {
      this.writes.push(logical);
      if (this.acceptWrite) this.candidate = Uint8Array.from(logical.slice(2, 20));
      if (this.collateral) this.candidate[this.collateral[0]] = this.collateral[1];
      return Promise.resolve();
    }
    throw new Error(`Unexpected lighting zone frame ${logical.slice(0, 3).join(',')}`);
  }
}

const expectedLightingRead = [0x08, 0x00, lightingZonePageSelector, ...Array(17).fill(0)];

test('maps every named lighting switch to its measured page 0x11 offset', () => {
  assert.equal(lightingZonePageSelector, 0x11);
  assert.deepEqual(Object.keys(lightingZones), ['back', 'under', 'enter', 'single']);
  assert.deepEqual(lightingZones, {
    back: { label: 'Back Light', offset: 5 },
    under: { label: 'Under Light', offset: 9 },
    enter: { label: 'Enter Light', offset: 7 },
    single: { label: 'Single Light', offset: 6 },
  });
});

test('recognizes all sixteen stock lighting payloads and encodes each single-switch edge exactly', () => {
  for (let mask = 0; mask < 16; mask++) {
    const before = lightingStockPayload(mask);
    const states = Object.fromEntries(lightingZoneOrder.map((zone, bit) => [zone, Boolean(mask & (1 << bit))]));
    assert.deepEqual(readLightingZoneStates(before), states, `mask ${mask}`);
    for (const [bit, zone] of lightingZoneOrder.entries()) {
      const target = lightingStockPayload(mask ^ (1 << bit));
      const frame = encodeJ2w68LightingZoneFrame(before, zone, !states[zone]);
      const wire = Array.from(frame.data, (byte, index) => byte ^ txMask[index]);
      assert.deepEqual(wire, lightingWire(target), `mask ${mask}, ${zone}`);
      assert.deepEqual(before, lightingStockPayload(mask), `mask ${mask}, ${zone}: preimage unchanged`);
    }
  }
});

test('rejects malformed lighting payloads and unknown switch identities', () => {
  assert.equal(readLightingZoneStates(null), null);
  const padded = new Uint8Array(19);
  padded.set(lightingAllOn);
  for (const invalid of [lightingAllOn.subarray(0, 17), padded]) {
    assert.equal(readLightingZoneStates(invalid), null);
    assert.throws(() => encodeJ2w68LightingZoneFrame(invalid, 'back', false),
      /Page 0x11 is not a recognized lighting zone preimage/);
  }
  const mapped = Object.values(lightingZones).map(({ offset }) => offset);
  for (let index = 0; index < lightingAllOn.length; index++) {
    if (mapped.includes(index)) continue;
    const mutated = Uint8Array.from(lightingAllOn);
    mutated[index] ^= 0xff;
    assert.equal(readLightingZoneStates(mutated), null, `byte ${index} must stay exact`);
    assert.throws(() => encodeJ2w68LightingZoneFrame(mutated, 'back', false),
      /Page 0x11 is not a recognized lighting zone preimage/);
  }
  for (const zone of lightingZoneOrder) {
    const invalid = lightingStockPayload(0b1010);
    invalid[lightingZones[zone].offset] = 0x02;
    assert.equal(readLightingZoneStates(invalid), null, `${zone} must be literal 0 or 1`);
    assert.throws(() => encodeJ2w68LightingZoneFrame(invalid, zone, false),
      /Page 0x11 is not a recognized lighting zone preimage/);
  }
  for (const zone of ['nope', 'toString']) {
    assert.throws(() => encodeJ2w68LightingZoneFrame(lightingAllOn, zone, true), /Unknown lighting zone/);
  }
});

function assertLightingPage(result, expected, enabled, changed) {
  assert.equal(result.enabled, enabled);
  assert.equal(result.changed, changed);
  assert.equal(result.page.selector, 0x11);
  assert.equal(result.page.fragments, 2);
  assert.deepEqual(result.page.candidateFullBytes, expected);
  assert.deepEqual([...result.page.bytes], [...expected.slice(0, 6), ...expected.slice(12)]);
}

test('writes the exact bare frame for every switch and confirms the full page 0x11 readback', async () => {
  for (const zone of lightingZoneOrder) {
    const offBytes = lightingSingleOff(zone);
    const offHid = new LightingZoneHid(lightingAllOn);
    const offResult = await writeJ2w68LightingZoneOnOpenHidDevice(offHid, zone, false);
    assertLightingPage(offResult, offBytes, false, true);
    assert.equal(offHid.reads, 2, zone);
    assert.deepEqual(offHid.requests, [expectedLightingRead, expectedLightingRead], zone);
    assert.equal(offHid.sends.length, 7, `${zone}: two reads plus exactly one write, with no select or teardown frame`);
    assert.deepEqual(offHid.writes, [lightingWire(offBytes)], zone);
    assert.deepEqual([...offHid.candidate], [...offBytes], zone);
    assert.deepEqual(offHid.unexpectedFrames, [], zone);
    assert.equal(offHid.listeners, 0, zone);

    const onHid = new LightingZoneHid(offBytes);
    const onResult = await writeJ2w68LightingZoneOnOpenHidDevice(onHid, zone, true);
    assertLightingPage(onResult, lightingAllOn, true, true);
    assert.equal(onHid.reads, 2, zone);
    assert.equal(onHid.sends.length, 7, `${zone}: two reads plus exactly one write, with no select or teardown frame`);
    assert.deepEqual(onHid.writes, [lightingWire(lightingAllOn)], zone);
    assert.deepEqual([...onHid.candidate], [...lightingAllOn], zone);
    assert.deepEqual(onHid.unexpectedFrames, [], zone);
    assert.equal(onHid.listeners, 0, zone);
  }
});

test('does not write when the requested switch state already holds, returning the fresh preimage', async () => {
  for (const zone of lightingZoneOrder) {
    for (const [candidate, enabled] of [[lightingAllOn, true], [lightingSingleOff(zone), false]]) {
      const hid = new LightingZoneHid(candidate);
      const result = await writeJ2w68LightingZoneOnOpenHidDevice(hid, zone, enabled, undefined,
        { expectedPreimage: candidate });
      assertLightingPage(result, candidate, enabled, false);
      assert.equal(hid.reads, 1, `${zone} ${enabled}`);
      assert.deepEqual(hid.requests, [expectedLightingRead], `${zone} ${enabled}`);
      assert.equal(hid.sends.length, 3, `${zone} ${enabled}: one read only`);
      assert.deepEqual(hid.writes, [], `${zone} ${enabled}`);
      assert.deepEqual([...hid.candidate], [...candidate], `${zone} ${enabled}`);
      assert.equal(hid.listeners, 0, `${zone} ${enabled}`);
    }
  }
});

test('requires a byte-exact expected preimage before a no-op or any setting report', async () => {
  const cases = [
    ['a write would otherwise follow', lightingStockPayload(0b1010), lightingStockPayload(0b1110), 'under', false],
    ['a no-op would otherwise follow', lightingAllOn, lightingSingleOff('enter'), 'enter', true],
  ];
  for (const [label, candidate, expectedPreimage, zone, enabled] of cases) {
    const hid = new LightingZoneHid(candidate);
    await assert.rejects(
      writeJ2w68LightingZoneOnOpenHidDevice(hid, zone, enabled, undefined, { expectedPreimage }),
      /Page 0x11 no longer matches the expected preimage; no write was sent/, label);
    assert.equal(hid.reads, 1, label);
    assert.equal(hid.sends.length, 3, label);
    assert.deepEqual(hid.writes, [], label);
    assert.deepEqual(hid.unexpectedFrames, [], label);
    assert.equal(hid.listeners, 0, label);
  }
  const shortExpected = Uint8Array.from(lightingAllOn.subarray(0, 17));
  const shortHid = new LightingZoneHid(lightingAllOn);
  await assert.rejects(
    writeJ2w68LightingZoneOnOpenHidDevice(shortHid, 'back', true, undefined, { expectedPreimage: shortExpected }),
    /Page 0x11 no longer matches the expected preimage/);
  assert.deepEqual(shortHid.writes, []);
});

test('rejects an unrecognized lighting zone preimage before sending a report', async () => {
  const drifted = Uint8Array.from(lightingAllOn);
  drifted[10] ^= 0xff; // omitted from the generic page projection
  const invalidState = Uint8Array.from(lightingAllOn);
  invalidState[7] = 0x02;
  for (const candidate of [drifted, invalidState]) {
    const hid = new LightingZoneHid(candidate);
    await assert.rejects(writeJ2w68LightingZoneOnOpenHidDevice(hid, 'back', false),
      /Page 0x11 does not hold a recognized lighting zone state; no write was sent/);
    assert.equal(hid.reads, 1);
    assert.equal(hid.sends.length, 3, 'one read and no write');
    assert.deepEqual(hid.writes, []);
    assert.deepEqual(hid.unexpectedFrames, []);
    assert.equal(hid.listeners, 0);
  }
});

test('writes one switch from a bound mixed preimage and returns the full readback', async () => {
  const before = lightingStockPayload(0b1010);
  const expected = lightingStockPayload(0b1000);
  const hid = new LightingZoneHid(before);
  const result = await writeJ2w68LightingZoneOnOpenHidDevice(hid, 'under', false, undefined,
    { expectedPreimage: before });
  assertLightingPage(result, expected, false, true);
  assert.deepEqual(hid.requests, [expectedLightingRead, expectedLightingRead]);
  assert.equal(hid.sends.length, 7, 'two reads plus exactly one write, with no select or teardown frame');
  assert.deepEqual(hid.writes, [lightingWire(expected)]);
  assert.deepEqual(hid.unexpectedFrames, []);
  assert.equal(hid.listeners, 0);
});

test('rejects an inherited switch identity without reading or writing the device', async () => {
  const hid = new LightingZoneHid(lightingAllOn);
  await assert.rejects(writeJ2w68LightingZoneOnOpenHidDevice(hid, 'toString', false), /Unknown lighting zone/);
  assert.deepEqual(hid.sends, []);
  assert.equal(hid.listeners, 0);
});

test('rejects an incomplete or reshaped page 0x11 read before writing', async () => {
  for (const shapes of [[[8, 6]], [[6, 8]]]) {
    const hid = new LightingZoneHid(lightingAllOn, { shapes });
    await assert.rejects(writeJ2w68LightingZoneOnOpenHidDevice(hid, 'back', false),
      /Page 0x11 does not hold a recognized lighting zone state; no write was sent/);
    assert.equal(hid.reads, 1);
    assert.equal(hid.sends.length, 3, 'one read and no write');
    assert.deepEqual(hid.writes, []);
    assert.equal(hid.listeners, 0);
  }
});

test('rejects an unconfirmed after-state without a second write, including collateral bytes', async () => {
  const cases = [
    ['write ignored', { acceptWrite: false }],
    ['different stock combination with collateral switch change', { collateral: [7, 0x01] }],
    ['state unchanged with collateral omitted byte', { acceptWrite: false, collateral: [10, 0x77] }],
    ['state changed with collateral omitted byte', { acceptWrite: true, collateral: [10, 0x77] }],
    ['state changed with collateral visible byte', { acceptWrite: true, collateral: [16, 0x77] }],
  ];
  for (const [label, options] of cases) {
    const hid = new LightingZoneHid(lightingStockPayload(0b1010), options);
    await assert.rejects(writeJ2w68LightingZoneOnOpenHidDevice(hid, 'back', true),
      /Lighting zone write was not confirmed; the state may have changed, reread page 0x11 before trying again/, label);
    assert.equal(hid.reads, 2, label);
    assert.equal(hid.sends.length, 7, label);
    assert.equal(hid.writes.length, 1, label);
    assert.deepEqual(hid.unexpectedFrames, [], label);
    assert.equal(hid.listeners, 0, label);
  }
});

test('rejects an unshaped after-read without a retry', async () => {
  const hid = new LightingZoneHid(lightingAllOn, { shapes: [[6, 6], [6, 8]] });
  await assert.rejects(writeJ2w68LightingZoneOnOpenHidDevice(hid, 'back', false),
    /Lighting zone write was not confirmed; the state may have changed, reread page 0x11 before trying again/);
  assert.equal(hid.reads, 2);
  assert.equal(hid.sends.length, 7, 'the failed after-read never triggers a second write');
  assert.equal(hid.writes.length, 1);
  assert.equal(hid.listeners, 0);
});

const brightness216Wire = Buffer.from('0811ffffffd8000101010001400100010a070850', 'hex');
const brightness255Wire = Buffer.from('0811ffffffff000101010001400100010a070850', 'hex');
const brightness216Page = Uint8Array.from(brightness216Wire.subarray(2));
const brightness255Page = Uint8Array.from(brightness255Wire.subarray(2));

test('recognizes only the two exact all-on Back Light brightness states', () => {
  assert.equal(readBacklightBrightness(brightness216Page), 216);
  assert.equal(readBacklightBrightness(brightness255Page), 255);
  assert.equal(readLightingZoneStates(brightness216Page), null, 'dimmed brightness does not authorize zone writes');
  for (const malformed of [null, brightness216Page.subarray(0, 17), Uint8Array.of(...brightness255Page, 0)]) {
    assert.equal(readBacklightBrightness(malformed), null);
  }
  for (const brightness of [216, 255]) {
    for (let mask = 0; mask < 0b1111; mask++) {
      const mixed = lightingStockPayload(mask);
      mixed[3] = brightness;
      assert.equal(readBacklightBrightness(mixed), null, `brightness ${brightness}, mask ${mask}`);
    }
    for (let byte = 0; byte < brightness255Page.length; byte++) {
      const drifted = Uint8Array.from(brightness255Page);
      drifted[3] = brightness;
      drifted[byte] ^= 0x01;
      assert.equal(readBacklightBrightness(drifted), null, `brightness ${brightness}, byte ${byte}`);
    }
  }
});

function assertBrightnessPage({ brightness, changed, page }, target, expectedChanged) {
  assert.equal(brightness, target[3]);
  assert.equal(changed, expectedChanged);
  assert.equal(page.selector, 0x11);
  assert.equal(page.fragments, 2);
  assert.deepEqual(page.candidateFullBytes, target);
  assert.deepEqual(page.bytes, Uint8Array.of(...target.slice(0, 6), ...target.slice(12)));
}

test('writes the two exact bare brightness frames and preserves the complete preset', async () => {
  const hid = new LightingPagesHid();
  const dimmed = await writeJ2w68BacklightBrightnessOnOpenHidDevice(hid, 216, undefined,
    { expectedPreimage: brightness255Page });
  assertBrightnessPage(dimmed, brightness216Page, true);
  assert.deepEqual(hid.pages.get(0x11), brightness216Page);
  const restored = await writeJ2w68BacklightBrightnessOnOpenHidDevice(hid, 255, undefined,
    { expectedPreimage: dimmed.page.candidateFullBytes });
  assertBrightnessPage(restored, brightness255Page, true);
  assert.deepEqual(dimmed.page.candidateFullBytes, brightness216Page);
  assert.deepEqual(hid.pages.get(0x11), brightness255Page);
  assert.deepEqual(hid.pages.get(0x06), stockFpsPage);
  assert.deepEqual(hid.sends, [
    ...fpsZoneRead, ...fpsRead, [...brightness216Wire], ...fpsZoneRead, ...fpsRead,
    ...fpsZoneRead, ...fpsRead, [...brightness255Wire], ...fpsZoneRead, ...fpsRead,
  ]);
  assert.equal(hid.listeners, 0);
});

test('does not write an already-held brightness and checks the expected preimage even then', async () => {
  for (const [candidate, other] of [[brightness216Page, brightness255Page], [brightness255Page, brightness216Page]]) {
    const hid = new LightingZoneHid(candidate);
    const result = await writeJ2w68BacklightBrightnessOnOpenHidDevice(hid, candidate[3], undefined,
      { expectedPreimage: candidate });
    assertBrightnessPage(result, candidate, false);
    assert.deepEqual(hid.requests, [expectedLightingRead]);
    assert.equal(hid.sends.length, 3);
    assert.deepEqual(hid.writes, []);
    for (const target of [candidate[3], other[3]]) {
      const stale = new LightingZoneHid(candidate);
      await assert.rejects(writeJ2w68BacklightBrightnessOnOpenHidDevice(stale, target, undefined,
        { expectedPreimage: other }), /Page 0x11 no longer matches the expected preimage; no write was sent/);
      assert.deepEqual(stale.requests, [expectedLightingRead]);
      assert.equal(stale.sends.length, 3);
      assert.deepEqual(stale.writes, []);
      assert.equal(stale.listeners, 0);
    }
    assert.equal(hid.listeners, 0);
  }
});

test('rejects mixed or unrecognized brightness preimages and unsupported requests', async () => {
  const unknown = Uint8Array.from(brightness255Page);
  unknown[3] = 217;
  const dimmedMixed = Uint8Array.from(brightness216Page);
  dimmedMixed[6] = 0;
  for (const candidate of [lightingSingleOff('single'), dimmedMixed, unknown]) {
    const hid = new LightingZoneHid(candidate);
    await assert.rejects(writeJ2w68BacklightBrightnessOnOpenHidDevice(hid, 255),
      /Page 0x11 does not hold a recognized Back Light brightness state; no write was sent/);
    assert.deepEqual(hid.requests, [expectedLightingRead]);
    assert.equal(hid.sends.length, 3);
    assert.deepEqual(hid.writes, []);
    assert.equal(hid.listeners, 0);
  }
  const unsupported = new LightingZoneHid(brightness255Page);
  await assert.rejects(writeJ2w68BacklightBrightnessOnOpenHidDevice(unsupported, 217),
    /Unknown Back Light brightness; no write was sent/);
  assert.deepEqual(unsupported.sends, []);
  assert.equal(unsupported.listeners, 0);
});

test('blocks a brightness edit without a complete preset preimage', async () => {
  const hid = new LightingPagesHid({ malformedRead: 2 });
  await assert.rejects(writeJ2w68BacklightBrightnessOnOpenHidDevice(hid, 216),
    /requires the complete 218-byte page 0x06; no write was sent/);
  assert.deepEqual(hid.sends, [...fpsZoneRead, ...fpsRead]);
  assert.equal(hid.listeners, 0);
});

test('does not retry brightness after an inexact or incomplete zone or preset readback', async () => {
  for (const [options, readPresetAfter] of [
    [{ afterWrite: pages => pages.get(0x11).set(brightness255Page) }, false],
    ...[6, 10, 16].map(offset => [{ afterWrite: pages => { pages.get(0x11)[offset] ^= 1; } }, false]),
    [{ malformedRead: 3 }, false],
    [{ malformedRead: 4 }, true],
    // Offset 74 is outside the 38-byte advertised preset projection.
    [{ afterWrite: pages => { pages.get(0x06)[74] ^= 1; } }, true],
  ]) {
    const hid = new LightingPagesHid(options);
    await assert.rejects(writeJ2w68BacklightBrightnessOnOpenHidDevice(hid, 216),
      /Back Light brightness write was not confirmed.*pages 0x06 and 0x11.*nothing was restored/);
    assert.deepEqual(hid.sends, [
      ...fpsZoneRead, ...fpsRead, [...brightness216Wire], ...fpsZoneRead,
      ...(readPresetAfter ? fpsRead : []),
    ]);
    assert.equal(hid.listeners, 0);
  }
});

const stockFpsPage = Uint8Array.from(Buffer.from([
  '160d0205f4010100000001ffffff00000000000001ff00ff581b00000000000000001027',
  '0000000000ff00ffb80b0000000000ffffffb80b0000000000ffffffa00f000000000205',
  '4600f4010000000000ffffffac0d0000000000ff00ff88130000000000ff00ff88130000',
  '000000ff00ff88130000000000ff00ff70170000000000ff00ff10270000000000ff00ff',
  'e8030000000000ff00ffa00f0000000000ff00ff10270000000000ff00ff102700000000',
  '01ff00ff10270000000001ffffff10270000000001ffffff10270000000000ff00ff1027',
  '0000',
].join(''), 'hex'));
const draggedFpsPage = stockFpsPage.slice();
draggedFpsPage.set([0xba, 0x28], 204);
const stockFpsFrame = [...Buffer.from('080516001027000001ffffff0000000000000000', 'hex')];
const draggedFpsFrame = [...Buffer.from('08051600ba28000001ffffff0000000000000000', 'hex')];

class LightingPagesHid extends EventTarget {
  opened = true;
  sends = [];
  listeners = 0;
  reads = 0;
  constructor({ fps = stockFpsPage, zones = brightness255Page, malformedRead, afterWrite } = {}) {
    super();
    this.pages = new Map([[0x06, fps.slice()], [0x11, zones.slice()]]);
    this.malformedRead = malformedRead;
    this.afterWrite = afterWrite;
  }
  addEventListener(type, callback) { this.listeners++; super.addEventListener(type, callback); }
  removeEventListener(type, callback) { this.listeners--; super.removeEventListener(type, callback); }
  emitNext() {
    const index = ++this.index;
    const payload = Buffer.alloc(20);
    const offset = (index - 1) * 12;
    payload.set([0x08, 0, this.selector, this.total, 0, index, 0,
      this.reads === this.malformedRead && index === this.total ? 1 : this.advertised]);
    payload.set(this.pages.get(this.selector).subarray(offset, offset + 12), 8);
    const masked = payload.map((byte, i) => byte ^ rxMask[i]);
    this.dispatchEvent(Object.assign(new Event('inputreport'), {
      reportId: 4, data: new DataView(masked.buffer, masked.byteOffset, masked.byteLength),
    }));
  }
  async sendReport(reportId, data) {
    assert.equal(reportId, 4);
    const logical = Array.from(data, (byte, i) => byte ^ txMask[i]);
    this.sends.push(logical[0] === 4 ? [4] : logical);
    if (logical[0] === 4) {
      assert.ok(this.index > 0 && this.index <= this.total);
      if (this.index < this.total) this.emitNext();
      else this.index = 0;
    } else if (logical[0] === 8 && logical[1] === 0) {
      this.selector = logical[2];
      assert.ok(this.pages.has(this.selector));
      [this.total, this.advertised] = this.selector === 0x06 ? [19, 2] : [2, 6];
      this.reads++;
      this.index = 0;
      this.emitNext();
    } else {
      if (logical[0] === 8 && logical[1] === 0x11) {
        this.pages.get(0x11).set(logical.slice(2));
      } else {
        assert.deepEqual(logical.slice(0, 4), [8, 5, 0x16, 0]);
        this.pages.get(0x06).set(logical.slice(4, 6), 204);
      }
      this.afterWrite?.(this.pages);
    }
  }
}

const fpsRead = [[8, 0, 0x06, ...Array(17).fill(0)], ...Array(19).fill([4])];
const fpsZoneRead = [expectedLightingRead, [4], [4]];

test('confirms a preset switch only without collateral on either complete lighting page', async () => {
  const initial = stockFpsPage.slice();
  initial[0] = 8;
  for (const collateral of [null, 0x06, 0x11]) {
    const hid = new LightingPagesHid({ fps: initial, afterWrite(pages) {
      pages.get(0x06)[0] = 22;
      // Neither of these offsets is in its page's advertised projection.
      if (collateral === 0x06) pages.get(0x06)[74] ^= 1;
      if (collateral === 0x11) pages.get(0x11)[7] ^= 1;
    } });
    assert.deepEqual(await writeJ2w68LightOnOpenHidDevice(hid, 22, undefined, {
      expectedPreimage: { preset: initial, zones: brightness255Page },
    }), {
      alreadyActive: false, index: 22, before: 8, after: 22, applied: collateral === null,
      changed: collateral === 0x06 ? [0, 74] : [0], zonesChanged: collateral === 0x11,
    });
    assert.deepEqual(hid.sends, [...fpsRead, ...fpsZoneRead, stockFpsFrame, ...fpsRead, ...fpsZoneRead]);
    assert.equal(hid.listeners, 0);
  }
});

test('a preimage-bound preset switch sends no write on hidden drift in either page', async () => {
  const preset = stockFpsPage.slice();
  preset[0] = 4;
  for (const [selector, offset] of [[0x06, 74], [0x11, 7]]) {
    const hid = new LightingPagesHid({ fps: preset, zones: brightness255Page });
    hid.pages.get(selector)[offset] ^= 1;
    await assert.rejects(writeJ2w68LightOnOpenHidDevice(hid, 22, undefined, {
      expectedPreimage: { preset, zones: brightness255Page },
    }), /expected preimage; no write was sent/);
    assert.deepEqual(hid.sends, [...fpsRead, ...fpsZoneRead]);
    assert.equal(hid.listeners, 0);
  }
});

test('matches all captured preset templates to the baseline configuration', () => {
  for (const effect of lightEffects) assert.ok(matchesStoredLightPreset(stockFpsPage, effect), effect.label);
  assert.equal(matchesStoredLightPreset(stockFpsPage.subarray(0, 217), lightEffect(23)), false);
});

test('refuses to enter or leave EQ even when the stored fields match the stock frame', async () => {
  for (const [active, target] of [[22, 1], [1, 22]]) {
    const before = stockFpsPage.slice();
    before[0] = active;
    assert.ok(matchesStoredLightPreset(before, lightEffect(target)));
    const hid = new LightingPagesHid({ fps: before });
    await assert.rejects(writeJ2w68LightOnOpenHidDevice(hid, target), /EQ gains cannot be verified or restored/);
    assert.deepEqual(hid.sends, [...fpsRead, ...fpsZoneRead]);
    assert.deepEqual(hid.pages.get(0x06), before);
    assert.equal(hid.listeners, 0);
  }
});

test('leaves an inactive preset untouched if its stored fields differ from the captured frame', async () => {
  for (const [target, offsets] of [[22, [198, 201, 204, 207]], [4, [28, 34, 37]]]) {
    for (const offset of offsets) {
      const before = stockFpsPage.slice();
      before[0] = target === 22 ? 4 : 22;
      before[offset] ^= 1;
      const hid = new LightingPagesHid({ fps: before });
      await assert.rejects(writeJ2w68LightOnOpenHidDevice(hid, target), /stored parameters.*differ.*No settings were written/);
      assert.deepEqual(hid.sends, [...fpsRead, ...fpsZoneRead]);
      assert.deepEqual(hid.pages.get(0x06), before);
      assert.equal(hid.listeners, 0);
    }
  }
});

test('leaves edited parameters alone when the requested preset is already active', async () => {
  const hid = new LightingPagesHid({ fps: draggedFpsPage });
  assert.deepEqual(await writeJ2w68LightOnOpenHidDevice(hid, 22), { alreadyActive: true });
  assert.deepEqual(hid.sends, [...fpsRead, ...fpsZoneRead]);
  assert.deepEqual(hid.pages.get(0x06), draggedFpsPage);
  assert.equal(hid.listeners, 0);
});

test('requires both complete lighting preimages and never retries after incomplete readback', async () => {
  const attempts = [
    [fpsRead, /requires the complete 218-byte page 0x06; no write was sent/],
    [[...fpsRead, ...fpsZoneRead], /requires the complete 18-byte page 0x11; no write was sent/],
    [[...fpsRead, ...fpsZoneRead, stockFpsFrame, ...fpsRead], /complete readback of pages 0x06 and 0x11.*nothing was restored/],
    [[...fpsRead, ...fpsZoneRead, stockFpsFrame, ...fpsRead, ...fpsZoneRead], /complete readback of pages 0x06 and 0x11.*nothing was restored/],
  ];
  for (const [index, [sends, message]] of attempts.entries()) {
    const before = stockFpsPage.slice();
    before[0] = 8;
    const hid = new LightingPagesHid({ fps: before, malformedRead: index + 1 });
    await assert.rejects(writeJ2w68LightOnOpenHidDevice(hid, 22), message);
    assert.deepEqual(hid.sends, sends);
    assert.equal(hid.listeners, 0);
  }
});

test('treats a rejected preset submission as uncertain without a retry or restore', async () => {
  const failure = new Error('HID transport lost');
  const before = stockFpsPage.slice();
  before[0] = 8;
  const hid = new LightingPagesHid({ fps: before, afterWrite() { throw failure; } });
  await assert.rejects(writeJ2w68LightOnOpenHidDevice(hid, 22), error => {
    assert.match(error.message, /may have changed; nothing was restored/);
    assert.equal(error.cause, failure);
    return true;
  });
  assert.deepEqual(hid.sends, [...fpsRead, ...fpsZoneRead, stockFpsFrame]);
  assert.equal(hid.listeners, 0);
});

function assertFpsPage({ speed, changed, page }, target, expectedChanged) {
  assert.equal(speed, target === stockFpsPage ? 10000 : 10426);
  assert.equal(changed, expectedChanged);
  assert.equal(page.selector, 0x06);
  assert.equal(page.fragments, 19);
  assert.deepEqual(page.candidateFullBytes, target);
  assert.deepEqual(page.bytes, Uint8Array.from(Array.from({ length: 19 }, (_, i) => [...target.slice(12 * i, 12 * i + 2)]).flat()));
}

test('recognizes only the two complete captured FPS speed states', () => {
  for (const [body, speed] of [[stockFpsPage, 10000], [draggedFpsPage, 10426]]) {
    assert.equal(readFpsSpeed(body), speed);
    for (let offset = 0; offset < body.length; offset++) {
      const drifted = body.slice();
      drifted[offset] ^= 1;
      assert.equal(readFpsSpeed(drifted), null, `speed ${speed}, drift at offset ${offset}`);
    }
  }
  for (const body of [null, stockFpsPage.subarray(0, 217), Uint8Array.of(...stockFpsPage, 0)]) {
    assert.equal(readFpsSpeed(body), null);
  }
});

test('writes only the two measured bare FPS frames between ordered full page reads', async () => {
  const hid = new LightingPagesHid();
  const trace = [];
  const dragged = await writeJ2w68FpsSpeedOnOpenHidDevice(hid, 10426, undefined, {
    expectedPreimage: stockFpsPage, trace: (direction, data) => trace.push([direction, data]),
  });
  assertFpsPage(dragged, draggedFpsPage, true);
  assert.deepEqual(trace.filter(([direction]) => direction === 'tx').map(([, data]) =>
    Array.from(data, (byte, i) => byte ^ txMask[i])), [fpsRead[0], fpsZoneRead[0], draggedFpsFrame, fpsRead[0], fpsZoneRead[0]]);
  assert.equal(trace.filter(([direction]) => direction === 'rx').length, 2 * (19 + 2));
  const restored = await writeJ2w68FpsSpeedOnOpenHidDevice(hid, 10000, undefined,
    { expectedPreimage: dragged.page.candidateFullBytes });
  assertFpsPage(restored, stockFpsPage, true);
  assert.deepEqual(dragged.page.candidateFullBytes, draggedFpsPage);
  assert.deepEqual(hid.sends, [
    ...fpsRead, ...fpsZoneRead, draggedFpsFrame, ...fpsRead, ...fpsZoneRead,
    ...fpsRead, ...fpsZoneRead, stockFpsFrame, ...fpsRead, ...fpsZoneRead,
  ]);
  assert.equal(hid.listeners, 0);
});

test('validates both pages before an FPS speed no-op', async () => {
  for (const [fps, speed] of [[stockFpsPage, 10000], [draggedFpsPage, 10426]]) {
    const hid = new LightingPagesHid({ fps });
    const result = await writeJ2w68FpsSpeedOnOpenHidDevice(hid, speed, undefined, { expectedPreimage: fps });
    assertFpsPage(result, fps, false);
    assert.deepEqual(hid.sends, [...fpsRead, ...fpsZoneRead]);
    assert.equal(hid.listeners, 0);
  }
});

test('rejects unsupported, stale, malformed and non-FPS preimages without editing', async () => {
  const nonFps = stockFpsPage.slice();
  nonFps[0] = 2;
  const alteredZones = brightness255Page.slice();
  alteredZones[10] ^= 1;
  for (const [speed, options, expectedPreimage, error, sends] of [
    [10001, {}, undefined, /Unknown FPS speed/, []],
    [10000, {}, draggedFpsPage, /expected preimage/, fpsRead],
    [10426, {}, stockFpsPage.subarray(0, 38), /expected preimage/, fpsRead],
    [10426, { fps: nonFps }, undefined, /recognized FPS speed/, fpsRead],
    [10426, { malformedRead: 1 }, undefined, /recognized FPS speed/, fpsRead],
    [10000, { zones: brightness216Page }, undefined, /all-on brightness-255/, [...fpsRead, ...fpsZoneRead]],
    [10426, { zones: lightingSingleOff('back') }, undefined, /all-on brightness-255/, [...fpsRead, ...fpsZoneRead]],
    [10426, { zones: alteredZones }, undefined, /all-on brightness-255/, [...fpsRead, ...fpsZoneRead]],
    [10426, { malformedRead: 2 }, undefined, /all-on brightness-255/, [...fpsRead, ...fpsZoneRead]],
  ]) {
    const hid = new LightingPagesHid(options);
    await assert.rejects(writeJ2w68FpsSpeedOnOpenHidDevice(hid, speed, undefined, { expectedPreimage }), error);
    assert.deepEqual(hid.sends, sends);
    assert.equal(hid.listeners, 0);
  }
});

test('does not retry or restore FPS speed on collateral, unchanged, or malformed readback', async () => {
  for (const [options, cause] of [
    [{ afterWrite: pages => { pages.get(0x06)[203] ^= 1; } }, /page 0x06/i],
    [{ afterWrite: pages => { pages.get(0x11)[10] ^= 1; } }, /page 0x11/i],
    [{ afterWrite: pages => pages.set(0x06, stockFpsPage.slice()) }, /page 0x06/i],
    [{ malformedRead: 3 }, /page 0x06/i],
    [{ malformedRead: 4 }, /page 0x11/i],
  ]) {
    const hid = new LightingPagesHid(options);
    await assert.rejects(writeJ2w68FpsSpeedOnOpenHidDevice(hid, 10426), error => {
      assert.match(error.message, /FPS speed write was not confirmed/);
      assert.match(error.cause.message, cause);
      return true;
    });
    assert.deepEqual(hid.sends, [...fpsRead, ...fpsZoneRead, draggedFpsFrame, ...fpsRead, ...fpsZoneRead]);
    assert.equal(hid.listeners, 0);
  }
});
