import { useState } from 'react';
import { DraftMark } from '../ui';
import { detectLayout, planLayout } from '../winMacLayout';
import { keyEditsRefused, macLayerReason, programmingKeys, type WriteProps } from './types';

// Windows / Mac for the shown Programming layer: Mac swaps Left Win and Left Alt
// with two verified remaps (as the firmware Mac layer does); Windows resets them.
// Only the active layer can change, because KEY frames act on the active layer.
export function KeymapLayout({ busy, debug, scene, onWriteBatch, layer }: WriteProps & { layer: 0 | 1 | 2 }) {
  const dev = scene?.images.dev;
  const page = scene?.images[programmingKeys[layer]];
  const state = dev && page ? detectLayout(dev, layer, page) : null;
  // The checkbox choice holds only on the page it was made on.
  const [choice, setChoice] = useState<{ page: Uint8Array; value: boolean } | null>(null);
  const shownRightAlt = state?.rightAlt === 'mac';
  const rightAlt = choice && choice.page === page ? choice.value : shownRightAlt;
  const refused = keyEditsRefused(scene);
  const inactive = !!dev && dev[2] !== layer;
  const why = !state ? 'Read the layers first.' : refused ? macLayerReason : inactive ? `Use layer ${layer + 1} to change it.` : state.reason;
  const blocked = busy || !state || refused || inactive || state.layout === 'custom';
  const [error, setError] = useState('');
  function apply(target: 'windows' | 'mac', withRightAlt: boolean) {
    const plan = planLayout(dev, layer, page, target, withRightAlt);
    if (plan.kind === 'refused') { setError(plan.reason); return; }
    setError('');
    if (plan.kind === 'batch') onWriteBatch(plan.steps, plan.label);
  }
  const shown = state?.layout ?? null;
  return (
    <div className="layout-toggle" role="group" aria-label={`Layout of layer ${layer + 1}`}>
      <DraftMark active={choice !== null && choice.page === page && choice.value !== shownRightAlt} />
      <span className="layout-label">Layout</span>
      <div className="segmented">
        {(['windows', 'mac'] as const).map(target => (
          <button key={target} type="button" aria-pressed={shown === target} disabled={blocked}
            onClick={() => apply(target, target === 'mac' && rightAlt)}>{target === 'windows' ? 'Windows' : 'Mac'}</button>
        ))}
      </div>
      {shown === 'custom' && <span className="pill warn">Custom</span>}
      <label className="check">
        <input type="checkbox" checked={rightAlt} disabled={blocked || state?.rightAlt === 'other'}
          onChange={event => page && setChoice({ page, value: event.currentTarget.checked })} />
        Right Alt as Command
      </label>
      {shown === 'mac' && rightAlt !== shownRightAlt && (
        <button className="primary small" type="button" disabled={blocked} onClick={() => apply('mac', rightAlt)}>Apply</button>
      )}
      {(why || error) && <span className="hint" role="status">{error || why}</span>}
      {debug && <span className="hint debug-line">Mac: Left Win → Left Alt cell (row 5, column 2), Left Alt → Left Win cell (row 5, column 1); Right Alt → row 5, column 1.</span>}
    </div>
  );
}
