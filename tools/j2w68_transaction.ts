// One generic verified-write transaction for J2W68 settings, plus the explicit
// save step. Both run on one owned, already-open settings handle:
//
//   1. read DEV_INFO and refuse unless the firmware is exactly 1.5.7,
//   2. read the fresh complete preimage of every image the write could affect,
//   3. require the target image to equal the caller's base (the image the UI
//      shows; for a save, every image the command persists),
//   4. build the frame from that fresh preimage with the j2w68_frames encoders,
//   5. send it exactly once,
//   6. collect status frames for a short window. A receipt is recorded when one
//      arrives; it is never required and its bytes are never matched. Families
//      differ on hardware: magnetic writes answer `00 c9…`, KEY writes `00 c1…`,
//      and DEV, LIGHT_CFG, MB and MC writes get no reply frame at all. A frame of
//      a class the family never produces makes the result unconfirmed,
//   7. re-read every image. The readback decides: the target must equal the exact
//      expected after-image from j2w68_expect.ts and every other image its preimage.
//
// Any difference after the send yields "unconfirmed": nothing is retried and
// nothing is rolled back; the caller must tell the user to re-read. Errors
// thrown before the send (firmware, stale base, invalid or unmeasured request)
// mean that no settings frame was sent.
//
// Writes change RAM only. They are lost on reconnect or power cycle until the
// matching save command runs (KEY and MAG CRC per layer or bank, ME CRC, and
// DRIVER_ED for DEV, LIGHT_CFG, MB, MC and MT). G24_SET saves itself.
import { decodeJ2w68Input } from './decode_j2w68.ts';
import { readJ2w68MagneticState, readJ2w68Page, readJ2w68Version, type J2w68Trace, type J2w68Transport } from './read_j2w68.ts';
import {
  J2W68_DEV_CFG_FIELDS, J2W68_IMAGE_BYTES, J2W68_LIGHT_CFG_FIELDS, classifyJ2w68Status, j2w68MagRecordOffset,
  decodeJ2w68KeyRecord, decodeJ2w68ProgrammingPage, j2w68MbLightOffset, j2w68McLightOffset, requireJ2w68KeyPosition,
  type J2w68DevCfgField, type J2w68LightCfgField, type J2w68Status,
} from './j2w68_protocol.ts';
import {
  encodeJ2w68CounterStrafe, encodeJ2w68DevConfig, encodeJ2w68DriverEnd, encodeJ2w68G24Speed, encodeJ2w68KeyDks,
  encodeJ2w68KeyFn, encodeJ2w68KeyMedia, encodeJ2w68KeyRemap, encodeJ2w68KeyReset, encodeJ2w68KeySave,
  encodeJ2w68LightConfig, encodeJ2w68MagSave, encodeJ2w68MagSingleSet, encodeJ2w68MbEq, encodeJ2w68MbPreset,
  encodeJ2w68McMode, encodeJ2w68MixEnterSave, j2w68FrameLogical,
  type J2w68CounterStrafeMode, type J2w68Frame, type J2w68MbPreset, type J2w68McMode,
} from './j2w68_frames.ts';
import {
  expectJ2w68CounterStrafeAfter, expectJ2w68DevInitAfter, expectJ2w68G24After, expectJ2w68LightConfigAfter,
  expectJ2w68MagBankAfter, expectJ2w68MixButtomAfter, expectJ2w68MixCircleAfter, expectJ2w68ProgrammingAfter,
  expectJ2w68TokenAfter, j2w68Crc32,
} from './j2w68_expect.ts';

// The only firmware every verified expectation was measured on.
export const J2W68_VERIFIED_FIRMWARE = '1.5.7';

// ---------------------------------------------------------------------------
// Images

export type J2w68BankKey = 'm1' | 'm2' | 'm3';
export type J2w68ProgrammingKey = 'p1' | 'p2' | 'p3';
export type J2w68ImageKey = 'dev' | J2w68BankKey | J2w68ProgrammingKey | 'mb' | 'light' | 'mc' | 'mt' | 'me' | 'g24' | 'combo';

export const J2W68_BANK_KEYS: readonly J2w68BankKey[] = ['m1', 'm2', 'm3'];
export const J2W68_PROGRAMMING_KEYS: readonly J2w68ProgrammingKey[] = ['p1', 'p2', 'p3'];

// Generic INIT read selectors of the page images (banks use the bank walk).
export const J2W68_IMAGE_SELECTORS: Readonly<Record<Exclude<J2w68ImageKey, J2w68BankKey>, number>> = {
  dev: 0x01, p1: 0x02, p2: 0x04, p3: 0x13, mb: 0x06, mt: 0x07, me: 0x08, mc: 0x09, combo: 0x0d, g24: 0x0f, light: 0x11,
};

export const J2W68_IMAGE_LENGTHS: Readonly<Record<J2w68ImageKey, number>> = {
  dev: J2W68_IMAGE_BYTES.DEV_INIT, m1: J2W68_IMAGE_BYTES.MAG_BANK, m2: J2W68_IMAGE_BYTES.MAG_BANK,
  m3: J2W68_IMAGE_BYTES.MAG_BANK, p1: J2W68_IMAGE_BYTES.PROGRAMMING, p2: J2W68_IMAGE_BYTES.PROGRAMMING,
  p3: J2W68_IMAGE_BYTES.PROGRAMMING, mb: J2W68_IMAGE_BYTES.MB, light: J2W68_IMAGE_BYTES.LIGHT_CFG,
  mc: J2W68_IMAGE_BYTES.MC, mt: J2W68_IMAGE_BYTES.MT, me: J2W68_IMAGE_BYTES.ME, g24: J2W68_IMAGE_BYTES.G24,
  combo: J2W68_IMAGE_BYTES.CBK,
};

