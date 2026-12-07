import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeJ2w68Bank, decodeJ2w68Input, decodeJ2w68Output, decodeJ2w68Version, encodeJ2w68Hand, encodeJ2w68Read } from '../../protocol/decode_j2w68.ts';

test('encodes verified fresh-queue Version, M1 and CRC wire frames without report I/O', () => {
  const cases = [
    [{ kind: 'version' }, '049e96ce6af272994858612758e89a7f0195eeed2f', [0x10, 0, 0]],
    [{ kind: 'bank', bank: 1 }, '048696d76af272994858612758e89a7f0195eeed2f', [8, 0, 0x19]],
    [{ kind: 'bank-crc', bank: 1 }, '048696096af272994858612758e89a7f0195eeed2f', [8, 0, 0xc7]],
  ];
  for (const [request, hex, prefix] of cases) {
    const { reportId, data } = encodeJ2w68Read(request);
    assert.equal(Buffer.from([reportId, ...data]).toString('hex'), hex);
    assert.deepEqual([...decodeJ2w68Output(reportId, new DataView(data.buffer)).subarray(0, 3)], prefix);
  }
  assert.throws(() => encodeJ2w68Read({ kind: 'bank', bank: 4 }), RangeError);
  assert.throws(() => encodeJ2w68Read({ kind: 'init-start' }), RangeError);
});

test('frames HAND with the fixed logical head and exactly 19 caller-supplied bytes', () => {
  const backing = new Uint8Array(21).fill(0xa5);
  const tail = backing.subarray(1, 20);
  const { reportId, data } = encodeJ2w68Hand(tail);
  assert.equal(Buffer.from([reportId, ...data]).toString('hex'), '048a336bcf57d73cedfdc482fd4d3fdaa4304b488a');
  assert.deepEqual(decodeJ2w68Output(reportId, new DataView(data.buffer)), Uint8Array.of(4, ...tail));
  assert.deepEqual(backing, new Uint8Array(21).fill(0xa5));
  assert.throws(() => encodeJ2w68Hand(new Uint8Array(18)), RangeError);
  assert.throws(() => encodeJ2w68Hand(new Uint8Array(20)), RangeError);
});

function observedVersionFixture() {
  // Observed Windows response, with unidentified payload bytes 2–7
  // zeroed before remasking. Windows includes byte zero, the report ID.
  const report = Buffer.from('047a6d64663f2ef0430b44ed8f2bfce0e7d5527ba5', 'hex');
  const data = new DataView(report.buffer, report.byteOffset + 1, report.length - 1);
  return { id: report[0], data };
}

test('decodes the observed 1.5.7 reply with WebHID offsets without mutating the original', () => {
  const { id, data } = observedVersionFixture();
  assert.equal(decodeJ2w68Version(id, data), '1.5.7');
  assert.deepEqual([...decodeJ2w68Input(id, data).subarray(8, 11)], [1, 5, 7]);
  assert.equal(data.getUint8(0), 0x7a);
});

test('rejects a different interface, short or ID-prefixed data, and an unrelated reply', () => {
  const { id, data } = observedVersionFixture();
  assert.throws(() => decodeJ2w68Version(0x05, data), RangeError);
  assert.throws(() => decodeJ2w68Version(id, new DataView(data.buffer, data.byteOffset, 19)), RangeError);
  assert.throws(() => decodeJ2w68Version(id, new DataView(data.buffer, data.byteOffset - 1, 21)), RangeError);
  data.setUint8(0, 0x62); // Unmasked head 0x08, not DEV_INFO.
  assert.equal(decodeJ2w68Version(id, data), null);
});

function fixture(opcode = 0x19) {
  const raw = Buffer.alloc(1050);
  for (let slot = 0; slot < 75; ++slot) {
    const offset = slot * 14;
    raw.set([slot % 2, 0x99], offset);
    for (let field = 0; field < 6; ++field) raw.writeUInt16LE(300 * slot + 16 * field + 0x82, offset + 2 + 2 * field);
  }
  return Array.from({ length: 88 }, (_, index) => {
    // Exercise nonzero view offsets as produced by capture decoders.
    const report = Buffer.alloc(24, 0xf0).subarray(3, 23);
    report.set([8, 0, opcode, 88, 0, index + 1, 0, 8]);
    raw.copy(report, 8, index * 12, (index + 1) * 12);
    return report;
  });
}

test('assembles a magnetic bank by fragment index and decodes little-endian fields across fragment boundaries', () => {
  for (const [bank, op] of [[1, 0x19], [2, 0x1a], [3, 0x1b]]) {
    const records = decodeJ2w68Bank(bank, fixture(op).reverse());
    assert.equal(records.length, 75);
    for (const slot of [0, 1, 14, 15, 74]) {
      const base = 300 * slot + 0x82;
      assert.deepEqual(records[slot], {
        row: Math.floor(slot / 15), column: slot % 15, rtFlag: slot % 2,
        rtHead: base, rtPress: base + 16, rtRelease: base + 32,
        fixedPress: base + 48, fixedRelease: base + 64, fixedDead: base + 80,
      });
    }
  }
});

test('decodes a complete synthetic masked M1 exchange into the same bank as its unmasked fragments', () => {
  const mask = Buffer.from('6a6d64663f2ef0430a41ea8f2bfce0e7d5527ba5', 'hex');
  const logical = fixture();
  const windowsFrames = logical.map(payload => Buffer.from([4, ...payload.map((byte, i) => byte ^ mask[i])]));
  assert.equal(windowsFrames[0].subarray(0, 9).toString('hex'), '04626d7d3e3f2ff04b');
  const decoded = windowsFrames.map(frame => decodeJ2w68Input(frame[0], new DataView(frame.buffer, frame.byteOffset + 1, 20)));
  assert.deepEqual(decodeJ2w68Bank(1, decoded.reverse()), decodeJ2w68Bank(1, logical));
});

test('rejects incomplete, mixed, malformed, or duplicate fragments without returning partial settings', () => {
  // Both hosts accepted only index 1 of 88. The fixture reproduces that
  // shape with synthetic values, not bytes from the observed device.
  assert.throws(() => decodeJ2w68Bank(1, fixture().slice(0, 1)), /Incomplete/);
  assert.throws(() => decodeJ2w68Bank(1, fixture().slice(1)), /Incomplete/);
  assert.throws(() => decodeJ2w68Bank(4, fixture()), /Unknown/);
  for (const mutate of [
    frames => { frames[0] = frames[0].subarray(0, 19); },
    frames => { frames[0][0] = 0x10; },
    frames => { frames[0][1] = 0x31; },
    frames => { frames[0][2] = 0x1a; },
    frames => { frames[0][4] = 1; },
    frames => { frames[0][5] = 0; },
    frames => { frames[0][6] = 1; },
    frames => { frames[1] = frames[0]; },
    frames => { frames[87][7] = 6; },
  ]) {
    const frames = fixture();
    mutate(frames);
    assert.throws(() => decodeJ2w68Bank(1, frames), RangeError);
  }
});
