import { readJ2w68Layer1Macro, readJ2w68M1, readJ2w68MagneticState, readJ2w68Page, readJ2w68PageCrc, readJ2w68Version, type J2w68Trace, type J2w68Bank } from './read_j2w68.ts';
import { dksCommand, encodeJ2w68BacklightBrightnessFrame, encodeJ2w68FpsSpeedFrame, encodeJ2w68LayerFrame, encodeJ2w68LightingZoneFrame, eqLightPresetIndex, isCounterStrafePreimage, isOrdinaryProgrammingRecord, layerPage, programmingLayerConfigImage, lightEffect, lightOffset, lightPageSelector, lightingZonePageSelector, lightingZones, matchesStoredLightPreset, readBacklightBrightness, readFpsSpeed, readLightingZoneStates, readLightWrite, fnCommand, mediaCommand, encodeJ2w68DksClearRecord, encodeJ2w68DksRecord, encodeJ2w68DksSession, encodeJ2w68RemapSession, encodeJ2w68FnRecord, encodeJ2w68MediaRecord, encodeJ2w68ModeFrame, key5TypeOffset, remapPairOffset, readDksWrite, readModeWrite, readRemapWrite, readAssignmentClear, readCounterStrakeMode, readTypeWrite, type BacklightBrightness, type DksAssignment, type DksClear, type CounterStrakeMode, type FnAssignment, type FpsSpeed, type J2w68Layer, type LightingZone, type MediaAssignment, type RemapBinding } from './encode_j2w68_remap.ts';
import { decodeJ2w68Input, encodeJ2w68PageRead, frameJ2w68Output, j2w68ProgrammingPageProfile, type J2w68PageCrcOpcode } from './decode_j2w68.ts';

interface OpenHidDevice extends EventTarget {
  readonly opened: boolean;
  sendReport(reportId: number, data: Uint8Array<ArrayBuffer>): Promise<void>;
}

interface InputReport extends Event {
  reportId: number;
  data: DataView;
}

type SessionOptions = { trace?: J2w68Trace };

// Advanced assignment readback is only mapped for record 5 on layer 3.
export const advancedAssignmentKeyIndex = 5;
const advancedLayer = 3;
const advancedPageSelector = layerPage(advancedLayer);

function requireAdvancedAssignmentKey(keyIndex: number) {
  if (keyIndex !== advancedAssignmentKeyIndex) throw new RangeError('Advanced assignments are only supported for record 5 on layer 3.');
}

function requireAdvancedAssignmentPreimage(bytes: Uint8Array, lastOffset: number) {
  if (bytes.length <= lastOffset) throw new Error('Page 0x13 is too short to verify the assignment; no assignment record was sent.');
  const type = bytes[key5TypeOffset];
  if (type !== 0 && type !== mediaCommand && type !== fnCommand && type !== dksCommand) {
    throw new Error('Record 5 on layer 3 has a macro or unknown assignment type; no assignment record was sent.');
  }
}

