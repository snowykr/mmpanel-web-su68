// Planning for "apply a profile to a bank", "restore a full-device backup" and
// "clean stale macro words". Pure: no device access, no React.
//
// A plan is a list of ordinary verified transactions (and optional saves) that
// the transaction module already supports, computed on the images the UI shows.
// Every candidate write is predicted with predictJ2w68Write, the same planning
// code the transaction runs, so a request the transaction would refuse on that
// preimage is refused here; the predicted image becomes the preimage of the next
// candidate. A record is written only when its whole sequence reproduces the
// target record exactly; otherwise nothing is planned for it and it is listed as
// "not restored" with the reason. Each planned step is verified again against a
// fresh read when it runs (runJ2w68StepsOnOpenHidDevice) and the run stops at the
// first step that is not confirmed.
import { su68Labels } from './su68Matrix.ts';
import type { DeviceBackup } from './deviceBackup.ts';
import {
  J2W68_BANK_KEYS, J2W68_DEV_WRITABLE_FIELDS, J2W68_PROGRAMMING_KEYS, J2W68_VERIFIED_FIRMWARE, predictJ2w68Write,
  type J2w68BankKey, type J2w68BankTokens, type J2w68ImageKey, type J2w68Images, type J2w68KnownMacroSteps,
  type J2w68MagFields, type J2w68ProgrammingKey, type J2w68RunStep, type J2w68SaveRequest, type J2w68Scene, type J2w68WriteRequest,
} from '../../protocol/j2w68_transaction.ts';
import {
  J2W68_COMBO_RECORD_BYTES, J2W68_COMBO_SLOTS, J2W68_DEV_CFG_FIELDS, J2W68_KEY_FIELD, J2W68_KEY_MODE,
  J2W68_KEY_RECORD_BYTES, J2W68_LIGHT_CFG_FIELDS, J2W68_MAG_RECORD_BYTES, J2W68_MB_LIGHTS, J2W68_MB_MODE, J2W68_MC_LIGHTS,
  J2W68_ME_HEADER_BYTES, J2W68_ME_RECORD_BYTES, J2W68_MT_RECORD_BYTES, decodeJ2w68ComboPage, decodeJ2w68KeyRecord,
  decodeJ2w68MixEnterRecord, decodeJ2w68MixTopRecord, isJ2w68MacroOrComboKey, isJ2w68StockKey, j2w68KeyRecordOffset,
  j2w68MagRecordOffset, j2w68MbLightOffset, j2w68McLightOffset, j2w68MeRecordOffset, j2w68MtRecordOffset, J2W68_KEY_TYPE,
  j2w68MouseActionOf,
} from '../../protocol/j2w68_protocol.ts';
import {
  J2W68_MC_MODE_ONLY_MODES, hasJ2w68MacroLeftovers, isJ2w68CounterStrafeBaseDefault, isJ2w68KeyRecordDefault, readJ2w68CounterStrafe,
} from '../../protocol/j2w68_expect.ts';
import { J2W68_MB_MODE_ONLY, type J2w68CounterStrafeMode, type J2w68MacroStep } from '../../protocol/j2w68_frames.ts';
import { magneticFieldNames, magneticValueText, type MagneticFieldKey } from './travelUnits.ts';

// Families in the order a restore runs them.
export type RestoreFamily = 'm1' | 'm2' | 'm3' | 'p1' | 'p2' | 'p3' | 'combo' | 'g24' | 'me' | 'light' | 'mb' | 'mc' | 'mt' | 'dev';
export const restoreFamilies: readonly RestoreFamily[] = ['m1', 'm2', 'm3', 'p1', 'p2', 'p3', 'combo', 'g24', 'me', 'light', 'mb', 'mc', 'mt', 'dev'];
export const restoreFamilyLabels: Record<RestoreFamily, string> = {
  m1: 'Magnetic bank M1', m2: 'Magnetic bank M2', m3: 'Magnetic bank M3',
  p1: 'Programming layer 1', p2: 'Programming layer 2', p3: 'Programming layer 3',
  combo: 'Combo slots (each write saves itself)', g24: '2.4 GHz AirRate (saves itself)', me: 'MixEnter (page 0x08)',
  light: 'LIGHT_CFG (page 0x11)', mb: 'Backlight presets (page 0x06)', mc: 'MixCircle (page 0x09)', mt: 'MixTop (page 0x07)',
  dev: 'Device settings (DEV_INIT)',
};
// The save commands a plan may add: per bank, per layer, MixEnter, and 08 f2 for DEV, LIGHT_CFG, MB, MC and MixTop.
export type RestoreSave = 'm1' | 'm2' | 'm3' | 'p1' | 'p2' | 'p3' | 'me' | 'driver';
export const restoreSaveLabels: Record<RestoreSave, string> = {
  m1: 'Save M1', m2: 'Save M2', m3: 'Save M3', p1: 'Save Programming layer 1', p2: 'Save Programming layer 2',
  p3: 'Save Programming layer 3', me: 'Save MixEnter', driver: 'Save device settings and lighting (08 f2)',
};

type PlannedStep = J2w68RunStep & { family: RestoreFamily; label: string };
// `cal`: the key calibration a backup archives; it is never restored.
type NotRestored = { family: RestoreFamily | 'cal'; item: string; reason: string };
export type RestorePlan = {
  // Set when nothing can be planned (missing images, another firmware).
  refused: string | null;
  steps: readonly PlannedStep[];
  notRestored: readonly NotRestored[];
  // The shown images the plan was computed on: the bases of the run's first steps.
  shown: J2w68Images;
  writes: number;
  saves: number;
  // Saves that could be added because their table gets writes.
  saveOptions: readonly RestoreSave[];
  // Records written with a macro (for the "outcome unknown" list of a UI Disconnect).
  macros: readonly { layer: number; row: number; col: number }[];
};

type RestoreOptions = {
  families?: readonly RestoreFamily[];
  saves?: readonly RestoreSave[];
  // Clear stale macro RAM-address words where the backup has none (macro, remap over it, reset).
  cleanStaleWords?: boolean;
  // Save a table with the backup's token when it is byte-identical to the backup at save time.
  restoreTokens?: boolean;
  // Steps of macros this page session wrote and verified, by layer (for the saved-step check).
  sessionSteps?: readonly J2w68KnownMacroSteps[];
};

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);
const hex = (value: number, width = 2) => `0x${value.toString(16).padStart(width, '0')}`;
const restoreKeyName = (row: number, col: number) => `${su68Labels[row]?.[col] ?? 'unlabelled position'} (row ${row}, column ${col})`;

function reasonOf(failure: unknown) {
  const text = failure instanceof Error ? failure.message : String(failure);
  return text.replace(/\s*(Read the keyboard again; )?no settings frame was sent\.?\s*$/i, '').replace(/\.$/, '');
}

