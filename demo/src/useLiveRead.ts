import { useEffect, useRef, useState } from 'react';
import {
  activateOwnedSu68MagneticBank, applyOwnedSu68Edit, applyOwnedSu68MagneticBatch, forgetLiveImages, isBoundLiveDevice, isSameLiveDevice,
  mergeLiveScene, readOwnedSu68Info, readOwnedSu68Layer1Macro, readOwnedSu68Page, readOwnedSu68PageCrcs,
  readOwnedSu68Scene, readOwnedSu68Session, saveOwnedSu68, sceneFromSnapshot, setOwnedSu68Mode, snapshotFromScene,
  Su68BatchEditError, writeOwnedSu68,
  type J2w68ImageKey, type J2w68Images, type J2w68SaveRequest, type J2w68WriteRequest, type LiveHid, type LiveScene,
  type LiveSnapshot, type MagneticRecord, type Su68BatchChange,
} from './liveReadSession';
import { lightPageSelector, readCounterStrakeMode, readProgrammingBindings, type CounterStrakeMode } from '../../tools/encode_j2w68_remap';
import { j2w68ComboPageSelector, readJ2w68ComboBaseline, readJ2w68DeviceConfig, readJ2w68MacroDescriptor } from '../../tools/decode_j2w68';
import { J2W68_DRIVER_SAVE_KEYS, J2w68StaleError, j2w68BankKey, j2w68ProgrammingKey, j2w68WriteTarget } from '../../tools/j2w68_transaction';
import type { J2w68Bank } from '../../tools/read_j2w68';

const traceLimit = 120;
function hex(wire: Uint8Array) {
  return Array.from(wire, value => value.toString(16).padStart(2, '0')).join(' ');
}

export function su68BatchValueMax(field: Su68BatchChange['field']) {
  return field === 'rtFlag' ? 1 : 65535;
}

export const ramOnlyNote = 'Applied (RAM only): lost on reconnect or power cycle until it is saved to the keyboard.';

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
export type LiveWriteNote = { text: string; tone: 'status' | 'alert' };

function message(failure: unknown) {
  return failure instanceof Error ? failure.message : String(failure);
}

// A failure that proves no settings frame was sent: a stale base, or a request
// refused by validation before any device access.
function isPreSendFailure(failure: unknown) {
  return failure instanceof J2w68StaleError || failure instanceof RangeError;
}

