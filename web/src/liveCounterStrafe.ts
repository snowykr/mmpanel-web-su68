// Counter-strafe in Studio: an optional Programming-layer-3 selection (a
// one-field DEV write with the shown DEV_INIT as base) followed by the mode frame
// (the shown page 0x13 as base), both verified transactions on one handle.
// Planning and the final status line are pure; only runCounterStrafe does I/O.
import { writeOwnedSu68Steps, type J2w68WriteRequest, type J2w68WriteResult, type LiveHid } from './liveReadSession.ts';
import { afterFailure, afterWrite, forget, isPreSendFailure, ramOnlyNote, type LiveNote, type LiveState, type UnsavedFamily } from './liveState.ts';
import { encodeJ2w68CounterStrafe, type J2w68CounterStrafeMode } from '../../protocol/j2w68_frames.ts';
import {
  expectJ2w68CounterStrafeAfter, isJ2w68CounterStrafeBaseDefault, j2w68ProgrammingAllStep, readJ2w68CounterStrafe,
} from '../../protocol/j2w68_expect.ts';
import { j2w68WriteTarget } from '../../protocol/j2w68_transaction.ts';
import type { J2w68Trace } from '../../protocol/read_j2w68.ts';

const counterStrafeLabels: Record<J2w68CounterStrafeMode, string> = {
  off: 'Counter-strafe off', wasdDks: 'Counter-strafe WASD DKS', snap: 'Counter-strafe SNAP',
};
const selectLabel = 'Select Programming layer 3';

type CounterStrafeStep = { request: J2w68WriteRequest; base: Uint8Array; label: string };
type CounterStrafePlan =
  | { kind: 'refused'; error: string }
  | { kind: 'nothing'; note: LiveNote }
  | { kind: 'run'; mode: J2w68CounterStrafeMode; steps: readonly CounterStrafeStep[]; selectsLayer: boolean; owner: object;
    families: readonly UnsavedFamily[] };

function sameBytes(a: Uint8Array, b: Uint8Array) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

// Everything that can be decided from the shown images, before any I/O.
export function planCounterStrafe(state: LiveState, mode: J2w68CounterStrafeMode): CounterStrafePlan {
  const label = counterStrafeLabels[mode];
  const owner = state.snapshot ?? state.scene;
  const images = state.scene?.images;
  if (!owner || !images?.dev || !images.p3) {
    return { kind: 'refused', error: 'Read Programming layers before a counter-strafe change. No settings frame was sent.' };
  }
  if (readJ2w68CounterStrafe(images.p3) === null) {
    return { kind: 'refused', error: 'The counter-strafe markers on page 0x13 are not in a measured state. No settings frame was sent.' };
  }
  if (!isJ2w68CounterStrafeBaseDefault(images.p3)) {
    return { kind: 'refused', error: 'The W, A, S or D record on Programming layer 3 differs from its default record apart from the mode byte; counter-strafe was measured only on default records. No settings frame was sent.' };
  }
  // The selector carries the shown page's all_step (it stores bytes 4–5 there);
  // the transaction rebuilds it from the fresh preimage before sending.
  let expected: Uint8Array;
  try {
    expected = expectJ2w68CounterStrafeAfter(images.p3, encodeJ2w68CounterStrafe(mode, j2w68ProgrammingAllStep(images.p3)));
  } catch (failure) {
    return { kind: 'refused', error: `${failure instanceof Error ? failure.message : String(failure)}. No settings frame was sent.` };
  }
  if (sameBytes(expected, images.p3)) {
    return { kind: 'nothing', note: { tone: 'status', text: `${label}: page 0x13 already holds this mode. No settings frame was sent and the Programming layer was not changed.` } };
  }
  const selectsLayer = images.dev[2] !== 2;
  const steps: CounterStrafeStep[] = [];
  if (selectsLayer) steps.push({ request: { kind: 'dev', field: 'keyLayer', value: 2 }, base: images.dev, label: selectLabel });
  steps.push({ request: { kind: 'counter-strafe', mode }, base: images.p3, label });
  return { kind: 'run', mode, steps, selectsLayer, owner, families: selectsLayer ? ['driver', 'p3'] : ['p3'] };
}

