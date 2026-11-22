import { useEffect, useId, useState } from 'react';
import { su68Labels, su68Matrix } from './su68Matrix';
import { eqLightPresetIndex, lightingZonePageSelector, lightingZones, layerPage, lightEffects, remapPairOffset, type BacklightBrightness, type FpsSpeed, type LightingZone } from '../../tools/encode_j2w68_remap';
import { j2w68ComboPageSelector } from '../../tools/decode_j2w68';
import { advancedAssignmentKeyIndex } from '../../tools/read_j2w68_webhid';
import { m2SpaceHeadTarget, type M2SpaceHeadTarget, type Su68BatchChange } from './liveReadSession';
import { su68BatchValueMax, type LiveBatchSummary, type LivePageSummary } from './useLiveRead';
import { compareBankSnapshots, exportSnapshot, readStoredProfile, type BankSnapshot, type SnapshotExport, type StoredProfile } from './snapshotProfile';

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

type LiveSnapshotProps = {
  status: 'idle' | 'reading' | 'ready' | 'error';
  error: string | null;
  snapshot: Snapshot | null;
  recoveryBaseline: Snapshot | null;
  batch: LiveBatchSummary | null;
  m2SpaceHead: { target: M2SpaceHeadTarget; note: string } | null;
  restorePosition: MatrixPosition | null;
  bank: 1 | 2 | 3;
  setBank: (bank: 1 | 2 | 3) => void;
  firmware: string | null;
  pageCrcs: readonly { opcode: number; crc: number }[] | null;
  page: LivePageSummary | null;
  remap: string | null;
  lighting: { states: Record<LightingZone, boolean> | null; brightness: number | null;
    zoneWritable: boolean; brightnessTarget: BacklightBrightness | null; note?: string } | null;
  fpsSpeed: { speed: FpsSpeed; target: FpsSpeed; note?: string } | null;
  trace: readonly string[];
  onActivateMagneticBank: (bank: 1 | 2 | 3) => void;
  onReadInfo: () => void;
  onReadPageCrcs: () => void;
  onReadPage: (selector: number) => void;
  onReadLayer1Macro: () => void;
  onReadLightingZones: () => void;
  onWriteRemap: (keyIndex: number, row: number, column: number, layer: 1 | 2 | 3) => void;
  onWriteLight: (index: number) => void;
  onWriteFpsSpeed: (target: FpsSpeed) => void;
  onWriteLightingZone: (zone: LightingZone, enabled: boolean) => void;
  onWriteBacklightBrightness: (target: BacklightBrightness) => void;
  onWriteDks: (keyIndex: number, row: number | null, column: number, interval: number) => void;
  onWriteMode: (mode: 'off' | 'wasdDks' | 'snap') => void;
  onWriteType: (keyIndex: number, kind: 'fn' | 'media', mediaType: number, mediaIndex: number) => void;
  onRead: () => void;
  onDisconnect: () => void;
  onApply: (row: number, column: number, patch: KeyPatch) => void;
  onApplyMagneticBatch: (positions: readonly MatrixPosition[], change: Su68BatchChange) => void;
  onWriteM2SpaceHead: (target: M2SpaceHeadTarget) => void;
  onRestore: () => void;
  canRestore: boolean;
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
        <p>Raw macro descriptor: roll {macro.flags.roll}, combo {macro.flags.combo}, roll delay {macro.flags.rollDelay}. Playback behavior is unverified.</p>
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

function OpenedProfile({ profile, snapshot, reading }: { profile: StoredProfile; snapshot: Snapshot | null; reading: boolean }) {
  const { bank, crc, activeMagneticLayer } = profile.snapshot;
  const comparison = !reading && snapshot ? compareBankSnapshots(profile.snapshot, snapshot) : null;
  const describe = (bytes: { offset: number; saved: number; current: number }[]) => bytes.map(({ offset, saved, current }) =>
    `[${offset}] ${saved.toString(16).padStart(2, '0')} → ${current.toString(16).padStart(2, '0')}`).join('; ');
  return (
    <section aria-label="Opened snapshot">
      <p><strong>{profile.name}</strong> · M{bank} · Cache token 0x{crc.toString(16).padStart(8, '0')} · active layer {activeMagneticLayer}</p>
      <button className="quiet" type="button" onClick={() => downloadJson(profile, `su68-m${bank}-profile.json`)}>Export opened profile JSON</button>
      {reading ? <p className="muted">Reading the live snapshot…</p> : !comparison ?
        <p className="muted">Read an M{bank} snapshot above to compare the same bank.</p> : <>
          <p className="muted" role="status">{comparison.records.length === 0 && comparison.trailer.length === 0
            ? 'All bank bytes match the current M' + bank + ' snapshot.'
            : `${comparison.records.length} changed record(s); ${comparison.trailer.length} changed trailing byte(s).`}{' '}
            {comparison.crcChanged && 'The reported cache token differs. '}{comparison.activeLayerChanged && 'The reported active layer differs.'}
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
    </section>
  );
}

function LiveProfiles({ snapshot, reading }: { snapshot: Snapshot | null; reading: boolean }) {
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
        <p className="muted">Profiles contain one magnetic bank, not a full-device backup. Opening, importing, exporting, and comparing never write to the keyboard. A saved profile cannot be used for undo.</p>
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
        {opened && <OpenedProfile profile={opened} snapshot={snapshot} reading={reading} />}
      </div>
    </details>
  );
}

const capabilityRows = [
  ['Read M1/M2/M3 matrix', 'verified here'],
  ['Firmware version', 'verified here (read-only)'],
  ['Per-key AP / RT flag / RT press / RT release', 'verified here'],
  ['RT head / fixed release / fixed dead', 'writable, firmware meaning unverified'],
  ['Magnetic edits beyond one M1 key', 'one fixed press, RT flag, or RT threshold field per batch on active M1; one Space RT head action on active M2'],
  ['Layered remap', 'target pair readback for record 5 on layers 1–3 and record 6 on layer 1 only'],
  ['DKS, FN, media and clear', 'record 5 on layer 3 only; DKS trigger cannot be read back'],
  ['Counter-strafe', 'Off, WASD DKS and SNAP; verifies the full layer 3 page'],
  ['Backlight presets', 'captured frames only when stored target parameters match; confirmation requires only the index to change on page 0x06'],
  ['FPS speed', 'stock values 10000 and 10426 only; requires the exact active FPS and all-on brightness-255 preimages'],
  ['Lighting zones', `read the 16 stock switch combinations at brightness 255 on page 0x${lightingZonePageSelector.toString(16)} and toggle one reported switch per write; physical lighting can change together`],
  ['Backlight brightness', 'raw 216 or 255 only, on exact page 0x11 readback with all four zones on'],
  ['Macros, Combo, custom SOCD, Tap Hold, OKS, polling rate, NKRO, key locks', 'no device controls in this build'],
  ['Firmware update, bootloader, factory reset, calibration start', 'excluded by the safety gates'],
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
    <div className="matrix-grid" role="group" aria-label="Live key map">
      {su68Labels.flatMap((row, rowIndex) => row.map((label, column) => {
        if (label === null) {
          return <span key={`${rowIndex}:${column}`} className="key-cell unbound" aria-hidden="true" />;
        }
        const id = `${rowIndex}:${column}`;
        const record = records.get(id);
        return (
          <button key={id} type="button" className="key-cell" aria-pressed={selected === id}
            aria-label={`${label}, row ${rowIndex}, column ${column}`} onClick={() => onSelect(id)}>
            <span className="key-label">{label}</span>
            <span className="key-value">{record ? record.fixedPress : '—'}</span>
          </button>
        );
      }))}
    </div>
  );
}

