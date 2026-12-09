import { readJ2w68Layer1MacroOnOpenHidDevice, readJ2w68M1OnOpenHidDevice, readJ2w68PageCrcOnOpenHidDevice, readJ2w68PageOnOpenHidDevice, readJ2w68VersionOnOpenHidDevice } from '../../protocol/read_j2w68_webhid.ts';
import { decodeJ2w68BankBytes, j2w68BankBytes, j2w68MagneticRecordBytes, j2w68PageCrcOpcodes } from '../../protocol/decode_j2w68.ts';
import type { J2w68Bank, J2w68Trace } from '../../protocol/read_j2w68.ts';
import {
  J2W68_BANK_KEYS, j2w68BankKey, readJ2w68ImagesOnOpenHidDevice, runJ2w68CalibrationOnOpenHidDevice, runJ2w68DevRebootOnOpenHidDevice, runJ2w68MagBatchOnOpenHidDevice, runJ2w68SaveOnOpenHidDevice, runJ2w68StepsOnOpenHidDevice, runJ2w68WriteOnOpenHidDevice, runJ2w68WritesOnOpenHidDevice, type J2w68ImageKey, type J2w68Images, type J2w68MagFields,
  type J2w68CalibrationKey, type J2w68CalibrationResult, type J2w68CalibrationRun, type J2w68DevRebootResult, type J2w68RunResult, type J2w68RunStep, type J2w68SaveRequest, type J2w68SaveResult, type J2w68Scene, type J2w68WriteRequest, type J2w68WriteResult,
} from '../../protocol/j2w68_transaction.ts';
import type { J2w68RebootDevField } from '../../protocol/j2w68_frames.ts';
import { isSu68SettingsDevice, requestSu68Device, type HidChooser, type HidDeviceMetadata } from './hidIdentity.ts';
import { su68Matrix } from './su68Matrix.ts';

type LiveHidDevice = HidDeviceMetadata & EventTarget & {
  readonly opened: boolean;
  readonly productName?: string;
  open(): Promise<void>;
  close(): Promise<void>;
  sendReport(reportId: number, data: Uint8Array<ArrayBuffer>): Promise<void>;
};
export type LiveHid = HidChooser<LiveHidDevice> & EventTarget;
export type MagneticRecord = ReturnType<typeof decodeJ2w68BankBytes>[number];
// One complete magnetic bank. `configuration` is the DEV_INIT read in the same walk.
export type LiveSnapshot = {
  bank: J2w68Bank; crc: number; rawBank: Uint8Array; activeMagneticLayer: number; records: MagneticRecord[];
  configuration?: Uint8Array;
};
export type LiveScene = J2w68Scene;
export type { J2w68WriteRequest, J2w68WriteResult, J2w68SaveRequest, J2w68SaveResult, J2w68ImageKey, J2w68Images };

type OpenDevice = Parameters<typeof readJ2w68M1OnOpenHidDevice>[0];
// Every snapshot, scene and page read here is bound to the device it came from;
// writes and saves only ever go to that device, never through a chooser.
const boundDevices = new WeakMap<object, LiveHidDevice>();
const ownedDevices = new WeakSet<LiveHidDevice>();

export function isSameLiveDevice(a: object | null | undefined, b: object | null | undefined) {
  const device = a ? boundDevices.get(a) : undefined;
  return device !== undefined && b !== null && b !== undefined && boundDevices.get(b) === device;
}

export function isBoundLiveDevice(bound: object | null | undefined, event: Event) {
  const device = bound ? boundDevices.get(bound) : undefined;
  return device !== undefined && device === (event as Event & { device?: LiveHidDevice }).device;
}

type Su68BatchPosition = { row: number; column: number };
// `rtOn`: also turn rapid trigger on where it is off, in the same frame as the value. A key that
// already holds the value with rapid trigger off then gets the flag alone.
export type Su68BatchChange =
  | { field: 'fixedPress'; value: number }
  | { field: 'rtHead' | 'rtPress' | 'rtRelease'; value: number; rtOn?: boolean }
  | { field: 'rtFlag'; value: 0 | 1 };

// What a batch writes to one record: nothing (null) when the record already holds it.
export function su68BatchPatch(change: Su68BatchChange, record: MagneticRecord): Partial<MagneticRecord> | null {
  const patch: Partial<MagneticRecord> = {};
  if (record[change.field] !== change.value) patch[change.field] = change.value;
  if ('rtOn' in change && change.rtOn && record.rtFlag === 0) patch.rtFlag = 1;
  return Object.keys(patch).length ? patch : null;
}

type BatchOutcome = Su68BatchPosition & { state: 'verified' | 'skipped' | 'stopped' | 'not-attempted' };

export class Su68BatchEditError extends Error {
  readonly applied: readonly Su68BatchPosition[];
  readonly skipped: number;
  readonly baseline: LiveSnapshot;
  readonly outcomes: readonly BatchOutcome[];
  #expectedBank: Uint8Array;

