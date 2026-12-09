import { startTransition, useEffect, useMemo, useRef, useState } from 'react';
import {
  activateOwnedSu68MagneticBank, applyOwnedSu68Edit, applyOwnedSu68MagneticBatch, resetOwnedSu68MagneticRecord, readOwnedSu68Info,
  readOwnedSu68Layer1Macro, readOwnedSu68Page, readOwnedSu68PageCrcs, readOwnedSu68Scene, readOwnedSu68Session,
  calibrateOwnedSu68, runOwnedSu68Steps, saveOwnedSu68, setOwnedSu68DevReboot, Su68BatchEditError, writeOwnedSu68, writeOwnedSu68Steps,
  type J2w68ImageKey, type J2w68SaveRequest, type J2w68WriteRequest, type LiveHid, type LiveScene, type MagneticRecord, type Su68BatchChange,
} from './liveReadSession';
import {
  adoptFullRead, adoptScene, adoptSnapshot, afterBatch, afterRun, saveReads, afterBatchFailure, afterFailure, afterDevReboot, afterMagneticEdit, afterSave, afterWrite, afterWriteBatch,
  disconnectedFlightNote, disconnectedNote, disconnectedQuietNote, driverRamOnlyNote, emptyLiveState, forgetMacroSteps, hidDisconnected, isPreSendFailure, knownMacroSteps, ramOnlyNote, saveBase, savedFamilyOf, sessionDisconnected,
  afterCalibration, calibrationConfirmation, calibrationEndUnknownNote, calibrationInterruptedNote, rebootConfirmation, rebootSettingLabel, rebootedState, unsavedFamilyOf, writeBase, type InFlightTask, type LiveNote, type LiveState, type WriteBatchStep,
} from './liveState';
import { lightPageSelector, readCounterStrakeMode, readProgrammingBindings } from '../../protocol/j2w68_page_probe';
import { j2w68ComboPageSelector, readJ2w68ComboBaseline, readJ2w68DeviceConfig, readJ2w68MacroDescriptor } from '../../protocol/decode_j2w68';
import { j2w68BankKey, j2w68WriteTarget, type J2w68CalibrationRun } from '../../protocol/j2w68_transaction';
import { j2w68CalibrationCheckText, verifyJ2w68CalibrationRun, type J2w68CalibrationCheck } from '../../protocol/j2w68_calibration';
import { magneticFieldNames, magneticValueText } from './travelUnits';
import { isSameLiveDevice, snapshotFromScene } from './liveReadSession';
import { afterCounterStrafe, planCounterStrafe, runCounterStrafe, type CounterStrafeOutcome } from './liveCounterStrafe';
import { buildDeviceBackup, deviceBackupKeys, missingBackupImages } from './deviceBackup';
import type { RestorePlan } from './restorePlan';
import type { J2w68CounterStrafeMode, J2w68RebootDevField } from '../../protocol/j2w68_frames';
import type { J2w68Bank } from '../../protocol/read_j2w68';
import { createTraceBuffer, type TraceBuffer } from './traceBuffer';
import { autoReadEnabled } from './autoRead';
import { isSu68SettingsDevice, type HidDeviceMetadata } from './hidIdentity';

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
type LiveWriteNote = LiveNote;

function message(failure: unknown) {
  return failure instanceof Error ? failure.message : String(failure);
}


// The shortest time between a full read and a read on returning to the window.
export const focusReadMinMs = 3000;
// A full read that fails is tried once more by itself after this long (not again until a read succeeds).
export const readRetryMs = 3000;
// After an end frame whose restart was not confirmed: until this long after the end frame, once
// the keyboard has been seen leaving the bus, Studio tries to read it every calibrationReturnStepMs; a read that succeeds
// ends that calibration's hold.
export const calibrationReturnMs = 10_000;
export const calibrationReturnStepMs = 1000;
// The calibration hold outlives a reload: a reloaded page cannot know the keyboard stopped calibrating.
const calibrationHoldKey = 'su68.calibrationHold';
// Each calibration stores its own key, `su68.calibrationHold:<token>`, so it releases only its own
// hold and never overwrites another's (another tab may be calibrating another keyboard). Any such
// key holds, and so does the plain key an earlier build stored.
const holdKeys = () => Object.keys(localStorage).filter(key => key === calibrationHoldKey || key.startsWith(`${calibrationHoldKey}:`));
function storedCalibrationHold() {
  try { return holdKeys().length > 0; } catch { return false; }
}
// False when the browser refuses its storage: the hold would not outlive a reload.
function storeCalibrationHold(token: string) {
  const key = `${calibrationHoldKey}:${token}`;
  try {
    localStorage.setItem(key, '1');
    return localStorage.getItem(key) === '1';
  } catch { return false; }
}
// Removes that calibration's hold; without a token, every stored hold.
function removeCalibrationHold(token?: string) {
  try {
    if (token !== undefined) localStorage.removeItem(`${calibrationHoldKey}:${token}`);
    else for (const key of holdKeys()) localStorage.removeItem(key);
  } catch { /* storage unavailable */ }
}
export const calibrationHoldRefused = 'Calibration not started: this browser refuses site storage, so Studio could not keep automatic reads off after a reload while the keyboard may be calibrating. No frame was sent.';
// How long a read on returning to the window waits for the input that brought it back.
export const focusReadDelayMs = 300;

// What an automatic read sees of WebHID: the granted devices, and a chooser that always
// refuses (NoGrantedSu68), so a read nobody clicked for never shows Chrome's device picker.
class NoGrantedSu68 extends Error {}
function grantedOnly(hid: LiveHid): LiveHid {
  return {
    getDevices: () => hid.getDevices?.() ?? Promise.resolve([]),
    requestDevice: () => Promise.reject(new NoGrantedSu68('No granted SU68 is connected.')),
    addEventListener: hid.addEventListener.bind(hid),
    removeEventListener: hid.removeEventListener.bind(hid),
    dispatchEvent: hid.dispatchEvent.bind(hid),
  };
}

// The same, for the read of the keyboard returning after calibration: the read selects from this
// enumeration and opens at once. It goes ahead only if `device` is the one SU68 listed and is still
// the one awaited (`wanted`, checked after the enumeration; the tab hidden meanwhile reads nothing). Two or more SU68s are passed on whole,
// so the selection refuses them; any other case lists no SU68 and the read ends quietly.
function onlyDevice(hid: LiveHid, device: object, wanted: () => boolean): LiveHid {
  return {
    ...grantedOnly(hid),
    getDevices: async () => {
      const listed = await (hid.getDevices?.() ?? Promise.resolve([]));
      const su68 = listed.filter(isSu68SettingsDevice);
      if (su68.length > 1) return listed;
      return su68.length === 1 && su68[0] === device && wanted() ? listed : listed.filter(other => !isSu68SettingsDevice(other));
    },
  };
}

const shownImageKeys = (state: LiveState) =>
  Object.entries(state.scene?.images ?? {}).filter(([, image]) => image !== undefined).map(([key]) => key as J2w68ImageKey);