// The plan's working copy of the images: each accepted write replaces its target
// with the predicted after-image.
class Simulation {
  images: J2w68Images;
  steps: PlannedStep[] = [];
  macros: { layer: number; row: number; col: number }[] = [];
  constructor(images: J2w68Images) { this.images = { ...images }; }
  scene(): J2w68Scene { return { images: this.images, bankTokens: {}, firmware: J2W68_VERIFIED_FIRMWARE }; }
  mark() { return { images: this.images, steps: this.steps.length, macros: this.macros.length }; }
  rollback(mark: ReturnType<Simulation['mark']>) {
    this.images = mark.images;
    this.steps.length = mark.steps;
    this.macros.length = mark.macros;
  }
  // Throws when the transaction would refuse; false when it would send nothing.
  write(family: RestoreFamily, request: J2w68WriteRequest, label: string) {
    const predicted = predictJ2w68Write(request, this.scene());
    if (!predicted.sends) return false;
    this.images = { ...this.images, [predicted.target]: predicted.expected };
    this.steps.push({ kind: 'write', request, family, label });
    if (request.kind === 'key-macro') this.macros.push({ layer: request.layer, row: request.row, col: request.col });
    return true;
  }
  save(family: RestoreFamily, request: J2w68SaveRequest, label: string) {
    this.steps.push({ kind: 'save', request, family, label });
  }
  // A candidate sequence is kept only when `accept` holds afterwards; otherwise it
  // is rolled back. Returns null when kept, else the refusal or 'mismatch'.
  attempt(family: RestoreFamily, sequence: readonly (readonly [J2w68WriteRequest, string])[], accept: () => boolean): string | null {
    const mark = this.mark();
    try {
      for (const [request, label] of sequence) this.write(family, request, label);
    } catch (failure) {
      this.rollback(mark);
      return reasonOf(failure);
    }
    if (accept()) return null;
    this.rollback(mark);
    return 'mismatch';
  }
  // The first candidate that is kept (shortest first unless `ordered`), or the reasons of all.
  firstOf(family: RestoreFamily, candidates: readonly (readonly (readonly [J2w68WriteRequest, string])[])[], accept: () => boolean, ordered = false) {
    const reasons: string[] = [];
    for (const sequence of ordered ? candidates : [...candidates].sort((a, b) => a.length - b.length)) {
      const reason = this.attempt(family, sequence, accept);
      if (reason === null) return null;
      if (reason !== 'mismatch' && !reasons.includes(reason)) reasons.push(reason);
    }
    return reasons;
  }
}

function finish(sim: Simulation, shown: J2w68Images, notRestored: NotRestored[], saveOptions: RestoreSave[]): RestorePlan {
  return {
    refused: null, steps: sim.steps, notRestored, shown, macros: sim.macros,
    writes: sim.steps.filter(step => step.kind === 'write').length, saves: sim.steps.filter(step => step.kind === 'save').length,
    saveOptions,
  };
}

function refused(shown: J2w68Images, reason: string): RestorePlan {
  return { refused: reason, steps: [], notRestored: [], shown, writes: 0, saves: 0, saveOptions: [], macros: [] };
}

// ---------------------------------------------------------------------------
// Magnetic banks (type-1 `08 31 01`): rt_on and six LE16 fields per record.

// Each field of the type-1 frame, its offset in the record and the Key travel editor's name for it.
const magFields: readonly [keyof J2w68MagFields, number, MagneticFieldKey][] = [
  ['rtOn', 0, 'rtFlag'], ['rtHeadValue', 2, 'rtHead'], ['rtDownValue', 4, 'rtPress'], ['rtUpValue', 6, 'rtRelease'],
  ['fixDownValue', 8, 'fixedPress'], ['fixUpValue', 10, 'fixedRelease'], ['fixDeadValue', 12, 'fixedDead'],
];

function fieldValue(bytes: Uint8Array, offset: number, at: number) {
  return at === 0 ? bytes[offset] : bytes[offset + at] | (bytes[offset + at + 1] << 8);
}

function planBank(sim: Simulation, bank: 0 | 1 | 2, target: Uint8Array, out: NotRestored[], source: string) {
  const key = J2W68_BANK_KEYS[bank];
  const family = key;
  for (let index = 0; index < 75; index++) {
    const row = Math.floor(index / 15);
    const col = index % 15;
    const o = j2w68MagRecordOffset(row, col);
    const current = sim.images[key]!;
    if (sameBytes(current.subarray(o, o + J2W68_MAG_RECORD_BYTES), target.subarray(o, o + J2W68_MAG_RECORD_BYTES))) continue;
    const item = `M${bank + 1} ${restoreKeyName(row, col)}`;
    if (!isJ2w68StockKey(row, col)) {
      out.push({ family, item, reason: 'not a stock-labelled position; Studio writes only the 68 stock-labelled records' });
      continue;
    }
    if (target[o + 1] !== current[o + 1]) {
      out.push({ family, item, reason: `record byte 1 (reserved) is ${hex(target[o + 1])} in the ${source} and ${hex(current[o + 1])} on the keyboard; the type-1 frame carries only rt_on and the six LE16 fields, so it cannot set this byte` });
      continue;
    }
    if (target[o] > 1) {
      out.push({ family, item, reason: `RT flag ${target[o]} in the ${source}: the type-1 frame was measured with 0 and 1 only` });
      continue;
    }
    const patch: Partial<J2w68MagFields> = {};
    const changes: string[] = [];
    for (const [name, at, field] of magFields) {
      const wanted = fieldValue(target, o, at);
      const now = fieldValue(current, o, at);
      if (wanted !== now) { patch[name] = wanted; changes.push(`${magneticFieldNames[field]} ${magneticValueText(field, now)} → ${magneticValueText(field, wanted)}`); }
    }
    try {
      sim.write(family, { kind: 'mag', bank, row, col, patch }, `${item}: ${changes.join(', ')}`);
    } catch (failure) {
      out.push({ family, item, reason: reasonOf(failure) });
    }
  }
  const trailer = 75 * J2W68_MAG_RECORD_BYTES;
  const current = sim.images[key]!;
  if (!sameBytes(current.subarray(trailer), target.subarray(trailer))) {
    out.push({ family, item: `M${bank + 1} trailing bytes ${trailer}–${trailer + 1}`, reason: 'they follow the 75 records and no frame sets them' });
  }
}

// Applies a single-bank profile (75 records) to bank `bank` of the keyboard.
export function planProfileApply(
  profile: { bank: number; rawBank: ArrayLike<number> }, bank: 0 | 1 | 2, shown: J2w68Images, { save = false }: { save?: boolean } = {},
): RestorePlan {
  const key = J2W68_BANK_KEYS[bank];
  if (!shown[key]) return refused(shown, `Read M${bank + 1} first; no settings frame was sent.`);
  if (profile.rawBank.length !== shown[key]!.length) return refused(shown, 'The profile is not a complete 1,052-byte bank.');
  const sim = new Simulation(shown);
  const out: NotRestored[] = [];
  planBank(sim, bank, Uint8Array.from(profile.rawBank), out, 'profile');
  const saveOptions: RestoreSave[] = sim.steps.length ? [key] : [];
  if (save && sim.steps.length) sim.save(key, { kind: 'mag', bank }, `Save M${bank + 1}`);
  return finish(sim, shown, out, saveOptions);
}

// ---------------------------------------------------------------------------
// Programming pages

const recordAt = (row: number, col: number) => j2w68KeyRecordOffset(row, col);
const wordsOf = (page: Uint8Array, row: number, col: number) =>
  page.subarray(recordAt(row, col) + J2W68_KEY_FIELD.progWords, recordAt(row, col) + J2W68_KEY_FIELD.progWords + 24);
function maskedRecord(page: Uint8Array, row: number, col: number) {
  const o = recordAt(row, col);
  const record = Uint8Array.from(page.subarray(o, o + J2W68_KEY_RECORD_BYTES));
  record.fill(0, J2W68_KEY_FIELD.progWords, J2W68_KEY_FIELD.progWords + 24);
  return record;
}
const isMacroRecord = (page: Uint8Array, row: number, col: number) => {
  const o = recordAt(row, col);
  return page[o + J2W68_KEY_FIELD.mode] === J2W68_KEY_MODE.PROG && (page[o + J2W68_KEY_FIELD.progStep] | (page[o + J2W68_KEY_FIELD.progStep + 1] << 8)) > 0;
};
const allStepOf = (page: Uint8Array) => new DataView(page.buffer, page.byteOffset, page.byteLength).getUint32(4, true);
const tokenOf = (page: Uint8Array) => new DataView(page.buffer, page.byteOffset, page.byteLength).getUint32(0, true);
const sameSteps = (a: readonly J2w68MacroStep[], b: readonly J2w68MacroStep[]) => a.length === b.length &&
  a.every((step, i) => step.row === b[i].row && step.col === b[i].col && step.down === b[i].down && step.interval === b[i].interval &&
    (step.button ?? 0) === (b[i].button ?? 0));

