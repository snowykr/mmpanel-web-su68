// A simulated SU68 settings interface for tests. It answers the generic INIT
// page reads, the startup prefix and the bank walk with the measured fragment
// shapes, paced by HAND, and applies settings frames through a small model of
// the measured firmware behaviour (or a test-supplied `onWrite`).
//
// Options: onWrite(logical, api) → status frames or undefined for the model;
// omitReceipts drops every non-SAVE_END reply; hardwareTimings delays SAVE_END
// by the measured amounts; saveEndDelayMs overrides that delay; receiptDelayMs
// delays every other reply; sendDelayMs
// (logical) → ms keeps sendReport pending after the frame landed; sendRejects
// (logical) → true rejects it before; openDelayMs keeps open() pending.
// init.firmware sets DEV_INFO.
//
// Macros and the sequence pages 0x03/0x05/0x14 follow the 2026-11-22/23
// captures (claude-f-macro, claude-j-macro2, claude-phys-stale, claude-w-limits*):
// a macro header gets no reply, the packs are collected and only the last one
// is answered by a KEY receipt, which also applies the record with six new
// firmware RAM words; a reset keeps the words. A sequence read returns the
// previous transfer buffer unless the previous request was the same selector
// (one request behind); its real content is the saved steps, and zeros while
// the layer has unsaved macro changes; with no steps it is 12 stale bytes of
// page 0x08. Every sequence reply is preceded, and one of three fragments or
// more is interrupted, by an unsolicited SAVE_END-class frame. Options:
// sequenceFresh drops the one-request-behind behaviour; noSequenceInterleave
// drops the unsolicited frames; sequenceDelayMs (1700 with hardwareTimings)
// delays a reply that carries saved steps. A macro write gets new firmware words
// sized by its step count unless it fits the record's allocation of this session. init.steps = { [layer]: { [record]: steps } }
// seeds saved steps (rows one-based). CBK frames are answered by SAVE_END.
// MixTop (`08 08 01`) and MixEnter (`08 09 01`) record frames follow the
// column-major rules of claude-x-auxmap/-memap (see mixTop and mixEnter below);
// MB (`08 05`) and MixCircle (`08 0b 00`) store the measured per-mode fields, and
// KEY sets replace any other assignment and clear a macro (claude-x-keyover).
// Every KEY set, reset, macro header and counter-strafe selector stores frame
// bytes 4–5 into the active page's all_step (claude-x-cs-allstep, sibling
// firmware); only the bare lock toggle leaves it. DKS with byte 19 = 1 gives all
// 75 records of the active page its interval (claude-x-dksall).
// stickyFlags starts with the ff flags a Fn release leaves on every later status
// frame; api.fnRelease() emits the Fn release's SAVE_END and turns them on.
//
// The keyboard keeps a saved copy of every table, updated by the save commands
// (KEY/MAG/ME CRC, 08 f2 and a Fn release, the self-saving CBK and G24_SET). A
// DEV frame whose fps_enhance or pfm_mode (0/1) differs from the current value
// reboots it as measured (claude-y-fps-20261123t074257z,
// claude-y-pfm-20261123t171153z): no reply, DEV saved from the frame,
// the device leaves `api.hid` after rebootDisconnectMs (181), every page returns
// to its saved copy, and a new device object connects after rebootReconnectMs
// (1690). rebootNoDisconnect / rebootNoReconnect suppress those steps,
// firmwareAfterReboot changes the DEV_INFO version, and
// onReboot(api) runs after the pages were restored. `api.device` is the current
// device object; `api.hid` is a navigator.hid stand-in (getDevices, connect and
// disconnect events, no chooser).
//
// Manual calibration (claude-mmpanel-cal-20261205t1355z): `08 30 01` (no reply)
// starts it; api.pressCalibrationKey(index) then streams `08 30 11` frames for
// that key (index 0–67, the stock-labelled positions in row-major order);
// `08 30 02` stores page 0x18 (min/max per pressed key, zero at the seven
// unbound positions; an unpressed labelled key keeps its record, an assumption:
// what the firmware stores for it is unknown), saves it and restarts like a
// reboot (no DEV change). The stored min of a pressed key is the lowest reading
// it streamed, as on the real keyboard (claude-mmpanel-calcancel-…).
// calibrationNoStore leaves page 0x18 unchanged; calibrationOtherUnit models a
// different SU68 coming back: a complete calibration whose minima are its own
// ('coincide': except the pressed keys, whose min equals what this run streamed).
// `08 30 03`/`04` (cancel, reset) and `08 33` (MAG_MODEL) throw: never sent.
// log.calibration records 'start', 'end' and the pressed indices. api.unplug() is a
// cable unplug (disconnect, no return); api.replug() plugs it back in afterwards.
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
  const log = { writes: [], requests: [], hands: 0, statuses: [], versionReads: 0, reboots: 0, calibration: [] };
  const driverSaved = [0x01, 0x11, 0x06, 0x09, 0x07];
  const firmware = Array.from(init.firmware ?? [1, 5, 7]);
  let pending = [];
  const sequenceSelectors = [0x03, 0x05, 0x14];
  // Saved and RAM macro steps per layer, by record index; `dirty` marks a layer
  // whose RAM macros differ from what was last saved.
  const steps = [0, 1, 2].map(layer => new Map(Object.entries(init.steps?.[layer] ?? {}).map(([k, v]) => [Number(k), v])));
  const dirty = [false, false, false];
  let pendingMacro = null;
  let wordCursor = 0x20003568;
  let lastTransfer = new Uint8Array(0);
  let lastSelector = null;
  // What a restart reloads: pages, bank tokens and macro steps as last saved.
  const saved = Object.fromEntries(Object.entries(pages).map(([selector, page]) => [selector, Uint8Array.from(page)]));
  const savedTokens = Array.from(bankTokens);
  const savedSteps = steps.map(map => new Map(map));
  const save = (...selectors) => { for (const selector of selectors) saved[selector] = Uint8Array.from(pages[selector]); };

  const reports = [{ reportId: 4, items: [{ reportSize: 8, reportCount: 20 }] }];
  let device = null;
  let connected = true;
  const gone = () => new DOMException('Fake SU68: the device left the bus', 'NetworkError');
  function makeDevice() {
    const own = new EventTarget();
    Object.assign(own, {
      vendorId: 0x2233, productId: 0x0061, productName: 'SU68', opened: false,
      collections: [{ usagePage: 0x0c, usage: 0, inputReports: reports, outputReports: reports }],
      async open() {
        // options.openDelayMs keeps the open pending, as a slow native open does.
        if (options.openDelayMs) await new Promise(resolve => setTimeout(resolve, options.openDelayMs));
        if (own !== device || !connected) throw gone();
        own.opened = true;
      },
      async close() { own.opened = false; },
      async sendReport(reportId, data) {
        if (own !== device || !connected) throw gone();
        if (!own.opened || reportId !== 4 || data.length !== 20) throw new Error('Unexpected HID report');
        // options.sendRejects(logical) makes a send reject without reaching the simulated firmware.
        if (options.sendRejects?.(Uint8Array.from(data, (byte, i) => byte ^ txMask[i]))) {
          throw new DOMException('Failed to write the report.', 'NotAllowedError');
        }
        return handle(data);
      },
    });
    return own;
  }
  device = makeDevice();
  const hid = new EventTarget();
  Object.assign(hid, {
    getDevices: async () => connected ? [device] : [],
    requestDevice: async () => { throw new Error('Fake SU68: no chooser'); },
  });
  const announce = (type, target) => hid.dispatchEvent(Object.assign(new Event(type), { device: target }));
  let calibrating = false;
  const calPressed = new Map();
  const calKeys = [];
  for (let row = 0; row < 5; row++) for (let col = 0; col < 15; col++) {
    if (!['2,12', '3,11', '4,3', '4,4', '4,6', '4,7', '4,8'].includes(`${row},${col}`)) calKeys.push(row * 15 + col);
  }

  async function handle(data) {
      const logical = Uint8Array.from(data, (byte, i) => byte ^ txMask[i]);
      if (logical[0] === 0x04) {
        log.hands++;
        // Unsolicited frames queued between fragments go out before the next one.
        while (pending.length && pending[0].status) emit(pending.shift().status);
        if (pending.length) emit(pending.shift());
        return;
      }
      if (pending.length) throw new Error('Fake SU68: request before the previous page finished');
      options.onRequest?.(logical, api);
      if (logical[0] === 0x08 && logical[1] === 0x00) {
        const selector = logical[2];
        const previous = lastSelector;
        lastSelector = selector;
        return sequenceSelectors.includes(selector) ? readSequence(selector, previous) : read(selector);
      }
      lastSelector = null;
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
  }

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
    if (command === 0x0d) return 173;
    return 0;
  }

  // After a Fn release every status frame carries the ff flags until a restart
  // (claude-studio-fnspam-*): SAVE_END at 12 and 16, KEY receipts at 8 and 12,
  // magnetic receipts at 6 and 10 (the "fixed press" shape).
  let sticky = options.stickyFlags === true;
  function emit(logical) {
    if (!connected) return;
    const frame = new Uint8Array(20);
    frame.set(logical.subarray(0, 20));
    if (sticky && frame[0] === 0) {
      if (frame[1] === 0xfe && frame[18] === 0xff) frame[12] = frame[16] = 0xff;
      else if ([0xc1, 0xc2, 0xc8].includes(frame[1]) && frame[14] === 0xff) frame[8] = frame[12] = 0xff;
      else if ([0xc9, 0xca, 0xcb].includes(frame[1]) && frame[12] === 0xff) frame[6] = frame[10] = 0xff;
    }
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
    lastTransfer = Uint8Array.from(page);
    const fragments = fragmentsOf(selector, page, count, advertised);
    emit(fragments.shift());
    pending = fragments;
  }

  function fragmentsOf(selector, body, count, advertised) {
    const fragments = [];
    for (let index = 1; index <= count; index++) {
      const payload = new Uint8Array(20);
      payload.set([0x08, 0, selector, count & 0xff, count >> 8, index & 0xff, index >> 8, advertised]);
      payload.set(body.subarray((index - 1) * 12, Math.min(index * 12, body.length)), 8);
      fragments.push(payload);
    }
    return fragments;
  }

  const le16 = (bytes, offset) => bytes[offset] | (bytes[offset + 1] << 8);
  const recordOffset = index => 8 + 64 * index;
  // The layer's sequence content: saved steps in row-major record order.
  function sequenceContent(layer) {
    const page = pages[programmingSelectors[layer]];
    const total = new DataView(page.buffer).getUint32(4, true);
    if (total === 0) return Uint8Array.from(pages[0x08].subarray(0, 12));
    const body = new Uint8Array(7 * total);
    if (dirty[layer]) return body;
    let base = 0;
    for (let index = 0; index < 75 && base < body.length; index++) {
      const o = recordOffset(index);
      if (page[o] !== 1) continue;
      const n = le16(page, o + 20);
      const list = steps[layer].get(index) ?? [];
      list.slice(0, n).forEach((step, i) => {
        body[base + 2 * i] = step.interval & 0xff;
        body[base + 2 * i + 1] = (step.interval >> 8) & 0xff;
        body[base + 2 * n + i] = step.button ? 1 : 0;
        body[base + 3 * n + i] = step.col;
        body[base + 4 * n + i] = step.row;
        body[base + 5 * n + i] = step.button ?? 0;
        body[base + 6 * n + i] = step.down ? 1 : 0;
      });
      base += 7 * n;
    }
    return body;
  }

  function readSequence(selector, previous) {
    log.requests.push(selector);
    const layer = sequenceSelectors.indexOf(selector);
    const real = sequenceContent(layer);
    let body = real;
    if (!options.sequenceFresh && previous !== selector) {
      body = new Uint8Array(real.length);
      body.set(lastTransfer.subarray(0, real.length));
    }
    lastTransfer = Uint8Array.from(body);
    const count = Math.ceil(body.length / 12);
    const advertised = body.length - 12 * (count - 1);
    const fragments = fragmentsOf(selector, body, count, advertised);
    if (!options.noSequenceInterleave) {
      emit(saveEnd(true));
      if (count >= 3) fragments.splice(Math.floor(count / 2), 0, { status: saveEnd(true) });
    }
    // claude-w-limits-save-*: after a save the replies that carry the saved steps
    // began ~1.7 s after the request (the stale first reply came at once).
    const saved = body === real && !dirty[layer] && real.length !== 12;
    const delay = saved ? options.sequenceDelayMs ?? (options.hardwareTimings ? 1700 : 0) : 0;
    const first = fragments.shift();
    pending = fragments;
    if (delay > 0) setTimeout(() => emit(first), delay);
    else emit(first);
  }

  const status = (...pairs) => {
    const frame = new Uint8Array(20);
    for (const [i, value] of pairs) frame[i] = value;
    return frame;
  };
  const dev = () => pages[0x01];
  const keyId = () => [0xc1, 0xc2, 0xc8][dev()[2]] ?? 0xc1;
  const magId = () => 0xc9 + (dev()[11] <= 2 ? dev()[11] : 0);
  // `sticky` adds the last KEY and magnetic ids at bytes 5 and 7, as the
  // unsolicited sequence frames and the CBK replies carry them.
  const saveEnd = (sticky = false) => sticky
    ? status([1, 0xfe], [5, keyId()], [7, magId()], [18, 0xff]) : status([1, 0xfe], [18, 0xff]);
  const keyReceipt = () => status([1, keyId()], [3, magId()], [14, 0xff]);

  // Factory key_t (j2w68FactoryKeyRecord in protocol/j2w68_protocol.ts).
  const dksPartners = { 17: [2, 2], 32: [1, 2], 31: [2, 3], 33: [2, 1], 58: [4, 13], 73: [3, 13], 72: [4, 14], 74: [4, 12] };
  function factoryRecord(row, col) {
    const record = new Uint8Array(64);
    const [dksRow, dksCol] = dksPartners[row * 15 + col] ?? [row, col];
    record[2] = 1; record[4] = 0xff; record[9] = row + 1; record[10] = col; record[23] = 1; record[24] = 30;
    record[53] = dksRow + 1; record[54] = dksCol; record[62] = 20;
    return record;
  }
  // The six step arrays of an n-step macro: LE16 intervals, then five byte arrays,
  // each with an 8-byte header and rounded up to 8 bytes. This reproduces every
  // measured spacing: 0x10 gaps for 2 and 4 steps, 24/16 for 6, 0x28 then 0x18 for
  // 16 steps, and 16-step blocks 0xa0 apart (claude-w-limits, claude-w-total-*).
  const round8 = value => Math.ceil(value / 8) * 8;
  // Record → step capacity of the words it was given in this power session.
  const allocations = [new Map(), new Map(), new Map()];
  function allocateWords(page, o, layer, index, count) {
    const view = new DataView(page.buffer);
    const words = Array.from({ length: 6 }, (_, i) => view.getUint32(o + 28 + 4 * i, true));
    // An edit within the record's allocation keeps its words
    // (claude-studio-macro-edit-combo-20261123t061335z, claude-w-limits runs 2–3).
    if (words.every(word => word !== 0) && (allocations[layer].get(index) ?? 0) >= count) return;
    const sizes = [round8(2 * count + 8), ...Array(5).fill(round8(count + 8))];
    const block = sizes.reduce((sum, size) => sum + size, 0);
    if (wordCursor + block > 0x2000ff00) wordCursor = 0x20003568;
    let at = wordCursor;
    sizes.forEach((size, i) => { view.setUint32(o + 28 + 4 * i, at, true); at += size; });
    wordCursor += block;
    allocations[layer].set(index, count);
  }

  function macroModel(logical) {
    const layer = dev()[2];
    const page = pages[programmingSelectors[layer]];
    if (logical[1] === 0x03 && logical[2] === 0x01 && (logical[8] >> 4) !== page[recordOffset(logical[6] * 15 + logical[7]) + 1]) {
      // claude-x-key2-20261123t150743z: a lock bit (byte 8 bit 4) that differs from
      // key_t.locked changes only the flag (both directions, bare frame measured).
      page[recordOffset(logical[6] * 15 + logical[7]) + 1] = logical[8] >> 4;
      return [keyReceipt()];
    }
    if (logical[1] === 0x03 && logical[2] === 0x01 && page[recordOffset(logical[6] * 15 + logical[7]) + 1] !== 0) {
      throw new Error(`Fake SU68 has no model for a set on a locked key ${toHex(logical)}`);
    }
    if (logical[1] === 0x03 && logical[2] === 0x01 && logical[8] === 1) {
      pendingMacro = { layer, row: logical[6], col: logical[7], count: le16(logical, 9), isRoll: logical[11],
        isCombo: logical[12], rollDelay: le16(logical, 13), allStep: le16(logical, 4), steps: [] };
      return [];
    }
    if (logical[1] === 0x04 && logical[2] === 0x01) {
      const macro = pendingMacro;
      if (logical[16] === 1 && (logical[18] !== 0 || ![1, 2, 4].includes(logical[17]))) throw new Error(`Fake SU68: unexpected mouse step ${toHex(logical)}`);
      if (!macro || macro.layer !== layer || le16(logical, 3) !== macro.count || le16(logical, 5) !== macro.steps.length ||
          logical[8] !== macro.col || logical[9] !== macro.row || le16(logical, 10) !== macro.count) {
        throw new Error(`Fake SU68: unexpected KEY_SEQ pack ${toHex(logical)}`);
      }
      // A mouse step (type 1) stores its button (byte 17) in the mouse array, column and row 0 (claude-x-mstep).
      macro.steps.push(logical[16] === 1
        ? { interval: le16(logical, 12), col: 0, row: 0, button: logical[17], down: logical[19] === 1 }
        : { interval: le16(logical, 12), col: logical[17], row: logical[18], down: logical[19] === 1 });
      if (macro.steps.length < macro.count) return [];
      const index = macro.row * 15 + macro.col;
      const o = recordOffset(index);
      // A macro over another assignment returns its fields to the defaults first
      // (claude-x-keyover-20261123t144443z); the words are reassigned below.
      if (page[o] !== 1) { const record = factoryRecord(macro.row, macro.col); record.set(page.subarray(o + 28, o + 52), 28); page.set(record, o); }
      page[o] = 1;
      page.set([macro.count & 0xff, macro.count >> 8, macro.isRoll, macro.isCombo, macro.rollDelay & 0xff, macro.rollDelay >> 8], o + 20);
      allocateWords(page, o, layer, index, macro.count);
      new DataView(page.buffer).setUint32(4, macro.allStep, true);
      steps[layer].set(index, macro.steps);
      dirty[layer] = true;
      pendingMacro = null;
      return [keyReceipt()];
    }
    if (logical[1] === 0x03 && logical[2] === 0x01 && [0, 2, 3, 4].includes(logical[8])) {
      // Remap, media, FN and DKS sets (claude-m-subcommands, claude-x-keyover-20261123t144443z):
      // the record returns to its factory image (words kept) and takes the new fields.
      // Over a macro the macro ends: words zero, page total from the frame, but the
      // step count, is_roll, is_combo and roll_delay (+20..+28) stay as they were
      // (claude-studio-clean-stale-20261123t152141z). Those bytes are never touched by
      // a set, so leftovers of an earlier set over a macro stay too.
      // Every set stores bytes 4–5 into all_step, over a macro or not (the
      // sibling-firmware `08 03` handler, docs/FIRMWARE_STATIC_ANALYSIS.md).
      const index = logical[6] * 15 + logical[7];
      const o = recordOffset(index);
      const record = factoryRecord(logical[6], logical[7]);
      const overMacro = page[o] === 1 && le16(page, o + 20) > 0;
      record.set(page.subarray(o + 20, o + 28), 20);
      new DataView(page.buffer).setUint32(4, le16(logical, 4), true);
      if (overMacro) {
        if (steps[layer].delete(index)) dirty[layer] = true;
      } else record.set(page.subarray(o + 28, o + 52), 28);
      const mode = logical[8];
      // MOD and DKS: type 0 stores the target row/column, type 1 the mouse button,
      // x, y and wheel (the target stays); MOD also stores mode and interval
      // (claude-x-key2: mouse click/wheel/move, rapid fire mode 2 interval 20, DKS mouse left).
      const target = at => {
        record[at] = logical[9];
        if (logical[9] === 1) { record[at + 3] = logical[10]; record.set(logical.subarray(11, 15), at + 4); record[at + 8] = logical[15]; }
        else { record[at + 1] = logical[10]; record[at + 2] = logical[11]; }
      };
      if (mode === 0) { target(8); record[17] = logical[16]; record.set(logical.subarray(17, 19), 18); }
      if (mode === 2) { record[0] = 2; record[2] = logical[9]; record[3] = logical[10]; }
      if (mode === 3) { record[0] = 3; record[4] = logical[9]; }
      if (mode === 4) { record[0] = 4; target(52); record.set(logical.subarray(17, 19), 62); }
      page.set(record, o);
      // claude-x-dksall-20261123t181930z: DKS with byte 19 = 1 gives every one of the
      // 75 records of the active page that dks.interval (record +62).
      if (mode === 4 && logical[19] === 1) {
        for (let i = 0; i < 75; i++) page.set(logical.subarray(17, 19), recordOffset(i) + 62);
      } else if (logical[19] !== 0) throw new Error(`Fake SU68 has no model for KEY byte 19 here ${toHex(logical)}`);
      return [keyReceipt()];
    }
    if (logical[1] === 0x03 && logical[2] === 0x02) {
      const index = logical[6] * 15 + logical[7];
      const o = recordOffset(index);
      const record = factoryRecord(logical[6], logical[7]);
      record.set(page.subarray(o + 28, o + 52), 28); // the six words stay
      page.set(record, o);
      new DataView(page.buffer).setUint32(4, le16(logical, 4), true);
      if (steps[layer].delete(index)) dirty[layer] = true;
      return [keyReceipt()];
    }
    return undefined;
  }

  // Per-key lighting (claude-x-auxmap/-memap-20261123t07*, claude-phys4-*). Both
  // tables are column-major: record col × 5 + row. MixTop: actived ff resets the
  // whole record to active 0, mode 1, ff ff 00 ff / 00 ff 00 ff (claude-x-mtreset); otherwise
  // active and mode are stored, mode 1 stores normally A,R,G,B, mode 2 breath R,G,B
  // (not A), mode 0 nothing else. No reply. MixEnter: a frame whose locked equals
  // the record's stores mode, custom and R,G,B; one that differs stores only
  // locked; follow is never stored. Answered by 00 c5 … except for mode 5.
  const meReceipt = () => hex('00c5641401ff01ffff0118181818181818180100');
  function mixTop(logical) {
    const [col, row, actived, mode] = logical.subarray(3, 7);
    if (col > 14 || row > 4) throw new Error(`Fake SU68: MixTop frame outside the matrix ${toHex(logical)}`);
    const record = pages[0x07].subarray((col * 5 + row) * 10, (col * 5 + row) * 10 + 10);
    // claude-x-mtreset-20261123t160417z: actived ff returns the whole record to the
    // default (active 0, mode 1, both colours), whatever the frame's mode.
    if (actived === 0xff) { record.set([0x00, 0x01, 0xff, 0xff, 0x00, 0xff, 0x00, 0xff, 0x00, 0xff], 0); return []; }
    record[0] = actived;
    record[1] = mode;
    if (mode === 1) record.set(logical.subarray(7, 11), 2);
    if (mode === 2) record.set(logical.subarray(8, 11), 7);
    return [];
  }
  // claude-x-me2-20261123t145756z: column/row ff ff address the unify header
  // ([6] mode, [7] custom, [8..11) R,G,B); cmd 2 resets a record to locked 0,
  // mode 1, custom 0, ff 00 ff, or the header to mode 1, ff 00 ff.
  function mixEnterReset(logical) {
    const [col, row] = logical.subarray(5, 7);
    const page = pages[0x08];
    if (col === 0xff && row === 0xff) { page[6] = 1; page.set([0xff, 0x00, 0xff], 8); return [meReceipt()]; }
    if (col > 14 || row > 4) throw new Error(`Fake SU68: MixEnter reset outside the matrix ${toHex(logical)}`);
    const o = 12 + (col * 5 + row) * 8;
    page[o] = 0; page[o + 1] = 1; page[o + 4] = 0; page.set([0xff, 0x00, 0xff], o + 5);
    return [meReceipt()];
  }
  function mixEnter(logical) {
    const [col, row, locked, mode, , custom] = logical.subarray(5, 11);
    if (col === 0xff && row === 0xff) {
      pages[0x08][6] = mode; pages[0x08][7] = custom; pages[0x08].set(logical.subarray(11, 14), 8);
      return [meReceipt()];
    }
    if (col > 14 || row > 4) throw new Error(`Fake SU68: MixEnter frame outside the matrix ${toHex(logical)}`);
    const o = 12 + (col * 5 + row) * 8;
    const record = pages[0x08];
    if (locked !== record[o]) record[o] = locked;
    else { record[o + 1] = mode; record[o + 4] = custom; record.set(logical.subarray(11, 14), o + 5); }
    return mode === 5 ? [] : [meReceipt()];
  }

  // MB (`08 05`): the preset becomes active and stores the fields of
  // J2W68_MB_STORED_FIELDS (protocol/j2w68_expect.ts); EQ stores its four configuration
  // fields; NONE, ASSOCIATE and DARK only the mode byte. No reply.
  const mbOrder = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23];
  const mbStored = { 2: 'r', 4: 's', 6: 'rs', 9: 'drs', 5: 'dcrs', 7: 'dcrs', 11: 'dcrs', 18: 'dcrs' };
  function mixButtom(logical) {
    const page = pages[0x06];
    const mode = logical[2];
    page[0] = mode;
    if (mode === 1) { page[2] = logical[8]; page[3] = logical[9]; page.set(logical.subarray(4, 8), 4); return []; }
    const k = mbOrder.indexOf(mode);
    if (k < 0) return [];
    const o = 8 + 10 * k;
    const stored = mbStored[mode] ?? 'crs';
    if (stored.includes('d')) page[o] = logical[3];
    if (stored.includes('c')) page[o + 2] = logical[8];
    if (stored.includes('r')) page.set(logical.subarray(9, 12), o + 3);
    if (stored.includes('s')) page.set(logical.subarray(4, 6), o + 6);
    return [];
  }
  // MC (`08 0b 00`): claude-x-gaps2-20261123t144238z. Mode → record k and stored fields.
  const mcRecords = { 1: [4, 's'], 2: [5, 's'], 3: [0, 'crs'], 4: [1, 's'], 5: [2, 's'], 6: [3, 's'], 7: [6, 'r'],
    8: [7, 'crs'], 9: [8, 'crs'], 10: [9, 'crs'], 11: [10, 'crs'], 12: [11, 'crs'], 13: [12, 'crs'] };
  function mixCircle(logical) {
    const page = pages[0x09];
    const mode = logical[3];
    page[0] = mode;
    const entry = mcRecords[mode];
    if (!entry) return [];
    const o = 2 + 8 * entry[0];
    if (entry[1].includes('c')) page[o] = logical[8];
    if (entry[1].includes('r')) page.set(logical.subarray(9, 12), o + 1);
    if (entry[1].includes('s')) page.set(logical.subarray(4, 6), o + 4);
    return [];
  }

  // The measured effects, enough for the generic transaction: magnetic, DEV,
  // LIGHT_CFG, MB, MC, MixTop, MixEnter, Combo, G24, the saves, KEY sets (remap,
  // DKS, FN, media; claude-x-keyover), resets, counter-strafe and macros. Tests
  // can still replace any frame's effect with `onWrite`.
  function model(logical) {
    const command = logical[1];
    const macro = macroModel(logical);
    if (macro !== undefined) return macro;
    if (command === 0x0d) {
      // CBK: trigger (1) or command (2) pairs as sent; reset (3) to 01 00 ff×20.
      const o = 22 * logical[3];
      if (logical[2] === 0x03) { pages[0x0d].set([1, 0], o); pages[0x0d].fill(0xff, o + 2, o + 22); }
      // CBK_CLEAR: every slot's pairs to ff, is_actived and byte 1 kept (claude-x-key2).
      else if (logical[2] === 0x08) { for (let slot = 0; slot < 10; slot++) pages[0x0d].fill(0xff, 22 * slot + 2, 22 * slot + 22); }
      else if (logical[2] === 0x01 || logical[2] === 0x02) {
        pages[0x0d][o] = logical[4];
        pages[0x0d].set(logical.subarray(5, 15), o + (logical[2] === 0x01 ? 2 : 12));
      } else throw new Error(`Fake SU68 has no model for ${toHex(logical)}`);
      save(0x0d);
      return [saveEnd(true)];
    }
    if (command === 0x31 && logical[2] === 0x01) {
      const bank = pages[0x19 + logical[3]];
      const offset = (logical[4] * 15 + logical[5]) * 14;
      bank[offset] = logical[6];
      bank.set(logical.subarray(7, 19), offset + 2);
      return [status([1, 0xc9 + dev()[11]], [12, 0xff])];
    }
    if (command === 0x31 && logical[2] === 0x02) {
      // claude-m-subcommands-20261122t194424z: the firmware default record
      // (rt_on 1, 50, 30, 30, 180, 30, 0), reserved byte kept; receipt as for a set.
      const bank = pages[0x19 + logical[3]];
      const offset = (logical[4] * 15 + logical[5]) * 14;
      bank[offset] = 1;
      bank.set([50, 0, 30, 0, 30, 0, 180, 0, 30, 0, 0, 0], offset + 2);
      return [status([1, 0xc9 + dev()[11]], [12, 0xff])];
    }
    if (command === 0x02) {
      // pfm_mode 2 and 3 are never sent; the keyboard's response to 2 (USB drops after every boot) is not modelled.
      if (logical[5] !== dev()[3] && logical[5] > 1) throw new Error(`Fake SU68 refuses pfm_mode ${logical[5]}`);
      if (logical[14] !== dev()[12] || logical[5] !== dev()[3]) { reboot(logical); return []; }
      dev().set(logical.subarray(2, 15), 0);
      return [];
    }
    if (command === 0x03 && [0x09, 0x0a, 0x0b].includes(logical[2])) {
      // Counter-strafe selectors: key_t.mode of W/A/S/D (or A/D for SNAP) on the active
      // layer, and bytes 4–5 into all_step (claude-x-cs-allstep-20261123t181817z: zeros
      // took a layer-3 total of 4 to 0; claude-x-cs-allstep2: `04 00` kept it).
      const page = pages[programmingSelectors[dev()[2]]];
      const value = { 0x09: 4, 0x0a: 0, 0x0b: 5 }[logical[2]];
      const keys = logical[2] === 0x0b ? [[2, 1], [2, 3]] : [[1, 2], [2, 1], [2, 2], [2, 3]];
      for (const [row, col] of keys) page[8 + 64 * (row * 15 + col)] = value;
      new DataView(page.buffer).setUint32(4, le16(logical, 4), true);
      return [status([1, [0xc1, 0xc2, 0xc8][dev()[2]]], [8, 0xff], [12, 0xff], [14, 0xff])];
    }
    if (command === 0x11) { pages[0x11].set(logical.subarray(2, 20), 0); return []; }
    if (command === 0x30 || command === 0x33) {
      const bare = logical.subarray(3).every(byte => byte === 0);
      if (command === 0x30 && logical[2] === 0x01 && bare) { calibrating = true; calPressed.clear(); log.calibration.push('start'); return []; }
      if (command === 0x30 && logical[2] === 0x02 && bare) { calibrationEnd(); return []; }
      throw new Error(`Fake SU68: ${toHex(logical.subarray(0, 4))} (calibration cancel/reset or MAG_MODEL) must never be sent`);
    }
    if (command === 0x05) return mixButtom(logical);
    if (command === 0x0b && logical[2] === 0x00) return mixCircle(logical);
    if (command === 0x08 && logical[2] === 0x01) return mixTop(logical);
    if (command === 0x09 && logical[2] === 0x01) return mixEnter(logical);
    if (command === 0x09 && logical[2] === 0x02) return mixEnterReset(logical);
    if (command === 0x0f) { pages[0x0f][0] = logical[2]; save(0x0f); return [saveEnd()]; }
    if (command === 0xf2) { save(...driverSaved); return [saveEnd()]; }
    const token = new DataView(logical.buffer, logical.byteOffset).getUint32(3, true);
    if (command >= 0xc9 && command <= 0xcb) {
      bankTokens[logical[2]] = token;
      save(0x19 + command - 0xc9);
      savedTokens[logical[2]] = token;
      return [saveEnd()];
    }
    if ([0xc1, 0xc2, 0xc8].includes(command)) {
      new DataView(pages[programmingSelectors[logical[2]]].buffer).setUint32(0, token, true);
      // The saved layer's steps are what the sequence page reports from now on.
      if (logical[2] === [0xc1, 0xc2, 0xc8].indexOf(command)) {
        dirty[logical[2]] = false;
        save(programmingSelectors[logical[2]]);
        savedSteps[logical[2]] = new Map(steps[logical[2]]);
      }
      return [saveEnd()];
    }
    if (command === 0xc5) { new DataView(pages[0x08].buffer).setUint32(0, token, true); save(0x08); return [saveEnd()]; }
    throw new Error(`Fake SU68 has no model for ${toHex(logical)}`);
  }

  // A Fn release on the keyboard: from now on statuses carry the ff flags, and the
  // keyboard sends its own SAVE_END (byte-identical to any other in this session).
  const fnRelease = () => { sticky = true; save(...driverSaved); emit(saveEnd(true)); };

  // A key pressed and released during calibration: stream frames whose reading
  // falls to the key's minimum and rises again on release (so the last frame is
  // not the minimum). The stored min is the lowest reading streamed.
  function pressCalibrationKey(index, { frames = 3 } = {}) {
    if (!calibrating) throw new Error('Fake SU68: no calibration is running');
    const position = calKeys[index];
    if (position === undefined) throw new Error('Fake SU68: calibration key index outside 0–67');
    log.calibration.push(index);
    const min = 1400 + index * 5;
    const max = 2600 + index * 4;
    calPressed.set(position, [min, max]);
    for (let i = 0; i < frames; i++) {
      const reading = max - Math.round(((max - min) * (i + 1)) / frames);
      emit(Uint8Array.of(0x08, 0x30, 0x11, 0, 0, index, reading & 0xff, reading >> 8, max & 0xff, max >> 8));
    }
    const released = min + Math.round((max - min) / 2);
    emit(Uint8Array.of(0x08, 0x30, 0x11, 0, 0, index, released & 0xff, released >> 8, max & 0xff, max >> 8));
  }
  function calibrationEnd() {
    calibrating = false;
    log.calibration.push('end');
    log.reboots++;
    if (!options.calibrationNoStore) {
      const page = pages[0x18];
      const view = new DataView(page.buffer, page.byteOffset, page.byteLength);
      for (let position = 0; position < 75; position++) {
        const own = calKeys.includes(position) && [1401 + position * 5, 2700 + position];
        const pressed = !options.calibrationOtherUnit ? calPressed.get(position)
          : options.calibrationOtherUnit === 'coincide' && calPressed.has(position) ? [calPressed.get(position)[0], 2700 + position] : own;
        if (!calKeys.includes(position)) page.fill(0, position * 6, position * 6 + 6);
        else if (pressed) { view.setUint16(position * 6, 0, true); view.setUint16(position * 6 + 2, pressed[0], true); view.setUint16(position * 6 + 4, pressed[1], true); }
      }
      save(0x18);
    }
    restart();
  }

  // FPS Enhance or pfm_mode: save DEV from the frame, leave the bus, reload every table as
  // last saved, then come back as a new device object.
  function reboot(logical) {
    log.reboots++;
    const image = Uint8Array.from(saved[0x01]);
    image.set(logical.subarray(2, 15), 0);
    saved[0x01] = image;
    restart();
  }
  function restart() {
    if (options.rebootNoDisconnect) return;
    setTimeout(() => {
      connected = false;
      device.opened = false;
      announce('disconnect', device);
      for (const [selector, page] of Object.entries(pages)) page.set(saved[selector]);
      bankTokens.splice(0, 3, ...savedTokens);
      savedSteps.forEach((map, layer) => { steps[layer] = new Map(map); dirty[layer] = false; });
      sticky = false;
      pending = [];
      pendingMacro = null;
      lastSelector = null;
      if (options.firmwareAfterReboot) firmware.splice(0, 3, ...options.firmwareAfterReboot);
      options.onReboot?.(api);
      if (options.rebootNoReconnect) return;
      setTimeout(() => {
        device = makeDevice();
        connected = true;
        announce('connect', device);
      }, options.rebootReconnectMs ?? 1690);
    }, options.rebootDisconnectMs ?? 181);
  }
  const api = { pages, bankTokens, log, status, saveEnd, keyReceipt, meReceipt, steps, dirty, hid, saved, fnRelease, pressCalibrationKey,
    emit: frame => emit(bytesOf(frame)) };
  Object.defineProperty(api, 'calibrating', { get: () => calibrating, enumerable: true });
  // A cable unplug: the device leaves the bus and does not come back.
  api.unplug = () => { connected = false; device.opened = false; announce('disconnect', device); };
  // Plugging it back in after unplug(): unsaved RAM edits are gone (every table as last
  // saved) and a new device object connects.
  api.replug = () => {
    if (connected) throw new Error('Fake SU68: replug() needs unplug() first');
    for (const [selector, page] of Object.entries(pages)) page.set(saved[selector]);
    bankTokens.splice(0, 3, ...savedTokens);
    savedSteps.forEach((map, layer) => { steps[layer] = new Map(map); dirty[layer] = false; });
    sticky = false;
    pending = [];
    pendingMacro = null;
    lastSelector = null;
    device = makeDevice();
    connected = true;
    announce('connect', device);
  };
  Object.defineProperty(api, 'device', { get: () => device, enumerable: true });
  return api;
}