// The five images DRIVER_ED (`08 f2`) persists together.
export const J2W68_DRIVER_SAVE_KEYS: readonly J2w68ImageKey[] = ['dev', 'light', 'mb', 'mc', 'mt'];

export type J2w68Images = Partial<Record<J2w68ImageKey, Uint8Array>>;
// LE32 crc_value of each bank as its *_CRC_INIT reply reports it.
export type J2w68BankTokens = Partial<Record<J2w68BankKey, number>>;
// `firmware` is the DEV_INFO version read on the same handle, when it was read.
export type J2w68Scene = { images: J2w68Images; bankTokens: J2w68BankTokens; firmware?: string };

const isBankKey = (key: J2w68ImageKey): key is J2w68BankKey => (J2W68_BANK_KEYS as readonly string[]).includes(key);

export function j2w68ProgrammingKey(layer: number): J2w68ProgrammingKey {
  const key = J2W68_PROGRAMMING_KEYS[layer];
  if (!key) throw new RangeError('Invalid Programming layer index');
  return key;
}

export function j2w68BankKey(bank: number): J2w68BankKey {
  const key = J2W68_BANK_KEYS[bank];
  if (!key) throw new RangeError('Invalid magnetic bank index');
  return key;
}

function sameBytes(a: Uint8Array | undefined, b: Uint8Array | undefined) {
  return a !== undefined && b !== undefined && a.length === b.length && a.every((byte, i) => byte === b[i]);
}

// Thrown before any settings frame when the device no longer matches the UI.
export class J2w68StaleError extends Error {
  constructor(message: string) {
    super(`${message} Read the keyboard again; no settings frame was sent.`);
    this.name = 'J2w68StaleError';
  }
}

// Thrown before any settings frame when DEV_INFO is not the verified firmware.
export class J2w68FirmwareError extends Error {
  constructor(version: string | undefined) {
    super(`Writes and saves are verified only on firmware ${J2W68_VERIFIED_FIRMWARE}; this keyboard reports ${version ?? 'no version'}. No settings frame was sent.`);
    this.name = 'J2w68FirmwareError';
  }
}

// ---------------------------------------------------------------------------
// Channel: one open handle, every input report buffered in arrival order.

export type J2w68Input = { reportId: number; data: DataView };

export interface J2w68Channel {
  send(reportId: number, data: Uint8Array, signal: AbortSignal): Promise<void>;
  // The next buffered input report; null once `timeoutMs` passes without one.
  // Without a timeout it waits until the signal aborts.
  next(signal: AbortSignal, timeoutMs?: number): Promise<J2w68Input | null>;
}

export interface J2w68HidDevice extends EventTarget {
  readonly opened: boolean;
  sendReport(reportId: number, data: Uint8Array<ArrayBuffer>): Promise<void>;
}

function abortable<T>(signal: AbortSignal, work: () => Promise<T>) {
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    work().then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

// The caller owns open/close and aborts `signal` on disconnect.
export async function withJ2w68HidChannel<T>(
  device: J2w68HidDevice, signal: AbortSignal, run: (channel: J2w68Channel) => Promise<T>,
) {
  if (!device.opened) throw new Error('The SU68 settings interface is not open');
  const queue: J2w68Input[] = [];
  let wake: (() => void) | undefined;
  const onReport = (event: Event) => {
    const { reportId, data } = event as Event & Partial<J2w68Input>;
    if (typeof reportId !== 'number' || !(data instanceof DataView)) return;
    const copy = new Uint8Array(data.byteLength);
    copy.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    queue.push({ reportId, data: new DataView(copy.buffer) });
    wake?.();
  };
  device.addEventListener('inputreport', onReport);
  const channel: J2w68Channel = {
    send(reportId, data, sendSignal) {
      return abortable(sendSignal, () => device.sendReport(reportId, Uint8Array.from(data)));
    },
    next(nextSignal, timeoutMs) {
      nextSignal.throwIfAborted();
      if (queue.length) return Promise.resolve(queue.shift()!);
      return new Promise((resolve, reject) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const done = () => {
          if (timer !== undefined) clearTimeout(timer);
          nextSignal.removeEventListener('abort', onAbort);
          wake = undefined;
        };
        const onAbort = () => { done(); reject(nextSignal.reason); };
        wake = () => { done(); resolve(queue.shift()!); };
        nextSignal.addEventListener('abort', onAbort, { once: true });
        if (timeoutMs !== undefined) timer = setTimeout(() => { done(); resolve(null); }, timeoutMs);
      });
    },
  };
  try {
    signal.throwIfAborted();
    return await run(channel);
  } finally {
    device.removeEventListener('inputreport', onReport);
  }
}

// ---------------------------------------------------------------------------
// Reading complete images

type StatusRecord = { status: J2w68Status; logical: Uint8Array };
type ReadOptions = { signal: AbortSignal; trace?: J2w68Trace };

function wireOf(frame: J2w68Input) {
  return new Uint8Array(frame.data.buffer, frame.data.byteOffset, frame.data.byteLength);
}

// Page and bank readers are strict about fragment order. A status frame that
// arrives late (a receipt or SAVE_END) is recorded and skipped; anything else
// reaches the reader and fails the read.
function readerTransport(channel: J2w68Channel, late: StatusRecord[], trace?: J2w68Trace): J2w68Transport {
  return {
    send: (reportId, data, deadline) => channel.send(reportId, data, deadline),
    async receive(deadline) {
      for (;;) {
        const frame = await channel.next(deadline);
        if (!frame) throw new Error('No SU68 reply');
        const logical = decodeJ2w68Input(frame.reportId, frame.data);
        const status = classifyJ2w68Status(logical);
        if (status) {
          trace?.('rx', wireOf(frame));
          late.push({ status, logical });
          continue;
        }
        return frame;
      }
    },
  };
}

