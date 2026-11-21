import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import {
  applyOwnedSu68Edit, isSu68SnapshotRestored, readOwnedSu68Session, Su68RecoveryRequiredError,
} from '../demo/src/liveReadSession.ts';
import { readJ2w68M1, readJ2w68Page, readJ2w68PageCrc } from '../tools/read_j2w68.ts';
import { encodeJ2w68RemapSession, readAssignmentClear, readDksWrite, readLightWrite, readModeWrite, readRemapWrite, readTypeWrite, remapPageDiff } from '../tools/encode_j2w68_remap.ts';
import { readJ2w68M1OnOpenHidDevice } from '../tools/read_j2w68_webhid.ts';

const rxMask = Buffer.from('6a6d64663f2ef0430a41ea8f2bfce0e7d5527ba5', 'hex');
const txMask = Buffer.from('8e96ce6af272994858612758e89a7f0195eeed2f', 'hex');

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

function m1Replies(raw = originalM1Bank()) {
  return Array.from({ length: 88 }, (_, index) =>
    packedReply(0x19, 88, index + 1, 8, raw.subarray(index * 12, (index + 1) * 12)));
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

function attachM1Transcript(hid) {
  const expected = transcript([...prefix(), [0x19, m1Replies()]]);
  hid.sendReport = async (id, payload) => {
    const [operation, expectedWire] = expected.shift();
    assert.equal(operation, 'send');
    assert.equal(id, 4);
    assert.equal(payload.byteLength, 20);
    if (expectedWire[1] === (4 ^ txMask[0])) assert.equal(payload[0], expectedWire[1]);
    else assert.deepEqual(Buffer.from([id, ...payload]), expectedWire);
    if (expected[0]?.[0] === 'receive') hid.input(expected.shift()[1]);
  };
  return expected;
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

async function editFixture({ activeLayer = 0, alterReadback = () => {} } = {}) {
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
      device.input(input(Buffer.from('00c900000000000000000000ff00000000000000', 'hex')));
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

function corruptFirstReadback(raw, settingCount) {
  if (settingCount === 1) raw[1038] ^= 1; // rtHead of the last record, not the edited one.
}

function assertEditHandles({ calls, device }, count) {
  assert.deepEqual(calls, Array.from({ length: count }, () => ['open', 'close']).flat());
  assert.equal(device.opened, false);
  assert.equal(device.listeners, 0);
}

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
  const origin = await editFixture();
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
  after[400] = 5;
  assert.equal(readModeWrite(before, after, 'snap').applied, false);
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
