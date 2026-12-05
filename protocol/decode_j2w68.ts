// Pure protocol codec: this module does not open devices or send reports.
const reportId = 0x04;
const rows = 5;
const columns = 15;
const fragmentBytes = 12;
const inputMask = Uint8Array.of(
  0x6a, 0x6d, 0x64, 0x66, 0x3f, 0x2e, 0xf0, 0x43, 0x0a, 0x41,
  0xea, 0x8f, 0x2b, 0xfc, 0xe0, 0xe7, 0xd5, 0x52, 0x7b, 0xa5,
);

// TX and RX use different masks. TX is the table used by the pinned
// MMPanel stream writer (FieldRVA 0x040079c7).
const outputMask = Uint8Array.of(
  0x8e, 0x96, 0xce, 0x6a, 0xf2, 0x72, 0x99, 0x48, 0x58, 0x61,
  0x27, 0x58, 0xe8, 0x9a, 0x7f, 0x01, 0x95, 0xee, 0xed, 0x2f,
);

function unmask(id: number, data: DataView, mask: Uint8Array): Uint8Array {
  if (id !== reportId || data.byteLength !== mask.length) {
    throw new RangeError('Unexpected J2W68 report ID or length');
  }
  return mask.map((byte, index) => data.getUint8(index) ^ byte);
}

// The report ID is separate in WebHID and the first byte of Windows HID frames.
export function decodeJ2w68Input(id: number, data: DataView): Uint8Array {
  return unmask(id, data, inputMask);
}

export function decodeJ2w68Output(id: number, data: DataView): Uint8Array {
  return unmask(id, data, outputMask);
}

export function decodeJ2w68Version(id: number, data: DataView): string | null {
  const payload = decodeJ2w68Input(id, data);
  // Leave other version-response fields, including bytes 2–7, uninterpreted.
  return payload[0] === 0x10 ? `${payload[8]}.${payload[9]}.${payload[10]}` : null;
}

// Exact firmware 1.5.7 type-1 receipt shapes measured on M1 and the scoped
// M2 Space edit. This matches bytes only, not the request or its effect. Byte 1
// is the MAG_CFG_M1/M2_CRC id; the variant with ff at 6 and 10 ("fixed press")
// followed other edits too and is not tied to the edited field. See
// classifyJ2w68Status in j2w68_protocol.ts for the general shapes.
const m1EditReceipt = Uint8Array.of(
  0x00, 0xc9, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x00, 0xff, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
);
const m1EditReceiptWithTail = Uint8Array.from(m1EditReceipt);
m1EditReceiptWithTail.set([0x08, 0x01, 0x00, 0x19], 15);
const m1FixedPressReceipt = Uint8Array.of(
  0x00, 0xc9, 0x00, 0x00, 0x00, 0x00, 0xff, 0x00, 0x00, 0x00,
  0xff, 0x00, 0xff, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
);
const m2SpaceEditReceipt = Uint8Array.from(m1EditReceiptWithTail);
m2SpaceEditReceipt[1] = 0xca;

export function matchesJ2w68Type1Receipt(layer: number, logical: Uint8Array): boolean {
  const matches = (shape: Uint8Array) => logical.length === shape.length &&
    shape.every((value, i) => logical[i] === value);
  if (layer === 0) return matches(m1EditReceipt) || matches(m1EditReceiptWithTail) || matches(m1FixedPressReceipt);
  return layer === 1 && matches(m2SpaceEditReceipt);
}

const bankOpcodes = [0x19, 0x1a, 0x1b] as const;
const crcOpcodes = [0xc7, 0xc8, 0xc9] as const;
const startupOpcodes = [0x00, 0x0f, 0x01, 0x11, 0x18] as const;
export type J2w68StartupOpcode = typeof startupOpcodes[number];
type Bank = 1 | 2 | 3;

// Only the captured startup prefix. No reset, calibration-start, or IAP selector.
export function encodeJ2w68Startup(opcode: J2w68StartupOpcode) {
  if (!startupOpcodes.includes(opcode)) throw new RangeError('Unknown J2W68 startup selector');
  return frameJ2w68Output(Uint8Array.of(0x08, 0, opcode));
}