  constructor(baseline: LiveSnapshot, lastVerified: LiveSnapshot, outcomes: readonly BatchOutcome[], cause: unknown) {
    const applied = outcomes.filter(({ state }) => state === 'verified').map(({ row, column }) => ({ row, column }));
    const skipped = outcomes.filter(({ state }) => state === 'skipped').length;
    super(`SU68 batch edit stopped after ${applied.length} verified and ${skipped} skipped edit(s); nothing was retried or restored. Read the bank again. ${String(cause)}`, { cause });
    this.applied = applied;
    this.skipped = skipped;
    this.baseline = baseline;
    this.outcomes = outcomes;
    this.#expectedBank = lastVerified.rawBank.slice();
    this.name = 'Su68BatchEditError';
  }

  // Compare a fresh read of the same bank on the same device with the bank
  // expected after the verified edits.
  compareReadback(snapshot: LiveSnapshot) {
    if (!isSameLiveDevice(this.baseline, snapshot) || snapshot.bank !== this.baseline.bank ||
        snapshot.rawBank.length !== j2w68BankBytes || this.#expectedBank.length !== j2w68BankBytes) return null;
    let outsideChangedBytes = 0;
    for (let i = 0; i < j2w68BankBytes; i++) {
      if (snapshot.rawBank[i] !== this.#expectedBank[i]) outsideChangedBytes++;
    }
    const records = this.outcomes.map(outcome => {
      const offset = (outcome.row * 15 + outcome.column) * j2w68MagneticRecordBytes;
      let changedBytes = 0;
      for (let i = offset; i < offset + j2w68MagneticRecordBytes; i++) {
        if (snapshot.rawBank[i] !== this.#expectedBank[i]) changedBytes++;
      }
      outsideChangedBytes -= changedBytes;
      return { ...outcome, changedBytes };
    });
    return { records, outsideChangedBytes };
  }
}

class Su68CleanupPendingError extends Error {
  // The failure can be reported before the browser finishes its native calls.
  // Keep any later native/close errors attached without delaying cancellation.
  readonly cleanupFailures: Promise<readonly unknown[]>;
  constructor(cause: unknown, cleanupFailures: Promise<readonly unknown[]>) {
    super(`SU68 native I/O or close is still settling. The device cannot be reused yet. ${String(cause)}`, { cause });
    this.cleanupFailures = cleanupFailures;
  }
}

function boundDevice(bound: object) {
  const device = boundDevices.get(bound);
  if (!device) throw new Error('This data is not bound to a SU68 device. Read the keyboard first.');
  return device;
}

function bind<T extends object>(value: T, device: LiveHidDevice) {
  boundDevices.set(value, device);
  return value;
}

async function untilAborted<T>(work: Promise<T>, signal: AbortSignal) {
  let onAbort!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });
  try { return await Promise.race([work, aborted]); }
  finally { signal.removeEventListener('abort', onAbort); }
}

type NativeCall = { pending: boolean; failure: Promise<{ error: unknown } | undefined> };
function trackNative(work: Promise<void>): NativeCall {
  const call: NativeCall = {
    pending: true,
    failure: work.then(
      () => { call.pending = false; return undefined; },
      error => { call.pending = false; return { error }; },
    ),
  };
  return call;
}

// Normal completion includes close. If the browser outlives the deadline,
// retain the per-device fence until the original I/O and owned close settle.
async function withOwnedSu68Device<T>(
  hid: LiveHid, signal: AbortSignal, device: LiveHidDevice,
  operation: (device: OpenDevice, signal: AbortSignal) => Promise<T>,
) {
  signal.throwIfAborted();
  if (ownedDevices.has(device)) throw new Error('A SU68 session is still in flight on this device.');
  if (device.opened) throw new Error('The SU68 interface is already open; close the other session first.');
  const disconnected = new AbortController();
  const session = AbortSignal.any([signal, disconnected.signal]);
  const onDisconnect = (event: Event) => {
    if ((event as Event & { device: LiveHidDevice }).device === device) {
      disconnected.abort(new DOMException('SU68 disconnected', 'NetworkError'));
    }
  };
  let owned = false;
  let lastNative: NativeCall | undefined;
  const opened: OpenDevice = {
    get opened() { return device.opened; },
    addEventListener: device.addEventListener.bind(device),
    removeEventListener: device.removeEventListener.bind(device),
    dispatchEvent: device.dispatchEvent.bind(device),
    sendReport(reportId, data) {
      if (lastNative?.pending) throw new Error('A SU68 report is still in flight.');
      const sending = device.sendReport(reportId, data);
      lastNative = trackNative(sending);
      return sending;
    },
  };

  ownedDevices.add(device);
  hid.addEventListener('disconnect', onDisconnect);
  let result: { ok: true; value: T } | { ok: false; error: unknown };
  try {
    session.throwIfAborted();
    const opening = device.open().then(() => { owned = true; });
    lastNative = trackNative(opening);
    await untilAborted(opening, session);
    session.throwIfAborted();
    result = { ok: true, value: await operation(opened, session) };
  } catch (error) {
    result = { ok: false, error };
  }
  const ioPending = lastNative?.pending;
  const cleanup = (async () => {
    const failures: unknown[] = [];
    try {
      const nativeFailure = await lastNative?.failure;
      if (nativeFailure && (result.ok || nativeFailure.error !== result.error)) failures.push(nativeFailure.error);
      if (owned) await device.close();
    } catch (error) {
      failures.push(error);
    } finally {
      hid.removeEventListener('disconnect', onDisconnect);
      ownedDevices.delete(device);
    }
    return failures;
  })();
  if (ioPending && !result.ok) throw new Su68CleanupPendingError(result.error, cleanup);
  let failures: readonly unknown[];
  try {
    failures = await untilAborted(cleanup, session);
  } catch (interruption) {
    const cause = result.ok || result.error === interruption ? interruption : new AggregateError(
      [result.error, interruption], `SU68 operation failed before interruption. ${String(result.error)} ${String(interruption)}`);
    throw new Su68CleanupPendingError(cause, cleanup);
  }
  if (!result.ok) {
    if (failures.length) throw new AggregateError([result.error, ...failures],
      `SU68 operation and cleanup failed. ${[result.error, ...failures].map(String).join(' ')}`);
    throw result.error;
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length) throw new AggregateError(failures, `SU68 cleanup failed. ${failures.map(String).join(' ')}`);
  session.throwIfAborted();
  return result.value;
}

async function deviceFor(hid: LiveHid, signal: AbortSignal, bound?: object) {
  return bound === undefined ? untilAborted(requestSu68Device(hid), signal) : boundDevice(bound);
}

export async function readOwnedSu68Session(
  hid: LiveHid, signal: AbortSignal, bound?: object,
  { bank = 1, trace }: { bank?: J2w68Bank; trace?: J2w68Trace } = {},
): Promise<LiveSnapshot> {
  signal.throwIfAborted();
  const device = await deviceFor(hid, signal, bound);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
  const snapshot: LiveSnapshot = await withOwnedSu68Device(hid, deadline, device,
    (opened, session) => readJ2w68M1OnOpenHidDevice(opened, session, { bank, trace }));
  return bind(snapshot, device);
}

// The bank snapshot contained in a scene (all three banks and DEV_INIT).
export function snapshotFromScene(scene: LiveScene, bank: J2w68Bank): LiveSnapshot | null {
  const key = j2w68BankKey(bank - 1);
  const rawBank = scene.images[key];
  const configuration = scene.images.dev;
  const crc = scene.bankTokens[key];
  if (!rawBank || !configuration || crc === undefined) return null;
  const snapshot: LiveSnapshot = {
    bank, crc, rawBank, activeMagneticLayer: configuration[11], records: decodeJ2w68BankBytes(rawBank), configuration,
  };
  const device = boundDevices.get(scene);
  return device ? bind(snapshot, device) : snapshot;
}

// The same snapshot without its DEV_INIT (after that image became untrustworthy).
export function snapshotWithoutConfiguration(snapshot: LiveSnapshot): LiveSnapshot {
  const { configuration: _configuration, ...rest } = snapshot;
  const copy: LiveSnapshot = rest;
  const device = boundDevices.get(snapshot);
  return device ? bind(copy, device) : copy;
}

// The images of a bank snapshot, so other panels can use the DEV_INIT it read.
export function sceneFromSnapshot(snapshot: LiveSnapshot): LiveScene {
  const key = j2w68BankKey(snapshot.bank - 1);
  const scene: LiveScene = {
    images: { [key]: snapshot.rawBank, ...(snapshot.configuration ? { dev: snapshot.configuration } : {}) },
    bankTokens: { [key]: snapshot.crc },
  };
  const device = boundDevices.get(snapshot);
  return device ? bind(scene, device) : scene;
}

// Newer images replace older ones of the same device; a different device starts over.
// `keepUnchanged` (automatic reads): an image read again with the same bytes keeps its object, so
// what is bound to it (a tile picked but not applied) survives a re-read that changed nothing. An
// explicit read replaces every image it read, returning every choice to the device value.
export function mergeLiveScene(current: LiveScene | null, next: LiveScene, keepUnchanged = false): LiveScene {
  if (!current || !isSameLiveDevice(current, next)) return next;
  const images = { ...current.images };
  for (const [key, image] of Object.entries(next.images) as [J2w68ImageKey, Uint8Array | undefined][]) {
    const old = images[key];
    if (!keepUnchanged || !image || !old || old.length !== image.length || old.some((byte, i) => byte !== image[i])) images[key] = image;
  }
  const merged: LiveScene = { images, bankTokens: { ...current.bankTokens, ...next.bankTokens } };
  return bind(merged, boundDevice(next));
}

// Drop images that an unconfirmed transaction may have changed.
export function forgetLiveImages(current: LiveScene | null, keys: readonly J2w68ImageKey[]): LiveScene | null {
  if (!current) return null;
  const images = { ...current.images };
  const bankTokens = { ...current.bankTokens };
  for (const key of keys) {
    delete images[key];
    if ((J2W68_BANK_KEYS as readonly string[]).includes(key)) delete bankTokens[key as keyof typeof bankTokens];
  }
  const device = boundDevices.get(current);
  const next: LiveScene = { images, bankTokens };
  return device ? bind(next, device) : next;
}

// Read-only: complete images only, read requests and HAND frames only.
// `firmware` also reads DEV_INFO first (the full-device read for a backup or a restore).
export async function readOwnedSu68Scene(
  hid: LiveHid, signal: AbortSignal, keys: readonly J2w68ImageKey[], bound?: object,
  { trace, firmware = false }: { trace?: J2w68Trace; firmware?: boolean } = {},
): Promise<LiveScene> {
  signal.throwIfAborted();
  const device = await deviceFor(hid, signal, bound);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(keys.length > 6 ? 240_000 : 90_000)]);
  const scene = await withOwnedSu68Device(hid, deadline, device,
    (opened, session) => readJ2w68ImagesOnOpenHidDevice(opened, keys, session, { trace, firmware }));
  return bind(scene, device);
}

