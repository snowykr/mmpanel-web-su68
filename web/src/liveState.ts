// Pure Studio session state: which complete images can serve as a write or
// save base, which verified writes are still RAM-only, and the status line for
// each outcome. No device access, no React; useLiveRead.ts drives it.
import {
  forgetLiveImages, isBoundLiveDevice, isSameLiveDevice, mergeLiveScene, sceneFromSnapshot, snapshotFromScene,
  snapshotWithoutConfiguration,
  type J2w68ImageKey, type J2w68Images, type J2w68SaveRequest, type J2w68SaveResult, type J2w68WriteRequest,
  type J2w68WriteResult, type LiveScene, type LiveSnapshot, type MagneticRecord,
} from './liveReadSession.ts';
import {
  J2W68_DRIVER_SAVE_KEYS, J2w68FirmwareError, J2w68StaleError, isJ2w68RunStepConfirmed, j2w68BankKey, j2w68ProgrammingKey,
  j2w68WriteTarget, type J2w68KnownMacroSteps, type J2w68CalibrationResult, type J2w68DevRebootResult, type J2w68RunResult, type J2w68RunStep, type J2w68StepCheck,
} from '../../protocol/j2w68_transaction.ts';
import {
  J2W68_DEV_CFG_FIELDS, J2W68_MB_LIGHTS, J2W68_MB_MODE, J2W68_MC_LIGHTS, decodeJ2w68MixButtom, decodeJ2w68MixCircle,
} from '../../protocol/j2w68_protocol.ts';
import { J2W68_MC_MODE_ONLY_MODES, J2W68_MC_STORED_FIELDS } from '../../protocol/j2w68_expect.ts';
import type { J2w68MacroStep, J2w68RebootDevField } from '../../protocol/j2w68_frames.ts';
import type { J2w68Bank } from '../../protocol/read_j2w68.ts';

export const disconnectedNote = 'The keyboard disconnected. Unsaved RAM edits on it are gone, except device settings and lighting saved by a Fn release.';
// The same with nothing unsaved: a status line, cleared once the keyboard has been read again.
export const disconnectedQuietNote = 'The keyboard disconnected. Studio reads it again when it returns.';
export const ramOnlyNote = 'Applied (RAM only): lost on reconnect or power cycle until it is saved to the keyboard.';
// Every Fn release on the keyboard makes the firmware run the 08 f2 save itself
// (unsolicited SAVE_END, claude-fn-save-* 2026-11-23); banks and layers are not saved.
export const driverRamOnlyNote = 'Applied (RAM only): lost on reconnect or power cycle unless saved; any Fn release on the keyboard also saves device settings and lighting.';
// MixEnter has its own save (08 c5); a Fn release did not keep it (claude-phys2-20261123t065213z).
const meRamOnlyNote = 'Applied (RAM only): lost on reconnect or power cycle until "Save MixEnter" saves it; a Fn release on the keyboard does not save MixEnter.';
// The sequence pages report saved steps only (claude-f-macro, claude-w-limits-*).
const macroStepsNote = 'The steps were sent once, but the keyboard cannot report unsaved macro steps; "Save Programming layer" saves them and then reads them back.';
const comboSavedNote = 'Combo writes save themselves: the keyboard wrote the slot to flash at once (there is nothing to save and no unsaved entry).';

function ramOnlyNoteFor(family: UnsavedFamily | null) {
  return family === 'driver' ? driverRamOnlyNote : family === 'me' ? meRamOnlyNote : ramOnlyNote;
}

// One entry per table a save command persists.
export type UnsavedFamily = 'm1' | 'm2' | 'm3' | 'p1' | 'p2' | 'p3' | 'driver' | 'me';
export type UnsavedEntry = { family: UnsavedFamily; changes: readonly string[] };
// Marks an unsaved entry whose operation was cut off: auto-save leaves that table to an explicit Save.
export const outcomeUnknownMark = 'outcome unknown';
const unsavedFamilyLabels: Record<UnsavedFamily, string> = {
  m1: 'Magnetic bank M1', m2: 'Magnetic bank M2', m3: 'Magnetic bank M3',
  p1: 'Programming layer 1', p2: 'Programming layer 2', p3: 'Programming layer 3',
  driver: 'Device settings and lighting (08 f2)', me: 'MixEnter',
};

// `text` is the one-line outcome; `detail` the full account (protocol detail, what was not done).
// `resolves`: an earlier alert note this one settles (removed from the alert list when shown).
export type LiveNote = { text: string; tone: 'status' | 'alert'; detail?: string; resolves?: LiveNote };

export type LiveState = {
  snapshot: LiveSnapshot | null;
  scene: LiveScene | null;
  previous: { record: MagneticRecord; snapshot: LiveSnapshot } | null;
  unsaved: readonly UnsavedEntry[];
  // Any object bound to the device the unsaved list belongs to (it outlives the
  // images across the UI Disconnect); null while the list is empty.
  unsavedDevice: object | null;
  // Bumped when the bound device disconnects or the UI Disconnect is pressed.
  // A task that started under another generation must not change anything.
  generation: number;
  // The steps of each macro this page session wrote and verified on the page,
  // keyed "<layer index>:<record index>", so a save can check them on the
  // sequence page. Bound to `macroDevice` like the unsaved list (kept by the UI
  // Disconnect, cleared by a HID disconnect or another keyboard).
  // The marker 'unconfirmed' stands for a macro write or clear on that record whose
  // outcome is unknown (unconfirmed, interrupted or in progress at the UI Disconnect).
  macroSteps: Readonly<Record<string, readonly J2w68MacroStep[] | 'unconfirmed'>>;
  macroDevice: object | null;
  // Self-saving writes (Combo, AirRate) in progress when the UI Disconnect was
  // pressed: they may already be saved. Not RAM edits, so not in `unsaved`; bound
  // to `unsavedDevice`, and dropped when their image is read again.
  selfSavedUnknown: readonly { image: J2w68ImageKey; text: string }[];
};

export const emptyLiveState: LiveState = {
  snapshot: null, scene: null, previous: null, unsaved: [], unsavedDevice: null, generation: 0, macroSteps: {}, macroDevice: null,
  selfSavedUnknown: [],
};

const macroKey = (layer: number, row: number, col: number) => `${layer}:${row * 15 + col}`;

// The steps this session wrote on a layer, by record index, for the keyboard `owner`.
export function knownMacroSteps(state: LiveState, layer: number, owner: object | undefined): J2w68KnownMacroSteps {
  if (!owner || !state.macroDevice || !isSameLiveDevice(state.macroDevice, owner)) return {};
  return Object.fromEntries(Object.entries(state.macroSteps)
    .filter(([key, steps]) => key.startsWith(`${layer}:`) && steps !== 'unconfirmed')
    .map(([key, steps]) => [Number(key.split(':')[1]), steps as readonly J2w68MacroStep[]]));
}

