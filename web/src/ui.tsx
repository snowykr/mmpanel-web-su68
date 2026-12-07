import { createContext, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { dropdownKey, edgeIndex, typeaheadIndex, typeaheadMs, type DropdownOption } from './dropdownKeys';
import { EffectIcon } from './effectIcons';
import { su68Labels } from './su68Matrix';
import { focusableTab, tabForKey } from './tabsKeys';

// Small presentation helpers shared by the Studio sections.

export const hex = (value: number, width: number) => value.toString(16).padStart(width, '0');
export const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
export const keyLabel = (row: number, col: number) => su68Labels[row]?.[col] ?? 'unlabelled';
export const valid = (value: number, min: number, max: number) => Number.isInteger(value) && value >= min && value <= max;

// A bounded integer input that keeps its text until it parses.
export function NumberField({ label, value, min, max, disabled, onChange }: {
  label: string; value: number; min: number; max: number; disabled?: boolean; onChange: (value: number) => void;
}) {
  // Up and down buttons in the box, as the stock panel's: one step per press,
  // repeating while held. They change the draft only, like typing; the field's
  // own Apply writes it. The input comes first in the label, so a click on the
  // label text focuses it rather than pressing a button.
  const latest = useRef({ value, onChange });
  latest.current = { value, onChange };
  const repeat = useRef<ReturnType<typeof setTimeout> | null>(null);
  // While a held button repeats, the box holds auto-save (data-editing): a hold sends no input events.
  const [repeating, setRepeating] = useState(false);
  // One step; false when the value cannot move (at an end), which also ends a repeat.
  const step = (direction: 1 | -1) => {
    const { value: from, onChange: change } = latest.current;
    const next = Number.isFinite(from) ? Math.min(max, Math.max(min, Math.round(from) + direction)) : min;
    if (next === from) return false;
    change(next);
    return true;
  };
  const stop = () => { if (repeat.current !== null) clearTimeout(repeat.current); repeat.current = null; setRepeating(false); };
  // A release anywhere (a button disabled at its end gets no pointerup of its own)
  // or the window losing focus ends a repeat.
  useEffect(() => {
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
    window.addEventListener('blur', stop);
    return () => {
      stop();
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
      window.removeEventListener('blur', stop);
    };
  }, []);
  useEffect(() => { if (disabled) stop(); }, [disabled]);
  const hold = (direction: 1 | -1) => {
    stop();
    if (!step(direction)) return;
    const again = (delay: number) => { repeat.current = setTimeout(() => { if (step(direction)) again(60); else stop(); }, delay); };
    setRepeating(true);
    again(400);
  };
  const button = (direction: 1 | -1) => {
    const atEnd = Number.isFinite(value) && (direction > 0 ? value >= max : value <= min);
    return (
      <button type="button" tabIndex={-1} className="number-step" aria-label={`${label}: ${direction > 0 ? 'increase' : 'decrease'}`}
        disabled={disabled || atEnd}
        onPointerDown={event => { if (event.button === 0) { event.preventDefault(); hold(direction); } }}
        onPointerUp={stop} onPointerLeave={stop} onPointerCancel={stop}
        // A click without a pointer press (assistive technology, a test) steps once;
        // a pointer's click (detail 1 or more) was its press, already stepped.
        onClick={event => { if (event.detail === 0) step(direction); }}>
        <svg viewBox="0 0 12 12" aria-hidden="true"><path d={direction > 0 ? 'M3 7.5 6 4.5l3 3' : 'M3 4.5 6 7.5l3-3'} /></svg>
      </button>
    );
  };
  return (
    <label className="field"><span>{label}</span>
      <span className="number-box" data-editing={repeating ? '' : undefined}>
        <input type="number" inputMode="numeric" min={min} max={max} step={1} value={Number.isNaN(value) ? '' : value} disabled={disabled}
          onChange={event => onChange(event.currentTarget.value === '' ? NaN : Number(event.currentTarget.value))} />
        <span className="number-steps">{button(1)}{button(-1)}</span>
      </span>
    </label>
  );
}

export function SelectField({ label, value, options, disabled, onChange }: {
  label: string; value: number; options: readonly (readonly [number, string])[]; disabled?: boolean; onChange: (value: number) => void;
}) {
  const id = useId();
  const items = useMemo(() => dropdownOptions(options), [options]);
  return (
    <div className="field"><span id={id}>{label}</span>
      <Dropdown labelledBy={id} value={value} options={items} disabled={disabled} onChange={onChange} />
    </div>
  );
}

// A choice among many effects, laid out as tiles (a launchpad): each tile shows
// its effect's icon and name, and the one chosen is pressed. Choosing only
// picks; the section's own button writes it. `active` marks what the keyboard
// holds, `note` adds a line (e.g. "No readback").
export type EffectTile<T> = { value: T; label: string; active?: boolean; note?: ReactNode };
export function EffectTiles<T extends string | number>({ label, labelledBy, value, tiles, disabled, onChange }: {
  label?: string; labelledBy?: string; value: T | null; tiles: readonly EffectTile<T>[]; disabled?: boolean; onChange: (value: T) => void;
}) {
  return (
    <div className="preset-grid" role="group" aria-label={label} aria-labelledby={labelledBy}>
      {tiles.map(tile => (
        <button key={String(tile.value)} type="button" className="preset-card" aria-label={tile.label} aria-pressed={tile.value === value}
          disabled={disabled} onClick={() => onChange(tile.value)}>
          <EffectIcon name={tile.label} />
          <span className="preset-name">{tile.label}</span>
          {(tile.active || tile.note) && <span className="preset-extra">
            {tile.active && <span className="tab-marker">Active</span>}
            {tile.note && <small>{tile.note}</small>}
          </span>}
        </button>
      ))}
    </div>
  );
}

export type { DropdownOption } from './dropdownKeys';
export const dropdownOptions = <T,>(options: readonly (readonly [T, string])[]): DropdownOption<T>[] =>
  options.map(([value, label]) => ({ value, label }));

// A list of options to choose one from, drawn by Studio instead of the browser's
// own select. The WAI-ARIA select-only combobox: the button keeps the focus and
// names the active option (aria-activedescendant); the list is drawn only while
// open, in a layer above the page so no card or scrolling list clips it, below
// the button or above it where there is more room. A closed list never changes
// the value (keys only open it); click, Enter, Space or Tab chooses, Escape or a
// click elsewhere closes. `onChange` runs only when the value changes. A value
// with no option shows blank, never the first option. While open the list holds
// auto-save (data-editing), and it closes without choosing when disabled. Like a
// native select it is as wide as its longest option, so choosing another one moves
// nothing beside it; `fixedWidth` leaves the width to its container (a grid cell).
export function Dropdown<T extends string | number>({ value, options, onChange, disabled, label, labelledBy, className, fixedWidth }: {
  value: T; options: readonly DropdownOption<T>[]; onChange: (value: T) => void; disabled?: boolean;
  // The accessible name: `label` itself, or the id of the element that holds it.
  label?: string; labelledBy?: string; className?: string; fixedWidth?: boolean;
}) {
  const id = useId();
  const listId = `${id}-list`;
  const optionId = (index: number) => `${id}-option-${index}`;
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [place, setPlace] = useState<CSSProperties | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const search = useRef({ text: '', at: 0 });
  const selected = options.findIndex(option => option.value === value);
  const show = (index: number) => { setActive(index); setOpen(true); };
  const close = () => { setOpen(false); setPlace(null); };
  const choose = (index: number) => {
    const option = options[index];
    if (!option || option.disabled) return;
    close();
    if (option.value !== value) onChange(option.value);
  };
  useEffect(() => { if (disabled && open) close(); }, [disabled, open]);
  // A click on the caption focuses the dropdown, as a label does for a native select.
  useEffect(() => {
    const caption = labelledBy ? document.getElementById(labelledBy) : null;
    if (!caption) return;
    const focus = () => button.current?.focus();
    caption.addEventListener('click', focus);
    return () => caption.removeEventListener('click', focus);
  }, [labelledBy]);
  // Below the button, or above it when there is not enough room below and more above.
  useLayoutEffect(() => {
    if (!open || !button.current || !list.current) return;
    const rect = button.current.getBoundingClientRect();
    const height = Math.min(list.current.scrollHeight + 2, 18 * 16);
    const below = innerHeight - rect.bottom - 8;
    const above = rect.top - 8;
    const up = below < height && above > below;
    setPlace({ left: rect.left, minWidth: rect.width, maxWidth: Math.max(rect.width, innerWidth - rect.left - 8),
      maxHeight: Math.min(18 * 16, Math.max(6 * 16, up ? above : below)), ...(up ? { bottom: innerHeight - rect.top + 4 } : { top: rect.bottom + 4 }) });
  }, [open]);
  useLayoutEffect(() => {
    if (open && place && active >= 0) document.getElementById(optionId(active))?.scrollIntoView({ block: 'nearest' });
  }, [open, place, active]);
  // While open: a press elsewhere, a scroll of the page or a resize closes it.
  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      const target = event.target as Node | null;
      if (!button.current?.contains(target) && !list.current?.contains(target)) close();
    };
    const scrolled = (event: Event) => { if (!list.current?.contains(event.target as Node | null)) close(); };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('mousedown', outside, true);
    document.addEventListener('scroll', scrolled, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('mousedown', outside, true);
      document.removeEventListener('scroll', scrolled, true);
      window.removeEventListener('resize', close);
    };
  }, [open]);
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const now = Date.now();
    const searching = search.current.text !== '' && now - search.current.at < typeaheadMs;
    const action = dropdownKey(event.key, { open, active, selected, searching, altKey: event.altKey }, options);
    if (action.kind === 'none' || event.ctrlKey || event.metaKey) return;
    // Tab chooses and lets the focus move on; every other handled key stays here.
    if (event.key !== 'Tab') event.preventDefault();
    if (action.kind === 'open') show(action.active);
    else if (action.kind === 'move') setActive(action.active);
    else if (action.kind === 'choose') choose(action.index);
    else if (action.kind === 'close') { event.stopPropagation(); close(); }
    else {
      const text = (searching ? search.current.text : '') + action.char;
      search.current = { text, at: now };
      const from = open ? active : selected;
      const found = typeaheadIndex(options, text, from);
      if (open) { if (found >= 0) setActive(found); } else show(found >= 0 ? found : selected >= 0 ? selected : edgeIndex(options, 'first'));
    }
  };
  const shown = selected >= 0 ? options[selected].label : '';
  return (
    <>
      <button ref={button} type="button" role="combobox" className={`dropdown${className ? ` ${className}` : ''}`}
        aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? listId : undefined}
        aria-activedescendant={open && active >= 0 ? optionId(active) : undefined}
        aria-label={label} aria-labelledby={labelledBy} disabled={disabled} title={shown || undefined}
        data-value={selected >= 0 ? String(value) : ''} data-editing={open ? '' : undefined}
        onClick={() => { if (open) close(); else show(selected >= 0 ? selected : edgeIndex(options, 'first')); }}
        onKeyDown={onKeyDown} onKeyUp={event => { if (event.key === ' ') event.preventDefault(); }}
        onBlur={() => { if (open) close(); }}>
        <span className="dropdown-value">
          <span className="dropdown-shown">{shown || '\u00a0'}</span>
          {!fixedWidth && options.map(option => <span key={String(option.value)} className="dropdown-sizer" aria-hidden="true">{option.label}</span>)}
        </span>
        <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 4.5 6 8l3.5-3.5" /></svg>
      </button>
      {open && createPortal(
        <div ref={list} id={listId} role="listbox" className="dropdown-list" aria-label={label} aria-labelledby={labelledBy}
          style={place ?? { visibility: 'hidden', top: 0, left: 0 }} data-editing=""
          // The button keeps the focus while the list is used with the pointer.
          onMouseDown={event => event.preventDefault()}>
          {options.map((option, index) => (
            <div key={String(option.value)} id={optionId(index)} role="option" aria-selected={index === selected}
              aria-disabled={option.disabled || undefined} data-value={String(option.value)}
              className={`dropdown-option${index === active ? ' active' : ''}`}
              onMouseMove={() => { if (!option.disabled && index !== active) setActive(index); }}
              onClick={() => choose(index)}>{option.label}</div>
          ))}
        </div>, document.body)}
    </>
  );
}

