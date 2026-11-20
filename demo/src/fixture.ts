// Labels and widths are illustrative. IDs are UI positions, not hardware codes.
const labels = [
  ['Esc', '1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '−', '=', 'Backspace', 'Del'],
  ['Tab', 'Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P', '[', ']', '\\', 'PgUp'],
  ['Caps', 'A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L', ';', "'", 'Enter', 'PgDn'],
  ['L Shift', 'Z', 'X', 'C', 'V', 'B', 'N', 'M', ',', '.', '/', 'R Shift', '↑', 'End'],
  ['L Ctrl', 'Win', 'L Alt', 'Space', 'R Alt', 'Fn', 'R Ctrl', '←', '↓', '→'],
];
const widths = new Map([
  ['Backspace', 2], ['Tab', 1.5], ['\\', 1.5], ['Caps', 1.75], ['Enter', 2.25],
  ['L Shift', 2.25], ['R Shift', 1.75], ['Space', 6.25],
  ['L Ctrl', 1.25], ['Win', 1.25], ['L Alt', 1.25], ['R Alt', 1.25],
]);

export const rows = labels.map((row, y) => row.map((label, x) => ({
  id: `key-${y}-${x}`,
  label,
  width: widths.get(label) ?? 1,
})));

export type KeySettings = { actuation: number; rapidTrigger: number };
export const defaults: Readonly<KeySettings> = { actuation: 5, rapidTrigger: 3 };
export const maxDemoValue = 10;