export function frameJ2w68Output(logical: Uint8Array) {
  if (logical.byteLength > outputMask.length) throw new RangeError('Oversized J2W68 output payload');
  return { reportId, data: outputMask.map((mask, i) => mask ^ (logical[i] ?? 0)) };
}
// Configuration page CRC selectors observed in the stock client's own request
// stream. They are read-only selectors: the same bytes never carried data.
const pageCrcOpcodes = [0xc1, 0xc2, 0xc5, 0xc6] as const;
export type J2w68PageCrcOpcode = typeof pageCrcOpcodes[number];
export const j2w68PageCrcOpcodes = pageCrcOpcodes;

type ReadRequest = { kind: 'version' } | { kind: 'bank' | 'bank-crc'; bank: Bank };

export function encodeJ2w68PageCrcRead(opcode: J2w68PageCrcOpcode) {
  if (!pageCrcOpcodes.includes(opcode)) throw new RangeError('Unknown J2W68 page CRC selector');
  return frameJ2w68Output(Uint8Array.of(0x08, 0, opcode));
}

// Pinned dev_cfg_t layout (vendor dev_mode, trans_mode, key_layer, pfm_mode,
// cbk_actived, is_win_lock, wireless_sleep, sleep_delay, fast_sleep,
// fast_sleep_delay, is_fn_alt_swap, mag_cfg_layer, fps_enhance; see
// decodeJ2w68DevConfig). These are raw reported fields, not evidence of
// functional effects, delay units or permission to rewrite the aggregate page.
export function readJ2w68DeviceConfig(candidate: Uint8Array | null) {
  if (candidate?.length !== 14) return null;
  return {
    transportMode: candidate[1],
    programming: candidate[2],
    performanceMode: candidate[3],
    comboFlag: candidate[4],
    windowsKeyLock: candidate[5],
    wirelessSleep: candidate[6],
    sleepDelay: candidate[7],
    fastSleep: candidate[8],
    fastSleepDelay: candidate[9],
    fnAltSwap: candidate[10],
    magnetic: candidate[11],
    fpsEnhance: candidate[12],
  };
}

export const j2w68AuxiliaryLightingPageProfiles = {
  0x07: { fragments: 63, advertised: 6 }, // MixTop
  0x08: { fragments: 51, advertised: 12 }, // MixEnter
  0x09: { fragments: 9, advertised: 10 }, // MixCircle
} as const;

export const j2w68WirelessConfigPageProfile = { fragments: 1, advertised: 5 } as const;

export const j2w68ComboPageSelector = 0x0d;
export const j2w68ComboPageProfile = { fragments: 19, advertised: 4, records: 10, recordBytes: 22 } as const;

// Pinned combo_key_t host layout. The empty sentinel is known, and CBK trigger
// and command sets were seen to store their (one-based row, column) pairs (see
// decodeJ2w68ComboPage); the runtime effect of a combo has not been verified.
export function readJ2w68ComboBaseline(candidate: Uint8Array | null) {
  const { records, recordBytes } = j2w68ComboPageProfile;
  if (candidate?.length !== records * recordBytes) return null;
  const unrecognized: number[] = [];
  for (let slot = 0; slot < records; slot++) {
    const offset = slot * recordBytes;
    if (candidate[offset] !== 1 || candidate[offset + 1] !== 0 ||
        !candidate.subarray(offset + 2, offset + recordBytes).every(byte => byte === 0xff)) {
      unrecognized.push(slot + 1);
    }
  }
  return { records, unrecognized };
}

export const j2w68ProgrammingPageSelectors = [0x02, 0x04, 0x13] as const;
export const j2w68ProgrammingPageProfile = { fragments: 401, advertised: 8, headerBytes: 8, recordBytes: 64 } as const;

