import { memo, useCallback, useMemo, useState, type ReactNode } from 'react';
import { su68Labels, su68Matrix } from './su68Matrix';
import { Su68Board } from './Su68Board';
import {
  backlightModeOnlyPresets, comboSavedNote, driverRamOnlyNote, fnSaveNote, macroStepsNote, meRamOnlyNote, mixCircleModeOnlyModes,
  offeredMixCircleModes, pfmModeLabel, pickedOrDevice, ramOnlyNote,
  shownBacklightPreset, shownMixCircleMode, unsavedFamilyLabels, type DevicePick, type UnsavedEntry, type WriteBatchStep,
} from './liveState';
import type { J2w68ImageKey, J2w68SaveRequest, J2w68WriteRequest, LiveScene } from './liveReadSession';
import { lightEffects } from '../../tools/encode_j2w68_remap';
import {
  J2W68_COLUMNS, J2W68_COMBO_PAIRS, J2W68_COMBO_SLOTS, J2W68_KEY_MODE, J2W68_MEDIA_COMMANDS, J2W68_MOUSE_ACTIONS,
  J2W68_MACRO_STOCK_MAX_STEPS, J2W68_RAPID_FIRE_DEFAULT_INTERVAL, j2w68MediaLabel, j2w68MouseActionOf, j2w68RapidFireClicks,
  j2w68RapidFireInterval, J2W68_LIGHT_CFG_FIELDS, J2W68_MACRO_INTERVAL_MAX,
  J2W68_MACRO_MAX_STEPS, J2W68_MB_LIGHTS, J2W68_MB_MODE, J2W68_MC_LIGHTS, J2W68_ME_MODE, J2W68_MT_MODE, J2W68_ROWS,
  decodeJ2w68ComboPage, decodeJ2w68DevConfig, decodeJ2w68G24Config, decodeJ2w68KeyRecord, decodeJ2w68MixButtom,
  decodeJ2w68MixCircle, decodeJ2w68MixEnterHeader, decodeJ2w68MixEnterRecord, decodeJ2w68MixTopRecord, decodeJ2w68ProgrammingPage, isJ2w68MacroOrComboKey,
  type J2w68LightCfgField,
} from '../../tools/j2w68_protocol';
import {
  J2W68_MB_STORED_FIELDS, J2W68_MC_STORED_FIELDS, hasJ2w68MacroLeftovers, isJ2w68KeyRecordDefault, isJ2w68KeyRecordMacro, isJ2w68KeyRecordResettable,
  readJ2w68CounterStrafe,
} from '../../tools/j2w68_expect';
import { J2W68_DRIVER_SAVE_KEYS, J2W68_LIGHT_SWITCH_FIELDS, validateJ2w68MacroSteps, type J2w68DevWritableField } from '../../tools/j2w68_transaction';
import { planStaleWordClean, staleWordRecords, type RestorePlan } from './restorePlan';
import { PlanView, ProgressLine, type RunProgress } from './LiveBackup';
import { j2w68PfmModeRefusal, type J2w68CounterStrafeMode, type J2w68MacroStep, type J2w68RebootDevField } from '../../tools/j2w68_frames';

export type LiveWritesProps = {
  busy: boolean;
  scene: LiveScene | null;
  unsaved: readonly UnsavedEntry[];
  // Steps of the macros this page session wrote, keyed "<layer index>:<record index>";
  // 'unconfirmed' marks a macro write or clear on that record whose outcome is unknown.
  macroSteps: Readonly<Record<string, readonly J2w68MacroStep[] | 'unconfirmed'>>;
  // Self-saving writes whose outcome was lost (they may already be saved).
  selfSavedUnknown: readonly { image: J2w68ImageKey; text: string }[];
  onReadScene: (keys: readonly J2w68ImageKey[]) => void;
  onWrite: (request: J2w68WriteRequest, label: string) => void;
  onSave: (request: J2w68SaveRequest, label: string) => void;
  onWriteCounterStrafe: (mode: J2w68CounterStrafeMode) => void;
  // One-record writes of one table on several keys, each its own verified transaction.
  onWriteBatch: (steps: readonly WriteBatchStep[], label: string) => void;
  // FPS Enhance and the performance mode (each saves DEV_INIT and reboots the
  // keyboard) and the confirmation shown before it.
  onSetRebootSetting: (field: J2w68RebootDevField, value: 0 | 1) => void;
  rebootConfirmation: (field: J2w68RebootDevField, value: 0 | 1) => { text: string; lost: readonly string[]; unknown: readonly string[]; changes: boolean };
  // A planned run of verified writes (cleaning stale macro words) and its progress.
  onRunPlan: (plan: RestorePlan, label: string) => void;
  progress?: RunProgress;
};

const programmingKeys = ['p1', 'p2', 'p3'] as const;
const programmingSelectors = [0x02, 0x04, 0x13] as const;
const hex = (value: number, width: number) => value.toString(16).padStart(width, '0');
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const keyLabel = (row: number, col: number) => su68Labels[row]?.[col] ?? 'unlabelled';

// A bounded integer input that keeps its text until it parses.
function NumberField({ label, value, min, max, disabled, onChange }: {
  label: string; value: number; min: number; max: number; disabled?: boolean; onChange: (value: number) => void;
}) {
  return (
    <label className="field"><span>{label}</span>
      <input type="number" inputMode="numeric" min={min} max={max} step={1} value={Number.isNaN(value) ? '' : value} disabled={disabled}
        onChange={event => onChange(event.currentTarget.value === '' ? NaN : Number(event.currentTarget.value))} />
    </label>
  );
}

const valid = (value: number, min: number, max: number) => Number.isInteger(value) && value >= min && value <= max;

function SelectField({ label, value, options, disabled, onChange }: {
  label: string; value: number; options: readonly (readonly [number, string])[]; disabled?: boolean; onChange: (value: number) => void;
}) {
  return (
    <label className="field"><span>{label}</span>
      <select value={value} disabled={disabled} onChange={event => onChange(Number(event.currentTarget.value))}>
        {options.map(([option, text]) => <option key={option} value={option}>{text}</option>)}
      </select>
    </label>
  );
}

function Section({ title, children, open = false }: { title: string; children: ReactNode; open?: boolean }) {
  return <details open={open}><summary>{title}</summary><div className="detail-body">{children}</div></details>;
}

// ---------------------------------------------------------------------------
// Programming

const modeNames: Record<number, string> = {
  [J2W68_KEY_MODE.MOD]: 'key', [J2W68_KEY_MODE.PROG]: 'macro', [J2W68_KEY_MODE.MEDIA]: 'media',
  [J2W68_KEY_MODE.FN]: 'FN', [J2W68_KEY_MODE.DKS]: 'DKS', [J2W68_KEY_MODE.SNAP]: 'SNAP',
};

const cleanLabel = 'Clean stale macro words';

// Rapid fire choices: off, the stock default interval 20 and 1–30 clicks per
// second through the stock converter (interval = 500 / clicks − 1).
const rapidFireOptions: readonly (readonly [number, string, number | undefined])[] = [
  [0, 'Off (mode 1)', undefined],
  [1, `Stock default: interval ${J2W68_RAPID_FIRE_DEFAULT_INTERVAL} (shown by the stock app as ${Math.floor(j2w68RapidFireClicks(J2W68_RAPID_FIRE_DEFAULT_INTERVAL))} clicks/s)`, J2W68_RAPID_FIRE_DEFAULT_INTERVAL],
  ...range(1, 30).map(clicks => [clicks + 1, `${clicks} clicks/s (interval ${j2w68RapidFireInterval(clicks)})`, j2w68RapidFireInterval(clicks)] as const),
];

const mouseText = (fields: { button: number; x: number; y: number; wheel: number }) => {
  const action = j2w68MouseActionOf(fields);
  return action ? `mouse ${J2W68_MOUSE_ACTIONS.find(entry => entry.action === action)!.label.toLowerCase()}`
    : `mouse fields button ${fields.button}, x ${fields.x}, y ${fields.y}, wheel ${fields.wheel} (not a stock target)`;
};
const modTargetText = (record: ReturnType<typeof decodeJ2w68KeyRecord>) => {
  const { mod } = record;
  const target = mod.type === 0 ? `row ${mod.keyRow} (one-based), column ${mod.keyCol}`
    : mod.type === 1 ? mouseText({ button: mod.msButton, x: mod.msX, y: mod.msY, wheel: mod.msWheel }) : `type ${mod.type}`;
  const mode = mod.mode === 2 ? `rapid fire, interval ${mod.interval} (stock display ${Math.floor(j2w68RapidFireClicks(mod.interval))} clicks/s)` : `mod mode ${mod.mode}`;
  return `${target}, ${mode}`;
};
const dksTargetText = (record: ReturnType<typeof decodeJ2w68KeyRecord>) => {
  const { dks } = record;
  return dks.type === 0 ? `pair row ${dks.keyRow} (one-based), column ${dks.keyCol}`
    : dks.type === 1 ? mouseText({ button: dks.msButton, x: dks.msX, y: dks.msY, wheel: dks.msWheel }) : `type ${dks.type}`;
};

