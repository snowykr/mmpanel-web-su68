import { memo, useCallback, useId, useMemo, useState, type ReactNode } from 'react';
import { su68Matrix } from '../su68Matrix';
import { J2W68_MACRO_INTERVAL_MAX, J2W68_MACRO_MAX_STEPS, decodeJ2w68KeyRecord } from '../../../protocol/j2w68_protocol';
import { isJ2w68KeyRecordDefault, isJ2w68KeyRecordMacro, isJ2w68KeyRecordResettable } from '../../../protocol/j2w68_expect';
import { validateJ2w68MacroSteps } from '../../../protocol/j2w68_transaction';
import type { J2w68MacroStep } from '../../../protocol/j2w68_frames';
import { Info, NumberField, SelectField, TabPanel, Tabs, Workbench, keyLabel, valid } from '../ui';
import { activeLayerOf, keyEditsRefused, macLayerReason, programmingKeys, type WriteProps } from './types';
import { KeymapBoard, keyIndexOf, macroKeyOptions, macroKeys, modeNames } from './keymapShared';

// Macros: one keyboard macro on the selected key of the active Programming layer.

// Mouse-button steps (type 1) use negative step keys.
const mouseStepButtons: Readonly<Record<number, 1 | 2 | 4>> = { [-1]: 1, [-2]: 2, [-3]: 4 };
const mouseStepNames: Readonly<Record<number, string>> = { 1: 'Mouse left button', 2: 'Mouse right button', 4: 'Mouse middle button' };
const stepKeyOptions = [...macroKeyOptions, ...[-1, -2, -3].map(key => [key, mouseStepNames[mouseStepButtons[key]]] as const)];
// The step rows share one set of option elements: with 300 rows the editor
// holds about 21,000 options, which must not be rebuilt on every render.
const stepKeyOptionElements = stepKeyOptions.map(([option, text]) => <option key={option} value={option}>{text}</option>);
const indexA = Math.max(0, keyIndexOf(2, 1));
type StepDraft = { key: number; down: boolean; interval: number };
type Playback = 'once' | 'repeat' | 'hold' | 'both';
export type MacroDraft = { steps: StepDraft[]; playback: Playback; rollDelay: number };
// The default steps tap A.
export const initialMacroDraft: MacroDraft = {
  steps: [{ key: indexA, down: true, interval: 0 }, { key: indexA, down: false, interval: 20 }], playback: 'once', rollDelay: 30,
};
const playbackFlags: Record<Playback, { isRoll: 0 | 1; isCombo: 0 | 1 }> = {
  once: { isRoll: 0, isCombo: 0 }, repeat: { isRoll: 1, isCombo: 0 }, hold: { isRoll: 0, isCombo: 1 }, both: { isRoll: 1, isCombo: 1 },
};
const playbackOptions = [
  [0, 'Play once per press'], [1, 'Repeat while held'], [2, 'Hold: press steps held while the key is held'],
  [3, 'Repeat while held and hold'],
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

export function KeymapMacros({ busy, debug, scene, macroSteps, onWrite, position, setPosition, draft, setDraft, boardControls }: WriteProps & {
  page: Uint8Array | undefined; position: number; setPosition: (index: number) => void;
  // Shown in the row above the board (the layer's layout control).
  boardControls?: ReactNode;
  draft: MacroDraft; setDraft: (update: (draft: MacroDraft) => MacroDraft) => void;
}) {
  // The board either selects the macro key or adds steps (a press and a release per click).
  const [boardMode, setBoardMode] = useState<'source' | 'steps'>('source');
  const boardTabs = useId();
  const source = su68Matrix[position];
  const macroIndex = keyIndexOf(source.row, source.column);
  const { steps, playback, rollDelay } = draft;
  const { row, column: col, label } = source;
  const active = activeLayerOf(scene);
  const page = active === null ? undefined : scene?.images[programmingKeys[active]];
  const record = page ? decodeJ2w68KeyRecord(page, row, col) : null;
  const isDefault = page ? isJ2w68KeyRecordDefault(page, row, col) : false;
  const isMacro = page ? isJ2w68KeyRecordMacro(page, row, col) : false;
  const entry = active === null ? undefined : macroSteps[`${active}:${row * 15 + col}`];
  const known = entry === 'unconfirmed' ? undefined : entry;
  const frameSteps = useMemo(() => steps.map(toStep), [steps]);
  // Fn cannot hold a macro: no request for it.
  const request = active === null || macroIndex < 0 ? null : {
    kind: 'key-macro' as const, layer: active, row, col, ...playbackFlags[playback], rollDelay, steps: frameSteps,
  };
  const stepsError = useMemo(() => {
    try { validateJ2w68MacroSteps(frameSteps); return ''; } catch (failure) { return failure instanceof Error ? failure.message : String(failure); }
  }, [frameSteps]);
  const delayValid = valid(rollDelay, 1, J2W68_MACRO_INTERVAL_MAX);
  const target = label;
  const setSteps = useCallback((update: (list: StepDraft[]) => StepDraft[]) => setDraft(old => ({ ...old, steps: update(old.steps) })), [setDraft]);
  // Stable, so the memoized step rows re-render only when their own step changes.
  const update = useCallback((i: number, change: Partial<StepDraft>) =>
    setSteps(list => list.map((step, j) => j === i ? { ...step, ...change } : step)), [setSteps]);
  const addStep = () => setSteps(list => {
    const last = list[list.length - 1];
    return [...list, last ? { key: last.key, down: !last.down, interval: 20 } : { key: indexA, down: true, interval: 0 }];
  });
  // A tap of one key or mouse button: press, then release 20 ms later.
  const addTap = (key: number) => setSteps(list => list.length + 2 > J2W68_MACRO_MAX_STEPS ? list
    : [...list, { key, down: true, interval: list.length ? 20 : 0 }, { key, down: false, interval: 20 }]);
  const remove = useCallback((i: number) => setSteps(list => list.filter((_, j) => j !== i)), [setSteps]);
  const onBoard = (index: number) => {
    if (boardMode === 'source') { setPosition(index); return; }
    const entry = su68Matrix[index];
    const key = keyIndexOf(entry.row, entry.column);
    if (key >= 0) addTap(key);
  };
  const board = <TabPanel tabs={boardTabs} value={boardMode}><KeymapBoard page={page} selected={position} onSelect={onBoard} mode={boardMode}
    label={boardMode === 'steps' ? 'Add macro steps' : 'Keymap keys'} allowed={(r, c) => keyIndexOf(r, c) >= 0} /></TabPanel>;
  const boardHead = <div className={`board-head${boardMode === 'steps' ? ' picking' : ''}`}>
    <Tabs id={boardTabs} label="Board" size="small" value={boardMode} onChange={setBoardMode}
      options={[{ id: 'source', label: 'Choose key' }, { id: 'steps', label: 'Add steps' }]} />
    {boardMode === 'steps' && <>
      <span>Click a key: press + release.</span>
      {[-1, -2, -3].map(key => <button key={key} className="quiet small" type="button" title={`Add a ${mouseStepNames[mouseStepButtons[key]].toLowerCase()} click`}
        onClick={() => addTap(key)}>+ {mouseStepNames[mouseStepButtons[key]].replace('Mouse ', '').replace(' button', '')}</button>)}
    </>}
  </div>;
  return (
    <Workbench board={board} above={<div className="board-above">{boardHead}{boardControls}</div>}>
    <section className="card inspector" aria-label="Macro">
      <div className="card-head">
        <h3>Macro on {target}{active !== null ? ` · Layer ${active + 1}` : ''}</h3>
      </div>
      <div className="card-body">
        {keyEditsRefused(scene) && <p className="hint" role="status">{macLayerReason}</p>}
        {macroIndex < 0 && <p className="status" role="status">Fn cannot hold a macro. Pick another key.</p>}
        {/* What the key holds, when it is not the default. */}
        {active !== null && page && !isDefault && <p className="hint" role="status">{
          `${target} on layer ${active + 1}: ${isMacro ? `macro with ${record!.prog.step} step(s)${debug ? `, is_roll ${record!.prog.isRoll}, is_combo ${record!.prog.isCombo}, repeat gap ${record!.prog.rollDelay}` : ''}`
            : `${modeNames[record!.mode] ?? `mode ${record!.mode}`} (a macro replaces it)`}.${
            isMacro ? known ? ` Steps written in this session: ${describeSteps(known)}.` : entry === 'unconfirmed'
              ? ' A macro write on this key was not confirmed; its steps are unknown.' : ' Its steps are not known to this session.' : ''}`}</p>}
        <div className="inspector-split">
        <div className="inspector-group">
        <div className="step-head"><span>Steps ({steps.length} of {J2W68_MACRO_MAX_STEPS})</span>
          <button className="quiet small" type="button" disabled={steps.length >= J2W68_MACRO_MAX_STEPS} onClick={addStep}>Add step</button>
          <button className="quiet small" type="button" disabled={steps.length <= 1} onClick={() => setSteps(list => list.slice(0, -1))}>Remove last step</button>
          <button className="quiet small" type="button" disabled={steps.length === 0} onClick={() => setSteps(() => [])}>Clear steps</button>
        </div>
        <StepList steps={steps} onChange={update} onRemove={remove} />
        {known && <div className="button-row"><button className="quiet" type="button" onClick={() => setSteps(() => known.map(fromStep))}>Load the steps written in this session</button></div>}
        {stepsError && <p className="status" role="status">Steps not valid: {stepsError}.</p>}
        </div>
        <div className="inspector-group">
        <div className="field-grid">
          <SelectField label="Playback" value={playbackOrder.indexOf(playback)} options={playbackOptions} onChange={value => setDraft(old => ({ ...old, playback: playbackOrder[value] }))} />
          <NumberField label="Repeat gap (ms, 1–6000)" value={rollDelay} min={1} max={J2W68_MACRO_INTERVAL_MAX} onChange={value => setDraft(old => ({ ...old, rollDelay: value }))} />
        </div>
        <div className="button-row">
          <span className="with-info">
            <button className="primary" type="button" disabled={busy || keyEditsRefused(scene) || !page || !request || record?.locked !== 0 || !(isDefault || isMacro || (page && isJ2w68KeyRecordResettable(page, row, col))) || stepsError !== '' || !delayValid}
              onClick={() => request && onWrite(request, `Macro on ${target}`)}>Set macro</button>
            {record && record.locked !== 0 ? <Info>Unlock the key first.</Info>
              : steps.length > 100 && <Info>Long macros take a while to send (about 25 s for 300 steps). Keep the page open until the result appears.</Info>}
          </span>
          <button className="quiet" type="button" disabled={busy || keyEditsRefused(scene) || !page || active === null || !isMacro || macroIndex < 0}
            onClick={() => active !== null && onWrite({ kind: 'key-reset', layer: active, row, col }, `Clear macro on ${target}`)}>Clear macro</button>
        </div>
        </div>
        </div>
      </div>
    </section>
    </Workbench>
  );
}

type StepChange = (index: number, change: Partial<StepDraft>) => void;

// Memoized: the panel re-renders on every status change of a device task, and
// the list re-renders only when the steps change.
const StepList = memo(function StepList({ steps, onChange, onRemove }: { steps: readonly StepDraft[]; onChange: StepChange; onRemove: (index: number) => void }) {
  return (
    <div className="step-list" role="group" aria-label="Macro steps">
      {steps.length === 0 && <p className="hint">No steps.</p>}
      {steps.map((step, i) => <StepRow key={i} index={i} step={step} onChange={onChange} onRemove={onRemove} />)}
    </div>
  );
});

// One compact row: key, press or release, delay before it. Each row re-renders
// only when its own step object changes.
const StepRow = memo(function StepRow({ index, step, onChange, onRemove }: { index: number; step: StepDraft; onChange: StepChange; onRemove: (index: number) => void }) {
  const n = index + 1;
  return (
    <div className="step-row">
      <span className="step-index">{n}</span>
      <select aria-label={`Step ${n} key`} value={step.key} onChange={event => onChange(index, { key: Number(event.currentTarget.value) })}>{stepKeyOptionElements}</select>
      <button type="button" className={`step-dir${step.down ? ' down' : ''}`} aria-label={`Step ${n} action: ${step.down ? 'press' : 'release'}`}
        onClick={() => onChange(index, { down: !step.down })}>{step.down ? '↓ Press' : '↑ Release'}</button>
      <label className="step-delay"><input type="number" inputMode="numeric" min={0} max={J2W68_MACRO_INTERVAL_MAX} step={1} aria-label={`Step ${n} delay before (ms)`}
        value={Number.isNaN(step.interval) ? '' : step.interval}
        onChange={event => onChange(index, { interval: event.currentTarget.value === '' ? NaN : Number(event.currentTarget.value) })} /><span>ms</span></label>
      <button type="button" className="step-remove" aria-label={`Remove step ${n}`} onClick={() => onRemove(index)}>×</button>
    </div>
  );
});