function waitUntilAbortedOrDone<T>(signal: AbortSignal, operation: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    void Promise.resolve().then(() => {
      signal.throwIfAborted();
      return operation();
    }).then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

const layer1MacroRequest = encodeJ2w68PageRead(0x03);
// Captured immediately before the first 0x03 fragment after USB reconnect.
// This exact input is not a fragment, a receipt, or a reason to send HAND.
const layer1MacroInterleave = Uint8Array.of(
  0, 0xfe, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0,
);

// Buffer a single reply even during send(). Strict readers abort on duplicate
// or unpaced reports; the layer-1 macro read handles only its captured interleave.
async function withReportChannel<T>(
  device: OpenHidDevice, signal: AbortSignal | undefined,
  run: (transport: Parameters<typeof readJ2w68M1>[0], session: AbortSignal) => Promise<T>,
  { tolerateUnsolicited = false, macroSequence }: { tolerateUnsolicited?: boolean; macroSequence?: SessionOptions } = {},
) {
  if (!device.opened) throw new Error('The SU68 settings interface is not open');
  const overflow = new AbortController();
  const session = signal ? AbortSignal.any([signal, overflow.signal]) : overflow.signal;
  let expectingReply = false;
  let awaitingMacroFirstFragment = false;
  let sawMacroInterleave = false;
  let next: { reportId: number; data: DataView } | undefined;
  let waiter: ((frame: NonNullable<typeof next>) => void) | undefined;
  const onReport = (event: Event) => {
    if (session.aborted) return;
    if (!expectingReply) {
      // A write session answers with status frames the caller does not consume.
      if (tolerateUnsolicited) return;
      overflow.abort(new Error('Unexpected or duplicate SU68 input report'));
      return;
    }
    const { reportId, data } = event as InputReport;
    if (!(data instanceof DataView)) {
      overflow.abort(new Error('Missing WebHID input report data'));
      return;
    }
    if (awaitingMacroFirstFragment && !sawMacroInterleave && reportId === layer1MacroRequest.reportId &&
        data.byteLength === layer1MacroInterleave.length && sameBytes(decodeJ2w68Input(reportId, data), layer1MacroInterleave)) {
      sawMacroInterleave = true;
      try { macroSequence?.trace?.('rx', new Uint8Array(data.buffer, data.byteOffset, data.byteLength)); }
      catch (failure) { overflow.abort(failure); }
      return;
    }
    awaitingMacroFirstFragment = false;
    expectingReply = false;
    if (waiter) waiter({ reportId, data });
    else if (next) { if (!tolerateUnsolicited) overflow.abort(new Error('Unexpected burst of SU68 input reports')); }
    else next = { reportId, data };
  };
  device.addEventListener('inputreport', onReport);
  try {
    return await run({
      async send(reportId, data, deadline, expectsReply) {
        deadline.throwIfAborted();
        if (next || waiter || expectingReply) throw new Error('Previous SU68 reply has not been consumed');
        expectingReply = expectsReply;
        awaitingMacroFirstFragment = macroSequence !== undefined && expectsReply &&
          reportId === layer1MacroRequest.reportId && sameBytes(data, layer1MacroRequest.data);
        await waitUntilAbortedOrDone(deadline, () => device.sendReport(reportId, Uint8Array.from(data)));
      },
      async receive(deadline) {
        deadline.throwIfAborted();
        if (next) {
          const frame = next;
          next = undefined;
          return frame;
        }
        try {
          return await waitUntilAbortedOrDone(deadline, () => new Promise(resolve => {
            if (next) {
              const frame = next;
              next = undefined;
              resolve(frame);
            } else {
              waiter = frame => { waiter = undefined; resolve(frame); };
            }
          }));
        } finally {
          waiter = undefined;
        }
      },
    }, session);
  } finally {
    device.removeEventListener('inputreport', onReport);
  }
}

// The caller must select the verified MI_02 collection, own its open/close
// lifecycle, and abort on disconnect. Permission-only selection never invokes it.
export async function readJ2w68M1OnOpenHidDevice(
  device: OpenHidDevice, signal?: AbortSignal,
  { bank = 1, trace }: SessionOptions & { bank?: J2w68Bank } = {},
) {
  return withReportChannel(device, signal, (transport, session) =>
    readJ2w68M1(transport, {
      signal: session, bank, trace, randomTail: () => crypto.getRandomValues(new Uint8Array(19)),
    }));
}

export async function readJ2w68MagneticStateOnOpenHidDevice(device: OpenHidDevice, signal?: AbortSignal) {
  return withReportChannel(device, signal, (transport, session) =>
    readJ2w68MagneticState(transport, { signal: session, randomTail: () => crypto.getRandomValues(new Uint8Array(19)) }));
}

// Read-only page CRC query. Exactly one request and one reply per call and it
// never sends an editing report.
export async function readJ2w68PageCrcOnOpenHidDevice(
  device: OpenHidDevice, opcode: J2w68PageCrcOpcode, signal?: AbortSignal, { trace }: SessionOptions = {},
) {
  return withReportChannel(device, signal, (transport, session) =>
    readJ2w68PageCrc(transport, opcode, { signal: session, trace }));
}

// A transition replays one captured bare frame and must change only the
// preset index. Reapplying the active preset could overwrite its parameters.
export async function writeJ2w68LightOnOpenHidDevice(
  device: OpenHidDevice, index: number, signal?: AbortSignal,
  { trace, expectedPreimage }: SessionOptions & { expectedPreimage?: { preset: Uint8Array; zones: Uint8Array } } = {},
) {
  const effect = lightEffect(index);
  const readPage = (selector: typeof lightPageSelector | typeof lightingZonePageSelector) =>
    readJ2w68PageOnOpenHidDevice(device, selector, signal, { trace });
  const { candidateFullBytes: before } = await readPage(lightPageSelector);
  if (before === null) throw new Error('Preset selection requires the complete 218-byte page 0x06; no write was sent.');
  const { candidateFullBytes: zonesBefore } = await readPage(lightingZonePageSelector);
  if (zonesBefore === null) throw new Error('Preset selection requires the complete 18-byte page 0x11; no write was sent.');
  if (expectedPreimage !== undefined && (!sameBytes(before, expectedPreimage.preset) ||
      !sameBytes(zonesBefore, expectedPreimage.zones))) {
    throw new Error('Lighting pages no longer match the expected preimage; no write was sent.');
  }
  if (before[lightOffset] === index) return { alreadyActive: true } as const;
  if (index === eqLightPresetIndex || before[lightOffset] === eqLightPresetIndex) {
    throw new Error('Switching to or from EQ is not supported because EQ gains cannot be verified or restored. No settings were written.');
  }
  if (!matchesStoredLightPreset(before, effect)) {
    throw new Error(`The stored parameters for ${effect.label} differ from the captured preset. No settings were written.`);
  }
  const frame = frameJ2w68Output(Uint8Array.from(effect.frame));
  try {
    await withReportChannel(device, signal, async (transport, session) => {
      trace?.('tx', frame.data);
      await transport.send(frame.reportId, frame.data, session, false);
    }, { tolerateUnsolicited: true });
    const { candidateFullBytes: after } = await readPage(lightPageSelector);
    if (after === null) throw new Error('Expected the complete 218-byte page 0x06.');
    const { candidateFullBytes: zonesAfter } = await readPage(lightingZonePageSelector);
    if (zonesAfter === null) throw new Error('Expected the complete 18-byte page 0x11.');
    const preset = readLightWrite(before, after, index);
    const zonesChanged = !sameBytes(zonesBefore, zonesAfter);
    return { alreadyActive: false as const, ...preset, index, zonesChanged, applied: preset.applied && !zonesChanged };
  } catch (cause) {
    throw new Error('Preset write was not confirmed by complete readback of pages 0x06 and 0x11. The keyboard may have changed; nothing was restored.', { cause });
  }
}

function sameBytes(first: Uint8Array, second: Uint8Array) {
  if (first.byteLength !== second.byteLength) return false;
  for (let index = 0; index < first.byteLength; index++) if (first[index] !== second[index]) return false;
  return true;
}

async function sendLightingFrameAndReadBack(
  device: OpenHidDevice, frame: ReturnType<typeof frameJ2w68Output>, requested: Uint8Array,
  signal: AbortSignal | undefined, trace: J2w68Trace | undefined,
) {
  await withReportChannel(device, signal, async (transport, session) => {
    trace?.('tx', frame.data);
    await transport.send(frame.reportId, frame.data, session, false);
  }, { tolerateUnsolicited: true });
  const page = await readJ2w68PageOnOpenHidDevice(device, lightingZonePageSelector, signal, { trace });
  if (page.candidateFullBytes === null || !sameBytes(page.candidateFullBytes, requested)) {
    throw new Error('Page 0x11 did not match the exact requested 18-byte payload.');
  }
  return page;
}

// One named lighting switch is one bare `08 11` frame with no layer select and
// no teardown report. Only the sixteen exact stock page 0x11 payloads are
// admitted. An already-correct state returns the fresh page without a write.
// An optional expectedPreimage binds the write to the page the caller read
// before reopening the device. After a write attempt the complete page is reread
// and compared to the exact requested bytes. An unconfirmed result never triggers
// a retry because the first write may already have landed.
export async function writeJ2w68LightingZoneOnOpenHidDevice(
  device: OpenHidDevice, zone: LightingZone, enabled: boolean, signal?: AbortSignal,
  { trace, expectedPreimage }: SessionOptions & { expectedPreimage?: Uint8Array } = {},
) {
  if (!Object.hasOwn(lightingZones, zone)) throw new RangeError('Unknown lighting zone; no write was sent.');
  const before = await readJ2w68PageOnOpenHidDevice(device, lightingZonePageSelector, signal, { trace });
  const preimage = before.candidateFullBytes;
  const states = readLightingZoneStates(preimage);
  if (preimage === null || states === null) {
    throw new Error('Page 0x11 does not hold a recognized lighting zone state; no write was sent.');
  }
  if (expectedPreimage !== undefined && !sameBytes(preimage, expectedPreimage)) {
    throw new Error('Page 0x11 no longer matches the expected preimage; no write was sent.');
  }
  if (states[zone] === enabled) return { enabled, changed: false, page: before };
  const requested = Uint8Array.from(preimage);
  requested[lightingZones[zone].offset] = enabled ? 0x01 : 0x00;
  const frame = encodeJ2w68LightingZoneFrame(preimage, zone, enabled);
  try {
    const page = await sendLightingFrameAndReadBack(device, frame, requested, signal, trace);
    return { enabled, changed: true, page };
  } catch (cause) {
    throw new Error('Lighting zone write was not confirmed; the state may have changed, reread page 0x11 before trying again.', { cause });
  }
}

// Brightness has only two measured all-on states. A change must leave the
// separate backlight preset page byte-identical.
export async function writeJ2w68BacklightBrightnessOnOpenHidDevice(
  device: OpenHidDevice, brightness: BacklightBrightness, signal?: AbortSignal,
  { trace, expectedPreimage }: SessionOptions & { expectedPreimage?: Uint8Array } = {},
) {
  const { frame, payload } = encodeJ2w68BacklightBrightnessFrame(brightness);
  const before = await readJ2w68PageOnOpenHidDevice(device, lightingZonePageSelector, signal, { trace });
  const preimage = before.candidateFullBytes;
  const current = readBacklightBrightness(preimage);
  if (preimage === null || current === null) {
    throw new Error('Page 0x11 does not hold a recognized Back Light brightness state; no write was sent.');
  }
  if (expectedPreimage !== undefined && !sameBytes(preimage, expectedPreimage)) {
    throw new Error('Page 0x11 no longer matches the expected preimage; no write was sent.');
  }
  if (current === brightness) return { brightness, changed: false, page: before };
  const readPreset = () => readJ2w68PageOnOpenHidDevice(device, lightPageSelector, signal, { trace });
  const { candidateFullBytes: presetBefore } = await readPreset();
  if (presetBefore === null) {
    throw new Error('Back Light brightness requires the complete 218-byte page 0x06; no write was sent.');
  }
  try {
    const page = await sendLightingFrameAndReadBack(device, frame, payload, signal, trace);
    const { candidateFullBytes: presetAfter } = await readPreset();
    if (presetAfter === null || !sameBytes(presetBefore, presetAfter)) {
      throw new Error('Page 0x06 was not confirmed unchanged.');
    }
    return { brightness, changed: true, page };
  } catch (cause) {
    throw new Error('Back Light brightness write was not confirmed by complete readback of pages 0x06 and 0x11. The keyboard may have changed; nothing was restored.', { cause });
  }
}

// The FPS speed frame is only verified with the exact stock preset and all
// four zones on at full brightness. Confirm the complete images of both pages.
export async function writeJ2w68FpsSpeedOnOpenHidDevice(
  device: OpenHidDevice, speed: FpsSpeed, signal?: AbortSignal,
  { trace, expectedPreimage }: SessionOptions & { expectedPreimage?: Uint8Array } = {},
) {
  const { frame, payload } = encodeJ2w68FpsSpeedFrame(speed);
  const readPage = (selector: number) => readJ2w68PageOnOpenHidDevice(device, selector, signal, { trace });
  const before = await readPage(lightPageSelector);
  const preimage = before.candidateFullBytes;
  const current = readFpsSpeed(preimage);
  if (preimage === null || current === null) {
    throw new Error('Page 0x06 does not hold a recognized FPS speed state; no write was sent.');
  }
  if (expectedPreimage !== undefined && !sameBytes(preimage, expectedPreimage)) {
    throw new Error('Page 0x06 no longer matches the expected preimage; no write was sent.');
  }
  const zonesBefore = (await readPage(lightingZonePageSelector)).candidateFullBytes;
  if (zonesBefore === null || readBacklightBrightness(zonesBefore) !== 255) {
    throw new Error('Page 0x11 does not hold the exact all-on brightness-255 state; no write was sent.');
  }
  if (current === speed) return { speed, changed: false, page: before };

  try {
    await withReportChannel(device, signal, async (transport, session) => {
      trace?.('tx', frame.data);
      await transport.send(frame.reportId, frame.data, session, false);
    }, { tolerateUnsolicited: true });
    const page = await readPage(lightPageSelector);
    const zonesAfter = (await readPage(lightingZonePageSelector)).candidateFullBytes;
    if (page.candidateFullBytes === null || !sameBytes(page.candidateFullBytes, payload)) {
      throw new Error('Page 0x06 did not match the exact requested 218-byte payload.');
    }
    if (zonesAfter === null || !sameBytes(zonesAfter, zonesBefore)) {
      throw new Error('Page 0x11 did not match the original 18-byte payload.');
    }
    return { speed, changed: true, page };
  } catch (cause) {
    throw new Error('FPS speed write was not confirmed; the state may have changed, reread pages 0x06 and 0x11 before trying again.', { cause });
  }
}

// Full raw banks from magnetic-selector-current-baseline.pcap. Device-side
// CRC tokens are not stable content hashes and are not used as write guards.
const magneticSelectorBankHashes = [
  '8f7d5fc72856705f7d3fc92cb100c01d7dbd08fe76189e1ac773c54e7504254e',
  '3d35081cee266b1bac72482de481d9fac3c34efbc5ac3207126c2ba00daf91f6',
  '7716ac1eb6732383e80f207ebfc2a2fbcd97c3165317d2dcf2a76719c666fc24',
] as const;

async function rawBankHash(bytes: Uint8Array<ArrayBuffer>) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
}

