import assert from 'node:assert/strict';
import test from 'node:test';
import { freshProfile, getTrigger, isImportedProfile, normalizeTravel, presets, setTrigger } from '../../web/src/profile.ts';

test('editing a trigger preserves the profile baseline and other keys', () => {
  const original = freshProfile();
  const updated = setTrigger(original, 'key-0-0', { pressMm: 0.005, enabled: false });
  assert.deepEqual(getTrigger(updated, 'key-0-0'), { ...original.trigger, pressMm: 0.005, enabled: false });
  assert.equal(getTrigger(updated, 'key-0-1'), original.trigger);
  assert.deepEqual(original.overrides, {});
  assert.deepEqual(getTrigger(setTrigger(updated, 'key-0-0', { releaseMm: 4 }), 'key-0-0'), {
    ...original.trigger, pressMm: 0.005, enabled: false, releaseMm: 4,
  });
});

test('travel values snap to preview millimeter increments and reject invalid input', () => {
  assert.equal(normalizeTravel(0.126), 0.125);
  assert.equal(normalizeTravel(-1), 0.005);
  assert.equal(normalizeTravel(4.3), 4);
  assert.equal(normalizeTravel(NaN), undefined);
  assert.equal(normalizeTravel(Infinity), undefined);
});

test('a preset snapshot has independent settings and overrides', () => {
  const preset = presets.find(item => item.name === 'Competitive').profile;
  const draft = structuredClone(preset);
  draft.lighting.brightness = 0;
  const updated = setTrigger(draft, 'key-0-0', { actuationMm: 4 });
  assert.equal(getTrigger(updated, 'key-0-0').actuationMm, 4);
  assert.equal(getTrigger(preset, 'key-0-0').actuationMm, 0.8);
  assert.equal(preset.lighting.brightness, freshProfile().lighting.brightness);
});

test('draft import accepts a freshly generated draft export', () => {
  assert.equal(isImportedProfile(freshProfile()), true);
});

test('draft import accepts a draft after the trigger and lighting change', () => {
  const draft = freshProfile();
  draft.trigger = { actuationMm: 0.5, enabled: false, pressMm: 0.1, releaseMm: 0.2 };
  draft.lighting = { mode: 'solid', color: '#ffffff', brightness: 10, speed: 90 };
  assert.equal(isImportedProfile(draft), true);
});

test('draft import rejects unrelated or incomplete JSON', () => {
  for (const value of [null, {}, { hello: 'world' }, [], { trigger: { actuationMm: 1 } },
    { ...freshProfile(), lighting: { mode: 'nope' } }, { ...freshProfile(), response: 'Turbo' }]) {
    assert.equal(isImportedProfile(value), false, JSON.stringify(value));
  }
});