// A segmented control. Tabs only switch what is shown; they never write.
// The WAI-ARIA tabs pattern: a labelled tablist with a roving tabIndex (the
// selected tab is 0, the others -1), ArrowLeft/ArrowRight (wrapping), Home and
// End move focus and select, skipping disabled tabs. Each tab has an id and
// aria-controls; the content it shows goes in <TabPanel tabs={id} value={…}>.
// `id` ties the two together (React's useId() in the caller).
const tabElementId = (tabs: string, value: string | number) => `${tabs}-tab-${String(value)}`;
const tabPanelId = (tabs: string) => `${tabs}-panel`;

export function Tabs<T extends string | number>({ id, label, value, options, onChange, disabled, size = 'normal' }: {
  id: string; label: string; value: T | null;
  options: readonly { id: T; label: ReactNode; marker?: string; hidden?: boolean; disabled?: boolean }[];
  onChange: (value: T) => void; disabled?: boolean; size?: 'normal' | 'small';
}) {
  const shown = options.filter(option => !option.hidden);
  const focusable = focusableTab(options, value, disabled);
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const current = (event.target as HTMLElement).closest('[role="tab"]')?.getAttribute('data-tab') ?? null;
    const target = tabForKey(options, current, event.key, disabled);
    if (target === null) return;
    event.preventDefault();
    (event.currentTarget.querySelector(`[data-tab="${CSS.escape(String(target))}"]`) as HTMLElement | null)?.focus();
    if (target !== value) onChange(target);
  }
  // A tablist always has exactly one selected tab: with no value (nothing known yet) the same
  // buttons are shown as a disabled placeholder group, not a tablist.
  if (value === null || value === undefined) {
    return (
      <div className={`tabs${size === 'small' ? ' tabs-small' : ''}`} role="group" aria-label={label}>
        {shown.map(option => <button key={String(option.id)} type="button" disabled data-tab={String(option.id)}>
          {option.label}{option.marker && <span className="tab-marker">{option.marker}</span>}
        </button>)}
      </div>
    );
  }
  return (
    <div className={`tabs${size === 'small' ? ' tabs-small' : ''}`} role="tablist" aria-label={label} onKeyDown={onKeyDown}>
      {shown.map(option => (
        <button key={String(option.id)} type="button" role="tab" id={tabElementId(id, option.id)} aria-controls={tabPanelId(id)}
          aria-selected={option.id === value} tabIndex={option.id === focusable ? 0 : -1} disabled={disabled || option.disabled}
          data-tab={String(option.id)} onClick={() => onChange(option.id)}>
          {option.label}{option.marker && <span className="tab-marker">{option.marker}</span>}
        </button>
      ))}
    </div>
  );
}

