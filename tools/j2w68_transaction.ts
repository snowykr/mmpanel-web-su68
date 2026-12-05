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
//      MixEnter record writes `00 c5…` (not after mode 5), and DEV, LIGHT_CFG,
//      MB, MC and MixTop writes get no reply frame at all. A frame of
//      a class the family never produces, or a second status of its class up
//      to the end of the readback, makes the result unconfirmed: a Fn release's
//      SAVE_END is byte-identical to a real one and is caught only that way,
//   7. re-read every image. The readback decides: the target must equal the exact
//      expected after-image from j2w68_expect.ts and every other image its preimage.
//
// A macro set is the one multi-frame write: one KEY header and one KEY_SEQ pack
// per step, all planned (frames and the complete expected page) from the fresh
// preimage before the first is sent, sent in order with a short gap, and only
// the final pack may be answered (by a KEY receipt, which is then required). Any
// status or other report after an earlier frame stops sending at once. The
// page readback verifies everything except the six firmware-assigned words of
// the written record (which must be RAM-range words); the steps themselves
// cannot be read back before a save, so the outcome is
// "applied-steps-unverified". The KEY save then verifies the steps on the
// sequence page when the caller supplies the steps it wrote.
//
// Any difference after the send yields "unconfirmed": nothing is retried and
// nothing is rolled back; the caller must tell the user to re-read. Errors
// thrown before the send (firmware, stale base, invalid or unmeasured request)
// mean that no settings frame was sent.
//
// Writes change RAM only. They are lost on reconnect or power cycle until the
// matching save command runs (KEY and MAG CRC per layer or bank, ME CRC, and
// DRIVER_ED for DEV, LIGHT_CFG, MB, MC and MT). G24_SET and the Combo (CBK)
// frames save themselves. A Fn release on the keyboard runs the DRIVER_ED save
// itself (so it also saves MixTop), but not ME CRC.
import { decodeJ2w68Input } from './decode_j2w68.ts';
import {
  decodeJ2w68CalibrationInput, decodeJ2w68CalibrationPage, encodeJ2w68CalibrationEnd, encodeJ2w68CalibrationStart, isJ2w68CalibrationStream, j2w68CalibrationProblems, J2W68_CAL_KEYS,
  J2W68_CAL_PAGE_BYTES,
} from './j2w68_calibration.ts';
import {
  readJ2w68MagneticState, readJ2w68Page, readJ2w68SequencePage, readJ2w68Version, type J2w68Trace, type J2w68Transport,
} from './read_j2w68.ts';
import {
  J2W68_COMBO_PAIRS, J2W68_COMBO_SLOTS, J2W68_DEV_CFG_FIELDS, J2W68_IMAGE_BYTES, J2W68_KEY_MODE, J2W68_LIGHT_CFG_FIELDS,
  J2W68_MACRO_INTERVAL_MAX, J2W68_MACRO_MAX_STEPS, J2W68_SEQUENCE_SELECTORS, classifyJ2w68Status, j2w68MagRecordOffset,
  J2W68_ME_MODE, J2W68_MT_MODE, decodeJ2w68ComboPage, decodeJ2w68KeyRecord, decodeJ2w68MixEnterRecord,
  decodeJ2w68MixTopRecord, decodeJ2w68ProgrammingPage, isJ2w68MacroOrComboKey, isJ2w68StockKey, j2w68MbLightOffset,
  j2w68McLightOffset, requireJ2w68KeyPosition, J2W68_MOUSE_ACTIONS, J2W68_RAPID_FIRE_MAX_INTERVAL, J2W68_RAPID_FIRE_MIN_INTERVAL,
  type J2w68DevCfgField, type J2w68LightCfgField, type J2w68MouseAction, type J2w68Status,
} from './j2w68_protocol.ts';
import {
  encodeJ2w68ComboActive, encodeJ2w68ComboClear, encodeJ2w68ComboCommand, encodeJ2w68ComboReset, encodeJ2w68ComboTrigger,
  encodeJ2w68CounterStrafe, encodeJ2w68DevConfig, encodeJ2w68DriverEnd, encodeJ2w68G24Speed, encodeJ2w68KeyDks,
  encodeJ2w68KeyDksMouse, encodeJ2w68KeyFn, encodeJ2w68KeyLock, encodeJ2w68KeyMedia, encodeJ2w68KeyMouseRemap, encodeJ2w68KeyRemap,
  encodeJ2w68KeyReset, encodeJ2w68KeySave,
  encodeJ2w68LightConfig, encodeJ2w68Macro, encodeJ2w68MagSave, encodeJ2w68MagSingleReset, encodeJ2w68MagSingleSet, encodeJ2w68MbEq, encodeJ2w68MbPreset,
  encodeJ2w68McMode, encodeJ2w68MixEnter, encodeJ2w68MixEnterReset, encodeJ2w68MixEnterSave, encodeJ2w68MixEnterUnify,
  encodeJ2w68MixTop, isJ2w68MouseStep, j2w68FrameLogical, j2w68PfmModeRefusal,
  J2W68_MB_MODE_ONLY, J2W68_MC_MODE_ONLY,
  type J2w68ComboKey, type J2w68CounterStrafeMode, type J2w68Frame, type J2w68RebootDevField, type J2w68MacroStep, type J2w68MbPreset, type J2w68McMode,
} from './j2w68_frames.ts';
import {
  expectJ2w68ComboAfter, expectJ2w68CounterStrafeAfter, expectJ2w68DevInitAfter, expectJ2w68G24After,
  expectJ2w68LayerSequence, expectJ2w68LightConfigAfter,
  expectJ2w68MagBankAfter, expectJ2w68MixButtomAfter, expectJ2w68MixCircleAfter, expectJ2w68MixEnterAfter,
  expectJ2w68MixTopAfter, expectJ2w68ProgrammingAfter,
  expectJ2w68TokenAfter, isJ2w68KeyRecordMacro, isJ2w68KeyRecordResettable, j2w68Crc32, type J2w68MacroStepValue,
} from './j2w68_expect.ts';

// The only firmware every verified expectation was measured on.
export const J2W68_VERIFIED_FIRMWARE = '1.5.7';

// ---------------------------------------------------------------------------
// Images

export type J2w68BankKey = 'm1' | 'm2' | 'm3';
export type J2w68ProgrammingKey = 'p1' | 'p2' | 'p3';
// 'cal' is page 0x18 (calibration): read only, never written by a settings write.
export type J2w68ImageKey = 'dev' | J2w68BankKey | J2w68ProgrammingKey | 'mb' | 'light' | 'mc' | 'mt' | 'me' | 'g24' | 'combo' | 'cal';

export const J2W68_BANK_KEYS: readonly J2w68BankKey[] = ['m1', 'm2', 'm3'];
export const J2W68_PROGRAMMING_KEYS: readonly J2w68ProgrammingKey[] = ['p1', 'p2', 'p3'];

// Generic INIT read selectors of the page images (banks use the bank walk).
export const J2W68_IMAGE_SELECTORS: Readonly<Record<Exclude<J2w68ImageKey, J2w68BankKey>, number>> = {
  dev: 0x01, p1: 0x02, p2: 0x04, p3: 0x13, mb: 0x06, mt: 0x07, me: 0x08, mc: 0x09, combo: 0x0d, g24: 0x0f, light: 0x11, cal: 0x18,
};

