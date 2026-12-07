import { useState } from 'react';
import { FunctionControls, KeymapControls, LightingControls, PerformanceControls, Select, TriggerControls } from './Controls';
import { rows } from './fixture';
import { Keyboard } from './Keyboard';
import { Shell, StatusItem, sectionList, type SectionId } from './Shell';
import { freshProfile, getTrigger, isImportedProfile, layers, presets, setTrigger, type Layer, type Profile } from './profile';

const layerOptions = layers.map(value => ({ value, label: value }));

// Test mode: an offline draft with no keyboard. Nothing here is sent anywhere.

const keys = rows.flat();
const firstKey = keys[0];
const defaultLegends = Object.fromEntries(keys.map(key => [key.id, key.label]));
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

export function DraftStudio() {
  const [section, setSection] = useState<SectionId>('travel');
  const [selectedId, setSelectedId] = useState(firstKey.id);
  const [layer, setLayer] = useState<Layer>('Base');
  const [profile, setProfile] = useState(freshProfile);
  const [saved, setSaved] = useState<SavedPreset[]>([]);
  const [name, setName] = useState('');
  const [status, setStatus] = useState('');
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const selectedLabel = defaultLegends[selectedId];
  const trigger = getTrigger(profile, selectedId);
  const presetName = name.trim();
  const duplicateName = [...presets, ...saved].some(item => item.name.toLowerCase() === presetName.toLowerCase());
  const legends = section === 'keymap' ? (layer === 'Base' ? profile.bindings.Base : { ...profile.bindings.Base, ...profile.bindings.Fn }) : undefined;
  const lighting = profile.lighting;
  const withBoard = section === 'travel' || section === 'keymap' || section === 'lighting' || section === 'calibration';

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
    <Shell title={sectionList.find(item => item.id === section)?.label ?? ''} section={section} onSection={setSection}
      sections={['travel', 'keymap', 'lighting', 'device', 'profiles', 'calibration']}
      status={<StatusItem label="SU68" value="Test mode: offline draft" tone="test" />}
      actions={null}
      notices={status ? <p className="notice" role="status">{status}</p> : null}>
      <div className="section-body">
        {withBoard && <div className="board-stage-wrap">
          <Keyboard selectedId={selectedId} onSelect={setSelectedId} legends={legends} accent={lighting.color} mode={lighting.mode}
            brightness={lighting.brightness / 100} speed={4 - lighting.speed * 0.035} />
          <p className="hint" id="key-instructions">Arrow keys move · Enter selects · Selected: <kbd>{selectedLabel}</kbd></p>
        </div>}
        <section className="card inspector" aria-label="Draft settings">
          <div className="card-body">
            {section === 'travel' && <>
              <TriggerControls key={selectedId} trigger={trigger} onChange={change => setProfile(p => setTrigger(p, selectedId, change))} />
              <div className="button-row"><button className="primary" type="button" onClick={() => setProfile(p => ({ ...p, trigger: { ...getTrigger(p, selectedId) }, overrides: {} }))}>Use for all keys</button>
                <button className="quiet" type="button" disabled={!profile.overrides[selectedId]} onClick={() => setProfile(p => { const overrides = { ...p.overrides }; delete overrides[selectedId]; return { ...p, overrides }; })}>Reset key</button></div>
            </>}
            {section === 'lighting' && <LightingControls value={lighting} onChange={change => setProfile(p => ({ ...p, lighting: { ...p.lighting, ...change } }))} />}
            {section === 'device' && <PerformanceControls value={profile.response} onChange={response => setProfile(p => ({ ...p, response }))} />}
            {section === 'keymap' && <>
              <Select label="Layer" value={layer} options={layerOptions} onChange={setLayer} />
              <KeymapControls layer={layer} value={profile.bindings[layer][selectedId] ?? ''} onChange={assignment => setProfile(p => {
                const entries = { ...p.bindings[layer] };
                if (assignment) entries[selectedId] = assignment;
                else delete entries[selectedId];
                return { ...p, bindings: { ...p.bindings, [layer]: entries } };
              })} />
              <FunctionControls key={section} id={selectedId} value={profile.functions} onChange={functions => setProfile(p => ({ ...p, functions }))} />
            </>}
            {section === 'profiles' && <>
              <ul className="preset-list">{[...presets, ...saved].map(item => <li key={item.name}><div><b>{item.name}</b><small>{item.caption}</small></div><button className="quiet" type="button" aria-label={`Load ${item.name}`} onClick={() => loadPreset(item)}>Load</button></li>)}</ul>
              <form className="preset-form" onSubmit={event => { event.preventDefault(); savePreset(); }}><label className="field"><span>Session preset name</span><input value={name} maxLength={32} onChange={event => setName(event.currentTarget.value)} /></label><button className="primary" type="submit" disabled={!presetName || duplicateName}>Save preset</button></form>
              {presetName && duplicateName && <small className="hint">That name is already in use.</small>}
              <div className="button-row">
                <button className="quiet" type="button" onClick={() => download(profile)}>Export draft</button>
                <label className="quiet file-button">Import draft
                  <input type="file" accept="application/json" hidden onChange={async event => {
                    const file = event.currentTarget.files?.[0];
                    event.currentTarget.value = '';
                    if (!file) return;
                    try {
                      const parsed = JSON.parse(await file.text());
                      if (!isImportedProfile(parsed)) throw new Error('Not a Studio draft export');
                      setProfile(parsed);
                      setStatus('Draft imported. Nothing was written to the keyboard.');
                    } catch (failure) {
                      setStatus(`Import failed: ${failure instanceof Error ? failure.message : String(failure)}`);
                    }
                  }} />
                </label>
              </div>
            </>}
            {section === 'calibration' && <>
              <section className="card" aria-label="Calibration"><div className="card-body"><p>Calibration runs on a connected keyboard: connect it and open Calibration there.</p></div></section>
              <p className="hint">Manual key checklist for this session.</p>
              <progress aria-label="Keys checked" max={keys.length} value={checked.size} />
              <p className="count" role="status">{checked.size} / {keys.length} checked</p>
              <div className="button-row"><button className="primary" type="button" onClick={() => setChecked(previous => { const next = new Set(previous); if (next.has(selectedId)) next.delete(selectedId); else next.add(selectedId); return next; })}>{checked.has(selectedId) ? 'Unmark key' : 'Mark key checked'}</button><button className="quiet" type="button" disabled={!checked.size} onClick={() => setChecked(new Set())}>Clear checklist</button></div>
            </>}
          </div>
        </section>
      </div>
    </Shell>
  );
}
