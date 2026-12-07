// The SU68's built-in Fn layer as stock MMPanel shows it on its J2W68 home
// screen (`view/keyboard/j2w68/navigationview.baml`, the Fn board and the list
// beside it; screenshots of MMPanel 5.4.1 with firmware 1.5.7, 2026-12-05).
// The firmware keeps this layer in its encrypted image and no known read
// returns it, so the map is fixed; only the state some combos change is read.
// Labels are MMPanel's: the short board legend and the longer list name.
// MMPanel's board draws RST on I; its list says O, and Fn + O was measured as
// the factory reset (docs/PROTOCOL.md "Calibration and Fn + O"), so it is on O.
import type { J2w68LightCfgField } from '../../protocol/j2w68_protocol';

// MMPanel's legend colours: green keys and media, blue switches, magenta brightness, pairing and
// layers, yellow key travel, red reset.
export type FnGroup = 'key' | 'switch' | 'mode' | 'travel' | 'reset';
export type FnState =
  | { kind: 'light'; field: J2w68LightCfgField }
  | { kind: 'winLock' }
  | { kind: 'layer'; value: number }
  | { kind: 'bank'; value: number };

export type FnEntry = {
  row: number; column: number;
  /** Held with Fn besides the key (the layer keys need Right Alt). */
  withRightAlt?: boolean;
  /** MMPanel's board legend (empty where its board shows none: Q and A are only in its list). */
  label: string;
  /** MMPanel's list name, when it differs from the legend. */
  name?: string;
  group: FnGroup;
  /** Measured on the SU68 (Fn + Right Alt + V/B/N/M and Fn + O, docs/PROTOCOL.md
   *  "Fn layer keys and the Mac layer" and "Calibration and Fn + O"); the rest is MMPanel's legend. */
  measured?: boolean;
  state?: FnState;
  warning?: string;
};

const fKeys: FnEntry[] = Array.from({ length: 12 }, (_, i) => ({ row: 0, column: i + 1, label: `F${i + 1}`, group: 'key' as const }));

export const su68FnLayer: readonly FnEntry[] = [
  { row: 0, column: 0, label: '3x Bri', name: '3x Bright', group: 'mode' },
  ...fKeys,
  { row: 0, column: 13, label: 'Calc', group: 'key' },
  { row: 1, column: 0, label: 'Back On/Off', group: 'switch', state: { kind: 'light', field: 'buttomActived' } },
  { row: 1, column: 1, label: '', name: 'Switch light mode', group: 'switch' },
  { row: 1, column: 9, label: 'RST', group: 'reset', measured: true,
    warning: 'Factory reset: every setting and the calibration return to the factory state.' },
  { row: 1, column: 10, label: 'Print', group: 'key' },
  { row: 1, column: 11, label: 'Slk', group: 'key' },
  { row: 1, column: 12, label: 'Pause', group: 'key' },
  { row: 1, column: 13, label: 'Enter On/Off', group: 'switch', state: { kind: 'light', field: 'enterActived' } },
  { row: 1, column: 14, label: 'Mute', group: 'key' },
  { row: 2, column: 0, label: 'Under On/Off', group: 'switch', state: { kind: 'light', field: 'circleActived' } },
  { row: 2, column: 1, label: '', name: 'Switch Under light', group: 'switch' },
  { row: 2, column: 4, label: 'Pair', group: 'mode' },
  { row: 2, column: 5, label: 'RT 1', group: 'travel', state: { kind: 'bank', value: 0 } },
  { row: 2, column: 6, label: 'RT 2', group: 'travel', state: { kind: 'bank', value: 1 } },
  { row: 2, column: 7, label: 'RT 3', group: 'travel', state: { kind: 'bank', value: 2 } },
  { row: 2, column: 8, label: 'RT Fix', group: 'travel' },
  { row: 2, column: 9, label: 'Insert', group: 'key' },
  { row: 2, column: 10, label: 'Home', group: 'key' },
  { row: 2, column: 11, label: 'PgUp', group: 'key' },
  { row: 2, column: 13, label: 'Single RGB On/Off', group: 'switch', state: { kind: 'light', field: 'topActived' } },
  { row: 2, column: 14, label: 'Vol+', group: 'key' },
  { row: 3, column: 4, withRightAlt: true, label: 'Layer1', group: 'mode', measured: true, state: { kind: 'layer', value: 0 } },
  { row: 3, column: 5, withRightAlt: true, label: 'Layer2', group: 'mode', measured: true, state: { kind: 'layer', value: 1 } },
  { row: 3, column: 6, withRightAlt: true, label: 'Layer3', group: 'mode', measured: true, state: { kind: 'layer', value: 2 } },
  { row: 3, column: 7, withRightAlt: true, label: 'MAC', group: 'mode', measured: true, state: { kind: 'layer', value: 3 } },
  { row: 3, column: 8, label: 'Del', group: 'key' },
  { row: 3, column: 9, label: 'End', group: 'key' },
  { row: 3, column: 10, label: 'PgDn', group: 'key' },
  { row: 3, column: 13, label: 'Bright+', group: 'mode' },
  { row: 3, column: 14, label: 'Vol-', group: 'key' },
  { row: 4, column: 1, label: 'WIN Lock', group: 'switch', state: { kind: 'winLock' } },
  { row: 4, column: 5, label: 'Play / Pause', group: 'key' },
  { row: 4, column: 12, label: 'Prev', group: 'key' },
  { row: 4, column: 13, label: 'Bright-', group: 'mode' },
  { row: 4, column: 14, label: 'Next', group: 'key' },
];

// MMPanel's list writes the key names this way ("Tab", "Caps", "Back", "PD").
const comboNames: Record<string, string> = { ESC: 'Esc', TAB: 'Tab', CAPS: 'Caps', ENTER: 'Enter', SPACE: 'Space', BACK: 'Back' };

/** The keys pressed with Fn, as text: "Fn + O", "Fn + Right Alt + V". */
export function fnCombo(entry: FnEntry, keyName: string) {
  return `Fn + ${entry.withRightAlt ? 'Right Alt + ' : ''}${comboNames[keyName] ?? keyName}`;
}

// MMPanel's list below its board: three columns, top to bottom (the board shows the rest).
const listColumns = [
  ['TAB', 'Q', 'CAPS', 'A', '\\', 'ENTER', '↑', '↓', '←', '→'],
  ['O', 'SPACE', 'BACK', 'PD', 'PU', 'DEL', 'ESC'],
  ['G', 'H', 'J', 'K', 'V', 'B', 'N', 'M', 'WIN'],
];
/** The entries MMPanel lists, by column. */
export function fnListed(labelOf: (row: number, column: number) => string) {
  return listColumns.map(names => names.map(name => su68FnLayer.find(entry => labelOf(entry.row, entry.column) === name)!));
}

export function fnEntryAt(row: number, column: number) {
  return su68FnLayer.find(entry => entry.row === row && entry.column === column);
}
