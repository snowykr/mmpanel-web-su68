import { useState, type ReactNode } from 'react';
import { rows } from './fixture';
import { dksPhases, lightingModes, responseModes, socdModes, travel, normalizeTravel, type Layer, type Profile, type Trigger } from './profile';

const keys = rows.flat();
export const actions = [...new Set([...keys.map(key => key.label), ...Array.from({ length: 12 }, (_, i) => `F${i + 1}`), 'Volume up', 'Volume down', 'Mute', 'Play / Pause', 'Next track', 'Previous track', 'No action'])];
export const sections = [
  { id: 'trigger', label: 'Triggers' }, { id: 'lighting', label: 'Lighting' },
  { id: 'keymap', label: 'Keymap' }, { id: 'functions', label: 'Functions' },
  { id: 'performance', label: 'Performance' }, { id: 'presets', label: 'Presets' },
  { id: 'calibration', label: 'Calibration' },
] as const;
export type Section = typeof sections[number]['id'];

export function Range({ label, value, max, suffix = '', disabled, onChange }: {
  label: string; value: number; max: number; suffix?: string; disabled?: boolean; onChange: (value: number) => void;
}) {
  return <label className="field range"><span>{label}<output>{value}{suffix}</output></span>
    <input aria-label={label} type="range" min={0} max={max} value={value} disabled={disabled} onChange={e => onChange(e.currentTarget.valueAsNumber)} />
  </label>;
}

export function Select<T extends string>({ label, value, onChange, children }: {
  label: string; value: T; onChange: (value: T) => void; children: ReactNode;
}) {
  return <label className="field"><span>{label}</span><select value={value} onChange={e => onChange(e.currentTarget.value as T)}>{children}</select></label>;
}

export function Options({ values }: { values: readonly string[] }) {
  return <>{values.map(value => <option key={value}>{value}</option>)}</>;
}

