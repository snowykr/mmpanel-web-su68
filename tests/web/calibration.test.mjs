import test from 'node:test';
import assert from 'node:assert/strict';
import { bases } from '../fixtures/j2w68-hardware.mjs';
import { createFakeSu68 } from '../fixtures/fake-su68-hid.mjs';
import * as frames from '../../protocol/j2w68_frames.ts';
import { j2w68FrameLogical, assertJ2w68SettingsFrameAllowed } from '../../protocol/j2w68_frames.ts';
import * as calibration from '../../protocol/j2w68_calibration.ts';
import {
  decodeJ2w68CalibrationInput, decodeJ2w68CalibrationPage, encodeJ2w68CalibrationEnd, encodeJ2w68CalibrationStart,
  j2w68CalibrationCheckText, j2w68CalibrationProblems, j2w68CalibrationState, J2W68_CAL_KEYS, verifyJ2w68CalibrationRun,
} from '../../protocol/j2w68_calibration.ts';
import { J2w68FirmwareError, withJ2w68HidChannel } from '../../protocol/j2w68_transaction.ts';
import { calibrateOwnedSu68, isSameLiveDevice, readOwnedSu68Scene, writeOwnedSu68 } from '../../web/src/liveReadSession.ts';
import {
  adoptScene, afterCalibration, afterWrite, calibrationConfirmation, calibrationEndUnknownNote, calibrationInterruptedNote, calibrationSentNote,
  emptyLiveState,
} from '../../web/src/liveState.ts';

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
const timeouts = { disconnectTimeoutMs: 300 };
function rig(cal = uncalibrated(), options = {}, init = {}) {
  return createFakeSu68({ pages: { 0x01: bases.devInit, 0x18: cal }, ...init }, { ...fast, ...options });
}
const until = async (check, ms = 5000) => {
  const end = Date.now() + ms;
  while (!(await check())) { if (Date.now() > end) throw new Error('timeout'); await new Promise(r => setTimeout(r, 5)); }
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
  const sent = [];
  const controller = new AbortController();
  const running = calibrateOwnedSu68(fake.hid, AbortSignal.any([signal(), controller.signal]), scene.images, scene, {
    finish: finished, onKey: key => seen.push(key.index), onSent: run => sent.push(run), ...timeouts, ...rest,
  });
  await until(() => fake.calibrating);
  const requestsAtStart = fake.log.requests.length;
  const writesAtStart = fake.log.writes.length;
  for (const index of press) fake.pressCalibrationKey(index);
  await new Promise(r => setTimeout(r, 20));
  const quiet = { requests: fake.log.requests.length - requestsAtStart, writes: fake.log.writes.length - writesAtStart };
  if (during) await during(controller);
  if (!abort) finish();
  const result = await running;
  return { result, seen, quiet, run: sent[0] };
}

// The user's next Read keyboard: no bound object, so the sole granted SU68 is read.
async function readAfterRestart(fake) {
  await until(async () => (await fake.hid.getDevices()).length === 1 && !fake.device.opened);
  return readOwnedSu68Scene(fake.hid, signal(), ['dev', 'cal']);
}
const START = '0830010000000000000000000000000000000000';
const END = '0830020000000000000000000000000000000000';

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
    const { frameJ2w68Output } = await import('../../protocol/decode_j2w68.ts');
    const frame = frameJ2w68Output(logical);
    await assert.rejects(fake.device.sendReport(frame.reportId, frame.data), /must never be sent/);
  }
  await fake.device.close();
  assert.ok(scene);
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