// Records of a layer whose last macro write or clear in this session has an unknown outcome.
export function unconfirmedMacroRecords(state: LiveState, layer: number, owner: object | undefined): number[] {
  if (!owner || !state.macroDevice || !isSameLiveDevice(state.macroDevice, owner)) return [];
  return Object.entries(state.macroSteps).filter(([key, steps]) => key.startsWith(`${layer}:`) && steps === 'unconfirmed')
    .map(([key]) => Number(key.split(':')[1]));
}

// KEY writes that can replace a macro: a macro write, a reset, and since a set
// over a macro record ends it (claude-x-keyover-20261123t144443z) every set.
const keySetKinds: readonly J2w68WriteRequest['kind'][] = ['key-remap', 'key-mouse', 'key-dks', 'key-dks-mouse', 'key-fn', 'key-media'];

// A macro write or clear (or a set over a known macro) that may have landed without a verified outcome.
export function forgetMacroSteps(state: LiveState, request: J2w68WriteRequest, owner: object): LiveState {
  if (request.kind === 'key-macro' || request.kind === 'key-reset') {
    return setMacroSteps(state, request.layer, request.row, request.col, 'unconfirmed', owner);
  }
  if (keySetKinds.includes(request.kind) && 'layer' in request && 'row' in request && 'col' in request &&
      state.macroSteps[macroKey(request.layer, request.row, request.col)] !== undefined) {
    return setMacroSteps(state, request.layer, request.row, request.col, 'unconfirmed', owner);
  }
  return state;
}

function setMacroSteps(state: LiveState, layer: number, row: number, col: number,
  steps: readonly J2w68MacroStep[] | 'unconfirmed' | null, owner: object): LiveState {
  const sameDevice = state.macroDevice === null || isSameLiveDevice(state.macroDevice, owner);
  const macroSteps: Record<string, readonly J2w68MacroStep[] | 'unconfirmed'> = { ...(sameDevice ? state.macroSteps : {}) };
  if (steps) macroSteps[macroKey(layer, row, col)] = steps;
  else delete macroSteps[macroKey(layer, row, col)];
  const empty = Object.keys(macroSteps).length === 0;
  return { ...state, macroSteps, macroDevice: empty ? null : sameDevice && state.macroDevice ? state.macroDevice : owner };
}

// Something on the keyboard is now RAM-only: list it under its save family.
function recordUnsaved(state: LiveState, family: UnsavedFamily | null, change: string, owner: object): LiveState {
  if (!family) return state;
  const sameDevice = state.unsavedDevice === null || isSameLiveDevice(state.unsavedDevice, owner);
  return {
    ...state,
    unsaved: markUnsaved(sameDevice ? state.unsaved : [], family, change),
    unsavedDevice: sameDevice && state.unsavedDevice ? state.unsavedDevice : owner,
  };
}

// A write that was sent, or may have been, and was not confirmed may have reached the keyboard's
// RAM. Its table is listed as "outcome unknown", which auto-save leaves to the Save button, so the
// uncertain data is not saved without the user's own Save, also after the re-read and later edits.
function recordUnknown(state: LiveState, family: UnsavedFamily | null, label: string, owner: object | null | undefined): LiveState {
  return owner ? recordUnsaved(state, family, `${label}: ${outcomeUnknownMark} (not confirmed)`, owner) : state;
}

// Images of another device: the list of this device's unsaved edits no longer applies to what is shown.
function resetUnsavedForDevice(current: LiveState, owner: object): LiveState {
  let state = current;
  if (state.macroDevice !== null && !isSameLiveDevice(state.macroDevice, owner)) state = { ...state, macroSteps: {}, macroDevice: null };
  if (state.unsavedDevice === null || isSameLiveDevice(state.unsavedDevice, owner)) return state;
  return { ...state, unsaved: [], unsavedDevice: null, selfSavedUnknown: [] };
}

// The unsaved list's device binding is released once nothing is listed.
function releaseUnsavedDevice(state: LiveState): LiveState {
  return state.unsaved.length || state.selfSavedUnknown.length ? state : { ...state, unsavedDevice: null };
}

// The table a verified write leaves unsaved; AirRate and Combo save themselves.
export function unsavedFamilyOf(request: J2w68WriteRequest): UnsavedFamily | null {
  switch (request.kind) {
    case 'mag': case 'mag-reset': return j2w68BankKey(request.bank);
    case 'key-remap': case 'key-mouse': case 'key-reset': case 'key-dks': case 'key-dks-mouse': case 'key-fn': case 'key-media':
    case 'key-macro': case 'key-lock':
      return j2w68ProgrammingKey(request.layer);
    case 'counter-strafe': return 'p3';
    case 'dev': case 'light': case 'mb': case 'mb-eq': case 'mc':
    case 'mt-static': case 'mt-breath': case 'mt-off': case 'mt-reset': case 'mt-mode': return 'driver';
    case 'me': case 'me-reset': case 'me-unify': case 'me-unify-reset': return 'me';
    case 'g24': case 'combo-trigger': case 'combo-command': case 'combo-reset': case 'combo-active': case 'combo-clear': return null;
  }
}

export function savedFamilyOf(request: J2w68SaveRequest): UnsavedFamily {
  switch (request.kind) {
    case 'key': return j2w68ProgrammingKey(request.layer);
    case 'mag': return j2w68BankKey(request.bank);
    case 'mix-enter': return 'me';
    case 'driver': return 'driver';
  }
}

export function markUnsaved(list: readonly UnsavedEntry[], family: UnsavedFamily | null, change: string): readonly UnsavedEntry[] {
  if (!family) return list;
  const existing = list.find(entry => entry.family === family);
  if (!existing) return [...list, { family, changes: [change] }];
  return list.map(entry => entry === existing ? { family, changes: [...entry.changes, change] } : entry);
}

export function clearUnsaved(list: readonly UnsavedEntry[], family: UnsavedFamily) {
  return list.filter(entry => entry.family !== family);
}

