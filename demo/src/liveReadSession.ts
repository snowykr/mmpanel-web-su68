import { readJ2w68Layer1MacroOnOpenHidDevice, readJ2w68M1OnOpenHidDevice, readJ2w68MagneticStateOnOpenHidDevice, readJ2w68PageCrcOnOpenHidDevice, readJ2w68PageOnOpenHidDevice, readJ2w68VersionOnOpenHidDevice, remapJ2w68BindingOnOpenHidDevice, selectJ2w68LayerOnOpenHidDevice, selectJ2w68MagneticBankOnOpenHidDevice, writeJ2w68BacklightBrightnessOnOpenHidDevice, writeJ2w68DksOnOpenHidDevice, writeJ2w68FpsSpeedOnOpenHidDevice, writeJ2w68LightingZoneOnOpenHidDevice, writeJ2w68LightOnOpenHidDevice, writeJ2w68ModeOnOpenHidDevice, writeJ2w68TypeOnOpenHidDevice } from '../../tools/read_j2w68_webhid.ts';
import { lightPageSelector, lightingZonePageSelector, readFpsSpeed, type BacklightBrightness, type CounterStrakeMode, type LightingZone, type DksAssignment, type DksClear, type FnAssignment, type FpsSpeed, type J2w68Layer, type MediaAssignment, type RemapBinding } from '../../tools/encode_j2w68_remap.ts';
import { decodeJ2w68BankBytes, j2w68BankBytes, j2w68MagneticRecordBytes, j2w68PageCrcOpcodes } from '../../tools/decode_j2w68.ts';
import type { J2w68Bank, J2w68Trace } from '../../tools/read_j2w68.ts';
import { encodeJ2w68KeyEdit } from '../../tools/encode_j2w68_edit.ts';
import { writeJ2w68KeyOnOpenHidDevice } from '../../tools/write_j2w68_webhid.ts';
import { requestSu68Device, type HidChooser, type HidDeviceMetadata } from './hidIdentity.ts';
import { su68Matrix } from './su68Matrix.ts';

export type LiveHidDevice = HidDeviceMetadata & EventTarget & {
  readonly opened: boolean;
  open(): Promise<void>;
  close(): Promise<void>;
  sendReport(reportId: number, data: Uint8Array<ArrayBuffer>): Promise<void>;
};
export type LiveHid = HidChooser<LiveHidDevice> & EventTarget;
export type LiveSnapshot = Awaited<ReturnType<typeof readJ2w68M1OnOpenHidDevice>>;
export type MagneticRecord = LiveSnapshot['records'][number];

type OpenDevice = Parameters<typeof readJ2w68M1OnOpenHidDevice>[0];
const snapshotDevices = new WeakMap<LiveSnapshot, LiveHidDevice>();
export type LivePage = Awaited<ReturnType<typeof readJ2w68PageOnOpenHidDevice>>;
const lightingZoneDevices = new WeakMap<LivePage, LiveHidDevice>();
// Keep only the latest page and a private copy of its exact bytes. The lease
// also covers an in-flight read/write so an invalidated result cannot rebind.
type FpsSpeedLease = {
  lifetime: AbortController;
  device?: LiveHidDevice;
  binding?: { page: LivePage; preimage: Uint8Array };
};
const fpsSpeedLeases = new WeakMap<LiveHid, FpsSpeedLease>();
const ownedDevices = new WeakSet<LiveHidDevice>();

export class Su68RecoveryRequiredError extends AggregateError {
  readonly baseline: LiveSnapshot;
  constructor(baseline: LiveSnapshot, failure: unknown, recoveryFailure: unknown) {
    super([failure, recoveryFailure],
      `Edit failed and restoration is unverified. Do not apply another edit. Edit: ${String(failure)} Restoration: ${String(recoveryFailure)}`);
    this.baseline = baseline;
    this.name = 'Su68RecoveryRequiredError';
  }
}

