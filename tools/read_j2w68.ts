import {
  assembleJ2w68Bank, decodeJ2w68BankBytes, decodeJ2w68Input, decodeJ2w68MacroSteps, decodeJ2w68PageCrc, decodeJ2w68Version, echoesJ2w68MacroDescriptor, encodeJ2w68Hand,
  encodeJ2w68PageCrcRead, encodeJ2w68PageRead, encodeJ2w68Read, encodeJ2w68Startup, j2w68BankAdvertisedFragmentBytes,
  j2w68AuxiliaryLightingPageProfiles, j2w68BankFragmentCount, j2w68ComboPageProfile, j2w68ComboPageSelector, j2w68ProgrammingPageProfile, j2w68ProgrammingPageSelectors, j2w68WirelessConfigPageProfile, readJ2w68MacroDescriptor, type J2w68PageCrcOpcode,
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
  { opcode: 0x00, count: 1, advertisedLength: 4 },
  { opcode: 0x0f, count: j2w68WirelessConfigPageProfile.fragments, advertisedLength: j2w68WirelessConfigPageProfile.advertised },
  { opcode: 0x01, count: 2, advertisedLength: 2 },
  { opcode: 0x11, count: 2, advertisedLength: 6 },
  { opcode: 0x18, count: 38, advertisedLength: 6 },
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
type PageProfile = { fragments: number; advertised: number };
const lightPageProfile = { fragments: 19, advertised: 2 } as const;
const candidateProfiles = new Map<number, PageProfile>([
  [0x01, { fragments: 2, advertised: 2 }],
  ...j2w68ProgrammingPageSelectors.map(selector => [selector, j2w68ProgrammingPageProfile] as const),
  [0x06, lightPageProfile],
  ...Object.entries(j2w68AuxiliaryLightingPageProfiles).map(([selector, profile]) => [Number(selector), profile] as const),
  [j2w68ComboPageSelector, j2w68ComboPageProfile],
  [0x0f, j2w68WirelessConfigPageProfile],
  [0x11, { fragments: 2, advertised: 6 }],
  // MAG_CAL_INIT: 75 calibration records of 6 bytes (450 bytes), read-only.
  [0x18, { fragments: 38, advertised: 6 }],
]);
const candidateFragmentBytes = 12;
type PageReadOptions = ReadOptions & { randomTail: () => Uint8Array };

export function readJ2w68Page(transport: J2w68Transport, selector: number, options: PageReadOptions) {
  return readPage(transport, selector, options);
}

// Read one whole configuration page. The fragment count is only known from the
// first reply, so pacing uses HAND frames exactly like the bank reader.
async function readPage(
  transport: J2w68Transport, selector: number, { signal, trace, randomTail }: PageReadOptions,
  required?: PageProfile,
) {
  const deadline = readDeadline(signal);
  const request = encodeJ2w68PageRead(selector);
  trace?.('tx', request.data);
  await transport.send(request.reportId, request.data, deadline, true);
  const body: number[] = [];
  const profile = required ?? candidateProfiles.get(selector);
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
    if (required && (total !== required.fragments || length !== required.advertised)) {
      throw new RangeError(`Page 0x${selector.toString(16)} does not match the measured fragment shape.`);
    }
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
    deadline.throwIfAborted();
  }
  return { selector, fragments: total, bytes: Uint8Array.from(body), candidateFullBytes };
}

