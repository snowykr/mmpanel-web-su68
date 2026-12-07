import { useId, useState, type CSSProperties, type ReactNode } from 'react';
import { su68Matrix } from '../su68Matrix';
import { Su68Board } from '../Su68Board';
import type { J2w68WriteRequest } from '../liveReadSession';
import {
  J2W68_ME_MODE, J2W68_MT_MODE, decodeJ2w68MixEnterHeader, decodeJ2w68MixEnterRecord, decodeJ2w68MixTopRecord,
} from '../../../protocol/j2w68_protocol';
import { ColourInput, EffectTiles, Info, NumberField, SelectField, TabPanel, Tabs, Workbench, hex, rgbHex, valid } from '../ui';
import type { WriteProps } from './types';
import { LightNumber, LightSwitch, lightLabels } from './lightingShared';

// Per-key lighting: MixTop (page 0x07, the resting per-key colours shown with
// Single Light) and MixEnter (page 0x08, the press effects shown with Enter Light).

const indexE = Math.max(0, su68Matrix.findIndex(entry => entry.row === 1 && entry.column === 3));
const mtModeText = (mode: number) => mode === J2W68_MT_MODE.NORMALLY ? 'static colour'
  : mode === J2W68_MT_MODE.BREATH ? 'breathing' : mode === J2W68_MT_MODE.GRADIENT ? 'gradient' : `mode ${mode}`;
const meModes = [
  [J2W68_ME_MODE.SINGLE, 'Single key'],
  [J2W68_ME_MODE.AREA, 'Area'],
  [J2W68_ME_MODE.LAZER, 'Laser (row wave)'],
  [J2W68_ME_MODE.RIPPLE, 'Ripple'],
  [J2W68_ME_MODE.CUSTOM, 'Custom'],
] as const;
const meModeText = (mode: number) => meModes.find(([value]) => value === mode)?.[1] ?? `mode ${mode}`;
const bytesText = (...values: number[]) => values.map(value => hex(value, 2)).join(' ');
type AuxAction = 'mt-static' | 'mt-breath' | 'mt-off' | 'mt-reset' | 'mt-mode0' | 'mt-gradient' | 'mt-mode4' | 'me-effect';
const auxActionNames: Record<AuxAction, string> = {
  'mt-static': 'Static colour', 'mt-breath': 'Breathing colour', 'mt-off': 'Per-key colour off',
  'mt-reset': 'Per-key colour reset', 'mt-mode0': 'Per-key mode 0', 'mt-gradient': 'Per-key gradient',
  'mt-mode4': 'Per-key mode 4', 'me-effect': 'Press effect',
};
// The mode-only MixTop frames: actived 1 + mode 0, actived 1 + mode 3, mode 4
// with the key's own on/off state. No colour is stored.
const mtModeOf: Partial<Record<AuxAction, 0 | 3 | 4>> = { 'mt-mode0': 0, 'mt-gradient': 3, 'mt-mode4': 4 };
const colourValid = (value: Record<string, number>, names: readonly string[]) => names.every(name => valid(value[name], 0, 255));

// State shared by the two per-key tabs (reset when Lighting is left).
export function usePerKeyState() {
  const [position, setPosition] = useState(indexE);
  const [argb, setArgb] = useState({ a: 255, r: 255, g: 0, b: 0 });
  const [breath, setBreath] = useState({ r: 0, g: 0, b: 255 });
  const [effect, setEffect] = useState({ mode: J2W68_ME_MODE.SINGLE as number, custom: 1, r: 255, g: 0, b: 0 });
  const [unify, setUnify] = useState({ mode: J2W68_ME_MODE.SINGLE as number, custom: 1, r: 255, g: 0, b: 0 });
  const [checked, setChecked] = useState<readonly number[]>([]);
  const [mtAction, setMtAction] = useState<AuxAction>('mt-static');
  const [several, setSeveral] = useState(false);
  return { position, setPosition, argb, setArgb, breath, setBreath, effect, setEffect, unify, setUnify, checked, setChecked, mtAction, setMtAction, several, setSeveral };
}
type PerKeyState = ReturnType<typeof usePerKeyState>;

