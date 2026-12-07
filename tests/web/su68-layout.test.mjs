import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SU68_BOARD_PX, SU68_BOARD_UNITS, SU68_GAP_PX, SU68_KEY_HEIGHT_PX, SU68_PITCH_PX, SU68_ROW_PITCH_PX,
  su68KeyBox, su68Layout, su68LayoutRows,
} from '../../web/src/su68Layout.ts';
import { su68Labels, su68Matrix } from '../../web/src/su68Matrix.ts';

const unbound = ['2,12', '3,11', '4,3', '4,4', '4,6', '4,7', '4,8'];

test('the layout has the 68 stock keys at unique positions and no unbound position', () => {
  assert.equal(su68Layout.length, 68);
  const positions = su68Layout.map(({ row, column }) => `${row},${column}`);
  assert.equal(new Set(positions).size, 68);
  for (const position of unbound) assert.ok(!positions.includes(position), position);
  for (const { row, column } of su68Layout) {
    assert.ok(row >= 0 && row < 5 && column >= 0 && column < 15);
  }
  assert.equal(15 * 5 - unbound.length, 68);
});

test('the stock matrix labels are derived from the layout in row-major order', () => {
  assert.equal(su68Matrix.length, 68);
  assert.deepEqual(su68Matrix.map(({ row, column }) => [row, column]),
    [...su68Layout].sort((a, b) => a.row - b.row || a.column - b.column).map(({ row, column }) => [row, column]));
  assert.deepEqual(su68Labels[0], ['ESC', '1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '-', '=', 'BACK', '~']);
  assert.deepEqual(su68Labels[4], ['CTRL', 'WIN', 'ALT', null, null, 'SPACE', null, null, null, 'ALT', 'FN', 'CTRL', '←', '↓', '→']);
  assert.equal(su68Labels[1][14], 'DEL');
  assert.equal(su68Labels[2][14], 'PU');
  assert.equal(su68Labels[3][14], 'PD');
  for (const position of unbound) {
    const [row, column] = position.split(',').map(Number);
    assert.equal(su68Labels[row][column], null);
  }
});

test('each row is contiguous on the vendor pitch and fills the same 16u width', () => {
  assert.equal(su68LayoutRows.length, 5);
  for (const [row, keys] of su68LayoutRows.entries()) {
    assert.equal(keys[0].px.left, 0, `row ${row} starts at the left edge`);
    for (const [i, key] of keys.entries()) {
      assert.equal(key.row, row);
      assert.equal(key.px.top, row * SU68_ROW_PITCH_PX);
      assert.equal(key.px.height, SU68_KEY_HEIGHT_PX);
      if (i > 0) assert.ok(key.column > keys[i - 1].column, 'columns ascend');
      if (i > 0) assert.equal(key.px.left, keys[i - 1].px.left + keys[i - 1].px.width + SU68_GAP_PX, `${key.label} follows the previous key`);
    }
    const last = keys.at(-1);
    assert.equal(last.px.left + last.px.width, SU68_BOARD_PX.width, `row ${row} ends at the right edge`);
    const units = keys.reduce((sum, key) => sum + key.w, 0);
    assert.ok(Math.abs(units - SU68_BOARD_UNITS.width) < 1e-9, `row ${row} sums to ${units}u`);
  }
  assert.equal(SU68_BOARD_UNITS.width * SU68_PITCH_PX - SU68_GAP_PX, SU68_BOARD_PX.width);
  assert.equal(SU68_BOARD_UNITS.height * SU68_ROW_PITCH_PX - SU68_GAP_PX, SU68_BOARD_PX.height);
});

test('key widths match the vendor 65% layout', () => {
  const width = (row, column) => su68Layout.find(key => key.row === row && key.column === column).w;
  const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 0.1, `${actual} ≈ ${expected}`);
  assert.equal(width(0, 0), 1);
  assert.equal(width(0, 13), 2); // BACK
  near(width(1, 0), 1.5); // TAB
  near(width(1, 13), 1.5); // backslash
  near(width(2, 0), 1.75); // CAPS (vendor 1.81u)
  near(width(2, 13), 2.25); // ENTER (vendor 2.19u)
  near(width(3, 0), 2.25); // left SHIFT (vendor 2.33u, 97 px)
  near(width(3, 12), 1.75); // right SHIFT (vendor 1.67u, 69 px)
  for (const column of [0, 1, 2]) assert.equal(su68Layout.find(key => key.row === 4 && key.column === column).px.width, 55);
  assert.equal(su68Layout.find(key => key.row === 4 && key.column === 5).px.width, 253); // SPACE, about 5.95u
  for (const column of [9, 10, 11, 12, 13, 14]) assert.equal(width(4, column), 1);
});

test('key boxes are percentages of the board', () => {
  const space = su68Layout.find(key => key.label === 'SPACE');
  assert.deepEqual(su68KeyBox(space), {
    left: `${(174 / 685 * 100).toFixed(4)}%`, top: `${(164 / 202 * 100).toFixed(4)}%`,
    width: `${(253 / 685 * 100).toFixed(4)}%`, height: `${(38 / 202 * 100).toFixed(4)}%`,
  });
});
