import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Onboarding, type StudioMode } from './Onboarding';
import { DeviceStudio } from './DeviceStudio';
import { DraftStudio } from './DraftStudio';
import { autoReadEnabled } from './autoRead';
import { isSu68SettingsDevice, type HidChooser } from './hidIdentity';
import './style.css';

// A page opened (or reloaded) with exactly one granted SU68 goes straight to
// Studio, which reads it; anything else starts at the connect screen.
async function grantedSu68() {
  const hid = window.isSecureContext ? (navigator as Navigator & { hid?: HidChooser }).hid : undefined;
  if (!hid?.getDevices || !autoReadEnabled()) return false;
  try {
    return (await hid.getDevices()).filter(isSu68SettingsDevice).length === 1;
  } catch {
    return false;
  }
}

function App() {
  const [mode, setMode] = useState<StudioMode | null | 'checking'>('checking');
  useEffect(() => { void grantedSu68().then(found => setMode(current => current === 'checking' ? (found ? 'hid-selected' : null) : current)); }, []);
  if (mode === 'checking') return null;
  if (!mode) return <Onboarding onEnter={setMode} />;
  return mode === 'test' ? <DraftStudio /> : <DeviceStudio onTestMode={() => setMode('test')} />;
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing configurator root');
createRoot(root).render(<App />);