function LiveKeyEditor({ status, snapshot, recoveryBaseline, restorePosition, onApply, onRestore, canRestore, selected, setSelected }: Pick<LiveSnapshotProps, 'status' | 'snapshot' | 'recoveryBaseline' | 'restorePosition' | 'onApply' | 'onRestore' | 'canRestore'> & { selected: string; setSelected: (position: string) => void }) {
  const [draft, setDraft] = useState<{ snapshot: Snapshot | null; position: string; values: KeyDraft }>({ snapshot, position: selected, values: {} });
  const isCurrentDraft = draft.snapshot === snapshot && draft.position === selected;
  if (!isCurrentDraft) setDraft({ snapshot, position: selected, values: {} });

  const record = snapshot?.records.find(entry => positionId(entry) === selected);
  const values = isCurrentDraft ? draft.values : {};
  const reading = status === 'reading';
  const unsupportedLayer = snapshot !== null && (snapshot.bank !== 1 || snapshot.activeMagneticLayer !== 0);
  const unsupportedFlag = record !== undefined && record.rtFlag !== 0 && record.rtFlag !== 1;
  const editDisabled = reading || !snapshot || unsupportedLayer || recoveryBaseline !== null;
  const fieldsDisabled = editDisabled || !record || unsupportedFlag;
  const patch = !fieldsDisabled && record ? changedPatch(record, values) : null;

  return (
    <details open>
      <summary>Live per-key magnetic editor</summary>
      <div className="detail-body">
        <p className="muted">Key labels come from MMPanel’s stock J2W68 layout. Only physical A at row 2, column 1 has been confirmed on this sample.</p>
        <p className="muted">The M1 matrix is read back after an edit. A recoverable failure may trigger one attempt to restore the original record.</p>
        {unsupportedLayer && <p className="status" role="status">Editing requires bank M1 with active magnetic layer 0. The live snapshot reports bank M{snapshot.bank}, layer {snapshot.activeMagneticLayer}.</p>}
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
      <p className="muted">{!readback ? 'Read active M1 on the original device to compare the complete bank.'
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

function LiveMagneticBatch({ status, snapshot, recoveryBaseline, batch, onApplyMagneticBatch }: Pick<LiveSnapshotProps, 'status' | 'snapshot' | 'recoveryBaseline' | 'batch' | 'onApplyMagneticBatch'>) {
  const [selection, setSelection] = useState<ReadonlySet<string>>(() => new Set());
  const [field, setField] = useState<Su68BatchChange['field']>('fixedPress');
  const [value, setValue] = useState('');
  const busy = status === 'reading';
  const activeM1 = snapshot !== null && snapshot.bank === 1 && snapshot.activeMagneticLayer === 0;
  const records = snapshot?.records ?? [];
  const eligible = activeM1 ? su68Matrix.flatMap(({ row, column, label }) => {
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
  const interactionBlocked = busy || !activeM1;
  const writesBlocked = interactionBlocked || recoveryBaseline !== null;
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
      <summary>Live M1 multi-key magnetic edit{batch ? ` — ${lastBatchFieldLabel}: ${batch.applied} applied, ${batch.skipped} skipped` : ''}</summary>
      <div className="detail-body">
        <p className="muted">Writes one field on the selected stock-labelled M1 records and preserves all other fields. RT flag enables rapid trigger at 1 and disables it at 0 without changing thresholds. Editing RT thresholds does not enable rapid trigger. Each write is verified in sequence. On failure the batch stops, leaving earlier verified edits in place. Starting a batch clears the single-key restore handle.</p>
        {!snapshot && <p className="status" role="status">Read an M1 snapshot before selecting batch targets.</p>}
        {snapshot && !activeM1 && <p className="status" role="status">Batch magnetic edits require bank M1 with active magnetic layer 0. This snapshot reports bank M{snapshot.bank}, layer {snapshot.activeMagneticLayer}.</p>}
        {activeM1 && eligible.length === 0 && <p className="status" role="status">No stock-labelled M1 record with RT flag 0 or 1 is available.</p>}
        {recoveryBaseline && <p className="status" role="alert">Batch writes stay blocked until a read verifies the original bank.</p>}
        {eligible.length > 0 && <>
          <label className="muted"><input type="checkbox" checked={allSelected} disabled={interactionBlocked}
            onChange={event => setSelection(event.currentTarget.checked ? new Set(eligible.map(position => position.id)) : new Set())} />{' '}
            {allSelected ? 'Clear all eligible positions' : `Select all eligible positions (${eligible.length})`}
          </label>
          <div className="matrix-grid" role="group" aria-label="Eligible stock-labelled M1 positions">
            {su68Labels.flatMap((rowLabels, row) => rowLabels.map((label, column) => {
              const position = label === null ? undefined : eligibleByPosition.get(`${row}:${column}`);
              if (!position) return <span key={`${row}:${column}`} className="key-cell unbound" aria-hidden="true" />;
              return (
                <button key={position.id} type="button" className="key-cell" aria-pressed={selection.has(position.id)}
                  disabled={interactionBlocked}
                  aria-label={`${position.label}, row ${position.row}, column ${position.column}, ${fieldLabel} ${position.record[field]}`}
                  onClick={() => toggle(position.id)}>
                  <span className="key-label">{position.label}</span>
                  <span className="key-value">{position.record[field]}</span>
                </button>
              );
            }))}
          </div>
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

function LiveM2SpaceHead({ status, snapshot, recoveryBaseline, m2SpaceHead, onWriteM2SpaceHead }: Pick<LiveSnapshotProps, 'status' | 'snapshot' | 'recoveryBaseline' | 'm2SpaceHead' | 'onWriteM2SpaceHead'>) {
  const target = m2SpaceHeadTarget(snapshot);
  const blocked = status === 'reading' || recoveryBaseline !== null;
  return (
    <details open>
      <summary>Live M2 Space RT Head (one-field action)</summary>
      <div className="detail-body">
        <p className="muted">Activate M2 separately and read an M2 snapshot first. This RT Head action does not select a bank and never writes M3. It accepts only the active layer-1 Space record at row 4, column 5 with RT flag 1, RT press 320, RT release 260, fixed press 180, fixed release 30, and fixed dead 0, and offers only the opposite RT head value (149 ↔ 150).</p>
        {snapshot && snapshot.activeMagneticLayer !== 1 && <p className="status" role="status">M2 Space RT Head requires active magnetic layer 1. This snapshot reports layer {snapshot.activeMagneticLayer}; no action is offered.</p>}
        {snapshot && snapshot.activeMagneticLayer === 1 && target === null && <p className="status" role="status">The exact Space record at row 4, column 5 was not found in this M2 snapshot; no action is offered.</p>}
        {target !== null && <>
          <p className="muted">Current raw RT head: <code className="count">{target === 149 ? 150 : 149}</code>. Only the opposite value is offered.</p>
          {recoveryBaseline && <p className="status" role="alert">RT Head action stays blocked until a read verifies the original bank.</p>}
          <div className="button-row">
            <button className="quiet" type="button" disabled={blocked}
              onClick={() => onWriteM2SpaceHead(target)}>{`Set M2 Space RT Head to ${target}`}</button>
          </div>
        </>}
        {m2SpaceHead && <p className="status" role="status">M2 Space RT Head set to {m2SpaceHead.target}: {m2SpaceHead.note}</p>}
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
    <p className="muted">Raw mode values: transport {transportMode}, performance {performanceMode}, Combo flag {comboFlag}, Fn/Alt swap {fnAltSwap}. Delay units and physical effects are unverified.</p>
  </section>;
}

export function LiveSnapshot({
  status, error, snapshot, recoveryBaseline, batch, m2SpaceHead, restorePosition, bank, setBank, firmware, pageCrcs, page, remap, lighting, fpsSpeed, trace,
  onRead, onActivateMagneticBank, onReadInfo, onReadPageCrcs, onReadPage, onReadLayer1Macro, onReadLightingZones, onWriteRemap, onWriteLight, onWriteFpsSpeed, onWriteLightingZone, onWriteBacklightBrightness, onWriteDks, onWriteMode, onWriteType, onDisconnect, onApply, onApplyMagneticBatch, onWriteM2SpaceHead, onRestore, canRestore,
}: LiveSnapshotProps) {
  const titleId = useId();
  const [remapLayer, setRemapLayer] = useState<1 | 2 | 3>(1);
  const [lightIndex, setLightIndex] = useState(22);
  const [remapKey, setRemapKey] = useState(5);
  const [remapRow, setRemapRow] = useState(1);
  const [remapColumn, setRemapColumn] = useState(1);
  const [dksRow, setDksRow] = useState(4);
  const [dksColumn, setDksColumn] = useState(1);
  const [dksInterval, setDksInterval] = useState(20);
  const [mediaType, setMediaType] = useState(1);
  const [mediaIndex, setMediaIndex] = useState(2);
  const [selected, setSelected] = useState(positionId(su68Matrix[0]));
  const writingBlocked = status === 'reading' || recoveryBaseline !== null;
  const activeBank = snapshot?.activeMagneticLayer;
  const magneticTargets = activeBank === 0 ? [2, 3] as const : activeBank === 1 || activeBank === 2 ? [1] as const : [];
  const brightnessTarget = lighting?.brightnessTarget ?? null;
  const lightingStates = lighting?.states ?? null;
  const lightingZoneEntries = lightingStates === null ? null
    : (Object.keys(lightingZones) as LightingZone[]).map(zone => ({ zone, enabled: lightingStates[zone], label: lightingZones[zone].label }));
  const remapSelector = layerPage(remapLayer);
  const remapKeys = Array.from({ length: 70 }, (_, index) => index)
    .filter(index => remapPairOffset(remapSelector, index) !== null);
  const statusText = {
    idle: snapshot ? 'Ready to read again.' : 'No magnetic snapshot has been read.',
    reading: 'Working with the keyboard…',
    ready: snapshot ? `M${snapshot.bank} snapshot available: ${snapshot.records.length} records.` : 'No magnetic snapshot is available.',
    error: '',
  }[status];
  const errorText = error || (status === 'error' ? 'The device operation failed.' : '');

  return (
    <section className="surface" aria-labelledby={titleId}>
      <div className="surface-head"><h2 id={titleId}>M1 live snapshot</h2><span className="badge">Live device</span></div>
      <div className="panel-body">
        <p className="muted">Close MMPanel before reading or editing. The live snapshot and per-key editor are separate from the demo draft.</p>
        <p className="muted">On this SU68, browser M1 reads matched a native read. AP and RT threshold edits, physical actuation change, and restoration were verified by readback and by pressing the physical key.</p>
        <p className="muted">Immediate readback does not confirm persistence. A verified M1 RT Head edit was lost after USB reconnect. Reread the bank after reconnecting.</p>
        <label className="field"><span>Magnetic bank</span>
          <select value={bank} disabled={status === 'reading'} onChange={event => setBank(Number(event.currentTarget.value) as 1 | 2 | 3)}>
            <option value={1}>M1 (verified editing)</option>
            <option value={2}>M2 (read, one Space RT Head action)</option>
            <option value={3}>M3 (read only)</option>
          </select>
        </label>
        <div className="button-row">
          <button className="primary" type="button" disabled={status === 'reading'} onClick={onRead}>Read M{bank} snapshot</button>
          <button className="quiet" type="button" disabled={status === 'reading'} onClick={onReadInfo}>Read device info</button>
          <button className="quiet" type="button" disabled={status === 'reading'} onClick={() => onReadPage(0x01)}>Read active layers</button>
          <button className="quiet" type="button" disabled={status === 'reading'} onClick={onReadPageCrcs}>Read page checksums</button>
          <button className="quiet" type="button" disabled={status === 'reading'} onClick={onReadLightingZones}>Read lighting zones</button>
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
          <p className="muted">Activate a device bank separately from the read picker. Requires the measured Programming 1, FPS 10000, all zones on at brightness 255, and all three original bank images.</p>
          <p className="status" role="status">{activeBank === 0 || activeBank === 1 || activeBank === 2
            ? `Active magnetic bank: M${activeBank + 1}.` : 'Read a live snapshot before activating a bank.'}</p>
          <div className="button-row">
            {magneticTargets.map(target => <button key={target} className="quiet" type="button" disabled={writingBlocked}
              onClick={() => onActivateMagneticBank(target)}>Activate M{target}</button>)}
          </div>
        </section>
        <p className="muted">Macro readback is limited to four keyboard steps on layer 1 record 5 (key 5), firmware 1.5.7. It makes no edits.</p>
        <p className="status" role="status">{statusText}</p>
        {snapshot?.bank === 2 && <LiveM2SpaceHead {...{ status, snapshot, recoveryBaseline, m2SpaceHead, onWriteM2SpaceHead }} />}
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
        {page?.mode != null && <p className="muted">Counter-strafe marker from the last page read:{" "}
          <code className="count">{page.mode === 'off' ? 'off' : page.mode === 'snap' ? 'SNAP' : page.mode === 'wasdDks' ? 'WASD DKS' : 'unknown'}</code>{" "}
          (page[{1328}]).</p>}
        {firmware && <p className="muted">Device firmware: <code className="count">{firmware}</code> (read-only query).</p>}
        <div className="muted">
          <span>Remap record</span>{" "}
          <select aria-label="Remap layer" value={remapLayer} disabled={status === 'reading'}
            onChange={event => {
              const layer = Number(event.target.value) as 1 | 2 | 3;
              if (remapPairOffset(layerPage(layer), remapKey) === null) setRemapKey(5);
              setRemapLayer(layer);
            }}>
            {[1, 2, 3].map(layer => <option key={layer} value={layer}>layer {layer} (page 0x{layerPage(layer).toString(16)})</option>)}
          </select>{" "}
          <select aria-label="Remap record index" value={remapKey} disabled={status === 'reading'}
            onChange={event => setRemapKey(Number(event.target.value))}>
            {remapKeys.map(index => <option key={index} value={index}>{index}</option>)}
          </select>{" "}
          <select aria-label="Remap target row" value={remapRow} disabled={status === 'reading'}
            onChange={event => setRemapRow(Number(event.target.value))}>
            {[1, 2, 3, 4, 5].map(row => <option key={row} value={row}>row {row}</option>)}
          </select>{" "}
          <select aria-label="Remap target column" value={remapColumn} disabled={status === 'reading'}
            onChange={event => setRemapColumn(Number(event.target.value))}>
            {Array.from({ length: 16 }, (_, index) => index).map(column =>
              <option key={column} value={column}>{column === 0 ? 'column 0 (modifier)' : `column ${column}`}</option>)}
          </select>{" "}
          <button className="quiet" type="button" disabled={writingBlocked || remapPairOffset(remapSelector, remapKey) === null}
            onClick={() => onWriteRemap(remapKey, remapRow, remapColumn, remapLayer)}>Write remap</button>{" "}
          (requires the measured active-M1 configuration and an ordinary binding without stored macro steps. Confirms the Programming layer before writing and checking the target pair. No automatic restoration. Column 0 targets a modifier slot; only row 4 was observed, as left Shift.)
        </div>
        <div className="muted">
          <span>Backlight preset</span>{" "}
          <select aria-label="Backlight preset" value={lightIndex} disabled={status === 'reading'}
            onChange={event => setLightIndex(Number(event.target.value))}>
            {lightEffects.filter(effect => effect.index !== eqLightPresetIndex).map(effect =>
              <option key={effect.index} value={effect.index}>{effect.label} ({effect.index})</option>)}
          </select>{" "}
          <button className="quiet" type="button" disabled={writingBlocked}
            onClick={() => onWriteLight(lightIndex)}>Apply preset</button>{" "}
          (skips the active preset; verifies both lighting pages and the stored target parameters; switching to or from EQ is unsupported)
        </div>
        <div className="muted">
          <span>FPS speed</span>{" "}
          {fpsSpeed && <button className="quiet" type="button" disabled={writingBlocked}
            onClick={() => onWriteFpsSpeed(fpsSpeed.target)}>Set FPS speed to {fpsSpeed.target}</button>}{" "}
          (use Read page 0x6 first. Requires the exact active FPS and all-on brightness-255 preimages; only 10000 and 10426 are supported.)
        </div>
        {fpsSpeed && <p className="muted" role="status">{fpsSpeed.note ?? `FPS speed: ${fpsSpeed.speed} (raw).`}</p>}
        <div className="muted">
          <span>Lighting zones (not a backlight preset)</span>{" "}
          {lighting?.zoneWritable && lightingZoneEntries?.map(({ zone, enabled, label }) => (
            <span key={zone}>
              <button className="quiet" type="button" disabled={writingBlocked}
                onClick={() => onWriteLightingZone(zone, !enabled)}>{enabled ? 'Turn off' : 'Turn on'} {label}</button>{" "}
            </span>
          ))}
          (use Read lighting zones first. Each write changes one switch setting at raw brightness 255.)
          <p>These are switch settings, not a measurement of the LEDs. On the tested SU68, turning Back Light off also darkened the underglow even though Under Light still read ON.</p>
        </div>
        <div className="muted">
          <span>Backlight brightness (raw)</span>{" "}
          {brightnessTarget !== null && <button className="quiet" type="button" disabled={writingBlocked}
            onClick={() => onWriteBacklightBrightness(brightnessTarget)}>Set backlight brightness to {brightnessTarget}</button>}{" "}
          (all four zones must be on; no custom values)
        </div>
        {lighting && <p className="muted" role="status">
          {lightingZoneEntries && 'Reported switches: '}
          {lightingZoneEntries?.map(({ zone, enabled, label }) => (
            <span key={zone}>{label}{" "}
              <code className="count">{enabled ? 'ON' : 'OFF'}</code>{' · '}
            </span>
          ))}
          <span>{lighting.note ?? (lighting.brightness !== null
            ? `Backlight brightness: ${lighting.brightness} (raw).` : 'Page 0x11 did not return a complete lighting page.')}</span>
          {lighting.brightness !== null && lighting.states === null && ' Switch values are unrecognized.'}
          {!lighting.zoneWritable && brightnessTarget === null && ' Zone and brightness writes are disabled for this readback.'}
          {brightnessTarget === 255 && ' All four switch settings read ON. Restore brightness to 255 before changing a zone.'}
        </p>}
        <div className="muted">
          <span>DKS record {advancedAssignmentKeyIndex} (layer 3)</span>{" "}
          <select aria-label="DKS trigger row" value={dksRow} disabled={status === 'reading'}
            onChange={event => setDksRow(Number(event.target.value))}>
            {[1, 2, 3, 4, 5].map(row => <option key={row} value={row}>trigger row {row}</option>)}
          </select>{" "}
          <select aria-label="DKS trigger column" value={dksColumn} disabled={status === 'reading'}
            onChange={event => setDksColumn(Number(event.target.value))}>
            {Array.from({ length: 15 }, (_, index) => index + 1).map(column => <option key={column} value={column}>column {column}</option>)}
          </select>{" "}
          <label>ms{" "}
            <input type="number" aria-label="DKS interval" min={1} max={255} value={dksInterval}
              disabled={status === 'reading'} onChange={event => setDksInterval(Number(event.target.value))} />
          </label>{" "}
          <button className="quiet" type="button" disabled={writingBlocked}
            onClick={() => onWriteDks(advancedAssignmentKeyIndex, dksRow, dksColumn, dksInterval)}>Set DKS</button>{" "}
          <button className="quiet" type="button" disabled={writingBlocked}
            onClick={() => onWriteDks(advancedAssignmentKeyIndex, null, 0, dksInterval)}>Clear assignment</button>{" "}
          (selects layer 3; checks the DKS command and interval on page 0x13, not the trigger. Clear can reset a plain binding or remove a DKS, FN, or media assignment; it refuses macro and unknown types.)
        </div>
        <div className="muted">
          <span>FN / Media record {advancedAssignmentKeyIndex} (layer 3)</span>{" "}
          <label>type{" "}
            <input type="number" aria-label="Media type" min={0} max={255} value={mediaType}
              disabled={status === 'reading'} onChange={event => setMediaType(Number(event.target.value))} />
          </label>{" "}
          <label>index{" "}
            <input type="number" aria-label="Media index" min={0} max={255} value={mediaIndex}
              disabled={status === 'reading'} onChange={event => setMediaIndex(Number(event.target.value))} />
          </label>{" "}
          <button className="quiet" type="button" disabled={writingBlocked}
            onClick={() => onWriteType(advancedAssignmentKeyIndex, 'fn', mediaType, mediaIndex)}>Set FN</button>{" "}
          <button className="quiet" type="button" disabled={writingBlocked}
            onClick={() => onWriteType(advancedAssignmentKeyIndex, 'media', mediaType, mediaIndex)}>Set media</button>{" "}
          (selects layer 3 and checks the type and any media payload on page 0x13)
        </div>
        <div className="muted">
          <span>Counter-strafe</span>{" "}
          <button className="quiet" type="button" disabled={writingBlocked}
            onClick={() => onWriteMode('off')}>Off</button>{" "}
          <button className="quiet" type="button" disabled={writingBlocked}
            onClick={() => onWriteMode('wasdDks')}>WASD DKS</button>{" "}
          <button className="quiet" type="button" disabled={writingBlocked}
            onClick={() => onWriteMode('snap')}>SNAP</button>{" "}
          (selects layer 3, sends one mode frame, and verifies the complete page 0x13)
        </div>
        {remap && <p className="status" role="status">{remap}</p>}
        {pageCrcs && pageCrcs.length > 0 && <p className="muted">Page checksums (read-only, opaque device values):{" "}
          {pageCrcs.map(({ opcode, crc }) => <code className="count" key={opcode}>0x{opcode.toString(16)}: {crc.toString(16).padStart(8, '0')} </code>)}
        </p>}
        {errorText && <p className="status" role="alert">{errorText}</p>}
        {recoveryBaseline && <div>
          <p className="status" role="alert">Recovery required. Settings writes are blocked until a read on the original device verifies the saved original bank. Reading or disconnecting does not discard this restriction.</p>
          <button className="quiet" type="button" onClick={() => downloadSnapshot(recoveryBaseline, 'su68-m1-recovery-baseline.json')}>Download recovery baseline JSON</button>
        </div>}
        <details open>
          <summary>Live key map</summary>
          <div className="detail-body">
            <p className="muted">Stock J2W68 labels on the live M{snapshot?.bank ?? bank} records. The number under each key is its raw fixed press (actuation) value; select a key to edit it. Only the physical A key at row 2, column 1 has been mechanically confirmed on this sample.</p>
            <LiveKeyMap snapshot={snapshot} selected={selected} onSelect={setSelected} />
          </div>
        </details>
        <LiveKeyEditor {...{ status, snapshot, recoveryBaseline, restorePosition, onApply, onRestore, canRestore, selected, setSelected }} />
        <LiveMagneticBatch {...{ status, snapshot, recoveryBaseline, batch, onApplyMagneticBatch }} />
        <LiveProfiles snapshot={snapshot} reading={status === 'reading'} />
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
              <p className="muted">Cache token: <code className="count">0x{snapshot.crc.toString(16).padStart(8, '0')}</code> (does not verify bank contents). Active magnetic layer: {snapshot.activeMagneticLayer}. All values are raw; rows and columns are matrix coordinates, not physical key labels.</p>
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