export type Su68BatchPosition = { row: number; column: number };
export type Su68BatchChange =
  | { field: 'fixedPress' | 'rtHead' | 'rtPress' | 'rtRelease'; value: number }
  | { field: 'rtFlag'; value: 0 | 1 };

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
    super(`SU68 batch edit failed after ${applied.length} completed and ${skipped} skipped edit(s). ${String(cause)}`, { cause });
    this.applied = applied;
    this.skipped = skipped;
    this.baseline = baseline;
    this.outcomes = outcomes;
    this.#expectedBank = lastVerified.rawBank.slice();
    this.name = 'Su68BatchEditError';
  }

  compareReadback(snapshot: LiveSnapshot) {
    const device = snapshotDevices.get(this.baseline);
    if (!device || snapshotDevices.get(snapshot) !== device || snapshot.bank !== 1 || snapshot.activeMagneticLayer !== 0 ||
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

function boundDevice(snapshot: LiveSnapshot) {
  const device = snapshotDevices.get(snapshot);
  if (!device) throw new Error('The snapshot is not bound to a SU68 device. Read a fresh snapshot first.');
  return device;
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
  failureDeadline?: (error: unknown) => AbortSignal | undefined,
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
  const recovery = result.ok ? undefined : failureDeadline?.(result.error);
  const cleanupDeadline = recovery ? AbortSignal.any([session, recovery]) : session;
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
    failures = await untilAborted(cleanup, cleanupDeadline);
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

export async function readOwnedSu68Session(
  hid: LiveHid, signal: AbortSignal, boundBaseline?: LiveSnapshot,
  { bank = 1, trace }: { bank?: J2w68Bank; trace?: J2w68Trace } = {},
) {
  signal.throwIfAborted();
  invalidateOwnedSu68FpsSpeedPage(hid);
  const device = boundBaseline === undefined ? await untilAborted(requestSu68Device(hid), signal) : boundDevice(boundBaseline);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
  const snapshot = await withOwnedSu68Device(hid, deadline, device,
    (opened, session) => readJ2w68M1OnOpenHidDevice(opened, session, { bank, trace }));
  snapshotDevices.set(snapshot, device);
  return snapshot;
}

// Activation uses the same device as the live snapshot, never a chooser.
export async function activateOwnedSu68MagneticBank(
  hid: LiveHid, baseline: LiveSnapshot, bank: J2w68Bank, signal: AbortSignal,
  { trace }: { trace?: J2w68Trace } = {},
): Promise<LiveSnapshot> {
  signal.throwIfAborted();
  const index = baseline.activeMagneticLayer;
  if (index !== 0 && index !== 1 && index !== 2) throw new Error('Read the active magnetic bank before switching.');
  const from = ([1, 2, 3] as const)[index];
  const device = boundDevice(baseline);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(25_000)]);
  const { crc, rawBank } = await withOwnedSu68Device(hid, deadline, device, (opened, session) =>
    selectJ2w68MagneticBankOnOpenHidDevice(opened, from, bank, session, { trace }));
  const snapshot = { bank, crc, rawBank, activeMagneticLayer: bank - 1, records: decodeJ2w68BankBytes(rawBank) };
  snapshotDevices.set(snapshot, device);
  return snapshot;
}

// Read-only device information. It never writes settings and never schedules
// a restoration, because it sends no editing report.
export async function readOwnedSu68Info(
  hid: LiveHid, signal: AbortSignal, boundBaseline?: LiveSnapshot, { trace }: { trace?: J2w68Trace } = {},
) {
  signal.throwIfAborted();
  const device = boundBaseline === undefined ? await untilAborted(requestSu68Device(hid), signal) : boundDevice(boundBaseline);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
  const firmware = await withOwnedSu68Device(hid, deadline, device,
    (opened, session) => readJ2w68VersionOnOpenHidDevice(opened, session, { trace }));
  return { firmware };
}

// Read-only page CRC probe. It sends one CRC query per selector and no editing
// report. The values are opaque device-side checksums; see docs/PROTOCOL.md.
export async function readOwnedSu68PageCrcs(
  hid: LiveHid, signal: AbortSignal, boundBaseline?: LiveSnapshot, { trace }: { trace?: J2w68Trace } = {},
) {
  signal.throwIfAborted();
  const device = boundBaseline === undefined ? await untilAborted(requestSu68Device(hid), signal) : boundDevice(boundBaseline);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
  return withOwnedSu68Device(hid, deadline, device, async (opened, session) => {
    const values: { opcode: number; crc: number }[] = [];
    for (const opcode of j2w68PageCrcOpcodes) {
      values.push({ opcode, crc: await readJ2w68PageCrcOnOpenHidDevice(opened, opcode, session, { trace }) });
    }
    return values;
  });
}

export function invalidateOwnedSu68FpsSpeedPage(hid: LiveHid) {
  const lease = fpsSpeedLeases.get(hid);
  fpsSpeedLeases.delete(hid);
  lease?.lifetime.abort(new DOMException('The FPS speed preimage is no longer current.', 'AbortError'));
}

export function isBoundFpsSpeedDevice(hid: LiveHid, event: Event) {
  const device = fpsSpeedLeases.get(hid)?.device;
  return device !== undefined && device === (event as Event & { device?: LiveHidDevice }).device;
}

function bindFpsSpeedPage(lease: FpsSpeedLease, page: LivePage) {
  lease.lifetime.signal.throwIfAborted();
  const bytes = page.candidateFullBytes;
  if (page.selector === lightPageSelector && bytes && readFpsSpeed(bytes) !== null) {
    lease.binding = { page, preimage: Uint8Array.from(bytes) };
  }
}

export async function readOwnedSu68Layer1Macro(
  hid: LiveHid, signal: AbortSignal, boundBaseline?: LiveSnapshot, { trace }: { trace?: J2w68Trace } = {},
) {
  signal.throwIfAborted();
  invalidateOwnedSu68FpsSpeedPage(hid);
  const device = boundBaseline === undefined ? await untilAborted(requestSu68Device(hid), signal) : boundDevice(boundBaseline);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
  return withOwnedSu68Device(hid, deadline, device,
    (opened, session) => readJ2w68Layer1MacroOnOpenHidDevice(opened, session, { trace }));
}

// Read-only whole-page probe. It sends the stock page request and one HAND per
// fragment, and never an editing report.
export async function readOwnedSu68Page(
  hid: LiveHid, signal: AbortSignal, selector: number, boundBaseline?: LiveSnapshot,
  { trace }: { trace?: J2w68Trace } = {},
) {
  signal.throwIfAborted();
  invalidateOwnedSu68FpsSpeedPage(hid);
  const lease: FpsSpeedLease | undefined = selector === lightPageSelector ? { lifetime: new AbortController() } : undefined;
  const readSignal = lease ? AbortSignal.any([signal, lease.lifetime.signal]) : signal;
  if (lease) fpsSpeedLeases.set(hid, lease);
  try {
    const device = boundBaseline === undefined ? await untilAborted(requestSu68Device(hid), readSignal) : boundDevice(boundBaseline);
    if (lease) {
      lease.device = device;
      hid.addEventListener('disconnect', event => {
        if (isBoundFpsSpeedDevice(hid, event)) invalidateOwnedSu68FpsSpeedPage(hid);
      }, { signal: lease.lifetime.signal });
    }
    const deadline = AbortSignal.any([readSignal, AbortSignal.timeout(60_000)]);
    const page = await withOwnedSu68Device(hid, deadline, device, (opened, session) =>
      readJ2w68PageOnOpenHidDevice(opened, selector, session, { trace })).catch(failure => {
      if (readSignal.aborted) throw failure;
      throw new Error(`Page 0x${selector.toString(16)} did not answer within 60 s; this device may not expose it.`);
    });
    if (selector === lightingZonePageSelector) lightingZoneDevices.set(page, device);
    if (lease) bindFpsSpeedPage(lease, page);
    return page;
  } finally {
    if (lease && !lease.binding && fpsSpeedLeases.get(hid) === lease) invalidateOwnedSu68FpsSpeedPage(hid);
  }
}

// One owned session covers DEV_INIT checks around Programming selection and
// the record write with page readback. The device only writes to the live table.
export async function remapOwnedSu68Binding(
  hid: LiveHid, signal: AbortSignal, binding: RemapBinding, boundBaseline?: LiveSnapshot,
  { trace, layer }: { trace?: J2w68Trace; layer?: J2w68Layer } = {},
) {
  signal.throwIfAborted();
  const device = boundBaseline === undefined ? await untilAborted(requestSu68Device(hid), signal) : boundDevice(boundBaseline);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
  return withOwnedSu68Device(hid, deadline, device, (opened, session) =>
    remapJ2w68BindingOnOpenHidDevice(opened, binding, session, { trace, layer }));
}

// Select a Programming layer with an exact active-M1 DEV_INIT preimage and
// readback on the same device. This is not a magnetic-bank switch.
export async function selectOwnedSu68Layer(
  hid: LiveHid, signal: AbortSignal, layer: J2w68Layer, boundBaseline?: LiveSnapshot,
  { trace }: { trace?: J2w68Trace } = {},
) {
  signal.throwIfAborted();
  const device = boundBaseline === undefined ? await untilAborted(requestSu68Device(hid), signal) : boundDevice(boundBaseline);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
  return withOwnedSu68Device(hid, deadline, device, (opened, session) =>
    selectJ2w68LayerOnOpenHidDevice(opened, layer, session, { trace }));
}

// Applying a backlight preset is one bare frame verified against both lighting pages.
export async function setOwnedSu68Light(
  hid: LiveHid, signal: AbortSignal, index: number, boundBaseline?: LiveSnapshot,
  { trace }: { trace?: J2w68Trace } = {},
) {
  invalidateOwnedSu68FpsSpeedPage(hid);
  signal.throwIfAborted();
  const device = boundBaseline === undefined ? await untilAborted(requestSu68Device(hid), signal) : boundDevice(boundBaseline);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
  return withOwnedSu68Device(hid, deadline, device, (opened, session) =>
    writeJ2w68LightOnOpenHidDevice(opened, index, session, { trace }));
}

export async function writeOwnedSu68FpsSpeed(
  hid: LiveHid, signal: AbortSignal, speed: FpsSpeed, page: LivePage,
  { trace, boundBaseline }: { trace?: J2w68Trace; boundBaseline?: LiveSnapshot } = {},
) {
  signal.throwIfAborted();
  const lease = fpsSpeedLeases.get(hid);
  const binding = lease?.binding;
  const device = lease?.device;
  if (!lease || !binding || !device || binding.page !== page || page.selector !== lightPageSelector
      || (boundBaseline !== undefined && snapshotDevices.get(boundBaseline) !== device)) {
    throw new Error('Read page 0x6 on the target device first. No write was sent.');
  }
  // Consume authorization before I/O, and only replace it with exact readback.
  lease.binding = undefined;
  try {
    const bytes = page.candidateFullBytes;
    if (!bytes || bytes.length !== binding.preimage.length || !bytes.every((value, index) => value === binding.preimage[index])) {
      throw new Error('The bound FPS page has changed. Reread page 0x6. No write was sent.');
    }
    const current = readFpsSpeed(binding.preimage);
    if (current === null || (speed !== 10000 && speed !== 10426) || speed === current) {
      throw new Error('Only the other measured FPS speed is allowed. No write was sent.');
    }
    const deadline = AbortSignal.any([signal, lease.lifetime.signal, AbortSignal.timeout(60_000)]);
    const result = await withOwnedSu68Device(hid, deadline, device, (opened, session) =>
      writeJ2w68FpsSpeedOnOpenHidDevice(opened, speed, session, { trace, expectedPreimage: binding.preimage }));
    bindFpsSpeedPage(lease, result.page);
    return result;
  } finally {
    if (!lease.binding && fpsSpeedLeases.get(hid) === lease) invalidateOwnedSu68FpsSpeedPage(hid);
  }
}

export function isBoundLightingDevice(page: LivePage, event: Event) {
  const device = lightingZoneDevices.get(page);
  return device !== undefined && device === (event as Event & { device?: LiveHidDevice }).device;
}

// Both page 0x11 writes require the actual same-device page, not the UI's
// projection. Transport compares its exact bytes again before sending a frame.
async function writeBoundLightingPage<T extends { page: LivePage }>(
  hid: LiveHid, signal: AbortSignal, page: LivePage,
  write: (device: OpenDevice, session: AbortSignal, expectedPreimage: Uint8Array) => Promise<T>,
) {
  signal.throwIfAborted();
  const device = lightingZoneDevices.get(page);
  if (!device) throw new Error('Read lighting zones on the target device first. No write was sent.');
  const preimage = page.candidateFullBytes;
  if (!preimage) throw new Error('The bound lighting page has no exact preimage; reread lighting zones. No write was sent.');
  invalidateOwnedSu68FpsSpeedPage(hid);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
  const result = await withOwnedSu68Device(hid, deadline, device, (opened, session) =>
    write(opened, session, preimage));
  lightingZoneDevices.set(result.page, device);
  return result;
}

export function writeOwnedSu68LightingZone(
  hid: LiveHid, signal: AbortSignal, zone: LightingZone, enabled: boolean, page: LivePage,
  { trace }: { trace?: J2w68Trace } = {},
) {
  return writeBoundLightingPage(hid, signal, page, (opened, session, expectedPreimage) =>
    writeJ2w68LightingZoneOnOpenHidDevice(opened, zone, enabled, session, { trace, expectedPreimage }));
}

export function writeOwnedSu68BacklightBrightness(
  hid: LiveHid, signal: AbortSignal, brightness: BacklightBrightness, page: LivePage,
  { trace }: { trace?: J2w68Trace } = {},
) {
  return writeBoundLightingPage(hid, signal, page, (opened, session, expectedPreimage) =>
    writeJ2w68BacklightBrightnessOnOpenHidDevice(opened, brightness, session, { trace, expectedPreimage }));
}

// A DKS assignment or clear is the same session with a command-type record, and is
// judged by the page's command byte. The trigger itself is never serialised, so an
// assignment cannot be read back or undone from this client except by clearing it.
export async function setOwnedSu68Dks(
  hid: LiveHid, signal: AbortSignal, request: DksAssignment | DksClear, boundBaseline?: LiveSnapshot,
  { trace }: { trace?: J2w68Trace } = {},
) {
  signal.throwIfAborted();
  const device = boundBaseline === undefined ? await untilAborted(requestSu68Device(hid), signal) : boundDevice(boundBaseline);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
  return withOwnedSu68Device(hid, deadline, device, (opened, session) =>
    writeJ2w68DksOnOpenHidDevice(opened, request, session, { trace }));
}

// The counter-strafe segment is an immediate global mode with a serialised
// result, so this client can set it and read the outcome back in one session.
export async function setOwnedSu68Mode(
  hid: LiveHid, signal: AbortSignal, mode: CounterStrakeMode, boundBaseline?: LiveSnapshot,
  { trace }: { trace?: J2w68Trace } = {},
) {
  signal.throwIfAborted();
  const device = boundBaseline === undefined ? await untilAborted(requestSu68Device(hid), signal) : boundDevice(boundBaseline);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
  return withOwnedSu68Device(hid, deadline, device, (opened, session) =>
    writeJ2w68ModeOnOpenHidDevice(opened, mode, session, { trace }));
}

// FN and media are the same one-record session as DKS, confirmed by the values
// the write leaves in the per-key type byte and media payload.
export async function setOwnedSu68Type(
  hid: LiveHid, signal: AbortSignal, request: FnAssignment | MediaAssignment, kind: 'fn' | 'media',
  boundBaseline?: LiveSnapshot, { trace }: { trace?: J2w68Trace } = {},
) {
  signal.throwIfAborted();
  const device = boundBaseline === undefined ? await untilAborted(requestSu68Device(hid), signal) : boundDevice(boundBaseline);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
  return withOwnedSu68Device(hid, deadline, device, (opened, session) =>
    writeJ2w68TypeOnOpenHidDevice(opened, request, kind, session, { trace }));
}

function sameBytes(a: Uint8Array, b: Uint8Array) {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}
function sameRecords(a: MagneticRecord[], b: MagneticRecord[]) {
  return a.length === b.length && a.every((record, i) =>
    (Object.keys(record) as (keyof MagneticRecord)[]).every(key => record[key] === b[i][key]));
}

export function isSu68SnapshotRestored(snapshot: LiveSnapshot, baseline: LiveSnapshot) {
  const device = snapshotDevices.get(baseline);
  return device !== undefined && snapshotDevices.get(snapshot) === device
    && baseline.bank === 1 && snapshot.bank === 1
    && baseline.activeMagneticLayer === 0 && snapshot.activeMagneticLayer === 0
    && sameBytes(snapshot.rawBank, baseline.rawBank);
}

export async function applyOwnedSu68Edit(
  hid: LiveHid, baseline: LiveSnapshot, updated: MagneticRecord, signal: AbortSignal,
) {
  encodeJ2w68KeyEdit(0, updated); // Validate before any device access.
  const original = baseline.records.find(r => r.row === updated.row && r.column === updated.column);
  if (!original || baseline.bank !== 1 || baseline.activeMagneticLayer !== 0) {
    throw new Error('Only the active M1 bank is supported.');
  }
  if (sameRecords([original], [updated])) throw new Error('The selected record has not changed.');
  encodeJ2w68KeyEdit(0, original);
  signal.throwIfAborted();
  const device = boundDevice(baseline);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(25_000)]);
  let attempted = false;
  let failedEdit: { error: unknown; recovery: AbortSignal } | undefined;
  const matchesBaseline = (snapshot: LiveSnapshot) =>
    snapshot.activeMagneticLayer === 0 && sameRecords(snapshot.records, baseline.records)
    && sameBytes(snapshot.rawBank, baseline.rawBank);

  try {
    const snapshot = await withOwnedSu68Device(hid, deadline, device, async (opened, session) => {
      const fresh = await readJ2w68M1OnOpenHidDevice(opened, session);
      if (!matchesBaseline(fresh)) throw new Error('Device state changed. Read a fresh snapshot before applying.');
      const expected = fresh.records.map(r => r.row === updated.row && r.column === updated.column ? updated : r);
      const expectedBytes = fresh.rawBank.slice();
      const at = (updated.row * 15 + updated.column) * 14;
      expectedBytes[at] = updated.rtFlag;
      const packed = new DataView(expectedBytes.buffer);
      [updated.rtHead, updated.rtPress, updated.rtRelease, updated.fixedPress, updated.fixedRelease, updated.fixedDead]
        .forEach((value, i) => packed.setUint16(at + 2 + i * 2, value, true));
      await writeJ2w68KeyOnOpenHidDevice(opened, updated, session, () => { attempted = true; });
      const verified = await readJ2w68M1OnOpenHidDevice(opened, session);
      if (verified.activeMagneticLayer !== 0 || !sameRecords(verified.records, expected)
        || !sameBytes(verified.rawBank, expectedBytes)) {
        throw new Error('The edited record did not read back exactly, or another record changed.');
      }
      return verified;
    }, error => {
      if (!attempted) return;
      failedEdit = { error, recovery: AbortSignal.timeout(15_000) };
      return failedEdit.recovery;
    });
    snapshotDevices.set(snapshot, device);
    return { snapshot, original };
  } catch (failure) {
    if (!attempted) throw failure;
    // A changed error means the owned forward session did not close cleanly.
    // Its background cleanup never schedules recovery or any further reports.
    if (!failedEdit || failure !== failedEdit.error) {
      throw new Su68RecoveryRequiredError(baseline, failure, new Error('Automatic restoration was not safe after session interruption or cleanup failure.'));
    }
    try {
      await withOwnedSu68Device(hid, failedEdit.recovery, device, async (opened, session) => {
        const fresh = await readJ2w68M1OnOpenHidDevice(opened, session);
        if (fresh.activeMagneticLayer !== 0) throw new Error('Active layer is not M1; no restoration report was sent.');
        if (matchesBaseline(fresh)) return;
        await writeJ2w68KeyOnOpenHidDevice(opened, original, session);
        const restored = await readJ2w68M1OnOpenHidDevice(opened, session);
        if (!matchesBaseline(restored)) throw new Error('Restoration did not reproduce the original bank bytes.');
      });
    } catch (restoreFailure) {
      throw new Su68RecoveryRequiredError(baseline, failure, restoreFailure);
    }
    throw new Error(`Edit failed; original bank restored and verified. ${String(failure)}`, { cause: failure });
  }
}