function ProgrammingPanel({ busy, scene, onReadScene, onWrite, onWriteCounterStrafe, onRunPlan, progress }: LiveWritesProps) {
  // Source keys: the same stock-labelled positions the magnetic editor offers.
  const [position, setPosition] = useState(0);
  const { row, column: col } = su68Matrix[position];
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
  const [remapKind, setRemapKind] = useState<'key' | 'mouse'>('key');
  const [mouseAction, setMouseAction] = useState(0);
  const [rapidFire, setRapidFire] = useState(0);
  const [dksKind, setDksKind] = useState<'key' | 'mouse'>('key');
  const [dksButton, setDksButton] = useState<1 | 2 | 4>(1);
  const [dksToAll, setDksToAll] = useState(false);
  const dev = scene?.images.dev;
  const active = dev && dev[2] <= 2 ? dev[2] as 0 | 1 | 2 : null;
  const page = active === null ? undefined : scene?.images[programmingKeys[active]];
  const record = page ? decodeJ2w68KeyRecord(page, row, col) : null;
  const header = page ? decodeJ2w68ProgrammingPage(page) : null;
  const isDefault = page ? isJ2w68KeyRecordDefault(page, row, col) : false;
  const resettable = page ? isJ2w68KeyRecordResettable(page, row, col) && !isDefault : false;
  const holdsMacro = page ? isJ2w68KeyRecordMacro(page, row, col) && (record?.prog.step ?? 0) > 0 : false;
  const blocked = busy || !page || active === null;
  // A set replaces any other assignment, and a set over a macro ends the macro
  // (claude-x-keyover-20261123t144443z); only a record with an unmeasured field is refused.
  const leftovers = page ? hasJ2w68MacroLeftovers(page, row, col) : false;
  // key_t.locked (stock LOCK, "disable"): a locked record takes only the bare unlock frame.
  const locked = record ? record.locked !== 0 : false;
  const setBlocked = blocked || locked || leftovers || !(isDefault || resettable || holdsMacro);
  const lockBlocked = blocked || !record || record.locked > 1;
  const rapid = rapidFireOptions[rapidFire]?.[2];
  const media = mediaChoice < J2W68_MEDIA_COMMANDS.length ? J2W68_MEDIA_COMMANDS[mediaChoice] : { index: mediaIndex, data: mediaData };
  const stale = page ? staleWordRecords(page) : [];
  const keyStale = stale.some(entry => entry.row === row && entry.col === col);
  const shownClean = cleanPlan && cleanPlan.shown[active === null ? 'p1' : programmingKeys[active]] === page ? cleanPlan : null;
  const target = `${keyLabel(row, col)} (row ${row}, column ${col})`;
  const layerName = active === null ? '' : `layer ${active + 1}`;
  const key = active === null ? null : { layer: active, row, col };
  const desRows = range(1, J2W68_ROWS).map(r => [r, `row ${r} (one-based)`] as const);
  const desCols = (oneBased: number) => range(0, J2W68_COLUMNS - 1).map(c => [c, `column ${c} (${keyLabel(oneBased - 1, c)})`] as const);
  const layer3 = scene?.images.p3;
  const strafe = layer3 ? readJ2w68CounterStrafe(layer3) : null;
  const strafeBlocked = busy || !dev || !layer3 || strafe === null;
  return (
    <Section title="Programming (active layer)">
      <p className="muted">KEY writes act on the active Programming layer only, are built from its fresh complete 4,808-byte page and verified against the exact expected page. The source key is shown with its zero-based matrix row and column; destination and stored rows are one-based, destination columns zero-based. A set replaces any other assignment of the key: the firmware returns the previous assignment's fields to their defaults (measured for DKS, remap, FN and media), and a set over a macro ends the macro: its steps leave the layer total and its six RAM-address words become zero, but the record keeps the macro's step count and playback flags until a reset (claude-studio-clean-stale), so a set over those remains is refused until the key is reset. {ramOnlyNote} Use "Save Programming layer" above; the save requires that layer to be active.</p>
      <div className="button-row">
        <button className="quiet" type="button" disabled={busy} onClick={() => onReadScene(['dev', 'p1', 'p2', 'p3'])}>Read Programming layers</button>
        {[0, 1, 2].filter(layer => dev && layer !== active).map(layer => (
          <button key={layer} className="quiet" type="button" disabled={busy || !dev}
            onClick={() => onWrite({ kind: 'dev', field: 'keyLayer', value: layer }, `Select Programming layer ${layer + 1}`)}>
            Select Programming layer {layer + 1}</button>
        ))}
      </div>
      <p className="status" role="status">{!dev ? 'Read Programming layers to edit keys.'
        : active === null ? `DEV_INIT reports an unknown Programming layer (${dev[2]}).`
          : !header ? `Programming ${layerName} is active; read its page 0x${hex(programmingSelectors[active], 2)} to edit keys.`
            : `Programming ${layerName} is active (page 0x${hex(programmingSelectors[active], 2)}, token 0x${hex(header.tokenValue, 8)}, macro steps ${header.allStep}).`}</p>
      <SelectField label="Programming key" value={position}
        options={su68Matrix.map((entry, i) => [i, `${entry.label} (row ${entry.row}, column ${entry.column})`] as const)}
        onChange={setPosition} />
      {record && <p className="muted" role="status">
        {target} on {layerName}: {modeNames[record.mode] ?? `mode ${record.mode}`}{isDefault ? ' (default record)' : ''}.
        {' '}Remap target: {modTargetText(record)}.
        {' '}DKS: {dksTargetText(record)}, interval {record.dks.interval}.
        {' '}FN layer {record.layer.layerNum === 0xff ? 'none' : record.layer.layerNum}. Media index {record.media.index}, data {record.media.data}{j2w68MediaLabel(record.media.index, record.media.data) ? ` (${j2w68MediaLabel(record.media.index, record.media.data)})` : ''}.
        {' '}Macro steps {record.prog.step}. Locked (stock "disable" flag): {record.locked === 0 ? 'no' : record.locked === 1 ? 'yes' : `raw ${record.locked}`}.
      </p>}
      {record && !isDefault && <p className="status" role="status">{locked && !blocked
        ? 'This key is locked (the stock "disable" flag). Only "Unlock key" is offered: a set, reset or macro on a locked record was not measured.'
        : leftovers && !blocked
        ? `This key keeps the step count (${record.prog.step}) and flags of a macro that a set ended; a set over them was not measured, so reset the key first.`
        : setBlocked && !blocked
        ? 'This record holds a field no measured write sets; set writes are disabled.'
        : holdsMacro ? 'This key holds a macro: a set ends it (its steps leave the layer total; the record keeps the step count and flags until a reset).' : 'This key holds another assignment: a set replaces it.'}</p>}
      <div className="two-up">
        <SelectField label="Remap target" value={remapKind === 'key' ? 0 : 1} options={[[0, 'Keyboard key'], [1, 'Mouse']]} onChange={value => setRemapKind(value ? 'mouse' : 'key')} />
        {remapKind === 'key' ? <>
          <SelectField label="Remap destination row" value={desRow} options={desRows} onChange={setDesRow} />
          <SelectField label="Remap destination column" value={desCol} options={desCols(desRow)} onChange={setDesCol} />
        </> : <SelectField label="Mouse target" value={mouseAction} options={J2W68_MOUSE_ACTIONS.map(({ label }, i) => [i, label] as const)} onChange={setMouseAction} />}
        <SelectField label="Rapid fire" value={rapidFire} options={rapidFireOptions.map(([value, text]) => [value, text] as const)} onChange={setRapidFire} />
      </div>
      <div className="button-row">
        <button className="quiet" type="button" disabled={setBlocked}
          onClick={() => key && onWrite(remapKind === 'key'
            ? { kind: 'key-remap', ...key, desRow, desCol, ...(rapid === undefined ? {} : { rapidFire: rapid }) }
            : { kind: 'key-mouse', ...key, mouse: J2W68_MOUSE_ACTIONS[mouseAction].action, ...(rapid === undefined ? {} : { rapidFire: rapid }) },
          `Remap ${target} to ${remapKind === 'key' ? `row ${desRow}, column ${desCol}` : `mouse ${J2W68_MOUSE_ACTIONS[mouseAction].label.toLowerCase()}`}${rapid === undefined ? '' : ` with rapid fire (interval ${rapid})`}`)}>Write remap</button>
        <span className="muted">Mouse targets are the stock ones: left, right or middle button, wheel up or down, or a move of 8 in one direction (measured: left click, wheel up and move up, claude-x-key2). Rapid fire is remap mode 2 with the interval in the record (measured with the stock default 20); the clicks per second are the stock app's model (interval = 500 / clicks − 1), not a measured rate. The physical effect of mouse targets and rapid fire was not observed. A mouse target over a remap to another key, and a remap without rapid fire over a rapid-fire key, were not measured: reset the key first.</span>
      </div>
      <div className="two-up">
        <SelectField label="DKS target" value={dksKind === 'key' ? 0 : 1} options={[[0, 'Keyboard key (DKS pair)'], [1, 'Mouse button']]} onChange={value => setDksKind(value ? 'mouse' : 'key')} />
        {dksKind === 'key' ? <>
          <SelectField label="DKS paired row" value={dksRow} options={desRows} onChange={setDksRow} />
          <SelectField label="DKS paired column" value={dksCol} options={desCols(dksRow)} onChange={setDksCol} />
        </> : <SelectField label="DKS mouse button" value={dksButton} options={[[1, 'Left button'], [2, 'Right button'], [4, 'Middle button']]} onChange={value => setDksButton(value as 1 | 2 | 4)} />}
        <NumberField label="DKS interval (raw, 1–255)" value={dksInterval} min={1} max={255} onChange={setDksInterval} />
      </div>
      {dksKind === 'key' && <label className="muted"><input type="checkbox" checked={dksToAll} disabled={blocked}
        onChange={() => setDksToAll(value => !value)} />{' '}
        Apply this interval to all 75 keys of {layerName || 'the active layer'} (stock "apply to all", byte 19 = 1; measured natively: the key gets the DKS
        assignment and every record of the active layer gets this DKS interval, nothing else changes, claude-x-dksall; verified through Studio on the real keyboard, claude-studio-dksall)</label>}
      <div className="button-row">
        <button className="quiet" type="button" disabled={setBlocked || !valid(dksInterval, 1, 255)}
          onClick={() => key && onWrite(dksKind === 'key'
            ? { kind: 'key-dks', ...key, desRow: dksRow, desCol: dksCol, interval: dksInterval, ...(dksToAll ? { intervalToAll: true } : {}) }
            : { kind: 'key-dks-mouse', ...key, button: dksButton, interval: dksInterval },
          `DKS on ${target}${dksKind === 'key' && dksToAll ? `, interval ${dksInterval} to all 75 keys of ${layerName}` : ''}`)}>Write DKS</button>
        <span className="muted">The DKS pair is the key the DKS action emits (stored at record bytes 53–54); a mouse button is stored as DKS type 1 with the button (measured with the left button, claude-x-key2; physical effect not observed). Only interval 20 was measured; other intervals rely on readback. After "apply to all" the other keys hold a non-default DKS interval: a later set on them returns it to 20 with the rest of the record (predicted; readback decides).</span>
      </div>
      <div className="two-up">
        <SelectField label="FN layer number" value={fnLayer} options={[[0, 'layer_num 0'], [1, 'layer 1'], [2, 'layer 2'], [3, 'layer 3']]} onChange={value => setFnLayer(value as 0 | 1 | 2 | 3)} />
        <div className="button-row">
          <button className="quiet" type="button" disabled={setBlocked}
            onClick={() => key && onWrite({ kind: 'key-fn', ...key, layerNum: fnLayer }, `FN on ${target}`)}>Write FN</button>
        </div>
        <SelectField label="Media command" value={mediaChoice} onChange={setMediaChoice}
          options={[...J2W68_MEDIA_COMMANDS.map(({ index, data, label }, i) => [i, `${label} (index ${index === 0xff ? 'ff' : index}, data ${data})`] as const),
            [J2W68_MEDIA_COMMANDS.length, 'Raw index and data'] as const]} />
        {mediaChoice >= J2W68_MEDIA_COMMANDS.length && <>
          <NumberField label="Media index (raw)" value={mediaIndex} min={0} max={255} onChange={setMediaIndex} />
          <NumberField label="Media data (raw)" value={mediaData} min={0} max={255} onChange={setMediaData} />
        </>}
      </div>
      <div className="button-row">
        <button className="quiet" type="button" disabled={setBlocked || !valid(media.index, 0, 255) || !valid(media.data, 0, 255)}
          onClick={() => key && onWrite({ kind: 'key-media', ...key, index: media.index, data: media.data }, `Media on ${target}`)}>Write media</button>
        <button className="quiet" type="button" disabled={blocked || locked || !resettable}
          onClick={() => key && onWrite({ kind: 'key-reset', ...key }, `Reset ${target}`)}>Reset key to default</button>
        <span className="muted">The named media commands are the stock codes: index 1 and 2 are bit-coded consumer keys, index ff numbers the editing commands (copy 1 … redo 6; index ff data 1 measured, claude-x-key2). The firmware stores index and data as sent; the key's physical output was not observed for every command.</span>
      </div>
      <div className="button-row">
        <button className="quiet" type="button" disabled={lockBlocked || locked}
          onClick={() => key && onWrite({ kind: 'key-lock', ...key, locked: 1 }, `Lock ${target}`)}>Lock key (stock "disable" flag)</button>
        <button className="quiet" type="button" disabled={lockBlocked || !locked}
          onClick={() => key && onWrite({ kind: 'key-lock', ...key, locked: 0 }, `Unlock ${target}`)}>Unlock key</button>
        <span className="muted">One bare frame (byte 8 = 0x10 to lock, 0x00 to unlock, nothing else): a lock bit that differs from the record changes only key_t.locked and keeps the assignment, a macro and the layer total (measured both ways, claude-x-key2). The stock app labels this flag "disable" (禁用); its physical effect was not observed. A locked key takes no set, reset or macro until it is unlocked.</span>
      </div>
      <p className="muted">Reset restores the default record of this key (target, DKS pair, FN and media fields, macro counts); it does not restore a previous assignment. The six macro words are firmware addresses and are kept. FN layer_num 0–3 are stored as sent; their effect on the keyboard was not observed.</p>
      <p className="muted" role="status">{!page ? '' : stale.length === 0 ? `No record on ${layerName} holds stale macro RAM-address words.`
        : `${stale.length} record(s) on ${layerName} hold stale macro RAM-address words (left by an earlier macro; inert): ${stale.map(entry => keyLabel(entry.row, entry.col)).join(', ')}.`}</p>
      <div className="button-row">
        <button className="quiet" type="button" disabled={blocked || !keyStale}
          onClick={() => page && scene && setCleanPlan(planStaleWordClean(scene.images, [{ row, col }]))}>Plan: clean stale macro words on this key</button>
        <button className="quiet" type="button" disabled={blocked || stale.length === 0}
          onClick={() => page && scene && setCleanPlan(planStaleWordClean(scene.images))}>Plan: clean stale macro words on {layerName || 'the layer'} ({stale.length})</button>
        <span className="muted">Per record three verified writes (claude-x-wipe2): a 2-step macro, a remap over it (which zeroes the six words) and a reset; a record that held a remap, DKS, FN or media assignment gets it again. The record then equals its former bytes with zero words. RAM only until "Save Programming layer".</span>
      </div>
      {shownClean && <>
        <PlanView plan={shownClean} title={cleanLabel} />
        <div className="button-row">
          <button className="primary" type="button" disabled={busy || !!shownClean.refused || shownClean.steps.length === 0}
            onClick={() => { onRunPlan(shownClean, cleanLabel); setCleanPlan(null); }}>Clean stale macro words ({shownClean.steps.length} transactions)</button>
          <button className="quiet" type="button" onClick={() => setCleanPlan(null)}>Cancel</button>
        </div>
      </>}
      <ProgressLine progress={progress?.label === cleanLabel ? progress : null} />
      <p className="muted" role="status">{!layer3 || !dev ? 'Counter-strafe: read Programming layers first (DEV_INIT and page 0x13).'
        : strafe === null ? 'Counter-strafe markers on page 0x13 are not in a measured state; no counter-strafe write is offered.'
          : `Counter-strafe on page 0x13: ${{ off: 'off', wasdDks: 'WASD DKS', snap: 'A/D SNAP', mixed: 'WASD DKS with A/D SNAP' }[strafe]}.`}</p>
      <div className="button-row">
        <span>Counter-strafe</span>
        <button className="quiet" type="button" disabled={strafeBlocked} onClick={() => onWriteCounterStrafe('off')}>Off</button>
        <button className="quiet" type="button" disabled={strafeBlocked} onClick={() => onWriteCounterStrafe('wasdDks')}>WASD DKS</button>
        <button className="quiet" type="button" disabled={strafeBlocked} onClick={() => onWriteCounterStrafe('snap')}>SNAP</button>
        <span className="muted">(selects Programming layer 3 with a verified DEV write when another layer is active, then sends one mode frame verified against the exact expected page 0x13; saved with Programming layer 3)</span>
      </div>
      <p className="muted">SNAP is what stock MMPanel calls "SOCD": last-input priority on A and D only, physically measured on the real keyboard (with A held, pressing D releases A; releasing D presses A again; the same in the other order). W/S and other keys are unaffected, and the pair is fixed: no configurable SOCD pair, neutral/cancel mode, Tap Hold or OKS has been found in the SU68 firmware.</p>
    </Section>
  );
}