function usePerKey({ scene, onWrite, onWriteBatch }: WriteProps, state: PerKeyState) {
  const { position, argb, breath, effect, checked, setChecked } = state;
  const { row, column: col } = su68Matrix[position];
  const mt = scene?.images.mt;
  const me = scene?.images.me;
  const top = mt ? decodeJ2w68MixTopRecord(mt, row, col) : null;
  const enter = me ? decodeJ2w68MixEnterRecord(me, row, col) : null;
  const topMeasured = top !== null && (top.active === 0 || top.active === 1) && top.mode <= 4;
  const enterMeasured = enter !== null && enter.locked <= 1 && enter.mode >= J2W68_ME_MODE.SINGLE && enter.mode <= J2W68_ME_MODE.CUSTOM && enter.custom <= 1;
  const argbValid = colourValid(argb, ['a', 'r', 'g', 'b']);
  const breathValid = colourValid(breath, ['r', 'g', 'b']);
  const effectValid = colourValid(effect, ['r', 'g', 'b']) && valid(effect.custom, 0, 1);
  const keyText = (at: { label: string }) => at.label;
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
  const runBatch = (action: AuxAction) => onWriteBatch(checkedKeys.map(entry => ({ request: request(action, entry), label: `${auxActionNames[action]} on ${keyText(entry)}` })),
    `${auxActionNames[action]} on ${checkedKeys.length} checked key(s)`);
  return { row, col, mt, me, top, enter, topMeasured, enterMeasured, argbValid, breathValid, effectValid, target, single, actionReady, checkedKeys, toggle, runBatch };
}

function PerKeyBoard({ busy, state, toggle, label, colourOf, textOf }: {
  busy: boolean; state: PerKeyState; toggle: (i: number) => void; label: string; colourOf: (row: number, col: number) => string | null;
  textOf?: (row: number, col: number) => string;
}) {
  const { several, position, setPosition, checked } = state;
  return (
    <Su68Board label={label} className="matrix-grid" renderKey={({ row: r, column: c, label: name }, style) => {
      const i = su68Matrix.findIndex(entry => entry.row === r && entry.column === c);
      const colour = colourOf(r, c);
      const text = textOf?.(r, c) ?? '';
      return <button key={i} type="button" className={`key-cell${colour ? ' tinted' : ''}`} style={colour ? { ...style, '--tint': colour } as CSSProperties : style}
        aria-pressed={several ? checked.includes(i) : i === position} disabled={several && busy}
        aria-label={several ? `${name}, row ${r}, column ${c}, per-key lighting batch` : `${name}, row ${r}, column ${c}`}
        onClick={() => several ? toggle(i) : setPosition(i)}>
        <span className="key-label">{name}</span>
        {text ? <span className="key-value">{text}</span> : colour && <span className="key-swatch" style={{ background: colour }} aria-hidden="true" />}
      </button>;
    }} />
  );
}

function BatchBar({ busy, state, checkedKeys, children }: { busy: boolean; state: PerKeyState; checkedKeys: readonly { label: string }[]; children: ReactNode }) {
  const { setChecked } = state;
  return (
    <div className="batch-bar">
      <p className="hint" role="status">Batch keys: {checkedKeys.length ? checkedKeys.map(entry => entry.label).join(', ') : 'none checked'}.</p>
      <div className="button-row">
        <button className="quiet" type="button" disabled={busy} onClick={() => setChecked(su68Matrix.map((_, i) => i))}>Check all keys</button>
        <button className="quiet" type="button" disabled={busy || state.checked.length === 0} onClick={() => setChecked([])}>Clear checked keys</button>
        {children}
      </div>
    </div>
  );
}