// One generic verified write on the device `bound` came from. The result's
// scenes are bound to the same device.
export async function writeOwnedSu68(
  hid: LiveHid, signal: AbortSignal, request: J2w68WriteRequest, base: Uint8Array, bound: object,
  { trace, onWriteSend }: { trace?: J2w68Trace; onWriteSend?: () => void } = {},
): Promise<J2w68WriteResult> {
  signal.throwIfAborted();
  const device = boundDevice(bound);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(90_000)]);
  const result = await withOwnedSu68Device(hid, deadline, device, (opened, session) =>
    runJ2w68WriteOnOpenHidDevice(opened, request, base, { signal: session, trace, onWriteSend }));
  bind(result.before, device);
  if (result.after) bind(result.after, device);
  return result;
}

export async function saveOwnedSu68(
  hid: LiveHid, signal: AbortSignal, request: J2w68SaveRequest, base: J2w68Images, bound: object,
  { trace, onSaveSend }: { trace?: J2w68Trace; onSaveSend?: () => void } = {},
): Promise<J2w68SaveResult> {
  signal.throwIfAborted();
  const device = boundDevice(bound);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(90_000)]);
  const result = await withOwnedSu68Device(hid, deadline, device, (opened, session) =>
    runJ2w68SaveOnOpenHidDevice(opened, request, base, { signal: session, trace, onSaveSend }));
  bind(result.before, device);
  if (result.after) bind(result.after, device);
  return result;
}

