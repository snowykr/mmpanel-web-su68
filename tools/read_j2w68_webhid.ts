import { readJ2w68Layer1Macro, readJ2w68M1, readJ2w68MagneticState, readJ2w68Page, readJ2w68PageCrc, readJ2w68Version, type J2w68Trace, type J2w68Bank } from './read_j2w68.ts';
import { decodeJ2w68Input, encodeJ2w68PageRead, type J2w68PageCrcOpcode } from './decode_j2w68.ts';

interface OpenHidDevice extends EventTarget {
  readonly opened: boolean;
  sendReport(reportId: number, data: Uint8Array<ArrayBuffer>): Promise<void>;
}

interface InputReport extends Event {
  reportId: number;
  data: DataView;
}

type SessionOptions = { trace?: J2w68Trace };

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

const layer1MacroRequest = encodeJ2w68PageRead(0x03);
// Captured immediately before the first 0x03 fragment after USB reconnect.
// This exact input is not a fragment, a receipt, or a reason to send HAND.
const layer1MacroInterleave = Uint8Array.of(
  0, 0xfe, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0,
);

// Buffer a single reply even during send(). Strict readers abort on duplicate
// or unpaced reports; the layer-1 macro read handles only its captured interleave.
async function withReportChannel<T>(
  device: OpenHidDevice, signal: AbortSignal | undefined,
  run: (transport: Parameters<typeof readJ2w68M1>[0], session: AbortSignal) => Promise<T>,
  { tolerateUnsolicited = false, macroSequence }: { tolerateUnsolicited?: boolean; macroSequence?: SessionOptions } = {},
) {
  if (!device.opened) throw new Error('The SU68 settings interface is not open');
  const overflow = new AbortController();
  const session = signal ? AbortSignal.any([signal, overflow.signal]) : overflow.signal;
  let expectingReply = false;
  let awaitingMacroFirstFragment = false;
  let sawMacroInterleave = false;
  let next: { reportId: number; data: DataView } | undefined;
  let waiter: ((frame: NonNullable<typeof next>) => void) | undefined;
  const onReport = (event: Event) => {
    if (session.aborted) return;
    if (!expectingReply) {
      // A write session answers with status frames the caller does not consume.
      if (tolerateUnsolicited) return;
      overflow.abort(new Error('Unexpected or duplicate SU68 input report'));
      return;
    }
    const { reportId, data } = event as InputReport;
    if (!(data instanceof DataView)) {
      overflow.abort(new Error('Missing WebHID input report data'));
      return;
    }
    if (awaitingMacroFirstFragment && !sawMacroInterleave && reportId === layer1MacroRequest.reportId &&
        data.byteLength === layer1MacroInterleave.length && sameBytes(decodeJ2w68Input(reportId, data), layer1MacroInterleave)) {
      sawMacroInterleave = true;
      try { macroSequence?.trace?.('rx', new Uint8Array(data.buffer, data.byteOffset, data.byteLength)); }
      catch (failure) { overflow.abort(failure); }
      return;
    }
    awaitingMacroFirstFragment = false;
    expectingReply = false;
    if (waiter) waiter({ reportId, data });
    else if (next) { if (!tolerateUnsolicited) overflow.abort(new Error('Unexpected burst of SU68 input reports')); }
    else next = { reportId, data };
  };
  device.addEventListener('inputreport', onReport);
  try {
    return await run({
      async send(reportId, data, deadline, expectsReply) {
        deadline.throwIfAborted();
        if (next || waiter || expectingReply) throw new Error('Previous SU68 reply has not been consumed');
        expectingReply = expectsReply;
        awaitingMacroFirstFragment = macroSequence !== undefined && expectsReply &&
          reportId === layer1MacroRequest.reportId && sameBytes(data, layer1MacroRequest.data);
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

export async function readJ2w68MagneticStateOnOpenHidDevice(device: OpenHidDevice, signal?: AbortSignal) {
  return withReportChannel(device, signal, (transport, session) =>
    readJ2w68MagneticState(transport, { signal: session, randomTail: () => crypto.getRandomValues(new Uint8Array(19)) }));
}

// Read-only page CRC query. Exactly one request and one reply per call and it
// never sends an editing report.
export async function readJ2w68PageCrcOnOpenHidDevice(
  device: OpenHidDevice, opcode: J2w68PageCrcOpcode, signal?: AbortSignal, { trace }: SessionOptions = {},
) {
  return withReportChannel(device, signal, (transport, session) =>
    readJ2w68PageCrc(transport, opcode, { signal: session, trace }));
}

function sameBytes(first: Uint8Array, second: Uint8Array) {
  if (first.byteLength !== second.byteLength) return false;
  for (let index = 0; index < first.byteLength; index++) if (first[index] !== second[index]) return false;
  return true;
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

export async function readJ2w68Layer1MacroOnOpenHidDevice(
  device: OpenHidDevice, signal?: AbortSignal, { trace }: SessionOptions = {},
) {
  return withReportChannel(device, signal, (transport, session) =>
    readJ2w68Layer1Macro(transport, {
      signal: session, trace, randomTail: () => crypto.getRandomValues(new Uint8Array(19)),
    }), { macroSequence: { trace } });
}

// Read-only device information query. It sends exactly one request and
// consumes exactly one reply.
export async function readJ2w68VersionOnOpenHidDevice(
  device: OpenHidDevice, signal?: AbortSignal, { trace }: SessionOptions = {},
) {
  return withReportChannel(device, signal, (transport, session) =>
    readJ2w68Version(transport, { signal: session, trace }));
}
