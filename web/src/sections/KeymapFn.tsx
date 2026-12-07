import { J2W68_LIGHT_CFG_FIELDS } from '../../../protocol/j2w68_protocol';
import { fnCombo, fnEntryAt, fnListed, type FnEntry } from '../fnLayer';
import { Su68Board } from '../Su68Board';
import { Info, keyLabel } from '../ui';
import { lightLabels } from './lightingShared';
import type { WriteProps } from './types';

// What the readable state says about a combo now ("Back Light on", "Active"), or null when the
// combo changes nothing readable or its image is not read.
export function fnStateText(entry: FnEntry, scene: WriteProps['scene']) {
  const dev = scene?.images.dev;
  const light = scene?.images.light;
  const state = entry.state;
  if (!state) return null;
  if (state.kind === 'light') return light ? `${lightLabels[state.field]} ${light[J2W68_LIGHT_CFG_FIELDS.indexOf(state.field)] ? 'on' : 'off'}` : null;
  if (!dev) return null;
  if (state.kind === 'winLock') return `Win lock ${dev[5] ? 'on' : 'off'}`;
  if (state.kind === 'layer') return dev[2] === state.value ? 'Active' : null;
  return dev[11] === state.value ? 'Active' : null;
}

const isOn = (text: string | null) => text === 'Active' || (text?.endsWith(' on') ?? false);

// The SU68's built-in Fn layer as MMPanel shows it (fnLayer.ts): its board, then its list, with
// the readable state of the combos that change one. A fixed map, since the keyboard does not
// report the layer; nothing here sends a frame.
export function KeymapFn({ scene }: WriteProps) {
  return (
    <div className="fn-layer">
      <div className="card-head fn-head"><h3>Fn map</h3>
        <Info>MMPanel's Fn legend. The keyboard doesn't report its Fn layer; only Fn + Right Alt + V, B, N, M and Fn + O were tested on this keyboard.</Info>
      </div>
      <Su68Board label="Fn map" className="matrix-grid fn-board" renderKey={({ row, column, label }, style) => {
        const entry = fnEntryAt(row, column);
        const state = entry ? fnStateText(entry, scene) : null;
        return (
          <div key={`${row}:${column}`} style={style} role={entry ? 'img' : undefined}
            className={`key-cell${entry ? ` fn-${entry.group}` : label === 'FN' ? ' fn-held' : ' fn-none'}${isOn(state) ? ' fn-on' : ''}`}
            aria-label={entry ? `${fnCombo(entry, label)}: ${entry.name ?? entry.label}${state ? `, ${state}` : ''}` : undefined}
            aria-hidden={entry ? undefined : true}>
            <span className="key-label">{label}</span>
            {entry?.label && <span className="key-value">{entry.label}</span>}
          </div>
        );
      }} />
      <div className="fn-list" role="group" aria-label="Fn combinations">
        {fnListed(keyLabel).map((column, index) => <ul key={index}>{column.map(entry => {
          const state = fnStateText(entry, scene);
          return (
            <li key={`${entry.row}:${entry.column}`} className={`fn-${entry.group}`}>
              <kbd>{fnCombo(entry, keyLabel(entry.row, entry.column)).replace(/^Fn \+ /, '')}</kbd>
              <span className="fn-name">{entry.name ?? entry.label}</span>
              {entry.measured && <span className="tab-marker fn-tested">Tested</span>}
              {entry.warning && <Info align="end">{entry.warning}</Info>}
              {state && <span className={`fn-state${isOn(state) ? ' on' : ''}`}>{state}</span>}
            </li>
          );
        })}</ul>)}
      </div>
    </div>
  );
}