// Leftover input before a transaction: status frames are tolerated, any other
// report means the handle is not in a known state.
async function flushPending(channel: J2w68Channel, signal: AbortSignal, trace?: J2w68Trace) {
  for (;;) {
    const frame = await channel.next(signal, 0);
    if (!frame) return;
    trace?.('rx', wireOf(frame));
    if (!classifyJ2w68Status(decodeJ2w68Input(frame.reportId, frame.data))) {
      throw new Error('Unexpected SU68 input before the transaction; no settings frame was sent.');
    }
  }
}

const randomTail = () => crypto.getRandomValues(new Uint8Array(19));

export async function readJ2w68Scene(
  channel: J2w68Channel, keys: readonly J2w68ImageKey[], { signal, trace }: ReadOptions, late: StatusRecord[] = [],
  { firmware = false }: { firmware?: boolean } = {},
): Promise<J2w68Scene> {
  const transport = readerTransport(channel, late, trace);
  const scene: J2w68Scene = { images: {}, bankTokens: {} };
  if (firmware) scene.firmware = await readJ2w68Version(transport, { signal, trace });
  const { images, bankTokens } = scene;
  if (keys.some(isBankKey)) {
    // The stock walk reads the startup prefix (including DEV_INIT) and all three banks with their tokens.
    const state = await readJ2w68MagneticState(transport, { signal, trace, randomTail, bank: 3 });
    images.dev = Uint8Array.from(state.configuration);
    state.banks.forEach(({ crc, rawBank }, i) => {
      images[J2W68_BANK_KEYS[i]] = Uint8Array.from(rawBank);
      bankTokens[J2W68_BANK_KEYS[i]] = crc;
    });
  }
  for (const key of keys) {
    if (isBankKey(key) || images[key]) continue;
    const selector = J2W68_IMAGE_SELECTORS[key];
    const page = await readJ2w68Page(transport, selector, { signal, trace, randomTail });
    const bytes = page.candidateFullBytes;
    if (!bytes || bytes.length !== J2W68_IMAGE_LENGTHS[key]) {
      throw new Error(`Page 0x${selector.toString(16)} did not return its complete ${J2W68_IMAGE_LENGTHS[key]}-byte image.`);
    }
    images[key] = Uint8Array.from(bytes);
  }
  return scene;
}

// The pre-read of a write or save: DEV_INFO first, then the images.
async function preRead(channel: J2w68Channel, keys: readonly J2w68ImageKey[], options: ReadOptions) {
  await flushPending(channel, options.signal, options.trace);
  const scene = await readJ2w68Scene(channel, keys, options, [], { firmware: true });
  if (scene.firmware !== J2W68_VERIFIED_FIRMWARE) throw new J2w68FirmwareError(scene.firmware);
  return scene;
}

// Read-only session over a set of images. Sends only read requests and HAND.
export async function readJ2w68ImagesOnOpenHidDevice(
  device: J2w68HidDevice, keys: readonly J2w68ImageKey[], signal: AbortSignal, { trace }: { trace?: J2w68Trace } = {},
) {
  return withJ2w68HidChannel(device, signal, async channel => {
    await flushPending(channel, signal, trace);
    return readJ2w68Scene(channel, keys, { signal, trace });
  });
}

// ---------------------------------------------------------------------------
// Write requests

export type J2w68MagFields = {
  rtOn: number; rtHeadValue: number; rtDownValue: number; rtUpValue: number;
  fixDownValue: number; fixUpValue: number; fixDeadValue: number;
};
export const J2W68_MAG_FIELDS: readonly (keyof J2w68MagFields)[] = [
  'rtOn', 'rtHeadValue', 'rtDownValue', 'rtUpValue', 'fixDownValue', 'fixUpValue', 'fixDeadValue',
];

// DEV fields Studio may change, one at a time. dev_mode, trans_mode and
// pfm_mode are never offered; fps_enhance reboots the keyboard and is refused.
export const J2W68_DEV_WRITABLE_FIELDS = [
  'cbkActived', 'isWinLock', 'wirelessSleep', 'sleepDelay', 'fastSleep', 'fastSleepDelay', 'isFnAltSwap',
  'keyLayer', 'magCfgLayer',
] as const satisfies readonly J2w68DevCfgField[];
export type J2w68DevWritableField = typeof J2W68_DEV_WRITABLE_FIELDS[number];

// LIGHT_CFG fields that are on/off switches: only 0 and 1 are accepted.
export const J2W68_LIGHT_SWITCH_FIELDS = [
  'buttomActived', 'topActived', 'enterActived', 'enterUnify', 'circleActived', 'circleSync', 'plateSyncActived',
  'monitorActived',
] as const satisfies readonly J2w68LightCfgField[];

type KeyTarget = { layer: 0 | 1 | 2; row: number; col: number };
type MbFields = Omit<J2w68MbPreset, 'mode'>;
type McFields = Omit<J2w68McMode, 'mode'>;

