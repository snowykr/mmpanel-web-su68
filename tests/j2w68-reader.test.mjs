import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import {
  applyOwnedSu68Edit, applyOwnedSu68MagneticBatch, applyOwnedSu68M2SpaceHead, isSu68SnapshotRestored,
  readOwnedSu68Layer1Macro, readOwnedSu68Page, readOwnedSu68Session, Su68BatchEditError, Su68RecoveryRequiredError, writeOwnedSu68FpsSpeed,
} from '../demo/src/liveReadSession.ts';
import { su68Matrix } from '../demo/src/su68Matrix.ts';
import { readJ2w68M1, readJ2w68Page, readJ2w68PageCrc } from '../tools/read_j2w68.ts';
import { readJ2w68ComboBaseline, readJ2w68DeviceConfig } from '../tools/decode_j2w68.ts';
import { encodeJ2w68FpsSpeedFrame, encodeJ2w68RemapSession, readAssignmentClear, readDksWrite, readLightWrite, readModeWrite, readRemapWrite, readTypeWrite, remapPageDiff } from '../tools/encode_j2w68_remap.ts';
import { readJ2w68M1OnOpenHidDevice, readJ2w68PageOnOpenHidDevice } from '../tools/read_j2w68_webhid.ts';
import { writeJ2w68KeyOnOpenHidDevice } from '../tools/write_j2w68_webhid.ts';

const rxMask = Buffer.from('6a6d64663f2ef0430a41ea8f2bfce0e7d5527ba5', 'hex');
const txMask = Buffer.from('8e96ce6af272994858612758e89a7f0195eeed2f', 'hex');
// Exact logical M1 key-edit receipt shapes captured on firmware 1.5.7.
const keyEditAckHex = '00c900000000000000000000ff00000000000000';
const capturedKeyEditAckHex = '00c900000000000000000000ff00000801001900';
const fixedPressReceiptHex = '00c900000000ff000000ff00ff00000000000000';
const ackRecord = {
  row: 0, column: 0, rtFlag: 1, rtHead: 0x1234, rtPress: 0x5678, rtRelease: 0x9abc,
  fixedPress: 0xdef0, fixedRelease: 0x1357, fixedDead: 0x2468,
};

function wire(bytes, mask) {
  const payload = Buffer.alloc(20);
  payload.set(bytes);
  return payload.map((byte, index) => byte ^ mask[index]);
}

function input(bytes, reportId = 4) {
  const backing = Buffer.alloc(24, 0xff);
  backing.set(wire(bytes, rxMask), 3);
  return { reportId, data: new DataView(backing.buffer, backing.byteOffset + 3, 20) };
}

function packedReply(selector, count, index, finalLength, bytes = []) {
  const payload = Buffer.alloc(20);
  payload.set([8, 0, selector]);
  payload.writeUInt16LE(count, 3);
  payload.writeUInt16LE(index, 5);
  payload[7] = finalLength;
  payload.set(bytes, 8);
  return input(payload);
}

function prefix(activeLayer = 0) {
  const packed = [[0x00, 1, 4], [0x0f, 1, 5], [0x01, 2, 2], [0x11, 2, 6], [0x18, 38, 6]];
  return [
    ...packed.map(([selector, count, length]) => [
      selector,
      Array.from({ length: count }, (_, index) => packedReply(selector, count, index + 1, length,
        selector === 0x01 && index === 0 ? Buffer.alloc(12).fill(activeLayer, 11) : [])),
    ]),
    [0xc7, [input([8, 0, 0xc7, 0, 0, 0, 0, 0, 0x78, 0x56, 0x34, 0xf2])]],
  ];
}

function originalM1Bank() {
  // Two synthetic records straddle fragments; nonzero wire padding is not another record.
  const raw = Buffer.alloc(1052);
  raw.set([1, 0x99, 0x34, 0x12, 0x78, 0x56, 0xbc, 0x9a, 0xf0, 0xde, 0x57, 0x13, 0x68, 0x24]);
  raw.set([0, 0x99, 0x21, 0x43, 0x65, 0x87, 0xa9, 0xcb, 0xed, 0x0f, 0xba, 0xdc, 0x76, 0x98, 0xee, 0xff], 1036);
  return raw;
}

function bankReplies(selector, raw = originalM1Bank()) {
  return Array.from({ length: 88 }, (_, index) =>
    packedReply(selector, 88, index + 1, 8, raw.subarray(index * 12, (index + 1) * 12)));
}

function m1Replies(raw = originalM1Bank()) {
  return bankReplies(0x19, raw);
}

function bankCrcReply(selector) {
  return input([8, 0, selector, 0, 0, 0, 0, 0, 0x78, 0x56, 0x34, 0xf2]);
}

const tail = turn => Uint8Array.from({ length: 19 }, (_, index) => (turn * 23 + index * 11) & 0xff);
const output = bytes => ['send', Buffer.from([4, ...wire(bytes, txMask)])];

function transcript(stages) {
  let turn = 0;
  return stages.flatMap(([selector, replies]) => [
    output([8, 0, selector]),
    ...replies.flatMap(reply => [['receive', reply], output([4, ...tail(turn++)])]),
  ]);
}

function mockSession(expected) {
  const replies = expected.filter(([operation]) => operation === 'receive').map(([, reply]) => reply);
  const events = [];
  let turns = 0;
  return {
    events,
    get turns() { return turns; },
    randomTail: () => tail(turns++),
    transport: {
      async send(reportId, data) {
        events.push(['send', Buffer.from([reportId, ...data])]);
      },
      async receive() {
        const reply = replies.shift();
        events.push(['receive', reply]);
        assert.ok(reply, 'Reader requested an extra reply');
        return reply;
      },
    },
  };
}

test('reads the M1 CRC and records with exactly the stock INIT/HAND send and receive order', async () => {
  const expected = transcript([...prefix(), [0x19, m1Replies()]]);
  const session = mockSession(expected);
  const { crc, records, rawBank } = await readJ2w68M1(session.transport, { randomTail: session.randomTail });

  assert.deepEqual(session.events, expected);
  assert.equal(session.turns, 133);
  assert.equal(crc, 0xf2345678);
  assert.equal(records.length, 75);
  assert.equal(rawBank.length, 1052);
  assert.equal(rawBank[1], 0x99);
  assert.deepEqual([...rawBank.subarray(1050)], [0xee, 0xff]);
  assert.deepEqual(records[0], {
    row: 0, column: 0, rtFlag: 1, rtHead: 0x1234, rtPress: 0x5678, rtRelease: 0x9abc,
    fixedPress: 0xdef0, fixedRelease: 0x1357, fixedDead: 0x2468,
  });
  assert.deepEqual(records[74], {
    row: 4, column: 14, rtFlag: 0, rtHead: 0x4321, rtPress: 0x8765, rtRelease: 0xcba9,
    fixedPress: 0x0fed, fixedRelease: 0xdcba, fixedDead: 0x9876,
  });
});

class FakeHid extends EventTarget {
  opened = true;
  listeners = 0;
  addEventListener(type, listener) {
    assert.equal(type, 'inputreport');
    this.listeners++;
    super.addEventListener(type, listener);
  }
  removeEventListener(type, listener) {
    this.listeners--;
    super.removeEventListener(type, listener);
  }
  input(report) {
    this.dispatchEvent(Object.assign(new Event('inputreport'), report));
  }
}

function attachTranscript(hid, expected) {
  hid.sendReport = async (id, payload) => {
    const [operation, expectedWire] = expected.shift();
    assert.equal(operation, 'send');
    assert.equal(id, 4);
    assert.equal(payload.byteLength, 20);
    if (expectedWire[1] === (4 ^ txMask[0])) assert.equal(payload[0], expectedWire[1]);
    else assert.deepEqual(Buffer.from([id, ...payload]), expectedWire);
    while (expected[0]?.[0] === 'receive') hid.input(expected.shift()[1]);
  };
  return expected;
}

function attachM1Transcript(hid) {
  return attachTranscript(hid, transcript([...prefix(), [0x19, m1Replies()]]));
}

// Reading M2 walks M1 first, then repeats the 5x15 layout under 0xc8/0x1a.
function attachM2Transcript(hid, m2Bank = originalM1Bank(), m1Bank = originalM1Bank()) {
  return attachTranscript(hid, transcript([
    ...prefix(),
    [0x19, bankReplies(0x19, m1Bank)],
    [0xc8, [bankCrcReply(0xc8)]],
    [0x1a, bankReplies(0x1a, m2Bank)],
  ]));
}

test('WebHID buffers replies arriving during send and removes its listener on success', async () => {
  const hid = new FakeHid();
  const expected = attachM1Transcript(hid);
  assert.equal((await readJ2w68M1OnOpenHidDevice(hid)).records.length, 75);
  assert.equal(expected.length, 0);
  assert.equal(hid.listeners, 0);
});

function fakeOwnedHid({ opened = false, open = async () => {}, close = async () => {} } = {}) {
  const calls = [];
  const report = { reportId: 4, items: [{ reportSize: 8, reportCount: 20 }] };
  const device = Object.assign(new FakeHid(), {
    opened,
    vendorId: 0x2233,
    productId: 0x0061,
    collections: [{ usagePage: 0x0c, usage: 0, inputReports: [report], outputReports: [report] }],
    async open() {
      calls.push('open');
      await open();
      this.opened = true;
    },
    async close() {
      calls.push('close');
      await close();
      this.opened = false;
    },
    async sendReport() {
      calls.push('send');
      assert.fail('Unexpected report before a session owns the device');
    },
  });
  const hid = Object.assign(new EventTarget(), {
    async getDevices() { return [device]; },
    async requestDevice() { assert.fail('The matching authorized device should be selected'); },
  });
  return { hid, device, calls };
}

test('reads only the measured macro shape through a single owned HID session', async () => {
  const image = Buffer.alloc(4808);
  image.set(Buffer.from('65774f3a0400000000000100ff000000000100000000000000000000', 'hex'));
  image[328] = 1;
  image[348] = 4;
  image.set([0, 1, 30, 0], 350);
  const stored = Buffer.from('0100110018020a000000000001010303030304040000000001000100', 'hex');
  const page = (selector, count, advertised, bytes) => [selector, Array.from({ length: count }, (_, i) =>
    packedReply(selector, count, i + 1, advertised, bytes?.subarray(i * 12, (i + 1) * 12)))];
  const descriptor = page(2, 401, 8, image);
  const spacer = page(6, 19, 2);
  const sequence = page(3, 3, 4, stored);
  const beforeSequence = transcript([descriptor, spacer]);
  const readSequence = transcript([sequence]);
  const [sequenceRequest, sequenceFirst, firstHand] = readSequence;
  const interleave = Buffer.from('00fe00000000000000000000000000000000ff00', 'hex');
  const status = ['receive', input(interleave)];
  const statusWire = wire(interleave, rxMask);
  const version = last => [['send', output([0x10])[1]], ['receive', input([0x10, 0, 0, 0, 0, 0, 0, 0, 1, 5, last])]];
  for (const { last = 7, stages = [], extra = [], failure, expectedStatusReports = 0 } of [
    { stages: [descriptor, spacer, sequence] },
    { extra: [...beforeSequence, sequenceRequest, status, ...readSequence.slice(1)], expectedStatusReports: 1 },
    { extra: [...beforeSequence, sequenceRequest, status, status], failure: /Unexpected reply to page 0x3/, expectedStatusReports: 2 },
    { extra: [...beforeSequence, sequenceRequest, ['receive', input(Buffer.from(interleave).fill(1, 17, 18))]], failure: /Unexpected reply to page 0x3/ },
    { extra: [...beforeSequence, sequenceRequest, sequenceFirst, firstHand, status], failure: /Unexpected reply to page 0x3/, expectedStatusReports: 1 },
    { stages: [descriptor], extra: [output([8, 0, 6]), status], failure: /Unexpected reply to page 0x6/, expectedStatusReports: 1 },
    { last: 8, failure: /only verified on firmware/ },
    { stages: [page(2, 401, 8, Buffer.alloc(4808))], failure: /exactly four stored steps/ },
    { stages: [descriptor], extra: [output([8, 0, 6]), ['receive', packedReply(6, 1, 1, 2)]], failure: /0x6.*fragment shape/ },
    { stages: [descriptor, spacer], extra: [output([8, 0, 3]), ['receive', packedReply(3, 65535, 1, 4)]], failure: /0x3.*fragment shape/ },
    { stages: [descriptor, spacer, page(3, 3, 4, image.subarray(0, 28))], failure: /echoed the descriptor/ },
    { stages: [descriptor, spacer, page(3, 3, 4, Buffer.from(stored).fill(255, 16, 17))], failure: /outside the verified keyboard-step layout/ },
  ]) {
    const { hid, device, calls } = fakeOwnedHid();
    const expected = attachTranscript(device, [...version(last), ...transcript(stages), ...extra]);
    const trace = [];
    const result = readOwnedSu68Layer1Macro(hid, new AbortController().signal, undefined, {
      trace: (direction, bytes) => { if (direction === 'rx') trace.push(Buffer.from(bytes)); },
    });
    if (failure) await assert.rejects(result, failure);
    else assert.deepEqual((await result).macro, { recordIndex: 5, flags: { roll: 0, combo: 1, rollDelay: 30 }, steps: [
      { interval: 1, type: 0, keyColumn: 1, keyRow: 3, mouseButton: 0, status: 1 },
      { interval: 17, type: 0, keyColumn: 1, keyRow: 3, mouseButton: 0, status: 0 },
      { interval: 536, type: 0, keyColumn: 3, keyRow: 4, mouseButton: 0, status: 1 },
      { interval: 10, type: 0, keyColumn: 3, keyRow: 4, mouseButton: 0, status: 0 },
    ] });
    assert.equal(expected.length, 0);
    assert.equal(trace.filter(bytes => bytes.equals(statusWire)).length, expectedStatusReports);
    assert.deepEqual(calls, ['open', 'close']);
    assert.equal(device.listeners, 0);
  }
});