// The content shown by the selected tab of <Tabs id={tabs}>. It adds no box
// (display: contents), so the layout around it is unchanged. With value null
// (the tablist is not shown) the wrapper stays, without the tabpanel role, so
// its content is not remounted.
export function TabPanel({ tabs, value, children }: { tabs: string; value: string | number | null; children: ReactNode }) {
  return value === null
    ? <div className="tab-panel">{children}</div>
    // tabIndex 0 (WAI-ARIA tabs pattern): Tab from the selected tab reaches the panel even when it holds nothing focusable.
    : <div className="tab-panel" role="tabpanel" tabIndex={0} id={tabPanelId(tabs)} aria-labelledby={tabElementId(tabs, value)}>{children}</div>;
}

// An on/off control that sends its write on click (the caller owns the guard).
// `hint` is a value shown beside the switch; `info` is a note behind an Info icon.
export function Toggle({ label, on, disabled, onClick, hint, info }: {
  label: string; on: boolean; disabled?: boolean; onClick: () => void; hint?: ReactNode; info?: ReactNode;
}) {
  return (
    <div className="toggle-row">
      <button className="switch-row" type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={onClick}>
        <span>{label}</span><span className="switch-state">{on ? 'On' : 'Off'}</span><span className="switch-track" aria-hidden="true" />
      </button>
      {info && <Info>{info}</Info>}
      {hint && <span className="hint">{hint}</span>}
    </div>
  );
}