// Activate a magnetic bank, not a Programming layer. Only the measured M1
// round trips are admitted, and the caller must own the open settings device.
export async function selectJ2w68MagneticBankOnOpenHidDevice(
  device: OpenHidDevice, from: J2w68Bank, to: J2w68Bank, signal?: AbortSignal,
  { trace }: SessionOptions = {},
) {
  if (!(from === 1 || from === 2 || from === 3) || !(to === 1 || to === 2 || to === 3) ||
      from === to || (from !== 1 && to !== 1)) {
    throw new RangeError('Only M1 ↔ M2 and M1 ↔ M3 magnetic switches are supported; no settings were written.');
  }
  if (await readJ2w68VersionOnOpenHidDevice(device, signal, { trace }) !== '1.5.7') {
    throw new Error('Magnetic switching requires firmware 1.5.7; no settings were written.');
  }
  const readScene = async () => {
    const magnetic = await readJ2w68MagneticStateOnOpenHidDevice(device, signal);
    const preset = (await readJ2w68PageOnOpenHidDevice(device, lightPageSelector, signal, { trace })).candidateFullBytes;
    const zones = (await readJ2w68PageOnOpenHidDevice(device, lightingZonePageSelector, signal, { trace })).candidateFullBytes;
    return { ...magnetic, preset, zones };
  };
  const before = await readScene();
  const expected = programmingLayerConfigImage(1);
  expected[11] = from - 1;
  if (!sameBytes(before.configuration, expected) || !before.preset || readFpsSpeed(before.preset) !== 10000 ||
      !before.zones || readBacklightBrightness(before.zones) !== 255 ||
      before.banks.length !== magneticSelectorBankHashes.length ||
      (await Promise.all(before.banks.map(bank => rawBankHash(bank.rawBank)))).some((hash, i) => hash !== magneticSelectorBankHashes[i])) {
    throw new Error('The current device configuration, banks or lighting differ from the measured state; no settings were written.');
  }
  expected[11] = to - 1;
  const frames = [
    frameJ2w68Output(Uint8Array.of(0x08, 0x02, ...expected, 0, 0, 0, 0)),
    frameJ2w68Output(Uint8Array.of(0x08, 0x11, ...before.zones)),
  ];
  try {
    await withReportChannel(device, signal, async (transport, session) => {
      for (const frame of frames) {
        trace?.('tx', frame.data);
        await transport.send(frame.reportId, frame.data, session, false);
      }
    }, { tolerateUnsolicited: true });
    const after = await readScene();
    if (!sameBytes(after.configuration, expected) || after.banks.length !== before.banks.length ||
        after.banks.some((bank, i) => !sameBytes(bank.rawBank, before.banks[i].rawBank)) ||
        !after.preset || !sameBytes(after.preset, before.preset) || !after.zones || !sameBytes(after.zones, before.zones)) {
      throw new Error('The complete magnetic or lighting readback did not match the requested transition.');
    }
    return after.banks[to - 1];
  } catch (cause) {
    throw new Error('Magnetic activation was not confirmed. The keyboard may have changed; nothing was retried or restored.', { cause });
  }
}

