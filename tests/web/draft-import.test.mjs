import assert from 'node:assert/strict';
import test from 'node:test';
import { freshProfile, isImportedProfile } from '../../web/src/profile.ts';

test('accepts a freshly generated draft export', () => {
  assert.equal(isImportedProfile(freshProfile()), true);
});

test('accepts a draft after the trigger and lighting change', () => {
  const draft = freshProfile();
  draft.trigger = { actuationMm: 0.5, enabled: false, pressMm: 0.1, releaseMm: 0.2 };
  draft.lighting = { mode: 'solid', color: '#ffffff', brightness: 10, speed: 90 };
  assert.equal(isImportedProfile(draft), true);
});

test('rejects unrelated or incomplete JSON', () => {
  for (const value of [null, {}, { hello: 'world' }, [], { trigger: { actuationMm: 1 } },
    { ...freshProfile(), lighting: { mode: 'nope' } }, { ...freshProfile(), response: 'Turbo' }]) {
    assert.equal(isImportedProfile(value), false, JSON.stringify(value));
  }
});
