import test from 'node:test';
import assert from 'node:assert/strict';
import { bases, programmingTokens } from '../fixtures/j2w68-hardware.mjs';
import { createFakeSu68 } from '../fixtures/fake-su68-hid.mjs';
import {
  activateOwnedSu68MagneticBank, applyOwnedSu68Edit, applyOwnedSu68MagneticBatch, mergeLiveScene, readOwnedSu68Scene,
  readOwnedSu68Session, saveOwnedSu68, sceneFromSnapshot, Su68BatchEditError, writeOwnedSu68, writeOwnedSu68Steps,
} from '../../web/src/liveReadSession.ts';

const unhex = text => Uint8Array.from(Buffer.from(text, 'hex'));
const hex = bytes => Buffer.from(bytes).toString('hex');

function rig(options = {}) {
  const page = token => { const p = unhex(bases.programming); p.set(unhex(token), 0); return p; };
  const fake = createFakeSu68({
    pages: {
      0x01: bases.devInit, 0x19: bases.magBank, 0x1a: bases.magBank, 0x1b: bases.magBank,
      0x02: page(programmingTokens['02']), 0x04: page(programmingTokens['04']), 0x13: page(programmingTokens['13']),
      0x06: bases.mb, 0x11: bases.lightCfg, 0x0f: bases.g24, 0x0d: bases.combo,
    },
  }, options);
  const hid = Object.assign(new EventTarget(), {
    getDevices: async () => [fake.device],
    requestDevice: async () => { throw new Error('No chooser in tests'); },
  });
  return { fake, hid };
}

const signal = () => AbortSignal.timeout(30_000);

test('an M3 snapshot is edited while M1 stays active; the owned handle is closed afterwards', async () => {
  const { fake, hid } = rig();
  const snapshot = await readOwnedSu68Session(hid, signal(), undefined, { bank: 3 });
  assert.equal(snapshot.bank, 3);
  assert.equal(snapshot.activeMagneticLayer, 0);
  assert.deepEqual(snapshot.configuration, unhex(bases.devInit));
  const space = snapshot.records.find(r => r.row === 4 && r.column === 5);
  const { result, snapshot: next, original } = await applyOwnedSu68Edit(hid, snapshot, { ...space, fixedPress: 190 }, signal());
  assert.equal(result.outcome, 'applied');
  assert.deepEqual(fake.log.writes, ['0831010204050032001e001e00be001e00000000']);
  assert.equal(next.bank, 3);
  assert.equal(next.rawBank[918], 190);
  assert.equal(next.records.find(r => r.row === 4 && r.column === 5).fixedPress, 190);
  assert.equal(original.fixedPress, 180);
  assert.equal(fake.device.opened, false);
  // The verified snapshot is bound to the same device and can be saved.
  const saved = await saveOwnedSu68(hid, signal(), { kind: 'mag', bank: 2 }, { m3: next.rawBank }, next);
  assert.equal(saved.outcome, 'saved');
  assert.equal(hex(saved.frame).slice(0, 6), '08cb02');
});

test('an unbound baseline is refused before any device access', async () => {
  const { fake, hid } = rig();
  const snapshot = await readOwnedSu68Session(hid, signal(), undefined, { bank: 1 });
  const copy = { ...snapshot };
  await assert.rejects(applyOwnedSu68Edit(hid, copy, { ...copy.records[0], fixedPress: 1 }, signal()), /not bound/);
  await assert.rejects(writeOwnedSu68(hid, signal(), { kind: 'light', field: 'swBright', value: 1 }, unhex(bases.lightCfg), {}), /not bound/);
  assert.deepEqual(fake.log.writes, []);
});

test('activation of any bank is a verified one-field DEV write', async () => {
  const { fake, hid } = rig();
  const snapshot = await readOwnedSu68Session(hid, signal(), undefined, { bank: 1 });
  const m3 = await activateOwnedSu68MagneticBank(hid, snapshot, 3, signal());
  assert.equal(m3.result.outcome, 'applied');
  assert.equal(m3.snapshot.bank, 3);
  assert.equal(m3.snapshot.activeMagneticLayer, 2);
  const m2 = await activateOwnedSu68MagneticBank(hid, m3.snapshot, 2, signal());
  assert.equal(m2.snapshot.activeMagneticLayer, 1, 'M3 → M2 directly');
  assert.deepEqual(fake.log.writes, ['0802050000010100010a01370002010000000000', '0802050000010100010a01370001010000000000']);
});

