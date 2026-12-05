import test from 'node:test';
import assert from 'node:assert/strict';
import { bases } from './fixtures/j2w68-hardware.mjs';
import { createFakeSu68 } from './fixtures/fake-su68-hid.mjs';
import * as frames from '../tools/j2w68_frames.ts';
import { j2w68FrameLogical, assertJ2w68SettingsFrameAllowed } from '../tools/j2w68_frames.ts';
import * as calibration from '../tools/j2w68_calibration.ts';
import {
  decodeJ2w68CalibrationInput, decodeJ2w68CalibrationPage, encodeJ2w68CalibrationEnd, encodeJ2w68CalibrationStart,
  j2w68CalibrationProblems, j2w68CalibrationState, J2W68_CAL_KEYS,
} from '../tools/j2w68_calibration.ts';
import { J2w68FirmwareError, j2w68CalibrationMismatchProblem, j2w68CalibrationPartialProblem, withJ2w68HidChannel } from '../tools/j2w68_transaction.ts';
import { calibrateOwnedSu68, isSameLiveDevice, readOwnedSu68Scene, writeOwnedSu68 } from '../demo/src/liveReadSession.ts';
import {
  adoptScene, afterCalibration, afterWrite, calibrationConfirmation, calibrationEndUnknownNote, calibrationInterruptedNote, emptyLiveState,
} from '../demo/src/liveState.ts';

const hex = bytes => Buffer.from(bytes).toString('hex');
const unhex = text => Uint8Array.from(Buffer.from(text, 'hex'));
const signal = () => AbortSignal.timeout(30_000);
const uncalibrated = () => unhex('0000fc08c409'.repeat(75));
const unbound = new Set(['2,12', '3,11', '4,3', '4,4', '4,6', '4,7', '4,8']);
function calibratedPage(offset = 0) {
  const page = new Uint8Array(450);
  const view = new DataView(page.buffer);
  for (let i = 0; i < 75; i++) {
    if (unbound.has(`${Math.floor(i / 15)},${i % 15}`)) continue;
    view.setUint16(i * 6 + 2, 1500 + i + offset, true);
    view.setUint16(i * 6 + 4, 2700 + i + offset, true);
  }
  return page;
}
const fast = { rebootDisconnectMs: 5, rebootReconnectMs: 30 };
const timeouts = { disconnectTimeoutMs: 300, reconnectTimeoutMs: 1000 };
function rig(cal = uncalibrated(), options = {}, init = {}) {
  return createFakeSu68({ pages: { 0x01: bases.devInit, 0x18: cal }, ...init }, { ...fast, ...options });
}
const until = async (check, ms = 5000) => {
  const end = Date.now() + ms;
  while (!check()) { if (Date.now() > end) throw new Error('timeout'); await new Promise(r => setTimeout(r, 5)); }
};

test('the two calibration frames are exactly 08 30 01 and 08 30 02; nothing else of 08 30 or 08 33 is encodable', () => {
  assert.equal(hex(j2w68FrameLogical(encodeJ2w68CalibrationStart())), '0830010000000000000000000000000000000000');
  assert.equal(hex(j2w68FrameLogical(encodeJ2w68CalibrationEnd())), '0830020000000000000000000000000000000000');
  assert.equal(encodeJ2w68CalibrationStart.length, 0, 'no arguments');
  assert.equal(encodeJ2w68CalibrationEnd.length, 0, 'no arguments');
  const encoders = Object.entries(calibration).filter(([name, value]) => typeof value === 'function' && /^encode/.test(name)).map(([name]) => name);
  assert.deepEqual(encoders.sort(), ['encodeJ2w68CalibrationEnd', 'encodeJ2w68CalibrationStart']);
  // The settings encoders and their guard still refuse calibration, MAG_MODEL and factory reset.
  for (const name of Object.keys(frames)) assert.doesNotMatch(name, /Calibrat|MagCal|Model|Factory/, name);
  for (const bad of ['0830', '083001', '083002', '083003', '083004', '0833', '08cc']) {
    assert.throws(() => assertJ2w68SettingsFrameAllowed(unhex(bad)), RangeError, bad);
  }
});

