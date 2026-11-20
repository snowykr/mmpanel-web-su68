import { useId, useState } from 'react';
import { su68Matrix } from './su68Matrix';

const editableFields = new Set(['rtFlag', 'rtPress', 'rtRelease', 'fixedPress']);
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
type Snapshot = { crc: number; records: readonly MatrixRecord[]; activeMagneticLayer: number; rawBank: Uint8Array };
type SnapshotExport = Omit<Snapshot, 'rawBank'> & { schema: 'su68.matrix.v1'; bank: 1; rawBank: number[] };

type LiveSnapshotProps = {
  status: 'idle' | 'reading' | 'ready' | 'error';
  error: string | null;
  snapshot: Snapshot | null;
  recoveryBaseline: Snapshot | null;
  restorePosition: MatrixPosition | null;
  onRead: () => void;
  onDisconnect: () => void;
  onApply: (row: number, column: number, patch: KeyPatch) => void;
  onRestore: () => void;
  canRestore: boolean;
};

function downloadSnapshot({ crc, records, activeMagneticLayer, rawBank }: Snapshot, filename = 'su68-m1-snapshot.json') {
  const data: SnapshotExport = { schema: 'su68.matrix.v1', bank: 1, crc, records, activeMagneticLayer, rawBank: [...rawBank] };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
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

function LiveKeyEditor({ status, snapshot, recoveryBaseline, restorePosition, onApply, onRestore, canRestore }: Pick<LiveSnapshotProps, 'status' | 'snapshot' | 'recoveryBaseline' | 'restorePosition' | 'onApply' | 'onRestore' | 'canRestore'>) {
  const [selected, setSelected] = useState(positionId(su68Matrix[0]));
  const [draft, setDraft] = useState<{ snapshot: Snapshot | null; values: KeyDraft }>({ snapshot, values: {} });
  // Keep the key selection, but replace its edits with the latest live values.
  if (draft.snapshot !== snapshot) setDraft({ snapshot, values: {} });

  const record = snapshot?.records.find(entry => positionId(entry) === selected);
  const values = draft.snapshot === snapshot ? draft.values : {};
  const reading = status === 'reading';
  const unsupportedLayer = snapshot !== null && snapshot.activeMagneticLayer !== 0;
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
        {unsupportedLayer && <p className="status" role="status">Editing requires active magnetic layer 0. The live snapshot reports layer {snapshot.activeMagneticLayer}.</p>}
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
        <p className="muted">Fixed press is the actuation point; RT flag enables rapid trigger and RT press/release set its thresholds. Values are raw protocol integers, not millimeters. Firmware-allowed ranges and actual travel have not been validated. Other fields are preserved.</p>
        <div className="two-up">
          {rawFields.map(({ key, label, max }) => (
            <label className="field" key={key}><span>{label} (raw)</span>
              <input type="number" inputMode="numeric" min={0} max={max} step={1} required value={values[key] ?? record?.[key] ?? ''}
                disabled={fieldsDisabled || !editableFields.has(key)}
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

export function LiveSnapshot({ status, error, snapshot, recoveryBaseline, restorePosition, onRead, onDisconnect, onApply, onRestore, canRestore }: LiveSnapshotProps) {
  const titleId = useId();
  const statusText = {
    idle: snapshot ? 'Ready to read again.' : 'No M1 snapshot has been read.',
    reading: 'Working with the M1 matrix…',
    ready: snapshot ? `M1 snapshot available: ${snapshot.records.length} records.` : 'No M1 snapshot is available.',
    error: '',
  }[status];
  const errorText = error || (status === 'error' ? 'The M1 operation failed.' : '');

  return (
    <section className="surface" aria-labelledby={titleId}>
      <div className="surface-head"><h2 id={titleId}>M1 live snapshot</h2><span className="badge">Live device</span></div>
      <div className="panel-body">
        <p className="muted">Close MMPanel before reading or editing. The live snapshot and per-key editor are separate from the demo draft.</p>
        <p className="muted">On this SU68, browser M1 reads matched a native read. AP and RT threshold edits, physical actuation change, and restoration were verified by readback and by pressing the physical key.</p>
        <div className="button-row">
          <button className="primary" type="button" disabled={status === 'reading'} onClick={onRead}>Read M1 snapshot</button>
          <button className="quiet" type="button" onClick={onDisconnect}>Disconnect</button>
          {snapshot && <button className="quiet" type="button" disabled={status === 'reading'} onClick={() => downloadSnapshot(snapshot)}>Download snapshot JSON</button>}
        </div>
        <p className="status" role="status">{statusText}</p>
        {errorText && <p className="status" role="alert">{errorText}</p>}
        {recoveryBaseline && <div>
          <p className="status" role="alert">Recovery required. Settings writes are blocked until a read on the original device verifies the saved original bank. Reading or disconnecting does not discard this restriction.</p>
          <button className="quiet" type="button" onClick={() => downloadSnapshot(recoveryBaseline, 'su68-m1-recovery-baseline.json')}>Download recovery baseline JSON</button>
        </div>}
        <LiveKeyEditor {...{ status, snapshot, recoveryBaseline, restorePosition, onApply, onRestore, canRestore }} />
        {snapshot && (
          <details open>
            <summary>Raw M1 matrix ({snapshot.records.length} records)</summary>
            <div className="detail-body">
              <p className="muted">CRC: <code className="count">0x{snapshot.crc.toString(16).padStart(8, '0')}</code>. Active magnetic layer: {snapshot.activeMagneticLayer}. All values are raw; rows and columns are matrix coordinates, not physical key labels.</p>
              <div className="key-scroll" role="region" aria-label="Scrollable matrix table" tabIndex={0}>
                <table>
                  <caption>M1 raw matrix records</caption>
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
