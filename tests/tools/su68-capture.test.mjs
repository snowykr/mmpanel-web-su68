import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectSu68Capture, inspectSu68KeyboardReports } from '../../tools/inspect_su68_capture.ts';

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

let nextReadIrp = 100n;
const m1 = (irp = nextReadIrp++) => packet({ endpoint: 0x03, complete: false, irp, data: m1Tx });
const fragment = index => packet({ data: report([8, 0, 0x19, 88, 0, index, 0, 8], rxMask) });

function pageRequest(selector, irp = nextReadIrp++) {
  return packet({ endpoint: 0x03, complete: false, irp, data: report([8, 0, selector], txMask) });
}

function pageFragment(selector, index, data, { address = 2, total = 401, length = 8 } = {}) {
  return packet({ address, data: report([
    8, 0, selector, total & 0xff, total >> 8, index & 0xff, (index >> 8) & 0xff, length, ...data,
  ], rxMask) });
}

function candidatePrefix() {
  const candidate = Buffer.alloc(4808, 0x7c);
  for (let key = 0; key < 75; key++) {
    candidate[key * 64 + 17] = Math.floor(key / 15) + 1;
    candidate[key * 64 + 18] = key % 15;
  }
  return candidate;
}

function pageFragments(selector, candidate, options = {}) {
  const total = options.total ?? 401;
  return Array.from({ length: total }, (_, i) => {
    const index = i + 1;
    const data = Buffer.alloc(12, 0x6b);
    candidate.copy(data, 0, (index - 1) * 12, Math.min(index * 12, candidate.length));
    return pageFragment(selector, index, data, options);
  });
}

const settingsShape = Buffer.from('0802050000010100010a01370001010000000000', 'hex');

function devInitBytes(layer, { selector = 1, total = 2, index = 1, length = 2 } = {}) {
  return [8, 0, selector, total & 0xff, total >> 8, index & 0xff, (index >> 8) & 0xff, length,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, layer];
}

function devInitReply(layer, options = {}) {
  return packet({ data: report(devInitBytes(layer, options), rxMask) });
}

function devInitRequest(layer, options = {}) {
  return packet({ endpoint: 0x03, complete: false, data: report(devInitBytes(layer, options), txMask) });
}

function layerSettings({ programming = 0, magnetic = 0, endpoint = 0x03, mutate } = {}) {
  const logical = Buffer.from(settingsShape);
  logical[4] = programming;
  logical[13] = magnetic;
  if (mutate) mutate(logical);
  return packet({ endpoint, complete: endpoint === 0x83, data: report(logical, endpoint === 0x83 ? rxMask : txMask) });
}

function outFrame(bytes) {
  return packet({ endpoint: 0x03, complete: false, data: report(bytes, txMask) });
}

function inFrame(bytes) {
  return packet({ data: report(bytes, rxMask) });
}

// Exact stock macro transactions from macro2-e37.pcap and repof-e54.pcap.
const macroFixtures = [
  {
    record: '080301000600000501060000011e000000000000',
    steps: [
      '0804010600000001050006000100000000010301',
      '0804010600010001050006005e00000000010300',
      '0804010600020001050006002909000000050401',
      '0804010600030001050006009c00000000050400',
      '080401060004000105000600250a000000030401',
      '0804010600050001050006007c00000000030400',
    ],
    assignedColumn: 5,
    stepCount: 6,
    expectedSteps: [
      { index: 0, delayMs: 1, column: 1, row: 3, edge: 'press' },
      { index: 1, delayMs: 94, column: 1, row: 3, edge: 'release' },
      { index: 2, delayMs: 2345, column: 5, row: 4, edge: 'press' },
      { index: 3, delayMs: 156, column: 5, row: 4, edge: 'release' },
      { index: 4, delayMs: 2597, column: 3, row: 4, edge: 'press' },
      { index: 5, delayMs: 124, column: 3, row: 4, edge: 'release' },
    ],
  },
  {
    record: '080301000400000701040000011e000000000000',
    steps: [
      '0804010400000001070004000100000000010301',
      '0804010400010001070004007000000000010300',
      '080401040002000107000400da01000000050401',
      '0804010400030001070004009600000000050400',
    ],
    assignedColumn: 7,
    stepCount: 4,
    expectedSteps: [
      { index: 0, delayMs: 1, column: 1, row: 3, edge: 'press' },
      { index: 1, delayMs: 112, column: 1, row: 3, edge: 'release' },
      { index: 2, delayMs: 474, column: 5, row: 4, edge: 'press' },
      { index: 3, delayMs: 150, column: 5, row: 4, edge: 'release' },
    ],
  },
].map(fixture => ({
  ...fixture,
  recordBytes: Buffer.from(fixture.record, 'hex'),
  stepBytes: fixture.steps.map(step => Buffer.from(step, 'hex')),
}));

function changed(bytes, offset, value) {
  const copy = Buffer.from(bytes);
  copy[offset] = value;
  return copy;
}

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
    bank: 1, requestFrame: 9, lastFragmentFrame: 10, fragmentIndexes: [1], status: 'incomplete', recordCount: 0, fullHex: null,
    handPacing: { observedGaps: 0, gapsWithOneHand: 0 },
  }]);
});

test('retains only fragment 1 for the captured Windows M1 exchange', () => {
  // USBPcap frames 7–10 (see PROTOCOL.md). Rebuilt transport headers;
  // only the response report ID and eight protocol header bytes are real.
  const response = report([], rxMask);
  Buffer.from('04626d7d3e3f2ff04b', 'hex').copy(response);
  const capture = inspectSu68Capture(pcap([
    ...identity(), m1(2n), packet({ endpoint: 0x03 }),
    packet({ data: response }), packet({ complete: false }),
  ]));
  assert.deepEqual(capture.reports.at(-1).fragment, { index: 1, total: 88 });
  assert.deepEqual(capture.banks, [
    { bank: 1, requestFrame: 3, lastFragmentFrame: 5, fragmentIndexes: [1], status: 'incomplete', recordCount: 0, fullHex: null,
      handPacing: { observedGaps: 0, gapsWithOneHand: 0 } },
  ]);
});

test('requires 88 unique fragments from one request before approving a decoded snapshot', () => {
  const bytes = Buffer.from(Array.from({ length: 1052 }, (_, i) => i % 251));
  const parts = pageFragments(0x19, bytes, { total: 88 }).reverse();
  const getBank = frames => inspectSu68Capture(pcap([...identity(), ...frames])).banks;
  const [complete] = getBank([m1(), ...parts]);
  assert.equal(complete.recordCount, 75);
  assert.equal(complete.lastFragmentFrame, 91);
  assert.equal(complete.fullHex, bytes.toString('hex'));
  const [duplicate] = getBank([m1(), ...parts, fragment(1)]);
  const [missing] = getBank([m1(), ...parts.slice(1)]);
  const [failed] = getBank([m1(2n), ...parts, packet({ endpoint: 0x03, status: 1 })]);
  assert.deepEqual([duplicate, missing, failed].map(bank => [bank.status, bank.fullHex]), [
    ['invalid', null], ['incomplete', null], ['invalid', null],
  ]);
  assert.deepEqual(getBank([m1(), fragment(1), m1(), ...parts]).map(bank => bank.status), ['invalid', 'invalid']);
  assert.deepEqual(getBank(parts), []);
});

test('retains exact attributed magnetic submissions without deciding whether they took effect', () => {
  const type1 = Buffer.from('08310101040501950040010401b4001e00000000', 'hex');
  const unknown = Buffer.from('0831ff02040501950040010401b4001e000000cc', 'hex');
  const onWire = report(type1, txMask);
  const { magneticWrites, ignored } = inspectSu68Capture(pcap([
    outFrame(type1), ...identity(), ...identity(0x2233, 0x62, 9),
    packet({ endpoint: 0x03, complete: false, address: 9, data: onWire }),
    packet({ endpoint: 0x04, complete: false, data: onWire }),
    inFrame(type1),
    packet({ endpoint: 0x03, complete: false, irp: 3n, data: onWire.subarray(0, -1) }),
    outFrame(type1), packet({ endpoint: 0x03, status: 1 }), outFrame(unknown),
  ]));
  assert.deepEqual(magneticWrites, [
    { frame: 10, subtype: 1, logicalHex: type1.toString('hex'), outputCompletion: { frame: 11, status: 1 },
      replyWindow: { end: { frame: 11, reason: 'invalid-transfer' }, replies: [] } },
    { frame: 12, subtype: 0xff, logicalHex: unknown.toString('hex'), outputCompletion: null,
      replyWindow: { end: null, replies: [] } },
  ]);
  assert.deepEqual(ignored, [
    { frame: 9, reason: 'Invalid or incomplete MI_02 report' },
    { frame: 11, reason: 'Output completion failed' },
  ]);
});

test('retains ordered IN bytes only within each magnetic reply window and distinguishes CRC replies', () => {
  const m1Receipt = Buffer.from('00c900000000000000000000ff00000801001900', 'hex');
  const m2Receipt = Buffer.from(m1Receipt);
  m2Receipt[1] = 0xca;
  const crcReply = Buffer.from([8, 0, 0xc9, ...Array(17).fill(0)]);
  const { reports, magneticWrites: [first, second, third] } = inspectSu68Capture(pcap([
    ...identity(), inFrame(m1Receipt), outFrame([8, 0x31, 1, 0]), packet({ endpoint: 0x03 }),
    packet({ address: 9, data: report(m1Receipt, rxMask) }), inFrame(m1Receipt), inFrame(m1Receipt),
    pageRequest(0xc9), inFrame(m1Receipt),
    outFrame([8, 0x31, 1, 1, 4, 5]), inFrame(crcReply), inFrame(m1Receipt), inFrame(m2Receipt),
    outFrame([8, 0x31, 7, 0]), inFrame(m1Receipt),
  ]));
  const received = (frame, bytes, match) => ({ frame, logicalHex: bytes.toString('hex'), matchesKnownType1Receipt: match });
  assert.deepEqual(first.outputCompletion, { frame: 5, status: 0 });
  assert.deepEqual(first.replyWindow, { end: { frame: 9, reason: 'next-output' }, replies: [
    received(7, m1Receipt, true), received(8, m1Receipt, true),
  ] });
  assert.deepEqual(second.replyWindow, { end: { frame: 15, reason: 'next-output' }, replies: [
    received(12, crcReply, false), received(13, m1Receipt, false), received(14, m2Receipt, true),
  ] });
  assert.deepEqual(third.replyWindow, { end: null, replies: [received(16, m1Receipt, false)] });
  assert.deepEqual(reports.flatMap(r => r.type1ReceiptShape ? [[r.frame, r.type1ReceiptShape.layerIndex]] : []),
    [[3, 0], [7, 0], [8, 0], [10, 0], [13, 0], [14, 1], [16, 0]]);
});

test('closes ambiguous magnetic reply windows without losing late OUT completion evidence', () => {
  const plainReceipt = Buffer.from('00c900000000000000000000ff00000000000000', 'hex');
  const m3Lookalike = Buffer.from(plainReceipt);
  m3Lookalike[1] = 0xcb;
  const { magneticWrites: [first, second, third] } = inspectSu68Capture(pcap([
    ...identity(), outFrame([8, 0x31, 1, 0]), inFrame(plainReceipt),
    packet({ endpoint: 0x03, complete: false, irp: 3n, data: report([8, 0x31, 1, 2], txMask) }),
    inFrame(m3Lookalike), packet({ endpoint: 0x03, irp: 2n, status: 1 }), inFrame(plainReceipt),
    packet({ endpoint: 0x03, irp: 3n }), outFrame([8, 0x31, 1, 0]),
    packet({ data: report(plainReceipt, rxMask).subarray(0, -1) }), inFrame(plainReceipt),
  ]));
  assert.deepEqual(first.outputCompletion, { frame: 7, status: 1 });
  assert.deepEqual(first.replyWindow.end, { frame: 5, reason: 'next-output' });
  assert.deepEqual(first.replyWindow.replies.map(reply => [reply.frame, reply.matchesKnownType1Receipt]), [[4, true]]);
  assert.deepEqual(second.outputCompletion, { frame: 9, status: 0 });
  assert.deepEqual(second.replyWindow.end, { frame: 7, reason: 'invalid-transfer' });
  assert.deepEqual(second.replyWindow.replies.map(reply => [reply.frame, reply.matchesKnownType1Receipt]), [[6, false]]);
  assert.deepEqual(third.replyWindow, { end: { frame: 11, reason: 'invalid-transfer' }, replies: [] });
});

