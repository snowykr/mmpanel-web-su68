import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Onboarding, type StudioMode } from './Onboarding';
import { DeviceStudio } from './DeviceStudio';
import { DraftStudio } from './DraftStudio';
import './style.css';

function App() {
  const [mode, setMode] = useState<StudioMode | null>(null);
  if (!mode) return <Onboarding onEnter={setMode} />;
  return mode === 'test' ? <DraftStudio /> : <DeviceStudio />;
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing configurator root');
createRoot(root).render(<App />);
