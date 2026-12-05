import assert from 'node:assert/strict';
import test from 'node:test';
import { assembleJ2w68Bank, decodeJ2w68Input } from '../../protocol/decode_j2w68.ts';
import { readJ2w68M1, readJ2w68Version } from '../../protocol/read_j2w68.ts';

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

function prefix(crcSelector) {
  const packed = [[0x00, 1, 4], [0x0f, 1, 5], [0x01, 2, 2], [0x11, 2, 6], [0x18, 38, 6]];
  return [
    ...packed.map(([selector, count, length]) => [
      selector,
      Array.from({ length: count }, (_, index) => packedReply(selector, count, index + 1, length, [])),
    ]),
    [crcSelector, [input([8, 0, crcSelector, 0, 0, 0, 0, 0, 0x78, 0x56, 0x34, 0xf2])]],
  ];
}

function bankReplies(selector, raw) {
  return Array.from({ length: 88 }, (_, index) =>
    packedReply(selector, 88, index + 1, 8, raw.subarray(index * 12, (index + 1) * 12)));
}

const tail = turn => Uint8Array.from({ length: 19 }, (_, index) => (turn * 23 + index * 11) & 0xff);

function transcript(stages) {
  let turn = 0;
  return stages.flatMap(([selector, replies]) => [
    { kind: 'send', wire: Buffer.from([4, ...wire([8, 0, selector], txMask)]) },
    ...replies.flatMap(reply => [
      { kind: 'receive', reply },
      { kind: 'send', wire: Buffer.from([4, ...wire([4, ...tail(turn++)], txMask)]) },
    ]),
  ]);
}

function mockSession(expected) {
  const replies = expected.filter(entry => entry.kind === 'receive').map(entry => entry.reply);
  const events = [];
  let turns = 0;
  return {
    events,
    get turns() { return turns; },
    transport: {
      async send(reportId, data) {
        events.push({ kind: 'send', wire: Buffer.from([reportId, ...data]) });
      },
      async receive() {
        const reply = replies.shift();
        events.push({ kind: 'receive', reply });
        assert.ok(reply, 'Reader requested an extra reply');
        return reply;
      },
    },
    randomTail: () => tail(turns++),
  };
}

function bankOf(selector) {
  const raw = Buffer.alloc(1052);
  raw.set([1, 0x99, 0x34, 0x12, 0x78, 0x56, 0xbc, 0x9a, 0xf0, 0xde, 0x57, 0x13, 0x68, 0x24]);
  raw.writeUInt16LE(selector, 2);
  return raw;
}

test('reads M2 after the M1 exchange, matching the stock bank order', async () => {
  const expected = transcript([
    ...prefix(0xc7), [0x19, bankReplies(0x19, bankOf(0x19))],
    [0xc8, [input([8, 0, 0xc8, 0, 0, 0, 0, 0, 0x78, 0x56, 0x34, 0xf2])]],
    [0x1a, bankReplies(0x1a, bankOf(0x1a))],
  ]);
  const session = mockSession(expected);
  const snapshot = await readJ2w68M1(session.transport, { randomTail: session.randomTail, bank: 2 });

  assert.deepEqual(session.events, expected);
  assert.equal(snapshot.bank, 2);
  assert.equal(snapshot.crc, 0xf2345678);
  assert.equal(snapshot.records.length, 75);
  assert.equal(snapshot.rawBank.length, 1052);
  assert.deepEqual([...snapshot.rawBank.subarray(2, 4)], [0x1a, 0x00]);
  assert.equal(snapshot.records.length * 14, 1050);
});

test('reads M3 with the bank-3 selectors and reports the requested bank', async () => {
  const expected = transcript([
    ...prefix(0xc7), [0x19, bankReplies(0x19, bankOf(0x19))],
    [0xc8, [input([8, 0, 0xc8, 0, 0, 0, 0, 0, 0x78, 0x56, 0x34, 0xf2])]],
    [0x1a, bankReplies(0x1a, bankOf(0x1a))],
    [0xc9, [input([8, 0, 0xc9, 0, 0, 0, 0, 0, 0x78, 0x56, 0x34, 0xf2])]],
    [0x1b, bankReplies(0x1b, bankOf(0x1b))],
  ]);
  const session = mockSession(expected);
  const snapshot = await readJ2w68M1(session.transport, { randomTail: session.randomTail, bank: 3 });
  assert.deepEqual(session.events, expected);
  assert.equal(snapshot.bank, 3);
});

