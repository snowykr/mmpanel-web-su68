import { useId, useState } from 'react';
import { lightEffects } from '../../../protocol/j2w68_page_probe';
import { j2w68ComboPageSelector } from '../../../protocol/decode_j2w68';
import { J2W68_KEY_MODE, decodeJ2w68ProgrammingPage } from '../../../protocol/j2w68_protocol';
import type { J2w68ImageKey, LiveScene } from '../liveReadSession';
import type { LivePageSummary } from '../useLiveRead';
import { exportSnapshot, type BankSnapshot } from '../snapshotProfile';
import { TabPanel, Tabs, downloadJson, keyLabel } from '../ui';
import { programmingKeys } from './types';
import { positionId } from './KeyTravel';

// Debug mode only: raw reads, the protocol transcript, raw matrices and tables.

type DebugProps = {
  status: 'idle' | 'reading' | 'ready' | 'error';
  snapshot: BankSnapshot | null;
  scene: LiveScene | null;
  firmware: string | null;
  pageCrcs: readonly { opcode: number; crc: number }[] | null;
  page: LivePageSummary | null;
  trace: readonly string[];
  onReadInfo: () => void;
  onReadPageCrcs: () => void;
  onReadPage: (selector: number) => void;
  onReadLayer1Macro: () => void;
  onReadScene: (keys: readonly J2w68ImageKey[]) => void;
};

// Explicit read-only page probes beyond the startup set.
const pageCandidates = [0x02, 0x04, 0x06, 0x13] as const;
const auxiliaryPages = [[0x07, 'MixTop'], [0x08, 'MixEnter'], [0x09, 'MixCircle'], [0x0f, 'wireless configuration']] as const;

type DebugTab = 'reads' | 'transcript' | 'matrix' | 'macros' | 'capabilities';

export function Debug(props: DebugProps) {
  const [tab, setTab] = useState<DebugTab>('reads');
  const tabs = useId();
  return (
    <div className="section-body">
      <div className="section-toolbar">
        <Tabs id={tabs} label="Debug" value={tab} onChange={setTab} options={[
          { id: 'reads', label: 'Page reads' }, { id: 'transcript', label: `Transcript (${props.trace.length})` },
          { id: 'matrix', label: 'Raw matrix' }, { id: 'macros', label: 'Macro descriptors' }, { id: 'capabilities', label: 'Capabilities' },
        ]} />
      </div>
      <TabPanel tabs={tabs} value={tab}>
      {tab === 'reads' && <Reads {...props} />}
      {tab === 'transcript' && <section className="card" aria-label="Protocol transcript card">
        <div className="card-body">
          <p className="hint">Masked 20-byte reports in order (last 120).</p>
          <pre className="transcript" aria-label="Protocol transcript">{props.trace.join('\n')}</pre>
        </div>
      </section>}
      {tab === 'matrix' && <RawMatrix snapshot={props.snapshot} status={props.status} />}
      {tab === 'macros' && <section className="card" aria-label="Macro descriptors">
        <div className="card-head"><h3>Macro descriptors</h3>
          <div className="card-actions"><button className="quiet" type="button" disabled={props.status === 'reading'} onClick={() => props.onReadScene(['dev', 'p1', 'p2', 'p3'])}>Read macro descriptors</button></div>
        </div>
        <div className="card-body"><MacroDescriptors scene={props.scene} /></div>
      </section>}
      {tab === 'capabilities' && <Capabilities />}
      </TabPanel>
    </div>
  );
}