// Newer images of the same device replace older ones; the bank snapshot follows
// its bank (and its DEV_INIT) when the readback covers it.
export function adoptScene(current: LiveState, next: LiveScene, keepUnchanged = false): LiveState {
  const state = resetUnsavedForDevice(current, next);
  const scene = mergeLiveScene(state.scene, next, keepUnchanged);
  let snapshot = state.snapshot;
  const same = (a?: Uint8Array, b?: Uint8Array) => a === b || (!!a && !!b && a.length === b.length && a.every((v, i) => v === b[i]));
  if (snapshot) {
    const updated = snapshotFromScene(mergeLiveScene(sceneFromSnapshot(snapshot), next), snapshot.bank);
    const unchanged = updated && updated.crc === snapshot.crc && same(updated.rawBank, snapshot.rawBank) &&
      same(updated.configuration, snapshot.configuration);
    if (updated && !unchanged && isSameLiveDevice(updated, snapshot)) snapshot = updated;
  }
  // A fresh read of a self-saving page shows what an interrupted write left.
  const selfSavedUnknown = state.selfSavedUnknown.filter(entry => !next.images[entry.image]);
  // A save gives the bank a new token and leaves its bytes alone: "Restore previous" of the last
  // edit still refers to this bank, so it follows the snapshot. Any other change ends it, as before.
  const previous = state.previous && snapshot && state.snapshot && snapshot !== state.snapshot && state.previous.snapshot === state.snapshot
    && same(snapshot.rawBank, state.snapshot.rawBank) ? { ...state.previous, snapshot } : state.previous;
  const adopted = { ...state, scene, snapshot, previous, selfSavedUnknown };
  return selfSavedUnknown.length === state.selfSavedUnknown.length ? adopted : releaseUnsavedDevice(adopted);
}

// A full read ("Read keyboard": every bank and DEV_INIT): adopt the scene, then
// show a snapshot. With a snapshot already shown, the bank the user is viewing
// (`viewed`) stays: a snapshot of that bank is updated by adoptScene and keeps
// its restore handle, whether or not the bank is active; otherwise the viewed
// bank's snapshot is built from the scene. On the first read (no snapshot) the
// active bank's is adopted. A new snapshot is built from the scene the read
// returned so its device binding holds. No snapshot when the bank is unknown.
// `keepViewed`: an earlier full read of this keyboard is still in effect (an automatic read after an
// unconfirmed write dropped the viewed bank's snapshot): keep the bank being viewed.
// `keepUnchanged`: an automatic read (see mergeLiveScene).
export function adoptFullRead(current: LiveState, scene: LiveScene, viewed?: J2w68Bank, keepViewed = false, keepUnchanged = false): LiveState {
  const state = adoptScene(current, scene, keepUnchanged);
  const dev = scene.images.dev;
  const active = dev ? dev[11] : undefined;
  const bank = (current.snapshot || keepViewed) && viewed !== undefined ? viewed
    : active !== undefined && active <= 2 ? (active + 1) as J2w68Bank : undefined;
  if (bank === undefined) return state;
  if (state.snapshot?.bank === bank && isSameLiveDevice(state.snapshot, scene)) return state;
  const snapshot = snapshotFromScene(scene, bank);
  return snapshot ? adoptSnapshot(state, snapshot) : state;
}

export function adoptSnapshot(current: LiveState, snapshot: LiveSnapshot): LiveState {
  // A snapshot of another device starts over, including the unsaved list.
  const state = resetUnsavedForDevice(current, snapshot);
  const sameDevice = !state.scene || isSameLiveDevice(state.scene, snapshot);
  return {
    ...state, snapshot, previous: null,
    scene: mergeLiveScene(sameDevice ? state.scene : null, sceneFromSnapshot(snapshot)),
  };
}

// An unconfirmed or interrupted transaction may have changed these images:
// they can no longer serve as a base until they are read again.
export function forget(state: LiveState, keys: readonly J2w68ImageKey[]): LiveState {
  const snapshotLost = state.snapshot !== null && keys.includes(j2w68BankKey(state.snapshot.bank - 1));
  // The snapshot's DEV_INIT is a shown image too: drop it with the scene's.
  let snapshot = snapshotLost ? null : state.snapshot;
  if (snapshot?.configuration && keys.includes('dev')) snapshot = snapshotWithoutConfiguration(snapshot);
  return {
    ...state,
    scene: forgetLiveImages(state.scene, keys),
    snapshot,
    previous: snapshot === state.snapshot ? state.previous : null,
  };
}

// The keyboard re-enumerated or was unplugged: its RAM edits are gone, whether
// or not any image of it is still shown.
export function hidDisconnected(state: LiveState, event: Event): LiveState {
  const bound = isBoundLiveDevice(state.scene, event) || isBoundLiveDevice(state.snapshot, event) ||
    isBoundLiveDevice(state.unsavedDevice, event) || isBoundLiveDevice(state.macroDevice, event);
  return bound ? { ...emptyLiveState, generation: state.generation + 1 } : state;
}

// A write or save in progress when the UI Disconnect was pressed: its result
// callback will not run, so its families are listed with an unknown outcome.
// `macro` names the record of a macro write or clear, whose steps become unknown;
// `selfSaving` the page of a self-saving write (Combo, AirRate), which may already be saved.
export type InFlightTask = {
  families: readonly UnsavedFamily[]; label: string; owner: object; macro?: { layer: number; row: number; col: number };
  // A run (profile apply, restore) may write several macro records.
  macros?: readonly { layer: number; row: number; col: number }[];
  selfSaving?: J2w68ImageKey;
  // A save action (or a run with one): its frame may have landed, so the table may already be saved.
  saving?: true;
  // Calibration and the reboot actions: the keyboard restarts, and its return is read by itself
  // (a WebHID connect), so an image they drop does not call for a read right away.
  noReread?: true;
};

// The UI's own Disconnect: images go, but the keyboard still holds its RAM edits.
export function sessionDisconnected(state: LiveState, inFlight: InFlightTask | null = null): LiveState {
  let next: LiveState = {
    ...emptyLiveState, unsaved: state.unsaved, unsavedDevice: state.unsavedDevice, generation: state.generation + 1,
    macroSteps: state.macroSteps, macroDevice: state.macroDevice, selfSavedUnknown: state.selfSavedUnknown,
  };
  for (const macro of [...(inFlight?.macro ? [inFlight.macro] : []), ...(inFlight?.macros ?? [])]) {
    next = setMacroSteps(next, macro.layer, macro.row, macro.col, 'unconfirmed', inFlight!.owner);
  }
  if (inFlight?.selfSaving) {
    const sameDevice = next.unsavedDevice === null || isSameLiveDevice(next.unsavedDevice, inFlight.owner);
    next = {
      ...next, unsaved: sameDevice ? next.unsaved : [], unsavedDevice: sameDevice && next.unsavedDevice ? next.unsavedDevice : inFlight.owner,
      selfSavedUnknown: [...(sameDevice ? next.selfSavedUnknown : []), { image: inFlight.selfSaving,
        text: `${inFlight.label}: outcome unknown (Disconnect was pressed while it was in progress). It saves itself, so it may already be saved; read the keyboard again` }],
    };
  }
  for (const family of inFlight?.families ?? []) {
    next = recordUnsaved(next, family, `${inFlight!.label}: ${outcomeUnknownMark} (Disconnect was pressed while it was in progress; read the keyboard again)`, inFlight!.owner);
  }
  return next;
}

