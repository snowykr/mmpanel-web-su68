import { useId, useState } from 'react';
import {
  backlightModeOnlyPresets, mixCircleModeOnlyModes, offeredMixCircleModes, pickedOrDevice, shownBacklightPreset, shownMixCircleMode, type DevicePick,
} from '../liveState';
import { lightEffects } from '../../../protocol/encode_j2w68_remap';
import {
  J2W68_LIGHT_CFG_FIELDS, J2W68_MB_LIGHTS, J2W68_MB_MODE, J2W68_MC_LIGHTS, decodeJ2w68MixButtom, decodeJ2w68MixCircle, type J2w68LightCfgField,
} from '../../../protocol/j2w68_protocol';
import { J2W68_MB_STORED_FIELDS, J2W68_MC_STORED_FIELDS } from '../../../protocol/j2w68_expect';
import { J2W68_LIGHT_SWITCH_FIELDS } from '../../../protocol/j2w68_transaction';
import { ColourInput, Hint, NumberField, RefreshButton, SelectField, TabPanel, Tabs, valid } from '../ui';
import type { WriteProps } from './types';
import { PerKeyColours, PressEffects, usePerKeyState } from './LightingPerKey';
import { LightNumber, LightSwitch, lightLabels } from './lightingShared';

// Lighting, by stock zone. Stock MMPanel names the LIGHT_CFG switches Back Light
// (buttom_actived), Under Light (circle_actived), Single Light (top_actived,
// which shows the per-key MixTop colours) and Enter Light (enter_actived, which
// enables the per-key MixEnter press effects on every key, not an Enter-key LED).

// NONE, Associate and DARK have no stock effect name in lightEffects and no record.
const modeOnlyPresetLabels: Record<number, string> = {
  [J2W68_MB_MODE.NONE]: 'None', [J2W68_MB_MODE.ASSOCIATE]: 'Associate', [J2W68_MB_MODE.DARK]: 'Dark',
};
export const presetLabel = (mode: number) => lightEffects.find(effect => effect.index === mode)?.label ?? modeOnlyPresetLabels[mode] ?? `Preset ${mode}`;
const mcLabels: Record<string, string> = {
  breath: 'Breath', gradient: 'Gradient', stream: 'Stream', star: 'Star', apmGradient: 'APM gradient', apmStream: 'APM stream',
  normally: 'Static', blink: 'Blink', apmReptile: 'APM reptile', timer: 'Timer', bump: 'Bump', lazer: 'Laser', horse: 'Horse',
};
const mixCircleLabel = (mode: number) => {
  if (mixCircleModeOnlyModes.includes(mode)) return `Mode ${mode}`;
  const name = J2W68_MC_LIGHTS.find(entry => entry.mode === mode)?.name ?? '';
  return mcLabels[name] ?? name;
};

type LightingTab = 'backlight' | 'underglow' | 'perKey' | 'press' | 'raw';

export function Lighting(props: WriteProps) {
  const { busy, debug, onReadScene, scene } = props;
  const [tab, setTab] = useState<LightingTab>('backlight');
  const tabs = useId();
  // The per-key key, colours and checked keys are shared by the two per-key tabs.
  const perKey = usePerKeyState();
  const shownTab = tab === 'raw' && !debug ? 'backlight' : tab;
  const perKeyTab = shownTab === 'perKey' || shownTab === 'press';
  return (
    <div className="section-body">
      <div className="section-toolbar">
        <Tabs id={tabs} label="Lighting zone" value={shownTab} onChange={setTab} options={[
          { id: 'backlight', label: 'Backlight' }, { id: 'underglow', label: 'Underglow' },
          { id: 'perKey', label: <>Per-key colours <span className="tab-sub">(Single Light)</span></> },
          { id: 'press', label: <>Press effects <span className="tab-sub">(Enter Light)</span></> },
          { id: 'raw', label: 'Raw fields', hidden: !debug },
        ]} />
        <span className="toolbar-spacer" />
        {perKeyTab
          ? scene?.images.mt && scene?.images.me
            ? <RefreshButton label="Read per-key lighting" disabled={busy} onClick={() => onReadScene(['mt', 'me', 'light'])} />
            : <button className="primary" type="button" disabled={busy} onClick={() => onReadScene(['mt', 'me', 'light'])}>Read per-key lighting</button>
          : scene?.images.light && scene?.images.mb && scene?.images.mc
            ? <RefreshButton label="Read lighting" disabled={busy} onClick={() => onReadScene(['light', 'mb', 'mc'])} />
            : <button className="primary" type="button" disabled={busy} onClick={() => onReadScene(['light', 'mb', 'mc'])}>Read lighting</button>}
      </div>
      <TabPanel tabs={tabs} value={shownTab}>
      {shownTab === 'backlight' && <Backlight {...props} />}
      {shownTab === 'underglow' && <Underglow {...props} />}
      {shownTab === 'perKey' && <PerKeyColours {...props} state={perKey} />}
      {shownTab === 'press' && <PressEffects {...props} state={perKey} />}
      {shownTab === 'raw' && <RawLightFields {...props} />}
      </TabPanel>
    </div>
  );
}