// The verified write that recreates a record's assignment (null: the default
// record), whether the record is locked (a separate bare LOCK frame), or why
// there is none.
function assignmentOf(page: Uint8Array, layer: 0 | 1 | 2, row: number, col: number, steps: readonly J2w68MacroStep[] | undefined):
  { request: J2w68WriteRequest | null; lock: 0 | 1 } | { reason: string } {
  const record = decodeJ2w68KeyRecord(page, row, col);
  if (record.locked > 1) return { reason: `lock byte ${record.locked}: only 0 and 1 were measured` };
  const lock = record.locked as 0 | 1;
  const unlocked = Uint8Array.from(page);
  unlocked[record.offset + J2W68_KEY_FIELD.locked] = 0;
  if (isJ2w68KeyRecordDefault(unlocked, row, col)) return { request: null, lock };
  if (hasJ2w68MacroLeftovers(unlocked, row, col)) {
    return { reason: 'the record keeps the step count and flags of a macro that a set ended; Studio does not recreate such remains' };
  }
  const at = { layer, row, col };
  const done = (request: J2w68WriteRequest) => ({ request, lock });
  switch (record.mode) {
    case J2W68_KEY_MODE.MOD: {
      const { mod } = record;
      if (mod.mode !== 1 && mod.mode !== 2) return { reason: `remap mode ${mod.mode} has no measured write` };
      const rapid = mod.mode === 2 ? { rapidFire: mod.interval } : {};
      if (mod.type === J2W68_KEY_TYPE.KEY) return done({ kind: 'key-remap', ...at, desRow: mod.keyRow, desCol: mod.keyCol, ...rapid });
      const mouse = mod.type === J2W68_KEY_TYPE.MOUSE ? j2w68MouseActionOf({ button: mod.msButton, x: mod.msX, y: mod.msY, wheel: mod.msWheel }) : null;
      if (!mouse) return { reason: `remap target type ${mod.type} with button ${mod.msButton}, x ${mod.msX}, y ${mod.msY}, wheel ${mod.msWheel} is not a stock target` };
      return done({ kind: 'key-mouse', ...at, mouse, ...rapid });
    }
    case J2W68_KEY_MODE.DKS: {
      const { dks } = record;
      if (dks.type === J2W68_KEY_TYPE.KEY) return done({ kind: 'key-dks', ...at, desRow: dks.keyRow, desCol: dks.keyCol, interval: dks.interval });
      const mouse = dks.type === J2W68_KEY_TYPE.MOUSE ? j2w68MouseActionOf({ button: dks.msButton, x: dks.msX, y: dks.msY, wheel: dks.msWheel }) : null;
      if (mouse !== 'left' && mouse !== 'right' && mouse !== 'middle') return { reason: `DKS target type ${dks.type} is not a stock mouse button` };
      return done({ kind: 'key-dks-mouse', ...at, button: dks.msButton as 1 | 2 | 4, interval: dks.interval });
    }
    case J2W68_KEY_MODE.FN: return done({ kind: 'key-fn', ...at, layerNum: record.layer.layerNum as 0 | 1 | 2 | 3 });
    case J2W68_KEY_MODE.MEDIA: return done({ kind: 'key-media', ...at, index: record.media.index, data: record.media.data });
    case J2W68_KEY_MODE.PROG:
      if (!steps) return { reason: 'a macro whose steps the backup does not carry (only macros written and verified in the page session that made the backup are known); macro steps cannot be read back reliably, so it is not restored' };
      return done({ kind: 'key-macro', ...at, isRoll: record.prog.isRoll as 0 | 1, isCombo: record.prog.isCombo as 0 | 1, rollDelay: record.prog.rollDelay, steps });
    case J2W68_KEY_MODE.SNAP: return { reason: 'a SNAP marker outside the layer-3 counter-strafe keys has no measured write' };
    default: return { reason: `key mode ${record.mode} has no measured write` };
  }
}

const describe = (request: J2w68WriteRequest | null) => {
  if (!request) return 'default record';
  switch (request.kind) {
    case 'key-remap': return `remap to row ${request.desRow} (one-based), column ${request.desCol}${request.rapidFire === undefined ? '' : `, rapid fire interval ${request.rapidFire}`}`;
    case 'key-mouse': return `remap to mouse ${request.mouse}${request.rapidFire === undefined ? '' : `, rapid fire interval ${request.rapidFire}`}`;
    case 'key-dks': return `DKS with row ${request.desRow} (one-based), column ${request.desCol}, interval ${request.interval}`;
    case 'key-dks-mouse': return `DKS with mouse button ${request.button}, interval ${request.interval}`;
    case 'key-fn': return `FN layer ${request.layerNum}`;
    case 'key-media': return `media index ${request.index}, data ${request.data}`;
    case 'key-macro': return `macro with ${request.steps.length} step(s)`;
    default: return request.kind;
  }
};

// claude-x-wipe2-20261123t144608z: a 2-step macro, a remap over it (which zeroes
// the six words) and a reset leave the factory record byte for byte.
function staleWordWipe(layer: 0 | 1 | 2, row: number, col: number): (readonly [J2w68WriteRequest, string])[] {
  const name = `${restoreKeyName(row, col)} on layer ${layer + 1}`;
  return [
    [{ kind: 'key-macro', layer, row, col, isRoll: 0, isCombo: 0, rollDelay: 30,
      steps: [{ row: row + 1, col, down: true, interval: 0 }, { row: row + 1, col, down: false, interval: 20 }] }, `Clean stale words of ${name}: 2-step macro`],
    [{ kind: 'key-remap', layer, row, col, desRow: row + 1, desCol: col }, `Clean stale words of ${name}: remap over the macro (clears the words)`],
    [{ kind: 'key-reset', layer, row, col }, `Clean stale words of ${name}: reset to the default record`],
  ];
}

const hasWords = (page: Uint8Array, row: number, col: number) => wordsOf(page, row, col).some(byte => byte !== 0);
const strafeKeys = [[1, 2], [2, 1], [2, 2], [2, 3]] as const;

type LayerContext = {
  sim: Simulation; layer: 0 | 1 | 2; key: J2w68ProgrammingKey; target: Uint8Array; out: NotRestored[];
  backupSteps: J2w68KnownMacroSteps; session: J2w68KnownMacroSteps; clean: boolean;
  // Records whose macro steps change: steps written, or null when the macro is gone.
  written: Map<number, readonly J2w68MacroStep[] | null>;
};

