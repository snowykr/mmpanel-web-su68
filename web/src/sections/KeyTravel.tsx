import { useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import { su68Labels, su68Matrix } from '../su68Matrix';
import { Su68Board } from '../Su68Board';
import { su68BatchPatch, type Su68BatchChange } from '../liveReadSession';
import { su68BatchValueMax, type LiveBatchSummary } from '../useLiveRead';
import type { BankSnapshot } from '../snapshotProfile';
import { magneticFieldNames, magneticValueText, rtPairGivesWay, rtPairOther, RT_HEAD_RAW_FLOOR, RT_HEAD_RAW_MAX, RT_TRAVEL_RAW, travelMm, travelRaw, TRAVEL_RAW_MAX, TRAVEL_RAW_PER_MM,
  type RtPairField } from '../travelUnits';
import { Dropdown, Hint, Info, RefreshButton, TabPanel, Tabs, Workbench, type DropdownOption } from '../ui';

// Key travel (AP/RT): the magnetic records of one bank (M1, M2 or M3).

const rawFields = [
  { key: 'rtFlag', label: 'Rapid trigger' },
  { key: 'rtHead', label: 'RT head' },
  { key: 'rtPress', label: 'RT press' },
  { key: 'rtRelease', label: 'RT release' },
  { key: 'fixedPress', label: 'Actuation point' },
  { key: 'fixedRelease', label: 'Release point' },
  { key: 'fixedDead', label: 'Deadzone' },
] as const;

type MagneticField = typeof rawFields[number]['key'];
type TravelKey = Exclude<MagneticField, 'rtFlag'>;
type KeyPatch = Record<MagneticField, number>;

// Slider ranges in raw units, in steps of 10 (0.05 mm, the stock slider step). The rapid trigger
// ranges are the stock RT view's (RT press and release to 3.400 mm, head to 1.500 mm with 0 as
// off). Actuation, release and deadzone end at raw 400, the top of the stock Fixed Trigger
// sliders (40 units); these three are Studio's choice, since that view was not seen on this
// keyboard. The number field takes steps of 0.005 mm within the same range, so a slip such as
// typing the raw 180 (180 mm) is refused; debug mode takes any value of the 16-bit field. A
// stored value beyond a range is shown exactly while the slider rests at its end.
const sliderStep = 10;
// A pause after the last press of a step button, after which the value is written.
const nudgeCommitMs = 700;
const sliders: Record<TravelKey, { min: number; max: number; floor?: number }> = {
  fixedPress: { min: 10, max: 400 },
  fixedRelease: { min: 0, max: 400 },
  fixedDead: { min: 0, max: 400 },
  rtPress: { min: 10, max: RT_TRAVEL_RAW },
  rtRelease: { min: 10, max: RT_TRAVEL_RAW },
  // 0 is off; the stock slider's lowest head above that is 0.050 mm.
  rtHead: { min: 0, max: RT_HEAD_RAW_MAX, floor: RT_HEAD_RAW_FLOOR },
};
const isRtPair = (key: MagneticField): key is RtPairField => key === 'rtHead' || key === 'rtPress';
type RtField = RtPairField | 'rtRelease';
const isRtField = (key: MagneticField): key is RtField => isRtPair(key) || key === 'rtRelease';
const labelOf = (key: MagneticField) => rawFields.find(entry => entry.key === key)!.label;
type MatrixPosition = { row: number; column: number };
type Snapshot = BankSnapshot;

// What a MAG_CFG single reset writes (J2W68_MAG_RESET_DEFAULT in protocol/j2w68_expect.ts).
const magResetDefault: KeyPatch = { rtFlag: 1, rtHead: 50, rtPress: 30, rtRelease: 30, fixedPress: 180, fixedRelease: 30, fixedDead: 0 };
const magResetLabel = 'Reset to firmware default';

type KeyTravelProps = {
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

export function KeyTravel(props: KeyTravelProps) {
  const { status, debug, snapshot, batch, bank, setBank, onRead, onActivateMagneticBank } = props;
  const [ownSelected, setOwnSelected] = useState(positionId(su68Matrix[0]));
  const selected = props.selected ?? ownSelected;
  const setSelected = props.setSelected ?? setOwnSelected;
  const [mode, setMode] = useState<'single' | 'multi'>('single');
  const bankTabs = useId();
  const selectionTabs = useId();
  const writingBlocked = status === 'reading';
  const activeBank = snapshot?.activeMagneticLayer;
  const canActivate = snapshot?.configuration !== undefined;
  const magneticTargets = ([1, 2, 3] as const).filter(target => activeBank !== undefined && activeBank <= 2 && target !== activeBank + 1);
  // Edits always target the snapshot's own bank: show them only under that bank's tab.
  const shown = snapshot && snapshot.bank === bank ? snapshot : null;

  return (
    <div className="section-body">
      <div className="section-toolbar">
        <Tabs id={bankTabs} label="Magnetic bank" value={bank} disabled={status === 'reading'} onChange={setBank}
          options={([1, 2, 3] as const).map(value => ({ id: value, label: `M${value}`, marker: activeBank === value - 1 ? 'Active' : undefined }))} />
        <Tabs id={selectionTabs} label="Selection" size="small" value={mode} onChange={setMode}
          options={[{ id: 'single', label: 'One key' }, { id: 'multi', label: 'Several keys' }]} />
        {canActivate && magneticTargets.includes(bank) && <button className="quiet" type="button" disabled={writingBlocked}
          onClick={() => onActivateMagneticBank(bank)}>Activate M{bank}</button>}
        <span className="toolbar-spacer" />
        <span className="toolbar-status" role="status">{activeBank === 0 || activeBank === 1 || activeBank === 2
          ? `Active bank: M${activeBank + 1}.` : ''}</span>
        {shown && <RefreshButton label={`Read M${bank}`} disabled={status === 'reading'} onClick={onRead} />}
      </div>
      <TabPanel tabs={bankTabs} value={bank}>
      {!shown && <div className="empty-state" role="status">
        <span>M{bank} is not loaded.{snapshot ? ` Last read: M${snapshot.bank}.` : ''}</span>
        <button className="primary" type="button" disabled={status === 'reading'} onClick={onRead}>Read M{bank}</button>
      </div>}
      <TabPanel tabs={selectionTabs} value={mode}>{mode === 'single'
        ? <SingleKey {...props} snapshot={shown} selected={selected} setSelected={setSelected} />
        : <MultiKey status={status} debug={debug} snapshot={shown} batch={batch} onApplyMagneticBatch={props.onApplyMagneticBatch} />}</TabPanel>
      {batch?.failure && <BatchReadback {...batch} />}
      </TabPanel>
      {debug && <p className="hint debug-line">Millimetres are raw ÷ {TRAVEL_RAW_PER_MM} (the stock display scale, 0.005 mm per raw unit); frames carry the raw value.</p>}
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
          <span className="key-value">{record ? travelMm(record.fixedPress) : '—'}</span>
        </button>
      );
    }} />
  );
}

