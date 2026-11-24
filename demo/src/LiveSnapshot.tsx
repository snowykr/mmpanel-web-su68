import { useEffect, useId, useMemo, useState } from 'react';
import { su68Labels, su68Matrix } from './su68Matrix';
import { Su68Board } from './Su68Board';
import { lightEffects } from '../../tools/encode_j2w68_remap';
import { j2w68ComboPageSelector } from '../../tools/decode_j2w68';
import type { Su68BatchChange } from './liveReadSession';
import { su68BatchValueMax, type LiveBatchSummary, type LivePageSummary } from './useLiveRead';
import { LiveWrites, type LiveWritesProps } from './LiveWrites';
import { compareBankSnapshots, exportSnapshot, readStoredProfile, type BankSnapshot, type SnapshotExport, type StoredProfile } from './snapshotProfile';
import { LiveBackup, PlanView, ProgressLine, restoreRamNote, type RunProgress } from './LiveBackup';
import { planProfileApply, type RestorePlan } from './restorePlan';
import type { DeviceBackupFile } from './deviceBackup';
import type { J2w68KnownMacroSteps } from '../../tools/j2w68_transaction';

const rawFields = [
  { key: 'rtFlag', label: 'RT flag', max: 1 },
  { key: 'rtHead', label: 'RT head', max: 65535 },
  { key: 'rtPress', label: 'RT press', max: 65535 },
  { key: 'rtRelease', label: 'RT release', max: 65535 },
  { key: 'fixedPress', label: 'Fixed press', max: 65535 },
  { key: 'fixedRelease', label: 'Fixed release', max: 65535 },
  { key: 'fixedDead', label: 'Fixed dead', max: 65535 },
] as const;

type MagneticField = typeof rawFields[number]['key'];
type KeyPatch = Record<MagneticField, number>;
type KeyDraft = Partial<Record<MagneticField, string>>;
type MatrixPosition = { row: number; column: number };
type MatrixRecord = MatrixPosition & KeyPatch;
type Snapshot = BankSnapshot;

// What a MAG_CFG single reset writes (J2W68_MAG_RESET_DEFAULT in tools/j2w68_expect.ts).
const magResetDefault: KeyPatch = { rtFlag: 1, rtHead: 50, rtPress: 30, rtRelease: 30, fixedPress: 180, fixedRelease: 30, fixedDead: 0 };
export const magResetLabel = 'Reset to firmware default (RT on, head 50, press 30, release 30, fixed press 180, release 30, dead 0)';

type LiveSnapshotProps = {
  status: 'idle' | 'reading' | 'ready' | 'error';
  error: string | null;
  snapshot: Snapshot | null;
  batch: LiveBatchSummary | null;
  restorePosition: MatrixPosition | null;
  bank: 1 | 2 | 3;
  setBank: (bank: 1 | 2 | 3) => void;
  firmware: string | null;
  pageCrcs: readonly { opcode: number; crc: number }[] | null;
  page: LivePageSummary | null;
  trace: readonly string[];
  onActivateMagneticBank: (bank: 1 | 2 | 3) => void;
  onReadInfo: () => void;
  onReadPageCrcs: () => void;
  onReadPage: (selector: number) => void;
  onReadLayer1Macro: () => void;
  onRead: () => void;
  onDisconnect: () => void;
  onApply: (row: number, column: number, patch: KeyPatch) => void;
  onApplyMagneticBatch: (positions: readonly MatrixPosition[], change: Su68BatchChange) => void;
  onRestore: () => void;
  canRestore: boolean;
  // MAG_CFG single reset of one record (08 31 02): the firmware default, not a restoration.
  onResetMagnetic?: (row: number, column: number) => void;
  // Verified-write panels; absent when the component is mounted without a live device.
  scene?: LiveWritesProps['scene'];
  writeNote?: { text: string; tone: 'status' | 'alert' } | null;
  onReadScene?: LiveWritesProps['onReadScene'];
  onWrite?: LiveWritesProps['onWrite'];
  onSave?: LiveWritesProps['onSave'];
  unsaved?: LiveWritesProps['unsaved'];
  macroSteps?: LiveWritesProps['macroSteps'];
  selfSavedUnknown?: LiveWritesProps['selfSavedUnknown'];
  onWriteCounterStrafe?: LiveWritesProps['onWriteCounterStrafe'];
  onWriteBatch?: LiveWritesProps['onWriteBatch'];
  onSetRebootSetting?: LiveWritesProps['onSetRebootSetting'];
  rebootConfirmation?: LiveWritesProps['rebootConfirmation'];
  // Planned runs: profile apply, full-device backup and restore, cleaning stale macro words.
  progress?: RunProgress;
  fullFirmware?: string | null;
  onReadAll?: () => void;
  backupFile?: () => DeviceBackupFile;
  onRunPlan?: (plan: RestorePlan, label: string) => void;
  sessionMacroSteps?: readonly J2w68KnownMacroSteps[];
};

type ApplyProps = {
  scene: LiveWritesProps['scene'];
  onReadScene?: LiveWritesProps['onReadScene'];
  onRunPlan?: (plan: RestorePlan, label: string) => void;
  progress?: RunProgress;
};

function downloadSnapshot(snapshot: Snapshot, filename = `su68-m${snapshot.bank}-snapshot.json`) {
  downloadJson(exportSnapshot(snapshot), filename);
}

function downloadJson(data: SnapshotExport | StoredProfile, filename: string) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Explicit read-only page probes beyond the startup set.
const pageCandidates = [0x02, 0x04, 0x06, 0x13] as const;
const auxiliaryPages = [[0x07, 'MixTop'], [0x08, 'MixEnter'], [0x09, 'MixCircle'], [0x0f, 'wireless configuration']] as const;

