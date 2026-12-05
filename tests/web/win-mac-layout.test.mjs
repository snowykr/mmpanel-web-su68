import test from 'node:test';
import assert from 'node:assert/strict';
import { bases, programmingTokens } from '../fixtures/j2w68-hardware.mjs';
import { createFakeSu68 } from '../fixtures/fake-su68-hid.mjs';
import { predictJ2w68Write } from '../../protocol/j2w68_transaction.ts';
import { j2w68FrameLogical } from '../../protocol/j2w68_frames.ts';
import { readOwnedSu68Scene, writeOwnedSu68Steps } from '../../web/src/liveReadSession.ts';
import { detectLayout, planLayout, macSwapKeys, rightAltCommandKey } from '../../web/src/winMacLayout.ts';

const unhex = text => Uint8Array.from(Buffer.from(text, 'hex'));
const hex = bytes => Buffer.from(bytes).toString('hex');
const record = (row, col) => 8 + 64 * (row * 15 + col);
const dev = (layer = 0) => { const d = unhex(bases.devInit); d[2] = layer; return d; };
const page = () => { const p = unhex(bases.programming); p.set(unhex(programmingTokens['02']), 0); return p; };
const scene = (d, p) => ({ images: { dev: d, p1: p }, bankTokens: {} });

// Applies a plan's steps with the transaction's predictions (no device).
function apply(d, p, plan) {
  assert.equal(plan.kind, 'batch', plan.reason);
  let shown = p;
  for (const step of plan.steps) shown = predictJ2w68Write(step.request, scene(d, shown)).expected;
  return shown;
}
const frames = (d, p, plan) => {
  let shown = p;
  return plan.steps.map(step => {
    const predicted = predictJ2w68Write(step.request, scene(d, shown));
    shown = predicted.expected;
    return hex(predicted.frames[0]);
  });
};

test('detection: Windows, Mac, Mac with Right Alt as Command and custom', () => {
  const d = dev();
  const windows = page();
  assert.deepEqual(detectLayout(d, 0, windows), {
    layout: 'windows', rightAlt: 'default', reason: '',
    records: { 'Left Win': 'default', 'Left Alt': 'default', 'Right Alt': 'default' },
  });
  const mac = apply(d, windows, planLayout(d, 0, windows, 'mac', false));
  assert.equal(detectLayout(d, 0, mac).layout, 'mac');
  assert.equal(detectLayout(d, 0, mac).rightAlt, 'default');
  const macRAlt = apply(d, windows, planLayout(d, 0, windows, 'mac', true));
  assert.deepEqual([detectLayout(d, 0, macRAlt).layout, detectLayout(d, 0, macRAlt).rightAlt], ['mac', 'mac']);
  // Only one of the pair: custom, naming the key to reset.
  const half = Uint8Array.from(windows);
  half.set(mac.subarray(record(4, 1), record(4, 1) + 64), record(4, 1));
  assert.deepEqual([detectLayout(d, 0, half).layout, detectLayout(d, 0, half).reason], ['custom', 'Left Win holds another assignment: reset it first.']);
  // Another assignment on LAlt (remap to ESC): custom.
  const other = apply(d, windows, { kind: 'batch', steps: [{ request: { kind: 'key-remap', layer: 0, row: 4, col: 2, desRow: 1, desCol: 0 }, label: '' }] });
  assert.equal(detectLayout(d, 0, other).layout, 'custom');
  assert.match(detectLayout(d, 0, other).reason, /^Left Alt holds another assignment/);
  // The swap with rapid fire is not the Mac remap.
  const rapid = apply(d, windows, { kind: 'batch', steps: macSwapKeys.map(key => ({
    request: { kind: 'key-remap', layer: 0, row: key.row, col: key.col, desRow: key.desRow, desCol: key.desCol, rapidFire: 20 }, label: '' })) });
  assert.equal(detectLayout(d, 0, rapid).layout, 'custom');
  // Right Alt as Command without the swap: custom.
  const rAltOnly = Uint8Array.from(windows);
  rAltOnly.set(macRAlt.subarray(record(4, 9), record(4, 9) + 64), record(4, 9));
  assert.deepEqual([detectLayout(d, 0, rAltOnly).layout, detectLayout(d, 0, rAltOnly).reason], ['custom', 'Right Alt holds another assignment: reset it first.']);
  // Another assignment on Right Alt is left alone: still Windows.
  const rAltOther = apply(d, windows, { kind: 'batch', steps: [{ request: { kind: 'key-remap', layer: 0, row: 4, col: 9, desRow: 1, desCol: 0 }, label: '' }] });
  assert.deepEqual([detectLayout(d, 0, rAltOther).layout, detectLayout(d, 0, rAltOther).rightAlt], ['windows', 'other']);
});

test('detection ignores stale macro words on a default record', () => {
  const d = dev();
  const p = page();
  new DataView(p.buffer).setUint32(record(4, 1) + 32, 0x20001234, true);
  assert.equal(detectLayout(d, 0, p).layout, 'windows');
});