// ---------------------------------------------------------------------------
// Macros (active Programming layer)

// Keys a macro may sit on or press: stock-labelled keys other than Fn.
const macroKeys = su68Matrix.filter(entry => isJ2w68MacroOrComboKey(entry.row, entry.column));
const macroKeyOptions = macroKeys.map((entry, i) => [i, `${entry.label} (row ${entry.row}, column ${entry.column})`] as const);
// Mouse-button steps (type 1, claude-x-mstep) use negative step keys.
const mouseStepButtons: Readonly<Record<number, 1 | 2 | 4>> = { [-1]: 1, [-2]: 2, [-3]: 4 };
const mouseStepNames: Readonly<Record<number, string>> = { 1: 'Mouse left button', 2: 'Mouse right button', 4: 'Mouse middle button' };
const stepKeyOptions = [...macroKeyOptions, ...[-1, -2, -3].map(key => [key, `${mouseStepNames[mouseStepButtons[key]]} (mouse step)`] as const)];
// The step rows share one set of option elements: with 300 rows the editor
// holds about 21,000 options, which must not be rebuilt on every render.
const stepKeyOptionElements = stepKeyOptions.map(([option, text]) => <option key={option} value={option}>{text}</option>);
const stepActionOptionElements = [<option key={1} value={1}>Press</option>, <option key={0} value={0}>Release</option>];
const keyIndexOf = (row: number, col: number) => macroKeys.findIndex(entry => entry.row === row && entry.column === col);
const indexA = Math.max(0, keyIndexOf(2, 1));
const indexT = Math.max(0, keyIndexOf(1, 5));
type StepDraft = { key: number; down: boolean; interval: number };
type Playback = 'once' | 'repeat' | 'hold' | 'both';
const playbackFlags: Record<Playback, { isRoll: 0 | 1; isCombo: 0 | 1 }> = {
  once: { isRoll: 0, isCombo: 0 }, repeat: { isRoll: 1, isCombo: 0 }, hold: { isRoll: 0, isCombo: 1 }, both: { isRoll: 1, isCombo: 1 },
};
const playbackOptions = [
  [0, 'Play once per press (is_roll 0, is_combo 0)'], [1, 'Repeat while held (is_roll 1)'], [2, 'Press-and-hold chord (is_combo 1)'],
  [3, 'Repeat while held and press-and-hold (is_roll 1, is_combo 1; stored as sent, physical behaviour not observed)'],
] as const;
const playbackOrder: readonly Playback[] = ['once', 'repeat', 'hold', 'both'];
const toStep = ({ key, down, interval }: StepDraft): J2w68MacroStep => key < 0
  ? { row: 0, col: 0, button: mouseStepButtons[key], down, interval }
  : { row: macroKeys[key].row + 1, col: macroKeys[key].column, down, interval };
const fromStep = ({ row, col, down, interval, button }: J2w68MacroStep): StepDraft => button
  ? { key: Number(Object.entries(mouseStepButtons).find(([, value]) => value === button)?.[0] ?? -1), down, interval }
  : { key: Math.max(0, keyIndexOf(row - 1, col)), down, interval };
const describeSteps = (steps: readonly J2w68MacroStep[]) => steps.map(step =>
  `${step.interval} ms → ${step.button ? mouseStepNames[step.button] : keyLabel(step.row - 1, step.col)} ${step.down ? 'press' : 'release'}`).join(', ');