export function PerKeyColours(props: WriteProps & { state: PerKeyState }) {
  const { busy, debug, scene, onWrite, state } = props;
  const { argb, setArgb, breath, setBreath, checked, mtAction, setMtAction, several, setSeveral } = state;
  const k = usePerKey(props, state);
  const selectionTabs = useId();
  const { top, topMeasured, argbValid, breathValid, target, single } = k;
  const light = scene?.images.light;
  const mtActions: readonly AuxAction[] = debug ? ['mt-static', 'mt-breath', 'mt-off', 'mt-reset', 'mt-mode0', 'mt-gradient', 'mt-mode4']
    : ['mt-static', 'mt-breath', 'mt-off', 'mt-reset', 'mt-gradient'];
  // A batch action hidden outside debug mode falls back to the static colour.
  const action = mtActions.includes(mtAction) ? mtAction : 'mt-static';
  const colourOf = (r: number, c: number) => {
    if (!k.mt) return null;
    const record = decodeJ2w68MixTopRecord(k.mt, r, c);
    if (record.active !== 1) return null;
    return record.mode === J2W68_MT_MODE.BREATH ? rgbHex(record.breath.r, record.breath.g, record.breath.b) : rgbHex(record.normally.r, record.normally.g, record.normally.b);
  };
  const offText = (r: number, c: number) => {
    if (!k.mt) return '';
    const record = decodeJ2w68MixTopRecord(k.mt, r, c);
    return record.active === 0 ? 'off' : record.mode === J2W68_MT_MODE.BREATH ? 'breath' : record.mode === 3 ? 'gradient' : '';
  };
  return (
    <>
      <section className="card" aria-label="Single Light">
        <div className="card-body row-wrap zone-row">
          {light ? <LightSwitch field="topActived" busy={busy} light={light} onWrite={onWrite} />
            : <p className="hint" role="status">Read the per-key lighting to show its switch.</p>}
          {light && <LightNumber field="mtBreathSpeed" busy={busy} light={light} onWrite={onWrite} />}
          {light && <LightNumber field="mtGradientSpeed" busy={busy} light={light} onWrite={onWrite} />}
        </div>
      </section>
      <Workbench above={<Tabs id={selectionTabs} label="Selection" size="small" value={several ? 'multi' : 'single'} onChange={value => setSeveral(value === 'multi')}
        options={[{ id: 'single', label: 'One key' }, { id: 'multi', label: 'Several keys' }]} />}
        board={<PerKeyBoard busy={busy} state={state} toggle={k.toggle} label="Per-key colour keys" colourOf={colourOf} textOf={offText} />}>
      <TabPanel tabs={selectionTabs} value={several ? 'multi' : 'single'}>
      <section className="card inspector" aria-label="Per-key colour">
        <div className="card-head"><h3>{several ? `${checked.length} checked key(s)` : target}</h3>
          {!several && top && <span className="pill" role="status">{top.active === 1 ? 'On' : top.active === 0 ? 'Off' : `active ${top.active}`}, {mtModeText(top.mode)}</span>}</div>
        <div className="card-body">
          {!several && (!top || debug || !topMeasured) && <p className="hint" role="status">{!top ? 'Read the per-key lighting to edit this key.'
            : `${target}: ${top.active === 1 ? 'on' : top.active === 0 ? 'off' : `active ${top.active}`}, ${mtModeText(top.mode)}${debug
              ? `; record ${top.index} (page 0x07 bytes ${top.offset}–${top.offset + 9}); static A,R,G,B ${bytesText(top.normally.a, top.normally.r, top.normally.g, top.normally.b)}; breathing A,R,G,B ${bytesText(top.breath.a, top.breath.r, top.breath.g, top.breath.b)}` : ''}.${topMeasured ? '' : ' This key holds a value Studio cannot change.'}`}</p>}
          <div className="form-line">
          <div className="field-grid">
            <ColourInput label="Static colour" r={argb.r} g={argb.g} b={argb.b} onChange={value => setArgb({ ...argb, ...value })} />
            <ColourInput label="Breathing colour" r={breath.r} g={breath.g} b={breath.b} onChange={value => setBreath({ ...breath, ...value })} />
            {debug && <NumberField label="Static colour A (0–255)" value={argb.a} min={0} max={255} onChange={a => setArgb({ ...argb, a })} />}
          </div>
          {!several ? <>
            <div className="button-row">
              <button className="primary" type="button" disabled={busy || !topMeasured || !argbValid} onClick={() => single('mt-static')}>Set static colour</button>
              <span className="with-info">
                <button className="primary" type="button" disabled={busy || !topMeasured || !breathValid} onClick={() => single('mt-breath')}>Set breathing colour</button>
                {top?.active === 0 && <Info>Breathing keeps the key off; set a static colour to turn it on.</Info>}
              </span>
              <button className="quiet" type="button" disabled={busy || !topMeasured} onClick={() => single('mt-gradient')}>Set gradient</button>
              <button className="quiet" type="button" disabled={busy || !topMeasured} onClick={() => single('mt-off')}>Turn off</button>
              <button className="quiet" type="button" disabled={busy || !topMeasured} onClick={() => single('mt-reset')}>Reset key</button>
            </div>
            {debug && <div className="button-row">
              <button className="quiet" type="button" disabled={busy || !topMeasured} onClick={() => single('mt-mode0')}>Set MixTop mode 0 (turns the key on)</button>
              <button className="quiet" type="button" disabled={busy || !topMeasured} onClick={() => single('mt-mode4')}>Set MixTop mode 4 (keeps on/off)</button>
            </div>}
          </> : <BatchBar busy={busy} state={state} checkedKeys={k.checkedKeys}>
            <SelectField label="Batch action" value={mtActions.indexOf(action)}
              options={mtActions.map((kind, i) => [i, auxActionNames[kind]] as const)} onChange={i => setMtAction(mtActions[i])} />
            <button className="primary" type="button" disabled={busy || checked.length === 0 || !k.actionReady(action)}
              onClick={() => k.runBatch(action)}>Apply to checked keys ({checked.length})</button>
          </BatchBar>}
          </div>
        </div>
      </section>
      </TabPanel>
      </Workbench>
    </>
  );
}