// The caller must supply the full measured page, not the advertised projection.
// These counts follow the pinned HidRcvProc host layout; neither proves stored
// sequence data, even when they agree.
export function readJ2w68MacroDescriptor(selector: number, candidate: Uint8Array | null) {
  const { fragments, advertised, headerBytes, recordBytes } = j2w68ProgrammingPageProfile;
  if (!(j2w68ProgrammingPageSelectors as readonly number[]).includes(selector) ||
      candidate?.length !== (fragments - 1) * fragmentBytes + advertised) return null;
  const view = new DataView(candidate.buffer, candidate.byteOffset, candidate.byteLength);
  const allStepCount = view.getUint16(4, true);
  const records: Array<{ recordIndex: number; stepCount: number }> = [];
  let recordStepTotal = 0;
  for (let recordIndex = 0; recordIndex < rows * columns; recordIndex++) {
    const offset = headerBytes + recordIndex * recordBytes;
    if (view.getUint8(offset) !== 1) continue;
    const stepCount = view.getUint16(offset + 20, true);
    recordStepTotal += stepCount;
    records.push({ recordIndex, stepCount });
  }
  return { allStepCount, recordStepTotal, records };
}

export const j2w68MacroSequenceBytesPerStep = 7;

// Two full payloads matched the paired descriptor in both bad hardware reads.
export function echoesJ2w68MacroDescriptor(sequence: Uint8Array, descriptor: Uint8Array) {
  const length = 2 * fragmentBytes;
  return sequence.length >= length && descriptor.length >= length &&
    sequence.subarray(0, length).every((byte, index) => byte === descriptor[index]);
}

// Pinned HidRcvProc (0x0600623b): each eligible record consumes six field arrays.
// Preserve raw fields; callers decide which shapes and values are verified.
export function decodeJ2w68MacroSteps(
  sequence: Uint8Array, { allStepCount, recordStepTotal, records }: NonNullable<ReturnType<typeof readJ2w68MacroDescriptor>>,
) {
  if (allStepCount !== recordStepTotal || sequence.length !== allStepCount * j2w68MacroSequenceBytesPerStep) return null;
  const view = new DataView(sequence.buffer, sequence.byteOffset, sequence.byteLength);
  let base = 0;
  return records.map(({ recordIndex, stepCount }) => {
    const steps = Array.from({ length: stepCount }, (_, i) => ({
      interval: view.getUint16(base + 2 * i, true),
      type: sequence[base + 2 * stepCount + i],
      keyColumn: sequence[base + 3 * stepCount + i],
      keyRow: sequence[base + 4 * stepCount + i],
      mouseButton: sequence[base + 5 * stepCount + i],
      status: sequence[base + 6 * stepCount + i],
    }));
    base += j2w68MacroSequenceBytesPerStep * stepCount;
    return { recordIndex, steps };
  });
}

// Bytes the generic page reader never puts after `08 00`. 0xc7–0xc9 are the
// MAG_CFG_M1/M2/M3_CRC_INIT reads, sent only by the bank reader; 0xe1, 0xe2,
// 0xf2 and 0xfe are the HOOK_OP, HOOK_ED, DRIVER_ED and SAVE_END command bytes,
// kept out so a page read can never resemble them.
const readForbidden = [0xc7, 0xc8, 0xc9, 0xe1, 0xe2, 0xf2, 0xfe] as const;

// Read one configuration page with the stock `08 00 <selector>` frame. The
// reply is a fragment stream whose total count is only known after the first
// reply, so the caller paces it with HAND frames.
export function encodeJ2w68PageRead(selector: number) {
  if (!Number.isInteger(selector) || selector < 0 || selector > 0x3f) {
    throw new RangeError('Unknown J2W68 page selector');
  }
  if ((readForbidden as readonly number[]).includes(selector)) throw new RangeError('Selector is not a read page');
  return frameJ2w68Output(Uint8Array.of(0x08, 0, selector));
}

// Observed reply shape: 08 00 <opcode> 01 00 01 00 04 <crc32 LE>. The stored
// value is opaque: nothing in this repository reproduces its algorithm.
export function decodeJ2w68PageCrc(logical: Uint8Array, opcode: J2w68PageCrcOpcode) {
  if (logical[0] !== 0x08 || logical[1] !== 0 || logical[2] !== opcode) {
    throw new RangeError(`Unexpected reply to page CRC 0x${opcode.toString(16)}`);
  }
  if (logical[3] !== 1 || logical[4] !== 0 || logical[5] !== 1 || logical[6] !== 0 || logical[7] !== 4) {
    throw new RangeError('Unexpected page CRC fragment layout');
  }
  return new DataView(logical.buffer, logical.byteOffset, logical.byteLength).getUint32(8, true);
}