test('a batch stops at the first unconfirmed record and reports per-record outcomes', async () => {
  let calls = 0;
  const { fake, hid } = rig({
    onWrite(logical, f) {
      if (logical[1] === 0x31 && ++calls === 2) f.pages[0x19][1000] ^= 1;
      return undefined;
    },
  });
  const snapshot = await readOwnedSu68Session(hid, signal(), undefined, { bank: 2 });
  const positions = [{ row: 2, column: 1 }, { row: 2, column: 2 }, { row: 2, column: 3 }];
  const failure = await applyOwnedSu68MagneticBatch(hid, snapshot, positions, { field: 'fixedPress', value: 150 }, signal())
    .then(() => null, error => error);
  assert.ok(failure instanceof Su68BatchEditError);
  assert.deepEqual(failure.outcomes.map(o => o.state), ['verified', 'stopped', 'not-attempted']);
  assert.equal(fake.log.writes.length, 2);
  assert.ok(fake.log.writes.every(frame => frame.startsWith('08310101')), 'addressed to M2');
  const reread = await readOwnedSu68Session(hid, signal(), snapshot, { bank: 2 });
  const readback = failure.compareReadback(reread);
  assert.deepEqual(readback.records.map(r => r.changedBytes), [0, 1, 0]);
  assert.equal(readback.outsideChangedBytes, 0);
});

test('an RT value batch with rtOn turns rapid trigger on in the same frame, and alone where the value is already held', async () => {
  const { fake, hid } = rig();
  const keys = [1, 2, 3, 4].map(column => ({ row: 2, column }));
  const of = snapshot => keys.map(key => snapshot.records.find(r => r.row === key.row && r.column === key.column));
  const batch = async (snapshot, positions, change) => (await applyOwnedSu68MagneticBatch(hid, snapshot, positions, change, signal())).snapshot;
  let snapshot = await readOwnedSu68Session(hid, signal(), undefined, { bank: 1 });
  const press = of(snapshot)[0].rtPress + 30;
  // A: off. S: off, at the value. D: on. F: on, at the value.
  snapshot = await batch(snapshot, keys, { field: 'rtFlag', value: 1 });
  snapshot = await batch(snapshot, keys, { field: 'rtPress', value: press - 30 });
  snapshot = await batch(snapshot, [keys[0], keys[1]], { field: 'rtFlag', value: 0 });
  snapshot = await batch(snapshot, [keys[1], keys[3]], { field: 'rtPress', value: press });
  assert.deepEqual(of(snapshot).map(r => [r.rtFlag, r.rtPress]), [[0, press - 30], [0, press], [1, press - 30], [1, press]]);

  const sent = fake.log.writes.length;
  const result = await applyOwnedSu68MagneticBatch(hid, snapshot, keys, { field: 'rtPress', value: press, rtOn: true }, signal());
  assert.deepEqual([result.applied, result.skipped], [keys.slice(0, 3), 1], 'F already holds both');
  assert.equal(fake.log.writes.length - sent, 3, 'one frame per written key');
  assert.deepEqual(of(result.snapshot).map(r => [r.rtFlag, r.rtPress]), keys.map(() => [1, press]));
  // Nothing else of these records moved.
  const rest = r => ({ ...r, rtFlag: 0, rtPress: 0 });
  assert.deepEqual(of(result.snapshot).map(rest), of(snapshot).map(rest));

  // Without rtOn, and for the actuation point, the flag is left alone.
  snapshot = await batch(result.snapshot, [keys[0]], { field: 'rtFlag', value: 0 });
  snapshot = await batch(snapshot, [keys[0]], { field: 'rtPress', value: press + 5 });
  snapshot = await batch(snapshot, [keys[0]], { field: 'fixedPress', value: of(snapshot)[0].fixedPress + 5 });
  assert.deepEqual([of(snapshot)[0].rtFlag, of(snapshot)[0].rtPress], [0, press + 5]);
});

