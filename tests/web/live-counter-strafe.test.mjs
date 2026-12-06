import test from 'node:test';
import assert from 'node:assert/strict';
import { bases, programmingTokens } from '../fixtures/j2w68-hardware.mjs';
import { createFakeSu68 } from '../fixtures/fake-su68-hid.mjs';
import { readOwnedSu68Scene } from '../../web/src/liveReadSession.ts';
import { adoptScene, emptyLiveState, hidDisconnected } from '../../web/src/liveState.ts';
import { afterCounterStrafe, planCounterStrafe, runCounterStrafe } from '../../web/src/liveCounterStrafe.ts';

const unhex = text => Uint8Array.from(Buffer.from(text, 'hex'));
const signal = () => AbortSignal.timeout(30_000);
const wasd = [1096, 1992, 2056, 2120];
const markers = page => wasd.map(o => page[o]).join('');

// claude-t-counter-20261122t213636z (digest section 22): mode bytes of W, A, S, D
// after each command, from each consistent state, measured natively on layer 3.
const matrix = {
  '0000': { off: '0000', wasdDks: '4444', snap: '0505' },
  '4444': { off: '0000', wasdDks: '4444', snap: '4545' },
  '0505': { off: '0000', wasdDks: '4444', snap: '0505' },
  '4545': { off: '0000', wasdDks: '4444', snap: '4545' },
};
const commandMode = { 0x0a: 'off', 0x09: 'wasdDks', 0x0b: 'snap' };

function rig({ layer = 0, state = '0000', page13, options = {} } = {}) {
  const page = token => { const p = unhex(bases.programming); p.set(unhex(token), 0); return p; };
  const p3 = page13 ?? page(programmingTokens['13']);
  wasd.forEach((o, i) => { p3[o] = Number(state[i]); });
  const dev = unhex(bases.devInit);
  dev[2] = layer;
  const fake = createFakeSu68({ pages: { 0x01: dev, 0x02: page(programmingTokens['02']), 0x13: p3 } }, {
    // The keyboard follows the measured matrix, not the expectation code.
    onWrite(logical, f) {
      if (logical[1] === 0x03 && logical[2] in commandMode) {
        const now = markers(f.pages[0x13]);
        const next = matrix[now][commandMode[logical[2]]];
        wasd.forEach((o, i) => { f.pages[0x13][o] = Number(next[i]); });
        return [f.status([1, 0xc8], [8, 0xff], [12, 0xff], [14, 0xff])];
      }
      return options.onWrite?.(logical, f);
    },
  });
  const hid = Object.assign(new EventTarget(), {
    getDevices: async () => [fake.device], requestDevice: async () => { throw new Error('No chooser in tests'); },
  });
  return { fake, hid };
}

async function shown(r) {
  return adoptScene(emptyLiveState, await readOwnedSu68Scene(r.hid, signal(), ['dev', 'p3']));
}

async function run(r, state, mode) {
  const plan = planCounterStrafe(state, mode);
  if (plan.kind !== 'run') return { plan };
  const outcome = await runCounterStrafe(r.hid, signal(), plan);
  return { plan, outcome, ...afterCounterStrafe(state, plan, outcome) };
}

test('every requested mode from every measured state: zero frames when already there, else select (if needed) and one mode frame', async () => {
  for (const [from, row] of Object.entries(matrix)) {
    for (const [mode, to] of Object.entries(row)) {
      for (const layer of [0, 2]) {
        const r = rig({ layer, state: from });
        const state = await shown(r);
        const { plan, note, state: next } = await run(r, state, mode);
        const label = `${from} -> ${mode} on layer ${layer + 1}`;
        if (from === to) {
          assert.equal(plan.kind, 'nothing', label);
          assert.match(plan.note.text, /already holds this mode. No settings frame was sent and the Programming layer was not changed/);
          assert.deepEqual(r.fake.log.writes, [], label);
          continue;
        }
        assert.equal(r.fake.log.writes.length, layer === 2 ? 1 : 2, label);
        assert.equal(markers(next.scene.images.p3), to, label);
        assert.equal(note.tone, 'status', label);
        // afterWrite's "verified by complete readback" is now in its note's detail, which afterCounterStrafe does not pass on.
        if (layer !== 2) assert.match(note.text, /^Programming layer 3 was selected and verified \(RAM only\)\. Counter-strafe .* · applied in RAM$/);
        assert.deepEqual(next.unsaved.map(e => e.family), layer === 2 ? ['p3'] : ['driver', 'p3'], label);
      }
    }
  }
});

