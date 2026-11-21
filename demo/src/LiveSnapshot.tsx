import { useEffect, useId, useState } from 'react';
import { su68Labels, su68Matrix } from './su68Matrix';
import { layerPage, lightEffects, remapPairOffset } from '../../tools/encode_j2w68_remap';
import { advancedAssignmentKeyIndex } from '../../tools/read_j2w68_webhid';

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
type Snapshot = { bank: 1 | 2 | 3; crc: number; records: readonly MatrixRecord[]; activeMagneticLayer: number; rawBank: Uint8Array };
type SnapshotExport = Omit<Snapshot, 'rawBank'> & { schema: 'su68.matrix.v1'; rawBank: number[] };

type LiveSnapshotProps = {
  status: 'idle' | 'reading' | 'ready' | 'error';
  error: string | null;
  snapshot: Snapshot | null;
  recoveryBaseline: Snapshot | null;
  restorePosition: MatrixPosition | null;
  bank: 1 | 2 | 3;
  setBank: (bank: 1 | 2 | 3) => void;
  firmware: string | null;
  pageCrcs: readonly { opcode: number; crc: number }[] | null;
  page: { selector: number; fragments: number; head: string; bytes: number; mode: 'off' | 'wasdDks' | 'snap' | 'unknown' | null } | null;
  remap: string | null;
  trace: readonly string[];
  onReadInfo: () => void;
  onReadPageCrcs: () => void;
  onReadPage: (selector: number) => void;
  onWriteRemap: (keyIndex: number, row: number, column: number, layer: 1 | 2 | 3) => void;
  onWriteLight: (index: number) => void;
  onWriteDks: (keyIndex: number, row: number | null, column: number, interval: number) => void;
  onWriteMode: (mode: 'off' | 'wasdDks' | 'snap') => void;
  onWriteType: (keyIndex: number, kind: 'fn' | 'media', mediaType: number, mediaIndex: number) => void;
  onRead: () => void;
  onDisconnect: () => void;
  onApply: (row: number, column: number, patch: KeyPatch) => void;
  onRestore: () => void;
  canRestore: boolean;
};