// Activation is a one-field DEV write (mag_cfg_layer) built from the fresh
// DEV_INIT and verified against DEV_INIT and all three banks.
export async function activateOwnedSu68MagneticBank(
  hid: LiveHid, baseline: LiveSnapshot, bank: J2w68Bank, signal: AbortSignal,
  { trace }: { trace?: J2w68Trace } = {},
) {
  if (!baseline.configuration) throw new Error('Read a magnetic snapshot before switching banks.');
  const result = await writeOwnedSu68(hid, signal, { kind: 'dev', field: 'magCfgLayer', value: bank - 1 },
    baseline.configuration, baseline, { trace });
  const snapshot = result.after && result.outcome !== 'unconfirmed' ? snapshotFromScene(result.after, bank) : null;
  return { result, snapshot };
}

const magFieldOf = {
  rtFlag: 'rtOn', rtHead: 'rtHeadValue', rtPress: 'rtDownValue', rtRelease: 'rtUpValue',
  fixedPress: 'fixDownValue', fixedRelease: 'fixUpValue', fixedDead: 'fixDeadValue',
} as const satisfies Record<Exclude<keyof MagneticRecord, 'row' | 'column'>, keyof J2w68MagFields>;

function magPatch(original: MagneticRecord, updated: MagneticRecord) {
  const patch: Partial<J2w68MagFields> = {};
  for (const [field, target] of Object.entries(magFieldOf) as [keyof typeof magFieldOf, keyof J2w68MagFields][]) {
    if (updated[field] !== original[field]) patch[target] = updated[field];
  }
  return patch;
}

// One record of the snapshot's bank (M1, M2 or M3, active or not).
export async function applyOwnedSu68Edit(
  hid: LiveHid, baseline: LiveSnapshot, updated: MagneticRecord, signal: AbortSignal,
  { trace }: { trace?: J2w68Trace } = {},
) {
  const original = baseline.records.find(r => r.row === updated.row && r.column === updated.column);
  if (!original) throw new Error('The selected record is not in the snapshot.');
  const patch = magPatch(original, updated);
  if (Object.keys(patch).length === 0) throw new Error('The selected record has not changed.');
  const bank = (baseline.bank - 1) as 0 | 1 | 2;
  const result = await writeOwnedSu68(hid, signal, { kind: 'mag', bank, row: updated.row, col: updated.column, patch },
    baseline.rawBank, baseline, { trace });
  const snapshot = result.after && result.outcome !== 'unconfirmed' ? snapshotFromScene(result.after, baseline.bank) : null;
  return { result, snapshot, original };
}