test('key indices 0–67 are the stock-labelled positions in row-major order (15, 15, 14, 14, 10)', () => {
  assert.equal(J2W68_CAL_KEYS.length, 68);
  assert.deepEqual([0, 1, 2, 3, 4].map(row => J2W68_CAL_KEYS.filter(key => key.row === row).length), [15, 15, 14, 14, 10]);
  assert.deepEqual(J2W68_CAL_KEYS[0], { row: 0, col: 0 });
  assert.deepEqual(J2W68_CAL_KEYS[43], { row: 2, col: 14 }, 'row 2 skips column 12');
  assert.deepEqual(J2W68_CAL_KEYS[67], { row: 4, col: 14 });
  assert.ok(J2W68_CAL_KEYS.every(({ row, col }) => !unbound.has(`${row},${col}`)));
  assert.deepEqual(decodeJ2w68CalibrationInput(unhex('0830110000052a07c40900000000000000000000')),
    { index: 5, row: 0, col: 5, reading: 0x072a, extreme: 0x09c4 });
  assert.equal(decodeJ2w68CalibrationInput(unhex('0830110000442a07c409')), null, 'index 68 is outside the labelled keys');
  assert.equal(decodeJ2w68CalibrationInput(unhex('00fe00000000000000000000')), null);
});

test('page 0x18: uncalibrated, calibrated and partial', () => {
  const records = decodeJ2w68CalibrationPage(uncalibrated());
  assert.equal(records.length, 75);
  assert.deepEqual(records[0], { row: 0, col: 0, stock: true, first: 0, min: 0x08fc, max: 0x09c4 });
  assert.equal(j2w68CalibrationState(uncalibrated()), 'uncalibrated');
  assert.equal(j2w68CalibrationState(calibratedPage()), 'calibrated');
  assert.deepEqual(j2w68CalibrationProblems(calibratedPage()), []);
  const partial = calibratedPage();
  partial.set([0, 0, 0xfc, 0x08, 0xc4, 0x09], 0);
  assert.equal(j2w68CalibrationState(partial), 'other');
  assert.match(j2w68CalibrationProblems(partial)[0], /^1 labelled key\(s\) still hold the uncalibrated record: \(0,0\)/);
  const inverted = calibratedPage();
  new DataView(inverted.buffer).setUint16(4, 100, true);
  assert.match(j2w68CalibrationProblems(inverted)[0], /min ≥ max: \(0,0\)/);
  assert.throws(() => decodeJ2w68CalibrationPage(new Uint8Array(449)), RangeError);
});

test('page 0x18 comes with the bank walk of a full read, without another request', async () => {
  const fake = rig(calibratedPage());
  const scene = await readOwnedSu68Scene(fake.hid, signal(), ['dev', 'm1', 'm2', 'm3', 'cal']);
  assert.deepEqual(scene.images.cal, calibratedPage());
  assert.equal(fake.log.requests.filter(selector => selector === 0x18).length, 1, 'only the startup prefix request');
  const alone = await readOwnedSu68Scene(fake.hid, signal(), ['dev', 'cal']);
  assert.deepEqual(alone.images.cal, calibratedPage());
  assert.equal(fake.log.writes.length, 0);
});

async function calibrate(fake, { press = J2W68_CAL_KEYS.map((_, i) => i), during, abort, ...rest } = {}) {
  const scene = await readOwnedSu68Scene(fake.hid, signal(), ['dev', 'cal']);
  let finish;
  const finished = new Promise(resolve => { finish = resolve; });
  const seen = [];
  const controller = new AbortController();
  const running = calibrateOwnedSu68(fake.hid, AbortSignal.any([signal(), controller.signal]), scene.images, scene, {
    finish: finished, onKey: key => seen.push(key.index), ...timeouts, ...rest,
  });
  await until(() => fake.calibrating);
  const requestsAtStart = fake.log.requests.length;
  const writesAtStart = fake.log.writes.length;
  for (const index of press) fake.pressCalibrationKey(index);
  await new Promise(r => setTimeout(r, 20));
  const quiet = { requests: fake.log.requests.length - requestsAtStart, writes: fake.log.writes.length - writesAtStart };
  if (during) await during(controller);
  if (!abort) finish();
  return { result: await running, seen, quiet };
}