function planKeyRecord(ctx: LayerContext, row: number, col: number) {
  const { sim, layer, key, target, out, clean } = ctx;
  const family = key;
  const index = row * 15 + col;
  const item = `Layer ${layer + 1} ${restoreKeyName(row, col)}`;
  const current = sim.images[key]!;
  const targetIsMacro = isMacroRecord(target, row, col);
  const page = () => sim.images[key]!;
  const sameMasked = () => sameBytes(maskedRecord(page(), row, col), maskedRecord(target, row, col));
  const targetWordsZero = !hasWords(target, row, col);
  const wordsMatch = () => sameBytes(wordsOf(page(), row, col), wordsOf(target, row, col));
  const staleNote = () => out.push({ family, item, reason: targetWordsZero
    ? 'the keyboard keeps six stale macro RAM-address words in this record (the backup has none); they are inert, and "Clean stale macro words" clears them with a 2-step macro, a remap over it and a reset'
    : 'the backup holds six stale macro RAM-address words in this record; the firmware assigns such words only to a macro it writes, so they cannot be reproduced' });

  if (sameBytes(maskedRecord(current, row, col), maskedRecord(target, row, col))) {
    if (targetIsMacro) {
      const steps = ctx.backupSteps[index];
      const known = ctx.session[index];
      if (!steps) {
        out.push({ family, item, reason: 'macro steps unknown: the backup does not carry this macro\'s steps, so they were neither compared nor restored' });
        return;
      }
      if (known && sameSteps(known, steps)) return;
      const request = assignmentOf(target, layer, row, col, steps);
      if ('reason' in request || !request.request) return;
      const reason = sim.attempt(family, [[request.request, `${item}: rewrite the macro (${steps.length} steps; the page session does not know the keyboard's steps)`]], sameMasked);
      if (reason === null) ctx.written.set(index, steps);
      else out.push({ family, item, reason: reason === 'mismatch' ? 'the macro rewrite does not reproduce the record' : reason });
      return;
    }
    if (wordsMatch()) return;
    if (!targetWordsZero || !clean) { staleNote(); return; }
  }
  if (!isJ2w68StockKey(row, col)) {
    out.push({ family, item, reason: 'not a stock-labelled position; Studio writes only stock-labelled keys' });
    return;
  }
  const assignment = assignmentOf(target, layer, row, col, ctx.backupSteps[index]);
  if ('reason' in assignment) { out.push({ family, item, reason: assignment.reason }); return; }
  const wanted = assignment.request;
  const wipe = clean && targetWordsZero && hasWords(current, row, col) && wanted?.kind !== 'key-macro';
  if (wipe && !isJ2w68MacroOrComboKey(row, col)) {
    out.push({ family, item, reason: 'Fn cannot hold a macro, so its stale macro words cannot be cleared' });
  }
  const sequence: (readonly [J2w68WriteRequest, string])[] = wipe && isJ2w68MacroOrComboKey(row, col) ? staleWordWipe(layer, row, col) : [];
  // A set replaces any other assignment (claude-x-keyover-20261123t144443z); a default target needs a reset.
  const set = wanted ? [wanted, `${item}: ${describe(wanted)}`] as const : null;
  const reset = [{ kind: 'key-reset', layer, row, col } as J2w68WriteRequest, `${item}: reset to the default record`] as const;
  if (set) sequence.push(set);
  else if (!sequence.length) sequence.push(reset);
  // A set over a macro leaves the macro's step count and flags in the record
  // (claude-studio-clean-stale-20261123t152141z), and a set over such remains was
  // not measured: set, reset (which clears them; the set already zeroed the
  // words) and set again, or reset first (which keeps the macro's words).
  const cores = [sequence];
  if (set && wanted?.kind !== 'key-macro') {
    cores.push([set, [reset[0], `${item}: reset (clears the step count and flags the set leaves)`], [set[0], `${item}: ${describe(wanted)} again`]]);
    cores.push([[reset[0], `${item}: reset to the default record first`], set]);
  }
  // key_t.locked: a locked record takes only the bare unlock frame, and a bare
  // LOCK frame changes only the flag (claude-x-key2-20261123t150743z), so unlock
  // first and lock last.
  const lockStep = (locked: 0 | 1) => [{ kind: 'key-lock', layer, row, col, locked } as J2w68WriteRequest,
    `${item}: ${locked ? 'lock (stock "disable" flag; physical effect not observed)' : 'unlock (stock "disable" flag off)'}`] as const;
  const unlock = decodeJ2w68KeyRecord(current, row, col).locked === 1 ? [lockStep(0)] : [];
  const relock = assignment.lock ? [lockStep(1)] : [];
  const candidates = cores.map(core => [...unlock, ...core, ...relock]);
  const accept = () => sameMasked() && (targetIsMacro || !wipe || sameBytes(wordsOf(page(), row, col), wordsOf(target, row, col)));
  const reasons = sim.firstOf(family, candidates, accept, true);
  if (reasons !== null) {
    out.push({ family, item, reason: reasons.length ? reasons.join('; ') : `no supported write sequence reproduces this record exactly (${describe(wanted)})` });
    return;
  }
  if (wanted?.kind === 'key-macro') ctx.written.set(index, wanted.steps);
  else ctx.written.set(index, null);
  if (!targetIsMacro && !wordsMatch()) staleNote();
}

// Layer 3: the W/A/S/D counter-strafe markers are set with the measured
// counter-strafe frames. Returns the record indices it handled.
function planCounterStrafe(ctx: LayerContext): Set<number> {
  const { sim, key, target, out } = ctx;
  const handled = new Set<number>();
  const want = readJ2w68CounterStrafe(target);
  const markers = (page: Uint8Array) => strafeKeys.map(([row, col]) => page[recordAt(row, col)]).join(',');
  if (isJ2w68CounterStrafeBaseDefault(target) && want !== null) {
    // Any other assignment on W/A/S/D goes first; the markers are then set by mode frames.
    for (const [row, col] of strafeKeys) {
      const current = maskedRecord(sim.images[key]!, row, col);
      current[J2W68_KEY_FIELD.mode] = 0;
      const base = maskedRecord(target, row, col);
      base[J2W68_KEY_FIELD.mode] = 0;
      if (!sameBytes(current, base)) {
        const reason = sim.attempt(key, [[{ kind: 'key-reset', layer: 2, row, col }, `Layer 3 ${restoreKeyName(row, col)}: reset before the counter-strafe mode`]], () => true);
        if (reason !== null) out.push({ family: key, item: `Layer 3 ${restoreKeyName(row, col)}`, reason });
      }
    }
    const label = (mode: J2w68CounterStrafeMode) => [{ kind: 'counter-strafe', mode } as J2w68WriteRequest, `Counter-strafe ${{ off: 'off', wasdDks: 'WASD DKS', snap: 'SNAP' }[mode]} on layer 3`] as const;
    const candidates = want === 'mixed'
      ? [[label('wasdDks'), label('snap')], [label('off'), label('wasdDks'), label('snap')]]
      : [[label(want)], [label('off'), label(want)]];
    const accept = () => markers(sim.images[key]!) === markers(target) &&
      strafeKeys.every(([row, col]) => sameBytes(maskedRecord(sim.images[key]!, row, col), maskedRecord(target, row, col)));
    const reasons = markers(sim.images[key]!) === markers(target) && accept() ? null : sim.firstOf(key, candidates, accept);
    if (reasons !== null) out.push({ family: key, item: 'Layer 3 counter-strafe markers (W, A, S, D)', reason: reasons.join('; ') || 'no counter-strafe sequence reproduces them' });
    for (const [row, col] of strafeKeys) {
      handled.add(row * 15 + col);
      if (!sameBytes(wordsOf(sim.images[key]!, row, col), wordsOf(target, row, col))) {
        out.push({ family: key, item: `Layer 3 ${restoreKeyName(row, col)}`, reason: 'the six macro RAM-address words differ; the counter-strafe keys keep them' });
      }
    }
    return handled;
  }
  // The backup has no counter-strafe markers: turn the keyboard's off first (the measured way).
  const current = sim.images[key]!;
  const now = readJ2w68CounterStrafe(current);
  if (isJ2w68CounterStrafeBaseDefault(current) && now !== null && now !== 'off') {
    sim.attempt(key, [[{ kind: 'counter-strafe', mode: 'off' }, 'Counter-strafe off on layer 3']], () => true);
  }
  return handled;
}

function selectLayer(sim: Simulation, layer: 0 | 1 | 2, family: RestoreFamily) {
  if (sim.images.dev![2] === layer) return;
  sim.write(family, { kind: 'dev', field: 'keyLayer', value: layer }, `Select Programming layer ${layer + 1} (KEY frames act on the active layer)`);
}

