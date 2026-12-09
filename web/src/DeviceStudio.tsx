import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useLiveRead } from './useLiveRead';
import { useDebugMode } from './debugMode';
import { autoReadEnabled } from './autoRead';
import { missingBackupImages } from './deviceBackup';
import { decodeJ2w68DevConfig } from '../../protocol/j2w68_protocol';
import { su68Matrix } from './su68Matrix';
import { ProgressLine } from './plan';
import { Calibration } from './sections/Calibration';
import { SaveBar } from './SaveBar';
import { Shell, StatusItem, sectionList, type SectionId } from './Shell';
import { isKeySave, isKeyWrite, keyEditsRefused, layerByte, layerName, macLayerReason, planHasKeySteps, type WriteProps } from './sections/types';
import type { LiveNote } from './liveState';
import { KeyTravel, positionId } from './sections/KeyTravel';
import { Keymap } from './sections/Keymap';
import { initialMacroDraft, type MacroDraft } from './sections/KeymapMacros';
import { Lighting } from './sections/Lighting';
import { Device } from './sections/Device';
import { LiveProfiles } from './sections/Profiles';
import { Backup, type ImportedBackup } from './sections/Backup';
import { Debug } from './sections/Debug';
import { ReadButtonsContext, TabPanel, Tabs, useFocusAcrossBusy } from './ui';
import { Onboarding } from './Onboarding';