// One magnetic value in millimetres: a slider for 0.05 mm steps and a number field for exact
// values. `raw` is the stored value. `onCommit` is called once per finished change (the slider
// released, the field left or Enter), never while dragging or typing.
// The keys that move a range input.
const sliderKeys = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End'];

function TravelField({ label, raw, slider, disabled, debug, onCommit, onPreview, zeroLabel }: {
  label: string; raw: number | undefined; slider: { min: number; max: number; floor?: number }; disabled: boolean; debug: boolean;
  onCommit: (raw: number) => void;
  // The value being dragged or typed before it is committed (null when there is none).
  onPreview?: (raw: number | null) => void;
  // What the value 0 means for this field ("Off" for the RT head).
  zeroLabel?: string;
}) {
  const [text, setText] = useState<string | null>(null);
  const [drag, setDrag] = useState<number | null>(null);
  // An edit in progress is dropped when another task disables the field: it was never written.
  if (disabled && (text !== null || drag !== null)) { setText(null); setDrag(null); }
  const limit = debug ? { min: 0, max: TRAVEL_RAW_MAX } : slider;
  // `floor`: the lowest value above zero the field takes outside debug mode.
  const floor = debug ? 0 : slider.floor ?? 0;
  const typed = text === null ? null : travelRaw(text, limit.min, limit.max, floor);
  // The slider follows a valid typed value, as the other field of an RT pair follows its preview.
  const shown = drag ?? typed ?? raw;
  const commit = (value: number | null) => { if (value !== null && raw !== undefined && value !== raw) onCommit(value); };
  // A stored value outside the range (or between zero and the floor) is never pulled into the
  // range by a step. The field is then a text field: the browser has no step of its own there
  // (spin buttons, wheel), which would jump to the range's end or across the floor and give a
  // valid value that leaving the field writes. Typing still replaces the value.
  const outside = raw !== undefined && (raw < limit.min || raw > limit.max || (raw > 0 && raw < floor));
  // The slider keeps its own range in debug mode too, so a value the field takes can still sit
  // beyond the slider's end.
  const beyondSlider = raw !== undefined && (raw < slider.min || raw > slider.max || (raw > 0 && raw < floor));
  const previewing = drag ?? typed;
  const latestPreview = useRef(onPreview);
  latestPreview.current = onPreview;
  useEffect(() => { latestPreview.current?.(previewing); }, [previewing]);
  const endDrag = () => { if (drag !== null) { commit(drag); setDrag(null); } };
  const endText = () => { if (text !== null) { commit(typed); setText(null); } };
  // A drag ends with the native change event (wherever the pointer is released); a key ends with
  // its release, so holding one moves several steps and commits once.
  const range = useRef<HTMLInputElement>(null);
  // A key that moves the slider is held. Studio steps the slider itself (below), so a native
  // change while one is held is not taken.
  const stepping = useRef(false);
  const latestEnd = useRef(endDrag);
  latestEnd.current = endDrag;
  useEffect(() => {
    const element = range.current;
    if (!element) return;
    const onChange = () => { if (!stepping.current) latestEnd.current(); };
    element.addEventListener('change', onChange);
    return () => element.removeEventListener('change', onChange);
  }, []);
  // One step of `size` raw towards `direction` (+1 deeper, -1 shallower) within `bounds`, crossing
  // the gap between zero and the floor. Null when the step does not move in its own direction
  // (at the end of the range).
  const stepFrom = (from: number, direction: 1 | -1, size: number, bounds: { min: number; max: number }) => {
    const next = from + direction * size;
    const stepped = Math.min(bounds.max, Math.max(bounds.min, next > 0 && next < floor ? (direction > 0 ? floor : 0) : next));
    return (direction > 0 ? stepped > from : stepped < from) ? stepped : null;
  };
  // The number field's arrow keys and the buttons beside the slider step by 0.005 mm. A stored
  // value outside the range is left alone: a step towards the range would be clamped to its end,
  // a far larger change than one step.
  const nudge = (direction: 1 | -1) => {
    const from = typed ?? raw;
    if (from === undefined || (typed === null && outside)) return false;
    const stepped = stepFrom(from, direction, 1, limit);
    if (stepped === null) return false;
    setText(travelMm(stepped));
    return true;
  };
  // Button presses are collected like typing and written once they pause, so quick presses make
  // one write (a write disables the field, which would drop the next press).
  const [pressed, setPressed] = useState(0);
  const latestEndText = useRef(endText);
  latestEndText.current = endText;
  useEffect(() => {
    if (!pressed) return;
    const timer = setTimeout(() => latestEndText.current(), nudgeCommitMs);
    return () => clearTimeout(timer);
  }, [pressed]);
  const press = (direction: 1 | -1) => { if (nudge(direction)) setPressed(count => count + 1); };
  const sliderValue = Math.min(slider.max, Math.max(slider.min, shown ?? slider.min));
  return (
    <div className="travel-col" data-editing={text !== null || drag !== null ? '' : undefined}
      // A typed or pressed value is written when focus leaves the column (or after the buttons' pause).
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) endText(); }}>
      <span className="travel-label">{label}</span>
      <div className="travel-body">
        <input ref={range} type="range" className="travel-slider" aria-label={label} aria-orientation="vertical"
          min={slider.min} max={slider.max} step={sliderStep} disabled={disabled} value={sliderValue}
          style={{ '--fill': `${((sliderValue - slider.min) / (slider.max - slider.min)) * 100}%` } as CSSProperties}
          aria-valuetext={shown === undefined ? undefined : shown === 0 && zeroLabel ? zeroLabel : `${travelMm(shown)} mm`}
          onChange={event => { if (!stepping.current) setDrag(event.currentTarget.valueAsNumber); }}
          onBlur={() => { stepping.current = false; endDrag(); }}
          onKeyDown={event => {
            if (!sliderKeys.includes(event.key)) return;
            // The slider runs top to bottom, deeper further down, so Studio steps it itself: the
            // browser's own keys would move a vertical slider the other way.
            event.preventDefault();
            stepping.current = true;
            // The slider shows a stored value outside its range at its end; a key there would step
            // from that end and write a value never chosen. Only a drag or typing replaces it.
            if (raw === undefined || (beyondSlider && drag === null)) return;
            const from = drag ?? sliderValue;
            const key = event.key;
            const next = key === 'Home' ? (from > slider.min ? slider.min : null)
              : key === 'End' ? (from < slider.max ? slider.max : null)
              : stepFrom(from, key === 'ArrowDown' || key === 'ArrowRight' || key === 'PageDown' ? 1 : -1,
                key.startsWith('Page') ? sliderStep * 5 : sliderStep, slider);
            if (next !== null) setDrag(next);
          }}
          onKeyUp={() => { stepping.current = false; endDrag(); }} />
        <span className="travel-steps">
          <button type="button" className="travel-step" aria-label={`${label}: less`} disabled={disabled} onClick={() => press(-1)}>
            <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 7.5 6 4l3.5 3.5" /></svg>
          </button>
          <button type="button" className="travel-step" aria-label={`${label}: more`} disabled={disabled} onClick={() => press(1)}>
            <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 4.5 6 8l3.5-3.5" /></svg>
          </button>
        </span>
      </div>
      <span className="travel-number">
        <input type={outside ? 'text' : 'number'} inputMode="decimal" aria-label={`${label} (mm)`}
          min={outside ? undefined : limit.min / TRAVEL_RAW_PER_MM} max={outside ? undefined : limit.max / TRAVEL_RAW_PER_MM} step={outside ? undefined : 1 / TRAVEL_RAW_PER_MM}
          disabled={disabled} aria-invalid={text !== null && typed === null ? true : undefined}
          title={`${travelMm(limit.min)}–${travelMm(limit.max)} mm`}
          value={text ?? (shown === undefined ? '' : travelMm(shown))}
          onChange={event => setText(event.currentTarget.value)}
          onKeyDown={event => {
            if (event.key === 'Enter') endText();
            else if (event.key === 'Escape') setText(null);
            else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
              // Stepped here, not by the browser, so that a step crosses the gap between zero and
              // the floor in either direction.
              event.preventDefault();
              nudge(event.key === 'ArrowUp' ? 1 : -1);
            }
          }} />
        {zeroLabel && shown === 0 && text === null ? <span className="travel-zero">{zeroLabel}</span> : <span className="travel-unit" aria-hidden="true">mm</span>}
      </span>
      {debug && <span className="travel-raw">{shown === undefined ? '' : `raw ${shown}`}</span>}
    </div>
  );
}

