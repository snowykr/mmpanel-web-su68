import { useState } from 'react';
import { decodeJ2w68CalibrationPage, j2w68CalibrationCheckText, j2w68CalibrationState, J2W68_CAL_KEYS, type J2w68CalibrationCheck } from '../../../protocol/j2w68_calibration';
import type { J2w68CalibrationRun } from '../../../protocol/j2w68_transaction';
import { Su68Board } from '../Su68Board';
import { missingBackupImages, type DeviceBackupFile } from '../deviceBackup';
import type { LiveScene } from '../liveReadSession';
import { Hint, RefreshButton } from '../ui';
import { downloadBackup } from './Backup';

const indexOf = new Map(J2W68_CAL_KEYS.map(({ row, col }, i) => [`${row},${col}`, i]));
const stateText = { calibrated: 'Calibrated', uncalibrated: 'Not calibrated', other: 'Incomplete calibration' } as const;

// Manual calibration: `08 30 01`, press every key once, `08 30 02`; the keyboard
// saves page 0x18 and restarts. Nothing else is sent while it runs.
export function Calibration({ busy, debug, scene, firmware, calibration, run, check, confirmation, backupFile, onStart, onFinish, onReadScene }: {
  busy: boolean; debug: boolean; scene: LiveScene | null; firmware: string | null;
  // `lows`: each pressed key's lowest streamed reading so far, by stream index.
  calibration: { phase: 'running' | 'finishing'; done: readonly number[]; lows: ReadonlyMap<number, number> } | null;
  // The last run not yet checked against a read, and the check of the first read after it.
  run: J2w68CalibrationRun | null; check: J2w68CalibrationCheck | null;
  confirmation: () => { lost: readonly string[]; unknown: readonly string[] };
  backupFile: () => DeviceBackupFile; onStart: () => void; onFinish: () => void;
  onReadScene: (keys: readonly ('dev' | 'cal')[]) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [exportError, setExportError] = useState('');
  const cal = scene?.images.cal;
  const state = cal ? j2w68CalibrationState(cal) : null;
  const records = cal ? decodeJ2w68CalibrationPage(cal) : null;
  const done = new Set(calibration?.done ?? []);
  const running = calibration !== null;
  const missing = J2W68_CAL_KEYS.length - done.size;
  const canStart = !busy && !running && !!scene?.images.dev && !!cal;
  const backupMissing = missingBackupImages(scene?.images);
  const listed = confirming ? confirmation() : null;
  return (
    <div className="section-body">
      <div className="section-toolbar">
        <span className="pill" role="status">{running ? calibration.phase === 'running' ? 'Calibrating' : 'Finishing'
          : state ? stateText[state] : 'Not read'}</span>
        {running && <span className="pill">{done.size} of {J2W68_CAL_KEYS.length} keys</span>}
        <span className="toolbar-spacer" />
        {!running && (cal ? <RefreshButton label="Read calibration" disabled={busy} onClick={() => onReadScene(['dev', 'cal'])} />
          : <button className="primary" type="button" disabled={busy} onClick={() => onReadScene(['dev', 'cal'])}>Read calibration</button>)}
      </div>
      <div className="workbench">
        <div className="workbench-board">
          <div className="workbench-above board-head cal-legend">
            {running ? <span><i className="cal-dot press" aria-hidden="true" /> Lowest reading of each pressed key in this run</span>
              : <><span><i className="cal-dot rest" aria-hidden="true" /> Released (highest recorded)</span>
                <span><i className="cal-dot press" aria-hidden="true" /> Fully pressed (lowest recorded)</span>
                <span>Stored sensor readings per key; pressing a key lowers its reading.</span></>}
          </div>
          <Su68Board label="Calibration keys" className="matrix-grid board-calibration" renderKey={({ row, column, label }, style) => {
            const index = indexOf.get(`${row},${column}`) ?? -1;
            const record = records?.[row * 15 + column];
            const isDone = done.has(index);
            // During a run only this run's streamed minimum is shown: the page read before it holds the old calibration.
            const low = running ? calibration.lows.get(index) : undefined;
            const stored = !running && record && index >= 0 && (record.min !== 0 || record.max !== 0) ? record : undefined;
            return <div key={`${row},${column}`} className={`key-cell${isDone ? ' cal-done' : ''}`} style={style}
              data-done={isDone ? 'true' : undefined}
              aria-label={`${label}, row ${row}, column ${column}${isDone ? `, done${low === undefined ? '' : `, pressed ${low}`}` : ''}${stored ? `, released ${stored.max}, pressed ${stored.min}` : ''}`}>
              <span className="key-label">{label}</span>
              {stored && <><span className="key-value cal-rest">{stored.max}</span><span className="key-value cal-press">{stored.min}</span></>}
              {running && isDone && <span className="key-value cal-press">{low ?? 'done'}</span>}
            </div>;
          }} />
        </div>
        <div className="workbench-side">
          <section className="card inspector" aria-label="Calibrate">
            <div className="card-head"><h3>Calibrate keys</h3></div>
            <div className="card-body">
              {!running && !confirming && <>
                <p className="hint">Start, press every key once all the way down, then finish. The keyboard saves the calibration and restarts.</p>
                <div className="button-row">
                  <button className="primary" type="button" disabled={!canStart} onClick={() => setConfirming(true)}>Calibrate…</button>
                </div>
                {!cal && !run && <Hint>Read the keyboard first.</Hint>}
                {run && <p className="status" role="status">{run.keys.length < J2W68_CAL_KEYS.length
                  ? `Last run: ${run.keys.length} of ${J2W68_CAL_KEYS.length} keys pressed; not verifiable. Read the keyboard to see its calibration.`
                  : 'Last run: 68 of 68 keys. Read the keyboard to verify it.'}</p>}
                {check && <p className={check.kind === 'mismatch' ? 'status alert' : 'status'} role="status">{j2w68CalibrationCheckText(check)}.</p>}
              </>}
              {!running && confirming && listed && <div className="confirm" role="group" aria-label="Confirm calibration">
                <p className="status" role="alert">Calibrate the keys? At the end the keyboard saves the calibration and restarts: unsaved changes on the keyboard are lost (pressing Fn during calibration may save device settings and lighting first; not measured). Calibration can only be undone by calibrating again, or by Fn + O, which resets every setting.</p>
                {listed.lost.length > 0 && <ul aria-label="Unsaved edits the restart discards">{listed.lost.map((entry, i) => <li key={i}>{entry}</li>)}</ul>}
                {listed.unknown.length > 0 && <ul aria-label="Self-saving writes with an unknown outcome">{listed.unknown.map((entry, i) => <li key={i}>{entry}</li>)}</ul>}
                {listed.lost.length === 0 && <Hint>No unsaved change is listed in this session.</Hint>}
                <div className="button-row">
                  <button className="quiet" type="button" disabled={busy || backupMissing.length > 0 || !firmware} onClick={() => {
                    try { downloadBackup(backupFile()); setExportError(''); } catch (failure) { setExportError(failure instanceof Error ? failure.message : String(failure)); }
                  }}>Export backup first</button>
                  <button className="primary" type="button" disabled={!canStart} onClick={() => { setConfirming(false); onStart(); }}>Start calibration</button>
                  <button className="quiet" type="button" onClick={() => setConfirming(false)}>Cancel</button>
                </div>
                {(backupMissing.length > 0 || !firmware) && <Hint>Use Read keyboard to export a backup.</Hint>}
                {exportError && <p className="status" role="alert">{exportError}</p>}
              </div>}
              {running && calibration.phase === 'running' && <>
                <p className="status" role="status">Press every key once, all the way down. {done.size} of {J2W68_CAL_KEYS.length} done.</p>
                <div className="button-row">
                  <button className="primary" type="button" onClick={onFinish}>Finish calibration</button>
                </div>
                {done.size === 0 && <Hint>No key pressed yet. Finishing still saves and restarts; the result can't be verified.</Hint>}
                {done.size > 0 && missing > 0 && <Hint>{missing} key{missing === 1 ? '' : 's'} not pressed yet. Finish now: the result can't be verified.</Hint>}
                <Hint>Nothing else is sent while calibrating. Disconnect leaves the keyboard calibrating.</Hint>
              </>}
              {running && calibration.phase === 'finishing' && <p className="status" role="status">Finishing: the keyboard saves the calibration and restarts…</p>}
              {debug && <p className="hint debug-line">Frames: start 08 30 01, end 08 30 02 (each once); reads DEV_INIT and page 0x18 before; afterwards only waits for the restart (no reconnect). Never cancel (08 30 03) or reset (08 30 04).</p>}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