test('the ordinary page reader still rejects the macro interleave', async () => {
  const device = new FakeHid();
  const status = input(Buffer.from('00fe00000000000000000000000000000000ff00', 'hex'));
  const expected = attachTranscript(device, [output([8, 0, 3]), ['receive', status]]);
  await assert.rejects(readJ2w68PageOnOpenHidDevice(device, 3), /Unexpected reply to page 0x3/);
  assert.equal(expected.length, 0);
  assert.equal(device.listeners, 0);
});

test('reads the Combo baseline without inferring assignments from changed bytes', async () => {
  const baseline = Buffer.alloc(220, 0xff);
  for (let offset = 0; offset < baseline.length; offset += 22) baseline.set([1, 0], offset);
  for (const [changes, shortFinal, expected] of [
    [[], false, { records: 10, unrecognized: [] }],
    [[[8, 0], [199, 1], [219, 0]], false, { records: 10, unrecognized: [1, 10] }],
    [[], true, null],
  ]) {
    const image = Buffer.from(baseline);
    for (const [offset, value] of changes) image[offset] = value;
    const replies = Array.from({ length: 19 }, (_, i) =>
      packedReply(0x0d, 19, i + 1, shortFinal && i === 18 ? 3 : 4, image.subarray(i * 12, (i + 1) * 12)));
    const { hid, device, calls } = fakeOwnedHid();
    const frames = attachTranscript(device, transcript([[0x0d, replies]]));
    const result = await readOwnedSu68Page(hid, new AbortController().signal, 0x0d);
    assert.equal(result.bytes.length, shortFinal ? 75 : 76);
    assert.deepEqual(result.candidateFullBytes, shortFinal ? null : Uint8Array.from(image));
    assert.deepEqual(readJ2w68ComboBaseline(result.candidateFullBytes), expected);
    assert.equal(frames.length, 0);
    assert.deepEqual(calls, ['open', 'close']);
    assert.equal(device.listeners, 0);
  }
});

const pending = Symbol('pending');

function nextTurnOrResult(result) {
  return Promise.race([result, setImmediate(pending)]);
}

test('owned WebHID rejects an already-open device without touching its handle', async () => {
  const { hid, device, calls } = fakeOwnedHid({ opened: true });
  await assert.rejects(readOwnedSu68Session(hid, new AbortController().signal), /already open/i);
  assert.deepEqual(calls, []);
  assert.equal(device.opened, true);
});

test('cancels a delayed open promptly, fences it, and closes it exactly once after success', async () => {
  const opening = Promise.withResolvers();
  const openStarted = Promise.withResolvers();
  const { hid, device, calls } = fakeOwnedHid({ open: () => {
    openStarted.resolve();
    return opening.promise;
  } });
  const controller = new AbortController();
  const result = readOwnedSu68Session(hid, controller.signal);
  await Promise.race([openStarted.promise, result]);
  controller.abort();
  const error = await nextTurnOrResult(result.catch(reason => reason));
  assert.equal(error.cause, controller.signal.reason, 'cancellation must settle before open');
  assert.equal(device.opened, false);
  await assert.rejects(readOwnedSu68Session(hid, new AbortController().signal), /still in flight/);
  assert.deepEqual(calls, ['open']);

  opening.resolve();
  assert.deepEqual(await error.cleanupFailures, []);
  assert.deepEqual(calls, ['open', 'close']);
  attachM1Transcript(device);
  await readOwnedSu68Session(hid, new AbortController().signal);
  assert.deepEqual(calls, ['open', 'close', 'open', 'close']);
});

test('owned WebHID does not close or send after a failed open', async () => {
  const failure = new Error('open failed');
  const { hid, calls } = fakeOwnedHid({ open: async () => { throw failure; } });
  await assert.rejects(readOwnedSu68Session(hid, new AbortController().signal), reason => reason === failure);
  assert.deepEqual(calls, ['open']);
});

test('owned WebHID settles a fully read snapshot only after close', async t => {
  for (const outcome of ['successful close', 'failed close', 'cancellation during close', 'late close failure']) {
    await t.test(outcome, async () => {
      const closing = Promise.withResolvers();
      const closeStarted = Promise.withResolvers();
      const { hid, device, calls } = fakeOwnedHid({ close: () => {
        closeStarted.resolve();
        return closing.promise;
      } });
      const expected = attachM1Transcript(device);
      const controller = new AbortController();
      const result = readOwnedSu68Session(hid, controller.signal);
      await Promise.race([closeStarted.promise, result]);
      assert.equal(expected.length, 0, 'the entire M1 exchange must finish before close');
      assert.equal(device.listeners, 0);
      assert.deepEqual(calls, ['open', 'close']);
      assert.equal(device.opened, true);
      assert.equal(await nextTurnOrResult(result), pending);

      if (outcome === 'failed close') {
        const failure = new Error('close failed');
        closing.reject(failure);
        await assert.rejects(result, reason => reason === failure);
      } else if (outcome !== 'successful close') {
        controller.abort();
        const error = await nextTurnOrResult(result.catch(reason => reason));
        assert.equal(error.cause, controller.signal.reason, 'cancellation must settle before close');
        device.opened = false; // A changed flag is not proof that the native close settled.
        await assert.rejects(readOwnedSu68Session(hid, new AbortController().signal), /still in flight/);
        const lateFailure = new Error('late close failed');
        if (outcome === 'late close failure') closing.reject(lateFailure);
        else closing.resolve();
        assert.deepEqual(await error.cleanupFailures, outcome === 'late close failure' ? [lateFailure] : []);
        assert.equal(device.opened, false);
      } else {
        closing.resolve();
        const snapshot = await result;
        assert.equal(device.opened, false);
        assert.equal(snapshot.crc, 0xf2345678);
        assert.equal(snapshot.records.length, 75);
      }
      assert.deepEqual(calls, ['open', 'close']);
    });
  }
});

const editedFixedPress = 0xabcd;

async function editFixture({ activeLayer = 0, ackHex = keyEditAckHex, alterReadback = () => {} } = {}) {
  const bank = originalM1Bank();
  const settings = [];
  const reads = [];
  let expected;
  const layer = () => typeof activeLayer === 'function' ? activeLayer(settings.length, reads.length) : activeLayer;
  const { hid, device, calls } = fakeOwnedHid({
    open: async () => { expected = undefined; },
    close: async () => { assert.equal(expected?.length ?? 0, 0, 'Incomplete stock read'); },
  });
  device.sendReport = async (id, data) => {
    assert.equal(device.opened, true);
    assert.equal(id, 4);
    assert.equal(data.byteLength, 20);
    const payload = wire(data, txMask);
    const sent = ['send', Buffer.from([id, ...data])];
    if (payload[0] === 8 && payload[1] === 0x31) {
      const currentLayer = layer();
      settings.push(sent);
      assert.equal(expected, undefined, 'The preflight transcript must finish before a setting report');
      assert.equal(currentLayer, 0, 'A setting report must not target an inactive M1');
      assert.deepEqual([...payload.subarray(2, 4)], [1, 0]);
      assert.ok(payload[4] < 5 && payload[5] < 15);
      const offset = (payload[4] * 15 + payload[5]) * 14;
      bank[offset] = payload[6];
      payload.copy(bank, offset + 2, 7, 19); // Leave the record's padding byte untouched.
      device.input(input(Buffer.from(ackHex, 'hex')));
      return;
    }
    if (!expected) {
      const replyBank = Buffer.from(bank);
      alterReadback(replyBank, settings.length);
      expected = transcript([...prefix(layer()), [0x19, m1Replies(replyBank)]]);
      reads.push(replyBank);
    }
    const next = expected.shift();
    assert.equal(next?.[0], 'send');
    if (next[1][1] === (4 ^ txMask[0])) assert.equal(payload[0], 4); // HAND tail is random.
    else assert.deepEqual(sent, next);
    if (expected[0]?.[0] === 'receive') device.input(expected.shift()[1]);
    if (expected.length === 0) expected = undefined;
  };
  const baseline = await readOwnedSu68Session(hid, new AbortController().signal);
  calls.length = 0;
  reads.length = 0;
  const updated = { ...baseline.records[0], fixedPress: editedFixedPress };
  return { hid, device, calls, bank, settings, reads, baseline, updated };
}

const restorePayload = Buffer.from([
  8, 0x31, 1, 0, 0, 0, 1, 0x34, 0x12, 0x78, 0x56, 0xbc, 0x9a, 0xf0, 0xde, 0x57, 0x13, 0x68, 0x24, 0,
]);
const restoreFrame = output(restorePayload);
const editPayload = Buffer.from(restorePayload);
editPayload.writeUInt16LE(editedFixedPress, 13);
const editFrame = output(editPayload);

function keyEditFrame(record) {
  const payload = Buffer.alloc(20);
  payload.set([8, 0x31, 1, 0, record.row, record.column, record.rtFlag]);
  [record.rtHead, record.rtPress, record.rtRelease, record.fixedPress, record.fixedRelease, record.fixedDead]
    .forEach((value, index) => payload.writeUInt16LE(value, 7 + index * 2));
  return output(payload);
}

function corruptFirstReadback(raw, settingCount) {
  if (settingCount === 1) raw[1038] ^= 1; // rtHead of the last record, not the edited one.
}

function assertEditHandles({ calls, device }, count) {
  assert.deepEqual(calls, Array.from({ length: count }, () => ['open', 'close']).flat());
  assert.equal(device.opened, false);
  assert.equal(device.listeners, 0);
}

test('accepts all exact captured M1 key-edit receipts', async () => {
  for (const ackHex of [keyEditAckHex, capturedKeyEditAckHex, fixedPressReceiptHex]) {
    const sends = [];
    const hid = new FakeHid();
    hid.sendReport = async (id, data) => {
      sends.push([id, Buffer.from(data)]);
      hid.input(input(Buffer.from(ackHex, 'hex')));
    };
    await writeJ2w68KeyOnOpenHidDevice(hid, ackRecord, new AbortController().signal);
    assert.equal(sends.length, 1);
    assert.equal(sends[0][0], 4);
    assert.equal(sends[0][1].byteLength, 20);
    assert.equal(hid.listeners, 0);
  }
});

test('does not treat the additional M1 receipt as a wildcard or a valid M2 receipt', async () => {
  for (const hex of [capturedKeyEditAckHex, fixedPressReceiptHex]) {
    const captured = Buffer.from(hex, 'hex');
    for (let index = 0; index < captured.length; index++) {
      const nearMiss = Buffer.from(captured);
      nearMiss[index] ^= 1;
      const hid = new FakeHid();
      hid.sendReport = async () => hid.input(input(nearMiss));
      await assert.rejects(writeJ2w68KeyOnOpenHidDevice(hid, ackRecord, new AbortController().signal),
        /Unexpected acknowledgement for SU68 key edit/);
      assert.equal(hid.listeners, 0);
    }
  }
  const m2 = new FakeHid();
  m2.sendReport = async () => m2.input(input(Buffer.from(fixedPressReceiptHex, 'hex')));
  await assert.rejects(writeJ2w68KeyOnOpenHidDevice(m2, ackRecord, new AbortController().signal, undefined, 1),
    /Unexpected acknowledgement for SU68 key edit/);
});