test('withholds write completions across unresolved IRP overlaps and truncated captures', () => {
  const irp = 5n;
  const out = bytes => packet({ endpoint: 0x03, complete: false, irp, data: report(bytes, txMask) });
  const complete = options => packet({ endpoint: 0x03, irp, ...options });
  const truncated = complete({ data: Buffer.from([4, 5]) }).subarray(0, -1);
  truncated.writeUInt32LE(truncated.length - 16, 8);
  const { lightingWrites, magneticWrites } = inspectSu68Capture(pcap([
    ...identity(),
    out([8, 5, 22]), out([4]), complete(), // Two submissions, only one completion so far.
    out([8, 0x31, 7, 0]), complete(), complete(), // Still ambiguous until the overlap drains.
    out([8, 0x11]), truncated,
    out([8, 0x31, 1, 0]), complete(), // Valid reuse after the prior completion header.
  ]));
  assert.deepEqual(lightingWrites.map(w => [w.frame, w.outputCompletion]), [[3, null], [9, null]]);
  assert.deepEqual(magneticWrites.map(w => [w.frame, w.outputCompletion]), [[6, null], [11, { frame: 12, status: 0 }]]);
});

test('invalidates readbacks on both sides of an IRP overlap and allows reuse after it drains', () => {
  const irp = 5n;
  const complete = () => packet({ endpoint: 0x03, irp });
  const zones = () => pageFragments(0x11, Buffer.alloc(18), { total: 2, length: 6 });
  const sequence = () => pageFragment(0x03, 1, Buffer.of(1), { total: 1, length: 1 });
  const result = inspectSu68Capture(pcap([
    ...identity(), pageRequest(0x11, irp), ...zones(), pageRequest(0x03, irp),
    complete(), m1(irp), sequence(), complete(), complete(),
    ...Array.from({ length: 88 }, (_, i) => fragment(i + 1)),
    pageRequest(0x05, irp), complete(), pageFragment(0x05, 1, Buffer.of(2), { total: 1, length: 1 }),
  ]));
  assert.deepEqual(result.lightingPages.map(p => [p.status, p.candidateFullHex]), [['invalid', null]]);
  assert.deepEqual(result.banks.map(p => [p.status, p.fullHex]), [['invalid', null]]);
  assert.deepEqual(result.macroSequencePages.map(p => [p.status, p.candidateFullHex]), [
    ['invalid', null], ['complete', '02'],
  ]);
});

