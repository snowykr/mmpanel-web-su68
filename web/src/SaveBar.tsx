import { useRef, useState, type ReactNode } from 'react';
import { J2W68_DRIVER_SAVE_KEYS } from '../../protocol/j2w68_transaction';
import type { J2w68SaveRequest, LiveScene } from './liveReadSession';
import type { UnsavedEntry, UnsavedFamily } from './liveState';
import { activeLayerOf, keyEditsRefused, macLayerReason, programmingKeys, type WriteProps } from './sections/types';

// The global save bar: how many changes are only in keyboard RAM, one Save for
// all of them, and a menu with every table and its own save action.

export const familyLabels: Record<UnsavedFamily, string> = {
  m1: 'M1', m2: 'M2', m3: 'M3', p1: 'Layer 1', p2: 'Layer 2', p3: 'Layer 3', driver: 'Device settings & lighting', me: 'Press effects (MixEnter)',
};
const saveOrder: readonly UnsavedFamily[] = ['m1', 'm2', 'm3', 'p1', 'p2', 'p3', 'driver', 'me'];

type SaveAction = { request: J2w68SaveRequest; label: string; button: string; blocked: boolean; reason: string };

// Each table's save request and its guard (the predicates of the former save panel).
function saveActionOf(family: UnsavedFamily, busy: boolean, scene: LiveScene | null): SaveAction {
  if (family === 'm1' || family === 'm2' || family === 'm3') {
    const bank = Number(family[1]) as 1 | 2 | 3;
    const blocked = busy || !scene?.images[`m${bank}`];
    return { request: { kind: 'mag', bank: (bank - 1) as 0 | 1 | 2 }, label: `Save M${bank}`, button: `Save M${bank}`, blocked,
      reason: !scene?.images[`m${bank}`] ? `Read M${bank} first.` : '' };
  }
  if (family === 'driver') {
    const missing = J2W68_DRIVER_SAVE_KEYS.filter(key => !scene?.images[key]);
    return { request: { kind: 'driver' }, label: 'Save device settings and lighting', button: 'Save settings & lighting',
      blocked: busy || missing.length > 0, reason: missing.length > 0 ? 'Read device settings and lighting first.' : '' };
  }
  if (family === 'me') {
    return { request: { kind: 'mix-enter' }, label: 'Save MixEnter', button: 'Save press effects',
      blocked: busy || !scene?.images.me, reason: !scene?.images.me ? 'Read the press effects first.' : '' };
  }
  // A Programming layer saves only while it is the active layer.
  const layer = Number(family[1]) - 1 as 0 | 1 | 2;
  const active = activeLayerOf(scene);
  const hasPage = active !== null && scene?.images[programmingKeys[active]] !== undefined;
  const refused = keyEditsRefused(scene);
  return { request: { kind: 'key', layer }, label: `Save Programming layer ${layer + 1}`, button: `Save layer ${layer + 1}`,
    blocked: busy || !hasPage || active !== layer || refused,
    reason: refused ? macLayerReason : active !== layer ? `Use layer ${layer + 1} to save it.` : !hasPage ? 'Read the layers first.' : '' };
}

const settle = () => new Promise(resolve => setTimeout(resolve, 50));

