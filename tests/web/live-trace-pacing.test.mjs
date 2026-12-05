// Frame pacing must not depend on how slowly the UI renders the protocol
// transcript (claude-studio-macro300b-20261124t143047z: with 300 macro step rows
// in the editor every page read took about 6 s instead of under 1 s and the
// step frames went out about 89 ms apart instead of 60 ms, because every HID
// frame re-rendered Studio). The simulated keyboard is wrapped so that each input
// report arrives in its own event-loop task, as in a browser, and the "UI" is a
// busy-waiting render scheduled from the trace hook.
import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { bases, programmingTokens } from '../fixtures/j2w68-hardware.mjs';
import { auxLighting } from '../fixtures/j2w68-aux-lighting.mjs';
import { createFakeSu68 } from '../fixtures/fake-su68-hid.mjs';
import { readJ2w68ImagesOnOpenHidDevice, runJ2w68WriteOnOpenHidDevice } from '../../protocol/j2w68_transaction.ts';
import { createTraceBuffer } from '../../web/src/traceBuffer.ts';

const unhex = text => Uint8Array.from(Buffer.from(text, 'hex'));
const programming = token => { const p = unhex(bases.programming); p.set(unhex(token), 0); return p; };
const signal = () => AbortSignal.timeout(60_000);

function pages() {
  return {
    0x01: unhex(bases.devInit), 0x19: unhex(bases.magBank), 0x1a: unhex(bases.magBank), 0x1b: unhex(bases.magBank),
    0x02: programming(programmingTokens['02']), 0x04: programming(programmingTokens['04']), 0x13: programming(programmingTokens['13']),
    0x06: unhex(bases.mb), 0x11: unhex(bases.lightCfg), 0x0d: unhex(bases.combo), 0x0f: unhex(bases.g24),
    0x07: unhex(auxLighting.mixTop), 0x08: unhex(auxLighting.mixEnter),
  };
}

// Every input report of the simulated keyboard is delivered in a later task.
async function browserLikeDevice(options = {}) {
  const fake = createFakeSu68({ pages: pages() }, options);
  const inner = fake.device;
  await inner.open();
  const device = new EventTarget();
  Object.defineProperty(device, 'opened', { get: () => inner.opened });
  device.sendReport = (reportId, data) => inner.sendReport(reportId, data);
  inner.addEventListener('inputreport', event => {
    const { reportId, data } = event;
    setImmediate(() => device.dispatchEvent(Object.assign(new Event('inputreport'), { reportId, data })));
  });
  return { fake, device };
}

const busyWait = ms => { const end = performance.now() + ms; while (performance.now() < end); };

// The former hook: one state update, hence one render, per traced frame.
function perFrameUi(renderMs) {
  const ui = { renders: 0, lines: [] };
  ui.trace = (direction, wire) => {
    ui.lines.push(`${direction} ${wire.length}`);
    setTimeout(() => { ui.renders++; busyWait(renderMs); }, 0);
  };
  return ui;
}

// The current hook: lines go to the buffer, which renders at most once per interval.
function bufferedUi(renderMs, intervalMs) {
  const ui = { renders: 0, lines: [], flushed: [] };
  const buffer = createTraceBuffer(lines => { ui.renders++; ui.flushed.push(...lines); busyWait(renderMs); }, { intervalMs, limit: 10_000 });
  ui.trace = (direction, wire) => {
    const line = `${direction} ${wire.length}`;
    ui.lines.push(line);
    buffer.push(line);
  };
  ui.buffer = buffer;
  return ui;
}

const settle = ms => new Promise(resolve => setTimeout(resolve, ms));

test('trace buffer: push never flushes synchronously, lines arrive in order at most once per interval', async () => {
  let flushes = 0;
  const seen = [];
  const buffer = createTraceBuffer(lines => { flushes++; seen.push(...lines); }, { intervalMs: 30, limit: 5 });
  for (let i = 0; i < 4; i++) buffer.push(`line ${i}`);
  assert.equal(flushes, 0);
  await settle(60);
  assert.equal(flushes, 1);
  assert.deepEqual(seen, Array.from({ length: 4 }, (_, i) => `line ${i}`));
  // Only the newest `limit` lines are handed on.
  for (let i = 0; i < 20; i++) buffer.push(`more ${i}`);
  assert.equal(flushes, 1);
  await settle(60);
  assert.equal(flushes, 2);
  assert.deepEqual(seen.slice(4), Array.from({ length: 5 }, (_, i) => `more ${15 + i}`));
  // Clear drops pending lines and cancels the timer.
  buffer.push('dropped');
  buffer.clear();
  await settle(60);
  assert.equal(flushes, 2);
});