const m2SpaceHeadFields = {
  rtFlag: 1, rtPress: 320, rtRelease: 260,
  fixedPress: 180, fixedRelease: 30, fixedDead: 0,
} as const;

// The stock-observed active-M2 SPACE (4,5) record differs between its two
// witnessed states only in rtHead. Every other field is fixed.
function isM2SpaceHeadRecord(record: MagneticRecord) {
  return (Object.keys(m2SpaceHeadFields) as (keyof typeof m2SpaceHeadFields)[])
    .every(key => record[key] === m2SpaceHeadFields[key])
    && (record.rtHead === 149 || record.rtHead === 150);
}

export type M2SpaceHeadTarget = 149 | 150;
type M2SpaceSnapshot = Pick<LiveSnapshot, 'bank' | 'activeMagneticLayer'> & { records: readonly MagneticRecord[] };

export function m2SpaceHeadTarget(snapshot: M2SpaceSnapshot | null): M2SpaceHeadTarget | null {
  if (!snapshot || snapshot.bank !== 2 || snapshot.activeMagneticLayer !== 1) return null;
  const record = snapshot.records.find(({ row, column }) => row === 4 && column === 5);
  if (!record || !isM2SpaceHeadRecord(record)) return null;
  return record.rtHead === 149 ? 150 : 149;
}