// Marks a value chosen or typed on the shown image and not yet applied. Such a choice holds only on
// the image it was made on, so the read on returning to the window waits while one is shown
// (useLiveRead); an explicit read or a verified write still replaces the image.
export function DraftMark({ active }: { active: boolean }) {
  return active ? <span hidden data-draft="" /> : null;
}

export function Hint({ children }: { children: ReactNode }) {
  return <span className="hint">{children}</span>;
}

// A circled "i" whose note shows on hover or keyboard focus (CSS only; the text stays in the DOM).
// Studio keeps guidance text to a minimum: use this only for what the screen cannot show otherwise
// (why a control is disabled, a real caveat), right beside the control or heading it explains.
// Never inside a label, a button or anything that clips. `align="end"` opens the note leftwards,
// for an icon near the right edge.
// Escape closes the note while the pointer or the focus stays on it (WCAG 2.2 SC 1.4.13: a note
// that covers other content can be dismissed without moving); it opens again after both have left.
export function Info({ children, align = 'start' }: { children: ReactNode; align?: 'start' | 'end' }) {
  const id = useId();
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const [closed, setClosed] = useState(false);
  const active = hover || focus;
  useEffect(() => {
    if (!active) { setClosed(false); return; }
    if (closed) return;
    const onKey = (event: globalThis.KeyboardEvent) => { if (event.key === 'Escape') setClosed(true); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [active, closed]);
  return (
    <span className={`info${align === 'end' ? ' info-end' : ''}${closed ? ' info-closed' : ''}`}
      onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)} onFocus={() => setFocus(true)} onBlur={() => setFocus(false)}>
      <button type="button" aria-label="More information" aria-describedby={id} />
      <span className="info-tip" role="tooltip" id={id}>{children}</span>
    </span>
  );
}