function ProgrammingReadback({ selector, bindings, macroDescriptor, macro }: LivePageSummary) {
  const layer = selector === 0x02 ? 1 : selector === 0x04 ? 2 : selector === 0x13 ? 3 : null;
  if (layer === null) return null;
  return (
    <div className="muted">
      <p>Programming layer {layer} from the last read. Reading the page does not select that layer.</p>
      <p role="status">{macroDescriptor === null
        ? 'Macro descriptor step count unknown: the page did not match the measured fragment shape.'
        : `Macro descriptor step count: ${macroDescriptor.allStepCount}. Candidate mode-1 record total: ${macroDescriptor.recordStepTotal} (${macroDescriptor.allStepCount === macroDescriptor.recordStepTotal ? 'matches header' : 'does not match header'}).${macro ? '' : ' No macro sequence was read.'}`}</p>
      {macro && <>
        <p role="status">Layer 1 record {macro.recordIndex}: read {macro.steps.length} stored keyboard steps.</p>
        <p>Raw macro descriptor: roll {macro.flags.roll}, combo {macro.flags.combo}, roll delay {macro.flags.rollDelay}. Measured playback: roll 0 with combo 0 plays once per press, roll 1 repeats while held with the roll delay between runs, combo 1 holds all press steps while the key is held.</p>
        <ol aria-label="Stored macro steps">{macro.steps.map((step, index) => <li key={index}>
          {step.status === 1 ? 'Press' : 'Release'} row {step.keyRow}, column {step.keyColumn}; delay {step.interval} ms.
        </li>)}</ol>
      </>}
      {!bindings ? <p>Binding fields are unknown: the page did not match the verified fragment shape.</p> : <>
        <ul aria-label={`Programming layer ${layer} binding readback`}>
          {bindings.map(binding => <li key={binding.keyIndex}>
            Record {binding.keyIndex}: {binding.kind === 'target'
              ? `target row ${binding.row}, column ${binding.column}${binding.column === 0 ? ' (modifier slot)' : ''}${layer < 3 ? ' (assignment type unknown)' : ''}`
              : binding.kind === 'media' ? `media type ${binding.mediaType}, index ${binding.mediaIndex}`
              : binding.kind === 'fn' ? 'FN marker (no target readback)'
              : binding.kind === 'dks' ? 'DKS marker (trigger unknown)' : 'unknown assignment'}.
          </li>)}
        </ul>
        <p>Unlisted records and fields are unknown. This readback is not an undo or backup.</p>
      </>}
    </div>
  );
}

const profileKey = 'su68.profiles.v1';

function loadProfiles(): StoredProfile[] {
  try {
    const stored = JSON.parse(localStorage.getItem(profileKey) ?? '[]');
    if (!Array.isArray(stored)) return [];
    const byName = new Map<string, StoredProfile>();
    for (const value of stored) {
      const profile = readStoredProfile(value);
      if (profile) byName.set(profile.name, profile);
    }
    return [...byName.values()];
  } catch { return []; }
}

// Applies a saved single-bank profile to a bank: one verified type-1 write per
// differing record, planned against the bank as last read, then optionally Save Mx.
function ProfileApply({ profile, reading, scene, onReadScene, onRunPlan, progress }: { profile: StoredProfile; reading: boolean } & ApplyProps) {
  const [target, setTarget] = useState<0 | 1 | 2>((profile.snapshot.bank - 1) as 0 | 1 | 2);
  const [save, setSave] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const images = scene?.images;
  const plan = useMemo(() => images ? planProfileApply(profile.snapshot, target, images, { save }) : null, [profile, target, images, save]);
  const label = `Apply profile ${profile.name} to M${target + 1}`;
  if (!onRunPlan || !onReadScene) return null;
  const shownBank = target === 0 ? images?.m1 : target === 1 ? images?.m2 : images?.m3;
  return (
    <section aria-label="Apply profile to a bank">
      <p className="muted">Writes this profile's records into a bank of the keyboard: each differing stock-labelled record is one verified type-1 transaction (rt_on and the six LE16 fields), planned from the bank as last read and checked against a fresh read when it runs; records equal to the bank send nothing. The run stops at the first record that is not confirmed and reports how many were done. {restoreRamNote}</p>
      <div className="two-up">
        <label className="field"><span>Apply to bank</span>
          <select value={target} disabled={reading} onChange={event => { setTarget(Number(event.currentTarget.value) as 0 | 1 | 2); setConfirming(false); }}>
            <option value={0}>M1</option><option value={1}>M2</option><option value={2}>M3</option>
          </select>
        </label>
        <label className="muted"><input type="checkbox" checked={save} disabled={reading} onChange={() => { setSave(value => !value); setConfirming(false); }} />{' '}
          Save M{target + 1} after the writes</label>
      </div>
      {profile.snapshot.bank !== target + 1 && <p className="muted">The profile was read from M{profile.snapshot.bank}; it is applied record by record to M{target + 1}.</p>}
      <div className="button-row">
        <button className="quiet" type="button" disabled={reading} onClick={() => onReadScene(['dev', 'm1', 'm2', 'm3'])}>Read banks for apply</button>
        <button className="primary" type="button" disabled={reading || !plan || !!plan.refused || plan.steps.length === 0 || confirming}
          onClick={() => setConfirming(true)}>Apply profile to M{target + 1} ({plan?.steps.length ?? 0} transactions)</button>
      </div>
      {!shownBank ? <p className="muted" role="status">Read the banks to plan the apply.</p> : plan && <PlanView plan={plan} title={label} />}
      {confirming && plan && <div role="group" aria-label="Confirm profile apply">
        <p className="status" role="alert">{`Send ${plan.writes} type-1 write(s)${plan.saves ? ` and Save M${target + 1}` : ''} to the keyboard, one verified transaction at a time?${plan.saves ? '' : ' The bank stays RAM only until it is saved.'}`}</p>
        <div className="button-row">
          <button className="primary" type="button" disabled={reading} onClick={() => { setConfirming(false); onRunPlan(plan, label); }}>Start apply</button>
          <button className="quiet" type="button" onClick={() => setConfirming(false)}>Cancel</button>
        </div>
      </div>}
      <ProgressLine progress={progress?.label === label ? progress : null} />
    </section>
  );
}

