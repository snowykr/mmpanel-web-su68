import { useEffect, useRef, useState } from 'react';
import {
  activateOwnedSu68MagneticBank, applyOwnedSu68Edit, applyOwnedSu68MagneticBatch, readOwnedSu68Info,
  readOwnedSu68Layer1Macro, readOwnedSu68Page, readOwnedSu68PageCrcs, readOwnedSu68Scene, readOwnedSu68Session,
  saveOwnedSu68, Su68BatchEditError, writeOwnedSu68, writeOwnedSu68Steps,
  type J2w68ImageKey, type J2w68SaveRequest, type J2w68WriteRequest, type LiveHid, type MagneticRecord, type Su68BatchChange,
} from './liveReadSession';
import {
  adoptScene, adoptSnapshot, afterFailure, afterMagneticEdit, afterSave, afterWrite, emptyLiveState,
  hidDisconnected, markUnsaved, ramOnlyNote, saveBase, sessionDisconnected, writeBase, type LiveNote, type LiveState,
} from './liveState';
import { lightPageSelector, readCounterStrakeMode, readProgrammingBindings } from '../../tools/encode_j2w68_remap';
import { j2w68ComboPageSelector, readJ2w68ComboBaseline, readJ2w68DeviceConfig, readJ2w68MacroDescriptor } from '../../tools/decode_j2w68';
import { j2w68BankKey, j2w68WriteTarget } from '../../tools/j2w68_transaction';
import type { J2w68CounterStrafeMode } from '../../tools/j2w68_frames';
import type { J2w68Bank } from '../../tools/read_j2w68';

export { ramOnlyNote };
const traceLimit = 120;
const disconnectedNote = 'The keyboard disconnected. Unsaved RAM edits on it are gone; read it again.';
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
  mode: ReturnType<typeof readCounterStrakeMode>;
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
export type LiveWriteNote = LiveNote;

function message(failure: unknown) {
  return failure instanceof Error ? failure.message : String(failure);
}

const counterStrafeLabels: Record<J2w68CounterStrafeMode, string> = { off: 'Counter-strafe off', wasdDks: 'Counter-strafe WASD DKS', snap: 'Counter-strafe SNAP' };

