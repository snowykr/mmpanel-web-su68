// MMPanel's stock J2W68 layout (docs/MMPanel_STATIC_ANALYSIS.md), derived
// from the vendor geometry in su68Layout.ts. Nulls are unbound UI positions,
// not missing firmware records.
import { SU68_COLUMNS, SU68_ROWS, su68Layout } from './su68Layout.ts';

const labels: (string | null)[][] = Array.from({ length: SU68_ROWS }, () => Array<string | null>(SU68_COLUMNS).fill(null));
for (const { row, column, label } of su68Layout) labels[row][column] = label;

export const su68Labels: readonly (readonly (string | null)[])[] = labels;

export const su68Matrix = labels.flatMap((rowLabels, row) =>
  rowLabels.flatMap((label, column) => label === null ? [] : [{ row, column, label }]),
);