test('applies two exact keys in order when firmware answers each with the second captured receipt', async () => {
  const fixture = await editFixture({ ackHex: capturedKeyEditAckHex });
  const { hid, bank, settings, reads, baseline } = fixture;
  const positions = [{ row: 0, column: 0 }, { row: 4, column: 14 }];
  const { snapshot, applied, skipped } = await applyOwnedSu68MagneticBatch(
    hid, baseline, positions, { field: 'fixedPress', value: editedFixedPress }, new AbortController().signal);
  const afterFirst = originalM1Bank();
  afterFirst.writeUInt16LE(editedFixedPress, 8);
  const expected = Buffer.from(afterFirst);
  expected.writeUInt16LE(editedFixedPress, 1036 + 8);

  assert.deepEqual(settings, [
    keyEditFrame({ ...baseline.records[0], fixedPress: editedFixedPress }),
    keyEditFrame({ ...baseline.records[74], fixedPress: editedFixedPress }),
  ]);
  assert.deepEqual(reads, [originalM1Bank(), afterFirst, afterFirst, expected],
    'each receipt must still be followed by a full bank readback');
  assert.deepEqual(bank, expected);
  assert.deepEqual(Buffer.from(snapshot.rawBank), expected);
  assert.deepEqual(applied, positions);
  assert.equal(skipped, 0);
  assertEditHandles(fixture, 2);
});

test('applies one setting frame and verifies that only the edited field changed', async () => {
  const fixture = await editFixture();
  const { hid, bank, settings, reads, baseline, updated } = fixture;
  const { snapshot, original } = await applyOwnedSu68Edit(hid, baseline, updated, new AbortController().signal);
  const expected = originalM1Bank();
  expected.writeUInt16LE(editedFixedPress, 8);

  assert.deepEqual(settings, [editFrame]);
  assert.deepEqual(reads, [originalM1Bank(), expected]);
  assert.deepEqual(bank, expected);
  assert.deepEqual(Buffer.from(snapshot.rawBank), expected);
  assert.deepEqual(snapshot.records, [updated, ...baseline.records.slice(1)]);
  assert.deepEqual(original, baseline.records[0]);
  assertEditHandles(fixture, 1);
});

test('keeps preflight, edit and verification on one handle when close could race a layer switch', async () => {
  let activeLayer = 0;
  const fixture = await editFixture({ activeLayer: () => activeLayer });
  const { hid, device, settings, baseline, updated } = fixture;
  const close = device.close.bind(device);
  device.close = async () => {
    activeLayer = 1; // Simulate a layer switch at a handle boundary.
    await close();
  };

  const { snapshot } = await applyOwnedSu68Edit(hid, baseline, updated, new AbortController().signal);
  assert.deepEqual(settings, [editFrame]);
  assert.equal(snapshot.activeMagneticLayer, 0);
  assert.equal(activeLayer, 1);
  assertEditHandles(fixture, 1);
});

test('binds ordinary and recovery reads, edits and manual restoration to the same HID object', async () => {
  const origin = await editFixture({ ackHex: fixedPressReceiptHex });
  const replacement = await editFixture();
  assert.deepEqual(origin.baseline.rawBank, replacement.baseline.rawBank);
  assert.equal(isSu68SnapshotRestored(replacement.baseline, origin.baseline), false);
  assert.equal(isSu68SnapshotRestored({ ...origin.baseline }, origin.baseline), false);
  // The permission lookup would silently substitute an identical bank on another device.
  origin.hid.getDevices = replacement.hid.getDevices;
  const signal = new AbortController().signal;
  const boundRead = await readOwnedSu68Session(origin.hid, signal, origin.baseline);
  assert.equal(isSu68SnapshotRestored(boundRead, origin.baseline), true);
  const { snapshot, original } = await applyOwnedSu68Edit(origin.hid, boundRead, origin.updated, signal);
  assert.equal(isSu68SnapshotRestored(snapshot, origin.baseline), false);
  const { snapshot: restored } = await applyOwnedSu68Edit(origin.hid, snapshot, original, signal);
  assert.equal(isSu68SnapshotRestored(restored, origin.baseline), true);
  assert.deepEqual(origin.settings, [editFrame, restoreFrame]);
  assert.deepEqual(replacement.settings, []);
  assertEditHandles(origin, 3);
  assertEditHandles(replacement, 0);
  await assert.rejects(applyOwnedSu68Edit(origin.hid, { ...origin.baseline }, origin.updated, signal), /not bound/);
});

test('requires M1 on both sides even when a later bank reads back identical bytes', async () => {
  const signal = new AbortController().signal;
  const { hid, device } = fakeOwnedHid();

  attachM1Transcript(device);
  const m1 = await readOwnedSu68Session(hid, signal);
  attachM2Transcript(device);
  const m2 = await readOwnedSu68Session(hid, signal, m1, { bank: 2 });
  assert.equal(m2.bank, 2);
  assert.equal(m2.activeMagneticLayer, 0);
  assert.deepEqual(m2.rawBank, m1.rawBank, 'the mocked M2 bytes deliberately match M1');
  assert.equal(isSu68SnapshotRestored(m2, m1), false);

  attachM2Transcript(device);
  const m2Baseline = await readOwnedSu68Session(hid, signal, undefined, { bank: 2 });
  assert.equal(m2Baseline.bank, 2);
  attachM1Transcript(device);
  const m1FromM2 = await readOwnedSu68Session(hid, signal, m2Baseline);
  assert.equal(m1FromM2.bank, 1);
  assert.deepEqual(m1FromM2.rawBank, m2Baseline.rawBank);
  assert.equal(isSu68SnapshotRestored(m1FromM2, m2Baseline), false);
  assert.equal(isSu68SnapshotRestored(m1FromM2, m1), true);
});

test('rejects a stale raw bank before sending any setting frame', async () => {
  const fixture = await editFixture();
  const { hid, bank, settings, reads, baseline, updated } = fixture;
  bank[1051] ^= 1; // A padding-only difference must still invalidate the draft.

  await assert.rejects(applyOwnedSu68Edit(hid, baseline, updated, new AbortController().signal), /Device state changed/);
  assert.deepEqual(settings, []);
  assert.deepEqual(reads, [bank]);
  assertEditHandles(fixture, 1);
});

test('rejects an active layer other than M1 before device I/O', async () => {
  const fixture = await editFixture({ activeLayer: 1 });
  const { hid, settings, reads, baseline, updated } = fixture;
  assert.equal(baseline.activeMagneticLayer, 1);
  hid.getDevices = async () => assert.fail('Inactive M1 must be rejected before device selection');

  await assert.rejects(applyOwnedSu68Edit(hid, baseline, updated, new AbortController().signal), /Only the active M1 bank/);
  assert.deepEqual(settings, []);
  assert.deepEqual(reads, []);
  assertEditHandles(fixture, 0);
});

test('restores exactly one original record and verifies the full bank after a bad readback', async () => {
  const fixture = await editFixture({ alterReadback: corruptFirstReadback });
  const { hid, bank, settings, reads, baseline, updated } = fixture;

  await assert.rejects(applyOwnedSu68Edit(hid, baseline, updated, new AbortController().signal),
    /original bank restored and verified.*another record changed/);
  assert.deepEqual(settings, [editFrame, restoreFrame]);
  const original = originalM1Bank();
  const corrupted = Buffer.from(original);
  corrupted.writeUInt16LE(editedFixedPress, 8);
  corruptFirstReadback(corrupted, 1);
  assert.deepEqual(reads, [original, corrupted, corrupted, original]);
  assert.deepEqual(bank, original);
  assertEditHandles(fixture, 2);
});

test('recovery rereads the active layer and sends no setting report if M1 is no longer active', async () => {
  const fixture = await editFixture({
    activeLayer: (settingCount, readIndex) => settingCount === 1 && readIndex >= 2 ? 1 : 0,
    alterReadback: corruptFirstReadback,
  });
  const { hid, settings, reads, baseline, updated } = fixture;
  await assert.rejects(applyOwnedSu68Edit(hid, baseline, updated, new AbortController().signal), error => {
    assert.ok(error instanceof Su68RecoveryRequiredError);
    assert.equal(error.baseline, baseline);
    assert.match(error.errors[0].message, /another record changed/);
    assert.match(error.errors[1].message, /Active layer is not M1; no restoration report was sent/);
    return true;
  });
  assert.deepEqual(settings, [editFrame]);
  assert.equal(reads.length, 3);
  assertEditHandles(fixture, 2);
});

test('restores after an edit changes an uninterpreted bank byte even when decoded fields match', async () => {
  const fixture = await editFixture({ alterReadback(raw, settingCount) {
    if (settingCount === 1) raw[1051] ^= 1;
  } });
  await assert.rejects(applyOwnedSu68Edit(fixture.hid, fixture.baseline, fixture.updated, new AbortController().signal),
    /original bank restored and verified/);
  assert.deepEqual(fixture.settings, [editFrame, restoreFrame]);
  assert.deepEqual(fixture.bank, originalM1Bank());
});

test('reports both failures without another restoration when its readback differs only in padding', async () => {
  const fixture = await editFixture({ alterReadback(raw, settingCount) {
    corruptFirstReadback(raw, settingCount);
    if (settingCount === 2) raw[1051] ^= 1;
  } });
  const { hid, settings, reads, baseline, updated } = fixture;

  await assert.rejects(applyOwnedSu68Edit(hid, baseline, updated, new AbortController().signal), error => {
    assert.ok(error instanceof Su68RecoveryRequiredError);
    assert.ok(error instanceof AggregateError);
    assert.equal(error.baseline, baseline);
    assert.match(error.message, /restoration is unverified/);
    assert.equal(error.errors.length, 2);
    assert.match(error.errors[0].message, /another record changed/);
    assert.match(error.errors[1].message, /Restoration did not reproduce the original bank bytes/);
    return true;
  });
  assert.deepEqual(settings, [editFrame, restoreFrame]);
  assert.equal(reads.length, 4);
  const corruptRestoration = originalM1Bank();
  corruptRestoration[1051] ^= 1;
  assert.deepEqual(reads[3], corruptRestoration);
  assertEditHandles(fixture, 2);
});

test('applies fixed press to two stock-visible records in order with exact final bytes', async () => {
  const fixture = await editFixture();
  const { hid, bank, settings, reads, baseline } = fixture;
  const positions = [{ row: 0, column: 0 }, { row: 4, column: 14 }];
  const { snapshot, applied, skipped } = await applyOwnedSu68MagneticBatch(
    hid, baseline, positions, { field: 'fixedPress', value: editedFixedPress }, new AbortController().signal);

  const afterFirst = originalM1Bank();
  afterFirst.writeUInt16LE(editedFixedPress, 8);
  const expected = Buffer.from(afterFirst);
  expected.writeUInt16LE(editedFixedPress, 1036 + 8);
  const frames = [
    keyEditFrame({ ...baseline.records[0], fixedPress: editedFixedPress }),
    keyEditFrame({ ...baseline.records[74], fixedPress: editedFixedPress }),
  ];

  assert.deepEqual(settings, frames);
  assert.deepEqual(reads, [originalM1Bank(), afterFirst, afterFirst, expected]);
  assert.deepEqual(bank, expected);
  assert.deepEqual(Buffer.from(snapshot.rawBank), expected);
  assert.deepEqual(applied, positions);
  assert.equal(skipped, 0);
  assert.equal(snapshot.records[0].fixedPress, editedFixedPress);
  assert.equal(snapshot.records[74].fixedPress, editedFixedPress);
  assert.equal(isSu68SnapshotRestored(snapshot, baseline), false);
  assertEditHandles(fixture, 2);
});

test('returns the bound baseline and sends no report when every fixed press already matches', async () => {
  const fixture = await editFixture();
  const { hid, baseline } = fixture;
  const result = await applyOwnedSu68MagneticBatch(
    hid, baseline, [{ row: 0, column: 0 }], { field: 'fixedPress', value: baseline.records[0].fixedPress },
    new AbortController().signal);

  assert.equal(result.snapshot, baseline);
  assert.equal(isSu68SnapshotRestored(result.snapshot, baseline), true);
  assert.deepEqual(result.applied, []);
  assert.equal(result.skipped, 1);
  assert.deepEqual(fixture.settings, []);
  assert.deepEqual(fixture.reads, []);
  assertEditHandles(fixture, 0);
});

test('skips only the records already at the requested fixed press', async () => {
  const fixture = await editFixture();
  const { hid, bank, settings, baseline } = fixture;
  const fixedPress = baseline.records[74].fixedPress;
  const result = await applyOwnedSu68MagneticBatch(hid, baseline,
    [{ row: 4, column: 14 }, { row: 0, column: 0 }], { field: 'fixedPress', value: fixedPress },
    new AbortController().signal);
  const expected = originalM1Bank();
  expected.writeUInt16LE(fixedPress, 8);

  assert.deepEqual(result.applied, [{ row: 0, column: 0 }]);
  assert.equal(result.skipped, 1);
  assert.deepEqual(settings, [keyEditFrame({ ...baseline.records[0], fixedPress })]);
  assert.deepEqual(bank, expected);
  assert.deepEqual(Buffer.from(result.snapshot.rawBank), expected);
  assertEditHandles(fixture, 1);
});

