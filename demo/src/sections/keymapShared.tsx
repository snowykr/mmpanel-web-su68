import { su68Matrix } from '../su68Matrix';
import { Su68Board } from '../Su68Board';
import {
  J2W68_KEY_MODE, J2W68_MOUSE_ACTIONS, j2w68MediaLabel, j2w68MouseActionOf, isJ2w68MacroOrComboKey, decodeJ2w68KeyRecord,
} from '../../../tools/j2w68_protocol';
import { isJ2w68KeyRecordDefault } from '../../../tools/j2w68_expect';
import { keyLabel } from '../ui';

// Keys a macro or a Combo slot may use: stock-labelled keys other than Fn.
export const macroKeys = su68Matrix.filter(entry => isJ2w68MacroOrComboKey(entry.row, entry.column));
export const macroKeyOptions = macroKeys.map((entry, i) => [i, entry.label] as const);
export const keyIndexOf = (row: number, col: number) => macroKeys.findIndex(entry => entry.row === row && entry.column === col);
export const matrixIndexOf = (row: number, col: number) => su68Matrix.findIndex(entry => entry.row === row && entry.column === col);

export const modeNames: Record<number, string> = {
  [J2W68_KEY_MODE.MOD]: 'key', [J2W68_KEY_MODE.PROG]: 'macro', [J2W68_KEY_MODE.MEDIA]: 'media',
  [J2W68_KEY_MODE.FN]: 'FN', [J2W68_KEY_MODE.DKS]: 'DKS', [J2W68_KEY_MODE.SNAP]: 'SNAP',
};

const mouseName = (fields: { button: number; x: number; y: number; wheel: number }) => {
  const action = j2w68MouseActionOf(fields);
  return action ? `Mouse ${J2W68_MOUSE_ACTIONS.find(entry => entry.action === action)!.label.toLowerCase()}` : 'Mouse (custom)';
};

type KeyRecord = ReturnType<typeof decodeJ2w68KeyRecord>;

// A plain description of what a Programming record does.
export function assignmentText(record: KeyRecord, isDefault: boolean) {
  const lock = record.locked !== 0 ? ' · locked' : '';
  if (isDefault) return `Default${lock}`;
  const { mod, dks, media, layer, prog } = record;
  switch (record.mode) {
    case J2W68_KEY_MODE.PROG: return `Macro, ${prog.step} step(s)${lock}`;
    case J2W68_KEY_MODE.MEDIA: return `Media: ${j2w68MediaLabel(media.index, media.data) ?? 'custom code'}${lock}`;
    case J2W68_KEY_MODE.FN: return `Fn layer ${layer.layerNum === 0xff ? 'none' : layer.layerNum}${lock}`;
    case J2W68_KEY_MODE.DKS: return `DKS → ${dks.type === 0 ? keyLabel(dks.keyRow - 1, dks.keyCol)
      : dks.type === 1 ? mouseName({ button: dks.msButton, x: dks.msX, y: dks.msY, wheel: dks.msWheel }) : 'custom'}${lock}`;
    case J2W68_KEY_MODE.SNAP: return `SNAP${lock}`;
    case J2W68_KEY_MODE.MOD: {
      const target = mod.type === 0 ? `Key → ${keyLabel(mod.keyRow - 1, mod.keyCol)}`
        : mod.type === 1 ? mouseName({ button: mod.msButton, x: mod.msX, y: mod.msY, wheel: mod.msWheel }) : 'Remap (custom)';
      return `${target}${mod.mode === 2 ? ' · rapid fire' : ''}${lock}`;
    }
    default: return `Mode ${record.mode}${lock}`;
  }
}

// The source-key board of the Keymap section: one key selected, a short tag for
// keys that hold something other than their default.
export function KeymapBoard({ page, selected, onSelect, label = 'Keymap keys' }: {
  page: Uint8Array | undefined; selected: number; onSelect: (index: number) => void; label?: string;
}) {
  return (
    <Su68Board label={label} className="matrix-grid" renderKey={({ row, column, label: name }, style) => {
      const index = matrixIndexOf(row, column);
      const record = page ? decodeJ2w68KeyRecord(page, row, column) : null;
      const isDefault = page ? isJ2w68KeyRecordDefault(page, row, column) : true;
      const tag = record && !isDefault ? (record.locked !== 0 ? 'lock' : modeNames[record.mode] ?? `mode ${record.mode}`) : '';
      return (
        <button key={index} type="button" className={`key-cell${tag ? ' assigned' : ''}`} style={style} aria-pressed={index === selected}
          aria-label={`${name}, row ${row}, column ${column}${tag ? `, ${tag}` : ''}`} onClick={() => onSelect(index)}>
          <span className="key-label">{name}</span>
          {tag && <span className="key-value">{tag}</span>}
        </button>
      );
    }} />
  );
}