function planProgramming(
  sim: Simulation, backup: DeviceBackup, families: readonly RestoreFamily[], saves: readonly RestoreSave[], options: RestoreOptions,
  out: NotRestored[], saveOptions: RestoreSave[], tokensRestored: boolean,
) {
  const start = sim.images.dev![2];
  // Layers that lose macro steps first, so the 300-step totals are not exceeded on the way.
  const order = ([0, 1, 2] as const).filter(layer => families.includes(J2W68_PROGRAMMING_KEYS[layer]))
    .map(layer => ({ layer, delta: allStepOf(backup.images[J2W68_PROGRAMMING_KEYS[layer]]) - allStepOf(sim.images[J2W68_PROGRAMMING_KEYS[layer]]!) }))
    .sort((a, b) => a.delta - b.delta || (a.layer === start ? -1 : b.layer === start ? 1 : a.layer - b.layer));
  for (const { layer } of order) {
    const key = J2W68_PROGRAMMING_KEYS[layer];
    const target = backup.images[key];
    const mark = sim.mark();
    try {
      selectLayer(sim, layer, key);
    } catch (failure) {
      out.push({ family: key, item: `Programming layer ${layer + 1}`, reason: `the layer cannot be selected: ${reasonOf(failure)}` });
      continue;
    }
    const first = sim.steps.length;
    const ctx: LayerContext = {
      sim, layer, key, target, out, clean: options.cleanStaleWords === true,
      backupSteps: backup.macroSteps[layer], session: options.sessionSteps?.[layer] ?? {}, written: new Map(),
    };
    const handled = layer === 2 ? planCounterStrafe(ctx) : new Set<number>();
    // Records whose target is the default record first: they free macro steps.
    const indices = Array.from({ length: 75 }, (_, i) => i).filter(i => !handled.has(i));
    const defaultFirst = [...indices.filter(i => isJ2w68KeyRecordDefault(target, Math.floor(i / 15), i % 15)),
      ...indices.filter(i => !isJ2w68KeyRecordDefault(target, Math.floor(i / 15), i % 15))];
    for (const index of defaultFirst) planKeyRecord(ctx, Math.floor(index / 15), index % 15);
    const page = sim.images[key]!;
    if (allStepOf(page) !== allStepOf(target)) {
      out.push({ family: key, item: `Programming layer ${layer + 1} macro step total`, reason: `${allStepOf(page)} after the plan, ${allStepOf(target)} in the backup: it follows the macro records listed above` });
    }
    if (sim.steps.length === first) {
      sim.rollback(mark);
    } else {
      saveOptions.push(key);
      if (saves.includes(key)) {
        const macroSteps: Record<number, readonly J2w68MacroStep[]> = { ...(options.sessionSteps?.[layer] ?? {}) };
        for (const [index, steps] of ctx.written) {
          if (steps) macroSteps[index] = steps; else delete macroSteps[index];
        }
        sim.save(key, { kind: 'key', layer, macroSteps, ...(tokensRestored ? { restoreToken: { token: tokenOf(target), image: target } } : {}) },
          `Save Programming layer ${layer + 1}${tokensRestored ? ' (with the backup token if the page is then identical to the backup)' : ''}`);
      }
    }
    tokenNote(out, key, `Programming layer ${layer + 1}`, tokenOf(sim.images[key]!), tokenOf(target), saves.includes(key) && sim.steps.length > first, tokensRestored);
  }
  // The active layer afterwards: the backup's when device settings are restored, otherwise the one active before.
  const wanted = families.includes('dev') ? backup.images.dev[2] : start;
  if (sim.images.dev![2] !== wanted && wanted <= 2) {
    try { selectLayer(sim, wanted as 0 | 1 | 2, 'dev'); } catch (failure) {
      out.push({ family: 'dev', item: 'Active Programming layer', reason: reasonOf(failure) });
    }
  }
}

function tokenNote(out: NotRestored[], family: RestoreFamily, what: string, now: number, wanted: number, saved: boolean, restoring: boolean) {
  if (now === wanted) return;
  out.push({ family, item: `${what} token`, reason: saved && restoring
    ? `${hex(now, 8)} on the keyboard, ${hex(wanted, 8)} in the backup: the save reuses the backup token only if the table is then byte-identical to the backup, otherwise it writes a new CRC-32`
    : saved ? `${hex(now, 8)} on the keyboard, ${hex(wanted, 8)} in the backup: the save writes a new CRC-32 token`
      : `${hex(now, 8)} on the keyboard, ${hex(wanted, 8)} in the backup: a token is written only by a save` });
}

// ---------------------------------------------------------------------------
// Combo slots (self-saving)

function planCombo(sim: Simulation, target: Uint8Array, out: NotRestored[]) {
  const family = 'combo';
  const empty = (pair: { row: number; col: number }) => pair.row === 0xff && pair.col === 0xff;
  const wanted = decodeJ2w68ComboPage(target);
  for (let slot = 0; slot < J2W68_COMBO_SLOTS; slot++) {
    const o = slot * J2W68_COMBO_RECORD_BYTES;
    const range = (page: Uint8Array) => page.subarray(o, o + J2W68_COMBO_RECORD_BYTES);
    if (sameBytes(range(sim.images.combo!), range(target))) continue;
    const item = `Combo slot ${slot + 1}`;
    const { isActived, reserved, triggers, commands } = wanted[slot];
    if (isActived > 1 || reserved !== 0) {
      out.push({ family, item, reason: `is_actived ${isActived} and byte 1 ${reserved} in the backup: only is_actived 0/1 were measured, and no frame sets byte 1 (a reset stores 0)` });
      continue;
    }
    const packed = (pairs: { row: number; col: number }[]) => {
      const used = pairs.findIndex(empty);
      const count = used < 0 ? pairs.length : used;
      return pairs.slice(count).every(empty) ? pairs.slice(0, count) : null;
    };
    const t = packed(triggers);
    const c = packed(commands);
    if (!t || !c) { out.push({ family, item, reason: 'an unused pair before a used one: Combo frames fill the pairs from the first' }); continue; }
    if (c.length && !t.length) { out.push({ family, item, reason: 'command keys without trigger keys were not measured' }); continue; }
    const reset = [{ kind: 'combo-reset', slot } as J2w68WriteRequest, `${item}: reset (saves itself)`] as const;
    const trig = [{ kind: 'combo-trigger', slot, keys: t } as J2w68WriteRequest, `${item}: trigger keys (saves itself)`] as const;
    const cmd = [{ kind: 'combo-command', slot, keys: c } as J2w68WriteRequest, `${item}: command keys (saves itself)`] as const;
    const sets = [...(t.length ? [trig] : []), ...(c.length ? [cmd] : [])];
    // claude-x-key2-20261123t150743z: is_actived 0 goes out with the slot's trigger
    // pairs, 1 with its command pairs (a command write also enables the slot); a
    // reset was measured on an enabled slot only, so a disabled one is enabled first.
    const disable = isActived === 0 ? [[{ kind: 'combo-active', slot, actived: 0 } as J2w68WriteRequest, `${item}: disable (is_actived 0, saves itself)`] as const] : [];
    const enable = [{ kind: 'combo-active', slot, actived: 1 } as J2w68WriteRequest, `${item}: enable (is_actived 1, saves itself)`] as const;
    const bases = t.length ? [sets, [reset, ...sets]] : [[reset]];
    const candidates = [...bases, ...bases.map(sequence => [enable, ...sequence])].map(sequence => [...sequence, ...disable]);
    const reasons = sim.firstOf(family, candidates, () => sameBytes(range(sim.images.combo!), range(target)));
    if (reasons !== null) out.push({ family, item, reason: reasons.join('; ') || 'no Combo frame sequence reproduces this slot' });
  }
}