test('applies only the RT flag to changed stock records and verifies each complete bank', async () => {
  const fixture = await editFixture({ ackHex: capturedKeyEditAckHex });
  const { hid, bank, settings, reads, baseline } = fixture;
  const positions = [{ row: 4, column: 14 }, { row: 0, column: 0 }, { row: 0, column: 1 }];
  const { snapshot, applied, skipped } = await applyOwnedSu68MagneticBatch(
    hid, baseline, positions, { field: 'rtFlag', value: 1 }, new AbortController().signal);

  const before = originalM1Bank();
  const afterFirst = Buffer.from(before);
  afterFirst[1036] = 1;
  const expected = Buffer.from(afterFirst);
  expected[14] = 1;

  assert.deepEqual(applied, [positions[0], positions[2]]);
  assert.equal(skipped, 1);
  assert.deepEqual(settings, [
    keyEditFrame({ ...baseline.records[74], rtFlag: 1 }),
    keyEditFrame({ ...baseline.records[1], rtFlag: 1 }),
  ]);
  assert.deepEqual(reads, [before, afterFirst, afterFirst, expected]);
  assert.deepEqual(bank, expected);
  assert.deepEqual(Buffer.from(snapshot.rawBank), expected);
  assertEditHandles(fixture, 2);
});

test('applies all eligible M1 positions without touching unlabelled records or using an aggregate report', async () => {
  const fixture = await editFixture({ ackHex: capturedKeyEditAckHex });
  const { hid, bank, baseline, reads, settings } = fixture;
  const positions = su68Matrix.map(({ row, column }) => ({ row, column }));
  assert.equal(positions.length, 68);
  const change = { field: 'rtFlag', value: 1 };
  const signal = new AbortController().signal;
  const result = await applyOwnedSu68MagneticBatch(hid, baseline, positions, change, signal);

  // ESC starts enabled in the fixture. The other 67 labelled positions must
  // each have their own report and complete readback, with holes untouched.
  const changedPositions = positions.slice(1);
  assert.deepEqual(result.applied, changedPositions);
  assert.equal(result.skipped, 1);
  assert.equal(settings.length, changedPositions.length);
  assert.equal(reads.length, changedPositions.length * 2);
  const expected = originalM1Bank();
  for (const [index, { row, column }] of changedPositions.entries()) {
    const recordIndex = row * 15 + column;
    assert.deepEqual(settings[index], keyEditFrame({ ...baseline.records[recordIndex], rtFlag: 1 }));
    assert.deepEqual(reads[index * 2], expected);
    expected[recordIndex * 14] = 1;
    assert.deepEqual(reads[index * 2 + 1], expected);
  }
  assert.deepEqual(bank, expected);
  assert.deepEqual(Buffer.from(result.snapshot.rawBank), expected);

  const noop = await applyOwnedSu68MagneticBatch(hid, result.snapshot, positions, change, signal);
  assert.equal(noop.snapshot, result.snapshot);
  assert.deepEqual(noop.applied, []);
  assert.equal(noop.skipped, positions.length);
  assert.equal(settings.length, changedPositions.length);
  assert.equal(reads.length, changedPositions.length * 2);
  assertEditHandles(fixture, changedPositions.length);
});

test('returns the bound baseline and sends no report when all selected RT flags are already off', async () => {
  const fixture = await editFixture();
  const { hid, baseline } = fixture;
  const result = await applyOwnedSu68MagneticBatch(hid, baseline,
    [{ row: 0, column: 1 }, { row: 4, column: 14 }], { field: 'rtFlag', value: 0 }, new AbortController().signal);

  assert.equal(result.snapshot, baseline);
  assert.deepEqual(result.applied, []);
  assert.equal(result.skipped, 2);
  assert.deepEqual(fixture.settings, []);
  assert.deepEqual(fixture.reads, []);
  assertEditHandles(fixture, 0);
});

const rtThresholdOffsets = { rtHead: 2, rtPress: 4, rtRelease: 6 };

for (const [field, offset] of Object.entries(rtThresholdOffsets)) {
  for (const value of [0, 0xffff]) {
    test(`applies only ${field}=${value} across mixed preimages and verifies every changed bank`, async () => {
      const fixture = await editFixture();
      const { hid, bank, settings, reads, baseline } = fixture;
      const signal = new AbortController().signal;
      const first = { row: 0, column: 0 };
      const last = { row: 4, column: 14 };
      const skippedCount = value === 0 ? 1 : 0;
      const positions = value === 0 ? [first, { row: 0, column: 1 }, last] : [first, last];
      const change = { field, value };

      const { snapshot, applied, skipped } = await applyOwnedSu68MagneticBatch(hid, baseline, positions, change, signal);
      const before = originalM1Bank();
      const afterFirst = Buffer.from(before);
      afterFirst.writeUInt16LE(value, offset);
      const expected = Buffer.from(afterFirst);
      expected.writeUInt16LE(value, 1036 + offset);
      const expectedSettings = [0, 74].map(index => keyEditFrame({ ...baseline.records[index], [field]: value }));
      const expectedReads = [before, afterFirst, afterFirst, expected];

      assert.deepEqual(applied, [first, last]);
      assert.equal(skipped, skippedCount);
      assert.deepEqual(settings, expectedSettings);
      assert.deepEqual(reads, expectedReads);
      assert.deepEqual(bank, expected);
      assert.deepEqual(Buffer.from(snapshot.rawBank), expected);

      const noOp = await applyOwnedSu68MagneticBatch(hid, snapshot, positions, change, signal);
      assert.equal(noOp.snapshot, snapshot);
      assert.deepEqual(noOp.applied, []);
      assert.equal(noOp.skipped, positions.length);
      assert.deepEqual(settings, expectedSettings);
      assert.deepEqual(reads, expectedReads);
      assertEditHandles(fixture, 2);
    });
  }
}

test('validates the whole batch before the first report', async () => {
  const signal = new AbortController().signal;
  const cases = [
    ['zero selection', [], /at least one/],
    ['duplicate position', [{ row: 0, column: 0 }, { row: 0, column: 0 }], /Duplicate matrix position/],
    ['non-stock position', [{ row: 0, column: 0 }, { row: 4, column: 3 }], /not in the stock layout/],
    ['inactive M1 baseline', [{ row: 0, column: 0 }], /Only the active M1 bank/],
  ];
  for (const [name, positions, pattern] of cases) {
    const fixture = await editFixture({ activeLayer: name === 'inactive M1 baseline' ? 1 : 0 });
    await assert.rejects(applyOwnedSu68MagneticBatch(fixture.hid, fixture.baseline, positions,
      { field: 'fixedPress', value: 1 }, signal),
      error => {
        assert.ok(!(error instanceof Su68BatchEditError), `${name} is a validation error, not a transaction error`);
        assert.match(error.message, pattern);
        return true;
      }, name);
    assert.deepEqual(fixture.settings, [], name);
    assert.deepEqual(fixture.reads, [], name);
    assertEditHandles(fixture, 0);
  }
});

test('rejects unsupported batch fields and out-of-range values before any device I/O', async () => {
  const signal = new AbortController().signal;
  const cases = [
    [{ field: 'fixedRelease', value: 1 }, /Invalid magnetic batch field/],
    ...Object.keys(rtThresholdOffsets).flatMap(field =>
      [Number.NaN, Infinity, -1, 0x10000, 1.5, '1'].map(value =>
        [{ field, value }, `Invalid RT threshold value (${field})`])),
    ...[Number.NaN, -1, 0x10000, 1.5].map(value => [{ field: 'fixedPress', value }, /Invalid fixed press/]),
    ...[Number.NaN, -1, 2, 0.5].map(value => [{ field: 'rtFlag', value }, /Invalid RT flag value/]),
  ];
  for (const [change, pattern] of cases) {
    const fixture = await editFixture();
    await assert.rejects(applyOwnedSu68MagneticBatch(fixture.hid, fixture.baseline,
      [{ row: 0, column: 0 }], change, signal), { name: 'RangeError', message: pattern });
    assert.deepEqual(fixture.settings, []);
    assert.deepEqual(fixture.reads, []);
    assertEditHandles(fixture, 0);
  }
});

test('rejects missing or unsupported records and unbound baselines before any device I/O', async () => {
  const signal = new AbortController().signal;
  const positions = [{ row: 0, column: 0 }, { row: 0, column: 4 }];
  const change = { field: 'rtFlag', value: 0 };
  const missing = await editFixture();
  missing.baseline.records.splice(4, 1);
  await assert.rejects(applyOwnedSu68MagneticBatch(missing.hid, missing.baseline,
    positions, change, signal), /missing from the snapshot/);
  assert.deepEqual(missing.settings, []);
  assert.deepEqual(missing.reads, []);
  assertEditHandles(missing, 0);

  const flagged = await editFixture();
  flagged.baseline.records[4].rtFlag = 2;
  await assert.rejects(applyOwnedSu68MagneticBatch(flagged.hid, flagged.baseline,
    positions, change, signal), /unsupported RT flag/);
  assert.deepEqual(flagged.settings, []);
  assert.deepEqual(flagged.reads, []);
  assertEditHandles(flagged, 0);

  const unbound = await editFixture();
  await assert.rejects(applyOwnedSu68MagneticBatch(unbound.hid, { ...unbound.baseline },
    [{ row: 0, column: 0 }], change, signal), /not bound/);
  assert.deepEqual(unbound.settings, []);
  assert.deepEqual(unbound.reads, []);
  assertEditHandles(unbound, 0);
});

test('rejects a stale bank at the first hop without sending a setting frame', async () => {
  const fixture = await editFixture();
  const { hid, bank, settings, reads, baseline } = fixture;
  bank[1051] ^= 1;

  await assert.rejects(applyOwnedSu68MagneticBatch(hid, baseline,
    [{ row: 0, column: 0 }, { row: 4, column: 14 }], { field: 'fixedPress', value: editedFixedPress },
    new AbortController().signal), error => {
    assert.ok(error instanceof Su68BatchEditError);
    assert.deepEqual(error.applied, []);
    assert.equal(error.skipped, 0);
    assert.match(error.message, /after 0 completed and 0 skipped edit\(s\)/);
    assert.match(String(error.cause), /Device state changed/);
    return true;
  });
  assert.deepEqual(settings, []);
  assert.deepEqual(reads, [bank]);
  assertEditHandles(fixture, 1);
});

test('stops at the first failed hop and leaves the verified prefix without a later edit', async () => {
  const fixture = await editFixture({ alterReadback(raw, settingCount) {
    if (settingCount === 2) raw[1051] ^= 1;
  } });
  const { hid, bank, settings, reads, baseline } = fixture;
  const positions = [{ row: 0, column: 0 }, { row: 0, column: 1 }, { row: 4, column: 14 }];

  await assert.rejects(applyOwnedSu68MagneticBatch(hid, baseline, positions,
    { field: 'fixedPress', value: editedFixedPress }, new AbortController().signal), error => {
    assert.ok(error instanceof Su68BatchEditError);
    assert.deepEqual(error.applied, [{ row: 0, column: 0 }]);
    assert.equal(error.skipped, 0);
    assert.match(error.message, /after 1 completed and 0 skipped edit\(s\)/);
    assert.ok(error.cause instanceof Error);
    assert.ok(!(error.cause instanceof Su68RecoveryRequiredError));
    assert.match(error.cause.message, /original bank restored and verified/);
    assert.match(error.cause.cause.message, /another record changed/);
    return true;
  });

  const expected = originalM1Bank();
  expected.writeUInt16LE(editedFixedPress, 8);
  assert.deepEqual(settings, [
    keyEditFrame({ ...baseline.records[0], fixedPress: editedFixedPress }),
    keyEditFrame({ ...baseline.records[1], fixedPress: editedFixedPress }),
    keyEditFrame(baseline.records[1]),
  ]);
  assert.ok(!settings.some(([, data]) => {
    const logical = wire(data.subarray(1), txMask);
    return logical[0] === 8 && logical[1] === 0x31 && logical[4] === 4 && logical[5] === 14;
  }), 'the third selected record must never be sent');
  assert.deepEqual(bank, expected);
  assert.deepEqual(reads[1], expected);
  assert.deepEqual(reads[2], expected);
  assert.equal(reads.length, 6);
  assertEditHandles(fixture, 3);
});

