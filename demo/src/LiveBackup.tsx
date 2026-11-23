import { useMemo, useState } from 'react';
import { deviceBackupKeys, missingBackupImages, readDeviceBackup, type DeviceBackup, type DeviceBackupFile } from './deviceBackup';
import {
  planDeviceRestore, restoreFamilies, restoreFamilyLabels, restoreSaveLabels, type RestoreFamily, type RestorePlan, type RestoreSave,
} from './restorePlan';
import type { LiveScene } from './liveReadSession';
import type { J2w68KnownMacroSteps } from '../../tools/j2w68_transaction';

export type RunProgress = { label: string; done: number; total: number } | null;

export const restoreRamNote = 'Every write is applied in RAM only and is lost on reconnect or power cycle until its table is saved (the saves below, or the buttons under "Save to keyboard"). Combo slots and AirRate save themselves at once. A Fn release on the keyboard also saves device settings and lighting.';

// The steps, saves and "not restored" entries of a plan, before anything is sent.
export function PlanView({ plan, title }: { plan: RestorePlan; title: string }) {
  if (plan.refused) return <p className="status" role="alert">{plan.refused}</p>;
  return (
    <div>
      <p className="status" role="status">{title}: {plan.writes} write(s) and {plan.saves} save(s), {plan.steps.length} verified transaction(s) in this order; {plan.notRestored.length} item(s) not restored.</p>
      {plan.steps.length > 0 && <details>
        <summary>Planned transactions ({plan.steps.length})</summary>
        <ol aria-label={`${title}: planned transactions`}>{plan.steps.map((step, i) => <li key={i}>
          {step.kind === 'save' ? 'Save: ' : ''}{step.label}
        </li>)}</ol>
      </details>}
      {plan.notRestored.length > 0 && <details open={plan.notRestored.length <= 12}>
        <summary>Not restored ({plan.notRestored.length})</summary>
        <ul aria-label={`${title}: not restored`}>{plan.notRestored.map((entry, i) => <li key={i}>
          not restored: {entry.item} — {entry.reason}
        </li>)}</ul>
      </details>}
    </div>
  );
}

export function ProgressLine({ progress }: { progress: RunProgress }) {
  if (!progress) return null;
  return <p className="status" role="status">{progress.label}: {progress.done} of {progress.total} transaction(s) done…</p>;
}

function downloadBackup(file: DeviceBackupFile) {
  const blob = new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `su68-backup-${file.createdAt.replace(/[:.]/g, '-')}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const defaultSaves: readonly RestoreSave[] = [];

export function LiveBackup({ busy, scene, firmware, progress, onReadAll, backupFile, onRunPlan, sessionMacroSteps }: {
  busy: boolean; scene: LiveScene | null; firmware: string | null; progress: RunProgress;
  onReadAll: () => void; backupFile: () => DeviceBackupFile; onRunPlan: (plan: RestorePlan, label: string) => void;
  sessionMacroSteps: readonly J2w68KnownMacroSteps[];
}) {
  const [backup, setBackup] = useState<{ name: string; data: DeviceBackup } | null>(null);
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
    <details>
      <summary>Full-device backup and restore</summary>
      <div className="detail-body">
        <p className="muted">A backup holds every complete image Studio reads: DEV_INIT, the three magnetic banks with their tokens, Programming pages 0x02, 0x04 and 0x13, LIGHT_CFG 0x11, backlight presets 0x06, MixTop 0x07, MixEnter 0x08, MixCircle 0x09, Combo 0x0d and G24 0x0f, with the firmware version, a timestamp and the steps of macros written and verified in this page session (the keyboard cannot report macro steps, so other macros are kept as records only). Reading and exporting send read requests only.</p>
        <div className="button-row">
          <button className="quiet" type="button" disabled={busy} onClick={onReadAll}>Read whole keyboard</button>
          <button className="quiet" type="button" disabled={busy || missing.length > 0 || !firmware} onClick={() => {
            try { downloadBackup(backupFile()); setError(null); } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
          }}>Export full-device backup JSON</button>
        </div>
        <p className="muted" role="status">{missing.length === 0 && firmware
          ? `All ${deviceBackupKeys.length} images are shown (firmware ${firmware}).`
          : `Shown: ${deviceBackupKeys.length - missing.length} of ${deviceBackupKeys.length} images${missing.length ? `; missing ${missing.join(', ')}` : ''}${firmware ? '' : '; firmware not read'}. "Read whole keyboard" reads them all.`}</p>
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
          <p className="muted" role="status">Backup {backup.name}: made {backup.data.createdAt} on firmware {backup.data.firmware}; macro steps known for {macroCount} macro record(s).</p>
          <p className="status" role="note">Restore writes RAM only until saved, and it is many transactions: one verified write per differing record or field, each with its own fresh read, frame and complete readback, in the order shown. It stops at the first transaction that is not confirmed; nothing is retried or rolled back. {restoreRamNote} The plan is computed from the images shown now: read the whole keyboard first.</p>
          <fieldset>
            <legend>Tables to restore</legend>
            <div className="two-up">{restoreFamilies.map(family => <label key={family} className="muted">
              <input type="checkbox" checked={families.includes(family)} disabled={busy}
                onChange={() => { setFamilies(list => toggle(list, family)); setConfirming(false); }} /> {restoreFamilyLabels[family]}
            </label>)}</div>
          </fieldset>
          <label className="muted"><input type="checkbox" checked={clean} disabled={busy} onChange={() => { setClean(value => !value); setConfirming(false); }} />{' '}
            Clean stale macro words where the backup has none (three transactions per record: a 2-step macro, a remap over it and a reset)</label><br />
          <label className="muted"><input type="checkbox" checked={tokens} disabled={busy} onChange={() => { setTokens(value => !value); setConfirming(false); }} />{' '}
            Save with the backup's token when a table is then byte-identical to the backup (otherwise a new CRC-32 token)</label>
          {plan && plan.saveOptions.length > 0 && <fieldset>
            <legend>Saves in the run (each after its table's writes)</legend>
            {plan.saveOptions.map(save => <label key={save} className="muted">
              <input type="checkbox" checked={saves.includes(save)} disabled={busy}
                onChange={() => { setSaves(list => toggle(list, save)); setConfirming(false); }} /> {restoreSaveLabels[save]}{' '}
            </label>)}
          </fieldset>}
          {!scene || missing.length ? <p className="muted" role="status">Read the whole keyboard to plan the restore (missing {missing.join(', ') || 'everything'}).</p>
            : plan && <PlanView plan={plan} title="Restore plan" />}
          <div className="button-row">
            <button className="primary" type="button" disabled={busy || !plan || !!plan.refused || plan.steps.length === 0 || confirming}
              onClick={() => setConfirming(true)}>Restore from backup ({plan?.steps.length ?? 0} transactions)</button>
          </div>
          {confirming && plan && !plan.refused && <div role="group" aria-label="Confirm restore">
            <p className="status" role="alert">Send {plan.writes} write(s) and {plan.saves} save(s) to the keyboard, one verified transaction at a time? {plan.saves === 0 ? 'No save is included: every write stays RAM only.' : 'Tables without a save stay RAM only.'}</p>
            <div className="button-row">
              <button className="primary" type="button" disabled={busy} onClick={() => { setConfirming(false); onRunPlan(plan, 'Restore from backup'); }}>Start restore</button>
              <button className="quiet" type="button" onClick={() => setConfirming(false)}>Cancel</button>
            </div>
          </div>}
          <ProgressLine progress={progress?.label === 'Restore from backup' ? progress : null} />
        </section>}
      </div>
    </details>
  );
}
