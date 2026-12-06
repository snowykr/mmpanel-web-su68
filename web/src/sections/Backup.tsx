import { useMemo, useState } from 'react';
import { deviceBackupKeys, missingBackupImages, readDeviceBackup, type DeviceBackup, type DeviceBackupFile } from '../deviceBackup';
import {
  planDeviceRestore, restoreFamilies, restoreFamilyLabels, restoreSaveLabels, type RestoreFamily, type RestorePlan, type RestoreSave,
} from '../restorePlan';
import type { LiveScene } from '../liveReadSession';
import type { J2w68KnownMacroSteps } from '../../../protocol/j2w68_transaction';
import { PlanView } from '../plan';
import { Hint } from '../ui';

// Full-device backup (every image Studio reads) and a planned restore.

export type ImportedBackup = { name: string; data: DeviceBackup };

export function downloadBackup(file: DeviceBackupFile) {
  const blob = new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `su68-backup-${file.createdAt.replace(/[:.]/g, '-')}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const defaultSaves: readonly RestoreSave[] = [];

export function Backup({ busy, debug, scene, firmware, backupFile, onRunPlan, sessionMacroSteps, backup, setBackup }: {
  busy: boolean; debug: boolean; scene: LiveScene | null; firmware: string | null;
  backupFile: () => DeviceBackupFile; onRunPlan: (plan: RestorePlan, label: string, savesOffered?: boolean) => void;
  sessionMacroSteps: readonly J2w68KnownMacroSteps[];
  // The imported backup file is kept above the section switch; the plan is always recomputed.
  backup: ImportedBackup | null; setBackup: (backup: ImportedBackup | null) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [families, setFamilies] = useState<readonly RestoreFamily[]>(restoreFamilies);
  const [saves, setSaves] = useState<readonly RestoreSave[]>(defaultSaves);
  const [clean, setClean] = useState(false);
  const [tokens, setTokens] = useState(true);
  const [confirming, setConfirming] = useState(false);
  const missing = missingBackupImages(scene?.images);
  const plan = useMemo(() => backup && scene ? planDeviceRestore(backup.data, scene, {
    families, saves, cleanStaleWords: clean, restoreTokens: tokens, sessionSteps: sessionMacroSteps,
  }) : null, [backup, scene, families, saves, clean, tokens, sessionMacroSteps]);
  const toggle = <T,>(list: readonly T[], value: T) => list.includes(value) ? list.filter(entry => entry !== value) : [...list, value];
  const macroCount = backup ? backup.data.macroSteps.reduce((sum, layer) => sum + Object.keys(layer).length, 0) : 0;
  return (
    <div className="backup">
      <section className="card" aria-label="Backup">
        <div className="card-head"><h3>Backup</h3></div>
        <div className="card-body">
          <Hint>A backup holds every setting Studio can read, except the Mac layer's keys (they cannot be read). The key calibration is kept as read-only data and never restored: only calibrating writes it. Use Read keyboard first.</Hint>
          <p className="hint" role="status">{missing.length === 0 && firmware
            ? `All ${deviceBackupKeys.length} images are shown (firmware ${firmware})${scene?.images.cal ? ', and the calibration to archive' : '; the calibration is not read and will not be archived'}.`
            : `Read: ${deviceBackupKeys.length - missing.length} of ${deviceBackupKeys.length} parts${debug && missing.length ? ` (missing ${missing.join(', ')})` : ''}${firmware ? '' : '; firmware not read'}. Use Read keyboard to read them all.`}</p>
          <div className="button-row">
            <button className="primary" type="button" disabled={busy || missing.length > 0 || !firmware} onClick={() => {
              try { downloadBackup(backupFile()); setError(null); } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
            }}>Export full-device backup JSON</button>
          </div>
        </div>
      </section>
      <section className="card" aria-label="Restore">
        <div className="card-head"><h3>Restore</h3></div>
        <div className="card-body">
          <label className="field"><span>Import backup JSON</span>
            <input type="file" accept="application/json" onChange={async event => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              if (!file) return;
              try {
                setBackup({ name: file.name, data: readDeviceBackup(JSON.parse(await file.text())) });
                setError(null);
                setConfirming(false);
              } catch (failure) {
                setBackup(null);
                setError(`Import failed: ${failure instanceof Error ? failure.message : String(failure)}`);
              }
            }} />
          </label>
          {error && <p className="status" role="alert">{error}</p>}
          {backup && <section aria-label="Restore from backup">
            <p className="hint" role="status">Backup {backup.name}: made {backup.data.createdAt} on firmware {backup.data.firmware}; macro steps known for {macroCount} macro record(s).</p>
            <Hint>The restore plan is built from what was last read: use Read keyboard first. It stops at the first change that is not confirmed. The Mac layer's keys are not restored; which layer is selected is, with the device settings.</Hint>
            <fieldset>
              <legend>Restore these parts</legend>
              <div className="check-grid">{restoreFamilies.map(family => <label key={family} className="check">
                <input type="checkbox" checked={families.includes(family)} disabled={busy}
                  onChange={() => { setFamilies(list => toggle(list, family)); setConfirming(false); }} /> {restoreFamilyLabels[family]}
              </label>)}</div>
            </fieldset>
            {debug && <>
              <label className="check"><input type="checkbox" checked={clean} disabled={busy} onChange={() => { setClean(value => !value); setConfirming(false); }} />{' '}
                Clean stale macro words where the backup has none</label>
              <label className="check"><input type="checkbox" checked={tokens} disabled={busy} onChange={() => { setTokens(value => !value); setConfirming(false); }} />{' '}
                Save with the backup's token when a table is then byte-identical to the backup</label>
            </>}
            {plan && plan.saveOptions.length > 0 && <fieldset>
              <legend>Save after restoring</legend>
              <div className="check-grid">{plan.saveOptions.map(save => <label key={save} className="check">
                <input type="checkbox" checked={saves.includes(save)} disabled={busy}
                  onChange={() => { setSaves(list => toggle(list, save)); setConfirming(false); }} /> {restoreSaveLabels[save]}{' '}
              </label>)}</div>
            </fieldset>}
            {!scene || missing.length ? <p className="hint" role="status">Use Read keyboard to plan the restore{debug ? ` (missing ${missing.join(', ') || 'everything'})` : ''}.</p>
              : plan && <PlanView plan={plan} title="Restore plan" />}
            <div className="button-row">
              <button className="primary" type="button" disabled={busy || !plan || !!plan.refused || plan.steps.length === 0 || confirming}
                onClick={() => setConfirming(true)}>Restore from backup ({plan?.steps.length ?? 0} transactions)</button>
            </div>
            {confirming && plan && !plan.refused && <div className="confirm" role="group" aria-label="Confirm restore">
              <p className="status" role="alert">Send {plan.writes} write(s) and {plan.saves} save(s) to the keyboard? {plan.saves === 0 ? 'Nothing is saved: every change stays unsaved.' : 'Parts without a save stay unsaved.'} Auto-save leaves them alone: save them with the Save button.</p>
              <div className="button-row">
                <button className="primary" type="button" disabled={busy} onClick={() => { setConfirming(false); onRunPlan(plan, 'Restore from backup', true); }}>Start restore</button>
                <button className="quiet" type="button" onClick={() => setConfirming(false)}>Cancel</button>
              </div>
            </div>}
          </section>}
        </div>
      </section>
    </div>
  );
}