test('unmeasured markers or a non-default W/A/S/D record are refused before the layer selection', async () => {
  const odd = rig({ state: '4000' });
  const plan = planCounterStrafe(await shown(odd), 'off');
  assert.equal(plan.kind, 'refused');
  assert.match(plan.error, /not in a measured state. No settings frame was sent/);
  const page = unhex(bases.programming);
  page.set(unhex(programmingTokens['13']), 0);
  page[8 + 64 * (1 * 15 + 2) + 10] = 7; // W's mod.key_col
  const remapped = rig({ page13: page });
  const refused = planCounterStrafe(await shown(remapped), 'wasdDks');
  assert.equal(refused.kind, 'refused');
  assert.match(refused.error, /differs from its default record apart from the mode byte/);
  assert.deepEqual(odd.fake.log.writes, []);
  assert.deepEqual(remapped.fake.log.writes, []);
  assert.equal(planCounterStrafe(emptyLiveState, 'off').kind, 'refused');
});

// claude-x-cs-allstep-20261123t181817z (digest §51): the selector stores bytes 4–5 into
// all_step; Studio used to send 0 there, destroying a layer-3 macro total. The fake's own
// model (not the matrix rig) applies "bytes 4–5 → all_step".
test('Studio counter-strafe on a layer 3 holding a 4-step macro keeps the page total', async () => {
  const p3 = unhex(bases.programming);
  p3.set(unhex(programmingTokens['13']), 0);
  const view = new DataView(p3.buffer);
  const o = 8 + 64 * 7;
  p3[o] = 1;
  view.setUint16(o + 20, 4, true);
  [0, 0x10, 0x20, 0x30, 0x40, 0x50].forEach((gap, i) => view.setUint32(o + 28 + 4 * i, 0x20004000 + gap, true));
  view.setUint32(4, 4, true);
  const fake = createFakeSu68({ pages: { 0x01: unhex(bases.devInit), 0x02: (() => { const p = unhex(bases.programming); p.set(unhex(programmingTokens['02']), 0); return p; })(), 0x13: p3 } });
  const r = { fake, hid: Object.assign(new EventTarget(), { getDevices: async () => [fake.device], requestDevice: async () => { throw new Error('No chooser in tests'); } }) };
  const state = await shown(r);
  const { plan, note, state: next } = await run(r, state, 'wasdDks');
  assert.equal(plan.kind, 'run');
  assert.equal(note.tone, 'status', note.text);
  assert.equal(r.fake.log.writes.at(-1).slice(0, 12), '080309000400');
  const after = next.scene.images.p3;
  assert.equal(new DataView(after.buffer, after.byteOffset).getUint32(4, true), 4);
  assert.equal(markers(after), '4444');
});

test('an applied layer selection followed by a stale page 0x13 says what happened and never "no settings frame was sent"', async () => {
  const r = rig();
  const state = await shown(r);
  const stale = { ...state, scene: { ...state.scene, images: { ...state.scene.images, p3: Uint8Array.from(state.scene.images.p3) } } };
  stale.scene.images.p3[100] ^= 1;
  // Keep the binding: plan against the stale page but run with the original scene object as owner.
  const plan = planCounterStrafe(stale, 'wasdDks');
  assert.equal(plan.kind, 'run');
  const outcome = await runCounterStrafe(r.hid, signal(), { ...plan, owner: state.scene });
  const { note, state: next } = afterCounterStrafe(state, plan, outcome);
  assert.equal(r.fake.log.writes.length, 1, 'only the layer selection');
  assert.equal(note.tone, 'alert');
  assert.match(note.text, /^Programming layer 3 was selected and verified \(RAM only\)\. The counter-strafe frame was not sent: .*no longer matches/);
  assert.doesNotMatch(note.text, /no settings frame was sent/i);
  assert.deepEqual(next.unsaved.map(e => e.family), ['driver']);
});

test('an abort after the selection reports both steps, and a late outcome after a HID disconnect changes nothing', async () => {
  const r = rig({ options: {} });
  const state = await shown(r);
  const plan = planCounterStrafe(state, 'snap');
  const results = [];
  // Simulate the hook's failure path: the session was aborted after step 1.
  const outcome = await runCounterStrafe(r.hid, signal(), plan);
  results.push(...outcome.results.slice(0, 1));
  const aborted = afterCounterStrafe(state, plan, { results, failure: new DOMException('Session disconnected', 'AbortError') });
  assert.match(aborted.note.text, /Programming layer 3 was selected and verified \(RAM only\)\. The counter-strafe frame was not sent: Session disconnected/);
  // The mode step failed after its pre-send checks: layer 3 is listed as "outcome unknown" beside
  // the verified selection, so auto-save leaves it to the Save button.
  assert.deepEqual(aborted.state.unsaved.map(entry => entry.family), ['driver', 'p3']);
  assert.match(aborted.state.unsaved[1].changes.join('|'), /outcome unknown \(not confirmed\)$/);

  const generation = state.generation;
  const disconnected = hidDisconnected(state, Object.assign(new Event('disconnect'), { device: r.fake.device }));
  // useLiveRead applies a task's outcome only while the generation it started with is current.
  assert.notEqual(disconnected.generation, generation);
  assert.deepEqual(disconnected.unsaved, []);
});