// ---------------------------------------------------------------------------
// Lighting and per-key lighting

function planLight(sim: Simulation, target: Uint8Array, out: NotRestored[]) {
  J2W68_LIGHT_CFG_FIELDS.forEach((field, i) => {
    if (sim.images.light![i] === target[i]) return;
    try {
      sim.write('light', { kind: 'light', field, value: target[i] }, `LIGHT_CFG ${field}: ${sim.images.light![i]} → ${target[i]}`);
    } catch (failure) {
      out.push({ family: 'light', item: `LIGHT_CFG ${field}`, reason: reasonOf(failure) });
    }
  });
}

function presetPatch(page: Uint8Array, o: number) {
  const view = new DataView(page.buffer, page.byteOffset, page.byteLength);
  return { dir: page[o], isCustomRgb: page[o + 2], r: page[o + 3], g: page[o + 4], b: page[o + 5], speed1: view.getUint16(o + 6, true), speed2: view.getUint16(o + 8, true) };
}

const mbModeOk = (mode: number) => J2W68_MB_LIGHTS.some(light => light.mode === mode) || J2W68_MB_MODE_ONLY.includes(mode);

function planMb(sim: Simulation, target: Uint8Array, out: NotRestored[]) {
  const family = 'mb';
  const original = sim.images.mb![0];
  const active = target[0];
  // Sending a preset activates it: the plan ends on the backup's active preset, or
  // on the keyboard's own when the backup's cannot be selected (EQ).
  const final = mbModeOk(active) ? active : mbModeOk(original) ? original : null;
  if (!mbModeOk(active)) {
    out.push({ family, item: 'Active backlight preset', reason: active === J2W68_MB_MODE.EQ
      ? 'EQ is active in the backup: EQ is selected only by a frame that carries the EQ gains, which no page reflects, so it is not restored'
      : `preset ${active} has no measured frame` });
  }
  for (const light of J2W68_MB_LIGHTS) {
    const o = j2w68MbLightOffset(light.mode);
    const range = (page: Uint8Array) => page.subarray(o, o + 10);
    if (sameBytes(range(sim.images.mb!), range(target))) continue;
    const item = `Backlight preset ${light.name} (${light.mode}) record`;
    if (final === null) { out.push({ family, item, reason: 'writing a preset activates it, and the active EQ preset could not be selected again' }); continue; }
    if (light.mode === final) continue;
    const reason = sim.attempt(family, [[{ kind: 'mb', mode: light.mode, patch: presetPatch(target, o) }, `${item}: stored fields`]],
      () => sameBytes(range(sim.images.mb!), range(target)));
    if (reason !== null) out.push({ family, item, reason: reason === 'mismatch' ? 'the bytes this preset does not store (reserved, speed2 or fields of other presets) differ' : reason });
  }
  if (final !== null) {
    const light = J2W68_MB_LIGHTS.find(entry => entry.mode === final);
    const o = light ? j2w68MbLightOffset(final) : 0;
    const request: J2w68WriteRequest = light ? { kind: 'mb', mode: final, patch: presetPatch(target, o) } : { kind: 'mb', mode: final };
    const accept = () => sim.images.mb![0] === final && (!light || sameBytes(sim.images.mb!.subarray(o, o + 10), target.subarray(o, o + 10)));
    const reason = sim.attempt(family, [[request, `Backlight preset ${light?.name ?? final} (${final})${final === active ? '' : ': make the keyboard\'s own preset active again'}`]], accept);
    if (reason !== null) out.push({ family, item: `Backlight preset ${light?.name ?? final} (${final})`, reason: reason === 'mismatch' ? 'the bytes this preset does not store differ' : reason });
  }
  for (const [from, to, what] of [[1, 2, 'associate byte (1)'], [2, 8, 'EQ configuration bytes (2–7)']] as const) {
    if (!sameBytes(sim.images.mb!.subarray(from, to), target.subarray(from, to))) {
      out.push({ family, item: `Backlight ${what}`, reason: from === 1 ? 'no measured frame stores it' : 'they are written only together with the EQ gains, which no page reflects' });
    }
  }
}

function planMc(sim: Simulation, target: Uint8Array, out: NotRestored[]) {
  const family = 'mc';
  const active = target[0];
  const modeOk = (mode: number) => mode <= 15;
  const final = modeOk(active) ? active : modeOk(sim.images.mc![0]) ? sim.images.mc![0] : null;
  if (!modeOk(active)) out.push({ family, item: 'Active MixCircle mode', reason: `mode ${active} is outside the measured 0–15` });
  for (const light of J2W68_MC_LIGHTS) {
    const o = j2w68McLightOffset(light.mode);
    const range = (page: Uint8Array) => page.subarray(o, o + 8);
    if (sameBytes(range(sim.images.mc!), range(target)) || light.mode === final) continue;
    const item = `MixCircle ${light.name} (${light.mode}) record`;
    if (final === null) { out.push({ family, item, reason: 'writing a mode activates it, and no mode could be selected afterwards' }); continue; }
    const reason = sim.attempt(family, [[{ kind: 'mc', mode: light.mode, patch: presetPatch2(target, o) }, `${item}: stored fields`]],
      () => sameBytes(range(sim.images.mc!), range(target)));
    if (reason !== null) out.push({ family, item, reason: reason === 'mismatch' ? 'the bytes this mode does not store (speed2 or fields it ignores) differ' : reason });
  }
  if (final !== null) {
    const light = J2W68_MC_LIGHTS.find(entry => entry.mode === final);
    const o = light ? j2w68McLightOffset(final) : 0;
    const request: J2w68WriteRequest = light && !J2W68_MC_MODE_ONLY_MODES.includes(final) ? { kind: 'mc', mode: final, patch: presetPatch2(target, o) } : { kind: 'mc', mode: final };
    const accept = () => sim.images.mc![0] === final && (!light || sameBytes(sim.images.mc!.subarray(o, o + 8), target.subarray(o, o + 8)));
    const reason = sim.attempt(family, [[request, `MixCircle mode ${light?.name ?? final} (${final})${final === active ? '' : ': make the keyboard\'s own mode active again'}`]], accept);
    if (reason !== null) out.push({ family, item: `MixCircle mode ${final}`, reason: reason === 'mismatch' ? 'the bytes this mode does not store differ' : reason });
  }
  if (sim.images.mc![1] !== target[1]) out.push({ family, item: 'MixCircle byte 1', reason: 'no measured frame stores it' });
}

function presetPatch2(page: Uint8Array, o: number) {
  const view = new DataView(page.buffer, page.byteOffset, page.byteLength);
  return { isCustomRgb: page[o], r: page[o + 1], g: page[o + 2], b: page[o + 3], speed1: view.getUint16(o + 4, true), speed2: view.getUint16(o + 6, true) };
}