// One read of a sequence page (0x03/0x05/0x14). Its length depends on the
// layer's step total, so any consistent shape is accepted: every fragment
// advertises the length of the final one, nonfinal fragments carry 12 bytes.
// The content is returned raw: in the session that wrote or saved a macro a
// read can return the previous transfer buffer, and before a save it never
// returns the RAM steps (claude-f-macro, claude-w-limits-*). The caller's
// transport must drop unsolicited status frames, which arrive before and even
// between the fragments of these replies. The first fragment can take ~1.7 s.
export async function readJ2w68SequencePage(transport: J2w68Transport, selector: number, options: PageReadOptions) {
  const { signal, trace, randomTail } = options;
  const deadline = readDeadline(signal);
  const request = encodeJ2w68PageRead(selector);
  trace?.('tx', request.data);
  await transport.send(request.reportId, request.data, deadline, true);
  let total = 0;
  let advertised = 0;
  let bytes = new Uint8Array(0);
  for (let index = 1; index <= Math.max(total, 1); index++) {
    deadline.throwIfAborted();
    const frame = await transport.receive(deadline);
    deadline.throwIfAborted();
    trace?.('rx', new Uint8Array(frame.data.buffer, frame.data.byteOffset, frame.data.byteLength));
    const logical = decodeJ2w68Input(frame.reportId, frame.data);
    if (logical[0] !== 0x08 || logical[1] !== 0 || logical[2] !== selector) {
      throw new RangeError(`Unexpected reply to sequence page 0x${selector.toString(16)}`);
    }
    const receivedTotal = logical[3] | (logical[4] << 8);
    const receivedIndex = logical[5] | (logical[6] << 8);
    if (index === 1) {
      total = receivedTotal;
      advertised = logical[7];
      if (total < 1 || advertised < 1 || advertised > candidateFragmentBytes) throw new RangeError('Invalid sequence page shape');
      bytes = new Uint8Array((total - 1) * candidateFragmentBytes + advertised);
    } else if (receivedTotal !== total || logical[7] !== advertised) {
      throw new RangeError(`Inconsistent sequence page fragment ${receivedIndex}/${receivedTotal}`);
    }
    if (receivedIndex !== index) throw new RangeError(`Unexpected sequence fragment ${receivedIndex}/${total}`);
    const retained = index === total ? advertised : candidateFragmentBytes;
    bytes.set(logical.subarray(8, 8 + retained), (index - 1) * candidateFragmentBytes);
    const hand = encodeJ2w68Hand(randomTail());
    await transport.send(hand.reportId, hand.data, deadline, index < total);
    deadline.throwIfAborted();
  }
  return { selector, fragments: total, advertised, bytes };
}

// This order avoided the observed descriptor echo on firmware 1.5.7 with
// one open WebHID handle. Count and length alone do not prove content.
export async function readJ2w68Layer1Macro(transport: J2w68Transport, options: PageReadOptions) {
  if (await readJ2w68Version(transport, options) !== '1.5.7') {
    throw new Error('Macro step readback is only verified on firmware 1.5.7.');
  }
  const page = await readPage(transport, 0x02, options, j2w68ProgrammingPageProfile);
  const descriptorBytes = page.candidateFullBytes;
  const descriptor = readJ2w68MacroDescriptor(page.selector, descriptorBytes);
  if (!descriptorBytes || !descriptor || descriptor.allStepCount !== 4 || descriptor.recordStepTotal !== 4 ||
      descriptor.records.length !== 1 || descriptor.records[0].recordIndex !== 5) {
    throw new Error('Macro readback requires exactly four stored steps on layer 1 record 5. No sequence was requested.');
  }
  await readPage(transport, 0x06, options, lightPageProfile);
  const { candidateFullBytes: body } = await readPage(transport, 0x03, options, { fragments: 3, advertised: 4 });
  if (!body || echoesJ2w68MacroDescriptor(body, descriptorBytes)) {
    throw new Error('The macro response echoed the descriptor. No steps were accepted.');
  }
  const record = decodeJ2w68MacroSteps(body, descriptor)?.[0];
  if (!record || record.steps.some(step => step.type !== 0 || step.mouseButton !== 0 ||
      step.keyRow < 1 || step.keyRow > 5 || step.keyColumn > 14 || step.status > 1)) {
    throw new Error('The macro response is outside the verified keyboard-step layout.');
  }
  const { headerBytes, recordBytes } = j2w68ProgrammingPageProfile;
  const offset = headerBytes + record.recordIndex * recordBytes + 22;
  // These are descriptor fields, not observations of firmware playback.
  const flags = { roll: descriptorBytes[offset], combo: descriptorBytes[offset + 1],
    rollDelay: descriptorBytes[offset + 2] | (descriptorBytes[offset + 3] << 8) };
  return { page, macro: { ...record, flags } };
}

