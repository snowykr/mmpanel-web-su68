// The SU68's magnetic values are stored as raw 16-bit integers. Studio shows
// them at the scale of stock MMPanel's Rapid Trigger view for this board: raw
// ÷ 200 with three decimals (CZTextValueJWConverter), so 180 reads 0.900 mm
// and one raw unit is 0.005 mm. That is the stock display scale; the
// hand-pressed threshold trials fit it, but it is not a calibrated unit
// (docs/MMPanel_STATIC_ANALYSIS.md, "J2W68 magnetic settings").
// Conversion happens only here: state, comparisons and frames stay raw.
export const TRAVEL_RAW_PER_MM = 200;
export const TRAVEL_RAW_MAX = 65535;

export const travelMm = (raw: number) => (raw / TRAVEL_RAW_PER_MM).toFixed(3);

// The raw value of a typed millimetre text, rounded to the nearest raw unit;
// null when it is not a number or lies outside the 16-bit field.
export function travelRaw(text: string): number | null {
  if (text.trim() === '') return null;
  const mm = Number(text);
  if (!Number.isFinite(mm)) return null;
  const raw = Math.round(mm * TRAVEL_RAW_PER_MM);
  return raw >= 0 && raw <= TRAVEL_RAW_MAX ? raw : null;
}