test('reconciles a partial batch only against a fresh original-device active M1 read', async () => {
  let activeLayer = 0;
  const { hid, bank, settings, baseline: first } = await editFixture({ activeLayer: () => activeLayer, alterReadback(raw, count) {
    if (count === 2) raw[1051] ^= 1;
  } });
  const signal = new AbortController().signal;
  bank.writeUInt16LE(editedFixedPress, 2 * 14 + 8); // A selected record skipped before the forward loop.
  const baseline = await readOwnedSu68Session(hid, signal, first);
  const positions = [0, 2, 1, 3].map(column => ({ row: 0, column }));
  let receipt;
  await assert.rejects(applyOwnedSu68MagneticBatch(hid, baseline, positions,
    { field: 'fixedPress', value: editedFixedPress }, signal), error => {
    assert.ok(error instanceof Su68BatchEditError);
    receipt = error;
    return true;
  });
  const outcomes = positions.map((position, index) => ({ ...position, state: ['verified', 'skipped', 'stopped', 'not-attempted'][index] }));
  assert.deepEqual(receipt.outcomes, outcomes);
  assert.equal(receipt.baseline, baseline);
  assert.equal(receipt.skipped, 1);
  const current = await readOwnedSu68Session(hid, signal, receipt.baseline);
  assert.deepEqual(receipt.compareReadback(current), { records: outcomes.map(outcome => ({ ...outcome, changedBytes: 0 })), outsideChangedBytes: 0 });
  assert.equal(receipt.compareReadback({ ...current }), null, 'a copied snapshot has no device identity');
  const other = await editFixture();
  assert.equal(receipt.compareReadback(other.baseline), null);
  activeLayer = 2;
  assert.equal(receipt.compareReadback(await readOwnedSu68Session(hid, signal, receipt.baseline)), null);
  activeLayer = 0;
  bank[15] ^= 1; // Uninterpreted byte of the failed record.
  bank[1050] ^= 1; // Uninterpreted trailer outside the selection.
  const drifted = await readOwnedSu68Session(hid, signal, receipt.baseline);
  assert.deepEqual(receipt.compareReadback(drifted), {
    records: outcomes.map(outcome => ({ ...outcome, changedBytes: outcome.state === 'stopped' ? 1 : 0 })), outsideChangedBytes: 1,
  });
  assert.equal(settings.length, 3, 'follow-up readback never sends another edit or restoration');
});

test('preserves a recovery-required failure as the batch cause', async () => {
  const fixture = await editFixture({ alterReadback(raw, settingCount) {
    if (settingCount >= 2) raw[1051] ^= 1;
  } });
  const { hid, bank, settings, baseline } = fixture;
  const positions = [{ row: 0, column: 0 }, { row: 0, column: 1 }, { row: 4, column: 14 }];

  await assert.rejects(applyOwnedSu68MagneticBatch(hid, baseline, positions,
    { field: 'fixedPress', value: editedFixedPress }, new AbortController().signal), error => {
    assert.ok(error instanceof Su68BatchEditError);
    assert.deepEqual(error.applied, [{ row: 0, column: 0 }]);
    assert.equal(error.skipped, 0);
    assert.ok(error.cause instanceof Su68RecoveryRequiredError);
    assert.match(error.message, /restoration is unverified/i);
    assert.match(error.cause.errors[0].message, /another record changed/);
    assert.match(error.cause.errors[1].message, /Restoration did not reproduce/);
    return true;
  });

  const expected = originalM1Bank();
  expected.writeUInt16LE(editedFixedPress, 8);
  assert.deepEqual(settings, [
    keyEditFrame({ ...baseline.records[0], fixedPress: editedFixedPress }),
    keyEditFrame({ ...baseline.records[1], fixedPress: editedFixedPress }),
    keyEditFrame(baseline.records[1]),
  ]);
  assert.ok(!settings.some(([, data]) => {
    const logical = wire(data.subarray(1), txMask);
    return logical[0] === 8 && logical[1] === 0x31 && logical[4] === 4 && logical[5] === 14;
  }), 'the third selected record must never be sent');
  assert.deepEqual(bank, expected);
  assertEditHandles(fixture, 3);
});

test('cancellation in the deferred send window sends neither edit nor restoration', async () => {
  const fixture = await editFixture();
  const { hid, device, bank, settings, reads, baseline, updated } = fixture;
  const controller = new AbortController();
  const add = device.addEventListener.bind(device);
  device.addEventListener = (type, listener) => {
    add(type, listener);
    if (reads.length === 1) queueMicrotask(() => controller.abort()); // ACK listener installed; native send is queued next.
  };

  const result = applyOwnedSu68Edit(hid, baseline, updated, controller.signal);
  const error = await nextTurnOrResult(result.catch(reason => reason));
  assert.ok(!(error instanceof Su68RecoveryRequiredError), 'a write not invoked must not require recovery');
  assert.equal(error.cause ?? error, controller.signal.reason);
  if (error.cleanupFailures) assert.deepEqual(await error.cleanupFailures, []);
  assert.deepEqual(settings, []);
  assert.deepEqual(reads, [originalM1Bank()]);
  assert.deepEqual(bank, originalM1Bank());
  assertEditHandles(fixture, 1);
});

test('an aborted native setting send blocks recovery and later I/O until send and close settle', async () => {
  const fixture = await editFixture();
  const { hid, device, calls, settings, reads, baseline, updated } = fixture;
  const nativeSend = Promise.withResolvers();
  const sending = Promise.withResolvers();
  const send = device.sendReport.bind(device);
  device.sendReport = async (id, data) => {
    await send(id, data); // The setting takes effect and returns an ACK before the native send settles.
    if (wire(data, txMask)[1] !== 0x31 || wire(data, txMask)[0] !== 8) return;
    sending.resolve();
    await nativeSend.promise;
  };
  const closing = Promise.withResolvers();
  const closeStarted = Promise.withResolvers();
  const close = device.close.bind(device);
  device.close = async () => {
    closeStarted.resolve();
    await closing.promise;
    await close();
  };
  const controller = new AbortController();
  const result = applyOwnedSu68Edit(hid, baseline, updated, controller.signal);
  await Promise.race([sending.promise, result]);
  controller.abort();
  const error = await nextTurnOrResult(result.catch(reason => reason));
  assert.ok(error instanceof Su68RecoveryRequiredError);
  assert.equal(error.baseline, baseline);
  assert.equal(error.errors[0].cause, controller.signal.reason);
  assert.deepEqual(calls, ['open']);
  assert.deepEqual(settings, [editFrame]);
  const signal = new AbortController().signal;
  await assert.rejects(readOwnedSu68Session(hid, signal, baseline), /still in flight/);
  await assert.rejects(applyOwnedSu68Edit(hid, baseline, updated, signal), /still in flight/);
  assert.equal(reads.length, 1);

  const lateFailure = new Error('native send rejected after acknowledgement');
  nativeSend.reject(lateFailure);
  await closeStarted.promise;
  await assert.rejects(readOwnedSu68Session(hid, signal, baseline), /still in flight/);
  closing.resolve();
  assert.deepEqual(await error.errors[0].cleanupFailures, [lateFailure]);
  assert.deepEqual(settings, [editFrame], 'background cleanup must not schedule restoration');
  assertEditHandles(fixture, 1);
  const actual = await readOwnedSu68Session(hid, signal, baseline);
  assert.equal(isSu68SnapshotRestored(actual, baseline), false);
  assert.equal(actual.records[0].fixedPress, editedFixedPress);
});

test('a disconnect event from the edited device fences its pending magnetic write without a retry', async () => {
  const fixture = await editFixture();
  const { hid, device, calls, settings, reads, bank, baseline, updated } = fixture;
  const invoked = Promise.withResolvers();
  const settle = Promise.withResolvers();
  const signal = new AbortController().signal;
  const send = device.sendReport.bind(device);
  device.sendReport = async (id, data) => {
    await send(id, data);
    if (wire(data, txMask)[1] !== 0x31 || wire(data, txMask)[0] !== 8) return;
    invoked.resolve();
    await settle.promise;
  };
  const disconnect = device => hid.dispatchEvent(Object.assign(new Event('disconnect'), { device }));
  const operation = applyOwnedSu68Edit(hid, baseline, updated, signal).catch(error => error);
  await Promise.race([invoked.promise, operation]);
  try {
    disconnect(fakeOwnedHid().device);
    assert.equal(await nextTurnOrResult(operation), pending, 'an unrelated unplug must not cancel the edit');
    disconnect(device);
    const error = await nextTurnOrResult(operation);
    assert.ok(error instanceof Su68RecoveryRequiredError);
    assert.equal(error.baseline, baseline);
    assert.equal(error.errors[0].cause.name, 'NetworkError');
    assert.match(error.errors[0].cause.message, /SU68 disconnected/);
    await assert.rejects(readOwnedSu68Session(hid, signal, baseline), /still in flight/);
    assert.deepEqual(calls, ['open']);
    assert.deepEqual(settings, [editFrame]);
    assert.equal(reads.length, 1);
    settle.resolve();
    assert.deepEqual(await error.errors[0].cleanupFailures, []);
    assertEditHandles(fixture, 1);
  } finally {
    settle.resolve();
  }
  const changed = await readOwnedSu68Session(hid, signal, baseline);
  assert.equal(isSu68SnapshotRestored(changed, baseline), false);
  assert.equal(changed.records[0].fixedPress, editedFixedPress);
  bank.set(baseline.rawBank); // Model the original bytes returning before a separate read.
  const restored = await readOwnedSu68Session(hid, signal, baseline);
  assert.equal(isSu68SnapshotRestored(restored, baseline), true);
  assert.deepEqual(settings, [editFrame], 'reconfirmation must not send settings');
  assertEditHandles(fixture, 3);
});

test('preserves forward verification and close failures without attempting recovery on an unclean handle', async () => {
  const fixture = await editFixture({ alterReadback: corruptFirstReadback });
  const { hid, device, settings, reads, baseline, updated } = fixture;
  const closeFailure = new Error('could not close edited handle');
  const close = device.close.bind(device);
  device.close = async () => {
    await close();
    throw closeFailure;
  };
  await assert.rejects(applyOwnedSu68Edit(hid, baseline, updated, new AbortController().signal), error => {
    assert.ok(error instanceof Su68RecoveryRequiredError);
    assert.equal(error.baseline, baseline);
    const operation = error.errors[0];
    assert.ok(operation instanceof AggregateError);
    assert.match(operation.errors[0].message, /another record changed/);
    assert.equal(operation.errors[1], closeFailure);
    return true;
  });
  assert.deepEqual(settings, [editFrame]);
  assert.equal(reads.length, 2);
  assertEditHandles(fixture, 1);
});

test('the recovery deadline runs from failure and a closing handle cannot trigger late recovery', async t => {
  const fixture = await editFixture({ alterReadback: corruptFirstReadback });
  const { hid, device, settings, reads, baseline, updated } = fixture;
  const closing = Promise.withResolvers();
  const closeStarted = Promise.withResolvers();
  const close = device.close.bind(device);
  device.close = async () => {
    closeStarted.resolve();
    await closing.promise;
    await close();
  };
  const recovery = new AbortController();
  const recoveredFrom = new DOMException('recovery budget elapsed', 'TimeoutError');
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, 'timeout', milliseconds => milliseconds === 15_000 ? recovery.signal : timeout(milliseconds));
  const result = applyOwnedSu68Edit(hid, baseline, updated, new AbortController().signal);
  await Promise.race([closeStarted.promise, result]);
  recovery.abort(recoveredFrom);
  const error = await nextTurnOrResult(result.catch(reason => reason));
  assert.ok(error instanceof Su68RecoveryRequiredError);
  assert.match(error.errors[0].cause.errors[0].message, /another record changed/);
  assert.equal(error.errors[0].cause.errors[1], recoveredFrom);
  closing.resolve();
  assert.deepEqual(await error.errors[0].cleanupFailures, []);
  assert.deepEqual(settings, [editFrame]);
  assert.equal(reads.length, 2);
  assertEditHandles(fixture, 1);
});

test('WebHID aborts on an unpaced burst without acknowledging either frame', async () => {
  const hid = new FakeHid();
  let sends = 0;
  hid.sendReport = async () => {
    sends++;
    const reply = packedReply(0, 1, 1, 4);
    hid.input(reply);
    hid.input(reply);
  };
  await assert.rejects(readJ2w68M1OnOpenHidDevice(hid), /Unexpected or duplicate/);
  assert.equal(sends, 1);
  assert.equal(hid.listeners, 0);
});

test('WebHID rejects a CRC injected during a final HAND instead of carrying it into a later request', async () => {
  const hid = new FakeHid();
  let sends = 0;
  hid.sendReport = async () => {
    sends++;
    hid.input(sends === 1 ? packedReply(0, 1, 1, 4) : input([8, 0, 0xc7]));
  };
  await assert.rejects(readJ2w68M1OnOpenHidDevice(hid), /Unexpected or duplicate/);
  assert.equal(sends, 2);
  assert.equal(hid.listeners, 0);
});