// The MAG_CFG single reset of one record of the snapshot's bank: the firmware
// default record, verified like an edit. `original` is the record before it, so
// "Restore previous record" can write it back with a type-1 frame.
export async function resetOwnedSu68MagneticRecord(
  hid: LiveHid, baseline: LiveSnapshot, row: number, column: number, signal: AbortSignal,
  { trace }: { trace?: J2w68Trace } = {},
) {
  const original = baseline.records.find(r => r.row === row && r.column === column);
  if (!original) throw new Error('The selected record is not in the snapshot.');
  const bank = (baseline.bank - 1) as 0 | 1 | 2;
  const result = await writeOwnedSu68(hid, signal, { kind: 'mag-reset', bank, row, col: column },
    baseline.rawBank, baseline, { trace });
  const snapshot = result.after && result.outcome !== 'unconfirmed' ? snapshotFromScene(result.after, baseline.bank) : null;
  return { result, snapshot, original };
}

const stockMatrixPositions = new Set(su68Matrix.map(({ row, column }) => `${row},${column}`));

// One field on several stock matrix records of the snapshot's bank. Each record
// is its own verified transaction on one handle; the first unconfirmed write
// stops the batch and earlier verified edits stay in place.
export async function applyOwnedSu68MagneticBatch(
  hid: LiveHid, baseline: LiveSnapshot, positions: readonly Su68BatchPosition[],
  change: Su68BatchChange, signal: AbortSignal, { trace }: { trace?: J2w68Trace } = {},
): Promise<{ snapshot: LiveSnapshot; applied: readonly Su68BatchPosition[]; skipped: number }> {
  signal.throwIfAborted();
  if (positions.length === 0) throw new Error('Select at least one stock matrix position.');
  const { field, value } = change;
  if (!(['fixedPress', 'rtHead', 'rtPress', 'rtRelease', 'rtFlag'] as const as readonly string[]).includes(field)) {
    throw new RangeError('Invalid magnetic batch field');
  }
  if (!Number.isInteger(value) || value < 0 || value > (field === 'rtFlag' ? 1 : 0xffff)) {
    throw new RangeError(field === 'rtFlag' ? 'Invalid RT flag value' : `Invalid raw value for ${field}`);
  }
  const device = boundDevice(baseline);
  const seen = new Set<string>();
  const outcomes: BatchOutcome[] = [];
  const work: BatchOutcome[] = [];
  const patches: Partial<MagneticRecord>[] = [];
  for (const { row, column } of positions) {
    const position = `${row},${column}`;
    if (seen.has(position)) throw new Error(`Duplicate matrix position ${position}.`);
    seen.add(position);
    if (!stockMatrixPositions.has(position)) throw new Error(`Matrix position ${position} is not in the stock layout.`);
    const record = baseline.records.find(r => r.row === row && r.column === column);
    if (!record) throw new Error(`Matrix position ${position} is missing from the snapshot.`);
    if (record.rtFlag !== 0 && record.rtFlag !== 1) throw new Error(`Matrix position ${position} has an unsupported RT flag.`);
    const patch = su68BatchPatch(change, record);
    const outcome: BatchOutcome = { row, column, state: patch ? 'not-attempted' : 'skipped' };
    outcomes.push(outcome);
    if (patch) { work.push(outcome); patches.push(patch); }
  }
  const skipped = outcomes.length - work.length;
  if (work.length === 0) return { snapshot: baseline, applied: [], skipped };

  const bank = (baseline.bank - 1) as 0 | 1 | 2;
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(30_000 + 20_000 * work.length)]);
  const results: J2w68WriteResult[] = [];
  let failure: unknown;
  try {
    // Each readback is the fresh preimage of the next write on the same handle.
    const edits = work.map(({ row, column }, i) => ({ row, col: column,
      patch: Object.fromEntries(Object.entries(patches[i]).map(([key, raw]) => [magFieldOf[key as keyof typeof magFieldOf], raw])) }));
    await withOwnedSu68Device(hid, deadline, device, (opened, session) =>
      runJ2w68MagBatchOnOpenHidDevice(opened, bank, edits, baseline.rawBank, { signal: session, trace }, results));
  } catch (error) {
    failure = error;
  }
  let current = baseline;
  results.forEach((result, i) => {
    if (result.outcome === 'unconfirmed') { work[i].state = 'stopped'; return; }
    work[i].state = 'verified';
    if (result.after) current = snapshotFromScene(bind(result.after, device), baseline.bank) ?? current;
  });
  const stopped = results.find(result => result.outcome === 'unconfirmed');
  if (failure !== undefined || stopped || results.length < work.length) {
    if (failure !== undefined && results.length < work.length && results.length > 0) work[results.length].state = 'stopped';
    const cause = stopped ? `The write was not confirmed: ${stopped.problems.join(' ')}` : String(failure ?? 'The batch did not finish.');
    throw new Su68BatchEditError(baseline, current, outcomes, cause);
  }
  return { snapshot: current, applied: work.map(({ row, column }) => ({ row, column })), skipped };
}

