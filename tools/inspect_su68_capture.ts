import {
  decodeJ2w68Bank, decodeJ2w68Input, decodeJ2w68Output, j2w68BankFinalWireBytes, j2w68BankFragmentCount,
} from './decode_j2w68.ts';

export const maxCaptureBytes = 32 * 1024 * 1024;
type Bank = 1 | 2 | 3;

const initNames: Readonly<Record<number, string>> = {
  0x00: 'INIT_START', 0x01: 'DEV_INIT', 0x0f: 'G24_INIT', 0x11: 'LIGHT_INIT',
  0x09: 'MC_INIT', 0x07: 'MT_INIT', 0x12: 'MONITOR_CFG_INIT',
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

interface BankExchange {
  bank: Bank;
  requestFrame: number;
  fragments: Uint8Array[];
  indexes: Set<number>;
  handCountAtLastFragment: number;
  gapsWithOneHand: number;
  invalid: boolean;
}

export function inspectSu68Capture(bytes: Uint8Array) {
  const device = identify(bytes);
  const reports: Array<{
    frame: number; direction: 'in' | 'out'; head: number; command?: number; init?: number; name?: string;
    version?: string; fragment?: { index: number; total: number }; crc?: number;
  }> = [];
  const ignored: Array<{ frame: number; reason: string }> = [];
  const exchanges: BankExchange[] = [];
  const pending = new Map<Bank, BankExchange>();
  const bankSubmissions = new Map<bigint, BankExchange>();
  let handSubmissions = 0;

  for (const p of packets(bytes)) {
    if (p.frame <= device.frame || p.bus !== device.bus || p.address !== device.address) continue;
    if (p.transfer !== 1 || (p.endpoint !== 0x83 && p.endpoint !== 0x03)) continue;
    const direction = p.endpoint === 0x83 ? 'in' : 'out';
    if (direction === 'out' && p.completion) {
      const exchange = bankSubmissions.get(p.irp);
      bankSubmissions.delete(p.irp);
      if (p.status !== 0) {
        if (exchange) exchange.invalid = true;
        ignored.push({ frame: p.frame, reason: 'Output completion failed' });
      }
      continue;
    }
    if ((direction === 'in') !== p.completion) continue;
    if (direction === 'out') bankSubmissions.delete(p.irp);
    if (p.payload.length === 0 && p.status === 0 && !p.truncated) continue;
    if (p.truncated || p.payload.length !== 21 || p.payload[0] !== 0x04 || (p.completion && p.status !== 0)) {
      ignored.push({ frame: p.frame, reason: 'Invalid or incomplete MI_02 report' });
      // A lost report may be part of an open settings transfer.
      for (const exchange of pending.values()) exchange.invalid = true;
      continue;
    }
    const wire = new DataView(p.payload.buffer, p.payload.byteOffset + 1, 20);
    const logical = (direction === 'in' ? decodeJ2w68Input : decodeJ2w68Output)(0x04, wire);
    const entry: typeof reports[number] = { frame: p.frame, direction, head: logical[0] };
    if (logical[0] === 0x10) {
      entry.name = 'DEV_INFO';
      if (direction === 'in') entry.version = `${logical[8]}.${logical[9]}.${logical[10]}`;
    } else if (logical[0] === 0x04) {
      entry.name = 'HAND';
      if (direction === 'out') handSubmissions++;
    } else if (logical[0] === 0x08) {
      entry.command = logical[1];
      if (logical[1] === 0x31) entry.name = 'MAG_CFG';
      if (logical[1] === 0xdd) entry.name = 'IAP_MODE';
      if (logical[1] === 0) {
        const init = logical[2];
        entry.init = init;
        entry.name = initNames[init];
        const view = new DataView(logical.buffer, logical.byteOffset, logical.byteLength);
        if (direction === 'in' && init >= 0xc7 && init <= 0xc9) entry.crc = view.getUint32(8, true);
        if (init >= 0x19 && init <= 0x1b) {
          const bank = (init - 0x18) as Bank;
          if (direction === 'out') {
            const previous = pending.get(bank);
            const overlaps = previous !== undefined && (previous.invalid || previous.fragments.length !== j2w68BankFragmentCount);
            if (overlaps) previous.invalid = true;
            const exchange: BankExchange = {
              bank, requestFrame: p.frame, fragments: [], indexes: new Set(),
              handCountAtLastFragment: handSubmissions, gapsWithOneHand: 0, invalid: overlaps,
            };
            exchanges.push(exchange);
            pending.set(bank, exchange);
            bankSubmissions.set(p.irp, exchange);
          } else {
            const total = view.getUint16(3, true);
            const index = view.getUint16(5, true);
            entry.fragment = { index, total };
            const exchange = pending.get(bank);
            if (!exchange) ignored.push({ frame: p.frame, reason: 'Bank fragment without a captured request' });
            else if (total !== j2w68BankFragmentCount || index < 1 || index > total || exchange.indexes.has(index) ||
                (index === total && logical[7] !== j2w68BankFinalWireBytes)) {
              exchange.invalid = true;
              ignored.push({ frame: p.frame, reason: 'Invalid or duplicate bank fragment' });
            } else {
              if (exchange.fragments.length && handSubmissions - exchange.handCountAtLastFragment === 1) {
                exchange.gapsWithOneHand++;
              }
              exchange.handCountAtLastFragment = handSubmissions;
              exchange.indexes.add(index);
              exchange.fragments.push(logical);
            }
          }
        }
      }
    }
    reports.push(entry);
  }
  const banks = exchanges.map(({ bank, requestFrame, fragments, indexes, gapsWithOneHand, invalid }) => {
    const records = !invalid && fragments.length === j2w68BankFragmentCount ? decodeJ2w68Bank(bank, fragments).length : 0;
    return { bank, requestFrame, fragmentIndexes: [...indexes].sort((a, b) => a - b),
      status: invalid ? 'invalid' : records ? 'complete' : 'incomplete', recordCount: records,
      handPacing: { observedGaps: Math.max(0, fragments.length - 1), gapsWithOneHand } };
  });
  return { device, reports, banks, ignored };
}