test('rejects malformed INIT replies without acknowledging or advancing', async t => {
  const start = packedReply(0, 1, 1, 4);
  for (const [name, bad] of [
    ['wrong selector', packedReply(0x0f, 1, 1, 4)],
    ['wrong report ID', { ...start, reportId: 5 }],
    ['short report', { ...start, data: new DataView(start.data.buffer, start.data.byteOffset, 19) }],
    ['wrong fragment count', packedReply(0, 0x101, 1, 4)],
    ['out-of-range fragment index', packedReply(0, 1, 0x101, 4)],
    ['wrong final length', packedReply(0, 1, 1, 5)],
  ]) {
    await t.test(name, async () => {
      const expected = [output([8, 0, 0]), ['receive', bad]];
      const session = mockSession(expected);
      await assert.rejects(readJ2w68M1(session.transport, { randomTail: session.randomTail }));
      assert.deepEqual(session.events, expected);
    });
  }
});

test('rejects a duplicate M1 fragment before sending another HAND', async () => {
  const first = m1Replies()[0];
  const expected = [...transcript([...prefix(), [0x19, [first]]]), ['receive', first]];
  const session = mockSession(expected);
  await assert.rejects(readJ2w68M1(session.transport, { randomTail: session.randomTail }));
  assert.deepEqual(session.events, expected);
});

test('rejects an already aborted signal without invoking the transport', async () => {
  const session = mockSession([]);
  const signal = AbortSignal.abort();
  await assert.rejects(readJ2w68M1(session.transport, { signal, randomTail: session.randomTail }), { name: 'AbortError' });
  assert.deepEqual(session.events, []);
});

test('does not send HAND when cancellation races with a valid receive', async () => {
  const controller = new AbortController();
  const expected = [output([8, 0, 0]), ['receive', packedReply(0, 1, 1, 4)]];
  const session = mockSession(expected);
  const receive = session.transport.receive;
  session.transport.receive = async signal => {
    assert.equal(signal?.aborted, false);
    const reply = await receive();
    controller.abort();
    return reply;
  };
  await assert.rejects(
    readJ2w68M1(session.transport, { signal: controller.signal, randomTail: session.randomTail }),
    { name: 'AbortError' },
  );
  assert.deepEqual(session.events, expected);
});

function crcReply(selector, value) {
  const payload = Buffer.alloc(20);
  payload.set([8, 0, selector, 1, 0, 1, 0, 4]);
  payload.writeUInt32LE(value, 8);
  return input(payload);
}

test('reads one configuration page checksum with exactly one request and one reply', async () => {
  for (const [selector, value] of [[0xc1, 0xeaad4c74], [0xc2, 0xe2193c96], [0xc5, 0x54565509], [0xc6, 0xe0dac0b4]]) {
    const expected = [output([8, 0, selector]), ['receive', crcReply(selector, value)]];
    const session = mockSession(expected);
    assert.equal(await readJ2w68PageCrc(session.transport, selector), value);
    assert.deepEqual(session.events, expected);
    assert.equal(session.turns, 0, 'a checksum query must not send a HAND frame');
  }
});

test('rejects a page checksum reply for a different selector or an unexpected layout', async () => {
  for (const reply of [
    crcReply(0xc2, 1),
    input([8, 1, 0xc1, 1, 0, 1, 0, 4, 0, 0, 0, 0]),
    input([8, 0, 0xc1, 1, 0, 1, 0, 8, 0, 0, 0, 0]),
    input([8, 0, 0xc1, 2, 0, 1, 0, 4, 0, 0, 0, 0]),
  ]) {
    const session = mockSession([output([8, 0, 0xc1]), ['receive', reply]]);
    await assert.rejects(readJ2w68PageCrc(session.transport, 0xc1), { name: 'RangeError' });
  }
});

test('refuses page checksum selectors outside the observed read-only set', async () => {
  const session = mockSession([]);
  for (const selector of [0xc7, 0xc8, 0xc9, 0xe1, 0xf2, 0x19]) {
    await assert.rejects(readJ2w68PageCrc(session.transport, selector), { name: 'RangeError' });
  }
  assert.deepEqual(session.events, []);
});

test('reads a whole configuration page with HAND pacing after every fragment', async () => {
  const fragments = [Buffer.from('e2193c960000000000000100', 'hex'),
    Buffer.from('000000000000000000000000', 'hex'), Buffer.from('001122334455', 'hex')];
  const events = [];
  const replies = fragments.map((bytes, index) => {
    const payload = Buffer.alloc(20);
    payload.set([8, 0, 0x04]);
    payload.writeUInt16LE(3, 3);
    payload.writeUInt16LE(index + 1, 5);
    payload[7] = bytes.length;
    payload.set(bytes, 8);
    return input(payload);
  });
  let turn = 0;
  const transport = {
    async send(reportId, data, _signal, expectsReply) {
      events.push(['send', Buffer.from([reportId, ...data]), expectsReply]);
    },
    async receive() { events.push(['receive']); return replies.shift(); },
  };
  const page = await readJ2w68Page(transport, 0x04, { randomTail: () => tail(turn++) });
  assert.equal(page.fragments, 3);
  assert.deepEqual([...page.bytes], [...fragments[0], ...fragments[1], ...fragments[2]]);
  assert.deepEqual(events.map(([kind, , expects]) => `${kind}:${expects}`),
    ['send:true', 'receive:undefined', 'send:true', 'receive:undefined', 'send:true', 'receive:undefined', 'send:false']);
  assert.deepEqual(events[0][1], Buffer.from([4, ...wire([8, 0, 0x04], txMask)]));
});

test('rejects page selectors that carry write, save, commit, or end meanings', async () => {
  const session = mockSession([]);
  for (const selector of [0xc7, 0xc8, 0xc9, 0xe1, 0xe2, 0xf2, 0xfe, 0x40]) {
    await assert.rejects(readJ2w68Page(session.transport, selector, { randomTail: session.randomTail }),
      { name: 'RangeError' });
  }
  assert.deepEqual(session.events, []);
});

test('rejects a page fragment delivered out of order', async () => {
  const payload = Buffer.alloc(20);
  payload.set([8, 0, 0x05, 2, 0, 2, 0, 4, 1, 2, 3, 4]);
  const session = mockSession([output([8, 0, 0x05]), ['receive', input(payload)]]);
  await assert.rejects(readJ2w68Page(session.transport, 0x05, { randomTail: session.randomTail }),
    { name: 'RangeError' });
});

test('reconstructs the witnessed 18-byte page 0x11 candidate from twelve bytes per fragment', async () => {
  const first = Buffer.from('0102030405060708090a0b0c', 'hex');
  const final = Buffer.from('1112131415161718191a1b1c', 'hex');
  const replies = [packedReply(0x11, 2, 1, 6, first), packedReply(0x11, 2, 2, 6, final)];
  const session = mockSession(transcript([[0x11, replies]]));
  const page = await readJ2w68Page(session.transport, 0x11, { randomTail: session.randomTail });
  assert.equal(page.fragments, 2);
  assert.deepEqual([...page.bytes], [...first.subarray(0, 6), ...final.subarray(0, 6)]);
  assert.equal(page.candidateFullBytes.length, 18);
  assert.deepEqual([...page.candidateFullBytes], [...first, ...final.subarray(0, 6)]);
});

test('reads device settings from all fourteen DEV_INIT bytes without sending a layer selector', async () => {
  const configuration = Buffer.from('052302455681001701477801ab00', 'hex');
  const replies = [packedReply(1, 2, 1, 2, configuration.subarray(0, 12)), packedReply(1, 2, 2, 2, configuration.subarray(12))];
  const session = mockSession(transcript([[1, replies]]));
  const page = await readJ2w68Page(session.transport, 1, { randomTail: session.randomTail });
  assert.deepEqual(page.bytes, Uint8Array.of(5, 0x23, 0xab, 0));
  assert.deepEqual(page.candidateFullBytes, Uint8Array.from(configuration));
  assert.deepEqual(readJ2w68DeviceConfig(page.candidateFullBytes), {
    transportMode: 0x23, programming: 2, performanceMode: 0x45, comboFlag: 0x56,
    windowsKeyLock: 0x81, wirelessSleep: 0, sleepDelay: 23, fastSleep: 1,
    fastSleepDelay: 71, fnAltSwap: 0x78, magnetic: 1, fpsEnhance: 0xab,
  });
  assert.deepEqual(session.events, transcript([[1, replies]]));
  assert.equal(readJ2w68DeviceConfig(page.bytes), null);
  const malformed = mockSession(transcript([[1, [replies[0], packedReply(1, 2, 2, 3, [1, 0, 0xff])]]]));
  const wrongShape = await readJ2w68Page(malformed.transport, 1, { randomTail: malformed.randomTail });
  assert.equal(wrongShape.candidateFullBytes, null);
  assert.equal(readJ2w68DeviceConfig(wrongShape.candidateFullBytes), null);
});

test('reconstructs the witnessed 218-byte page 0x06 candidate without changing the advertised projection', async () => {
  const payloads = Array.from({ length: 19 }, (_, index) =>
    Array.from({ length: 12 }, (_, offset) => index * 12 + offset + 1));
  const replies = payloads.map((payload, index) => packedReply(0x06, 19, index + 1, 2, payload));
  const session = mockSession(transcript([[0x06, replies]]));
  const page = await readJ2w68Page(session.transport, 0x06, { randomTail: session.randomTail });
  assert.equal(page.fragments, 19);
  assert.equal(page.bytes.length, 38);
  assert.deepEqual([...page.bytes], payloads.flatMap(payload => payload.slice(0, 2)));
  assert.equal(page.candidateFullBytes.length, 218);
  assert.deepEqual([...page.candidateFullBytes], [...payloads.slice(0, 18).flat(), ...payloads[18].slice(0, 2)]);
});

test('reads the measured five-byte wireless page without a setting command', async () => {
  const bytes = Uint8Array.of(4, 9, 0xcd, 0x20, 0xab);
  for (const advertised of [5, 4]) {
    const replies = [packedReply(0x0f, 1, 1, advertised, bytes)];
    const expected = transcript([[0x0f, replies]]);
    const session = mockSession(expected);
    const result = await readJ2w68Page(session.transport, 0x0f, { randomTail: session.randomTail });
    assert.deepEqual(result.candidateFullBytes, advertised === 5 ? bytes : null);
    assert.deepEqual(session.events, expected);
  }
});

test('retains all nonfinal bytes for the measured auxiliary lighting pages', async () => {
  for (const [selector, count, length, totalBytes] of [[0x07, 63, 6, 750], [0x08, 51, 12, 612], [0x09, 9, 10, 106]]) {
    const payloads = Array.from({ length: count }, (_, i) =>
      Array.from({ length: 12 }, (_, offset) => (i * 12 + offset) % 251));
    const replies = payloads.map((payload, i) => packedReply(selector, count, i + 1, length, payload));
    const expected = transcript([[selector, replies]]);
    const session = mockSession(expected);
    const page = await readJ2w68Page(session.transport, selector, { randomTail: session.randomTail });
    assert.deepEqual(page.bytes, Uint8Array.from(payloads.flatMap(payload => payload.slice(0, length))));
    assert.deepEqual(page.candidateFullBytes, Uint8Array.from(payloads.flat().slice(0, totalBytes)));
    assert.deepEqual(session.events, expected);
  }
});

test('rejects page fragments whose advertised length is outside one to twelve bytes', async () => {
  for (const length of [0, 13]) {
    const session = mockSession([output([8, 0, 0x05]), ['receive', packedReply(0x05, 1, 1, length, [1, 2, 3])]]);
    await assert.rejects(readJ2w68Page(session.transport, 0x05, { randomTail: session.randomTail }),
      { name: 'RangeError' });
  }
});

test('rejects a page stream whose later reply changes the advertised total', async () => {
  const replies = [packedReply(0x05, 2, 1, 4, [1, 2, 3, 4]), packedReply(0x05, 3, 2, 4, [5, 6, 7, 8])];
  const session = mockSession(transcript([[0x05, replies]]));
  await assert.rejects(readJ2w68Page(session.transport, 0x05, { randomTail: session.randomTail }),
    { name: 'RangeError' });
});

test('leaves the candidate unset for a generic page stream', async () => {
  const replies = [
    packedReply(0x05, 2, 1, 6, Buffer.from('0102030405060708090a0b0c', 'hex')),
    packedReply(0x05, 2, 2, 6, Buffer.from('1112131415161718191a1b1c', 'hex')),
  ];
  const session = mockSession(transcript([[0x05, replies]]));
  const page = await readJ2w68Page(session.transport, 0x05, { randomTail: session.randomTail });
  assert.equal(page.bytes.length, 12);
  assert.equal(page.candidateFullBytes, null);
});