export type J2w68WriteRequest =
  // One mag_key_cfg_t of bank 0–2, active or not; unpatched fields come from the fresh bank.
  | { kind: 'mag'; bank: 0 | 1 | 2; row: number; col: number; patch: Partial<J2w68MagFields> }
  // KEY frames act on the active Programming layer; `layer` must be that layer.
  | ({ kind: 'key-remap'; desRow: number; desCol: number } & KeyTarget)
  | ({ kind: 'key-reset' } & KeyTarget)
  | ({ kind: 'key-dks'; desRow: number; desCol: number; interval: number } & KeyTarget)
  | ({ kind: 'key-fn'; layerNum: 1 | 2 } & KeyTarget)
  | ({ kind: 'key-media'; index: number; data: number } & KeyTarget)
  // Counter-strafe selector; requires Programming layer 3 active and page 0x13.
  | { kind: 'counter-strafe'; mode: J2w68CounterStrafeMode }
  | { kind: 'dev'; field: J2w68DevWritableField; value: number }
  | { kind: 'light'; field: J2w68LightCfgField; value: number }
  // Unpatched fields come from the preset's stored record on the fresh page.
  | { kind: 'mb'; mode: number; patch?: Partial<MbFields> }
  // EQ gains are sent but no readable page reflects them; the frame is always sent.
  | { kind: 'mb-eq'; mode: number; backMode: number; backSpeed: number; specStyle: number; mainGain: number; specGains: readonly number[] }
  | { kind: 'mc'; mode: number; patch?: Partial<McFields> }
  | { kind: 'g24'; speed: 1 | 4 };

type Family = 'mag' | 'key' | 'dev' | 'light' | 'mb' | 'mc' | 'g24';

type Plan = {
  family: Family;
  target: J2w68ImageKey;
  reads: readonly J2w68ImageKey[];
  receipt: J2w68Status['kind'] | null; // the plausible status class, if the family produces one
  receiptTimeoutMs?: number; // a family-specific wait for that receipt
  persistence: 'ram' | 'self-saved';
  // The frame carries fields no readable page reflects (EQ gains): send even
  // when the expected page equals the preimage.
  alwaysSend: boolean;
  build(scene: J2w68Scene): { frame: J2w68Frame; expected: Uint8Array; matches(actual: Uint8Array): boolean };
};

function exact(expected: Uint8Array) {
  return { expected, matches: (actual: Uint8Array) => sameBytes(actual, expected) };
}

function intIn(name: string, value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) throw new RangeError(`Invalid ${name}`);
  return value;
}

function image(scene: J2w68Scene, key: J2w68ImageKey) {
  const bytes = scene.images[key];
  if (!bytes || bytes.length !== J2W68_IMAGE_LENGTHS[key]) throw new Error(`The ${key} image was not read completely.`);
  return bytes;
}

function requireActiveLayer(scene: J2w68Scene, layer: number) {
  const active = image(scene, 'dev')[2];
  if (active !== layer) {
    throw new J2w68StaleError(`Programming layer ${layer + 1} is not active (the keyboard reports layer ${active + 1}).`);
  }
}

function keyPlan(request: Extract<J2w68WriteRequest, { kind: `key-${string}` }>): Plan {
  const { layer, row, col } = request;
  intIn('Programming layer', layer, 0, 2);
  requireJ2w68KeyPosition(row, col);
  const target = j2w68ProgrammingKey(layer);
  return {
    family: 'key', target, reads: ['dev', target], receipt: 'key-receipt', persistence: 'ram', alwaysSend: false,
    build(scene) {
      requireActiveLayer(scene, layer);
      const page = image(scene, target);
      const { allStep } = decodeJ2w68ProgrammingPage(page);
      const address = { row, col, keyMem: layer, allStep };
      let frame: J2w68Frame;
      switch (request.kind) {
        case 'key-remap': frame = encodeJ2w68KeyRemap({ ...address, desRow: request.desRow, desCol: request.desCol, mode: 1 }); break;
        case 'key-dks': frame = encodeJ2w68KeyDks({ ...address, desRow: request.desRow, desCol: request.desCol, interval: request.interval }); break;
        case 'key-fn': frame = encodeJ2w68KeyFn({ ...address, layerNum: intIn('FN layer number', request.layerNum, 1, 2) }); break;
        case 'key-media': frame = encodeJ2w68KeyMedia({ ...address, index: request.index, data: request.data, upClear: 0 }); break;
        case 'key-reset': {
          const remaining = allStep - decodeJ2w68KeyRecord(page, row, col).prog.step;
          frame = encodeJ2w68KeyReset({ ...address, allStep: remaining });
          break;
        }
      }
      const expectation = expectJ2w68ProgrammingAfter(page, frame);
      return { frame, expected: expectation.expected, matches: expectation.matches };
    },
  };
}