// The shown image a write is verified against.
export function writeBase(state: LiveState, request: J2w68WriteRequest, target: J2w68ImageKey) {
  if ((request.kind === 'mag' || request.kind === 'mag-reset') && state.snapshot?.bank === request.bank + 1) return state.snapshot.rawBank;
  return state.scene?.images[target];
}

// A choice made in a control that shows a device value (a select or a raw
// field). It holds only while the image it was made on is still the one shown:
// a re-read or a verified write replaces the image, and the control returns to
// the device's current value. A select whose own default outlived a read showed
// preset FPS (22) while the keyboard's active preset was Normal (2), and the
// first coverage round re-applied 22 as "the original"
// (claude-studio-coverage-20261123t083955z, docs/PROTOCOL.md#studio-hardware-rounds).
export type DevicePick = { readonly page: Uint8Array | undefined; readonly value: number } | null;

export function pickedOrDevice(pick: DevicePick, page: Uint8Array | undefined, device: number,
  offered?: readonly number[], fallback = NaN) {
  if (pick && pick.page === page && !Number.isNaN(pick.value)) return pick.value;
  return offered === undefined || offered.includes(device) ? device : fallback;
}

// The backlight presets Studio offers (EQ, every non-EQ preset, and NONE,
// Associate and DARK, which change only the active preset byte; claude-x-gaps)
// and the preset its select shows: the active one from page 0x06 byte 0.
export const backlightModeOnlyPresets: readonly number[] = [J2W68_MB_MODE.NONE, J2W68_MB_MODE.ASSOCIATE, J2W68_MB_MODE.DARK];
export const backlightPresetModes: readonly number[] = [J2W68_MB_MODE.EQ, ...J2W68_MB_LIGHTS.map(({ mode }) => mode), ...backlightModeOnlyPresets];
export function shownBacklightPreset(pick: DevicePick, mb: Uint8Array | undefined) {
  return pickedOrDevice(pick, mb, mb ? decodeJ2w68MixButtom(mb).mode : NaN, backlightPresetModes, J2W68_MB_MODE.FPS);
}

// The MixCircle modes with a record (all 13 mapped natively, claude-x-gaps2),
// the modes 0, 14 and 15 that store only the mode byte, and the mode the select
// shows: the active one from page 0x09 byte 0 when it is offered.
export const measuredMixCircleModes: readonly number[] = J2W68_MC_LIGHTS
  .filter(({ name }) => J2W68_MC_STORED_FIELDS[name]).map(({ mode }) => mode);
export const mixCircleModeOnlyModes: readonly number[] = J2W68_MC_MODE_ONLY_MODES;
export const offeredMixCircleModes: readonly number[] = [...measuredMixCircleModes, ...mixCircleModeOnlyModes];
export function shownMixCircleMode(pick: DevicePick, mc: Uint8Array | undefined) {
  return pickedOrDevice(pick, mc, mc ? decodeJ2w68MixCircle(mc).mode : NaN, offeredMixCircleModes, measuredMixCircleModes[0]);
}

// The shown images a save requires, or the missing keys.
export function saveBase(state: LiveState, request: J2w68SaveRequest): { base: J2w68Images; missing: J2w68ImageKey[] } {
  const images = state.scene?.images ?? {};
  const keys: readonly J2w68ImageKey[] = request.kind === 'driver' ? J2W68_DRIVER_SAVE_KEYS
    : request.kind === 'mix-enter' ? ['me'] : [savedFamilyOf(request) as J2w68ImageKey];
  const base: J2w68Images = {};
  for (const key of keys) {
    const bytes = request.kind === 'mag' && state.snapshot?.bank === request.bank + 1 ? state.snapshot.rawBank : images[key];
    if (bytes) base[key] = bytes;
  }
  return { base, missing: keys.filter(key => !base[key]) };
}

export function isPreSendFailure(failure: unknown) {
  return failure instanceof J2w68StaleError || failure instanceof J2w68FirmwareError || failure instanceof RangeError;
}

function message(failure: unknown) {
  return failure instanceof Error ? failure.message : String(failure);
}

// After a generic write. `reads` are the images the transaction read.
export function afterWrite(
  state: LiveState, request: J2w68WriteRequest, result: J2w68WriteResult, label: string, reads: readonly J2w68ImageKey[],
): { state: LiveState; note: LiveNote } {
  if (result.outcome === 'unchanged') {
    return { state, note: { tone: 'status', text: `${label} · already set, nothing sent`,
      detail: `${label}: the keyboard already holds this value; no settings frame was sent.` } };
  }
  if (result.outcome === 'unconfirmed') {
    // The written record's steps are no longer known.
    const next = recordUnknown(forgetMacroSteps(state, request, result.before), unsavedFamilyOf(request), label, result.before);
    return {
      state: forget(next, reads),
      note: { tone: 'alert', text: `${label} was not confirmed: ${result.problems.join(' ')} Read the keyboard again.`,
        detail: `${label} was not confirmed. ${result.problems.join(' ')} The keyboard may have changed: read it again before another write. Nothing was retried or restored.` },
    };
  }
  let next = result.after ? adoptScene(state, result.after) : state;
  // Sent, and nothing readable can confirm it (EQ): listed as "outcome unknown" like an unconfirmed
  // write, so auto-save leaves the table to the Save button.
  if (result.outcome === 'sent-unverifiable') next = recordUnknown(next, unsavedFamilyOf(request), label, result.before);
  else if (result.persistence !== 'self-saved') next = recordUnsaved(next, unsavedFamilyOf(request), label, result.before);
  const ramNote = ramOnlyNoteFor(unsavedFamilyOf(request));
  if (request.kind === 'key-macro' && result.outcome === 'applied-steps-unverified') {
    next = setMacroSteps(next, request.layer, request.row, request.col, request.steps, result.before);
    return { state: next, note: { tone: 'status', text: `${label} · applied in RAM; steps are checked when the layer is saved`,
      detail: `${label}: the page was verified by complete readback (macro mode, ${request.steps.length} steps, playback flags, repeat gap, layer step total and six firmware RAM-address words). ${macroStepsNote} ${ramNote}` } };
  }
  // A reset, or a set (which ends a macro), leaves no macro steps on the record.
  if ((request.kind === 'key-reset' || keySetKinds.includes(request.kind)) && result.outcome === 'applied' && 'row' in request &&
      'layer' in request && 'col' in request) {
    next = setMacroSteps(next, request.layer, request.row, request.col, null, result.before);
  }
  if (result.outcome === 'sent-unverifiable') {
    return { state: next, note: { tone: 'alert', text: `${label}: sent, but not confirmed (the keyboard cannot report it)`,
      detail: `${label}: sent once, but no readable field can confirm it. The readback is unchanged as expected; EQ gains cannot be read back or restored. ${ramNote}` } };
  }
  const isCombo = request.kind.startsWith('combo-');
  const text = result.persistence === 'self-saved'
    ? `${label} · saved by the keyboard`
    : result.persistence === 'unknown'
      ? `${label} · applied; the keyboard did not report saving it`
      : `${label} · applied in RAM`;
  const detail = result.persistence === 'self-saved'
    ? `${label}: applied and verified. ${isCombo ? comboSavedNote : 'G24_SET is self-saving: the keyboard saved it itself.'}`
    : result.persistence === 'unknown'
      ? `${label}: applied and verified, but the keyboard did not report its self-save; persistence is unknown.`
      : `${label}: verified by complete readback.${request.kind === 'mb-eq' ? ' The EQ gains cannot be read back and were not checked.' : ''} ${ramNote}`;
  return { state: next, note: { tone: 'status', text, detail } };
}