test('leaves the candidate unset when a witnessed selector differs in shape', async () => {
  const cases = [
    [0x11, [packedReply(0x11, 2, 1, 8, Buffer.alloc(12, 1)), packedReply(0x11, 2, 2, 6, Buffer.alloc(12, 2))]],
    [0x02, [packedReply(0x02, 2, 1, 8, Buffer.alloc(12, 3)), packedReply(0x02, 2, 2, 8, Buffer.alloc(12, 4))]],
    [0x13, Array.from({ length: 401 }, (_, index) =>
      packedReply(0x13, 401, index + 1, index === 400 ? 7 : 8, Buffer.alloc(12, index)))],
    [0x06, [packedReply(0x06, 1, 1, 2, Buffer.alloc(12, 1))]],
    [0x06, Array.from({ length: 19 }, (_, index) =>
      packedReply(0x06, 19, index + 1, index === 18 ? 3 : 2, Buffer.alloc(12, index)))],
  ];
  for (const [selector, replies] of cases) {
    const session = mockSession(transcript([[selector, replies]]));
    const page = await readJ2w68Page(session.transport, selector, { randomTail: session.randomTail });
    assert.equal(page.candidateFullBytes, null);
  }
});

test('exposes the 401-fragment candidate while keeping the advertised projection', async () => {
  const count = 401;
  const replies = Array.from({ length: count }, (_, index) => {
    const payload = Array.from({ length: 12 }, (_, offset) => (index * 12 + offset) & 0xff);
    return packedReply(0x13, count, index + 1, 8, payload);
  });
  const session = mockSession(transcript([[0x13, replies]]));
  const page = await readJ2w68Page(session.transport, 0x13, { randomTail: session.randomTail });
  assert.equal(page.fragments, count);
  assert.equal(page.bytes.length, count * 8);
  assert.deepEqual([...page.bytes.subarray(0, 16)], [...Array(8).keys(), 12, 13, 14, 15, 16, 17, 18, 19]);
  assert.equal(page.candidateFullBytes.length, (count - 1) * 12 + 8);
  assert.deepEqual([...page.candidateFullBytes.subarray(0, 24)], Array.from({ length: 24 }, (_, index) => index));
  const finalOffset = (count - 1) * 12;
  const finalPayload = Array.from({ length: 8 }, (_, offset) => (finalOffset + offset) & 0xff);
  assert.deepEqual([...page.candidateFullBytes.subarray(finalOffset)], finalPayload);
  assert.deepEqual([...page.bytes.subarray((count - 1) * 8)], finalPayload);
});

