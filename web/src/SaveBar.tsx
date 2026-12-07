import { useEffect, useRef, useState, type ReactNode } from 'react';
import { J2W68_DRIVER_SAVE_KEYS } from '../../protocol/j2w68_transaction';
import type { J2w68SaveRequest, LiveScene } from './liveReadSession';
import { autoSaveIdleMs, useAutoSave } from './autoSave';
import { outcomeUnknownMark, type UnsavedEntry, type UnsavedFamily } from './liveState';
import { activeLayerOf, keyEditsRefused, macLayerReason, programmingKeys, type WriteProps } from './sections/types';
import { Info, ReadButton } from './ui';

// The global save bar: how many changes are only in keyboard RAM, one Save for
// all of them, and a menu with every table and its own save action.
//
// Auto-save runs the same queue by itself once edits stop. It never retries: a
// table is attempted once per state of its unsaved changes, whether the attempt
// was automatic or a pressed button, so a save that was not confirmed stays with
// the user. It skips a blocked table (its reason is shown) instead of making it
// saveable, for example by switching layers. What a restore or a profile apply
// wrote and did not save is left to an explicit Save: the user was offered that
// save and chose (the run's confirmation says what stays unsaved).

const familyLabels: Record<UnsavedFamily, string> = {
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
const signatureOf = (entry: UnsavedEntry) => entry.changes.join('\n');
// Input that postpones an automatic save: the user is still editing.
const activityEvents = ['pointerdown', 'keydown', 'input', 'wheel'] as const;
// What an automatic save must wait for. A save disables every control, which would drop a value
// still being typed or dragged (`data-editing`), and would change what an open confirmation lists.
function autoSaveHold() {
  if (document.querySelector('[data-editing]')) return 'Auto-save waits for the value being edited.';
  if (document.querySelector('.confirm')) return 'Auto-save waits for the open confirmation.';
  return '';
}

export function SaveBar({ busy, scene, unsaved, selfSavedUnknown, onSave, onReadScene, failed, hold, holdOffersSaves, notices, alerts }: Pick<WriteProps,
  'busy' | 'scene' | 'unsaved' | 'selfSavedUnknown' | 'onReadScene'> & {
  onSave: (request: J2w68SaveRequest, label: string) => Promise<void> | void;
  // The last outcome is an alert or an error: the Save queue stops on it.
  failed: boolean;
  // A planned run or a calibration is in progress: nothing is saved automatically.
  hold: boolean;
  // The planned run in progress offered its own save steps (restore, profile apply).
  holdOffersSaves: boolean; notices?: ReactNode; alerts?: ReactNode;
}) {
  const [autoSave, setAutoSave] = useAutoSave();
  // The unsaved changes each table held when its save was last attempted.
  const attempted = useRef(new Map<UnsavedFamily, string>());
  // Tables that a run with its own save steps changed and left unsaved: only an explicit Save saves them.
  const [leftByRun, setLeftByRun] = useState<ReadonlySet<UnsavedFamily>>(new Set());
  const beforeRun = useRef<ReadonlyMap<UnsavedFamily, string> | null>(null);
  const [open, setOpen] = useState(false);
  const [running, setRunning] = useState(false);
  const [queueNote, setQueueNote] = useState('');
  // Why a due automatic save has not started (an edit in progress, an open confirmation).
  const [heldBy, setHeldBy] = useState('');
  // The latest props, read by the Save queue between its saves.
  const latest = useRef({ busy, scene, unsaved, failed, autoSave, hold, leftByRun });
  latest.current = { busy, scene, unsaved, failed, autoSave, hold, leftByRun };
  const active = activeLayerOf(scene);
  const count = unsaved.reduce((sum, entry) => sum + entry.changes.length, 0);
  const pending = new Set(unsaved.map(entry => entry.family));
  const pendingActions = saveOrder.filter(family => pending.has(family)).map(family => ({ family, ...saveActionOf(family, busy, scene) }));
  const firstBlocked = pendingActions.find(action => action.blocked && action.reason);
  // Every table is listed; layers other than the active one only when they hold unsaved changes.
  const rows = saveOrder.filter(family => family[0] !== 'p' || pending.has(family) || (active !== null && family === programmingKeys[active]));
  const showActiveLayer = active === null && ![...pending].some(family => family[0] === 'p');

  // A table auto-save may attempt: saveable, not attempted in this state, and no cut-off operation.
  const autoDue = (entry: UnsavedEntry, action: SaveAction) => !action.blocked && attempted.current.get(entry.family) !== signatureOf(entry)
    && !latest.current.leftByRun.has(entry.family) && !entry.changes.some(change => change.includes(outcomeUnknownMark));
  const due = autoSave && !hold && !busy && !running && !failed
    ? unsaved.filter(entry => autoDue(entry, saveActionOf(entry.family, busy, scene))).map(entry => `${entry.family}:${signatureOf(entry)}`).join('\n') : '';
  // Pending tables auto-save will not attempt (their own Save, or the Save button, still does).
  const left = autoSave && !running ? pendingActions.filter(action => !action.blocked
    && !autoDue(unsaved.find(entry => entry.family === action.family)!, action)).map(action => familyLabels[action.family]) : [];
  useEffect(() => {
    // A saved table starts afresh.
    for (const family of attempted.current.keys()) if (!unsaved.some(entry => entry.family === family)) attempted.current.delete(family);
    setLeftByRun(current => [...current].every(family => unsaved.some(entry => entry.family === family)) ? current
      : new Set([...current].filter(family => unsaved.some(entry => entry.family === family))));
  }, [unsaved]);
  useEffect(() => {
    if (hold) {
      beforeRun.current = holdOffersSaves ? new Map(latest.current.unsaved.map(entry => [entry.family, signatureOf(entry)])) : null;
      return;
    }
    const before = beforeRun.current;
    beforeRun.current = null;
    if (!before) return;
    const changed = latest.current.unsaved.filter(entry => before.get(entry.family) !== signatureOf(entry)).map(entry => entry.family);
    if (changed.length) setLeftByRun(current => new Set([...current, ...changed]));
  }, [hold, holdOffersSaves]);
  // When the user last edited, pressed or typed anything. An automatic queue starts each table's
  // save only after a full quiet period, so an edit made between two of its saves is not saved
  // without one: the queue stops there and starts again once edits pause.
  // On the monotonic clock: a change of the system time cannot cut the quiet period short.
  const lastActivity = useRef(-Infinity);
  useEffect(() => {
    const mark = () => { lastActivity.current = performance.now(); };
    for (const name of activityEvents) document.addEventListener(name, mark, true);
    return () => { for (const name of activityEvents) document.removeEventListener(name, mark, true); };
  }, []);
  const latestSaveAll = useRef(saveAll);
  latestSaveAll.current = saveAll;
  useEffect(() => {
    if (!due) return;
    const fire = () => {
      // Input the restart below did not see (one that arrived while the queue ran) still counts.
      const quiet = performance.now() - lastActivity.current;
      if (quiet < autoSaveIdleMs) { timer = setTimeout(fire, autoSaveIdleMs - quiet); return; }
      const reason = autoSaveHold();
      setHeldBy(reason);
      // While held, look again soon; the input that ends the hold restarts the full wait anyway.
      if (reason) timer = setTimeout(fire, 500);
      else latestSaveAll.current(true);
    };
    let timer = setTimeout(fire, autoSaveIdleMs);
    const restart = () => { clearTimeout(timer); timer = setTimeout(fire, autoSaveIdleMs); };
    for (const name of activityEvents) document.addEventListener(name, restart, true);
    return () => { clearTimeout(timer); setHeldBy(''); for (const name of activityEvents) document.removeEventListener(name, restart, true); };
  }, [due]);

  function saveOne(family: UnsavedFamily, action: SaveAction) {
    const entry = latest.current.unsaved.find(item => item.family === family);
    if (entry) attempted.current.set(family, signatureOf(entry));
    return onSave(action.request, action.label);
  }

  async function saveAll(auto = false) {
    // An automatic queue saves each table as it was when the queue started: a table whose changes
    // appeared or changed since (an edit made between two of its saves, however it was made) stops
    // it, and the idle timer starts it again.
    const atStart = new Map(latest.current.unsaved.map(entry => [entry.family, signatureOf(entry)]));
    setRunning(true);
    setQueueNote('');
    try {
      for (const family of saveOrder) {
        const now = latest.current;
        const entry = now.unsaved.find(item => item.family === family);
        if (!entry) continue;
        const action = saveActionOf(family, now.busy, now.scene);
        if (auto) {
          if (!now.autoSave || now.hold || now.failed || autoSaveHold() || performance.now() - lastActivity.current < autoSaveIdleMs) return;
          if (atStart.get(family) !== signatureOf(entry)) return;
          if (!autoDue(entry, action)) continue;
        } else if (action.blocked) { setQueueNote(`Stopped before ${familyLabels[family]}: ${action.reason || 'not ready.'}`); return; }
        await saveOne(family, action);
        // Wait until the save task has finished and rendered (each save clears the last outcome first).
        for (let i = 0; i < 1200 && (i < 2 || latest.current.busy); i++) await settle();
        const after = latest.current;
        if (after.busy || after.failed || after.unsaved.some(entry => entry.family === family)) {
          // An automatic run needs no queue note: the outcome's own alert says what happened.
          if (!auto) setQueueNote(`Stopped at ${familyLabels[family]}.`);
          return;
        }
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
        title={firstBlocked?.reason} onClick={() => saveAll()}>{running ? 'Saving…' : 'Save'}</button>}
      <button type="button" className="quiet small autosave-toggle" aria-pressed={autoSave}
        title="Save changes to the keyboard by itself once edits stop" onClick={() => setAutoSave(value => !value)}>Auto-save {autoSave ? 'on' : 'off'}</button>
      {count > 0 && firstBlocked && !busy && <span className="save-why">{firstBlocked.reason}</span>}
      {queueNote && <span className="save-why alert" role="status">{queueNote}</span>}
      {due && <span className="save-why" role="status">{heldBy || 'Saving when you pause…'}</span>}
      {autoSave && failed && count > 0 && !busy && !running && <span className="save-why" role="status">Auto-save waits after a problem.</span>}
      {!due && !busy && !failed && left.length > 0 && <span className="save-why" role="status">Not saved automatically ({left.join(', ')}): press Save.</span>}
      <div className="savebar-notices">{notices}</div>
      <section id="unsaved-list" className="unsaved-panel" aria-label="Unsaved changes" hidden={!open}>
        <div className="unsaved-head"><h3>Unsaved changes</h3>
          <Info>Changes stay in keyboard RAM until saved. {autoSave
            ? 'Auto-save saves each table once edits stop; a save that was not confirmed is not repeated.'
            : 'Auto-save is off: save with the buttons here.'} Releasing Fn on the keyboard also saves device settings and lighting.
            A page reload forgets this list; the keyboard keeps its unsaved changes until it reconnects or loses power.</Info>
        </div>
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
                onClick={() => saveOne(family, action)}>{action.button}</button>
            </li>;
          })}
          {showActiveLayer && <li><div className="save-row-text"><b>Layer</b> <span className="hint">{keyEditsRefused(scene) ? macLayerReason : 'Read the layers first.'}</span></div>
            <button className="quiet small" type="button" disabled>Save layer</button></li>}
        </ul>
        {selfSavedUnknown.length > 0 && <>
          <p className="status" role="status">Self-saving changes with an unknown outcome (they may already be saved):</p>
          <ul>{selfSavedUnknown.map((entry, i) => <li key={i}>{entry.text}</li>)}</ul>
        </>}
        <div className="button-row">
          <ReadButton className="quiet small" disabled={busy} onClick={() => onReadScene(J2W68_DRIVER_SAVE_KEYS)}>Read device settings and lighting</ReadButton>
          <ReadButton className="quiet small" disabled={busy} onClick={() => onReadScene(['me'])}>Read press effects</ReadButton>
        </div>
      </section>
    </div>
    {alerts}
    </div>
  );
}
