import { readJ2w68M1 } from './read_j2w68.ts';

interface OpenHidDevice extends EventTarget {
  readonly opened: boolean;
  sendReport(reportId: number, data: Uint8Array<ArrayBuffer>): Promise<void>;
}

interface InputReport extends Event {
  reportId: number;
  data: DataView;
}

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

// The caller must select the verified MI_02 collection, own its open/close
// lifecycle, and abort on disconnect. Permission-only selection never invokes it.
export async function readJ2w68M1OnOpenHidDevice(device: OpenHidDevice, signal?: AbortSignal) {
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
    return await readJ2w68M1({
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
    }, { signal: session, randomTail: () => crypto.getRandomValues(new Uint8Array(19)) });
  } finally {
    device.removeEventListener('inputreport', onReport);
  }
}