const recordName = (index: number) => `row ${Math.floor(index / 15)}, column ${index % 15}`;

// `unconfirmed`: records of the saved layer whose last macro write or clear in this
// session has an unknown outcome.
export function stepCheckNote(steps: J2w68StepCheck | undefined, unconfirmed: readonly number[] = []) {
  if (!steps) return '';
  const lost = unconfirmed.length
    ? ` A macro write on ${unconfirmed.map(recordName).join(' and ')} was not confirmed in this page session, so its steps are unknown.` : '';
  switch (steps.check) {
    case 'none': return '';
    case 'verified': return ` Macro steps verified on the sequence page for all ${steps.records} macro(s) (${steps.reads} reads).`;
    case 'partly-verified': return ` Macro steps verified for ${steps.known} of ${steps.records} macro(s); the others could not be compared.${lost || ' They were not written in this page session.'}`;
    case 'not-verified':
      if (steps.reason === 'layout') return ' Macro steps not verified: the page total disagrees with its macro records, so the sequence layout is unknown.';
      if (steps.reason === 'save-unconfirmed') return ' Macro steps not verified, because the save itself was not confirmed.';
      return ` Macro steps not verified: their steps are unknown to this page session.${lost || ` It did not write the ${steps.records} macro(s) on this layer.`}`;
    case 'failed':
      if (steps.reason === 'count-mismatch') return ' Macro steps not verified: the saved page reports a step count other than the one this page session wrote.';
      return ' Macro steps could not be verified on the sequence page.';
  }
}

// A write or save that threw. A pre-send failure changes nothing.
// `unknown`: the table a write that failed after its pre-send checks may have changed.
export function afterFailure(state: LiveState, failure: unknown, label: string, reads: readonly J2w68ImageKey[],
  unknown?: { family: UnsavedFamily | null; owner: object | null | undefined }): { state: LiveState; error: string } {
  if (isPreSendFailure(failure)) return { state, error: message(failure) };
  return {
    state: forget(unknown ? recordUnknown(state, unknown.family, label, unknown.owner) : state, reads),
    error: `${label} did not complete: ${message(failure)} Read the keyboard again before another write.`,
  };
}

export function afterSave(state: LiveState, request: J2w68SaveRequest, result: J2w68SaveResult, label: string,
  reads: readonly J2w68ImageKey[]): { state: LiveState; note: LiveNote } {
  const lost = request.kind === 'key' ? unconfirmedMacroRecords(state, request.layer, result.before) : [];
  if (result.outcome === 'unconfirmed') {
    return {
      state: forget(state, reads),
      note: { tone: 'alert', text: `${label} was not confirmed: ${result.problems.join(' ')} Read the keyboard again.`,
        detail: `${label}: the save was sent once but was not confirmed. ${result.problems.join(' ')}${stepCheckNote(result.steps, lost)} Read the keyboard again. The save was not resent.` },
    };
  }
  const steps = stepCheckNote(result.steps, lost);
  let next = result.after ? adoptScene(state, result.after) : state;
  const token = result.token === null ? '' : ` New token 0x${result.token.toString(16).padStart(8, '0')}.`;
  const basis = result.token === null
    ? ' 08 f2 carries no token, so the result rests on SAVE_END alone.'
    : result.restsOnSaveEnd ? ' The content and token are unchanged, so the result rests on SAVE_END alone.' : '';
  if (result.outcome === 'saved') {
    // Only entries of the device that was saved; an empty list stays empty.
    if (next.unsavedDevice && isSameLiveDevice(next.unsavedDevice, result.before)) {
      const unsaved = clearUnsaved(next.unsaved, savedFamilyOf(request));
      next = releaseUnsavedDevice({ ...next, unsaved });
    }
    return { state: next, note: { tone: 'status', text: `${label} · saved to keyboard`,
      detail: `${label}: saved to keyboard (SAVE_END received, readback as expected).${token}${basis}${steps}` } };
  }
  return { state: next, note: { tone: 'alert', text: `${label} · saved, but not confirmed by the keyboard`,
    detail: `${label}: the keyboard did not answer with SAVE_END in time, so persistence is unknown. The save was not resent; the readback was otherwise as expected.${token}${steps}` } };
}

// A single magnetic record edit (applyOwnedSu68Edit).
export function afterMagneticEdit(state: LiveState, outcome: {
  result: J2w68WriteResult; snapshot: LiveSnapshot | null; original: MagneticRecord;
}, bank: number, where: string, restoring: boolean): { state: LiveState; note: LiveNote } {
  const { result, snapshot, original } = outcome;
  const reads: J2w68ImageKey[] = ['dev', 'm1', 'm2', 'm3'];
  if (result.outcome === 'unchanged') {
    return { state, note: { tone: 'status', text: `${where} · already set, nothing sent`,
      detail: `${where}: the keyboard already holds this record; no settings frame was sent.` } };
  }
  if (result.outcome !== 'applied' || !snapshot) {
    return {
      state: forget(result.outcome === 'unconfirmed' ? recordUnknown(state, j2w68BankKey(bank - 1), where, result.before) : state, reads),
      note: { tone: 'alert', text: `The ${where} edit was not confirmed. ${result.problems.join(' ')} Read the bank again.`,
        detail: `The ${where} edit was not confirmed. ${result.problems.join(' ')} Read the bank again before another write. Nothing was retried or restored.` },
    };
  }
  let next = result.after ? adoptScene(state, result.after) : state;
  next = recordUnsaved({ ...next, snapshot, previous: restoring ? null : { record: original, snapshot } },
    j2w68BankKey(bank - 1), where, result.before);
  return { state: next, note: { tone: 'status', text: `${where} · applied in RAM`,
    detail: `${where}: verified against all three banks and DEV_INIT. ${ramOnlyNote}` } };
}