// Cross exactly the two witnessed active-M2 SPACE (4,5) records. The baseline
// must be the other state, the fresh bank must match it byte for byte, and one
// direct layer-1 report is bracketed by complete DEV_INIT and all three banks.
// There is no selector, M3 write, or automatic restoration attempt.
export async function applyOwnedSu68M2SpaceHead(
  hid: LiveHid, baseline: LiveSnapshot, target: M2SpaceHeadTarget, signal: AbortSignal,
): Promise<LiveSnapshot> {
  signal.throwIfAborted();
  if (target !== 149 && target !== 150) throw new RangeError('Invalid M2 SPACE head');
  if (baseline.bank !== 2 || baseline.activeMagneticLayer !== 1) {
    throw new Error('Only the active M2 bank is supported.');
  }
  const original = baseline.records.find(r => r.row === 4 && r.column === 5);
  if (!original || !isM2SpaceHeadRecord(original)) {
    throw new Error('The M2 SPACE (4,5) record is not one of the two witnessed states; no report was sent.');
  }
  if (original.rtHead === target) {
    throw new Error('The M2 SPACE (4,5) record already has the requested head; no report was sent.');
  }
  const device = boundDevice(baseline);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(25_000)]);
  let attempted = false;

  try {
    const snapshot = await withOwnedSu68Device(hid, deadline, device, async (opened, session) => {
      const before = await readJ2w68MagneticStateOnOpenHidDevice(opened, session);
      const fresh = before.banks[1].rawBank;
      const space = decodeJ2w68BankBytes(fresh)[4 * 15 + 5];
      // The raw bank is authoritative; the opaque CRC is allowed to differ.
      if (before.configuration[2] > 2 || before.configuration[11] !== 1 ||
          !sameBytes(fresh, baseline.rawBank) || !isM2SpaceHeadRecord(space) || space.rtHead === target) {
        throw new Error('Device state changed. Read a fresh snapshot before applying.');
      }
      const expectedBytes = fresh.slice();
      const at = (4 * 15 + 5) * j2w68MagneticRecordBytes;
      new DataView(expectedBytes.buffer).setUint16(at + 2, target, true);
      await writeJ2w68KeyOnOpenHidDevice(opened, { ...space, rtHead: target }, session, () => { attempted = true; }, 1);
      const after = await readJ2w68MagneticStateOnOpenHidDevice(opened, session);
      const { crc, rawBank } = after.banks[1];
      if (!sameBytes(rawBank, expectedBytes)) throw new Error('The M2 bank did not read back exactly.');
      if (!sameBytes(after.configuration, before.configuration)) throw new Error('DEV_INIT changed during the M2 edit.');
      for (const index of [0, 2]) {
        if (!sameBytes(after.banks[index].rawBank, before.banks[index].rawBank)) {
          throw new Error(`Non-target magnetic bank M${index + 1} changed during the M2 edit.`);
        }
      }
      return { bank: 2 as const, crc, rawBank, activeMagneticLayer: after.configuration[11], records: decodeJ2w68BankBytes(rawBank) };
    });
    snapshotDevices.set(snapshot, device);
    return snapshot;
  } catch (failure) {
    if (!attempted) throw failure;
    throw new Error('The M2 write was not confirmed; settings may have changed and nothing was restored.', { cause: failure });
  }
}

