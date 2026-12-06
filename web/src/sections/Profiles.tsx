import { useEffect, useMemo, useState } from 'react';
import { compareBankSnapshots, exportSnapshot, readStoredProfile, type BankSnapshot, type StoredProfile } from '../snapshotProfile';
import { planProfileApply, type RestorePlan } from '../restorePlan';
import type { LiveScene, J2w68ImageKey } from '../liveReadSession';
import { PlanView, type RunProgress } from '../plan';
import { Hint, downloadJson } from '../ui';
import { positionId } from './KeyTravel';

// Profiles: named single-bank snapshots kept in this browser.

type Snapshot = BankSnapshot;
type ApplyProps = {
  scene: LiveScene | null;
  onReadScene?: (keys: readonly J2w68ImageKey[]) => void;
  onRunPlan?: (plan: RestorePlan, label: string, savesOffered?: boolean) => void;
  progress?: RunProgress;
};

const profileKey = 'su68.profiles.v1';

function loadProfiles(): StoredProfile[] {
  try {
    const stored = JSON.parse(localStorage.getItem(profileKey) ?? '[]');
    if (!Array.isArray(stored)) return [];
    const byName = new Map<string, StoredProfile>();
    for (const value of stored) {
      const profile = readStoredProfile(value);
      if (profile) byName.set(profile.name, profile);
    }
    return [...byName.values()];
  } catch { return []; }
}

// Applies a saved single-bank profile to a bank: one verified write per
// differing record, planned against the bank as last read, then optionally Save Mx.
function ProfileApply({ profile, reading, scene, onReadScene, onRunPlan }: { profile: StoredProfile; reading: boolean } & ApplyProps) {
  const [target, setTarget] = useState<0 | 1 | 2>((profile.snapshot.bank - 1) as 0 | 1 | 2);
  const [save, setSave] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const images = scene?.images;
  const plan = useMemo(() => images ? planProfileApply(profile.snapshot, target, images, { save }) : null, [profile, target, images, save]);
  const label = `Apply profile ${profile.name} to M${target + 1}`;
  if (!onRunPlan || !onReadScene) return null;
  const shownBank = target === 0 ? images?.m1 : target === 1 ? images?.m2 : images?.m3;
  return (
    <section className="card" aria-label="Apply profile to a bank">
      <div className="card-head"><h3>Apply to keyboard</h3></div>
      <div className="card-body">
        <div className="row-wrap">
          <label className="field inline"><span>Apply to bank</span>
            <select value={target} disabled={reading} onChange={event => { setTarget(Number(event.currentTarget.value) as 0 | 1 | 2); setConfirming(false); }}>
              <option value={0}>M1</option><option value={1}>M2</option><option value={2}>M3</option>
            </select>
          </label>
          <label className="check"><input type="checkbox" checked={save} disabled={reading} onChange={() => { setSave(value => !value); setConfirming(false); }} />{' '}
            Save M{target + 1} after the writes</label>
          <button className="quiet" type="button" disabled={reading} onClick={() => onReadScene(['dev', 'm1', 'm2', 'm3'])}>Read banks for apply</button>
        </div>
        {profile.snapshot.bank !== target + 1 && <Hint>Read from M{profile.snapshot.bank}; applied key by key to M{target + 1}.</Hint>}
        {!shownBank ? <p className="hint" role="status">Read the banks to plan the apply.</p> : plan && <PlanView plan={plan} title={label} />}
        <div className="button-row">
          <button className="primary" type="button" disabled={reading || !plan || !!plan.refused || plan.steps.length === 0 || confirming}
            onClick={() => setConfirming(true)}>Apply profile to M{target + 1} ({plan?.steps.length ?? 0} transactions)</button>
        </div>
        {confirming && plan && <div className="confirm" role="group" aria-label="Confirm profile apply">
          <p className="status" role="alert">{`Send ${plan.writes} write(s)${plan.saves ? ` and Save M${target + 1}` : ''} to the keyboard?${plan.saves ? '' : ' The bank stays unsaved until you press Save; auto-save leaves it alone.'}`}</p>
          <div className="button-row">
            <button className="primary" type="button" disabled={reading} onClick={() => { setConfirming(false); onRunPlan(plan, label, true); }}>Start apply</button>
            <button className="quiet" type="button" onClick={() => setConfirming(false)}>Cancel</button>
          </div>
        </div>}
      </div>
    </section>
  );
}

