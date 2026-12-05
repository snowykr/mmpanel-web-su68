// Manual calibration (MAG_CAL `08 30`), as stock MMPanel runs it
// (claude-mmpanel-cal-20261205t1355z, claude-mmpanel-calcancel-20261205t1408z):
// `08 30 01` (MANUAL_CAL_START, no reply), the keyboard streams `08 30 11 …`
// input frames while every key is pressed once, then `08 30 02`
// (MANUAL_CAL_END): the keyboard saves page 0x18 (MAG_CAL_INIT) and
// re-enumerates. The operator authorized exactly these two frames. Nothing else
// of `08 30` (cancel 3, reset 4, …) or `08 33` (MAG_MODEL) can be produced: the
// two encoders below take no arguments and the shared settings guard in
// j2w68_frames.ts still refuses both command bytes.
import { frameJ2w68Output } from './decode_j2w68.ts';
import { isJ2w68StockKey, J2W68_COLUMNS, J2W68_ROWS } from './j2w68_protocol.ts';

// Each call builds its own bytes: nothing shared can be changed into another `08 30` frame.
export function encodeJ2w68CalibrationStart() {
  return frameJ2w68Output(Uint8Array.of(0x08, 0x30, 0x01));
}
export function encodeJ2w68CalibrationEnd() {
  return frameJ2w68Output(Uint8Array.of(0x08, 0x30, 0x02));
}

// Page 0x18: 75 records of 6 bytes, `{ u16 first field, u16 min, u16 max }` (LE).
export const J2W68_CAL_PAGE_BYTES = 450;
export const J2W68_CAL_RECORD_BYTES = 6;
// Every record after Fn + O and on a factory keyboard (claude-phys17c-after-20261205t140553z).
export const J2W68_CAL_UNCALIBRATED_RECORD = [0x00, 0x00, 0xfc, 0x08, 0xc4, 0x09] as const;

// The 68 stock-labelled positions in row-major order (row 0: 15 keys, row 1: 15,
// row 2: 14, row 3: 14, row 4: 10). The stream's key index (byte 5) counts these
// positions in this order: in both 2026-12-05 captures the first-seen indices,
// read this way, trace one continuous physical path (top row, right column,
// bottom row leftwards, left column, then the inner rows), not 0, 1, 2, … in
// press order.
export const J2W68_CAL_KEYS: readonly { row: number; col: number }[] = Array.from({ length: J2W68_ROWS }, (_, row) =>
  Array.from({ length: J2W68_COLUMNS }, (_, col) => ({ row, col }))).flat().filter(({ row, col }) => isJ2w68StockKey(row, col));
export const J2W68_CAL_KEY_COUNT = J2W68_CAL_KEYS.length; // 68

export type J2w68CalRecord = { row: number; col: number; stock: boolean; first: number; min: number; max: number };

export function decodeJ2w68CalibrationPage(page: Uint8Array): J2w68CalRecord[] {
  if (!(page instanceof Uint8Array) || page.length !== J2W68_CAL_PAGE_BYTES) {
    throw new RangeError(`Page 0x18 must be a complete ${J2W68_CAL_PAGE_BYTES}-byte image`);
  }
  const view = new DataView(page.buffer, page.byteOffset, page.byteLength);
  return Array.from({ length: J2W68_ROWS * J2W68_COLUMNS }, (_, i) => {
    const row = Math.floor(i / J2W68_COLUMNS);
    const col = i % J2W68_COLUMNS;
    const at = i * J2W68_CAL_RECORD_BYTES;
    return { row, col, stock: isJ2w68StockKey(row, col), first: view.getUint16(at, true), min: view.getUint16(at + 2, true), max: view.getUint16(at + 4, true) };
  });
}

const isUncalibrated = (page: Uint8Array, i: number) =>
  J2W68_CAL_UNCALIBRATED_RECORD.every((byte, j) => page[i * J2W68_CAL_RECORD_BYTES + j] === byte);
const isZero = (page: Uint8Array, i: number) => page.subarray(i * J2W68_CAL_RECORD_BYTES, (i + 1) * J2W68_CAL_RECORD_BYTES).every(byte => byte === 0);

// "uncalibrated": every record is the factory record; "calibrated": every
// labelled record differs from it with min < max and every unbound record is
// zero; anything else is "other".
export function j2w68CalibrationState(page: Uint8Array): 'calibrated' | 'uncalibrated' | 'other' {
  const records = decodeJ2w68CalibrationPage(page);
  if (records.every((_, i) => isUncalibrated(page, i))) return 'uncalibrated';
  return j2w68CalibrationProblems(page).length === 0 ? 'calibrated' : 'other';
}