test('applied: start, the stream, end, the expected restart and a complete new page 0x18', async () => {
  const fake = rig();
  const { result, seen, quiet } = await calibrate(fake);
  assert.equal(result.outcome, 'applied', result.problems.join(' '));
  assert.deepEqual(fake.log.writes, ['0830010000000000000000000000000000000000', '0830020000000000000000000000000000000000']);
  assert.deepEqual(quiet, { requests: 0, writes: 0 }, 'nothing is sent or read while keys are pressed');
  assert.equal(result.framesSent, 2);
  assert.equal(result.keys.length, 68);
  assert.equal(result.streamFrames, 68 * 4);
  assert.equal(result.identity, 'matched');
  assert.deepEqual(result.minima, J2W68_CAL_KEYS.map((_, i) => 1400 + i * 5), 'the running minimum, not the last (release) frame');
  assert.equal(isSameLiveDevice(result.after, result.after), true, 'the returning keyboard is bound');
  assert.equal(new Set(seen).size, 68);
  assert.equal(result.disconnected, true);
  assert.equal(result.reconnected, fake.device);
  assert.equal(result.after.firmware, '1.5.7');
  assert.equal(j2w68CalibrationState(result.after.images.cal), 'calibrated');
  assert.deepEqual(fake.log.calibration.filter(entry => typeof entry === 'string'), ['start', 'end']);
});

test('unconfirmed: page 0x18 unchanged (from an uncalibrated and from a calibrated keyboard), or keys missing', async () => {
  for (const start of [uncalibrated(), calibratedPage()]) {
    const fake = rig(start, { calibrationNoStore: true });
    const { result } = await calibrate(fake);
    assert.equal(result.outcome, 'unconfirmed');
    assert.deepEqual(result.problems, ['Page 0x18 is unchanged: the keyboard did not store a new calibration.']);
    assert.equal(fake.log.writes.length, 2, 'never retried');
  }
  const fake = rig();
  const { result } = await calibrate(fake, { press: [0, 1, 2] });
  assert.equal(result.outcome, 'unconfirmed');
  assert.equal(result.identity, 'partial');
  assert.equal(result.problems[0], j2w68CalibrationPartialProblem);
  assert.match(result.problems[1], /^65 labelled key\(s\) still hold the uncalibrated record/);
});

test('unconfirmed: no disconnect after the end frame, or no return', async () => {
  const stays = rig(uncalibrated(), { rebootNoDisconnect: true });
  const { result } = await calibrate(stays);
  assert.equal(result.outcome, 'unconfirmed');
  assert.match(result.problems.join(' '), /did not leave the bus within 300 ms/);
  const gone = rig(uncalibrated(), { rebootNoReconnect: true });
  const second = (await calibrate(gone)).result;
  assert.equal(second.outcome, 'unconfirmed');
  assert.match(second.problems.join(' '), /did not come back within 1000 ms/);
});

test('a HID disconnect or an abort (UI Disconnect) during the press phase ends the session without the end frame', async () => {
  const unplugged = rig();
  await assert.rejects(calibrate(unplugged, {
    press: [0, 1], abort: true,
    during: async () => unplugged.hid.dispatchEvent(Object.assign(new Event('disconnect'), { device: unplugged.device })),
  }), /disconnected during calibration/);
  assert.deepEqual(unplugged.log.writes, ['0830010000000000000000000000000000000000']);
  const aborted = rig();
  await assert.rejects(calibrate(aborted, { press: [0], abort: true, during: async controller => controller.abort(new Error('UI Disconnect')) }), /UI Disconnect/);
  assert.deepEqual(aborted.log.writes, ['0830010000000000000000000000000000000000']);
  assert.equal(aborted.device.opened, false, 'the handle is closed');
});

test('refused before any frame: another firmware or a page 0x18 that differs from the one shown', async () => {
  const old = rig(uncalibrated(), {}, { firmware: [1, 5, 6] });
  const scene = await readOwnedSu68Scene(old.hid, signal(), ['dev', 'cal']);
  await assert.rejects(calibrateOwnedSu68(old.hid, signal(), scene.images, scene, { finish: Promise.resolve() }), J2w68FirmwareError);
  const fake = rig();
  const shown = await readOwnedSu68Scene(fake.hid, signal(), ['dev', 'cal']);
  fake.pages[0x18][0] = 1;
  await assert.rejects(calibrateOwnedSu68(fake.hid, signal(), shown.images, shown, { finish: Promise.resolve() }), /cal image no longer matches/);
  assert.equal(old.log.writes.length + fake.log.writes.length, 0);
});

test('the simulated keyboard refuses calibration cancel, reset and MAG_MODEL', async () => {
  const fake = rig();
  const scene = await readOwnedSu68Scene(fake.hid, signal(), ['dev']);
  await fake.device.open();
  for (const bad of ['083003', '083004', '083300']) {
    const logical = new Uint8Array(20); logical.set(unhex(bad));
    const { frameJ2w68Output } = await import('../tools/decode_j2w68.ts');
    const frame = frameJ2w68Output(logical);
    await assert.rejects(fake.device.sendReport(frame.reportId, frame.data), /must never be sent/);
  }
  await fake.device.close();
  assert.ok(scene);
});