function OpenedProfile({ profile, snapshot, reading, debug, ...apply }: { profile: StoredProfile; snapshot: Snapshot | null; reading: boolean; debug: boolean } & ApplyProps) {
  const { bank, crc, activeMagneticLayer } = profile.snapshot;
  const comparison = !reading && snapshot ? compareBankSnapshots(profile.snapshot, snapshot) : null;
  const describe = (bytes: { offset: number; saved: number; current: number }[]) => bytes.map(({ offset, saved, current }) =>
    `[${offset}] ${saved.toString(16).padStart(2, '0')} → ${current.toString(16).padStart(2, '0')}`).join('; ');
  return (
    <section className="card" aria-label="Opened snapshot">
      <div className="card-head">
        <h3>{profile.name} · M{bank}</h3>
        <div className="card-actions">
          <button className="quiet" type="button" onClick={() => downloadJson(profile, `su68-m${bank}-profile.json`)}>Export opened profile JSON</button>
        </div>
      </div>
      <div className="card-body">
        {debug && <p className="hint debug-line">Cache token 0x{crc.toString(16).padStart(8, '0')} · active bank {activeMagneticLayer <= 2 ? `M${activeMagneticLayer + 1}` : `unknown (${activeMagneticLayer})`}</p>}
        {reading ? <p className="hint">Reading the keyboard…</p> : !comparison ?
          <p className="hint">Read M{bank} under Key travel to compare.</p> : <>
            <p className="hint" role="status">{comparison.records.length === 0 && comparison.trailer.length === 0
              ? 'All bank bytes match the current M' + bank + ' snapshot.'
              : `${comparison.records.length} changed record(s); ${comparison.trailer.length} changed trailing byte(s).`}{' '}
              {comparison.crcChanged && 'The reported cache token differs. '}{comparison.activeLayerChanged && 'The reported active magnetic bank differs.'}
            </p>
            {comparison.records.length > 0 && <div className="table-scroll"><table>
              <caption>Changed record bytes: saved → current (hex values, decimal offsets)</caption>
              <thead><tr><th scope="col">Record</th><th scope="col">Byte changes</th></tr></thead>
              <tbody>{comparison.records.map(({ row, column, bytes }) => <tr key={positionId({ row, column })}>
                <th scope="row">Row {row}, column {column}</th><td>{describe(bytes)}</td>
              </tr>)}</tbody>
            </table></div>}
            {comparison.trailer.length > 0 && <p className="hint">Trailing bytes: {describe(comparison.trailer)}</p>}
          </>}
      </div>
    </section>
  );
}

export function LiveProfiles({ snapshot, reading, debug = false, ...apply }: { snapshot: Snapshot | null; reading: boolean; debug?: boolean } & ApplyProps) {
  const [profiles, setProfiles] = useState(loadProfiles);
  const [name, setName] = useState('');
  const [openedName, setOpenedName] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [storageError, setStorageError] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const opened = profiles.find(profile => profile.name === openedName);
  useEffect(() => {
    if (!dirty) return;
    try { localStorage.setItem(profileKey, JSON.stringify(profiles)); setStorageError(false); }
    catch { setStorageError(true); }
  }, [dirty, profiles]);
  function save(profile: StoredProfile) {
    setProfiles(current => [...current.filter(entry => entry.name !== profile.name), profile]);
    setOpenedName(profile.name);
    setDirty(true);
  }
  function remove(profileName: string) {
    setProfiles(current => current.filter(entry => entry.name !== profileName));
    if (openedName === profileName) setOpenedName(null);
    setDirty(true);
  }
  return (
    <div className="profiles" aria-label="Profile library" role="region">
      <section className="card" aria-label="Profile library list">
        <div className="card-head"><h3>Profiles ({profiles.length})</h3></div>
        <div className="card-body">
          <Hint>A profile holds one magnetic bank (key travel), stored in this browser.</Hint>
          {storageError && <p role="alert">Browser storage could not be updated. Export the profile to retain it.</p>}
          <div className="preset-form">
            <label className="field"><span>Profile name</span>
              <input type="text" maxLength={40} value={name} placeholder="e.g. Gaming" onChange={event => setName(event.currentTarget.value)} />
            </label>
            <button className="primary" type="button" disabled={reading || !snapshot || name.trim().length === 0} onClick={() => {
              if (!snapshot) return;
              save({ name: name.trim(), savedAt: new Date().toISOString(), snapshot: exportSnapshot(snapshot) });
              setName('');
            }}>Save current snapshot</button>
          </div>
          {!snapshot && <Hint>Read a bank under Key travel to save it.</Hint>}
          <label className="field"><span>Import profile JSON</span>
            <input type="file" accept="application/json" onChange={async event => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              if (!file) return;
              try {
                const parsed = JSON.parse(await file.text());
                const normalized = readStoredProfile(parsed)
                  ?? readStoredProfile({ name: file.name.replace(/\.json$/i, ''), savedAt: new Date().toISOString(), snapshot: parsed });
                if (!normalized) throw new Error('Not a consistent SU68 matrix snapshot');
                save(normalized);
                setImportError(null);
              } catch (failure) {
                setImportError(`Import failed: ${failure instanceof Error ? failure.message : String(failure)}`);
              }
            }} />
          </label>
          {importError && <p role="alert">{importError}</p>}
          <ul className="preset-list">
            {profiles.map(profile => (
              <li key={profile.name}>
                <div>{profile.name}<br /><span className="hint">M{profile.snapshot.bank} · saved {profile.savedAt.slice(0, 10)}</span></div>
                <div className="button-row">
                  <button className="quiet" type="button" aria-pressed={openedName === profile.name}
                    aria-label={`Open ${profile.name}`} onClick={() => setOpenedName(profile.name)}>Open</button>
                  <button className="quiet" type="button" aria-label={`Delete ${profile.name}`} onClick={() => remove(profile.name)}>Delete</button>
                </div>
              </li>
            ))}
          </ul>
          {profiles.length === 0 && <p className="hint">No saved profiles yet.</p>}
        </div>
      </section>
      {opened && <div className="profile-detail">
        <OpenedProfile profile={opened} snapshot={snapshot} reading={reading} debug={debug} {...apply} />
        <ProfileApply key={opened.name} profile={opened} reading={reading} {...apply} />
      </div>}
    </div>
  );
}
