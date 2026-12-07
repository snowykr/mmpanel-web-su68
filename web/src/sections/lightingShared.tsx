import { useState } from 'react';
import { pickedOrDevice, type DevicePick } from '../liveState';
import { J2W68_LIGHT_CFG_FIELDS, type J2w68LightCfgField } from '../../../protocol/j2w68_protocol';
import { DraftMark, NumberField, Toggle, valid } from '../ui';
import type { WriteProps } from './types';

export const lightLabels: Record<J2w68LightCfgField, string> = {
  baoheR: 'Saturation red', baoheG: 'Saturation green', baoheB: 'Saturation blue',
  swBright: 'Backlight brightness', highlight: 'Highlight',
  buttomActived: 'Back Light', topActived: 'Single Light',
  enterActived: 'Enter Light', enterUnify: 'Same press effect on all keys',
  circleActived: 'Under Light', circleBright: 'Underglow brightness',
  circleSync: 'Underglow sync', plateSyncActived: 'Plate sync',
  monitorActived: 'Monitor', mtBreathSpeed: 'Breathing speed', mtGradientSpeed: 'Gradient speed',
  meArgbSpeed: 'Rainbow speed', meSpreadSpeed: 'Spread speed',
};

// A zone switch: one LIGHT_CFG write of the other value.
export function LightSwitch({ field, busy, light, onWrite, info }: Pick<WriteProps, 'busy' | 'onWrite'> & {
  field: J2w68LightCfgField; light: Uint8Array | undefined; info?: string;
}) {
  if (!light) return null;
  const label = lightLabels[field];
  const on = light[J2W68_LIGHT_CFG_FIELDS.indexOf(field)] !== 0;
  return <Toggle label={label} on={on} disabled={busy} info={info}
    onClick={() => onWrite({ kind: 'light', field, value: on ? 0 : 1 }, `${label} ${on ? 'off' : 'on'}`)} />;
}

// A 0–255 LIGHT_CFG field with its own Apply.
export function LightNumber({ field, busy, light, onWrite }: Pick<WriteProps, 'busy' | 'onWrite'> & { field: J2w68LightCfgField; light: Uint8Array | undefined }) {
  const [pick, setPick] = useState<DevicePick>(null);
  const label = lightLabels[field];
  const current = light ? light[J2W68_LIGHT_CFG_FIELDS.indexOf(field)] : NaN;
  const shown = pickedOrDevice(pick, light, current);
  return (
    <div className="field-apply">
      <DraftMark active={pick !== null && pick.page === light && pick.value !== current} />
      <NumberField label={`${label} (0–255)`} value={shown} min={0} max={255} disabled={!light} onChange={value => setPick({ page: light, value })} />
      <button className="quiet" type="button" aria-label={`Apply ${label.toLowerCase()}`} disabled={busy || !light || !valid(shown, 0, 255) || shown === current}
        onClick={() => { onWrite({ kind: 'light', field, value: shown }, label); setPick(null); }}>Apply</button>
    </div>
  );
}