function planJ2w68Write(request: J2w68WriteRequest): Plan {
  switch (request.kind) {
    case 'mag': {
      const { bank, row, col, patch } = request;
      intIn('magnetic bank', bank, 0, 2);
      requireJ2w68KeyPosition(row, col);
      const target = j2w68BankKey(bank);
      for (const [field, value] of Object.entries(patch ?? {})) {
        if (!(J2W68_MAG_FIELDS as readonly string[]).includes(field)) throw new RangeError(`Unknown magnetic field ${field}`);
        intIn(field, value, 0, field === 'rtOn' ? 1 : 0xffff);
      }
      return {
        family: 'mag', target, reads: ['dev', 'm1', 'm2', 'm3'], receipt: 'mag-receipt', persistence: 'ram', alwaysSend: false,
        build(scene) {
          const bank = image(scene, target);
          const view = new DataView(bank.buffer, bank.byteOffset, bank.byteLength);
          const o = j2w68MagRecordOffset(row, col);
          const fresh: J2w68MagFields = {
            rtOn: bank[o], rtHeadValue: view.getUint16(o + 2, true), rtDownValue: view.getUint16(o + 4, true),
            rtUpValue: view.getUint16(o + 6, true), fixDownValue: view.getUint16(o + 8, true),
            fixUpValue: view.getUint16(o + 10, true), fixDeadValue: view.getUint16(o + 12, true),
          };
          if (fresh.rtOn !== 0 && fresh.rtOn !== 1) throw new RangeError('The record has an unmeasured RT flag value');
          const next = { ...fresh, ...patch };
          const frame = encodeJ2w68MagSingleSet(request.bank, {
            row, column: col, rtFlag: next.rtOn, rtHead: next.rtHeadValue, rtPress: next.rtDownValue,
            rtRelease: next.rtUpValue, fixedPress: next.fixDownValue, fixedRelease: next.fixUpValue, fixedDead: next.fixDeadValue,
          });
          return { frame, ...exact(expectJ2w68MagBankAfter(bank, request.bank, frame)) };
        },
      };
    }
    case 'key-remap': case 'key-reset': case 'key-dks': case 'key-fn': case 'key-media':
      return keyPlan(request);
    case 'counter-strafe': {
      const frame = encodeJ2w68CounterStrafe(request.mode); // validates the mode before any I/O
      return {
        // Hardware: the `00 c8` receipt came 1–2 ms after the frame in the later native and
        // Studio runs, but about 2.01 s after it in all three frames of the earlier
        // su68-wasd-ws-20261122T1806…/1807…/1808… captures. Wait up to 6.5 s, returning as
        // soon as it arrives, so a late receipt cannot land in the readback.
        family: 'key', target: 'p3', reads: ['dev', 'p3'], receipt: 'key-receipt', receiptTimeoutMs: 6500,
        persistence: 'ram', alwaysSend: false,
        build(scene) {
          requireActiveLayer(scene, 2);
          return { frame, ...exact(expectJ2w68CounterStrafeAfter(image(scene, 'p3'), frame)) };
        },
      };
    }
    case 'dev': {
      const { field, value } = request;
      if (!(J2W68_DEV_WRITABLE_FIELDS as readonly string[]).includes(field)) {
        throw new RangeError(`DEV field ${String(field)} cannot be written by Studio`);
      }
      const index = J2W68_DEV_CFG_FIELDS.indexOf(field);
      const max = field === 'sleepDelay' || field === 'fastSleepDelay' ? 0xff
        : field === 'keyLayer' || field === 'magCfgLayer' ? 2 : 1;
      intIn(field, value, 0, max);
      const reads: J2w68ImageKey[] = field === 'magCfgLayer' ? ['dev', 'm1', 'm2', 'm3'] : ['dev'];
      return {
        // Hardware: a plain DEV write gets no reply frame.
        family: 'dev', target: 'dev', reads, receipt: null, persistence: 'ram', alwaysSend: false,
        build(scene) {
          const dev = image(scene, 'dev');
          const next = Uint8Array.from(dev);
          next[index] = value;
          const frame = encodeJ2w68DevConfig(next, dev);
          return { frame, ...exact(expectJ2w68DevInitAfter(dev, frame)) };
        },
      };
    }
    case 'light': {
      const index = J2W68_LIGHT_CFG_FIELDS.indexOf(request.field);
      if (index < 0) throw new RangeError('Unknown LIGHT_CFG field');
      const isSwitch = (J2W68_LIGHT_SWITCH_FIELDS as readonly string[]).includes(request.field);
      const value = intIn(request.field, request.value, 0, isSwitch ? 1 : 0xff);
      return {
        family: 'light', target: 'light', reads: ['light', 'mb'], receipt: null, persistence: 'ram', alwaysSend: false,
        build(scene) {
          const page = image(scene, 'light');
          const next = Uint8Array.from(page);
          next[index] = value;
          const frame = encodeJ2w68LightConfig(next);
          return { frame, ...exact(expectJ2w68LightConfigAfter(page, frame)) };
        },
      };
    }
    case 'mb': {
      j2w68MbLightOffset(request.mode);
      return {
        family: 'mb', target: 'mb', reads: ['mb', 'light'], receipt: null, persistence: 'ram', alwaysSend: false,
        build(scene) {
          const page = image(scene, 'mb');
          const o = j2w68MbLightOffset(request.mode);
          const view = new DataView(page.buffer, page.byteOffset, page.byteLength);
          const fresh: MbFields = {
            dir: page[o], isCustomRgb: page[o + 2], r: page[o + 3], g: page[o + 4], b: page[o + 5],
            speed1: view.getUint16(o + 6, true), speed2: view.getUint16(o + 8, true),
          };
          const frame = encodeJ2w68MbPreset({ ...fresh, ...request.patch, mode: request.mode });
          return { frame, ...exact(expectJ2w68MixButtomAfter(page, frame)) };
        },
      };
    }
    case 'mb-eq': {
      const { kind: _kind, ...eq } = request;
      encodeJ2w68MbEq(eq); // validate before any device access
      return {
        family: 'mb', target: 'mb', reads: ['mb', 'light'], receipt: null, persistence: 'ram', alwaysSend: true,
        build(scene) {
          const page = image(scene, 'mb');
          const frame = encodeJ2w68MbEq(eq);
          return { frame, ...exact(expectJ2w68MixButtomAfter(page, frame)) };
        },
      };
    }
    case 'mc': {
      j2w68McLightOffset(request.mode);
      return {
        family: 'mc', target: 'mc', reads: ['mc', 'light'], receipt: null, persistence: 'ram', alwaysSend: false,
        build(scene) {
          const page = image(scene, 'mc');
          const o = j2w68McLightOffset(request.mode);
          const view = new DataView(page.buffer, page.byteOffset, page.byteLength);
          const fresh: McFields = {
            isCustomRgb: page[o], r: page[o + 1], g: page[o + 2], b: page[o + 3],
            speed1: view.getUint16(o + 4, true), speed2: view.getUint16(o + 6, true),
          };
          const frame = encodeJ2w68McMode({ ...fresh, ...request.patch, mode: request.mode });
          return { frame, ...exact(expectJ2w68MixCircleAfter(page, frame)) };
        },
      };
    }
    case 'g24': {
      if (request.speed !== 1 && request.speed !== 4) throw new RangeError('Only AirRate 1 and 4 were verified');
      return {
        family: 'g24', target: 'g24', reads: ['g24', 'dev'], receipt: 'save-end', persistence: 'self-saved', alwaysSend: false,
        build(scene) {
          const page = image(scene, 'g24');
          const frame = encodeJ2w68G24Speed(request.speed);
          return { frame, ...exact(expectJ2w68G24After(page, frame)) };
        },
      };
    }
    default:
      throw new RangeError('Unknown J2W68 write request');
  }
}