function Backlight({ busy, debug, scene, onWrite }: WriteProps) {
  const light = scene?.images.light;
  const mb = scene?.images.mb;
  // A choice holds only on the image it was made on.
  const [presetPick, setPresetPick] = useState<DevicePick>(null);
  const preset = shownBacklightPreset(presetPick, mb);
  const [presetDraft, setPresetDraft] = useState<{ preset: number; page?: Uint8Array; values: Record<string, number> }>({ preset: NaN, values: {} });
  const [eq, setEq] = useState({ mode: NaN, backMode: NaN, backSpeed: NaN, specStyle: NaN, mainGain: 70, gains: [0, 0, 0, 0, 0, 0] });

  const mbDecoded = mb ? decodeJ2w68MixButtom(mb) : null;
  const lightRecord = mbDecoded?.lights.find(entry => entry.mode === preset);
  const stored = lightRecord ? J2W68_MB_STORED_FIELDS[lightRecord.name] : [];
  if (presetDraft.preset !== preset || presetDraft.page !== mb) setPresetDraft({ preset, page: mb, values: {} });
  const presetValue = (name: string) => presetDraft.values[name] ?? (lightRecord ? (lightRecord as unknown as Record<string, number>)[name] : NaN);
  const presetInputs = [
    ...(stored.includes('dir') ? [['dir', 'Direction', 255]] as const : []),
    ...(stored.includes('isCustomRgb') ? [['isCustomRgb', 'Custom colour (0/1)', 1]] as const : []),
    ...(stored.includes('rgb') ? [['r', 'Red', 255], ['g', 'Green', 255], ['b', 'Blue', 255]] as const : []),
    ...(stored.includes('speed1') ? [['speed1', 'Speed', 65535]] as const : []),
  ];
  const presetValid = presetInputs.every(([name, , max]) => valid(presetValue(name), 0, max));
  const setPresetValues = (values: Record<string, number>) => setPresetDraft({ ...presetDraft, values: { ...presetDraft.values, ...values } });
  const isEq = preset === J2W68_MB_MODE.EQ;
  const eqValue = (name: 'mode' | 'backMode' | 'backSpeed' | 'specStyle') => !Number.isNaN(eq[name]) ? eq[name]
    : mbDecoded ? { mode: mbDecoded.eq.mode, backMode: mbDecoded.eq.backMode, backSpeed: mbDecoded.eq.backSpeed, specStyle: mbDecoded.eq.specStyle }[name] : NaN;
  const eqValid = valid(eqValue('mode'), 0, 255) && valid(eqValue('backMode'), 0, 255) && valid(eqValue('backSpeed'), 0, 65535) &&
    valid(eqValue('specStyle'), 0, 65535) && valid(eq.mainGain, 0, 255) && eq.gains.every(gain => valid(gain, 0, 255));
  const presetModeOnly = backlightModeOnlyPresets.includes(preset);
  const presetModes = [J2W68_MB_MODE.EQ, ...J2W68_MB_LIGHTS.map(({ mode }) => mode), ...backlightModeOnlyPresets];

  return (
    <>
      <section className="card" aria-label="Backlight switch">
        <div className="card-body row-wrap zone-row">
          {light ? <LightSwitch field="buttomActived" busy={busy} light={light} onWrite={onWrite} /> : <p className="hint" role="status">Read the lighting to show the backlight.</p>}
          {light && <LightNumber field="swBright" busy={busy} light={light} onWrite={onWrite} />}
        </div>
      </section>
      <section className="card" aria-label="Backlight presets">
        <div className="card-head">
          <h3>Preset</h3>
          {mbDecoded && <span className="pill" role="status">Active: {presetLabel(mbDecoded.mode)}</span>}
        </div>
        <div className="card-body preset-split">
          <div className="preset-grid" role="group" aria-label="Backlight preset">
            {presetModes.map(mode => (
              <button key={mode} type="button" className="preset-card" aria-label={presetLabel(mode)} aria-pressed={mode === preset} disabled={!mb}
                onClick={() => setPresetPick({ page: mb, value: mode })}>
                <span>{presetLabel(mode)}</span>
                {mbDecoded?.mode === mode && <span className="tab-marker">Active</span>}
                {mode === J2W68_MB_MODE.EQ && <small>No readback</small>}
              </button>
            ))}
          </div>
          {mb && <div className="preset-detail">
            <h4>{presetLabel(preset)}{mbDecoded?.mode === preset ? ' (active)' : ''}</h4>
            {!isEq && <>
              {presetModeOnly && <Hint>This preset has no settings of its own.</Hint>}
              <div className="field-grid">
                {stored.includes('rgb') && <ColourInput label="Colour" r={presetValue('r')} g={presetValue('g')} b={presetValue('b')} disabled={!mb}
                  onChange={setPresetValues} />}
                {stored.includes('isCustomRgb') && <label className="check"><input type="checkbox" checked={presetValue('isCustomRgb') === 1} disabled={!mb}
                  onChange={event => setPresetValues({ isCustomRgb: event.currentTarget.checked ? 1 : 0 })} /> Use the custom colour</label>}
                {presetInputs.filter(([name]) => debug || name === 'dir' || name === 'speed1').map(([name, label, max]) =>
                  <NumberField key={name} label={label} value={presetValue(name)} min={0} max={max} disabled={!mb} onChange={value => setPresetValues({ [name]: value })} />)}
              </div>
              <div className="button-row">
                <button className="primary" type="button" disabled={busy || !mb || !presetValid}
                  onClick={() => onWrite({ kind: 'mb', mode: preset, patch: Object.fromEntries(presetInputs.map(([name]) => [name, presetValue(name)])) },
                    `Backlight preset ${presetLabel(preset)}`)}>Apply preset</button>
                {!presetValid && <Hint>Enter a valid value in every field.</Hint>}
              </div>
            </>}
            {isEq && <>
              <Hint>EQ settings can be sent but the keyboard cannot report the gains back.</Hint>
              <div className="field-grid">
                <NumberField label="EQ mode" value={eqValue('mode')} min={0} max={255} disabled={!mb} onChange={mode => setEq({ ...eq, mode })} />
                <NumberField label="EQ back mode" value={eqValue('backMode')} min={0} max={255} disabled={!mb} onChange={backMode => setEq({ ...eq, backMode })} />
                <NumberField label="EQ back speed" value={eqValue('backSpeed')} min={0} max={65535} disabled={!mb} onChange={backSpeed => setEq({ ...eq, backSpeed })} />
                <NumberField label="EQ spectrum style" value={eqValue('specStyle')} min={0} max={65535} disabled={!mb} onChange={specStyle => setEq({ ...eq, specStyle })} />
                <NumberField label="EQ main gain (not readable)" value={eq.mainGain} min={0} max={255} disabled={!mb} onChange={mainGain => setEq({ ...eq, mainGain })} />
                {eq.gains.map((gain, i) => <NumberField key={i} label={`EQ gain ${i + 1} (not readable)`} value={gain} min={0} max={255} disabled={!mb}
                  onChange={value => setEq({ ...eq, gains: eq.gains.map((old, j) => j === i ? value : old) })} />)}
              </div>
              <div className="button-row">
                <button className="primary" type="button" disabled={busy || !mb || !eqValid}
                  onClick={() => onWrite({ kind: 'mb-eq', mode: eqValue('mode'), backMode: eqValue('backMode'), backSpeed: eqValue('backSpeed'),
                    specStyle: eqValue('specStyle'), mainGain: eq.mainGain, specGains: eq.gains }, 'EQ')}>Send EQ</button>
                <Hint>Sent, not verifiable: only the preset and the four EQ settings are checked.</Hint>
              </div>
            </>}
          </div>}
        </div>
      </section>
    </>
  );
}

