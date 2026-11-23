import { useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { rows, type FixtureKey } from './fixture';
import { Su68Board } from './Su68Board';

type KeyboardProps = {
  selectedId: string;
  onSelect: (id: string) => void;
  legends?: Readonly<Record<string, string>>;
  accent?: string;
  mode?: 'off' | 'solid' | 'pulse' | 'spectrum';
  brightness?: number;
  speed?: number;
};

const byPosition = new Map(rows.flat().map(key => [`${key.geometry.row}:${key.geometry.column}`, key] as const));
const keyRow = (key: FixtureKey) => rows[key.geometry.row];
const centre = (key: FixtureKey) => key.geometry.x + key.geometry.w / 2;

// The key on another row nearest to `from` horizontally, as on a real board.
function nearest(row: readonly FixtureKey[], from: FixtureKey) {
  return row.reduce((best, key) => Math.abs(centre(key) - centre(from)) < Math.abs(centre(best) - centre(from)) ? key : best);
}

export function Keyboard({ selectedId, onSelect, legends, accent = 'var(--accent)', mode = 'off', brightness, speed }: KeyboardProps) {
  const [focusId, setFocusId] = useState(() => (
    rows.some((row) => row.some((key) => key.id === selectedId)) ? selectedId : rows[0][0].id
  ));
  const keyButtons = useRef(new Map<string, HTMLButtonElement>());
  const ledBrightness = typeof brightness === 'number' && Number.isFinite(brightness)
    ? Math.max(0, Math.min(1, brightness)) : 0.65;
  const ledDuration = typeof speed === 'number' && Number.isFinite(speed) && speed > 0 ? speed : 2;
  const ledStyle: CSSProperties & {
    '--led-color': string;
    '--led-brightness': number;
    '--led-duration': string;
  } = {
    '--led-color': accent,
    '--led-brightness': ledBrightness,
    '--led-duration': `${ledDuration}s`,
  };

  function navigate(event: KeyboardEvent<HTMLButtonElement>, key: FixtureKey) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const row = keyRow(key);
    const index = row.indexOf(key);
    let next: FixtureKey;
    switch (event.key) {
      case 'ArrowLeft': next = row[Math.max(0, index - 1)]; break;
      case 'ArrowRight': next = row[Math.min(row.length - 1, index + 1)]; break;
      case 'ArrowUp': next = nearest(rows[Math.max(0, key.geometry.row - 1)], key); break;
      case 'ArrowDown': next = nearest(rows[Math.min(rows.length - 1, key.geometry.row + 1)], key); break;
      default: return;
    }
    event.preventDefault();
    keyButtons.current.get(next.id)?.focus();
  }

  return (
    <div className={`board-stage led-${mode}`} style={ledStyle} role="group" aria-label="Illustrative keyboard" aria-describedby="key-instructions">
      <Su68Board renderKey={(geometry, style) => {
        const key = byPosition.get(`${geometry.row}:${geometry.column}`)!;
        const legend = legends?.[key.id] ?? key.label;
        return (
          <button key={key.id} type="button" className="kb-key" style={style}
            ref={(element) => {
              if (element) keyButtons.current.set(key.id, element);
              else keyButtons.current.delete(key.id);
            }}
            tabIndex={key.id === focusId ? 0 : -1} aria-pressed={key.id === selectedId}
            aria-label={legend && legend !== key.label ? `${key.label}: ${legend}` : key.label}
            onFocus={() => setFocusId(key.id)} onKeyDown={(event) => navigate(event, key)}
            onClick={() => { setFocusId(key.id); onSelect(key.id); }}>
            {legend}
          </button>
        );
      }} />
    </div>
  );
}
