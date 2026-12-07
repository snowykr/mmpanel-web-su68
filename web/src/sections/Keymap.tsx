import { useId, useState } from 'react';
import { readJ2w68CounterStrafe } from '../../../protocol/j2w68_expect';
import { Info, ReadButton, RefreshButton, TabPanel, Tabs } from '../ui';
import { activeLayerOf, keyEditsRefused, layerByte, macLayerReason, programmingKeys, type WriteProps } from './types';
import { matrixIndexOf } from './keymapShared';
import { KeymapAssign } from './KeymapAssign';
import { KeymapMacros, type MacroDraft } from './KeymapMacros';
import { KeymapCombos } from './KeymapCombos';
import { KeymapLayout } from './KeymapLayout';
import { KeymapFn } from './KeymapFn';

type KeymapTab = 'assign' | 'macros' | 'combos' | 'strafe' | 'fnmap';
type LayerTab = 0 | 1 | 2 | 'mac';
const indexT = Math.max(0, matrixIndexOf(1, 5));

export function Keymap(props: WriteProps & { macroDraft: MacroDraft; setMacroDraft: (update: (draft: MacroDraft) => MacroDraft) => void }) {
  const { busy, scene, onReadScene, onWrite } = props;
  const [tab, setTab] = useState<KeymapTab>('assign');
  const tabs = useId();
  const layerTabsId = useId();
  // The source key (an index into the stock-labelled positions); T by default.
  const [position, setPosition] = useState(indexT);
  // The layer shown; null follows the active layer. Viewing never selects a layer.
  const [viewLayer, setViewLayer] = useState<LayerTab | null>(null);
  const dev = scene?.images.dev;
  const active = activeLayerOf(scene);
  const mac = layerByte(scene) === 3;
  const refused = keyEditsRefused(scene);
  const activeTab: LayerTab | null = active ?? (mac ? 'mac' : null);
  const shownLayer = viewLayer ?? activeTab;
  const page = active === null ? undefined : scene?.images[programmingKeys[active]];
  const perLayer = tab === 'assign' || tab === 'macros';
  // The editors are shown for the active layer (and before any layer is known).
  const editing = perLayer && shownLayer !== 'mac' && !(typeof shownLayer === 'number' && shownLayer !== active);
  const layoutToggle = perLayer && typeof shownLayer === 'number' && dev ? <KeymapLayout {...props} layer={shownLayer} /> : null;
  const layerTabs = ([0, 1, 2, 'mac'] as const).map(layer => ({
    id: layer, label: layer === 'mac' ? 'Mac' : `Layer ${layer + 1}`, marker: layer === activeTab ? 'Active' : undefined,
  }));
  return (
    <div className="section-body">
      <div className="section-toolbar">
        <Tabs id={tabs} label="Keymap" value={tab} onChange={setTab}
          options={[{ id: 'assign', label: 'Assign' }, { id: 'macros', label: 'Macros' }, { id: 'combos', label: 'Combos' }, { id: 'strafe', label: 'Counter-strafe' }, { id: 'fnmap', label: 'Fn map' }]} />
        {perLayer && shownLayer !== null && <Tabs id={layerTabsId} label="Layer" size="small" value={shownLayer} onChange={setViewLayer} options={layerTabs} />}
        {perLayer && typeof shownLayer === 'number' && dev && shownLayer !== active && (
          <button className="quiet" type="button" disabled={busy || !dev}
            onClick={() => onWrite({ kind: 'dev', field: 'keyLayer', value: shownLayer }, `Select Programming layer ${shownLayer + 1}`)}>
            Use layer {shownLayer + 1}</button>
        )}
        {perLayer && shownLayer === 'mac' && dev && !mac && (
          <button className="quiet" type="button" disabled={busy || !dev}
            onClick={() => onWrite({ kind: 'dev', field: 'keyLayer', value: 3 }, 'Select the Mac layer')}>
            Use Mac layer</button>
        )}
        <span className="toolbar-spacer" />
        {dev ? <RefreshButton label="Read layers" disabled={busy} onClick={() => onReadScene(['dev', 'p1', 'p2', 'p3'])} />
          : <ReadButton disabled={busy} onClick={() => onReadScene(['dev', 'p1', 'p2', 'p3'])}>Read layers</ReadButton>}
      </div>
      <TabPanel tabs={tabs} value={tab}>
      <TabPanel tabs={layerTabsId} value={perLayer ? shownLayer : null}>
      {/* With an editor shown, the layout control sits in the row above its board. */}
      {!editing && layoutToggle}
      {refused && <p className="notice-inline alert" role="status">{macLayerReason} {mac ? 'Use layer 1, 2 or 3 to edit keys.' : ''}</p>}
      {perLayer && shownLayer === 'mac'
        ? <p className="hint" role="status">Mac layer can't be read yet. It swaps Win and Alt.</p>
        : perLayer && typeof shownLayer === 'number' && shownLayer !== active
          ? <p className="hint" role="status">Layer {shownLayer + 1} is not active.</p>
          : perLayer && <>
            {tab === 'assign' && <KeymapAssign {...props} page={page} position={position} setPosition={setPosition} onOpenMacros={() => setTab('macros')} boardControls={layoutToggle} />}
            {tab === 'macros' && <KeymapMacros {...props} page={page} position={position} setPosition={setPosition} draft={props.macroDraft} setDraft={props.setMacroDraft} boardControls={layoutToggle} />}
          </>}
      </TabPanel>
      {tab === 'combos' && <KeymapCombos {...props} />}
      {tab === 'strafe' && <CounterStrafe {...props} />}
      {tab === 'fnmap' && <KeymapFn {...props} />}
      </TabPanel>
    </div>
  );
}

const strafeNames = { off: 'Off', wasdDks: 'WASD DKS', snap: 'SNAP', mixed: 'WASD DKS with SNAP' } as const;

function CounterStrafe({ busy, scene, onWriteCounterStrafe }: WriteProps) {
  const dev = scene?.images.dev;
  const layer3 = scene?.images.p3;
  const strafe = layer3 ? readJ2w68CounterStrafe(layer3) : null;
  const refused = keyEditsRefused(scene);
  const strafeBlocked = busy || !dev || !layer3 || strafe === null || refused;
  return (
    <section className="card inspector" aria-label="Counter-strafe">
      <div className="card-head"><h3>Counter-strafe</h3>
        <Info>SNAP: the last pressed of A and D wins. Counter-strafe lives on layer 3: Studio switches to it, and it is saved with layer 3.</Info>
      </div>
      <div className="card-body">
        {/* The pressed button shows the mode; a line only for what the buttons cannot show. */}
        {refused ? <p className="hint" role="status">{macLayerReason}</p>
          : layer3 && dev && strafe === null ? <p className="hint" role="status">The current counter-strafe state is not recognised; no change is offered.</p>
            : layer3 && dev && strafe === 'mixed' && <p className="hint" role="status">Counter-strafe: {strafeNames[strafe]}.</p>}
        <div className="button-row">
          <button className="quiet" type="button" aria-pressed={strafe === 'off'} disabled={strafeBlocked} onClick={() => onWriteCounterStrafe('off')}>Off</button>
          <button className="quiet" type="button" aria-pressed={strafe === 'wasdDks'} disabled={strafeBlocked} onClick={() => onWriteCounterStrafe('wasdDks')}>WASD DKS</button>
          <button className="quiet" type="button" aria-pressed={strafe === 'snap'} disabled={strafeBlocked} onClick={() => onWriteCounterStrafe('snap')}>SNAP</button>
        </div>
      </div>
    </section>
  );
}
