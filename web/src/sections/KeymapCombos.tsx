import { useState } from 'react';
import { J2W68_COMBO_PAIRS, J2W68_COMBO_SLOTS, decodeJ2w68ComboPage } from '../../../protocol/j2w68_protocol';
import type { LiveScene } from '../liveReadSession';
import { Hint, SelectField, keyLabel, RefreshButton } from '../ui';
import type { WriteProps } from './types';
import { keyIndexOf, macroKeyOptions, macroKeys } from './keymapShared';

// Combo slots (self-saving): trigger keys held together type the command keys.

const noKey = -1;
const comboKeyOptions = [[noKey, 'none'] as const, ...macroKeyOptions];
const comboPairs = (keys: readonly number[]) => keys.filter(key => key !== noKey).map(key => ({ row: macroKeys[key].row + 1, col: macroKeys[key].column }));

export const pairsText = (list: { row: number; col: number }[], debug = false) => list.filter(({ row, col }) => !(row === 0xff && col === 0xff))
  .map(({ row, col }) => debug ? `${keyLabel(row - 1, col)} (row ${row}, column ${col})` : keyLabel(row - 1, col)).join(' + ') || '—';

export function KeymapCombos({ busy, debug, scene, onReadScene, onWrite }: WriteProps) {
  const [slot, setSlot] = useState(0);
  const [triggers, setTriggers] = useState<number[]>(() => [keyIndexOf(3, 1), keyIndexOf(3, 2), noKey, noKey, noKey]);
  const [commands, setCommands] = useState<number[]>(() => [keyIndexOf(2, 5), noKey, noKey, noKey, noKey]);
  const page = scene?.images.combo;
  const stored = page ? decodeJ2w68ComboPage(page)[slot] : null;
  const triggerKeys = comboPairs(triggers);
  const commandKeys = comboPairs(commands);
  const repeats = (keys: { row: number; col: number }[]) => new Set(keys.map(({ row, col }) => `${row},${col}`)).size !== keys.length;
  const triggerValid = triggerKeys.length >= 2 && !repeats(triggerKeys);
  const hasTriggers = stored?.triggers.some(({ row, col }) => !(row === 0xff && col === 0xff)) ?? false;
  const commandValid = commandKeys.length >= 1 && !repeats(commandKeys);
  const slotName = `Combo slot ${slot + 1}`;
  const unused = ({ row, col }: { row: number; col: number }) => row === 0xff && col === 0xff;
  const enabled = stored?.isActived === 1;
  const disabledSlot = stored?.isActived === 0;
  const hasCommands = stored ? !stored.commands.every(unused) : false;
  const allEnabled = page ? decodeJ2w68ComboPage(page).every(entry => entry.isActived === 1) : false;
  return (
    <section className="card inspector" aria-label="Combos">
      <div className="card-head">
        <h3>Combo slots</h3>
        <div className="card-actions">
          {page ? <RefreshButton label="Read Combo slots" disabled={busy} onClick={() => onReadScene(['combo', 'dev'])} />
            : <button className="primary" type="button" disabled={busy} onClick={() => onReadScene(['combo', 'dev'])}>Read Combo slots</button>}
        </div>
      </div>
      <div className="card-body">
        <Hint>Hold the trigger keys together to type the command keys. Combo changes save themselves. Turn Combo on under Device.</Hint>
        <ComboSlots scene={scene} debug={debug} selected={slot} onSelect={setSlot} />
        <SelectField label="Combo slot" value={slot} options={Array.from({ length: J2W68_COMBO_SLOTS }, (_, i) => [i, `Slot ${i + 1}`] as const)} onChange={setSlot} />
        {stored && <p className="hint" role="status">{slotName} holds trigger {pairsText(stored.triggers, debug)} and command {pairsText(stored.commands, debug)}; {enabled ? 'enabled' : disabledSlot ? 'disabled' : `is_actived ${stored.isActived}`}.</p>}
        <div className="key-picks">
          <span className="key-picks-label">Trigger keys</span>
          {triggers.map((key, i) => <SelectField key={`t${i}`} label={`Trigger key ${i + 1}`} value={key} options={comboKeyOptions}
            onChange={value => setTriggers(list => list.map((old, j) => j === i ? value : old))} />)}
        </div>
        <div className="key-picks">
          <span className="key-picks-label">Command keys</span>
          {commands.map((key, i) => <SelectField key={`c${i}`} label={`Command key ${i + 1}`} value={key} options={comboKeyOptions}
            onChange={value => setCommands(list => list.map((old, j) => j === i ? value : old))} />)}
        </div>
        <div className="button-row">
          <button className="primary" type="button" disabled={busy || !page || !triggerValid}
            onClick={() => onWrite({ kind: 'combo-trigger', slot, keys: triggerKeys }, `${slotName} trigger keys`)}>Set trigger keys</button>
          <button className="primary" type="button" disabled={busy || !page || !commandValid || !hasTriggers}
            onClick={() => onWrite({ kind: 'combo-command', slot, keys: commandKeys }, `${slotName} command keys`)}>Set command keys</button>
          <button className="quiet" type="button" disabled={busy || !page || !enabled}
            onClick={() => onWrite({ kind: 'combo-reset', slot }, `Reset ${slotName}`)}>Reset combo slot</button>
          <Hint>2–{J2W68_COMBO_PAIRS} trigger keys, 1–{J2W68_COMBO_PAIRS} command keys, no key twice. Set the triggers first.</Hint>
        </div>
        <div className="button-row">
          <button className="quiet" type="button" disabled={busy || !page || !enabled || !hasTriggers}
            onClick={() => onWrite({ kind: 'combo-active', slot, actived: 0 }, `Disable ${slotName}`)}>Disable combo slot</button>
          <button className="quiet" type="button" disabled={busy || !page || !disabledSlot || !hasCommands}
            onClick={() => onWrite({ kind: 'combo-active', slot, actived: 1 }, `Enable ${slotName}`)}>Enable combo slot</button>
          <button className="quiet" type="button" disabled={busy || !page || !allEnabled}
            onClick={() => onWrite({ kind: 'combo-clear' }, 'Clear all Combo slots')}>Clear all Combo slots</button>
          {disabledSlot && !hasCommands && <Hint>Set command keys to enable this slot.</Hint>}
          {page && !allEnabled && <Hint>Clear all needs every slot enabled.</Hint>}
        </div>
      </div>
    </section>
  );
}

function ComboSlots({ scene, debug, selected, onSelect }: { scene: LiveScene | null; debug: boolean; selected: number; onSelect: (slot: number) => void }) {
  const page = scene?.images.combo;
  if (!page) return <p className="hint" role="status">Read the Combo slots to show them.</p>;
  return (
    <div className="table-scroll"><table className="select-table">
      <caption>Combo slots</caption>
      <thead><tr><th scope="col">Slot</th><th scope="col">State</th><th scope="col">Trigger</th><th scope="col">Command</th></tr></thead>
      <tbody>{decodeJ2w68ComboPage(page).map(slot => <tr key={slot.slot} aria-selected={slot.slot === selected} onClick={() => onSelect(slot.slot)}>
        <td>{slot.slot + 1}</td><td>{slot.isActived === 1 ? 'enabled' : slot.isActived === 0 ? 'disabled' : `raw ${slot.isActived}`}</td>
        <td>{pairsText(slot.triggers, debug)}</td><td>{pairsText(slot.commands, debug)}</td>
      </tr>)}</tbody>
    </table></div>
  );
}
