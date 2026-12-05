import { useState } from 'react';
import { J2W68_DRIVER_SAVE_KEYS } from '../../tools/j2w68_transaction';
import type { UnsavedFamily } from './liveState';
import { activeLayerOf, programmingKeys, type WriteProps } from './sections/types';

// The global save bar: what is unsaved in keyboard RAM and every save action.

export const familyLabels: Record<UnsavedFamily, string> = {
  m1: 'M1', m2: 'M2', m3: 'M3', p1: 'Layer 1', p2: 'Layer 2', p3: 'Layer 3', driver: 'Device settings & lighting', me: 'Press effects (MixEnter)',
};

export function SaveBar({ busy, scene, unsaved, selfSavedUnknown, onSave, onReadScene }: Pick<WriteProps,
  'busy' | 'scene' | 'unsaved' | 'selfSavedUnknown' | 'onSave' | 'onReadScene'>) {
  const [open, setOpen] = useState(false);
  const active = activeLayerOf(scene);
  const hasPage = active !== null && scene?.images[programmingKeys[active]] !== undefined;
  const driverMissing = J2W68_DRIVER_SAVE_KEYS.filter(key => !scene?.images[key]);
  const count = unsaved.reduce((sum, entry) => sum + entry.changes.length, 0);
  const pending = new Set(unsaved.map(entry => entry.family));
  const mark = (family: UnsavedFamily) => pending.has(family) ? ' has-unsaved' : '';
  return (
    <div className="savebar">
      <button type="button" className={`unsaved-toggle${count ? ' has-unsaved' : ''}`} aria-expanded={open} aria-controls="unsaved-list"
        onClick={() => setOpen(value => !value)}>
        {count === 0 ? 'No unsaved changes' : `${count} unsaved change${count === 1 ? '' : 's'}`}{selfSavedUnknown.length > 0 ? ` · ${selfSavedUnknown.length} unknown` : ''}
        <span aria-hidden="true"> ▾</span>
      </button>
      <div className="save-actions" role="group" aria-label="Save to keyboard">
        {([1, 2, 3] as const).map(bank => (
          <button key={bank} className={`save${mark(`m${bank}`)}`} type="button" disabled={busy || !scene?.images[`m${bank}`]}
            onClick={() => onSave({ kind: 'mag', bank: (bank - 1) as 0 | 1 | 2 }, `Save M${bank}`)}>Save M{bank}</button>
        ))}
        <button className={`save${active !== null ? mark(programmingKeys[active]) : ''}`} type="button" disabled={busy || !hasPage}
          onClick={() => active !== null && onSave({ kind: 'key', layer: active }, `Save Programming layer ${active + 1}`)}>
          {active === null ? 'Save layer' : `Save layer ${active + 1}`}</button>
        <button className={`save${mark('driver')}`} type="button" disabled={busy || driverMissing.length > 0}
          title={driverMissing.length > 0 ? 'Read device settings and lighting first' : undefined}
          onClick={() => onSave({ kind: 'driver' }, 'Save device settings and lighting')}>Save settings & lighting</button>
        <button className={`save${mark('me')}`} type="button" disabled={busy || !scene?.images.me}
          title={!scene?.images.me ? 'Read the press effects first' : undefined}
          onClick={() => onSave({ kind: 'mix-enter' }, 'Save MixEnter')}>Save press effects</button>
      </div>
      <p className="save-note">Changes stay in keyboard RAM until saved. Releasing Fn saves settings & lighting.</p>
      <section id="unsaved-list" className="unsaved-panel" aria-label="Unsaved changes" hidden={!open}>
        {unsaved.length === 0 ? <p className="hint" role="status">No unsaved changes recorded in this session.</p> : <>
          <ul>{unsaved.map(entry => <li key={entry.family}><b>{familyLabels[entry.family]}:</b> {entry.changes.join('; ')}
            {entry.family === 'driver' && <span className="hint"> (may already be saved by a Fn press)</span>}</li>)}</ul>
        </>}
        {selfSavedUnknown.length > 0 && <>
          <p className="status" role="status">Self-saving changes with an unknown outcome (they may already be saved):</p>
          <ul>{selfSavedUnknown.map((entry, i) => <li key={i}>{entry.text}</li>)}</ul>
        </>}
        <p className="hint">A page reload forgets this list; the keyboard keeps its unsaved changes until it reconnects or loses power.</p>
        <div className="button-row">
          <button className="quiet" type="button" disabled={busy} onClick={() => onReadScene(J2W68_DRIVER_SAVE_KEYS)}>Read device settings and lighting</button>
          <button className="quiet" type="button" disabled={busy} onClick={() => onReadScene(['me'])}>Read press effects</button>
        </div>
        {driverMissing.length > 0 && <p className="hint">Saving settings & lighting needs device settings, lighting, presets, underglow and per-key colours read first.</p>}
      </section>
    </div>
  );
}
