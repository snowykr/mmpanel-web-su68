import { readJ2w68M1OnOpenHidDevice, readJ2w68PageCrcOnOpenHidDevice, readJ2w68PageOnOpenHidDevice, readJ2w68VersionOnOpenHidDevice, remapJ2w68BindingOnOpenHidDevice, selectJ2w68LayerOnOpenHidDevice, writeJ2w68DksOnOpenHidDevice, writeJ2w68LightOnOpenHidDevice, writeJ2w68ModeOnOpenHidDevice, writeJ2w68TypeOnOpenHidDevice } from '../../tools/read_j2w68_webhid.ts';
import type { CounterStrakeMode, DksAssignment, DksClear, FnAssignment, J2w68Layer, MediaAssignment, RemapBinding } from '../../tools/encode_j2w68_remap.ts';
import { j2w68PageCrcOpcodes } from '../../tools/decode_j2w68.ts';
import type { J2w68Bank, J2w68Trace } from '../../tools/read_j2w68.ts';
import { encodeJ2w68KeyEdit } from '../../tools/encode_j2w68_edit.ts';
import { writeJ2w68KeyOnOpenHidDevice } from '../../tools/write_j2w68_webhid.ts';
import { requestSu68Device, type HidChooser, type HidDeviceMetadata } from './hidIdentity.ts';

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
  const device = boundBaseline === undefined ? await untilAborted(requestSu68Device(hid), signal) : boundDevice(boundBaseline);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
  const snapshot = await withOwnedSu68Device(hid, deadline, device,
    (opened, session) => readJ2w68M1OnOpenHidDevice(opened, session, { bank, trace }));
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

// Read-only whole-page probe. It sends the stock page request and one HAND per
// fragment, and never an editing report.
export async function readOwnedSu68Page(
  hid: LiveHid, signal: AbortSignal, selector: number, boundBaseline?: LiveSnapshot,
  { trace }: { trace?: J2w68Trace } = {},
) {
  signal.throwIfAborted();
  const device = boundBaseline === undefined ? await untilAborted(requestSu68Device(hid), signal) : boundDevice(boundBaseline);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
  try {
    return await withOwnedSu68Device(hid, deadline, device, (opened, session) =>
      readJ2w68PageOnOpenHidDevice(opened, selector, session, { trace }));
  } catch (failure) {
    if (signal.aborted) throw failure;
    throw new Error(`Page 0x${selector.toString(16)} did not answer within 60 s; this device may not expose it.`);
  }
}

// A remap save writes one record into the page of the selected layer and is judged
// only by re-reading that page, so this owns the device for one session. The layer
// frame goes out first because the device only writes into the live table.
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

// Layer selection on its own. It cannot be confirmed by a read, so callers use it
// only as the first step of a write that the layer's own page then verifies.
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

// Applying a backlight preset is one bare frame and is judged on page 0x06.
export async function setOwnedSu68Light(
  hid: LiveHid, signal: AbortSignal, index: number, boundBaseline?: LiveSnapshot,
  { trace }: { trace?: J2w68Trace } = {},
) {
  signal.throwIfAborted();
  const device = boundBaseline === undefined ? await untilAborted(requestSu68Device(hid), signal) : boundDevice(boundBaseline);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
  return withOwnedSu68Device(hid, deadline, device, (opened, session) =>
    writeJ2w68LightOnOpenHidDevice(opened, index, session, { trace }));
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
