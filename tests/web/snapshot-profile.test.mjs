import assert from 'node:assert/strict';
import test from 'node:test';
import { compareBankSnapshots, exportSnapshot, readStoredProfile } from '../../web/src/snapshotProfile.ts';
import { decodeJ2w68BankBytes, j2w68BankBytes } from '../../protocol/decode_j2w68.ts';

function fixture() {
  const rawBank = new Uint8Array(j2w68BankBytes);
  rawBank[0] = 0xab; // An uninterpreted raw flag is valid readback, not a valid write value.
  rawBank[1] = 0x12;
  rawBank[8] = 180;
  rawBank.set([0x43, 0x65], rawBank.length - 2);
  const current = { bank: 1, crc: 0xfedcba98, activeMagneticLayer: 0, rawBank, records: decodeJ2w68BankBytes(rawBank) };
  return { current, profile: { name: 'Before', savedAt: '2026-11-21T00:00:00.000Z', snapshot: exportSnapshot(current) } };
}

test('named exports round trip all raw bytes and preserve snapshot metadata', () => {
  const { profile, current } = fixture();
  const imported = readStoredProfile(JSON.parse(JSON.stringify(profile)));
  assert.deepEqual(imported, profile);
  assert.equal(imported.snapshot.records[0].rtFlag, 0xab);
  assert.deepEqual(imported.snapshot.rawBank.slice(-2), [0x43, 0x65]);
  current.rawBank[1] = 0xff;
  assert.equal(imported.snapshot.rawBank[1], 0x12);
});

test('rejects malformed bank data, contradictory decoded fields and duplicate coordinates', () => {
  for (const mutate of [
    value => { value.name = ' '; },
    value => { value.savedAt = 'not a date'; },
    value => { value.snapshot.bank = 4; },
    value => { value.snapshot.crc = 2 ** 32; },
    value => { value.snapshot.activeMagneticLayer = -1; },
    value => { value.snapshot.rawBank.pop(); },
    value => { value.snapshot.rawBank[1051] = 256; },
    value => { value.snapshot.rawBank[1051] = '65'; },
    value => { delete value.snapshot.rawBank[1051]; },
    value => { value.snapshot.records[0].fixedPress = 181; },
    value => { value.snapshot.records[1] = value.snapshot.records[0]; },
    value => { value.snapshot.records[0] = null; },
  ]) {
    const { profile } = fixture();
    mutate(profile);
    assert.equal(readStoredProfile(profile), null);
  }
});

test('diffs full same-bank bodies, preserving opaque record and trailing changes', () => {
  const { profile, current } = fixture();
  assert.deepEqual(compareBankSnapshots(profile.snapshot, current), { records: [], trailer: [], crcChanged: false, activeLayerChanged: false });
  current.rawBank[1] = 0x13;
  current.rawBank[14 * 16 + 8] = 17;
  current.rawBank[1051] = 0xff;
  assert.deepEqual(compareBankSnapshots(profile.snapshot, { ...current, crc: 0, activeMagneticLayer: 1 }), {
    records: [
      { row: 0, column: 0, bytes: [{ offset: 1, saved: 0x12, current: 0x13 }] },
      { row: 1, column: 1, bytes: [{ offset: 232, saved: 0, current: 17 }] },
    ],
    trailer: [{ offset: 1051, saved: 0x65, current: 0xff }], crcChanged: true, activeLayerChanged: true,
  });
  assert.equal(compareBankSnapshots(profile.snapshot, { ...current, bank: 2 }), null);
  assert.equal(compareBankSnapshots(profile.snapshot, { ...current, rawBank: current.rawBank.subarray(1) }), null);
});

test('raw magnetic decoder respects a nonzero array view offset', () => {
  const { current } = fixture();
  const data = new Uint8Array(j2w68BankBytes + 4).fill(0xff);
  data.set(current.rawBank, 3);
  assert.deepEqual(decodeJ2w68BankBytes(data.subarray(3, -1)), current.records);
  assert.throws(() => decodeJ2w68BankBytes(data), /byte length/);
});
