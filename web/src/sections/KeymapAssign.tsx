import { useId, useState, type ReactNode } from 'react';
import { su68Matrix } from '../su68Matrix';
import {
  J2W68_COLUMNS, J2W68_MEDIA_COMMANDS, J2W68_MOUSE_ACTIONS, J2W68_RAPID_FIRE_DEFAULT_INTERVAL, J2W68_ROWS,
  decodeJ2w68KeyRecord, decodeJ2w68ProgrammingPage, j2w68MediaLabel, j2w68RapidFireClicks, j2w68RapidFireInterval,
} from '../../../protocol/j2w68_protocol';
import { hasJ2w68MacroLeftovers, isJ2w68KeyRecordDefault, isJ2w68KeyRecordMacro, isJ2w68KeyRecordResettable } from '../../../protocol/j2w68_expect';
import { planStaleWordClean, staleWordRecords, type RestorePlan } from '../restorePlan';
import { PlanView } from '../plan';
import { Hint, NumberField, SelectField, TabPanel, Tabs, Workbench, hex, keyLabel, range, valid } from '../ui';
import { activeLayerOf, keyEditsRefused, macLayerReason, programmingKeys, programmingSelectors, type WriteProps } from './types';
import { KeymapBoard, assignmentText, matrixIndexOf, modeNames } from './keymapShared';

// Assign: one KEY write on the active Programming layer for the selected key.

const cleanLabel = 'Clean stale macro words';

// Rapid fire choices: off, the stock default interval 20 and 1–30 clicks per
// second through the stock converter (interval = 500 / clicks − 1).
const rapidFireOptions: readonly (readonly [number, string, number | undefined])[] = [
  [0, 'Off', undefined],
  [1, `Default (${Math.floor(j2w68RapidFireClicks(J2W68_RAPID_FIRE_DEFAULT_INTERVAL))} clicks/s)`, J2W68_RAPID_FIRE_DEFAULT_INTERVAL],
  ...range(1, 30).map(clicks => [clicks + 1, `${clicks} clicks/s`, j2w68RapidFireInterval(clicks)] as const),
];

type AssignType = 'key' | 'mouse' | 'dks' | 'fn' | 'media' | 'macro';
const assignTypes: readonly { id: AssignType; label: string }[] = [
  { id: 'key', label: 'Key' }, { id: 'mouse', label: 'Mouse' }, { id: 'dks', label: 'DKS' }, { id: 'fn', label: 'Fn layer' },
  { id: 'media', label: 'Media' }, { id: 'macro', label: 'Macro' },
];

// The remap or DKS target (one-based row, zero-based column): a button that
// turns the board into a target picker. A target that is not a labelled key is
// shown by position.
function TargetKey({ label, row, col, picking, onPick }: { label: string; row: number; col: number; picking: boolean; onPick: () => void }) {
  const index = matrixIndexOf(row - 1, col);
  return (
    <div className="field"><span>{label}</span>
      <button type="button" className={`target-button${picking ? ' picking' : ''}`} aria-pressed={picking} aria-label={`${label}: ${index < 0 ? `row ${row}, column ${col}` : su68Matrix[index].label}. ${picking ? 'Click a key on the board' : 'Change'}`}
        onClick={onPick}>
        <b>{index < 0 ? `Row ${row}, column ${col}` : su68Matrix[index].label}</b>
        <span>{picking ? 'Click a key on the board…' : 'Change'}</span>
      </button>
    </div>
  );
}

