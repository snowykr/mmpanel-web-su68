import {
  assembleJ2w68Bank, decodeJ2w68Bank, decodeJ2w68Input, decodeJ2w68PageCrc, decodeJ2w68Version, encodeJ2w68Hand,
  encodeJ2w68PageCrcRead, encodeJ2w68PageRead, encodeJ2w68Read, encodeJ2w68Startup, j2w68BankFinalWireBytes,
  j2w68BankFragmentCount, j2w68ProgrammingPageProfile, j2w68ProgrammingPageSelectors, type J2w68PageCrcOpcode,
} from './decode_j2w68.ts';

export type J2w68Bank = 1 | 2 | 3;
const bankOpcodes = [0x19, 0x1a, 0x1b] as const;
const crcOpcodes = [0xc7, 0xc8, 0xc9] as const;
export type J2w68Trace = (direction: 'tx' | 'rx', wire: Uint8Array) => void;
type ReadOptions = { signal?: AbortSignal; trace?: J2w68Trace };

function readDeadline(signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(10_000);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

// The caller owns exclusive access and must buffer input even while send()
// is in flight. Both methods must settle on abort, and must never retry.
export interface J2w68Transport {
  send(reportId: number, data: Uint8Array, signal: AbortSignal, expectsReply: boolean): Promise<void>;
  receive(signal: AbortSignal): Promise<{ reportId: number; data: DataView }>;
}

const startup = [
  { opcode: 0x00, count: 1, finalLength: 4 },
  { opcode: 0x0f, count: 1, finalLength: 5 },
  { opcode: 0x01, count: 2, finalLength: 2 },
  { opcode: 0x11, count: 2, finalLength: 6 },
  { opcode: 0x18, count: 38, finalLength: 6 },
] as const;

// Read-only page CRC query. It sends no editing report, so it cannot change
// stored settings; the returned value is an opaque device-side checksum.
export async function readJ2w68PageCrc(
  transport: J2w68Transport, opcode: J2w68PageCrcOpcode, { signal, trace }: ReadOptions = {},
) {
  const deadline = readDeadline(signal);
  const request = encodeJ2w68PageCrcRead(opcode);
  trace?.('tx', request.data);
  await transport.send(request.reportId, request.data, deadline, true);
  deadline.throwIfAborted();
  const frame = await transport.receive(deadline);
  deadline.throwIfAborted();
  trace?.('rx', new Uint8Array(frame.data.buffer, frame.data.byteOffset, frame.data.byteLength));
  return decodeJ2w68PageCrc(decodeJ2w68Input(frame.reportId, frame.data), opcode);
}

// Captured transfers whose 20-byte reply payload holds more than the advertised
// fragment length. This is a read projection only; it does not authorize writes.
// Each profile retains all 12 payload bytes of a nonfinal fragment and the
// advertised bytes of the final one.
const candidateProfiles = new Map<number, { fragments: number; advertised: number }>([
  [0x01, { fragments: 2, advertised: 2 }],
  ...j2w68ProgrammingPageSelectors.map(selector => [selector, j2w68ProgrammingPageProfile] as const),
  [0x06, { fragments: 19, advertised: 2 }],
  [0x11, { fragments: 2, advertised: 6 }],
]);
const candidateFragmentBytes = 12;

// Read one whole configuration page. The fragment count is only known from the
// first reply, so pacing uses HAND frames exactly like the bank reader.
export async function readJ2w68Page(
  transport: J2w68Transport, selector: number,
  { signal, trace, randomTail }: ReadOptions & { randomTail: () => Uint8Array },
) {
  const deadline = readDeadline(signal);
  const request = encodeJ2w68PageRead(selector);
  trace?.('tx', request.data);
  await transport.send(request.reportId, request.data, deadline, true);
  const body: number[] = [];
  const profile = candidateProfiles.get(selector);
  let candidateFullBytes: Uint8Array | null = null;
  let total = 0;
  for (let index = 1; index <= Math.max(total, 1); index++) {
    deadline.throwIfAborted();
    const frame = await transport.receive(deadline);
    deadline.throwIfAborted();
    trace?.('rx', new Uint8Array(frame.data.buffer, frame.data.byteOffset, frame.data.byteLength));
    const logical = decodeJ2w68Input(frame.reportId, frame.data);
    if (logical[0] !== 0x08 || logical[1] !== 0 || logical[2] !== selector) {
      throw new RangeError(`Unexpected reply to page 0x${selector.toString(16)}`);
    }
    const receivedTotal = logical[3] | (logical[4] << 8);
    if (index === 1) {
      total = receivedTotal;
      if (total < 1) throw new RangeError('Empty page reply');
      if (total === profile?.fragments) {
        candidateFullBytes = new Uint8Array((total - 1) * candidateFragmentBytes + profile.advertised);
      }
    } else if (receivedTotal !== total) {
      throw new RangeError(`Unexpected page fragment count ${receivedTotal}; expected ${total}`);
    }
    const receivedIndex = logical[5] | (logical[6] << 8);
    if (receivedIndex !== index) throw new RangeError(`Unexpected page fragment ${receivedIndex}/${total}`);
    const length = logical[7];
    if (length < 1 || length > candidateFragmentBytes) {
      throw new RangeError(`Invalid page fragment length ${length}`);
    }
    for (let offset = 0; offset < length; offset++) body.push(logical[8 + offset]);
    if (candidateFullBytes) {
      if (length !== profile?.advertised) candidateFullBytes = null;
      else {
        const retained = index === total ? length : candidateFragmentBytes;
        candidateFullBytes.set(logical.subarray(8, 8 + retained), (index - 1) * candidateFragmentBytes);
      }
    }
    const hand = encodeJ2w68Hand(randomTail());
    await transport.send(hand.reportId, hand.data, deadline, index < total);
  }
  return { selector, fragments: total, bytes: Uint8Array.from(body), candidateFullBytes };
}

// Observed prefix on firmware 1.5.7, ending after the first magnetic bank.
// No live transport is provided here. The initial handle must have no stale reports.
export async function readJ2w68M1(
  transport: J2w68Transport,
  { signal, randomTail, bank = 1, trace }: ReadOptions & { randomTail: () => Uint8Array; bank?: J2w68Bank },
) {
  const bankOpcode = bankOpcodes[bank - 1];
  const crcOpcode = crcOpcodes[bank - 1];
  if (bankOpcode === undefined || crcOpcode === undefined) throw new RangeError('Unknown magnetic configuration bank');
  const deadline = readDeadline(signal);
  async function send(frame: { reportId: number; data: Uint8Array }, expectsReply: boolean) {
    deadline.throwIfAborted();
    trace?.('tx', frame.data);
    await transport.send(frame.reportId, frame.data, deadline, expectsReply);
    deadline.throwIfAborted();
  }
  async function receiveInit(opcode: number) {
    deadline.throwIfAborted();
    const frame = await transport.receive(deadline);
    deadline.throwIfAborted();
    trace?.('rx', new Uint8Array(frame.data.buffer, frame.data.byteOffset, frame.data.byteLength));
    const logical = decodeJ2w68Input(frame.reportId, frame.data);
    if (logical[0] !== 0x08 || logical[1] !== 0 || logical[2] !== opcode) {
      throw new RangeError(`Unexpected reply to INIT 0x${opcode.toString(16)}`);
    }
    return logical;
  }
  async function receiveFragments(
    opcode: number, count: number, finalLength: number, collected?: Uint8Array[],
  ) {
    for (let index = 1; index <= count; index++) {
      const logical = await receiveInit(opcode);
      const receivedCount = logical[3] | (logical[4] << 8);
      const receivedIndex = logical[5] | (logical[6] << 8);
      if (receivedCount !== count || receivedIndex !== index || (index === count && logical[7] !== finalLength)) {
        throw new RangeError(`Unexpected fragment ${receivedIndex}/${receivedCount} for INIT 0x${opcode.toString(16)}; expected ${index}/${count}`);
      }
      collected?.push(logical);
      await send(encodeJ2w68Hand(randomTail()), index < count);
    }
  }

  let activeMagneticLayer = -1;
  for (const { opcode, count, finalLength } of startup) {
    await send(encodeJ2w68Startup(opcode), true);
    const configuration = opcode === 0x01 ? [] as Uint8Array[] : undefined;
    await receiveFragments(opcode, count, finalLength, configuration);
    // dev_cfg_t is fourteen byte fields. mag_cfg_layer is field 11,
    // byte 19 of its first fragment (12 data bytes start at offset 8).
    if (configuration) activeMagneticLayer = configuration[0][19];
  }
  // The stock client walks the banks in order c7/19, c8/1a, c9/1b after the
  // startup prefix. Reading a later bank therefore repeats the earlier ones
  // instead of jumping straight to its selector.
  let crc = 0;
  let fragments: Uint8Array[] = [];
  for (let current = 1; current <= bank; current++) {
    const currentCrc = crcOpcodes[current - 1];
    const currentBank = bankOpcodes[current - 1];
    await send(encodeJ2w68Read({ kind: 'bank-crc', bank: current as J2w68Bank }), true);
    const crcReply = await receiveInit(currentCrc);
    if (current === bank) {
      crc = new DataView(crcReply.buffer, crcReply.byteOffset, crcReply.byteLength).getUint32(8, true);
    }
    await send(encodeJ2w68Hand(randomTail()), false);
    await send(encodeJ2w68Read({ kind: 'bank', bank: current as J2w68Bank }), true);
    const read: Uint8Array[] = [];
    await receiveFragments(currentBank, j2w68BankFragmentCount, j2w68BankFinalWireBytes, read);
    if (current === bank) fragments = read;
  }
  return {
    bank, crc, activeMagneticLayer,
    records: decodeJ2w68Bank(bank, fragments), rawBank: assembleJ2w68Bank(bank, fragments),
  };
}

// The observed device-information reply carries the firmware version in
// display form. Other fields of that reply stay uninterpreted.
export async function readJ2w68Version(transport: J2w68Transport, { signal, trace }: ReadOptions = {}) {
  const deadline = readDeadline(signal);
  const request = encodeJ2w68Read({ kind: 'version' });
  deadline.throwIfAborted();
  trace?.('tx', request.data);
  await transport.send(request.reportId, request.data, deadline, true);
  deadline.throwIfAborted();
  const reply = await transport.receive(deadline);
  deadline.throwIfAborted();
  trace?.('rx', new Uint8Array(reply.data.buffer, reply.data.byteOffset, reply.data.byteLength));
  const version = decodeJ2w68Version(reply.reportId, reply.data);
  if (version === null) throw new RangeError('Unexpected reply to the device information query');
  return version;
}
