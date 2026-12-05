import { decodeJ2w68BankBytes, j2w68BankBytes, j2w68MagneticRecordBytes } from '../../protocol/decode_j2w68.ts';
import type { LiveSnapshot } from './liveReadSession.ts';

export type BankSnapshot = Omit<LiveSnapshot, 'records'> & { records: readonly LiveSnapshot['records'][number][] };
export type SnapshotExport = Omit<BankSnapshot, 'rawBank'> & { schema: 'su68.matrix.v1'; rawBank: number[] };
export type StoredProfile = { name: string; savedAt: string; snapshot: SnapshotExport };

export function exportSnapshot({ bank, crc, records, activeMagneticLayer, rawBank }: BankSnapshot): SnapshotExport {
  return { schema: 'su68.matrix.v1', bank, crc, records, activeMagneticLayer, rawBank: Array.from(rawBank) };
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function unsigned(value: unknown, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max;
}

export function readStoredProfile(value: unknown): StoredProfile | null {
  if (!object(value) || !object(value.snapshot) || typeof value.name !== 'string' ||
      typeof value.savedAt !== 'string' || !Number.isFinite(Date.parse(value.savedAt))) return null;
  const name = value.name.trim();
  if (name.length === 0 || name.length > 40) return null;
  const { schema, bank, crc, activeMagneticLayer, rawBank, records } = value.snapshot;
  if (schema !== 'su68.matrix.v1' || (bank !== 1 && bank !== 2 && bank !== 3) || !unsigned(crc, 0xffffffff) ||
      !unsigned(activeMagneticLayer, 0xff) || !Array.isArray(rawBank) || rawBank.length !== j2w68BankBytes ||
      !Array.isArray(records)) return null;
  for (const byte of rawBank) if (!unsigned(byte, 0xff)) return null;
  const decoded = decodeJ2w68BankBytes(Uint8Array.from(rawBank));
  if (records.length !== decoded.length || !decoded.every((record, index) => {
    const candidate = records[index];
    return object(candidate) && Object.entries(record).every(([key, expected]) => candidate[key] === expected);
  })) return null;
  return { name, savedAt: value.savedAt, snapshot: { schema, bank, crc, activeMagneticLayer, rawBank, records: decoded } };
}

type ChangedByte = { offset: number; saved: number; current: number };

export function compareBankSnapshots(saved: SnapshotExport, current: BankSnapshot) {
  if (saved.bank !== current.bank || saved.rawBank.length !== j2w68BankBytes || current.rawBank.length !== j2w68BankBytes) return null;
  const changes = (start: number, end: number) => {
    const bytes: ChangedByte[] = [];
    for (let offset = start; offset < end; offset++) {
      if (saved.rawBank[offset] !== current.rawBank[offset]) bytes.push({ offset, saved: saved.rawBank[offset], current: current.rawBank[offset] });
    }
    return bytes;
  };
  const records = saved.records.flatMap(({ row, column }, slot) => {
    const start = slot * j2w68MagneticRecordBytes;
    const bytes = changes(start, start + j2w68MagneticRecordBytes);
    return bytes.length ? [{ row, column, bytes }] : [];
  });
  return {
    records,
    trailer: changes(saved.records.length * j2w68MagneticRecordBytes, j2w68BankBytes),
    crcChanged: saved.crc !== current.crc,
    activeLayerChanged: saved.activeMagneticLayer !== current.activeMagneticLayer,
  };
}