export function downloadJson(data: unknown, filename: string) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// #rrggbb from 0–255 components (out-of-range values clamp for display only).
export function rgbHex(r: number, g: number, b: number) {
  const part = (value: number) => hex(Math.max(0, Math.min(255, Number.isFinite(value) ? Math.round(value) : 0)), 2);
  return `#${part(r)}${part(g)}${part(b)}`;
}

function parseRgb(value: string) {
  return { r: parseInt(value.slice(1, 3), 16), g: parseInt(value.slice(3, 5), 16), b: parseInt(value.slice(5, 7), 16) };
}

export function ColourInput({ label, r, g, b, disabled, onChange }: {
  label: string; r: number; g: number; b: number; disabled?: boolean; onChange: (value: { r: number; g: number; b: number }) => void;
}) {
  return (
    <label className="field colour-field"><span>{label}</span>
      <input type="color" aria-label={label} value={rgbHex(r, g, b)} disabled={disabled} onChange={event => onChange(parseRgb(event.currentTarget.value))} />
    </label>
  );
}

// Studio reads the keyboard by itself, so its read buttons show only in debug mode or with
// ?autoread=0 (DeviceStudio provides the value; test mode keeps the default).
export const ReadButtonsContext = createContext(true);
export const useReadButtons = () => useContext(ReadButtonsContext);

// A read button with its text: nothing when read buttons are hidden.
export function ReadButton({ className = 'primary', disabled, onClick, children }: {
  className?: string; disabled?: boolean; onClick: () => void; children: ReactNode;
}) {
  if (!useReadButtons()) return null;
  return <button className={className} type="button" disabled={disabled} onClick={onClick}>{children}</button>;
}

// A small refresh-icon button. The label stays the button's text (visually
// hidden) so it reads the same to screen readers and tests. Hidden like ReadButton.
export function RefreshButton({ label, disabled, onClick }: { label: string; disabled?: boolean; onClick: () => void }) {
  if (!useReadButtons()) return null;
  return (
    <button className="icon-button refresh" type="button" title={label} disabled={disabled} onClick={onClick}>
      <span className="sr-only">{label}</span>
    </button>
  );
}

// The board on top, the inspector for the selected key below it.
export function Workbench({ board, children, above }: { board: ReactNode; children: ReactNode; above?: ReactNode }) {
  return (
    <div className="workbench">
      <div className="workbench-board">{above && <div className="workbench-above">{above}</div>}{board}</div>
      <div className="workbench-side">{children}</div>
    </div>
  );
}

// Controls are disabled while a task runs, and Chrome drops the keyboard focus of a disabled
// element. This remembers where the focus was (or was about to go, for a Tab that started the
// task) when `busy` begins and gives it back when the task ends, unless the user moved it.
export function useFocusAcrossBusy(busy: boolean) {
  const held = useRef<HTMLElement | null>(null);
  const next = useRef<HTMLElement | null>(null);
  const was = useRef(busy);
  if (busy && !was.current) {
    const active = document.activeElement;
    held.current = active instanceof HTMLElement && active !== document.body ? active : next.current;
  }
  was.current = busy;
  useEffect(() => {
    // Capture phase: before React handles the blur that may start a task.
    const out = (event: FocusEvent) => { next.current = event.relatedTarget instanceof HTMLElement ? event.relatedTarget : null; };
    const into = () => { next.current = null; };
    document.addEventListener('focusout', out, true);
    document.addEventListener('focusin', into, true);
    return () => { document.removeEventListener('focusout', out, true); document.removeEventListener('focusin', into, true); };
  }, []);
  useEffect(() => {
    if (busy) return;
    const element = held.current;
    held.current = null;
    if (element?.isConnected && document.activeElement === document.body) element.focus({ preventScroll: true });
  }, [busy]);
}