// Read-only device information.
export async function readOwnedSu68Info(
  hid: LiveHid, signal: AbortSignal, bound?: object, { trace }: { trace?: J2w68Trace } = {},
) {
  signal.throwIfAborted();
  const device = await deviceFor(hid, signal, bound);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
  const firmware = await withOwnedSu68Device(hid, deadline, device,
    (opened, session) => readJ2w68VersionOnOpenHidDevice(opened, session, { trace }));
  return { firmware };
}

// Read-only page CRC probe. The values are opaque device-side checksums.
export async function readOwnedSu68PageCrcs(
  hid: LiveHid, signal: AbortSignal, bound?: object, { trace }: { trace?: J2w68Trace } = {},
) {
  signal.throwIfAborted();
  const device = await deviceFor(hid, signal, bound);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
  return withOwnedSu68Device(hid, deadline, device, async (opened, session) => {
    const values: { opcode: number; crc: number }[] = [];
    for (const opcode of j2w68PageCrcOpcodes) {
      values.push({ opcode, crc: await readJ2w68PageCrcOnOpenHidDevice(opened, opcode, session, { trace }) });
    }
    return values;
  });
}

export async function readOwnedSu68Layer1Macro(
  hid: LiveHid, signal: AbortSignal, bound?: object, { trace }: { trace?: J2w68Trace } = {},
) {
  signal.throwIfAborted();
  const device = await deviceFor(hid, signal, bound);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
  return withOwnedSu68Device(hid, deadline, device,
    (opened, session) => readJ2w68Layer1MacroOnOpenHidDevice(opened, session, { trace }));
}

// Read-only whole-page probe: the stock page request and one HAND per fragment.
export async function readOwnedSu68Page(
  hid: LiveHid, signal: AbortSignal, selector: number, bound?: object,
  { trace }: { trace?: J2w68Trace } = {},
) {
  signal.throwIfAborted();
  const device = await deviceFor(hid, signal, bound);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
  const page = await withOwnedSu68Device(hid, deadline, device, (opened, session) =>
    readJ2w68PageOnOpenHidDevice(opened, selector, session, { trace })).catch(failure => {
    if (signal.aborted) throw failure;
    throw new Error(`Page 0x${selector.toString(16)} did not answer within 60 s; this device may not expose it.`);
  });
  return bind(page, device);
}

// Verified writes in order on one handle, each its own transaction with its own
// shown base (for example the layer-3 selection and then a counter-strafe frame),
// or a base taken from the previous step's readback (a per-key lighting batch).
// Stops at the first result that is not applied or unchanged. Results that
// completed are returned even when the session fails afterwards.
export async function writeOwnedSu68Steps(
  hid: LiveHid, signal: AbortSignal,
  steps: readonly { request: J2w68WriteRequest; base: Uint8Array | ((scene: J2w68Scene | undefined) => Uint8Array) }[], bound: object,
  { trace }: { trace?: J2w68Trace } = {},
): Promise<{ results: J2w68WriteResult[]; failure?: unknown }> {
  signal.throwIfAborted();
  const device = boundDevice(bound);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(90_000 * Math.max(1, steps.length))]);
  const results: J2w68WriteResult[] = [];
  try {
    await withOwnedSu68Device(hid, deadline, device, (opened, session) =>
      runJ2w68WritesOnOpenHidDevice(opened, steps, { signal: session, trace }, results));
  } catch (failure) {
    for (const result of results) { bind(result.before, device); if (result.after) bind(result.after, device); }
    return { results, failure };
  }
  for (const result of results) { bind(result.before, device); if (result.after) bind(result.after, device); }
  return { results };
}

// A planned sequence of verified writes and saves (profile apply, restore) on one
// handle, each step based on the latest image known for its target (`shown`,
// then each readback). Stops at the first step that is not confirmed. Results
// that completed are returned (and reported through `onResult` as they finish)
// even when the session fails afterwards; every scene is bound to the device.
export async function runOwnedSu68Steps(
  hid: LiveHid, signal: AbortSignal, steps: readonly J2w68RunStep[], shown: J2w68Images, bound: object,
  { trace, onResult, onSaveSend, onWriteSend }: { trace?: J2w68Trace; onResult?: (entry: J2w68RunResult, index: number) => void; onSaveSend?: () => void; onWriteSend?: () => void } = {},
): Promise<{ results: J2w68RunResult[]; failure?: unknown }> {
  signal.throwIfAborted();
  const device = boundDevice(bound);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(90_000 * Math.max(1, steps.length))]);
  const results: J2w68RunResult[] = [];
  const bindAll = () => {
    for (const { result } of results) { bind(result.before, device); if (result.after) bind(result.after, device); }
  };
  try {
    await withOwnedSu68Device(hid, deadline, device, (opened, session) =>
      runJ2w68StepsOnOpenHidDevice(opened, steps, shown, {
        signal: session, trace, onSaveSend, onWriteSend,
        onResult: (entry, index) => {
          bind(entry.result.before, device);
          if (entry.result.after) bind(entry.result.after, device);
          onResult?.(entry, index);
        },
      }, results));
  } catch (failure) {
    bindAll();
    return { results, failure };
  }
  bindAll();
  return { results };
}

