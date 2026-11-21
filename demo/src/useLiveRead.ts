import { useEffect, useRef, useState } from 'react';
import { applyOwnedSu68Edit, isSu68SnapshotRestored, readOwnedSu68Info, readOwnedSu68Page, readOwnedSu68PageCrcs, readOwnedSu68Session, remapOwnedSu68Binding, setOwnedSu68Dks, setOwnedSu68Light, setOwnedSu68Mode, setOwnedSu68Type, Su68RecoveryRequiredError,
  type LiveHid, type LiveSnapshot, type MagneticRecord } from './liveReadSession';
import type { CounterStrakeMode } from '../../tools/encode_j2w68_remap';
import type { J2w68Bank } from '../../tools/read_j2w68';
import { layerPage, readCounterStrakeMode } from '../../tools/encode_j2w68_remap';
import type { J2w68Layer } from '../../tools/encode_j2w68_remap';

const traceLimit = 120;
function hex(wire: Uint8Array) {
  return Array.from(wire, value => value.toString(16).padStart(2, '0')).join(' ');
}

export function useLiveRead() {
  const [status, setStatus] = useState<'idle' | 'reading' | 'ready' | 'error'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<LiveSnapshot | null>(null);
  const [bank, setBank] = useState<J2w68Bank>(1);
  const [firmware, setFirmware] = useState<string | null>(null);
  const [pageCrcs, setPageCrcs] = useState<readonly { opcode: number; crc: number }[] | null>(null);
  const [page, setPage] = useState<{ selector: number; fragments: number; head: string; bytes: number; mode: CounterStrakeMode | 'unknown' | null } | null>(null);
  const [remap, setRemap] = useState<string | null>(null);
  const [trace, setTrace] = useState<readonly string[]>([]);
  function record(direction: 'tx' | 'rx', wire: Uint8Array) {
    const line = `${direction === 'tx' ? '→' : '←'} ${hex(wire)}`;
    if (mounted.current) setTrace(lines => [...lines.slice(-(traceLimit - 1)), line]);
  }
  const [previous, setPrevious] = useState<{ record: MagneticRecord; baseline: LiveSnapshot } | null>(null);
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

  function requireRecovery(value: Su68RecoveryRequiredError | null) {
    recoveryRef.current = value;
    setRecovery(value);
  }
  function disconnect() {
    active.current?.abort(new DOMException('Session disconnected', 'AbortError'));
    setSnapshot(null);
    setPrevious(null);
    setFirmware(null);
    setPageCrcs(null);
    setPage(null);
    setRemap(null);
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
    const pendingRecovery = recoveryRef.current;
    setStatus('reading');
    setError(null);
    setSnapshot(null);
    const hid = window.isSecureContext ? (navigator as Navigator & { hid?: LiveHid }).hid : undefined;
    try {
      if (!hid) throw new Error('Use desktop Chromium on HTTPS or localhost.');
      const result = await readOwnedSu68Session(hid, controller.signal, pendingRecovery?.baseline ?? snapshot ?? undefined,
        { bank, trace: record });
      controller.signal.throwIfAborted();
      if (mounted.current) {
        setSnapshot(result);
        setPrevious(value => value && isSu68SnapshotRestored(result, value.baseline) ? value : null);
        if (pendingRecovery) {
          if (isSu68SnapshotRestored(result, pendingRecovery.baseline)) requireRecovery(null);
          else {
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
        // A proven pre-send failure must not discard the bound undo record.
        // A subsequent read re-enables it only if its exact baseline still matches.
        setError(failure instanceof Error ? failure.message : String(failure));
        setStatus('error');
      }
    } finally { active.current = null; }
  }
  async function readInfo() {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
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
        setError(failure instanceof Error ? failure.message : String(failure));
        setStatus(snapshot ? 'ready' : 'error');
      }
    } finally { active.current = null; }
  }
  async function readPageCrcs() {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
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
        setError(failure instanceof Error ? failure.message : String(failure));
        setStatus(snapshot ? 'ready' : 'error');
      }
    } finally { active.current = null; }
  }
  async function readPage(selector: number) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setStatus('reading');
    setError(null);
    const hid = window.isSecureContext ? (navigator as Navigator & { hid?: LiveHid }).hid : undefined;
    try {
      if (!hid) throw new Error('Use desktop Chromium on HTTPS or localhost.');
      const result = await readOwnedSu68Page(hid, controller.signal, selector, snapshot ?? undefined, { trace: record });
      controller.signal.throwIfAborted();
      if (mounted.current) {
        setPage({ selector: result.selector, fragments: result.fragments, bytes: result.bytes.length,
          head: Array.from(result.bytes.slice(0, 32), value => value.toString(16).padStart(2, '0')).join(' '),
          mode: readCounterStrakeMode(result.selector, result.bytes) });
        setStatus(snapshot ? 'ready' : 'idle');
      }
    } catch (failure) {
      if (mounted.current) {
        setError(failure instanceof Error ? failure.message : String(failure));
        setStatus(snapshot ? 'ready' : 'error');
      }
    } finally { active.current = null; }
  }
  async function writeRemap(keyIndex: number, row: number, column: number, layer: J2w68Layer) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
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
        setRemap(result.applied
          ? `Record ${keyIndex} on layer ${layer} now targets row ${row}, column ${column} (confirmed by page 0x${layerPage(layer).toString(16)} readback).`
          : result.restored
            ? `Record ${keyIndex} on layer ${layer} did not take the new target; the previous binding was restored and the page matched its earlier content.`
            : `Record ${keyIndex} on layer ${layer} was not applied and the page did not change.`);
        setStatus(snapshot ? 'ready' : 'idle');
      }
    } catch (failure) {
      if (mounted.current) {
        setError(failure instanceof Error ? failure.message : String(failure));
        setStatus(snapshot ? 'ready' : 'error');
      }
    } finally { active.current = null; }
  }
  async function writeDks(keyIndex: number, row: number | null, column: number, interval: number) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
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
            ? `Record ${keyIndex}: the assignment was cleared (page changed at ${result.changed.join(', ')} and no command byte remains).`
            : `Record ${keyIndex}: DKS now triggers row ${row}, column ${column} for ${interval} ms (command byte at page[${result.typeOffset}] confirmed). The trigger cannot be read back.`
          : `Record ${keyIndex}: the clear was not confirmed (changed bytes: ${result.changed.join(', ') || 'none'}). Nothing was restored; use MMPanel to set the key back.`);
        setStatus(snapshot ? 'ready' : 'idle');
      }
    } catch (failure) {
      if (mounted.current) {
        setError(failure instanceof Error ? failure.message : String(failure));
        setStatus(snapshot ? 'ready' : 'error');
      }
    } finally { active.current = null; }
  }
  async function writeType(keyIndex: number, kind: 'fn' | 'media', mediaType: number, mediaIndex: number) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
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
          ? `Record ${keyIndex}: ${label} applied (page changed at ${result.changed.join(', ')} to ${result.values.map((v: number) => `0x${v.toString(16)}`).join(', ')}).`
          : `Record ${keyIndex}: the page did not confirm ${label} (changed bytes: ${result.changed.join(', ') || 'none'}). Nothing was restored automatically.`);
        setStatus(snapshot ? 'ready' : 'idle');
      }
    } catch (failure) {
      if (mounted.current) {
        setError(failure instanceof Error ? failure.message : String(failure));
        setStatus(snapshot ? 'ready' : 'error');
      }
    } finally { active.current = null; }
  }
  async function writeMode(mode: CounterStrakeMode) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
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
          ? `Counter-strafe mode is now ${label} (page changed at ${result.changed.join(', ')}).`
          : `The mode change was not confirmed: the page changed at ${result.changed.join(', ') || 'no offsets'}. Device state is unchanged from the last read.`);
        setStatus(snapshot ? 'ready' : 'idle');
      }
    } catch (failure) {
      if (mounted.current) {
        setError(failure instanceof Error ? failure.message : String(failure));
        setStatus(snapshot ? 'ready' : 'error');
      }
    } finally { active.current = null; }
  }
  async function writeLight(index: number) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setStatus('reading');
    setError(null);
    setRemap(null);
    const hid = window.isSecureContext ? (navigator as Navigator & { hid?: LiveHid }).hid : undefined;
    try {
      if (!hid) throw new Error('Use desktop Chromium on HTTPS or localhost.');
      const result = await setOwnedSu68Light(hid, controller.signal, index, snapshot ?? undefined, { trace: record });
      controller.signal.throwIfAborted();
      if (mounted.current) {
        setRemap(result.applied
          ? `Backlight preset ${index} is applied (page 0x6 index ${result.after}).`
          : `The preset was not confirmed: page 0x6 holds ${result.after ?? 'nothing'} and changed at ${result.changed.join(', ') || 'no offsets'}.`);
        setStatus(snapshot ? 'ready' : 'idle');
      }
    } catch (failure) {
      if (mounted.current) {
        setError(failure instanceof Error ? failure.message : String(failure));
        setStatus(snapshot ? 'ready' : 'error');
      }
    } finally { active.current = null; }
  }
  function onApply(row: number, column: number, patch: Omit<MagneticRecord, 'row' | 'column'>) {
    void apply({ ...patch, row, column }, false);
  }
  const canRestore = previous !== null && snapshot !== null && !recovery && isSu68SnapshotRestored(snapshot, previous.baseline);
  function onRestore() { if (previous && canRestore) void apply(previous.record, true); }
  return { status, error, snapshot, bank, setBank, firmware, pageCrcs, page, remap, trace, recoveryBaseline: recovery?.baseline ?? null,
    restorePosition: canRestore && previous ? { row: previous.record.row, column: previous.record.column } : null,
    onRead: read, onReadInfo: readInfo, onReadPageCrcs: readPageCrcs, onReadPage: readPage, onWriteRemap: writeRemap, onWriteLight: writeLight, onWriteDks: writeDks, onWriteMode: writeMode, onWriteType: writeType, onDisconnect: disconnect, onApply, onRestore, canRestore };
}