test('sent-restarted: start, the stream, end and the restart; Studio never reconnects; the next read verifies the run', async () => {
  const fake = rig(uncalibrated(), { rebootReconnectMs: 150 });
  const { result, seen, quiet, run } = await calibrate(fake);
  assert.equal(result.outcome, 'sent-restarted', result.problems.join(' '));
  assert.deepEqual(fake.log.writes, [START, END]);
  assert.deepEqual(quiet, { requests: 0, writes: 0 }, 'nothing is sent or read while keys are pressed');
  assert.equal(result.framesSent, 2);
  assert.equal(result.keys.length, 68);
  assert.equal(result.streamFrames, 68 * 4);
  assert.equal(new Set(seen).size, 68);
  assert.equal(result.disconnected, true);
  assert.deepEqual(result.minima, J2W68_CAL_KEYS.map((_, i) => 1400 + i * 5), 'the running minimum, not the last (release) frame');
  assert.deepEqual(run, { before: uncalibrated(), minima: result.minima, keys: result.keys }, 'the run is handed over before the end frame');
  assert.equal('after' in result || 'reconnected' in result, false);

  // The keyboard comes back; Studio does not touch it.
  const requests = fake.log.requests.length;
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal(fake.log.requests.length, requests, 'no read after the end frame');
  assert.equal(fake.device.opened, false, 'the returning keyboard is not opened');

  const scene = await readAfterRestart(fake);
  const check = verifyJ2w68CalibrationRun(run, scene.images.cal);
  assert.deepEqual(check, { kind: 'verified', pressed: 68, matching: 68 });
  assert.equal(j2w68CalibrationCheckText(check), 'Calibration verified (68 of 68 keys match this run)');
});