// The image a request is verified against (its `base`) and every image it reads.
// Throws for invalid or refused requests without any device access.
export function j2w68WriteTarget(request: J2w68WriteRequest) {
  const { target, reads } = planJ2w68Write(request);
  return { target, reads };
}

// ---------------------------------------------------------------------------
// Running a write

export type J2w68TransactionOptions = {
  signal: AbortSignal;
  trace?: J2w68Trace;
  // How long to wait for the first status frame of a family that answers with one.
  receiptTimeoutMs?: number;
  // How long to keep collecting status frames after the send or the last frame.
  settleMs?: number;
  // A scene read on this channel (with firmware) and nothing sent since; replaces the pre-read.
  fresh?: J2w68Scene;
};

export type J2w68WriteResult = {
  // applied: the readback equals the exact expected images (RAM only unless
  //   persistence is 'self-saved'); unchanged: nothing needed to be sent;
  // sent-unverifiable: the frame was sent once and the readback is unchanged, as
  //   expected, but no readable field reflects what it carried (EQ gains), so
  //   nothing confirms it; unconfirmed: something differed after the send.
  //   Re-read before anything else.
  outcome: 'applied' | 'unchanged' | 'sent-unverifiable' | 'unconfirmed';
  persistence: 'ram' | 'self-saved' | 'unknown' | null;
  framesSent: number;
  frame: Uint8Array | null; // the logical frame that was (or would have been) sent
  target: J2w68ImageKey;
  before: J2w68Scene;
  after: J2w68Scene | null;
  expected: Uint8Array;
  statuses: J2w68Status[];
  receipt: 'present' | 'missing' | 'not-expected';
  problems: string[];
};

function compareScene(before: J2w68Scene, after: J2w68Scene, target: J2w68ImageKey | null,
  matches: (actual: Uint8Array) => boolean, targetToken?: { key: J2w68BankKey; token: number }) {
  const problems: string[] = [];
  for (const [key, bytes] of Object.entries(before.images) as [J2w68ImageKey, Uint8Array][]) {
    const actual = after.images[key];
    if (!actual) { problems.push(`The ${key} image was not read back.`); continue; }
    if (key === target) {
      if (!matches(actual)) problems.push(`The ${key} image differs from the exact expected image.`);
    } else if (!sameBytes(actual, bytes)) {
      problems.push(`The ${key} image changed although this command should not touch it.`);
    }
  }
  for (const key of J2W68_BANK_KEYS) {
    const expected = targetToken?.key === key ? targetToken.token : before.bankTokens[key];
    if (expected !== undefined && after.bankTokens[key] !== expected) problems.push(`The ${key} token differs from the expected value.`);
  }
  return problems;
}

async function collectStatuses(
  channel: J2w68Channel, { signal, trace }: ReadOptions, waitFirst: number, settle: number,
  stopOn?: J2w68Status['kind'],
) {
  const statuses: StatusRecord[] = [];
  const unknown: Uint8Array[] = [];
  let seenStop = false;
  let wait = waitFirst;
  for (;;) {
    const started = Date.now();
    const frame = await channel.next(signal, Math.max(0, wait));
    if (!frame) break;
    trace?.('rx', wireOf(frame));
    const logical = decodeJ2w68Input(frame.reportId, frame.data);
    const status = classifyJ2w68Status(logical);
    if (status) statuses.push({ status, logical });
    else unknown.push(logical);
    if (stopOn && !seenStop) {
      if (status?.kind === stopOn) { seenStop = true; wait = settle; }
      else wait -= Date.now() - started;
    } else {
      wait = settle;
    }
  }
  return { statuses, unknown, seenStop };
}

function pickScene(scene: J2w68Scene, keys: readonly J2w68ImageKey[]): J2w68Scene {
  const picked: J2w68Scene = { images: {}, bankTokens: {}, firmware: scene.firmware };
  for (const key of keys) {
    if (scene.images[key]) picked.images[key] = scene.images[key];
    if (isBankKey(key) && scene.bankTokens[key] !== undefined) picked.bankTokens[key] = scene.bankTokens[key];
  }
  return picked;
}

function assertBase(scene: J2w68Scene, base: Uint8Array | undefined, key: J2w68ImageKey) {
  if (!(base instanceof Uint8Array)) throw new RangeError(`A shown ${key} image is required as the base.`);
  if (!sameBytes(image(scene, key), base)) throw new J2w68StaleError(`The keyboard's ${key} image no longer matches the image shown.`);
}

