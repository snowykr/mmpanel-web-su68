import { decodeJ2w68Input, matchesJ2w68Type1Receipt } from './decode_j2w68.ts';
import { encodeJ2w68KeyEdit } from './encode_j2w68_edit.ts';
import type { J2w68Transport } from './read_j2w68.ts';

type Record = Parameters<typeof encodeJ2w68KeyEdit>[1];
type Reply = Awaited<ReturnType<J2w68Transport['receive']>>;

export async function writeJ2w68KeyOnOpenHidDevice(
  device: EventTarget & { readonly opened: boolean; sendReport(id: number, data: Uint8Array<ArrayBuffer>): Promise<void> },
  record: Record, signal: AbortSignal, onSend?: () => void, layer: 0 | 1 = 0,
) {
  const frame = encodeJ2w68KeyEdit(layer, record);
  if (!device.opened) throw new Error('The SU68 settings interface is not open');
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(2000)]);
  deadline.throwIfAborted();
  let onInput: (event: Event) => void;
  let onAbort: () => void;
  let rejectFailure: (reason: unknown) => void;
  const failure = new Promise<never>((_, reject) => {
    rejectFailure = reject;
    onAbort = () => reject(deadline.reason);
    deadline.addEventListener('abort', onAbort, { once: true });
  });
  let sentOutput = false;
  let acknowledged = false;
  let rejectedInput = false;
  const acknowledgement = new Promise<void>(resolve => {
    onInput = event => {
      try {
        if (!sentOutput) throw new Error('Unexpected acknowledgement before SU68 key edit');
        if (acknowledged) throw new Error('Duplicate acknowledgement for SU68 key edit');
        const { reportId, data } = event as Event & Reply;
        const logical = decodeJ2w68Input(reportId, data);
        // Acceptance is a receipt only; success still requires full readback.
        if (!matchesJ2w68Type1Receipt(layer, logical)) throw new Error('Unexpected acknowledgement for SU68 key edit');
        acknowledged = true;
        resolve();
      } catch (failure) {
        rejectedInput = true;
        rejectFailure(failure);
      }
    };
    device.addEventListener('inputreport', onInput);
  });
  try {
    const sent = Promise.resolve().then(() => {
      const data = Uint8Array.from(frame.data);
      deadline.throwIfAborted();
      if (rejectedInput) return;
      sentOutput = true;
      onSend?.(); // Notification at invocation, not when the microtask is queued.
      return device.sendReport(frame.reportId, data);
    });
    await Promise.race([Promise.all([sent, acknowledgement]), failure]);
    deadline.throwIfAborted();
  } finally {
    device.removeEventListener('inputreport', onInput!);
    deadline.removeEventListener('abort', onAbort!);
  }
}