test('rejects a nonfinal length mismatch before acknowledging or advancing the magnetic read', async t => {
  for (const [selector, replies, damagedIndex, advertised] of [
    [0x01, prefix(0xc7)[2][1], 0, 12],
    [0x19, bankReplies(0x19, bankOf(0x19)), 0, 12],
    [0x19, bankReplies(0x19, bankOf(0x19)), 42, 0],
  ]) {
    await t.test(`INIT 0x${selector.toString(16)}, fragment ${damagedIndex + 1}, length ${advertised}`, async () => {
      const damaged = replies.slice();
      damaged[damagedIndex] = packedReply(selector, replies.length, damagedIndex + 1, advertised);
      const stages = [...prefix(0xc7), [0x19, bankReplies(0x19, bankOf(0x19))],
        [0xc8, prefix(0xc8).at(-1)[1]], [0x1a, bankReplies(0x1a, bankOf(0x1a))]];
      const stageIndex = stages.findIndex(([opcode]) => opcode === selector);
      stages[stageIndex] = [selector, damaged];
      const expected = transcript(stages);
      const session = mockSession(expected);
      const badReplyIndex = expected.findIndex(entry => entry.reply === damaged[damagedIndex]);
      await assert.rejects(readJ2w68M1(session.transport, { randomTail: session.randomTail, bank: 2 }),
        /Unexpected advertised length/);
      assert.deepEqual(session.events, expected.slice(0, badReplyIndex + 1));
    });
  }
});

test('the standalone assembler rejects a nonfinal magnetic length mismatch', () => {
  const replies = bankReplies(0x1b, bankOf(0x1b));
  replies[86] = packedReply(0x1b, 88, 87, 7);
  const logical = replies.map(({ reportId, data }) => decodeJ2w68Input(reportId, data));
  assert.throws(() => assembleJ2w68Bank(3, logical), /Invalid advertised magnetic fragment size/);
});

test('rejects a bank outside the captured selectors before any report', async () => {
  const session = mockSession([]);
  await assert.rejects(
    readJ2w68M1(session.transport, { randomTail: session.randomTail, bank: 4 }),
    /Unknown magnetic configuration bank/);
  assert.deepEqual(session.events, []);
});

test('sends exactly one device-information request and decodes the firmware version', async () => {
  const reply = input([0x10, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x01, 0x05, 0x07, 0x00]);
  const session = mockSession([{ kind: 'receive', reply }]);
  const version = await readJ2w68Version(session.transport);
  assert.equal(version, '1.5.7');
  assert.equal(session.events.length, 2, 'one request and one reply');
  assert.deepEqual(session.events[0], { kind: 'send', wire: Buffer.from([4, ...wire([0x10], txMask)]) });
  assert.deepEqual(session.events[1], { kind: 'receive', reply });
});

test('rejects a reply that is not a device-information response', async () => {
  const reply = input([0x08, 0, 0x19]);
  const session = mockSession([{ kind: 'receive', reply }]);
  await assert.rejects(readJ2w68Version(session.transport), /Unexpected reply to the device information query/);
});

test('records every frame through the optional trace sink', async () => {
  const expected = transcript([...prefix(0xc7), [0x19, bankReplies(0x19, bankOf(0x19))]]);
  const session = mockSession(expected);
  const traced = [];
  await readJ2w68M1(session.transport, {
    randomTail: session.randomTail,
    trace: (direction, bytes) => traced.push([direction, bytes.length]),
  });
  const sends = expected.filter(entry => entry.kind === 'send').length;
  assert.equal(traced.length, expected.length);
  assert.deepEqual(traced[0], ['tx', 20]);
  assert.deepEqual(traced[1], ['rx', 20]);
  assert.equal(traced.filter(([direction]) => direction === 'tx').length, sends);
});