export async function runJ2w68Write(
  channel: J2w68Channel, request: J2w68WriteRequest, base: Uint8Array, options: J2w68TransactionOptions,
): Promise<J2w68WriteResult> {
  const { signal, trace, settleMs = 150 } = options;
  const plan = planJ2w68Write(request);
  const receiptTimeoutMs = plan.receiptTimeoutMs ?? options.receiptTimeoutMs ?? 1000;
  let before: J2w68Scene;
  const fresh = options.fresh;
  if (fresh && plan.reads.every(key => fresh.images[key])) {
    if (fresh.firmware !== J2W68_VERIFIED_FIRMWARE) throw new J2w68FirmwareError(fresh.firmware);
    // Only the images this write reads are its preimage; the readback is compared with exactly those.
    before = pickScene(fresh, plan.reads);
  } else {
    before = await preRead(channel, plan.reads, { signal, trace });
  }
  assertBase(before, base, plan.target);
  const { frame, expected, matches } = plan.build(before);
  const logical = j2w68FrameLogical(frame);
  const expectsChange = !sameBytes(expected, before.images[plan.target]);
  const result: J2w68WriteResult = {
    outcome: 'unchanged', persistence: null, framesSent: 0, frame: logical, target: plan.target, before, after: null,
    expected, statuses: [], receipt: plan.receipt ? 'missing' : 'not-expected', problems: [],
  };
  if (!plan.alwaysSend && !expectsChange) return result;
  await flushPending(channel, signal, trace);

  // From here on the frame may have landed: never throw, never retry.
  result.outcome = 'unconfirmed';
  const late: StatusRecord[] = [];
  try {
    signal.throwIfAborted();
    trace?.('tx', frame.data);
    result.framesSent = 1;
    await channel.send(frame.reportId, frame.data, signal);
    const drained = await collectStatuses(channel, { signal, trace },
      plan.receipt ? receiptTimeoutMs : settleMs, settleMs, plan.receipt ?? undefined);
    late.push(...drained.statuses);
    if (drained.unknown.length) result.problems.push(`${drained.unknown.length} unrecognized input report(s) followed the write.`);
    const readback = await readJ2w68Scene(channel, plan.reads, { signal, trace }, late);
    // Same handle, same session: the firmware read in the pre-read still applies.
    result.after = { ...readback, firmware: before.firmware };
  } catch (failure) {
    result.problems.push(`The write or its readback did not complete: ${failure instanceof Error ? failure.message : String(failure)}`);
  }
  result.statuses = late.map(record => record.status);
  const implausible = result.statuses.filter(status => status.kind !== plan.receipt);
  if (implausible.length) result.problems.push(`Unexpected status frame class: ${implausible.map(status => status.kind).join(', ')}.`);
  if (plan.receipt && result.statuses.some(status => status.kind === plan.receipt)) result.receipt = 'present';
  if (result.after) result.problems.push(...compareScene(before, result.after, plan.target, matches));
  if (result.problems.length === 0) {
    result.outcome = expectsChange ? 'applied' : 'sent-unverifiable';
    result.persistence = plan.persistence === 'self-saved' && result.receipt !== 'present' ? 'unknown' : plan.persistence;
  }
  return result;
}

// ---------------------------------------------------------------------------
// Saving

export type J2w68SaveRequest =
  | { kind: 'key'; layer: 0 | 1 | 2 }
  | { kind: 'mag'; bank: 0 | 1 | 2 }
  | { kind: 'mix-enter' }
  // DRIVER_ED: DEV, LIGHT_CFG, MB, MC and MT together; all five must be shown.
  | { kind: 'driver' };

export type J2w68SaveOptions = J2w68TransactionOptions & { saveEndTimeoutMs?: number };

export type J2w68SaveResult = {
  // saved: SAVE_END arrived and the readback is the saved image with the new
  //   token (or unchanged, for DRIVER_ED); persistence-unknown: no SAVE_END,
  //   readback otherwise as expected; unconfirmed: the readback differed, did
  //   not complete, or a status frame of another class arrived. Never resent.
  outcome: 'saved' | 'persistence-unknown' | 'unconfirmed';
  framesSent: number;
  frame: Uint8Array;
  token: number | null;
  previousToken: number | null;
  // The readback cannot tell the save from no save (DRIVER_ED carries no token,
  // or the new token equals the old one): the result rests on SAVE_END alone.
  restsOnSaveEnd: boolean;
  saveEnd: boolean;
  before: J2w68Scene;
  after: J2w68Scene | null;
  statuses: J2w68Status[];
  problems: string[];
};

function tokenOf(page: Uint8Array) {
  return new DataView(page.buffer, page.byteOffset, page.byteLength).getUint32(0, true);
}