// The same keyboard after a re-enumeration: a new granted SU68 settings
// interface (another object than `old`) with the same product name, found by the
// WebHID `connect` event or by polling getDevices(). Null after `timeoutMs`; more
// than one candidate is refused.
async function findReturningSu68(hid: LiveHid, old: LiveHidDevice, signal: AbortSignal, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  let wake: (() => void) | undefined;
  const onConnect = () => wake?.();
  hid.addEventListener('connect', onConnect);
  try {
    for (;;) {
      signal.throwIfAborted();
      const candidates = (await (hid.getDevices?.() ?? Promise.resolve([]))).filter(device => device !== old &&
        isSu68SettingsDevice(device) && (old.productName === undefined || device.productName === old.productName));
      if (candidates.length > 1) throw new Error('More than one SU68 settings interface appeared; none was used.');
      if (candidates.length === 1) return candidates[0];
      const left = deadline - Date.now();
      if (left <= 0) return null;
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(done, Math.min(250, left));
        function done() { clearTimeout(timer); signal.removeEventListener('abort', onAbort); wake = undefined; resolve(); }
        function onAbort() { clearTimeout(timer); wake = undefined; reject(signal.reason); }
        wake = done;
        signal.addEventListener('abort', onAbort, { once: true });
      });
    }
  } finally {
    hid.removeEventListener('connect', onConnect);
  }
}

type RebootSessionOptions = {
  trace?: J2w68Trace; onSent?: () => void; disconnectTimeoutMs?: number; reconnectTimeoutMs?: number;
};

// FPS Enhance or the performance mode (pfm_mode 0/1 only): one DEV frame that
// saves DEV_INIT and reboots the keyboard. The disconnect that follows the frame
// is expected; `onSent` runs right before the frame so the caller can treat it
// so. The returning keyboard is opened, checked (firmware, DEV_INIT) and closed
// again; the result's `after` is bound to it.
export async function setOwnedSu68DevReboot(
  hid: LiveHid, signal: AbortSignal, field: J2w68RebootDevField, value: 0 | 1, base: Uint8Array, bound: object,
  { trace, onSent, disconnectTimeoutMs, reconnectTimeoutMs }: RebootSessionOptions = {},
): Promise<J2w68DevRebootResult> {
  signal.throwIfAborted();
  const device = boundDevice(bound);
  if (ownedDevices.has(device)) throw new Error('A SU68 session is still in flight on this device.');
  if (device.opened) throw new Error('The SU68 interface is already open; close the other session first.');
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
  // Before the frame a disconnect aborts the session; after it, it is the expected reboot.
  const beforeSend = new AbortController();
  const session = AbortSignal.any([deadline, beforeSend.signal]);
  let sent = false;
  let left = false;
  let onLeft: (() => void) | undefined;
  const onDisconnect = (event: Event) => {
    if ((event as Event & { device?: LiveHidDevice }).device !== device) return;
    left = true;
    onLeft?.();
    if (!sent) beforeSend.abort(new DOMException('SU68 disconnected', 'NetworkError'));
  };
  let reopened: LiveHidDevice | null = null;
  ownedDevices.add(device);
  hid.addEventListener('disconnect', onDisconnect);
  try {
    await untilAborted(device.open(), session);
    const result = await runJ2w68DevRebootOnOpenHidDevice(device, field, value, base, {
      sent() { sent = true; onSent?.(); },
      waitForDisconnect: (wait, timeoutMs) => left ? Promise.resolve(true) : new Promise<boolean>((resolve, reject) => {
        const timer = setTimeout(() => finish(false), timeoutMs);
        function finish(value: boolean) { clearTimeout(timer); wait.removeEventListener('abort', onAbort); onLeft = undefined; resolve(value); }
        function onAbort() { clearTimeout(timer); onLeft = undefined; reject(wait.reason); }
        onLeft = () => finish(true);
        wait.addEventListener('abort', onAbort, { once: true });
      }),
      async reconnect(wait, timeoutMs) {
        const next = await findReturningSu68(hid, device, wait, timeoutMs);
        if (!next) return null;
        if (ownedDevices.has(next) || next.opened) throw new Error('The returning SU68 interface is already in use.');
        ownedDevices.add(next);
        reopened = next;
        await untilAborted(next.open(), wait);
        return next;
      },
    }, { signal: session, trace, disconnectTimeoutMs, reconnectTimeoutMs });
    bind(result.before, device);
    if (result.after && result.reconnected) bind(result.after, result.reconnected as LiveHidDevice);
    return result;
  } finally {
    hid.removeEventListener('disconnect', onDisconnect);
    if (!left && device.opened) await device.close().catch(() => undefined);
    ownedDevices.delete(device);
    const next = reopened as LiveHidDevice | null;
    if (next) {
      if (next.opened) await next.close().catch(() => undefined);
      ownedDevices.delete(next);
    }
  }
}