export function KeymapAssign({ busy, debug, scene, onWrite, onRunPlan, position, setPosition, onOpenMacros, boardControls }: WriteProps & {
  page: Uint8Array | undefined; position: number; setPosition: (index: number) => void; onOpenMacros: () => void;
  // Shown in the row above the board (the layer's layout control).
  boardControls?: ReactNode;
}) {
  const { row, column: col } = su68Matrix[position];
  const [type, setType] = useState<AssignType>('key');
  const [desRow, setDesRow] = useState(1);
  const [desCol, setDesCol] = useState(0);
  const [dksRow, setDksRow] = useState(1);
  const [dksCol, setDksCol] = useState(0);
  const [dksInterval, setDksInterval] = useState(20);
  const [fnLayer, setFnLayer] = useState<0 | 1 | 2 | 3>(1);
  const [cleanPlan, setCleanPlan] = useState<RestorePlan | null>(null);
  const [mediaIndex, setMediaIndex] = useState(1);
  const [mediaData, setMediaData] = useState(0);
  const [mediaChoice, setMediaChoice] = useState(0);
  const [mouseAction, setMouseAction] = useState(0);
  const [rapidFire, setRapidFire] = useState(0);
  const [dksKind, setDksKind] = useState<'key' | 'mouse'>('key');
  const typeTabs = useId();
  const dksTabs = useId();
  const [dksButton, setDksButton] = useState<1 | 2 | 4>(1);
  const [dksToAll, setDksToAll] = useState(false);
  // Which target the board picks instead of the source key.
  const [picking, setPicking] = useState<'remap' | 'dks' | null>(null);
  const dev = scene?.images.dev;
  const active = activeLayerOf(scene);
  const page = active === null ? undefined : scene?.images[programmingKeys[active]];
  const record = page ? decodeJ2w68KeyRecord(page, row, col) : null;
  const header = page ? decodeJ2w68ProgrammingPage(page) : null;
  const isDefault = page ? isJ2w68KeyRecordDefault(page, row, col) : false;
  const resettable = page ? isJ2w68KeyRecordResettable(page, row, col) && !isDefault : false;
  const holdsMacro = page ? isJ2w68KeyRecordMacro(page, row, col) && (record?.prog.step ?? 0) > 0 : false;
  const blocked = busy || !page || active === null || keyEditsRefused(scene);
  // A set replaces any other assignment, and a set over a macro ends the macro;
  // only a record with an unmeasured field is refused.
  const leftovers = page ? hasJ2w68MacroLeftovers(page, row, col) : false;
  // key_t.locked (stock LOCK, "disable"): a locked record takes only the bare unlock frame.
  const locked = record ? record.locked !== 0 : false;
  const setBlocked = blocked || locked || leftovers || !(isDefault || resettable || holdsMacro);
  const lockBlocked = blocked || !record || record.locked > 1;
  const rapid = rapidFireOptions[rapidFire]?.[2];
  // The raw media option exists in debug mode only.
  const choice = !debug && mediaChoice >= J2W68_MEDIA_COMMANDS.length ? 0 : mediaChoice;
  const media = choice < J2W68_MEDIA_COMMANDS.length ? J2W68_MEDIA_COMMANDS[choice] : { index: mediaIndex, data: mediaData };
  const stale = page ? staleWordRecords(page) : [];
  const keyStale = stale.some(entry => entry.row === row && entry.col === col);
  const shownClean = cleanPlan && cleanPlan.shown[active === null ? 'p1' : programmingKeys[active]] === page ? cleanPlan : null;
  const target = keyLabel(row, col);
  const layerName = active === null ? '' : `layer ${active + 1}`;
  const key = active === null ? null : { layer: active, row, col };
  const desRows = range(1, J2W68_ROWS).map(r => [r, `row ${r} (one-based)`] as const);
  const desCols = (oneBased: number) => range(0, J2W68_COLUMNS - 1).map(c => [c, `column ${c} (${keyLabel(oneBased - 1, c)})`] as const);
  const writeRemap = (remapKind: 'key' | 'mouse') => key && onWrite(remapKind === 'key'
    ? { kind: 'key-remap', ...key, desRow, desCol, ...(rapid === undefined ? {} : { rapidFire: rapid }) }
    : { kind: 'key-mouse', ...key, mouse: J2W68_MOUSE_ACTIONS[mouseAction].action, ...(rapid === undefined ? {} : { rapidFire: rapid }) },
  `Remap ${target} to ${remapKind === 'key' ? keyLabel(desRow - 1, desCol) : `mouse ${J2W68_MOUSE_ACTIONS[mouseAction].label.toLowerCase()}`}${rapid === undefined ? '' : ' with rapid fire'}`);
  const rapidSelect = <SelectField label="Rapid fire" value={rapidFire}
    options={rapidFireOptions.map(([value, text, interval]) => [value, debug && interval !== undefined ? `${text} (interval ${interval})` : text] as const)} onChange={setRapidFire} />;
  const setHint = setBlocked && !blocked ? <Hint>{locked ? 'Unlock the key first.' : leftovers ? 'Reset the key first.' : 'This key cannot be changed here.'}</Hint> : null;

  const pick = (index: number) => {
    const entry = su68Matrix[index];
    if (picking === 'remap') { setDesRow(entry.row + 1); setDesCol(entry.column); }
    else if (picking === 'dks') { setDksRow(entry.row + 1); setDksCol(entry.column); }
    else setPosition(index);
    setPicking(null);
  };
  const board = <KeymapBoard page={page} selected={position} onSelect={pick} mode={picking ? 'target' : 'source'}
    label={picking ? 'Target key' : 'Keymap keys'}
    target={picking === 'remap' ? matrixIndexOf(desRow - 1, desCol) : picking === 'dks' ? matrixIndexOf(dksRow - 1, dksCol) : undefined} />;
  const boardHead = picking
    ? <div className="board-head picking"><span>Click the {picking === 'dks' ? 'DKS' : 'target'} key for {target}.</span>
      <button className="quiet" type="button" onClick={() => setPicking(null)}>Cancel</button></div>
    : null;

  return (
    <Workbench board={board} above={(boardHead || boardControls) && <div className="board-above">{boardHead}{boardControls}</div>}>
    <section className="card inspector" aria-label="Assign">
      <div className="card-head">
        <h3>{target}{layerName ? ` · ${layerName[0].toUpperCase()}${layerName.slice(1)}` : ''}</h3>
        {record && <span className="pill" role="status">{assignmentText(record, isDefault)}</span>}
        <div className="card-actions" role="group" aria-label="Key actions">
          {locked
            ? <button className="quiet" type="button" disabled={lockBlocked || !locked}
              onClick={() => key && onWrite({ kind: 'key-lock', ...key, locked: 0 }, `Unlock ${target}`)}>Unlock key</button>
            : <button className="quiet" type="button" disabled={lockBlocked || locked}
              title="Disabling keeps the key's assignment; a disabled key takes no other change until it is unlocked."
              onClick={() => key && onWrite({ kind: 'key-lock', ...key, locked: 1 }, `Lock ${target}`)}>Disable key</button>}
          <button className="quiet" type="button" disabled={blocked || locked || !resettable}
            onClick={() => key && onWrite({ kind: 'key-reset', ...key }, `Reset ${target}`)}>Reset key to default</button>
        </div>
      </div>
      <div className="card-body">
        {keyEditsRefused(scene) && <p className="hint" role="status">{macLayerReason}</p>}
        {!page && !keyEditsRefused(scene) && <p className="hint" role="status">{!dev ? 'Read the keyboard to edit keys.'
          : active === null ? `The keyboard reports an unknown layer (${dev[2]}).` : `Read layer ${active + 1} to edit keys.`}</p>}
        {record && !isDefault && <p className="hint" role="status">{locked && !blocked
          ? 'This key is disabled (locked). Only Unlock is offered.'
          : leftovers && !blocked
          ? 'This key keeps the remains of an ended macro. Reset it before assigning.'
          : setBlocked && !blocked
          ? 'This key holds a value Studio cannot replace.'
          : holdsMacro ? 'Assigning ends this key\'s macro.' : 'Assigning replaces the current assignment.'}</p>}
        {debug && record && <p className="hint debug-line">
          Page 0x{active !== null ? hex(programmingSelectors[active], 2) : '??'}{header ? `, token 0x${hex(header.tokenValue, 8)}, macro steps ${header.allStep}` : ''}.
          {' '}{target} (row {row}, column {col}): {modeNames[record.mode] ?? `mode ${record.mode}`}; remap type {record.mod.type} row {record.mod.keyRow} column {record.mod.keyCol} mode {record.mod.mode} interval {record.mod.interval};
          {' '}DKS type {record.dks.type} row {record.dks.keyRow} column {record.dks.keyCol} interval {record.dks.interval}; FN {record.layer.layerNum};
          {' '}media {record.media.index}/{record.media.data}{j2w68MediaLabel(record.media.index, record.media.data) ? ` (${j2w68MediaLabel(record.media.index, record.media.data)})` : ''}; macro steps {record.prog.step}; locked {record.locked}.
        </p>}
        <Tabs id={typeTabs} label="Assignment type" size="small" value={type} onChange={value => { setType(value); setPicking(null); }} options={assignTypes} />

        <TabPanel tabs={typeTabs} value={type}>
        {type === 'key' && <div className="form-line">
          <div className="field-grid">
            <TargetKey label="Target key" row={desRow} col={desCol} picking={picking === 'remap'} onPick={() => setPicking(value => value === 'remap' ? null : 'remap')} />
            {rapidSelect}
            {debug && <>
              <SelectField label="Remap destination row" value={desRow} options={desRows} onChange={setDesRow} />
              <SelectField label="Remap destination column" value={desCol} options={desCols(desRow)} onChange={setDesCol} />
            </>}
          </div>
          <div className="button-row">
            <button className="primary" type="button" disabled={setBlocked} onClick={() => writeRemap('key')}>Assign key</button>
            {setHint}
          </div>
        </div>}

        {type === 'mouse' && <div className="form-line">
          <div className="field-grid">
            <SelectField label="Mouse action" value={mouseAction} options={J2W68_MOUSE_ACTIONS.map(({ label }, i) => [i, label] as const)} onChange={setMouseAction} />
            {rapidSelect}
          </div>
          <div className="button-row">
            <button className="primary" type="button" disabled={setBlocked} onClick={() => writeRemap('mouse')}>Assign mouse action</button>
            {setHint}
          </div>
          <Hint>To change a key remap to a mouse action, reset the key first.</Hint>
        </div>}

        {type === 'dks' && <div className="form-line">
          <Tabs id={dksTabs} label="DKS target" size="small" value={dksKind} onChange={setDksKind}
            options={[{ id: 'key', label: 'Key' }, { id: 'mouse', label: 'Mouse button' }]} />
          <TabPanel tabs={dksTabs} value={dksKind}>
          <div className="field-grid">
            {dksKind === 'key'
              ? <TargetKey label="DKS key" row={dksRow} col={dksCol} picking={picking === 'dks'} onPick={() => setPicking(value => value === 'dks' ? null : 'dks')} />
              : <SelectField label="DKS mouse button" value={dksButton} options={[[1, 'Left button'], [2, 'Right button'], [4, 'Middle button']]} onChange={value => setDksButton(value as 1 | 2 | 4)} />}
            <NumberField label="DKS interval (1–255)" value={dksInterval} min={1} max={255} onChange={setDksInterval} />
            {debug && dksKind === 'key' && <>
              <SelectField label="DKS paired row" value={dksRow} options={desRows} onChange={setDksRow} />
              <SelectField label="DKS paired column" value={dksCol} options={desCols(dksRow)} onChange={setDksCol} />
            </>}
          </div>
          {dksKind === 'key' && <label className="check"><input type="checkbox" checked={dksToAll} disabled={blocked}
            onChange={() => setDksToAll(value => !value)} />{' '}
            Use this interval for every key on {layerName || 'the active layer'}</label>}
          </TabPanel>
          <div className="button-row">
            <button className="primary" type="button" disabled={setBlocked || !valid(dksInterval, 1, 255)}
              onClick={() => key && onWrite(dksKind === 'key'
                ? { kind: 'key-dks', ...key, desRow: dksRow, desCol: dksCol, interval: dksInterval, ...(dksToAll ? { intervalToAll: true } : {}) }
                : { kind: 'key-dks-mouse', ...key, button: dksButton, interval: dksInterval },
              `DKS on ${target}${dksKind === 'key' && dksToAll ? `, interval ${dksInterval} to all keys of ${layerName}` : ''}`)}>Assign DKS</button>
            {setHint}
          </div>
        </div>}

        {type === 'fn' && <div className="form-line">
          <div className="field-grid">
            <SelectField label="Fn layer" value={fnLayer} options={[[0, 'Layer 0'], [1, 'Layer 1'], [2, 'Layer 2'], [3, 'Layer 3']]} onChange={value => setFnLayer(value as 0 | 1 | 2 | 3)} />
          </div>
          <div className="button-row">
            <button className="primary" type="button" disabled={setBlocked}
              onClick={() => key && onWrite({ kind: 'key-fn', ...key, layerNum: fnLayer }, `FN on ${target}`)}>Assign Fn layer</button>
            {setHint}
          </div>
        </div>}

        {type === 'media' && <div className="form-line">
          <div className="field-grid">
            <SelectField label="Media key" value={choice} onChange={setMediaChoice}
              options={[...J2W68_MEDIA_COMMANDS.map(({ index, data, label }, i) => [i, debug ? `${label} (index ${index === 0xff ? 'ff' : index}, data ${data})` : label] as const),
                ...(debug ? [[J2W68_MEDIA_COMMANDS.length, 'Raw index and data'] as const] : [])]} />
            {debug && choice >= J2W68_MEDIA_COMMANDS.length && <>
              <NumberField label="Media index (raw)" value={mediaIndex} min={0} max={255} onChange={setMediaIndex} />
              <NumberField label="Media data (raw)" value={mediaData} min={0} max={255} onChange={setMediaData} />
            </>}
          </div>
          <div className="button-row">
            <button className="primary" type="button" disabled={setBlocked || !valid(media.index, 0, 255) || !valid(media.data, 0, 255)}
              onClick={() => key && onWrite({ kind: 'key-media', ...key, index: media.index, data: media.data }, `Media on ${target}`)}>Assign media key</button>
            {setHint}
          </div>
        </div>}

        {type === 'macro' && <div className="button-row">
          <button className="primary" type="button" onClick={onOpenMacros}>Edit macro for {target}</button>
        </div>}
        </TabPanel>

        {debug && <div className="debug-block">
          <p className="hint" role="status">{!page ? '' : stale.length === 0 ? `No record on ${layerName} holds stale macro RAM-address words.`
            : `${stale.length} record(s) on ${layerName} hold stale macro RAM-address words: ${stale.map(entry => keyLabel(entry.row, entry.col)).join(', ')}.`}</p>
          <div className="button-row">
            <button className="quiet" type="button" disabled={blocked || !keyStale}
              onClick={() => page && scene && setCleanPlan(planStaleWordClean(scene.images, [{ row, col }]))}>Plan: clean stale macro words on this key</button>
            <button className="quiet" type="button" disabled={blocked || stale.length === 0}
              onClick={() => page && scene && setCleanPlan(planStaleWordClean(scene.images))}>Plan: clean stale macro words on {layerName || 'the layer'} ({stale.length})</button>
          </div>
          {shownClean && <>
            <PlanView plan={shownClean} title={cleanLabel} />
            <div className="button-row">
              <button className="primary" type="button" disabled={busy || !!shownClean.refused || shownClean.steps.length === 0}
                onClick={() => { onRunPlan(shownClean, cleanLabel); setCleanPlan(null); }}>Clean stale macro words ({shownClean.steps.length} transactions)</button>
              <button className="quiet" type="button" onClick={() => setCleanPlan(null)}>Cancel</button>
            </div>
          </>}
        </div>}
      </div>
    </section>
    </Workbench>
  );
}