test('the next read says "does not match": page 0x18 unchanged, or a different keyboard with a calibration of its own', async () => {
  for (const start of [uncalibrated(), calibratedPage()]) {
    const fake = rig(start, { calibrationNoStore: true });
    const { result, run } = await calibrate(fake);
    assert.equal(result.outcome, 'sent-restarted', 'the runner cannot tell; the read does');
    const check = verifyJ2w68CalibrationRun(run, (await readAfterRestart(fake)).images.cal);
    assert.equal(check.kind, 'mismatch');
    assert.deepEqual(check.reasons[0], 'page 0x18 is unchanged since before the run');
    assert.match(j2w68CalibrationCheckText(check), /^Does not match the last calibration run \(\d+ of 68 keys match; page 0x18 is unchanged since before the run/);
    assert.equal(fake.log.writes.length, 2, 'never retried');
  }
  // A different SU68 present after the restart: complete, but none of this run's minima.
  const other = rig(uncalibrated(), { calibrationOtherUnit: true });
  const { result, run } = await calibrate(other);
  assert.equal(result.outcome, 'sent-restarted');
  const scene = await readAfterRestart(other);
  assert.equal(j2w68CalibrationState(scene.images.cal), 'calibrated');
  const check = verifyJ2w68CalibrationRun(run, scene.images.cal);
  assert.deepEqual(check, { kind: 'mismatch', pressed: 68, matching: 0, reasons: ['68 of 68 keys hold a min other than this run\'s'] });
  assert.equal(j2w68CalibrationCheckText(check), 'Does not match the last calibration run (0 of 68 keys match; 68 of 68 keys hold a min other than this run\'s)');
});

test('a partial run is not verifiable, on another unit whose min coincides or on the same keyboard', async () => {
  const other = rig(uncalibrated(), { calibrationOtherUnit: 'coincide' });
  const coincide = await calibrate(other, { press: [5] });
  assert.equal(coincide.result.outcome, 'sent-restarted');
  assert.deepEqual(other.log.writes, [START, END], 'the end frame is still sent');
  const check = verifyJ2w68CalibrationRun(coincide.run, (await readAfterRestart(other)).images.cal);
  assert.deepEqual(check, { kind: 'partial', pressed: 1 });
  assert.equal(j2w68CalibrationCheckText(check), '1 of 68 keys pressed; not verifiable');
  const same = rig(calibratedPage());
  const again = await calibrate(same, { press: [0] });
  assert.deepEqual(verifyJ2w68CalibrationRun(again.run, (await readAfterRestart(same)).images.cal), { kind: 'partial', pressed: 1 });
  const none = rig();
  const empty = await calibrate(none, { press: [] });
  assert.deepEqual(verifyJ2w68CalibrationRun(empty.run, (await readAfterRestart(none)).images.cal), { kind: 'partial', pressed: 0 });
});

test('unconfirmed only without the disconnect; the runner does not wait for the keyboard to return', async () => {
  const stays = rig(uncalibrated(), { rebootNoDisconnect: true });
  const { result } = await calibrate(stays);
  assert.equal(result.outcome, 'unconfirmed');
  assert.match(result.problems.join(' '), /did not leave the bus within 300 ms/);
  const slow = rig(uncalibrated(), { rebootReconnectMs: 20_000 });
  const started = Date.now();
  const late = await calibrate(slow);
  assert.equal(late.result.outcome, 'sent-restarted');
  assert.ok(Date.now() - started < 5000, 'returned without waiting for the keyboard to come back');
  const gone = rig(uncalibrated(), { rebootNoReconnect: true });
  assert.equal((await calibrate(gone)).result.outcome, 'sent-restarted');
});

test('a Fn release during the press phase (its SAVE_END) does not end the run or change the outcome', async () => {
  // In both stock captures every key, Fn included, was pressed and no frame other than the stream
  // arrived between 08 30 01 and 08 30 02; the simulated SAVE_END is the pessimistic case.
  const fake = rig();
  const { result } = await calibrate(fake, { during: async () => fake.fnRelease() });
  assert.equal(result.outcome, 'sent-restarted', result.problems.join(' '));
  assert.deepEqual({ ...result.foreign, samples: result.foreign.samples.length }, { statuses: 1, unrecognized: 0, dropped: 0, samples: 1 });
  assert.deepEqual(fake.log.writes, [START, END]);
});

test('notes: the lost list; sent-restarted clears the session; unconfirmed with and without the restart', async () => {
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
  const sent = afterCalibration(state, result);
  assert.equal(sent.note.tone, 'status');
  assert.equal(sent.note.text, calibrationSentNote);
  assert.equal(sent.note.text, 'Calibration sent; the keyboard restarted. The next read of the keyboard checks it.');
  assert.match(sent.note.detail, /68 of 68 keys pressed.*reads the returning keyboard when it appears.*for information only.*whether it saves is not measured/);
  assert.equal(sent.state.scene, null, 'the session is cleared as on a disconnect');
  assert.deepEqual(sent.state.unsaved, []);

  const unchanged = afterCalibration(state, { ...result, outcome: 'unconfirmed', problems: ['X.'] });
  assert.equal(unchanged.note.text, 'Calibration was not confirmed: X. The next read of the keyboard checks it.');
  assert.equal(unchanged.state.scene, null);
  const stayed = afterCalibration(state, { ...result, outcome: 'unconfirmed', disconnected: false, problems: ['No restart.'] });
  assert.equal(stayed.note.text, `Calibration was not confirmed: No restart. ${calibrationInterruptedNote}`);
  assert.equal(stayed.state.scene?.images.cal, undefined, 'DEV_INIT and page 0x18 are forgotten');
  assert.equal(stayed.state.unsaved.length, 1, 'no restart: the unsaved list stays');
  assert.match(calibrationEndUnknownNote, /end frame was sent.*outcome is unknown/);
});

test('an abort while the initial open is pending keeps the ownership fence until the open settles, then closes', async () => {
  const fake = rig(uncalibrated(), { openDelayMs: 200 });
  const scene = await readOwnedSu68Scene(fake.hid, signal(), ['dev', 'cal']);
  const controller = new AbortController();
  const running = calibrateOwnedSu68(fake.hid, controller.signal, scene.images, scene, { finish: new Promise(() => {}) });
  await new Promise(resolve => setTimeout(resolve, 20));
  controller.abort(new Error('UI Disconnect'));
  await assert.rejects(running, /UI Disconnect/);
  await assert.rejects(readOwnedSu68Scene(fake.hid, signal(), ['dev'], scene), /still in flight/, 'the fence holds while the open is pending');
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(fake.device.opened, false, 'the late open was closed again');
  assert.deepEqual(fake.log.writes, [], 'nothing was sent');
  const reread = await readOwnedSu68Scene(fake.hid, signal(), ['dev'], scene);
  assert.ok(reread.images.dev, 'the fence is released after the open settled');
});

test('a Disconnect while a calibration send is pending keeps the fence until the send and the close settle', async () => {
  const fake = rig(uncalibrated(), { sendDelayMs: logical => logical[0] === 0x08 && logical[1] === 0x30 && logical[2] === 0x01 ? 300 : 0 });
  const scene = await readOwnedSu68Scene(fake.hid, signal(), ['dev', 'cal']);
  const controller = new AbortController();
  let started = false;
  const running = calibrateOwnedSu68(fake.hid, controller.signal, scene.images, scene, { finish: new Promise(() => {}), onStarted: () => { started = true; } });
  await until(() => started);
  await new Promise(resolve => setTimeout(resolve, 20));
  controller.abort(new Error('UI Disconnect'));
  await assert.rejects(running, /still settling.*UI Disconnect/);
  assert.equal(fake.device.opened, true, 'the send is still in flight');
  await assert.rejects(readOwnedSu68Scene(fake.hid, signal(), ['dev'], scene), /still in flight/, 'no new operation may open the device');
  await until(() => !fake.device.opened, 2000);
  assert.deepEqual(fake.log.writes, [START], 'the start frame reached the keyboard after the abort; nothing else was sent');
  assert.equal(fake.calibrating, true);
  // Released after the send and the owned close: a new operation may open the device again.
  await until(async () => {
    try { await readOwnedSu68Scene(fake.hid, signal(), ['dev'], scene); return true; }
    catch (error) { return !/still in flight/.test(String(error)); }
  }, 2000);
});

test('a rejected start send is an ambiguous attempt: unconfirmed, never retried, the session cleared', async () => {
  const fake = rig(uncalibrated(), { sendRejects: logical => logical[0] === 0x08 && logical[1] === 0x30 && logical[2] === 0x01 });
  const init = createFakeSu68({ pages: { 0x01: bases.devInit, 0x11: bases.lightCfg, 0x06: bases.mb, 0x18: uncalibrated() } }, fast);
  let state = adoptScene(emptyLiveState, await readOwnedSu68Scene(init.hid, signal(), ['dev', 'light', 'mb', 'cal']));
  const request = { kind: 'light', field: 'buttomActived', value: 0 };
  const written = await writeOwnedSu68(init.hid, signal(), request, state.scene.images.light, state.scene);
  ({ state } = afterWrite(state, request, written, 'Back Light off', ['light', 'mb']));

  const scene = await readOwnedSu68Scene(fake.hid, signal(), ['dev', 'cal']);
  const result = await calibrateOwnedSu68(fake.hid, signal(), scene.images, scene, { finish: Promise.resolve(), ...timeouts });
  assert.equal(result.outcome, 'unconfirmed');
  assert.equal(result.startFailed, true);
  assert.equal(result.ended, false);
  assert.equal(result.framesSent, 1, 'attempted once');
  assert.deepEqual(result.problems, ['The start frame may have reached the keyboard; the end frame was not sent. Read the keyboard before anything else; if it is calibrating, run Calibrate again and Finish.']);
  assert.deepEqual(fake.log.writes, [], 'not retried, no end frame');
  assert.equal(fake.device.opened, false, 'closed');
  const after = afterCalibration(state, result);
  assert.equal(after.note.text, `Calibration was not confirmed: ${result.problems[0]}`);
  assert.equal(after.state.scene, null, 'the shown images are cleared: a fresh read is required');
  assert.equal(after.state.unsaved.length, 1, 'cleared as on the UI Disconnect: the keyboard did not restart, the unsaved list stays');
});