test('plans: the exact frames of every transition', () => {
  const d = dev();
  const windows = page();
  const toMac = planLayout(d, 0, windows, 'mac', false);
  assert.deepEqual(toMac.steps.map(step => step.request), [
    { kind: 'key-remap', layer: 0, row: 4, col: 1, desRow: 5, desCol: 2 },
    { kind: 'key-remap', layer: 0, row: 4, col: 2, desRow: 5, desCol: 1 },
  ]);
  assert.deepEqual(frames(d, windows, toMac), [
    '0803010000000401000005020000000001000000',
    '0803010000000402000005010000000001000000',
  ]);
  const mac = apply(d, windows, toMac);
  assert.deepEqual(frames(d, mac, planLayout(d, 0, mac, 'windows', false)), [
    '0803020000000401000000000000000000000000',
    '0803020000000402000000000000000000000000',
  ]);
  assert.deepEqual(apply(d, mac, planLayout(d, 0, mac, 'windows', false)), windows, 'back to the shown page byte for byte');
  // Mac → Mac with Right Alt: one remap; and back: one reset.
  const addRAlt = planLayout(d, 0, mac, 'mac', true);
  assert.deepEqual(frames(d, mac, addRAlt), ['0803010000000409000005010000000001000000']);
  const macRAlt = apply(d, mac, addRAlt);
  assert.deepEqual(frames(d, macRAlt, planLayout(d, 0, macRAlt, 'mac', false)), ['0803020000000409000000000000000000000000']);
  // Mac with Right Alt → Windows: three resets.
  assert.equal(planLayout(d, 0, macRAlt, 'windows', false).steps.length, 3);
  assert.deepEqual(apply(d, macRAlt, planLayout(d, 0, macRAlt, 'windows', true)), windows);
  // The state already shown: nothing to send.
  assert.deepEqual(planLayout(d, 0, windows, 'windows', false), { kind: 'nothing' });
  assert.deepEqual(planLayout(d, 0, mac, 'mac', false), { kind: 'nothing' });
});

test('refusals: not active, Mac layer, custom records, Right Alt with another assignment, unread pages', () => {
  const windows = page();
  assert.deepEqual(planLayout(dev(1), 0, windows, 'mac', false), { kind: 'refused', reason: 'Layer 1 is not active; use it first.' });
  assert.equal(planLayout(dev(3), 0, windows, 'mac', false).kind, 'refused', 'the Mac layer (key_layer 3)');
  assert.equal(planLayout(undefined, 0, windows, 'mac', false).kind, 'refused');
  const d = dev();
  const other = apply(d, windows, { kind: 'batch', steps: [{ request: { kind: 'key-dks', layer: 0, row: 4, col: 1, desRow: 1, desCol: 0, interval: 30 }, label: '' }] });
  assert.match(planLayout(d, 0, other, 'windows', false).reason, /^Left Win holds another assignment/);
  assert.match(planLayout(d, 0, other, 'mac', false).reason, /^Left Win holds another assignment/);
  const rAltOther = apply(d, windows, { kind: 'batch', steps: [{ request: { kind: 'key-remap', layer: 0, row: 4, col: 9, desRow: 1, desCol: 0 }, label: '' }] });
  assert.match(planLayout(d, 0, rAltOther, 'mac', true).reason, /^Right Alt holds another assignment/);
  assert.equal(planLayout(d, 0, rAltOther, 'mac', false).steps.length, 2, 'without Right Alt the swap is still offered');
  // A locked Left Win is another assignment.
  const locked = apply(d, windows, { kind: 'batch', steps: [{ request: { kind: 'key-lock', layer: 0, row: 4, col: 1, locked: 1 }, label: '' }] });
  assert.equal(planLayout(d, 0, locked, 'mac', false).kind, 'refused');
});

test('on the simulated keyboard the batch is verified step by step', async () => {
  const fake = createFakeSu68({ pages: { 0x01: bases.devInit, 0x02: page() } });
  const read = await readOwnedSu68Scene(fake.hid, AbortSignal.timeout(30_000), ['dev', 'p1']);
  const plan = planLayout(read.images.dev, 0, read.images.p1, 'mac', true);
  const runs = plan.steps.map((step, i) => ({ request: step.request, base: i === 0 ? read.images.p1 : s => s.images.p1 }));
  const { results } = await writeOwnedSu68Steps(fake.hid, AbortSignal.timeout(30_000), runs, read);
  assert.deepEqual(results.map(r => r.outcome), ['applied', 'applied', 'applied']);
  assert.deepEqual(fake.log.writes, [
    '0803010000000401000005020000000001000000', '0803010000000402000005010000000001000000', '0803010000000409000005010000000001000000',
  ]);
  assert.equal(detectLayout(fake.pages[0x01], 0, fake.pages[0x02]).layout, 'mac');
  assert.equal(detectLayout(fake.pages[0x01], 0, fake.pages[0x02]).rightAlt, 'mac');
});

test('a batch that is not confirmed at the second step sends nothing after it ', async () => {
  const fake = createFakeSu68({ pages: { 0x01: bases.devInit, 0x02: page() } }, {
    // A byte of another record changes with the LAlt remap: that step is not confirmed.
    onWrite(logical, f) { if (logical[1] === 0x03 && logical[7] === 2) f.pages[0x02][record(0, 0) + 20] ^= 1; return undefined; },
  });
  const read = await readOwnedSu68Scene(fake.hid, AbortSignal.timeout(30_000), ['dev', 'p1']);
  const plan = planLayout(read.images.dev, 0, read.images.p1, 'mac', true);
  const runs = plan.steps.map((step, i) => ({ request: step.request, base: i === 0 ? read.images.p1 : s => s.images.p1 }));
  const { results } = await writeOwnedSu68Steps(fake.hid, AbortSignal.timeout(30_000), runs, read);
  assert.deepEqual(results.map(r => r.outcome), ['applied', 'unconfirmed']);
  assert.equal(fake.log.writes.length, 2, 'the Right Alt remap is never sent');
  const p = Uint8Array.from(fake.pages[0x02]);
  p[record(0, 0) + 20] ^= 1;
  assert.equal(detectLayout(fake.pages[0x01], 0, p).layout, 'mac', 'the swap itself landed (the readback differed elsewhere)');
});