export function useLiveRead() {
  const [status, setStatus] = useState<'idle' | 'reading' | 'ready' | 'error'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [live, setLiveState] = useState<LiveState>(emptyLiveState);
  const [bank, setBank] = useState<J2w68Bank>(1);
  // The last task was a read that failed: the alert offers Read again while read buttons are hidden.
  const [readFailed, setReadFailedState] = useState(false);
  const readFailedRef = useRef(false);
  const setReadFailed = (value: boolean) => { readFailedRef.current = value; setReadFailedState(value); };
  // An automatic read is about to start (presence check, or queued behind a task): the top bar
  // counts it as busy, so its Read keyboard fallback does not flash before the read.
  const [autoWaiting, setAutoWaitingState] = useState(() => autoReadEnabled());
  const setAutoWaiting = (value: boolean) => { if (mounted.current) setAutoWaitingState(value); };
  // A read that will still come by itself: the retry of a failed read (waiting, deferred or
  // suspended) or the watch for a keyboard returning after calibration. The connect screen waits for it.
  const [autoPending, setAutoPendingState] = useState(false);
  const syncAutoPending = () => {
    if (mounted.current) setAutoPendingState(retry.current.timer !== null || retry.current.deferred || retry.current.suspended || returnWatch.current !== null || expectReturn.current !== null);
  };
  // Manual calibration in progress: 'running' between the start and end frames
  // (the keys seen so far), 'finishing' after the end frame until the outcome.
  const [calibration, setCalibration] = useState<{ phase: 'running' | 'finishing'; done: readonly number[]; lows: ReadonlyMap<number, number> } | null>(null);
  const calibratingRef = useRef(false);
  // After the end frame, until the outcome (the keyboard restarts meanwhile).
  const finishingRef = useRef(false);
  // The last run whose end frame was sent (pre-read page 0x18 and streamed minima), and the
  // check of the first read of page 0x18 after it. Informational: it never picks a device.
  const [calibrationRun, setCalibrationRun] = useState<J2w68CalibrationRun | null>(null);
  // The page 0x18 image shown when the run started: never the read that verifies it.
  const calibrationStale = useRef<Uint8Array | null>(null);
  // The check with the page it was computed on: shown only while that page is the one shown.
  const [calibrationCheck, setCalibrationCheck] = useState<{ check: J2w68CalibrationCheck; page: Uint8Array } | null>(null);
  const calibrationFinish = useRef<(() => void) | null>(null);
  // The Key travel bank tab, read when a full read finishes.
  const bankRef = useRef(bank);
  bankRef.current = bank;
  const [firmware, setFirmware] = useState<string | null>(null);
  const [pageCrcs, setPageCrcs] = useState<readonly { opcode: number; crc: number }[] | null>(null);
  const [page, setPage] = useState<LivePageSummary | null>(null);
  const [writeNote, setWriteNote] = useState<LiveWriteNote | null>(null);
  const [trace, setTrace] = useState<readonly string[]>([]);
  const [batch, setBatch] = useState<BatchResult | null>(null);
  // A planned run in progress (profile apply, restore, cleaning stale words): steps done of all.
  const [progress, setProgress] = useState<{ label: string; done: number; total: number } | null>(null);
  // DEV_INFO of the last full read, bound to the scene object it came with.
  const [fullRead, setFullRead] = useState<{ firmware: string; scene: object } | null>(null);
  const fullReadRef = useRef(fullRead);
  fullReadRef.current = fullRead;
  const liveRef = useRef<LiveState>(emptyLiveState);
  const active = useRef<AbortController | null>(null);
  // The write or save in progress, so the UI Disconnect can list it as "outcome unknown".
  const inFlight = useRef<InFlightTask | null>(null);
  // Set to the task label once a reboot frame (FPS Enhance, performance mode) is
  // sent: the disconnect that follows is the expected reboot.
  const expectingReboot = useRef<string | null>(null);
  // After the UI Disconnect nothing is read by itself until Connect.
  const [userDisconnected, setUserDisconnected] = useState(false);
  const userDisconnectedRef = useRef(false);
  // A read asked for while another task ran: done when that task ends. `pendingFromFocus`: only a
  // return to the window asked for it, so leaving the window again drops it.
  const readPending = useRef(false);
  const pendingFromFocus = useRef(false);
  function queueRead(fromFocus: boolean) {
    pendingFromFocus.current = readPending.current ? pendingFromFocus.current && fromFocus : fromFocus;
    readPending.current = true;
  }
  // Counts the times the window was left; a read asked for by a return is dropped once it changes.
  const leftCount = useRef(0);
  // After a calibration that may still be running on the keyboard (not confirmed, interrupted, or
  // a failed start): no automatic read until an explicit read succeeds. A keyboard leaving the bus
  // does not end it (whether calibration survives that is not measured). It is kept across a
  // reload (localStorage).
  const autoHeld = useRef(storedCalibrationHold());
  // The hold as state, for the UI: Read keyboard stays offered while it lasts.
  const [held, setHeld] = useState(autoHeld.current);
  // The token of the hold this page set; null after a reload or when it set none.
  const holdToken = useRef<string | null>(null);
  // Sets a hold for a calibration and returns its token, or null when it could not be stored (then
  // nothing changes: the calibration does not start).
  function setHold() {
    const token = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    if (!storeCalibrationHold(token)) return null;
    autoHeld.current = true;
    setHeld(true);
    holdToken.current = token;
    return token;
  }
  // Ends the hold of that calibration only (a later calibration, or another tab's, keeps its own).
  // The page stays held while any stored hold remains, as its own reload would be.
  function releaseHold(token: string) {
    removeCalibrationHold(token);
    if (holdToken.current === token) holdToken.current = null;
    autoHeld.current = holdToken.current !== null || storedCalibrationHold();
    setHeld(autoHeld.current);
  }
  // An explicit read that succeeds ends any hold: the user chose to read the keyboard.
  function clearHold() {
    autoHeld.current = false;
    setHeld(false);
    holdToken.current = null;
    removeCalibrationHold();
  }
  // A presence check of requestRead in flight: another request then waits for it.
  const presenceCheck = useRef(false);
  const recheck = useRef(false);
  // The requests a presence check stands for: only returns to the window (`focusOnly`), and the
  // count of leaves at the latest of them.
  const check = useRef({ focusOnly: false, leftAt: 0, viaRetry: false });
  const mounted = useRef(true);
  // Every transition goes through the pure module; the ref lets a task read the
  // state it started from without waiting for a render.
  function setLive(update: (state: LiveState) => LiveState) {
    liveRef.current = update(liveRef.current);
    setLiveState(liveRef.current);
  }
  // The transcript is buffered and shown at most four times a second as a
  // transition, so no HID frame waits for a render (traceBuffer.ts).
  const traceBuffer = useRef<TraceBuffer | null>(null);
  traceBuffer.current ??= createTraceBuffer(lines => {
    if (mounted.current) startTransition(() => setTrace(old => [...old, ...lines].slice(-traceLimit)));
  }, { limit: traceLimit });
  function record(direction: 'tx' | 'rx', wire: Uint8Array) {
    if (mounted.current) traceBuffer.current!.push(`${direction === 'tx' ? '→' : '←'} ${hex(wire)}`);
  }
  useEffect(() => {
    mounted.current = true;
    // Reloaded with the hold: say why nothing is read by itself.
    if (autoHeld.current) setWriteNote({ tone: 'alert', text: calibrationInterruptedNote });
    return () => {
      mounted.current = false;
      stopRetry();
      stopReturnWatch();
      stopExpectReturn();
      traceBuffer.current?.clear();
      active.current?.abort(new DOMException('Studio closed', 'AbortError'));
    };
  }, []);
  useEffect(() => {
    const hid = (navigator as Navigator & { hid?: LiveHid }).hid;
    if (!hid) return;
    // A disconnect discards the keyboard's RAM edits: drop the images, the
    // snapshot, the restore handle and the unsaved list of that device.
    const onDisconnect = (event: Event) => {
      // A read queued for a keyboard that has now left is dropped.
      readPending.current = false;
      // (A pending retry stays: its presence check drops it if no keyboard is left to read.)
      // After an end frame: only the keyboard the shown images came from (the one calibrated), not
      // another SU68, counts as leaving.
      if (endTrack.current && hidDisconnected(liveRef.current, event) !== liveRef.current) endTrack.current.left = true;
      // The returned SU68 leaving again: the watch waits for another connect.
      if (endTrack.current?.returned && (event as Event & { device?: object }).device === endTrack.current.returned) endTrack.current.returned = null;
      pendingFromFocus.current = false;
      setAutoWaiting(false);
      const rebooting = expectingReboot.current;
      if (rebooting && hidDisconnected(liveRef.current, event) !== liveRef.current) {
        // Like a restart, without dropping the reboot task that caused it.
        expectingReboot.current = null;
        setLive(rebootedState);
        setWriteNote({ tone: 'status', text: rebooting === 'Calibration'
          ? 'Calibration: the keyboard left the bus as expected and is restarting.'
          : `${rebooting}: the keyboard left the bus as expected and is rebooting; waiting up to 10 s for it to return…` });
        return;
      }
      const before = liveRef.current;
      // An operation on it still running (its outcome is lost with the session below).
      const flight = active.current ? inFlight.current : null;
      setLive(state => hidDisconnected(state, event));
      if (liveRef.current !== before) {
        // The keyboard is gone: so is its firmware version in the top bar.
        setFirmware(null);
        // Calibration started and not ended: the keyboard may still be calibrating. An operation cut
        // off: its outcome is unknown (a save or a self-saving one may already be saved), an alert that
        // stays until dismissed: no read can tell whether the keyboard that returns is this one. Otherwise an alert only when unsaved edits were lost; with nothing lost, a
        // status line that the next read clears.
        const cutOff = !calibratingRef.current && flight && flight.label !== 'Calibration' ? disconnectedFlightNote(flight, true) : null;
        setWriteNote(calibratingRef.current ? { tone: 'alert', text: calibrationInterruptedNote }
          : cutOff ?? (before.unsaved.length > 0 ? { tone: 'alert', text: disconnectedNote } : { tone: 'status', text: disconnectedQuietNote }));
      }
    };
    // A granted SU68 that appears (a replug, or the return after a calibration
    // restart or a reboot) is read by itself.
    const onConnect = (event: Event) => {
      const device = (event as Event & { device?: HidDeviceMetadata }).device;
      // An SU68 connecting after the calibrated keyboard left: the return the watch reads (a new
      // device object; no property tells which unit it is). One connecting before it left does not count.
      if (endTrack.current?.left && device && isSu68SettingsDevice(device)) endTrack.current.returned = device;
      // A hidden tab leaves the keyboard alone (MMPanel may be using it); its return to view reads.
      if (device && isSu68SettingsDevice(device) && document.visibilityState !== 'hidden') requestReadRef.current();
    };
    hid.addEventListener('disconnect', onDisconnect);
    hid.addEventListener('connect', onConnect);
    return () => { hid.removeEventListener('disconnect', onDisconnect); hid.removeEventListener('connect', onConnect); };
  }, []);

  const bound = () => liveRef.current.snapshot ?? liveRef.current.scene ?? undefined;
  // The disconnect notice has done its job once the keyboard has been read again.
  const clearDisconnectedNote = () => setWriteNote(note => note?.text === disconnectedNote || note?.text === disconnectedQuietNote ? null : note);

  // One device task at a time. `done` and `failed` run only for a mounted task
  // whose device has not disconnected (and no UI Disconnect happened) since it
  // started; otherwise the outcome is dropped and the disconnect notice stays.
  async function task<T>(work: (hid: LiveHid, signal: AbortSignal) => Promise<T>, done: (value: T) => void,
    failed?: (failure: unknown) => string | void | false, flight: InFlightTask | null = null, automatic = false) {
    if (active.current) return;
    // Any device task after the UI Disconnect (Read keyboard, a section read) connects again.
    if (userDisconnectedRef.current) { userDisconnectedRef.current = false; setUserDisconnected(false); }
    const controller = new AbortController();
    active.current = controller;
    inFlight.current = flight;
    const generation = liveRef.current.generation;
    const current = () => mounted.current && liveRef.current.generation === generation;
    // A write that drops shown images (not confirmed, interrupted) is followed by an automatic read.
    const shownBefore = flight && !flight.noReread ? shownImageKeys(liveRef.current) : [];
    setStatus('reading');
    // An automatic read keeps the alert of a write or save it follows (it holds auto-save, and the
    // read does not answer it); a read's own failure is answered by the next read.
    if (!automatic || readFailedRef.current) setError(null);
    // An explicit read that succeeds ends the hold after an unsure calibration (one that fails, as a
    // keyboard still calibrating would, keeps it).
    const endsHold = !automatic && flight === null;
    setReadFailed(false);
    if (automatic) setAutoWaiting(false);
    const hid = window.isSecureContext ? (navigator as Navigator & { hid?: LiveHid }).hid : undefined;
    let failedNow = false;
    try {
      if (!hid) throw new Error('Use desktop Chromium on HTTPS or localhost.');
      const value = await work(hid, controller.signal);
      controller.signal.throwIfAborted();
      if (current()) { done(value); if (endsHold) clearHold(); }
    } catch (failure) {
      if (current()) {
        // `false`: a failure with nothing to report (an automatic read whose keyboard left).
        const replaced = failed?.(failure);
        if (replaced !== false) { failedNow = true; setError(replaced ?? message(failure)); }
      }
    } finally {
      if (active.current === controller) { active.current = null; inFlight.current = null; }
      if (mounted.current) setStatus(liveRef.current.snapshot ? 'ready' : failedNow ? 'error' : 'idle');
      if (shownBefore.some(key => !liveRef.current.scene?.images[key])) { queueRead(false); setAutoWaiting(true); }
      if (readPending.current && mounted.current) {
        const fromFocus = pendingFromFocus.current;
        readPending.current = false;
        pendingFromFocus.current = false;
        // That read stands for a retry deferred behind this task too, and then carries its mark (a
        // failure arms no other retry).
        const viaRetry = retry.current.deferred;
        setTimeout(() => requestReadRef.current(fromFocus, viaRetry), 0);
        retry.current.deferred = false;
        syncAutoPending();
      } else if (retry.current.deferred && mounted.current && !active.current) {
        // A retry that was due while this task ran: it runs now, still marked as the retry (a task
        // that is not a full read, such as a page or CRC read, does not stand for it).
        retry.current.deferred = false;
        syncAutoPending();
        setTimeout(() => requestReadRef.current(true, true), 0);
      }
    }
  }

  // Every automatic read goes through here: once Studio opens, when a granted
  // SU68 appears, and after the task that was running when one was asked for.
  // Never while calibrating or waiting for a reboot, after the UI Disconnect, or
  // with ?autoread=0. A failed read is not repeated by itself.
  // A read is never sent during another task: one asked for then (a keyboard returning during an FPS
  // Enhance or performance-mode reboot) follows the task. While keys are being calibrated, while the
  // end frame waits for the restart and after an unsure calibration, nothing is read or queued: a
  // keyboard that did not restart may still be calibrating; one that did is read on its connect event.
  const autoReadBlocked = () => !autoReadEnabled() || userDisconnectedRef.current || calibratingRef.current || finishingRef.current
    || autoHeld.current;
  // `fromFocus`: asked for by a return to the window. Such a request is dropped if the window has
  // been left since (blur or hidden) or is not shown when it would be sent. Any other request (a
  // connect, a task's re-read) merged with it keeps the read.
  // `viaRetry`: the timed retry of a failed read (armRetry); a read it starts that fails arms no other.
  function requestRead(fromFocus = false, viaRetry = false) {
    if (autoReadBlocked()) { setAutoWaiting(false); return; }
    if (fromFocus && document.visibilityState !== 'visible') return;
    // The retry is not queued with other requests (replayed, it would lose its mark and could arm
    // another retry): it is deferred and runs, still marked, when the running task ends.
    if (viaRetry && (active.current || expectingReboot.current !== null)) { retry.current.deferred = true; syncAutoPending(); return; }
    setAutoWaiting(true);
    if (active.current || expectingReboot.current !== null) { queueRead(fromFocus); return; }
    // Only a granted SU68 that is present: a read never opens Chrome's chooser by itself.
    // A request during a presence check joins it (and runs one more check if this one finds no keyboard).
    if (presenceCheck.current) {
      recheck.current = true;
      check.current.focusOnly &&= fromFocus;
      // The retry joining a check: the read that follows stands for it and keeps its mark.
      check.current.viaRetry ||= viaRetry;
      if (fromFocus) check.current.leftAt = leftCount.current;
      return;
    }
    presenceCheck.current = true;
    recheck.current = false;
    check.current = { focusOnly: fromFocus, leftAt: leftCount.current, viaRetry };
    const stale = () => check.current.focusOnly && (leftCount.current !== check.current.leftAt || document.visibilityState !== 'visible');
    const hid = window.isSecureContext ? (navigator as Navigator & { hid?: LiveHid }).hid : undefined;
    void (async () => {
      const present = (await hid?.getDevices?.().catch(() => []) ?? []).filter(isSu68SettingsDevice).length === 1;
      presenceCheck.current = false;
      const marked = check.current.viaRetry;
      if (!present && recheck.current && mounted.current && !stale()) { recheck.current = false; requestReadRef.current(check.current.focusOnly, marked); return; }
      if (!present || !mounted.current || autoReadBlocked() || stale()) { setAutoWaiting(false); return; }
      if (active.current && marked) { retry.current.deferred = true; syncAutoPending(); setAutoWaiting(false); return; }
      if (active.current) queueRead(check.current.focusOnly); else void readKeyboard(true, undefined, marked);
    })();
  }
  const requestReadRef = useRef(requestRead);
  requestReadRef.current = requestRead;

  // One automatic retry of a failed full read (MMPanel holding the keyboard, no answer): armed by a
  // failed read that was not itself the retry. It is a request like a return to the window
  // (requestRead with fromFocus), so the calibration hold, the UI Disconnect, a hidden tab and a
  // leave during its presence check still drop it. Nothing is spent when it does not run: hidden at
  // its time (the return to view reads, and that read's failure arms a new one), or a full read
  // running (that read decides). Due while another task runs (a write, a save, a page or CRC read),
  // it is deferred and runs, still marked as the retry, when that task ends.
  // `suspended`: waiting or deferred when the window was left; the return to the window runs it.
  const retry = useRef<{ timer: ReturnType<typeof setTimeout> | null; deferred: boolean; suspended: boolean }>({ timer: null, deferred: false, suspended: false });
  function stopRetry() {
    if (retry.current.timer !== null) clearTimeout(retry.current.timer);
    retry.current.timer = null;
    retry.current.deferred = false;
    retry.current.suspended = false;
    syncAutoPending();
  }
  const stopRetryRef = useRef(stopRetry);
  function armRetry() {
    stopRetry();
    retry.current.timer = setTimeout(() => {
      retry.current.timer = null;
      syncAutoPending();
      if (!mounted.current || document.visibilityState !== 'visible' || fullReadActive.current) return;
      // (requestRead defers it while another task runs.)
      requestReadRef.current(true, true);
    }, readRetryMs);
    syncAutoPending();
  }

  // After an end frame whose restart was not confirmed: the keyboard may still restart (measured
  // within about 5 s). Once it has left the bus and an SU68 has connected again, that return is
  // read (tried every second until 10 s after the end frame) when it is the only SU68 present; a
  // read that succeeds ends this calibration's hold. A keyboard that never leaves may still be
  // calibrating, and is not read.
  const returnWatch = useRef<{ token: string; until: number; timer: ReturnType<typeof setInterval> } | null>(null);
  // From the end frame on: whether the calibrated keyboard left the bus, and whether an SU68
  // connected after that (in this order).
  const endTrack = useRef<{ left: boolean; returned: object | null } | null>(null);
  function stopReturnWatch() { if (returnWatch.current) clearInterval(returnWatch.current.timer); returnWatch.current = null; endTrack.current = null; syncAutoPending(); }
  // The 10 s count from the end frame (calibrationEndAt, set just before it is sent).
  const calibrationEndAt = useRef(0);
  // The alert of the calibration being watched, settled by a read of the returning keyboard.
  const returnAlert = useRef<LiveNote | null>(null);
  // The alert of the UI Disconnect while the end frame's task ran.
  const finishingAlert = useRef<LiveNote | null>(null);
  // The alert of the UI Disconnect during another operation, with the keyboard it ran on: the next
  // full read of that keyboard settles it (the unsaved list keeps its "outcome unknown" entry).
  const flightAlert = useRef<{ note: LiveNote; owner: object } | null>(null);
  // An alert settled without a new note: the UI removes it from its list.
  const [settled, setSettled] = useState<LiveNote | null>(null);
  // After a confirmed calibration restart: its return is read on the connect event. Until then (at
  // most calibrationReturnMs from the end frame) a read is still expected, so the connect screen waits.
  const expectReturn = useRef<ReturnType<typeof setTimeout> | null>(null);
  function stopExpectReturn() { if (expectReturn.current !== null) clearTimeout(expectReturn.current); expectReturn.current = null; syncAutoPending(); }
  function expectRestartReturn() {
    stopExpectReturn();
    expectReturn.current = setTimeout(() => { expectReturn.current = null; syncAutoPending(); },
      Math.max(0, calibrationEndAt.current + calibrationReturnMs - performance.now()));
    syncAutoPending();
  }
  function watchReturn(token: string) {
    if (returnWatch.current) clearInterval(returnWatch.current.timer);
    returnWatch.current = { token, until: calibrationEndAt.current + calibrationReturnMs, timer: setInterval(() => { void probeReturn(); }, calibrationReturnStepMs) };
    syncAutoPending();
  }
  async function probeReturn() {
    const watch = returnWatch.current;
    if (!watch) return;
    if (performance.now() > watch.until || !mounted.current || userDisconnectedRef.current || !autoReadEnabled()) { stopReturnWatch(); return; }
    // Only the SU68 that connected after the calibrated keyboard left (a polled count alone would
    // read another unit still plugged in), only while it is still present, and only while it is the
    // one SU68 present. The read opens that device object and no other.
    const track = endTrack.current;
    const returned = track?.returned;
    if (!track?.left || !returned || active.current || presenceCheck.current || document.visibilityState !== 'visible') return;
    const hid = window.isSecureContext ? (navigator as Navigator & { hid?: LiveHid }).hid : undefined;
    const listed = (await hid?.getDevices?.().catch(() => []) ?? []).filter(isSu68SettingsDevice);
    const present = listed.length === 1 && listed[0] === returned;
    // Checked again after the wait: hidden, disconnected or ended meanwhile reads nothing.
    if (!present || returnWatch.current !== watch || active.current || !mounted.current || userDisconnectedRef.current
      || document.visibilityState !== 'visible' || endTrack.current !== track || track.returned !== returned) return;
    await readKeyboard(true, watch.token, false, returned,
      () => returnWatch.current === watch && endTrack.current === track && track.returned === returned
        && document.visibilityState === 'visible');
  }

  // Back to the window (focus, or the tab shown again): read the keyboard again, to show what was
  // changed on it meanwhile (Fn chords, another program). Only when idle, not while a value is
  // being typed or dragged, and at most once per focusReadMinMs after the last full read.
  // -Infinity until the first full read: the interval applies only after one.
  const lastFullRead = useRef(-Infinity);
  const fullReadActive = useRef(false);
  // Each return ends in one read at the first quiet moment: it waits focusReadDelayMs, input in that
  // time (the click that brought the window back) and a value being edited postpone it, and a task
  // that is running queues it. Leaving again (blur, hidden) cancels it; a full read running or
  // started within the interval counts as its read.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const arm = () => { if (timer !== null) clearTimeout(timer); timer = setTimeout(fire, focusReadDelayMs); };
    const fire = () => {
      timer = null;
      // Left again before the read (tabbed past, or on to MMPanel): the next return reads.
      if (document.visibilityState !== 'visible') return;
      // A value being typed or dragged, or chosen and not applied (a choice holds only on its image).
      if (document.querySelector('[data-editing], [data-draft]')) { arm(); return; }
      // A retry suspended by leaving runs now, still marked as the retry.
      if (retry.current.suspended) { retry.current.suspended = false; syncAutoPending(); if (!fullReadActive.current) requestReadRef.current(true, true); return; }
      // A full read running now (or started within the interval) is this return's read.
      if (fullReadActive.current || performance.now() - lastFullRead.current < focusReadMinMs) return;
      requestReadRef.current(true);
    };
    // Leaving the window drops a return's read that is waiting, queued behind a task or in its presence
    // check, and suspends the retry of a failed read, waiting or deferred behind a task.
    const leave = () => {
      if (timer !== null) { clearTimeout(timer); timer = null; }
      leftCount.current += 1;
      // A retry waiting or deferred is suspended, not dropped: a quick return within the focus
      // interval reads nothing by itself, so the return runs it instead (fire, below).
      // A retry already suspended stays so: blur and a hidden visibilitychange both arrive here.
      const pending = retry.current.timer !== null || retry.current.deferred || retry.current.suspended;
      stopRetryRef.current();
      if (pending) { retry.current.suspended = true; syncAutoPending(); }
      if (readPending.current && pendingFromFocus.current) { readPending.current = false; pendingFromFocus.current = false; }
    };
    const cancel = leave;
    const onReturn = () => { if (document.visibilityState === 'visible') arm(); else leave(); };
    const onInput = () => { if (timer !== null) arm(); };
    window.addEventListener('focus', onReturn);
    window.addEventListener('blur', cancel);
    document.addEventListener('visibilitychange', onReturn);
    for (const type of ['pointerdown', 'keydown', 'click']) window.addEventListener(type, onInput, true);
    return () => {
      cancel();
      window.removeEventListener('blur', cancel);
      window.removeEventListener('focus', onReturn);
      document.removeEventListener('visibilitychange', onReturn);
      for (const type of ['pointerdown', 'keydown', 'click']) window.removeEventListener(type, onInput, true);
    };
  }, []);

  // Connect (after the UI Disconnect): the user's own read of the keyboard there now.
  function connect() {
    userDisconnectedRef.current = false;
    setUserDisconnected(false);
    void readAll();
  }

  function disconnect() {
    stopRetry();
    stopReturnWatch();
    stopExpectReturn();
    userDisconnectedRef.current = true;
    setUserDisconnected(true);
    readPending.current = false;
    setAutoWaiting(false);
    const flight = active.current ? inFlight.current : null;
    const wasCalibrating = calibratingRef.current;
    const wasFinishing = finishingRef.current && active.current !== null;
    active.current?.abort(new DOMException('Session disconnected', 'AbortError'));
    active.current = null;
    inFlight.current = null;
    setLive(state => sessionDisconnected(state, flight));
    setBatch(current => current?.failure ? current : null);
    setFirmware(null);
    setFullRead(null);
    setProgress(null);
    setPageCrcs(null);
    setPage(null);
    // An operation in progress: its outcome is unknown, said here, where its own callback no longer
    // runs, and shown on the connect screen too (before another keyboard can be chosen).
    const note: LiveNote | null = wasCalibrating ? { tone: 'alert', text: calibrationInterruptedNote }
      : wasFinishing ? { tone: 'alert', text: calibrationEndUnknownNote }
      // A calibration neither pressing keys nor finishing is in its pre-read: no frame was sent.
      : flight && flight.label !== 'Calibration' ? disconnectedFlightNote(flight) : null;
    setWriteNote(note);
    // The finishing calibration's alert is settled by a later check that verifies its run.
    if (wasFinishing) finishingAlert.current = note;
    if (note && flight && !wasCalibrating && !wasFinishing) flightAlert.current = { note, owner: flight.owner };
    traceBuffer.current!.clear();
    setTrace([]);
    setError(null);
    setStatus('idle');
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
      scene => { setLive(state => adoptScene(state, scene)); clearDisconnectedNote(); },
      () => { setReadFailed(true); });
  }

  // Every image a backup or a restore needs, with DEV_INFO first.
  // `automatic`: the read sees only granted devices, so it can never open Chrome's chooser; a
  // keyboard that left after requestRead's presence check ends it quietly.
  function readAll() { return readKeyboard(false); }
  // Viewing another bank shows it from the last full read (no frame); with ?autoread=0 the tab
  // keeps "not loaded" and Read Mx, as before. Restore previous belongs to the bank it came from.
  function viewBank(next: J2w68Bank) {
    setBank(next);
    if (!autoReadEnabled()) return;
    setLive(state => {
      if (state.snapshot?.bank === next || !state.scene) return state;
      const snapshot = snapshotFromScene(state.scene, next);
      return snapshot ? adoptSnapshot(state, snapshot) : state;
    });
  }
  // `returnToken`: a read of the keyboard returning after a calibration's end frame (watchReturn):
  // it runs under that calibration's hold, ends it when it succeeds, and fails quietly.
  // `device`: read only that device object (the keyboard returning after calibration), while
  // `wanted` holds.
  function readKeyboard(automatic: boolean, returnToken?: string, isRetry = false, device?: object, wanted: () => boolean = () => true) {
    lastFullRead.current = performance.now();
    fullReadActive.current = true;
    return task((hid, signal) => readOwnedSu68Scene(device ? onlyDevice(hid, device, wanted) : automatic ? grantedOnly(hid) : hid, signal, [...deviceBackupKeys, 'cal'], bound(), { trace: record, firmware: true }),
      scene => {
        // Every section's images, plus the Key travel snapshot of the viewed bank
        // (the active bank on the first read; the tab only moves then).
        setLive(state => adoptFullRead(state, scene, bankRef.current,
          fullReadRef.current !== null && state.scene !== null && isSameLiveDevice(fullReadRef.current.scene, state.scene), automatic));
        if (liveRef.current.snapshot) setBank(liveRef.current.snapshot.bank);
        clearDisconnectedNote();
        if (flightAlert.current && isSameLiveDevice(flightAlert.current.owner, liveRef.current.scene)) {
          setSettled(flightAlert.current.note);
          flightAlert.current = null;
        }
        if (scene.firmware) { setFirmware(scene.firmware); setFullRead({ firmware: scene.firmware, scene }); }
        lastFullRead.current = performance.now();
        stopRetry();
        // Any full read that succeeds (the return read, or an explicit one that checked the run)
        // ends the watch for a returning keyboard.
        stopReturnWatch();
        stopExpectReturn();
        // A read of the returning keyboard ends this calibration's hold: it answered normally, so it is
        // not calibrating. No property tells which SU68 it is (WebHID has no serial number; DEV_INFO and
        // the USB serial string are the same on every unit seen); its calibration check (below) is shown
        // for information, and a different unit shows "Does not match".
        if (returnToken !== undefined) releaseHold(returnToken);
      },
      failure => {
        lastFullRead.current = performance.now();
        if (failure instanceof NoGrantedSu68) { setAutoWaiting(false); return false; }
        // A read of the returning keyboard is tried again on the next step, without an alert.
        if (returnToken !== undefined) return false;
        setReadFailed(true);
        // The retry answers this failure: no alert yet (a replug's first read failed once on the real
        // keyboard and the retry read it, claude-studio-mac-autoread-20261208). The retry's own
        // failure is reported.
        if (!isRetry) armRetry();
        if (!isRetry && automatic) return false;
      },
      null, automatic).finally(() => { fullReadActive.current = false; });
  }

  // The full-device backup of the shown images, or why there is none.
  function backupFile() {
    const state = liveRef.current;
    const scene = state.scene;
    const missing = missingBackupImages(scene?.images);
    if (!scene || missing.length) throw new RangeError(`Read the whole keyboard first (missing ${missing.join(', ')}).`);
    if (!fullRead || !isSameLiveDevice(fullRead.scene, scene)) throw new RangeError('Read the whole keyboard first: its firmware version is not known.');
    const owner = state.snapshot ?? scene;
    return buildDeviceBackup({
      images: scene.images, bankTokens: scene.bankTokens, firmware: fullRead.firmware, createdAt: new Date(),
      macroSteps: [0, 1, 2].map(layer => knownMacroSteps(state, layer, owner)),
    });
  }

  // A planned run of verified writes and saves (restorePlan.ts) on one handle.
  function runPlan(plan: RestorePlan, label: string) {
    if (plan.refused || plan.steps.length === 0) { setError(plan.refused ?? `${label}: nothing to send.`); return; }
    const owner = bound();
    if (!owner) { setError(`Read the keyboard before ${label}. No settings frame was sent.`); return; }
    setWriteNote(null);
    const total = plan.steps.length;
    setProgress({ label, done: 0, total });
    const families = [...new Set(plan.steps.flatMap(step => step.kind === 'write'
      ? [unsavedFamilyOf(step.request)].filter(f => f !== null) : [savedFamilyOf(step.request)]))];
    // The flight names a self-saving write (Combo, AirRate) or a save only once its frame is being sent
    // (after its pre-read and checks). The steps run in order: the one sending is the one after the
    // results so far.
    const flight: InFlightTask = { families, label, owner, macros: plan.macros };
    let done = 0;
    const selfSavingOf = (request: J2w68WriteRequest) => request.kind.startsWith('combo-') ? 'combo' as const : request.kind === 'g24' ? 'g24' as const : undefined;
    const writeSent = () => {
      const step = plan.steps[done];
      if (step?.kind === 'write') flight.selfSaving ??= selfSavingOf(step.request);
    };
    let outcome: Awaited<ReturnType<typeof runOwnedSu68Steps>> | undefined;
    return task(
      async (hid, signal) => (outcome = await runOwnedSu68Steps(hid, signal, plan.steps, plan.shown, owner, {
        trace: record, onSaveSend: () => { flight.saving = true; }, onWriteSend: writeSent, onResult: (_, index) => { done = index + 1; if (mounted.current) setProgress({ label, done: index + 1, total }); },
      })),
      value => {
        let note: LiveNote | undefined;
        setLive(state => { const next = afterRun(state, plan, value, label, owner); note = next.note; return next.state; });
        setWriteNote(note ?? null);
        setProgress(null);
      },
      failure => {
        setProgress(null);
        let error: string | undefined;
        setLive(state => {
          const next = afterRun(state, plan, { results: outcome?.results ?? [], failure }, label, owner);
          error = next.note.text;
          return next.state;
        });
        return error;
      },
      flight,
    );
  }

  // Generic verified write; `label` names the change for the status line.
  function write(request: J2w68WriteRequest, label: string) {
    let target: ReturnType<typeof j2w68WriteTarget>;
    try { target = j2w68WriteTarget(request); } catch (failure) { setError(message(failure)); return; }
    const owner = bound();
    const base = writeBase(liveRef.current, request, target.target);
    if (!owner || !base) { setError(`Read the keyboard before this write (${label}). No settings frame was sent.`); return; }
    setWriteNote(null);
    const flight: InFlightTask = { families: [unsavedFamilyOf(request)].filter(f => f !== null), label, owner,
      macro: request.kind === 'key-macro' || request.kind === 'key-reset' ? { layer: request.layer, row: request.row, col: request.col } : undefined };
    // A self-saving write may already be saved when its outcome is lost, once its frame is being sent.
    const selfSaving = request.kind.startsWith('combo-') ? 'combo' as const : request.kind === 'g24' ? 'g24' as const : undefined;
    return task(
      (hid, signal) => writeOwnedSu68(hid, signal, request, base, owner, { trace: record, onWriteSend: () => { flight.selfSaving = selfSaving; } }),
      result => {
        let note: LiveNote | undefined;
        setLive(state => { const next = afterWrite(state, request, result, label, target.reads); note = next.note; return next.state; });
        setWriteNote(note ?? null);
      },
      failure => {
        let error: string | undefined;
        setLive(state => {
          const next = afterFailure(state, failure, label, target.reads, { family: unsavedFamilyOf(request), owner });
          error = next.error;
          return isPreSendFailure(failure) ? next.state : forgetMacroSteps(next.state, request, owner);
        });
        return error;
      },
      flight,
    );
  }

  // Several one-record writes of one family (per-key lighting), each its own
  // verified transaction on one handle: the first is verified against the shown
  // image, each later one against the previous readback. Stops at the first
  // result that is not applied or unchanged, or at the first refusal.
  function writeBatch(steps: readonly WriteBatchStep[], label: string) {
    if (steps.length === 0) { setError(`Check at least one key (${label}). No settings frame was sent.`); return; }
    let targets: ReturnType<typeof j2w68WriteTarget>[];
    try { targets = steps.map(step => j2w68WriteTarget(step.request)); } catch (failure) { setError(message(failure)); return; }
    const target = targets[0].target;
    if (targets.some(entry => entry.target !== target)) { setError('A batch writes one table only. No settings frame was sent.'); return; }
    const owner = bound();
    const base = writeBase(liveRef.current, steps[0].request, target);
    if (!owner || !base) { setError(`Read the keyboard before this write (${label}). No settings frame was sent.`); return; }
    setWriteNote(null);
    const runs = steps.map((step, i) => ({
      request: step.request,
      base: i === 0 ? base : (scene: LiveScene | undefined) => scene!.images[target]!,
    }));
    return task(
      (hid, signal) => writeOwnedSu68Steps(hid, signal, runs, owner, { trace: record }),
      outcome => {
        let note: LiveNote | undefined;
        setLive(state => { const next = afterWriteBatch(state, steps, outcome, label, owner); note = next.note; return next.state; });
        setWriteNote(note ?? null);
      },
      undefined,
      { families: [unsavedFamilyOf(steps[0].request)].filter(f => f !== null), label, owner },
    );
  }

  // FPS Enhance or the performance mode (Beast/Eye): one DEV frame that saves
  // DEV_INIT and reboots the keyboard. The caller has shown rebootConfirmation()
  // and the user confirmed it.
  function setRebootSetting(field: J2w68RebootDevField, value: 0 | 1) {
    const owner = bound();
    const base = liveRef.current.scene?.images.dev;
    const label = rebootSettingLabel(field, value);
    if (!owner || !base) { setError(`Read device settings before setting ${label}. No settings frame was sent.`); return; }
    setWriteNote(null);
    return task(
      (hid, signal) => setOwnedSu68DevReboot(hid, signal, field, value, base, owner, {
        trace: record, onSent: () => { expectingReboot.current = label; },
      }).finally(() => { expectingReboot.current = null; }),
      result => {
        let note: LiveNote | undefined;
        setLive(state => { const next = afterDevReboot(state, result, value); note = next.note; return next.state; });
        setWriteNote(note ?? null);
      },
      failure => {
        let error: string | undefined;
        setLive(state => { const next = afterFailure(state, failure, label, ['dev']); error = next.error; return next.state; });
        return error;
      },
      { families: ['driver'], label, owner, noReread: true },
    );
  }

  // Manual calibration: `08 30 01`, the key stream, then `08 30 02` when the user
  // finishes; the keyboard saves page 0x18 and re-enumerates. The caller has shown
  // calibrationConfirmation() and the user confirmed it. While it runs the task
  // is active, so no other read or write can start.
  function startCalibration() {
    const owner = bound();
    const dev = liveRef.current.scene?.images.dev;
    const cal = liveRef.current.scene?.images.cal;
    if (!owner || !dev || !cal) { setError('Read the keyboard before calibrating. No frame was sent.'); return; }
    setWriteNote(null);
    setCalibrationRun(null);
    setCalibrationCheck(null);
    stopReturnWatch();
    calibrationStale.current = cal;
    // Each key's lowest streamed reading (its fully pressed value), by stream index in first-seen order.
    const lows = new Map<number, number>();
    let flush: ReturnType<typeof setTimeout> | null = null;
    const publish = () => {
      if (flush !== null) clearTimeout(flush);
      flush = null;
      if (mounted.current) setCalibration(current => current && { ...current, done: [...lows.keys()], lows: new Map(lows) });
    };
    let started = false;
    let token: string | null = null;
    const finish = new Promise<void>(resolve => { calibrationFinish.current = resolve; });
    return task(
      (hid, signal) => {
        // From here (the task owns the keyboard, no frame sent yet) until it is seen restarting, it
        // may be calibrating: no automatic read, also after a reload of this page.
        // Fail closed: without a stored hold, a reload could read a keyboard that is calibrating.
        token = setHold();
        if (token === null) throw new Error(calibrationHoldRefused);
        // An earlier run's alert is not this run's to settle.
        finishingAlert.current = null;
        return calibrateOwnedSu68(hid, signal, { dev, cal }, owner, {
        trace: record, finish,
        onStarted: () => { started = true; calibratingRef.current = true; setCalibration({ phase: 'running', done: [], lows: new Map() }); },
        // A new key shows at once; a lower reading of a known key at most every 150 ms (a run streams about 2,000 frames).
        onKey: key => {
          const low = lows.get(key.index);
          if (low !== undefined && key.reading >= low) return;
          lows.set(key.index, key.reading);
          if (low === undefined) publish();
          else flush ??= setTimeout(publish, 150);
        },
        onSent: run => {
          // Kept until the next calibration, a page reload, or the check of the next read is shown.
          if (mounted.current) setCalibrationRun(run);
          calibrationEndAt.current = performance.now();
          endTrack.current = { left: false, returned: null };
          calibratingRef.current = false;
          finishingRef.current = true;
          expectingReboot.current = 'Calibration';
          if (mounted.current) setCalibration(current => current && { ...current, phase: 'finishing' });
        },
      }).finally(() => {
        if (flush !== null) clearTimeout(flush);
        expectingReboot.current = null;
        calibratingRef.current = false;
        finishingRef.current = false;
        calibrationFinish.current = null;
        if (mounted.current) setCalibration(null);
      }).catch(failure => {
        // Failed before the start frame was attempted (`started` is called just before it): the
        // keyboard is not calibrating, also when a disconnect already ended this task's session.
        // Only its own hold: this task may be stale, and another calibration may hold now.
        if (!started && token !== null) releaseHold(token);
        throw failure;
      });
      },
      result => {
        let note: LiveNote | undefined;
        setLive(state => { const next = afterCalibration(state, result); note = next.note; return next.state; });
        returnAlert.current = null;
        // The keyboard did not restart, or the start frame may have landed: it may still be calibrating.
        // The keyboard did not restart, or the start frame may have landed: the hold stays.
        // Only a confirmed restart (both frames sent, the keyboard left the bus, no problem) ends it.
        if (result.outcome === 'sent-restarted' && token !== null) { releaseHold(token); if (autoReadEnabled()) expectRestartReturn(); }
        // The end frame was sent but the restart not confirmed: watch for the keyboard's return.
        else if (result.ended && token !== null) {
          // Its alert is settled by the next calibration check, automatic or explicit.
          returnAlert.current = note?.tone === 'alert' ? note : null;
          if (autoReadEnabled()) watchReturn(token);
        }
        if (!returnWatch.current) endTrack.current = null;
        if (result.disconnected || result.startFailed) {
          // Studio has no keyboard after the restart, or cannot trust what it showed after a failed
          // start frame: clear the rest as the UI Disconnect does.
          setFirmware(null);
          setFullRead(null);
          setProgress(null);
          setPageCrcs(null);
          setPage(null);
        }
        setWriteNote(note ?? null);
      },
      failure => { if (!started) { if (token !== null) releaseHold(token); return undefined; } return `${message(failure)} ${calibrationInterruptedNote}`; },
      { families: [], label: 'Calibration', owner, noReread: true },
    );
  }
  function finishCalibration() { calibrationFinish.current?.(); }
  // The first page 0x18 read after a run (Read keyboard, or Read calibration) is checked against it.
  const shownCal = live.scene?.images.cal;
  useEffect(() => {
    if (!calibrationRun || !shownCal || shownCal === calibrationStale.current) return;
    const check = verifyJ2w68CalibrationRun(calibrationRun, shownCal);
    setCalibrationCheck({ check, page: shownCal });
    setCalibrationRun(null);
    // The alert of a Disconnect while finishing is settled only by a check that verifies the run.
    const settles = returnAlert.current ?? (check.kind === 'verified' ? finishingAlert.current : null);
    setWriteNote({ tone: check.kind === 'mismatch' ? 'alert' : 'status', text: j2w68CalibrationCheckText(check), resolves: settles ?? undefined });
    returnAlert.current = null;
    finishingAlert.current = null;
  }, [calibrationRun, shownCal]);

  // Counter-strafe: planned from the shown images before any I/O (liveCounterStrafe.ts).
  function writeCounterStrafe(mode: J2w68CounterStrafeMode) {
    const plan = planCounterStrafe(liveRef.current, mode);
    if (plan.kind === 'refused') { setError(plan.error); return; }
    setWriteNote(null);
    if (plan.kind === 'nothing') { setWriteNote(plan.note); return; }
    let outcome: CounterStrafeOutcome | undefined;
    const settle = (value: CounterStrafeOutcome) => {
      let note: LiveNote | undefined;
      setLive(state => { const next = afterCounterStrafe(state, plan, value); note = next.note; return next.state; });
      return note!;
    };
    return task(
      async (hid, signal) => (outcome = await runCounterStrafe(hid, signal, plan, { trace: record })),
      value => setWriteNote(settle(value)),
      // An abort or another failure after the steps ran still reports every step.
      failure => { setWriteNote(settle({ results: outcome?.results ?? [], failure })); return ''; },
      { families: plan.families, label: `Counter-strafe ${mode}`, owner: plan.owner },
    );
  }

  function save(shown: J2w68SaveRequest, label: string) {
    const owner = bound();
    // A Programming save also checks the steps of the macros this session wrote on that layer.
    const request: J2w68SaveRequest = shown.kind === 'key'
      ? { ...shown, macroSteps: knownMacroSteps(liveRef.current, shown.layer, owner) } : shown;
    const { base, missing } = saveBase(liveRef.current, request);
    if (!owner || missing.length) {
      setError(`Read ${missing.join(', ') || 'the keyboard'} before saving (${label}). Nothing was sent.`);
      return;
    }
    const reads: J2w68ImageKey[] = saveReads(request);
    setWriteNote(null);
    // It may already be saved only once its frame is being sent (after its pre-read and checks).
    const flight: InFlightTask = { families: [savedFamilyOf(request)], label, owner };
    return task(
      (hid, signal) => saveOwnedSu68(hid, signal, request, base, owner, { trace: record, onSaveSend: () => { flight.saving = true; } }),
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
      flight,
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
        setLive(state => { const next = afterFailure(state, failure, `The ${where} edit`, reads, { family: j2w68BankKey(baseline.bank - 1), owner: baseline }); error = next.error; return next.state; });
        return error;
      },
      { families: [j2w68BankKey(baseline.bank - 1)], label: where, owner: baseline },
    );
  }

  // MAG_CFG single reset of one record: the firmware default, not a restoration.
  function resetMagnetic(row: number, column: number) {
    const baseline = liveRef.current.snapshot;
    if (!baseline) return;
    setWriteNote(null);
    const where = `M${baseline.bank} row ${row}, column ${column} reset to the firmware default`;
    const reads: J2w68ImageKey[] = ['dev', 'm1', 'm2', 'm3'];
    return task(
      (hid, signal) => resetOwnedSu68MagneticRecord(hid, baseline, row, column, signal, { trace: record }),
      outcome => {
        let note: LiveNote | undefined;
        setLive(state => { const next = afterMagneticEdit(state, outcome, baseline.bank, where, false); note = next.note; return next.state; });
        setWriteNote(note ?? null);
      },
      failure => {
        let error: string | undefined;
        setLive(state => { const next = afterFailure(state, failure, `The ${where}`, reads, { family: j2w68BankKey(baseline.bank - 1), owner: baseline }); error = next.error; return next.state; });
        return error;
      },
      { families: [j2w68BankKey(baseline.bank - 1)], label: where, owner: baseline },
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
    const label = `Batch ${magneticFieldNames[field]} ${magneticValueText(field, value)}${'rtOn' in change && change.rtOn ? ', rapid trigger on,' : ''} on M${baseline.bank}`;
    return task(
      (hid, signal) => applyOwnedSu68MagneticBatch(hid, baseline, positions, change, signal, { trace: record }),
      result => {
        setLive(state => afterBatch(state, result, label, baseline.bank).state);
        setBatch({ ...change, applied: result.applied.length, skipped: result.skipped, failure: null });
        if (result.applied.length) setWriteNote({ tone: 'status', text: `Batch on M${baseline.bank}: ${result.applied.length} record(s) verified. ${ramOnlyNote}` });
      },
      failure => {
        if (failure instanceof Su68BatchEditError) setBatch({ ...change, applied: failure.applied.length, skipped: failure.skipped, failure });
        let error: string | undefined;
        setLive(state => { const next = afterBatchFailure(state, failure, label, baseline.bank, baseline); error = next.error; return next.state; });
        return failure instanceof Su68BatchEditError ? undefined : error;
      },
      { families: [j2w68BankKey(baseline.bank - 1)], label, owner: baseline },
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
          ? { tone: 'status', text: `M${target} is active (only DEV_INIT byte 11 changed; all three banks unchanged). ${driverRamOnlyNote}` }
          : note ?? null);
      },
      failure => {
        let error: string | undefined;
        setLive(state => { const next = afterFailure(state, failure, label, reads, { family: 'driver', owner: baseline }); error = next.error; return next.state; });
        return error;
      },
      { families: ['driver'], label, owner: baseline },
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
  const { snapshot, scene, previous, unsaved, macroSteps, selfSavedUnknown } = live;
  const canRestore = previous !== null && snapshot !== null && previous.snapshot === snapshot;
  function onRestore() { if (previous && canRestore) void apply(previous.record, true); }
  const batchSummary: LiveBatchSummary | null = batch && { ...batch,
    readback: status !== 'reading' && snapshot && batch.failure ? batch.failure.compareReadback(snapshot) : null,
  };
  // Steps of the macros this page session wrote on each layer of the shown keyboard.
  const sessionMacroSteps = useMemo(() => [0, 1, 2].map(layer => knownMacroSteps(live, layer, live.snapshot ?? live.scene ?? undefined)),
    [live.macroSteps, live.macroDevice, live.snapshot, live.scene]);
  const fullFirmware = fullRead && scene && isSameLiveDevice(fullRead.scene, scene) ? fullRead.firmware : null;
  return { status, error, snapshot, scene, unsaved, macroSteps, selfSavedUnknown, writeNote, batch: batchSummary, bank, setBank: viewBank, readFailed, autoWaiting, autoPending, settled, firmware, pageCrcs, page, trace,
    progress, fullFirmware, onReadAll: readAll, backupFile, onRunPlan: runPlan,
    sessionMacroSteps,
    restorePosition: canRestore && previous ? { row: previous.record.row, column: previous.record.column } : null,
    onRead: read, onActivateMagneticBank: activateMagneticBank, onReadInfo: readInfo, onReadPageCrcs: readPageCrcs,
    onReadPage: readPage, onReadLayer1Macro: () => readPage(0x02, true), onReadScene: readScene, onWrite: write,
    onSave: save, onWriteBatch: writeBatch, onSetRebootSetting: setRebootSetting, rebootConfirmation: (field: J2w68RebootDevField, value: 0 | 1) => rebootConfirmation(live, field, value), onWriteCounterStrafe: writeCounterStrafe, onDisconnect: disconnect, onConnect: connect, userDisconnected, onAutoRead: requestRead, onApply, onResetMagnetic: resetMagnetic, onRestore, canRestore,
    onApplyMagneticBatch: applyMagneticBatch,
    calibration, calibrationRun, held,
    calibrationCheck: calibrationCheck && calibrationCheck.page === shownCal ? calibrationCheck.check : null,
    onStartCalibration: startCalibration, onFinishCalibration: finishCalibration,
    calibrationConfirmation: () => calibrationConfirmation(live) };
}

