import {
  assembleJ2w68Bank, decodeJ2w68Bank, decodeJ2w68Input, encodeJ2w68Hand, encodeJ2w68Read, encodeJ2w68Startup,
  j2w68BankFinalWireBytes, j2w68BankFragmentCount,
} from './decode_j2w68.ts';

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

// Observed prefix on firmware 1.5.7, ending after the first magnetic bank.
// No live transport is provided here. The initial handle must have no stale reports.
export async function readJ2w68M1(
  transport: J2w68Transport,
  { signal, randomTail }: { signal?: AbortSignal; randomTail: () => Uint8Array },
) {
  const timeout = AbortSignal.timeout(10_000);
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
  async function send(frame: { reportId: number; data: Uint8Array }, expectsReply: boolean) {
    deadline.throwIfAborted();
    await transport.send(frame.reportId, frame.data, deadline, expectsReply);
    deadline.throwIfAborted();
  }
  async function receiveInit(opcode: number) {
    deadline.throwIfAborted();
    const frame = await transport.receive(deadline);
    deadline.throwIfAborted();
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
  await send(encodeJ2w68Read({ kind: 'bank-crc', bank: 1 }), true);
  const crcReply = await receiveInit(0xc7);
  const crc = new DataView(crcReply.buffer, crcReply.byteOffset, crcReply.byteLength).getUint32(8, true);
  await send(encodeJ2w68Hand(randomTail()), false);
  await send(encodeJ2w68Read({ kind: 'bank', bank: 1 }), true);
  const fragments: Uint8Array[] = [];
  await receiveFragments(0x19, j2w68BankFragmentCount, j2w68BankFinalWireBytes, fragments);
  return { crc, activeMagneticLayer, records: decodeJ2w68Bank(1, fragments), rawBank: assembleJ2w68Bank(1, fragments) };
}