test('a 401-fragment page read is not slowed by the transcript UI', async () => {
  const renderMs = 4;
  const naive = perFrameUi(renderMs);
  const slow = await browserLikeDevice();
  let started = performance.now();
  const naiveScene = await readJ2w68ImagesOnOpenHidDevice(slow.device, ['p1'], signal(), { trace: naive.trace });
  const naiveMs = performance.now() - started;
  assert.equal(naiveScene.images.p1.length, 4808);
  assert.ok(naive.lines.length >= 402, `${naive.lines.length} traced frames`);
  await settle(50);
  assert.equal(naive.renders, naive.lines.length);

  const intervalMs = 100;
  const buffered = bufferedUi(renderMs, intervalMs);
  const fast = await browserLikeDevice();
  started = performance.now();
  const scene = await readJ2w68ImagesOnOpenHidDevice(fast.device, ['p1'], signal(), { trace: buffered.trace });
  const bufferedMs = performance.now() - started;
  assert.deepEqual(scene.images.p1, naiveScene.images.p1);
  assert.equal(buffered.lines.length, naive.lines.length);
  assert.ok(buffered.renders <= Math.ceil(bufferedMs / intervalMs) + 1, `${buffered.renders} renders in ${bufferedMs.toFixed(0)} ms`);
  // The per-frame UI costs at least one render per fragment; the buffered one does not.
  assert.ok(naiveMs >= naive.lines.length * renderMs * 0.9, `per-frame UI read took ${naiveMs.toFixed(0)} ms`);
  assert.ok(bufferedMs < naiveMs / 2, `buffered read took ${bufferedMs.toFixed(0)} ms, per-frame ${naiveMs.toFixed(0)} ms`);
  await settle(intervalMs * 2);
  assert.deepEqual(buffered.flushed, buffered.lines);
});

// Sets a 300-step macro on layer-1 key 7 and returns the gaps between the step frames.
async function macroGaps(trace, interFrameMs) {
  const sentAt = [];
  const { device } = await browserLikeDevice({
    onRequest: logical => { if (logical[0] === 0x08 && logical[1] === 0x04) sentAt.push(performance.now()); },
  });
  const steps = Array.from({ length: 300 }, (_, i) => ({ col: 1 + ((i >> 1) % 9), row: 3, down: i % 2 === 0, interval: 5 }));
  const started = performance.now();
  const result = await runJ2w68WriteOnOpenHidDevice(device,
    { kind: 'key-macro', layer: 0, row: 0, col: 7, isRoll: 0, isCombo: 0, rollDelay: 30, steps }, programming(programmingTokens['02']),
    { signal: signal(), trace, receiptTimeoutMs: 200, settleMs: 5, interFrameMs });
  const elapsed = performance.now() - started;
  assert.equal(result.outcome, 'applied-steps-unverified', result.problems.join(' '));
  assert.equal(result.framesSent, 301);
  assert.equal(sentAt.length, 300);
  const gaps = sentAt.slice(1).map((at, i) => at - sentAt[i]).sort((a, b) => a - b);
  return { median: gaps[Math.floor(gaps.length / 2)], elapsed };
}

test('300 macro step frames keep the gap of a run without UI while the transcript UI renders slowly', async () => {
  // The timer resolution of the host sets the real gap (about 15.6 ms on Windows
  // for a 10 ms timer), so the run without any trace is the reference.
  const interFrameMs = 10;
  const renderMs = 8;
  const intervalMs = 100;
  const reference = await macroGaps(undefined, interFrameMs);
  const ui = bufferedUi(renderMs, intervalMs);
  const traced = await macroGaps(ui.trace, interFrameMs);
  // A render per frame would add renderMs to every gap.
  assert.ok(traced.median < reference.median + renderMs / 2,
    `median step-frame gap ${traced.median.toFixed(1)} ms with the UI, ${reference.median.toFixed(1)} ms without`);
  assert.ok(ui.renders <= Math.ceil(traced.elapsed / intervalMs) + 1, `${ui.renders} renders in ${traced.elapsed.toFixed(0)} ms`);
  ui.buffer.clear();
});