test('a Fn release during the press phase (its SAVE_END) does not end the run or change the outcome', async () => {
  // In both stock captures every key, Fn included, was pressed and no frame other than the stream
  // arrived between 08 30 01 and 08 30 02; the simulated SAVE_END is the pessimistic case.
  const fake = rig();
  const { result } = await calibrate(fake, { during: async () => fake.fnRelease() });
  assert.equal(result.outcome, 'applied', result.problems.join(' '));
  assert.deepEqual({ ...result.foreign, samples: result.foreign.samples.length }, { statuses: 1, unrecognized: 0, dropped: 0, samples: 1 });
  assert.deepEqual(fake.log.writes, ['0830010000000000000000000000000000000000', '0830020000000000000000000000000000000000']);
});

test('confirmation and outcome notes: the lost list, applied, unconfirmed after the restart, and no restart', async () => {
  const fake = createFakeSu68({ pages: { 0x01: bases.devInit, 0x11: bases.lightCfg, 0x06: bases.mb, 0x18: uncalibrated() } }, fast);
  let state = adoptScene(emptyLiveState, await readOwnedSu68Scene(fake.hid, signal(), ['dev', 'light', 'mb', 'cal']));
  assert.deepEqual(calibrationConfirmation(state), { lost: [], unknown: [] });
  const request = { kind: 'light', field: 'buttomActived', value: 0 };
  const written = await writeOwnedSu68(fake.hid, signal(), request, state.scene.images.light, state.scene);
  ({ state } = afterWrite(state, request, written, 'Back Light off', ['light', 'mb']));
  assert.deepEqual(calibrationConfirmation(state).lost, ['Device settings and lighting (08 f2): Back Light off']);

  const scene = state.scene;
  let finish;
  const done = new Promise(resolve => { finish = resolve; });
  const running = calibrateOwnedSu68(fake.hid, signal(), scene.images, scene, { finish: done, ...timeouts });
  await until(() => fake.calibrating);
  for (let i = 0; i < 68; i++) fake.pressCalibrationKey(i);
  finish();
  const result = await running;
  const applied = afterCalibration(state, result);
  assert.equal(applied.note.tone, 'status');
  assert.match(applied.note.text, /^Calibration · saved; keyboard restarted/);
  assert.match(applied.note.detail, /68 of 68 keys pressed.*whether it saves is not measured/);
  assert.deepEqual(applied.state.unsaved, [], 'the restart discards the unsaved list');
  assert.equal(j2w68CalibrationState(applied.state.scene.images.cal), 'calibrated');

  const unchanged = afterCalibration(state, { ...result, outcome: 'unconfirmed', problems: ['Page 0x18 is unchanged: x.'] });
  assert.equal(unchanged.note.tone, 'alert');
  assert.match(unchanged.note.text, /^Calibration was not confirmed: Page 0x18 is unchanged: x\. Read the keyboard again\.$/);
  assert.deepEqual(unchanged.state.unsaved, []);
  const stayed = afterCalibration(state, { ...result, outcome: 'unconfirmed', disconnected: false, after: null, reconnected: null, problems: ['No restart.'] });
  assert.equal(stayed.note.text, `Calibration was not confirmed: No restart. ${calibrationInterruptedNote}`);
  assert.equal(stayed.state.scene?.images.cal, undefined, 'DEV_INIT and page 0x18 are forgotten');
  assert.equal(stayed.state.unsaved.length, 1, 'no restart: the unsaved list stays');
  assert.match(calibrationEndUnknownNote, /end frame was sent.*outcome is unknown/);
});

