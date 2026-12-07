import type { JSX } from 'react';

// Small original line icons for lighting effects. Each sits above its text
// label on the effect tile grid, so the icons are decorative (aria-hidden).
// Drawn on a 24 × 24 grid within roughly 3–21, currentColor only.

const KEY = 4.4;
const KEY_POS = [3.4, 9.8, 16.2];

// A small lightning bolt marking the APM (typing-speed) underglow modes.
const bolt = <path d="M13 14l-3 3.5h4l-3 3.5" />;

// Shaded bars from lit to dark (Gradient, APM gradient).
function rampBars(y: number, h: number): JSX.Element {
  return (
    <>
      {[1, 0.65, 0.35, 0.1].map((o, i) => (
        <rect key={i} x={3.5 + i * 4.75} y={y} width={2.5} height={h} rx={0.6} fill="currentColor" fillOpacity={o} strokeOpacity={Math.max(o, 0.3)} />
      ))}
    </>
  );
}

// 3 × 3 key grid, each key filled with the given opacity (0 = outline only).
function keyGrid(fill: (row: number, col: number) => number): JSX.Element {
  return (
    <>
      {KEY_POS.flatMap((y, row) =>
        KEY_POS.map((x, col) => {
          const o = fill(row, col);
          return (
            <rect
              key={`${row}-${col}`}
              x={x}
              y={y}
              width={KEY}
              height={KEY}
              rx={1}
              fill={o > 0 ? 'currentColor' : 'none'}
              fillOpacity={o > 0 ? o : undefined}
              strokeOpacity={o > 0 ? Math.max(o, 0.3) : 0.5}
            />
          );
        }),
      )}
    </>
  );
}