// Layer selection sends a whole device configuration. Admit only the measured
// active-M1 preimage, and independently confirm the full resulting DEV_INIT
// before any assignment report can follow.
export async function selectJ2w68LayerOnOpenHidDevice(
  device: OpenHidDevice, layer: J2w68Layer, signal?: AbortSignal, { trace }: SessionOptions = {},
) {
  const expected = programmingLayerConfigImage(layer);
  const readConfig = () => readJ2w68PageOnOpenHidDevice(device, 0x01, signal, { trace });
  const { candidateFullBytes: before } = await readConfig();
  if (before === null || before.length !== expected.length || before[2] > 2 ||
      !sameBytes(before, programmingLayerConfigImage(before[2] + 1))) {
    throw new Error('Programming writes require the complete measured active-M1 device configuration; no selector or edit was sent.');
  }
  const frame = encodeJ2w68LayerFrame(layer);
  try {
    await withReportChannel(device, signal, async (transport, session) => {
      trace?.('tx', frame.data);
      await transport.send(frame.reportId, frame.data, session, false);
    }, { tolerateUnsolicited: true });
    const { candidateFullBytes: after } = await readConfig();
    if (after === null || !sameBytes(after, expected)) throw new Error('Page 0x01 did not match the requested device configuration.');
  } catch (cause) {
    throw new Error('Programming selection was not confirmed. The keyboard may have changed; no edit or restoration was sent.', { cause });
  }
  return { layer, selector: layerPage(layer) };
}

