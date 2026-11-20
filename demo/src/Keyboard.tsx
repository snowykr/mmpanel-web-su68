import { useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { rows } from './fixture';

type KeyboardProps = {
  selectedId: string;
  onSelect: (id: string) => void;
  legends?: Readonly<Record<string, string>>;
  accent?: string;
  mode?: 'off' | 'solid' | 'pulse' | 'spectrum';
  brightness?: number;
  speed?: number;
};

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

  function navigate(event: KeyboardEvent<HTMLButtonElement>, row: number, column: number) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    switch (event.key) {
      case 'ArrowLeft': column--; break;
      case 'ArrowRight': column++; break;
      case 'ArrowUp': row--; break;
      case 'ArrowDown': row++; break;
      default: return;
    }
    event.preventDefault();
    const nextRow = rows[Math.max(0, Math.min(rows.length - 1, row))];
    const nextKey = nextRow[Math.max(0, Math.min(nextRow.length - 1, column))];
    keyButtons.current.get(nextKey.id)?.focus();
  }

  return (
    <div className={`key-scroll led-${mode}`} style={ledStyle} role="group" aria-label="Illustrative keyboard" aria-describedby="key-instructions">
      <div className="keys">
        {rows.map((row, y) => (
          <div className="key-row" key={row[0].id}>
            {row.map((key, x) => {
              const legend = legends?.[key.id] ?? key.label;
              return (
                <button key={key.id} type="button" style={{ width: `calc(${key.width} * 2.6rem - .25rem)` }}
                  ref={(element) => {
                    if (element) keyButtons.current.set(key.id, element);
                    else keyButtons.current.delete(key.id);
                  }}
                  tabIndex={key.id === focusId ? 0 : -1} aria-pressed={key.id === selectedId}
                  aria-label={legend && legend !== key.label ? `${key.label}: ${legend}` : key.label}
                  onFocus={() => setFocusId(key.id)} onKeyDown={(event) => navigate(event, y, x)}
                  onClick={() => { setFocusId(key.id); onSelect(key.id); }}>
                  {legend}
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}
