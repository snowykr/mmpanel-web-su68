import { readJ2w68M1, readJ2w68Page, readJ2w68PageCrc, readJ2w68Version, type J2w68Trace, type J2w68Bank } from './read_j2w68.ts';
import { encodeJ2w68RemapSession, isRemapBindingApplied, remapPageOffsets, type RemapBinding } from './encode_j2w68_remap.ts';
import type { J2w68PageCrcOpcode } from './decode_j2w68.ts';

interface OpenHidDevice extends EventTarget {
  readonly opened: boolean;
  sendReport(reportId: number, data: Uint8Array<ArrayBuffer>): Promise<void>;
}

interface InputReport extends Event {
  reportId: number;
  data: DataView;
}

type SessionOptions = { trace?: J2w68Trace };

// Page 0x13 holds the live remap table on firmware 1.5.7.
const remapPageSelector = 0x13;

function waitUntilAbortedOrDone<T>(signal: AbortSignal, operation: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    void Promise.resolve().then(() => {
      signal.throwIfAborted();
      return operation();
    }).then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

// One reply per request, buffered if it arrives while send() is in flight.
// Any duplicate or unpaced report aborts the whole session instead of being
// carried into a later request.
async function withReportChannel<T>(
  device: OpenHidDevice, signal: AbortSignal | undefined,
  run: (transport: Parameters<typeof readJ2w68M1>[0], session: AbortSignal) => Promise<T>,
) {
  if (!device.opened) throw new Error('The SU68 settings interface is not open');
  const overflow = new AbortController();
  const session = signal ? AbortSignal.any([signal, overflow.signal]) : overflow.signal;
  let expectingReply = false;
  let next: { reportId: number; data: DataView } | undefined;
  let waiter: ((frame: NonNullable<typeof next>) => void) | undefined;
  const onReport = (event: Event) => {
    if (session.aborted) return;
    if (!expectingReply) {
      overflow.abort(new Error('Unexpected or duplicate SU68 input report'));
      return;
    }
    expectingReply = false;
    const { reportId, data } = event as InputReport;
    if (!(data instanceof DataView)) {
      overflow.abort(new Error('Missing WebHID input report data'));
      return;
    }
    if (waiter) waiter({ reportId, data });
    else if (next) overflow.abort(new Error('Unexpected burst of SU68 input reports'));
    else next = { reportId, data };
  };
  device.addEventListener('inputreport', onReport);
  try {
    return await run({
      async send(reportId, data, deadline, expectsReply) {
        deadline.throwIfAborted();
        if (next || waiter || expectingReply) throw new Error('Previous SU68 reply has not been consumed');
        expectingReply = expectsReply;
        await waitUntilAbortedOrDone(deadline, () => device.sendReport(reportId, Uint8Array.from(data)));
      },
      async receive(deadline) {
        deadline.throwIfAborted();
        if (next) {
          const frame = next;
          next = undefined;
          return frame;
        }
        try {
          return await waitUntilAbortedOrDone(deadline, () => new Promise(resolve => {
            if (next) {
              const frame = next;
              next = undefined;
              resolve(frame);
            } else {
              waiter = frame => { waiter = undefined; resolve(frame); };
            }
          }));
        } finally {
          waiter = undefined;
        }
      },
    }, session);
  } finally {
    device.removeEventListener('inputreport', onReport);
  }
}

// The caller must select the verified MI_02 collection, own its open/close
// lifecycle, and abort on disconnect. Permission-only selection never invokes it.
export async function readJ2w68M1OnOpenHidDevice(
  device: OpenHidDevice, signal?: AbortSignal,
  { bank = 1, trace }: SessionOptions & { bank?: J2w68Bank } = {},
) {
  return withReportChannel(device, signal, (transport, session) =>
    readJ2w68M1(transport, {
      signal: session, bank, trace, randomTail: () => crypto.getRandomValues(new Uint8Array(19)),
    }));
}

// Read-only page CRC query. Exactly one request and one reply per call and it
// never sends an editing report.
export async function readJ2w68PageCrcOnOpenHidDevice(
  device: OpenHidDevice, opcode: J2w68PageCrcOpcode, signal?: AbortSignal, { trace }: SessionOptions = {},
) {
  return withReportChannel(device, signal, (transport, session) =>
    readJ2w68PageCrc(transport, opcode, { signal: session, trace }));
}

// A remap save is a three-frame session that the device answers with silence, so
// the only success check is re-reading page 0x13. The previous binding is captured
// first and restored once if the requested one does not land.
export async function remapJ2w68BindingOnOpenHidDevice(
  device: OpenHidDevice, binding: RemapBinding, signal?: AbortSignal, { trace }: SessionOptions = {},
) {
  return withReportChannel(device, signal, async (transport, session) => {
    const randomTail = () => crypto.getRandomValues(new Uint8Array(19));
    const before = await readJ2w68Page(transport, remapPageSelector, { signal: session, trace, randomTail });
    const offsets = remapPageOffsets(binding.keyIndex);
    const previous: RemapBinding = {
      keyIndex: binding.keyIndex, row: before.bytes[offsets.row], column: before.bytes[offsets.column],
      mode: before.bytes[offsets.row] === 0 && before.bytes[offsets.column] === 0 ? 0 : 1,
    };
    const send = async (frame: { reportId: number; data: Uint8Array<ArrayBuffer> }) => {
      trace?.('tx', frame.data);
      await transport.send(frame.reportId, frame.data, session, false);
    };
    for (const frame of encodeJ2w68RemapSession(binding)) await send(frame);
    const applied = await readJ2w68Page(transport, remapPageSelector, { signal: session, trace, randomTail });
    if (isRemapBindingApplied(applied.bytes, binding)) return { applied: true, restored: false, page: applied.bytes };
    for (const frame of encodeJ2w68RemapSession(previous)) await send(frame);
    const restored = await readJ2w68Page(transport, remapPageSelector, { signal: session, trace, randomTail });
    if (!isRemapBindingApplied(restored.bytes, previous)) {
      throw new Error('Remap write was not confirmed and the previous binding could not be restored');
    }
    return { applied: false, restored: true, page: restored.bytes };
  });
}

// Read-only whole-page query. One request, then one HAND-paced fragment per
// advertised fragment count. It never sends an editing report.
export async function readJ2w68PageOnOpenHidDevice(
  device: OpenHidDevice, selector: number, signal?: AbortSignal, { trace }: SessionOptions = {},
) {
  return withReportChannel(device, signal, (transport, session) =>
    readJ2w68Page(transport, selector, {
      signal: session, trace, randomTail: () => crypto.getRandomValues(new Uint8Array(19)),
    }));
}

// Read-only device information query. It sends exactly one request and
// consumes exactly one reply.
export async function readJ2w68VersionOnOpenHidDevice(
  device: OpenHidDevice, signal?: AbortSignal, { trace }: SessionOptions = {},
) {
  return withReportChannel(device, signal, (transport, session) =>
    readJ2w68Version(transport, { signal: session, trace }));
}
