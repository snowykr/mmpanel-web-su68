// The per-layer Windows / Mac toggle: on the shown Programming layer, "Mac"
// is two verified remaps that swap LWin and LAlt, which on the real keyboard
// made LWin report LALT and LAlt report LWIN, as the firmware Mac layer does
// (claude-phys18-swap-20261205t140622z). "Windows" is the single reset of those
// records. Optionally RAlt is remapped to the LWin cell ("Right Alt as
// Command"; not measured). Every change is a batch of existing `key-remap` /
// `key-reset` requests, each predicted here with the transaction's own planning
// (predictJ2w68Write) before anything is sent; nothing else is overwritten.
import {
  j2w68ProgrammingKey, predictJ2w68Write, type J2w68Scene, type J2w68WriteRequest,
} from '../../protocol/j2w68_transaction.ts';
import { isJ2w68KeyRecordDefault, maskJ2w68MacroWords } from '../../protocol/j2w68_expect.ts';
import { j2w68FactoryKeyRecord, j2w68KeyRecordOffset, J2W68_KEY_RECORD_BYTES } from '../../protocol/j2w68_protocol.ts';
import type { WriteBatchStep } from './liveState.ts';

export type LayoutKey = { name: string; row: number; col: number; desRow: number; desCol: number };
// Zero-based source positions; the target is the stock remap target (one-based row, zero-based column).
export const macSwapKeys: readonly LayoutKey[] = [
  { name: 'Left Win', row: 4, col: 1, desRow: 5, desCol: 2 }, // to the LAlt cell
  { name: 'Left Alt', row: 4, col: 2, desRow: 5, desCol: 1 }, // to the LWin cell
];
// Right Alt (zero-based row 4, column 9) to the LWin cell (Left GUI, "Command").
export const rightAltCommandKey: LayoutKey = { name: 'Right Alt', row: 4, col: 9, desRow: 5, desCol: 1 };

export type RecordState = 'default' | 'mac' | 'other';
export type LayoutState = {
  // windows: LWin and LAlt default; mac: both hold exactly the Mac remaps; custom: anything else.
  layout: 'windows' | 'mac' | 'custom';
  // Right Alt: default, the Command remap, or another assignment (left alone).
  rightAlt: RecordState;
  records: Readonly<Record<string, RecordState>>;
  // Why the toggle cannot change this layer (custom records), or ''.
  reason: string;
};

const layerKey = (layer: 0 | 1 | 2) => j2w68ProgrammingKey(layer);

function recordBytes(page: Uint8Array, row: number, col: number) {
  const offset = j2w68KeyRecordOffset(row, col);
  return maskJ2w68MacroWords(page).subarray(offset, offset + J2W68_KEY_RECORD_BYTES);
}
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((value, i) => value === b[i]);

// The scene the transaction would plan from: DEV_INIT with this layer active and the shown page.
// (Detection also classifies a layer that is not active, as if it were.)
function sceneOf(dev: Uint8Array, layer: 0 | 1 | 2, page: Uint8Array): J2w68Scene {
  const active = Uint8Array.from(dev);
  active[2] = layer;
  return { images: { dev: active, [layerKey(layer)]: page }, bankTokens: {} };
}

export const remapRequest = (layer: 0 | 1 | 2, key: LayoutKey): J2w68WriteRequest =>
  ({ kind: 'key-remap', layer, row: key.row, col: key.col, desRow: key.desRow, desCol: key.desCol });
export const resetRequest = (layer: 0 | 1 | 2, key: LayoutKey): J2w68WriteRequest =>
  ({ kind: 'key-reset', layer, row: key.row, col: key.col });

// The record the Mac remap leaves on a default record (rapid fire off), macro words masked.
function macRecord(dev: Uint8Array, layer: 0 | 1 | 2, page: Uint8Array, key: LayoutKey) {
  const base = Uint8Array.from(page);
  const offset = j2w68KeyRecordOffset(key.row, key.col);
  const factory = j2w68FactoryKeyRecord(key.row, key.col);
  base.set(factory, offset); // the macro words are masked in the comparison
  const expected = predictJ2w68Write(remapRequest(layer, key), sceneOf(dev, layer, base)).expected;
  return recordBytes(expected, key.row, key.col);
}