function remapChangedUnexpectedBytes(before: Uint8Array, after: Uint8Array, binding: RemapBinding, applied: boolean) {
  const { headerBytes, recordBytes } = j2w68ProgrammingPageProfile;
  const record = headerBytes + binding.keyIndex * recordBytes;
  const row = record + 9;
  const column = record + 10;
  const modMode = record + 17;
  // The page token is opaque. The stock modifier capture also changed the
  // otherwise unprojected mod.mode byte from zero to the transmitted mode.
  for (let index = 4; index < before.length; index++) {
    if (before[index] === after[index]) continue;
    if (applied && (index === row || index === column ||
        (index === modMode && before[index] === 0 && after[index] === binding.mode))) continue;
    return true;
  }
  return false;
}

// A remap save is a three-frame session that the device answers with status frames
// the client does not use, so the write runs in a channel that tolerates them and
// the page reads run in strict channels. Verification compares the selected
// layer's page before and after the write. A mismatch never triggers a replay.
export async function remapJ2w68BindingOnOpenHidDevice(
  device: OpenHidDevice, binding: RemapBinding, signal?: AbortSignal,
  { trace, layer = 3 }: SessionOptions & { layer?: J2w68Layer } = {},
) {
  const selector = layerPage(layer);
  const offset = remapPairOffset(selector, binding.keyIndex);
  if (offset === null) throw new RangeError(`Remap record ${binding.keyIndex} is not supported on layer ${layer}.`);
  if (binding.mode !== 1) throw new RangeError('Only mode 1 remap writes are supported.');
  const frames = encodeJ2w68RemapSession(binding);
  const readPage = () => readJ2w68PageOnOpenHidDevice(device, selector, signal, { trace });
  const before = await readPage();
  if (!before.candidateFullBytes || !isOrdinaryProgrammingRecord(before.candidateFullBytes, binding.keyIndex)) {
    throw new Error('Remap requires a complete Programming page and an ordinary binding without stored steps; no settings were written.');
  }
  await selectJ2w68LayerOnOpenHidDevice(device, layer, signal, { trace });
  const selected = await readPage();
  if (!selected.candidateFullBytes || !sameBytes(selected.candidateFullBytes, before.candidateFullBytes)) {
    throw new Error('The Programming page changed during layer selection; no remap record was sent.');
  }
  await withReportChannel(device, signal, async (transport, session) => {
    for (const frame of frames) {
      trace?.('tx', frame.data);
      await transport.send(frame.reportId, frame.data, session, false);
    }
  }, { tolerateUnsolicited: true });
  const after = await readPage();
  const { applied, changed } = readRemapWrite(before.bytes, after.bytes, binding, selector);
  if (!after.candidateFullBytes || !isOrdinaryProgrammingRecord(after.candidateFullBytes, binding.keyIndex) ||
      (!applied && changed.length > 0) ||
      remapChangedUnexpectedBytes(before.candidateFullBytes, after.candidateFullBytes, binding, applied)) {
    throw new Error(`Remap write was not confirmed: page 0x${selector.toString(16)} changed unexpectedly. The keyboard may have changed; no second write was sent.`);
  }
  return { applied, page: after.bytes, changed };
}

