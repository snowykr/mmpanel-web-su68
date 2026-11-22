import { useEffect, useRef, useState } from 'react';
import { activateOwnedSu68MagneticBank, applyOwnedSu68Edit, applyOwnedSu68MagneticBatch, applyOwnedSu68M2SpaceHead, invalidateOwnedSu68FpsSpeedPage, isBoundFpsSpeedDevice, isBoundLightingDevice, isSu68SnapshotRestored, m2SpaceHeadTarget, readOwnedSu68Info, readOwnedSu68Layer1Macro, readOwnedSu68Page, readOwnedSu68PageCrcs, readOwnedSu68Session, remapOwnedSu68Binding, setOwnedSu68Dks, setOwnedSu68Light, setOwnedSu68Mode, setOwnedSu68Type, Su68BatchEditError, Su68RecoveryRequiredError, writeOwnedSu68BacklightBrightness, writeOwnedSu68FpsSpeed, writeOwnedSu68LightingZone,
  type LiveHid, type LivePage, type LiveSnapshot, type M2SpaceHeadTarget, type MagneticRecord, type Su68BatchChange } from './liveReadSession';
import { lightPageSelector, lightingZonePageSelector, lightingZones, layerPage, readBacklightBrightness, readCounterStrakeMode, readFpsSpeed, readProgrammingBindings, readReportedLightingPage, type BacklightBrightness, type CounterStrakeMode, type FpsSpeed, type J2w68Layer, type LightingZone } from '../../tools/encode_j2w68_remap';
import { j2w68ComboPageSelector, readJ2w68ComboBaseline, readJ2w68DeviceConfig, readJ2w68MacroDescriptor } from '../../tools/decode_j2w68';
import type { J2w68Bank } from '../../tools/read_j2w68';

const traceLimit = 120;
function hex(wire: Uint8Array) {
  return Array.from(wire, value => value.toString(16).padStart(2, '0')).join(' ');
}

export function su68BatchValueMax(field: Su68BatchChange['field']) {
  return field === 'rtFlag' ? 1 : 65535;
}

export type LivePageSummary = {
  selector: number;
  fragments: number;
  head: string;
  bytes: number;
  candidateBytes: number | null;
  mode: CounterStrakeMode | 'unknown' | null;
  bindings: ReturnType<typeof readProgrammingBindings>;
  macroDescriptor: ReturnType<typeof readJ2w68MacroDescriptor>;
  macro?: Awaited<ReturnType<typeof readOwnedSu68Layer1Macro>>['macro'];
  combo: ReturnType<typeof readJ2w68ComboBaseline>;
  deviceConfig?: ReturnType<typeof readJ2w68DeviceConfig>;
  wirelessAirRate?: number;
  lightingPreset?: { activeIndex: number; normalCustom: number; normalRgb: string; eqConfig: string };
};

type BatchResult = Su68BatchChange & { applied: number; skipped: number; failure: Su68BatchEditError | null };
export type LiveBatchSummary = BatchResult & { readback: ReturnType<Su68BatchEditError['compareReadback']> };