test('scene reads merge, and a disconnect during a write fails the session without a second frame', async () => {
  const { fake, hid } = rig({
    onWrite(logical, f) {
      if (logical[1] !== 0x11) return undefined;
      const event = new Event('disconnect');
      Object.assign(event, { device: f.device });
      queueMicrotask(() => hid.dispatchEvent(event));
      return [];
    },
  });
  const snapshot = await readOwnedSu68Session(hid, signal(), undefined, { bank: 1 });
  const lighting = await readOwnedSu68Scene(hid, signal(), ['light', 'mb'], snapshot);
  const scene = mergeLiveScene(sceneFromSnapshot(snapshot), lighting);
  assert.deepEqual(Object.keys(scene.images).sort(), ['dev', 'light', 'm1', 'mb']);
  await assert.rejects(writeOwnedSu68(hid, signal(), { kind: 'light', field: 'swBright', value: 0x41 }, scene.images.light, scene));
  assert.equal(fake.log.writes.length, 1);
});

test('an aborted write send fences the device until the native send settles, then I/O works again', async () => {
  const { fake, hid } = rig({ sendDelayMs: logical => (logical[1] === 0x02 ? 300 : 0) });
  const snapshot = await readOwnedSu68Session(hid, signal(), undefined, { bank: 1 });
  const controller = new AbortController();
  setTimeout(() => controller.abort(new Error('cancelled')), 60);
  await assert.rejects(writeOwnedSu68(hid, controller.signal, { kind: 'dev', field: 'isWinLock', value: 1 },
    snapshot.configuration, snapshot), /still settling/);
  assert.equal(fake.log.writes.length, 1);
  await assert.rejects(readOwnedSu68Session(hid, signal(), snapshot, { bank: 1 }), /still in flight/);
  assert.equal(fake.log.writes.length, 1, 'no second frame');
  await new Promise(resolve => setTimeout(resolve, 400));
  const reread = await readOwnedSu68Session(hid, signal(), snapshot, { bank: 1 });
  assert.equal(reread.configuration[5], 1, 'the frame landed; only a re-read shows it');
  assert.equal(fake.device.opened, false);
});

test('counter-strafe from layer 1: a verified layer-3 selection, then the mode frame, on one handle', async () => {
  const { fake, hid } = rig();
  const scene = await readOwnedSu68Scene(hid, signal(), ['dev', 'p3']);
  const { results, failure } = await writeOwnedSu68Steps(hid, signal(), [
    { request: { kind: 'dev', field: 'keyLayer', value: 2 }, base: scene.images.dev },
    { request: { kind: 'counter-strafe', mode: 'wasdDks' }, base: scene.images.p3 },
  ], scene);
  assert.equal(failure, undefined);
  assert.deepEqual(results.map(r => r.outcome), ['applied', 'applied']);
  assert.deepEqual(fake.log.writes, ['0802050002010100010a01370000010000000000', '0803090000000000000000000000000000000000']);
  for (const [row, col] of [[1, 2], [2, 1], [2, 2], [2, 3]]) assert.equal(results[1].after.images.p3[8 + 64 * (row * 15 + col)], 4);

  // A stale page 0x13 stops before the mode frame; the selection already applied is reported.
  const { fake: fake2, hid: hid2 } = rig();
  const scene2 = await readOwnedSu68Scene(hid2, signal(), ['dev', 'p3']);
  const stale = Uint8Array.from(scene2.images.p3);
  stale[100] ^= 1;
  const second = await writeOwnedSu68Steps(hid2, signal(), [
    { request: { kind: 'dev', field: 'keyLayer', value: 2 }, base: scene2.images.dev },
    { request: { kind: 'counter-strafe', mode: 'snap' }, base: stale },
  ], scene2);
  assert.deepEqual(second.results.map(r => r.outcome), ['applied']);
  assert.match(String(second.failure), /no longer matches/);
  assert.equal(fake2.log.writes.length, 1);
});
