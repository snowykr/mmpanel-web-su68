import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { FunctionControls, KeymapControls, LightingControls, PerformanceControls, sections, Select, TriggerControls, type Section } from './Controls';
import { rows } from './fixture';
import { Keyboard } from './Keyboard';
import { Onboarding, type StudioMode } from './Onboarding';
import { LiveSnapshot } from './LiveSnapshot';
import { useLiveRead } from './useLiveRead';
import { freshProfile, getTrigger, isImportedProfile, layers, presets, setTrigger, type Layer, type Profile } from './profile';
import './style.css';

const keys = rows.flat();
const firstKey = keys[0];
const defaultLegends = Object.fromEntries(keys.map(key => [key.id, key.label]));
const symbols = ['⌁', '◈', '▤', '⌘', '↯', '▱', '◎'];
type SavedPreset = { name: string; profile: Profile; caption: string };

function download(profile: Profile) {
  const blob = new Blob([JSON.stringify({ version: 2, kind: 'su68-studio-draft', profile }, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'su68-studio-draft.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function App() {
  const [mode, setMode] = useState<StudioMode | null>(null);
  return mode ? <Studio mode={mode} /> : <Onboarding onEnter={setMode} />;
}

function Studio({ mode }: { mode: StudioMode }) {
  const liveRead = useLiveRead();
  const [section, setSection] = useState<Section>('trigger');
  const [selectedId, setSelectedId] = useState(firstKey.id);
  const [layer, setLayer] = useState<Layer>('Base');
  const [profile, setProfile] = useState(freshProfile);
  const [saved, setSaved] = useState<SavedPreset[]>([]);
  const [name, setName] = useState('');
  const [status, setStatus] = useState('');
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const selectedLabel = defaultLegends[selectedId];
  const trigger = getTrigger(profile, selectedId);
  const title = sections.find(item => item.id === section)?.label;
  const presetName = name.trim();
  const duplicateName = [...presets, ...saved].some(item => item.name.toLowerCase() === presetName.toLowerCase());
  const legends = section === 'keymap' ? (layer === 'Base' ? profile.bindings.Base : { ...profile.bindings.Base, ...profile.bindings.Fn }) : undefined;
  const lighting = profile.lighting;

  function savePreset() {
    if (!presetName || duplicateName) return;
    setSaved(previous => [...previous, { name: presetName, profile: structuredClone(profile), caption: 'Session preset' }]);
    setName('');
    setStatus(`Saved ${presetName} to this session.`);
  }

  function loadPreset(preset: SavedPreset) {
    setProfile(structuredClone(preset.profile));
    setStatus(`Loaded ${preset.name} into the draft.`);
  }

  return (
    <div className="studio">
      <header className="topbar">
        <div className="brand"><span className="brand-mark" aria-hidden="true">S</span><div><b>SU68 Studio</b><small>Keyboard configurator</small></div></div>
        <div className="top-actions">{status && <span className="status" role="status">{status}</span>}<span className="badge"><i /> {mode === 'test' ? 'Test mode' : 'Device workspace'}</span><button className="quiet" type="button" onClick={() => download(profile)}>Export draft <span aria-hidden="true">↓</span></button>
          <label className="quiet" style={{ cursor: 'pointer' }}>Import draft
            <input type="file" accept="application/json" hidden onChange={async event => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              if (!file) return;
              try {
                const parsed = JSON.parse(await file.text());
                if (!isImportedProfile(parsed)) throw new Error('Not a Studio draft export');
                setProfile(parsed);
                setStatus('Draft imported in this tab. Nothing was written to the keyboard.');
              } catch (failure) {
                setStatus(`Import failed: ${failure instanceof Error ? failure.message : String(failure)}`);
              }
            }} />
          </label></div>
      </header>
      <div className="shell">
        <nav aria-label="Configuration sections" className="sidebar">
          <span className="kicker">Workspace</span>
          {sections.map((item, i) => <button key={item.id} type="button" aria-current={item.id === section ? 'page' : undefined} onClick={() => setSection(item.id)}><span aria-hidden="true">{symbols[i]}</span>{item.label}</button>)}
        </nav>
        <main>
          <div className="page-heading"><div><p className="kicker">Everglide / SU68</p><h1>{title}</h1></div><span className="layout-tag">65% · 68 keys</span></div>
          {mode === 'hid-selected' && <LiveSnapshot {...liveRead} />}
          <p className="muted">Controls below edit a separate preview draft, not the device snapshot. Changes made below are not applied to the keyboard.</p>
          <div className="workspace">
            <section className="surface board" aria-labelledby="keyboard-title">
              <div className="surface-head"><h2 id="keyboard-title">Keyboard</h2><span className="key-hint" id="key-instructions">Arrow keys to move · Enter to select</span></div>
              <Keyboard selectedId={selectedId} onSelect={setSelectedId} legends={legends} accent={lighting.color} mode={lighting.mode}
                brightness={lighting.brightness / 100} speed={4 - lighting.speed * 0.035} />
              <div className="board-foot"><span><i /> Selected key</span><kbd>{selectedLabel}</kbd>{section === 'keymap' && <span className="layer-chip">{layer} layer</span>}</div>
            </section>
            <section className="surface inspector" aria-labelledby="panel-title">
              <div className="surface-head"><h2 id="panel-title">{{ trigger: 'Key travel', lighting: 'LED effects', keymap: 'Key assignment', functions: 'Advanced actions', performance: 'Response settings', presets: 'Profile library', calibration: 'Calibration checklist' }[section]}</h2>{['trigger', 'keymap', 'functions', 'calibration'].includes(section) && <kbd>{selectedLabel}</kbd>}</div>
              <div className="panel-body">
                {section === 'trigger' && <>
                  <TriggerControls key={selectedId} trigger={trigger} onChange={change => setProfile(p => setTrigger(p, selectedId, change))} />
                  <div className="button-row"><button className="primary" type="button" onClick={() => setProfile(p => ({ ...p, trigger: { ...getTrigger(p, selectedId) }, overrides: {} }))}>Use for all keys</button>
                    <button className="quiet" type="button" disabled={!profile.overrides[selectedId]} onClick={() => setProfile(p => { const overrides = { ...p.overrides }; delete overrides[selectedId]; return { ...p, overrides }; })}>Reset key</button></div>
                </>}
                {section === 'lighting' && <LightingControls value={lighting} onChange={change => setProfile(p => ({ ...p, lighting: { ...p.lighting, ...change } }))} />}
                {section === 'performance' && <PerformanceControls value={profile.response} onChange={response => setProfile(p => ({ ...p, response }))} />}
                {section === 'keymap' && <>
                  <Select label="Layer" value={layer} onChange={setLayer}>{layers.map(value => <option key={value}>{value}</option>)}</Select>
                  <KeymapControls layer={layer} value={profile.bindings[layer][selectedId] ?? ''} onChange={assignment => setProfile(p => {
                    const entries = { ...p.bindings[layer] };
                    if (assignment) entries[selectedId] = assignment;
                    else delete entries[selectedId];
                    return { ...p, bindings: { ...p.bindings, [layer]: entries } };
                  })} />
                </>}
                {section === 'functions' && <FunctionControls key={section} id={selectedId} value={profile.functions} onChange={functions => setProfile(p => ({ ...p, functions }))} />}
                {section === 'presets' && <>
                  <ul className="preset-list">{[...presets, ...saved].map(item => <li key={item.name}><div><b>{item.name}</b><small>{item.caption}</small></div><button className="quiet" type="button" aria-label={`Load ${item.name}`} onClick={() => loadPreset(item)}>Load</button></li>)}</ul>
                  <form className="preset-form" onSubmit={event => { event.preventDefault(); savePreset(); }}><label className="field"><span>Session preset name</span><input value={name} maxLength={32} onChange={event => setName(event.currentTarget.value)} /></label><button className="primary" type="submit" disabled={!presetName || duplicateName}>Save preset</button></form>
                  {presetName && duplicateName && <small className="muted">That name is already in use.</small>}
                  <p className="status" role="status">{status}</p>
                </>}
                {section === 'calibration' && <>
                  <p className="muted">Sensor calibration is not available in Preview. This checklist tracks manual key checks only.</p>
                  <progress aria-label="Keys checked" max={keys.length} value={checked.size} />
                  <p className="count" role="status">{checked.size} / {keys.length} checked</p>
                  <div className="button-row"><button className="primary" type="button" onClick={() => setChecked(previous => { const next = new Set(previous); if (next.has(selectedId)) next.delete(selectedId); else next.add(selectedId); return next; })}>{checked.has(selectedId) ? 'Unmark key' : 'Mark key checked'}</button><button className="quiet" type="button" disabled={!checked.size} onClick={() => setChecked(new Set())}>Clear checklist</button></div>
                </>}
              </div>
            </section>
          </div>
        </main>
      </div>
    </div>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing configurator root');
createRoot(root).render(<App />);