// A batch of one-record writes on one handle (per-key lighting), each its own
// verified transaction, stopped at the first result that is not applied or
// unchanged or at the first refusal. Every result that ran is adopted like a
// single write; `failure` is what stopped the session, if anything.
export type WriteBatchStep = { request: J2w68WriteRequest; label: string };
export function afterWriteBatch(
  state: LiveState, steps: readonly WriteBatchStep[], { results, failure }: { results: readonly J2w68WriteResult[]; failure?: unknown },
  label: string, owner?: object,
): { state: LiveState; note: LiveNote } {
  let next = state;
  let last: LiveNote | null = null;
  for (const [i, result] of results.entries()) {
    const outcome = afterWrite(next, steps[i].request, result, steps[i].label, j2w68WriteTarget(steps[i].request).reads);
    next = outcome.state;
    last = outcome.note;
  }
  const applied = results.filter(result => result.outcome === 'applied').length;
  const unchanged = results.filter(result => result.outcome === 'unchanged').length;
  const stoppedAt = results.findIndex(result => result.outcome !== 'applied' && result.outcome !== 'unchanged');
  const counts = `${applied} of ${steps.length} key(s) verified by complete readback, ${unchanged} already held it (no frame sent)`;
  const family = steps[0] ? unsavedFamilyOf(steps[0].request) : null;
  const ram = applied ? ` ${ramOnlyNoteFor(family)}` : '';
  if (stoppedAt >= 0) {
    const rest = steps.length - stoppedAt - 1;
    return { state: next, note: { tone: 'alert', text: `${label} did not complete at key ${stoppedAt + 1} of ${steps.length}: ${last?.text ?? steps[stoppedAt].label}`,
      detail: `${label}: ${counts}; stopped: ${last?.detail ?? last?.text ?? steps[stoppedAt].label}${rest ? ` ${rest} key(s) were not attempted.` : ''}${ram}` } };
  }
  if (failure !== undefined) {
    const index = results.length;
    if (index < steps.length) {
      // That step threw before its frame was sent (a refusal, or the pre-read failed).
      const outcome = afterFailure(next, failure, steps[index].label, j2w68WriteTarget(steps[index].request).reads,
        { family: unsavedFamilyOf(steps[index].request), owner: owner ?? next.unsavedDevice });
      const rest = steps.length - index - 1;
      return { state: outcome.state, note: { tone: 'alert', text: `${label} did not complete: stopped before ${steps[index].label}: ${outcome.error}`,
        detail: `${label}: ${counts}; stopped before ${steps[index].label}: ${outcome.error}${rest ? ` ${rest} more key(s) were not attempted.` : ''}${ram}` } };
    }
    const reads = steps[0] ? j2w68WriteTarget(steps[0].request).reads : [];
    return { state: forget(next, reads), note: { tone: 'alert', text: `${label} did not complete: the session failed (${message(failure)}). Read the keyboard again.`,
      detail: `${label}: ${counts}; the session then failed (${message(failure)}); read the keyboard again.${ram}` } };
  }
  return { state: next, note: { tone: 'status', text: `${label} · ${applied} of ${steps.length} key(s) applied, ${unchanged} already set`,
    detail: `${label}: ${counts}.${ram}` } };
}

// A finished magnetic batch. A batch in which every record was skipped changed
// nothing and adopts nothing (its snapshot is the possibly older baseline).
export function afterBatch(state: LiveState, result: { snapshot: LiveSnapshot; applied: readonly unknown[] }, label: string, bank: number) {
  if (result.applied.length === 0) return { state };
  const next = adoptSnapshot(state, result.snapshot);
  return { state: recordUnsaved(next, j2w68BankKey(bank - 1), `${label} (${result.applied.length} record(s))`, result.snapshot) };
}

// A batch that stopped: verified records stay RAM-only edits; the rest is forgotten.
export function afterBatchFailure(state: LiveState, failure: unknown, label: string, bank: number, owner?: object) {
  let next = state;
  const stopped = failure as { applied?: readonly unknown[]; baseline?: object };
  if (stopped?.applied?.length && stopped.baseline) {
    next = recordUnsaved(next, j2w68BankKey(bank - 1), `${label} (${stopped.applied.length} record(s), then stopped)`, stopped.baseline);
  }
  return afterFailure(next, failure, label, ['dev', 'm1', 'm2', 'm3'], { family: j2w68BankKey(bank - 1), owner: stopped?.baseline ?? owner });
}

// ---------------------------------------------------------------------------
// FPS Enhance and the performance mode: a DEV frame that changes fps_enhance or
// pfm_mode saves DEV_INIT and reboots the keyboard (claude-y-fps-20261123t074257z,
// claude-y-pfm-20261123t171153z). Every other unsaved RAM edit is discarded.
// pfm_mode is offered only as 0 (Beast) and 1 (Eye); 2 (Balance) made the wired
// SU68 drop off USB after every boot and 3 (Energy) was never tried.

// MMPanel's names for pfm_mode (PFM_TextConverter); only 0 and 1 are offered.
export const pfmModeNames: Readonly<Record<number, string>> = { 0: 'Beast', 1: 'Eye', 2: 'Balance', 3: 'Energy' };
export const pfmModeLabel = (value: number) => `${pfmModeNames[value] ?? 'unknown'} (${value})`;

const rebootSettings: Record<J2w68RebootDevField, { name: string; raw: string; value: (value: number) => string }> = {
  fpsEnhance: { name: 'FPS Enhance', raw: 'fps_enhance', value: value => String(value) },
  pfmMode: { name: 'Performance mode', raw: 'pfm_mode', value: pfmModeLabel },
};

// "FPS Enhance 0", "Performance mode Beast (0)": the task label of a reboot setting.
export function rebootSettingLabel(field: J2w68RebootDevField, value: number) {
  const setting = rebootSettings[field];
  return `${setting.name} ${setting.value(value)}`;
}