export function useLiveRead() {
  const [status, setStatus] = useState<'idle' | 'reading' | 'ready' | 'error'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<LiveSnapshot | null>(null);
  const [bank, setBank] = useState<J2w68Bank>(1);
  const [firmware, setFirmware] = useState<string | null>(null);
  const [pageCrcs, setPageCrcs] = useState<readonly { opcode: number; crc: number }[] | null>(null);
  const [page, setPage] = useState<LivePageSummary | null>(null);
  const [remap, setRemap] = useState<string | null>(null);
  const [lightingReadback, setLightingReadback] = useState<{ page: LivePage; note?: string } | null>(null);
  const lightingBytes = lightingReadback?.page.candidateFullBytes ?? null;
  const brightness = readBacklightBrightness(lightingBytes);
  const brightnessTarget: BacklightBrightness | null = brightness === null ? null : brightness === 255 ? 216 : 255;
  const reportedLighting = readReportedLightingPage(lightingBytes);
  const lighting = lightingReadback && {
    states: reportedLighting?.states ?? null, brightness: reportedLighting?.brightness ?? null,
    zoneWritable: reportedLighting?.zoneWritable ?? false, brightnessTarget, note: lightingReadback.note,
  };
  const [fpsSpeedReadback, setFpsSpeedReadback] = useState<{ page: LivePage; note?: string } | null>(null);
  const currentFpsSpeed = readFpsSpeed(fpsSpeedReadback?.page.candidateFullBytes ?? null);
  const fpsSpeed: { speed: FpsSpeed; target: FpsSpeed; note?: string } | null = currentFpsSpeed === null ? null : {
    speed: currentFpsSpeed,
    target: currentFpsSpeed === 10000 ? 10426 : 10000,
    note: fpsSpeedReadback?.note,
  };
  const [trace, setTrace] = useState<readonly string[]>([]);
  function record(direction: 'tx' | 'rx', wire: Uint8Array) {
    const line = `${direction === 'tx' ? '→' : '←'} ${hex(wire)}`;
    if (mounted.current) setTrace(lines => [...lines.slice(-(traceLimit - 1)), line]);
  }
  const [previous, setPrevious] = useState<{ record: MagneticRecord; baseline: LiveSnapshot } | null>(null);
  const [batch, setBatch] = useState<BatchResult | null>(null);
  const [m2SpaceHead, setM2SpaceHead] = useState<{ target: M2SpaceHeadTarget; note: string } | null>(null);
  const [recovery, setRecovery] = useState<Su68RecoveryRequiredError | null>(null);
  const recoveryRef = useRef<Su68RecoveryRequiredError | null>(null);
  const active = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      active.current?.abort(new DOMException('Studio closed', 'AbortError'));
    };
  }, []);
  useEffect(() => {
    const hid = (navigator as Navigator & { hid?: LiveHid }).hid;
    if (!hid) return;
    const onDisconnect = (event: Event) => {
      setLightingReadback(current => current && isBoundLightingDevice(current.page, event) ? null : current);
      if (isBoundFpsSpeedDevice(hid, event)) {
        invalidateOwnedSu68FpsSpeedPage(hid);
        setFpsSpeedReadback(null);
      }
    };
    hid.addEventListener('disconnect', onDisconnect);
    return () => {
      hid.removeEventListener('disconnect', onDisconnect);
      invalidateOwnedSu68FpsSpeedPage(hid);
    };
  }, []);

  function clearFpsSpeedReadback() {
    const hid = (navigator as Navigator & { hid?: LiveHid }).hid;
    if (hid) invalidateOwnedSu68FpsSpeedPage(hid);
    setFpsSpeedReadback(null);
  }

  function requireRecovery(value: Su68RecoveryRequiredError | null) {
    recoveryRef.current = value;
    setRecovery(value);
  }
  function disconnect() {
    active.current?.abort(new DOMException('Session disconnected', 'AbortError'));
    setSnapshot(null);
    setPrevious(null);
    setBatch(current => current?.failure ? current : null);
    setM2SpaceHead(null);
    setFirmware(null);
    setPageCrcs(null);
    setPage(null);
    setRemap(null);
    setLightingReadback(null);
    clearFpsSpeedReadback();
    setTrace([]);
    if (!active.current) {
      setError(null);
      setStatus(recoveryRef.current ? 'error' : 'idle');
    }
  }

  async function read() {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    clearFpsSpeedReadback();
    const pendingRecovery = recoveryRef.current;
    setStatus('reading');
    setError(null);
    setSnapshot(null);
    setM2SpaceHead(null);
    const hid = window.isSecureContext ? (navigator as Navigator & { hid?: LiveHid }).hid : undefined;
    try {
      if (!hid) throw new Error('Use desktop Chromium on HTTPS or localhost.');
      const bound = pendingRecovery?.baseline ?? snapshot ?? (bank === 1 ? batch?.failure?.baseline : undefined);
      const result = await readOwnedSu68Session(hid, controller.signal, bound, { bank, trace: record });
      controller.signal.throwIfAborted();
      if (mounted.current) {
        setSnapshot(result);
        setPrevious(value => value && isSu68SnapshotRestored(result, value.baseline) ? value : null);
        if (pendingRecovery) {
          if (isSu68SnapshotRestored(result, pendingRecovery.baseline)) requireRecovery(null);
          else {
            setLightingReadback(null);
            setError('The original bank has not been restored. Settings writes remain blocked.');
            setStatus('error');
            return;
          }
        }
        setStatus('ready');
      }
    } catch (failure) {
      if (mounted.current) {
        if (failure instanceof Su68RecoveryRequiredError) requireRecovery(failure);
        setSnapshot(null);
        setLightingReadback(null);
        setError(failure instanceof Error ? failure.message : String(failure));
        setStatus('error');
      }
    } finally {
      active.current = null;
    }
  }
  async function apply(record: MagneticRecord, restoring: boolean) {
    if (active.current || !snapshot || recoveryRef.current) return;
    const controller = new AbortController();
    active.current = controller;
    clearFpsSpeedReadback();
    setStatus('reading');
    setError(null);
    const hid = window.isSecureContext ? (navigator as Navigator & { hid?: LiveHid }).hid : undefined;
    try {
      if (!hid) throw new Error('Use desktop Chromium on HTTPS or localhost.');
      const result = await applyOwnedSu68Edit(hid, snapshot, record, controller.signal);
      controller.signal.throwIfAborted();
      if (mounted.current) {
        setSnapshot(result.snapshot);
        setPrevious(restoring ? null : { record: result.original, baseline: result.snapshot });
        setStatus('ready');
      }
    } catch (failure) {
      if (mounted.current) {
        if (failure instanceof Su68RecoveryRequiredError) requireRecovery(failure);
        setSnapshot(null);
        setLightingReadback(null);
        // A proven pre-send failure must not discard the bound undo record.
        // A subsequent read re-enables it only if its exact baseline still matches.
        setError(failure instanceof Error ? failure.message : String(failure));
        setStatus('error');
      }
    } finally { active.current = null; }
  }
  async function applyMagneticBatch(positions: readonly { row: number; column: number }[], change: Su68BatchChange) {
    if (active.current || !snapshot || recoveryRef.current) return;
    if (snapshot.bank !== 1 || snapshot.activeMagneticLayer !== 0) return;
    const { field, value } = change;
    if (!Number.isInteger(value) || value < 0 || value > su68BatchValueMax(field)) return;
    const changed = positions.some(({ row, column }) => {
      const record = snapshot.records.find(entry => entry.row === row && entry.column === column);
      return record !== undefined && record[field] !== value;
    });
    if (!changed) return;
    const controller = new AbortController();
    active.current = controller;
    clearFpsSpeedReadback();
    setStatus('reading');
    setError(null);
    setBatch(null);
    // A multi-record write replaces the baseline for the single-key undo flow.
    setPrevious(null);
    const hid = window.isSecureContext ? (navigator as Navigator & { hid?: LiveHid }).hid : undefined;
    try {
      if (!hid) throw new Error('Use desktop Chromium on HTTPS or localhost.');
      const result = await applyOwnedSu68MagneticBatch(hid, snapshot, positions, change, controller.signal);
      controller.signal.throwIfAborted();
      if (mounted.current) {
        setSnapshot(result.snapshot);
        setPrevious(null);
        setBatch({ ...change, applied: result.applied.length, skipped: result.skipped, failure: null });
        setStatus('ready');
      }
    } catch (failure) {
      if (mounted.current) {
        setLightingReadback(null);
        if (failure instanceof Su68BatchEditError) {
          setBatch({ ...change, applied: failure.applied.length, skipped: failure.skipped, failure });
        }
        const recoveryFailure = failure instanceof Su68BatchEditError && failure.cause instanceof Su68RecoveryRequiredError
          ? failure.cause
          : failure instanceof Su68RecoveryRequiredError ? failure : null;
        if (recoveryFailure) requireRecovery(recoveryFailure);
        setSnapshot(null);
        setPrevious(null);
        setError(failure instanceof Error ? failure.message : String(failure));
        setStatus('error');
      }
    } finally { active.current = null; }
  }
  async function writeM2SpaceHead(target: M2SpaceHeadTarget) {
    if (active.current || recoveryRef.current || !snapshot) return;
    // The hook repeats the core precondition so no report is attempted for an
    // inactive layer, another record, an unexpected constant, or a no-op.
    if (m2SpaceHeadTarget(snapshot) !== target) return;
    const controller = new AbortController();
    active.current = controller;
    clearFpsSpeedReadback();
    setStatus('reading');
    setError(null);
    setM2SpaceHead(null);
    const hid = window.isSecureContext ? (navigator as Navigator & { hid?: LiveHid }).hid : undefined;
    try {
      if (!hid) throw new Error('Use desktop Chromium on HTTPS or localhost.');
      const result = await applyOwnedSu68M2SpaceHead(hid, snapshot, target, controller.signal);
      controller.signal.throwIfAborted();
      // A fresh M2 readback with rtHead=target must again expose the exact
      // witnessed record, which makes the offered next value the opposite.
      if (m2SpaceHeadTarget(result) !== (target === 149 ? 150 : 149)) {
        throw new Error(`M2 readback did not confirm Space RT head ${target}.`);
      }
      if (mounted.current) {
        setSnapshot(result);
        setPrevious(null);
        setM2SpaceHead({ target, note: `Space (row 4, column 5) RT head ${target} confirmed. No other magnetic bank bytes or device configuration changed.` });
        setStatus('ready');
      }
    } catch (failure) {
      if (mounted.current) {
        setSnapshot(null);
        setPrevious(null);
        setM2SpaceHead(null);
        setLightingReadback(null);
        const message = failure instanceof Error ? failure.message : String(failure);
        setError(`M2 Space RT Head ${target} failed. Read a fresh M2 snapshot before trying again. ${message}`);
        setStatus('error');
      }
    } finally { active.current = null; }
  }
  async function activateMagneticBank(target: J2w68Bank) {
    if (active.current || recoveryRef.current || !snapshot) return;
    const controller = new AbortController();
    active.current = controller;
    clearFpsSpeedReadback();
    setLightingReadback(null);
    setPage(null);
    setPageCrcs(null);
    setPrevious(null);
    setBatch(current => current?.failure ? current : null);
    setM2SpaceHead(null);
    setStatus('reading');
    setError(null);
    const hid = window.isSecureContext ? (navigator as Navigator & { hid?: LiveHid }).hid : undefined;
    try {
      if (!hid) throw new Error('Use desktop Chromium on HTTPS or localhost.');
      const result = await activateOwnedSu68MagneticBank(hid, snapshot, target, controller.signal, { trace: record });
      controller.signal.throwIfAborted();
      if (mounted.current) {
        setSnapshot(result);
        setBank(result.bank);
        setStatus('ready');
      }
    } catch (failure) {
      if (mounted.current && !controller.signal.aborted) {
        setSnapshot(null);
        const message = failure instanceof Error ? failure.message : String(failure);
        setError(`Could not confirm M${target} activation. Read a fresh snapshot; no automatic restoration was attempted. ${message}`);
        setStatus('error');
      }
    } finally { active.current = null; }
  }
  async function readInfo() {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    clearFpsSpeedReadback();
    setStatus('reading');
    setError(null);
    const hid = window.isSecureContext ? (navigator as Navigator & { hid?: LiveHid }).hid : undefined;
    try {
      if (!hid) throw new Error('Use desktop Chromium on HTTPS or localhost.');
      const info = await readOwnedSu68Info(hid, controller.signal, snapshot ?? undefined, { trace: record });
      controller.signal.throwIfAborted();
      if (mounted.current) {
        setFirmware(info.firmware);
        setStatus(snapshot ? 'ready' : 'idle');
      }
    } catch (failure) {
      if (mounted.current) {
        setLightingReadback(null);
        setError(failure instanceof Error ? failure.message : String(failure));
        setStatus(snapshot ? 'ready' : 'error');
      }
    } finally { active.current = null; }
  }
  async function readPageCrcs() {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    clearFpsSpeedReadback();
    setStatus('reading');
    setError(null);
    const hid = window.isSecureContext ? (navigator as Navigator & { hid?: LiveHid }).hid : undefined;
    try {
      if (!hid) throw new Error('Use desktop Chromium on HTTPS or localhost.');
      const values = await readOwnedSu68PageCrcs(hid, controller.signal, snapshot ?? undefined, { trace: record });
      controller.signal.throwIfAborted();
      if (mounted.current) {
        setPageCrcs(values);
        setStatus(snapshot ? 'ready' : 'idle');
      }
    } catch (failure) {
      if (mounted.current) {
        setLightingReadback(null);
        setError(failure instanceof Error ? failure.message : String(failure));
        setStatus(snapshot ? 'ready' : 'error');
      }
    } finally { active.current = null; }
  }
  async function readPage(selector: number, readMacro = false) {
    if (active.current) return;
    setPage(null);
    const controller = new AbortController();
    active.current = controller;
    clearFpsSpeedReadback();
    setStatus('reading');
    setError(null);
    const hid = window.isSecureContext ? (navigator as Navigator & { hid?: LiveHid }).hid : undefined;
    try {
      if (!hid) throw new Error('Use desktop Chromium on HTTPS or localhost.');
      const options = { trace: record };
      const { page: result, macro } = readMacro
        ? await readOwnedSu68Layer1Macro(hid, controller.signal, snapshot ?? undefined, options)
        : { page: await readOwnedSu68Page(hid, controller.signal, selector, snapshot ?? undefined, options), macro: undefined };
      controller.signal.throwIfAborted();
      if (mounted.current) {
        const full = result.candidateFullBytes;
        // Read the retained MB_INIT bytes, not the short advertised projection.
        const lightingPreset = result.selector === lightPageSelector && full?.length === 218 ? {
          activeIndex: full[0], normalCustom: full[10], normalRgb: hex(full.subarray(11, 14)),
          eqConfig: hex(full.subarray(2, 8)),
        } : undefined;
        setPage({ selector: result.selector, fragments: result.fragments, bytes: result.bytes.length,
          candidateBytes: result.candidateFullBytes?.length ?? null,
          head: Array.from(result.bytes.slice(0, 32), value => value.toString(16).padStart(2, '0')).join(' '),
          mode: readCounterStrakeMode(result.selector, result.bytes), bindings: readProgrammingBindings(result),
          macroDescriptor: readJ2w68MacroDescriptor(result.selector, result.candidateFullBytes), macro,
          combo: result.selector === j2w68ComboPageSelector ? readJ2w68ComboBaseline(result.candidateFullBytes) : null,
          deviceConfig: result.selector === 0x01 ? readJ2w68DeviceConfig(result.candidateFullBytes) : undefined,
          wirelessAirRate: result.selector === 0x0f ? result.candidateFullBytes?.[0] : undefined, lightingPreset });
        if (result.selector === lightingZonePageSelector) setLightingReadback({ page: result });
        if (result.selector === lightPageSelector) {
          if (recoveryRef.current) invalidateOwnedSu68FpsSpeedPage(hid);
          else setFpsSpeedReadback({ page: result });
        }
        setStatus(snapshot ? 'ready' : 'idle');
      }
    } catch (failure) {
      if (mounted.current) {
        setLightingReadback(null);
        setError(failure instanceof Error ? failure.message : String(failure));
        setStatus(snapshot ? 'ready' : 'error');
      }
    } finally { active.current = null; }
  }
  function readLightingZones() {
    return readPage(lightingZonePageSelector);
  }
  async function writeRemap(keyIndex: number, row: number, column: number, layer: J2w68Layer) {
    if (active.current || recoveryRef.current) return;
    setPage(null);
    const controller = new AbortController();
    active.current = controller;
    clearFpsSpeedReadback();
    setStatus('reading');
    setError(null);
    setRemap(null);
    const hid = window.isSecureContext ? (navigator as Navigator & { hid?: LiveHid }).hid : undefined;
    try {
      if (!hid) throw new Error('Use desktop Chromium on HTTPS or localhost.');
      const result = await remapOwnedSu68Binding(hid, controller.signal,
        { keyIndex, row, column, mode: 1 }, snapshot ?? undefined, { trace: record, layer });
      controller.signal.throwIfAborted();
      if (mounted.current) {
        const pageLabel = `page 0x${layerPage(layer).toString(16)}`;
        setRemap(result.applied
          ? `Record ${keyIndex} on layer ${layer}: target pair changed to row ${row}, column ${column} on ${pageLabel}.`
          : `Remap for record ${keyIndex} on layer ${layer} was not confirmed: ${pageLabel} content did not change.`);
        setStatus(snapshot ? 'ready' : 'idle');
      }
    } catch (failure) {
      if (mounted.current) {
        setLightingReadback(null);
        setError(failure instanceof Error ? failure.message : String(failure));
        setStatus(snapshot ? 'ready' : 'error');
      }
    } finally { active.current = null; }
  }
  async function writeDks(keyIndex: number, row: number | null, column: number, interval: number) {
    if (active.current || recoveryRef.current) return;
    setPage(null);
    const controller = new AbortController();
    active.current = controller;
    clearFpsSpeedReadback();
    setStatus('reading');
    setError(null);
    setRemap(null);
    const hid = window.isSecureContext ? (navigator as Navigator & { hid?: LiveHid }).hid : undefined;
    try {
      if (!hid) throw new Error('Use desktop Chromium on HTTPS or localhost.');
      const request = row === null ? { keyIndex } : { keyIndex, row, column, interval };
      const result = await setOwnedSu68Dks(hid, controller.signal, request, snapshot ?? undefined, { trace: record });
      controller.signal.throwIfAborted();
      if (mounted.current) {
        setRemap(result.applied
          ? row === null
            ? `Record ${keyIndex} on layer 3: page 0x13 readback matched the expected clear.`
            : `Record ${keyIndex} on layer 3: page 0x13 readback matched the DKS command and ${interval} ms interval. The trigger cannot be read back.`
          : `Record ${keyIndex} on layer 3: page 0x13 did not confirm ${row === null ? 'the clear' : 'the DKS assignment'}. The keyboard may have changed; nothing was restored.`);
        setStatus(snapshot ? 'ready' : 'idle');
      }
    } catch (failure) {
      if (mounted.current) {
        setLightingReadback(null);
        setError(failure instanceof Error ? failure.message : String(failure));
        setStatus(snapshot ? 'ready' : 'error');
      }
    } finally { active.current = null; }
  }
  async function writeType(keyIndex: number, kind: 'fn' | 'media', mediaType: number, mediaIndex: number) {
    if (active.current || recoveryRef.current) return;
    setPage(null);
    const controller = new AbortController();
    active.current = controller;
    clearFpsSpeedReadback();
    setStatus('reading');
    setError(null);
    setRemap(null);
    const hid = window.isSecureContext ? (navigator as Navigator & { hid?: LiveHid }).hid : undefined;
    try {
      if (!hid) throw new Error('Use desktop Chromium on HTTPS or localhost.');
      const request = kind === 'fn' ? { keyIndex } : { keyIndex, mediaType, mediaIndex };
      const result = await setOwnedSu68Type(hid, controller.signal, request, kind, snapshot ?? undefined, { trace: record });
      controller.signal.throwIfAborted();
      if (mounted.current) {
        const label = kind === 'fn' ? 'FN' : 'Media';
        setRemap(result.applied
          ? `Record ${keyIndex} on layer 3: page 0x13 readback matched the requested ${label} fields.`
          : `Record ${keyIndex} on layer 3: page 0x13 did not confirm ${label}. The keyboard may have changed; nothing was restored.`);
        setStatus(snapshot ? 'ready' : 'idle');
      }
    } catch (failure) {
      if (mounted.current) {
        setLightingReadback(null);
        setError(failure instanceof Error ? failure.message : String(failure));
        setStatus(snapshot ? 'ready' : 'error');
      }
    } finally { active.current = null; }
  }
  async function writeMode(mode: CounterStrakeMode) {
    if (active.current || recoveryRef.current) return;
    setPage(null);
    const controller = new AbortController();
    active.current = controller;
    clearFpsSpeedReadback();
    setStatus('reading');
    setError(null);
    setRemap(null);
    const hid = window.isSecureContext ? (navigator as Navigator & { hid?: LiveHid }).hid : undefined;
    try {
      if (!hid) throw new Error('Use desktop Chromium on HTTPS or localhost.');
      const result = await setOwnedSu68Mode(hid, controller.signal, mode, snapshot ?? undefined, { trace: record });
      controller.signal.throwIfAborted();
      if (mounted.current) {
        const label = mode === 'off' ? 'off' : mode === 'snap' ? 'SNAP' : 'WASD DKS';
        setRemap(result.applied
          ? `Complete layer 3 page 0x13 readback confirmed ${label} counter-strafe.`
          : 'Complete layer 3 page 0x13 did not confirm the requested counter-strafe change. The keyboard may have changed; nothing was restored.');
        setStatus(snapshot ? 'ready' : 'idle');
      }
    } catch (failure) {
      if (mounted.current) {
        setLightingReadback(null);
        setError(failure instanceof Error ? failure.message : String(failure));
        setStatus(snapshot ? 'ready' : 'error');
      }
    } finally { active.current = null; }
  }
  async function writeLight(index: number) {
    if (active.current || recoveryRef.current) return;
    const controller = new AbortController();
    active.current = controller;
    clearFpsSpeedReadback();
    setStatus('reading');
    setError(null);
    setRemap(null);
    setLightingReadback(null);
    const hid = window.isSecureContext ? (navigator as Navigator & { hid?: LiveHid }).hid : undefined;
    try {
      if (!hid) throw new Error('Use desktop Chromium on HTTPS or localhost.');
      const result = await setOwnedSu68Light(hid, controller.signal, index, snapshot ?? undefined, { trace: record });
      controller.signal.throwIfAborted();
      if (mounted.current) {
        setRemap(result.alreadyActive
          ? `Backlight preset ${index} is already active; no settings were written.`
          : result.applied
          ? `Backlight preset ${index} is applied (only the index changed on page 0x06; page 0x11 is unchanged).`
          : `The preset was not confirmed: page 0x06 holds ${result.after ?? 'nothing'} and changed at ${result.changed.join(', ') || 'no offsets'}.${result.zonesChanged ? ' Page 0x11 also changed.' : ''} The keyboard may have changed; nothing was restored.`);
        setStatus(snapshot ? 'ready' : 'idle');
      }
    } catch (failure) {
      if (mounted.current) {
        setError(failure instanceof Error ? failure.message : String(failure));
        setStatus(snapshot ? 'ready' : 'error');
      }
    } finally { active.current = null; }
  }
  async function writeFpsSpeed(target: FpsSpeed) {
    if (active.current || recoveryRef.current || !fpsSpeedReadback || target !== fpsSpeed?.target) return;
    const controller = new AbortController();
    active.current = controller;
    setStatus('reading');
    setError(null);
    setRemap(null);
    setFpsSpeedReadback(null);
    const hid = window.isSecureContext ? (navigator as Navigator & { hid?: LiveHid }).hid : undefined;
    try {
      if (!hid) throw new Error('Use desktop Chromium on HTTPS or localhost.');
      const result = await writeOwnedSu68FpsSpeed(hid, controller.signal, target, fpsSpeedReadback.page,
        { trace: record, boundBaseline: snapshot ?? undefined });
      controller.signal.throwIfAborted();
      if (mounted.current) {
        setFpsSpeedReadback({ page: result.page, note: `FPS speed is ${target} (page 0x06 exact readback).` });
        setStatus(snapshot ? 'ready' : 'idle');
      }
    } catch (failure) {
      if (mounted.current) {
        clearFpsSpeedReadback();
        if (controller.signal.aborted) {
          setStatus('idle');
        } else {
          const detail = failure instanceof Error ? failure.message : String(failure);
          setError(`The FPS speed change was not confirmed. Use Read page 0x6 before trying again. ${detail}`);
          setStatus(snapshot ? 'ready' : 'error');
        }
      }
    } finally { active.current = null; }
  }
  async function writeLighting(
    write: (hid: LiveHid, signal: AbortSignal, page: LivePage) => Promise<{ page: LivePage; note: string }>,
  ) {
    if (active.current || recoveryRef.current || !lightingReadback) return;
    const controller = new AbortController();
    active.current = controller;
    clearFpsSpeedReadback();
    setStatus('reading');
    setError(null);
    setRemap(null);
    const hid = window.isSecureContext ? (navigator as Navigator & { hid?: LiveHid }).hid : undefined;
    try {
      if (!hid) throw new Error('Use desktop Chromium on HTTPS or localhost.');
      const result = await write(hid, controller.signal, lightingReadback.page);
      controller.signal.throwIfAborted();
      if (mounted.current) {
        setLightingReadback(result);
        setStatus(snapshot ? 'ready' : 'idle');
      }
    } catch (failure) {
      if (mounted.current) {
        setLightingReadback(null);
        if (controller.signal.aborted) {
          setStatus('idle');
        } else {
          const detail = failure instanceof Error ? failure.message : String(failure);
          setError(`The lighting change was not confirmed. Use Read lighting zones before trying again. ${detail}`);
          setStatus(snapshot ? 'ready' : 'error');
        }
      }
    } finally { active.current = null; }
  }
  function writeLightingZone(zone: LightingZone, enabled: boolean) {
    if (!reportedLighting?.zoneWritable || reportedLighting.states?.[zone] === enabled) return;
    return writeLighting(async (hid, signal, page) => {
      const result = await writeOwnedSu68LightingZone(hid, signal, zone, enabled, page, { trace: record });
      const label = lightingZones[zone].label;
      const state = result.enabled ? 'ON' : 'OFF';
      const note = result.changed
        ? `${label} is ${state} (page 0x11 exact readback).`
        : `Page 0x11 already held ${label} ${state}; no frame was sent.`;
      return { page: result.page, note };
    });
  }
  function writeBacklightBrightness(target: BacklightBrightness) {
    if (target !== brightnessTarget) return;
    return writeLighting(async (hid, signal, page) => {
      const result = await writeOwnedSu68BacklightBrightness(hid, signal, target, page, { trace: record });
      const note = result.changed
        ? `Backlight brightness is ${target} (page 0x11 exact readback; page 0x06 unchanged).`
        : `Page 0x11 already held brightness ${target}; no frame was sent.`;
      return { page: result.page, note };
    });
  }
  function onApply(row: number, column: number, patch: Omit<MagneticRecord, 'row' | 'column'>) {
    void apply({ ...patch, row, column }, false);
  }
  const canRestore = previous !== null && snapshot !== null && !recovery && isSu68SnapshotRestored(snapshot, previous.baseline);
  function onRestore() { if (previous && canRestore) void apply(previous.record, true); }
  const batchSummary: LiveBatchSummary | null = batch && { ...batch,
    readback: status !== 'reading' && snapshot && batch.failure ? batch.failure.compareReadback(snapshot) : null,
  };
  return { status, error, snapshot, batch: batchSummary, m2SpaceHead, bank, setBank, firmware, pageCrcs, page, remap, lighting, fpsSpeed, trace, recoveryBaseline: recovery?.baseline ?? null,
    restorePosition: canRestore && previous ? { row: previous.record.row, column: previous.record.column } : null,
    onRead: read, onActivateMagneticBank: activateMagneticBank, onReadInfo: readInfo, onReadPageCrcs: readPageCrcs, onReadPage: readPage, onReadLayer1Macro: () => readPage(0x02, true), onReadLightingZones: readLightingZones, onWriteRemap: writeRemap, onWriteLight: writeLight, onWriteFpsSpeed: writeFpsSpeed, onWriteLightingZone: writeLightingZone, onWriteBacklightBrightness: writeBacklightBrightness, onWriteDks: writeDks, onWriteMode: writeMode, onWriteType: writeType, onDisconnect: disconnect, onApply, onRestore, canRestore, onApplyMagneticBatch: applyMagneticBatch, onWriteM2SpaceHead: writeM2SpaceHead };
}