function OpenedProfile({ profile, snapshot, reading, ...apply }: { profile: StoredProfile; snapshot: Snapshot | null; reading: boolean } & ApplyProps) {
  const { bank, crc, activeMagneticLayer } = profile.snapshot;
  const comparison = !reading && snapshot ? compareBankSnapshots(profile.snapshot, snapshot) : null;
  const describe = (bytes: { offset: number; saved: number; current: number }[]) => bytes.map(({ offset, saved, current }) =>
    `[${offset}] ${saved.toString(16).padStart(2, '0')} → ${current.toString(16).padStart(2, '0')}`).join('; ');
  return (
    <section aria-label="Opened snapshot">
      <p><strong>{profile.name}</strong> · M{bank} · Cache token 0x{crc.toString(16).padStart(8, '0')} · active bank {activeMagneticLayer <= 2 ? `M${activeMagneticLayer + 1}` : `unknown (${activeMagneticLayer})`}</p>
      <button className="quiet" type="button" onClick={() => downloadJson(profile, `su68-m${bank}-profile.json`)}>Export opened profile JSON</button>
      {reading ? <p className="muted">Reading the live snapshot…</p> : !comparison ?
        <p className="muted">Read an M{bank} snapshot above to compare the same bank.</p> : <>
          <p className="muted" role="status">{comparison.records.length === 0 && comparison.trailer.length === 0
            ? 'All bank bytes match the current M' + bank + ' snapshot.'
            : `${comparison.records.length} changed record(s); ${comparison.trailer.length} changed trailing byte(s).`}{' '}
            {comparison.crcChanged && 'The reported cache token differs. '}{comparison.activeLayerChanged && 'The reported active magnetic bank differs.'}
          </p>
          {comparison.records.length > 0 && <div className="key-scroll"><table>
            <caption>Changed record bytes: saved → current (hex values, decimal offsets)</caption>
            <thead><tr><th scope="col">Record</th><th scope="col">Byte changes</th></tr></thead>
            <tbody>{comparison.records.map(({ row, column, bytes }) => <tr key={positionId({ row, column })}>
              <th scope="row">Row {row}, column {column}</th><td>{describe(bytes)}</td>
            </tr>)}</tbody>
          </table></div>}
          {comparison.trailer.length > 0 && <p className="muted">Uninterpreted trailing bytes: {describe(comparison.trailer)}</p>}
        </>}
      <ProfileApply key={profile.name} profile={profile} reading={reading} {...apply} />
    </section>
  );
}

function LiveProfiles({ snapshot, reading, ...apply }: { snapshot: Snapshot | null; reading: boolean } & ApplyProps) {
  const [profiles, setProfiles] = useState(loadProfiles);
  const [name, setName] = useState('');
  const [openedName, setOpenedName] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [storageError, setStorageError] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const opened = profiles.find(profile => profile.name === openedName);
  useEffect(() => {
    if (!dirty) return;
    try { localStorage.setItem(profileKey, JSON.stringify(profiles)); setStorageError(false); }
    catch { setStorageError(true); }
  }, [dirty, profiles]);
  function save(profile: StoredProfile) {
    setProfiles(current => [...current.filter(entry => entry.name !== profile.name), profile]);
    setOpenedName(profile.name);
    setDirty(true);
  }
  function remove(profileName: string) {
    setProfiles(current => current.filter(entry => entry.name !== profileName));
    if (openedName === profileName) setOpenedName(null);
    setDirty(true);
  }
  return (
    <details>
      <summary>Profiles — host-only snapshot library ({profiles.length})</summary>
      <div className="detail-body">
        <p className="muted">Profiles contain one magnetic bank, not a full-device backup (see "Full-device backup and restore"). Opening, importing, exporting and comparing never write to the keyboard; "Apply profile" writes the opened profile's records back to a bank as verified transactions. Records the type-1 frame cannot reproduce (a different reserved byte, an unmeasured RT flag, unlabelled positions, the trailing bytes) are listed and not written.</p>
        {storageError && <p role="alert">Browser storage could not be updated. Export the profile to retain it.</p>}
        <div className="preset-form">
          <label className="field"><span>Profile name</span>
            <input type="text" maxLength={40} value={name} placeholder="e.g. baseline 2026-11-21" onChange={event => setName(event.currentTarget.value)} />
          </label>
          <button className="quiet" type="button" disabled={reading || !snapshot || name.trim().length === 0} onClick={() => {
            if (!snapshot) return;
            save({ name: name.trim(), savedAt: new Date().toISOString(), snapshot: exportSnapshot(snapshot) });
            setName('');
          }}>Save current snapshot</button>
        </div>
        <label className="field"><span>Import profile JSON</span>
          <input type="file" accept="application/json" onChange={async event => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (!file) return;
            try {
              const parsed = JSON.parse(await file.text());
              const normalized = readStoredProfile(parsed)
                ?? readStoredProfile({ name: file.name.replace(/\.json$/i, ''), savedAt: new Date().toISOString(), snapshot: parsed });
              if (!normalized) throw new Error('Not a consistent SU68 matrix snapshot');
              save(normalized);
              setImportError(null);
            } catch (failure) {
              setImportError(`Import failed: ${failure instanceof Error ? failure.message : String(failure)}`);
            }
          }} />
        </label>
        {importError && <p role="alert">{importError}</p>}
        <ul className="preset-list">
          {profiles.map(profile => (
            <li key={profile.name}>
              <div>{profile.name}<br /><span className="muted">M{profile.snapshot.bank} · {profile.snapshot.records.length} records · saved {profile.savedAt.slice(0, 10)}</span></div>
              <div className="button-row">
                <button className="quiet" type="button" aria-pressed={openedName === profile.name}
                  aria-label={`Open ${profile.name}`} onClick={() => setOpenedName(profile.name)}>Open</button>
                <button className="quiet" type="button" aria-label={`Delete ${profile.name}`} onClick={() => remove(profile.name)}>Delete</button>
              </div>
            </li>
          ))}
        </ul>
        {profiles.length === 0 && <p className="muted">No saved profiles yet.</p>}
        {opened && <OpenedProfile profile={opened} snapshot={snapshot} reading={reading} {...apply} />}
      </div>
    </details>
  );
}

