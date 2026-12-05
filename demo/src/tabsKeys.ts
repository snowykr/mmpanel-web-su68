// Keyboard behaviour of the shared Tabs control (ui.tsx), WAI-ARIA tabs pattern
// with automatic activation: ArrowLeft/ArrowRight move to the previous/next
// enabled tab, wrapping around; Home and End go to the first and last enabled
// tab. Hidden and disabled tabs are skipped.
export type TabOption<T> = { id: T; hidden?: boolean; disabled?: boolean };

export function enabledTabs<T>(options: readonly TabOption<T>[], disabled = false) {
  return disabled ? [] : options.filter(option => !option.hidden && !option.disabled);
}

// The tab in the tab order (tabIndex 0): the selected one when it is enabled, else the first enabled one.
export function focusableTab<T>(options: readonly TabOption<T>[], value: T | null, disabled = false): T | null {
  const enabled = enabledTabs(options, disabled);
  return enabled.some(option => option.id === value) ? value : enabled[0]?.id ?? null;
}

// The tab a key moves to from the tab `current` (its id as a string, from data-tab), or null for other keys.
export function tabForKey<T>(options: readonly TabOption<T>[], current: string | null, key: string, disabled = false): T | null {
  const enabled = enabledTabs(options, disabled);
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key) || enabled.length === 0) return null;
  const at = enabled.findIndex(option => String(option.id) === current);
  const next = key === 'Home' ? 0 : key === 'End' ? enabled.length - 1
    : at < 0 ? 0 : (at + (key === 'ArrowRight' ? 1 : -1) + enabled.length) % enabled.length;
  return enabled[next].id;
}