function Underglow({ busy, debug, scene, onWrite }: WriteProps) {
  const light = scene?.images.light;
  const mc = scene?.images.mc;
  const [mcPick, setMcPick] = useState<DevicePick>(null);
  const mcMode = shownMixCircleMode(mcPick, mc);
  const [mcDraft, setMcDraft] = useState<{ mode: number; page?: Uint8Array; values: Record<string, number> }>({ mode: NaN, values: {} });
  const mcDecoded = mc ? decodeJ2w68MixCircle(mc) : null;
  const mcRecord = mcDecoded?.lights.find(entry => entry.mode === mcMode);
  const mcStored = mcRecord ? J2W68_MC_STORED_FIELDS[mcRecord.name] ?? [] : [];
  if (mcDraft.mode !== mcMode || mcDraft.page !== mc) setMcDraft({ mode: mcMode, page: mc, values: {} });
  const mcValue = (name: string) => mcDraft.values[name] ?? (mcRecord ? (mcRecord as unknown as Record<string, number>)[name] : NaN);
  const mcInputs = [
    ...(mcStored.includes('isCustomRgb') ? [['isCustomRgb', 'Custom colour (0/1)', 1]] as const : []),
    ...(mcStored.includes('rgb') ? [['r', 'Red', 255], ['g', 'Green', 255], ['b', 'Blue', 255]] as const : []),
    ...(mcStored.includes('speed1') ? [['speed1', 'Speed', 65535]] as const : []),
  ];
  const mcValid = mcInputs.every(([name, , max]) => valid(mcValue(name), 0, max));
  const mcModeOnly = mixCircleModeOnlyModes.includes(mcMode);
  const setMcValues = (values: Record<string, number>) => setMcDraft({ ...mcDraft, values: { ...mcDraft.values, ...values } });
  return (
    <>
      <section className="card" aria-label="Underglow switch">
        <div className="card-body row-wrap zone-row">
          {light ? <LightSwitch field="circleActived" busy={busy} light={light} onWrite={onWrite} hint="Turning Back Light off also darkens the underglow." />
            : <p className="hint" role="status">Read the lighting to show the underglow.</p>}
          {light && <LightNumber field="circleBright" busy={busy} light={light} onWrite={onWrite} />}
          {light && <LightSwitch field="circleSync" busy={busy} light={light} onWrite={onWrite} />}
        </div>
      </section>
      <section className="card" aria-label="Underglow modes">
        <div className="card-head">
          <h3>Mode</h3>
          {mcDecoded && <span className="pill" role="status">Active: {mixCircleLabel(mcDecoded.mode)}</span>}
        </div>
        <div className="card-body preset-split">
          <div className="preset-grid" role="group" aria-label="Underglow mode">
            {offeredMixCircleModes.filter(mode => debug || !mixCircleModeOnlyModes.includes(mode) || mode === mcDecoded?.mode).map(mode => (
              <button key={mode} type="button" className="preset-card" aria-label={mixCircleLabel(mode)} aria-pressed={mode === mcMode} disabled={!mc}
                onClick={() => setMcPick({ page: mc, value: mode })}>
                <span>{mixCircleLabel(mode)}</span>
                {mcDecoded?.mode === mode && <span className="tab-marker">Active</span>}
              </button>
            ))}
          </div>
          {mc && <div className="preset-detail">
            <h4>{mixCircleLabel(mcMode)}{mcDecoded?.mode === mcMode ? ' (active)' : ''}</h4>
            {mcModeOnly && <Hint>This mode has no settings of its own.</Hint>}
            <div className="field-grid">
              {mcStored.includes('rgb') && <ColourInput label="Colour" r={mcValue('r')} g={mcValue('g')} b={mcValue('b')} disabled={!mc} onChange={setMcValues} />}
              {mcStored.includes('isCustomRgb') && <label className="check"><input type="checkbox" checked={mcValue('isCustomRgb') === 1} disabled={!mc}
                onChange={event => setMcValues({ isCustomRgb: event.currentTarget.checked ? 1 : 0 })} /> Use the custom colour</label>}
              {mcInputs.filter(([name]) => debug || name === 'speed1').map(([name, label, max]) =>
                <NumberField key={name} label={label} value={mcValue(name)} min={0} max={max} disabled={!mc} onChange={value => setMcValues({ [name]: value })} />)}
            </div>
            <div className="button-row">
              <button className="primary" type="button" disabled={busy || !mc || !mcValid}
                onClick={() => onWrite({ kind: 'mc', mode: mcMode, patch: Object.fromEntries(mcInputs.map(([name]) => [name, mcValue(name)])) },
                  `Underglow ${mixCircleLabel(mcMode)}`)}>Apply mode</button>
              {!mcValid && <Hint>Enter a valid value in every field.</Hint>}
            </div>
          </div>}
        </div>
      </section>
    </>
  );
}