function downloadSnapshot({ bank, crc, records, activeMagneticLayer, rawBank }: Snapshot, filename = `su68-m${bank}-snapshot.json`) {
  const data: SnapshotExport = { schema: 'su68.matrix.v1', bank, crc, records, activeMagneticLayer, rawBank: [...rawBank] };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

type StoredProfile = { name: string; savedAt: string; snapshot: SnapshotExport };
// Read-only page selectors discovered beyond the startup set. They are shown
// as plain buttons; decoding their contents is not implemented.
const pageCandidates = [0x02, 0x04, 0x08, 0x13] as const;

const profileKey = 'su68.profiles.v1';

function isStoredProfile(value: unknown): value is StoredProfile {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<StoredProfile>;
  const snapshot = candidate.snapshot as Partial<SnapshotExport> | undefined;
  return typeof candidate.name === 'string' && candidate.name.length > 0 && candidate.name.length <= 40
    && typeof candidate.savedAt === 'string'
    && snapshot?.schema === 'su68.matrix.v1'
    && (snapshot.bank === 1 || snapshot.bank === 2 || snapshot.bank === 3)
    && Array.isArray(snapshot.records) && snapshot.records.length === 75
    && Array.isArray(snapshot.rawBank) && snapshot.rawBank.length === 1052
    && snapshot.records.every(record => [record.row, record.column, record.rtFlag, record.rtHead, record.rtPress,
      record.rtRelease, record.fixedPress, record.fixedRelease, record.fixedDead]
      .every(field => Number.isInteger(field) && field >= 0 && field <= 65535));
}

function loadProfiles(): StoredProfile[] {
  try {
    const stored = JSON.parse(localStorage.getItem(profileKey) ?? '[]');
    return Array.isArray(stored) ? stored.filter(isStoredProfile) : [];
  } catch { return []; }
}

function saveProfiles(profiles: StoredProfile[]) {
  try { localStorage.setItem(profileKey, JSON.stringify(profiles)); } catch { /* storage may be unavailable */ }
}

function LiveProfiles({ snapshot }: { snapshot: Snapshot | null }) {
  const [profiles, setProfiles] = useState<StoredProfile[]>([]);
  const [name, setName] = useState('');
  useEffect(() => { setProfiles(loadProfiles()); }, []);
  function update(next: StoredProfile[]) { setProfiles(next); saveProfiles(next); }
  return (
    <details>
      <summary>Profiles — host-only snapshot library ({profiles.length})</summary>
      <div className="detail-body">
        <p className="muted">Profiles are saved in this browser only. Loading or importing never writes to the keyboard; restoring a saved record is still the separate, verified undo flow.</p>
        <div className="preset-form">
          <label className="field"><span>Profile name</span>
            <input type="text" maxLength={40} value={name} placeholder="e.g. baseline 2026-11-21" onChange={event => setName(event.currentTarget.value)} />
          </label>
          <button className="quiet" type="button" disabled={!snapshot || name.trim().length === 0} onClick={() => {
            if (!snapshot) return;
            const trimmed = name.trim();
            update([...profiles.filter(profile => profile.name !== trimmed),
              { name: trimmed, savedAt: new Date().toISOString(), snapshot: {
                schema: 'su68.matrix.v1', bank: snapshot.bank, crc: snapshot.crc, records: [...snapshot.records],
                activeMagneticLayer: snapshot.activeMagneticLayer, rawBank: [...snapshot.rawBank],
              } }]);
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
              const normalized = isStoredProfile(parsed) ? parsed
                : isStoredProfile({ name: file.name.replace(/\.json$/i, ''), savedAt: new Date().toISOString(), snapshot: parsed })
                  ? { name: file.name.replace(/\.json$/i, ''), savedAt: new Date().toISOString(), snapshot: parsed as SnapshotExport }
                  : null;
              if (!normalized) throw new Error('Not a SU68 matrix snapshot');
              update([...profiles.filter(profile => profile.name !== normalized.name), normalized]);
            } catch (failure) {
              window.alert(`Import failed: ${failure instanceof Error ? failure.message : String(failure)}`);
            }
          }} />
        </label>
        <ul className="preset-list">
          {profiles.map(profile => (
            <li key={profile.name}>
              <div>{profile.name}<br /><span className="muted">M{profile.snapshot.bank} · {profile.snapshot.records.length} records · saved {profile.savedAt.slice(0, 10)}</span></div>
              <button className="quiet" type="button" onClick={() => update(profiles.filter(entry => entry.name !== profile.name))}>Delete</button>
            </li>
          ))}
        </ul>
        {profiles.length === 0 && <p className="muted">No saved profiles yet.</p>}
      </div>
    </details>
  );
}

