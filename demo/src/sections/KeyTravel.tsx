import { useState } from 'react';
import { su68Labels, su68Matrix } from '../su68Matrix';
import { Su68Board } from '../Su68Board';
import type { Su68BatchChange } from '../liveReadSession';
import { su68BatchValueMax, type LiveBatchSummary } from '../useLiveRead';
import type { BankSnapshot } from '../snapshotProfile';
import { Hint, Tabs } from '../ui';

// Key travel (AP/RT): the magnetic records of one bank (M1, M2 or M3).

const rawFields = [
  { key: 'rtFlag', label: 'Rapid trigger', max: 1 },
  { key: 'rtHead', label: 'RT head', max: 65535 },
  { key: 'rtPress', label: 'RT press', max: 65535 },
  { key: 'rtRelease', label: 'RT release', max: 65535 },
  { key: 'fixedPress', label: 'Actuation point', max: 65535 },
  { key: 'fixedRelease', label: 'Release point', max: 65535 },
  { key: 'fixedDead', label: 'Deadzone', max: 65535 },
] as const;

type MagneticField = typeof rawFields[number]['key'];
type KeyPatch = Record<MagneticField, number>;
type KeyDraft = Partial<Record<MagneticField, string>>;
type MatrixPosition = { row: number; column: number };
type MatrixRecord = MatrixPosition & KeyPatch;
type Snapshot = BankSnapshot;

// What a MAG_CFG single reset writes (J2W68_MAG_RESET_DEFAULT in tools/j2w68_expect.ts).
const magResetDefault: KeyPatch = { rtFlag: 1, rtHead: 50, rtPress: 30, rtRelease: 30, fixedPress: 180, fixedRelease: 30, fixedDead: 0 };
export const magResetLabel = 'Reset to firmware default';

export type KeyTravelProps = {
  status: 'idle' | 'reading' | 'ready' | 'error';
  debug: boolean;
  snapshot: Snapshot | null;
  batch: LiveBatchSummary | null;
  restorePosition: MatrixPosition | null;
  bank: 1 | 2 | 3;
  setBank: (bank: 1 | 2 | 3) => void;
  onRead: () => void;
  onActivateMagneticBank: (bank: 1 | 2 | 3) => void;
  onApply: (row: number, column: number, patch: KeyPatch) => void;
  onApplyMagneticBatch: (positions: readonly MatrixPosition[], change: Su68BatchChange) => void;
  onRestore: () => void;
  canRestore: boolean;
  // MAG_CFG single reset of one record (08 31 02): the firmware default, not a restoration.
  onResetMagnetic?: (row: number, column: number) => void;
  // The selected key ("row:column"); kept above the section switch when given.
  selected?: string;
  setSelected?: (position: string) => void;
};

export const positionId = ({ row, column }: MatrixPosition) => `${row}:${column}`;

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

