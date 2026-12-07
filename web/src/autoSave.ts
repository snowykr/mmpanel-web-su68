import { useEffect, useState } from 'react';

// Auto-save: once edits stop, Studio runs the pending tables' own save actions
// by itself. On by default; `?autosave=0` turns it off (and `?autosave=1` on)
// and the choice persists, like debug mode.
const storageKey = 'su68.autosave';

// How long no edit, key press or pointer press must happen before a save starts.
// Each save writes flash, so a run of edits is saved once, not once per edit.
export const autoSaveIdleMs = 2000;

function initial() {
  const param = new URLSearchParams(location.search).get('autosave');
  if (param === '1' || param === '0') return param === '1';
  try { return localStorage.getItem(storageKey) !== '0'; } catch { return true; }
}

export function useAutoSave() {
  const [autoSave, setAutoSave] = useState(initial);
  useEffect(() => {
    try { localStorage.setItem(storageKey, autoSave ? '1' : '0'); } catch { /* storage unavailable: session only */ }
  }, [autoSave]);
  return [autoSave, setAutoSave] as const;
}