const icons: Record<string, JSX.Element> = {
  EQ: <path d="M5 20v-6M9.5 20V8M14 20v-9M18.5 20V4" />,
  Normal: (
    <>
      {[6, 13].flatMap((y) =>
        [3.5, 9.75, 16].map((x) => (
          <rect key={`${x}-${y}`} x={x} y={y} width={4.5} height={5} rx={1} fill="currentColor" fillOpacity={0.55} />
        )),
      )}
    </>
  ),
  Breath: (
    <>
      <circle cx={12} cy={12} r={2.5} fill="currentColor" />
      <circle cx={12} cy={12} r={5.5} strokeOpacity={0.7} />
      <circle cx={12} cy={12} r={8.5} strokeOpacity={0.35} />
    </>
  ),
  Gradient: rampBars(5, 14),
  Stream: (
    <>
      <path d="M4 7l5 5-5 5" strokeOpacity={0.35} />
      <path d="M10 7l5 5-5 5" strokeOpacity={0.65} />
      <path d="M16 7l5 5-5 5" />
    </>
  ),
  Star: (
    <>
      <path d="M10 3c.5 5.5 1.5 6.5 7 7-5.5.5-6.5 1.5-7 7-.5-5.5-1.5-6.5-7-7 5.5-.5 6.5-1.5 7-7z" />
      <path d="M18 15v4M16 17h4" />
      <circle cx={18} cy={5} r={1} fill="currentColor" stroke="none" />
    </>
  ),
  Roll: (
    <>
      <ellipse cx={7} cy={12} rx={3} ry={7} />
      <path d="M7 5h10M7 19h10M17 5a3 7 0 0 1 0 14" />
      <path d="M12 5a3 7 0 0 1 0 14" strokeOpacity={0.5} />
    </>
  ),
  Ripple: (
    <>
      <circle cx={12} cy={4.5} r={1.3} fill="currentColor" stroke="none" />
      <ellipse cx={12} cy={14.5} rx={3.5} ry={2} />
      <ellipse cx={12} cy={14.5} rx={9} ry={5.3} strokeOpacity={0.5} />
    </>
  ),
  Wind: <path d="M3 8h10.5a2.5 2.5 0 1 0-2.5-2.5M3 12h15a3 3 0 1 1-3 3M3 16h6" />,
  Seagull: (
    <>
      <path d="M3 10c3-3 6.5-2.5 9 2 2.5-4.5 6-5 9-2" />
      <path d="M6 17c1.2-1.2 2.6-1 3.5.8.9-1.8 2.3-2 3.5-.8" strokeOpacity={0.6} />
    </>
  ),
  Ladder: <path d="M7 3v18M17 3v18M7 7h10M7 12h10M7 17h10" />,
  Rain: <path d="M8 4l-2 5M14 4l-2 5M20 4l-2 5M5 13l-2 5M11 13l-2 5M17 13l-2 5" />,
  Cross: (
    <>
      <circle cx={12} cy={12} r={2} fill="currentColor" />
      <path d="M12 8.5V3M9.5 5.5L12 3l2.5 2.5M12 15.5V21M9.5 18.5L12 21l2.5-2.5M8.5 12H3M5.5 9.5L3 12l2.5 2.5M15.5 12H21M18.5 9.5L21 12l-2.5 2.5" />
    </>
  ),
  Bump: (
    <>
      <path d="M3 19C4.5 3 7.5 3 9 19c1.3-13 3.7-13 5 0 .9-6.7 2.6-6.7 3.5 0" />
      <circle cx={20} cy={17.5} r={1.5} fill="currentColor" stroke="none" />
    </>
  ),
  Wave: <path d="M3 12c1.5-6 4.5-6 6 0s4.5 6 6 0 4.5-6 6 0" />,
  Rotation: <path d="M20 12a8 8 0 1 1-2.34-5.66M14.66 6.34h3v-3" />,
  Horse: (
    <>
      <path d="M12 3v2M4 9c2-2.7 5-4 8-4s6 1.3 8 4H4zM7 9v10M12 9v10M17 9v10" />
      <circle cx={7} cy={12} r={1.4} fill="currentColor" stroke="none" />
      <circle cx={12} cy={15} r={1.4} fill="currentColor" stroke="none" />
      <circle cx={17} cy={11} r={1.4} fill="currentColor" stroke="none" />
    </>
  ),
  Donut: (
    <path
      d="M12 4a8 8 0 1 0 0 16 8 8 0 1 0 0-16zm0 4.5a3.5 3.5 0 1 1 0 7 3.5 3.5 0 1 1 0-7z"
      fill="currentColor"
      fillOpacity={0.25}
      fillRule="evenodd"
    />
  ),
  Love: (
    <path
      d="M12 20s-7.5-4.6-7.5-10A4.2 4.2 0 0 1 12 7.4 4.2 4.2 0 0 1 19.5 10c0 5.4-7.5 10-7.5 10z"
      fill="currentColor"
      fillOpacity={0.2}
    />
  ),
  MOBA: (
    <>
      <path d="M5 19V5h14M5 19h14V5" strokeOpacity={0.55} />
      <path d="M5 19L19 5" />
      <circle cx={5} cy={19} r={2} fill="currentColor" />
      <circle cx={19} cy={5} r={2} fill="currentColor" />
    </>
  ),
  FPS: (
    <>
      <circle cx={12} cy={12} r={6} />
      <path d="M12 3v5M12 16v5M3 12h5M16 12h5" />
      <circle cx={12} cy={12} r={1} fill="currentColor" stroke="none" />
    </>
  ),
  Helix: (
    <>
      <path d="M8 3c0 3 8 6 8 9s-8 6-8 9M16 3c0 3-8 6-8 9s8 6 8 9" />
      <path d="M8.6 4.5h6.8M8 12h8M8.6 19.5h6.8" strokeOpacity={0.5} />
    </>
  ),
  None: (
    <>
      <circle cx={12} cy={12} r={8} />
      <path d="M6.3 6.3l11.4 11.4" />
    </>
  ),
  Associate: (
    <path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1" />
  ),
  Dark: <path d="M20 14.5A8.5 8.5 0 1 1 9.5 4 7.5 7.5 0 0 0 20 14.5z" fill="currentColor" fillOpacity={0.2} />,
  'APM gradient': (
    <>
      {rampBars(3.5, 8)}
      {bolt}
    </>
  ),
  'APM stream': (
    <>
      <path d="M4 4l4 4-4 4" strokeOpacity={0.35} />
      <path d="M10 4l4 4-4 4" strokeOpacity={0.65} />
      <path d="M16 4l4 4-4 4" />
      {bolt}
    </>
  ),
  'APM reptile': (
    <>
      <path d="M3 8c1.5-4 3.5-4 5 0s3.5 4 5 0 3.5-4 5 0" />
      <circle cx={19.5} cy={8} r={1.5} fill="currentColor" stroke="none" />
      {bolt}
    </>
  ),
  Static: <rect x={4} y={4} width={16} height={16} rx={3} fill="currentColor" fillOpacity={0.7} />,
  Blink: (
    <>
      <circle cx={7} cy={12} r={4} fill="currentColor" />
      <circle cx={17} cy={12} r={4} strokeOpacity={0.6} />
    </>
  ),
  Timer: (
    <>
      <circle cx={12} cy={13.5} r={7} />
      <path d="M10 3h4M12 3v3.5M18 7l1.5-1.5M12 13.5l3-3" />
    </>
  ),
  Laser: (
    <>
      <path d="M3 12h12" />
      <path d="M5 9h7M5 15h7" strokeOpacity={0.35} />
      <circle cx={18} cy={12} r={3} fill="currentColor" stroke="none" />
      <path d="M18 5v2M18 17v2" />
    </>
  ),
  'Single key': keyGrid((r, c) => (r === 1 && c === 1 ? 1 : 0)),
  Area: keyGrid((r, c) => {
    const d = Math.abs(r - 1) + Math.abs(c - 1);
    return d === 0 ? 1 : d === 1 ? 0.4 : 0;
  }),
  'Laser (row wave)': (
    <>
      {[0.2, 0.5, 1].map((o, i) => (
        <rect key={i} x={3.5 + i * 6.5} y={12.5} width={4} height={4} rx={0.8} fill="currentColor" fillOpacity={o} strokeOpacity={Math.max(o, 0.3)} />
      ))}
      <path d="M3 7.5h13" />
      <circle cx={18.5} cy={7.5} r={2} fill="currentColor" stroke="none" />
    </>
  ),
  Custom: (
    <>
      <path d="M4 7h16M4 12h16M4 17h16" strokeOpacity={0.55} />
      <circle cx={9} cy={7} r={2} fill="currentColor" />
      <circle cx={15} cy={12} r={2} fill="currentColor" />
      <circle cx={7} cy={17} r={2} fill="currentColor" />
    </>
  ),
};

const fallback = (
  <>
    {[6, 12, 18].flatMap((y) =>
      [6, 12, 18].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r={1.3} fill="currentColor" stroke="none" />),
    )}
  </>
);

export const effectIconNames: readonly string[] = Object.freeze(Object.keys(icons));

// An unknown name (a raw mode without a stock name) draws a dot grid, marked
// data-fallback so tests can tell it from an effect's own icon.
export function EffectIcon({ name }: { name: string }): JSX.Element {
  const known = Object.prototype.hasOwnProperty.call(icons, name);
  return (
    <svg
      className="effect-icon"
      data-fallback={known ? undefined : ''}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {known ? icons[name] : fallback}
    </svg>
  );
}
