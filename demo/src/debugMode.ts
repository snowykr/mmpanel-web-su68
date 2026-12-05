import { useEffect, useState } from 'react';

// Debug mode shows raw protocol data and raw-value controls. Off by default;
// `?debug=1` turns it on (and `?debug=0` off) and the choice persists.
const storageKey = 'su68.debug';

function initial() {
  const param = new URLSearchParams(location.search).get('debug');
  if (param === '1' || param === '0') return param === '1';
  try { return localStorage.getItem(storageKey) === '1'; } catch { return false; }
}

export function useDebugMode() {
  const [debug, setDebug] = useState(initial);
  useEffect(() => {
    try { localStorage.setItem(storageKey, debug ? '1' : '0'); } catch { /* storage unavailable: session only */ }
  }, [debug]);
  return [debug, setDebug] as const;
}
