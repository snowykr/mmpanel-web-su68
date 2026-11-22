import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import {
  readOwnedSu68Layer1Macro, readOwnedSu68Page, readOwnedSu68Session,
} from '../demo/src/liveReadSession.ts';
import { su68Matrix } from '../demo/src/su68Matrix.ts';
import { readJ2w68M1, readJ2w68Page, readJ2w68PageCrc } from '../tools/read_j2w68.ts';
import { readJ2w68ComboBaseline, readJ2w68DeviceConfig } from '../tools/decode_j2w68.ts';
import { encodeJ2w68FpsSpeedFrame, encodeJ2w68RemapSession, readAssignmentClear, readDksWrite, readLightWrite, readModeWrite, readRemapWrite, readTypeWrite, remapPageDiff } from '../tools/encode_j2w68_remap.ts';
import { readJ2w68M1OnOpenHidDevice, readJ2w68PageOnOpenHidDevice } from '../tools/read_j2w68_webhid.ts';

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


function findM2Record(snapshot) {
  return snapshot.records.find(record => record.row === 4 && record.column === 5);
}


function fpsPageReplies(selector, bytes, count, length) {
  return Array.from({ length: count }, (_, i) =>
    packedReply(selector, count, i + 1, length, bytes.subarray(i * 12, (i + 1) * 12)));
}

const fpsBefore = encodeJ2w68FpsSpeedFrame(10000).payload;
const fpsAfter = encodeJ2w68FpsSpeedFrame(10426);
const fpsZones = Buffer.from('ffffffff000101010001400100010a070850', 'hex');
const fpsRead = bytes => [0x06, fpsPageReplies(0x06, bytes, 19, 2)];
const fpsZoneRead = [0x11, fpsPageReplies(0x11, fpsZones, 2, 6)];