export type CounterStrafeOutcome = { results: J2w68WriteResult[]; failure?: unknown };

export function runCounterStrafe(
  hid: LiveHid, signal: AbortSignal, plan: Extract<CounterStrafePlan, { kind: 'run' }>, { trace }: { trace?: J2w68Trace } = {},
): Promise<CounterStrafeOutcome> {
  return writeOwnedSu68Steps(hid, signal, plan.steps, plan.owner, { trace });
}

function message(failure: unknown) {
  return failure instanceof Error ? failure.message : String(failure);
}

// A step-2 reason without the "no settings frame was sent" ending of a
// pre-send refusal: after an applied step 1 that ending would be false.
function reason(failure: unknown) {
  return message(failure).replace(/\s*(Read the keyboard again; )?no settings frame was sent\.?\s*$/i, '').replace(/\.$/, '');
}

// The state and one status line built from every step that ran.
export function afterCounterStrafe(
  state: LiveState, plan: Extract<CounterStrafePlan, { kind: 'run' }>, { results, failure }: CounterStrafeOutcome,
): { state: LiveState; note: LiveNote } {
  const label = counterStrafeLabels[plan.mode];
  const reads = ['dev', 'p3'] as const;
  let next = state;
  const notes: LiveNote[] = [];
  results.forEach((result, i) => {
    const step = plan.steps[i];
    const outcome = afterWrite(next, step.request, result, step.label, j2w68WriteTarget(step.request).reads);
    next = outcome.state;
    notes.push(outcome.note);
  });
  const select = plan.selectsLayer ? results[0] : undefined;
  const modeResult = results[plan.selectsLayer ? 1 : 0];
  const alert = (text: string): LiveNote => ({ tone: 'alert', text });

  // A failure after every step finished (for example while closing) still leaves the keyboard uncertain.
  const lateFailure = failure !== undefined && results.length === plan.steps.length
    ? ` The session then failed (${message(failure)}); read the keyboard again.` : '';
  if (lateFailure) next = forget(next, reads);

  if (plan.selectsLayer && select?.outcome === 'applied') {
    const prefix = 'Programming layer 3 was selected and verified (RAM only).';
    if (modeResult) {
      const modeNote = notes[1];
      return { state: next, note: { tone: modeNote.tone === 'alert' || lateFailure ? 'alert' : 'status',
        text: `${prefix} ${modeNote.text}${lateFailure}` } };
    }
    // The mode step threw: a transaction only throws before its frame is sent.
    // (afterFailure forgets the images and lists layer 3 as "outcome unknown" unless the failure came before the frame.)
    if (failure !== undefined) next = afterFailure(next, failure, label, reads, { family: 'p3', owner: plan.owner }).state;
    return { state: next, note: alert(`${prefix} The counter-strafe frame was not sent: ${reason(failure ?? 'the sequence stopped')}. ${ramOnlyNote} Save Programming layer 3 or select another layer; read the keyboard again before another counter-strafe change.`) };
  }
  if (plan.selectsLayer && select) {
    // The selection itself was not confirmed (or nothing needed sending, which planning excludes).
    return { state: next, note: alert(`${notes[0].text} The counter-strafe frame was not sent.${lateFailure}`) };
  }
  if (modeResult) {
    const modeNote = notes[notes.length - 1];
    return { state: next, note: { tone: lateFailure ? 'alert' : modeNote.tone, text: `${modeNote.text}${lateFailure}` } };
  }
  // Nothing completed: the first step threw before sending its frame.
  const outcome = afterFailure(next, failure ?? new Error('The sequence stopped early.'), label, reads,
    { family: plan.selectsLayer ? 'driver' : 'p3', owner: plan.owner });
  return { state: outcome.state, note: alert(outcome.error) };
}
