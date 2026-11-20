import { useRef, useState, type KeyboardEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { defaults, maxDemoValue, rows, type KeySettings } from './fixture';
import './style.css';

const controls = [
  { property: 'actuation', label: 'Actuation point', help: 'Preview where a press would register.' },
  { property: 'rapidTrigger', label: 'Rapid trigger', help: 'Preview how much movement would reset a press.' },
] as const;

function App() {
  const firstKey = rows[0][0];
  const [selected, setSelected] = useState(firstKey);
  const [focusId, setFocusId] = useState(firstKey.id);
  const keyButtons = useRef(new Map<string, HTMLButtonElement>());
  const [edits, setEdits] = useState<Partial<Record<string, KeySettings>>>({});
  const settings = edits[selected.id] ?? defaults;

  function change(property: keyof KeySettings, value: number) {
    setEdits((previous) => ({
      ...previous,
      [selected.id]: { ...(previous[selected.id] ?? defaults), [property]: value },
    }));
  }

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
    <main>
      <header>
        <p className="eyebrow">SU68 STUDIO / INTERACTION LAB</p>
        <h1>Keyboard configurator</h1>
        <p><strong>Offline demo.</strong> The layout and values are synthetic. No keyboard is accessed or changed.</p>
      </header>
      <div className="workspace">
        <section className="panel" aria-labelledby="keyboard-title">
          <h2 id="keyboard-title">Key selection</h2>
          <p id="key-instructions">Use arrow keys to move, then Enter or Space to select.</p>
          <div className="key-scroll" role="group" aria-label="Illustrative keyboard" aria-describedby="key-instructions">
            <div className="keys">
              {rows.map((row, y) => (
                <div className="key-row" key={row[0].id}>
                  {row.map((key, x) => (
                    <button key={key.id} type="button" style={{ width: `calc(${key.width} * 2.6rem - .25rem)` }}
                      ref={(element) => {
                        if (element) keyButtons.current.set(key.id, element);
                        else keyButtons.current.delete(key.id);
                      }}
                      tabIndex={key.id === focusId ? 0 : -1} aria-pressed={key.id === selected.id}
                      onFocus={() => setFocusId(key.id)} onKeyDown={(event) => navigate(event, y, x)}
                      onClick={() => { setFocusId(key.id); setSelected(key); }}>
                      {key.label}
                    </button>
                  ))}
                </div>
              ))}
            </div>
          </div>
        </section>
        <section className="panel" aria-labelledby="settings-title">
          <h2 id="settings-title">Key settings: {selected.label}</h2>
          {controls.map(({ property, label, help }) => (
            <div className="control" key={property}>
              <div className="control-title">
                <label htmlFor={property}>{label}</label>
                <span>{settings[property]} demo units</span>
              </div>
              <input id={property} type="range" min={0} max={maxDemoValue} step={1}
                value={settings[property]} aria-valuetext={`${settings[property]} demo units`}
                onChange={(event) => change(property, event.currentTarget.valueAsNumber)} />
              <p>{help}</p>
            </div>
          ))}
          <p className="ephemeral">Edits are per key and reset when you reload the page.</p>
          <button className="reset" type="button" onClick={() => setEdits({})}>Reset demo values</button>
        </section>
      </div>
    </main>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing configurator root');
createRoot(root).render(<App />);
