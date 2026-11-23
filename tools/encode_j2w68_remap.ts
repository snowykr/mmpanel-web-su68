import { j2w68ProgrammingPageProfile } from './decode_j2w68.ts';

// Read-only helpers for the legacy page probes in Studio (the "Read page 0x.."
// buttons) and for the capture inspector. Writes are built by j2w68_frames.ts
// and verified by j2w68_transaction.ts; nothing here encodes a settings frame.

// Offset of key_t.mode of record (0, 5) in the advertised 3,208-byte projection
// (8 of every 12 page bytes); 222/223 are its media index/data and 262 the low
// byte of dks.interval. Complete-page offsets come from j2w68KeyRecordOffset.
export const key5TypeOffset = 220;
// KEY_MODE values: MEDIA, FN and DKS.
const mediaCommand = 0x02;
const fnCommand = 0x03;
const dksCommand = 0x04;

// Counter-strafe changes key_t.mode of W (1,2), A (2,1), S (2,2) and D (2,3) on
// layer 3 to KEY_MODE DKS (4) or SNAP (5). The frames are PROG_CMD
// WASD_DKS_SET_ON (0x09), WASD_DKS_SNAP_SET_OFF (0x0a) and SNAP_TAB_SET_ON (0x0b);
// they also store bytes 4–5 into all_step (see encodeJ2w68CounterStrafe).
// D, at full offset 2120, is omitted by the advertised projection.
const wasdModeOffsets = [1096, 1992, 2056, 2120] as const;
const snapModeOffsets = [1992, 2120] as const;
const modePageBytes = j2w68ProgrammingPageProfile.headerBytes + 75 * j2w68ProgrammingPageProfile.recordBytes;
// Vendor PROG_CMD WASD_DKS_SNAP_SET_OFF, WASD_DKS_SET_ON and SNAP_TAB_SET_ON.
export const modeOffTable = 0x0a;
export const wasdDksTable = 0x09;
export const snapOnTable = 0x0b;
const wasdDksValue = 0x04;
const snapOnValue = 0x05;

export type CounterStrakeMode = 'off' | 'wasdDks' | 'snap';

const counterStrakeValues: Record<CounterStrakeMode, number> = { off: 0, wasdDks: wasdDksValue, snap: snapOnValue };

function isCounterStrafePreimage(bytes: Uint8Array | null): bytes is Uint8Array {
  if (bytes?.length !== modePageBytes) return false;
  const [w, a, s, d] = wasdModeOffsets;
  const side = bytes[w];
  const middle = bytes[a];
  return side === bytes[s] && middle === bytes[d] &&
    ((side === 0 && (middle === 0 || middle === snapOnValue)) ||
      (side === wasdDksValue && (middle === wasdDksValue || middle === snapOnValue)));
}

// Capture inspection: did a mode frame change only its marker bytes?
export function readModeWrite(before: Uint8Array, after: Uint8Array, mode: CounterStrakeMode) {
  const expected = counterStrakeValues[mode];
  const changed: number[] = [];
  if (!isCounterStrafePreimage(before) || after.length !== modePageBytes) return { applied: false, changed, expected };
  const fields: readonly number[] = mode === 'snap' ? snapModeOffsets : wasdModeOffsets;
  let unrelatedChange = false;
  for (let i = 0; i < before.length; i++) {
    if (after[i] === before[i]) continue;
    changed.push(i);
    if (!fields.includes(i)) unrelatedChange = true;
  }
  const applied = !unrelatedChange && changed.length > 0 && fields.every(offset => after[offset] === expected);
  return { applied, changed, expected };
}

const modePageSelector = 0x13;

export function readCounterStrakeMode(selector: number, body: Uint8Array | null): CounterStrakeMode | 'unknown' | null {
  if (selector !== modePageSelector || body?.length !== modePageBytes) return null;
  if (!isCounterStrafePreimage(body)) return 'unknown';
  const value = body[snapModeOffsets[0]];
  return value === snapOnValue ? 'snap' : value === wasdDksValue ? 'wasdDks' : 'off';
}