function TravelField({ label, value, disabled, onChange }: {
  label: string; value: number; disabled?: boolean; onChange: (mm: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  function commit(value: number) {
    const normalized = normalizeTravel(value);
    if (normalized !== undefined) onChange(normalized);
  }
  return <div className="field travel-field">
    <div className="travel-title"><span>{label}</span><label className="travel-number">
      <input type="number" inputMode="decimal" aria-label={`${label} (mm)`} {...travel} disabled={disabled}
        value={draft ?? value.toFixed(3)} onChange={e => setDraft(e.currentTarget.value)}
        onBlur={e => { if (draft !== null) commit(e.currentTarget.valueAsNumber); setDraft(null); }}
        onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
      <span aria-hidden="true">mm</span>
    </label></div>
    <input type="range" aria-label={label} aria-valuetext={`${value.toFixed(3)} mm`} {...travel} value={value}
      disabled={disabled} onChange={e => commit(e.currentTarget.valueAsNumber)} />
  </div>;
}

export function TriggerControls({ trigger, onChange }: { trigger: Trigger; onChange: (change: Partial<Trigger>) => void }) {
  return <>
    <TravelField label="Actuation point" value={trigger.actuationMm} onChange={actuationMm => onChange({ actuationMm })} />
    <button className="switch-row" type="button" role="switch" aria-checked={trigger.enabled} onClick={() => onChange({ enabled: !trigger.enabled })}>
      <span>Rapid trigger</span><span className="switch-track" aria-hidden="true" />
    </button>
    <TravelField label="Press sensitivity" value={trigger.pressMm} disabled={!trigger.enabled} onChange={pressMm => onChange({ pressMm })} />
    <TravelField label="Release sensitivity" value={trigger.releaseMm} disabled={!trigger.enabled} onChange={releaseMm => onChange({ releaseMm })} />
  </>;
}

export function LightingControls({ value, onChange }: { value: Profile['lighting']; onChange: (changes: Partial<Profile['lighting']>) => void }) {
  return <>
    <Select label="Effect" value={value.mode} onChange={mode => onChange({ mode })}>{lightingModes.map(mode => <option value={mode} key={mode}>{mode[0].toUpperCase() + mode.slice(1)}</option>)}</Select>
    <label className="field color"><span>Color</span><input aria-label="Color" type="color" value={value.color} disabled={value.mode === 'off' || value.mode === 'spectrum'} onChange={e => onChange({ color: e.currentTarget.value })} /></label>
    <Range label="Brightness" value={value.brightness} max={100} suffix="%" disabled={value.mode === 'off'} onChange={brightness => onChange({ brightness })} />
    <Range label="Animation speed" value={value.speed} max={100} suffix="%" disabled={value.mode !== 'pulse' && value.mode !== 'spectrum'} onChange={speed => onChange({ speed })} />
  </>;
}

export function PerformanceControls({ value, onChange }: { value: Profile['response']; onChange: (mode: Profile['response']) => void }) {
  return <fieldset className="radio-list"><legend>Response mode</legend>
    {responseModes.map((mode, i) => <label key={mode}><input type="radio" name="response" checked={value === mode} onChange={() => onChange(mode)} /><span>{mode}<small>{['General use', 'Latency priority', 'Precision priority'][i]}</small></span></label>)}
  </fieldset>;
}

export function KeymapControls({ layer, value, onChange }: { layer: Layer; value: string; onChange: (binding: string) => void }) {
  return <Select label={`${layer} assignment`} value={value} onChange={onChange}>
    <option value="">{layer === 'Base' ? 'Default key' : 'Inherit base layer'}</option><Options values={actions} />
  </Select>;
}

export function FunctionControls({ id, value, onChange }: { id: string; value: Profile['functions']; onChange: (value: Profile['functions']) => void }) {
  const { socd, dks, macros } = value;
  const sequence = macros[id] ?? [];
  function changeMacro(steps: typeof sequence) {
    const updated = { ...macros, [id]: steps };
    if (!steps.length) delete updated[id];
    onChange({ ...value, macros: updated });
  }
  return <>
    <details open><summary>SOCD</summary><div className="detail-body">
      <Select label="Opposite direction handling" value={socd.mode} onChange={mode => onChange({ ...value, socd: { ...socd, mode } })}><Options values={socdModes} /></Select>
      {socd.mode !== 'Off' && <div className="two-up">{(['first', 'second'] as const).map((slot, i) => <Select label={`Key ${i + 1}`} key={slot} value={socd[slot]} onChange={key => onChange({ ...value, socd: { ...socd, [slot]: key } })}>
        {keys.map(key => <option key={key.id} value={key.id} disabled={key.id === socd[slot === 'first' ? 'second' : 'first']}>{key.label}</option>)}
      </Select>)}</div>}
    </div></details>
    <details><summary>Dynamic keystrokes</summary><div className="detail-body two-up">
      {dksPhases.map(phase => <Select label={phase} key={phase} value={dks[id]?.[phase] ?? ''} onChange={action => onChange({ ...value, dks: { ...dks, [id]: { ...dks[id], [phase]: action } } })}>
        <option value="">Unassigned</option><Options values={actions} />
      </Select>)}
    </div></details>
    <details><summary>Macro sequence</summary><div className="detail-body">
      {sequence.map((step, i) => <div key={i} className="macro-step">
        <Select label={`Action ${i + 1}`} value={step.action} onChange={action => changeMacro(sequence.map((entry, j) => i === j ? { ...entry, action } : entry))}><Options values={actions} /></Select>
        <label className="field"><span>Delay (ms)</span><input type="number" min={0} max={5000} value={step.delay} onChange={event => { const delay = Math.min(5000, Math.max(0, event.currentTarget.valueAsNumber || 0)); changeMacro(sequence.map((entry, j) => i === j ? { ...entry, delay } : entry)); }} /></label>
        <button type="button" className="quiet" onClick={() => changeMacro(sequence.filter((_, j) => j !== i))}>Remove {i + 1}</button>
      </div>)}
      <button type="button" className="quiet" onClick={() => changeMacro([...sequence, { action: 'Space', delay: 0 }])}>Add action</button>
    </div></details>
  </>;
}
