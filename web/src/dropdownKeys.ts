// Keyboard behaviour of the shared Dropdown (ui.tsx): the WAI-ARIA select-only
// combobox pattern. Pure, so Node tests can check it without a browser.

export type DropdownOption<T> = { value: T; label: string; disabled?: boolean };

// How long typed characters stay one search ("ma" finds "Mac", not "a…").
export const typeaheadMs = 500;

const enabled = (options: readonly DropdownOption<unknown>[], index: number) => index >= 0 && index < options.length && !options[index].disabled;

// The first or last option that can be chosen, or -1.
export function edgeIndex(options: readonly DropdownOption<unknown>[], edge: 'first' | 'last') {
  if (edge === 'first') return options.findIndex(option => !option.disabled);
  for (let i = options.length - 1; i >= 0; i--) if (!options[i].disabled) return i;
  return -1;
}

// `count` enabled options on from `from` towards `direction`, stopping at the end
// (no wrap-around, as a native list). From -1 (nothing active) it starts at an edge.
export function stepIndex(options: readonly DropdownOption<unknown>[], from: number, direction: 1 | -1, count = 1) {
  if (from < 0) return edgeIndex(options, direction > 0 ? 'first' : 'last');
  let at = from;
  for (let i = from + direction, moved = 0; i >= 0 && i < options.length && moved < count; i += direction) {
    if (enabled(options, i)) { at = i; moved++; }
  }
  return at;
}

// The option a typed search lands on, or -1. One character typed again cycles
// through the options starting with it; a longer search keeps the current
// option while it still matches.
export function typeaheadIndex(options: readonly DropdownOption<unknown>[], search: string, from: number) {
  const text = search.toLowerCase();
  const repeated = text.length > 1 && [...text].every(char => char === text[0]);
  const wanted = repeated ? text[0] : text;
  const start = wanted.length === 1 ? from + 1 : Math.max(from, 0);
  for (let n = 0; n < options.length; n++) {
    const i = (start + n) % options.length;
    if (enabled(options, i) && options[i].label.toLowerCase().startsWith(wanted)) return i;
  }
  return -1;
}

// What a key does. A closed list never changes the value: keys only open it.
export type DropdownKeyAction =
  | { kind: 'open'; active: number }
  | { kind: 'move'; active: number }
  | { kind: 'choose'; index: number }
  | { kind: 'close' }
  | { kind: 'search'; char: string }
  | { kind: 'none' };

export function dropdownKey(key: string, state: { open: boolean; active: number; selected: number; searching: boolean; altKey?: boolean },
  options: readonly DropdownOption<unknown>[]): DropdownKeyAction {
  const printable = key.length === 1 && key !== ' ';
  const current = enabled(options, state.selected) ? state.selected : edgeIndex(options, 'first');
  if (!state.open) {
    if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Enter' || key === ' ') return { kind: 'open', active: current };
    if (key === 'Home') return { kind: 'open', active: edgeIndex(options, 'first') };
    if (key === 'End') return { kind: 'open', active: edgeIndex(options, 'last') };
    if (printable) return { kind: 'search', char: key };
    return { kind: 'none' };
  }
  switch (key) {
    case 'ArrowDown': return { kind: 'move', active: stepIndex(options, state.active, 1) };
    case 'ArrowUp': return state.altKey ? { kind: 'choose', index: state.active } : { kind: 'move', active: stepIndex(options, state.active, -1) };
    case 'PageDown': return { kind: 'move', active: stepIndex(options, state.active, 1, 10) };
    case 'PageUp': return { kind: 'move', active: stepIndex(options, state.active, -1, 10) };
    case 'Home': return { kind: 'move', active: edgeIndex(options, 'first') };
    case 'End': return { kind: 'move', active: edgeIndex(options, 'last') };
    case 'Enter': case 'Tab': return { kind: 'choose', index: state.active };
    case ' ': return state.searching ? { kind: 'search', char: ' ' } : { kind: 'choose', index: state.active };
    case 'Escape': return { kind: 'close' };
    default: return printable ? { kind: 'search', char: key } : { kind: 'none' };
  }
}