test('a different keyboard coming back with a complete calibration of its own is unconfirmed and not adopted', async () => {
  const fake = rig(uncalibrated(), { calibrationOtherUnit: true });
  const { result } = await calibrate(fake);
  assert.equal(result.outcome, 'unconfirmed');
  assert.equal(result.identity, 'mismatch');
  assert.equal(j2w68CalibrationState(result.after.images.cal), 'calibrated', 'complete, so only the fingerprint catches it');
  assert.match(result.problems[0], new RegExp(`^${j2w68CalibrationMismatchProblem.replace(/[.']/g, '\\$&')} 68 of 68 pressed key\\(s\\) differ, the first at index 0\\.$`));
  assert.equal(isSameLiveDevice(result.after, result.after), false, 'the returning keyboard is not bound');
  assert.deepEqual(fake.log.writes, ['0830010000000000000000000000000000000000', '0830020000000000000000000000000000000000']);
  const note = afterCalibration(emptyLiveState, result);
  assert.match(note.note.text, /may be a different keyboard\. Studio did not use it; check which keyboard is connected/);
  assert.equal(note.state.scene, null, 'the session is cleared as after a disconnect');
});

test('a keyboard that fails the firmware gate after the restart is not adopted either', async () => {
  const fake = rig(uncalibrated(), { firmwareAfterReboot: [1, 5, 6] });
  const { result } = await calibrate(fake);
  assert.equal(result.outcome, 'unconfirmed');
  assert.equal(result.identity, 'unchecked');
  assert.match(result.problems.join(' '), /reports firmware 1\.5\.6, not 1\.5\.7/);
  assert.equal(isSameLiveDevice(result.after, result.after), false);
  assert.equal(afterCalibration(emptyLiveState, result).state.scene, null);
});

test('foreign reports in the press phase are counted with at most 32 samples; the input queue is bounded', async () => {
  const fake = rig();
  const { result } = await calibrate(fake, { during: async () => { for (let i = 0; i < 40; i++) fake.emit('0899000000'); } });
  assert.equal(result.outcome, 'unconfirmed');
  assert.equal(result.foreign.unrecognized, 40);
  assert.equal(result.foreign.samples.length, 32);
  assert.deepEqual(result.problems, ['The keyboard sent 40 unrecognized report(s) during calibration.']);

  const device = Object.assign(new EventTarget(), { opened: true, sendReport: async () => {} });
  const dropped = await withJ2w68HidChannel(device, signal(), async channel => {
    for (let i = 0; i < 1100; i++) {
      device.dispatchEvent(Object.assign(new Event('inputreport'), { reportId: 4, data: new DataView(Uint8Array.of(i & 0xff, i >> 8).buffer) }));
    }
    const first = await channel.next(signal(), 0);
    return { dropped: channel.dropped, first: first.data.getUint16(0, true) };
  }, { maxQueued: 1024 });
  assert.deepEqual(dropped, { dropped: 76, first: 76 }, 'the oldest reports are dropped and counted');
});

test('fewer than 68 keys establish no identity: unconfirmed and not adopted, on another unit or the same one', async () => {
  // A sole other SU68 whose min for the one pressed key coincides with this run's.
  const other = rig(uncalibrated(), { calibrationOtherUnit: 'coincide' });
  const coincide = (await calibrate(other, { press: [5] })).result;
  assert.equal(coincide.outcome, 'unconfirmed');
  assert.equal(coincide.identity, 'partial', 'the pressed key matches, by coincidence');
  assert.equal(j2w68CalibrationState(coincide.after.images.cal), 'calibrated');
  assert.deepEqual(coincide.problems, [j2w68CalibrationPartialProblem]);
  assert.equal(isSameLiveDevice(coincide.after, coincide.after), false);
  assert.deepEqual(other.log.writes, ['0830010000000000000000000000000000000000', '0830020000000000000000000000000000000000'], 'the end frame is still sent');
  const note = afterCalibration(emptyLiveState, coincide);
  assert.equal(note.note.text, `Calibration was not confirmed: ${j2w68CalibrationPartialProblem}`);
  assert.equal(note.state.scene, null, 'the session is cleared as for a mismatch');

  // The same keyboard, already calibrated, one key again: the page is complete and matches, still unconfirmed.
  const same = rig(calibratedPage());
  const partial = (await calibrate(same, { press: [0] })).result;
  assert.equal(partial.outcome, 'unconfirmed');
  assert.equal(partial.identity, 'partial');
  assert.deepEqual(partial.problems, [j2w68CalibrationPartialProblem]);
  assert.equal(isSameLiveDevice(partial.after, partial.after), false);

  // No key at all, with a complete calibration of another unit.
  const none = (await calibrate(rig(uncalibrated(), { calibrationOtherUnit: true }), { press: [] })).result;
  assert.equal(none.outcome, 'unconfirmed');
  assert.deepEqual(none.problems, [j2w68CalibrationPartialProblem]);
  assert.equal(isSameLiveDevice(none.after, none.after), false);
});