// Why page 0x18 is not a complete calibration (empty when it is one).
export function j2w68CalibrationProblems(page: Uint8Array): string[] {
  const records = decodeJ2w68CalibrationPage(page);
  const label = ({ row, col }: J2w68CalRecord) => `(${row},${col})`;
  const uncalibrated = records.filter((record, i) => record.stock && isUncalibrated(page, i));
  const inverted = records.filter((record, i) => record.stock && !isUncalibrated(page, i) && !(record.min < record.max));
  const unbound = records.filter((record, i) => !record.stock && !isZero(page, i));
  const problems: string[] = [];
  if (uncalibrated.length) problems.push(`${uncalibrated.length} labelled key(s) still hold the uncalibrated record: ${uncalibrated.map(label).join(' ')}.`);
  if (inverted.length) problems.push(`${inverted.length} labelled key(s) have min ≥ max: ${inverted.map(label).join(' ')}.`);
  if (unbound.length) problems.push(`${unbound.length} unbound position(s) are not zero: ${unbound.map(label).join(' ')}.`);
  return problems;
}

// One `08 30 11 …` stream frame: key index (byte 5), a LE reading (6–7) and a LE
// value of about 2,300–3,000 (8–9, probably the recorded extreme). Null for any
// other frame or an index outside 0–67.
export function decodeJ2w68CalibrationInput(logical: Uint8Array) {
  if (logical.length < 10 || logical[0] !== 0x08 || logical[1] !== 0x30 || logical[2] !== 0x11) return null;
  const index = logical[5];
  const key = J2W68_CAL_KEYS[index];
  if (!key) return null;
  return { index, row: key.row, col: key.col, reading: logical[6] | (logical[7] << 8), extreme: logical[8] | (logical[9] << 8) };
}

// The stream frame shape, for the stream test fixtures.
export function isJ2w68CalibrationStream(logical: Uint8Array) {
  return logical.length >= 3 && logical[0] === 0x08 && logical[1] === 0x30 && logical[2] === 0x11;
}

// A later read checked against a calibration run (the page read before its start
// and the lowest stream reading of each key). Informational only: it never
// decides which keyboard is used. In the stock capture claude-mmpanel-calcancel-…
// every saved min equalled the key's lowest streamed reading (bytes 6–7) exactly.
export type J2w68CalibrationCheck =
  // All 68 keys were pressed; the page is complete, differs from the pre-read and every min matches.
  | { kind: 'verified'; pressed: number; matching: number }
  // Fewer than 68 keys were pressed: the page is shown as usual, but nothing can be verified.
  | { kind: 'partial'; pressed: number }
  // All 68 pressed, and the page is unchanged, incomplete, or some min differs.
  | { kind: 'mismatch'; pressed: number; matching: number; reasons: string[] };

export function verifyJ2w68CalibrationRun(
  run: { before: Uint8Array; minima: readonly (number | null)[] }, page: Uint8Array,
): J2w68CalibrationCheck {
  const pressed = run.minima.filter(low => low !== null).length;
  if (pressed < J2W68_CAL_KEYS.length) return { kind: 'partial', pressed };
  const records = decodeJ2w68CalibrationPage(page);
  const matching = run.minima.filter((low, index) => {
    const { row, col } = J2W68_CAL_KEYS[index];
    return records[row * J2W68_COLUMNS + col].min === low;
  }).length;
  const reasons: string[] = [];
  if (run.before.length === page.length && run.before.every((byte, i) => byte === page[i])) reasons.push('page 0x18 is unchanged since before the run');
  else reasons.push(...j2w68CalibrationProblems(page).map(problem => problem.replace(/\.$/, '')));
  if (matching < pressed) reasons.push(`${pressed - matching} of ${pressed} keys hold a min other than this run's`);
  return reasons.length ? { kind: 'mismatch', pressed, matching, reasons } : { kind: 'verified', pressed, matching };
}

export function j2w68CalibrationCheckText(check: J2w68CalibrationCheck) {
  if (check.kind === 'verified') return `Calibration verified (${check.matching} of ${check.pressed} keys match this run)`;
  if (check.kind === 'partial') return `${check.pressed} of ${J2W68_CAL_KEYS.length} keys pressed; not verifiable`;
  return `Does not match the last calibration run (${check.matching} of ${check.pressed} keys match; ${check.reasons.join('; ')})`;
}