export function useLiveRead() {
  const [status, setStatus] = useState<'idle' | 'reading' | 'ready' | 'error'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [snapshot, setSnapshotState] = useState<LiveSnapshot | null>(null);
  const [scene, setScene] = useState<LiveScene | null>(null);
  const [bank, setBank] = useState<J2w68Bank>(1);
  const [firmware, setFirmware] = useState<string | null>(null);
  const [pageCrcs, setPageCrcs] = useState<readonly { opcode: number; crc: number }[] | null>(null);
  const [page, setPage] = useState<LivePageSummary | null>(null);
  const [remap, setRemap] = useState<string | null>(null);
  const [writeNote, setWriteNote] = useState<LiveWriteNote | null>(null);
  const [trace, setTrace] = useState<readonly string[]>([]);
  const [previous, setPrevious] = useState<{ record: MagneticRecord; snapshot: LiveSnapshot } | null>(null);
  const [batch, setBatch] = useState<BatchResult | null>(null);
  const snapshotRef = useRef<LiveSnapshot | null>(null);
  const active = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  function setSnapshot(value: LiveSnapshot | null) {
    snapshotRef.current = value;
    setSnapshotState(value);
  }
  function record(direction: 'tx' | 'rx', wire: Uint8Array) {
    const line = `${direction === 'tx' ? '→' : '←'} ${hex(wire)}`;
    if (mounted.current) setTrace(lines => [...lines.slice(-(traceLimit - 1)), line]);
  }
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
    // Images of a disconnected device can no longer serve as a write base.
    const onDisconnect = (event: Event) => setScene(current => isBoundLiveDevice(current, event) ? null : current);
    hid.addEventListener('disconnect', onDisconnect);
    return () => hid.removeEventListener('disconnect', onDisconnect);
  }, []);

  const bound = () => snapshotRef.current ?? scene ?? undefined;

  // One device task at a time. `done` runs only for a mounted, unaborted task.
  async function task<T>(work: (hid: LiveHid, signal: AbortSignal) => Promise<T>, done: (value: T) => void,
    failed?: (failure: unknown) => string | void) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setStatus('reading');
    setError(null);
    const hid = window.isSecureContext ? (navigator as Navigator & { hid?: LiveHid }).hid : undefined;
    try {
      if (!hid) throw new Error('Use desktop Chromium on HTTPS or localhost.');
      const value = await work(hid, controller.signal);
      controller.signal.throwIfAborted();
      if (mounted.current) {
        done(value);
        setStatus(snapshotRef.current ? 'ready' : 'idle');
      }
    } catch (failure) {
      if (mounted.current) {
        const replaced = failed?.(failure);
        setError(replaced ?? message(failure));
        setStatus(snapshotRef.current ? 'ready' : 'error');
      }
    } finally {
      active.current = null;
    }
  }

  function disconnect() {
    active.current?.abort(new DOMException('Session disconnected', 'AbortError'));
    setSnapshot(null);
    setScene(null);
    setPrevious(null);
    setBatch(current => current?.failure ? current : null);
    setFirmware(null);
    setPageCrcs(null);
    setPage(null);
    setRemap(null);
    setWriteNote(null);
    setTrace([]);
    if (!active.current) {
      setError(null);
      setStatus('idle');
    }
  }

  function adoptScene(next: LiveScene) {
    setScene(current => mergeLiveScene(current, next));
    const current = snapshotRef.current;
    if (current) {
      // Fresh images (including a DEV_INIT-only readback) replace the snapshot's own.
      const updated = snapshotFromScene(mergeLiveScene(sceneFromSnapshot(current), next), current.bank);
      const same = (a?: Uint8Array, b?: Uint8Array) => a === b || (!!a && !!b && a.length === b.length && a.every((v, i) => v === b[i]));
      const unchanged = updated && updated.crc === current.crc && same(updated.rawBank, current.rawBank) &&
        same(updated.configuration, current.configuration);
      if (updated && !unchanged && isSameLiveDevice(updated, current)) setSnapshot(updated);
    }
  }

  // An unconfirmed or interrupted transaction may have changed these images:
  // they can no longer serve as a write base until they are read again.
  function forget(keys: readonly J2w68ImageKey[]) {
    setScene(current => forgetLiveImages(current, keys));
    const current = snapshotRef.current;
    if (current && keys.includes(j2w68BankKey(current.bank - 1))) {
      setSnapshot(null);
      setPrevious(null);
    }
  }

  function read() {
    return task(
      (hid, signal) => readOwnedSu68Session(hid, signal, bound(), { bank, trace: record }),
      result => {
        setSnapshot(result);
        setScene(current => mergeLiveScene(current, sceneFromSnapshot(result)));
        setPrevious(null);
      },
      () => { setSnapshot(null); },
    );
  }

  function readScene(keys: readonly J2w68ImageKey[]) {
    return task((hid, signal) => readOwnedSu68Scene(hid, signal, keys, bound(), { trace: record }), adoptScene);
  }

  // Generic verified write; `label` names the change for the status line.
  function write(request: J2w68WriteRequest, label: string) {
    let target: { target: J2w68ImageKey; reads: readonly J2w68ImageKey[] };
    try { target = j2w68WriteTarget(request); } catch (failure) { setError(message(failure)); return; }
    const owner = bound();
    const base = request.kind === 'mag' ? snapshotRef.current?.rawBank : scene?.images[target.target];
    if (!owner || !base) { setError(`Read the keyboard before this write (${label}). No settings frame was sent.`); return; }
    setWriteNote(null);
    return task(
      (hid, signal) => writeOwnedSu68(hid, signal, request, base, owner, { trace: record }),
      result => {
        if (result.outcome === 'unchanged') {
          setWriteNote({ tone: 'status', text: `${label}: the keyboard already holds this value; no settings frame was sent.` });
          return;
        }
        if (result.outcome === 'unconfirmed') {
          forget(target.reads);
          setWriteNote({ tone: 'alert', text: `${label} was not confirmed. ${result.problems.join(' ')} The keyboard may have changed: read it again before another write. Nothing was retried or restored.` });
          return;
        }
        if (result.after) adoptScene(result.after);
        if (result.outcome === 'sent-unverifiable') {
          setWriteNote({ tone: 'alert', text: `${label}: sent once, but no readable field can confirm it. The readback is unchanged as expected; EQ gains cannot be read back or restored. ${ramOnlyNote}` });
          return;
        }
        setWriteNote({ tone: 'status', text: result.persistence === 'self-saved'
          ? `${label}: applied and verified. G24_SET is self-saving: the keyboard saved it itself.`
          : result.persistence === 'unknown'
            ? `${label}: applied and verified, but the keyboard did not report its self-save; persistence is unknown.`
            : `${label}: verified by complete readback. ${ramOnlyNote}` });
      },
      failure => {
        if (!isPreSendFailure(failure)) {
          forget(target.reads);
          return `${label} did not complete: ${message(failure)} If a frame was sent the keyboard may have changed: read it again. Nothing was retried or restored.`;
        }
      },
    );
  }

  function save(request: J2w68SaveRequest, label: string) {
    const owner = bound();
    const images = scene?.images ?? {};
    let base: J2w68Images;
    let keys: readonly J2w68ImageKey[];
    if (request.kind === 'key') { const key = j2w68ProgrammingKey(request.layer); base = { [key]: images[key] }; keys = ['dev', key]; }
    else if (request.kind === 'mag') {
      const key = j2w68BankKey(request.bank);
      base = { [key]: snapshotRef.current?.bank === request.bank + 1 ? snapshotRef.current.rawBank : images[key] };
      keys = ['dev', 'm1', 'm2', 'm3'];
    } else if (request.kind === 'mix-enter') { base = { me: images.me }; keys = ['me']; }
    else { base = Object.fromEntries(J2W68_DRIVER_SAVE_KEYS.filter(key => images[key]).map(key => [key, images[key]])); keys = J2W68_DRIVER_SAVE_KEYS; }
    if (!owner || Object.values(base).every(value => value === undefined)) {
      setError(`Read the keyboard before saving (${label}). Nothing was sent.`);
      return;
    }
    setWriteNote(null);
    return task(
      (hid, signal) => saveOwnedSu68(hid, signal, request, base, owner, { trace: record }),
      result => {
        if (result.outcome === 'unconfirmed') {
          forget(keys);
          setWriteNote({ tone: 'alert', text: `${label}: the save was sent once but its readback was not confirmed. ${result.problems.join(' ')} Read the keyboard again. The save was not resent.` });
          return;
        }
        if (result.after) adoptScene(result.after);
        const token = result.token === null ? '' : ` New token 0x${result.token.toString(16).padStart(8, '0')}.`;
        setWriteNote(result.outcome === 'saved'
          ? { tone: 'status', text: `${label}: saved to keyboard (SAVE_END received, readback unchanged).${token}` }
          : { tone: 'alert', text: `${label}: the keyboard did not answer with SAVE_END in time, so persistence is unknown. The save was not resent; the readback was otherwise as expected.${token}` });
      },
      failure => {
        if (!isPreSendFailure(failure)) {
          forget(keys);
          return `${label} did not complete: ${message(failure)} Read the keyboard again; the save was not resent.`;
        }
      },
    );
  }

  function saveBank() {
    const current = snapshotRef.current;
    if (!current) return;
    return save({ kind: 'mag', bank: (current.bank - 1) as 0 | 1 | 2 }, `Save M${current.bank}`);
  }

  function apply(updated: MagneticRecord, restoring: boolean) {
    const baseline = snapshotRef.current;
    if (!baseline) return;
    setWriteNote(null);
    return task(
      (hid, signal) => applyOwnedSu68Edit(hid, baseline, updated, signal, { trace: record }),
      ({ result, snapshot: next, original }) => {
        const where = `M${baseline.bank} row ${updated.row}, column ${updated.column}`;
        if (result.outcome === 'unconfirmed' || !next) {
          forget(['dev', 'm1', 'm2', 'm3']);
          setWriteNote({ tone: 'alert', text: `The ${where} edit was not confirmed. ${result.problems.join(' ')} Read the bank again before another write. Nothing was retried or restored.` });
          return;
        }
        if (result.after) adoptScene(result.after);
        setSnapshot(next);
        setPrevious(restoring ? null : { record: original, snapshot: next });
        setWriteNote({ tone: 'status', text: `${where}: verified against all three banks and DEV_INIT. ${ramOnlyNote}` });
      },
      failure => {
        if (!isPreSendFailure(failure)) {
          forget(['dev', 'm1', 'm2', 'm3']);
          return `The magnetic edit did not complete: ${message(failure)} Read the bank again; nothing was retried or restored.`;
        }
      },
    );
  }

  function applyMagneticBatch(positions: readonly { row: number; column: number }[], change: Su68BatchChange) {
    const baseline = snapshotRef.current;
    if (!baseline) return;
    const { field, value } = change;
    if (!Number.isInteger(value) || value < 0 || value > su68BatchValueMax(field)) return;
    setBatch(null);
    setPrevious(null);
    setWriteNote(null);
    return task(
      (hid, signal) => applyOwnedSu68MagneticBatch(hid, baseline, positions, change, signal, { trace: record }),
      result => {
        setSnapshot(result.snapshot);
        setScene(current => mergeLiveScene(current, sceneFromSnapshot(result.snapshot)));
        setBatch({ ...change, applied: result.applied.length, skipped: result.skipped, failure: null });
        if (result.applied.length) setWriteNote({ tone: 'status', text: `Batch on M${baseline.bank}: ${result.applied.length} record(s) verified. ${ramOnlyNote}` });
      },
      failure => {
        if (failure instanceof Su68BatchEditError) setBatch({ ...change, applied: failure.applied.length, skipped: failure.skipped, failure });
        if (!isPreSendFailure(failure)) forget(['dev', 'm1', 'm2', 'm3']);
      },
    );
  }

  function activateMagneticBank(target: J2w68Bank) {
    const baseline = snapshotRef.current;
    if (!baseline) return;
    setPrevious(null);
    setWriteNote(null);
    return task(
      (hid, signal) => activateOwnedSu68MagneticBank(hid, baseline, target, signal, { trace: record }),
      ({ result, snapshot: next }) => {
        if (result.outcome === 'unconfirmed' || !next) {
          forget(['dev', 'm1', 'm2', 'm3']);
          setWriteNote({ tone: 'alert', text: `Could not confirm M${target} activation. ${result.problems.join(' ')} Read a fresh snapshot; nothing was retried or restored.` });
          return;
        }
        if (result.after) setScene(current => mergeLiveScene(current, result.after!));
        setSnapshot(next);
        setBank(target);
        setWriteNote({ tone: 'status', text: `M${target} is active (only DEV_INIT byte 11 changed; all three banks unchanged). ${ramOnlyNote}` });
      },
      failure => {
        if (!isPreSendFailure(failure)) {
          forget(['dev', 'm1', 'm2', 'm3']);
          return `Could not confirm M${target} activation: ${message(failure)} Read a fresh snapshot; nothing was retried or restored.`;
        }
      },
    );
  }

  function readInfo() {
    return task((hid, signal) => readOwnedSu68Info(hid, signal, bound(), { trace: record }), info => setFirmware(info.firmware));
  }
  function readPageCrcs() {
    return task((hid, signal) => readOwnedSu68PageCrcs(hid, signal, bound(), { trace: record }), setPageCrcs);
  }
  function readPage(selector: number, readMacro = false) {
    setPage(null);
    return task(async (hid, signal) => {
      const options = { trace: record };
      return readMacro
        ? await readOwnedSu68Layer1Macro(hid, signal, bound(), options)
        : { page: await readOwnedSu68Page(hid, signal, selector, bound(), options), macro: undefined };
    }, ({ page: result, macro }) => {
      const full = result.candidateFullBytes;
      // Read the retained MB_INIT bytes, not the short advertised projection.
      const lightingPreset = result.selector === lightPageSelector && full?.length === 218 ? {
        activeIndex: full[0], normalCustom: full[10], normalRgb: hex(full.subarray(11, 14)),
        eqConfig: hex(full.subarray(2, 8)),
      } : undefined;
      setPage({ selector: result.selector, fragments: result.fragments, bytes: result.bytes.length,
        candidateBytes: result.candidateFullBytes?.length ?? null,
        head: Array.from(result.bytes.slice(0, 32), value => value.toString(16).padStart(2, '0')).join(' '),
        mode: readCounterStrakeMode(result.selector, full), bindings: readProgrammingBindings(result),
        macroDescriptor: readJ2w68MacroDescriptor(result.selector, result.candidateFullBytes), macro,
        combo: result.selector === j2w68ComboPageSelector ? readJ2w68ComboBaseline(result.candidateFullBytes) : null,
        deviceConfig: result.selector === 0x01 ? readJ2w68DeviceConfig(result.candidateFullBytes) : undefined,
        wirelessAirRate: result.selector === 0x0f ? result.candidateFullBytes?.[0] : undefined, lightingPreset });
    });
  }
  function writeMode(mode: CounterStrakeMode) {
    setRemap(null);
    return task(
      (hid, signal) => setOwnedSu68Mode(hid, signal, mode, bound(), { trace: record }),
      result => {
        // The selector may have changed DEV_INIT and the mode changed page 0x13.
        forget(['dev', 'p3']);
        const label = mode === 'off' ? 'off' : mode === 'snap' ? 'SNAP' : 'WASD DKS';
        setRemap(result.applied
          ? `Complete layer 3 page 0x13 readback confirmed ${label} counter-strafe. ${ramOnlyNote}`
          : 'Complete layer 3 page 0x13 did not confirm the requested counter-strafe change. The keyboard may have changed; nothing was restored.');
      },
      failure => { forget(['dev', 'p3']); return message(failure); },
    );
  }
  function onApply(row: number, column: number, patch: Omit<MagneticRecord, 'row' | 'column'>) {
    void apply({ ...patch, row, column }, false);
  }
  const canRestore = previous !== null && snapshot !== null && previous.snapshot === snapshot;
  function onRestore() { if (previous && canRestore) void apply(previous.record, true); }
  const batchSummary: LiveBatchSummary | null = batch && { ...batch,
    readback: status !== 'reading' && snapshot && batch.failure ? batch.failure.compareReadback(snapshot) : null,
  };
  return { status, error, snapshot, scene, writeNote, batch: batchSummary, bank, setBank, firmware, pageCrcs, page, remap, trace,
    restorePosition: canRestore && previous ? { row: previous.record.row, column: previous.record.column } : null,
    onRead: read, onActivateMagneticBank: activateMagneticBank, onReadInfo: readInfo, onReadPageCrcs: readPageCrcs,
    onReadPage: readPage, onReadLayer1Macro: () => readPage(0x02, true), onReadScene: readScene, onWrite: write,
    onSave: save, onSaveBank: saveBank, onWriteMode: writeMode, onDisconnect: disconnect, onApply, onRestore, canRestore,
    onApplyMagneticBatch: applyMagneticBatch };
}
