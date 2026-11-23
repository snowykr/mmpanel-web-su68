// Per-key lighting pages as read natively on the real SU68 (firmware 1.5.7) in
// the reference state claude-after-regress (2026-11-23): page 0x07 MixTop is 75
// ten-byte mt_led records, all `00 01 ff ff 00 ff 00 ff 00 ff` except record 7
// (column 1, row 2 = A) `01 01 ff 00 ff 39 00 ff 00 ff`; page 0x08 MixEnter is the
// 12-byte header `c1 6f 02 ef 00 00 01 00 ff 00 ff 00` and 75 eight-byte me_key_t
// records, all `00 01 01 00 00 ff 00 ff` except record 7 `00 03 01 00 00 ff 00 ff`.
// Both tables are column-major: record col × 5 + row (zero-based).

const repeat = (record, count) => record.repeat(count);

export const mixTopRecord = '0001ffff00ff00ff00ff';
export const mixEnterRecord = '0001010000ff00ff';

export const auxLighting = {
  mixTop: repeat(mixTopRecord, 7) + '0101ff00ff3900ff00ff' + repeat(mixTopRecord, 67),
  mixEnter: 'c16f02ef00000100ff00ff00' + repeat(mixEnterRecord, 7) + '0003010000ff00ff' + repeat(mixEnterRecord, 67),
};