export function classifyRecord(dev: Uint8Array, layer: 0 | 1 | 2, page: Uint8Array, key: LayoutKey): RecordState {
  if (isJ2w68KeyRecordDefault(page, key.row, key.col)) return 'default';
  try {
    return same(recordBytes(page, key.row, key.col), macRecord(dev, layer, page, key)) ? 'mac' : 'other';
  } catch {
    return 'other';
  }
}

export function detectLayout(dev: Uint8Array, layer: 0 | 1 | 2, page: Uint8Array): LayoutState {
  const records: Record<string, RecordState> = {};
  for (const key of [...macSwapKeys, rightAltCommandKey]) records[key.name] = classifyRecord(dev, layer, page, key);
  const swap = macSwapKeys.map(key => records[key.name]);
  const rightAlt = records[rightAltCommandKey.name];
  const layout = swap.every(state => state === 'default') && rightAlt !== 'mac' ? 'windows'
    : swap.every(state => state === 'mac') ? 'mac' : 'custom';
  // The keys to reset: every swap key that is not default, and a Right Alt Command remap without the swap.
  const odd = layout !== 'custom' ? [] : [...macSwapKeys, rightAltCommandKey].filter(key =>
    key === rightAltCommandKey ? rightAlt === 'mac' && swap.some(state => state !== 'mac') : records[key.name] !== 'default');
  const reason = layout === 'custom'
    ? `${(odd.length ? odd : macSwapKeys).map(key => key.name).join(' and ')} ${odd.length === 1 ? 'holds' : 'hold'} another assignment: reset ${odd.length === 1 ? 'it' : 'them'} first.`
    : '';
  return { layout, rightAlt, records, reason };
}

export type LayoutPlan =
  | { kind: 'refused'; reason: string }
  | { kind: 'nothing' }
  | { kind: 'batch'; steps: WriteBatchStep[]; label: string };

// The steps that take the shown layer to `target` (with or without Right Alt as Command).
// Refused before any frame when the layer is not active, a record holds another
// assignment, or a step has no predicted after-image (the set-over rules).
export function planLayout(
  dev: Uint8Array | undefined, layer: 0 | 1 | 2, page: Uint8Array | undefined, target: 'windows' | 'mac', rightAltCommand: boolean,
): LayoutPlan {
  if (!dev || !page) return { kind: 'refused', reason: 'Read the layers first.' };
  if (dev[2] !== layer) return { kind: 'refused', reason: `Layer ${layer + 1} is not active; use it first.` };
  const state = detectLayout(dev, layer, page);
  if (state.layout === 'custom') return { kind: 'refused', reason: state.reason };
  const wantRightAlt = target === 'mac' && rightAltCommand;
  if (wantRightAlt && state.rightAlt === 'other') {
    return { kind: 'refused', reason: 'Right Alt holds another assignment: reset it first, or leave Right Alt as Command off.' };
  }
  const steps: WriteBatchStep[] = [];
  for (const key of macSwapKeys) {
    const now = state.records[key.name];
    if (target === 'mac' && now === 'default') steps.push({ request: remapRequest(layer, key), label: `${key.name} → ${key.desCol === 1 ? 'Left Win' : 'Left Alt'}` });
    if (target === 'windows' && now === 'mac') steps.push({ request: resetRequest(layer, key), label: `${key.name}: reset to default` });
  }
  if (wantRightAlt && state.rightAlt === 'default') {
    steps.push({ request: remapRequest(layer, rightAltCommandKey), label: 'Right Alt → Left Win (Command)' });
  }
  if (!wantRightAlt && state.rightAlt === 'mac') {
    steps.push({ request: resetRequest(layer, rightAltCommandKey), label: 'Right Alt: reset to default' });
  }
  if (steps.length === 0) return { kind: 'nothing' };
  // Each step must have a predicted after-image on the image the previous one leaves.
  let shown = page;
  for (const step of steps) {
    try {
      const predicted = predictJ2w68Write(step.request, sceneOf(dev, layer, shown));
      shown = predicted.expected;
    } catch (failure) {
      return { kind: 'refused', reason: `${step.label}: ${failure instanceof Error ? failure.message : String(failure)}` };
    }
  }
  const label = `Layer ${layer + 1}: ${target === 'mac' ? `Mac layout${wantRightAlt ? ' with Right Alt as Command' : ''}` : 'Windows layout'}`;
  return { kind: 'batch', steps, label };
}