// Debug: any of the 18 LIGHT_CFG fields as a raw value.
function RawLightFields({ busy, scene, onWrite }: WriteProps) {
  const light = scene?.images.light;
  const [field, setField] = useState<J2w68LightCfgField>('swBright');
  const [fieldPick, setFieldPick] = useState<DevicePick>(null);
  // A switch field takes 0/1 normally; "raw value" allows 0–255.
  const [rawSwitch, setRawSwitch] = useState(false);
  const fieldIndex = J2W68_LIGHT_CFG_FIELDS.indexOf(field);
  const isSwitch = (J2W68_LIGHT_SWITCH_FIELDS as readonly string[]).includes(field);
  const fieldMax = isSwitch && !rawSwitch ? 1 : 255;
  const currentFieldValue = light ? light[fieldIndex] : NaN;
  const shownFieldValue = pickedOrDevice(fieldPick, light, currentFieldValue);
  return (
    <section className="card" aria-label="Raw lighting fields">
      <div className="card-body">
        {light ? <p className="hint debug-line">LIGHT_CFG (raw): <code>{J2W68_LIGHT_CFG_FIELDS.map((name, i) => `${name} ${light[i]}`).join(' · ')}</code></p>
          : <p className="hint" role="status">Read the lighting first.</p>}
        <div className="field-grid">
          <SelectField label="Lighting field" value={fieldIndex} disabled={!light}
            options={J2W68_LIGHT_CFG_FIELDS.map((name, i) => [i, `${lightLabels[name]} (${name})`] as const)}
            onChange={index => { setField(J2W68_LIGHT_CFG_FIELDS[index]); setFieldPick(null); }} />
          <NumberField label={fieldMax === 1 ? 'Lighting field value (switch, 0 or 1)' : isSwitch ? 'Lighting field value (raw switch value, 0–255)' : 'Lighting field value (raw, 0–255)'}
            value={shownFieldValue} min={0} max={fieldMax} disabled={!light} onChange={value => setFieldPick({ page: light, value })} />
        </div>
        {isSwitch && <label className="check"><input type="checkbox" checked={rawSwitch} disabled={busy}
          onChange={() => { setRawSwitch(value => !value); setFieldPick(null); }} />{' '}
          Raw value: allow a switch value other than 0/1</label>}
        <div className="button-row">
          <button className="quiet" type="button" disabled={busy || !light || !valid(shownFieldValue, 0, fieldMax) || shownFieldValue === currentFieldValue}
            onClick={() => { onWrite({ kind: 'light', field, value: shownFieldValue }, lightLabels[field]); setFieldPick(null); }}>Apply lighting field</button>
        </div>
      </div>
    </section>
  );
}