// A DKS assignment is a three-frame session with a KEY_MODE 4 record. This
// projection readback checks the mode and interval; the trigger is stored in
// dks_key_t (complete page only) and is not checked here.
// Clear is a separate action, not a way to restore an earlier assignment.
export async function writeJ2w68DksOnOpenHidDevice(
  device: OpenHidDevice, request: DksAssignment | DksClear, signal?: AbortSignal, { trace }: SessionOptions = {},
) {
  requireAdvancedAssignmentKey(request.keyIndex);
  const readPage = () => readJ2w68PageOnOpenHidDevice(device, advancedPageSelector, signal, { trace });
  const isClear = !('row' in request);
  const record = isClear ? encodeJ2w68DksClearRecord(request) : encodeJ2w68DksRecord(request);
  const write = () => withReportChannel(device, signal, async (transport, session) => {
    for (const frame of encodeJ2w68DksSession(record)) {
      trace?.('tx', frame.data);
      await transport.send(frame.reportId, frame.data, session, false);
    }
  }, { tolerateUnsolicited: true });

  await selectJ2w68LayerOnOpenHidDevice(device, advancedLayer, signal, { trace });
  const before = await readPage();
  requireAdvancedAssignmentPreimage(before.bytes, isClear ? 226 : 262);
  await write();
  const after = await readPage();
  if (isClear) {
    const clear = readAssignmentClear(before.bytes, after.bytes);
    return {
      applied: clear.applied, cleared: clear.applied, page: after.bytes,
      typeOffset: null, changed: clear.changed, unexpected: [] as number[],
    };
  }
  const result = readDksWrite(before.bytes, after.bytes, dksCommand, request.interval);
  return {
    applied: result.applied, cleared: false, page: after.bytes,
    typeOffset: result.typeOffset, changed: result.changed, unexpected: result.unexpected,
  };
}