// What the confirmation must say before the frame is sent: the DEV_INIT that will
// be saved (the shown image, only that field changed) and every unsaved entry of
// this keyboard, all of which the reboot discards (DEV changes in the 08 f2 entry
// are saved with DEV_INIT).
export function rebootConfirmation(state: LiveState, field: J2w68RebootDevField, value: 0 | 1) {
  const setting = rebootSettings[field];
  const index = J2W68_DEV_CFG_FIELDS.indexOf(field);
  const dev = state.scene?.images.dev;
  const owner = state.snapshot ?? state.scene;
  const ownList = owner && state.unsavedDevice && isSameLiveDevice(state.unsavedDevice, owner) ? state.unsaved : [];
  const lost = ownList.map(entry => `${unsavedFamilyLabels[entry.family]}: ${entry.changes.join('; ')}`);
  const unknown = owner && state.unsavedDevice && isSameLiveDevice(state.unsavedDevice, owner) ? state.selfSavedUnknown.map(entry => entry.text) : [];
  const fields = dev ? J2W68_DEV_CFG_FIELDS.slice(0, 13).map((name, i) => i === index ? `${name} ${dev[i]} → ${value}` : `${name} ${dev[i]}`).join(', ') : '';
  const text = !dev ? 'Read device settings first.' : [
    `Setting ${setting.name} to ${setting.value(value)} sends one DEV frame that makes the keyboard save its DEV_INIT and reboot.`,
    `The DEV_INIT shown here is saved as it is, with only ${setting.raw} changed: ${fields}.`,
    ...(field === 'pfmMode' ? ['The physical effect of the performance mode is not measured; Balance (2) and Energy (3) are never sent.'] : []),
    lost.length
      ? `The reboot discards every unsaved RAM edit on this keyboard, including these ${lost.length} unsaved entr${lost.length === 1 ? 'y' : 'ies'} of this page session (device-setting changes among them are saved with DEV_INIT; lighting and MixTop changes are lost unless a Fn press already saved them):`
      : 'The reboot discards every unsaved RAM edit on this keyboard. This page session lists none, but edits made before this page was loaded or by another tool are discarded too.',
  ].join(' ');
  return { text, lost, unknown, changes: dev ? dev[index] !== value : false };
}

// The keyboard rebooted (an expected disconnect after a reboot frame): like a
// restart, every image, the snapshot and the unsaved list are gone. The
// generation is kept, so the reboot task itself still reports its outcome.
export function rebootedState(state: LiveState): LiveState {
  return { ...emptyLiveState, generation: state.generation };
}

export function afterDevReboot(state: LiveState, result: J2w68DevRebootResult, value: 0 | 1): { state: LiveState; note: LiveNote } {
  const setting = rebootSettings[result.field];
  const label = rebootSettingLabel(result.field, value);
  if (result.outcome === 'unchanged') {
    return { state, note: { tone: 'status', text: `${label} · already set, nothing sent`,
      detail: `${setting.name} is already ${setting.value(value)}; no settings frame was sent and the keyboard did not reboot.` } };
  }
  if (result.outcome === 'applied') {
    const next = adoptScene(rebootedState(state), result.after!);
    return { state: next, note: { tone: 'status', text: `${label} · saved; keyboard rebooted, other unsaved edits discarded`,
      detail: `${label}: the keyboard saved DEV_INIT and rebooted; after it reconnected, DEV_INIT read back exactly as sent (firmware ${result.after!.firmware}). Every other unsaved edit was discarded by the reboot; read the keyboard again before another write.` } };
  }
  if (result.disconnected) {
    return { state: rebootedState(state), note: { tone: 'alert', text: `${label} was not confirmed: ${result.problems.join(' ')} Read the keyboard again.`,
      detail: `${label} was not confirmed. ${result.problems.join(' ')} The frame was sent once and the keyboard left the bus, so its unsaved RAM edits are gone. Nothing was retried; read the keyboard again.` } };
  }
  return { state: forget(state, ['dev']), note: { tone: 'alert', text: `${label} was not confirmed: ${result.problems.join(' ')} Read the keyboard again.`,
    detail: `${label} was not confirmed. ${result.problems.join(' ')} The frame was sent once; the keyboard may still reboot or may hold a changed DEV_INIT in RAM. Nothing was retried; read the keyboard again before another write.` } };
}

// ---------------------------------------------------------------------------
// Manual calibration (`08 30 01`, the key stream, `08 30 02`; the keyboard saves
// page 0x18 and re-enumerates, which discards every unsaved RAM edit).

export const calibrationInterruptedNote = 'Calibration may still be running on the keyboard; reconnect and finish or calibrate again.';
// The UI Disconnect after the end frame, while the keyboard restarts.
export const calibrationEndUnknownNote = 'Calibration: the end frame was sent, then Studio disconnected; the outcome is unknown. Read the keyboard again.';

// The UI Disconnect during an operation (a write, a save, a run, a reboot action): its outcome is
// unknown. The unsaved list carries the same mark; this alert also shows on the connect screen.
// An operation cut off by the UI Disconnect, or (`unplugged`) by the keyboard leaving the bus.
export function disconnectedFlightNote(flight: InFlightTask, unplugged = false): LiveNote {
  const saves = flight.selfSaving ? ' It saves itself, so it may already be saved.' : flight.saving ? ' It may already be saved.' : '';
  return unplugged
    ? { tone: 'alert', text: `${flight.label}: outcome unknown (the keyboard disconnected while it was in progress).${saves} Unsaved RAM edits on it are gone, except device settings and lighting saved by a Fn release; the next read shows what it holds.` }
    : { tone: 'alert', text: `${flight.label}: outcome unknown (Disconnect was pressed while it was in progress).${saves} Read this keyboard again before using another one.` };
}

export function calibrationConfirmation(state: LiveState) {
  const owner = state.snapshot ?? state.scene;
  const own = owner && state.unsavedDevice && isSameLiveDevice(state.unsavedDevice, owner);
  const lost = own ? state.unsaved.map(entry => `${unsavedFamilyLabels[entry.family]}: ${entry.changes.join('; ')}`) : [];
  const unknown = own ? state.selfSavedUnknown.map(entry => entry.text) : [];
  return { lost, unknown };
}

export const calibrationSentNote = 'Calibration sent; the keyboard restarted. The next read of the keyboard checks it.';