// Token location per family, measured with arbitrary new tokens across a restart
// (claude-o-persist4, claude-r-restart, claude-s-tokens-*): MAG in the bank's
// *_CRC_INIT reply, KEY and MixEnter in bytes 0–3 of pages 0x02/0x04/0x13/0x08.
export async function runJ2w68Save(
  channel: J2w68Channel, request: J2w68SaveRequest, base: J2w68Images, options: J2w68SaveOptions,
): Promise<J2w68SaveResult> {
  const { signal, trace, settleMs = 150, saveEndTimeoutMs = 3000 } = options;
  let reads: readonly J2w68ImageKey[];
  let target: J2w68ImageKey | null = null;
  switch (request.kind) {
    case 'key': target = j2w68ProgrammingKey(intIn('Programming layer', request.layer, 0, 2)); reads = ['dev', target]; break;
    case 'mag': target = j2w68BankKey(intIn('magnetic bank', request.bank, 0, 2)); reads = ['dev', 'm1', 'm2', 'm3']; break;
    case 'mix-enter': target = 'me'; reads = ['me']; break;
    case 'driver': reads = J2W68_DRIVER_SAVE_KEYS; break;
    default: throw new RangeError('Unknown J2W68 save request');
  }
  // Every image the command persists must be shown: the target, or all five for DRIVER_ED.
  const compared = target ? [target] : J2W68_DRIVER_SAVE_KEYS;
  const missing = compared.filter(key => !(base[key] instanceof Uint8Array));
  if (missing.length) throw new RangeError(`Read ${missing.join(', ')} before saving; no save command was sent.`);
  const before = await preRead(channel, reads, { signal, trace });
  for (const key of compared) assertBase(before, base[key], key);

  let frame: J2w68Frame;
  let token: number | null = null;
  let previousToken: number | null = null;
  let expectedTarget: Uint8Array | null = null;
  if (request.kind === 'key') {
    requireActiveLayer(before, request.layer);
    const page = image(before, target!);
    previousToken = tokenOf(page);
    token = j2w68Crc32(page.subarray(4));
    expectedTarget = expectJ2w68TokenAfter(page, token);
    frame = encodeJ2w68KeySave(request.layer, token);
  } else if (request.kind === 'mag') {
    const bank = image(before, target!);
    previousToken = before.bankTokens[target as J2w68BankKey] ?? null;
    token = j2w68Crc32(bank);
    expectedTarget = bank;
    frame = encodeJ2w68MagSave(request.bank, token);
  } else if (request.kind === 'mix-enter') {
    const page = image(before, 'me');
    previousToken = tokenOf(page);
    token = j2w68Crc32(page.subarray(4));
    expectedTarget = expectJ2w68TokenAfter(page, token);
    frame = encodeJ2w68MixEnterSave(token);
  } else {
    frame = encodeJ2w68DriverEnd();
  }
  await flushPending(channel, signal, trace);

  const result: J2w68SaveResult = {
    outcome: 'unconfirmed', framesSent: 0, frame: j2w68FrameLogical(frame), token, previousToken,
    restsOnSaveEnd: token === null || token === previousToken, saveEnd: false,
    before, after: null, statuses: [], problems: [],
  };
  const late: StatusRecord[] = [];
  try {
    signal.throwIfAborted();
    trace?.('tx', frame.data);
    result.framesSent = 1;
    await channel.send(frame.reportId, frame.data, signal);
    const drained = await collectStatuses(channel, { signal, trace }, saveEndTimeoutMs, settleMs, 'save-end');
    late.push(...drained.statuses);
    if (drained.unknown.length) result.problems.push(`${drained.unknown.length} unrecognized input report(s) followed the save.`);
    const readback = await readJ2w68Scene(channel, reads, { signal, trace }, late);
    result.after = { ...readback, firmware: before.firmware };
  } catch (failure) {
    result.problems.push(`The save or its readback did not complete: ${failure instanceof Error ? failure.message : String(failure)}`);
  }
  result.statuses = late.map(record => record.status);
  // A SAVE_END that arrives during the readback still counts.
  result.saveEnd = result.statuses.some(status => status.kind === 'save-end');
  const implausible = result.statuses.filter(status => status.kind !== 'save-end');
  if (implausible.length) result.problems.push(`Unexpected status frame class: ${implausible.map(status => status.kind).join(', ')}.`);
  if (result.after) {
    const matches = (actual: Uint8Array) => sameBytes(actual, expectedTarget!);
    const tokenCheck = request.kind === 'mag' ? { key: target as J2w68BankKey, token: token! } : undefined;
    result.problems.push(...compareScene(before, result.after, target, matches, tokenCheck));
  }
  if (result.problems.length === 0) result.outcome = result.saveEnd ? 'saved' : 'persistence-unknown';
  return result;
}

// ---------------------------------------------------------------------------
// WebHID entry points (the caller owns open/close and the device binding).

export function runJ2w68WriteOnOpenHidDevice(
  device: J2w68HidDevice, request: J2w68WriteRequest, base: Uint8Array, options: J2w68TransactionOptions,
) {
  return withJ2w68HidChannel(device, options.signal, channel => runJ2w68Write(channel, request, base, options));
}

export function runJ2w68SaveOnOpenHidDevice(
  device: J2w68HidDevice, request: J2w68SaveRequest, base: J2w68Images, options: J2w68SaveOptions,
) {
  return withJ2w68HidChannel(device, options.signal, channel => runJ2w68Save(channel, request, base, options));
}

// Verified writes in order on one handle; each is its own transaction with its
// own base. The readback of one step (only that step's images) is the fresh
// preimage of the next when it covers every image the next step reads. Stops at the first result that is not 'applied' or
// 'unchanged'. Results are pushed into `results` as they complete, so a caller
// keeps them even if the session fails afterwards.
export async function runJ2w68WritesOnOpenHidDevice(
  device: J2w68HidDevice, steps: readonly { request: J2w68WriteRequest; base: Uint8Array | ((scene: J2w68Scene | undefined) => Uint8Array) }[],
  options: J2w68TransactionOptions, results: J2w68WriteResult[] = [],
) {
  return withJ2w68HidChannel(device, options.signal, async channel => {
    let fresh: J2w68Scene | undefined;
    for (const { request, base } of steps) {
      const result = await runJ2w68Write(channel, request, typeof base === 'function' ? base(fresh) : base, { ...options, fresh });
      results.push(result);
      if (result.outcome !== 'applied' && result.outcome !== 'unchanged') break;
      fresh = result.after ?? result.before;
    }
    return results;
  });
}

// Several magnetic records of one bank, each its own verified transaction.
export function runJ2w68MagBatchOnOpenHidDevice(
  device: J2w68HidDevice, bank: 0 | 1 | 2, edits: readonly { row: number; col: number; patch: Partial<J2w68MagFields> }[],
  base: Uint8Array, options: J2w68TransactionOptions, results: J2w68WriteResult[] = [],
) {
  const key = j2w68BankKey(bank);
  return runJ2w68WritesOnOpenHidDevice(device, edits.map((edit, i) => ({
    request: { kind: 'mag', bank, ...edit } as J2w68WriteRequest,
    base: i === 0 ? base : (scene: J2w68Scene | undefined) => scene!.images[key]!,
  })), options, results);
}