export function SaveBar({ busy, scene, unsaved, selfSavedUnknown, onSave, onReadScene, failed, notices, alerts }: Pick<WriteProps,
  'busy' | 'scene' | 'unsaved' | 'selfSavedUnknown' | 'onReadScene'> & {
  onSave: (request: J2w68SaveRequest, label: string) => Promise<void> | void;
  // The last outcome is an alert or an error: the Save queue stops on it.
  failed: boolean; notices?: ReactNode; alerts?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [running, setRunning] = useState(false);
  const [queueNote, setQueueNote] = useState('');
  // The latest props, read by the Save queue between its saves.
  const latest = useRef({ busy, scene, unsaved, failed });
  latest.current = { busy, scene, unsaved, failed };
  const active = activeLayerOf(scene);
  const count = unsaved.reduce((sum, entry) => sum + entry.changes.length, 0);
  const pending = new Set(unsaved.map(entry => entry.family));
  const pendingActions = saveOrder.filter(family => pending.has(family)).map(family => ({ family, ...saveActionOf(family, busy, scene) }));
  const firstBlocked = pendingActions.find(action => action.blocked && action.reason);
  // Every table is listed; layers other than the active one only when they hold unsaved changes.
  const rows = saveOrder.filter(family => family[0] !== 'p' || pending.has(family) || (active !== null && family === programmingKeys[active]));
  const showActiveLayer = active === null && ![...pending].some(family => family[0] === 'p');

  async function saveAll() {
    setRunning(true);
    setQueueNote('');
    try {
      for (const family of saveOrder) {
        const now = latest.current;
        if (!now.unsaved.some(entry => entry.family === family)) continue;
        const action = saveActionOf(family, now.busy, now.scene);
        if (action.blocked) { setQueueNote(`Stopped before ${familyLabels[family]}: ${action.reason || 'not ready.'}`); return; }
        await onSave(action.request, action.label);
        // Wait until the save task has finished and rendered (each save clears the last outcome first).
        for (let i = 0; i < 1200 && (i < 2 || latest.current.busy); i++) await settle();
        const after = latest.current;
        if (after.busy || after.failed || after.unsaved.some(entry => entry.family === family)) { setQueueNote(`Stopped at ${familyLabels[family]}.`); return; }
      }
    } finally { setRunning(false); }
  }

  return (
    <div className="savebar-wrap">
    <div className="savebar">
      <button type="button" className={`unsaved-toggle${count ? ' has-unsaved' : ''}`} aria-expanded={open} aria-controls="unsaved-list"
        onClick={() => setOpen(value => !value)}>
        {count === 0 ? 'All saved' : `${count} unsaved`}{selfSavedUnknown.length > 0 ? ` · ${selfSavedUnknown.length} unknown` : ''}
        <span aria-hidden="true"> ▾</span>
      </button>
      {count > 0 && <button className="primary save-all" type="button" disabled={busy || running || pendingActions.some(action => action.blocked)}
        title={firstBlocked?.reason} onClick={saveAll}>{running ? 'Saving…' : 'Save'}</button>}
      {count > 0 && firstBlocked && !busy && <span className="save-why">{firstBlocked.reason}</span>}
      {queueNote && <span className="save-why alert" role="status">{queueNote}</span>}
      <div className="savebar-notices">{notices}</div>
      <section id="unsaved-list" className="unsaved-panel" aria-label="Unsaved changes" hidden={!open}>
        <p className="hint">Changes stay in keyboard RAM until saved. Releasing Fn on the keyboard also saves device settings and lighting.</p>
        {unsaved.length === 0 && <p className="hint" role="status">No unsaved changes recorded in this session.</p>}
        <ul className="save-rows">
          {rows.map(family => {
            const action = saveActionOf(family, busy, scene);
            const entry = unsaved.find(item => item.family === family);
            return <li key={family} className={entry ? 'pending' : undefined}>
              <div className="save-row-text">
                {entry ? <><b>{familyLabels[family]}:</b> {entry.changes.join('; ')}
                  {family === 'driver' && <span className="hint"> (may already be saved by a Fn press)</span>}</>
                  : <><b>{familyLabels[family]}</b> <span className="hint">no recorded change</span></>}
                {entry && action.blocked && action.reason && <span className="hint"> · {action.reason}</span>}
              </div>
              <button className={entry ? 'primary small' : 'quiet small'} type="button" disabled={action.blocked}
                onClick={() => onSave(action.request, action.label)}>{action.button}</button>
            </li>;
          })}
          {showActiveLayer && <li><div className="save-row-text"><b>Layer</b> <span className="hint">{keyEditsRefused(scene) ? macLayerReason : 'Read the layers first.'}</span></div>
            <button className="quiet small" type="button" disabled>Save layer</button></li>}
        </ul>
        {selfSavedUnknown.length > 0 && <>
          <p className="status" role="status">Self-saving changes with an unknown outcome (they may already be saved):</p>
          <ul>{selfSavedUnknown.map((entry, i) => <li key={i}>{entry.text}</li>)}</ul>
        </>}
        <p className="hint">A page reload forgets this list; the keyboard keeps its unsaved changes until it reconnects or loses power.</p>
        <div className="button-row">
          <button className="quiet small" type="button" disabled={busy} onClick={() => onReadScene(J2W68_DRIVER_SAVE_KEYS)}>Read device settings and lighting</button>
          <button className="quiet small" type="button" disabled={busy} onClick={() => onReadScene(['me'])}>Read press effects</button>
        </div>
      </section>
    </div>
    {alerts}
    </div>
  );
}
