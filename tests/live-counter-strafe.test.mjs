import test from 'node:test';
import assert from 'node:assert/strict';
import { bases, programmingTokens } from './fixtures/j2w68-hardware.mjs';
import { createFakeSu68 } from './fixtures/fake-su68-hid.mjs';
import { readOwnedSu68Scene } from '../demo/src/liveReadSession.ts';
import { adoptScene, applyIfCurrent, emptyLiveState, hidDisconnected } from '../demo/src/liveState.ts';
import { afterCounterStrafe, planCounterStrafe, runCounterStrafe } from '../demo/src/liveCounterStrafe.ts';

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
        if (layer !== 2) assert.match(note.text, /^Programming layer 3 was selected and verified \(RAM only\)\. Counter-strafe .*: verified by complete readback/);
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

  const generation = state.generation;
  const disconnected = hidDisconnected(state, Object.assign(new Event('disconnect'), { device: r.fake.device }));
  assert.equal(applyIfCurrent(disconnected, generation, s => afterCounterStrafe(s, plan, outcome)), null);
  assert.deepEqual(disconnected.unsaved, []);
});