// Projection offsets of the target pair of records (0, 5) and (0, 6).
function remapPairOffset(selector: number, keyIndex: number): number | null {
  if (keyIndex === 5 && [0x02, 0x04, 0x13].includes(selector)) return 225;
  if (keyIndex === 6 && selector === 0x02) return 269;
  return null;
}

// Mode and macro step count are separate from the target row/column. A
// stored macro can retain the ordinary pair even when pressing the key no
// longer uses it. Require the measured full shape before trusting the record.
function isOrdinaryProgrammingRecord(candidate: Uint8Array | null, keyIndex: number) {
  const { headerBytes, recordBytes } = j2w68ProgrammingPageProfile;
  const start = headerBytes + keyIndex * recordBytes;
  return candidate?.length === 4808 && candidate[start] === 0 &&
    candidate[start + 20] === 0 && candidate[start + 21] === 0;
}

export type ProgrammingBindingReadback = { keyIndex: number } & (
  | { kind: 'target'; row: number; column: number }
  | { kind: 'media'; mediaType: number; mediaIndex: number }
  | { kind: 'fn' | 'dks' | 'unknown' }
);

export function readProgrammingBindings({ selector, bytes, candidateFullBytes }: {
  selector: number; bytes: Uint8Array; candidateFullBytes: Uint8Array | null;
}): ProgrammingBindingReadback[] | null {
  if (remapPairOffset(selector, 5) === null || bytes.length !== 3208 || candidateFullBytes?.length !== 4808) return null;

  return (selector === 0x02 ? [5, 6] : [5]).map(keyIndex => {
    // Only record 5 on page 0x13 has a verified assignment discriminator.
    // A stale target pair can remain in a record after another type is set.
    if (selector === 0x13) {
      switch (bytes[key5TypeOffset]) {
        case fnCommand: return { keyIndex, kind: 'fn' };
        case mediaCommand: return { keyIndex, kind: 'media', mediaType: bytes[222], mediaIndex: bytes[223] };
        case dksCommand: return { keyIndex, kind: 'dks' };
        case 0: break;
        default: return { keyIndex, kind: 'unknown' };
      }
    }
    const offset = remapPairOffset(selector, keyIndex);
    if (offset === null || !isOrdinaryProgrammingRecord(candidateFullBytes, keyIndex)) return { keyIndex, kind: 'unknown' };
    const row = bytes[offset];
    const column = bytes[offset + 1];
    if (row < 1 || row > 5 || column > 15) return { keyIndex, kind: 'unknown' };
    return { keyIndex, kind: 'target', row, column };
  });
}

// Backlight preset ids (page 0x06 byte 0, MB_MODE_CMD) with the stock tile
// labels. Id 13 is ASSOCIATE and has no tile. UI labels differ from vendor
// names: Seagull is WAVE (10), Wave is WV (16) and Horse is BLINK (18).
export const lightPageSelector = 0x06;

export const lightEffects: readonly { readonly index: number; readonly label: string }[] = [
  { index: 1, label: 'EQ' }, { index: 2, label: 'Normal' }, { index: 3, label: 'Breath' }, { index: 4, label: 'Gradient' },
  { index: 5, label: 'Stream' }, { index: 6, label: 'Star' }, { index: 7, label: 'Roll' }, { index: 8, label: 'Ripple' },
  { index: 9, label: 'Wind' }, { index: 10, label: 'Seagull' }, { index: 11, label: 'Ladder' }, { index: 12, label: 'Rain' },
  { index: 14, label: 'Cross' }, { index: 15, label: 'Bump' }, { index: 16, label: 'Wave' }, { index: 17, label: 'Rotation' },
  { index: 18, label: 'Horse' }, { index: 19, label: 'Donut' }, { index: 20, label: 'Love' }, { index: 21, label: 'MOBA' },
  { index: 22, label: 'FPS' }, { index: 23, label: 'Helix' },
];