function planMixTop(sim: Simulation, target: Uint8Array, out: NotRestored[]) {
  const family = 'mt';
  for (let col = 0; col < 15; col++) {
    for (let row = 0; row < 5; row++) {
      const o = j2w68MtRecordOffset(row, col);
      const range = (page: Uint8Array) => page.subarray(o, o + J2W68_MT_RECORD_BYTES);
      if (sameBytes(range(sim.images.mt!), range(target))) continue;
      const item = `MixTop ${restoreKeyName(row, col)}`;
      if (!isJ2w68StockKey(row, col)) { out.push({ family, item, reason: 'not a stock-labelled position' }); continue; }
      const t = decodeJ2w68MixTopRecord(target, row, col);
      const at = { row, col };
      const st = [{ kind: 'mt-static', ...at, ...t.normally } as J2w68WriteRequest, `${item}: static colour`] as const;
      const br = [{ kind: 'mt-breath', ...at, r: t.breath.r, g: t.breath.g, b: t.breath.b } as J2w68WriteRequest, `${item}: breathing colour`] as const;
      const off = [{ kind: 'mt-off', ...at } as J2w68WriteRequest, `${item}: off`] as const;
      // actived ff returns the whole record to the default (claude-x-mtreset-20261123t160417z):
      // one frame reaches it from any state, and it is a clean start for the other sequences.
      const reset = [{ kind: 'mt-reset', ...at } as J2w68WriteRequest, `${item}: reset to the default record`] as const;
      const mode = (m: 0 | 3 | 4) => [{ kind: 'mt-mode', ...at, mode: m } as J2w68WriteRequest, `${item}: mode ${m}`] as const;
      let bases: (readonly (readonly [J2w68WriteRequest, string])[])[] = [];
      if (t.active === 1 && t.mode === 1) bases = [[st], [st, br, st]];
      else if (t.active === 1 && t.mode === 2) bases = [[br], [st, br]];
      else if (t.active === 0 && t.mode === 1) bases = [[off], [st, off], [st, br, st, off]];
      else if (t.active === 0 && t.mode === 2) bases = [[off, br], [st, off, br]];
      else if (t.active === 1 && t.mode === 3) bases = [[mode(3)], [st, mode(3)], [st, br, mode(3)]];
      // actived 1 + mode 0 stores on and mode 0 only (claude-x-mtreset-20261123t160417z).
      else if (t.active === 1 && t.mode === 0) bases = [[mode(0)], [st, mode(0)], [st, br, mode(0)]];
      else if (t.mode === 4) bases = t.active === 1 ? [[mode(4)], [st, mode(4)], [st, br, mode(4)]] : [[mode(4)], [off, mode(4)], [st, off, mode(4)], [off, br, mode(4)], [st, off, br, mode(4)]];
      if (!bases.length) {
        out.push({ family, item, reason: `active ${t.active}, mode ${t.mode} in the backup: no measured MixTop frame produces it` });
        continue;
      }
      const reasons = sim.firstOf(family, [[reset], ...bases, ...bases.map(sequence => [reset, ...sequence])], () => sameBytes(range(sim.images.mt!), range(target)));
      if (reasons !== null) {
        const current = decodeJ2w68MixTopRecord(sim.images.mt!, row, col);
        out.push({ family, item, reason: current.breath.a !== t.breath.a && t.breath.a !== 0
          ? `the breathing A byte (${hex(t.breath.a)} in the backup) is set only by a reset, to 00`
          : reasons.join('; ') || 'no measured MixTop sequence reproduces this record' });
      }
    }
  }
}

function planMixEnter(sim: Simulation, target: Uint8Array, out: NotRestored[]) {
  const family = 'me';
  for (let col = 0; col < 15; col++) {
    for (let row = 0; row < 5; row++) {
      const o = j2w68MeRecordOffset(row, col);
      const range = (page: Uint8Array) => page.subarray(o, o + J2W68_ME_RECORD_BYTES);
      if (sameBytes(range(sim.images.me!), range(target))) continue;
      const item = `MixEnter ${restoreKeyName(row, col)}`;
      if (!isJ2w68StockKey(row, col)) { out.push({ family, item, reason: 'not a stock-labelled position' }); continue; }
      const t = decodeJ2w68MixEnterRecord(target, row, col);
      const c = decodeJ2w68MixEnterRecord(sim.images.me!, row, col);
      if (t.follow !== c.follow || t.reserved !== c.reserved) {
        out.push({ family, item, reason: 'bytes 2–3 (follow, reserved) differ; a MixEnter frame never stores them' });
        continue;
      }
      const effect = [{ kind: 'me', row, col, patch: { mode: t.mode, custom: t.custom, r: t.r, g: t.g, b: t.b } } as J2w68WriteRequest, `${item}: press effect`] as const;
      const lock = [{ kind: 'me', row, col, patch: { locked: t.locked } } as J2w68WriteRequest, `${item}: locked flag ${t.locked} (a separate frame)`] as const;
      const reasons = sim.firstOf(family, [[effect], [lock], [effect, lock]], () => sameBytes(range(sim.images.me!), range(target)));
      if (reasons !== null) out.push({ family, item, reason: reasons.join('; ') || 'no measured MixEnter frame sequence reproduces this record' });
    }
  }
  // The unify header (claude-x-me2-20261123t145756z): mode, custom and R,G,B at
  // [6..11) are written by the ff ff frame; bytes 4–5 and 11 by no frame.
  const header = (page: Uint8Array) => page.subarray(4, J2W68_ME_HEADER_BYTES);
  if (!sameBytes(header(sim.images.me!), header(target))) {
    const fixed = (page: Uint8Array) => [page[4], page[5], page[11]].join(',');
    if (fixed(sim.images.me!) !== fixed(target)) {
      out.push({ family, item: 'MixEnter header bytes 4–5 and 11', reason: 'no frame writes them' });
    } else {
      const unify = [{ kind: 'me-unify', mode: target[6], custom: target[7], r: target[8], g: target[9], b: target[10] } as J2w68WriteRequest,
        `MixEnter unify header: mode ${target[6]}, custom ${target[7]}, R,G,B ${[8, 9, 10].map(i => hex(target[i])).join(' ')} (used for every key while enter_unify is on)`] as const;
      const reasons = sim.firstOf(family, [[unify]], () => sameBytes(header(sim.images.me!), header(target)));
      if (reasons !== null) out.push({ family, item: 'MixEnter unify header (bytes 6–10)', reason: reasons.join('; ') || 'the unify frame does not reproduce it' });
    }
  }
}

function planG24(sim: Simulation, target: Uint8Array, out: NotRestored[]) {
  if (sim.images.g24![0] !== target[0]) {
    try {
      sim.write('g24', { kind: 'g24', speed: target[0] as 1 | 2 | 3 | 4 }, `AirRate ${sim.images.g24![0]} → ${target[0]} (saves itself)`);
    } catch (failure) {
      out.push({ family: 'g24', item: 'AirRate', reason: reasonOf(failure) });
    }
  }
  if (!sameBytes(sim.images.g24!.subarray(1), target.subarray(1))) {
    out.push({ family: 'g24', item: 'G24_INIT bytes 1–4', reason: 'the firmware address of g24_config; no frame writes it' });
  }
}

const devReasons: Partial<Record<typeof J2W68_DEV_CFG_FIELDS[number], string>> = {
  devMode: 'dev_mode changes are refused (not part of the measured write set)',
  transMode: 'trans_mode changes are refused (the stock UI warns that it changes sleep behaviour)',
  pfmMode: 'The performance mode is a separate action that saves DEV_INIT and reboots the keyboard (Beast or Eye only; Balance and Energy are never sent), discarding every unsaved edit including this restore; set it on its own after the restore is saved',
  fpsEnhance: 'FPS Enhance is a separate action that saves DEV_INIT and reboots the keyboard, discarding every unsaved edit including this restore; set it on its own after the restore is saved',
  reserved: 'DEV_INIT byte 13 is not transmitted',
};

function planDev(sim: Simulation, target: Uint8Array, out: NotRestored[]) {
  J2W68_DEV_CFG_FIELDS.forEach((field, i) => {
    if (sim.images.dev![i] === target[i]) return;
    const item = `DEV_INIT ${field}`;
    if (!(J2W68_DEV_WRITABLE_FIELDS as readonly string[]).includes(field)) {
      out.push({ family: 'dev', item, reason: devReasons[field] ?? 'not writable' });
      return;
    }
    try {
      sim.write('dev', { kind: 'dev', field: field as typeof J2W68_DEV_WRITABLE_FIELDS[number], value: target[i] }, `${item}: ${sim.images.dev![i]} → ${target[i]}`);
    } catch (failure) {
      out.push({ family: 'dev', item, reason: reasonOf(failure) });
    }
  });
}