test('rejects complete-looking reads with truncated matching OUT completions', () => {
  const irp = 5n;
  const truncated = packet({ endpoint: 0x03, irp, data: Buffer.of(1, 2) }).subarray(0, -1);
  truncated.writeUInt32LE(truncated.length - 16, 8);
  const report = pageFragment(0x03, 1, Buffer.of(1), { total: 1, length: 1 });
  const capture = inspectSu68Capture(pcap([
    ...identity(), pageRequest(0x03, irp), report, truncated,
    pageRequest(0x05, irp), packet({ endpoint: 0x03, irp }),
    pageFragment(0x05, 1, Buffer.of(2), { total: 1, length: 1 }),
  ]));
  assert.deepEqual(capture.ignored, [{ frame: 5, reason: 'Truncated output completion' }]);
  assert.deepEqual(capture.macroSequencePages.map(p => [p.status, p.candidateFullHex, p.fragments.length]), [
    ['invalid', null, 1], ['complete', '02', 1],
  ]);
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

test('attributes all four WASD mode bytes to an isolated successful submission', () => {
  const before = Buffer.alloc(4808);
  const after = Buffer.from(before);
  for (const offset of [1096, 1992, 2056, 2120]) after[offset] = 4;
  const config = Buffer.from('050002010100010a013700000100', 'hex');
  const read = (selector, value, options) => [pageRequest(selector), ...pageFragments(selector, value, options)];
  const dev = () => read(1, config, { total: 2, length: 2 });
  const { counterStrafeReadbacks: [mode] } = inspectSu68Capture(pcap([
    ...identity(), ...dev(), ...read(0x13, before), outFrame([8, 3, 9]), packet({ endpoint: 3 }),
    ...read(0x13, after), ...dev(),
  ]));
  assert.equal(mode.mode, 'wasdDks');
  assert.equal(mode.matchesExpectedPage, true);
  assert.deepEqual(mode.changes, [1096, 1992, 2056, 2120].map(offset => ({ offset, before: 0, after: 4 })));
  assert.deepEqual(mode.deviceConfig, {
    beforeRequestFrame: 3, afterRequestFrame: 812, changes: [],
    programmingLayerIndexBefore: 2, programmingLayerIndexAfter: 2,
  });
});

test('distinguishes SNAP collateral changes and withholds attribution across other settings reports', () => {
  const before = Buffer.alloc(4808);
  const after = Buffer.from(before);
  after[1992] = after[2120] = 5;
  after[2121] = 0x77;
  const capture = (...barrier) => inspectSu68Capture(pcap([
    ...identity(), pageRequest(0x13), ...pageFragments(0x13, before),
    outFrame([8, 3, 0x0b]), packet({ endpoint: 3 }), ...barrier,
    pageRequest(0x13), ...pageFragments(0x13, after),
  ])).counterStrafeReadbacks;
  const [mode] = capture();
  assert.equal(mode.mode, 'snap');
  assert.equal(mode.matchesExpectedPage, false);
  assert.equal(mode.deviceConfig, null);
  assert.deepEqual(mode.changes.map(change => change.offset), [1992, 2120, 2121]);
  assert.deepEqual(capture(outFrame([8, 0x11]), packet({ endpoint: 3 })), []);
});

test('reports a complete 401×8 programming page from the full candidate prefix', () => {
  const candidate = candidatePrefix();
  // Key 1 starts at candidate byte 81, inside a nonfinal fragment's four
  // unadvertised tail bytes, so the count depends on them.
  assert.ok((1 * 64 + 17) % 12 >= 8);
  candidate.set([0, 0, 0xab, 0xcd], 4);
  for (const [selector, count] of [[0x02, 0x1234], [0x04, 0], [0x13, 0x5678]]) {
    candidate.writeUInt16LE(count, 4);
    const fragments = pageFragments(selector, candidate);
    if (selector === 0x13) fragments.reverse();
    const capture = inspectSu68Capture(pcap([
      ...identity(), pageRequest(selector), ...fragments,
    ]));
    const [page] = capture.programmingPages;
    assert.equal(page.selector, selector);
    assert.equal(page.requestFrame, 3);
    assert.equal(page.lastFragmentFrame, 404);
    assert.equal(page.status, 'complete');
    assert.equal(page.projectedBytes, 3208);
    assert.equal(page.projectedHex, Buffer.from(candidate.filter((_, i) => i % 12 < 8)).toString('hex'));
    assert.equal(page.candidateFullPrefixBytes, 4808);
    assert.equal(page.candidateFullPrefixHex, candidate.toString('hex'));
    assert.equal(page.coordinateMatches, 75);
    assert.equal(page.descriptorAllStepCount, count);
    assert.deepEqual(page.macroDescriptorCandidate, { records: [], recordStepTotal: 0 });
    assert.equal(page.fragmentIndexes.length, 401);
    assert.deepEqual(page.fragmentIndexes.slice(0, 3), [1, 2, 3]);
    assert.equal(page.fragmentIndexes.at(-1), 401);
    assert.equal('bytes' in page, false);
  }
});

test('rejects unattributed page fragments and marks repeat, partial, and non-401 streams', () => {
  const candidate = candidatePrefix();
  const complete = pageFragments(0x13, candidate);
  const inspect = packets => inspectSu68Capture(pcap(packets)).programmingPages;

  const [wrongAddress] = inspect([
    ...identity(), pageRequest(0x13), ...pageFragments(0x13, candidate, { address: 9 }),
  ]);
  assert.equal(wrongAddress.status, 'unknown');
  assert.equal(wrongAddress.descriptorAllStepCount, null);
  assert.deepEqual(wrongAddress.fragmentIndexes, []);

  const [repeated] = inspect([
    ...identity(), pageRequest(0x13), ...complete.slice(0, -1), complete[0],
  ]);
  assert.equal(repeated.status, 'invalid');
  assert.equal(repeated.projectedBytes, null);
  assert.equal(repeated.candidateFullPrefixBytes, null);
  assert.equal(repeated.coordinateMatches, null);
  assert.equal(repeated.descriptorAllStepCount, null);

  const [partial] = inspect([
    ...identity(), pageRequest(0x13), ...complete.slice(1),
  ]);
  assert.equal(partial.status, 'partial');
  assert.deepEqual(partial.fragmentIndexes, Array.from({ length: 400 }, (_, i) => i + 2));
  assert.equal(partial.projectedBytes, null);
  assert.equal(partial.descriptorAllStepCount, null);

  const [missingLast] = inspect([
    ...identity(), pageRequest(0x13), ...complete.slice(0, -1),
  ]);
  assert.equal(missingLast.status, 'partial');
  assert.equal(missingLast.descriptorAllStepCount, null);

  const [otherCount] = inspect([
    ...identity(), pageRequest(0x02), ...pageFragments(0x02, candidate, { total: 400 }),
  ]);
  assert.equal(otherCount.status, 'unknown');
  assert.equal(otherCount.projectedBytes, null);
  assert.equal(otherCount.descriptorAllStepCount, null);

  const [otherSize] = inspect([
    ...identity(), pageRequest(0x04), ...pageFragments(0x04, candidate, { length: 12 }),
  ]);
  assert.equal(otherSize.status, 'unknown');
  assert.equal(otherSize.coordinateMatches, null);
  assert.equal(otherSize.descriptorAllStepCount, null);
  assert.equal(wrongAddress.lastFragmentFrame, null);
  assert.equal(partial.lastFragmentFrame, 403);
  for (const page of [wrongAddress, repeated, partial, missingLast, otherCount, otherSize]) {
    assert.equal(page.projectedHex, null);
    assert.equal(page.candidateFullPrefixHex, null);
    assert.equal(page.macroDescriptorCandidate, null);
  }
});

test('reconstructs exact lighting pages, including nonfinal tails but not final padding', () => {
  const preset = Buffer.from(Array.from({ length: 218 }, (_, index) => index));
  const zones = Buffer.from('ffffffff000101010001400100010a070850', 'hex');
  const presetParts = pageFragments(0x06, preset, { total: 19, length: 2 });
  const zoneParts = pageFragments(0x11, zones, { total: 2, length: 6 });
  const capture = inspectSu68Capture(pcap([
    ...identity(), pageRequest(0x06), presetParts[0], pageRequest(0x11),
    ...zoneParts, ...presetParts.slice(1), pageRequest(0x11), ...zoneParts,
  ]));
  const zonePage = {
    selector: 0x11, requestFrame: 5, lastFragmentFrame: 7, fragmentIndexes: [1, 2], status: 'complete',
    advertisedProjectionHex: 'ffffffff000100010a070850', candidateFullHex: zones.toString('hex'),
  };
  assert.deepEqual(capture.lightingPages, [{
    selector: 0x06, requestFrame: 3, lastFragmentFrame: 25,
    fragmentIndexes: Array.from({ length: 19 }, (_, i) => i + 1), status: 'complete',
    advertisedProjectionHex: '00010c0d1819242530313c3d4849545560616c6d7879848590919c9da8a9b4b5c0c1cccdd8d9',
    candidateFullHex: preset.toString('hex'),
  }, zonePage, { ...zonePage, requestFrame: 26, lastFragmentFrame: 28 }]);
  assert.deepEqual(capture.reports.at(-1).fragment, { index: 2, total: 2 });
  assert.deepEqual(capture.programmingPages, []);
  assert.deepEqual(capture.lightingWrites, []);
  assert.deepEqual(capture.ignored, []);
});

test('reconstructs auxiliary lighting pages independently of lighting write readbacks', () => {
  const mixTop = Buffer.from(Array.from({ length: 750 }, (_, i) => i % 251));
  const mixCircle = Buffer.from(Array.from({ length: 106 }, (_, i) => 255 - i));
  const mixEnter = Buffer.from(Array.from({ length: 612 }, (_, i) => (i * 5) % 256));
  const capture = inspectSu68Capture(pcap([
    ...identity(),
    pageRequest(0x09), ...pageFragments(0x09, mixCircle, { total: 9, length: 10 }),
    pageRequest(0x07), ...pageFragments(0x07, mixTop, { total: 63, length: 6 }),
    pageRequest(0x08), ...pageFragments(0x08, mixEnter, { total: 51, length: 12 }),
  ]));
  assert.deepEqual(capture.auxiliaryLightingPages.map(page => [
    page.selector, page.requestFrame, page.lastFragmentFrame, page.status,
    page.advertisedProjectionHex.length / 2, page.candidateFullHex,
  ]), [
    [0x09, 3, 12, 'complete', 90, mixCircle.toString('hex')],
    [0x07, 13, 76, 'complete', 378, mixTop.toString('hex')],
    [0x08, 77, 128, 'complete', 612, mixEnter.toString('hex')],
  ]);
  assert.deepEqual(capture.lightingPages, []);
  assert.deepEqual(capture.lightingReadbacks, []);
  assert.deepEqual(capture.ignored, []);
});

test('withholds fixed page bytes for partial, anomalous, or unattributed replies', () => {
  for (const [selector, total, length, pages] of [
    [0x06, 19, 2, 'lightingPages'], [0x11, 2, 6, 'lightingPages'], [0x0d, 19, 4, 'comboPages'],
    [0x07, 63, 6, 'auxiliaryLightingPages'], [0x08, 51, 12, 'auxiliaryLightingPages'], [0x09, 9, 10, 'auxiliaryLightingPages'],
  ]) {
    const inspect = frames => inspectSu68Capture(pcap([...identity(), ...frames]));
    const request = pageRequest(selector, 2n);
    const part = (index, options = {}) => pageFragment(selector, index, Buffer.alloc(12, index), {
      total, length, ...options,
    });
    const complete = Array.from({ length: total }, (_, i) => part(i + 1));
    const partial = inspect([request, ...complete.slice(0, -1)]);
    assert.deepEqual(partial[pages], [{
      selector, requestFrame: 3, lastFragmentFrame: 3 + total - 1,
      fragmentIndexes: Array.from({ length: total - 1 }, (_, i) => i + 1),
      status: 'partial', advertisedProjectionHex: null, candidateFullHex: null,
    }]);

    const unattributed = inspect(complete);
    assert.deepEqual(unattributed[pages], []);
    assert.equal(unattributed.ignored[0].reason, 'Page fragment without a captured request');
    const wrongDevice = inspect([request, part(1, { address: 9 })]);
    assert.deepEqual(wrongDevice[pages], [{
      selector, requestFrame: 3, lastFragmentFrame: null, fragmentIndexes: [], status: 'unknown',
      advertisedProjectionHex: null, candidateFullHex: null,
    }]);
    assert.equal(wrongDevice.reports.length, 1);

    const otherLength = length === 12 ? 11 : length + 1;
    const anomalies = [
      { frames: [...complete].reverse(), status: 'invalid' },
      { frames: [...complete, part(total)], status: 'invalid' },
      { frames: [part(0), ...complete], status: 'invalid' },
      { frames: [part(1, { length: 13 }), ...complete], status: 'invalid' },
      { frames: [...complete.slice(0, -1), part(total, { length: otherLength })], status: 'invalid' },
      { frames: [part(1, { total: total + 1 }), ...complete.slice(1)], status: 'invalid' },
      { frames: [part(1, { total: total + 1 })], status: 'unknown' },
      { frames: [part(1, { length: otherLength })], status: 'unknown' },
      { frames: [...complete, packet({ endpoint: 0x03, status: 1 })], status: 'invalid' },
    ];
    for (const { frames, status } of anomalies) {
      const [page] = inspect([request, ...frames])[pages];
      assert.equal(page.status, status);
      assert.equal(page.advertisedProjectionHex, null);
      assert.equal(page.candidateFullHex, null);
    }

    const overlap = inspect([request, part(1), request, ...complete]);
    assert.deepEqual(overlap[pages].map(page => [page.status, page.candidateFullHex]), [
      ['invalid', null], ['invalid', null],
    ]);
  }
});

test('retains complete combo page tails and attributed OUT submissions independently', () => {
  const selector = 0x0d;
  const count = 19;
  const payload = Buffer.from(Array.from({ length: 220 }, (_, i) => i));
  const possibleWrite = Buffer.from('080da100112233445566778899aabbccddeeff00', 'hex');
  const output = report(possibleWrite, txMask);
  const capture = inspectSu68Capture(pcap([
    outFrame(possibleWrite), ...identity(), pageRequest(selector),
    ...pageFragments(selector, payload, { total: count, length: 4 }),
    inFrame(possibleWrite), packet({ address: 9, endpoint: 3, complete: false, data: output }),
    outFrame(possibleWrite),
  ]));
  assert.deepEqual(capture.comboPages, [{
    selector, requestFrame: 4, lastFragmentFrame: 23, fragmentIndexes: Array.from({ length: count }, (_, i) => i + 1),
    status: 'complete',
    advertisedProjectionHex: Array.from({ length: count }, (_, i) => payload.subarray(i * 12, i * 12 + 4).toString('hex')).join(''),
    candidateFullHex: payload.toString('hex'),
  }]);
  assert.deepEqual(capture.comboWrites, [{ frame: 26, logicalHex: possibleWrite.toString('hex') }]);
  assert.equal(capture.reports[0].name, 'CBK_M1_INIT');
  assert.deepEqual(capture.lightingPages, []);
  assert.deepEqual(capture.programmingPages, []);
  assert.deepEqual(capture.ignored, []);
});

test('retains exact stock lighting submissions and USB statuses separately from readback', () => {
  // Stock Ripple and all-zones-on reports, including the 20-byte logical tails.
  const presetHex = '08050800f4010000020546000000000000000000';
  const zonesHex = '0811ffffffff000101010001400100010a070850';
  const preset = Buffer.from(presetHex, 'hex');
  const zones = Buffer.from(zonesHex, 'hex');
  const zoneReport = report(zones, txMask);
  const capture = inspectSu68Capture(pcap([
    outFrame(preset), // before the descriptor was matched
    ...identity(), outFrame(preset), packet({ endpoint: 0x03 }), outFrame(zones),
    inFrame(preset), inFrame(zones),
    packet({ address: 9, endpoint: 0x03 }),
    packet({ endpoint: 0x03, irp: 99n }),
    packet({ endpoint: 0x03, status: 0x1234 }),
    packet({ address: 9, endpoint: 0x03, complete: false, data: zoneReport }),
    packet({ endpoint: 0x04, complete: false, data: zoneReport }),
    packet({ endpoint: 0x03, complete: true, data: zoneReport }),
    packet({ endpoint: 0x03, complete: false, data: zoneReport.subarray(0, -1) }),
    packet({ endpoint: 0x03, complete: false, data: report(zones, txMask, 5) }),
    outFrame(zones),
  ]));
  assert.deepEqual(capture.lightingWrites, [
    { frame: 4, command: 0x05, logicalHex: presetHex, outputCompletion: { frame: 5, status: 0 } },
    { frame: 6, command: 0x11, logicalHex: zonesHex, outputCompletion: { frame: 11, status: 0x1234 } },
    { frame: 17, command: 0x11, logicalHex: zonesHex, outputCompletion: null },
  ]);
  assert.deepEqual(capture.lightingPages, []);
});

function magneticReadbackFixture(bank) {
  const selector = 0x18 + bank;
  const flagsAndFields = Buffer.from('0104000102ff03140515061607', 'hex');
  const row = 4;
  const column = 5;
  const offset = (row * 15 + column) * 14;
  const base = Buffer.alloc(1052);
  base[offset + 1] = 0x99; // untransmitted record byte
  base[1051] = 0x55; // untransmitted bank trailer
  const changed = Buffer.from(base);
  changed[offset] = flagsAndFields[0];
  flagsAndFields.copy(changed, offset + 2, 1);
  const readBank = (bytes, readSelector = selector) => [pageRequest(readSelector),
    ...pageFragments(readSelector, bytes, { total: 88, length: 8 })];
  return {
    selector, base, changed, readBank,
    write: outFrame([8, 0x31, 1, bank - 1, row, column, ...flagsAndFields]),
    completion: packet({ endpoint: 3 }),
  };
}

test('compares a type-1 write with the full target bank, including opaque bytes and trailer', () => {
  for (const bank of [1, 2, 3]) {
    const { base, changed, readBank, write, completion } = magneticReadbackFixture(bank);
    const capture = inspectSu68Capture(pcap([
      ...identity(), ...readBank(base), write, completion,
      pageRequest(0x00), pageRequest(0xc7 + bank - 1), ...readBank(changed),
    ]));
    const changes = [...changed].flatMap((after, offset) =>
      base[offset] === after ? [] : [{ offset, before: base[offset], after }]);
    assert.deepEqual(capture.magneticReadbacks, [{ writeFrame: 92, bank, row: 4, column: 5,
      beforeRequestFrame: 3, afterRequestFrame: 96, changes, matchesExpectedBank: true,
      deviceConfig: null, nonTargetBanks: [] }]);
  }

  const { base, changed, readBank, write, completion } = magneticReadbackFixture(2);
  changed[911] = 0x98; // opaque byte at the target
  changed[0] = 1; // another record
  changed[1051] = 0x44; // trailer
  const [diff] = inspectSu68Capture(pcap([
    ...identity(), ...readBank(base), write, completion, ...readBank(changed),
  ])).magneticReadbacks;
  assert.equal(diff.matchesExpectedBank, false);
  const offsets = new Set([0, 911, 1051]);
  assert.deepEqual(diff.changes.filter(d => offsets.has(d.offset)), [
    { offset: 0, before: 0, after: 1 },
    { offset: 911, before: 0x99, after: 0x98 },
    { offset: 1051, before: 0x55, after: 0x44 },
  ]);
});

test('reports independent active layers and non-target bank changes in the same type-1 bracket', () => {
  const { base, changed, readBank, write, completion } = magneticReadbackFixture(2);
  const readConfig = bytes => [pageRequest(1), ...pageFragments(1, bytes, { total: 2, length: 2 })];
  const preConfig = Buffer.from('050002010100010a013700010100', 'hex');
  const postConfig = Buffer.from(preConfig);
  postConfig[11] = 0;
  const m3After = Buffer.from(base);
  m3After[1051] = 0x44;
  const prefix = [...identity(), ...readBank(base, 0x19), ...readBank(base, 0x1b), ...readConfig(preConfig),
    ...readBank(base), write, completion, ...readBank(changed), ...readBank(base, 0x19)];
  const inspect = suffix => inspectSu68Capture(pcap([...prefix, ...suffix])).magneticReadbacks[0];
  const complete = inspect([...readBank(m3After, 0x1b), ...readConfig(postConfig)]);
  assert.equal(complete.matchesExpectedBank, true); // about the target bank only
  assert.deepEqual(complete.nonTargetBanks, [
    { bank: 1, beforeRequestFrame: 3, afterRequestFrame: 364, changes: [] },
    { bank: 3, beforeRequestFrame: 92, afterRequestFrame: 453, changes: [{ offset: 1051, before: 0x55, after: 0x44 }] },
  ]);
  assert.deepEqual(complete.deviceConfig, {
    beforeRequestFrame: 181, afterRequestFrame: 542, changes: [{ offset: 11, before: 1, after: 0 }],
    beforeProgrammingIndex: 2, afterProgrammingIndex: 2, beforeMagneticIndex: 1, afterMagneticIndex: 0,
  });

  const incomplete = inspect([pageRequest(1), ...readConfig(preConfig), ...readBank(m3After, 0x1b).slice(0, -1)]);
  assert.equal(incomplete.deviceConfig, null);
  assert.deepEqual(incomplete.nonTargetBanks, [complete.nonTargetBanks[0]]);
  assert.equal(incomplete.matchesExpectedBank, true);
});

test('rejects archived magnetic readbacks with an unexpected nonfinal advertised length', () => {
  const { base, changed, readBank, write, completion, selector } = magneticReadbackFixture(2);
  for (const [replySlot, advertised] of [[1, 12], [87, 0]]) {
    const after = readBank(changed);
    after[replySlot] = pageFragment(selector, replySlot, changed.subarray((replySlot - 1) * 12, replySlot * 12),
      { total: 88, length: advertised });
    const result = inspectSu68Capture(pcap([...identity(), ...readBank(base), write, completion, ...after]));
    assert.equal(result.banks[0].status, 'complete');
    assert.equal(result.banks[1].status, 'invalid');
    assert.equal(result.banks[1].fullHex, null);
    assert.deepEqual(result.magneticReadbacks, []);
    assert.equal(result.magneticWrites[0].outputCompletion.status, 0);
  }
});

test('distinguishes a matching no-op from an unchanged bank missing the requested edit', () => {
  const { base, changed, readBank, write, completion } = magneticReadbackFixture(2);
  for (const [image, matchesExpectedBank] of [[changed, true], [base, false]]) {
    const [diff] = inspectSu68Capture(pcap([
      ...identity(), ...readBank(image), write, completion, ...readBank(image),
    ])).magneticReadbacks;
    assert.deepEqual(diff.changes, []);
    assert.equal(diff.matchesExpectedBank, matchesExpectedBank);
  }
});

test('does not infer a target-bank comparison from other banks, aggregate writes, or unsafe brackets', () => {
  const { selector, base, changed, readBank, write, completion } = magneticReadbackFixture(2);
  const before = readBank(base);
  const after = readBank(changed);
  const cases = {
    'other bank': [...before, write, completion, ...readBank(changed, 0x19)],
    'aggregate report': [...before, outFrame([8, 0x31, 7, 1]), completion, ...after],
    'unknown layer index': [...before, outFrame([8, 0x31, 1, 3]), completion, ...after],
    'out-of-range position': [...before, outFrame([8, 0x31, 1, 1, 0, 15]), completion, ...after],
    'reserved byte differs': [...before, outFrame([8, 0x31, 1, 1, ...Array(15).fill(0), 1]), completion, ...after],
    'missing completion': [...before, write, ...after],
    'failed completion': [...before, write, packet({ endpoint: 3, status: 1 }), ...after],
    'overlap on write IRP': [...before, write, outFrame([4]), completion, ...after],
    'post request precedes completion': [...before, write, after[0], completion, ...after.slice(1)],
    'pre read straddles write': [...before.slice(0, -1), write, completion, before.at(-1), ...after],
    'incomplete post read': [...before, write, completion, ...after.slice(0, -1)],
    'closer pre request': [...before, pageRequest(selector), write, completion, ...after],
    'closer post request': [...before, write, completion, pageRequest(selector), ...after],
    'layer selection': [...before, write, completion, layerSettings(), completion, ...after],
    'second magnetic write': [...before, write, completion, write, completion, ...after],
    'unmeasured startup INIT': [...before, write, completion, outFrame([8, 0, 0, 1]), completion, ...after],
  };
  for (const [label, frames] of Object.entries(cases)) {
    const capture = inspectSu68Capture(pcap([...identity(), ...frames]));
    assert.ok(capture.magneticWrites.length > 0, label);
    assert.deepEqual(capture.magneticReadbacks, [], label);
  }
});

function lightingReadbackFixture() {
  const preset = Buffer.alloc(218);
  const updated = Buffer.from(preset);
  updated[0] = 8;
  updated[74] = 0x46; // outside the advertised projection
  const zones = Buffer.alloc(18);
  const readPreset = bytes => [pageRequest(0x06), ...pageFragments(0x06, bytes, { total: 19, length: 2 })];
  const readZones = () => [pageRequest(0x11), ...pageFragments(0x11, zones, { total: 2, length: 6 })];
  return {
    before: [...readZones(), ...readPreset(preset)],
    after: [...readPreset(updated), ...readZones()],
    write: outFrame([8, 5, 8]),
    completion: packet({ endpoint: 3 }),
  };
}

test('compares both complete lighting pages around one successfully completed write', () => {
  const { before, after, write, completion } = lightingReadbackFixture();
  const capture = inspectSu68Capture(pcap([
    ...identity(), ...before, write, completion, ...after,
    outFrame([8, 0x26]), // after both readbacks, not in the bracket
  ]));
  assert.deepEqual(capture.lightingReadbacks, [{ writeFrame: 26, pages: [
    { selector: 6, beforeRequestFrame: 6, afterRequestFrame: 28,
      changes: [{ offset: 0, before: 0, after: 8 }, { offset: 74, before: 0, after: 0x46 }] },
    { selector: 17, beforeRequestFrame: 3, afterRequestFrame: 48, changes: [] },
  ] }]);
});

test('withholds isolated lighting comparisons when the closest bracket is ambiguous or incomplete', () => {
  const { before, after, write, completion } = lightingReadbackFixture();
  const otherWrite = packet({ endpoint: 3, complete: false, irp: 55n, data: report([8, 0x11], txMask) });
  const cases = {
    'missing completion': [...before, write, ...after],
    'failed completion': [...before, write, packet({ endpoint: 3, status: 1 }), ...after],
    'wrong IRP completion': [...before, write, packet({ endpoint: 3, irp: 55n }), ...after],
    'reused outstanding IRP': [...before, write, outFrame([4]), completion, ...after],
    'post request precedes completion': [...before, write, after[0], completion, ...after.slice(1)],
    'pre read straddles write': [...before.slice(0, -1), write, completion, before.at(-1), ...after],
    'incomplete post zone page': [...before, write, completion, ...after.slice(0, -1)],
    'do not fall back to earlier pre page': [...before, pageRequest(0x11), write, completion, ...after],
    'do not skip closer post request': [...before, write, completion, pageRequest(0x06), ...after],
    'other lighting write': [...before, write, completion, otherWrite, packet({ endpoint: 3, irp: 55n }), ...after],
    'settings write before target': [...before, layerSettings(), completion, write, completion, ...after],
    'unknown report after first post read': [...before, write, completion, ...after.slice(0, -3), outFrame([0x99]), ...after.slice(-3)],
    'unmeasured lighting INIT': [...before, write, completion, ...after.slice(0, -3),
      outFrame([8, 0, 0x06, 1]), ...after.slice(-3)],
    'malformed target report': [...before, write, completion,
      packet({ endpoint: 3, complete: false, data: Buffer.from([4]) }), ...after],
  };
  for (const [label, frames] of Object.entries(cases)) {
    const capture = inspectSu68Capture(pcap([...identity(), ...frames]));
    assert.ok(capture.lightingWrites.length > 0, label);
    assert.deepEqual(capture.lightingReadbacks, [], label);
  }
});

test('checks late HAND failures and IRP overlaps against the original write bracket', () => {
  const magnetic = magneticReadbackFixture(2);
  const handIrp = 55n;
  const hand = packet({ endpoint: 3, complete: false, irp: handIrp, data: report([4, 0x17], txMask) });
  const completion = (status = 0) => packet({ endpoint: 3, irp: handIrp, status });
  for (const { before, after, write, completion: writeCompletion, result, submissions } of [
    { ...lightingReadbackFixture(), result: 'lightingReadbacks', submissions: 'lightingWrites' },
    { ...magnetic, before: magnetic.readBank(magnetic.base), after: magnetic.readBank(magnetic.changed),
      result: 'magneticReadbacks', submissions: 'magneticWrites' },
  ]) {
    const inspect = frames => inspectSu68Capture(pcap([...identity(), ...frames]));
    for (const tail of [[completion(1)], [hand, completion(), completion()]]) {
      for (const frames of [
        [...before, hand, write, writeCompletion, ...after, ...tail],
        [...before, write, writeCompletion, hand, ...after, ...tail],
      ]) {
        const capture = inspect(frames);
        assert.equal(capture[result].length, 0, result);
        assert.equal(capture[submissions][0].outputCompletion?.status, 0);
      }
    }
    assert.equal(inspect([...before, hand, write, writeCompletion, ...after, completion()])[result].length, 1);
    assert.equal(inspect([...before, write, writeCompletion, ...after, hand, completion(1)])[result].length, 1);
  }
});

test('retains measured magnetic cache token writes separately from banking, reads, and unknown formats', () => {
  const m1 = Buffer.from('08c900f416c5da00000000000000000000000000', 'hex');
  const m2Startup = Buffer.from('08ca0174de803b00000000000000000000000000', 'hex');
  const m2 = Buffer.from('08ca00afff07ba00000000000000000000000000', 'hex');
  const complete = (status = 0) => packet({ endpoint: 3, status });
  const capture = inspectSu68Capture(pcap([
    ...identity(), outFrame(m1), complete(), outFrame(m2Startup), complete(0xc0000011), outFrame(m2), complete(),
    outFrame([8, 0xcb, 0, 1, 2, 3, 4]), complete(), outFrame([8, 0xca, 2, 1, 2, 3, 4]), complete(),
    outFrame(Buffer.from(m1).fill(1, 19)), complete(),
    packet({ endpoint: 3, address: 3, complete: false, data: report(m1, txMask) }),
    packet({ data: report(m1, rxMask) }), pageRequest(0xc9),
  ]));
  assert.deepEqual(capture.magneticCacheTokenWrites, [
    { frame: 3, command: 0xc9, tag: 0, tokenHex: 'f416c5da', logicalHex: m1.toString('hex'), outputCompletion: { frame: 4, status: 0 } },
    { frame: 5, command: 0xca, tag: 1, tokenHex: '74de803b', logicalHex: m2Startup.toString('hex'), outputCompletion: { frame: 6, status: 0xc0000011 } },
    { frame: 7, command: 0xca, tag: 0, tokenHex: 'afff07ba', logicalHex: m2.toString('hex'), outputCompletion: { frame: 8, status: 0 } },
  ]);
  assert.deepEqual(capture.magneticWrites, []);
  assert.deepEqual(capture.magneticReadbacks, []);
});

test('keeps magnetic token submissions but not a completion with an overlapping IRP', () => {
  const cap = inspectSu68Capture(pcap([
    ...identity(), outFrame([8, 0xc9, 0, 1, 2, 3, 4]), outFrame([8, 0xca, 1, 5, 6, 7, 8]),
    packet({ endpoint: 3 }), packet({ endpoint: 3 }),
  ]));
  assert.deepEqual(cap.magneticCacheTokenWrites.map(({ frame, tokenHex, outputCompletion }) => [frame, tokenHex, outputCompletion]),
    [[3, '01020304', null], [4, '05060708', null]]);
});

test('retains full DEV_INIT pages and raw settings submissions without asserting device effects', () => {
  const before = Buffer.from('050000010100010a013700000100', 'hex');
  const after = Buffer.from(before);
  after[11] = 2;
  const read = bytes => [pageRequest(1), ...pageFragments(1, bytes, { total: 2, length: 2 })];
  const sent = Buffer.from(settingsShape);
  sent[13] = 2;
  const unknownSettings = Buffer.from(sent);
  unknownSettings[14] = 0;
  const capture = inspectSu68Capture(pcap([
    ...identity(), ...read(before), outFrame(sent), inFrame(sent), packet({ endpoint: 3 }), ...read(after),
    outFrame(unknownSettings), packet({ endpoint: 3, status: 1 }),
    outFrame(sent), outFrame([4]), packet({ endpoint: 3 }), packet({ endpoint: 3 }),
    outFrame(sent),
  ]));
  assert.deepEqual(capture.deviceConfigPages, [before, after].map((bytes, index) => ({
    selector: 1, requestFrame: index === 0 ? 3 : 9, lastFragmentFrame: index === 0 ? 5 : 11,
    fragmentIndexes: [1, 2], status: 'complete',
    advertisedProjectionHex: '05000100', candidateFullHex: bytes.toString('hex'),
  })));
  assert.deepEqual(capture.settingsWrites, [
    { frame: 6, logicalHex: sent.toString('hex'), outputCompletion: { frame: 8, status: 0 } },
    { frame: 12, logicalHex: unknownSettings.toString('hex'), outputCompletion: { frame: 13, status: 1 } },
    { frame: 14, logicalHex: sent.toString('hex'), outputCompletion: null },
    { frame: 18, logicalHex: sent.toString('hex'), outputCompletion: null },
  ]);
  assert.equal(capture.reports.find(r => r.frame === 12).magneticLayerIndex, undefined);
  assert.deepEqual(capture.ignored, [{ frame: 13, reason: 'Output completion failed' }]);
  assert.deepEqual(capture.lightingPages, []);
});

test('withholds full configuration bytes without a complete ordered attributed exchange', () => {
  const first = devInitReply(0);
  const second = devInitReply(0, { index: 2 });
  const request = pageRequest(1, 2n);
  const inspect = frames => inspectSu68Capture(pcap([...identity(), ...frames])).deviceConfigPages;
  assert.deepEqual(inspect([first, second]), []);
  for (const [frames, expected] of [
    [[request], ['unknown']], [[request, first], ['partial']], [[request, second, first], ['invalid']],
    [[request, first, devInitReply(0, { index: 2, length: 3 })], ['invalid']],
    [[request, first, pageRequest(1), first, second], ['invalid', 'invalid']],
    [[request, first, second, packet({ endpoint: 3, status: 1 })], ['invalid']],
  ]) {
    const pages = inspect(frames);
    assert.deepEqual(pages.map(p => p.status), expected);
    assert.ok(pages.every(p => p.candidateFullHex === null && p.advertisedProjectionHex === null));
  }
});

test('reports measured DEV_INIT and layer-setting indices only for exact known shapes', () => {
  const reports = frames => inspectSu68Capture(pcap([...identity(), ...frames])).reports;
  const settings = [];
  for (let programming = 0; programming <= 2; programming++) {
    for (let magnetic = 0; magnetic <= 2; magnetic++) {
      settings.push(layerSettings({ programming, magnetic }));
    }
  }

  const positive = reports([devInitReply(2), ...settings, devInitReply(0)]);
  assert.equal(positive[0].name, 'DEV_INIT');
  assert.equal(positive[0].activeMagneticLayer, 2);
  assert.equal('programmingLayerIndex' in positive[0], false);
  assert.equal('magneticLayerIndex' in positive[0], false);
  positive.slice(1, 10).forEach((entry, i) => {
    assert.deepEqual(
      [entry.direction, entry.command, entry.programmingLayerIndex, entry.magneticLayerIndex],
      ['out', 0x02, Math.floor(i / 3), i % 3],
    );
    assert.equal(entry.name, undefined);
    assert.equal('activeMagneticLayer' in entry, false);
  });
  assert.equal(positive.at(-1).name, 'DEV_INIT');
  assert.equal(positive.at(-1).activeMagneticLayer, 0);

  const negatives = reports([
    // A request, a non-first/short fragment, and an out-of-range active layer.
    devInitRequest(2),
    devInitReply(2, { total: 3 }),
    devInitReply(2, { index: 2 }),
    devInitReply(2, { length: 3 }),
    devInitReply(2, { selector: 0x02 }),
    devInitReply(3),
    // Inbound settings, out-of-range candidates, and shapes that differ from
    // the measured command or its invariant bytes.
    layerSettings({ programming: 1, magnetic: 2, endpoint: 0x83 }),
    layerSettings({ programming: 3 }),
    layerSettings({ magnetic: 3 }),
    layerSettings({ mutate: logical => { logical[2] = 0x04; } }),
    layerSettings({ mutate: logical => { logical[5] = 0x02; } }),
    // Generic 0x02 payload stays an unannotated command.
    packet({ endpoint: 0x03, complete: false, data: report([8, 2], txMask) }),
  ]);
  assert.equal(negatives.length, 12);
  for (const entry of negatives) {
    assert.equal('activeMagneticLayer' in entry, false);
    assert.equal('programmingLayerIndex' in entry, false);
    assert.equal('magneticLayerIndex' in entry, false);
  }
  assert.equal(negatives.at(-1).command, 0x02);
  assert.equal(negatives.at(-1).name, undefined);
});

test('retains exact macro sequence requests and replies independently for all Programming layers', () => {
  const selectors = ['03', '05', '14'];
  const requestHex = selector => `0800${selector}${'00'.repeat(17)}`;
  const firstHex = selector => `0800${selector}02000100030102030405060708090a0b0c`;
  const finalHex = selector => `0800${selector}0200020002e1e2f3f4f5f6f7f8f9fafbfc`;
  const capture = inspectSu68Capture(pcap([
    ...identity(), ...selectors.map(selector => pageRequest(Number.parseInt(selector, 16))),
    ...selectors.map(selector => inFrame(Buffer.from(firstHex(selector), 'hex'))),
    ...selectors.map(selector => inFrame(Buffer.from(finalHex(selector), 'hex'))),
  ]));
  assert.deepEqual(capture.macroSequencePages, selectors.map((selector, i) => ({
    selector: Number.parseInt(selector, 16), layer: i + 1, requestFrame: i + 3,
    requestLogicalHex: requestHex(selector),
    precedingDescriptor: null,
    fragments: [
      { frame: i + 6, index: 1, total: 2, advertisedLength: 3, logicalHex: firstHex(selector) },
      { frame: i + 9, index: 2, total: 2, advertisedLength: 2, logicalHex: finalHex(selector) },
    ],
    status: 'complete', candidateFullHex: '0102030405060708090a0b0ce1e2', hostLayoutCandidate: null,
  })));
  const names = selectors.map((_, i) => `KEY_M${i + 1}_SEQ_INIT`);
  assert.deepEqual(capture.reports.map(entry => entry.name), [...names, ...names, ...names]);
  assert.deepEqual(capture.reports.at(-1).fragment, { index: 2, total: 2 });
  assert.deepEqual(capture.macros, []);
  assert.deepEqual(capture.programmingPages, []);
  assert.deepEqual(capture.lightingPages, []);
  assert.deepEqual(capture.ignored, []);
});

test('links the latest complete same-layer descriptor to each sequence request', () => {
  const readDescriptor = (selector, count) => {
    const bytes = candidatePrefix();
    bytes.writeUInt16LE(count, 4);
    return [pageRequest(selector), ...pageFragments(selector, bytes)];
  };
  const capture = inspectSu68Capture(pcap([
    ...identity(), ...readDescriptor(0x02, 6), ...readDescriptor(0x04, 0),
    ...readDescriptor(0x13, 1), ...readDescriptor(0x13, 0x0102),
    outFrame(Buffer.from([0x04, 0xc3])), packet({ endpoint: 0x03 }), outFrame([0x10]), pageRequest(0x0d),
    pageRequest(0x03), pageRequest(0x05), pageRequest(0x14),
    pageFragment(0x03, 1, Buffer.from([1, 0]), { total: 1, length: 2 }),
  ]));
  assert.deepEqual(capture.macroSequencePages.map(page => [page.status, page.precedingDescriptor]), [
    ['complete', { selector: 0x02, requestFrame: 3, allStepCount: 6 }],
    ['no-reply', { selector: 0x04, requestFrame: 405, allStepCount: 0 }],
    ['no-reply', { selector: 0x13, requestFrame: 1209, allStepCount: 0x0102 }],
  ]);
});

test('does not link a stale, incomplete, or contradicted macro descriptor', () => {
  const request = pageRequest(0x03);
  const fragments = pageFragments(0x02, candidatePrefix());
  const descriptor = [pageRequest(0x02), ...fragments];
  const setting = outFrame(settingsShape);
  const malformed = packet({ endpoint: 0x83, data: Buffer.of(4, 0) });
  const failed = packet({ endpoint: 0x03, status: 1 });
  for (const frames of [
    [request, ...descriptor],                                // later descriptor
    [pageRequest(0x02), ...fragments.slice(0, -1), request, fragments.at(-1)],
    [...descriptor, pageRequest(0x05)],                       // different layer
    [...descriptor, pageRequest(0x02), fragments[0], request], // newer incomplete descriptor
    [...descriptor, setting, request],                       // potential mutation after completion
    [descriptor[0], setting, ...fragments, request],          // potential mutation during descriptor read
    [descriptor[0], ...fragments.toReversed(), request],      // unordered even though all indexes are present
    [...descriptor, outFrame(Buffer.from([0xff])), request], // unclassified outbound report
    [...descriptor, outFrame([8, 0, 0x06, 1]), request],      // unmeasured INIT payload
    [...descriptor, pageRequest(0xff), request],             // unclassified INIT selector
    [...descriptor, pageRequest(0xc1), request],             // opaque INIT cache selector
    [...descriptor, outFrame([0x10, 1]), request],           // unmeasured DEV_INFO payload
    [...descriptor, malformed, request],                     // lost target report
    [...descriptor, failed, request],                        // failed output before the request
    [...descriptor, request, fragments.at(-1)],               // later duplicate contradicts selected descriptor
    [...descriptor, pageRequest(0x03, 2n), failed],            // sequence request completion failed
  ]) {
    const [page] = inspectSu68Capture(pcap([...identity(), ...frames])).macroSequencePages;
    assert.equal(page.precedingDescriptor, null);
  }
});

test('distinguishes captured descriptor echoes from the stored macro steps', () => {
  const descriptor = Buffer.alloc(4808);
  const prefix = Buffer.from('f44ffc930400000000000100ff000000000100000000000000000000000000011e000000', 'hex');
  descriptor.set(prefix);
  descriptor[328] = 1;
  descriptor.writeUInt16LE(4, 348);
  const base = [...identity(), pageRequest(0x02), ...pageFragments(0x02, descriptor)];
  const reply = bytes => pageFragments(0x03, bytes, { total: 3, length: 4 });
  // Both the exact native echo and the stock reply with a changed final tail
  // have the expected 7N length and repeat the first two descriptor payloads.
  for (const tail of ['00000000', '01000100']) {
    const echoed = Buffer.concat([prefix.subarray(0, 24), Buffer.from(tail, 'hex')]);
    const [page] = inspectSu68Capture(pcap([...base, pageRequest(0x03), ...reply(echoed)])).macroSequencePages;
    assert.equal(page.status, 'complete');
    assert.equal(page.precedingDescriptor.allStepCount, 4);
    assert.equal(page.candidateFullHex, echoed.toString('hex'));
    assert.equal(page.hostLayoutCandidate, null);
  }

  const stored = Buffer.from('0100110018020a000000000001010303030304040000000001000100', 'hex');
  const [page] = inspectSu68Capture(pcap([
    ...base, pageRequest(0x06), ...pageFragments(0x06, Buffer.alloc(218), { total: 19, length: 2 }),
    pageRequest(0x03), ...reply(stored),
  ])).macroSequencePages;
  assert.equal(page.candidateFullHex, stored.toString('hex'));
  assert.deepEqual(page.hostLayoutCandidate, [{ recordIndex: 5, steps: [
    { interval: 1, type: 0, keyColumn: 1, keyRow: 3, mouseButton: 0, status: 1 },
    { interval: 17, type: 0, keyColumn: 1, keyRow: 3, mouseButton: 0, status: 0 },
    { interval: 536, type: 0, keyColumn: 3, keyRow: 4, mouseButton: 0, status: 1 },
    { interval: 10, type: 0, keyColumn: 3, keyRow: 4, mouseButton: 0, status: 0 },
  ] }]);
});

test('decodes field-wise macro data only from exact same-layer capture pairs', () => {
  const descriptor = (count, selector = 0x02) => {
    const candidate = Buffer.alloc(4808);
    candidate.writeUInt16LE(count, 4);
    candidate[328] = 1;
    candidate.writeUInt16LE(2, 348);
    candidate[1992] = 1;
    candidate.writeUInt16LE(1, 2012);
    // A stale step value in a non-macro record does not advance the cursor.
    candidate.writeUInt16LE(0x1234, 412);
    return [pageRequest(selector), ...pageFragments(selector, candidate)];
  };
  const sequence = Buffer.from('3412cdab0102030405060708090aefbe0b0c0d0e0f', 'hex');
  const reply = (selector, bytes) => [
    pageFragment(selector, 1, bytes.subarray(0, 12), { total: 2, length: 12 }),
    pageFragment(selector, 2, bytes.subarray(12), { total: 2, length: bytes.length - 12 }),
  ];
  const inspect = frames => inspectSu68Capture(pcap([...identity(), ...frames]));
  const read = frames => inspect(frames).macroSequencePages[0];
  for (const allStepCount of [0, 3, 4]) {
    const [page] = inspect(descriptor(allStepCount)).programmingPages;
    assert.equal(page.descriptorAllStepCount, allStepCount);
    assert.deepEqual(page.macroDescriptorCandidate, {
      recordStepTotal: 3,
      records: [{ recordIndex: 5, stepCount: 2 }, { recordIndex: 31, stepCount: 1 }],
    });
  }
  const request = pageRequest(0x03);
  const parts = reply(0x03, sequence);
  const base = descriptor(3);
  const expected = [
    { recordIndex: 5, steps: [
      { interval: 0x1234, type: 1, keyColumn: 3, keyRow: 5, mouseButton: 7, status: 9 },
      { interval: 0xabcd, type: 2, keyColumn: 4, keyRow: 6, mouseButton: 8, status: 10 },
    ] },
    { recordIndex: 31, steps: [
      { interval: 0xbeef, type: 11, keyColumn: 12, keyRow: 13, mouseButton: 14, status: 15 },
    ] },
  ];
  for (const [descriptorSelector, sequenceSelector, otherDescriptor] of [
    [0x02, 0x03, 0x04], [0x04, 0x05, 0x13], [0x13, 0x14, 0x02],
  ]) {
    const complete = read([
      ...descriptor(3, descriptorSelector), pageRequest(sequenceSelector), pageRequest(otherDescriptor),
      ...reply(sequenceSelector, sequence), pageRequest(descriptorSelector), outFrame(settingsShape),
    ]);
    assert.deepEqual(complete.hostLayoutCandidate, expected);
    assert.equal(complete.candidateFullHex, sequence.toString('hex'));
  }

  for (const frames of [
    [request, ...parts],
    [...descriptor(3, 0x13), request, ...parts],
    [...descriptor(0), request, ...parts],
    [...descriptor(4), request, ...parts],
    [...base, request, outFrame(settingsShape), ...parts],
    [...base, request, parts[0], outFrame(Buffer.of(0xff)), parts[1]],
    [...base, request, parts[0], outFrame([8, 0, 0x06, 1]), parts[1]],
    [...base, request, parts[0], pageRequest(0xff), parts[1]],
    [...base, request, parts[0], pageRequest(0xc1), parts[1]],
    [...base, request, parts[0], outFrame([0x10, 1]), parts[1]],
    [...base, request, parts[0], pageRequest(0x02), parts[1]],
    [...base, request, ...reply(0x03, sequence.subarray(0, -1))],
    [...base, request, ...reply(0x03, Buffer.concat([sequence, Buffer.of(0xff)]))],
    [...descriptor(3, 0x04), pageRequest(0x14), ...reply(0x14, sequence)],
  ]) {
    const result = read(frames);
    assert.equal(result.status, 'complete');
    assert.notEqual(result.candidateFullHex, null);
    assert.equal(result.hostLayoutCandidate, null);
  }
  assert.equal(read([...base, request, parts[0]]).hostLayoutCandidate, null);

  const handIrp = 12n;
  const hand = packet({ endpoint: 0x03, complete: false, irp: handIrp, data: report([4, 0x12], txMask) });
  const completion = options => packet({ endpoint: 0x03, irp: handIrp, ...options });
  const truncated = completion({ data: Buffer.of(1, 2) }).subarray(0, -1);
  truncated.writeUInt32LE(truncated.length - 16, 8);
  for (const frames of [
    [hand, parts[1], completion({ status: 1 })],
    [hand, parts[1], truncated],
    [hand, parts[1], hand, completion(), completion()],
  ]) {
    const result = read([...base, request, parts[0], ...frames]);
    assert.equal(result.status, 'complete');
    assert.equal(result.candidateFullHex, sequence.toString('hex'));
    assert.equal(result.hostLayoutCandidate, null);
  }

  const failedBeforeRequest = read([...base, hand, request, ...parts, completion({ status: 1 })]);
  assert.equal(failedBeforeRequest.precedingDescriptor, null);
  for (const frames of [
    [...base, request, parts[0], hand, parts[1], completion()],
    [...base, request, ...parts, hand, completion({ status: 1 })],
    [...base, request, ...parts, hand, hand, completion(), completion()],
  ]) {
    assert.deepEqual(read(frames).hostLayoutCandidate, expected);
  }
});

test('keeps raw macro sequence bytes but never pairs them across INIT session markers', () => {
  const candidate = Buffer.alloc(4808);
  candidate.writeUInt16LE(2, 4);
  candidate[328] = 1; // Record 5 is in macro mode with two steps.
  candidate.writeUInt16LE(2, 348);
  const descriptor = () => [pageRequest(0x02), ...pageFragments(0x02, candidate)];
  const sequence = Buffer.from('01005e0001010101030300000100', 'hex');
  const parts = pageFragments(0x03, sequence, { total: 2, length: 2 });
  const inspect = frames => {
    const [page] = inspectSu68Capture(pcap([...identity(), ...frames])).macroSequencePages;
    assert.equal(page.status, 'complete');
    assert.equal(page.candidateFullHex, sequence.toString('hex'));
    return page;
  };
  for (const marker of [0x00, 0xfe]) {
    const before = inspect([...descriptor(), pageRequest(marker), pageRequest(0x03), ...parts]);
    assert.equal(before.precedingDescriptor, null);
    assert.equal(before.hostLayoutCandidate, null);
    const during = inspect([...descriptor(), pageRequest(0x03), parts[0], pageRequest(marker), parts[1]]);
    assert.equal(during.precedingDescriptor?.allStepCount, 2);
    assert.equal(during.hostLayoutCandidate, null);
    const fresh = inspect([pageRequest(marker), ...descriptor(), pageRequest(0x03), ...parts, pageRequest(marker)]);
    assert.deepEqual(fresh.precedingDescriptor, { selector: 0x02, requestFrame: 4, allStepCount: 2 });
    assert.equal(fresh.hostLayoutCandidate?.[0]?.steps.length, 2);
  }
});

test('does not credit readback to INIT lookalikes with nonzero payload bytes', () => {
  const tailVariant = selector => outFrame([8, 0, selector, ...Buffer.alloc(16), 1]);
  const descriptor = candidatePrefix();
  descriptor.writeUInt16LE(2, 4);
  const fragments = pageFragments(0x02, descriptor);
  const sequenceReply = pageFragment(0x03, 1, Buffer.of(1, 2), { total: 1, length: 2 });
  const badDescriptor = inspectSu68Capture(pcap([
    ...identity(), tailVariant(0x02), ...fragments, pageRequest(0x03), sequenceReply,
  ]));
  assert.equal(badDescriptor.programmingPages[0].status, 'invalid');
  assert.equal(badDescriptor.programmingPages[0].candidateFullPrefixHex, null);
  assert.equal(badDescriptor.macroSequencePages[0].precedingDescriptor, null);
  assert.equal(badDescriptor.macroSequencePages[0].status, 'complete');

  const badSequence = inspectSu68Capture(pcap([
    ...identity(), pageRequest(0x02), ...fragments, tailVariant(0x03), sequenceReply,
  ]));
  assert.equal(badSequence.programmingPages[0].status, 'complete');
  assert.equal(badSequence.macroSequencePages[0].status, 'invalid');
  assert.equal(badSequence.macroSequencePages[0].requestLogicalHex, `080003${'00'.repeat(16)}01`);
  assert.equal(badSequence.macroSequencePages[0].candidateFullHex, null);
  assert.equal(badSequence.macroSequencePages[0].fragments.length, 1);
  assert.deepEqual(badSequence.ignored, [{ frame: 405, reason: 'Unmeasured INIT request payload' }]);

  const captured = inspectSu68Capture(pcap([
    ...identity(), tailVariant(0x19), ...Array.from({ length: 88 }, (_, i) => fragment(i + 1)),
    tailVariant(0x11), pageFragment(0x11, 1, Buffer.alloc(12), { total: 2, length: 6 }),
    pageFragment(0x11, 2, Buffer.alloc(12), { total: 2, length: 6 }),
  ]));
  assert.equal(captured.banks[0].status, 'invalid');
  assert.equal(captured.banks[0].fullHex, null);
  assert.equal(captured.lightingPages[0].status, 'invalid');
  assert.equal(captured.lightingPages[0].candidateFullHex, null);
});

test('distinguishes no macro sequence reply, missing indexes, and contradictory framing', () => {
  const request = pageRequest(0x05);
  const part = (index, options = {}) => pageFragment(0x05, index, Buffer.alloc(12, index), { total: 3, ...options });
  const inspect = frames => inspectSu68Capture(pcap([...identity(), request, ...frames])).macroSequencePages[0];
  for (const [frames, indexes, status] of [
    [[], [], 'no-reply'],
    [[part(1)], [1], 'partial'],
    [[part(2), part(3)], [2, 3], 'partial'],
    [[part(1), part(3)], [1, 3], 'partial'],
    [[part(1), part(3), part(2)], [1, 3, 2], 'invalid'],
    [[part(1), part(2), part(3), part(3)], [1, 2, 3, 3], 'invalid'],
    [[part(1), part(2, { total: 2 })], [1, 2], 'invalid'],
    [[part(0)], [0], 'invalid'],
    [[part(4)], [4], 'invalid'],
    [[part(1, { total: 0 })], [1], 'invalid'],
    [[part(1, { length: 0 })], [1], 'invalid'],
    [[part(3, { length: 13 })], [3], 'invalid'],
  ]) {
    const page = inspect(frames);
    assert.equal(page.status, status);
    assert.deepEqual(page.fragments.map(fragment => fragment.index), indexes);
    assert.equal(page.candidateFullHex, null);
  }
});

test('bounds macro sequence candidates to the stock 24,576-byte buffer', () => {
  const selector = 0x14;
  const inspect = frames => inspectSu68Capture(pcap([...identity(), pageRequest(selector), ...frames])).macroSequencePages[0];
  const data = Buffer.alloc(24_576, 0xa5);
  const page = inspect(pageFragments(selector, data, { total: 2048, length: 12 }));
  assert.equal(page.status, 'complete');
  assert.equal(page.candidateFullHex, data.toString('hex'));
  const overrun = inspect([pageFragment(selector, 1, Buffer.alloc(12), { total: 2049, length: 1 })]);
  assert.equal(overrun.status, 'invalid');
  assert.equal(overrun.candidateFullHex, null);
});

test('isolates macro sequence requests and rejects failed, truncated, or overlapping exchanges', () => {
  const selector = 0x03;
  const request = pageRequest(selector, 2n);
  const first = pageFragment(selector, 1, Buffer.alloc(12, 0x11), { total: 2 });
  const final = pageFragment(selector, 2, Buffer.alloc(12, 0x22), { total: 2 });
  const inspect = frames => inspectSu68Capture(pcap([...identity(), ...frames])).macroSequencePages;

  const overlap = inspect([request, first, request, first, final]);
  assert.deepEqual(overlap.map(page => [page.status, page.candidateFullHex, page.fragments.map(part => part.frame)]), [
    ['invalid', null, [4]], ['invalid', null, [6, 7]],
  ]);
  const repeated = inspect([request, first, final, pageRequest(selector), first, final]);
  assert.deepEqual(repeated.map(page => [page.status, page.requestFrame, page.fragments.map(part => part.frame)]), [
    ['complete', 3, [4, 5]], ['complete', 6, [7, 8]],
  ]);

  const truncated = Buffer.from(final.subarray(0, -1));
  truncated.writeUInt32LE(truncated.length - 16, 8); // Snaplen cut; original and data lengths remain intact.
  for (const [frames, retained] of [
    [[request, first, truncated], [1]],
    [[request, first, final, packet({ endpoint: 0x03, status: 1 })], [1, 2]],
    [[request, packet({ endpoint: 0x03, status: 1 })], []],
    [[request, first, packet({ status: 1, data: final.subarray(43) })], [1]],
  ]) {
    const [page] = inspect(frames);
    assert.equal(page.status, 'invalid');
    assert.equal(page.candidateFullHex, null);
    assert.deepEqual(page.fragments.map(part => part.index), retained);
  }

  const otherRequest = packet({ endpoint: 0x03, complete: false, irp: 10n, data: report([8, 0, 5], txMask) });
  const otherReply = pageFragment(5, 1, Buffer.alloc(12), { total: 1, length: 1 });
  const failed = packet({ endpoint: 0x03, irp: 2n, status: 1 });
  assert.deepEqual(inspect([request, first, otherRequest, otherReply, failed, final]).map(page => page.status), [
    'invalid', 'complete',
  ]);
});

test('attributes macro sequence evidence only after the target descriptor on MI_02', () => {
  const request = report([8, 0, 0x03], txMask);
  const reply = report([8, 0, 0x03, 1, 0, 1, 0, 1, 0x55], rxMask);
  const out = options => packet({ endpoint: 0x03, complete: false, data: request, ...options });
  const input = options => packet({ data: reply, ...options });
  const beforeOrWrongTarget = [
    out(), input(), ...identity(), ...identity(0x2233, 0x62, 9),
    out({ address: 9 }), input({ address: 9 }),
    out({ endpoint: 0x04 }), input({ endpoint: 0x84 }),
    out({ transfer: 2 }), input({ transfer: 2 }),
    out({ complete: true }), input({ complete: false }),
  ];
  const capture = inspectSu68Capture(pcap([...beforeOrWrongTarget, input()]));
  assert.deepEqual(capture.macroSequencePages, []);
  assert.deepEqual(capture.ignored, [{ frame: 15, reason: 'Macro sequence fragment without a captured request' }]);

  const [page] = inspectSu68Capture(pcap([
    ...beforeOrWrongTarget, out(), input({ address: 9 }), input({ endpoint: 0x84 }), input({ complete: false }),
    pageFragment(5, 1, Buffer.alloc(12), { total: 1 }),
  ])).macroSequencePages;
  assert.equal(page.requestFrame, 15);
  assert.equal(page.status, 'no-reply');
  assert.deepEqual(page.fragments, []);
});

test('reports exact stock macro records and ordered steps without claiming stored pages', () => {
  for (const fixture of macroFixtures) {
    assert.equal(fixture.recordBytes.length, 20);
    fixture.stepBytes.forEach(step => assert.equal(step.length, 20));
    const capture = inspectSu68Capture(pcap([
      ...identity(), outFrame(fixture.recordBytes), ...fixture.stepBytes.map(outFrame),
    ]));
    assert.deepEqual(capture.macros, [{
      requestFrame: 3,
      assignedRow: 0,
      assignedColumn: fixture.assignedColumn,
      allStepCount: fixture.stepCount,
      stepCount: fixture.stepCount,
      opaqueBytes: [0, 1, 0x1e, 0],
      headerShape: 'measured',
      recordLogicalHex: fixture.record,
      outputCompletion: null,
      stepIndexes: fixture.expectedSteps.map(step => step.index),
      steps: fixture.expectedSteps.map((step, index) => ({
        ...step, frame: index + 4, logicalHex: fixture.stepBytes[index].toString('hex'), outputCompletion: null,
      })),
      status: 'observed',
    }]);
    assert.deepEqual(capture.macroSequencePages, []);
    const record = capture.reports.find(entry => entry.macroRecord);
    assert.deepEqual(record.macroRecord, {
      assignedRow: 0, assignedColumn: fixture.assignedColumn, allStepCount: fixture.stepCount, stepCount: fixture.stepCount, opaqueBytes: [0, 1, 0x1e, 0],
      headerShape: 'measured', recordLogicalHex: fixture.record,
    });
    const firstStep = capture.reports.find(entry => entry.macroStep);
    assert.deepEqual(firstStep.macroStep, {
      assignedRow: 0, assignedColumn: fixture.assignedColumn, stepCount: fixture.stepCount, ...fixture.expectedSteps[0],
    });
    assert.equal('bytes' in capture.macros[0], false);
    assert.equal('page' in capture.macros[0], false);
  }
});

test('groups nonzero macro destinations using per-record counts, not the aggregate count', () => {
  const [fixture] = macroFixtures;
  // Synthetic values exercise fields recovered in stock IL; the archive has
  // only row-zero assignments and equal aggregate and per-record counts.
  const record = Buffer.from(fixture.recordBytes);
  record.writeUInt16LE(0x0106, 4);
  record.set([4, 14], 6);
  const steps = fixture.stepBytes.map(bytes => {
    const step = Buffer.from(bytes);
    step.set([14, 4], 8);
    return step;
  });
  const inspect = frames => inspectSu68Capture(pcap([...identity(), ...frames.map(outFrame)]));
  const [complete] = inspect([record, ...steps]).macros;
  assert.equal(complete.status, 'observed');
  assert.equal(complete.allStepCount, 0x0106);
  assert.equal(complete.stepCount, 6);
  assert.deepEqual([complete.assignedRow, complete.assignedColumn], [4, 14]);
  assert.deepEqual(complete.steps.map(({ row, column }) => [row, column]),
    fixture.expectedSteps.map(({ row, column }) => [row, column]));
  for (const conflicting of [changed(steps[1], 9, 3), changed(steps[1], 8, 13)]) {
    const [invalid] = inspect([record, steps[0], conflicting]).macros;
    assert.equal(invalid.status, 'invalid');
    assert.deepEqual(invalid.stepIndexes, [0]);
  }

  // Both copies of the per-record count must preserve the high byte, too.
  record.writeUInt16LE(0x0102, 9);
  const first = steps[0];
  first.writeUInt16LE(0x0102, 3);
  first.writeUInt16LE(0x0102, 10);
  const [partial] = inspect([record, first]).macros;
  assert.equal(partial.status, 'partial');
  assert.equal(partial.stepCount, 0x0102);
  assert.deepEqual(partial.stepIndexes, [0]);
  assert.equal(inspect([record, changed(first, 11, 0)]).macros[0].status, 'invalid');
});

test('retains opaque macro header variants with exact submission and step frames', () => {
  const [fixture] = macroFixtures;
  const record = Buffer.from(fixture.recordBytes);
  record.set([1, 0, 0x34, 0x12], 11);
  const steps = fixture.stepBytes.flatMap(bytes => [outFrame(bytes), inFrame([4])]);
  const [variant] = inspectSu68Capture(pcap([...identity(), outFrame(record), ...steps])).macros;
  assert.deepEqual(variant, {
    requestFrame: 3,
    assignedRow: 0,
    assignedColumn: fixture.assignedColumn,
    allStepCount: fixture.stepCount,
    stepCount: fixture.stepCount,
    opaqueBytes: [1, 0, 0x34, 0x12],
    headerShape: 'variant',
    recordLogicalHex: record.toString('hex'),
    outputCompletion: null,
    stepIndexes: fixture.expectedSteps.map(step => step.index),
    steps: fixture.expectedSteps.map((step, index) => ({
      ...step, frame: 4 + 2 * index, logicalHex: fixture.stepBytes[index].toString('hex'), outputCompletion: null,
    })),
    status: 'observed',
  });
  const [withoutSteps] = inspectSu68Capture(pcap([...identity(), outFrame(record)])).macros;
  assert.equal(withoutSteps.headerShape, 'variant');
  assert.equal(withoutSteps.status, 'partial');
  assert.deepEqual(withoutSteps.steps, []);
});

test('pairs only unambiguous macro header and step USB completions without claiming device acceptance', () => {
  const fixture = macroFixtures[1];
  const out = (bytes, irp) => packet({ endpoint: 0x03, complete: false, irp, data: report(bytes, txMask) });
  const [first, second, third] = fixture.stepBytes;
  const capture = inspectSu68Capture(pcap([
    ...identity(), out(fixture.recordBytes, 3n), out(first, 4n),
    packet({ endpoint: 0x03, irp: 3n, address: 9 }),
    packet({ endpoint: 0x83, irp: 4n }),
    packet({ endpoint: 0x03, irp: 4n, status: 1 }),
    packet({ endpoint: 0x03, irp: 3n }),
    out(second, 4n), out(third, 4n),
    ...fixture.stepBytes.slice(3).map((bytes, index) => out(bytes, BigInt(5 + index))),
    pageRequest(2), packet({ endpoint: 0x03, irp: 4n }),
  ]));
  const [macro] = capture.macros;
  assert.equal(macro.status, 'observed');
  assert.deepEqual(macro.outputCompletion, { frame: 8, status: 0 });
  assert.deepEqual(macro.steps.map(step => step.outputCompletion), [
    { frame: 7, status: 1 }, null, null,
    ...fixture.stepBytes.slice(3).map(() => null),
  ]);
  assert.deepEqual(capture.programmingWrites, [
    { frame: macro.requestFrame, command: 3, logicalHex: macro.recordLogicalHex, outputCompletion: macro.outputCompletion },
    ...macro.steps.map(({ frame, logicalHex, outputCompletion }) => ({ frame, command: 4, logicalHex, outputCompletion })),
  ]);
  assert.deepEqual(capture.ignored, [{ frame: 7, reason: 'Output completion failed' }]);
});

test('retains exact Programming submissions outside measured macro framing', () => {
  const clear = Buffer.from('0803020000000005000000000000000000000000', 'hex');
  const otherRecord = Buffer.from('0803010000000005100000000000000000000000', 'hex');
  const unknownStep = changed(macroFixtures[0].stepBytes[0], 19, 2);
  const out = (bytes, irp, options = {}) => packet({
    endpoint: 0x03, complete: false, irp, data: report(bytes, txMask), ...options,
  });
  const capture = inspectSu68Capture(pcap([
    ...identity(), out(clear, 3n), out(otherRecord, 4n), inFrame(clear),
    out(clear, 5n, { endpoint: 0x04 }), out(otherRecord, 5n, { address: 9 }),
    packet({ endpoint: 0x03, irp: 4n, status: 1 }),
    out(unknownStep, 5n), packet({ endpoint: 0x03, irp: 3n }),
    packet({ endpoint: 0x03, irp: 5n, address: 9 }),
  ]));
  assert.deepEqual(capture.programmingWrites, [
    { frame: 3, command: 3, logicalHex: clear.toString('hex'), outputCompletion: { frame: 10, status: 0 } },
    { frame: 4, command: 3, logicalHex: otherRecord.toString('hex'), outputCompletion: { frame: 8, status: 1 } },
    { frame: 9, command: 4, logicalHex: unknownStep.toString('hex'), outputCompletion: null },
  ]);
  assert.deepEqual(capture.macros, []);
  assert.deepEqual(capture.programmingPages, []);
  assert.deepEqual(capture.macroSequencePages, []);
});

test('rejects macro lookalikes, malformed shapes, and non-target directions', () => {
  const stock = macroFixtures[0];
  const steps = stock.stepBytes;
  const inspect = frames => inspectSu68Capture(pcap([...identity(), ...frames]));

  // Remap, DKS and clear records share the 08 03 01 prefix but not the macro
  // type or counts. Inbound copies of the same bytes are not writes.
  const lookalikes = [
    '0803010000000005000003050000000001000000',
    '0803010000000005040004010000000000140000',
    '0803010000000005100000000000000000000000',
    '080a000b00000000000000000000000000000000',
  ].map(hex => outFrame(Buffer.from(hex, 'hex')));
  const malformedRecords = [
    changed(stock.recordBytes, 4, 5),               // aggregate is below the destination's count
    changed(stock.recordBytes, 9, 0),               // zero steps
    changed(stock.recordBytes, 8, 0x02),            // media type
    changed(stock.recordBytes, 8, 0x03),            // FN type
    changed(stock.recordBytes, 6, 5),               // assigned row outside the 5x15 matrix
    changed(stock.recordBytes, 7, 15),              // assigned column outside the 5x15 matrix
    changed(stock.recordBytes, 15, 0x01),           // nonzero trailing byte
  ].map(bytes => outFrame(bytes));
  for (const capture of [
    inspect([inFrame(stock.recordBytes), ...steps.map(inFrame)]),
    inspect([...lookalikes, ...malformedRecords]),
  ]) {
    assert.deepEqual(capture.macros, []);
    for (const entry of capture.reports) {
      assert.equal('macroRecord' in entry, false);
      assert.equal('macroStep' in entry, false);
    }
  }

  // Individual malformed steps stay unannotated, including a bad index, a
  // non-0/1 edge, and coordinates outside the observed zero-based column and
  // one-based row encoding.
  const malformedSteps = [
    changed(steps[0], 5, 6),                          // index == count
    changed(steps[0], 10, 7),                         // repeated count differs
    changed(steps[0], 8, 15),                         // assigned column outside the matrix
    changed(steps[0], 9, 5),                          // assigned row outside the matrix
    changed(steps[0], 7, 0),                          // missing step constant
    changed(steps[0], 17, 15),                        // column out of range
    changed(steps[0], 18, 0),                         // zero-based row is not observed
    changed(steps[0], 18, 6),                         // row out of range
    changed(steps[0], 19, 2),                         // edge must be 0 or 1
  ];
  const capture = inspect([...malformedSteps.map(outFrame)]);
  assert.deepEqual(capture.macros, []);
  for (const entry of capture.reports) assert.equal('macroStep' in entry, false);
});

test('keeps macro step counts ordered and does not infer a write from wrappers alone', () => {
  const [fixture] = macroFixtures;
  const inspect = frames => inspectSu68Capture(pcap([...identity(), ...frames]));

  const partial = inspect([outFrame(fixture.recordBytes), ...fixture.stepBytes.slice(0, -1).map(outFrame)]);
  assert.deepEqual(partial.macros[0].stepIndexes, [0, 1, 2, 3, 4]);
  assert.equal(partial.macros[0].status, 'partial');

  const outOfOrder = inspect([
    outFrame(fixture.recordBytes), outFrame(fixture.stepBytes[0]), outFrame(fixture.stepBytes[2]),
  ]);
  assert.deepEqual(outOfOrder.macros[0].stepIndexes, [0]);
  assert.equal(outOfOrder.macros[0].status, 'invalid');

  const separated = inspect([
    outFrame(fixture.recordBytes), outFrame(fixture.stepBytes[0]),
    outFrame(Buffer.from('08e2ff0000000000000000000000000000000000', 'hex')),
    ...fixture.stepBytes.slice(1).map(outFrame),
  ]);
  assert.deepEqual(separated.macros[0].stepIndexes, [0]);
  assert.equal(separated.macros[0].status, 'partial');

  // 08 e1 / 08 e2 are only the record wrapper; they imply no macro write.
  const wrapper = inspect([
    outFrame(Buffer.from('08e1000000000000000000000000000000000000', 'hex')),
    outFrame(Buffer.from('08e2000000000000000000000000000000000000', 'hex')),
  ]);
  assert.deepEqual(wrapper.macros, []);
  for (const entry of wrapper.reports) {
    assert.equal('macroRecord' in entry, false);
    assert.equal('macroStep' in entry, false);
  }
});

test('retains a complete five-byte wireless configuration without interpreting the other bytes', () => {
  const bytes = Buffer.from('0409cd20ab', 'hex');
  const result = inspectSu68Capture(pcap([
    ...identity(), pageRequest(0x0f), pageFragment(0x0f, 1, bytes, { total: 1, length: 5 }),
    pageRequest(0x0f), pageFragment(0x0f, 1, bytes, { total: 1, length: 4 }),
  ]));
  assert.deepEqual(result.wirelessConfigPages.map(page => [page.status, page.candidateFullHex]), [
    ['complete', bytes.toString('hex')], ['unknown', null],
  ]);
  assert.deepEqual(result.deviceConfigPages, []);
  assert.deepEqual(result.settingsWrites, []);
});

test('lists alternate HID transport independently without decoding its payload', () => {
  const data = report([8, 0, 1], rxMask, 5);
  const result = inspectSu68Capture(pcap([
    packet({ endpoint: 0x84, data }), ...identity(),
    packet({ endpoint: 0x04, address: 9, complete: false, data }),
    packet({ endpoint: 0x04, transfer: 2, data }),
    packet({ endpoint: 0x84, status: 0xc0000011 }),
    packet({ endpoint: 0x84, complete: false }),
    packet({ endpoint: 0x84, data }),
    packet({ endpoint: 0x04, complete: false, data }),
  ]));
  assert.deepEqual(result.alternateHidInterrupts, [
    { frame: 6, endpoint: 0x84, completion: true, status: 0xc0000011, truncated: false, capturedBytes: 0, firstByte: null },
    { frame: 7, endpoint: 0x84, completion: false, status: 0, truncated: false, capturedBytes: 0, firstByte: null },
    { frame: 8, endpoint: 0x84, completion: true, status: 0, truncated: false, capturedBytes: 21, firstByte: 5 },
    { frame: 9, endpoint: 0x04, completion: false, status: 0, truncated: false, capturedBytes: 21, firstByte: 5 },
  ]);
  assert.deepEqual(result.reports, []);
  assert.deepEqual(result.deviceConfigPages, []);
  assert.deepEqual(result.ignored, []);
});

test('reads only requested usages from attributable MI_01 completions', () => {
  const data = Buffer.from('01000500004000000000000000000000', 'hex'); // A, C and digit 5.
  const reported = packet({ endpoint: 0x82, data });
  reported.writeUInt32LE(1800000000, 0);
  reported.writeUInt32LE(534567, 4);
  const modifier = Buffer.from(data);
  modifier[1] = 2;
  const unrelated = Buffer.from(data);
  unrelated[15] = 0x80;
  const empty = Buffer.alloc(16);
  empty[0] = 1;
  const result = inspectSu68KeyboardReports(pcap([
    reported, ...identity(), packet({ endpoint: 0x82, data, address: 3 }),
    packet({ endpoint: 0x82, data, complete: false }), packet({ endpoint: 0x84, data }),
    packet({ endpoint: 0x82 }), reported, packet({ endpoint: 0x82, data: modifier }),
    packet({ endpoint: 0x82, data: unrelated }), packet({ endpoint: 0x82, data: empty }),
  ]), [0x04, 0x06, 0x22]);
  assert.deepEqual(result.reports, [
    { frame: 8, timestampUs: 1800000000534567, pressed: [4, 6, 0x22], otherKeysActive: false },
    { frame: 9, timestampUs: 0, pressed: [4, 6, 0x22], otherKeysActive: true },
    { frame: 10, timestampUs: 0, pressed: [4, 6, 0x22], otherKeysActive: true },
    { frame: 11, timestampUs: 0, pressed: [], otherKeysActive: false },
  ]);
  assert.deepEqual(result.invalid, []);
});

test('withholds malformed, failed and truncated keyboard completions', () => {
  const data = Buffer.from('01000100000000000000000000000000', 'hex');
  const truncated = packet({ endpoint: 0x82, data }).subarray(0, -1);
  truncated.writeUInt32LE(truncated.length - 16, 8);
  const badTime = packet({ endpoint: 0x82, data });
  badTime.writeUInt32LE(1_000_000, 4);
  const trace = pcap([...identity(), packet({ endpoint: 0x82, data, status: 0xc0000011 }), truncated,
    packet({ endpoint: 0x82, data: data.subarray(0, -1) }), packet({ endpoint: 0x82, data: Buffer.alloc(16) }), badTime]);
  const result = inspectSu68KeyboardReports(trace, [4]);
  assert.deepEqual(result.reports, []);
  assert.deepEqual(result.invalid, [
    { frame: 3, timestampUs: 0, status: 0xc0000011 }, { frame: 4, timestampUs: 0, status: 0 },
    { frame: 5, timestampUs: 0, status: 0 }, { frame: 6, timestampUs: 0, status: 0 },
    { frame: 7, timestampUs: null, status: 0 },
  ]);
  for (const usages of [[], [3], [116], [4, 4], [4.5]]) {
    assert.throws(() => inspectSu68KeyboardReports(trace, usages), /distinct keyboard usage/);
  }
  assert.throws(() => inspectSu68KeyboardReports(pcap([packet({ endpoint: 0x82, data })]), [4]), /unambiguous/);
});

test('rejects false, ambiguous, and truncated attribution', () => {
  assert.throws(() => inspectSu68Capture(pcap(identity().slice(1))), /unambiguous/);
  assert.throws(() => inspectSu68Capture(pcap([...identity(), ...identity(0x2233, 0x62)])), /unambiguous/);
  assert.throws(() => inspectSu68Capture(pcap([...identity(), ...identity(0x2233, 0x61, 3)])), /unambiguous/);
  assert.throws(() => inspectSu68Capture(pcap([...identity(), m1()]).subarray(0, -2)), /record size/);
});
