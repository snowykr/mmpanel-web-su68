import test from 'node:test';
import assert from 'node:assert/strict';
import { focusableTab, tabForKey } from '../../web/src/tabsKeys.ts';

const options = [{ id: 'a' }, { id: 'b', disabled: true }, { id: 'c' }, { id: 'd', hidden: true }, { id: 'e' }];

test('arrows move to the next or previous enabled tab, wrapping; Home and End go to the ends', () => {
  assert.equal(tabForKey(options, 'a', 'ArrowRight'), 'c', 'skips the disabled tab');
  assert.equal(tabForKey(options, 'c', 'ArrowRight'), 'e', 'skips the hidden tab');
  assert.equal(tabForKey(options, 'e', 'ArrowRight'), 'a', 'wraps forward');
  assert.equal(tabForKey(options, 'a', 'ArrowLeft'), 'e', 'wraps backward');
  assert.equal(tabForKey(options, 'c', 'ArrowLeft'), 'a');
  assert.equal(tabForKey(options, 'c', 'Home'), 'a');
  assert.equal(tabForKey(options, 'a', 'End'), 'e');
  assert.equal(tabForKey(options, 'a', 'ArrowDown'), null, 'other keys do nothing');
  assert.equal(tabForKey(options, 'a', 'Enter'), null);
  assert.equal(tabForKey(options, 'a', 'ArrowRight', true), null, 'a disabled tablist does not move');
  assert.equal(tabForKey([{ id: 1 }, { id: 2 }, { id: 3 }], '2', 'ArrowRight'), 3, 'numeric ids');
});

test('roving tabIndex: the selected tab, or the first enabled one when the selection is not selectable', () => {
  assert.equal(focusableTab(options, 'c'), 'c');
  assert.equal(focusableTab(options, 'b'), 'a', 'a disabled selection');
  assert.equal(focusableTab(options, 'd'), 'a', 'a hidden selection');
  assert.equal(focusableTab(options, null), 'a');
  assert.equal(focusableTab(options, 'c', true), null, 'no tab is focusable in a disabled tablist');
});