test('encodes a remap session with the captured payload positions', async () => {
  const frames = encodeJ2w68RemapSession({ keyIndex: 5, row: 3, column: 7, mode: 1 });
  assert.equal(frames.length, 3);
  assert.deepEqual([...frames[0].data], [...wire([8, 0xe1], txMask)]);
  assert.deepEqual([...frames[2].data], [...wire([8, 0xe2], txMask)]);
  const payload = frames[1].data;
  assert.equal(payload.length, 20);
  const logical = payload.map((byte, index) => byte ^ txMask[index]);
  assert.deepEqual([...logical.slice(0, 3)], [0x08, 0x03, 0x01]);
  assert.equal(logical[7], 5, 'key index at payload byte 4');
  assert.equal(logical[10], 3, 'target row at payload byte 7');
  assert.equal(logical[11], 7, 'target column at payload byte 8');
  assert.equal(logical[16], 1, 'mode at payload byte 13');
  const rest = [...logical.slice(3, 20)].filter((_, index) => ![4, 7, 8, 13].includes(index));
  assert.deepEqual(rest, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
});

test('matches the stock 5 to G payload byte for byte', async () => {
  const [, record] = encodeJ2w68RemapSession({ keyIndex: 5, row: 3, column: 5, mode: 1 });
  const logical = record.data.map((byte, index) => byte ^ txMask[index]);
  assert.deepEqual([...logical.slice(3, 20)],
    [0, 0, 0, 0, 5, 0, 0, 3, 5, 0, 0, 0, 0, 1, 0, 0, 0]);
});

test('requires the measured key/page pair and rejects collateral changes', () => {
  const before = new Uint8Array(3208);
  const after = new Uint8Array(3208);
  // Key 5 keeps its pair at 225/226 and key 21 at 909/910: the layout is packed.
  before[225] = 1; before[226] = 5;
  after[225] = 3; after[226] = 7;
  assert.deepEqual(remapPageDiff(before, after), [225, 226]);
  const binding = { keyIndex: 5, row: 3, column: 7, mode: 1 };
  after[0] = 7; // token changes do not confirm or invalidate a binding
  assert.equal(readRemapWrite(before, after, binding, 0x13).applied, true);
  assert.equal(readRemapWrite(before, after, { ...binding, keyIndex: 6 }, 0x02).applied, false);
  assert.equal(readRemapWrite(before, after, binding, 0x19).applied, false);
  after[937] = 1;
  assert.equal(readRemapWrite(before, after, binding, 0x13).applied, false);
  assert.equal(readRemapWrite(before, before, binding, 0x13).applied, false);
});

test('matching values in unrelated fields do not confirm a programming write', () => {
  const before = new Uint8Array(3208);
  const after = before.slice();
  after[400] = 4;
  assert.equal(readDksWrite(before, after, 4, 20).applied, false);
  after[400] = 3;
  assert.equal(readTypeWrite(before, after, [3]).applied, false);
  before[220] = after[220] = 4;
  after[400] = 1;
  assert.equal(readAssignmentClear(before, after).applied, false);
  const modeBefore = new Uint8Array(4808);
  const modeAfter = modeBefore.slice();
  modeAfter[1992] = modeAfter[2120] = 5;
  modeAfter[400] = 5;
  assert.equal(readModeWrite(modeBefore, modeAfter, 'snap').applied, false);
});

test('rejects a preset change accompanied by another change or a shorter read', () => {
  const before = Uint8Array.of(1, 2, 3);
  assert.equal(readLightWrite(before, Uint8Array.of(8, 2, 4), 8).applied, false);
  assert.equal(readLightWrite(before, Uint8Array.of(8, 2), 8).applied, false);
});

test('rejects remap records outside the captured ranges', async () => {
  // Column 0 is accepted: the stock panel uses it for a modifier slot, and key 5
  // bound to row 4, column 0 sent a left-Shift modifier byte when pressed.
  for (const bad of [{ keyIndex: 70, row: 3, column: 7, mode: 1 }, { keyIndex: 5, row: 0, column: 7, mode: 1 },
    { keyIndex: 5, row: 6, column: 7, mode: 1 }, { keyIndex: 5, row: 3, column: 16, mode: 1 },
    { keyIndex: 5, row: 3, column: 7, mode: 2 }]) {
    assert.throws(() => encodeJ2w68RemapSession(bad), { name: 'RangeError' });
  }
});

const m2SpaceOffset = (4 * 15 + 5) * 14;
const m2SpaceReceiptHex = '00ca00000000000000000000ff00000801001900';
const m2SpaceRecord = {
  row: 4, column: 5, rtFlag: 1, rtHead: 150, rtPress: 320, rtRelease: 260,
  fixedPress: 180, fixedRelease: 30, fixedDead: 0,
};

function originalM2Bank(head = 149) {
  const raw = Buffer.alloc(1052);
  raw[m2SpaceOffset] = 1;
  raw[m2SpaceOffset + 1] = 0x99;
  [head, 320, 260, 180, 30, 0]
    .forEach((value, index) => raw.writeUInt16LE(value, m2SpaceOffset + 2 + index * 2));
  return raw;
}

function m2SpaceFrame(head) {
  const payload = Buffer.alloc(20);
  payload.set([8, 0x31, 1, 1, 4, 5, 1]);
  [head, 320, 260, 180, 30, 0].forEach((value, index) => payload.writeUInt16LE(value, 7 + index * 2));
  return output(payload);
}

// Baseline is a full active-M2 read: the startup prefix reports layer 1, then
// the stock reader repeats M1 before the 0xc8/0x1a M2 transfer.
async function m2HeadFixture({
  head = 149, activeLayer = 1, receiptHex = m2SpaceReceiptHex,
  alterReadback = () => {}, alterContext = () => {}, failRead = () => false,
} = {}) {
  const bank = originalM2Bank(head);
  let takingBaseline = true;
  const settings = [];
  const reads = [];
  let expected;
  const { hid, device, calls } = fakeOwnedHid({
    open: async () => { expected = undefined; },
    close: async () => { assert.equal(expected?.length ?? 0, 0, 'Incomplete stock read'); },
  });
  device.sendReport = async (id, data) => {
    assert.equal(device.opened, true);
    assert.equal(id, 4);
    assert.equal(data.byteLength, 20);
    const payload = wire(data, txMask);
    const sent = ['send', Buffer.from([id, ...data])];
    if (payload[0] === 8 && payload[1] === 0x31) {
      settings.push(sent);
      assert.equal(expected, undefined, 'The preflight transcript must finish before a setting report');
      assert.deepEqual([...payload.subarray(2, 4)], [1, 1], 'the head edit must target layer 1');
      assert.deepEqual([...payload.subarray(4, 6)], [4, 5]);
      bank[m2SpaceOffset] = payload[6];
      payload.copy(bank, m2SpaceOffset + 2, 7, 19);
      device.input(input(Buffer.from(receiptHex, 'hex')));
      return;
    }
    if (!expected) {
      const readIndex = reads.length;
      if (failRead(readIndex)) throw new Error(`read ${readIndex} failed`);
      const replyBank = Buffer.from(bank);
      alterReadback(replyBank, settings.length);
      const m1 = originalM1Bank();
      const m3 = Buffer.alloc(1052, 0x37);
      const config = Buffer.alloc(14);
      config[11] = typeof activeLayer === 'function' ? activeLayer(settings.length, readIndex) : activeLayer;
      alterContext({ m1, m3, config }, settings.length);
      const startup = prefix();
      startup[2] = [0x01, [packedReply(0x01, 2, 1, 2, config.subarray(0, 12)),
        packedReply(0x01, 2, 2, 2, config.subarray(12))]];
      expected = transcript([
        ...startup,
        [0x19, bankReplies(0x19, m1)],
        [0xc8, [bankCrcReply(0xc8)]],
        [0x1a, bankReplies(0x1a, replyBank)],
        ...(takingBaseline ? [] : [[0xc9, [bankCrcReply(0xc9)]], [0x1b, bankReplies(0x1b, m3)]]),
      ]);
      reads.push(replyBank);
    }
    const next = expected.shift();
    assert.equal(next?.[0], 'send');
    if (next[1][1] === (4 ^ txMask[0])) assert.equal(payload[0], 4); // HAND tail is random.
    else assert.deepEqual(sent, next);
    if (expected[0]?.[0] === 'receive') device.input(expected.shift()[1]);
    if (expected.length === 0) expected = undefined;
  };
  const baseline = await readOwnedSu68Session(hid, new AbortController().signal, undefined, { bank: 2 });
  takingBaseline = false;
  calls.length = 0;
  reads.length = 0;
  return { hid, device, calls, bank, settings, reads, baseline };
}

test('crosses each witnessed active-M2 SPACE state with the exact layer-1 frame bracketed by complete reads of all three banks', async () => {
  for (const [head, target] of [[149, 150], [150, 149]]) {
    const fixture = await m2HeadFixture({ head });
    const { hid, bank, settings, reads, baseline } = fixture;
    const snapshot = await applyOwnedSu68M2SpaceHead(hid, baseline, target, new AbortController().signal);

    assert.deepEqual(settings, [m2SpaceFrame(target)]);
    assert.deepEqual(reads, [originalM2Bank(head), originalM2Bank(target)]);
    assert.deepEqual(bank, originalM2Bank(target));
    assert.deepEqual(Buffer.from(snapshot.rawBank), originalM2Bank(target));
    assert.equal(snapshot.bank, 2);
    assert.equal(snapshot.activeMagneticLayer, 1);
    assert.deepEqual(snapshot.records.find(r => r.row === 4 && r.column === 5), { ...m2SpaceRecord, rtHead: target });
    assertEditHandles(fixture, 1);
  }
});

test('keeps the second M2 head hop on the bound device without reselecting HID', async () => {
  const fixture = await m2HeadFixture({ head: 149 });
  const { hid, bank, settings, reads } = fixture;
  const signal = new AbortController().signal;
  const first = await applyOwnedSu68M2SpaceHead(hid, fixture.baseline, 150, signal);
  fixture.calls.length = 0;
  settings.length = 0;
  reads.length = 0;
  hid.getDevices = async () => assert.fail('The bound device must be reused');

  const second = await applyOwnedSu68M2SpaceHead(hid, first, 149, signal);
  assert.deepEqual(settings, [m2SpaceFrame(149)]);
  assert.deepEqual(bank, originalM2Bank(149));
  assert.deepEqual(Buffer.from(second.rawBank), originalM2Bank(149));
  assertEditHandles(fixture, 1);
});

test('accepts the exact M2 receipt only on layer 1 and never mixes it with the M1 shapes', async () => {
  const signal = new AbortController().signal;
  const sends = [];
  const hid = new FakeHid();
  hid.sendReport = async (id, data) => {
    sends.push([id, Buffer.from(data)]);
    hid.input(input(Buffer.from(m2SpaceReceiptHex, 'hex')));
  };
  await writeJ2w68KeyOnOpenHidDevice(hid, m2SpaceRecord, signal, undefined, 1);
  assert.deepEqual([sends[0][0], ...sends[0][1]], [4, ...m2SpaceFrame(150)[1].subarray(1)]);
  assert.equal(sends[0][1].byteLength, 20);
  assert.equal(hid.listeners, 0);

  for (const ackHex of [keyEditAckHex, capturedKeyEditAckHex]) {
    const wrong = new FakeHid();
    wrong.sendReport = async () => wrong.input(input(Buffer.from(ackHex, 'hex')));
    await assert.rejects(writeJ2w68KeyOnOpenHidDevice(wrong, m2SpaceRecord, signal, undefined, 1),
      /Unexpected acknowledgement for SU68 key edit/);
    assert.equal(wrong.listeners, 0);
  }

  const m1WithM2Receipt = new FakeHid();
  m1WithM2Receipt.sendReport = async () => m1WithM2Receipt.input(input(Buffer.from(m2SpaceReceiptHex, 'hex')));
  await assert.rejects(writeJ2w68KeyOnOpenHidDevice(m1WithM2Receipt, ackRecord, signal),
    /Unexpected acknowledgement for SU68 key edit/);
  assert.equal(m1WithM2Receipt.listeners, 0);
});

test('rejects every one-byte near miss of the M2 receipt on layer 1', async () => {
  const captured = Buffer.from(m2SpaceReceiptHex, 'hex');
  assert.equal(captured.length, 20);
  for (let index = 0; index < captured.length; index++) {
    const nearMiss = Buffer.from(captured);
    nearMiss[index] ^= 1;
    const hid = new FakeHid();
    hid.sendReport = async () => hid.input(input(nearMiss));
    await assert.rejects(writeJ2w68KeyOnOpenHidDevice(hid, m2SpaceRecord, new AbortController().signal, undefined, 1),
      /Unexpected acknowledgement for SU68 key edit/);
    assert.equal(hid.listeners, 0);
  }
});

test('rejects an unrecognized or unchanged M2 SPACE record before any device I/O', async () => {
  const signal = new AbortController().signal;
  const cases = [
    ['unrecognized head', baseline => { findM2Record(baseline).rtHead = 151; }, 150, /not one of the two witnessed states/],
    ['unrecognized fixed press', baseline => { findM2Record(baseline).fixedPress = 181; }, 150, /not one of the two witnessed states/],
    ['unchanged head', () => {}, 149, /already has the requested head/],
  ];
  for (const [name, mutate, target, pattern] of cases) {
    const fixture = await m2HeadFixture({ head: 149 });
    mutate(fixture.baseline);
    fixture.hid.getDevices = async () => assert.fail('Validation must finish before device access');
    await assert.rejects(applyOwnedSu68M2SpaceHead(fixture.hid, fixture.baseline, target, signal), pattern, name);
    assert.deepEqual(fixture.settings, [], name);
    assert.deepEqual(fixture.reads, [], name);
    assertEditHandles(fixture, 0);
  }
});

function findM2Record(snapshot) {
  return snapshot.records.find(record => record.row === 4 && record.column === 5);
}

test('rejects an unbound M2 baseline before any device I/O', async () => {
  const fixture = await m2HeadFixture({ head: 149 });
  fixture.hid.getDevices = async () => assert.fail('The baseline must be bound to a device');
  await assert.rejects(applyOwnedSu68M2SpaceHead(fixture.hid, { ...fixture.baseline }, 150,
    new AbortController().signal), /not bound/);
  assert.deepEqual(fixture.settings, []);
  assert.deepEqual(fixture.reads, []);
  assertEditHandles(fixture, 0);
});

test('rejects a baseline or fresh read that is not active M2 before the setting report', async () => {
  const signal = new AbortController().signal;
  const wrongBank = await m2HeadFixture({ head: 149, activeLayer: 0 });
  wrongBank.hid.getDevices = async () => assert.fail('An inactive M2 baseline must be rejected before device selection');
  await assert.rejects(applyOwnedSu68M2SpaceHead(wrongBank.hid, wrongBank.baseline, 150, signal),
    /Only the active M2 bank/);
  assert.deepEqual(wrongBank.settings, []);
  assert.deepEqual(wrongBank.reads, []);
  assertEditHandles(wrongBank, 0);

  let activeLayer = 1;
  const switched = await m2HeadFixture({ head: 149, activeLayer: () => activeLayer });
  activeLayer = 0;
  await assert.rejects(applyOwnedSu68M2SpaceHead(switched.hid, switched.baseline, 150, signal),
    /Device state changed/);
  assert.deepEqual(switched.settings, []);
  assert.equal(switched.reads.length, 1);
  assertEditHandles(switched, 1);
});

test('does not write M2 with an out-of-range Programming layer index', async () => {
  const fixture = await m2HeadFixture({ alterContext({ config }) { config[2] = 3; } });
  await assert.rejects(applyOwnedSu68M2SpaceHead(fixture.hid, fixture.baseline, 150,
    new AbortController().signal), /Device state changed/);
  assert.deepEqual(fixture.settings, []);
  assert.equal(fixture.reads.length, 1);
  assertEditHandles(fixture, 1);
});

test('rejects a stale M2 raw bank before sending any setting frame', async () => {
  const fixture = await m2HeadFixture({ head: 149 });
  fixture.bank[1051] ^= 1; // A padding-only difference must still invalidate the draft.
  await assert.rejects(applyOwnedSu68M2SpaceHead(fixture.hid, fixture.baseline, 150,
    new AbortController().signal), /Device state changed/);
  assert.deepEqual(fixture.settings, []);
  assert.deepEqual(fixture.reads, [fixture.bank]);
  assertEditHandles(fixture, 1);
});

test('reports a changed M2 state after collateral readback without retrying or restoring', async () => {
  const fixture = await m2HeadFixture({ head: 149, alterReadback(raw, settingCount) {
    if (settingCount === 1) raw[1051] ^= 1;
  } });
  await assert.rejects(applyOwnedSu68M2SpaceHead(fixture.hid, fixture.baseline, 150,
    new AbortController().signal), error => {
    assert.ok(!(error instanceof Su68RecoveryRequiredError));
    assert.equal(error.message, 'The M2 write was not confirmed; settings may have changed and nothing was restored.');
    assert.match(error.cause.message, /did not read back exactly/);
    return true;
  });
  assert.deepEqual(fixture.settings, [m2SpaceFrame(150)], 'no second setting report may be sent');
  assert.equal(fixture.reads.length, 2);
  assertEditHandles(fixture, 1);
});

test('rejects M2 verification when non-target banks or DEV_INIT drift', async t => {
  for (const [key, offset, expected] of [
    ['m1', 1, /Non-target magnetic bank M1/], ['m3', 1051, /Non-target magnetic bank M3/],
    ['config', 2, /DEV_INIT changed/], ['config', 11, /DEV_INIT changed/], ['config', 13, /DEV_INIT changed/],
  ]) {
    await t.test(`${key} byte ${offset}`, async () => {
      const fixture = await m2HeadFixture({ alterContext(images, settingCount) {
        if (settingCount === 1) images[key][offset] ^= 1;
      } });
      await assert.rejects(applyOwnedSu68M2SpaceHead(fixture.hid, fixture.baseline, 150,
        new AbortController().signal), error => {
        assert.match(error.message, /settings may have changed and nothing was restored/);
        assert.match(error.cause?.message, expected);
        return true;
      });
      assert.deepEqual(fixture.settings, [m2SpaceFrame(150)]);
      assert.equal(fixture.reads.length, 2);
      assertEditHandles(fixture, 1);
    });
  }
});

test('reports a failed M2 post-read exactly once without a second setter', async () => {
  const fixture = await m2HeadFixture({ head: 150, failRead: readIndex => readIndex === 1 });
  await assert.rejects(applyOwnedSu68M2SpaceHead(fixture.hid, fixture.baseline, 149,
    new AbortController().signal), error => {
    assert.ok(!(error instanceof Su68RecoveryRequiredError));
    assert.equal(error.message, 'The M2 write was not confirmed; settings may have changed and nothing was restored.');
    assert.match(error.cause.message, /read 1 failed/);
    return true;
  });
  assert.deepEqual(fixture.settings, [m2SpaceFrame(149)]);
  assert.equal(fixture.reads.length, 1);
  assertEditHandles(fixture, 1);
});

test('wraps a rejected M2 receipt but never retries the report', async () => {
  const fixture = await m2HeadFixture({ head: 149, receiptHex: capturedKeyEditAckHex });
  await assert.rejects(applyOwnedSu68M2SpaceHead(fixture.hid, fixture.baseline, 150,
    new AbortController().signal), error => {
    assert.ok(!(error instanceof Su68RecoveryRequiredError));
    assert.equal(error.message, 'The M2 write was not confirmed; settings may have changed and nothing was restored.');
    assert.match(error.cause.message, /Unexpected acknowledgement for SU68 key edit/);
    return true;
  });
  assert.deepEqual(fixture.settings, [m2SpaceFrame(150)]);
  assert.equal(fixture.reads.length, 1);
  assertEditHandles(fixture, 1);
});

function fpsPageReplies(selector, bytes, count, length) {
  return Array.from({ length: count }, (_, i) =>
    packedReply(selector, count, i + 1, length, bytes.subarray(i * 12, (i + 1) * 12)));
}

const fpsBefore = encodeJ2w68FpsSpeedFrame(10000).payload;
const fpsAfter = encodeJ2w68FpsSpeedFrame(10426);
const fpsZones = Buffer.from('ffffffff000101010001400100010a070850', 'hex');
const fpsRead = bytes => [0x06, fpsPageReplies(0x06, bytes, 19, 2)];
const fpsZoneRead = [0x11, fpsPageReplies(0x11, fpsZones, 2, 6)];

test('binds the verified FPS page to one device and replaces it with the actual readback', async () => {
  const fixture = fakeOwnedHid();
  const { device, hid, calls } = fixture;
  const signal = new AbortController().signal;
  const expected = attachTranscript(device, transcript([fpsRead(fpsBefore)]));
  const page = await readOwnedSu68Page(hid, signal, 0x06);
  assert.equal(expected.length, 0);
  await assert.rejects(writeOwnedSu68FpsSpeed(hid, signal, 10426, { ...page }), /Read page 0x6/);
  const other = fakeOwnedHid();
  await assert.rejects(writeOwnedSu68FpsSpeed(other.hid, signal, 10426, page), /Read page 0x6/);
  assert.deepEqual(calls, ['open', 'close']);
  assert.deepEqual(other.calls, []);

  hid.getDevices = async () => assert.fail('The action must reuse the bound device');
  const writeExpected = attachTranscript(device, [
    ...transcript([fpsRead(fpsBefore), fpsZoneRead]),
    ['send', Buffer.from([fpsAfter.frame.reportId, ...fpsAfter.frame.data])],
    ...transcript([fpsRead(fpsAfter.payload), fpsZoneRead]),
  ]);
  const result = await writeOwnedSu68FpsSpeed(hid, signal, 10426, page);
  assert.equal(writeExpected.length, 0);
  assert.deepEqual(result.page.candidateFullBytes, fpsAfter.payload);
  await assert.rejects(writeOwnedSu68FpsSpeed(hid, signal, 10000, page), /Read page 0x6/);
  hid.dispatchEvent(Object.assign(new Event('disconnect'), { device }));
  await assert.rejects(writeOwnedSu68FpsSpeed(hid, signal, 10000, result.page), /Read page 0x6/);
  assert.deepEqual(calls, ['open', 'close', 'open', 'close']);
});

test('a superseded FPS read or mutated page cannot authorize a report', async () => {
  const { device, hid, calls } = fakeOwnedHid();
  const signal = new AbortController().signal;
  attachTranscript(device, transcript([fpsRead(fpsBefore), fpsRead(fpsBefore)]));
  const first = await readOwnedSu68Page(hid, signal, 0x06);
  const next = await readOwnedSu68Page(hid, signal, 0x06);
  await assert.rejects(writeOwnedSu68FpsSpeed(hid, signal, 10426, first), /Read page 0x6/);
  next.candidateFullBytes[1] ^= 1;
  await assert.rejects(writeOwnedSu68FpsSpeed(hid, signal, 10426, next), /bound FPS page has changed/);
  assert.deepEqual(calls, ['open', 'close', 'open', 'close']);
});

test('a pre-send abort opens no handle and sends no M2 report', async () => {
  const fixture = await m2HeadFixture({ head: 149 });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(applyOwnedSu68M2SpaceHead(fixture.hid, fixture.baseline, 150, controller.signal),
    { name: 'AbortError' });
  assert.deepEqual(fixture.settings, []);
  assert.deepEqual(fixture.reads, []);
  assertEditHandles(fixture, 0);
});