// ---------------------------------------------------------------------------
// Device restore

const driverKinds: readonly string[] = ['dev', 'light', 'mb', 'mc', 'mt-static', 'mt-breath', 'mt-off', 'mt-reset', 'mt-mode'];

export function planDeviceRestore(
  backup: DeviceBackup, shown: { images: J2w68Images; bankTokens: J2w68BankTokens }, options: RestoreOptions = {},
): RestorePlan {
  const families = options.families ?? restoreFamilies;
  const saves = options.saves ?? [];
  const tokens = options.restoreTokens === true;
  if (backup.firmware !== J2W68_VERIFIED_FIRMWARE) {
    return refused(shown.images, `The backup was made on firmware ${backup.firmware}; restore is verified only on ${J2W68_VERIFIED_FIRMWARE}. No settings frame was sent.`);
  }
  const missing = (['dev', 'm1', 'm2', 'm3', 'p1', 'p2', 'p3', 'light', 'mb', 'mt', 'me', 'mc', 'combo', 'g24'] as J2w68ImageKey[])
    .filter(key => !shown.images[key]);
  if (missing.length) return refused(shown.images, `Read the whole keyboard before planning a restore (missing ${missing.join(', ')}). No settings frame was sent.`);
  const sim = new Simulation(shown.images);
  const out: NotRestored[] = [];
  const saveOptions: RestoreSave[] = [];

  ([0, 1, 2] as const).forEach(bank => {
    const key = J2W68_BANK_KEYS[bank];
    if (!families.includes(key)) return;
    const first = sim.steps.length;
    planBank(sim, bank, backup.images[key], out, 'backup');
    const wrote = sim.steps.length > first;
    if (wrote) {
      saveOptions.push(key);
      if (saves.includes(key)) {
        sim.save(key, { kind: 'mag', bank, ...(tokens ? { restoreToken: { token: backup.bankTokens[key], image: backup.images[key] } } : {}) },
          `Save M${bank + 1}${tokens ? ' (with the backup token if the bank is then identical to the backup)' : ''}`);
      }
    }
    const now = shown.bankTokens[key as J2w68BankKey];
    if (now !== undefined) tokenNote(out, key, `M${bank + 1}`, now, backup.bankTokens[key], wrote && saves.includes(key), tokens);
  });
  if (families.some(family => family === 'p1' || family === 'p2' || family === 'p3')) {
    planProgramming(sim, backup, families, saves, options, out, saveOptions, tokens);
  }
  if (families.includes('combo')) planCombo(sim, backup.images.combo, out);
  if (families.includes('g24')) planG24(sim, backup.images.g24, out);
  if (families.includes('me')) {
    const first = sim.steps.length;
    planMixEnter(sim, backup.images.me, out);
    const wrote = sim.steps.length > first;
    if (wrote) {
      saveOptions.push('me');
      if (saves.includes('me')) {
        sim.save('me', { kind: 'mix-enter', ...(tokens ? { restoreToken: { token: tokenOf(backup.images.me), image: backup.images.me } } : {}) },
          `Save MixEnter${tokens ? ' (with the backup token if the page is then identical to the backup)' : ''}`);
      }
    }
    tokenNote(out, 'me', 'MixEnter', tokenOf(sim.images.me!), tokenOf(backup.images.me), wrote && saves.includes('me'), tokens);
  }
  if (families.includes('light')) planLight(sim, backup.images.light, out);
  if (families.includes('mb')) planMb(sim, backup.images.mb, out);
  if (families.includes('mc')) planMc(sim, backup.images.mc, out);
  if (families.includes('mt')) planMixTop(sim, backup.images.mt, out);
  if (families.includes('dev')) planDev(sim, backup.images.dev, out);
  if (sim.steps.some(step => step.kind === 'write' && driverKinds.includes(step.request.kind))) {
    saveOptions.push('driver');
    if (saves.includes('driver')) sim.save('dev', { kind: 'driver' }, 'Save device settings and lighting (08 f2: DEV_INIT, 0x11, 0x06, 0x09, 0x07)');
  }
  if (backup.calibration) {
    const now = shown.images.cal;
    const compared = !now ? 'the keyboard\'s calibration was not read' : sameBytes(now, backup.calibration)
      ? 'the keyboard holds the same calibration' : 'the keyboard\'s calibration differs from the backup';
    out.push({ family: 'cal', item: 'Key calibration (page 0x18)', reason: `calibration is written only by calibrating; the backup keeps it as read-only data (${compared})` });
  }
  return finish(sim, shown.images, out, saveOptions);
}

// ---------------------------------------------------------------------------
// Clean stale macro words on the active layer (a standalone action).
//
// For each record of the active layer that holds six nonzero words but no macro,
// the 2-step macro, remap-over and reset sequence leaves the factory record; a
// record that held an assignment gets it again afterwards. The result must equal
// the record as before with zero words, or nothing is planned for it.
export function planStaleWordClean(shown: J2w68Images, positions?: readonly { row: number; col: number }[]): RestorePlan {
  const dev = shown.dev;
  if (!dev || dev[2] > 2) return refused(shown, 'Read Programming layers first; no settings frame was sent.');
  const layer = dev[2] as 0 | 1 | 2;
  const key = J2W68_PROGRAMMING_KEYS[layer];
  const page = shown[key];
  if (!page) return refused(shown, `Read Programming layer ${layer + 1} first; no settings frame was sent.`);
  const sim = new Simulation(shown);
  const out: NotRestored[] = [];
  const list = positions ?? staleWordRecords(page);
  for (const { row, col } of list) {
    const item = `Layer ${layer + 1} ${restoreKeyName(row, col)}`;
    if (!hasWords(sim.images[key]!, row, col) || isMacroRecord(sim.images[key]!, row, col)) continue;
    if (!isJ2w68MacroOrComboKey(row, col)) { out.push({ family: key, item, reason: 'Fn and unlabelled positions cannot hold a macro, so their stale words cannot be cleared' }); continue; }
    const target = Uint8Array.from(sim.images[key]!);
    target.fill(0, recordAt(row, col) + J2W68_KEY_FIELD.progWords, recordAt(row, col) + J2W68_KEY_FIELD.progWords + 24);
    const assignment = assignmentOf(target, layer, row, col, undefined);
    if ('reason' in assignment) { out.push({ family: key, item, reason: assignment.reason }); continue; }
    const sequence = staleWordWipe(layer, row, col);
    if (assignment.request) sequence.push([assignment.request, `${item}: ${describe(assignment.request)} again`]);
    // A locked record is unlocked first and locked again last.
    if (assignment.lock) {
      sequence.unshift([{ kind: 'key-lock', layer, row, col, locked: 0 }, `${item}: unlock (stock "disable" flag off)`]);
      sequence.push([{ kind: 'key-lock', layer, row, col, locked: 1 }, `${item}: lock again`]);
    }
    const range = (bytes: Uint8Array) => bytes.subarray(recordAt(row, col), recordAt(row, col) + J2W68_KEY_RECORD_BYTES);
    const reasons = sim.firstOf(key, [sequence], () => sameBytes(range(sim.images[key]!), range(target)));
    if (reasons !== null) out.push({ family: key, item, reason: reasons.join('; ') || 'the sequence does not reproduce the record with zero words' });
  }
  return finish(sim, shown, out, sim.steps.length ? [key] : []);
}

// Records of a page that hold stale words: nonzero words without a macro.
export function staleWordRecords(page: Uint8Array) {
  const list: { row: number; col: number }[] = [];
  for (let index = 0; index < 75; index++) {
    const row = Math.floor(index / 15);
    const col = index % 15;
    if (hasWords(page, row, col) && !isMacroRecord(page, row, col)) list.push({ row, col });
  }
  return list;
}