function Reads({ status, page, firmware, pageCrcs, onReadInfo, onReadPage, onReadPageCrcs, onReadLayer1Macro }: DebugProps) {
  const reading = status === 'reading';
  return (
    <section className="card" aria-label="Page reads">
      <div className="card-body">
        <div className="button-row">
          <button className="quiet" type="button" disabled={reading} onClick={onReadInfo}>Read device info</button>
          <button className="quiet" type="button" disabled={reading} onClick={() => onReadPage(0x01)}>Read active layers</button>
          <button className="quiet" type="button" disabled={reading} onClick={onReadPageCrcs}>Read page checksums</button>
          {pageCandidates.map(selector => (
            <button className="quiet" key={selector} type="button" disabled={reading}
              onClick={() => onReadPage(selector)}>Read page 0x{selector.toString(16)}</button>
          ))}
          {auxiliaryPages.map(([selector, label]) => (
            <button className="quiet" key={selector} type="button" disabled={reading}
              onClick={() => onReadPage(selector)}>Read {label}</button>
          ))}
          <button className="quiet" type="button" disabled={reading} onClick={onReadLayer1Macro}>Read layer 1 macro steps</button>
          <button className="quiet" type="button" disabled={reading} onClick={() => onReadPage(j2w68ComboPageSelector)}>Read Combo page</button>
        </div>
        {page && <p className="hint">Last page read, 0x{page.selector.toString(16)}: {page.fragments} fragments, {page.bytes} advertised bytes{page.candidateBytes !== null ? `, ${page.candidateBytes} candidate bytes` : ''}, first advertised bytes{' '}
          <code className="count">{page.head}</code>.</p>}
        {page?.lightingPreset && <p className="hint" role="status">
          Active backlight preset: {lightEffects.find(effect => effect.index === page.lightingPreset?.activeIndex)?.label ?? 'Unknown'} ({page.lightingPreset.activeIndex}).
          {' '}Stored Normal preset: raw custom flag {page.lightingPreset.normalCustom}, RGB <code>{page.lightingPreset.normalRgb}</code>.
          {' '}EQ configuration bytes: <code>{page.lightingPreset.eqConfig}</code>.
        </p>}
        {page?.selector === 0x01 && <DeviceSettingsReadback config={page.deviceConfig ?? null} />}
        {page?.selector === 0x0f && <p className="hint" role="status">{page.wirelessAirRate === undefined
          ? 'Wireless AirRate unknown: the page did not match the expected shape.'
          : `Wireless AirRate (raw): ${page.wirelessAirRate}.`}</p>}
        {page && <ProgrammingReadback {...page} />}
        {page?.selector === j2w68ComboPageSelector && <p className="hint" role="status">{!page.combo
          ? 'Combo state unknown: the page did not match the expected shape.'
          : page.combo.unrecognized.length === 0
            ? `Combo: all ${page.combo.records} slots match the empty stock state.`
            : `Combo slots ${page.combo.unrecognized.join(', ')} differ from the empty stock state.`}</p>}
        {page?.mode != null && <p className="hint">Counter-strafe markers on page 0x13:{' '}
          <code className="count">{page.mode === 'off' ? 'off' : page.mode === 'snap' ? 'A/D SNAP' : page.mode === 'wasdDks' ? 'WASD DKS' : 'unknown'}</code>.</p>}
        {firmware && <p className="hint">Device firmware: <code className="count">{firmware}</code>.</p>}
        {pageCrcs && pageCrcs.length > 0 && <p className="hint">Page checksums:{' '}
          {pageCrcs.map(({ opcode, crc }) => <code className="count" key={opcode}>0x{opcode.toString(16)}: {crc.toString(16).padStart(8, '0')} </code>)}
        </p>}
      </div>
    </section>
  );
}

function ProgrammingReadback({ selector, bindings, macroDescriptor, macro }: LivePageSummary) {
  const layer = selector === 0x02 ? 1 : selector === 0x04 ? 2 : selector === 0x13 ? 3 : null;
  if (layer === null) return null;
  return (
    <div className="hint">
      <p>Programming layer {layer} page (reading does not select the layer).</p>
      <p role="status">{macroDescriptor === null
        ? 'Macro descriptor step count unknown: the page did not match the measured fragment shape.'
        : `Macro descriptor step count: ${macroDescriptor.allStepCount}. Candidate mode-1 record total: ${macroDescriptor.recordStepTotal} (${macroDescriptor.allStepCount === macroDescriptor.recordStepTotal ? 'matches header' : 'does not match header'}).${macro ? '' : ' No macro sequence was read.'}`}</p>
      {macro && <>
        <p role="status">Layer 1 record {macro.recordIndex}: read {macro.steps.length} stored keyboard steps.</p>
        <p>Macro descriptor: roll {macro.flags.roll}, combo {macro.flags.combo}, roll delay {macro.flags.rollDelay}.</p>
        <ol aria-label="Stored macro steps">{macro.steps.map((step, index) => <li key={index}>
          {step.status === 1 ? 'Press' : 'Release'} row {step.keyRow}, column {step.keyColumn}; delay {step.interval} ms.
        </li>)}</ol>
      </>}
      {!bindings ? <p>Binding fields are unknown: the page did not match the expected shape.</p> : <>
        <ul aria-label={`Programming layer ${layer} binding readback`}>
          {bindings.map(binding => <li key={binding.keyIndex}>
            Record {binding.keyIndex}: {binding.kind === 'target'
              ? `target row ${binding.row}, column ${binding.column}${binding.column === 0 ? ' (modifier slot)' : ''}${layer < 3 ? ' (assignment type unknown)' : ''}`
              : binding.kind === 'media' ? `media type ${binding.mediaType}, index ${binding.mediaIndex}`
              : binding.kind === 'fn' ? 'FN marker (no target readback)'
              : binding.kind === 'dks' ? 'DKS marker (trigger unknown)' : 'unknown assignment'}.
          </li>)}
        </ul>
      </>}
    </div>
  );
}