export function useLiveRead() {
  const [status, setStatus] = useState<'idle' | 'reading' | 'ready' | 'error'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [live, setLiveState] = useState<LiveState>(emptyLiveState);
  const [bank, setBank] = useState<J2w68Bank>(1);
  const [firmware, setFirmware] = useState<string | null>(null);
  const [pageCrcs, setPageCrcs] = useState<readonly { opcode: number; crc: number }[] | null>(null);
  const [page, setPage] = useState<LivePageSummary | null>(null);
  const [writeNote, setWriteNote] = useState<LiveWriteNote | null>(null);
  const [trace, setTrace] = useState<readonly string[]>([]);
  const [batch, setBatch] = useState<BatchResult | null>(null);
  const liveRef = useRef<LiveState>(emptyLiveState);
  const active = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  // Every transition goes through the pure module; the ref lets a task read the
  // state it started from without waiting for a render.
  function setLive(update: (state: LiveState) => LiveState) {
    liveRef.current = update(liveRef.current);
    setLiveState(liveRef.current);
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
    // A disconnect discards the keyboard's RAM edits: drop the images, the
    // snapshot, the restore handle and the unsaved list of that device.
    const onDisconnect = (event: Event) => {
      const before = liveRef.current;
      setLive(state => hidDisconnected(state, event));
      if (liveRef.current !== before) setWriteNote({ tone: 'alert', text: disconnectedNote });
    };
    hid.addEventListener('disconnect', onDisconnect);
    return () => hid.removeEventListener('disconnect', onDisconnect);
  }, []);

  const bound = () => liveRef.current.snapshot ?? liveRef.current.scene ?? undefined;
  // The disconnect notice has done its job once the keyboard has been read again.
  const clearDisconnectedNote = () => setWriteNote(note => note?.text === disconnectedNote ? null : note);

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
        setStatus(liveRef.current.snapshot ? 'ready' : 'idle');
      }
    } catch (failure) {
      if (mounted.current) {
        const replaced = failed?.(failure);
        setError(replaced ?? message(failure));
        setStatus(liveRef.current.snapshot ? 'ready' : 'error');
      }
    } finally {
      active.current = null;
    }
  }

  function disconnect() {
    active.current?.abort(new DOMException('Session disconnected', 'AbortError'));
    setLive(sessionDisconnected);
    setBatch(current => current?.failure ? current : null);
    setFirmware(null);
    setPageCrcs(null);
    setPage(null);
    setWriteNote(null);
    setTrace([]);
    if (!active.current) {
      setError(null);
      setStatus('idle');
    }
  }

  function read() {
    return task(
      (hid, signal) => readOwnedSu68Session(hid, signal, bound(), { bank, trace: record }),
      result => { setLive(state => adoptSnapshot(state, result)); clearDisconnectedNote(); },
      () => { setLive(state => ({ ...state, snapshot: null, previous: null })); },
    );
  }

  function readScene(keys: readonly J2w68ImageKey[]) {
    return task((hid, signal) => readOwnedSu68Scene(hid, signal, keys, bound(), { trace: record }),
      scene => { setLive(state => adoptScene(state, scene)); clearDisconnectedNote(); });
  }

  // Generic verified write; `label` names the change for the status line.
  function write(request: J2w68WriteRequest, label: string) {
    let target: ReturnType<typeof j2w68WriteTarget>;
    try { target = j2w68WriteTarget(request); } catch (failure) { setError(message(failure)); return; }
    const owner = bound();
    const base = writeBase(liveRef.current, request, target.target);
    if (!owner || !base) { setError(`Read the keyboard before this write (${label}). No settings frame was sent.`); return; }
    setWriteNote(null);
    return task(
      (hid, signal) => writeOwnedSu68(hid, signal, request, base, owner, { trace: record }),
      result => {
        let note: LiveNote | undefined;
        setLive(state => { const next = afterWrite(state, request, result, label, target.reads); note = next.note; return next.state; });
        setWriteNote(note ?? null);
      },
      failure => {
        let error: string | undefined;
        setLive(state => { const next = afterFailure(state, failure, label, target.reads); error = next.error; return next.state; });
        return error;
      },
    );
  }

  // Counter-strafe: select layer 3 (if needed) with the shown DEV_INIT as base,
  // then the mode frame with the shown page 0x13 as base, on one handle.
  function writeCounterStrafe(mode: J2w68CounterStrafeMode) {
    const owner = bound();
    const images = liveRef.current.scene?.images;
    if (!owner || !images?.dev || !images.p3) { setError('Read Programming layers before a counter-strafe change. No settings frame was sent.'); return; }
    const steps: { request: J2w68WriteRequest; base: Uint8Array; label: string }[] = [];
    if (images.dev[2] !== 2) steps.push({ request: { kind: 'dev', field: 'keyLayer', value: 2 }, base: images.dev, label: 'Select Programming layer 3' });
    steps.push({ request: { kind: 'counter-strafe', mode }, base: images.p3, label: counterStrafeLabels[mode] });
    const reads = (['dev', 'p3'] as const);
    setWriteNote(null);
    return task(
      (hid, signal) => writeOwnedSu68Steps(hid, signal, steps, owner, { trace: record }),
      ({ results, failure }) => {
        let note: LiveNote | undefined;
        setLive(state => {
          let next = state;
          results.forEach((result, i) => {
            const outcome = afterWrite(next, steps[i].request, result, steps[i].label, j2w68WriteTarget(steps[i].request).reads);
            next = outcome.state;
            note = outcome.note;
          });
          if (failure !== undefined || results.length < steps.length && results.at(-1)?.outcome !== 'unconfirmed') {
            const outcome = afterFailure(next, failure ?? new Error('The sequence stopped early.'), counterStrafeLabels[mode], reads);
            next = outcome.state;
            note = { tone: 'alert', text: outcome.error };
          }
          return next;
        });
        setWriteNote(note ?? null);
      },
    );
  }

  function save(request: J2w68SaveRequest, label: string) {
    const owner = bound();
    const { base, missing } = saveBase(liveRef.current, request);
    if (!owner || missing.length) {
      setError(`Read ${missing.join(', ') || 'the keyboard'} before saving (${label}). Nothing was sent.`);
      return;
    }
    const reads: J2w68ImageKey[] = request.kind === 'key' ? ['dev', `p${request.layer + 1}` as J2w68ImageKey]
      : request.kind === 'mag' ? ['dev', 'm1', 'm2', 'm3'] : request.kind === 'mix-enter' ? ['me'] : ['dev', 'light', 'mb', 'mc', 'mt'];
    setWriteNote(null);
    return task(
      (hid, signal) => saveOwnedSu68(hid, signal, request, base, owner, { trace: record }),
      result => {
        let note: LiveNote | undefined;
        setLive(state => { const next = afterSave(state, request, result, label, reads); note = next.note; return next.state; });
        setWriteNote(note ?? null);
      },
      failure => {
        let error: string | undefined;
        setLive(state => { const next = afterFailure(state, failure, label, reads); error = next.error; return next.state; });
        return error;
      },
    );
  }

  function apply(updated: MagneticRecord, restoring: boolean) {
    const baseline = liveRef.current.snapshot;
    if (!baseline) return;
    setWriteNote(null);
    const where = `M${baseline.bank} row ${updated.row}, column ${updated.column}`;
    const reads: J2w68ImageKey[] = ['dev', 'm1', 'm2', 'm3'];
    return task(
      (hid, signal) => applyOwnedSu68Edit(hid, baseline, updated, signal, { trace: record }),
      outcome => {
        let note: LiveNote | undefined;
        setLive(state => { const next = afterMagneticEdit(state, outcome, baseline.bank, where, restoring); note = next.note; return next.state; });
        setWriteNote(note ?? null);
      },
      failure => {
        let error: string | undefined;
        setLive(state => { const next = afterFailure(state, failure, `The ${where} edit`, reads); error = next.error; return next.state; });
        return error;
      },
    );
  }

  function applyMagneticBatch(positions: readonly { row: number; column: number }[], change: Su68BatchChange) {
    const baseline = liveRef.current.snapshot;
    if (!baseline) return;
    const { field, value } = change;
    if (!Number.isInteger(value) || value < 0 || value > su68BatchValueMax(field)) return;
    setBatch(null);
    setLive(state => ({ ...state, previous: null }));
    setWriteNote(null);
    const family = j2w68BankKey(baseline.bank - 1);
    const label = `Batch ${field} ${value} on M${baseline.bank}`;
    return task(
      (hid, signal) => applyOwnedSu68MagneticBatch(hid, baseline, positions, change, signal, { trace: record }),
      result => {
        setLive(state => {
          const next = adoptSnapshot(state, result.snapshot);
          return result.applied.length ? { ...next, unsaved: markUnsaved(next.unsaved, family, `${label} (${result.applied.length} record(s))`) } : next;
        });
        setBatch({ ...change, applied: result.applied.length, skipped: result.skipped, failure: null });
        if (result.applied.length) setWriteNote({ tone: 'status', text: `Batch on M${baseline.bank}: ${result.applied.length} record(s) verified. ${ramOnlyNote}` });
      },
      failure => {
        if (failure instanceof Su68BatchEditError) {
          setBatch({ ...change, applied: failure.applied.length, skipped: failure.skipped, failure });
          if (failure.applied.length) {
            setLive(state => ({ ...state, unsaved: markUnsaved(state.unsaved, family, `${label} (${failure.applied.length} record(s), then stopped)`) }));
          }
        }
        setLive(state => afterFailure(state, failure, label, ['dev', 'm1', 'm2', 'm3']).state);
      },
    );
  }

  function activateMagneticBank(target: J2w68Bank) {
    const baseline = liveRef.current.snapshot;
    if (!baseline) return;
    setWriteNote(null);
    const request: J2w68WriteRequest = { kind: 'dev', field: 'magCfgLayer', value: target - 1 };
    const label = `Activate M${target}`;
    const reads: J2w68ImageKey[] = ['dev', 'm1', 'm2', 'm3'];
    return task(
      (hid, signal) => activateOwnedSu68MagneticBank(hid, baseline, target, signal, { trace: record }),
      ({ result, snapshot: next }) => {
        let note: LiveNote | undefined;
        setLive(state => {
          const outcome = afterWrite(state, request, result, label, reads);
          note = outcome.note;
          return next && result.outcome !== 'unconfirmed' ? { ...outcome.state, snapshot: next, previous: null } : outcome.state;
        });
        if (next && result.outcome !== 'unconfirmed') setBank(target);
        setWriteNote(result.outcome === 'applied'
          ? { tone: 'status', text: `M${target} is active (only DEV_INIT byte 11 changed; all three banks unchanged). ${ramOnlyNote}` }
          : note ?? null);
      },
      failure => {
        let error: string | undefined;
        setLive(state => { const next = afterFailure(state, failure, label, reads); error = next.error; return next.state; });
        return error;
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
  function onApply(row: number, column: number, patch: Omit<MagneticRecord, 'row' | 'column'>) {
    void apply({ ...patch, row, column }, false);
  }
  const { snapshot, scene, previous, unsaved } = live;
  const canRestore = previous !== null && snapshot !== null && previous.snapshot === snapshot;
  function onRestore() { if (previous && canRestore) void apply(previous.record, true); }
  const batchSummary: LiveBatchSummary | null = batch && { ...batch,
    readback: status !== 'reading' && snapshot && batch.failure ? batch.failure.compareReadback(snapshot) : null,
  };
  return { status, error, snapshot, scene, unsaved, writeNote, batch: batchSummary, bank, setBank, firmware, pageCrcs, page, trace,
    restorePosition: canRestore && previous ? { row: previous.record.row, column: previous.record.column } : null,
    onRead: read, onActivateMagneticBank: activateMagneticBank, onReadInfo: readInfo, onReadPageCrcs: readPageCrcs,
    onReadPage: readPage, onReadLayer1Macro: () => readPage(0x02, true), onReadScene: readScene, onWrite: write,
    onSave: save, onWriteCounterStrafe: writeCounterStrafe, onDisconnect: disconnect, onApply, onRestore, canRestore,
    onApplyMagneticBatch: applyMagneticBatch };
}

