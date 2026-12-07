import test from 'node:test';
import assert from 'node:assert/strict';
import { dropdownKey, edgeIndex, stepIndex, typeaheadIndex } from '../../web/src/dropdownKeys.ts';

const options = [
  { value: 0, label: 'Off' }, { value: 1, label: 'Mac', disabled: true }, { value: 2, label: 'Media' },
  { value: 3, label: 'Mouse' }, { value: 4, label: 'Macro' }, { value: 5, label: 'Lock', disabled: true },
];
const closed = { open: false, active: -1, selected: 2, searching: false };
const open = active => ({ open: true, active, selected: 2, searching: false });

test('a closed list never changes the value: keys only open it, at the chosen option', () => {
  for (const key of ['ArrowDown', 'ArrowUp', 'Enter', ' ']) assert.deepEqual(dropdownKey(key, closed, options), { kind: 'open', active: 2 }, key);
  assert.deepEqual(dropdownKey('Home', closed, options), { kind: 'open', active: 0 });
  assert.deepEqual(dropdownKey('End', closed, options), { kind: 'open', active: 4 }, 'End skips a disabled last option');
  assert.deepEqual(dropdownKey('m', closed, options), { kind: 'search', char: 'm' }, 'typing searches (and opens)');
  for (const key of ['Escape', 'Tab', 'PageDown', 'Shift']) assert.deepEqual(dropdownKey(key, closed, options), { kind: 'none' }, key);
  assert.deepEqual(dropdownKey('ArrowDown', { ...closed, selected: -1 }, options), { kind: 'open', active: 0 }, 'a value with no option opens at the first');
});

test('an open list moves without wrapping, skips disabled options, and chooses on Enter, Space, Tab and Alt+ArrowUp', () => {
  assert.deepEqual(dropdownKey('ArrowDown', open(0), options), { kind: 'move', active: 2 }, 'skips the disabled option');
  assert.deepEqual(dropdownKey('ArrowDown', open(4), options), { kind: 'move', active: 4 }, 'stays at the end');
  assert.deepEqual(dropdownKey('ArrowUp', open(0), options), { kind: 'move', active: 0 }, 'stays at the start');
  assert.deepEqual(dropdownKey('PageDown', open(0), options), { kind: 'move', active: 4 });
  assert.deepEqual(dropdownKey('PageUp', open(4), options), { kind: 'move', active: 0 });
  assert.deepEqual(dropdownKey('Home', open(4), options), { kind: 'move', active: 0 });
  assert.deepEqual(dropdownKey('End', open(0), options), { kind: 'move', active: 4 });
  for (const key of ['Enter', ' ', 'Tab']) assert.deepEqual(dropdownKey(key, open(3), options), { kind: 'choose', index: 3 }, key);
  assert.deepEqual(dropdownKey('ArrowUp', { ...open(3), altKey: true }, options), { kind: 'choose', index: 3 });
  assert.deepEqual(dropdownKey(' ', { ...open(3), searching: true }, options), { kind: 'search', char: ' ' }, 'a space inside a search is part of it');
  assert.deepEqual(dropdownKey('Escape', open(3), options), { kind: 'close' });
});

test('typeahead finds by label, cycles on a repeated letter and keeps a longer match', () => {
  assert.equal(typeaheadIndex(options, 'm', 0), 2, 'the next enabled option starting with m');
  assert.equal(typeaheadIndex(options, 'm', 2), 3, 'the same letter again moves on');
  assert.equal(typeaheadIndex(options, 'mm', 3), 4, 'mm cycles like m');
  assert.equal(typeaheadIndex(options, 'm', 4), 2, 'and wraps around');
  assert.equal(typeaheadIndex(options, 'mo', 2), 3);
  assert.equal(typeaheadIndex(options, 'ma', 4), 4, 'a longer search keeps the current match');
  assert.equal(typeaheadIndex(options, 'MO', -1), 3, 'case-insensitive');
  assert.equal(typeaheadIndex(options, 'lo', 0), -1, 'a disabled option is never found');
  assert.equal(typeaheadIndex(options, 'x', 0), -1);
});

test('edges and steps over only disabled options', () => {
  const none = [{ value: 0, label: 'A', disabled: true }];
  assert.equal(edgeIndex(none, 'first'), -1);
  assert.equal(edgeIndex(none, 'last'), -1);
  assert.equal(stepIndex(options, -1, 1), 0);
  assert.equal(stepIndex(options, -1, -1), 4);
  assert.equal(stepIndex(options, 0, 1, 2), 3);
});