export function PressEffects(props: WriteProps & { state: PerKeyState }) {
  const { busy, debug, scene, onWrite, state } = props;
  const { effect, setEffect, unify, setUnify, checked, several, setSeveral } = state;
  const k = usePerKey(props, state);
  const selectionTabs = useId();
  const pressId = useId();
  const unifyId = useId();
  const { row, col, me, enter, enterMeasured, effectValid, target, single } = k;
  const light = scene?.images.light;
  const header = me ? decodeJ2w68MixEnterHeader(me) : null;
  const colourOf = (r: number, c: number) => {
    if (!me) return null;
    const record = decodeJ2w68MixEnterRecord(me, r, c);
    return record.custom === 1 ? rgbHex(record.r, record.g, record.b) : null;
  };
  const effectText = (r: number, c: number) => {
    if (!me) return '';
    const record = decodeJ2w68MixEnterRecord(me, r, c);
    const name = meModes.find(([value]) => value === record.mode)?.[1].split(' ')[0] ?? `mode ${record.mode}`;
    return `${name}${record.locked ? ' · lock' : ''}`;
  };
  return (
    <>
      <section className="card" aria-label="Enter Light">
        <div className="card-body row-wrap zone-row">
          {light ? <LightSwitch field="enterActived" busy={busy} light={light} onWrite={onWrite} />
            : <p className="hint" role="status">Read the per-key lighting to show its switch.</p>}
          {light && <LightSwitch field="enterUnify" busy={busy} light={light} onWrite={onWrite} />}
          {light && <LightNumber field="meArgbSpeed" busy={busy} light={light} onWrite={onWrite} />}
          {light && <LightNumber field="meSpreadSpeed" busy={busy} light={light} onWrite={onWrite} />}
        </div>
      </section>
      <Workbench above={<Tabs id={selectionTabs} label="Selection" size="small" value={several ? 'multi' : 'single'} onChange={value => setSeveral(value === 'multi')}
        options={[{ id: 'single', label: 'One key' }, { id: 'multi', label: 'Several keys' }]} />}
        board={<PerKeyBoard busy={busy} state={state} toggle={k.toggle} label="Press effect keys" colourOf={colourOf} textOf={effectText} />}>
      <TabPanel tabs={selectionTabs} value={several ? 'multi' : 'single'}>
      <section className="card inspector" aria-label="Press effect">
        <div className="card-head"><h3>{several ? `${checked.length} checked key(s)` : target}</h3>
          {!several && enter && <span className="pill" role="status">{meModeText(enter.mode)}, {enter.custom ? `colour ${rgbHex(enter.r, enter.g, enter.b)}` : 'rainbow'}{enter.locked ? ', locked' : ''}</span>}</div>
        <div className="card-body">
          {!several && (!enter || debug || !enterMeasured) && <p className="hint" role="status">{!enter ? 'Read the per-key lighting to edit this key.'
            : `${target}: ${meModeText(enter.mode)}, ${enter.custom ? `colour ${rgbHex(enter.r, enter.g, enter.b)}` : 'rainbow'}${enter.locked ? ', locked' : ''}${debug
              ? `; record ${enter.index} (page 0x08 bytes ${enter.offset}–${enter.offset + 7}); mode ${enter.mode}, custom ${enter.custom}, R,G,B ${bytesText(enter.r, enter.g, enter.b)}, locked ${enter.locked}, bytes 2–3 ${bytesText(enter.follow, enter.reserved)}` : ''}.${enterMeasured ? '' : ' This key holds a value Studio cannot change.'}`}</p>}
          <div className="form-line">
          <div className="field-grid">
            <div className="field tile-field"><span id={`${pressId}-label`}>Press effect</span>
              <EffectTiles labelledBy={`${pressId}-label`} value={effect.mode} onChange={mode => setEffect({ ...effect, mode })}
                tiles={meModes.map(([mode, text]) => ({ value: mode, label: text, active: !several && enter?.mode === mode }))} />
            </div>
            <label className="check"><input type="checkbox" checked={effect.custom === 1} onChange={event => setEffect({ ...effect, custom: event.currentTarget.checked ? 1 : 0 })} /> Use this colour (off: rainbow)</label>
            <ColourInput label="Press colour" r={effect.r} g={effect.g} b={effect.b} onChange={value => setEffect({ ...effect, ...value })} />
          </div>
          {!several ? <div className="button-row">
            <button className="primary" type="button" disabled={busy || !enterMeasured || !effectValid} onClick={() => single('me-effect')}>Set press effect</button>
            <button className="quiet" type="button" disabled={busy || !enterMeasured}
              onClick={() => enter && onWrite({ kind: 'me', row, col, patch: { locked: 1 - enter.locked } }, `Press effect ${enter.locked ? 'unlocked' : 'locked'} on ${target}`)}>
              {enter?.locked ? 'Unlock press effect' : 'Lock press effect'}</button>
            <button className="quiet" type="button" disabled={busy || !enterMeasured}
              onClick={() => onWrite({ kind: 'me-reset', row, col }, `Press effect reset on ${target}`)}>Reset key</button>
          </div> : <BatchBar busy={busy} state={state} checkedKeys={k.checkedKeys}>
            <button className="primary" type="button" disabled={busy || checked.length === 0 || !k.actionReady('me-effect')}
              onClick={() => k.runBatch('me-effect')}>Apply to checked keys ({checked.length})</button>
          </BatchBar>}
          </div>
        </div>
      </section>
      </TabPanel>
      </Workbench>
      <section className="card" aria-label="All keys effect">
        <div className="card-head"><h3>All keys effect</h3>
          <Info>Used for every key when "{lightLabels.enterUnify}" is on.</Info>
          {header && <span className="pill" role="status">{meModeText(header.unifyMode)}{header.unifyCustomRgb ? `, ${rgbHex(header.unifyR, header.unifyG, header.unifyB)}` : ', rainbow'}</span>}</div>
        <div className="card-body">
          {(!me || debug) && <p className="hint" role="status">{!me ? 'Read the per-key lighting to show the all-keys effect.'
            : `Used for every key when "${'Same press effect on all keys'}" is on. Header (page 0x08 bytes 6–10): mode ${header!.unifyMode}, custom ${header!.unifyCustomRgb}, R,G,B ${bytesText(header!.unifyR, header!.unifyG, header!.unifyB)}.`}</p>}
          <div className="field-grid">
            <div className="field tile-field"><span id={`${unifyId}-label`}>All keys effect</span>
              <EffectTiles labelledBy={`${unifyId}-label`} value={unify.mode} onChange={mode => setUnify({ ...unify, mode })}
                tiles={meModes.filter(([mode]) => mode <= J2W68_ME_MODE.RIPPLE).map(([mode, text]) => ({ value: mode, label: text, active: header?.unifyMode === mode }))} />
            </div>
            <label className="check"><input type="checkbox" checked={unify.custom === 1} onChange={event => setUnify({ ...unify, custom: event.currentTarget.checked ? 1 : 0 })} /> Use this colour (off: rainbow)</label>
            <ColourInput label="All keys colour" r={unify.r} g={unify.g} b={unify.b} onChange={value => setUnify({ ...unify, ...value })} />
          </div>
          <div className="button-row">
            <button className="primary" type="button" disabled={busy || !me || !colourValid(unify, ['r', 'g', 'b'])}
              onClick={() => onWrite({ kind: 'me-unify', ...unify }, 'All keys press effect')}>Set all keys effect</button>
            <span className="with-info">
              <button className="quiet" type="button" disabled={busy || !me || header?.unifyCustomRgb !== 0}
                onClick={() => onWrite({ kind: 'me-unify-reset' }, 'All keys press effect reset')}>Reset all keys effect</button>
              {me && header?.unifyCustomRgb !== 0 && <Info>Reset needs the rainbow setting.</Info>}
            </span>
          </div>
        </div>
      </section>
    </>
  );
}
