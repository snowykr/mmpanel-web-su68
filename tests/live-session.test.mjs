import test from 'node:test';
import assert from 'node:assert/strict';
import { bases, programmingTokens } from './fixtures/j2w68-hardware.mjs';
import { createFakeSu68 } from './fixtures/fake-su68-hid.mjs';
import {
  activateOwnedSu68MagneticBank, applyOwnedSu68Edit, applyOwnedSu68MagneticBatch, mergeLiveScene, readOwnedSu68Scene,
  readOwnedSu68Session, saveOwnedSu68, sceneFromSnapshot, Su68BatchEditError, writeOwnedSu68,
} from '../demo/src/liveReadSession.ts';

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
