import {
  assembleJ2w68Bank, decodeJ2w68Input, decodeJ2w68Output, matchesJ2w68Type1Receipt,
  j2w68BankAdvertisedFragmentBytes, j2w68BankFragmentCount, j2w68MagneticRecordBytes,
  j2w68ProgrammingPageProfile, j2w68ProgrammingPageSelectors as programmingPageSelectors, readJ2w68MacroDescriptor,
} from './decode_j2w68.ts';

export const maxCaptureBytes = 32 * 1024 * 1024;
type Bank = 1 | 2 | 3;

const initNames: Readonly<Record<number, string>> = {
  0x00: 'INIT_START', 0x01: 'DEV_INIT', 0x0f: 'G24_INIT', 0x11: 'LIGHT_INIT',
  0x09: 'MC_INIT', 0x07: 'MT_INIT', 0x0d: 'CBK_M1_INIT', 0x12: 'MONITOR_CFG_INIT',
  0x03: 'KEY_M1_SEQ_INIT', 0x05: 'KEY_M2_SEQ_INIT', 0x14: 'KEY_M3_SEQ_INIT',
  0x18: 'MAG_CAL_INIT', 0x19: 'MAG_CFG_M1_INIT', 0x1a: 'MAG_CFG_M2_INIT', 0x1b: 'MAG_CFG_M3_INIT',
  0xc7: 'MAG_CFG_M1_CRC_INIT', 0xc8: 'MAG_CFG_M2_CRC_INIT', 0xc9: 'MAG_CFG_M3_CRC_INIT',
  0xfe: 'INIT_END',
};

function* packets(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 24 || bytes.length > maxCaptureBytes || view.getUint32(0, true) !== 0xa1b2c3d4 ||
      view.getUint16(4, true) !== 2 || view.getUint16(6, true) !== 4 || view.getUint32(20, true) !== 249) {
    throw new RangeError('Expected a little-endian USBPcap pcap v2.4 (link type 249, up to 32 MiB)');
  }
  let frame = 0;
  for (let cursor = 24; cursor < bytes.length;) {
    if (cursor + 16 > bytes.length) throw new RangeError('Incomplete pcap record header');
    const retained = view.getUint32(cursor + 8, true);
    const original = view.getUint32(cursor + 12, true);
    const start = cursor + 16;
    cursor = start + retained;
    if (retained < 27 || retained > original || cursor > bytes.length) throw new RangeError('Invalid pcap record size');
    const headerLength = view.getUint16(start, true);
    const dataLength = view.getUint32(start + 23, true);
    if (headerLength < 27 || headerLength > retained || headerLength + dataLength !== original) {
      throw new RangeError('Invalid USBPcap packet header or data length');
    }
    yield {
      frame: ++frame,
      irp: view.getBigUint64(start + 2, true),
      status: view.getUint32(start + 10, true),
      completion: (bytes[start + 16] & 1) !== 0,
      bus: view.getUint16(start + 17, true),
      address: view.getUint16(start + 19, true),
      endpoint: bytes[start + 21],
      transfer: bytes[start + 22],
      stage: headerLength >= 28 ? bytes[start + 27] : null,
      truncated: retained !== original,
      payload: bytes.subarray(start + headerLength, cursor),
    };
  }
}

function identify(bytes: Uint8Array) {
  const requests = new Map<string, number>();
  const devices = new Map<string, { bus: number; address: number; frame: number; vid: number; pid: number }>();
  for (const p of packets(bytes)) {
    if (p.transfer !== 2 || (p.endpoint & 0x7f) !== 0 || p.truncated) continue;
    const key = `${p.bus}:${p.address}`;
    const request = `${key}:${p.irp}`;
    const data = p.payload;
    if (!p.completion && p.stage === 0) {
      requests.delete(request);
      if (p.address !== 0 && data.length === 8 && data[0] === 0x80 && data[1] === 6 &&
          data[2] === 0 && data[3] === 1 && data[4] === 0 && data[5] === 0) {
        requests.set(request, p.frame);
      }
      continue;
    }
    if (!p.completion || p.stage !== 3) continue;
    const start = requests.get(request);
    requests.delete(request);
    if (start === undefined || p.status !== 0 || data.length !== 18 || data[0] !== 18 || data[1] !== 1) continue;
    const d = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const id = { bus: p.bus, address: p.address, frame: p.frame, vid: d.getUint16(8, true), pid: d.getUint16(10, true) };
    const previous = devices.get(key);
    if (previous && (previous.vid !== id.vid || previous.pid !== id.pid)) {
      // An address reused by another device cannot safely attribute reports.
      devices.set(key, { ...id, vid: -1, pid: -1 });
    } else if (!previous) {
      devices.set(key, id);
    }
  }
  const targets = [...devices.values()].filter(id => id.vid === 0x2233 && id.pid === 0x0061);
  if (targets.length !== 1) throw new RangeError('Capture must include exactly one unambiguous normal-mode SU68 device descriptor');
  return targets[0];
}