type MagneticReadOptions = ReadOptions & { randomTail: () => Uint8Array; bank?: J2w68Bank };

// Observed stock walk on firmware 1.5.7. The handle must have no stale reports.
export async function readJ2w68MagneticState(
  transport: J2w68Transport,
  { signal, randomTail, bank = 3, trace }: MagneticReadOptions,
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
    opcode: number, count: number, advertisedLength: number, collected?: Uint8Array[],
  ) {
    for (let index = 1; index <= count; index++) {
      const logical = await receiveInit(opcode);
      const receivedCount = logical[3] | (logical[4] << 8);
      const receivedIndex = logical[5] | (logical[6] << 8);
      if (receivedCount !== count || receivedIndex !== index) {
        throw new RangeError(`Unexpected fragment ${receivedIndex}/${receivedCount} for INIT 0x${opcode.toString(16)}; expected ${index}/${count}`);
      }
      if (logical[7] !== advertisedLength) {
        throw new RangeError(`Unexpected advertised length ${logical[7]} for INIT 0x${opcode.toString(16)} fragment ${index}; expected ${advertisedLength}`);
      }
      collected?.push(logical);
      await send(encodeJ2w68Hand(randomTail()), index < count);
    }
  }

  const configuration = new Uint8Array(14);
  // Page 0x18 (calibration), which the stock prefix reads anyway: 12 payload
  // bytes of each nonfinal fragment and the 6 advertised bytes of the last.
  const calibration = new Uint8Array(450);
  for (const { opcode, count, advertisedLength } of startup) {
    await send(encodeJ2w68Startup(opcode), true);
    const fragments = opcode === 0x01 || opcode === 0x18 ? [] as Uint8Array[] : undefined;
    await receiveFragments(opcode, count, advertisedLength, fragments);
    if (fragments && opcode === 0x01) {
      configuration.set(fragments[0].subarray(8), 0);
      configuration.set(fragments[1].subarray(8, 10), 12);
    }
    if (fragments && opcode === 0x18) {
      fragments.forEach((logical, i) => calibration.set(logical.subarray(8, 8 + (i === count - 1 ? advertisedLength : 12)), i * 12));
    }
  }
  // The stock client walks the banks in order c7/19, c8/1a, c9/1b after the
  // startup prefix. Reading a later bank therefore repeats the earlier ones
  // instead of jumping straight to its selector.
  const banks = [];
  for (const current of [1, 2, 3] as const) {
    if (current > bank) break;
    const currentCrc = crcOpcodes[current - 1];
    const currentBank = bankOpcodes[current - 1];
    await send(encodeJ2w68Read({ kind: 'bank-crc', bank: current }), true);
    const crcReply = await receiveInit(currentCrc);
    const crc = new DataView(crcReply.buffer, crcReply.byteOffset, crcReply.byteLength).getUint32(8, true);
    await send(encodeJ2w68Hand(randomTail()), false);
    await send(encodeJ2w68Read({ kind: 'bank', bank: current }), true);
    const fragments: Uint8Array[] = [];
    await receiveFragments(currentBank, j2w68BankFragmentCount, j2w68BankAdvertisedFragmentBytes, fragments);
    banks.push({ crc, rawBank: assembleJ2w68Bank(current, fragments) });
  }
  return { configuration, banks, calibration };
}

export async function readJ2w68M1(transport: J2w68Transport, { bank = 1, ...options }: MagneticReadOptions) {
  const { configuration, banks } = await readJ2w68MagneticState(transport, { ...options, bank });
  const { crc, rawBank } = banks[bank - 1];
  return { bank, crc, rawBank, activeMagneticLayer: configuration[11], records: decodeJ2w68BankBytes(rawBank), configuration };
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