function MacroPanel({ busy, scene, macroSteps, onReadScene, onWrite }: LiveWritesProps) {
  // The macro key is T and the default steps tap A, so the default macro does not press its own key.
  const [position, setPosition] = useState(indexT);
  const [steps, setSteps] = useState<StepDraft[]>([{ key: indexA, down: true, interval: 0 }, { key: indexA, down: false, interval: 20 }]);
  const [playback, setPlayback] = useState<Playback>('once');
  const [rollDelay, setRollDelay] = useState(30);
  const { row, column: col, label } = macroKeys[position];
  const dev = scene?.images.dev;
  const active = dev && dev[2] <= 2 ? dev[2] as 0 | 1 | 2 : null;
  const page = active === null ? undefined : scene?.images[programmingKeys[active]];
  const record = page ? decodeJ2w68KeyRecord(page, row, col) : null;
  const isDefault = page ? isJ2w68KeyRecordDefault(page, row, col) : false;
  const isMacro = page ? isJ2w68KeyRecordMacro(page, row, col) : false;
  const entry = active === null ? undefined : macroSteps[`${active}:${row * 15 + col}`];
  const known = entry === 'unconfirmed' ? undefined : entry;
  const frameSteps = useMemo(() => steps.map(toStep), [steps]);
  const request = active === null ? null : {
    kind: 'key-macro' as const, layer: active, row, col, ...playbackFlags[playback], rollDelay, steps: frameSteps,
  };
  const stepsError = useMemo(() => {
    try { validateJ2w68MacroSteps(frameSteps); return ''; } catch (failure) { return failure instanceof Error ? failure.message : String(failure); }
  }, [frameSteps]);
  const delayValid = valid(rollDelay, 1, J2W68_MACRO_INTERVAL_MAX);
  const target = `${label} (row ${row}, column ${col})`;
  // Stable, so the memoized step rows re-render only when their own step changes.
  const update = useCallback((i: number, change: Partial<StepDraft>) =>
    setSteps(list => list.map((step, j) => j === i ? { ...step, ...change } : step)), []);
  const addStep = () => setSteps(list => {
    const last = list[list.length - 1];
    return [...list, last ? { key: last.key, down: !last.down, interval: 20 } : { key: indexA, down: true, interval: 0 }];
  });
  return (
    <Section title="Macro (active layer)">
      <p className="muted">A keyboard macro on a stock-labelled key (not Fn) of the active Programming layer: one header frame and one step frame per step, planned from the fresh complete page and sent once in order. Only the last step frame is answered. The page readback must equal the prediction exactly (macro mode, step count, playback flags, repeat gap, layer step total) except the six firmware RAM-address words of this key, which must be six 0x2000xxxx words. {macroStepsNote} Set is offered on a default record (stale words are fine), over an existing macro (edit), or over another assignment, whose fields return to their defaults first (a macro over a remap was measured). {ramOnlyNote}</p>
      <p className="muted">Playback (measured on hardware): play once per press plays the steps once on each press; repeat while held repeats the whole sequence while the key is held, with the repeat gap between runs, and finishes the run in progress after release; press-and-hold chord presses all press steps together on the key press (their delays are ignored), holds them while the key is held and plays the release steps with their delays when it is released. Each step delay is the delay before that step (0–6000 ms). Steps send each key's default code: a remap or macro on a step key is ignored, and a step on the macro's own key types it once (measured, claude-phys3). A step can also press or release a mouse button (stored as step type 1 with the button in the sequence page's mouse array, claude-x-mstep; its physical playback was not observed). Fn is never a step: it has no HID code, and its release makes the keyboard save device settings and lighting. Both playback flags together are stored as sent (claude-x-big; the stock app makes them exclusive in its UI only); their playback was not observed. At most 300 steps per macro, 300 per layer and 300 across the three layers: a 300-step macro was measured (claude-x-big), and nothing larger; the stock app allows {J2W68_MACRO_STOCK_MAX_STEPS} per macro and per layer. Large macros take a while: the frames go out one per step 60 ms apart, plus the page reads before and after, so a 300-step Set takes about 20–25 s (about 22 s on the real keyboard, claude-studio-macro300c). Keep the page open until the result appears.</p>
      <div className="button-row">
        <button className="quiet" type="button" disabled={busy} onClick={() => onReadScene(['dev', 'p1', 'p2', 'p3'])}>Read Programming layers</button>
      </div>
      <SelectField label="Macro key" value={position} options={macroKeyOptions} onChange={setPosition} />
      <p className="muted" role="status">{active === null || !page ? 'Read Programming layers to set a macro.'
        : `${target} on layer ${active + 1}: ${isMacro ? `macro with ${record!.prog.step} step(s), is_roll ${record!.prog.isRoll}, is_combo ${record!.prog.isCombo}, repeat gap ${record!.prog.rollDelay}`
          : isDefault ? 'default record' : `${modeNames[record!.mode] ?? `mode ${record!.mode}`} assignment (a macro replaces it)`}.${
          isMacro ? known ? ` Steps written in this page session: ${describeSteps(known)}.` : entry === 'unconfirmed'
            ? ' A macro write or clear on this key was not confirmed in this page session; its steps are unknown.' : ' Its steps are not known to this page session.' : ''}`}</p>
      <StepList steps={steps} onChange={update} />
      <div className="button-row">
        <button className="quiet" type="button" disabled={steps.length >= J2W68_MACRO_MAX_STEPS} onClick={addStep}>Add step</button>
        <button className="quiet" type="button" disabled={steps.length <= 1} onClick={() => setSteps(list => list.slice(0, -1))}>Remove last step</button>
        {known && <button className="quiet" type="button" onClick={() => setSteps(known.map(fromStep))}>Load the steps written in this session</button>}
        <span className="muted">{steps.length} of {J2W68_MACRO_MAX_STEPS} steps. Every pressed key or mouse button must be released by a later step.</span>
      </div>
      {stepsError && <p className="status" role="status">Steps not valid: {stepsError}.</p>}
      <div className="two-up">
        <SelectField label="Playback" value={playbackOrder.indexOf(playback)} options={playbackOptions} onChange={value => setPlayback(playbackOrder[value])} />
        <NumberField label="Repeat gap (roll_delay, ms, 1–6000)" value={rollDelay} min={1} max={J2W68_MACRO_INTERVAL_MAX} onChange={setRollDelay} />
      </div>
      <div className="button-row">
        <button className="primary" type="button" disabled={busy || !page || !request || record?.locked !== 0 || !(isDefault || isMacro || (page && isJ2w68KeyRecordResettable(page, row, col))) || stepsError !== '' || !delayValid}
          onClick={() => request && onWrite(request, `Macro on ${target}`)}>Set macro</button>
        <button className="quiet" type="button" disabled={busy || !page || active === null || !isMacro}
          onClick={() => active !== null && onWrite({ kind: 'key-reset', layer: active, row, col }, `Clear macro on ${target}`)}>Clear macro</button>
        <span className="muted">Clear is the single reset: mode and counts return to the default record and the layer step total drops by this macro's steps. Clear leaves six stale firmware RAM-address words in the record, so it is not a rollback.</span>
      </div>
    </Section>
  );
}

type StepChange = (index: number, change: Partial<StepDraft>) => void;

// Memoized: the panel re-renders on every status change of a device task, and
// the list re-renders only when the steps change.
const StepList = memo(function StepList({ steps, onChange }: { steps: readonly StepDraft[]; onChange: StepChange }) {
  return (
    <div className="step-grid" role="group" aria-label="Macro steps">
      {steps.map((step, i) => <StepRow key={i} index={i} step={step} onChange={onChange} />)}
    </div>
  );
});

// Each row re-renders only when its own step object changes.
const StepRow = memo(function StepRow({ index, step, onChange }: { index: number; step: StepDraft; onChange: StepChange }) {
  const n = index + 1;
  return <>
    <span className="step-index">{n}</span>
    <label className="field"><span>Step {n} key</span>
      <select value={step.key} onChange={event => onChange(index, { key: Number(event.currentTarget.value) })}>{stepKeyOptionElements}</select>
    </label>
    <label className="field"><span>Step {n} action</span>
      <select value={step.down ? 1 : 0} onChange={event => onChange(index, { down: event.currentTarget.value === '1' })}>{stepActionOptionElements}</select>
    </label>
    <NumberField label={`Step ${n} delay before (ms)`} value={step.interval} min={0} max={J2W68_MACRO_INTERVAL_MAX} onChange={interval => onChange(index, { interval })} />
  </>;
});

// ---------------------------------------------------------------------------
// Combo slots (self-saving)

const noKey = -1;
const comboKeyOptions = [[noKey, 'none'] as const, ...macroKeyOptions];
const comboPairs = (keys: readonly number[]) => keys.filter(key => key !== noKey).map(key => ({ row: macroKeys[key].row + 1, col: macroKeys[key].column }));

function ComboPanel({ busy, scene, onReadScene, onWrite }: LiveWritesProps) {
  const [slot, setSlot] = useState(0);
  const [triggers, setTriggers] = useState<number[]>(() => [keyIndexOf(3, 1), keyIndexOf(3, 2), noKey, noKey, noKey]);
  const [commands, setCommands] = useState<number[]>(() => [keyIndexOf(2, 5), noKey, noKey, noKey, noKey]);
  const page = scene?.images.combo;
  const stored = page ? decodeJ2w68ComboPage(page)[slot] : null;
  const triggerKeys = comboPairs(triggers);
  const commandKeys = comboPairs(commands);
  const repeats = (keys: { row: number; col: number }[]) => new Set(keys.map(({ row, col }) => `${row},${col}`)).size !== keys.length;
  const triggerValid = triggerKeys.length >= 2 && !repeats(triggerKeys);
  const hasTriggers = stored?.triggers.some(({ row, col }) => !(row === 0xff && col === 0xff)) ?? false;
  const commandValid = commandKeys.length >= 1 && !repeats(commandKeys);
  const slotName = `Combo slot ${slot + 1}`;
  const unused = ({ row, col }: { row: number; col: number }) => row === 0xff && col === 0xff;
  const enabled = stored?.isActived === 1;
  const disabledSlot = stored?.isActived === 0;
  const hasCommands = stored ? !stored.commands.every(unused) : false;
  const allEnabled = page ? decodeJ2w68ComboPage(page).every(entry => entry.isActived === 1) : false;
  return (
    <Section title="Combo slots (self-saving)">
      <p className="status" role="note">{comboSavedNote} Each Combo write is sent once, answered by SAVE_END and verified against the complete page 0x0d.</p>
      <p className="muted">Playback (measured on hardware with Z+X → G): the trigger keys are not withheld (they type first), the command keys are held while the whole trigger chord is held, and when the chord breaks the trigger key still held is typed again as a tap. Triggers are 2–5 keys, commands 1–5 keys, stock-labelled keys other than Fn, no key twice and no key in both lists. Set the trigger keys first: a slot with command keys only was not measured. Setting fewer keys than the slot already holds needs Reset first. The Combo flag (cbk_actived) is under Device settings.</p>
      <p className="muted">Enable and disable change only the slot's is_actived byte (page 0x0d byte 0 of the slot): disable re-sends the slot's own trigger keys with is_actived 0, enable re-sends its own command keys with is_actived 1 (both measured, claude-x-key2; no stock frame carries 0). A trigger write keeps the slot's state; a command write carries is_actived 1, so it also enables a disabled slot. Reset was measured on an enabled slot only, so a disabled slot is enabled first. "Clear all Combo slots" (08 0d 08, the stock clear) empties every slot's keys and keeps each slot's is_actived (measured with every slot enabled, so it is offered only then). What a disabled slot does on the keyboard was not observed.</p>
      <div className="button-row">
        <button className="quiet" type="button" disabled={busy} onClick={() => onReadScene(['combo', 'dev'])}>Read Combo slots</button>
      </div>
      <ComboSlots scene={scene} />
      <SelectField label="Combo slot" value={slot} options={Array.from({ length: J2W68_COMBO_SLOTS }, (_, i) => [i, `slot ${i + 1}`] as const)} onChange={setSlot} />
      {stored && <p className="muted" role="status">{slotName} holds trigger {pairsText(stored.triggers)} and command {pairsText(stored.commands)}; {enabled ? 'enabled' : disabledSlot ? 'disabled' : `is_actived ${stored.isActived}`}.</p>}
      <div className="two-up">
        {triggers.map((key, i) => <SelectField key={`t${i}`} label={`Trigger key ${i + 1}`} value={key} options={comboKeyOptions}
          onChange={value => setTriggers(list => list.map((old, j) => j === i ? value : old))} />)}
      </div>
      <div className="two-up">
        {commands.map((key, i) => <SelectField key={`c${i}`} label={`Command key ${i + 1}`} value={key} options={comboKeyOptions}
          onChange={value => setCommands(list => list.map((old, j) => j === i ? value : old))} />)}
      </div>
      <div className="button-row">
        <button className="primary" type="button" disabled={busy || !page || !triggerValid}
          onClick={() => onWrite({ kind: 'combo-trigger', slot, keys: triggerKeys }, `${slotName} trigger keys`)}>Set trigger keys</button>
        <button className="primary" type="button" disabled={busy || !page || !commandValid || !hasTriggers}
          onClick={() => onWrite({ kind: 'combo-command', slot, keys: commandKeys }, `${slotName} command keys`)}>Set command keys</button>
        <button className="quiet" type="button" disabled={busy || !page || !enabled}
          onClick={() => onWrite({ kind: 'combo-reset', slot }, `Reset ${slotName}`)}>Reset combo slot</button>
        <span className="muted">Up to {J2W68_COMBO_PAIRS} keys each. Each button sends one frame that the keyboard saves at once.</span>
      </div>
      <div className="button-row">
        <button className="quiet" type="button" disabled={busy || !page || !enabled || !hasTriggers}
          onClick={() => onWrite({ kind: 'combo-active', slot, actived: 0 }, `Disable ${slotName}`)}>Disable combo slot</button>
        <button className="quiet" type="button" disabled={busy || !page || !disabledSlot || !hasCommands}
          onClick={() => onWrite({ kind: 'combo-active', slot, actived: 1 }, `Enable ${slotName}`)}>Enable combo slot</button>
        <button className="quiet" type="button" disabled={busy || !page || !allEnabled}
          onClick={() => onWrite({ kind: 'combo-clear' }, 'Clear all Combo slots')}>Clear all Combo slots</button>
        <span className="muted">{disabledSlot && !hasCommands ? 'This disabled slot has no command keys: set its command keys to enable it.' : 'Disable needs trigger keys, enable needs command keys (the frame re-sends them unchanged).'}</span>
      </div>
    </Section>
  );
}

const pairsText = (list: { row: number; col: number }[]) => list.filter(({ row, col }) => !(row === 0xff && col === 0xff))
  .map(({ row, col }) => `row ${row} (one-based), column ${col} (${keyLabel(row - 1, col)})`).join(' + ') || '—';

// ---------------------------------------------------------------------------
// Read-only: macro descriptors and Combo slots

function MacroDescriptors({ scene }: { scene: LiveScene | null }) {
  const rows = programmingKeys.flatMap((key, layer) => {
    const page = scene?.images[key];
    if (!page) return [];
    return decodeJ2w68ProgrammingPage(page).keys
      .filter(record => record.mode === J2W68_KEY_MODE.PROG || record.prog.step > 0)
      .map(record => ({ layer, record }));
  });
  const read = programmingKeys.filter(key => scene?.images[key]).length;
  return <>
    <p className="muted" role="status">{read === 0 ? 'Read Programming layers to list macro descriptors.'
      : `${rows.length} macro record(s) on ${read} read layer(s).`}</p>
    {rows.length > 0 && <div className="key-scroll"><table>
      <caption>Macro descriptors (read-only)</caption>
      <thead><tr><th scope="col">Layer</th><th scope="col">Key</th><th scope="col">Steps</th><th scope="col">is_roll</th><th scope="col">is_combo</th><th scope="col">roll_delay</th></tr></thead>
      <tbody>{rows.map(({ layer, record }) => <tr key={`${layer}:${record.row}:${record.col}`}>
        <td>{layer + 1}</td><td>{keyLabel(record.row, record.col)} ({record.row}, {record.col})</td>
        <td>{record.prog.step}</td><td>{record.prog.isRoll}</td><td>{record.prog.isCombo}</td><td>{record.prog.rollDelay}</td>
      </tr>)}</tbody>
    </table></div>}
    <p className="muted">The six 32-bit words of each record are firmware RAM addresses of the step arrays, not macro content; they change after a save and restart. Step content is not shown here; use the Macro section to set, edit or clear a macro.</p>
  </>;
}

function ComboSlots({ scene }: { scene: LiveScene | null }) {
  const page = scene?.images.combo;
  return <>
    {!page ? <p className="muted" role="status">Read Combo slots to decode page 0x0d.</p> : <div className="key-scroll"><table>
      <caption>Combo slots 1–10 (one-based rows)</caption>
      <thead><tr><th scope="col">Slot</th><th scope="col">Active</th><th scope="col">Trigger</th><th scope="col">Command</th></tr></thead>
      <tbody>{decodeJ2w68ComboPage(page).map(slot => <tr key={slot.slot}>
        <td>{slot.slot + 1}</td><td>{slot.isActived === 1 ? 'enabled (1)' : slot.isActived === 0 ? 'disabled (0)' : slot.isActived}</td><td>{pairsText(slot.triggers)}</td><td>{pairsText(slot.commands)}</td>
      </tr>)}</tbody>
    </table></div>}
  </>;
}

// ---------------------------------------------------------------------------
// Lighting

const lightLabels: Record<J2w68LightCfgField, string> = {
  baoheR: 'Saturation red (baohe_r)', baoheG: 'Saturation green (baohe_g)', baoheB: 'Saturation blue (baohe_b)',
  swBright: 'Back Light brightness (sw_bright)', highlight: 'Highlight (dyn_bright)',
  buttomActived: 'Back Light switch (buttom_actived)', topActived: 'Single Light switch (top_actived)',
  enterActived: 'Enter Light switch (enter_actived)', enterUnify: 'Enter unify (enter_unify: one header effect for all keys; physical effect not observed)',
  circleActived: 'Under Light switch (circle_actived)', circleBright: 'Circle brightness (circle_bright)',
  circleSync: 'Circle sync (circle_sync)', plateSyncActived: 'Plate sync (plate_sync_actived)',
  monitorActived: 'Monitor (monitor_actived)', mtBreathSpeed: 'MixTop breath speed', mtGradientSpeed: 'MixTop gradient speed',
  meArgbSpeed: 'MixEnter ARGB speed', meSpreadSpeed: 'MixEnter spread speed',
};
const zoneFields = [['buttomActived', 'Back Light'], ['circleActived', 'Under Light'], ['enterActived', 'Enter Light'], ['topActived', 'Single Light']] as const;
// NONE, Associate and DARK have no stock effect name in lightEffects and no record.
const modeOnlyPresetLabels: Record<number, string> = {
  [J2W68_MB_MODE.NONE]: 'NONE', [J2W68_MB_MODE.ASSOCIATE]: 'Associate', [J2W68_MB_MODE.DARK]: 'DARK',
};
const presetLabel = (mode: number) => lightEffects.find(effect => effect.index === mode)?.label ?? modeOnlyPresetLabels[mode] ?? `preset ${mode}`;
const modeOnlyPresetNote = 'mode byte only: no record fields are stored; effect not observed';
const presetOption = (mode: number) => backlightModeOnlyPresets.includes(mode)
  ? `${presetLabel(mode)} (${mode}; ${modeOnlyPresetNote})` : `${presetLabel(mode)} (${mode})`;
const mcLabels: Record<string, string> = {
  breath: 'Breath', gradient: 'Gradient', stream: 'Stream', star: 'Star', apmGradient: 'APM gradient', apmStream: 'APM stream',
  normally: 'Normally on', blink: 'Blink', apmReptile: 'APM reptile', timer: 'Timer', bump: 'Bump', lazer: 'Lazer', horse: 'Horse',
};
const modeOnlyMixCircleNote = 'no stored fields; effect not observed';
// Every MixCircle mode was mapped natively (claude-x-gaps2) and written through Studio
// on the real keyboard (claude-studio-controls, -last, -light-cov).
const mixCircleOption = (mode: number) => {
  if (mixCircleModeOnlyModes.includes(mode)) return `Mode ${mode} (${modeOnlyMixCircleNote})`;
  const name = J2W68_MC_LIGHTS.find(entry => entry.mode === mode)?.name ?? '';
  return `${mcLabels[name] ?? name} (${mode})`;
};

function LightingPanel({ busy, scene, onReadScene, onWrite }: LiveWritesProps) {
  const light = scene?.images.light;
  const mb = scene?.images.mb;
  const mc = scene?.images.mc;
  const [field, setField] = useState<J2w68LightCfgField>('swBright');
  // Selects and raw fields show the device's value; a choice holds only on the image it was made on.
  const [fieldPick, setFieldPick] = useState<DevicePick>(null);
  const [presetPick, setPresetPick] = useState<DevicePick>(null);
  const preset = shownBacklightPreset(presetPick, mb);
  const [presetDraft, setPresetDraft] = useState<{ preset: number; page?: Uint8Array; values: Record<string, number> }>({ preset: NaN, values: {} });
  const [eq, setEq] = useState({ mode: NaN, backMode: NaN, backSpeed: NaN, specStyle: NaN, mainGain: 70, gains: [0, 0, 0, 0, 0, 0] });
  const [mcPick, setMcPick] = useState<DevicePick>(null);
  const mcMode = shownMixCircleMode(mcPick, mc);
  const [mcDraft, setMcDraft] = useState<{ mode: number; page?: Uint8Array; values: Record<string, number> }>({ mode: NaN, values: {} });
  // A switch field takes 0/1 normally; "raw value" allows 0–255 (2 was stored as sent, claude-x-gaps).
  const [rawSwitch, setRawSwitch] = useState(false);
  const fieldIndex = J2W68_LIGHT_CFG_FIELDS.indexOf(field);
  const isSwitch = (J2W68_LIGHT_SWITCH_FIELDS as readonly string[]).includes(field);
  const fieldMax = isSwitch && !rawSwitch ? 1 : 255;
  const currentFieldValue = light ? light[fieldIndex] : NaN;
  const shownFieldValue = pickedOrDevice(fieldPick, light, currentFieldValue);

  const mbDecoded = mb ? decodeJ2w68MixButtom(mb) : null;
  const lightRecord = mbDecoded?.lights.find(entry => entry.mode === preset);
  const stored = lightRecord ? J2W68_MB_STORED_FIELDS[lightRecord.name] : [];
  if (presetDraft.preset !== preset || presetDraft.page !== mb) setPresetDraft({ preset, page: mb, values: {} });
  const presetValue = (name: string) => presetDraft.values[name] ?? (lightRecord ? (lightRecord as unknown as Record<string, number>)[name] : NaN);
  const presetInputs = [
    ...(stored.includes('dir') ? [['dir', 'Preset direction', 255]] as const : []),
    ...(stored.includes('isCustomRgb') ? [['isCustomRgb', 'Preset custom RGB (0/1)', 1]] as const : []),
    ...(stored.includes('rgb') ? [['r', 'Preset red', 255], ['g', 'Preset green', 255], ['b', 'Preset blue', 255]] as const : []),
    ...(stored.includes('speed1') ? [['speed1', 'Preset speed1 (raw)', 65535]] as const : []),
  ];
  const presetValid = presetInputs.every(([name, , max]) => valid(presetValue(name), 0, max));
  const isEq = preset === J2W68_MB_MODE.EQ;
  const eqValue = (name: 'mode' | 'backMode' | 'backSpeed' | 'specStyle') => !Number.isNaN(eq[name]) ? eq[name]
    : mbDecoded ? { mode: mbDecoded.eq.mode, backMode: mbDecoded.eq.backMode, backSpeed: mbDecoded.eq.backSpeed, specStyle: mbDecoded.eq.specStyle }[name] : NaN;
  const eqValid = valid(eqValue('mode'), 0, 255) && valid(eqValue('backMode'), 0, 255) && valid(eqValue('backSpeed'), 0, 65535) &&
    valid(eqValue('specStyle'), 0, 65535) && valid(eq.mainGain, 0, 255) && eq.gains.every(gain => valid(gain, 0, 255));

  const mcDecoded = mc ? decodeJ2w68MixCircle(mc) : null;
  const mcRecord = mcDecoded?.lights.find(entry => entry.mode === mcMode);
  const mcStored = mcRecord ? J2W68_MC_STORED_FIELDS[mcRecord.name] ?? [] : [];
  if (mcDraft.mode !== mcMode || mcDraft.page !== mc) setMcDraft({ mode: mcMode, page: mc, values: {} });
  const mcValue = (name: string) => mcDraft.values[name] ?? (mcRecord ? (mcRecord as unknown as Record<string, number>)[name] : NaN);
  const mcInputs = [
    ...(mcStored.includes('isCustomRgb') ? [['isCustomRgb', 'MixCircle custom RGB (0/1)', 1]] as const : []),
    ...(mcStored.includes('rgb') ? [['r', 'MixCircle red', 255], ['g', 'MixCircle green', 255], ['b', 'MixCircle blue', 255]] as const : []),
    ...(mcStored.includes('speed1') ? [['speed1', 'MixCircle speed1 (raw)', 65535]] as const : []),
  ];
  const mcValid = mcInputs.every(([name, , max]) => valid(mcValue(name), 0, max));
  const mcModeOnly = mixCircleModeOnlyModes.includes(mcMode);
  const presetModeOnly = backlightModeOnlyPresets.includes(preset);

  return (
    <Section title="Lighting">
      <p className="muted">Each lighting write is built from the fresh complete page, sends one frame and is verified by complete readback of pages 0x11 and 0x06 (and 0x09 for MixCircle). {driverRamOnlyNote} Use "Save device settings and lighting" above.</p>
      <div className="button-row">
        <button className="quiet" type="button" disabled={busy} onClick={() => onReadScene(['light', 'mb', 'mc'])}>Read lighting pages</button>
      </div>
      {light && <p className="muted">Current LIGHT_CFG (raw): <code className="count">{J2W68_LIGHT_CFG_FIELDS.map((name, i) => `${name} ${light[i]}`).join(' · ')}</code></p>}
      <div className="two-up">
        <SelectField label="Lighting field" value={fieldIndex} disabled={!light}
          options={J2W68_LIGHT_CFG_FIELDS.map((name, i) => [i, lightLabels[name]] as const)}
          onChange={index => { setField(J2W68_LIGHT_CFG_FIELDS[index]); setFieldPick(null); }} />
        <NumberField label={fieldMax === 1 ? 'Lighting field value (switch, 0 or 1)' : isSwitch ? 'Lighting field value (raw switch value, 0–255)' : 'Lighting field value (raw, 0–255)'}
          value={shownFieldValue} min={0} max={fieldMax} disabled={!light} onChange={value => setFieldPick({ page: light, value })} />
      </div>
      {isSwitch && <label className="muted"><input type="checkbox" checked={rawSwitch} disabled={busy}
        onChange={() => { setRawSwitch(value => !value); setFieldPick(null); }} />{' '}
        Raw value: allow a switch value other than 0/1 (0–255; stored as sent, 2 measured on enter_unify and top_actived; its effect was not observed)</label>}
      <div className="button-row">
        <button className="quiet" type="button" disabled={busy || !light || !valid(shownFieldValue, 0, fieldMax) || shownFieldValue === currentFieldValue}
          onClick={() => { onWrite({ kind: 'light', field, value: shownFieldValue }, lightLabels[field]); setFieldPick(null); }}>Apply lighting field</button>
        {light && zoneFields.map(([name, label]) => {
          const on = light[J2W68_LIGHT_CFG_FIELDS.indexOf(name)] !== 0;
          return <button key={name} className="quiet" type="button" disabled={busy}
            onClick={() => onWrite({ kind: 'light', field: name, value: on ? 0 : 1 }, `${label} ${on ? 'off' : 'on'}`)}>{on ? 'Turn off' : 'Turn on'} {label}</button>;
        })}
      </div>
      <p className="muted">Switches are settings, not a measurement of the LEDs. On the tested SU68, turning Back Light off also darkened the underglow even though Under Light still read ON.</p>

      {mbDecoded && <p className="muted" role="status">Active backlight preset: {presetLabel(mbDecoded.mode)} ({mbDecoded.mode}).</p>}
      <div className="two-up">
        <SelectField label="Backlight preset" value={preset} disabled={!mb}
          options={[[J2W68_MB_MODE.EQ, presetOption(J2W68_MB_MODE.EQ)] as const,
            ...J2W68_MB_LIGHTS.map(({ mode }) => [mode, presetOption(mode)] as const),
            ...backlightModeOnlyPresets.map(mode => [mode, presetOption(mode)] as const)]}
          onChange={value => setPresetPick({ page: mb, value })} />
        {!isEq && presetInputs.map(([name, label, max]) => <NumberField key={name} label={label} value={presetValue(name)} min={0} max={max}
          disabled={!mb} onChange={value => setPresetDraft({ ...presetDraft, values: { ...presetDraft.values, [name]: value } })} />)}
      </div>
      {!isEq && <div className="button-row">
        <button className="quiet" type="button" disabled={busy || !mb || !presetValid}
          onClick={() => onWrite({ kind: 'mb', mode: preset, patch: Object.fromEntries(presetInputs.map(([name]) => [name, presetValue(name)])) },
            `Backlight preset ${presetLabel(preset)}`)}>Apply preset</button>
        <span className="muted">{presetModeOnly
          ? `${presetLabel(preset)} (${preset}) has no preset record: the frame changes only the active preset byte (page 0x06 byte 0) and no record fields are stored (claude-x-gaps; verified through Studio on the real keyboard, claude-studio-controls). Its light output was not observed.`
          : `Firmware stores only ${stored.join(', ').replace('rgb', 'r, g, b') || 'nothing'} for this preset; its other frame fields are sent from the stored record and are not stored.`}</span>
      </div>}
      {isEq && <>
        <div className="two-up">
          <NumberField label="EQ mode" value={eqValue('mode')} min={0} max={255} disabled={!mb} onChange={mode => setEq({ ...eq, mode })} />
          <NumberField label="EQ back mode" value={eqValue('backMode')} min={0} max={255} disabled={!mb} onChange={backMode => setEq({ ...eq, backMode })} />
          <NumberField label="EQ back speed (raw)" value={eqValue('backSpeed')} min={0} max={65535} disabled={!mb} onChange={backSpeed => setEq({ ...eq, backSpeed })} />
          <NumberField label="EQ spectrum style (raw)" value={eqValue('specStyle')} min={0} max={65535} disabled={!mb} onChange={specStyle => setEq({ ...eq, specStyle })} />
          <NumberField label="EQ main gain (sent, not readable back)" value={eq.mainGain} min={0} max={255} disabled={!mb} onChange={mainGain => setEq({ ...eq, mainGain })} />
          {eq.gains.map((gain, i) => <NumberField key={i} label={`EQ spectrum gain ${i + 1} (sent, not readable back)`} value={gain} min={0} max={255} disabled={!mb}
            onChange={value => setEq({ ...eq, gains: eq.gains.map((old, j) => j === i ? value : old) })} />)}
        </div>
        <div className="button-row">
          <button className="quiet" type="button" disabled={busy || !mb || !eqValid}
            onClick={() => onWrite({ kind: 'mb-eq', mode: eqValue('mode'), backMode: eqValue('backMode'), backSpeed: eqValue('backSpeed'),
              specStyle: eqValue('specStyle'), mainGain: eq.mainGain, specGains: eq.gains }, 'EQ')}>Send EQ</button>
          <span className="muted">Readback verifies the active preset and the four EQ configuration fields only. The gains are sent but no readable page reflects them.</span>
        </div>
      </>}

      {mcDecoded && <p className="muted" role="status">Active MixCircle mode: {mcDecoded.mode}.</p>}
      <div className="two-up">
        <SelectField label="MixCircle mode" value={mcMode} disabled={!mc}
          options={offeredMixCircleModes.map(mode => [mode, mixCircleOption(mode)] as const)}
          onChange={value => setMcPick({ page: mc, value })} />
        {mcInputs.map(([name, label, max]) => <NumberField key={name} label={label} value={mcValue(name)} min={0} max={max} disabled={!mc}
          onChange={value => setMcDraft({ ...mcDraft, values: { ...mcDraft.values, [name]: value } })} />)}
      </div>
      <div className="button-row">
        <button className="quiet" type="button" disabled={busy || !mc || !mcValid}
          onClick={() => onWrite({ kind: 'mc', mode: mcMode, patch: Object.fromEntries(mcInputs.map(([name]) => [name, mcValue(name)])) },
            `MixCircle mode ${mcMode}`)}>Apply MixCircle mode</button>
        <span className="muted">{mcModeOnly
          ? `Mode ${mcMode} has no record: the frame changes only the active mode byte (page 0x09 byte 0); no fields are stored and its effect was not observed (measured natively, claude-x-gaps2; modes 0, 14 and 15 also through Studio on the real keyboard).`
          : 'Each mode is offered with the fields firmware stores for it (all 13 mapped natively, claude-x-gaps2, and verified through Studio on the real keyboard, claude-studio-light-cov; light output not observed). speed2 is never stored.'}</span>
      </div>
    </Section>
  );
}

// ---------------------------------------------------------------------------
// Per-key lighting: MixTop (page 0x07) and MixEnter (page 0x08), column-major

const stockKeyOptions = su68Matrix.map((entry, i) => [i, `${entry.label} (row ${entry.row}, column ${entry.column})`] as const);
const indexE = Math.max(0, su68Matrix.findIndex(entry => entry.row === 1 && entry.column === 3));
const mtModeText = (mode: number) => mode === J2W68_MT_MODE.NORMALLY ? 'static colour (mode 1)'
  : mode === J2W68_MT_MODE.BREATH ? 'breathing (mode 2)' : mode === 0 ? 'mode 0 (a stored value with no observed effect)'
    : mode === J2W68_MT_MODE.GRADIENT ? 'gradient (mode 3: stored with the record on, no colour; effect not observed)'
      : mode === 4 ? 'mode 4 (stored; effect not observed)' : `mode ${mode} (not measured)`;
const meModes = [
  [J2W68_ME_MODE.SINGLE, 'SINGLE (1): the pressed key lights while held'],
  [J2W68_ME_MODE.AREA, 'AREA (2): the pressed key and the keys around it light in the custom colour'],
  [J2W68_ME_MODE.LAZER, 'LAZER (3): white wave across the keys of the same row'],
  [J2W68_ME_MODE.RIPPLE, 'RIPPLE (4): white ripple to neighbouring keys'],
  [J2W68_ME_MODE.CUSTOM, 'CUSTOM (5): effect not observed'],
] as const;
const meModeText = (mode: number) => meModes.find(([value]) => value === mode)?.[1] ?? `mode ${mode} (not measured)`;
const bytesText = (...values: number[]) => values.map(value => hex(value, 2)).join(' ');
type AuxAction = 'mt-static' | 'mt-breath' | 'mt-off' | 'mt-reset' | 'mt-mode0' | 'mt-gradient' | 'mt-mode4' | 'me-effect';
const auxActionNames: Record<AuxAction, string> = {
  'mt-static': 'MixTop static colour', 'mt-breath': 'MixTop breathing colour', 'mt-off': 'MixTop off',
  'mt-reset': 'MixTop reset to default', 'mt-mode0': 'MixTop mode 0', 'mt-gradient': 'MixTop gradient (mode 3)',
  'mt-mode4': 'MixTop mode 4', 'me-effect': 'MixEnter press effect',
};
const auxActionOrder: readonly AuxAction[] = ['mt-static', 'mt-breath', 'mt-off', 'mt-reset', 'mt-mode0', 'mt-gradient', 'mt-mode4', 'me-effect'];
// The mode-only MixTop frames (claude-x-mtreset: actived 1 + mode 0; claude-x-gaps2:
// actived 1 + mode 3, mode 4 with the key's own on/off state). No colour is stored.
const mtModeOf: Partial<Record<AuxAction, 0 | 3 | 4>> = { 'mt-mode0': 0, 'mt-gradient': 3, 'mt-mode4': 4 };
type Colour = { r: number; g: number; b: number };

function ColourFields<T extends Colour>({ prefix, value, alpha, disabled, onChange }: {
  prefix: string; value: T; alpha?: boolean; disabled?: boolean; onChange: (value: T) => void;
}) {
  const names = [...(alpha ? ['a'] : []), 'r', 'g', 'b'] as const;
  const titles: Record<string, string> = { a: 'A', r: 'red', g: 'green', b: 'blue' };
  return <>{names.map(name => <NumberField key={name} label={`${prefix} ${titles[name]} (0–255)`} min={0} max={255} disabled={disabled}
    value={(value as Record<string, number>)[name]} onChange={next => onChange({ ...value, [name]: next })} />)}</>;
}

const colourValid = (value: Record<string, number>, names: readonly string[]) => names.every(name => valid(value[name], 0, 255));

function PerKeyLightingPanel({ busy, scene, onReadScene, onWrite, onWriteBatch }: LiveWritesProps) {
  const [position, setPosition] = useState(indexE);
  const [argb, setArgb] = useState({ a: 255, r: 255, g: 0, b: 0 });
  const [breath, setBreath] = useState({ r: 0, g: 0, b: 255 });
  const [effect, setEffect] = useState({ mode: J2W68_ME_MODE.SINGLE as number, custom: 1, r: 255, g: 0, b: 0 });
  const [unify, setUnify] = useState({ mode: J2W68_ME_MODE.SINGLE as number, custom: 1, r: 255, g: 0, b: 0 });
  const [checked, setChecked] = useState<readonly number[]>([]);
  const [action, setAction] = useState<AuxAction>('mt-static');
  const { row, column: col, label } = su68Matrix[position];
  const mt = scene?.images.mt;
  const me = scene?.images.me;
  const light = scene?.images.light;
  const top = mt ? decodeJ2w68MixTopRecord(mt, row, col) : null;
  const enter = me ? decodeJ2w68MixEnterRecord(me, row, col) : null;
  const header = me ? decodeJ2w68MixEnterHeader(me) : null;
  const topMeasured = top !== null && (top.active === 0 || top.active === 1) && top.mode <= 4;
  const enterMeasured = enter !== null && enter.locked <= 1 && enter.mode >= J2W68_ME_MODE.SINGLE && enter.mode <= J2W68_ME_MODE.CUSTOM && enter.custom <= 1;
  const argbValid = colourValid(argb, ['a', 'r', 'g', 'b']);
  const breathValid = colourValid(breath, ['r', 'g', 'b']);
  const effectValid = colourValid(effect, ['r', 'g', 'b']) && valid(effect.custom, 0, 1);
  const switchOf = (field: J2w68LightCfgField) => light ? light[J2W68_LIGHT_CFG_FIELDS.indexOf(field)] : null;
  const topSwitch = switchOf('topActived');
  const enterSwitch = switchOf('enterActived');
  const unifySwitch = switchOf('enterUnify');
  const keyText = (at: { row: number; column: number; label: string }) => `${at.label} (row ${at.row}, column ${at.column})`;
  const target = keyText(su68Matrix[position]);
  const request = (kind: AuxAction, at: { row: number; column: number }): J2w68WriteRequest => {
    const where = { row: at.row, col: at.column };
    switch (kind) {
      case 'mt-static': return { kind, ...where, ...argb };
      case 'mt-breath': return { kind, ...where, ...breath };
      case 'mt-off': case 'mt-reset': return { kind, ...where };
      case 'mt-mode0': case 'mt-gradient': case 'mt-mode4': return { kind: 'mt-mode', ...where, mode: mtModeOf[kind]! };
      case 'me-effect': return { kind: 'me', ...where, patch: { ...effect } };
    }
  };
  const single = (kind: AuxAction) => onWrite(request(kind, su68Matrix[position]), `${auxActionNames[kind]} on ${target}`);
  const actionReady = (kind: AuxAction) => kind === 'me-effect' ? !!me && effectValid
    : !!mt && (kind === 'mt-static' ? argbValid : kind === 'mt-breath' ? breathValid : true);
  const checkedKeys = su68Matrix.filter((_, i) => checked.includes(i));
  const toggle = (i: number) => setChecked(list => list.includes(i) ? list.filter(j => j !== i) : [...list, i].sort((a, b) => a - b));
  return (
    <Section title="Per-key lighting (MixTop and MixEnter)">
      <p className="muted">MixTop (page 0x07) is a per-key resting backlight layer: a key that is on shows a static or a breathing colour at rest. MixEnter (page 0x08) is a per-key press effect: SINGLE (1) lights the pressed key in its custom colour while it is held (a key with custom colour 0 cycles through a rainbow), RIPPLE (4) sends a white ripple across neighbouring keys and ignores the custom colour (observed on E, claude-phys4); AREA (2) lights the pressed key and the keys around it in the custom colour, and LAZER (3) sends a white wave across the keys of the same row and ignores the custom colour (observed on E with custom red, claude-phys5); CUSTOM (5) and the locked flag (the stock "disable" flag) are stored, but their effect was not observed. MixTop shows with the Single Light switch (top_actived, page 0x11 byte 6) on and MixEnter with the Enter Light switch (enter_actived, byte 7) on; both were on in that observation and are switched under Lighting.</p>
      <p className="muted">Each write is one frame built from the fresh complete page and verified against the exact expected page; page 0x11 is read and must stay unchanged. Both tables are column-major (record = column × 5 + row). MixTop writes are saved by "Save device settings and lighting" (08 f2), and any Fn press on the keyboard saves them too. {meRamOnlyNote}</p>
      <div className="button-row">
        <button className="quiet" type="button" disabled={busy} onClick={() => onReadScene(['mt', 'me', 'light'])}>Read per-key lighting pages</button>
      </div>
      <p className="muted" role="status">{light === undefined ? 'Read the per-key lighting pages to show the Single Light and Enter Light switches.'
        : `Single Light switch (top_actived): ${topSwitch}. Enter Light switch (enter_actived): ${enterSwitch}.${topSwitch === 0 || enterSwitch === 0 ? ' A switch that is 0 hides that layer.' : ''}`}</p>
      <SelectField label="Per-key lighting key" value={position} options={stockKeyOptions} onChange={setPosition} />
      <p className="muted" role="status">{!top ? 'Read the per-key lighting pages to edit MixTop.'
        : `${target} MixTop record ${top.index} (page 0x07 bytes ${top.offset}–${top.offset + 9}): ${top.active === 1 ? 'on' : top.active === 0 ? 'off' : `active ${top.active}`}, ${mtModeText(top.mode)}; static A,R,G,B ${bytesText(top.normally.a, top.normally.r, top.normally.g, top.normally.b)}; breathing A,R,G,B ${bytesText(top.breath.a, top.breath.r, top.breath.g, top.breath.b)}.${topMeasured ? '' : ' This record holds an unmeasured value; no MixTop write is offered for it.'}`}</p>
      <div className="two-up">
        <ColourFields prefix="Static colour" value={argb} alpha onChange={setArgb} />
      </div>
      <div className="button-row">
        <button className="primary" type="button" disabled={busy || !topMeasured || !argbValid} onClick={() => single('mt-static')}>Set static colour</button>
        <span className="muted">Turns the key's MixTop layer on with mode 1 and stores A, R, G and B.</span>
      </div>
      <div className="two-up">
        <ColourFields prefix="Breathing colour" value={breath} onChange={setBreath} />
      </div>
      <div className="button-row">
        <button className="primary" type="button" disabled={busy || !topMeasured || !breathValid} onClick={() => single('mt-breath')}>Set breathing colour</button>
        <span className="muted">Mode 2 with R, G and B, sent with the key's own on/off state; the breathing A byte is not written. On a key whose MixTop layer is off, mode 2 and the colour are stored and the key stays off (claude-x-gaps2).</span>
      </div>
      <div className="button-row">
        <button className="quiet" type="button" disabled={busy || !topMeasured} onClick={() => single('mt-off')}>Turn MixTop off</button>
        <button className="quiet" type="button" disabled={busy || !topMeasured} onClick={() => single('mt-reset')}>Reset MixTop key</button>
        <span className="muted">Off sends the measured frame: off, mode 1 and the stored static colour, so a breathing key reads static colour (mode 1) afterwards; its breathing colour is kept. Reset returns the whole key to its default MixTop record: off, static colour (mode 1), colours ff ff 00 ff / 00 ff 00 ff, whatever it held before (claude-x-mtreset).</span>
      </div>
      <div className="button-row">
        <button className="quiet" type="button" disabled={busy || !topMeasured} onClick={() => single('mt-mode0')}>Set MixTop mode 0 (turns the key on)</button>
        <button className="quiet" type="button" disabled={busy || !topMeasured} onClick={() => single('mt-gradient')}>Set MixTop gradient (mode 3, turns the key on)</button>
        <button className="quiet" type="button" disabled={busy || !topMeasured} onClick={() => single('mt-mode4')}>Set MixTop mode 4 (keeps on/off)</button>
        <span className="muted">Mode-only frames, measured natively and verified through Studio on the real keyboard (claude-studio-controls); their light output was not observed. Mode 0 is sent with on (1) and stores on and mode 0 only (claude-x-mtreset). Gradient (mode 3) is sent with on (1) and stores on and mode 3 only, no colour (claude-x-gaps2); the MixTop record has no speed field; the only gradient speed is the global MixTop gradient speed (LIGHT_CFG byte 15, mt_gradient_speed, "MixTop gradient speed" under Lighting). Mode 4 is sent with the key's own on/off state and stores the mode byte only (claude-x-gaps2). Both colours are kept; "Set static colour" or "Reset MixTop key" returns the key to mode 1.</span>
      </div>
      <p className="muted" role="status">{!enter ? 'Read the per-key lighting pages to edit MixEnter.'
        : `${target} MixEnter record ${enter.index} (page 0x08 bytes ${enter.offset}–${enter.offset + 7}): ${meModeText(enter.mode)}; custom colour ${enter.custom}, R,G,B ${bytesText(enter.r, enter.g, enter.b)}; locked flag ${enter.locked}; bytes 2–3 ${bytesText(enter.follow, enter.reserved)}.${enterMeasured ? '' : ' This record holds an unmeasured value; no MixEnter write is offered for it.'}`}</p>
      <div className="two-up">
        <SelectField label="Press effect" value={effect.mode} options={meModes} onChange={mode => setEffect({ ...effect, mode })} />
        <SelectField label="Custom colour" value={effect.custom} options={[[1, 'on (1): use R, G, B'], [0, 'off (0)']]} onChange={custom => setEffect({ ...effect, custom })} />
        <ColourFields prefix="Press colour" value={effect} onChange={setEffect} />
      </div>
      <div className="button-row">
        <button className="primary" type="button" disabled={busy || !enterMeasured || !effectValid} onClick={() => single('me-effect')}>Set press effect</button>
        <button className="quiet" type="button" disabled={busy || !enterMeasured}
          onClick={() => enter && onWrite({ kind: 'me', row, col, patch: { locked: 1 - enter.locked } }, `MixEnter locked flag ${1 - enter.locked} on ${target}`)}>
          Set MixEnter locked flag to {enter ? 1 - enter.locked : 1}</button>
        <button className="quiet" type="button" disabled={busy || !enterMeasured}
          onClick={() => onWrite({ kind: 'me-reset', row, col }, `MixEnter reset on ${target}`)}>Reset MixEnter key</button>
        <span className="muted">The effect frame keeps the stored locked flag. The locked flag is the stock "disable" (禁用) flag; its physical effect was not observed. A frame with a different locked value stores only that flag, so the lock and the effect are changed separately. Reset (cmd 2) returns the key to SINGLE, custom 0, R,G,B ff 00 ff and unlocks it in one frame (claude-x-me2). The follow byte is sent as 0 and is never stored.</span>
      </div>
      <p className="muted" role="status">{!me ? 'Read the per-key lighting pages to show the MixEnter unify header.'
        : `MixEnter unify header (page 0x08 bytes 6–10): ${meModeText(header!.unifyMode)}; custom colour ${header!.unifyCustomRgb}, R,G,B ${bytesText(header!.unifyR, header!.unifyG, header!.unifyB)}. Enter unify switch (enter_unify, page 0x11 byte 8): ${unifySwitch ?? 'not read'}.`}</p>
      <div className="two-up">
        <SelectField label="Unify press effect" value={unify.mode} options={meModes.filter(([mode]) => mode <= J2W68_ME_MODE.RIPPLE)} onChange={mode => setUnify({ ...unify, mode })} />
        <SelectField label="Unify custom colour" value={unify.custom} options={[[1, 'on (1): use R, G, B'], [0, 'off (0)']]} onChange={custom => setUnify({ ...unify, custom })} />
        <ColourFields prefix="Unify colour" value={unify} onChange={setUnify} />
      </div>
      <div className="button-row">
        <button className="primary" type="button" disabled={busy || !me || !colourValid(unify, ['r', 'g', 'b'])}
          onClick={() => onWrite({ kind: 'me-unify', ...unify }, 'MixEnter unify header')}>Set unify header</button>
        <button className="quiet" type="button" disabled={busy || !me || header?.unifyCustomRgb !== 0}
          onClick={() => onWrite({ kind: 'me-unify-reset' }, 'MixEnter unify header reset')}>Reset unify header</button>
        <span className="muted">The stock "all keys" (全部按键) frame at column and row ff ff stores mode, custom and R,G,B in the page header (modes 4 and 2 measured, claude-x-me2); reset returns it to SINGLE and ff 00 ff (measured with custom colour 0, so it is offered only then). The Enter unify switch under Lighting (enter_unify) is what makes one effect apply to every key in the stock app; that physical effect was not observed. Saved with "Save MixEnter".</span>
      </div>
      <p className="muted" role="status">Batch keys: {checkedKeys.length ? checkedKeys.map(entry => entry.label).join(', ') : 'none checked'}.</p>
      <Su68Board label="Per-key lighting batch keys" className="matrix-grid" renderKey={({ row: r, column: c, label: name }, style) => {
        const i = su68Matrix.findIndex(entry => entry.row === r && entry.column === c);
        return <button key={i} type="button" className="key-cell" style={style} aria-pressed={checked.includes(i)} disabled={busy}
          aria-label={`${name}, row ${r}, column ${c}, per-key lighting batch`} onClick={() => toggle(i)}>
          <span className="key-label">{name}</span>
        </button>;
      }} />
      <div className="button-row">
        <button className="quiet" type="button" disabled={busy} onClick={() => setChecked(su68Matrix.map((_, i) => i))}>Check all keys</button>
        <button className="quiet" type="button" disabled={busy || checked.length === 0} onClick={() => setChecked([])}>Clear checked keys</button>
        <SelectField label="Batch action" value={auxActionOrder.indexOf(action)}
          options={auxActionOrder.map((kind, i) => [i, `${auxActionNames[kind]} (values above)`] as const)} onChange={i => setAction(auxActionOrder[i])} />
        <button className="primary" type="button" disabled={busy || checked.length === 0 || !actionReady(action)}
          onClick={() => onWriteBatch(checkedKeys.map(entry => ({ request: request(action, entry), label: `${auxActionNames[action]} on ${keyText(entry)}` })),
            `${auxActionNames[action]} on ${checkedKeys.length} checked key(s)`)}>Apply to checked keys ({checked.length})</button>
      </div>
      <p className="muted">A batch runs one verified transaction per checked key, in key order on one connection, and stops at the first key that is refused or not confirmed; earlier verified keys stay applied (RAM only) and nothing is retried or rolled back. A key that already holds the values sends nothing.</p>
    </Section>
  );
}

// ---------------------------------------------------------------------------
// Device settings

const devLabels: Record<Exclude<J2w68DevWritableField, 'keyLayer' | 'magCfgLayer'>, [string, number]> = {
  isWinLock: ['Windows-key lock (is_win_lock)', 1], wirelessSleep: ['Wireless sleep (wireless_sleep)', 1],
  sleepDelay: ['Sleep delay (sleep_delay, raw)', 255], fastSleep: ['Fast sleep (fast_sleep)', 1],
  fastSleepDelay: ['Fast sleep delay (fast_sleep_delay, raw)', 255], isFnAltSwap: ['Fn/Alt swap (is_fn_alt_swap)', 1],
  cbkActived: ['Combo enabled (cbk_actived)', 1],
};
const devFields = Object.keys(devLabels) as (keyof typeof devLabels)[];

function DevicePanel({ busy, scene, onReadScene, onWrite, onSetRebootSetting, rebootConfirmation }: LiveWritesProps) {
  const dev = scene?.images.dev;
  const g24 = scene?.images.g24;
  const [fieldIndex, setFieldIndex] = useState(0);
  const [valuePick, setValuePick] = useState<DevicePick>(null);
  const field = devFields[fieldIndex];
  const config = dev ? decodeJ2w68DevConfig(dev) : null;
  const current = config ? config[field] : NaN;
  const shown = pickedOrDevice(valuePick, dev, current);
  const [label, max] = devLabels[field];
  const airRate = g24 ? decodeJ2w68G24Config(g24).speed : null;
  const [rebootConfirm, setRebootConfirm] = useState<{ field: J2w68RebootDevField; value: 0 | 1 } | null>(null);
  const fps = config?.fpsEnhance;
  const fpsTarget = fps === 0 ? 1 : fps === 1 ? 0 : null;
  const pfm = config?.pfmMode;
  // Only the one reboot field may differ in the reboot frame: an unapplied device-setting value must be applied or cleared first.
  const pendingDraft = !Number.isNaN(shown) && shown !== current;
  const confirmation = rebootConfirm === null ? null : rebootConfirmation(rebootConfirm.field, rebootConfirm.value);
  return (
    <Section title="Device settings">
      <p className="muted">One field per write, built from the fresh complete DEV_INIT and verified against the exact expected DEV_INIT. {driverRamOnlyNote} DEV is saved together with lighting by "Save device settings and lighting" above. Raw values. Windows-key lock suppresses the Win key and Fn/Alt swap showed no effect on a wired Windows host; delay units and other physical effects are unverified. dev_mode and trans_mode are not offered; FPS Enhance and the performance mode (Beast or Eye only) have their own actions below because they reboot the keyboard.</p>
      <div className="button-row">
        <button className="quiet" type="button" disabled={busy} onClick={() => onReadScene(['dev', 'g24'])}>Read device settings</button>
      </div>
      {config && <p className="muted" role="status">Raw DEV_INIT: {devFields.map(name => `${devLabels[name][0]} ${config[name]}`).join(' · ')}. Programming layer {config.keyLayer + 1}, magnetic bank M{config.magCfgLayer + 1}, transport {config.transMode}, performance {config.pfmMode}, FPS Enhance {config.fpsEnhance}.</p>}
      <div className="two-up">
        <SelectField label="Device setting" value={fieldIndex} disabled={!dev}
          options={devFields.map((name, i) => [i, devLabels[name][0]] as const)} onChange={index => { setFieldIndex(index); setValuePick(null); }} />
        <NumberField label={`Device setting value (0–${max})`} value={shown} min={0} max={max} disabled={!dev}
          onChange={value => setValuePick({ page: dev, value })} />
      </div>
      <div className="button-row">
        <button className="quiet" type="button" disabled={busy || !dev || !valid(shown, 0, max) || shown === current}
          onClick={() => { onWrite({ kind: 'dev', field, value: shown }, label); setValuePick(null); }}>Apply device setting</button>
      </div>
      <p className="muted" role="status">{!config ? 'Read device settings to change FPS Enhance.'
        : `FPS Enhance (fps_enhance, DEV_INIT byte 12): ${config.fpsEnhance}.`}</p>
      <div className="button-row">
        <button className="quiet" type="button" disabled={busy || fpsTarget === null || pendingDraft || rebootConfirm !== null}
          onClick={() => fpsTarget !== null && setRebootConfirm({ field: 'fpsEnhance', value: fpsTarget })}>Set FPS Enhance {fpsTarget === 0 ? 'off' : 'on'} (reboots the keyboard)</button>
        <span className="muted">{pendingDraft ? 'Apply or clear the pending device setting first: the reboot frame may change only fps_enhance. '
          : ''}Changing fps_enhance makes the keyboard save its complete DEV_INIT and reboot (measured: no reply, off the bus after about 180 ms, back after about 1.7 s, every other unsaved edit discarded). Its physical effect is not measured.</span>
      </div>
      <p className="muted" role="status">{!config ? 'Read device settings to change the performance mode.'
        : `Performance mode (pfm_mode, DEV_INIT byte 3): ${pfmModeLabel(config.pfmMode)}.`}</p>
      <div className="button-row">
        {([0, 1] as const).map(value => (
          <button key={value} className="quiet" type="button" disabled={busy || !config || pfm === value || (pfm !== 0 && pfm !== 1) || pendingDraft || rebootConfirm !== null}
            onClick={() => setRebootConfirm({ field: 'pfmMode', value })}>Set performance mode to {pfmModeLabel(value)} (reboots the keyboard)</button>
        ))}
        <span className="muted">{pendingDraft ? 'Apply or clear the pending device setting first: the reboot frame may change only pfm_mode. '
          : ''}{config && pfm !== 0 && pfm !== 1 ? `The keyboard reports pfm_mode ${pfm}, which Studio does not change from. ` : ''}Like FPS Enhance, changing pfm_mode makes the keyboard save its complete DEV_INIT and reboot (Beast measured: off the bus after about 180 ms, back after about 1.7 s). Only Beast (0) and Eye (1, the factory value) are offered; their physical effect is not measured. {j2w68PfmModeRefusal(2)} {j2w68PfmModeRefusal(3)}</span>
      </div>
      {confirmation && rebootConfirm !== null && <div role="group" aria-label={rebootConfirm.field === 'pfmMode' ? 'Confirm performance mode' : 'Confirm FPS Enhance'}>
        <p className="status" role="alert">{confirmation.text}</p>
        {confirmation.lost.length > 0 && <ul aria-label="Unsaved edits the reboot discards">{confirmation.lost.map((entry, i) => <li key={i}>{entry}</li>)}</ul>}
        {confirmation.unknown.length > 0 && <ul aria-label="Self-saving writes with an unknown outcome">{confirmation.unknown.map((entry, i) => <li key={i}>{entry}</li>)}</ul>}
        <p className="muted">Studio sends the frame once and expects no reply and a disconnect, then waits up to 10 s for the same keyboard to return, checks its firmware and verifies that DEV_INIT equals the sent image. It never resends the frame.</p>
        <div className="button-row">
          <button className="primary" type="button" disabled={busy || !confirmation.changes}
            onClick={() => { const target = rebootConfirm; setRebootConfirm(null); onSetRebootSetting(target.field, target.value); }}>Reboot and save DEV_INIT</button>
          <button className="quiet" type="button" onClick={() => setRebootConfirm(null)}>Cancel</button>
        </div>
      </div>}
      <p className="muted" role="status">{airRate === null ? 'Read device settings to show the 2.4 GHz AirRate.'
        : `2.4 GHz AirRate (raw G24_INIT[0]): ${airRate}. Not a wired polling rate.`}</p>
      <div className="button-row">
        {([1, 2, 3, 4] as const).filter(speed => g24 && speed !== airRate).map(speed => (
          <button key={speed} className="quiet" type="button" disabled={busy}
            onClick={() => onWrite({ kind: 'g24', speed }, `AirRate ${speed}`)}>Set AirRate to {speed}{speed === 2 || speed === 3 ? ' (stored; no effect on the wired-only SU68)' : ''}</button>
        ))}
        <span className="muted">G24_SET is self-saving: the keyboard saves it itself and answers with SAVE_END. All four values were verified through Studio on the real keyboard; 2 and 3 are stored as sent (claude-airrate-02/03, claude-studio-over-air). The SU68 is wired-only (docs/DEVICE_INVENTORY.md): AirRate is a 2.4 GHz setting shared with wireless J2W68 models, so no value has an expected effect here.</span>
      </div>
    </Section>
  );
}

// ---------------------------------------------------------------------------
// Saving

function SavePanel({ busy, scene, unsaved, selfSavedUnknown, onSave, onReadScene }: LiveWritesProps) {
  const dev = scene?.images.dev;
  const active = dev && dev[2] <= 2 ? dev[2] as 0 | 1 | 2 : null;
  const hasPage = active !== null && scene?.images[programmingKeys[active]] !== undefined;
  const driverMissing = J2W68_DRIVER_SAVE_KEYS.filter(key => !scene?.images[key]);
  return (
    <Section title="Save to keyboard" open>
      <p className="status" role="note">{fnSaveNote}</p>
      <p className="muted">Writes are applied in RAM only and are lost on reconnect or power cycle unless saved. A save sends one command with a fresh token derived from the saved content (so the vendor app's cache is invalidated; arbitrary tokens were accepted and kept across a restart in captures claude-s-tokens-*), waits for SAVE_END and verifies the image is unchanged apart from its token. A save is never resent.</p>
      <section aria-label="Unsaved changes">
        {unsaved.length === 0 ? <p className="muted" role="status">No verified RAM-only change is recorded in this page session.</p> : <>
          <p className="status" role="status">Unsaved (RAM only) in this page session:</p>
          <ul>{unsaved.map(entry => <li key={entry.family}>{unsavedFamilyLabels[entry.family]}: {entry.changes.join('; ')}
            {entry.family === 'driver' && <span className="muted"> (may already be saved if Fn was pressed on the keyboard since)</span>}
            {entry.family === 'me' && <span className="muted"> (a Fn press does not save MixEnter)</span>}</li>)}</ul>
        </>}
        {selfSavedUnknown.length > 0 && <>
          <p className="status" role="status">Self-saving writes with an unknown outcome (not RAM edits; they may already be saved):</p>
          <ul>{selfSavedUnknown.map((entry, i) => <li key={i}>{entry.text}</li>)}</ul>
        </>}
        <p className="muted">This list is kept only in this page. A reload forgets it although the keyboard still holds the RAM edits until it reconnects or loses power, which is why the save buttons stay available without it.</p>
      </section>
      <div className="button-row">
        {([1, 2, 3] as const).map(bank => (
          <button key={bank} className="primary" type="button" disabled={busy || !scene?.images[`m${bank}`]}
            onClick={() => onSave({ kind: 'mag', bank: (bank - 1) as 0 | 1 | 2 }, `Save M${bank}`)}>Save M{bank} to keyboard</button>
        ))}
        <button className="primary" type="button" disabled={busy || !hasPage}
          onClick={() => active !== null && onSave({ kind: 'key', layer: active }, `Save Programming layer ${active + 1}`)}>
          {active === null ? 'Save Programming layer to keyboard' : `Save Programming layer ${active + 1} to keyboard`}</button>
      </div>
      <p className="muted">A magnetic save covers that bank's last verified image, active or not, and stays available after another bank is activated or read. The Programming save covers the active layer only.</p>
      <div className="button-row">
        <button className="quiet" type="button" disabled={busy} onClick={() => onReadScene(J2W68_DRIVER_SAVE_KEYS)}>Read device settings and lighting</button>
        <button className="primary" type="button" disabled={busy || driverMissing.length > 0}
          onClick={() => onSave({ kind: 'driver' }, 'Save device settings and lighting')}>Save device settings and lighting to keyboard</button>
        {driverMissing.length > 0 && <span className="muted">Needs DEV_INIT, LIGHT_CFG (0x11), presets (0x06), MixCircle (0x09) and MixTop (0x07); missing: {driverMissing.join(', ')}.</span>}
      </div>
      <p className="muted">The device-settings save (08 f2) persists DEV, LIGHT_CFG, backlight presets, MixCircle and MixTop together, so all five must be read and unchanged. AirRate and Combo slots save themselves. MixEnter (per-key press effects) has its own save below, which a Fn press does not run.</p>
      <div className="button-row">
        <button className="quiet" type="button" disabled={busy} onClick={() => onReadScene(['me'])}>Read MixEnter page</button>
        <button className="quiet" type="button" disabled={busy || !scene?.images.me}
          onClick={() => onSave({ kind: 'mix-enter' }, 'Save MixEnter')}>Save MixEnter to keyboard</button>
      </div>
    </Section>
  );
}

export function LiveWrites(props: LiveWritesProps) {
  const { busy, onReadScene, scene } = props;
  return (
    <section aria-label="Verified writes">
      <SavePanel {...props} />
      <ProgrammingPanel {...props} />
      <MacroPanel {...props} />
      <ComboPanel {...props} />
      <LightingPanel {...props} />
      <PerKeyLightingPanel {...props} />
      <DevicePanel {...props} />
      <Section title="Macro descriptors (read-only)">
        <div className="button-row">
          <button className="quiet" type="button" disabled={busy} onClick={() => onReadScene(['dev', 'p1', 'p2', 'p3'])}>Read macro descriptors</button>
        </div>
        <MacroDescriptors scene={scene} />
      </Section>
    </section>
  );
}
