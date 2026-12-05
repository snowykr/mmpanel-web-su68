// Full-device backup: one versioned JSON file with every complete image Studio
// reads (DEV_INIT, the three magnetic banks with their tokens, the three
// Programming pages, LIGHT_CFG, MB, MixTop, MixEnter, MixCircle, Combo and G24),
// the DEV_INFO firmware version and the steps of the macros this page session
// wrote and verified (the keyboard cannot report macro steps reliably, so a
// macro without them cannot be restored). When page 0x18 (the key calibration)
// was read it is archived too, as read-only data under the optional
// `calibration` field: a restore never writes it, because only calibrating does.
// Files without the field (older ones) stay valid. Pure: no device access.
import {
  J2W68_IMAGE_LENGTHS, J2W68_PROGRAMMING_KEYS, validateJ2w68MacroSteps, type J2w68ImageKey, type J2w68Images,
  type J2w68KnownMacroSteps,
} from '../../protocol/j2w68_transaction.ts';
import { J2W68_KEY_FIELD, J2W68_KEY_MODE, J2W68_KEY_RECORD_BYTES, J2W68_PROGRAMMING_HEADER_BYTES } from '../../protocol/j2w68_protocol.ts';
import type { J2w68MacroStep } from '../../protocol/j2w68_frames.ts';

export const deviceBackupSchema = 'su68.backup.v1';
// Every image a backup holds, in the order a full read takes them.
export const deviceBackupKeys = [
  'dev', 'm1', 'm2', 'm3', 'p1', 'p2', 'p3', 'light', 'mb', 'mt', 'me', 'mc', 'combo', 'g24',
] as const satisfies readonly J2w68ImageKey[];
// The restorable images; page 0x18 is not one of them (see `calibration`).
export type DeviceBackupKey = typeof deviceBackupKeys[number];

export type DeviceBackupFile = {
  schema: typeof deviceBackupSchema;
  createdAt: string;
  firmware: string;
  device: { vendorId: number; productId: number; productName?: string };
  // Lower-case hex of each complete image.
  images: Record<DeviceBackupKey, string>;
  // LE32 crc_value of each bank as its *_CRC_INIT reply reported it.
  bankTokens: { m1: number; m2: number; m3: number };
  // Steps of macros written and verified in the page session that made the backup,
  // by Programming key and record index (row × 15 + column); rows one-based.
  macroSteps: Partial<Record<'p1' | 'p2' | 'p3', Record<string, J2w68MacroStep[]>>>;
  // Optional, read-only: lower-case hex of page 0x18 (450 bytes) when it was read. Never restored.
  calibration?: string;
};

export type DeviceBackup = {
  createdAt: string;
  firmware: string;
  productName?: string;
  images: Required<Pick<J2w68Images, DeviceBackupKey>>;
  bankTokens: { m1: number; m2: number; m3: number };
  // By Programming layer index.
  macroSteps: readonly [J2w68KnownMacroSteps, J2w68KnownMacroSteps, J2w68KnownMacroSteps];
  // Page 0x18 as archived (read-only; a restore lists it as not restored).
  calibration?: Uint8Array;
};

const toHex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');

// The images a backup still needs from `images`.
export function missingBackupImages(images: J2w68Images | undefined) {
  return deviceBackupKeys.filter(key => !(images?.[key] instanceof Uint8Array));
}

