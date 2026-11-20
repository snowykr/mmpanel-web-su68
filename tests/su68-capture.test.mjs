import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectSu68Capture } from '../tools/inspect_su68_capture.ts';

const txMask = Buffer.from('8e96ce6af272994858612758e89a7f0195eeed2f', 'hex');
const rxMask = Buffer.from('6a6d64663f2ef0430a41ea8f2bfce0e7d5527ba5', 'hex');
const m1Tx = Buffer.from('048696d76af272994858612758e89a7f0195eeed2f', 'hex');

function report(prefix, mask, id = 4) {
  const payload = Buffer.alloc(20);
  payload.set(prefix);
  return Buffer.from([id, ...payload.map((value, i) => value ^ mask[i])]);
}

function packet({ endpoint = 0x83, transfer = 1, complete = true, status = 0, stage = 3,
  irp = 2n, address = 2, data = Buffer.alloc(0) } = {}) {
  const h = transfer === 2 ? 28 : 27;
  const frame = Buffer.alloc(16 + h);
  frame.writeUInt32LE(h + data.length, 8);
  frame.writeUInt32LE(h + data.length, 12);
  frame.writeUInt16LE(h, 16);
  frame.writeBigUInt64LE(irp, 18);
  frame.writeUInt32LE(status, 26);
  frame[32] = Number(complete);
  frame.writeUInt16LE(2, 33);
  frame.writeUInt16LE(address, 35);
  frame[37] = endpoint;
  frame[38] = transfer;
  frame.writeUInt32LE(data.length, 39);
  if (transfer === 2) frame[43] = stage;
  return Buffer.concat([frame, data]);
}

function identity(vid = 0x2233, pid = 0x61, address = 2) {
  const control = { transfer: 2, irp: 1n, address, endpoint: 0x80 };
  const desc = Buffer.alloc(18);
  desc.set([18, 1]);
  desc.writeUInt16LE(vid, 8);
  desc.writeUInt16LE(pid, 10);
  return [
    packet({ ...control, complete: false, stage: 0, data: Buffer.from([0x80, 6, 0, 1, 0, 0, 18, 0]) }),
    packet({ ...control, data: desc }),
  ];
}

function pcap(packets) {
  const header = Buffer.alloc(24);
  header.writeUInt32LE(0xa1b2c3d4);
  header.writeUInt16LE(2, 4);
  header.writeUInt16LE(4, 6);
  header.writeUInt32LE(512, 16);
  header.writeUInt32LE(249, 20);
  return Buffer.concat([header, ...packets]);
}

const m1 = () => packet({ endpoint: 0x03, complete: false, data: m1Tx });
const fragment = index => packet({ data: report([8, 0, 0x19, 88, 0, index, 0, 8], rxMask) });

test('attributes an MI_02 transcript to a matched USB device, not other endpoints or addresses', () => {
  const transcript = inspectSu68Capture(pcap([
    ...identity(), packet(),
    packet({ endpoint: 0x03, complete: false, data: report([8, 0, 0x0f], txMask) }),
    packet({ endpoint: 0x84, data: report([8, 0, 0x0f], rxMask, 5) }),
    packet({ address: 9, data: report([8, 0, 0x0f], rxMask) }),
    packet({ data: report([0x10, 0, 0, 0, 0, 0, 0, 0, 1, 5, 7], rxMask) }),
    packet({ data: report([8, 0, 0xc7, 0, 0, 0, 0, 0, 0x4c, 0x66, 0xfc, 0x15], rxMask) }),
    m1(), fragment(1),
  ]));
  assert.deepEqual(transcript.reports.map(r => [r.direction, r.name]), [
    ['out', 'G24_INIT'], ['in', 'DEV_INFO'], ['in', 'MAG_CFG_M1_CRC_INIT'],
    ['out', 'MAG_CFG_M1_INIT'], ['in', 'MAG_CFG_M1_INIT'],
  ]);
  assert.equal(transcript.reports[1].version, '1.5.7');
  assert.equal(transcript.reports[2].crc, 0x15fc664c);
  assert.deepEqual(transcript.banks, [{
    bank: 1, requestFrame: 9, fragmentIndexes: [1], status: 'incomplete', recordCount: 0,
    handPacing: { observedGaps: 0, gapsWithOneHand: 0 },
  }]);
});

test('retains only fragment 1 for the captured Windows M1 exchange', () => {
  // USBPcap frames 7–10 (see PROTOCOL.md). Rebuilt transport headers;
  // only the response report ID and eight protocol header bytes are real.
  const response = report([], rxMask);
  Buffer.from('04626d7d3e3f2ff04b', 'hex').copy(response);
  const capture = inspectSu68Capture(pcap([
    ...identity(), m1(), packet({ endpoint: 0x03 }),
    packet({ data: response }), packet({ complete: false }),
  ]));
  assert.deepEqual(capture.reports.at(-1).fragment, { index: 1, total: 88 });
  assert.deepEqual(capture.banks, [
    { bank: 1, requestFrame: 3, fragmentIndexes: [1], status: 'incomplete', recordCount: 0,
      handPacing: { observedGaps: 0, gapsWithOneHand: 0 } },
  ]);
});

test('requires 88 unique fragments from one request before approving a decoded snapshot', () => {
  const parts = Array.from({ length: 88 }, (_, i) => fragment(88 - i));
  const getBank = frames => inspectSu68Capture(pcap([...identity(), ...frames])).banks;
  assert.deepEqual(getBank([m1(), ...parts])[0].recordCount, 75);
  assert.equal(getBank([m1(), ...parts, fragment(1)])[0].status, 'invalid');
  assert.equal(getBank([m1(), ...parts.slice(1)])[0].status, 'incomplete');
  assert.equal(getBank([m1(), ...parts, packet({ endpoint: 0x03, status: 1 })])[0].status, 'invalid');
  assert.deepEqual(getBank([m1(), fragment(1), m1(), ...parts]).map(bank => bank.status), ['invalid', 'invalid']);
  assert.deepEqual(getBank(parts), []);
});

test('counts only gaps containing exactly one outbound HAND submission', () => {
  const hand = packet({ endpoint: 0x03, complete: false, data: report([4], txMask) });
  const inputHand = packet({ data: report([4], rxMask) });
  const { banks } = inspectSu68Capture(pcap([
    ...identity(), m1(), hand, fragment(1), hand, fragment(2), hand, hand, fragment(3), inputHand, fragment(4), hand,
  ]));
  assert.deepEqual(banks[0].handPacing, { observedGaps: 3, gapsWithOneHand: 1 });
  assert.equal(banks[0].status, 'incomplete');
});

test('rejects false, ambiguous, and truncated attribution', () => {
  assert.throws(() => inspectSu68Capture(pcap(identity().slice(1))), /unambiguous/);
  assert.throws(() => inspectSu68Capture(pcap([...identity(), ...identity(0x2233, 0x62)])), /unambiguous/);
  assert.throws(() => inspectSu68Capture(pcap([...identity(), ...identity(0x2233, 0x61, 3)])), /unambiguous/);
  assert.throws(() => inspectSu68Capture(pcap([...identity(), m1()]).subarray(0, -2)), /record size/);
});
