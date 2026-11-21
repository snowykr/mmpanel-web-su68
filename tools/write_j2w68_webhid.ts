import { decodeJ2w68Input } from './decode_j2w68.ts';
import { encodeJ2w68KeyEdit } from './encode_j2w68_edit.ts';
import type { J2w68Transport } from './read_j2w68.ts';

// Captured after every tested type-1 edit/restoration on firmware 1.5.7.
// These are receipts only: acceptance proves the device reported the write,
// not that it took effect. Success still requires a full bank readback.
// Interpret only their exact identities; their individual fields remain unknown.
// Layer-0 (M1) reports accept only these two 0xc9 shapes.
const keyEditAcks = [
  Uint8Array.from([
    0x00, 0xc9, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x00, 0xff, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  ]),
  // Second exact shape, emitted twice by firmware 1.5.7 after a known type-1
  // apply and its restore. Full readback confirmed both writes.
  Uint8Array.from([
    0x00, 0xc9, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x00, 0xff, 0x00, 0x00, 0x08, 0x01, 0x00, 0x19, 0x00,
  ]),
];
// Captured after the verified active-layer-1 M2 SPACE (4,5) writes. It is the
// same status frame as the second M1 shape with a 0xca status byte, so the two
// families stay separate: an M1 report never accepts this shape and the M2
// head edit never accepts a 0xc9 shape.
const m2SpaceHeadAcks = [
  Uint8Array.from([
    0x00, 0xca, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x00, 0xff, 0x00, 0x00, 0x08, 0x01, 0x00, 0x19, 0x00,
  ]),
];
type Record = Parameters<typeof encodeJ2w68KeyEdit>[1];
type Reply = Awaited<ReturnType<J2w68Transport['receive']>>;

export async function writeJ2w68KeyOnOpenHidDevice(
  device: EventTarget & { readonly opened: boolean; sendReport(id: number, data: Uint8Array<ArrayBuffer>): Promise<void> },
  record: Record, signal: AbortSignal, onSend?: () => void, layer: 0 | 1 = 0,
) {
  const frame = encodeJ2w68KeyEdit(layer, record);
  const acknowledgements = layer === 1 ? m2SpaceHeadAcks : keyEditAcks;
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
        const matchesAck = acknowledgements.some(ack =>
          logical.length === ack.length && ack.every((value, index) => logical[index] === value));
        if (!matchesAck) throw new Error('Unexpected acknowledgement for SU68 key edit');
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