// After the run Studio has no keyboard: the session is cleared as on a disconnect
// (the restart discarded the RAM edits anyway), and the next read of page 0x18 (by
// itself when the keyboard returns, or Read keyboard with ?autoread=0) is checked
// against the run (verifyJ2w68CalibrationRun). The check is for information only.
export function afterCalibration(state: LiveState, result: J2w68CalibrationResult): { state: LiveState; note: LiveNote } {
  const keys = `${result.keys.length} of 68 keys pressed`;
  const partial = result.keys.length < 68 ? ` With ${keys}, the read can show the page but cannot verify it.` : '';
  if (result.outcome === 'sent-restarted') {
    return { state: rebootedState(state), note: { tone: 'status', text: calibrationSentNote,
      detail: `Calibration (${keys}): both frames were sent once and the keyboard left the bus, as when it saves page 0x18 and restarts. Studio reads the returning keyboard when it appears (with ?autoread=0, on Read keyboard) and checks page 0x18 against this run's key minima. The check is for information only: no property of the returning keyboard identifies it, so a different SU68 shows as not matching. The restart discarded the unsaved RAM edits, unless the Fn press during calibration saved device settings and lighting first (an ordinary Fn release does; during calibration the captures show no SAVE_END, and whether it saves is not measured).${partial}` } };
  }
  const problems = result.problems.join(' ');
  if (result.startFailed) {
    // The start frame may be on the keyboard: nothing shown can be trusted until a fresh read.
    // Cleared as on the UI Disconnect: the unsaved list stays (the keyboard did not restart).
    return { state: sessionDisconnected(state), note: { tone: 'alert', text: `Calibration was not confirmed: ${problems}`,
      detail: `Calibration was not confirmed. Sending the start frame (08 30 01) failed, so it may or may not have reached the keyboard. Nothing was retried and the end frame was not sent. Studio cleared the keyboard state it showed: read the keyboard first; if it is calibrating, Calibrate again and Finish.` } };
  }
  if (result.disconnected) {
    return { state: rebootedState(state), note: { tone: 'alert', text: `Calibration was not confirmed: ${problems} The next read of the keyboard checks it.`,
      detail: `Calibration (${keys}) was not confirmed. ${problems} Both frames were sent once and the keyboard left the bus, so its unsaved RAM edits are gone. Nothing was retried; the next read (with automatic reads on, by itself when the keyboard returns within 10 s of the end frame) checks page 0x18 against this run.${partial}` } };
  }
  return { state: forget(state, ['dev', 'cal']), note: { tone: 'alert', text: `Calibration was not confirmed: ${problems} ${calibrationInterruptedNote}`,
    detail: `Calibration (${keys}) was not confirmed. ${problems} The end frame was sent once; the keyboard may still be calibrating. Nothing was retried. With automatic reads on, if it leaves the bus and returns within 10 s of the end frame, Studio reads it by itself; the next read of it, automatic or Read keyboard, checks page 0x18 against this run.` } };
}

// ---------------------------------------------------------------------------
// A planned run of verified writes and saves (profile apply, restore, cleaning
// stale macro words; web/src/restorePlan.ts). Each result is adopted like a
// single write or save; the run stopped at the first step that was not confirmed.

// The images a save reads (and that an unconfirmed save forgets).
export function saveReads(request: J2w68SaveRequest): J2w68ImageKey[] {
  return request.kind === 'key' ? ['dev', j2w68ProgrammingKey(request.layer)]
    : request.kind === 'mag' ? ['dev', 'm1', 'm2', 'm3'] : request.kind === 'mix-enter' ? ['me'] : [...J2W68_DRIVER_SAVE_KEYS];
}

const stepReads = (step: J2w68RunStep) => step.kind === 'write' ? j2w68WriteTarget(step.request).reads : saveReads(step.request);

export function afterRun(
  state: LiveState, plan: { steps: readonly (J2w68RunStep & { label: string })[] },
  { results, failure }: { results: readonly J2w68RunResult[]; failure?: unknown }, label: string, owner?: object,
): { state: LiveState; note: LiveNote } {
  const steps = plan.steps;
  let next = state;
  let last: LiveNote | null = null;
  // A step that threw after its pre-send checks may have sent its frame (an unconfirmed result is
  // listed by afterWrite).
  const unknown = (current: LiveState, step: J2w68RunStep & { label: string }, device: object | null | undefined) =>
    step.kind === 'write' ? recordUnknown(current, unsavedFamilyOf(step.request), step.label, device) : current;
  results.forEach((entry, i) => {
    const step = steps[i];
    const outcome = entry.kind === 'write' && step.kind === 'write'
      ? afterWrite(next, step.request, entry.result, step.label, stepReads(step))
      : entry.kind === 'save' && step.kind === 'save' ? afterSave(next, step.request, entry.result, step.label, stepReads(step)) : null;
    if (!outcome) return;
    next = outcome.state;
    last = outcome.note;
  });
  const total = steps.length;
  const confirmed = results.filter(isJ2w68RunStepConfirmed).length;
  const written = results.filter(entry => entry.kind === 'write' && entry.result.outcome !== 'unchanged').length;
  const held = results.filter(entry => entry.kind === 'write' && entry.result.outcome === 'unchanged').length;
  const saved = results.filter(entry => entry.kind === 'save' && entry.result.outcome === 'saved').length;
  const counts = `${confirmed} of ${total} step(s) confirmed (${written} written and verified, ${held} already held the value and sent nothing, ${saved} saved)`;
  const pending = next.unsaved.length ? ' Tables listed under "Unsaved" are RAM only until saved.' : '';
  const stoppedAt = results.findIndex(entry => !isJ2w68RunStepConfirmed(entry));
  if (stoppedAt >= 0) {
    const rest = total - stoppedAt - 1;
    return { state: next, note: { tone: 'alert', text: `${label} did not complete (${confirmed} of ${total} step(s) confirmed), stopped at step ${stoppedAt + 1}: ${(last as LiveNote | null)?.text ?? ''}`,
      detail: `${label}: ${counts}; stopped at step ${stoppedAt + 1} (${steps[stoppedAt].label}): ${(last as LiveNote | null)?.detail ?? (last as LiveNote | null)?.text ?? ''}${rest ? ` ${rest} step(s) were not attempted.` : ''} Nothing was retried or rolled back; read the keyboard again before planning again.${pending}` } };
  }
  if (failure !== undefined) {
    const index = results.length;
    if (index < total) {
      const step = steps[index];
      // That step threw: before its frame (a refusal, a stale image) or while it ran.
      let outcome = afterFailure(next, failure, step.label, stepReads(step));
      if (!isPreSendFailure(failure) && step.kind === 'write') {
        outcome = { ...outcome, state: unknown(forgetMacroSteps(outcome.state, step.request, state.unsavedDevice ?? {}), step, owner ?? state.unsavedDevice) };
      }
      const rest = total - index - 1;
      return { state: outcome.state, note: { tone: 'alert', text: `${label} did not complete (${confirmed} of ${total} step(s) confirmed), stopped before step ${index + 1} (${step.label}): ${outcome.error}`,
        detail: `${label}: ${counts}; stopped before step ${index + 1} (${step.label}): ${outcome.error}${rest ? ` ${rest} more step(s) were not attempted.` : ''}${pending}` } };
    }
    const reads = [...new Set(steps.flatMap(stepReads))];
    return { state: forget(next, reads), note: { tone: 'alert', text: `${label} did not complete (${confirmed} of ${total} step(s) confirmed), the session failed (${message(failure)}). Read the keyboard again.`,
      detail: `${label}: ${counts}; the session then failed (${message(failure)}); read the keyboard again.${pending}` } };
  }
  return { state: next, note: { tone: 'status', text: `${label} · ${confirmed} of ${total} step(s) confirmed`,
    detail: `${label}: ${counts}.${pending}` } };
}