const capabilityRows = [
  ['Every write', 'fresh complete preimage must equal the shown image; one frame; complete readback must equal the exact expected image, other read images unchanged; otherwise unconfirmed (no retry, no rollback)'],
  ['Persistence', 'writes are RAM only (lost on reconnect or power cycle) until the matching save; AirRate and Combo slots save themselves; any Fn release on the keyboard also saves device settings and lighting'],
  ['Read M1/M2/M3 matrix', 'verified here'],
  ['Magnetic records', 'all seven raw fields of any record in M1, M2 or M3, active or not; the stock single-key reset to the firmware default record (RT on, 50/30/30/180/30/0; not a restoration; verified on the real keyboard); verified against all three banks and DEV_INIT; save per bank'],
  ['Magnetic bank activation', 'any bank; one-field DEV write verified against DEV_INIT and all three banks'],
  ['Programming', 'remap (to a key or a stock mouse target, optionally rapid fire), DKS (to a key or a mouse button; with a key optionally the interval applied to all 75 keys of the layer, verified on the real keyboard), FN (layer_num 0–3), named media commands, lock/unlock (the stock "disable" flag) and single reset of any key on the active layer; a set replaces another assignment and ends a macro (its count and flags stay until a reset); complete-page readback; save per layer; stale macro words can be cleaned (macro, remap over it, reset); mouse targets, rapid fire, DKS mouse button, named media and lock verified on the real keyboard, physical effects not observed'],
  ['Counter-strafe', 'Off, WASD DKS and SNAP (stock MMPanel\'s "SOCD": fixed last-input priority on A/D, physically measured; no configurable pair); each selector carries the page\'s macro step total (it overwrites all_step; verified on the real keyboard with a layer-3 macro); verifies the full layer 3 page'],
  ['Lighting', 'all 18 LIGHT_CFG fields (switch fields 0/1, or any raw value behind an explicit control); backlight presets with their stored fields, and NONE, Associate and DARK (mode byte only); EQ configuration (gains sent, not readable back); all 16 MixCircle modes (13 with a record, 0/14/15 mode byte only); every non-EQ preset, NONE/Associate/DARK, all 16 MixCircle modes, all 18 LIGHT_CFG fields and a raw switch value 2 verified on the real keyboard, light output not observed'],
  ['Per-key lighting', 'MixTop (resting per-key layer): static colour, breathing colour, off, reset to the default record, and the mode-only frames mode 0, gradient (3) and mode 4 (verified on the real keyboard, light output not observed); MixEnter (press effect): effect mode 1–5, custom colour, locked (stock "disable") flag, key reset, and the unify header with its reset (verified on the real keyboard; effect not observed); one key or a checked-key batch; verified against the complete page 0x07 or 0x08; MixTop saved with device settings and lighting, MixEnter with Save MixEnter; every single-key action, the checked-key batch and both saves verified on the real keyboard (operator-observed effects except MixEnter CUSTOM and the locked flag)'],
  ['Device settings', 'Windows-key lock, wireless sleep, sleep delays, fast sleep, Fn/Alt swap, Combo flag; raw values; each written and undone on the real keyboard; Win lock suppresses the Win key, Fn/Alt swap showed no effect on a wired Windows host, other effects and delay units unverified'],
  ['FPS Enhance', 'separate confirmed action: one DEV frame that saves DEV_INIT and reboots the keyboard (every other unsaved edit is lost); verified by reading DEV_INIT after the keyboard returns; physical effect unmeasured; off and on verified on the real keyboard'],
  ['Performance mode', 'separate confirmed action like FPS Enhance: Beast (pfm_mode 0) or Eye (1) only, one DEV frame that saves DEV_INIT and reboots the keyboard, verified by reading DEV_INIT after it returns; Balance (2) is never sent because it made the wired SU68 drop off USB after every boot, Energy (3) is untested and never sent; physical effect unmeasured; Beast and Eye verified on the real keyboard'],
  ['2.4 GHz AirRate', 'raw 1–4 (all four verified on the real keyboard; 2 and 3 are stored as sent); self-saving; the SU68 is wired-only, so no value has an expected effect'],
  ['Profile apply', 'writes a saved single-bank profile to M1, M2 or M3: one verified type-1 write per differing record, stops at the first unconfirmed, optional Save Mx; verified on the real keyboard'],
  ['Full-device backup and restore', 'backup of all 14 images, tokens, firmware and known macro steps; restore planned from a fresh full read with only the verified writes above, every unrestorable item listed, optional saves per table; verified on the real keyboard, also with lock, mouse, rapid-fire, DKS mouse, disabled Combo and unify-header records'],
  ['Macros', 'set, edit and clear a macro (1–300 balanced key or mouse-button steps; keys are stock keys, not Fn) on the active layer; repeat while held and press-and-hold may both be on; the page is verified, the steps only after "Save Programming layer" reads them back; macros up to 300 steps, mouse steps and both playback flags verified on the real keyboard (layers 1–3; a 300-step Set sends 301 frames 60 ms apart and takes about 20–25 s)'],
  ['Combo slots', 'set trigger keys (2–5), command keys (1–5) and reset of slots 1–10, enable/disable a slot (is_actived) and clear all slots; each write saves itself; set and reset verified on the real keyboard (slots 1 and 10), enable/disable and clear all verified on the real keyboard too (a disabled slot is never reset or cleared)'],
  ['Macro descriptors', 'read-only listing'],
  ['dev/transport modes, Balance and Energy performance modes, Fn as a macro or Combo key', 'no device controls in this build (Fn has no HID code and its release saves the 08 f2 group)'],
  ['Firmware update, bootloader, factory reset, calibration, lag test, apply-to-all', 'excluded by the safety gates'],
] as const;