// Exact fresh-queue framing. This describes bytes, not a send allowlist:
// the observed standalone M1 query yielded only one fragment.
export function encodeJ2w68Read(request: ReadRequest) {
  const logical = new Uint8Array(outputMask.length);
  if (request.kind === 'version') {
    logical[0] = 0x10;
  } else if (request.kind === 'bank' || request.kind === 'bank-crc') {
    const opcode = (request.kind === 'bank' ? bankOpcodes : crcOpcodes)[request.bank - 1];
    if (opcode === undefined) throw new RangeError('Unknown magnetic configuration bank');
    logical.set([0x08, 0, opcode]);
  } else {
    throw new RangeError('Unknown J2W68 read request');
  }
  return frameJ2w68Output(logical);
}

// The stock transport fills the buffer with Random.NextBytes, then sets
// logical byte zero to HAND. The caller supplies the remaining 19 bytes.
export function encodeJ2w68Hand(randomTail: Uint8Array) {
  if (randomTail.byteLength !== outputMask.length - 1) {
    throw new RangeError('HAND requires exactly 19 random bytes');
  }
  return { reportId, data: outputMask.map((mask, i) => mask ^ (i === 0 ? 0x04 : randomTail[i - 1])) };
}

export const j2w68MagneticRecordBytes = 14;
const snapshotBytes = rows * columns * j2w68MagneticRecordBytes;
export const j2w68BankFragmentCount = Math.ceil(snapshotBytes / fragmentBytes);
// Firmware 1.5.7 advertises 8 bytes on every bank fragment. Nonfinal
// fragments still hold 12 data bytes; the last eight include a two-byte trailer.
export const j2w68BankAdvertisedFragmentBytes = 8;
export const j2w68BankBytes = (j2w68BankFragmentCount - 1) * fragmentBytes + j2w68BankAdvertisedFragmentBytes;

// Fragments must already be unmasked and isolated to one INIT bank transfer.
export function assembleJ2w68Bank(bank: Bank, fragments: readonly Uint8Array[]) {
  const opcode = bankOpcodes[bank - 1];
  if (opcode === undefined) throw new RangeError('Unknown magnetic configuration bank');
  if (fragments.length !== j2w68BankFragmentCount) throw new RangeError('Incomplete or oversized magnetic configuration transfer');

  const bytes = new Uint8Array(j2w68BankBytes);
  const seen = new Set<number>();
  for (const payload of fragments) {
    if (payload.byteLength !== 20 || payload[0] !== 0x08 || payload[1] !== 0 || payload[2] !== opcode) {
      throw new RangeError('Unexpected magnetic configuration payload');
    }
    const header = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
    const total = header.getUint16(3, true);
    const index = header.getUint16(5, true);
    if (total !== j2w68BankFragmentCount || index < 1 || index > total || seen.has(index)) {
      throw new RangeError('Invalid or duplicate magnetic configuration fragment index');
    }
    if (payload[7] !== j2w68BankAdvertisedFragmentBytes) throw new RangeError('Invalid advertised magnetic fragment size');
    const length = index === total ? j2w68BankAdvertisedFragmentBytes : fragmentBytes;
    seen.add(index);
    bytes.set(payload.subarray(8, 8 + length), (index - 1) * fragmentBytes);
  }

  return bytes;
}

export function decodeJ2w68Bank(bank: Bank, fragments: readonly Uint8Array[]) {
  return decodeJ2w68BankBytes(assembleJ2w68Bank(bank, fragments));
}

export function decodeJ2w68BankBytes(bytes: Uint8Array) {
  if (bytes.length !== j2w68BankBytes) throw new RangeError('Invalid magnetic bank byte length');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return Array.from({ length: rows * columns }, (_, slot) => {
    const offset = slot * j2w68MagneticRecordBytes;
    return {
      row: Math.floor(slot / columns),
      column: slot % columns,
      rtFlag: view.getUint8(offset),
      rtHead: view.getUint16(offset + 2, true),
      rtPress: view.getUint16(offset + 4, true),
      rtRelease: view.getUint16(offset + 6, true),
      fixedPress: view.getUint16(offset + 8, true),
      fixedRelease: view.getUint16(offset + 10, true),
      fixedDead: view.getUint16(offset + 12, true),
    };
  });
}