export const J2W68_IMAGE_LENGTHS: Readonly<Record<J2w68ImageKey, number>> = {
  dev: J2W68_IMAGE_BYTES.DEV_INIT, m1: J2W68_IMAGE_BYTES.MAG_BANK, m2: J2W68_IMAGE_BYTES.MAG_BANK,
  m3: J2W68_IMAGE_BYTES.MAG_BANK, p1: J2W68_IMAGE_BYTES.PROGRAMMING, p2: J2W68_IMAGE_BYTES.PROGRAMMING,
  p3: J2W68_IMAGE_BYTES.PROGRAMMING, mb: J2W68_IMAGE_BYTES.MB, light: J2W68_IMAGE_BYTES.LIGHT_CFG,
  mc: J2W68_IMAGE_BYTES.MC, mt: J2W68_IMAGE_BYTES.MT, me: J2W68_IMAGE_BYTES.ME, g24: J2W68_IMAGE_BYTES.G24,
  combo: J2W68_IMAGE_BYTES.CBK, cal: J2W68_CAL_PAGE_BYTES,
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
  // Input reports dropped because the queue was full (only with `maxQueued`).
  readonly dropped?: number;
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
// `maxQueued` bounds the input queue (the oldest report is dropped and counted),
// for a phase in which the keyboard streams for as long as the user takes.
export async function withJ2w68HidChannel<T>(
  device: J2w68HidDevice, signal: AbortSignal, run: (channel: J2w68Channel) => Promise<T>, { maxQueued }: { maxQueued?: number } = {},
) {
  if (!device.opened) throw new Error('The SU68 settings interface is not open');
  const queue: J2w68Input[] = [];
  let dropped = 0;
  let wake: (() => void) | undefined;
  const onReport = (event: Event) => {
    const { reportId, data } = event as Event & Partial<J2w68Input>;
    if (typeof reportId !== 'number' || !(data instanceof DataView)) return;
    if (maxQueued !== undefined && queue.length >= maxQueued) { queue.shift(); dropped++; }
    const copy = new Uint8Array(data.byteLength);
    copy.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    queue.push({ reportId, data: new DataView(copy.buffer) });
    wake?.();
  };
  device.addEventListener('inputreport', onReport);
  const channel: J2w68Channel = {
    get dropped() { return dropped; },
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

// Page and bank readers are strict about fragment order. In the readback of a
// write or save (`late` given) a status frame that arrives (a late receipt or
// SAVE_END, or a foreign one such as a Fn release's) is recorded and skipped;
// the caller counts the recorded statuses. In a pre-read or a read-only session
// (`late` null) no status is expected, so one fails the read. Anything else
// reaches the reader and fails the read.
function readerTransport(channel: J2w68Channel, late: StatusRecord[] | null, trace?: J2w68Trace): J2w68Transport {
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
          if (!late) throw new Error(`Unexpected ${status.kind} status frame during a page read (a Fn release on the keyboard sends one).`);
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
  channel: J2w68Channel, keys: readonly J2w68ImageKey[], { signal, trace }: ReadOptions, late: StatusRecord[] | null = null,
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
    // Page 0x18 comes with the startup prefix; it is kept only when asked for.
    if (keys.includes('cal')) images.cal = Uint8Array.from(state.calibration);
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
  const scene = await readJ2w68Scene(channel, keys, options, null, { firmware: true });
  if (scene.firmware !== J2W68_VERIFIED_FIRMWARE) throw new J2w68FirmwareError(scene.firmware);
  return scene;
}

// Read-only session over a set of images. Sends only read requests and HAND.
export async function readJ2w68ImagesOnOpenHidDevice(
  device: J2w68HidDevice, keys: readonly J2w68ImageKey[], signal: AbortSignal,
  { trace, firmware = false }: { trace?: J2w68Trace; firmware?: boolean } = {},
) {
  return withJ2w68HidChannel(device, signal, async channel => {
    await flushPending(channel, signal, trace);
    return readJ2w68Scene(channel, keys, { signal, trace }, null, { firmware });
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

// DEV fields Studio may change, one at a time. dev_mode and trans_mode are
// never offered; fps_enhance and pfm_mode reboot the keyboard and are refused
// here: they have their own action, runJ2w68DevRebootOnOpenHidDevice below.
export const J2W68_DEV_WRITABLE_FIELDS = [
  'cbkActived', 'isWinLock', 'wirelessSleep', 'sleepDelay', 'fastSleep', 'fastSleepDelay', 'isFnAltSwap',
  'keyLayer', 'magCfgLayer',
] as const satisfies readonly J2w68DevCfgField[];
export type J2w68DevWritableField = typeof J2W68_DEV_WRITABLE_FIELDS[number];

// LIGHT_CFG fields that are on/off switches. The UI offers 0 and 1; the firmware
// stores any value as sent (2 measured on enter_unify and top_actived,
// claude-x-gaps-20261123t144133z), so the transaction accepts 0–255 for every field.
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
  // MAG_CFG single reset (`08 31 02`) of one stock-labelled record of bank 0–2:
  // the firmware default record (J2W68_MAG_RESET_DEFAULT), not a restoration.
  | { kind: 'mag-reset'; bank: 0 | 1 | 2; row: number; col: number }
  // KEY frames act on the active Programming layer; `layer` must be that layer.
  // `rapidFire`: remap mode 2 with that interval (stock 15–499, i.e. 30–1 clicks/s;
  // stock default 20), measured with interval 20 (claude-x-key2-20261123t150743z).
  | ({ kind: 'key-remap'; desRow: number; desCol: number; rapidFire?: number } & KeyTarget)
  // A stock mouse target (button, wheel or ±8 move), mode 1 or rapid fire.
  | ({ kind: 'key-mouse'; mouse: J2w68MouseAction; rapidFire?: number } & KeyTarget)
  | ({ kind: 'key-reset' } & KeyTarget)
  // `intervalToAll`: byte 19 = 1 (stock DKS "apply to all"): every one of the 75
  // records of the active layer also takes the interval (claude-x-dksall-20261123t181930z).
  | ({ kind: 'key-dks'; desRow: number; desCol: number; interval: number; intervalToAll?: boolean } & KeyTarget)
  | ({ kind: 'key-dks-mouse'; button: 1 | 2 | 4; interval: number } & KeyTarget)
  | ({ kind: 'key-fn'; layerNum: 0 | 1 | 2 | 3 } & KeyTarget)
  | ({ kind: 'key-media'; index: number; data: number } & KeyTarget)
  // key_t.locked (stock LOCK, "disable"): the bare frame changes only the flag.
  | ({ kind: 'key-lock'; locked: 0 | 1 } & KeyTarget)
  // Counter-strafe selector; requires Programming layer 3 active and page 0x13.
  | { kind: 'counter-strafe'; mode: J2w68CounterStrafeMode }
  | { kind: 'dev'; field: J2w68DevWritableField; value: number }
  | { kind: 'light'; field: J2w68LightCfgField; value: number }
  // Unpatched fields come from the preset's stored record on the fresh page.
  | { kind: 'mb'; mode: number; patch?: Partial<MbFields> }
  // EQ gains are sent but no readable page reflects them; the frame is always sent.
  | { kind: 'mb-eq'; mode: number; backMode: number; backSpeed: number; specStyle: number; mainGain: number; specGains: readonly number[] }
  | { kind: 'mc'; mode: number; patch?: Partial<McFields> }
  | { kind: 'g24'; speed: 1 | 2 | 3 | 4 }
  // A macro on a stock-labelled key (not Fn) of the active layer: on a default
  // record (stale words allowed), over an existing macro (edit) or over another
  // assignment. Key steps use one-based rows and zero-based columns, mouse steps
  // a button (1, 2, 4) with row and column 0; 1–300 balanced press/release steps,
  // intervals 0–6000 ms (the delay before the step). is_roll and is_combo may
  // both be 1 (stored as sent, claude-x-big; physical behaviour not observed).
  | ({ kind: 'key-macro'; isRoll: 0 | 1; isCombo: 0 | 1; rollDelay: number; steps: readonly J2w68MacroStep[] } & KeyTarget)
  // Combo slot 0–9 (self-saving). Keys use one-based rows; triggers 2–5 keys,
  // commands 1–5 keys, stock-labelled keys other than Fn, no repeats. A trigger
  // write keeps the slot's is_actived; a command write carries 1 and so enables
  // a disabled slot (a command frame with 0 was not measured).
  | { kind: 'combo-trigger'; slot: number; keys: readonly J2w68ComboKey[] }
  | { kind: 'combo-command'; slot: number; keys: readonly J2w68ComboKey[] }
  | { kind: 'combo-reset'; slot: number }
  // is_actived of a slot, rewritten with the slot's own pairs (disable: trigger
  // pairs, enable: command pairs).
  | { kind: 'combo-active'; slot: number; actived: 0 | 1 }
  // `08 0d 08`: every slot's pairs become ff ff, is_actived kept.
  | { kind: 'combo-clear' }
  // One MixTop record (page 0x07) of a stock-labelled key, zero-based row and
  // column. static: on, mode 1, normally A,R,G,B; breath: mode 2, breath R,G,B,
  // sent with the record's own on/off state (an off record stays off); off:
  // actived 0 with mode 1 and the stored static colour; reset: actived ff with
  // mode 1, which returns the whole record to the default (active 0, mode 1, both
  // colours default; claude-x-mtreset-20261123t160417z).
  | { kind: 'mt-static'; row: number; col: number; a: number; r: number; g: number; b: number }
  | { kind: 'mt-breath'; row: number; col: number; r: number; g: number; b: number }
  // mode 0 (sent with actived 1: active 1, mode 0; claude-x-mtreset-20261123t160417z),
  // 3 (sent with actived 1: active 1, mode 3) or 4 (the record's own on/off
  // state: mode only); no colour is stored (claude-x-gaps2-20261123t144238z).
  | { kind: 'mt-mode'; row: number; col: number; mode: 0 | 3 | 4 }
  | { kind: 'mt-off'; row: number; col: number }
  | { kind: 'mt-reset'; row: number; col: number }
  // One MixEnter record (page 0x08); unpatched fields come from the fresh record.
  // A change of `locked` stores nothing else, so it is refused together with an
  // effect change (mode, custom, r, g, b); the frame then carries the fresh effect.
  | { kind: 'me'; row: number; col: number; patch: Partial<J2w68MixEnterFields> }
  // cmd 2: the record back to locked 0, mode 1, custom 0, R,G,B ff 00 ff.
  | { kind: 'me-reset'; row: number; col: number }
  // The unify header (page 0x08 bytes 6–10), used for every key while LIGHT_CFG
  // enter_unify is on (static; physical effect not observed). Modes 1–4.
  | { kind: 'me-unify'; mode: number; custom: number; r: number; g: number; b: number }
  // cmd 2 at ff ff: header mode 1, R,G,B ff 00 ff (measured with custom 0 only).
  | { kind: 'me-unify-reset' };

export type J2w68MixEnterFields = { locked: number; mode: number; custom: number; r: number; g: number; b: number };
export const J2W68_MIX_ENTER_FIELDS: readonly (keyof J2w68MixEnterFields)[] = ['locked', 'mode', 'custom', 'r', 'g', 'b'];

type Family = 'mag' | 'key' | 'dev' | 'light' | 'mb' | 'mc' | 'mt' | 'me' | 'g24' | 'combo';

// KEY receipts usually arrive within 1–2 ms, but a KEY frame that followed
// sequence-page reads was answered ~1.7 s late (claude-w-limits-save-*). The
// self-saving families (Combo, G24_SET) get the same bound for their SAVE_END
// (~170–180 ms normally); the wait ends as soon as the status arrives.
export const J2W68_LATE_STATUS_TIMEOUT_MS = 3500;
export const J2W68_KEY_RECEIPT_TIMEOUT_MS = J2W68_LATE_STATUS_TIMEOUT_MS;

// Measured macro totals: four 16-step macros on layer 1 (16/32/48/64, claude-w-total-*)
// and one 300-step macro (claude-x-big-20261123t150946z: page total 300, its six
// step arrays at 0x20003568 … 0x20008f18), followed by a 2-step macro (302). The
// step arrays of all three layers come from one firmware heap (every macro word
// of every layer lies in the same 0x2000xxxx range), and no device total above
// 302 steps was measured, so the cross-layer total keeps the same 300 bound as a
// layer. Stock allows 600 per macro and per layer and has no cross-layer check.
export const J2W68_MACRO_MAX_LAYER_STEPS = 300;
export const J2W68_MACRO_MAX_TOTAL_STEPS = 300;

type Built = {
  frames: J2w68Frame[];
  expected: Uint8Array;
  matches(actual: Uint8Array): boolean;
  // The page verifies the frames' readable fields, but not the macro steps they carry.
  stepsUnverified?: boolean;
};

type Plan = {
  family: Family;
  target: J2w68ImageKey;
  reads: readonly J2w68ImageKey[];
  receipt: J2w68Status['kind'] | null; // the plausible status class, if the family produces one
  receiptTimeoutMs?: number; // a family-specific wait for that receipt
  // 'final': only the last of several frames may be answered, and it must be
  // answered by exactly one status of the receipt class (macro packs).
  receiptMode?: 'optional' | 'final';
  persistence: 'ram' | 'self-saved';
  // The frame carries fields no readable page reflects (EQ gains): send even
  // when the expected page equals the preimage.
  alwaysSend: boolean;
  build(scene: J2w68Scene): { frame: J2w68Frame; expected: Uint8Array; matches(actual: Uint8Array): boolean } | Built;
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

// Every KEY write on a layer was measured on pages whose all_step equals the sum
// of their macro records; a reset carries a total computed from it. Refuse any
// other page before a frame is sent.
function requireConsistentMacroTotal(page: Uint8Array) {
  const { allStep, keys } = decodeJ2w68ProgrammingPage(page);
  const recorded = keys.reduce((sum, key) => sum + (key.mode === J2W68_KEY_MODE.PROG ? key.prog.step : 0), 0);
  if (recorded !== allStep) {
    throw new RangeError(`The page total of ${allStep} macro steps differs from its macro records (${recorded}); this layout was not measured`);
  }
  return allStep;
}

type KeyRequest = Extract<J2w68WriteRequest, {
  kind: 'key-remap' | 'key-mouse' | 'key-reset' | 'key-dks' | 'key-dks-mouse' | 'key-fn' | 'key-media' | 'key-lock';
}>;

function rapidFireOf(value: unknown) {
  return value === undefined ? { mode: 1 as const, interval: 0 }
    : { mode: 2 as const, interval: intIn('rapid-fire interval', value, J2W68_RAPID_FIRE_MIN_INTERVAL, J2W68_RAPID_FIRE_MAX_INTERVAL) };
}

function mouseFieldsOf(action: unknown) {
  const found = J2W68_MOUSE_ACTIONS.find(entry => entry.action === action);
  if (!found) throw new RangeError('Unknown mouse target');
  return found.fields;
}

function keyPlan(request: KeyRequest): Plan {
  const { layer, row, col } = request;
  intIn('Programming layer', layer, 0, 2);
  requireJ2w68KeyPosition(row, col);
  // Validate the request before any device access.
  if (request.kind === 'key-remap' || request.kind === 'key-mouse') rapidFireOf(request.rapidFire);
  if (request.kind === 'key-mouse') mouseFieldsOf(request.mouse);
  if (request.kind === 'key-dks-mouse' && ![1, 2, 4].includes(request.button)) throw new RangeError('A DKS mouse target is button 1, 2 or 4');
  if (request.kind === 'key-lock') flagIn('key lock flag', request.locked);
  if (request.kind === 'key-dks' && request.intervalToAll !== undefined && typeof request.intervalToAll !== 'boolean') {
    throw new RangeError('intervalToAll must be true or false');
  }
  const target = j2w68ProgrammingKey(layer);
  return {
    family: 'key', target, reads: ['dev', target], receipt: 'key-receipt', receiptTimeoutMs: J2W68_KEY_RECEIPT_TIMEOUT_MS,
    persistence: 'ram', alwaysSend: false,
    build(scene) {
      requireActiveLayer(scene, layer);
      const page = image(scene, target);
      const allStep = requireConsistentMacroTotal(page);
      // A set over a macro record ends the macro and takes the frame's total as
      // the page total (claude-x-keyover-20261123t144443z): send the remaining total.
      const record = decodeJ2w68KeyRecord(page, row, col);
      if (request.kind === 'key-lock') {
        // The bare LOCK frame keeps everything else, including a macro and the page total.
        const frame = encodeJ2w68KeyLock({ row, col, keyMem: layer, allStep, locked: request.locked });
        // Already in that state: nothing to send (that frame on a record with the
        // same lock bit would be an unmeasured set).
        if (record.locked === request.locked) return { frame, ...exact(Uint8Array.from(page)) };
        const expectation = expectJ2w68ProgrammingAfter(page, frame);
        return { frame, expected: expectation.expected, matches: expectation.matches };
      }
      const held = isJ2w68KeyRecordMacro(page, row, col) ? record.prog.step : 0;
      const address = { row, col, keyMem: layer, allStep: request.kind === 'key-reset' ? allStep : allStep - held };
      let frame: J2w68Frame;
      switch (request.kind) {
        case 'key-remap': frame = encodeJ2w68KeyRemap({ ...address, desRow: request.desRow, desCol: request.desCol, ...rapidFireOf(request.rapidFire) }); break;
        case 'key-mouse': frame = encodeJ2w68KeyMouseRemap({ ...address, mouse: mouseFieldsOf(request.mouse), ...rapidFireOf(request.rapidFire) }); break;
        case 'key-dks': frame = encodeJ2w68KeyDks({ ...address, desRow: request.desRow, desCol: request.desCol, interval: request.interval,
          intervalToAll: request.intervalToAll ?? false }); break;
        case 'key-dks-mouse': frame = encodeJ2w68KeyDksMouse({ ...address, button: request.button, interval: request.interval }); break;
        // layer_num 0–3 are stored as sent (claude-x-keyover-20261123t144443z).
        case 'key-fn': frame = encodeJ2w68KeyFn({ ...address, layerNum: intIn('FN layer number', request.layerNum, 0, 3) }); break;
        case 'key-media': frame = encodeJ2w68KeyMedia({ ...address, index: request.index, data: request.data, upClear: 0 }); break;
        case 'key-reset': {
          // Only a macro record's steps are in the page total; the step count a set
          // over a macro leaves behind is not (claude-studio-clean-stale-20261123t152141z).
          const record = decodeJ2w68KeyRecord(page, row, col);
          const remaining = allStep - (record.mode === J2W68_KEY_MODE.PROG ? record.prog.step : 0);
          frame = encodeJ2w68KeyReset({ ...address, allStep: remaining });
          break;
        }
      }
      const expectation = expectJ2w68ProgrammingAfter(page, frame);
      return { frame, expected: expectation.expected, matches: expectation.matches };
    },
  };
}

function flagIn(name: string, value: unknown): 0 | 1 {
  return intIn(name, value, 0, 1) as 0 | 1;
}

// Balanced steps: every pressed key or mouse button is released later, nothing
// is released before it is pressed, and a held key or button is not pressed
// again. Key steps press stock keys other than Fn (Fn has no HID code, and its
// release makes the firmware save the 08 f2 group, so it is never a macro step);
// mouse steps (type 1) press button 1, 2 or 4 and have row and column 0.
export function validateJ2w68MacroSteps(steps: readonly J2w68MacroStep[]) {
  if (!Array.isArray(steps) || steps.length < 1 || steps.length > J2W68_MACRO_MAX_STEPS) {
    throw new RangeError(`A macro has 1 to ${J2W68_MACRO_MAX_STEPS} steps`);
  }
  const held = new Set<string>();
  steps.forEach((step, i) => {
    const what = `Macro step ${i + 1}`;
    let key: string;
    if (step && isJ2w68MouseStep(step)) {
      if (![1, 2, 4].includes(step.button as number)) throw new RangeError(`${what} mouse button must be 1, 2 or 4`);
      if (step.row !== 0 || step.col !== 0) throw new RangeError(`${what} is a mouse step and has row and column 0`);
      key = `mouse ${step.button}`;
    } else {
      const row = intIn(`${what} row`, step?.row, 1, 5);
      const col = intIn(`${what} column`, step?.col, 0, 14);
      if (!isJ2w68MacroOrComboKey(row - 1, col)) throw new RangeError(`${what} is not a stock-labelled key other than Fn`);
      key = `${row},${col}`;
    }
    if (typeof step.down !== 'boolean') throw new RangeError(`${what} must be a press or a release`);
    intIn(`${what} interval`, step.interval, 0, J2W68_MACRO_INTERVAL_MAX);
    if (step.down) {
      if (held.has(key)) throw new RangeError(`${what} presses a key that is already held`);
      held.add(key);
    } else {
      if (!held.has(key)) throw new RangeError(`${what} releases a key that is not held`);
      held.delete(key);
    }
  });
  if (held.size) throw new RangeError('Every pressed key or button must be released by a later step');
}

function macroPlan(request: Extract<J2w68WriteRequest, { kind: 'key-macro' }>): Plan {
  const { layer, row, col, steps } = request;
  intIn('Programming layer', layer, 0, 2);
  requireJ2w68KeyPosition(row, col);
  if (!isJ2w68MacroOrComboKey(row, col)) throw new RangeError('Macros are set only on stock-labelled keys other than Fn');
  const isRoll = flagIn('macro repeat flag (is_roll)', request.isRoll);
  // Both flags together are stored as sent (claude-x-big-20261123t150946z); the
  // stock exclusivity is a UI rule only. Their playback was not observed.
  const isCombo = flagIn('macro press-and-hold flag (is_combo)', request.isCombo);
  const rollDelay = intIn('macro repeat gap (roll_delay)', request.rollDelay, 1, J2W68_MACRO_INTERVAL_MAX);
  // Steps are matrix positions and emit that position's default keycode: a step
  // on the macro's own key typed it once, and a step on a remapped key typed its
  // default code (claude-phys3-20261123t071652z). Neither is refused.
  validateJ2w68MacroSteps(steps);
  const target = j2w68ProgrammingKey(layer);
  return {
    // All three Programming pages: the step total is bounded across the layers.
    family: 'key', target, reads: ['dev', 'p1', 'p2', 'p3'], receipt: 'key-receipt', receiptTimeoutMs: J2W68_KEY_RECEIPT_TIMEOUT_MS,
    receiptMode: 'final', persistence: 'ram', alwaysSend: true,
    build(scene) {
      requireActiveLayer(scene, layer);
      const page = image(scene, target);
      const allStep = requireConsistentMacroTotal(page);
      const isMacro = isJ2w68KeyRecordMacro(page, row, col);
      if (decodeJ2w68KeyRecord(page, row, col).locked !== 0) throw new RangeError('This key is locked: unlock it first (only the bare unlock frame was measured on a locked record)');
      // Another assignment returns to its defaults first (a macro over a remap: claude-x-keyover-20261123t144443z).
      if (!isMacro && !isJ2w68KeyRecordResettable(page, row, col)) {
        throw new RangeError('This key holds a record with fields no measured write sets: reset it first');
      }
      const old = isMacro ? decodeJ2w68KeyRecord(page, row, col).prog.step : 0;
      const total = intIn('macro total step count', allStep - old + steps.length, steps.length, 0xffff);
      if (total > J2W68_MACRO_MAX_LAYER_STEPS) {
        throw new RangeError(`This would make ${total} macro steps on the layer; at most ${J2W68_MACRO_MAX_LAYER_STEPS} were measured`);
      }
      const others = J2W68_PROGRAMMING_KEYS.filter(key => key !== target)
        .reduce((sum, key) => sum + requireConsistentMacroTotal(image(scene, key)), 0);
      if (total + others > J2W68_MACRO_MAX_TOTAL_STEPS) {
        throw new RangeError(`This would make ${total + others} macro steps across the three layers; at most ${J2W68_MACRO_MAX_TOTAL_STEPS} in total were measured (the firmware heap is shared)`);
      }
      const frames = encodeJ2w68Macro({ row, col, keyMem: 0, allStep: total, isRoll, isCombo, rollDelay, steps });
      const expectation = expectJ2w68ProgrammingAfter(page, frames);
      return { frames, expected: expectation.expected, matches: expectation.matches, stepsUnverified: true };
    },
  };
}

function comboKeys(keys: readonly J2w68ComboKey[], min: number, what: string) {
  if (!Array.isArray(keys) || keys.length < min || keys.length > J2W68_COMBO_PAIRS) {
    throw new RangeError(`A Combo ${what} has ${min} to ${J2W68_COMBO_PAIRS} keys`);
  }
  const seen = new Set<string>();
  keys.forEach(({ row, col }, i) => {
    intIn(`Combo ${what} key ${i + 1} row`, row, 1, 5);
    intIn(`Combo ${what} key ${i + 1} column`, col, 0, 14);
    if (!isJ2w68MacroOrComboKey(row - 1, col)) throw new RangeError(`Combo ${what} key ${i + 1} is not a stock-labelled key other than Fn`);
    if (seen.has(`${row},${col}`)) throw new RangeError(`Combo ${what} key ${i + 1} repeats a key`);
    seen.add(`${row},${col}`);
  });
}

function comboPlan(request: Extract<J2w68WriteRequest, { kind: `combo-${string}` }>): Plan {
  const slot = request.kind === 'combo-clear' ? 0 : intIn('Combo slot', request.slot, 0, J2W68_COMBO_SLOTS - 1);
  if (request.kind === 'combo-trigger') comboKeys(request.keys, 2, 'trigger');
  if (request.kind === 'combo-command') comboKeys(request.keys, 1, 'command');
  if (request.kind === 'combo-active') flagIn('Combo is_actived', request.actived);
  return {
    // Hardware: every CBK frame was answered by SAVE_END after 168–181 ms and saved the page itself.
    family: 'combo', target: 'combo', reads: ['combo', 'dev'], receipt: 'save-end', receiptTimeoutMs: J2W68_LATE_STATUS_TIMEOUT_MS,
    persistence: 'self-saved', alwaysSend: false,
    build(scene) {
      const page = image(scene, 'combo');
      let frame: J2w68Frame;
      if (request.kind === 'combo-reset') {
        frame = encodeJ2w68ComboReset(slot);
      } else if (request.kind === 'combo-clear') {
        frame = encodeJ2w68ComboClear();
      } else if (request.kind === 'combo-active') {
        const stored = decodeJ2w68ComboPage(page)[slot];
        const pairs = request.actived ? stored.commands : stored.triggers;
        const unused = ({ row, col }: { row: number; col: number }) => row === 0xff && col === 0xff;
        // Already in that state: nothing to send, and no frame is planned.
        if (stored.isActived === request.actived) return { frames: [], ...exact(Uint8Array.from(page)) };
        if (pairs.every(unused)) {
          throw new RangeError(request.actived
            ? 'This slot has no command keys: set its command keys to enable it (a command write carries is_actived 1)'
            : 'This slot has no trigger keys to carry is_actived 0 (only a trigger frame with is_actived 0 was measured)');
        }
        frame = encodeJ2w68ComboActive({ slot, actived: request.actived, pairs });
      } else {
        const stored = decodeJ2w68ComboPage(page)[slot];
        const unused = ({ row, col }: { row: number; col: number }) => row === 0xff && col === 0xff;
        // Every measured slot got its trigger keys first; a command-only slot was never measured.
        if (request.kind === 'combo-command' && stored.triggers.every(unused)) {
          throw new RangeError('This slot has no trigger keys: set the trigger keys first (a command-only slot was not measured)');
        }
        const other = (request.kind === 'combo-trigger' ? stored.commands : stored.triggers)
          .filter(({ row, col }) => !(row === 0xff && col === 0xff)).map(({ row, col }) => `${row},${col}`);
        if (request.keys.some(({ row, col }) => other.includes(`${row},${col}`))) {
          throw new RangeError('A key cannot be both a trigger and a command of the same slot (not measured)');
        }
        if (stored.isActived > 1) throw new RangeError('This slot holds an unmeasured is_actived value');
        // A trigger write keeps the slot's is_actived (0 is stored as sent); a
        // command write carries 1, which enables a disabled slot (measured).
        frame = request.kind === 'combo-trigger'
          ? encodeJ2w68ComboTrigger({ slot, keys: request.keys, actived: stored.isActived as 0 | 1 })
          : encodeJ2w68ComboCommand({ slot, keys: request.keys, actived: 1 });
      }
      try {
        return { frame, ...exact(expectJ2w68ComboAfter(page, frame)) };
      } catch (failure) {
        if (failure instanceof RangeError && /omission/.test(failure.message)) {
          throw new RangeError('Setting fewer keys than the slot already holds was not measured; reset the slot first');
        }
        throw failure;
      }
    },
  };
}

function auxKey(row: number, col: number) {
  requireJ2w68KeyPosition(row, col);
  if (!isJ2w68StockKey(row, col)) throw new RangeError('Per-key lighting is written only on stock-labelled keys');
}

function mixTopPlan(request: Extract<J2w68WriteRequest, { kind: `mt-${string}` }>): Plan {
  const { row, col } = request;
  auxKey(row, col);
  if (request.kind === 'mt-mode' && ![0, 3, 4].includes(request.mode)) throw new RangeError('Only MixTop modes 0, 3 and 4 have a measured mode-only frame');
  if (request.kind === 'mt-static') for (const name of ['a', 'r', 'g', 'b'] as const) intIn(`MixTop ${name}`, request[name], 0, 0xff);
  if (request.kind === 'mt-breath') for (const name of ['r', 'g', 'b'] as const) intIn(`MixTop ${name}`, request[name], 0, 0xff);
  return {
    // Hardware: no reply frame to any `08 08 01` frame (claude-x-auxmap, claude-phys4).
    family: 'mt', target: 'mt', reads: ['mt', 'light'], receipt: null, persistence: 'ram', alwaysSend: false,
    build(scene) {
      const page = image(scene, 'mt');
      const record = decodeJ2w68MixTopRecord(page, row, col);
      const normally = record.normally;
      const address = { row, col };
      let frame: J2w68Frame;
      switch (request.kind) {
        case 'mt-static':
          frame = encodeJ2w68MixTop({ ...address, actived: 1, mode: J2W68_MT_MODE.NORMALLY, a: request.a, r: request.r, g: request.g, b: request.b });
          break;
        case 'mt-breath':
          // The breath A byte is not written; send the stored one. An off record
          // stays off (actived 0 stored mode 2 and the colour: claude-x-gaps2).
          frame = encodeJ2w68MixTop({ ...address, actived: record.active, mode: J2W68_MT_MODE.BREATH, a: record.breath.a, r: request.r, g: request.g, b: request.b });
          break;
        case 'mt-mode':
          // Modes 0 and 3 were measured with actived 1, mode 4 with the record's own state.
          frame = encodeJ2w68MixTop({ ...address, actived: request.mode === 4 ? record.active : 1, mode: request.mode, ...normally });
          break;
        case 'mt-off':
          frame = encodeJ2w68MixTop({ ...address, actived: 0, mode: J2W68_MT_MODE.NORMALLY, ...normally });
          break;
        case 'mt-reset':
          frame = encodeJ2w68MixTop({ ...address, actived: 0xff, mode: J2W68_MT_MODE.NORMALLY, ...normally });
          break;
      }
      return { frame, ...exact(expectJ2w68MixTopAfter(page, frame)) };
    },
  };
}

function mixEnterPlan(request: Extract<J2w68WriteRequest, { kind: 'me' | 'me-reset' | 'me-unify' | 'me-unify-reset' }>): Plan {
  // Hardware: `00 c5 …` about 1 ms after the frame, none after mode-5 frames
  // (claude-x-auxmap, claude-x-memap; the header and reset frames of claude-x-me2
  // too): optional, at most one.
  const shape = { family: 'me', target: 'me', reads: ['me', 'light'], receipt: 'me-receipt', persistence: 'ram', alwaysSend: false } as const;
  if (request.kind === 'me-reset') {
    auxKey(request.row, request.col);
    const { row, col } = request;
    return { ...shape, build(scene) {
      const page = image(scene, 'me');
      const frame = encodeJ2w68MixEnterReset({ row, col });
      return { frame, ...exact(expectJ2w68MixEnterAfter(page, frame)) };
    } };
  }
  if (request.kind === 'me-unify' || request.kind === 'me-unify-reset') {
    const unify = request.kind === 'me-unify' ? request : null;
    if (unify) {
      intIn('MixEnter unify mode', unify.mode, J2W68_ME_MODE.SINGLE, J2W68_ME_MODE.RIPPLE);
      intIn('MixEnter unify custom', unify.custom, 0, 1);
      for (const name of ['r', 'g', 'b'] as const) intIn(`MixEnter unify ${name}`, unify[name], 0, 0xff);
    }
    return { ...shape, build(scene) {
      const page = image(scene, 'me');
      const frame = unify ? encodeJ2w68MixEnterUnify(unify) : encodeJ2w68MixEnterReset('header');
      return { frame, ...exact(expectJ2w68MixEnterAfter(page, frame)) };
    } };
  }
  const { row, col, patch } = request;
  auxKey(row, col);
  for (const [field, value] of Object.entries(patch ?? {})) {
    if (!(J2W68_MIX_ENTER_FIELDS as readonly string[]).includes(field)) throw new RangeError(`Unknown MixEnter field ${field}`);
    if (field === 'mode') intIn('MixEnter mode', value, J2W68_ME_MODE.SINGLE, J2W68_ME_MODE.CUSTOM);
    else intIn(`MixEnter ${field}`, value, 0, field === 'locked' || field === 'custom' ? 1 : 0xff);
  }
  return {
    ...shape,
    build(scene) {
      const page = image(scene, 'me');
      const { locked, mode, custom, r, g, b } = decodeJ2w68MixEnterRecord(page, row, col);
      const fresh: J2w68MixEnterFields = { locked, mode, custom, r, g, b };
      const next = { ...fresh, ...patch };
      const effectChanged = (['mode', 'custom', 'r', 'g', 'b'] as const).some(name => next[name] !== fresh[name]);
      if (next.locked !== fresh.locked && effectChanged) {
        throw new RangeError('A MixEnter frame with a different locked flag stores only that flag: change the lock and the effect separately');
      }
      // A lock change carries the fresh effect fields; follow is never stored and is sent as 0.
      const fields = next.locked !== fresh.locked ? { ...fresh, locked: next.locked } : next;
      const frame = encodeJ2w68MixEnter({ row, col, follow: 0, ...fields });
      return { frame, ...exact(expectJ2w68MixEnterAfter(page, frame)) };
    },
  };
}

function planJ2w68Write(request: J2w68WriteRequest): Plan {
  switch (request.kind) {
    case 'mt-static': case 'mt-breath': case 'mt-off': case 'mt-reset': case 'mt-mode':
      return mixTopPlan(request);
    case 'me': case 'me-reset': case 'me-unify': case 'me-unify-reset':
      return mixEnterPlan(request);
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
    case 'mag-reset': {
      const { bank, row, col } = request;
      intIn('magnetic bank', bank, 0, 2);
      requireJ2w68KeyPosition(row, col);
      if (!isJ2w68StockKey(row, col)) throw new RangeError('A magnetic reset is sent only to a stock-labelled key');
      const target = j2w68BankKey(bank);
      return {
        // Hardware: `00 c9` about 1 ms after the frame (M1 active), the class of the type-1 receipt.
        family: 'mag', target, reads: ['dev', 'm1', 'm2', 'm3'], receipt: 'mag-receipt', persistence: 'ram', alwaysSend: false,
        build(scene) {
          const frame = encodeJ2w68MagSingleReset(bank, row, col);
          return { frame, ...exact(expectJ2w68MagBankAfter(image(scene, target), bank, frame)) };
        },
      };
    }
    case 'key-remap': case 'key-mouse': case 'key-reset': case 'key-dks': case 'key-dks-mouse': case 'key-fn': case 'key-media':
    case 'key-lock':
      return keyPlan(request);
    case 'key-macro':
      return macroPlan(request);
    case 'combo-trigger': case 'combo-command': case 'combo-reset': case 'combo-active': case 'combo-clear':
      return comboPlan(request);
    case 'counter-strafe': {
      encodeJ2w68CounterStrafe(request.mode, 0); // validates the mode before any I/O
      return {
        // Hardware: the `00 c8` receipt came 1–2 ms after the frame in the later native and
        // Studio runs, but about 2.01 s after it in all three frames of the earlier
        // su68-wasd-ws-20261122T1806…/1807…/1808… captures. Wait up to 6.5 s, returning as
        // soon as it arrives, so a late receipt cannot land in the readback.
        family: 'key', target: 'p3', reads: ['dev', 'p3'], receipt: 'key-receipt', receiptTimeoutMs: 6500,
        persistence: 'ram', alwaysSend: false,
        build(scene) {
          requireActiveLayer(scene, 2);
          // The selector stores bytes 4–5 into all_step: carry the fresh page's total
          // so a layer-3 page holding macros keeps it (claude-x-cs-allstep-20261123t181817z).
          const allStep = requireConsistentMacroTotal(image(scene, 'p3'));
          const frame = encodeJ2w68CounterStrafe(request.mode, allStep);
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
        // keyLayer 3 is the firmware's Mac layer (Fn + RAlt + M): LWin and LAlt swapped.
        : field === 'keyLayer' ? 3 : field === 'magCfgLayer' ? 2 : 1;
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
      const value = intIn(request.field, request.value, 0, 0xff);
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
      // NONE, ASSOCIATE and DARK have no record: only the active preset byte changes.
      const modeOnly = J2W68_MB_MODE_ONLY.includes(request.mode);
      if (!modeOnly) j2w68MbLightOffset(request.mode);
      return {
        family: 'mb', target: 'mb', reads: ['mb', 'light'], receipt: null, persistence: 'ram', alwaysSend: false,
        build(scene) {
          const page = image(scene, 'mb');
          if (modeOnly) {
            const frame = encodeJ2w68MbPreset({ dir: 0, isCustomRgb: 0, r: 0, g: 0, b: 0, speed1: 0, speed2: 0, mode: request.mode });
            return { frame, ...exact(expectJ2w68MixButtomAfter(page, frame)) };
          }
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
      // Modes 0, 14 and 15 have no record: only the mode byte changes.
      const modeOnly = J2W68_MC_MODE_ONLY.includes(request.mode);
      if (!modeOnly) j2w68McLightOffset(request.mode);
      return {
        family: 'mc', target: 'mc', reads: ['mc', 'light'], receipt: null, persistence: 'ram', alwaysSend: false,
        build(scene) {
          const page = image(scene, 'mc');
          if (modeOnly) {
            const frame = encodeJ2w68McMode({ isCustomRgb: 0, r: 0, g: 0, b: 0, speed1: 0, speed2: 0, mode: request.mode });
            return { frame, ...exact(expectJ2w68MixCircleAfter(page, frame)) };
          }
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
      // 1 and 4 through Studio on hardware, 2 and 3 natively (claude-airrate-02/03-…).
      if (![1, 2, 3, 4].includes(request.speed)) throw new RangeError('AirRate is 1 to 4');
      return {
        family: 'g24', target: 'g24', reads: ['g24', 'dev'], receipt: 'save-end', receiptTimeoutMs: J2W68_LATE_STATUS_TIMEOUT_MS,
        persistence: 'self-saved', alwaysSend: false,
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

// What the transaction would build from `scene` as its preimage, without any
// device access: the frames, the exact expected target image and whether a frame
// would be sent at all. It runs the same planning code as runJ2w68Write, so a
// request the transaction refuses on that preimage throws the same error here.
// Used to plan a sequence of writes (profile apply, restore) on predicted images;
// each write of the sequence is still verified against a fresh read when it runs.
export function predictJ2w68Write(request: J2w68WriteRequest, scene: J2w68Scene) {
  const plan = planJ2w68Write(request);
  const built = plan.build(scene);
  const frames = 'frames' in built ? built.frames : [built.frame];
  const before = image(scene, plan.target);
  return {
    target: plan.target, reads: plan.reads, expected: built.expected, frames: frames.map(frame => j2w68FrameLogical(frame)),
    // The transaction sends when the expected image differs or the family always sends (macros, EQ).
    sends: plan.alwaysSend || !sameBytes(built.expected, before), changes: !sameBytes(built.expected, before),
  };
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
  // The gap after each frame but the last of a multi-frame write (macro packs
  // went ~60 ms apart on hardware); any input in it stops the sequence.
  interFrameMs?: number;
  // A scene read on this channel (with firmware) and nothing sent since; replaces the pre-read.
  fresh?: J2w68Scene;
};

export type J2w68WriteResult = {
  // applied: the readback equals the exact expected images (RAM only unless
  //   persistence is 'self-saved'); unchanged: nothing needed to be sent;
  // sent-unverifiable: the frame was sent once and the readback is unchanged, as
  //   expected, but no readable field reflects what it carried (EQ gains), so
  //   nothing confirms it; applied-steps-unverified: a macro whose page image
  //   (mode, counts, toggles, delay, page total, RAM-range words) equals the
  //   prediction, while its steps cannot be read back before a save;
  //   unconfirmed: something differed after the send. Re-read before anything else.
  outcome: 'applied' | 'unchanged' | 'sent-unverifiable' | 'applied-steps-unverified' | 'unconfirmed';
  persistence: 'ram' | 'self-saved' | 'unknown' | null;
  framesSent: number;
  frame: Uint8Array | null; // the (first) logical frame that was (or would have been) sent
  frames: Uint8Array[]; // every planned logical frame, in order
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
  const { signal, trace, settleMs = 150, interFrameMs = 60 } = options;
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
  // Everything is planned from the fresh preimage before the first frame.
  const built = plan.build(before);
  const frames = 'frames' in built ? built.frames : [built.frame];
  const { expected, matches } = built;
  const stepsUnverified = 'stepsUnverified' in built && built.stepsUnverified === true;
  const logicalFrames = frames.map(frame => j2w68FrameLogical(frame));
  const expectsChange = !sameBytes(expected, before.images[plan.target]);
  const result: J2w68WriteResult = {
    outcome: 'unchanged', persistence: null, framesSent: 0, frame: logicalFrames[0] ?? null, frames: logicalFrames, target: plan.target,
    before, after: null, expected, statuses: [], receipt: plan.receipt ? 'missing' : 'not-expected', problems: [],
  };
  if (!plan.alwaysSend && !expectsChange) return result;
  await flushPending(channel, signal, trace);

  // From here on a frame may have landed: never throw, never retry.
  result.outcome = 'unconfirmed';
  const late: StatusRecord[] = [];
  let stopped = false;
  try {
    for (let index = 0; index < frames.length; index++) {
      const frame = frames[index];
      signal.throwIfAborted();
      trace?.('tx', frame.data);
      result.framesSent = index + 1;
      await channel.send(frame.reportId, frame.data, signal);
      if (index < frames.length - 1) {
        // Only the final frame of a sequence is answered: any input now stops it.
        const gap = await collectStatuses(channel, { signal, trace }, interFrameMs, interFrameMs);
        late.push(...gap.statuses);
        if (gap.statuses.length || gap.unknown.length) {
          result.problems.push(`Frame ${index + 1} of ${frames.length} was followed by ${gap.statuses.length + gap.unknown.length} input report(s) although only the final frame is answered; the remaining ${frames.length - index - 1} frame(s) were not sent.`);
          stopped = true;
          break;
        }
        continue;
      }
      const drained = await collectStatuses(channel, { signal, trace },
        plan.receipt ? receiptTimeoutMs : settleMs, settleMs, plan.receipt ?? undefined);
      late.push(...drained.statuses);
      if (drained.unknown.length) result.problems.push(`${drained.unknown.length} unrecognized input report(s) followed the write.`);
    }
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
  const receipts = result.statuses.filter(status => status.kind === plan.receipt).length;
  if (plan.receiptMode === 'final' && !stopped && result.framesSent === frames.length && receipts === 0) {
    result.problems.push('The final step pack was not answered by a KEY receipt.');
  }
  // Every family answers a write with at most one status. A second one up to the
  // end of the readback is foreign (a Fn release's SAVE_END is byte-identical
  // to a real one), so the result cannot rest on either.
  if (plan.receipt && receipts > 1) {
    result.problems.push(`${receipts} ${plan.receipt} status frames arrived where one answers this write; a foreign one (for example from a Fn release) cannot be told apart.`);
  }
  if (result.after) result.problems.push(...compareScene(before, result.after, plan.target, matches));
  if (result.problems.length === 0) {
    result.outcome = stepsUnverified ? 'applied-steps-unverified' : expectsChange ? 'applied' : 'sent-unverifiable';
    result.persistence = plan.persistence === 'self-saved' && result.receipt !== 'present' ? 'unknown' : plan.persistence;
  }
  return result;
}

// ---------------------------------------------------------------------------
// Saving

// The steps the caller wrote, by record index (row × 15 + column), for the
// macro records of the layer being saved; records not listed are not compared.
export type J2w68KnownMacroSteps = Readonly<Record<number, readonly J2w68MacroStepValue[]>>;

// A restore may save a table with the token a backup recorded instead of a new
// CRC-32. The firmware stores any token (the original tokens were saved back in
// claude-x-clean-20261123t144651z), but a token is reused only when the fresh
// image already equals the backup's image (apart from the token bytes 0–3 of a
// page), so a host cache keyed by that token is never matched to other content.
export type J2w68RestoreToken = { token: number; image: Uint8Array };

export type J2w68SaveRequest =
  // After a confirmed save of a layer holding macros, the sequence page is
  // read (at most three times) and every known record's steps must be found in
  // two consecutive identical reads; otherwise the save is unconfirmed.
  | { kind: 'key'; layer: 0 | 1 | 2; macroSteps?: J2w68KnownMacroSteps; restoreToken?: J2w68RestoreToken }
  | { kind: 'mag'; bank: 0 | 1 | 2; restoreToken?: J2w68RestoreToken }
  | { kind: 'mix-enter'; restoreToken?: J2w68RestoreToken }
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
  // 'restored': the backup's token (its image was already identical); otherwise a new CRC-32.
  tokenSource: 'content-crc' | 'restored' | null;
  // The readback cannot tell the save from no save (DRIVER_ED carries no token,
  // or the new token equals the old one): the result rests on SAVE_END alone.
  restsOnSaveEnd: boolean;
  saveEnd: boolean;
  before: J2w68Scene;
  after: J2w68Scene | null;
  statuses: J2w68Status[];
  // KEY saves only (otherwise 'none'): the step check on the sequence page.
  steps: J2w68StepCheck;
  problems: string[];
};

// none: no macro on the saved layer (or not a KEY save); verified: every macro
// record's steps were known and found; partly-verified: the known ones were
// found, others are unknown; not-verified: nothing known, or the save itself was
// not confirmed, so no sequence was compared; failed: a known record's steps
// were not found in two consecutive identical reads (the save is unconfirmed).
export type J2w68StepCheck = {
  check: 'none' | 'verified' | 'partly-verified' | 'not-verified' | 'failed';
  // Why a check is not-verified or failed: no known steps, the save itself not
  // confirmed, a page total that disagrees with its records, a known record whose
  // step count on the page differs, or the sequence reads.
  reason?: 'unknown-steps' | 'save-unconfirmed' | 'layout' | 'count-mismatch' | 'sequence';
  records: number; known: number; reads: number;
  // Unsolicited SAVE_END-class frames dropped around and inside the sequence replies.
  interleaves: number;
};

// Sequence replies are preceded and even interrupted by unsolicited SAVE_END-class
// frames (claude-f-macro, claude-w-limits-save-*): drop and count them there only.
// A Fn release's SAVE_END in that window is indistinguishable and dropped too;
// it saves DEV and lighting only, and the content comparison still decides.
function sequenceTransport(channel: J2w68Channel, late: StatusRecord[], interleaves: StatusRecord[], trace?: J2w68Trace): J2w68Transport {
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
          (status.kind === 'save-end' ? interleaves : late).push({ status, logical });
          continue;
        }
        return frame;
      }
    },
  };
}

// Read the sequence page until two consecutive identical reads both carry every
// known block (at most three reads). Before a save even identical reads were
// wrong, so this is used only after a confirmed save.
async function verifyJ2w68Sequence(
  channel: J2w68Channel, layer: number, matches: (bytes: Uint8Array) => boolean, { signal, trace }: ReadOptions,
  late: StatusRecord[], interleaves: StatusRecord[],
) {
  const transport = sequenceTransport(channel, late, interleaves, trace);
  const reads: Uint8Array[] = [];
  for (let attempt = 0; attempt < 3; attempt++) {
    const { bytes } = await readJ2w68SequencePage(transport, J2W68_SEQUENCE_SELECTORS[layer], { signal, trace, randomTail });
    reads.push(bytes);
    const n = reads.length;
    if (n >= 2 && matches(bytes) && sameBytes(bytes, reads[n - 2])) return { ok: true, reads: n };
    // A pair can still form only if this read carries the steps.
    if (n >= 2 && !matches(bytes)) return { ok: false, reads: n };
  }
  return { ok: false, reads: reads.length };
}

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
  let tokenSource: J2w68SaveResult['tokenSource'] = null;
  // The backup's token when the fresh image already equals the backup's image.
  const chooseToken = (current: Uint8Array, from: number, crc: number) => {
    const wanted = request.kind === 'driver' ? undefined : request.restoreToken;
    const reuse = wanted !== undefined && wanted.image instanceof Uint8Array && wanted.image.length === current.length &&
      sameBytes(wanted.image.subarray(from), current.subarray(from));
    if (wanted !== undefined) intIn('restore token', wanted.token, 0, 0xffffffff);
    tokenSource = reuse ? 'restored' : 'content-crc';
    return reuse ? wanted!.token >>> 0 : crc;
  };
  if (request.kind === 'key') {
    requireActiveLayer(before, request.layer);
    const page = image(before, target!);
    previousToken = tokenOf(page);
    token = chooseToken(page, 4, j2w68Crc32(page.subarray(4)));
    expectedTarget = expectJ2w68TokenAfter(page, token);
    frame = encodeJ2w68KeySave(request.layer, token);
  } else if (request.kind === 'mag') {
    const bank = image(before, target!);
    previousToken = before.bankTokens[target as J2w68BankKey] ?? null;
    token = chooseToken(bank, 0, j2w68Crc32(bank));
    expectedTarget = bank;
    frame = encodeJ2w68MagSave(request.bank, token);
  } else if (request.kind === 'mix-enter') {
    const page = image(before, 'me');
    previousToken = tokenOf(page);
    token = chooseToken(page, 4, j2w68Crc32(page.subarray(4)));
    expectedTarget = expectJ2w68TokenAfter(page, token);
    frame = encodeJ2w68MixEnterSave(token);
  } else {
    frame = encodeJ2w68DriverEnd();
  }
  await flushPending(channel, signal, trace);

  const result: J2w68SaveResult = {
    outcome: 'unconfirmed', framesSent: 0, frame: j2w68FrameLogical(frame), token, previousToken, tokenSource,
    restsOnSaveEnd: token === null || token === previousToken, saveEnd: false,
    before, after: null, statuses: [], steps: { check: 'none', records: 0, known: 0, reads: 0, interleaves: 0 }, problems: [],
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
  const classify = () => {
    result.statuses = late.map(record => record.status);
    // A SAVE_END that arrives during the readback still counts.
    result.saveEnd = result.statuses.some(status => status.kind === 'save-end');
    return result.statuses.filter(status => status.kind !== 'save-end');
  };
  let implausible = classify();
  if (implausible.length) result.problems.push(`Unexpected status frame class: ${implausible.map(status => status.kind).join(', ')}.`);
  // A save is answered by one SAVE_END. A second one up to the end of the readback
  // is foreign (a Fn release's is byte-identical), so neither can confirm the save.
  const saveEnds = result.statuses.length - implausible.length;
  if (saveEnds > 1) {
    result.problems.push(`${saveEnds} SAVE_END frames arrived where one answers this save; a foreign one (for example from a Fn release) cannot be told apart.`);
  }
  if (result.after) {
    const matches = (actual: Uint8Array) => sameBytes(actual, expectedTarget!);
    const tokenCheck = request.kind === 'mag' ? { key: target as J2w68BankKey, token: token! } : undefined;
    result.problems.push(...compareScene(before, result.after, target, matches, tokenCheck));
  }
  if (request.kind === 'key') await checkSavedSteps(channel, request, result, late, { signal, trace });
  const earlier = implausible.length;
  implausible = classify();
  if (implausible.length > earlier) {
    result.problems.push(`Unexpected status frame class during the step check: ${implausible.slice(earlier).map(status => status.kind).join(', ')}.`);
  }
  if (result.problems.length === 0) result.outcome = result.saveEnd ? 'saved' : 'persistence-unknown';
  return result;
}

// The sequence page reflects saved steps only (claude-w-limits-save-*), so the
// steps are checked once the save itself is confirmed by SAVE_END and readback.
async function checkSavedSteps(
  channel: J2w68Channel, request: Extract<J2w68SaveRequest, { kind: 'key' }>, result: J2w68SaveResult,
  late: StatusRecord[], options: ReadOptions,
) {
  const page = result.after?.images[j2w68ProgrammingKey(request.layer)] ?? result.before.images[j2w68ProgrammingKey(request.layer)];
  if (!page) return;
  const layout = expectJ2w68LayerSequence(page, request.macroSteps ?? {});
  const steps = result.steps;
  if (layout) {
    steps.records = layout.records.length;
    steps.known = layout.records.filter(record => record.block).length;
  }
  if (layout && layout.records.length === 0) return;
  if (!layout) {
    steps.check = 'not-verified';
    steps.reason = 'layout';
    return;
  }
  if (!result.after || result.problems.length || !result.saveEnd) {
    steps.check = 'not-verified';
    steps.reason = 'save-unconfirmed';
    return;
  }
  if (layout.conflicts.length) {
    steps.check = 'failed';
    steps.reason = 'count-mismatch';
    result.problems.push(`The saved page reports ${layout.conflicts.map(c => `${c.count} step(s) for record ${c.recordIndex}, where this session wrote ${c.known}`).join('; ')}.`);
    return;
  }
  if (steps.known === 0) {
    steps.check = 'not-verified';
    steps.reason = 'unknown-steps';
    return;
  }
  const interleaves: StatusRecord[] = [];
  try {
    const verdict = await verifyJ2w68Sequence(channel, request.layer, layout.matches, options, late, interleaves);
    steps.reads = verdict.reads;
    steps.check = verdict.ok ? (steps.known === steps.records ? 'verified' : 'partly-verified') : 'failed';
    if (!verdict.ok) {
      steps.reason = 'sequence';
      result.problems.push(`The saved macro steps were not found in two consecutive identical reads of the sequence page (${verdict.reads} read(s)).`);
    }
  } catch (failure) {
    steps.check = 'failed';
    steps.reason = 'sequence';
    result.problems.push(`The step check after the save did not complete: ${failure instanceof Error ? failure.message : String(failure)}`);
  }
  steps.interleaves = interleaves.length;
}

// ---------------------------------------------------------------------------
// FPS Enhance (DEV_INIT[12], frame byte 14) and the performance mode
// (pfm_mode, DEV_INIT[3], frame byte 5): the self-saving reboot.
//
// Measured (claude-c-settings, claude-d-persist*, claude-y-fps-20261123t074257z,
// claude-y-pfm-20261123t171153z): a plain `08 02` frame whose fps_enhance or
// pfm_mode differs from the current value gets no reply; the HID stream ends
// 178–192 ms later, the keyboard re-enumerates and can be opened again after
// ~1.7 s. The frame's complete DEV image is saved (other DEV fields in it too),
// and every other unsaved RAM edit is discarded as by a restart. Only pfm_mode
// 0 (Beast) and 1 (Eye) are sent: 2 (Balance) made the wired SU68 drop off USB
// again after every boot, and 3 (Energy) was not tried. The physical effects
// of FPS Enhance and of the performance modes are not measured.
//
// The frame is the fresh DEV_INIT (which must equal the shown image) with only
// the one field changed. It is sent once; the outcome is applied only when the
// keyboard leaves the bus, the same keyboard returns, passes the firmware gate,
// and its DEV_INIT equals the sent image. Anything else is unconfirmed; nothing
// is retried.

export const J2W68_REBOOT_DISCONNECT_TIMEOUT_MS = 3000;
export const J2W68_REBOOT_RECONNECT_TIMEOUT_MS = 10_000;

const rebootFieldNames: Record<J2w68RebootDevField, string> = { fpsEnhance: 'fps_enhance', pfmMode: 'pfm_mode' };

export type J2w68RebootHooks = {
  // Called right before the frame is sent (from then on a disconnect is expected).
  sent?(): void;
  // True once the device has left the bus (tracking starts before the call), false after timeoutMs.
  waitForDisconnect(signal: AbortSignal, timeoutMs: number): Promise<boolean>;
  // The same keyboard after re-enumeration, already opened, or null after timeoutMs.
  reconnect(signal: AbortSignal, timeoutMs: number): Promise<J2w68HidDevice | null>;
};

export type J2w68DevRebootResult = {
  field: J2w68RebootDevField;
  // applied: DEV saved and the keyboard rebooted, verified after the reconnect;
  // unchanged: the field already holds the value (no frame, no reboot);
  // unconfirmed: no disconnect, no reconnect, a failed gate or read, or a DEV_INIT
  //   that differs from the sent image. Never retried.
  outcome: 'applied' | 'unchanged' | 'unconfirmed';
  framesSent: number;
  frame: Uint8Array;
  expected: Uint8Array; // DEV_INIT expected after the reboot
  before: J2w68Scene;
  after: J2w68Scene | null; // DEV_INIT (and firmware) of the reconnected keyboard
  disconnected: boolean;
  reconnected: J2w68HidDevice | null;
  statuses: J2w68Status[];
  problems: string[];
};
export type J2w68FpsEnhanceResult = J2w68DevRebootResult;

// Refuses a value Studio never sends, before any I/O.
function checkRebootValue(field: J2w68RebootDevField, value: number) {
  if (field === 'pfmMode') {
    intIn('pfm_mode', value, 0, 255);
    const refusal = j2w68PfmModeRefusal(value);
    if (refusal) throw new RangeError(refusal);
  } else if (field === 'fpsEnhance') {
    intIn('fps_enhance', value, 0, 1);
  } else {
    throw new RangeError(`${String(field)} is not a reboot field`);
  }
}

// The frame and the expected DEV_INIT: the preimage with only that field changed.
export function planJ2w68DevReboot(dev: Uint8Array, field: J2w68RebootDevField, value: number) {
  if (!(dev instanceof Uint8Array) || dev.length !== J2W68_IMAGE_BYTES.DEV_INIT) throw new RangeError('A complete DEV_INIT is required');
  checkRebootValue(field, value);
  const name = rebootFieldNames[field];
  const index = J2W68_DEV_CFG_FIELDS.indexOf(field);
  if (dev[index] !== 0 && dev[index] !== 1) throw new RangeError(`The keyboard reports an unmeasured ${name} value (${dev[index]})`);
  const expected = Uint8Array.from(dev);
  expected[index] = value;
  const frame = encodeJ2w68DevConfig(expected, dev, { acknowledgeReboot: true });
  if (frame.changed.some(changed => changed !== field)) throw new RangeError(`Only ${name} may differ in the reboot frame`);
  return { frame, expected, changes: frame.changed.length > 0 };
}

export const planJ2w68FpsEnhance = (dev: Uint8Array, value: number) => planJ2w68DevReboot(dev, 'fpsEnhance', value);

const reason = (failure: unknown) => failure instanceof Error ? failure.message : String(failure);

export type J2w68RebootOptions = J2w68TransactionOptions & { disconnectTimeoutMs?: number; reconnectTimeoutMs?: number };

export async function runJ2w68DevRebootOnOpenHidDevice(
  device: J2w68HidDevice, field: J2w68RebootDevField, value: number, base: Uint8Array, hooks: J2w68RebootHooks,
  options: J2w68RebootOptions,
): Promise<J2w68DevRebootResult> {
  const {
    signal, trace, disconnectTimeoutMs = J2W68_REBOOT_DISCONNECT_TIMEOUT_MS, reconnectTimeoutMs = J2W68_REBOOT_RECONNECT_TIMEOUT_MS,
  } = options;
  checkRebootValue(field, value);
  const result = await withJ2w68HidChannel(device, signal, async channel => {
    const before = await preRead(channel, ['dev'], { signal, trace });
    assertBase(before, base, 'dev');
    const { frame, expected, changes } = planJ2w68DevReboot(image(before, 'dev'), field, value);
    const outcome: J2w68DevRebootResult = {
      field, outcome: 'unchanged', framesSent: 0, frame: j2w68FrameLogical(frame), expected, before, after: null,
      disconnected: false, reconnected: null, statuses: [], problems: [],
    };
    if (!changes) return outcome;
    await flushPending(channel, signal, trace);
    // From here on the frame may have landed: never throw, never retry.
    outcome.outcome = 'unconfirmed';
    try {
      signal.throwIfAborted();
      hooks.sent?.();
      trace?.('tx', frame.data);
      outcome.framesSent = 1;
      await channel.send(frame.reportId, frame.data, signal);
    } catch (failure) {
      outcome.problems.push(`The reboot frame may not have been sent completely: ${reason(failure)}`);
    }
    try {
      outcome.disconnected = await hooks.waitForDisconnect(signal, disconnectTimeoutMs);
    } catch (failure) {
      outcome.problems.push(`Waiting for the keyboard to leave the bus failed: ${reason(failure)}`);
    }
    // Anything the keyboard sent before it left: no reply is expected.
    for (;;) {
      let input: J2w68Input | null = null;
      try { input = await channel.next(signal, 0); } catch { break; }
      if (!input) break;
      trace?.('rx', wireOf(input));
      const status = classifyJ2w68Status(decodeJ2w68Input(input.reportId, input.data));
      if (status) outcome.statuses.push(status);
      outcome.problems.push(`The keyboard sent ${status ? `a ${status.kind} status frame` : 'an unrecognized report'} after the reboot frame, which is never answered.`);
    }
    if (!outcome.disconnected) {
      outcome.problems.push(`The keyboard did not leave the bus within ${disconnectTimeoutMs} ms, so it did not reboot as measured; its DEV_INIT may have changed in RAM.`);
    }
    return outcome;
  });
  if (result.outcome !== 'unconfirmed' || !result.disconnected) return result;
  let next: J2w68HidDevice | null = null;
  try {
    next = await hooks.reconnect(signal, reconnectTimeoutMs);
  } catch (failure) {
    result.problems.push(`Finding the keyboard again failed: ${reason(failure)}`);
  }
  if (!next) {
    if (!result.problems.some(text => text.startsWith('Finding'))) {
      result.problems.push(`The keyboard did not come back within ${reconnectTimeoutMs} ms.`);
    }
    return result;
  }
  result.reconnected = next;
  try {
    const after = await withJ2w68HidChannel(next, signal, async channel => {
      await flushPending(channel, signal, trace);
      return readJ2w68Scene(channel, ['dev'], { signal, trace }, null, { firmware: true });
    });
    result.after = after;
    if (after.firmware !== J2W68_VERIFIED_FIRMWARE) {
      result.problems.push(`After the reboot the keyboard reports firmware ${after.firmware ?? 'none'}, not ${J2W68_VERIFIED_FIRMWARE}.`);
    } else if (!sameBytes(after.images.dev, result.expected)) {
      result.problems.push('After the reboot DEV_INIT differs from the image that was sent.');
    }
  } catch (failure) {
    result.problems.push(`Reading DEV_INIT after the reboot failed: ${reason(failure)}`);
  }
  if (result.problems.length === 0) result.outcome = 'applied';
  return result;
}

export function runJ2w68FpsEnhanceOnOpenHidDevice(
  device: J2w68HidDevice, value: 0 | 1, base: Uint8Array, hooks: J2w68RebootHooks, options: J2w68RebootOptions,
) {
  return runJ2w68DevRebootOnOpenHidDevice(device, 'fpsEnhance', value, base, hooks, options);
}

// ---------------------------------------------------------------------------
// Manual calibration (j2w68_calibration.ts): `08 30 01`, the key stream while
// the operator presses every key, `08 30 02`, then the keyboard saves page 0x18
// and re-enumerates. Each frame is sent at most once; cancel and reset are never
// sent. There is no deadline between start and end: only `finish` (the user),
// an abort (UI Disconnect) or the caller's disconnect handling ends the press
// phase. The outcome is applied only when the keyboard left the bus, the same
// keyboard returned, passed the firmware gate, and its page 0x18 differs from
// the page read before the start and is a complete calibration.

export const J2W68_CAL_DISCONNECT_TIMEOUT_MS = 3000;
export const J2W68_CAL_RECONNECT_TIMEOUT_MS = 15_000;

export type J2w68CalibrationKey = NonNullable<ReturnType<typeof decodeJ2w68CalibrationInput>>;
export type J2w68CalibrationHooks = J2w68RebootHooks & {
  // Right before the start frame.
  started?(): void;
  // Every stream frame of a labelled key (the caller dedupes by index).
  key?(key: J2w68CalibrationKey): void;
  // Resolves when the user finishes; the end frame follows.
  finish: Promise<void>;
};
export type J2w68CalibrationResult = {
  // applied: see above; unconfirmed: anything else after the start frame. Never retried.
  outcome: 'applied' | 'unconfirmed';
  framesSent: number;
  frames: Uint8Array[];
  before: J2w68Scene; // DEV_INIT and page 0x18 before the start (with firmware)
  // DEV_INIT and page 0x18 of the returning keyboard, for diagnosis; the caller
  // binds and adopts it only when the outcome is applied.
  after: J2w68Scene | null;
  keys: number[]; // distinct key indices seen in the stream, in first-seen order (at most 68)
  // Per key index 0–67: the lowest stream reading (bytes 6–7), or null if the key was not seen.
  // The firmware stores exactly this as the record's min (claude-mmpanel-calcancel-…), so it
  // identifies the keyboard that returns: see `identity`.
  minima: (number | null)[];
  // matched: all 68 keys were pressed and every new min equals its streamed minimum;
  // mismatch: a pressed key's does not (it may be a different keyboard); partial: fewer than
  // 68 keys were pressed, so a match could be a coincidence and identity is not established;
  // unchecked: no new page 0x18 was read.
  identity: 'matched' | 'mismatch' | 'partial' | 'unchecked';
  streamFrames: number;
  ended: boolean; // the end frame was sent
  disconnected: boolean;
  reconnected: J2w68HidDevice | null;
  // Reports other than the stream: counts and at most J2W68_CAL_SAMPLES samples (hex).
  foreign: { statuses: number; unrecognized: number; dropped: number; samples: string[] };
  problems: string[];
};
export const J2W68_CAL_SAMPLES = 32;
export const J2W68_CAL_MAX_QUEUED = 1024;
export const j2w68CalibrationMismatchProblem = "The reconnected keyboard's calibration does not match this run; it may be a different keyboard.";
export const j2w68CalibrationPartialProblem = 'Fewer than 68 keys were pressed, so Studio cannot confirm the returning keyboard is this one. Read the keyboard to check.';
export type J2w68CalibrationOptions = Omit<J2w68TransactionOptions, 'signal'> & {
  signal: AbortSignal; disconnectTimeoutMs?: number; reconnectTimeoutMs?: number;
};

export async function runJ2w68CalibrationOnOpenHidDevice(
  device: J2w68HidDevice, base: J2w68Images, hooks: J2w68CalibrationHooks, options: J2w68CalibrationOptions,
): Promise<J2w68CalibrationResult> {
  const {
    signal, trace, disconnectTimeoutMs = J2W68_CAL_DISCONNECT_TIMEOUT_MS, reconnectTimeoutMs = J2W68_CAL_RECONNECT_TIMEOUT_MS,
  } = options;
  const start = encodeJ2w68CalibrationStart();
  const end = encodeJ2w68CalibrationEnd();
  const result = await withJ2w68HidChannel(device, signal, async channel => {
    const before = await preRead(channel, ['dev', 'cal'], { signal, trace });
    assertBase(before, base.dev!, 'dev');
    assertBase(before, base.cal!, 'cal');
    const outcome: J2w68CalibrationResult = {
      outcome: 'unconfirmed', framesSent: 0, frames: [j2w68FrameLogical(start), j2w68FrameLogical(end)], before, after: null,
      keys: [], minima: J2W68_CAL_KEYS.map(() => null), identity: 'unchecked', streamFrames: 0, ended: false, disconnected: false,
      reconnected: null, foreign: { statuses: 0, unrecognized: 0, dropped: 0, samples: [] }, problems: [],
    };
    await flushPending(channel, signal, trace);
    // From here on the keyboard may be calibrating: never throw past the end frame, never retry.
    hooks.started?.();
    trace?.('tx', start.data);
    outcome.framesSent = 1;
    await channel.send(start.reportId, start.data, signal);
    const finished = new AbortController();
    void hooks.finish.then(() => finished.abort(new DOMException('Calibration finished', 'AbortError')));
    const seen = new Set<number>();
    const take = (input: J2w68Input) => {
      const logical = decodeJ2w68Input(input.reportId, input.data);
      if (isJ2w68CalibrationStream(logical)) {
        outcome.streamFrames++;
        const key = decodeJ2w68CalibrationInput(logical);
        if (!key) return;
        if (!seen.has(key.index)) { seen.add(key.index); outcome.keys.push(key.index); }
        const low = outcome.minima[key.index];
        if (low === null || key.reading < low) outcome.minima[key.index] = key.reading;
        hooks.key?.(key);
        return;
      }
      trace?.('rx', wireOf(input));
      if (classifyJ2w68Status(logical)) outcome.foreign.statuses++;
      else outcome.foreign.unrecognized++;
      if (outcome.foreign.samples.length < J2W68_CAL_SAMPLES) outcome.foreign.samples.push(Array.from(logical, byte => byte.toString(16).padStart(2, '0')).join(''));
    };
    // The press phase: no deadline, no frame sent; an abort of `signal` throws out.
    for (;;) {
      let input: J2w68Input | null;
      try {
        input = await channel.next(AbortSignal.any([signal, finished.signal]));
      } catch (failure) {
        // Only Finish leads to the end frame; anything else (an abort, a channel failure) ends the run without it.
        if (signal.aborted || !finished.signal.aborted) throw failure;
        break;
      }
      if (input) take(input);
    }
    for (;;) { const input = await channel.next(signal, 0); if (!input) break; take(input); }
    try {
      signal.throwIfAborted();
      hooks.sent?.();
      trace?.('tx', end.data);
      outcome.framesSent = 2;
      outcome.ended = true;
      await channel.send(end.reportId, end.data, signal);
    } catch (failure) {
      outcome.problems.push(`The end frame may not have been sent completely: ${reason(failure)}`);
    }
    try {
      outcome.disconnected = await hooks.waitForDisconnect(signal, disconnectTimeoutMs);
    } catch (failure) {
      outcome.problems.push(`Waiting for the keyboard to leave the bus failed: ${reason(failure)}`);
    }
    for (;;) {
      let input: J2w68Input | null = null;
      try { input = await channel.next(signal, 0); } catch { break; }
      if (!input) break;
      take(input);
    }
    outcome.foreign.dropped = channel.dropped ?? 0;
    if (outcome.foreign.unrecognized) {
      outcome.problems.push(`The keyboard sent ${outcome.foreign.unrecognized} unrecognized report(s) during calibration.`);
    }
    if (outcome.foreign.dropped) {
      outcome.problems.push(`${outcome.foreign.dropped} input report(s) were dropped because Studio fell behind, so the key minima may be incomplete.`);
    }
    if (!outcome.disconnected) {
      outcome.problems.push(`The keyboard did not leave the bus within ${disconnectTimeoutMs} ms after the end frame, so it did not save and restart as measured.`);
    }
    return outcome;
  }, { maxQueued: J2W68_CAL_MAX_QUEUED });
  if (!result.disconnected) return result;
  let next: J2w68HidDevice | null = null;
  try {
    next = await hooks.reconnect(signal, reconnectTimeoutMs);
  } catch (failure) {
    result.problems.push(`Finding the keyboard again failed: ${reason(failure)}`);
  }
  if (!next) {
    if (!result.problems.some(text => text.startsWith('Finding'))) {
      result.problems.push(`The keyboard did not come back within ${reconnectTimeoutMs} ms.`);
    }
    return result;
  }
  result.reconnected = next;
  try {
    const after = await withJ2w68HidChannel(next, signal, async channel => {
      await flushPending(channel, signal, trace);
      return readJ2w68Scene(channel, ['dev', 'cal'], { signal, trace }, null, { firmware: true });
    });
    result.after = after;
    if (after.firmware !== J2W68_VERIFIED_FIRMWARE) {
      result.problems.push(`After the calibration the keyboard reports firmware ${after.firmware ?? 'none'}, not ${J2W68_VERIFIED_FIRMWARE}.`);
    } else {
      const cal = after.images.cal!;
      if (sameBytes(cal, result.before.images.cal)) result.problems.push('Page 0x18 is unchanged: the keyboard did not store a new calibration.');
      else {
        // The fingerprint: every pressed key's stored min is the lowest reading this run streamed for it.
        const records = decodeJ2w68CalibrationPage(cal);
        const mismatched = result.minima.flatMap((low, index) => {
          if (low === null) return [];
          const { row, col } = J2W68_CAL_KEYS[index];
          return records[row * 15 + col].min === low ? [] : [index];
        });
        // Identity needs all 68 keys: a few minima can match another keyboard by coincidence.
        result.identity = mismatched.length ? 'mismatch' : result.keys.length < J2W68_CAL_KEYS.length ? 'partial' : 'matched';
        if (mismatched.length) {
          result.problems.push(`${j2w68CalibrationMismatchProblem} ${mismatched.length} of ${result.keys.length} pressed key(s) differ, the first at index ${mismatched[0]}.`);
        } else if (result.identity === 'partial') {
          result.problems.push(j2w68CalibrationPartialProblem);
        }
        result.problems.push(...j2w68CalibrationProblems(cal));
      }
    }
  } catch (failure) {
    result.problems.push(`Reading DEV_INIT and page 0x18 after the calibration failed: ${reason(failure)}`);
  }
  if (result.problems.length === 0) result.outcome = 'applied';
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

// A planned sequence of writes and saves (profile apply, device restore) on one
// handle. Each step is its own verified transaction. Its base is the latest image
// known for its target: the shown image from `shown`, replaced by each step's
// readback (or its pre-read when nothing was sent) as the run goes on, so every
// step is still checked against a fresh read of the keyboard. The run stops at the
// first write that is not applied, unchanged or applied-steps-unverified, and at
// the first unconfirmed save; nothing is retried or rolled back. A refusal before
// a step's frame throws (results already pushed are kept by the caller).
export type J2w68RunStep = { kind: 'write'; request: J2w68WriteRequest } | { kind: 'save'; request: J2w68SaveRequest };
export type J2w68RunResult = { kind: 'write'; result: J2w68WriteResult } | { kind: 'save'; result: J2w68SaveResult };

const continuingWrites: readonly J2w68WriteResult['outcome'][] = ['applied', 'unchanged', 'applied-steps-unverified'];

export function isJ2w68RunStepConfirmed(entry: J2w68RunResult) {
  return entry.kind === 'write' ? continuingWrites.includes(entry.result.outcome) : entry.result.outcome !== 'unconfirmed';
}

export function runJ2w68StepsOnOpenHidDevice(
  device: J2w68HidDevice, steps: readonly J2w68RunStep[], shown: J2w68Images,
  options: J2w68SaveOptions & { onResult?: (entry: J2w68RunResult, index: number) => void }, results: J2w68RunResult[] = [],
) {
  const { onResult, ...transaction } = options;
  return withJ2w68HidChannel(device, options.signal, async channel => {
    const latest: J2w68Images = { ...shown };
    let fresh: J2w68Scene | undefined;
    for (const [index, step] of steps.entries()) {
      let entry: J2w68RunResult;
      if (step.kind === 'write') {
        const { target } = planJ2w68Write(step.request);
        const base = latest[target];
        if (!base) throw new RangeError(`The ${target} image is not shown; no settings frame was sent.`);
        const result = await runJ2w68Write(channel, step.request, base, { ...transaction, fresh });
        entry = { kind: 'write', result };
        fresh = result.after ?? result.before;
      } else {
        const result = await runJ2w68Save(channel, step.request, latest, transaction);
        entry = { kind: 'save', result };
        fresh = result.after ?? undefined;
      }
      results.push(entry);
      onResult?.(entry, index);
      if (!isJ2w68RunStepConfirmed(entry)) break;
      if (fresh) Object.assign(latest, fresh.images);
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
