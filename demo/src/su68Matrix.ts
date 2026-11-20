// MMPanel's stock J2W68 layout (docs/MMPanel_STATIC_ANALYSIS.md).
// Nulls are unbound UI positions, not missing firmware records.
const labels = [
  ['ESC', '1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '-', '=', 'BACK', '~'],
  ['TAB', 'Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P', '[', ']', '\\', 'DEL'],
  ['CAPS', 'A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L', ';', "'", null, 'ENTER', 'PU'],
  ['SHIFT', 'Z', 'X', 'C', 'V', 'B', 'N', 'M', ',', '.', '/', null, 'SHIFT', '↑', 'PD'],
  ['CTRL', 'WIN', 'ALT', null, null, 'SPACE', null, null, null, 'ALT', 'FN', 'CTRL', '←', '↓', '→'],
];

export const su68Labels = labels;

export const su68Matrix = labels.flatMap((rowLabels, row) =>
  rowLabels.flatMap((label, column) => label === null ? [] : [{ row, column, label }]),
);
