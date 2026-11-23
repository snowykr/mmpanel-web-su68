// SU68 key geometry from MMPanel 5.4.1.0's stock J2W68 view
// `view/keyboard/j2w68/magcfg/magcfgview.baml` (decoded XAML, grid `gdKB`,
// 686 × 202 px; see docs/MMPanel_STATIC_ANALYSIS.md "Stock magnetic key
// coordinates"). Each entry is one `MagCfgButton`: RowNum, ColNum, Content,
// Margin left and top, and Width, in vendor pixels; every key is 38 px high.
// The calibration view (`magcalview.baml`) uses the identical geometry.
// Keys sit on a 43 px horizontal and 41 px vertical pitch with a 3 px gap, so
// one key unit (u) is 43 px: a 1u key is 40 px wide and the board is 16u × 5u.
// The seven unbound stock positions (2,12), (3,11), (4,3), (4,4), (4,6), (4,7)
// and (4,8) have no button and are not keys.
const vendorKeys = [
  [0, 0, 'ESC', 0, 0, 40],
  [0, 1, '1', 43, 0, 40],
  [0, 2, '2', 86, 0, 40],
  [0, 3, '3', 129, 0, 40],
  [0, 4, '4', 172, 0, 40],
  [0, 5, '5', 215, 0, 40],
  [0, 6, '6', 258, 0, 40],
  [0, 7, '7', 301, 0, 40],
  [0, 8, '8', 344, 0, 40],
  [0, 9, '9', 387, 0, 40],
  [0, 10, '0', 430, 0, 40],
  [0, 11, '-', 473, 0, 40],
  [0, 12, '=', 516, 0, 40],
  [0, 13, 'BACK', 559, 0, 83],
  [0, 14, '~', 645, 0, 40],
  [1, 0, 'TAB', 0, 41, 61],
  [1, 1, 'Q', 64, 41, 40],
  [1, 2, 'W', 107, 41, 40],
  [1, 3, 'E', 150, 41, 40],
  [1, 4, 'R', 193, 41, 40],
  [1, 5, 'T', 236, 41, 40],
  [1, 6, 'Y', 279, 41, 40],
  [1, 7, 'U', 322, 41, 40],
  [1, 8, 'I', 365, 41, 40],
  [1, 9, 'O', 408, 41, 40],
  [1, 10, 'P', 451, 41, 40],
  [1, 11, '[', 494, 41, 40],
  [1, 12, ']', 537, 41, 40],
  [1, 13, '\\', 580, 41, 62],
  [1, 14, 'DEL', 645, 41, 40],
  [2, 0, 'CAPS', 0, 82, 75],
  [2, 1, 'A', 78, 82, 40],
  [2, 2, 'S', 121, 82, 40],
  [2, 3, 'D', 164, 82, 40],
  [2, 4, 'F', 207, 82, 40],
  [2, 5, 'G', 250, 82, 40],
  [2, 6, 'H', 293, 82, 40],
  [2, 7, 'J', 336, 82, 40],
  [2, 8, 'K', 379, 82, 40],
  [2, 9, 'L', 422, 82, 40],
  [2, 10, ';', 465, 82, 40],
  [2, 11, "'", 508, 82, 40],
  [2, 13, 'ENTER', 551, 82, 91],
  [2, 14, 'PU', 645, 82, 40],
  [3, 0, 'SHIFT', 0, 123, 97],
  [3, 1, 'Z', 100, 123, 40],
  [3, 2, 'X', 143, 123, 40],
  [3, 3, 'C', 186, 123, 40],
  [3, 4, 'V', 229, 123, 40],
  [3, 5, 'B', 272, 123, 40],
  [3, 6, 'N', 315, 123, 40],
  [3, 7, 'M', 358, 123, 40],
  [3, 8, ',', 401, 123, 40],
  [3, 9, '.', 444, 123, 40],
  [3, 10, '/', 487, 123, 40],
  [3, 12, 'SHIFT', 530, 123, 69],
  [3, 13, '↑', 602, 123, 40],
  [3, 14, 'PD', 645, 123, 40],
  [4, 0, 'CTRL', 0, 164, 55],
  [4, 1, 'WIN', 58, 164, 55],
  [4, 2, 'ALT', 116, 164, 55],
  [4, 5, 'SPACE', 174, 164, 253],
  [4, 9, 'ALT', 430, 164, 40],
  [4, 10, 'FN', 473, 164, 40],
  [4, 11, 'CTRL', 516, 164, 40],
  [4, 12, '←', 559, 164, 40],
  [4, 13, '↓', 602, 164, 40],
  [4, 14, '→', 645, 164, 40],
] as const;

export const SU68_PITCH_PX = 43;
export const SU68_ROW_PITCH_PX = 41;
export const SU68_GAP_PX = 3;
export const SU68_KEY_HEIGHT_PX = 38;
export const SU68_ROWS = 5;
export const SU68_COLUMNS = 15;
/** Extent of the drawn keys in vendor pixels (the last key ends at 645 + 40). */
export const SU68_BOARD_PX = { width: 685, height: 202 } as const;
/** Board size in key units, each row's footprint including its trailing gap. */
export const SU68_BOARD_UNITS = { width: 16, height: 5 } as const;

export type Su68Key = {
  row: number;
  column: number;
  /** Stock MMPanel legend. */
  label: string;
  /** Vendor pixels: left and top margin, width and height of the button. */
  px: { left: number; top: number; width: number; height: number };
  /** Key units (1u = 43 px): position and footprint including the 3 px gap. */
  x: number;
  y: number;
  w: number;
  h: number;
};

export const su68Layout: readonly Su68Key[] = vendorKeys.map(([row, column, label, left, top, width]) => ({
  row, column, label,
  px: { left, top, width, height: SU68_KEY_HEIGHT_PX },
  x: left / SU68_PITCH_PX,
  y: top / SU68_ROW_PITCH_PX,
  w: (width + SU68_GAP_PX) / SU68_PITCH_PX,
  h: 1,
}));

export const su68LayoutRows: readonly (readonly Su68Key[])[] = Array.from({ length: SU68_ROWS },
  (_, row) => su68Layout.filter(key => key.row === row));

/** Percent box of a key inside a board drawn at the vendor aspect ratio. */
export function su68KeyBox(key: Su68Key) {
  const pct = (value: number, of: number) => `${(value / of * 100).toFixed(4)}%`;
  return {
    left: pct(key.px.left, SU68_BOARD_PX.width),
    top: pct(key.px.top, SU68_BOARD_PX.height),
    width: pct(key.px.width, SU68_BOARD_PX.width),
    height: pct(key.px.height, SU68_BOARD_PX.height),
  };
}