function LiveCapabilities() {
  return (
    <details>
      <summary>Capability matrix</summary>
      <div className="detail-body">
        <table>
          <caption>What this build does and does not do</caption>
          <thead><tr><th scope="col">Capability</th><th scope="col">Status</th></tr></thead>
          <tbody>
            {capabilityRows.map(([capability, status]) => (
              <tr key={capability}><td>{capability}</td><td>{status}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function positionId({ row, column }: MatrixPosition) {
  return `${row}:${column}`;
}

function changedPatch({ row, column, ...original }: MatrixRecord, draft: KeyDraft): KeyPatch | null {
  const patch = { ...original };
  for (const { key, max } of rawFields) {
    const input = draft[key];
    const value = input === undefined ? original[key] : Number(input);
    if (input === '' || !Number.isInteger(value) || value < 0 || value > max) return null;
    patch[key] = value;
  }
  return rawFields.some(({ key }) => patch[key] !== original[key]) ? patch : null;
}

function LiveKeyMap({ snapshot, selected, onSelect }: { snapshot: Snapshot | null; selected: string; onSelect: (position: string) => void }) {
  const records = new Map((snapshot?.records ?? []).map(record => [positionId(record), record]));
  return (
    <Su68Board label="Live key map" className="matrix-grid" renderKey={({ row: rowIndex, column, label }, style) => {
      const id = `${rowIndex}:${column}`;
      const record = records.get(id);
      return (
        <button key={id} type="button" className="key-cell" style={style} aria-pressed={selected === id}
          aria-label={`${label}, row ${rowIndex}, column ${column}`} onClick={() => onSelect(id)}>
          <span className="key-label">{label}</span>
          <span className="key-value">{record ? record.fixedPress : '—'}</span>
        </button>
      );
    }} />
  );
}

function LiveKeyEditor({ status, snapshot, restorePosition, onApply, onRestore, canRestore, onResetMagnetic, selected, setSelected }: Pick<LiveSnapshotProps, 'status' | 'snapshot' | 'restorePosition' | 'onApply' | 'onRestore' | 'canRestore' | 'onResetMagnetic'> & { selected: string; setSelected: (position: string) => void }) {
  const [draft, setDraft] = useState<{ snapshot: Snapshot | null; position: string; values: KeyDraft }>({ snapshot, position: selected, values: {} });
  const isCurrentDraft = draft.snapshot === snapshot && draft.position === selected;
  if (!isCurrentDraft) setDraft({ snapshot, position: selected, values: {} });

  const record = snapshot?.records.find(entry => positionId(entry) === selected);
  const values = isCurrentDraft ? draft.values : {};
  const reading = status === 'reading';
  const unsupportedFlag = record !== undefined && record.rtFlag !== 0 && record.rtFlag !== 1;
  const editDisabled = reading || !snapshot;
  const fieldsDisabled = editDisabled || !record || unsupportedFlag;
  const patch = !fieldsDisabled && record ? changedPatch(record, values) : null;
  const reserved = record && snapshot ? snapshot.rawBank[14 * (record.row * 15 + record.column) + 1] : undefined;
  const isResetDefault = !!record && rawFields.every(({ key }) => record[key] === magResetDefault[key]);
  const resetBlocked = editDisabled || !record || reserved !== 0 || isResetDefault;

  return (
    <details open>
      <summary>Live per-key magnetic editor{snapshot ? ` (M${snapshot.bank})` : ''}</summary>
      <div className="detail-body">
        <p className="muted">Key labels come from MMPanel’s stock J2W68 layout. On this sample, coded light-touch passes confirmed the magnetic position of all 64 keys other than Win, both Alt keys and Fn (claude-phys6).</p>
        <p className="muted">Edits the record of the snapshot's bank (M1, M2 or M3), whether or not that bank is active. The write is built from the fresh bank and verified against all three banks and DEV_INIT; an unconfirmed write is never retried or rolled back. "Restore previous record" is a new forward write of the old values.</p>
        <label className="field"><span>Matrix key</span>
          <select value={selected} disabled={editDisabled} onChange={event => setSelected(event.currentTarget.value)}>
            {su68Matrix.map(position => (
              <option key={positionId(position)} value={positionId(position)}>{position.label} (row {position.row}, column {position.column})</option>
            ))}
          </select>
        </label>
        {snapshot && !record && <p className="status" role="status">The selected matrix record is not in this snapshot.</p>}
        {unsupportedFlag && <p className="status" role="status">Editing is disabled because this record’s RT flag is neither 0 nor 1.</p>}
        <p className="muted">Fixed press is the actuation point; RT flag enables rapid trigger and RT press/release set its thresholds. RT head, fixed release, and fixed dead are writable here because the verified record layout carries them, but their firmware meaning and ranges are unverified. Values are raw protocol integers, not millimeters. Other fields are preserved.</p>
        <div className="two-up">
          {rawFields.map(({ key, label, max }) => (
            <label className="field" key={key}><span>{label} (raw)</span>
              <input type="number" inputMode="numeric" min={0} max={max} step={1} required value={values[key] ?? record?.[key] ?? ''}
                disabled={fieldsDisabled}
                onChange={event => setDraft({ snapshot, position: selected, values: { ...values, [key]: event.currentTarget.value } })} />
            </label>
          ))}
        </div>
        {restorePosition && <p className="muted">Restore targets row {restorePosition.row}, column {restorePosition.column}, even if a different key is selected.</p>}
        <div className="button-row">
          <button className="primary" type="button" disabled={!patch} onClick={() => {
            if (record && patch) onApply(record.row, record.column, patch);
          }}>Apply key edit</button>
          <button className="quiet" type="button" disabled={reading || !canRestore} onClick={onRestore}>Restore previous record</button>
        </div>
        {onResetMagnetic && <div className="button-row">
          <button className="quiet" type="button" disabled={resetBlocked} onClick={() => { if (record) onResetMagnetic(record.row, record.column); }}>{magResetLabel}</button>
          <span className="muted">The stock single-key reset (08 31 02) of this record of {snapshot ? `M${snapshot.bank}` : 'the bank'}: the firmware writes its own default record, so this is not a restoration of an earlier value (the stock app's own reset literals 0/50/50/50/200/100/10 are not what the firmware applies). Measured natively on M3 Space (claude-m-subcommands) and through Studio on the real keyboard on M1 Space (claude-studio-controls, claude-studio-last): from a record with every field moved (RT off, 60, 40, 45, 190, 35, 5) the reset read back RT on, 50, 30, 30, 180, 30, 0, so the firmware rewrites the whole record. Any other readback is reported as not confirmed. RAM only until "Save {snapshot ? `M${snapshot.bank}` : 'Mx'}"; "Restore previous record" then writes the record shown before the reset.{isResetDefault ? ' This record already holds the default.' : reserved !== undefined && reserved !== 0 ? " Not offered: this record's reserved byte is not 0 (unmeasured)." : ''}</span>
        </div>}
      </div>
    </details>
  );
}

const batchFields = {
  fixedPress: 'Fixed press',
  rtFlag: 'RT flag',
  rtHead: 'RT head',
  rtPress: 'RT press',
  rtRelease: 'RT release',
} satisfies Record<Su68BatchChange['field'], string>;

function batchFieldLabel(field: Su68BatchChange['field']) {
  const label = batchFields[field];
  return field === 'fixedPress' ? label.toLowerCase() : label;
}

const batchOutcomeLabels = {
  verified: 'Applied and verified',
  skipped: 'Skipped (already at requested value)',
  stopped: 'Stopped here (edit unverified)',
  'not-attempted': 'Not attempted',
} as const;

function BatchReadback({ failure, readback }: LiveBatchSummary) {
  if (!failure) return null;
  const expectedBankMatches = readback && readback.outsideChangedBytes === 0 && readback.records.every(record => record.changedBytes === 0);
  return (
    <div>
      <p className="muted">{!readback ? 'Read the same bank on the original device to compare the complete bank.'
        : expectedBankMatches ? 'Current bank matches the expected bytes after the verified edits.'
          : `Current bank differs from the expected bytes after the verified edits. ${readback.outsideChangedBytes} changed byte(s) outside the selected records.`}</p>
      <div className="key-scroll">
        <table>
          <caption>Partial batch outcomes</caption>
          <thead><tr><th scope="col">Key</th><th scope="col">Transaction</th><th scope="col">Current readback</th></tr></thead>
          <tbody>{failure.outcomes.map(({ row, column, state }, index) => {
            const count = readback?.records[index].changedBytes;
            const expected = state === 'verified' ? 'verified edit' : 'pre-batch record';
            return <tr key={positionId({ row, column })}>
              <th scope="row">{su68Labels[row][column]} ({row}, {column})</th><td>{batchOutcomeLabels[state]}</td>
              <td>{count === undefined ? 'Not compared' : count === 0 ? `Matches ${expected}` : `${count} byte(s) differ from ${expected}`}</td>
            </tr>;
          })}</tbody>
        </table>
      </div>
    </div>
  );
}

function LiveMagneticBatch({ status, snapshot, batch, onApplyMagneticBatch }: Pick<LiveSnapshotProps, 'status' | 'snapshot' | 'batch' | 'onApplyMagneticBatch'>) {
  const [selection, setSelection] = useState<ReadonlySet<string>>(() => new Set());
  const [field, setField] = useState<Su68BatchChange['field']>('fixedPress');
  const [value, setValue] = useState('');
  const busy = status === 'reading';
  const hasBank = snapshot !== null;
  const records = snapshot?.records ?? [];
  const eligible = hasBank ? su68Matrix.flatMap(({ row, column, label }) => {
    const record = records.find(entry => entry.row === row && entry.column === column);
    return record && (record.rtFlag === 0 || record.rtFlag === 1)
      ? [{ row, column, label, id: positionId({ row, column }), record }]
      : [];
  }) : [];
  const eligibleByPosition = new Map(eligible.map(position => [position.id, position] as const));
  const selected = eligible.filter(position => selection.has(position.id));
  const isRtFlag = field === 'rtFlag';
  const fieldLabel = batchFieldLabel(field);
  const lastBatchFieldLabel = batch ? batchFieldLabel(batch.field) : null;
  const valueMax = su68BatchValueMax(field);
  const numericValue = value.trim() === '' ? NaN : Number(value);
  let change: Su68BatchChange | null = null;
  if (field === 'rtFlag') {
    if (numericValue === 0 || numericValue === 1) change = { field, value: numericValue };
  } else if (Number.isInteger(numericValue) && numericValue >= 0 && numericValue <= valueMax) {
    change = { field, value: numericValue };
  }
  const changed = change ? selected.filter(({ record }) => record[field] !== numericValue).length : 0;
  const interactionBlocked = busy || !hasBank;
  const writesBlocked = interactionBlocked;
  const allSelected = eligible.length > 0 && selected.length === eligible.length;
  function toggle(id: string) {
    setSelection(previous => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }
  return (
    <details>
      <summary>Live multi-key magnetic edit{snapshot ? ` (M${snapshot.bank})` : ''}{batch ? ` — ${lastBatchFieldLabel}: ${batch.applied} applied, ${batch.skipped} skipped` : ''}</summary>
      <div className="detail-body">
        <p className="muted">Writes one field on the selected stock-labelled records of the snapshot's bank (any bank, active or not) and preserves all other fields. RT flag enables rapid trigger at 1 and disables it at 0 without changing thresholds. Editing RT thresholds does not enable rapid trigger. Each record is its own verified transaction, in sequence on one connection. On the first unconfirmed write the batch stops, leaving earlier verified edits in place; nothing is retried or rolled back. Starting a batch clears the single-key restore handle.</p>
        {!snapshot && <p className="status" role="status">Read a magnetic snapshot before selecting batch targets.</p>}
        {hasBank && eligible.length === 0 && <p className="status" role="status">No stock-labelled record with RT flag 0 or 1 is available.</p>}
        {eligible.length > 0 && <>
          <label className="muted"><input type="checkbox" checked={allSelected} disabled={interactionBlocked}
            onChange={event => setSelection(event.currentTarget.checked ? new Set(eligible.map(position => position.id)) : new Set())} />{' '}
            {allSelected ? 'Clear all eligible positions' : `Select all eligible positions (${eligible.length})`}
          </label>
          <Su68Board label="Eligible stock-labelled positions" className="matrix-grid" renderKey={({ row, column }, style) => {
            const position = eligibleByPosition.get(`${row}:${column}`);
            if (!position) return <span key={`${row}:${column}`} className="key-cell unbound" style={style} aria-hidden="true" />;
            return (
              <button key={position.id} type="button" className="key-cell" style={style} aria-pressed={selection.has(position.id)}
                disabled={interactionBlocked}
                aria-label={`${position.label}, row ${position.row}, column ${position.column}, ${fieldLabel} ${position.record[field]}`}
                onClick={() => toggle(position.id)}>
                <span className="key-label">{position.label}</span>
                <span className="key-value">{position.record[field]}</span>
              </button>
            );
          }} />
        </>}
        <div className="two-up">
          <label className="field"><span>Batch field</span>
            <select value={field} disabled={busy} onChange={event => {
              setField(event.currentTarget.value as Su68BatchChange['field']);
              setValue('');
            }}>
              {Object.entries(batchFields).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>
          <label className="field"><span>{field === 'fixedPress' ? `${batchFields[field]} for selected records (0–${valueMax})` : `Batch ${fieldLabel} (raw)`}</span>
            <input type="number" inputMode="numeric" min={0} max={valueMax} step={1} required value={value}
              placeholder={isRtFlag ? '0 or 1' : 'e.g. 120'} disabled={busy} onChange={event => setValue(event.currentTarget.value)} />
          </label>
        </div>
        <div className="button-row">
          <button className="primary" type="button" disabled={!change || changed === 0 || writesBlocked}
            onClick={() => {
              if (change) onApplyMagneticBatch(selected.map(({ row, column }) => ({ row, column })), change);
            }}>
            Apply {fieldLabel} to {selected.length} selected
          </button>
          <span className="muted">{selected.length} selected · {changed} changed</span>
        </div>
        <p className="muted">Unlabelled stock-layout positions and records whose RT flag is outside 0/1 are not selectable. Applied and skipped counts use the core batch result; skipped records already held the requested value.</p>
        {batch && <p className="status" role={batch.failure ? 'alert' : 'status'}>
          Last batch at {lastBatchFieldLabel} {batch.value}: {batch.applied} applied, {batch.skipped} skipped (already at that value).{batch.failure ? ` ${batch.failure.message}` : ''}
        </p>}
        {batch?.failure && <BatchReadback {...batch} />}
      </div>
    </details>
  );
}

function DeviceSettingsReadback({ config }: { config: NonNullable<LivePageSummary['deviceConfig']> | null }) {
  if (!config) return <p className="muted" role="status">Device settings unknown: the device configuration did not match the measured fragment shape.</p>;
  const { programming, magnetic, transportMode, performanceMode, comboFlag, fnAltSwap,
    windowsKeyLock, wirelessSleep, sleepDelay, fastSleep, fastSleepDelay, fpsEnhance } = config;
  return <section aria-label="Device settings readback">
    <p className="muted" role="status">Active Programming layer: {programming <= 2 ? programming + 1 : 'unknown'}. Active magnetic bank: {magnetic <= 2 ? `M${magnetic + 1}` : 'unknown'}.</p>
    <p className="muted">Raw reported settings (read-only): Windows-key lock {windowsKeyLock}, Wireless Sleep {wirelessSleep}, sleep delay {sleepDelay}, Fast Sleep {fastSleep}, fast sleep delay {fastSleepDelay}, FPS Enhance {fpsEnhance}.</p>
    <p className="muted">Raw mode values: transport {transportMode}, performance {performanceMode}, Combo flag {comboFlag}, Fn/Alt swap {fnAltSwap}. Windows-key lock suppresses the Win key; Fn/Alt swap showed no effect on a wired Windows host; delay units and other physical effects are unverified.</p>
  </section>;
}

export function LiveSnapshot({
  status, error, snapshot, batch, restorePosition, bank, setBank, firmware, pageCrcs, page, trace,
  onRead, onActivateMagneticBank, onReadInfo, onReadPageCrcs, onReadPage, onReadLayer1Macro, onDisconnect, onApply,
  onApplyMagneticBatch, onRestore, canRestore, onResetMagnetic, scene = null, writeNote = null, unsaved = [], macroSteps = {}, selfSavedUnknown = [], onReadScene, onWrite, onSave, onWriteCounterStrafe,
  onWriteBatch, onSetRebootSetting, rebootConfirmation, progress = null, fullFirmware = null, onReadAll, backupFile, onRunPlan,
  sessionMacroSteps = [],
}: LiveSnapshotProps) {
  const titleId = useId();
  const [selected, setSelected] = useState(positionId(su68Matrix[0]));
  const writingBlocked = status === 'reading';
  const activeBank = snapshot?.activeMagneticLayer;
  const canActivate = snapshot?.configuration !== undefined;
  const magneticTargets = ([1, 2, 3] as const).filter(target => activeBank !== undefined && activeBank <= 2 && target !== activeBank + 1);
  const statusText = {
    idle: snapshot ? 'Ready to read again.' : 'No magnetic snapshot has been read.',
    reading: 'Working with the keyboard…',
    ready: snapshot ? `M${snapshot.bank} snapshot available: ${snapshot.records.length} records.` : 'No magnetic snapshot is available.',
    error: '',
  }[status];
  const errorText = error || (status === 'error' ? 'The device operation failed.' : '');
  const writes = onReadScene && onWrite && onSave && onWriteCounterStrafe && onWriteBatch && onSetRebootSetting && rebootConfirmation && onRunPlan
    ? { onReadScene, onWrite, onSave, onWriteCounterStrafe, onWriteBatch, onSetRebootSetting, rebootConfirmation, onRunPlan } : null;

  return (
    <section className="surface" aria-labelledby={titleId}>
      <div className="surface-head"><h2 id={titleId}>Live device</h2><span className="badge">Live device</span></div>
      <div className="panel-body">
        <p className="muted">Close MMPanel before reading or editing. The live snapshot and per-key editor are separate from the demo draft.</p>
        <p className="muted">On this SU68, browser M1 reads matched a native read. AP and RT threshold edits, physical actuation change, and restoration were verified by readback and by pressing the physical key.</p>
        <p className="muted">Immediate readback does not confirm persistence. A verified M1 RT Head edit was lost after USB reconnect. Reread the bank after reconnecting.</p>
        <p className="muted">Every write is applied in RAM only and is lost on reconnect or power cycle until you use the matching button under "Save to keyboard". Exception: pressing Fn on the keyboard saves device settings and lighting (not magnetic or Programming edits).</p>
        <label className="field"><span>Magnetic bank</span>
          <select value={bank} disabled={status === 'reading'} onChange={event => setBank(Number(event.currentTarget.value) as 1 | 2 | 3)}>
            <option value={1}>M1</option>
            <option value={2}>M2</option>
            <option value={3}>M3</option>
          </select>
        </label>
        <div className="button-row">
          <button className="primary" type="button" disabled={status === 'reading'} onClick={onRead}>Read M{bank} snapshot</button>
          <button className="quiet" type="button" disabled={status === 'reading'} onClick={onReadInfo}>Read device info</button>
          <button className="quiet" type="button" disabled={status === 'reading'} onClick={() => onReadPage(0x01)}>Read active layers</button>
          <button className="quiet" type="button" disabled={status === 'reading'} onClick={onReadPageCrcs}>Read page checksums</button>
          {pageCandidates.map(selector => (
            <button className="quiet" key={selector} type="button" disabled={status === 'reading'}
              onClick={() => onReadPage(selector)}>Read page 0x{selector.toString(16)}</button>
          ))}
          {auxiliaryPages.map(([selector, label]) => (
            <button className="quiet" key={selector} type="button" disabled={status === 'reading'}
              onClick={() => onReadPage(selector)}>Read {label}</button>
          ))}
          <button className="quiet" type="button" disabled={status === 'reading'} onClick={onReadLayer1Macro}>Read layer 1 macro steps</button>
          <button className="quiet" type="button" disabled={status === 'reading'} onClick={() => onReadPage(j2w68ComboPageSelector)}>Read Combo page</button>
          <button className="quiet" type="button" onClick={onDisconnect}>Disconnect</button>
          {snapshot && <button className="quiet" type="button" disabled={status === 'reading'} onClick={() => downloadSnapshot(snapshot)}>Download snapshot JSON</button>}
        </div>
        <section aria-label="Magnetic bank activation">
          <p className="muted">Activate a device bank separately from the read picker. Activation is a one-field DEV write built from the DEV_INIT of the last snapshot and verified against DEV_INIT and all three banks. Editing a bank does not require activating it.</p>
          <p className="status" role="status">{activeBank === 0 || activeBank === 1 || activeBank === 2
            ? `Active magnetic bank: M${activeBank + 1}.` : 'Read a live snapshot before activating a bank.'}</p>
          <div className="button-row">
            {canActivate && magneticTargets.map(target => <button key={target} className="quiet" type="button" disabled={writingBlocked}
              onClick={() => onActivateMagneticBank(target)}>Activate M{target}</button>)}
          </div>
        </section>
        <p className="muted">Macro step readback is limited to four keyboard steps on layer 1 record 5 (key 5), firmware 1.5.7. It makes no edits.</p>
        <p className="status" role="status">{statusText}</p>
        {page && <p className="muted">Last page read, 0x{page.selector.toString(16)}: {page.fragments} fragments, {page.bytes} advertised bytes{page.candidateBytes !== null ? `, ${page.candidateBytes} candidate bytes` : ''}, first advertised bytes{" "}
          <code className="count">{page.head}</code>.</p>}
        {page?.lightingPreset && <p className="muted" role="status">
          Active backlight preset: {lightEffects.find(effect => effect.index === page.lightingPreset?.activeIndex)?.label ?? 'Unknown'} ({page.lightingPreset.activeIndex}).
          {' '}Stored Normal preset: raw custom flag {page.lightingPreset.normalCustom}, RGB <code>{page.lightingPreset.normalRgb}</code>.
          {' '}EQ configuration bytes: <code>{page.lightingPreset.eqConfig}</code> (not device gain readback).
        </p>}
        {page?.selector === 0x01 && <DeviceSettingsReadback config={page.deviceConfig ?? null} />}
        {page?.selector === 0x0f && <p className="muted" role="status">{page.wirelessAirRate === undefined
          ? 'Wireless AirRate unknown: the page did not match the measured fragment shape.'
          : `Wireless AirRate (raw): ${page.wirelessAirRate}. Read-only; not a wired polling-rate measurement.`}</p>}
        {page && <ProgrammingReadback {...page} />}
        {page?.selector === j2w68ComboPageSelector && <p className="muted" role="status">{!page.combo
          ? 'Combo state unknown: the page did not match the measured fragment shape.'
          : page.combo.unrecognized.length === 0
            ? `Combo: all ${page.combo.records} slots match the empty stock state.`
            : `Combo slots ${page.combo.unrecognized.join(', ')} differ from the empty stock state. Their assignments are unverified.`}
          {' '}No settings were written.</p>}
        {page?.mode != null && <p className="muted">Counter-strafe markers from complete page 0x13:{" "}
          <code className="count">{page.mode === 'off' ? 'off' : page.mode === 'snap' ? 'A/D SNAP' : page.mode === 'wasdDks' ? 'WASD DKS' : 'unknown'}</code>.</p>}
        {firmware && <p className="muted">Device firmware: <code className="count">{firmware}</code> (read-only query).</p>}
        {pageCrcs && pageCrcs.length > 0 && <p className="muted">Page checksums (read-only, opaque device values):{" "}
          {pageCrcs.map(({ opcode, crc }) => <code className="count" key={opcode}>0x{opcode.toString(16)}: {crc.toString(16).padStart(8, '0')} </code>)}
        </p>}
        {errorText && <p className="status" role="alert">{errorText}</p>}
        {writeNote && <p className="status" role={writeNote.tone}>{writeNote.text}</p>}
        <details open>
          <summary>Live key map</summary>
          <div className="detail-body">
            <p className="muted">Stock J2W68 labels on the live M{snapshot?.bank ?? bank} records. The number under each key is its raw fixed press (actuation) value; select a key to edit it. On this sample, coded light-touch passes confirmed the magnetic position of all 64 keys other than Win, both Alt keys and Fn (claude-phys6).</p>
            <LiveKeyMap snapshot={snapshot} selected={selected} onSelect={setSelected} />
          </div>
        </details>
        <LiveKeyEditor {...{ status, snapshot, restorePosition, onApply, onRestore, canRestore, onResetMagnetic, selected, setSelected }} />
        <LiveMagneticBatch {...{ status, snapshot, batch, onApplyMagneticBatch }} />
        {writes && <LiveWrites busy={status === 'reading'} scene={scene} unsaved={unsaved} macroSteps={macroSteps} selfSavedUnknown={selfSavedUnknown} progress={progress} {...writes} />}
        <LiveProfiles snapshot={snapshot} reading={status === 'reading'} scene={scene} onReadScene={onReadScene} onRunPlan={onRunPlan} progress={progress} />
        {onReadAll && backupFile && onRunPlan && <LiveBackup busy={status === 'reading'} scene={scene} firmware={fullFirmware} progress={progress}
          onReadAll={onReadAll} backupFile={backupFile} onRunPlan={onRunPlan} sessionMacroSteps={sessionMacroSteps} />}
        <LiveCapabilities />
        {trace.length > 0 && (
          <details>
            <summary>Debug — decoded protocol transcript ({trace.length} frames)</summary>
            <div className="detail-body">
              <p className="muted">Local log of masked 20-byte reports in order. It is not extra device traffic, and it does not interpret unknown fields.</p>
              <pre className="key-scroll" aria-label="Protocol transcript">{trace.join('\n')}</pre>
            </div>
          </details>
        )}
        {snapshot && (
          <details open>
            <summary>Raw M{snapshot.bank} matrix ({snapshot.records.length} records)</summary>
            <div className="detail-body">
              <p className="muted">Cache token: <code className="count">0x{snapshot.crc.toString(16).padStart(8, '0')}</code> (does not verify bank contents). Active magnetic bank: {snapshot.activeMagneticLayer <= 2 ? `M${snapshot.activeMagneticLayer + 1}` : `unknown (${snapshot.activeMagneticLayer})`}. All values are raw; rows and columns are matrix coordinates, not physical key labels.</p>
              <div className="key-scroll" role="region" aria-label="Scrollable matrix table" tabIndex={0}>
                <table>
                  <caption>M{snapshot.bank} raw matrix records</caption>
                  <thead>
                    <tr>
                      <th scope="col">Row</th>
                      <th scope="col">Column</th>
                      <th scope="col">RT flag</th>
                      <th scope="col">RT head</th>
                      <th scope="col">RT press</th>
                      <th scope="col">RT release</th>
                      <th scope="col">Fixed press</th>
                      <th scope="col">Fixed release</th>
                      <th scope="col">Fixed dead</th>
                    </tr>
                  </thead>
                  <tbody>
                    {snapshot.records.map(record => (
                      <tr key={positionId(record)}>
                        <td>{record.row}</td>
                        <td>{record.column}</td>
                        <td>{record.rtFlag}</td>
                        <td>{record.rtHead}</td>
                        <td>{record.rtPress}</td>
                        <td>{record.rtRelease}</td>
                        <td>{record.fixedPress}</td>
                        <td>{record.fixedRelease}</td>
                        <td>{record.fixedDead}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </details>
        )}
      </div>
    </section>
  );
}