// FN and media share the DKS session shape. Readback checks the mapped type
// byte for record 5 and, for media, the two mapped payload bytes.
export async function writeJ2w68TypeOnOpenHidDevice(
  device: OpenHidDevice, request: FnAssignment | MediaAssignment, kind: 'fn' | 'media',
  signal?: AbortSignal, { trace }: SessionOptions = {},
) {
  requireAdvancedAssignmentKey(request.keyIndex);
  const readPage = () => readJ2w68PageOnOpenHidDevice(device, advancedPageSelector, signal, { trace });
  const record = kind === 'fn' ? encodeJ2w68FnRecord(request) : encodeJ2w68MediaRecord(request as MediaAssignment);
  const write = () => withReportChannel(device, signal, async (transport, session) => {
    for (const frame of encodeJ2w68DksSession(record)) {
      trace?.('tx', frame.data);
      await transport.send(frame.reportId, frame.data, session, false);
    }
    await new Promise(resolve => setTimeout(resolve, 300));
  }, { tolerateUnsolicited: true });

  await selectJ2w68LayerOnOpenHidDevice(device, advancedLayer, signal, { trace });
  const before = await readPage();
  requireAdvancedAssignmentPreimage(before.bytes, kind === 'fn' ? key5TypeOffset : 223);
  await write();
  const after = await readPage();
  const expected = kind === 'fn' ? [fnCommand] : [mediaCommand, (request as MediaAssignment).mediaType, (request as MediaAssignment).mediaIndex];
  const result = readTypeWrite(before.bytes, after.bytes, expected);
  return { applied: result.applied, kind, page: after.bytes, changed: result.changed, values: result.values };
}