function SingleKey({ status, debug, snapshot, restorePosition, onApply, onRestore, canRestore, onResetMagnetic, selected, setSelected }:
  KeyTravelProps & { selected: string; setSelected: (position: string) => void }) {
  // The value just committed, shown while its write runs so the control does not jump back.
  const matrixKeyId = useId();
  const [sent, setSent] = useState<{ snapshot: Snapshot | null; position: string; values: Partial<KeyPatch> } | null>(null);
  const reading = status === 'reading';
  const record = snapshot?.records.find(entry => positionId(entry) === selected);
  const pending = sent && reading && sent.snapshot === snapshot && sent.position === selected ? sent.values : {};
  const unsupportedFlag = record !== undefined && record.rtFlag !== 0 && record.rtFlag !== 1;
  const editDisabled = reading || !snapshot;
  const fieldsDisabled = editDisabled || !record || unsupportedFlag;
  const reserved = record && snapshot ? snapshot.rawBank[14 * (record.row * 15 + record.column) + 1] : undefined;
  const isResetDefault = !!record && rawFields.every(({ key }) => record[key] === magResetDefault[key]);
  const resetBlocked = editDisabled || !record || reserved !== 0 || isResetDefault;
  const [row, column] = selected.split(':').map(Number);
  const keyName = su68Labels[row]?.[column] ?? 'Key';
  // As the stock RT view: RT head and RT press share the travel (setting one pulls the other back
  // when together they would exceed 3.400 mm; seen on the stock screen), and changing an RT value
  // turns rapid trigger on (stock's RT view forces the flag in the copy it saves; read from its
  // code, a stock save was not captured). Debug mode writes exactly what is entered.
  // The value being dragged or typed in an RT field of this key and bank (`at`).
  const [preview, setPreview] = useState<{ key: RtField; raw: number; at: string } | null>(null);
  const at = `${selected}:${snapshot?.bank ?? ''}`;
  const changeOf = (key: MagneticField, raw: number): Partial<KeyPatch> => {
    if (debug || !record || !isRtField(key)) return { [key]: raw };
    const other = isRtPair(key) ? rtPairGivesWay(key, raw, record[rtPairOther(key)]) : null;
    return { [key]: raw, ...(isRtPair(key) && other !== null ? { [rtPairOther(key)]: other } : {}), ...(record.rtFlag === 0 ? { rtFlag: 1 } : {}) };
  };
  const shownPreview = preview?.at === at ? preview : null;
  const previewed = shownPreview && record && !reading && shownPreview.raw !== record[shownPreview.key] ? changeOf(shownPreview.key, shownPreview.raw) : {};
  const value = (key: MagneticField) => pending[key] ?? (shownPreview?.key === key ? undefined : previewed[key]) ?? record?.[key];
  // Every change is one verified write of the whole record with that field changed (and, for an
  // RT value, the rapid trigger flag when it was off and the other of head and press when it has
  // to give way).
  const commit = (key: MagneticField, raw: number) => {
    if (fieldsDisabled || !record || !Number.isInteger(raw) || raw < 0 || raw > TRAVEL_RAW_MAX || raw === record[key]) return;
    const { row: recordRow, column: recordColumn, ...fields } = record;
    const values = changeOf(key, raw);
    setSent({ snapshot, position: selected, values });
    onApply(recordRow, recordColumn, { ...fields, ...values });
  };
  // Keyed by the key and bank too: an edit in progress (a press of the less/more buttons waiting
  // for its pause) is dropped when another key or bank is shown, never written to it.
  const field = (key: TravelKey) => <TravelField key={`${key}:${at}`} label={labelOf(key)} raw={value(key)} slider={sliders[key]}
    disabled={fieldsDisabled} debug={debug} onCommit={raw => commit(key, raw)} zeroLabel={key === 'rtHead' ? 'Off' : undefined}
    onPreview={isRtField(key) ? raw => setPreview(current => raw === null ? (current?.key === key ? null : current) : { key, raw, at }) : undefined} />;
  const rtOn = value('rtFlag') === 1;

  return (
    <Workbench board={<LiveKeyMap snapshot={snapshot} selected={selected} onSelect={setSelected} />}>
      <section className="card inspector" aria-label="Key editor">
        <div className="card-head">
          <h3>{keyName}{snapshot ? ` · M${snapshot.bank}` : ''}</h3>
          <button className="switch-row" type="button" role="switch" aria-checked={rtOn} aria-label="Rapid trigger" disabled={fieldsDisabled}
            onClick={() => commit('rtFlag', rtOn ? 0 : 1)}>
            <span>Rapid trigger</span><span className="switch-state">{rtOn ? 'On' : 'Off'}</span><span className="switch-track" aria-hidden="true" />
          </button>
          {debug && <span className="travel-raw">{record ? `raw ${value('rtFlag')}` : ''}</span>}
          {debug && <div className="field inline"><span id={`${matrixKeyId}-label`}>Matrix key</span>
            <Dropdown labelledBy={`${matrixKeyId}-label`} value={selected} disabled={editDisabled} options={matrixKeyOptions} onChange={setSelected} />
          </div>}
          <div className="card-actions">
            <button className="quiet" type="button" disabled={reading || !canRestore} onClick={onRestore}
              title={restorePosition ? `Writes ${su68Labels[restorePosition.row]?.[restorePosition.column] ?? 'the last edited key'}${debug ? ` (row ${restorePosition.row}, column ${restorePosition.column})` : ''}` : undefined}>Restore previous</button>
            {onResetMagnetic && <span className="with-info">
              <button className="quiet" type="button" disabled={resetBlocked}
                onClick={() => { if (record) onResetMagnetic(record.row, record.column); }}>{magResetLabel}</button>
              {record && reserved !== undefined && reserved !== 0 && <Info align="end">Reset is not available for this key.</Info>}
            </span>}
          </div>
        </div>
        <div className="card-body">
          {snapshot && !record && <p className="status" role="status">The selected matrix record is not in this snapshot.</p>}
          {unsupportedFlag && <p className="status" role="status">Editing is disabled: this key's rapid trigger flag is neither on nor off.</p>}
          <div className="travel-split">
            <div className="travel-cols" role="group" aria-label="Actuation">
              {field('fixedPress')}
              {field('fixedRelease')}
              {field('fixedDead')}
            </div>
            {/* Stock order: head, press (down), release (up). */}
            <div className="travel-cols" role="group" aria-label="Rapid trigger settings">
              {field('rtHead')}
              {field('rtPress')}
              {field('rtRelease')}
            </div>
          </div>
          {onResetMagnetic && record && !isResetDefault && !(reserved !== undefined && reserved !== 0) && (debug ? <Hint>Reset sets RT on, head 50, press 30, release 30, actuation 180, release 30, deadzone 0 (raw).</Hint> : null)}
        </div>
      </section>
    </Workbench>
  );
}

const batchFields = {
  fixedPress: 'Actuation point',
  rtFlag: 'Rapid trigger',
  rtHead: 'RT head',
  rtPress: 'RT press',
  rtRelease: 'RT release',
} satisfies Record<Su68BatchChange['field'], string>;
const batchFieldOptions = Object.entries(batchFields).map(([value, label]) => ({ value, label })) as DropdownOption<Su68BatchChange['field']>[];
const matrixKeyOptions: DropdownOption<string>[] = su68Matrix.map(position => ({
  value: positionId(position), label: `${position.label} (row ${position.row}, column ${position.column})`,
}));

const batchFieldLabel = (field: Su68BatchChange['field']) => magneticFieldNames[field];
const batchValueText = magneticValueText;

const batchOutcomeLabels = {
  verified: 'Applied and verified',
  skipped: 'Skipped (already set)',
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

function MultiKey({ status, debug, snapshot, batch, onApplyMagneticBatch }: Pick<KeyTravelProps, 'status' | 'debug' | 'snapshot' | 'batch' | 'onApplyMagneticBatch'>) {
  const [selection, setSelection] = useState<ReadonlySet<string>>(() => new Set());
  const [field, setField] = useState<Su68BatchChange['field']>('fixedPress');
  const settingId = useId();
  // The value to write, raw; it starts at the firmware default of the chosen setting.
  const [chosen, setValue] = useState<number>(magResetDefault.fixedPress);
  // A value being dragged, typed or stepped and not yet committed: Apply uses it, as shown.
  const [editing, setEditing] = useState<number | null>(null);
  const value = editing ?? chosen;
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
  const fieldLabel = batchFieldLabel(field);
  // Outside debug mode the value stays within the field's range (a value committed in debug mode
  // may be left here when debug mode is switched off).
  const bounds = field === 'rtFlag' ? null : sliders[field];
  const valid = Number.isInteger(value) && value >= 0 && value <= su68BatchValueMax(field)
    && (debug || !bounds || (value >= bounds.min && value <= bounds.max && !(value > 0 && value < (bounds.floor ?? 0))));
  // Outside debug mode an RT value also turns rapid trigger on where it is off, as a single edit does.
  const change: Su68BatchChange | null = !valid ? null : field === 'rtFlag' ? { field, value: value as 0 | 1 }
    : field === 'fixedPress' ? { field, value } : { field, value, rtOn: !debug };
  const written = change ? selected.filter(({ record }) => su68BatchPatch(change, record) !== null) : [];
  const changed = written.length;
  // A batch never moves the other field of the RT head and RT press pair. Where the two would
  // together exceed the travel, those keys are refused here (not in debug mode).
  const overTravel = !debug && isRtPair(field)
    ? written.filter(({ record }) => rtPairGivesWay(field, value, record[rtPairOther(field)]) !== null) : [];
  const interactionBlocked = busy || !hasBank;
  const allSelected = eligible.length > 0 && selected.length === eligible.length;
  function toggle(id: string) {
    setSelection(previous => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }
  const board = <>
      {hasBank && eligible.length === 0 && <p className="status" role="status">No key can be edited in this bank.</p>}
      <Su68Board label="Keys to edit together" className="matrix-grid" renderKey={({ row, column, label }, style) => {
        const position = eligibleByPosition.get(`${row}:${column}`);
        if (!position) return <span key={`${row}:${column}`} className="key-cell unbound" style={style} aria-hidden="true"><span className="key-label">{label}</span></span>;
        const shown = field === 'rtFlag' ? (position.record.rtFlag === 1 ? 'On' : 'Off')
          : field === 'rtHead' && position.record.rtHead === 0 ? 'Off' : travelMm(position.record[field]);
        return (
          <button key={position.id} type="button" className="key-cell" style={style} aria-pressed={selection.has(position.id)}
            disabled={interactionBlocked}
            aria-label={`${position.label}, row ${position.row}, column ${position.column}, ${fieldLabel} ${batchValueText(field, position.record[field])}`}
            onClick={() => toggle(position.id)}>
            <span className="key-label">{position.label}</span>
            <span className="key-value">{shown}</span>
          </button>
        );
      }} />
    </>;
  return (
    <Workbench board={board}>
      <section className="card inspector" aria-label="Several keys">
        <div className="card-body">
          <div className="batch-line">
            <div className="field"><span id={`${settingId}-label`}>Setting</span>
              <Dropdown labelledBy={`${settingId}-label`} value={field} disabled={busy} options={batchFieldOptions} onChange={next => {
                setField(next);
                setEditing(null);
                setValue(magResetDefault[next]);
              }} />
            </div>
            {field === 'rtFlag'
              ? <div className="toggle-row">
                <button className="switch-row" type="button" role="switch" aria-checked={value === 1} aria-label="Rapid trigger for the selected keys" disabled={busy}
                  onClick={() => setValue(value === 1 ? 0 : 1)}>
                  <span>Rapid trigger</span><span className="switch-state">{value === 1 ? 'On' : 'Off'}</span><span className="switch-track" aria-hidden="true" />
                </button>
              </div>
              : <TravelField key={field} label={`New ${fieldLabel}`} raw={chosen} slider={sliders[field]} disabled={busy} debug={debug} onCommit={setValue}
                onPreview={setEditing}
                zeroLabel={field === 'rtHead' ? 'Off' : undefined} />}
          </div>
          <div className="button-row">
            {eligible.length > 0 && <label className="check"><input type="checkbox" checked={allSelected} disabled={interactionBlocked}
              onChange={event => setSelection(event.currentTarget.checked ? new Set(eligible.map(position => position.id)) : new Set())} />{' '}
              {allSelected ? 'Clear selection' : `Select all (${eligible.length})`}
            </label>}
            <button className="primary" type="button" disabled={!change || changed === 0 || interactionBlocked || overTravel.length > 0}
              onClick={() => {
                if (change) onApplyMagneticBatch(selected.map(({ row, column }) => ({ row, column })), change);
              }}>
              Apply {fieldLabel} {batchValueText(field, value)} to {selected.length} selected
            </button>
            <span className="hint">{selected.length} selected · {changed} will change</span>
          </div>
          {overTravel.length > 0 && isRtPair(field) && <p className="status" role="status">
            Not sent: over {travelMm(RT_TRAVEL_RAW)} mm with the {magneticFieldNames[rtPairOther(field)]} of {overTravel.slice(0, 3).map(position => position.label).join(', ')}{overTravel.length > 3 ? ` and ${overTravel.length - 3} more` : ''}.</p>}
          {batch && <p className="status" role={batch.failure ? 'alert' : 'status'}>
            Last batch at {batchFieldLabel(batch.field)} {batchValueText(batch.field, batch.value)}: {batch.applied} applied, {batch.skipped} skipped (already set).{batch.failure ? ` ${batch.failure.message}` : ''}
          </p>}
        </div>
      </section>
    </Workbench>
  );
}