const stockMatrixPositions = new Set(su68Matrix.map(({ row, column }) => `${row},${column}`));

// Apply one magnetic field to several verified stock matrix records. Every
// selected record keeps its other fields, the whole selection is checked before
// the first report, and each hop is the existing single-key transaction against
// the prior verified snapshot on the same tracked device.
export async function applyOwnedSu68MagneticBatch(
  hid: LiveHid, baseline: LiveSnapshot, positions: readonly Su68BatchPosition[],
  change: Su68BatchChange, signal: AbortSignal,
): Promise<{ snapshot: LiveSnapshot; applied: readonly Su68BatchPosition[]; skipped: number }> {
  signal.throwIfAborted();
  if (positions.length === 0) throw new Error('Select at least one stock matrix position.');
  const { field, value } = change;
  switch (field) {
    case 'fixedPress':
      if (!Number.isInteger(value) || value < 0 || value > 0xffff) throw new RangeError('Invalid fixed press value');
      break;
    case 'rtHead':
    case 'rtPress':
    case 'rtRelease':
      if (!Number.isInteger(value) || value < 0 || value > 0xffff) throw new RangeError(`Invalid RT threshold value (${field})`);
      break;
    case 'rtFlag':
      if (value !== 0 && value !== 1) throw new RangeError('Invalid RT flag value');
      break;
    default:
      throw new RangeError('Invalid magnetic batch field');
  }
  boundDevice(baseline);
  if (baseline.bank !== 1 || baseline.activeMagneticLayer !== 0) {
    throw new Error('Only the active M1 bank is supported.');
  }

  const seen = new Set<string>();
  for (const { row, column } of positions) {
    const position = `${row},${column}`;
    if (seen.has(position)) throw new Error(`Duplicate matrix position ${position}.`);
    seen.add(position);
    if (!stockMatrixPositions.has(position)) throw new Error(`Matrix position ${position} is not in the stock layout.`);
  }

  const work: BatchOutcome[] = [];
  const outcomes: BatchOutcome[] = [];
  for (const { row, column } of positions) {
    const record = baseline.records.find(r => r.row === row && r.column === column);
    if (!record) throw new Error(`Matrix position ${row},${column} is missing from the snapshot.`);
    if (record.rtFlag !== 0 && record.rtFlag !== 1) {
      throw new Error(`Matrix position ${row},${column} has an unsupported RT flag.`);
    }
    encodeJ2w68KeyEdit(0, record); // Validate the preimage needed for restoration.
    const outcome: BatchOutcome = { row, column, state: record[field] === value ? 'skipped' : 'not-attempted' };
    outcomes.push(outcome);
    if (outcome.state !== 'skipped') work.push(outcome);
  }
  const skipped = positions.length - work.length;
  if (work.length === 0) return { snapshot: baseline, applied: [], skipped };

  let current: LiveSnapshot = baseline;
  const applied: Su68BatchPosition[] = [];
  for (const position of work) {
    try {
      const record = current.records.find(r => r.row === position.row && r.column === position.column);
      if (!record) throw new Error(`Matrix position ${position.row},${position.column} is missing from the verified snapshot.`);
      const result = await applyOwnedSu68Edit(hid, current, { ...record, [field]: value }, signal);
      current = result.snapshot;
      position.state = 'verified';
      applied.push({ row: position.row, column: position.column });
    } catch (failure) {
      position.state = 'stopped';
      throw new Su68BatchEditError(baseline, current, outcomes, failure);
    }
  }
  return { snapshot: current, applied, skipped };
}