const counterStrafeStatus = Uint8Array.of(
  0, 0xc8, 0, 0, 0, 0, 0, 0, 0xff, 0, 0, 0, 0xff, 0, 0xff, 0, 0, 0, 0, 0,
);
const counterStrafeStatusWithC9 = Uint8Array.of(
  0, 0xc8, 0, 0xc9, 0, 0, 0, 0, 0xff, 0, 0, 0, 0xff, 0, 0xff, 0, 0, 0, 0, 0,
);

// Confirm a bare counter-strafe selector against complete layer-3 images.
export async function writeJ2w68ModeOnOpenHidDevice(
  device: OpenHidDevice, mode: CounterStrakeMode, signal?: AbortSignal, { trace }: SessionOptions = {},
) {
  const frame = encodeJ2w68ModeFrame(mode);
  const readPage = () => readJ2w68PageOnOpenHidDevice(device, advancedPageSelector, signal, { trace });
  const write = () => withReportChannel(device, signal, async (transport, session) => {
    // A real WASD command returned this status after 2 seconds. Wait for it
    // before asking for 0x13 so it cannot race the first page fragment.
    const deadline = AbortSignal.any([session, AbortSignal.timeout(6500)]);
    try {
      trace?.('tx', frame.data);
      await transport.send(frame.reportId, frame.data, deadline, true);
      const { reportId, data } = await transport.receive(deadline);
      deadline.throwIfAborted();
      trace?.('rx', new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
      const logical = decodeJ2w68Input(reportId, data);
      if (!sameBytes(logical, counterStrafeStatus) &&
          !sameBytes(logical, counterStrafeStatusWithC9)) throw new Error('Unexpected mode status.');
    } catch (cause) {
      throw new Error('Counter-strafe status was not confirmed. Read page 0x13 to check the device; nothing was retried or restored.', { cause });
    }
  });

  const { candidateFullBytes: before } = await readPage();
  if (!isCounterStrafePreimage(before)) {
    throw new Error('Counter-strafe requires a complete page 0x13 with a recognized four-byte mode preimage; no settings were written.');
  }
  await selectJ2w68LayerOnOpenHidDevice(device, advancedLayer, signal, { trace });
  const { candidateFullBytes: selected } = await readPage();
  if (!selected || !sameBytes(selected, before)) {
    throw new Error('Page 0x13 changed during layer selection; no counter-strafe mode frame was sent.');
  }
  await write();
  const after = await readPage();
  if (!after.candidateFullBytes) {
    throw new Error('Counter-strafe write was not confirmed: a complete page 0x13 was not returned. The keyboard may have changed; nothing was restored.');
  }
  const result = readModeWrite(before, after.candidateFullBytes, mode);
  return {
    applied: result.applied, mode, changed: result.changed, expected: result.expected,
    state: readCounterStrakeMode(after.selector, after.candidateFullBytes), page: after.bytes,
  };
}

// Read-only whole-page query. One request, then one HAND-paced fragment per
// advertised fragment count. It never sends an editing report.
export async function readJ2w68PageOnOpenHidDevice(
  device: OpenHidDevice, selector: number, signal?: AbortSignal, { trace }: SessionOptions = {},
) {
  return withReportChannel(device, signal, (transport, session) =>
    readJ2w68Page(transport, selector, {
      signal: session, trace, randomTail: () => crypto.getRandomValues(new Uint8Array(19)),
    }));
}

export async function readJ2w68Layer1MacroOnOpenHidDevice(
  device: OpenHidDevice, signal?: AbortSignal, { trace }: SessionOptions = {},
) {
  return withReportChannel(device, signal, (transport, session) =>
    readJ2w68Layer1Macro(transport, {
      signal: session, trace, randomTail: () => crypto.getRandomValues(new Uint8Array(19)),
    }), { macroSequence: { trace } });
}

// Read-only device information query. It sends exactly one request and
// consumes exactly one reply.
export async function readJ2w68VersionOnOpenHidDevice(
  device: OpenHidDevice, signal?: AbortSignal, { trace }: SessionOptions = {},
) {
  return withReportChannel(device, signal, (transport, session) =>
    readJ2w68Version(transport, { signal: session, trace }));
}
