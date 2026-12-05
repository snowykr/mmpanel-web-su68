import { memo, useCallback, useMemo } from 'react';
import { su68Matrix } from '../su68Matrix';
import { J2W68_MACRO_INTERVAL_MAX, J2W68_MACRO_MAX_STEPS, decodeJ2w68KeyRecord } from '../../../tools/j2w68_protocol';
import { isJ2w68KeyRecordDefault, isJ2w68KeyRecordMacro, isJ2w68KeyRecordResettable } from '../../../tools/j2w68_expect';
import { validateJ2w68MacroSteps } from '../../../tools/j2w68_transaction';
import type { J2w68MacroStep } from '../../../tools/j2w68_frames';
import { Hint, NumberField, SelectField, keyLabel, valid } from '../ui';
import { activeLayerOf, programmingKeys, type WriteProps } from './types';
import { keyIndexOf, macroKeyOptions, macroKeys, modeNames } from './keymapShared';

// Macros: one keyboard macro on the selected key of the active Programming layer.

// Mouse-button steps (type 1) use negative step keys.
const mouseStepButtons: Readonly<Record<number, 1 | 2 | 4>> = { [-1]: 1, [-2]: 2, [-3]: 4 };
const mouseStepNames: Readonly<Record<number, string>> = { 1: 'Mouse left button', 2: 'Mouse right button', 4: 'Mouse middle button' };
const stepKeyOptions = [...macroKeyOptions, ...[-1, -2, -3].map(key => [key, mouseStepNames[mouseStepButtons[key]]] as const)];
// The step rows share one set of option elements: with 300 rows the editor
// holds about 21,000 options, which must not be rebuilt on every render.
const stepKeyOptionElements = stepKeyOptions.map(([option, text]) => <option key={option} value={option}>{text}</option>);
const stepActionOptionElements = [<option key={1} value={1}>Press</option>, <option key={0} value={0}>Release</option>];
const indexA = Math.max(0, keyIndexOf(2, 1));
export type StepDraft = { key: number; down: boolean; interval: number };
export type Playback = 'once' | 'repeat' | 'hold' | 'both';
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

export function KeymapMacros({ busy, debug, scene, macroSteps, onWrite, position, draft, setDraft }: WriteProps & {
  position: number; draft: MacroDraft; setDraft: (update: (draft: MacroDraft) => MacroDraft) => void;
}) {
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
  return (
    <section className="card inspector" aria-label="Macro">
      <div className="card-head">
        <h3>Macro on {target}{active !== null ? ` · Layer ${active + 1}` : ''}</h3>
      </div>
      <div className="card-body">
        {macroIndex < 0 && <p className="status" role="status">Fn cannot hold a macro. Pick another key.</p>}
        <p className="hint" role="status">{active === null || !page ? 'Read the layers to set a macro.'
          : `${target} on layer ${active + 1}: ${isMacro ? `macro with ${record!.prog.step} step(s)${debug ? `, is_roll ${record!.prog.isRoll}, is_combo ${record!.prog.isCombo}, repeat gap ${record!.prog.rollDelay}` : ''}`
            : isDefault ? 'default' : `${modeNames[record!.mode] ?? `mode ${record!.mode}`} (a macro replaces it)`}.${
            isMacro ? known ? ` Steps written in this session: ${describeSteps(known)}.` : entry === 'unconfirmed'
              ? ' A macro write on this key was not confirmed; its steps are unknown.' : ' Its steps are not known to this session.' : ''}`}</p>
        <StepList steps={steps} onChange={update} />
        <div className="button-row">
          <button className="quiet" type="button" disabled={steps.length >= J2W68_MACRO_MAX_STEPS} onClick={addStep}>Add step</button>
          <button className="quiet" type="button" disabled={steps.length <= 1} onClick={() => setSteps(list => list.slice(0, -1))}>Remove last step</button>
          {known && <button className="quiet" type="button" onClick={() => setSteps(() => known.map(fromStep))}>Load the steps written in this session</button>}
          <Hint>{steps.length} of {J2W68_MACRO_MAX_STEPS} steps. Release every pressed key in a later step.</Hint>
        </div>
        {stepsError && <p className="status" role="status">Steps not valid: {stepsError}.</p>}
        <div className="field-grid">
          <SelectField label="Playback" value={playbackOrder.indexOf(playback)} options={playbackOptions} onChange={value => setDraft(old => ({ ...old, playback: playbackOrder[value] }))} />
          <NumberField label="Repeat gap (ms, 1–6000)" value={rollDelay} min={1} max={J2W68_MACRO_INTERVAL_MAX} onChange={value => setDraft(old => ({ ...old, rollDelay: value }))} />
        </div>
        <div className="button-row">
          <button className="primary" type="button" disabled={busy || !page || !request || record?.locked !== 0 || !(isDefault || isMacro || (page && isJ2w68KeyRecordResettable(page, row, col))) || stepsError !== '' || !delayValid}
            onClick={() => request && onWrite(request, `Macro on ${target}`)}>Set macro</button>
          <button className="quiet" type="button" disabled={busy || !page || active === null || !isMacro || macroIndex < 0}
            onClick={() => active !== null && onWrite({ kind: 'key-reset', layer: active, row, col }, `Clear macro on ${target}`)}>Clear macro</button>
          {record && record.locked !== 0 && <Hint>Unlock the key first.</Hint>}
        </div>
        {steps.length > 100 && <Hint>Long macros take a while to send (about 25 s for 300 steps). Keep the page open until the result appears.</Hint>}
      </div>
    </section>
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