type ProgrammingPageSelector = typeof programmingPageSelectors[number];
const { fragments: programmingPageFragmentCount, advertised: programmingPageAdvertisedBytes } = j2w68ProgrammingPageProfile;
const pageCandidateFragmentBytes = 12;
const fixedPageProfiles = {
  0x01: { count: 2, advertised: 2 },
  0x06: { count: 19, advertised: 2 },
  0x0d: { count: 19, advertised: 4 },
  0x11: { count: 2, advertised: 6 },
} as const;
type FixedPageSelector = keyof typeof fixedPageProfiles;
const macroSequenceLayers = { 0x03: 1, 0x05: 2, 0x14: 3 } as const;
type MacroSequenceSelector = keyof typeof macroSequenceLayers;
const macroSequenceBufferBytes = 24_576;
const keyRows = 5;
const keyColumns = 15;
const programmingRecordBytes = 64;
const programmingHeaderBytes = 8;
const macroStepCountOffset = 20;
const macroSequenceBytesPerStep = 7;

interface FragmentExchange {
  requestFrame: number;
  lastFragmentFrame: number | null;
  fragments: Uint8Array[];
  indexes: Set<number>;
  handCountAtLastFragment: number;
  gapsWithOneHand: number;
  invalid: boolean;
  total: number | null;
  advertisedLength: number | null;
}

interface BankExchange extends FragmentExchange { bank: Bank }
interface PageExchange<Selector extends number> extends FragmentExchange { selector: Selector }

interface FixedPageObservation<Selector extends FixedPageSelector> {
  selector: Selector;
  requestFrame: number;
  lastFragmentFrame: number | null;
  fragmentIndexes: number[];
  status: 'complete' | 'partial' | 'unknown' | 'invalid';
  advertisedProjectionHex: string | null;
  candidateFullHex: string | null;
}

interface OutputSubmission {
  outputCompletion: { frame: number; status: number } | null;
}

interface MagneticWriteObservation extends OutputSubmission {
  frame: number;
  subtype: number;
  logicalHex: string;
  replyWindow: {
    end: { frame: number; reason: 'next-output' | 'invalid-transfer' } | null;
    replies: Array<{ frame: number; logicalHex: string; matchesKnownType1Receipt: boolean }>;
  };
}

interface LightingWriteObservation extends OutputSubmission {
  frame: number;
  command: 0x05 | 0x11;
  logicalHex: string;
}

interface ProgrammingWriteObservation extends OutputSubmission {
  frame: number;
  command: 0x03 | 0x04;
  logicalHex: string;
}

interface MacroSequenceFragment {
  frame: number;
  index: number;
  total: number;
  advertisedLength: number;
  logicalHex: string;
}

interface MacroSequenceExchange {
  selector: MacroSequenceSelector;
  layer: typeof macroSequenceLayers[MacroSequenceSelector];
  requestFrame: number;
  requestLogicalHex: string;
  precedingDescriptorRequestFrame: number | null;
  interveningBarrier: boolean;
  fragments: MacroSequenceFragment[];
  invalid: boolean;
}

interface MacroTransferIdentity {
  assignedRow: number;
  assignedColumn: number;
  stepCount: number;
}

interface MacroRecordFacts extends MacroTransferIdentity {
  allStepCount: number;
  opaqueBytes: number[];
  headerShape: 'measured' | 'variant';
  recordLogicalHex: string;
}

interface MacroStepFacts extends MacroTransferIdentity {
  index: number;
  delayMs: number;
  column: number;
  row: number;
  edge: 'press' | 'release';
}

type CapturedMacroStep = MacroStepFacts & { submission: ProgrammingWriteObservation };

interface MacroObservation extends MacroRecordFacts, OutputSubmission {
  requestFrame: number;
  stepIndexes: number[];
  steps: Array<Omit<MacroStepFacts, keyof MacroTransferIdentity> & Omit<ProgrammingWriteObservation, 'command'>>;
  status: 'observed' | 'partial' | 'invalid';
}

interface MacroAccumulator {
  record: MacroRecordFacts;
  submission: ProgrammingWriteObservation;
  steps: CapturedMacroStep[];
  invalid: boolean;
}

function programmingPageSelector(selector: number): ProgrammingPageSelector | null {
  return (programmingPageSelectors as readonly number[]).includes(selector)
    ? selector as ProgrammingPageSelector : null;
}

function isFixedPageSelector(selector: number): selector is FixedPageSelector {
  return selector === 0x01 || selector === 0x06 || selector === 0x0d || selector === 0x11;
}

function summarizeFixedPage<Selector extends FixedPageSelector>(
  { selector, requestFrame, lastFragmentFrame, fragments, indexes, invalid, total, advertisedLength }: PageExchange<Selector>,
): FixedPageObservation<Selector> {
  const { count, advertised } = fixedPageProfiles[selector];
  const status = invalid ? 'invalid'
    : total !== count || advertisedLength !== advertised ? 'unknown'
      : fragments.length !== count ? 'partial'
      : 'complete';
  return {
    selector, requestFrame, lastFragmentFrame, fragmentIndexes: [...indexes], status,
    advertisedProjectionHex: status === 'complete' ? fragments.map(payload => hex(payload.subarray(8, 8 + advertised))).join('') : null,
    // Ordered fragments retain the nonfinal tails but stop at the last advertised length.
    candidateFullHex: status === 'complete' ? fragments.map((payload, i) =>
      hex(payload.subarray(8, 8 + (i === count - 1 ? advertised : pageCandidateFragmentBytes))),
    ).join('') : null,
  };
}

function isMacroSequenceSelector(selector: number): selector is MacroSequenceSelector {
  return selector === 0x03 || selector === 0x05 || selector === 0x14;
}

function isCompleteMacroSequence(exchange: MacroSequenceExchange): boolean {
  return !exchange.invalid && exchange.fragments.length === exchange.fragments[0]?.total;
}

