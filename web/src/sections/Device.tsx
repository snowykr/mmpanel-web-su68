import { useState } from 'react';
import { pfmModeNames, pickedOrDevice, type DevicePick } from '../liveState';
import { decodeJ2w68DevConfig, decodeJ2w68G24Config } from '../../../protocol/j2w68_protocol';
import type { J2w68DevWritableField } from '../../../protocol/j2w68_transaction';
import type { J2w68RebootDevField } from '../../../protocol/j2w68_frames';
import { DraftMark, Hint, Info, NumberField, ReadButton, RefreshButton, SelectField, Toggle, valid } from '../ui';
import { layerByte, type WriteProps } from './types';

// Device settings: one DEV_INIT field per write; FPS Enhance and the performance
// mode are separate confirmed actions because they reboot the keyboard.

type DevField = Exclude<J2w68DevWritableField, 'keyLayer' | 'magCfgLayer'>;
const devLabels: Record<DevField, [string, number]> = {
  isWinLock: ['Windows key lock', 1], wirelessSleep: ['Wireless sleep', 1],
  sleepDelay: ['Sleep delay', 255], fastSleep: ['Fast sleep', 1],
  fastSleepDelay: ['Fast sleep delay', 255], isFnAltSwap: ['Fn/Alt swap', 1],
  cbkActived: ['Combo', 1],
};
const rawNames: Record<DevField, string> = {
  isWinLock: 'is_win_lock', wirelessSleep: 'wireless_sleep', sleepDelay: 'sleep_delay', fastSleep: 'fast_sleep',
  fastSleepDelay: 'fast_sleep_delay', isFnAltSwap: 'is_fn_alt_swap', cbkActived: 'cbk_actived',
};
const devFields = Object.keys(devLabels) as DevField[];
// Sleep settings are for the wireless models: debug mode only on the wired SU68.
const wirelessFields: readonly DevField[] = ['wirelessSleep', 'fastSleep'];
const switchFields: readonly DevField[] = ['isWinLock', 'isFnAltSwap', 'cbkActived', 'wirelessSleep', 'fastSleep'];
const delayFields: readonly DevField[] = ['sleepDelay', 'fastSleepDelay'];

