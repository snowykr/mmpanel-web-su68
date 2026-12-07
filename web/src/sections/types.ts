import type { J2w68ImageKey, J2w68SaveRequest, J2w68WriteRequest, LiveScene } from '../liveReadSession';
import type { UnsavedEntry, WriteBatchStep } from '../liveState';
import type { RestorePlan } from '../restorePlan';
import type { RunProgress } from '../plan';
import type { J2w68CounterStrafeMode, J2w68MacroStep, J2w68RebootDevField } from '../../../protocol/j2w68_frames';

// The verified-write props every device section receives (formerly LiveWritesProps).
export type WriteProps = {
  busy: boolean;
  debug: boolean;
  scene: LiveScene | null;
  unsaved: readonly UnsavedEntry[];
  // Steps of the macros this page session wrote, keyed "<layer index>:<record index>";
  // 'unconfirmed' marks a macro write or clear on that record whose outcome is unknown.
  macroSteps: Readonly<Record<string, readonly J2w68MacroStep[] | 'unconfirmed'>>;
  // Self-saving writes whose outcome was lost (they may already be saved).
  selfSavedUnknown: readonly { image: J2w68ImageKey; text: string }[];
  onReadScene: (keys: readonly J2w68ImageKey[]) => void;
  onWrite: (request: J2w68WriteRequest, label: string) => void;
  onSave: (request: J2w68SaveRequest, label: string) => Promise<void> | void;
  onWriteCounterStrafe: (mode: J2w68CounterStrafeMode) => void;
  // One-record writes of one table on several keys, each its own verified transaction.
  onWriteBatch: (steps: readonly WriteBatchStep[], label: string) => void;
  // FPS Enhance and the performance mode (each saves DEV_INIT and reboots the
  // keyboard) and the confirmation shown before it.
  onSetRebootSetting: (field: J2w68RebootDevField, value: 0 | 1) => void;
  rebootConfirmation: (field: J2w68RebootDevField, value: 0 | 1) => { text: string; lost: readonly string[]; unknown: readonly string[]; changes: boolean };
  // A planned run of verified writes (cleaning stale macro words) and its progress.
  // `savesOffered`: the caller let the user choose the run's save steps, so auto-save leaves what
  // the run did not save to the Save button.
  onRunPlan: (plan: RestorePlan, label: string, savesOffered?: boolean) => void;
  progress?: RunProgress;
};

export const programmingKeys = ['p1', 'p2', 'p3'] as const;
export const programmingSelectors = [0x02, 0x04, 0x13] as const;

// The active Programming layer from DEV_INIT byte 2, or null.
export function activeLayerOf(scene: LiveScene | null) {
  const dev = scene?.images.dev;
  return dev && dev[2] <= 2 ? dev[2] as 0 | 1 | 2 : null;
}

// DEV_INIT byte 2 = 3 is the firmware's Mac layer (Fn+RAlt+M; LWin and LAlt
// swapped). It cannot be read back, so no KEY write is offered while it, or any
// other value outside layers 1–3, is active.
export const macLayerReason = "Mac layer active: edits can't be verified.";
export function layerByte(scene: LiveScene | null) {
  return scene?.images.dev?.[2];
}
export function keyEditsRefused(scene: LiveScene | null) {
  const value = layerByte(scene);
  return value !== undefined && value > 2;
}
export function layerName(value: number | undefined) {
  return value === undefined ? '—' : value <= 2 ? String(value + 1) : value === 3 ? 'Mac' : `Unknown (${value})`;
}
export const isKeyWrite = (request: J2w68WriteRequest) => request.kind.startsWith('key');
export const isKeySave = (request: J2w68SaveRequest) => request.kind === 'key';
export function planHasKeySteps(plan: RestorePlan) {
  return plan.steps.some(step => step.kind === 'write'
    ? isKeyWrite(step.request) || (step.request.kind === 'dev' && step.request.field === 'keyLayer') : isKeySave(step.request));
}
