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
// The bounds apply to the typed value itself, before rounding: a value just outside a
// bound (-0.001 mm, or 2.001 mm against raw 400) is refused, not rounded onto it.
export function travelRaw(text: string, min = 0, max = TRAVEL_RAW_MAX, floor = 0): number | null {
  if (text.trim() === '') return null;
  const mm = Number(text);
  if (!Number.isFinite(mm) || mm < 0) return null;
  const scaled = mm * TRAVEL_RAW_PER_MM;
  if (scaled < min - 1e-6 || scaled > max + 1e-6) return null;
  // `floor`: the lowest value above zero. Checked on what was entered, before rounding, so that
  // 0.049 mm is not taken as 0.050 mm and 0.001 mm is not taken as zero.
  if (floor > 0 && scaled > 0 && scaled < floor - 1e-6) return null;
  return Math.round(scaled) + 0;
}

// The seven magnetic fields as the Key travel editor names them, and a value as
// it is shown: on or off for the rapid trigger flag, millimetres for the rest.
export const magneticFieldNames = {
  rtFlag: 'rapid trigger', rtHead: 'RT head', rtPress: 'RT press', rtRelease: 'RT release',
  fixedPress: 'actuation point', fixedRelease: 'release point', fixedDead: 'deadzone',
} as const;
export type MagneticFieldKey = keyof typeof magneticFieldNames;
export const magneticValueText = (field: MagneticFieldKey, value: number) =>
  field === 'rtFlag' ? (value === 1 ? 'on' : value === 0 ? 'off' : `flag ${value}`)
    : field === 'rtHead' && value === 0 ? 'off' : `${travelMm(value)} mm`;

// The limits of stock MMPanel's RT view on this keyboard, seen on the operator's
// screen on 2026-12-06 with MMPanel 5.4.1.0 (docs/MMPanel_STATIC_ANALYSIS.md): Trig (RT press) and
// Release end at 3.400 mm, Head at 1.500 mm, Head 0 reads "OFF" ("full RT
// mode"), and Head + Trig never exceed 3.400 mm: moving one pulls the other
// back. Whether the firmware needs that sum is not measured; it is the stock
// screen's rule, which Studio follows outside debug mode.
export const RT_TRAVEL_RAW = 680;
export const RT_HEAD_RAW_MAX = 300;
// The lowest head above 0 (off): the stock slider's first step, 0.050 mm.
export const RT_HEAD_RAW_FLOOR = 10;
export type RtPairField = 'rtHead' | 'rtPress';
export const rtPairOther = (field: RtPairField): RtPairField => field === 'rtHead' ? 'rtPress' : 'rtHead';
// What the other field of the Head/Trig pair becomes when `field` is set to `value`, or null when
// it can stay. The other field only ever moves down, and never to a value outside its own range: a
// stored head above 1.500 mm that has to give way lands on 1.500 mm at most, and a head that would
// land between off and its lowest value goes off.
export function rtPairGivesWay(field: RtPairField, value: number, other: number): number | null {
  if (value + other <= RT_TRAVEL_RAW) return null;
  const rest = Math.max(0, RT_TRAVEL_RAW - value);
  if (field === 'rtHead') return rest;
  return rest < RT_HEAD_RAW_FLOOR ? 0 : Math.min(RT_HEAD_RAW_MAX, rest);
}
