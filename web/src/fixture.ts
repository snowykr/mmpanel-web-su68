import { su68LayoutRows, type Su68Key } from './su68Layout';

// Labels are illustrative. IDs are UI positions, not hardware codes: `key-y-x`
// is the x-th bound stock position of row y, so draft IDs are unchanged by the
// geometry. Positions and widths come from the stock layout (su68Layout.ts).
// The right-hand column follows the names the keyboard reports there
// (docs/PROTOCOL.md coordinate passes): ` (stock ~), Del, PgUp, PgDn.
const labels = [
  ['Esc', '1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '−', '=', 'Backspace', '`'],
  ['Tab', 'Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P', '[', ']', '\\', 'Del'],
  ['Caps', 'A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L', ';', "'", 'Enter', 'PgUp'],
  ['L Shift', 'Z', 'X', 'C', 'V', 'B', 'N', 'M', ',', '.', '/', 'R Shift', '↑', 'PgDn'],
  ['L Ctrl', 'Win', 'L Alt', 'Space', 'R Alt', 'Fn', 'R Ctrl', '←', '↓', '→'],
];

export type FixtureKey = { id: string; label: string; geometry: Su68Key };

export const rows: FixtureKey[][] = su68LayoutRows.map((keys, y) => keys.map((geometry, x) => ({
  id: `key-${y}-${x}`,
  label: labels[y][x],
  geometry,
})));