interface MacroDescriptorRecord {
  recordIndex: number;
  stepCount: number;
}

function macroDescriptorRecords(candidate: Uint8Array, allStepCount: number): MacroDescriptorRecord[] | null {
  const view = new DataView(candidate.buffer, candidate.byteOffset, candidate.byteLength);
  const records: MacroDescriptorRecord[] = [];
  let total = 0;
  for (let recordIndex = 0; recordIndex < keyRows * keyColumns; recordIndex++) {
    const offset = programmingHeaderBytes + recordIndex * programmingRecordBytes;
    if (view.getUint8(offset) !== 1) continue;
    const stepCount = view.getUint16(offset + macroStepCountOffset, true);
    total += stepCount;
    records.push({ recordIndex, stepCount });
  }
  return total === allStepCount ? records : null;
}

// Pinned HidRcvProc (0x0600623b). Each macro key consumes six
// consecutive field arrays. Preserve raw values; there is no positive device
// fixture that verifies their meanings, coordinate numbering, or timing units.
function decodeMacroHostLayout(sequenceHex: string, allStepCount: number, records: MacroDescriptorRecord[]) {
  if (sequenceHex.length !== allStepCount * macroSequenceBytesPerStep * 2) return null;
  const byte = (offset: number) => Number.parseInt(sequenceHex.slice(offset * 2, offset * 2 + 2), 16);
  let base = 0;
  return records.map(({ recordIndex, stepCount }) => {
    const steps = Array.from({ length: stepCount }, (_, i) => ({
      interval: byte(base + 2 * i) | (byte(base + 2 * i + 1) << 8),
      type: byte(base + 2 * stepCount + i),
      keyColumn: byte(base + 3 * stepCount + i),
      keyRow: byte(base + 4 * stepCount + i),
      mouseButton: byte(base + 5 * stepCount + i),
      status: byte(base + 6 * stepCount + i),
    }));
    base += macroSequenceBytesPerStep * stepCount;
    return { recordIndex, steps };
  });
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

// Captured stock layer settings command. Only logical byte 4 (Programming
// layer) and byte 13 (magnetic layer) are known to vary, each measured 0..2.
const settingsCommandShape = Uint8Array.from([
  0x08, 0x02, 0x05, 0x00, 0x00, 0x01, 0x01, 0x00, 0x01, 0x0a,
  0x01, 0x37, 0x00, 0x01, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00,
]);
const settingsProgrammingLayerByte = 4;
const settingsMagneticLayerByte = 13;

function settingsLayerIndexes(logical: Uint8Array) {
  if (logical.length !== settingsCommandShape.length) return null;
  for (let byte = 0; byte < settingsCommandShape.length; byte++) {
    if (byte === settingsProgrammingLayerByte || byte === settingsMagneticLayerByte) continue;
    if (logical[byte] !== settingsCommandShape[byte]) return null;
  }
  const programmingLayerIndex = logical[settingsProgrammingLayerByte];
  const magneticLayerIndex = logical[settingsMagneticLayerByte];
  if (programmingLayerIndex > 2 || magneticLayerIndex > 2) return null;
  return { programmingLayerIndex, magneticLayerIndex };
}

// The stock host writes its aggregate count at 4–5, the zero-based assigned
// row and column at 6–7, and this record's step count at 9–10. Keep bytes
// 11–14 opaque; a different value is not a verified toggle encoding.
const macroRecordOpaqueBytes = Uint8Array.of(0x00, 0x01, 0x1e, 0x00);

function macroRecordFacts(logical: Uint8Array, recordLogicalHex: string): MacroRecordFacts | null {
  if (logical.length !== 20 ||
      logical[0] !== 0x08 || logical[1] !== 0x03 || logical[2] !== 0x01) return null;
  const view = new DataView(logical.buffer, logical.byteOffset, logical.byteLength);
  const allStepCount = view.getUint16(4, true);
  const assignedRow = logical[6];
  const assignedColumn = logical[7];
  const stepCount = view.getUint16(9, true);
  const opaqueBytes = [...logical.subarray(11, 15)];
  if (logical[3] !== 0 || logical[8] !== 0x01 || stepCount === 0 || allStepCount < stepCount ||
      assignedRow >= keyRows || assignedColumn >= keyColumns ||
      logical.subarray(15).some(byte => byte !== 0)) return null;
  const headerShape = opaqueBytes.every((byte, i) => byte === macroRecordOpaqueBytes[i]) ? 'measured' : 'variant';
  return { assignedRow, assignedColumn, allStepCount, stepCount, opaqueBytes, headerShape, recordLogicalHex };
}

// The step frame repeats this record's count at 3–4 and 10–11. Bytes 8–9
// repeat the zero-based destination in column-then-row order. The key event
// at 17–19 is separate and uses a one-based row.
function macroStepFacts(logical: Uint8Array): MacroStepFacts | null {
  if (logical.length !== 20 ||
      logical[0] !== 0x08 || logical[1] !== 0x04 || logical[2] !== 0x01) return null;
  const view = new DataView(logical.buffer, logical.byteOffset, logical.byteLength);
  const stepCount = view.getUint16(3, true);
  const index = view.getUint16(5, true);
  const assignedColumn = logical[8];
  const assignedRow = logical[9];
  const delayMs = view.getUint16(12, true);
  const column = logical[17];
  const row = logical[18];
  const event = logical[19];
  if (stepCount === 0 || view.getUint16(10, true) !== stepCount || index >= stepCount ||
      logical[7] !== 0x01 || logical[14] !== 0 || logical[15] !== 0 || logical[16] !== 0 ||
      assignedRow >= keyRows || assignedColumn >= keyColumns ||
      column >= keyColumns || row < 1 || row > keyRows ||
      (event !== 0 && event !== 1)) return null;
  return { assignedRow, assignedColumn, stepCount, index, delayMs, column, row, edge: event === 1 ? 'press' : 'release' };
}

export function inspectSu68Capture(bytes: Uint8Array) {
  const device = identify(bytes);
  const reports: Array<{
    frame: number; direction: 'in' | 'out'; head: number; command?: number; init?: number; name?: string;
    version?: string; fragment?: { index: number; total: number }; crc?: number;
    activeMagneticLayer?: number; programmingLayerIndex?: number; magneticLayerIndex?: number;
    type1ReceiptShape?: { layerIndex: 0 | 1; logicalHex: string };
    macroRecord?: MacroRecordFacts; macroStep?: MacroStepFacts;
  }> = [];
  const ignored: Array<{ frame: number; reason: string }> = [];
  const alternateHidInterrupts: Array<{
    frame: number; endpoint: 0x04 | 0x84; completion: boolean; status: number;
    truncated: boolean; capturedBytes: number; firstByte: number | null;
  }> = [];
  const exchanges: BankExchange[] = [];
  const magneticWrites: MagneticWriteObservation[] = [];
  // One outstanding submission may carry a read exchange or write receipt.
  // A count represents untracked commands or submissions in conflict.
  const pendingOutputs = new Map<bigint, OutputSubmission | FragmentExchange | MacroSequenceExchange | number>();
  let openMagneticWrite: { write: MagneticWriteObservation; layer: number } | null = null;
  const pageExchanges: PageExchange<ProgrammingPageSelector | FixedPageSelector>[] = [];
  const settingsWrites: Array<{ frame: number; logicalHex: string }> = [];
  const lightingWrites: LightingWriteObservation[] = [];
  const programmingWrites: ProgrammingWriteObservation[] = [];
  const comboWrites: Array<{ frame: number; logicalHex: string }> = [];
  const macroSequenceExchanges: MacroSequenceExchange[] = [];
  const pendingMacroSequences = new Map<MacroSequenceSelector, MacroSequenceExchange>();
  const macroAccumulators: MacroAccumulator[] = [];
  let openMacro: MacroAccumulator | null = null;
  const pending = new Map<number, FragmentExchange>();
  let handSubmissions = 0;
  let lastDescriptorBarrier = 0;

  function trackRead(irp: bigint, exchange: FragmentExchange | MacroSequenceExchange, uniqueOutput: boolean) {
    if (uniqueOutput) pendingOutputs.set(irp, exchange);
    else exchange.invalid = true;
  }

  function beginExchange(selector: number, exchange: FragmentExchange, expectedTotal: number | null) {
    const previous = pending.get(selector);
    const overlaps = previous !== undefined &&
      (previous.invalid || previous.fragments.length !== (expectedTotal ?? previous.total));
    if (overlaps && previous) previous.invalid = true;
    exchange.invalid ||= overlaps;
    pending.set(selector, exchange);
  }

  // Both bank and page replies are fragment streams. The caller supplies the
  // fixed bank shape; a page learns its total and advertised size from its
  // first fragment and rejects any later change.
  function acceptFragment(
    exchange: FragmentExchange, logical: Uint8Array, frame: number,
    expectedTotal: number | null, expectedFinalLength: number | null, ordered = false,
  ) {
    const view = new DataView(logical.buffer, logical.byteOffset, logical.byteLength);
    const total = view.getUint16(3, true);
    const index = view.getUint16(5, true);
    const length = logical[7];
    let valid = total > 0 && index >= 1 && index <= total && !exchange.indexes.has(index);
    if (expectedTotal === null) {
      if (exchange.total !== null) valid = valid && total === exchange.total;
      if (exchange.advertisedLength !== null) valid = valid && length === exchange.advertisedLength;
    } else {
      valid = valid && total === expectedTotal;
    }
    if (expectedFinalLength !== null && index === total) valid = valid && length === expectedFinalLength;
    if (ordered) {
      const previous = exchange.fragments.at(-1);
      // A missing reply leaves a partial stream; a reply that goes backward
      // cannot be used to fill a gap in a fixed-size page exchange.
      valid = valid && length >= 1 && length <= pageCandidateFragmentBytes &&
        (!previous || index > (previous[5] | (previous[6] << 8)));
    }
    if (!valid) {
      exchange.invalid = true;
      return false;
    }
    if (exchange.total === null) exchange.total = total;
    if (exchange.advertisedLength === null) exchange.advertisedLength = length;
    if (exchange.fragments.length && handSubmissions - exchange.handCountAtLastFragment === 1) {
      exchange.gapsWithOneHand++;
    }
    exchange.handCountAtLastFragment = handSubmissions;
    exchange.indexes.add(index);
    exchange.fragments.push(logical);
    exchange.lastFragmentFrame = frame;
    return true;
  }

  function closeMagneticWindow(frame: number, reason: NonNullable<MagneticWriteObservation['replyWindow']['end']>['reason']) {
    if (!openMagneticWrite) return;
    openMagneticWrite.write.replyWindow.end = { frame, reason };
    openMagneticWrite = null;
  }

  for (const p of packets(bytes)) {
    if (p.frame <= device.frame || p.bus !== device.bus || p.address !== device.address) continue;
    if (p.transfer !== 1) continue;
    if (p.endpoint === 0x04 || p.endpoint === 0x84) {
      // Preserve only transport metadata. MI_03 has no verified settings or
      // telemetry protocol; it cannot supply MI_02 data or delimit its exchanges.
      alternateHidInterrupts.push({ frame: p.frame, endpoint: p.endpoint, completion: p.completion,
        status: p.status, truncated: p.truncated, capturedBytes: p.payload.length, firstByte: p.payload[0] ?? null });
      continue;
    }
    if (p.endpoint !== 0x83 && p.endpoint !== 0x03) continue;
    const direction = p.endpoint === 0x83 ? 'in' : 'out';
    if (direction === 'out' && p.completion) {
      const output = pendingOutputs.get(p.irp);
      if (typeof output === 'number' && output > 1) pendingOutputs.set(p.irp, output - 1);
      else pendingOutputs.delete(p.irp);
      if (typeof output === 'object') {
        if ('outputCompletion' in output) {
          if (!p.truncated) output.outputCompletion = { frame: p.frame, status: p.status };
        } else if (p.truncated || p.status !== 0) {
          output.invalid = true;
        }
      }
      if (p.truncated || p.status !== 0) {
        closeMagneticWindow(p.frame, 'invalid-transfer');
        lastDescriptorBarrier = p.frame;
        ignored.push({ frame: p.frame, reason: p.truncated ? 'Truncated output completion' : 'Output completion failed' });
      }
      continue;
    }
    if ((direction === 'in') !== p.completion) continue;
    const outstandingOutput = direction === 'out' ? pendingOutputs.get(p.irp) : undefined;
    const uniqueOutput = direction === 'out' && outstandingOutput === undefined;
    if (direction === 'out') {
      // Ambiguous completions cannot certify a write or rule out a failed read.
      // Drain the observed conflict before permitting this IRP again.
      if (typeof outstandingOutput === 'object' && !('outputCompletion' in outstandingOutput)) {
        outstandingOutput.invalid = true;
      }
      const count = typeof outstandingOutput === 'number' ? outstandingOutput : Number(outstandingOutput !== undefined);
      pendingOutputs.set(p.irp, count + 1);
    }
    if (p.payload.length === 0 && p.status === 0 && !p.truncated) continue;
    if (p.truncated || p.payload.length !== 21 || p.payload[0] !== 0x04 || (p.completion && p.status !== 0)) {
      closeMagneticWindow(p.frame, 'invalid-transfer');
      lastDescriptorBarrier = p.frame;
      ignored.push({ frame: p.frame, reason: 'Invalid or incomplete MI_02 report' });
      // A lost report may be part of an open settings transfer.
      for (const exchange of pending.values()) exchange.invalid = true;
      for (const exchange of pendingMacroSequences.values()) exchange.invalid = true;
      if (direction === 'out' && openMacro) {
        openMacro.invalid = true;
        openMacro = null;
      }
      continue;
    }
    const wire = new DataView(p.payload.buffer, p.payload.byteOffset + 1, 20);
    const logical = (direction === 'in' ? decodeJ2w68Input : decodeJ2w68Output)(0x04, wire);
    const receiptLayer = logical[1] === 0xc9 ? 0 : logical[1] === 0xca ? 1 : null;
    const receiptShapeLayer = direction === 'in' && logical[0] === 0 && receiptLayer !== null &&
      matchesJ2w68Type1Receipt(receiptLayer, logical) ? receiptLayer : null;
    // Capture adjacency only: this does not label an IN report as a response.
    if (direction === 'out') closeMagneticWindow(p.frame, 'next-output');
    else if (openMagneticWrite) {
      const { write, layer } = openMagneticWrite;
      write.replyWindow.replies.push({ frame: p.frame, logicalHex: hex(logical),
        matchesKnownType1Receipt: write.subtype === 1 && receiptShapeLayer === layer });
    }
    // Observed INIT requests contain only the header and selector. A nonzero
    // tail is outside that framing and must not supply readback evidence.
    const initRequestVariant = direction === 'out' && logical[0] === 0x08 && logical[1] === 0 &&
      logical.subarray(3).some(byte => byte !== 0);
    if (initRequestVariant) ignored.push({ frame: p.frame, reason: 'Unmeasured INIT request payload' });
    if (direction === 'out' && logical[0] !== 0x04 && logical[0] !== 0x10 &&
        (!(logical[0] === 0x08 && logical[1] === 0) || initRequestVariant)) {
      // A setting write or unknown outbound report can break descriptor context.
      lastDescriptorBarrier = p.frame;
    }
    // Group only adjacent outbound steps. A later session with the same
    // assignment and count must not fill in steps missing from an earlier one.
    if (direction === 'out' && !(logical[0] === 0x08 && logical[1] === 0x04 && logical[2] === 0x01)) {
      openMacro = null;
    }
    const entry: typeof reports[number] = { frame: p.frame, direction, head: logical[0] };
    if (receiptShapeLayer !== null) entry.type1ReceiptShape = { layerIndex: receiptShapeLayer, logicalHex: hex(logical) };
    if (logical[0] === 0x10) {
      entry.name = 'DEV_INFO';
      if (direction === 'in') entry.version = `${logical[8]}.${logical[9]}.${logical[10]}`;
    } else if (logical[0] === 0x04) {
      entry.name = 'HAND';
      if (direction === 'out') handSubmissions++;
    } else if (logical[0] === 0x08) {
      entry.command = logical[1];
      if (direction === 'out' && (entry.command === 0x05 || entry.command === 0x11)) {
        // Read exchanges, not command completion, supply the observed state.
        const write: LightingWriteObservation = {
          frame: p.frame, command: entry.command, logicalHex: hex(logical), outputCompletion: null,
        };
        lightingWrites.push(write);
        if (uniqueOutput) pendingOutputs.set(p.irp, write);
      }
      if (logical[1] === 0x0d && direction === 'out') {
        comboWrites.push({ frame: p.frame, logicalHex: hex(logical) });
      }
      if (logical[1] === 0x31) {
        entry.name = 'MAG_CFG';
        if (direction === 'out') {
          const write: MagneticWriteObservation = {
            frame: p.frame, subtype: logical[2], logicalHex: hex(logical), outputCompletion: null,
            replyWindow: { end: null, replies: [] },
          };
          magneticWrites.push(write);
          if (uniqueOutput) pendingOutputs.set(p.irp, write);
          openMagneticWrite = { write, layer: logical[3] };
        }
      }
      if (logical[1] === 0xdd) entry.name = 'IAP_MODE';
      if (direction === 'out' && (logical[1] === 0x03 || logical[1] === 0x04)) {
        // Keep the underlying submissions even when their byte layout does
        // not match a known macro, and use the same USB evidence for both views.
        const submission: ProgrammingWriteObservation = {
          frame: p.frame, command: logical[1], logicalHex: hex(logical), outputCompletion: null,
        };
        programmingWrites.push(submission);
        if (uniqueOutput) pendingOutputs.set(p.irp, submission);

        if (submission.command === 0x03) {
          const record = macroRecordFacts(logical, submission.logicalHex);
          if (record) {
            entry.macroRecord = record;
            openMacro = { record, submission, steps: [], invalid: false };
            macroAccumulators.push(openMacro);
          }
        } else if (logical[2] === 0x01) {
          const step = macroStepFacts(logical);
          if (step) {
            entry.macroStep = step;
            if (openMacro) {
              const { record } = openMacro;
              if (step.assignedRow !== record.assignedRow || step.assignedColumn !== record.assignedColumn ||
                  step.stepCount !== record.stepCount || step.index !== openMacro.steps.length) {
                openMacro.invalid = true;
              } else {
                openMacro.steps.push({ ...step, submission });
              }
            }
          } else if (openMacro) {
            openMacro.invalid = true;
            openMacro = null;
          }
        }
      }
      if (logical[1] === 0x02 && direction === 'out') {
        settingsWrites.push({ frame: p.frame, logicalHex: hex(logical) });
        const layers = settingsLayerIndexes(logical);
        if (layers) {
          entry.programmingLayerIndex = layers.programmingLayerIndex;
          entry.magneticLayerIndex = layers.magneticLayerIndex;
        }
      }
      if (logical[1] === 0) {
        const selector = logical[2];
        const bank = selector >= 0x19 && selector <= 0x1b ? (selector - 0x18) as Bank : null;
        const fixed = isFixedPageSelector(selector);
        const page = programmingPageSelector(selector) ?? (fixed ? selector : null);
        const view = new DataView(logical.buffer, logical.byteOffset, logical.byteLength);
        entry.init = selector;
        entry.name = initNames[selector];
        if (direction === 'in' && selector >= 0xc7 && selector <= 0xc9) entry.crc = view.getUint32(8, true);
        // The measured DEV_INIT first reply advertises two 2-byte fragments;
        // the active magnetic layer is the trailing logical byte.
        if (direction === 'in' && selector === 0x01 && view.getUint16(3, true) === 2 &&
            view.getUint16(5, true) === 1 && logical[7] === 2 && logical[19] <= 2) {
          entry.activeMagneticLayer = logical[19];
        }
        if (bank !== null) {
          if (direction === 'out') {
            const exchange: BankExchange = {
              bank, requestFrame: p.frame, lastFragmentFrame: null, fragments: [], indexes: new Set(),
              handCountAtLastFragment: handSubmissions, gapsWithOneHand: 0, invalid: initRequestVariant,
              total: j2w68BankFragmentCount, advertisedLength: null,
            };
            exchanges.push(exchange);
            beginExchange(selector, exchange, j2w68BankFragmentCount);
            trackRead(p.irp, exchange, uniqueOutput);
          } else {
            const total = view.getUint16(3, true);
            const index = view.getUint16(5, true);
            entry.fragment = { index, total };
            const exchange = pending.get(selector);
            if (!exchange) ignored.push({ frame: p.frame, reason: 'Bank fragment without a captured request' });
            else if (!acceptFragment(exchange, logical, p.frame, j2w68BankFragmentCount, j2w68BankAdvertisedFragmentBytes)) {
              ignored.push({ frame: p.frame, reason: 'Invalid or duplicate bank fragment' });
            }
          }
        } else if (page !== null) {
          if (direction === 'out') {
            const exchange: PageExchange<typeof page> = {
              selector: page, requestFrame: p.frame, lastFragmentFrame: null, fragments: [], indexes: new Set(),
              handCountAtLastFragment: handSubmissions, gapsWithOneHand: 0, invalid: initRequestVariant,
              total: null, advertisedLength: null,
            };
            pageExchanges.push(exchange);
            beginExchange(selector, exchange, null);
            trackRead(p.irp, exchange, uniqueOutput);
          } else {
            const total = view.getUint16(3, true);
            const index = view.getUint16(5, true);
            entry.fragment = { index, total };
            const exchange = pending.get(selector);
            if (!exchange) ignored.push({ frame: p.frame, reason: 'Page fragment without a captured request' });
            else if (!acceptFragment(exchange, logical, p.frame, null, null, fixed)) {
              ignored.push({ frame: p.frame, reason: selector === 0x01
                ? 'Invalid, duplicate, or out-of-order device configuration fragment'
                : selector === 0x0d ? 'Invalid, duplicate, or out-of-order combo page fragment'
                : fixed ? 'Invalid, duplicate, or out-of-order lighting page fragment' : 'Invalid or duplicate page fragment' });
            }
          }
        } else if (isMacroSequenceSelector(selector)) {
          const pendingSequence = pendingMacroSequences.get(selector);
          if (direction === 'out') {
            const overlaps = pendingSequence !== undefined && !isCompleteMacroSequence(pendingSequence);
            if (overlaps) pendingSequence.invalid = true;
            const layer = macroSequenceLayers[selector];
            const descriptor = pending.get(programmingPageSelectors[layer - 1]);
            const precedingDescriptorRequestFrame = descriptor && !descriptor.invalid &&
              descriptor.requestFrame > lastDescriptorBarrier && descriptor.fragments.length === programmingPageFragmentCount &&
              descriptor.fragments.every((fragment, i) => (fragment[5] | (fragment[6] << 8)) === i + 1)
              ? descriptor.requestFrame : null;
            const exchange: MacroSequenceExchange = {
              selector, layer, requestFrame: p.frame, requestLogicalHex: hex(logical),
              precedingDescriptorRequestFrame, interveningBarrier: false, fragments: [], invalid: overlaps || initRequestVariant,
            };
            macroSequenceExchanges.push(exchange);
            pendingMacroSequences.set(selector, exchange);
            trackRead(p.irp, exchange, uniqueOutput);
          } else {
            const total = view.getUint16(3, true);
            const index = view.getUint16(5, true);
            entry.fragment = { index, total };
            if (!pendingSequence) {
              ignored.push({ frame: p.frame, reason: 'Macro sequence fragment without a captured request' });
            } else {
              const advertisedLength = logical[7];
              const last = pendingSequence.fragments.at(-1);
              // With a nonempty final fragment, any larger total would overrun
              // the stock receiver's sequence buffer, even at minimum length.
              if (total === 0 || total > macroSequenceBufferBytes / pageCandidateFragmentBytes ||
                  index < 1 || index > total || advertisedLength < 1 || advertisedLength > pageCandidateFragmentBytes ||
                  (last && (total !== last.total || index <= last.index))) {
                pendingSequence.invalid = true;
                ignored.push({ frame: p.frame, reason: 'Invalid, duplicate, or out-of-order macro sequence fragment' });
              }
              // A second same-layer descriptor can replace the host context
              // before decoding. Keep framing, but do not interpret the pair.
              const currentDescriptor = pending.get(programmingPageSelectors[pendingSequence.layer - 1]);
              pendingSequence.interveningBarrier ||= lastDescriptorBarrier > pendingSequence.requestFrame ||
                (currentDescriptor !== undefined && currentDescriptor.requestFrame > pendingSequence.requestFrame);
              pendingSequence.fragments.push({ frame: p.frame, index, total, advertisedLength, logicalHex: hex(logical) });
            }
          }
        }
      }
    }
    reports.push(entry);
  }
  const banks = exchanges.map(({ bank, requestFrame, lastFragmentFrame, fragments, indexes, gapsWithOneHand, invalid }) => {
    const bytes = !invalid && fragments.length === j2w68BankFragmentCount ? assembleJ2w68Bank(bank, fragments) : null;
    return { bank, requestFrame, lastFragmentFrame, fragmentIndexes: [...indexes].sort((a, b) => a - b),
      status: invalid ? 'invalid' : bytes ? 'complete' : 'incomplete',
      recordCount: bytes ? Math.floor(bytes.length / j2w68MagneticRecordBytes) : 0, fullHex: bytes ? hex(bytes) : null,
      handPacing: { observedGaps: Math.max(0, fragments.length - 1), gapsWithOneHand } };
  });
  // Only the observed 401 × 8-byte shape is projected. Other counts and
  // advertised sizes stay unknown; a short 401 stream stays partial.
  const programmingExchanges = pageExchanges.filter(
    (exchange): exchange is PageExchange<ProgrammingPageSelector> => programmingPageSelector(exchange.selector) !== null,
  );
  const macroRecordsByRequest = new Map<number, MacroDescriptorRecord[]>();
  const programmingPages = programmingExchanges.map(({ selector, requestFrame, lastFragmentFrame, fragments, indexes, invalid, total, advertisedLength }) => {
    const status = invalid ? 'invalid'
      : total !== programmingPageFragmentCount ? 'unknown'
        : fragments.length !== programmingPageFragmentCount ? 'partial'
          : advertisedLength !== programmingPageAdvertisedBytes ? 'unknown'
            : 'complete';
    const provenance = { selector, requestFrame, lastFragmentFrame, fragmentIndexes: [...indexes].sort((a, b) => a - b), status };
    if (status !== 'complete') {
      return { ...provenance, projectedBytes: null, projectedHex: null, candidateFullPrefixBytes: null,
        candidateFullPrefixHex: null, coordinateMatches: null, descriptorAllStepCount: null };
    }
    // A page advertises eight bytes per fragment but each nonfinal report still
    // carries the bank-sized twelve-byte payload. The projected page is the
    // advertised bytes; the candidate prefix keeps those unadvertised tails.
    const candidate = new Uint8Array(
      (programmingPageFragmentCount - 1) * pageCandidateFragmentBytes + programmingPageAdvertisedBytes,
    );
    const projected = new Uint8Array(programmingPageFragmentCount * programmingPageAdvertisedBytes);
    for (const payload of fragments) {
      const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
      const index = view.getUint16(5, true);
      projected.set(payload.subarray(8, 8 + programmingPageAdvertisedBytes), (index - 1) * programmingPageAdvertisedBytes);
      const length = index === programmingPageFragmentCount
        ? programmingPageAdvertisedBytes : pageCandidateFragmentBytes;
      candidate.set(payload.subarray(8, 8 + length), (index - 1) * pageCandidateFragmentBytes);
    }
    let coordinateMatches = 0;
    for (let key = 0; key < keyRows * keyColumns; key++) {
      const row = Math.floor(key / keyColumns) + 1;
      const column = key % keyColumns;
      const offset = key * programmingRecordBytes;
      if (candidate[offset + 17] === row && candidate[offset + 18] === column) coordinateMatches++;
    }
    const descriptorAllStepCount = readJ2w68MacroDescriptor(selector, candidate)?.allStepCount ?? null;
    if (descriptorAllStepCount !== null && descriptorAllStepCount > 0 &&
        descriptorAllStepCount * macroSequenceBytesPerStep <= macroSequenceBufferBytes) {
      const records = macroDescriptorRecords(candidate, descriptorAllStepCount);
      if (records) macroRecordsByRequest.set(requestFrame, records);
    }
    return {
      ...provenance, projectedBytes: projected.length, projectedHex: hex(projected),
      candidateFullPrefixBytes: candidate.length, candidateFullPrefixHex: hex(candidate), coordinateMatches, descriptorAllStepCount,
    };
  });
  const deviceConfigPages = pageExchanges.filter(
    (exchange): exchange is PageExchange<0x01> => exchange.selector === 0x01,
  ).map(summarizeFixedPage);
  const lightingPages = pageExchanges.filter(
    (exchange): exchange is PageExchange<0x06 | 0x11> => exchange.selector === 0x06 || exchange.selector === 0x11,
  ).map(summarizeFixedPage);
  const comboPages = pageExchanges.filter(
    (exchange): exchange is PageExchange<0x0d> => exchange.selector === 0x0d,
  ).map(summarizeFixedPage);
  const macros: MacroObservation[] = macroAccumulators.map(({ record, submission, steps, invalid }) => ({
    requestFrame: submission.frame,
    ...record,
    outputCompletion: submission.outputCompletion,
    stepIndexes: steps.map(step => step.index),
    steps: steps.map(({ index, delayMs, column, row, edge, submission: { frame, logicalHex, outputCompletion } }) =>
      ({ frame, logicalHex, index, delayMs, column, row, edge, outputCompletion })),
    status: invalid ? 'invalid' : steps.length !== record.stepCount ? 'partial' : 'observed',
  }));
  const programmingByRequest = new Map(programmingPages.map(page => [page.requestFrame, page]));
  const macroSequencePages = macroSequenceExchanges.map(exchange => {
    const { invalid, fragments, precedingDescriptorRequestFrame, interveningBarrier, ...request } = exchange;
    const descriptor = !invalid && precedingDescriptorRequestFrame !== null
      ? programmingByRequest.get(precedingDescriptorRequestFrame) : undefined;
    const precedingDescriptor = descriptor?.status === 'complete' && descriptor.descriptorAllStepCount !== null ? {
      selector: descriptor.selector, requestFrame: descriptor.requestFrame, allStepCount: descriptor.descriptorAllStepCount,
    } : null;
    const status = invalid ? 'invalid'
      : !fragments.length ? 'no-reply'
        : isCompleteMacroSequence(exchange) ? 'complete' : 'partial';
    // Strictly increasing, bounded indexes make a full count contiguous. The
    // stock receiver copies all 12 bytes except in the final fragment; this
    // establishes framing only, not step semantics or backing storage.
    const candidateFullHex = status === 'complete' ? fragments.map(({ index, total, advertisedLength, logicalHex }) => {
      const length = index === total ? advertisedLength : pageCandidateFragmentBytes;
      return logicalHex.slice(8 * 2, (8 + length) * 2);
    }).join('') : null;
    const records = precedingDescriptor && macroRecordsByRequest.get(precedingDescriptor.requestFrame);
    const hostLayoutCandidate = !interveningBarrier && candidateFullHex !== null && precedingDescriptor && records
      ? decodeMacroHostLayout(candidateFullHex, precedingDescriptor.allStepCount, records) : null;
    return { ...request, precedingDescriptor, fragments, status, candidateFullHex, hostLayoutCandidate };
  });
  return { device, reports, alternateHidInterrupts, banks, magneticWrites, deviceConfigPages, settingsWrites, programmingPages, programmingWrites, lightingPages, lightingWrites, comboPages, comboWrites, macroSequencePages, macros, ignored };
}