export function KeyTravel(props: KeyTravelProps) {
  const { status, debug, snapshot, batch, bank, setBank, onRead, onActivateMagneticBank } = props;
  const [ownSelected, setOwnSelected] = useState(positionId(su68Matrix[0]));
  const selected = props.selected ?? ownSelected;
  const setSelected = props.setSelected ?? setOwnSelected;
  const [mode, setMode] = useState<'single' | 'multi'>('single');
  const writingBlocked = status === 'reading';
  const activeBank = snapshot?.activeMagneticLayer;
  const canActivate = snapshot?.configuration !== undefined;
  const magneticTargets = ([1, 2, 3] as const).filter(target => activeBank !== undefined && activeBank <= 2 && target !== activeBank + 1);
  // Edits always target the snapshot's own bank: show them only under that bank's tab.
  const shown = snapshot && snapshot.bank === bank ? snapshot : null;
  const statusText = {
    idle: snapshot ? 'Ready to read again.' : 'No magnetic snapshot has been read.',
    reading: 'Working with the keyboard…',
    ready: snapshot ? `M${snapshot.bank} snapshot available: ${snapshot.records.length} records.` : 'No magnetic snapshot is available.',
    error: '',
  }[status];

  return (
    <div className="section-body">
      <div className="section-toolbar">
        <Tabs label="Magnetic bank" value={bank} disabled={status === 'reading'} onChange={setBank}
          options={([1, 2, 3] as const).map(value => ({ id: value, label: `M${value}`, marker: activeBank === value - 1 ? 'Active' : undefined }))} />
        <button className={shown ? 'quiet' : 'primary'} type="button" disabled={status === 'reading'} onClick={onRead}>Read M{bank}</button>
        {canActivate && magneticTargets.includes(bank) && <button className="quiet" type="button" disabled={writingBlocked}
          onClick={() => onActivateMagneticBank(bank)}>Activate M{bank}</button>}
        <span className="toolbar-status" role="status">{activeBank === 0 || activeBank === 1 || activeBank === 2
          ? `Active bank: M${activeBank + 1}.` : 'Read a bank to see which one is active.'}</span>
      </div>
      <p className="hint" role="status">{statusText}</p>
      {snapshot && !shown && <p className="hint">Last read: M{snapshot.bank}. Read M{bank} to edit it.</p>}
      <Tabs label="Selection" size="small" value={mode} onChange={setMode}
        options={[{ id: 'single', label: 'One key' }, { id: 'multi', label: 'Several keys' }]} />
      {mode === 'single'
        ? <SingleKey {...props} snapshot={shown} selected={selected} setSelected={setSelected} />
        : <MultiKey status={status} snapshot={shown} batch={batch} onApplyMagneticBatch={props.onApplyMagneticBatch} />}
      {batch?.failure && <BatchReadback {...batch} />}
      {debug && <p className="hint">Values are raw protocol integers.</p>}
    </div>
  );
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

function SingleKey({ status, debug, snapshot, restorePosition, onApply, onRestore, canRestore, onResetMagnetic, selected, setSelected }:
  KeyTravelProps & { selected: string; setSelected: (position: string) => void }) {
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
  const [row, column] = selected.split(':').map(Number);
  const keyName = su68Labels[row]?.[column] ?? 'Key';
  const value = (key: MagneticField) => values[key] ?? (record ? String(record[key]) : '');
  const setValue = (key: MagneticField, text: string) => setDraft({ snapshot, position: selected, values: { ...values, [key]: text } });
  const field = (key: MagneticField) => {
    const { label, max } = rawFields.find(entry => entry.key === key)!;
    return (
      <label className="field" key={key}><span>{label}</span>
        <input type="number" inputMode="numeric" min={0} max={max} step={1} required value={value(key)}
          disabled={fieldsDisabled} onChange={event => setValue(key, event.currentTarget.value)} />
      </label>
    );
  };
  const rtOn = value('rtFlag') === '1';

  return (
    <>
      <LiveKeyMap snapshot={snapshot} selected={selected} onSelect={setSelected} />
      <section className="card inspector" aria-label="Key editor">
        <div className="card-head">
          <h3>{keyName}{snapshot ? ` · M${snapshot.bank}` : ''}</h3>
          {debug && <label className="field inline"><span>Matrix key</span>
            <select value={selected} disabled={editDisabled} onChange={event => setSelected(event.currentTarget.value)}>
              {su68Matrix.map(position => (
                <option key={positionId(position)} value={positionId(position)}>{position.label} (row {position.row}, column {position.column})</option>
              ))}
            </select>
          </label>}
        </div>
        <div className="card-body">
          {!snapshot && <p className="hint" role="status">Read the bank to edit this key.</p>}
          {snapshot && !record && <p className="status" role="status">The selected matrix record is not in this snapshot.</p>}
          {unsupportedFlag && <p className="status" role="status">Editing is disabled: this key's rapid trigger flag is neither on nor off.</p>}
          <div className="field-grid">
            {field('fixedPress')}
            {field('fixedRelease')}
            {field('fixedDead')}
          </div>
          <div className="toggle-row">
            <button className="switch-row" type="button" role="switch" aria-checked={rtOn} aria-label="Rapid trigger" disabled={fieldsDisabled}
              onClick={() => setValue('rtFlag', rtOn ? '0' : '1')}>
              <span>Rapid trigger</span><span className="switch-state">{rtOn ? 'On' : 'Off'}</span><span className="switch-track" aria-hidden="true" />
            </button>
          </div>
          <div className="field-grid">
            {field('rtPress')}
            {field('rtRelease')}
            {field('rtHead')}
          </div>
          {debug && <label className="field"><span>RT flag (raw)</span>
            <input type="number" inputMode="numeric" min={0} max={1} step={1} required value={value('rtFlag')}
              disabled={fieldsDisabled} onChange={event => setValue('rtFlag', event.currentTarget.value)} />
          </label>}
          <div className="button-row">
            <button className="primary" type="button" disabled={!patch} onClick={() => {
              if (record && patch) onApply(record.row, record.column, patch);
            }}>Apply</button>
            <button className="quiet" type="button" disabled={reading || !canRestore} onClick={onRestore}>Restore previous</button>
            {onResetMagnetic && <button className="quiet" type="button" disabled={resetBlocked}
              onClick={() => { if (record) onResetMagnetic(record.row, record.column); }}>{magResetLabel}</button>}
          </div>
          {restorePosition && <Hint>Restore previous writes {su68Labels[restorePosition.row]?.[restorePosition.column] ?? 'the last edited key'}{debug ? ` (row ${restorePosition.row}, column ${restorePosition.column})` : ''}.</Hint>}
          {onResetMagnetic && record && (isResetDefault ? <Hint>This key already holds the firmware default.</Hint>
            : reserved !== undefined && reserved !== 0 ? <Hint>Reset is not available for this key.</Hint>
              : <Hint>Reset sets RT on, head 50, press 30, release 30, actuation 180, release 30, deadzone 0.</Hint>)}
        </div>
      </section>
    </>
  );
}

const batchFields = {
  fixedPress: 'Actuation point',
  rtFlag: 'Rapid trigger',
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
    <section className="card" aria-label="Partial batch">
      <div className="card-body">
        <p className="hint">{!readback ? 'Read the same bank on the original device to compare the complete bank.'
          : expectedBankMatches ? 'Current bank matches the expected bytes after the verified edits.'
            : `Current bank differs from the expected bytes after the verified edits. ${readback.outsideChangedBytes} changed byte(s) outside the selected records.`}</p>
        <div className="table-scroll">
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
    </section>
  );
}

function MultiKey({ status, snapshot, batch, onApplyMagneticBatch }: Pick<KeyTravelProps, 'status' | 'snapshot' | 'batch' | 'onApplyMagneticBatch'>) {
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
    <>
      {!snapshot && <p className="hint" role="status">Read the bank before selecting keys.</p>}
      {hasBank && eligible.length === 0 && <p className="status" role="status">No key can be edited in this bank.</p>}
      <Su68Board label="Keys to edit together" className="matrix-grid" renderKey={({ row, column, label }, style) => {
        const position = eligibleByPosition.get(`${row}:${column}`);
        if (!position) return <span key={`${row}:${column}`} className="key-cell unbound" style={style} aria-hidden="true"><span className="key-label">{label}</span></span>;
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
      <section className="card inspector" aria-label="Several keys">
        <div className="card-body">
          {eligible.length > 0 && <label className="check"><input type="checkbox" checked={allSelected} disabled={interactionBlocked}
            onChange={event => setSelection(event.currentTarget.checked ? new Set(eligible.map(position => position.id)) : new Set())} />{' '}
            {allSelected ? 'Clear selection' : `Select all (${eligible.length})`}
          </label>}
          <div className="field-grid">
            <label className="field"><span>Setting</span>
              <select value={field} disabled={busy} onChange={event => {
                setField(event.currentTarget.value as Su68BatchChange['field']);
                setValue('');
              }}>
                {Object.entries(batchFields).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </select>
            </label>
            <label className="field"><span>{isRtFlag ? 'Rapid trigger (0 off, 1 on)' : `New ${fieldLabel} (0–${valueMax})`}</span>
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
            <span className="hint">{selected.length} selected · {changed} will change</span>
          </div>
          {batch && <p className="status" role={batch.failure ? 'alert' : 'status'}>
            Last batch at {lastBatchFieldLabel} {batch.value}: {batch.applied} applied, {batch.skipped} skipped (already at that value).{batch.failure ? ` ${batch.failure.message}` : ''}
          </p>}
        </div>
      </section>
    </>
  );
}