type CalibrationSessionOptions = {
  trace?: J2w68Trace;
  // Right before the start frame, every stream frame of a labelled key, right before the end frame (with the run).
  onStarted?: () => void; onKey?: (key: J2w68CalibrationKey) => void; onSent?: (run: J2w68CalibrationRun) => void;
  // Resolves when the user finishes; the end frame follows.
  finish: Promise<void>;
  disconnectTimeoutMs?: number;
};

// Manual calibration on the bound keyboard (`08 30 01`, the key stream, `08 30 02`):
// one open handle from the pre-read to the end frame, then only the wait for the
// expected disconnect. This session never reconnects to, opens or reads the keyboard
// that returns; Studio reads it afterwards like any granted SU68 that appears. A disconnect
// before the end frame aborts the session (the keyboard may still be calibrating).
// There is no deadline while keys are pressed: only `finish`, `signal` or a
// disconnect end it. The ownership fence on the device is held until its open,
// every send and the owned close have settled, as for any other operation.
export async function calibrateOwnedSu68(
  hid: LiveHid, signal: AbortSignal, base: J2w68Images, bound: object, options: CalibrationSessionOptions,
): Promise<J2w68CalibrationResult> {
  const { trace, onStarted, onKey, onSent, finish, disconnectTimeoutMs } = options;
  signal.throwIfAborted();
  const device = boundDevice(bound);
  if (ownedDevices.has(device)) throw new Error('A SU68 session is still in flight on this device.');
  if (device.opened) throw new Error('The SU68 interface is already open; close the other session first.');
  const beforeSend = new AbortController();
  const session = AbortSignal.any([signal, beforeSend.signal]);
  let sent = false;
  let left = false;
  let onLeft: (() => void) | undefined;
  const onDisconnect = (event: Event) => {
    if ((event as Event & { device?: LiveHidDevice }).device !== device) return;
    left = true;
    onLeft?.();
    if (!sent) beforeSend.abort(new DOMException('SU68 disconnected during calibration', 'NetworkError'));
  };
  // Every native call (the open and each sendReport) is tracked: the abortable channel
  // stops waiting for a send on an abort, but the browser may still be sending it.
  const natives = new Set<Promise<void>>();
  const track = <T,>(work: Promise<T>) => {
    const settled = work.then(() => undefined, () => undefined);
    natives.add(settled);
    void settled.then(() => natives.delete(settled));
    return work;
  };
  let owned = false;
  const tracked: OpenDevice = {
    get opened() { return device.opened; },
    addEventListener: device.addEventListener.bind(device),
    removeEventListener: device.removeEventListener.bind(device),
    dispatchEvent: device.dispatchEvent.bind(device),
    sendReport: (reportId, data) => track(device.sendReport(reportId, data)),
  };
  ownedDevices.add(device);
  hid.addEventListener('disconnect', onDisconnect);
  let result: { ok: true; value: J2w68CalibrationResult } | { ok: false; error: unknown };
  try {
    await untilAborted(track(device.open().then(() => { owned = true; })), session);
    const value = await runJ2w68CalibrationOnOpenHidDevice(tracked, base, {
      finish,
      started: onStarted,
      key: onKey,
      sent(run) { sent = true; onSent?.(run); },
      waitForDisconnect: (wait, timeoutMs) => left ? Promise.resolve(true) : new Promise<boolean>((resolve, reject) => {
        const timer = setTimeout(() => done(false), timeoutMs);
        function done(value: boolean) { clearTimeout(timer); wait.removeEventListener('abort', onAbort); onLeft = undefined; resolve(value); }
        function onAbort() { clearTimeout(timer); onLeft = undefined; reject(wait.reason); }
        onLeft = () => done(true);
        wait.addEventListener('abort', onAbort, { once: true });
      }),
    }, { signal: session, trace, disconnectTimeoutMs });
    bind(value.before, device);
    result = { ok: true, value };
  } catch (error) {
    result = { ok: false, error };
  }
  hid.removeEventListener('disconnect', onDisconnect);
  // The fence is held until every native call and the owned close have settled; a device
  // opened after cancellation is closed again.
  const pending = natives.size > 0;
  const cleanup = (async () => {
    const failures: unknown[] = [];
    try {
      while (natives.size) await Promise.all([...natives]);
      if (owned && !left && device.opened) await device.close();
    } catch (error) {
      failures.push(error);
    } finally {
      ownedDevices.delete(device);
    }
    return failures as readonly unknown[];
  })();
  if (!result.ok) {
    if (pending) throw new Su68CleanupPendingError(result.error, cleanup);
    await cleanup;
    throw result.error;
  }
  // An interruption after the end frame (UI Disconnect while waiting) must not wait for the browser.
  if (pending && session.aborted) throw new Su68CleanupPendingError(session.reason, cleanup);
  await cleanup;
  return result.value;
}
