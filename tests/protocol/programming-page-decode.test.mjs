import assert from 'node:assert/strict';
import test from 'node:test';
import { readJ2w68MacroDescriptor } from '../../protocol/decode_j2w68.ts';
import { readJ2w68PageOnOpenHidDevice } from '../../protocol/read_j2w68_webhid.ts';
import { readCounterStrakeMode, readProgrammingBindings } from '../../protocol/j2w68_page_probe.ts';
import { J2W68_KEY_FIELD, J2W68_KEY_MODE, j2w68KeyRecordOffset } from '../../protocol/j2w68_protocol.ts';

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

test('the probe reader decodes a projection built from the key_t field schema', () => {
  // The probe reads fixed projection offsets; this ties them to the full-page
  // schema the transaction uses. The advertised projection keeps the first 8
  // of every 12 page bytes.
  const full = new Uint8Array(4808);
  const project = page => Uint8Array.from({ length: 3208 }, (_, i) => page[Math.floor(i / 8) * 12 + (i % 8)] ?? 0);
  const read = selector => readProgrammingBindings({ selector, bytes: project(full), candidateFullBytes: full });
  const five = j2w68KeyRecordOffset(0, 5);
  const six = j2w68KeyRecordOffset(0, 6);
  full.set([3, 6], five + J2W68_KEY_FIELD.modKeyRow);
  full.set([2, 9], six + J2W68_KEY_FIELD.modKeyRow);
  assert.deepEqual(read(0x02), [
    { keyIndex: 5, kind: 'target', row: 3, column: 6 }, { keyIndex: 6, kind: 'target', row: 2, column: 9 },
  ]);
  full[five + J2W68_KEY_FIELD.mode] = J2W68_KEY_MODE.MEDIA;
  full[five + J2W68_KEY_FIELD.mediaIndex] = 1;
  full[five + J2W68_KEY_FIELD.mediaData] = 0xcd;
  assert.deepEqual(read(0x13), [{ keyIndex: 5, kind: 'media', mediaType: 1, mediaIndex: 0xcd }]);
  full[five + J2W68_KEY_FIELD.mode] = J2W68_KEY_MODE.FN;
  assert.deepEqual(read(0x13), [{ keyIndex: 5, kind: 'fn' }]);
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
