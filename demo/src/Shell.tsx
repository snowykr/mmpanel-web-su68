import type { ReactNode } from 'react';

// The Studio frame: top bar, optional save bar, sidebar of sections and the
// one section shown on the right.

export type SectionId = 'travel' | 'keymap' | 'lighting' | 'device' | 'profiles' | 'calibration' | 'debug';
export const sectionList: readonly { id: SectionId; label: string; icon: string }[] = [
  { id: 'travel', label: 'Key travel', icon: '⇣' },
  { id: 'keymap', label: 'Keymap', icon: '⌘' },
  { id: 'lighting', label: 'Lighting', icon: '◐' },
  { id: 'device', label: 'Device', icon: '⚙' },
  { id: 'profiles', label: 'Profiles & backup', icon: '▤' },
  { id: 'calibration', label: 'Calibration', icon: '◎' },
  { id: 'debug', label: 'Debug', icon: '⌥' },
];

export function Shell({ status, actions, savebar, sections, section, onSection, title, children, notices }: {
  status: ReactNode; actions: ReactNode; savebar?: ReactNode; sections: readonly SectionId[];
  section: SectionId; onSection: (section: SectionId) => void; title: string; children: ReactNode; notices?: ReactNode;
}) {
  return (
    <div className="studio">
      <header className="topbar">
        <div className="brand"><span className="brand-mark" aria-hidden="true">S</span><b>SU68 Studio</b></div>
        <div className="device-status">{status}</div>
        <div className="top-actions">{actions}</div>
      </header>
      {savebar}
      <div className="shell">
        <nav aria-label="Sections" className="sidebar">
          {sectionList.filter(item => sections.includes(item.id)).map(item => (
            <button key={item.id} type="button" aria-current={item.id === section ? 'page' : undefined} onClick={() => onSection(item.id)}>
              <span aria-hidden="true">{item.icon}</span>{item.label}
            </button>
          ))}
        </nav>
        <main>
          <h1 className="section-title">{title}</h1>
          {notices && <div className="notices">{notices}</div>}
          {children}
        </main>
      </div>
    </div>
  );
}

export function StatusItem({ label, value, tone }: { label: string; value: ReactNode; tone?: 'ok' | 'busy' | 'off' | 'test' }) {
  return <span className="status-item"><span className="status-label">{label}</span><span className={`status-value${tone ? ` tone-${tone}` : ''}`}>{value}</span></span>;
}