export function Device({ busy, debug, scene, onReadScene, onWrite, onSetRebootSetting, rebootConfirmation }: WriteProps) {
  const dev = scene?.images.dev;
  const g24 = scene?.images.g24;
  const config = dev ? decodeJ2w68DevConfig(dev) : null;
  // Unapplied values of the number fields, and of the raw editor in debug mode.
  const [picks, setPicks] = useState<Partial<Record<DevField, DevicePick>>>({});
  const [debugField, setDebugField] = useState<DevField>('isWinLock');
  const [debugPick, setDebugPick] = useState<DevicePick>(null);
  const current = (field: DevField) => config ? config[field] : NaN;
  const shownOf = (field: DevField, pick: DevicePick | undefined) => pickedOrDevice(pick ?? null, dev, current(field));
  const airRate = g24 ? decodeJ2w68G24Config(g24).speed : null;
  const [rebootConfirm, setRebootConfirm] = useState<{ field: J2w68RebootDevField; value: 0 | 1 } | null>(null);
  const fps = config?.fpsEnhance;
  const fpsTarget = fps === 0 ? 1 : fps === 1 ? 0 : null;
  const pfm = config?.pfmMode;
  // Only the one reboot field may differ in the reboot frame: an unapplied device-setting value must be applied or cleared first.
  const isPending = (field: DevField, pick: DevicePick | undefined) => { const shown = shownOf(field, pick); return !Number.isNaN(shown) && shown !== current(field); };
  const pendingDraft = delayFields.some(field => isPending(field, picks[field])) || isPending(debugField, debugPick);
  // DEV_INIT is saved whole, key_layer included: the Mac layer (3) stays selected.
  const macSelected = layerByte(scene) === 3;
  const confirmation = rebootConfirm === null ? null : rebootConfirmation(rebootConfirm.field, rebootConfirm.value);
  const debugShown = shownOf(debugField, debugPick);
  const [debugLabel, debugMax] = devLabels[debugField];
  // Why the reboot buttons are disabled, beside them.
  const pendingInfo = pendingDraft ? <Info>Apply or clear the changed sleep delay{debug ? ' or raw device setting' : ''} first.</Info> : null;
  const rebootName = rebootConfirm === null ? '' : rebootConfirm.field === 'pfmMode'
    ? `switch the performance mode to ${pfmModeNames[rebootConfirm.value]}` : `turn FPS Enhance ${rebootConfirm.value ? 'on' : 'off'}`;
  const drafting = Object.entries(picks).some(([field, pick]) => pick && pick.page === dev && pick.value !== current(field as DevField))
    || (debugPick !== null && debugPick.page === dev && debugPick.value !== current(debugField));
  return (
    <div className="section-body">
      <DraftMark active={drafting} />
      <div className="section-toolbar">
        <h2 className="section-subtitle">Keyboard settings</h2>
        <span className="toolbar-spacer" />
        {dev ? <RefreshButton label="Read device settings" disabled={busy} onClick={() => onReadScene(['dev', 'g24'])} />
          : <ReadButton disabled={busy} onClick={() => onReadScene(['dev', 'g24'])}>Read device settings</ReadButton>}
      </div>
      <section className="card" aria-label="Device settings">
        <div className="card-body">
          <div className="toggle-grid">
            {switchFields.filter(field => debug || !wirelessFields.includes(field)).map(field => {
              const value = current(field);
              const [label] = devLabels[field];
              return <Toggle key={field} label={label} on={value === 1} disabled={busy || !dev || !(value === 0 || value === 1)}
                hint={config && value !== 0 && value !== 1 ? `Raw value ${value}` : undefined}
                onClick={() => onWrite({ kind: 'dev', field, value: value === 1 ? 0 : 1 }, label)} />;
            })}
          </div>
          {debug && <div className="row-wrap">
            {delayFields.map(field => {
              const [label, max] = devLabels[field];
              const shown = shownOf(field, picks[field]);
              return <div className="field-apply" key={field}>
                <NumberField label={`${label} (0–${max})`} value={shown} min={0} max={max} disabled={!dev}
                  onChange={value => setPicks(old => ({ ...old, [field]: { page: dev, value } }))} />
                <button className="quiet" type="button" aria-label={`Apply ${label.toLowerCase()}`} disabled={busy || !dev || !valid(shown, 0, max) || shown === current(field)}
                  onClick={() => { onWrite({ kind: 'dev', field, value: shown }, label); setPicks(old => ({ ...old, [field]: null })); }}>Apply</button>
              </div>;
            })}
          </div>}
          {debug && config && <p className="hint debug-line">DEV_INIT (raw): {devFields.map(name => `${rawNames[name]} ${config[name]}`).join(' · ')} · key_layer {config.keyLayer} · mag_cfg_layer {config.magCfgLayer} · trans_mode {config.transMode} · pfm_mode {config.pfmMode} · fps_enhance {config.fpsEnhance}.</p>}
          {debug && <div className="field-grid">
            <SelectField label="Device setting" value={devFields.indexOf(debugField)} disabled={!dev}
              options={devFields.map((name, i) => [i, `${devLabels[name][0]} (${rawNames[name]})`] as const)} onChange={index => { setDebugField(devFields[index]); setDebugPick(null); }} />
            <NumberField label={`Device setting value (0–${debugMax})`} value={debugShown} min={0} max={debugMax} disabled={!dev}
              onChange={value => setDebugPick({ page: dev, value })} />
            <div className="button-row">
              <button className="quiet" type="button" disabled={busy || !dev || !valid(debugShown, 0, debugMax) || debugShown === current(debugField)}
                onClick={() => { onWrite({ kind: 'dev', field: debugField, value: debugShown }, debugLabel); setDebugPick(null); }}>Apply device setting</button>
            </div>
          </div>}
        </div>
      </section>

      <section className="card" aria-label="Reboot settings">
        <div className="card-head"><h3>Performance</h3></div>
        <div className="card-body">
          <div className="setting-line">
            <span role="status">{!config ? 'FPS Enhance: read device settings first.' : `FPS Enhance: ${config.fpsEnhance === 1 ? 'on' : config.fpsEnhance === 0 ? 'off' : `raw ${config.fpsEnhance}`}.`}</span>
            <button className="quiet" type="button" disabled={busy || fpsTarget === null || pendingDraft || rebootConfirm !== null}
              onClick={() => fpsTarget !== null && setRebootConfirm({ field: 'fpsEnhance', value: fpsTarget })}>Turn FPS Enhance {fpsTarget === 0 ? 'off' : 'on'}</button>
            {pendingInfo}
          </div>
          <div className="setting-line">
            <span role="status">{!config ? 'Performance mode: read device settings first.' : `Performance mode: ${pfmModeNames[config.pfmMode] ?? `unknown (${config.pfmMode})`}.`}</span>
            {([0, 1] as const).map(value => (
              <button key={value} className="quiet" type="button" disabled={busy || !config || pfm === value || (pfm !== 0 && pfm !== 1) || pendingDraft || rebootConfirm !== null}
                onClick={() => setRebootConfirm({ field: 'pfmMode', value })}>Switch to {pfmModeNames[value]}</button>
            ))}
            {pendingInfo}
          </div>
          {config && pfm !== 0 && pfm !== 1 && <Hint>Studio does not change the performance mode from {pfmModeNames[pfm ?? -1] ?? `mode ${pfm}`}.</Hint>}
          {confirmation && rebootConfirm !== null && <div className="confirm" role="group" aria-label={rebootConfirm.field === 'pfmMode' ? 'Confirm performance mode' : 'Confirm FPS Enhance'}>
            <p className="status" role="alert">Reboot the keyboard to {rebootName}? Device settings are saved; every other unsaved change on the keyboard is lost.{macSelected
              ? ' The Mac layer stays selected after the reboot.' : ''}</p>
            {confirmation.lost.length > 0 && <ul aria-label="Unsaved edits the reboot discards">{confirmation.lost.map((entry, i) => <li key={i}>{entry}</li>)}</ul>}
            {confirmation.unknown.length > 0 && <ul aria-label="Self-saving writes with an unknown outcome">{confirmation.unknown.map((entry, i) => <li key={i}>{entry}</li>)}</ul>}
            {confirmation.lost.length === 0 && <Hint>No unsaved change is listed in this session.</Hint>}
            {debug && <p className="hint debug-line">{confirmation.text}</p>}
            <div className="button-row">
              <button className="primary" type="button" disabled={busy || !confirmation.changes}
                onClick={() => { const target = rebootConfirm; setRebootConfirm(null); onSetRebootSetting(target.field, target.value); }}>Reboot and apply</button>
              <button className="quiet" type="button" onClick={() => setRebootConfirm(null)}>Cancel</button>
            </div>
          </div>}
        </div>
      </section>

      {debug && <section className="card" aria-label="2.4 GHz AirRate">
        <div className="card-head"><h3>2.4 GHz AirRate</h3><Hint>The SU68 is wired, so AirRate has no effect. It saves itself.</Hint></div>
        <div className="card-body">
          <p className="hint" role="status">{airRate === null ? 'Read device settings to show the AirRate.' : `AirRate: ${airRate}.`}</p>
          <div className="button-row">
            {([1, 2, 3, 4] as const).filter(speed => g24 && speed !== airRate).map(speed => (
              <button key={speed} className="quiet" type="button" disabled={busy}
                onClick={() => onWrite({ kind: 'g24', speed }, `AirRate ${speed}`)}>Set AirRate to {speed}</button>
            ))}
          </div>
        </div>
      </section>}
    </div>
  );
}
