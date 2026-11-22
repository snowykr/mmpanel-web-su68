// A simulated SU68 settings interface for tests. It answers the generic INIT
// page reads, the startup prefix and the bank walk with the measured fragment
// shapes, paced by HAND, and applies settings frames through a small model of
// the measured firmware behaviour (or a test-supplied `onWrite`).
//
// Options: onWrite(logical, api) → status frames or undefined for the model;
// omitReceipts drops every non-SAVE_END reply; hardwareTimings delays SAVE_END
// by the measured amounts; saveEndDelayMs overrides that delay; receiptDelayMs
// delays every other reply; sendDelayMs
// (logical) → ms keeps sendReport pending. init.firmware sets DEV_INFO.
//
// The function is self-contained (no imports, no outer references) so browser
// smoke tests can inject `createFakeSu68.toString()` into a page.
export function createFakeSu68(init = {}, options = {}) {
  const hex = text => Uint8Array.from(text.match(/../g) ?? [], byte => parseInt(byte, 16));
  const toHex = bytes => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  const bytesOf = value => typeof value === 'string' ? hex(value) : Uint8Array.from(value);
  const txMask = hex('8e96ce6af272994858612758e89a7f0195eeed2f');
  const rxMask = hex('6a6d64663f2ef0430a41ea8f2bfce0e7d5527ba5');
  // selector: [fragments, advertised length of every fragment]
  const profiles = {
    0x00: [1, 4], 0x01: [2, 2], 0x02: [401, 8], 0x04: [401, 8], 0x13: [401, 8], 0x06: [19, 2], 0x07: [63, 6],
    0x08: [51, 12], 0x09: [9, 10], 0x0d: [19, 4], 0x0f: [1, 5], 0x11: [2, 6], 0x18: [38, 6],
    0x19: [88, 8], 0x1a: [88, 8], 0x1b: [88, 8],
  };
  const pages = {};
  for (const [selector, [count, advertised]] of Object.entries(profiles)) {
    const length = (count - 1) * 12 + advertised;
    const given = init.pages?.[selector];
    pages[selector] = given === undefined ? new Uint8Array(length) : bytesOf(given);
    if (pages[selector].length !== length) throw new Error(`Fake page 0x${Number(selector).toString(16)} must be ${length} bytes`);
  }
  const bankTokens = Array.from(init.bankTokens ?? [0x11111111, 0x22222222, 0x33333333]);
  const programmingSelectors = [0x02, 0x04, 0x13];
  const log = { writes: [], requests: [], hands: 0, statuses: [], versionReads: 0 };
  const firmware = Array.from(init.firmware ?? [1, 5, 7]);
  let pending = [];

  const reports = [{ reportId: 4, items: [{ reportSize: 8, reportCount: 20 }] }];
  const device = new EventTarget();
  Object.assign(device, {
    vendorId: 0x2233, productId: 0x0061, opened: false,
    collections: [{ usagePage: 0x0c, usage: 0, inputReports: reports, outputReports: reports }],
    async open() { device.opened = true; },
    async close() { device.opened = false; },
    async sendReport(reportId, data) {
      if (!device.opened || reportId !== 4 || data.length !== 20) throw new Error('Unexpected HID report');
      const logical = Uint8Array.from(data, (byte, i) => byte ^ txMask[i]);
      if (logical[0] === 0x04) {
        log.hands++;
        if (pending.length) emit(pending.shift());
        return;
      }
      if (pending.length) throw new Error('Fake SU68: request before the previous page finished');
      options.onRequest?.(logical, api);
      if (logical[0] === 0x08 && logical[1] === 0x00) return read(logical[2]);
      if (logical[0] === 0x10) {
        log.versionReads++;
        return emit(Uint8Array.of(0x10, 0, 0, 0, 0, 0, 0, 0, ...firmware, ...new Array(9).fill(0)));
      }
      log.writes.push(toHex(logical));
      let statuses = options.onWrite?.(logical, api);
      if (statuses === undefined) statuses = model(logical);
      if (options.omitReceipts) statuses = statuses.filter(s => bytesOf(s)[1] === 0xfe);
      for (const status of statuses) {
        const bytes = bytesOf(status);
        const delay = replyDelay(logical, bytes);
        if (delay > 0) setTimeout(() => emit(bytes), delay);
        else emit(bytes);
      }
      const sendDelay = options.sendDelayMs?.(logical) ?? 0;
      if (sendDelay > 0) await new Promise(resolve => setTimeout(resolve, sendDelay));
    },
  });

  // Measured SAVE_END delays on firmware 1.5.7 (claude-* captures), used when
  // `hardwareTimings` is set: magnetic ~170 ms, KEY ~615 ms, MixEnter ~340 ms,
  // DRIVER_ED ~380 ms, G24_SET ~180 ms. Receipts arrive at once.
  function replyDelay(logical, status) {
    if (options.saveEndDelayMs !== undefined && status[1] === 0xfe) return options.saveEndDelayMs;
    if (options.receiptDelayMs !== undefined && status[1] !== 0xfe) return options.receiptDelayMs;
    if (!options.hardwareTimings || status[1] !== 0xfe) return 0;
    const command = logical[1];
    if (command >= 0xc9 && command <= 0xcb) return 170;
    if ([0xc1, 0xc2, 0xc8].includes(command)) return 615;
    if (command === 0xc5) return 340;
    if (command === 0xf2) return 380;
    if (command === 0x0f) return 180;
    return 0;
  }

  function emit(logical) {
    const frame = new Uint8Array(20);
    frame.set(logical.subarray(0, 20));
    const wire = frame.map((byte, i) => byte ^ rxMask[i]);
    if (logical[0] === 0) log.statuses.push(toHex(frame));
    const event = new Event('inputreport');
    Object.assign(event, { reportId: 4, data: new DataView(wire.buffer) });
    device.dispatchEvent(event);
  }

  function read(selector) {
    log.requests.push(selector);
    if (selector >= 0xc7 && selector <= 0xc9) {
      const reply = Uint8Array.of(0x08, 0, selector, 1, 0, 1, 0, 4, 0, 0, 0, 0);
      new DataView(reply.buffer).setUint32(8, bankTokens[selector - 0xc7] >>> 0, true);
      return emit(reply);
    }
    const profile = profiles[selector];
    if (!profile) throw new Error(`Fake SU68 has no page 0x${selector.toString(16)}`);
    const [count, advertised] = profile;
    const page = pages[selector];
    const fragments = [];
    for (let index = 1; index <= count; index++) {
      const payload = new Uint8Array(20);
      payload.set([0x08, 0, selector, count & 0xff, count >> 8, index & 0xff, index >> 8, advertised]);
      payload.set(page.subarray((index - 1) * 12, Math.min(index * 12, page.length)), 8);
      fragments.push(payload);
    }
    emit(fragments.shift());
    pending = fragments;
  }

  const status = (...pairs) => {
    const frame = new Uint8Array(20);
    for (const [i, value] of pairs) frame[i] = value;
    return frame;
  };
  const saveEnd = () => status([1, 0xfe], [18, 0xff]);
  const dev = () => pages[0x01];

  // The measured effects, enough for the generic transaction. KEY frames are
  // left to the test (`onWrite`) because their page effects are fixture data.
  function model(logical) {
    const command = logical[1];
    if (command === 0x31 && logical[2] === 0x01) {
      const bank = pages[0x19 + logical[3]];
      const offset = (logical[4] * 15 + logical[5]) * 14;
      bank[offset] = logical[6];
      bank.set(logical.subarray(7, 19), offset + 2);
      return [status([1, 0xc9 + dev()[11]], [12, 0xff])];
    }
    if (command === 0x02) { dev().set(logical.subarray(2, 15), 0); return []; }
    if (command === 0x03 && [0x09, 0x0a, 0x0b].includes(logical[2])) {
      // Counter-strafe selectors: key_t.mode of W/A/S/D (or A/D for SNAP) on the active layer.
      const page = pages[programmingSelectors[dev()[2]]];
      const value = { 0x09: 4, 0x0a: 0, 0x0b: 5 }[logical[2]];
      const keys = logical[2] === 0x0b ? [[2, 1], [2, 3]] : [[1, 2], [2, 1], [2, 2], [2, 3]];
      for (const [row, col] of keys) page[8 + 64 * (row * 15 + col)] = value;
      return [status([1, [0xc1, 0xc2, 0xc8][dev()[2]]], [8, 0xff], [12, 0xff], [14, 0xff])];
    }
    if (command === 0x11) { pages[0x11].set(logical.subarray(2, 20), 0); return []; }
    if (command === 0x0f) { pages[0x0f][0] = logical[2]; return [saveEnd()]; }
    if (command === 0xf2) return [saveEnd()];
    const token = new DataView(logical.buffer, logical.byteOffset).getUint32(3, true);
    if (command >= 0xc9 && command <= 0xcb) { bankTokens[logical[2]] = token; return [saveEnd()]; }
    if ([0xc1, 0xc2, 0xc8].includes(command)) {
      new DataView(pages[programmingSelectors[logical[2]]].buffer).setUint32(0, token, true);
      return [saveEnd()];
    }
    if (command === 0xc5) { new DataView(pages[0x08].buffer).setUint32(0, token, true); return [saveEnd()]; }
    throw new Error(`Fake SU68 has no model for ${toHex(logical)}`);
  }

  const api = { pages, bankTokens, log, status, saveEnd, device, emit: frame => emit(bytesOf(frame)) };
  return api;
}