const capabilityRows = [
  ['Read M1/M2/M3 matrix', 'verified here'],
  ['Firmware version', 'verified here (read-only)'],
  ['Per-key AP / RT flag / RT press / RT release', 'verified here'],
  ['RT head / fixed release / fixed dead', 'writable, firmware meaning unverified'],
  ['Magnetic edits beyond one M1 key', 'not available in this build'],
  ['Layered remap', 'target pair readback for record 5 on layers 1–3 and record 6 on layer 1 only'],
  ['DKS, FN, media and clear', 'record 5 on layer 3 only; DKS trigger cannot be read back'],
  ['Counter-strafe', 'Off, WASD DKS and SNAP; checks known markers on the layer 3 page'],
  ['Lighting', 'stock backlight presets only; no custom parameters'],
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
  const [draft, setDraft] = useState<{ snapshot: Snapshot | null; values: KeyDraft }>({ snapshot, values: {} });
  // Keep the key selection, but replace its edits with the latest live values.
  if (draft.snapshot !== snapshot) setDraft({ snapshot, values: {} });

  const record = snapshot?.records.find(entry => positionId(entry) === selected);
  const values = draft.snapshot === snapshot ? draft.values : {};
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
        <p className="muted">Key labels come from MMPanel’s stock J2W68 layout. Physical A was confirmed at row 2, column 1 on this sample; the other coordinates have not been individually tested.</p>
        <p className="muted">An edit may persist on the keyboard, but persistence across reboot has not been verified. The M1 matrix is read back to verify the edit; a failure may trigger one attempt to restore the original record.</p>
        {unsupportedLayer && <p className="status" role="status">Editing requires bank M1 with active magnetic layer 0. The live snapshot reports bank M{snapshot.bank}, layer {snapshot.activeMagneticLayer}.</p>}
        <label className="field"><span>Matrix key</span>
          <select value={selected} disabled={editDisabled} onChange={event => {
            setSelected(event.currentTarget.value);
            setDraft({ snapshot, values: {} });
          }}>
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
                onChange={event => setDraft({ snapshot, values: { ...values, [key]: event.currentTarget.value } })} />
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

export function LiveSnapshot({
  status, error, snapshot, recoveryBaseline, restorePosition, bank, setBank, firmware, pageCrcs, page, remap, trace,
  onRead, onReadInfo, onReadPageCrcs, onReadPage, onWriteRemap, onWriteLight, onWriteDks, onWriteMode, onWriteType, onDisconnect, onApply, onRestore, canRestore,
}: LiveSnapshotProps) {
  const titleId = useId();
  const [remapLayer, setRemapLayer] = useState<1 | 2 | 3>(1);
  const [lightIndex, setLightIndex] = useState(1);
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
        <label className="field"><span>Magnetic bank</span>
          <select value={bank} disabled={status === 'reading'} onChange={event => setBank(Number(event.currentTarget.value) as 1 | 2 | 3)}>
            <option value={1}>M1 (verified editing)</option>
            <option value={2}>M2 (read only)</option>
            <option value={3}>M3 (read only)</option>
          </select>
        </label>
        <div className="button-row">
          <button className="primary" type="button" disabled={status === 'reading'} onClick={onRead}>Read M{bank} snapshot</button>
          <button className="quiet" type="button" disabled={status === 'reading'} onClick={onReadInfo}>Read device info</button>
          <button className="quiet" type="button" disabled={status === 'reading'} onClick={onReadPageCrcs}>Read page checksums</button>
          {pageCandidates.map(selector => (
            <button className="quiet" key={selector} type="button" disabled={status === 'reading'}
              onClick={() => onReadPage(selector)}>Read page 0x{selector.toString(16)}</button>
          ))}
          <button className="quiet" type="button" onClick={onDisconnect}>Disconnect</button>
          {snapshot && <button className="quiet" type="button" disabled={status === 'reading'} onClick={() => downloadSnapshot(snapshot)}>Download snapshot JSON</button>}
        </div>
        <p className="status" role="status">{statusText}</p>
        {page && <p className="muted">Last page read, 0x{page.selector.toString(16)}: {page.fragments} fragments, {page.bytes} bytes, first bytes{" "}
          <code className="count">{page.head}</code>.</p>}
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
          (selects the layer, writes one record, and checks only the target pair, not the full assignment. No automatic restoration. Column 0 targets a modifier slot; only row 4 was observed, as left Shift.)
        </div>
        <div className="muted">
          <span>Backlight preset</span>{" "}
          <select aria-label="Backlight preset" value={lightIndex} disabled={status === 'reading'}
            onChange={event => setLightIndex(Number(event.target.value))}>
            {lightEffects.map(effect => <option key={effect.index} value={effect.index}>{effect.label} ({effect.index})</option>)}
          </select>{" "}
          <button className="quiet" type="button" disabled={writingBlocked}
            onClick={() => onWriteLight(lightIndex)}>Apply preset</button>{" "}
          (sends the preset frame the stock panel sent and confirms it on page 0x6; preset 13 is not used by any tile)
        </div>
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
          (selects layer 3, sends one mode frame, and checks the known markers on page 0x13, not physical key behavior)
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
        <LiveProfiles snapshot={snapshot} />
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
              <p className="muted">CRC: <code className="count">0x{snapshot.crc.toString(16).padStart(8, '0')}</code>. Active magnetic layer: {snapshot.activeMagneticLayer}. All values are raw; rows and columns are matrix coordinates, not physical key labels.</p>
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