// Device mode: the live keyboard. useLiveRead() lives here, above the section
// switch, so a section change never aborts a running task. Each section keeps
// its own drafts, picks and confirmations, which reset when it is left; only
// the selected key-travel key, the macro steps and an imported backup file are
// kept here (none of them gates a write without a fresh check).
export function DeviceStudio({ onTestMode }: { onTestMode: () => void }) {
  const live = useLiveRead();
  const [debug, setDebug] = useDebugMode();
  const [section, setSection] = useState<SectionId>('travel');
  const [profilesTab, setProfilesTab] = useState<'profiles' | 'backup'>('profiles');
  const profilesTabs = useId();
  const [selected, setSelected] = useState(positionId(su68Matrix[0]));
  const [macroDraft, setMacroDraftState] = useState<MacroDraft>(initialMacroDraft);
  const setMacroDraft = useCallback((update: (draft: MacroDraft) => MacroDraft) => setMacroDraftState(update), []);
  const [backup, setBackup] = useState<ImportedBackup | null>(null);
  const [dismissed, setDismissed] = useState<object | null>(null);
  // The planned run last started let the user choose its save steps (restore, profile apply): what
  // it leaves unsaved is that choice, so auto-save leaves those tables to the Save button.
  const [planOffersSaves, setPlanOffersSaves] = useState(false);
  // Failures stay until they are dismissed, even when a later action succeeds.
  const [alerts, setAlerts] = useState<readonly { key: object; text: string; detail?: string }[]>([]);
  const pushAlert = useCallback((key: object, text: string, detail?: string) =>
    setAlerts(list => list.some(entry => entry.key === key) ? list : [...list, { key, text, detail }].slice(-4)), []);
  const busy = live.status === 'reading';
  useFocusAcrossBusy(busy);
  // Studio opens with a keyboard (chosen in Chrome's chooser or already granted): read it.
  const readOnOpen = useRef(false);
  useEffect(() => {
    if (readOnOpen.current) return;
    readOnOpen.current = true;
    live.onAutoRead();
  }, []);
  const shownSection = section === 'debug' && !debug ? 'travel' : section;
  const refused = keyEditsRefused(live.scene);
  // While the Mac layer (or any layer byte outside 0–2) is active, every KEY
  // write, Programming save, counter-strafe write and plan with KEY steps is
  // refused here, whichever control asks for it. Selecting a layer is allowed.
  const refuse = (what: string) => pushAlert({}, `${what} refused. ${macLayerReason}`);
  const writes: WriteProps = {
    busy, debug, scene: live.scene, unsaved: live.unsaved, macroSteps: live.macroSteps, selfSavedUnknown: live.selfSavedUnknown,
    onReadScene: live.onReadScene,
    onWrite: (request, label) => refused && isKeyWrite(request) ? refuse(label) : live.onWrite(request, label),
    onSave: (request, label) => refused && isKeySave(request) ? refuse(label) : live.onSave(request, label),
    onWriteCounterStrafe: mode => refused ? refuse('Counter-strafe') : live.onWriteCounterStrafe(mode),
    onWriteBatch: (steps, label) => refused && steps.some(step => isKeyWrite(step.request)) ? refuse(label) : live.onWriteBatch(steps, label),
    onSetRebootSetting: live.onSetRebootSetting, rebootConfirmation: live.rebootConfirmation,
    onRunPlan: (plan, label, savesOffered = false) => {
      if (refused && planHasKeySteps(plan)) return refuse(label);
      setPlanOffersSaves(savesOffered);
      return live.onRunPlan(plan, label);
    }, progress: live.progress,
  };
  const dev = live.scene?.images.dev;
  const activeBank = dev ? decodeJ2w68DevConfig(dev).magCfgLayer : live.snapshot?.activeMagneticLayer;
  const firmware = live.firmware ?? live.fullFirmware;
  const connected = live.scene !== null || live.snapshot !== null;
  const errorText = live.error || (live.status === 'error' ? 'The device operation failed.' : '');
  const writeNote = live.writeNote as (LiveNote & { detail?: string }) | null;
  useEffect(() => {
    if (writeNote?.tone === 'alert') pushAlert(writeNote, writeNote.text, writeNote.detail);
    const settled = writeNote?.resolves;
    if (settled) setAlerts(list => list.filter(entry => entry.key !== settled));
  }, [writeNote, pushAlert]);
  // An alert settled without a new note (a cut-off operation's, once its keyboard is read again).
  useEffect(() => {
    const settled = live.settled;
    if (settled) setAlerts(list => list.filter(entry => entry.key !== settled));
  }, [live.settled]);
  // The current error is shown while it is set; a dismissed one returns when a later task fails again.
  const [dismissedError, setDismissedError] = useState('');
  useEffect(() => { if (!errorText) setDismissedError(''); }, [errorText]);
  const shownError = errorText && errorText !== dismissedError ? errorText : '';
  const failed = writeNote?.tone === 'alert' || errorText !== '';
  const note = writeNote && writeNote.tone !== 'alert' && writeNote !== dismissed ? writeNote : null;
  const title = sectionList.find(item => item.id === shownSection)?.label ?? '';

  // Read buttons only in debug mode or with ?autoread=0: otherwise every read is automatic.
  const readButtons = debug || !autoReadEnabled();
  // Outside debug mode no Read button: when nothing more will be read by itself (no read running or
  // about to start, no retry or calibration return watch pending, no calibration) and part of the
  // keyboard is not shown, a read and its retry failed, or a calibration hold lasts, the connect
  // screen is shown instead, as after the UI Disconnect. It does not stop automatic reads: a replug
  // or a return to the window that reads the keyboard brings Studio back.
  // Shown once nothing more comes by itself; left only when a read has shown the whole keyboard (a
  // read running does not hide it, so a failing return does not flicker), on Connect or test mode.
  const complete = missingBackupImages(live.scene?.images).length === 0;
  const idle = !busy && !live.autoWaiting && !live.autoPending && !live.calibration;
  const wantsConnect = !readButtons && idle && (live.held || live.readFailed || !complete);
  const [autoConnect, setAutoConnect] = useState(false);
  const readBack = idle && complete && !live.held && !live.readFailed;
  useEffect(() => {
    if (wantsConnect) setAutoConnect(true);
    else if (readBack) setAutoConnect(false);
  }, [wantsConnect, readBack]);
  const connectScreen = live.userDisconnected || (!readButtons && (autoConnect || wantsConnect));
  // The connect screen: until the user connects (the chooser) or switches to test mode, or an
  // automatic read succeeds. Studio stays mounted, hidden, under it: the unsaved list, the saves
  // auto-save already attempted, the alerts and the last calibration run are kept for the
  // keyboard's return.
  return (<>
    {connectScreen && <Onboarding onEnter={mode => { if (mode === 'test') onTestMode(); else { setAutoConnect(false); live.onConnect(); } }}
      returns={!live.userDisconnected && !live.held} alerts={[...new Set([...(shownError ? [shownError] : []), ...alerts.map(entry => entry.text)])]} />}
    <div className="studio-root" hidden={connectScreen}>
    <ReadButtonsContext.Provider value={readButtons}>
    <Shell title={title} section={shownSection} onSection={setSection}
      sections={['travel', 'keymap', 'lighting', 'device', 'profiles', 'calibration', ...(debug ? ['debug' as const] : [])]}
      status={<>
        <StatusItem label="SU68" value={busy ? 'Working…' : connected ? 'Connected' : 'Not read'} tone={busy ? 'busy' : connected ? 'ok' : 'off'} />
        <StatusItem label="Firmware" value={firmware ?? '—'} />
        <StatusItem label="Bank" value={activeBank !== undefined && activeBank <= 2 ? `M${activeBank + 1}` : '—'} />
        <StatusItem label="Layer" value={layerName(layerByte(live.scene))} tone={refused ? 'busy' : undefined} />
      </>}
      actions={<>
        {readButtons && <button className="primary" type="button" disabled={busy} onClick={live.onReadAll}>Read keyboard</button>}
        <button className="quiet" type="button" onClick={live.onDisconnect}>Disconnect</button>
        <button className="quiet debug-toggle" type="button" aria-pressed={debug} title="Show raw protocol data and raw-value controls"
          onClick={() => setDebug(value => !value)}>Debug {debug ? 'on' : 'off'}</button>
      </>}
      savebar={<SaveBar {...writes}
        failed={failed} hold={live.progress !== null || live.calibration !== null || connectScreen} holdOffersSaves={live.progress !== null && planOffersSaves} notices={<>
          <ProgressLine progress={live.progress} />
          {note && <div className="toast" key={note.text}>
            <div role={note.tone} className="toast-text"><span className="toast-main" title={note.text}>{note.text}</span>
              {note.detail && <details><summary>Details</summary><p>{note.detail}</p></details>}</div>
            <button type="button" className="notice-close" aria-label="Dismiss" onClick={() => setDismissed(live.writeNote)}>×</button>
          </div>}
        </>} alerts={(alerts.length > 0 || shownError) && <div className="alerts">
        {shownError && <div className="alert-strip">
          <div role="alert" className="toast-text"><span className="toast-main">{shownError}</span></div>
          <button type="button" className="notice-close" aria-label="Dismiss" onClick={() => setDismissedError(errorText)}>×</button>
        </div>}
        {alerts.map(entry => <div className="alert-strip" key={alerts.indexOf(entry)}>
          <div role="alert" className="toast-text"><span className="toast-main">{entry.text}</span>
            {entry.detail && <details><summary>Details</summary><p>{entry.detail}</p></details>}</div>
          <button type="button" className="notice-close" aria-label="Dismiss" onClick={() => setAlerts(list => list.filter(item => item !== entry))}>×</button>
        </div>)}
      </div>} />}>
      {shownSection === 'travel' && <KeyTravel status={live.status} debug={debug} snapshot={live.snapshot} batch={live.batch}
        restorePosition={live.restorePosition} bank={live.bank} setBank={live.setBank} onRead={live.onRead}
        onActivateMagneticBank={live.onActivateMagneticBank} onApply={live.onApply} onApplyMagneticBatch={live.onApplyMagneticBatch}
        onRestore={live.onRestore} canRestore={live.canRestore} onResetMagnetic={live.onResetMagnetic} selected={selected} setSelected={setSelected} />}
      {shownSection === 'keymap' && <Keymap {...writes} macroDraft={macroDraft} setMacroDraft={setMacroDraft} />}
      {shownSection === 'lighting' && <Lighting {...writes} />}
      {shownSection === 'device' && <Device {...writes} />}
      {shownSection === 'profiles' && <div className="section-body">
        <div className="section-toolbar">
          <Tabs id={profilesTabs} label="Profiles and backup" value={profilesTab} onChange={setProfilesTab}
            options={[{ id: 'profiles', label: 'Profiles' }, { id: 'backup', label: 'Backup & restore' }]} />
        </div>
        <TabPanel tabs={profilesTabs} value={profilesTab}>{profilesTab === 'profiles'
          ? <LiveProfiles snapshot={live.snapshot} reading={busy} debug={debug} scene={live.scene} onReadScene={live.onReadScene} onRunPlan={writes.onRunPlan} progress={live.progress} />
          : <Backup busy={busy} debug={debug} scene={live.scene} firmware={live.fullFirmware} backupFile={live.backupFile}
            onRunPlan={writes.onRunPlan} sessionMacroSteps={live.sessionMacroSteps} backup={backup} setBackup={setBackup} />}</TabPanel>
      </div>}
      {shownSection === 'calibration' && <Calibration busy={busy} debug={debug} scene={live.scene} firmware={live.fullFirmware}
        calibration={live.calibration} run={live.calibrationRun} check={live.calibrationCheck} confirmation={live.calibrationConfirmation} backupFile={live.backupFile}
        onStart={live.onStartCalibration} onFinish={live.onFinishCalibration} onReadScene={live.onReadScene} />}
      {shownSection === 'debug' && <Debug status={live.status} snapshot={live.snapshot} scene={live.scene} firmware={live.firmware}
        pageCrcs={live.pageCrcs} page={live.page} trace={live.trace} onReadInfo={live.onReadInfo} onReadPageCrcs={live.onReadPageCrcs}
        onReadPage={live.onReadPage} onReadLayer1Macro={live.onReadLayer1Macro} onReadScene={live.onReadScene} />}
    </Shell>
    </ReadButtonsContext.Provider>
    </div>
  </>);
}