export function buildDeviceBackup(
  { images, bankTokens, firmware, macroSteps, productName, createdAt }: {
    images: J2w68Images; bankTokens: Partial<Record<'m1' | 'm2' | 'm3', number>>; firmware: string;
    macroSteps: readonly J2w68KnownMacroSteps[]; productName?: string; createdAt: Date;
  },
): DeviceBackupFile {
  const missing = missingBackupImages(images);
  if (missing.length) throw new RangeError(`Read the whole keyboard first; missing ${missing.join(', ')}.`);
  if (bankTokens.m1 === undefined || bankTokens.m2 === undefined || bankTokens.m3 === undefined) {
    throw new RangeError('Read the whole keyboard first; the bank tokens are missing.');
  }
  const steps: DeviceBackupFile['macroSteps'] = {};
  J2W68_PROGRAMMING_KEYS.forEach((key, layer) => {
    const entries = Object.entries(macroSteps[layer] ?? {});
    if (entries.length) steps[key] = Object.fromEntries(entries.map(([record, list]) => [record, list.map(step => ({ ...step }))]));
  });
  return {
    schema: deviceBackupSchema, createdAt: createdAt.toISOString(), firmware,
    device: { vendorId: 0x2233, productId: 0x0061, ...(productName ? { productName } : {}) },
    images: Object.fromEntries(deviceBackupKeys.map(key => [key, toHex(images[key]!)])) as Record<DeviceBackupKey, string>,
    bankTokens: { m1: bankTokens.m1, m2: bankTokens.m2, m3: bankTokens.m3 },
    macroSteps: steps,
    ...(images.cal instanceof Uint8Array ? { calibration: toHex(images.cal) } : {}),
  };
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function u32(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0xffffffff;
}

// Validates a parsed backup file; throws a RangeError naming the first problem.
export function readDeviceBackup(value: unknown): DeviceBackup {
  if (!object(value) || value.schema !== deviceBackupSchema) throw new RangeError(`Not a ${deviceBackupSchema} file`);
  if (typeof value.createdAt !== 'string' || !Number.isFinite(Date.parse(value.createdAt))) throw new RangeError('The backup has no valid timestamp');
  if (typeof value.firmware !== 'string' || !/^\d+\.\d+\.\d+$/.test(value.firmware)) throw new RangeError('The backup has no firmware version');
  if (!object(value.device) || value.device.vendorId !== 0x2233 || value.device.productId !== 0x0061) throw new RangeError('The backup is not of an SU68 (2233:0061)');
  if (!object(value.images) || !object(value.bankTokens) || !object(value.macroSteps)) throw new RangeError('The backup is incomplete');
  const images = {} as DeviceBackup['images'];
  for (const key of deviceBackupKeys) {
    const text = value.images[key];
    const length = J2W68_IMAGE_LENGTHS[key];
    if (typeof text !== 'string' || text.length !== 2 * length || !/^[0-9a-f]*$/i.test(text)) {
      throw new RangeError(`The ${key} image is not a complete ${length}-byte image`);
    }
    images[key] = Uint8Array.from(text.match(/../g)!, byte => parseInt(byte, 16));
  }
  let calibration: Uint8Array | undefined;
  if (value.calibration !== undefined) {
    const text = value.calibration;
    if (typeof text !== 'string' || text.length !== 2 * J2W68_IMAGE_LENGTHS.cal || !/^[0-9a-f]*$/i.test(text)) {
      throw new RangeError(`The calibration is not a complete ${J2W68_IMAGE_LENGTHS.cal}-byte page 0x18`);
    }
    calibration = Uint8Array.from(text.match(/../g)!, byte => parseInt(byte, 16));
  }
  const { m1, m2, m3 } = value.bankTokens;
  if (!u32(m1) || !u32(m2) || !u32(m3)) throw new RangeError('The backup bank tokens are invalid');
  const stored = value.macroSteps;
  const macroSteps = J2W68_PROGRAMMING_KEYS.map(key => {
    const layer = stored[key as string];
    if (layer === undefined) return {};
    if (!object(layer)) throw new RangeError(`The ${key} macro steps are invalid`);
    const page = images[key];
    const view = new DataView(page.buffer);
    return Object.fromEntries(Object.entries(layer).map(([record, steps]) => {
      const index = Number(record);
      if (!Number.isInteger(index) || index < 0 || index >= 75 || !Array.isArray(steps)) throw new RangeError(`Invalid ${key} macro record ${record}`);
      // Mouse steps (claude-x-mstep) carry `button` with row and column 0.
      const list = steps.map(step => (object(step) ? { row: step.row, col: step.col, down: step.down, interval: step.interval,
        ...(step.button !== undefined ? { button: step.button } : {}) } : step) as J2w68MacroStep);
      validateJ2w68MacroSteps(list);
      // The steps must belong to a macro record of that page with the same count.
      const offset = J2W68_PROGRAMMING_HEADER_BYTES + J2W68_KEY_RECORD_BYTES * index;
      if (page[offset + J2W68_KEY_FIELD.mode] !== J2W68_KEY_MODE.PROG || view.getUint16(offset + J2W68_KEY_FIELD.progStep, true) !== list.length) {
        throw new RangeError(`The ${key} macro steps of record ${index} do not match the macro record in the backup`);
      }
      return [index, list];
    }));
  }) as unknown as DeviceBackup['macroSteps'];
  return {
    createdAt: value.createdAt, firmware: value.firmware,
    ...(typeof value.device.productName === 'string' ? { productName: value.device.productName } : {}),
    images, bankTokens: { m1, m2, m3 }, macroSteps, ...(calibration ? { calibration } : {}),
  };
}
