import { useCallback, useState } from 'react';
import { useLiveRead } from './useLiveRead';
import { useDebugMode } from './debugMode';
import { decodeJ2w68DevConfig } from '../../tools/j2w68_protocol';
import { su68Matrix } from './su68Matrix';
import { ProgressLine } from './plan';
import { SaveBar } from './SaveBar';
import { Shell, StatusItem, sectionList, type SectionId } from './Shell';
import { activeLayerOf, type WriteProps } from './sections/types';
import { KeyTravel, positionId } from './sections/KeyTravel';
import { Keymap } from './sections/Keymap';
import { initialMacroDraft, type MacroDraft } from './sections/KeymapMacros';
import { Lighting } from './sections/Lighting';
import { Device } from './sections/Device';
import { LiveProfiles } from './sections/Profiles';
import { Backup, type ImportedBackup } from './sections/Backup';
import { Debug } from './sections/Debug';
import { Tabs } from './ui';

// Device mode: the live keyboard. useLiveRead() lives here, above the section
// switch, so a section change never aborts a running task. Each section keeps
// its own drafts, picks and confirmations, which reset when it is left; only
// the selected key-travel key, the macro steps and an imported backup file are
// kept here (none of them gates a write without a fresh check).
export function DeviceStudio() {
  const live = useLiveRead();
  const [debug, setDebug] = useDebugMode();
  const [section, setSection] = useState<SectionId>('travel');
  const [profilesTab, setProfilesTab] = useState<'profiles' | 'backup'>('profiles');
  const [selected, setSelected] = useState(positionId(su68Matrix[0]));
  const [macroDraft, setMacroDraftState] = useState<MacroDraft>(initialMacroDraft);
  const setMacroDraft = useCallback((update: (draft: MacroDraft) => MacroDraft) => setMacroDraftState(update), []);
  const [backup, setBackup] = useState<ImportedBackup | null>(null);
  const [dismissed, setDismissed] = useState<object | null>(null);
  const busy = live.status === 'reading';
  const shownSection = section === 'debug' && !debug ? 'travel' : section;
  const writes: WriteProps = {
    busy, debug, scene: live.scene, unsaved: live.unsaved, macroSteps: live.macroSteps, selfSavedUnknown: live.selfSavedUnknown,
    onReadScene: live.onReadScene, onWrite: live.onWrite, onSave: live.onSave, onWriteCounterStrafe: live.onWriteCounterStrafe,
    onWriteBatch: live.onWriteBatch, onSetRebootSetting: live.onSetRebootSetting, rebootConfirmation: live.rebootConfirmation,
    onRunPlan: live.onRunPlan, progress: live.progress,
  };
  const dev = live.scene?.images.dev;
  const activeBank = dev ? decodeJ2w68DevConfig(dev).magCfgLayer : live.snapshot?.activeMagneticLayer;
  const activeLayer = activeLayerOf(live.scene);
  const firmware = live.firmware ?? live.fullFirmware;
  const connected = live.scene !== null || live.snapshot !== null;
  const errorText = live.error || (live.status === 'error' ? 'The device operation failed.' : '');
  const note = live.writeNote && live.writeNote !== dismissed ? live.writeNote : null;
  const title = sectionList.find(item => item.id === shownSection)?.label ?? '';

  return (
    <Shell title={title} section={shownSection} onSection={setSection}
      sections={['travel', 'keymap', 'lighting', 'device', 'profiles', 'calibration', ...(debug ? ['debug' as const] : [])]}
      status={<>
        <StatusItem label="SU68" value={busy ? 'Working…' : connected ? 'Connected' : 'Not read'} tone={busy ? 'busy' : connected ? 'ok' : 'off'} />
        <StatusItem label="Firmware" value={firmware ?? '—'} />
        <StatusItem label="Bank" value={activeBank !== undefined && activeBank <= 2 ? `M${activeBank + 1}` : '—'} />
        <StatusItem label="Layer" value={activeLayer !== null ? activeLayer + 1 : '—'} />
      </>}
      actions={<>
        <button className="primary" type="button" disabled={busy} onClick={live.onReadAll}>Read keyboard</button>
        <button className="quiet" type="button" onClick={live.onDisconnect}>Disconnect</button>
        <button className="quiet debug-toggle" type="button" aria-pressed={debug} title="Show raw protocol data and raw-value controls"
          onClick={() => setDebug(value => !value)}>Debug {debug ? 'on' : 'off'}</button>
      </>}
      savebar={<SaveBar {...writes} />}
      notices={<>
        <ProgressLine progress={live.progress} />
        {errorText && <p className="notice alert" role="alert">{errorText}</p>}
        {note && <div className={`notice${note.tone === 'alert' ? ' alert' : ''}`}><p role={note.tone}>{note.text}</p>
          <button type="button" className="notice-close" aria-label="Dismiss" onClick={() => setDismissed(live.writeNote)}>×</button></div>}
      </>}>
      {shownSection === 'travel' && <KeyTravel status={live.status} debug={debug} snapshot={live.snapshot} batch={live.batch}
        restorePosition={live.restorePosition} bank={live.bank} setBank={live.setBank} onRead={live.onRead}
        onActivateMagneticBank={live.onActivateMagneticBank} onApply={live.onApply} onApplyMagneticBatch={live.onApplyMagneticBatch}
        onRestore={live.onRestore} canRestore={live.canRestore} onResetMagnetic={live.onResetMagnetic} selected={selected} setSelected={setSelected} />}
      {shownSection === 'keymap' && <Keymap {...writes} macroDraft={macroDraft} setMacroDraft={setMacroDraft} />}
      {shownSection === 'lighting' && <Lighting {...writes} />}
      {shownSection === 'device' && <Device {...writes} />}
      {shownSection === 'profiles' && <div className="section-body">
        <div className="section-toolbar">
          <Tabs label="Profiles and backup" value={profilesTab} onChange={setProfilesTab}
            options={[{ id: 'profiles', label: 'Profiles' }, { id: 'backup', label: 'Backup & restore' }]} />
        </div>
        {profilesTab === 'profiles'
          ? <LiveProfiles snapshot={live.snapshot} reading={busy} debug={debug} scene={live.scene} onReadScene={live.onReadScene} onRunPlan={live.onRunPlan} progress={live.progress} />
          : <Backup busy={busy} debug={debug} scene={live.scene} firmware={live.fullFirmware} backupFile={live.backupFile}
            onRunPlan={live.onRunPlan} sessionMacroSteps={live.sessionMacroSteps} backup={backup} setBackup={setBackup} />}
      </div>}
      {shownSection === 'calibration' && <Calibration />}
      {shownSection === 'debug' && <Debug status={live.status} snapshot={live.snapshot} scene={live.scene} firmware={live.firmware}
        pageCrcs={live.pageCrcs} page={live.page} trace={live.trace} onReadInfo={live.onReadInfo} onReadPageCrcs={live.onReadPageCrcs}
        onReadPage={live.onReadPage} onReadLayer1Macro={live.onReadLayer1Macro} onReadScene={live.onReadScene} />}
    </Shell>
  );
}

export function Calibration() {
  return <section className="card" aria-label="Calibration"><div className="card-body">
    <p>Calibrate the keys in the vendor app (MMPanel). Studio does not run calibration.</p>
  </div></section>;
}