function DeviceSettingsReadback({ config }: { config: NonNullable<LivePageSummary['deviceConfig']> | null }) {
  if (!config) return <p className="hint" role="status">Device settings unknown: the device configuration did not match the expected shape.</p>;
  const { programming, magnetic, transportMode, performanceMode, comboFlag, fnAltSwap,
    windowsKeyLock, wirelessSleep, sleepDelay, fastSleep, fastSleepDelay, fpsEnhance } = config;
  return <section aria-label="Device settings readback">
    <p className="hint" role="status">Active Programming layer: {programming <= 2 ? programming + 1 : 'unknown'}. Active magnetic bank: {magnetic <= 2 ? `M${magnetic + 1}` : 'unknown'}.</p>
    <p className="hint">Raw settings: Windows-key lock {windowsKeyLock}, wireless sleep {wirelessSleep}, sleep delay {sleepDelay}, fast sleep {fastSleep}, fast sleep delay {fastSleepDelay}, FPS Enhance {fpsEnhance}, transport {transportMode}, performance {performanceMode}, Combo flag {comboFlag}, Fn/Alt swap {fnAltSwap}.</p>
  </section>;
}

function RawMatrix({ snapshot, status }: { snapshot: BankSnapshot | null; status: DebugProps['status'] }) {
  if (!snapshot) return <p className="hint" role="status">Read a bank under Key travel first.</p>;
  return (
    <section className="card" aria-label={`Raw M${snapshot.bank} matrix`}>
      <div className="card-head"><h3>Raw M{snapshot.bank} matrix ({snapshot.records.length} records)</h3>
        <div className="card-actions"><button className="quiet" type="button" disabled={status === 'reading'}
          onClick={() => downloadJson(exportSnapshot(snapshot), `su68-m${snapshot.bank}-snapshot.json`)}>Download snapshot JSON</button></div>
      </div>
      <div className="card-body">
        <p className="hint">Cache token: <code className="count">0x{snapshot.crc.toString(16).padStart(8, '0')}</code> (does not verify bank contents). Active magnetic bank: {snapshot.activeMagneticLayer <= 2 ? `M${snapshot.activeMagneticLayer + 1}` : `unknown (${snapshot.activeMagneticLayer})`}.</p>
        <div className="table-scroll" role="region" aria-label="Scrollable matrix table" tabIndex={0}>
          <table>
            <caption>M{snapshot.bank} raw matrix records</caption>
            <thead><tr>{['Row', 'Column', 'RT flag', 'RT head', 'RT press', 'RT release', 'Fixed press', 'Fixed release', 'Fixed dead'].map(name => <th key={name} scope="col">{name}</th>)}</tr></thead>
            <tbody>
              {snapshot.records.map(record => (
                <tr key={positionId(record)}>
                  <td>{record.row}</td><td>{record.column}</td><td>{record.rtFlag}</td><td>{record.rtHead}</td><td>{record.rtPress}</td>
                  <td>{record.rtRelease}</td><td>{record.fixedPress}</td><td>{record.fixedRelease}</td><td>{record.fixedDead}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}

function MacroDescriptors({ scene }: { scene: LiveScene | null }) {
  const rows = programmingKeys.flatMap((key, layer) => {
    const page = scene?.images[key];
    if (!page) return [];
    return decodeJ2w68ProgrammingPage(page).keys
      .filter(record => record.mode === J2W68_KEY_MODE.PROG || record.prog.step > 0)
      .map(record => ({ layer, record }));
  });
  const read = programmingKeys.filter(key => scene?.images[key]).length;
  return <>
    <p className="hint" role="status">{read === 0 ? 'Read Programming layers to list macro descriptors.'
      : `${rows.length} macro record(s) on ${read} read layer(s).`}</p>
    {rows.length > 0 && <div className="table-scroll"><table>
      <caption>Macro descriptors (read-only)</caption>
      <thead><tr><th scope="col">Layer</th><th scope="col">Key</th><th scope="col">Steps</th><th scope="col">is_roll</th><th scope="col">is_combo</th><th scope="col">roll_delay</th></tr></thead>
      <tbody>{rows.map(({ layer, record }) => <tr key={`${layer}:${record.row}:${record.col}`}>
        <td>{layer + 1}</td><td>{keyLabel(record.row, record.col)} ({record.row}, {record.col})</td>
        <td>{record.prog.step}</td><td>{record.prog.isRoll}</td><td>{record.prog.isCombo}</td><td>{record.prog.rollDelay}</td>
      </tr>)}</tbody>
    </table></div>}
  </>;
}

const capabilityRows = [
  ['Every write', 'fresh complete preimage, one frame, complete readback against the exact expected image; otherwise not confirmed (no retry, no rollback)'],
  ['Persistence', 'RAM only until the matching save; AirRate and Combo save themselves; a Fn release saves device settings and lighting'],
  ['Magnetic records', 'all seven fields of any record in M1, M2 or M3; single-key reset to the firmware default; multi-key batch; save per bank'],
  ['Magnetic bank activation', 'any bank'],
  ['Programming', 'remap (key or mouse, optional rapid fire), DKS (key or mouse button, optional interval to all keys), FN, media, lock/unlock, reset on the active layer; save per layer; stale macro word cleaning'],
  ['Macros', '1–300 key or mouse-button steps, playback flags, repeat gap; set, edit, clear'],
  ['Combo slots', 'trigger and command keys, reset, enable/disable, clear all; self-saving'],
  ['Counter-strafe', 'Off, WASD DKS, SNAP (A/D)'],
  ['Lighting', 'all 18 LIGHT_CFG fields; backlight presets with their stored fields; EQ (gains not readable); all 16 MixCircle modes'],
  ['Per-key lighting', 'MixTop static, breathing, off, reset, modes 0/3/4; MixEnter effect, colour, lock, reset, all-keys header; checked-key batch'],
  ['Device settings', 'Windows-key lock, wireless sleep, sleep delays, fast sleep, Fn/Alt swap, Combo flag'],
  ['FPS Enhance, performance mode', 'confirmed reboot actions; Beast and Eye only'],
  ['2.4 GHz AirRate', '1–4; self-saving; no effect on the wired SU68'],
  ['Windows / Mac layout', 'per Programming layer: LWin/LAlt swap, optional Right Alt as Command, reset back'],
  ['Calibration', 'start (08 30 01) and end (08 30 02) only, each once; the keyboard saves page 0x18 and restarts; the session ends there, and the next read of page 0x18 (by itself when the keyboard returns, or Read keyboard) is checked against this run\'s key minima (informational)'],
  ['Profiles, backup and restore', 'single-bank profiles with apply to Mx; full-device backup (calibration archived, never restored); planned restore with optional saves'],
  ['Not offered', 'transport modes, Balance and Energy, firmware update, bootloader, factory reset, calibration cancel and reset, MAG_MODEL'],
] as const;

function Capabilities() {
  return (
    <section className="card" aria-label="Capability matrix">
      <div className="card-body">
        <table>
          <caption>What this build does</caption>
          <thead><tr><th scope="col">Capability</th><th scope="col">Status</th></tr></thead>
          <tbody>{capabilityRows.map(([capability, status]) => <tr key={capability}><td>{capability}</td><td>{status}</td></tr>)}</tbody>
        </table>
      </div>
    </section>
  );
}
