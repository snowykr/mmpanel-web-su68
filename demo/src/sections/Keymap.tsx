import { useState } from 'react';
import { readJ2w68CounterStrafe } from '../../../tools/j2w68_expect';
import { Hint, Tabs } from '../ui';
import { activeLayerOf, programmingKeys, type WriteProps } from './types';
import { KeymapBoard, matrixIndexOf } from './keymapShared';
import { KeymapAssign } from './KeymapAssign';
import { KeymapMacros, type MacroDraft } from './KeymapMacros';
import { KeymapCombos } from './KeymapCombos';

type KeymapTab = 'assign' | 'macros' | 'combos' | 'strafe';
const indexT = Math.max(0, matrixIndexOf(1, 5));

export function Keymap(props: WriteProps & { macroDraft: MacroDraft; setMacroDraft: (update: (draft: MacroDraft) => MacroDraft) => void }) {
  const { busy, scene, onReadScene, onWrite } = props;
  const [tab, setTab] = useState<KeymapTab>('assign');
  // The source key (an index into the stock-labelled positions); T by default.
  const [position, setPosition] = useState(indexT);
  // The layer shown; null follows the active layer. Viewing never selects a layer.
  const [viewLayer, setViewLayer] = useState<0 | 1 | 2 | null>(null);
  const dev = scene?.images.dev;
  const active = activeLayerOf(scene);
  const shownLayer = viewLayer ?? active;
  const page = active === null ? undefined : scene?.images[programmingKeys[active]];
  const perLayer = tab === 'assign' || tab === 'macros';
  return (
    <div className="section-body">
      {/* Reserved for a future Windows / Mac layout toggle (no behaviour yet). */}
      <div className="slot-layout-toggle" data-slot="layout-toggle" />
      <div className="section-toolbar">
        <Tabs label="Keymap" value={tab} onChange={setTab}
          options={[{ id: 'assign', label: 'Assign' }, { id: 'macros', label: 'Macros' }, { id: 'combos', label: 'Combos' }, { id: 'strafe', label: 'Counter-strafe' }]} />
        <button className={dev ? 'quiet' : 'primary'} type="button" disabled={busy} onClick={() => onReadScene(['dev', 'p1', 'p2', 'p3'])}>Read layers</button>
      </div>
      {perLayer && <div className="section-toolbar">
        <Tabs label="Layer" size="small" value={shownLayer} onChange={setViewLayer}
          options={([0, 1, 2] as const).map(layer => ({ id: layer, label: `Layer ${layer + 1}`, marker: layer === active ? 'Active' : undefined }))} />
        {[0, 1, 2].filter(layer => dev && layer !== active && layer === shownLayer).map(layer => (
          <button key={layer} className="quiet" type="button" disabled={busy || !dev}
            onClick={() => onWrite({ kind: 'dev', field: 'keyLayer', value: layer }, `Select Programming layer ${layer + 1}`)}>
            Use layer {layer + 1}</button>
        ))}
        {!dev && <Hint>Read the layers to see which one is active.</Hint>}
      </div>}
      {perLayer && shownLayer !== null && shownLayer !== active
        ? <p className="hint" role="status">Layer {shownLayer + 1} is not active. Studio edits the active layer; use layer {shownLayer + 1} to edit it.</p>
        : perLayer && <>
          <KeymapBoard page={page} selected={position} onSelect={setPosition} />
          {tab === 'assign' && <KeymapAssign {...props} position={position} onOpenMacros={() => setTab('macros')} />}
          {tab === 'macros' && <KeymapMacros {...props} position={position} draft={props.macroDraft} setDraft={props.setMacroDraft} />}
        </>}
      {tab === 'combos' && <KeymapCombos {...props} />}
      {tab === 'strafe' && <CounterStrafe {...props} />}
    </div>
  );
}

const strafeNames = { off: 'Off', wasdDks: 'WASD DKS', snap: 'SNAP', mixed: 'WASD DKS with SNAP' } as const;

function CounterStrafe({ busy, scene, onWriteCounterStrafe }: WriteProps) {
  const dev = scene?.images.dev;
  const layer3 = scene?.images.p3;
  const strafe = layer3 ? readJ2w68CounterStrafe(layer3) : null;
  const strafeBlocked = busy || !dev || !layer3 || strafe === null;
  return (
    <section className="card inspector" aria-label="Counter-strafe">
      <div className="card-head"><h3>Counter-strafe</h3></div>
      <div className="card-body">
        <p className="hint" role="status">{!layer3 || !dev ? 'Read the layers first.'
          : strafe === null ? 'The current counter-strafe state is not recognised; no change is offered.'
            : `Counter-strafe: ${strafeNames[strafe]}.`}</p>
        <div className="button-row">
          <button className="quiet" type="button" aria-pressed={strafe === 'off'} disabled={strafeBlocked} onClick={() => onWriteCounterStrafe('off')}>Off</button>
          <button className="quiet" type="button" aria-pressed={strafe === 'wasdDks'} disabled={strafeBlocked} onClick={() => onWriteCounterStrafe('wasdDks')}>WASD DKS</button>
          <button className="quiet" type="button" aria-pressed={strafe === 'snap'} disabled={strafeBlocked} onClick={() => onWriteCounterStrafe('snap')}>SNAP</button>
        </div>
        <Hint>SNAP: the last pressed of A and D wins. Counter-strafe lives on layer 3 (Studio switches to it) and is saved with layer 3.</Hint>
      </div>
    </section>
  );
}
