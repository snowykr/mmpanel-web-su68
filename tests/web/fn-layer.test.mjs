import test from 'node:test';
import assert from 'node:assert/strict';
import { fnCombo, fnEntryAt, fnListed, su68FnLayer } from '../../web/src/fnLayer.ts';
import { su68Layout } from '../../web/src/su68Layout.ts';

const labelAt = (row, column) => su68Layout.find(key => key.row === row && key.column === column)?.label;

// The Fn map is MMPanel's J2W68 home-screen legend (navigationview.baml, screenshots of 2026-12-05).
test('every Fn entry sits on a stock key, once, and never on Fn itself', () => {
  const seen = new Set();
  for (const entry of su68FnLayer) {
    const label = labelAt(entry.row, entry.column);
    assert.ok(label, `(${entry.row},${entry.column}) is a stock key`);
    assert.notEqual(label, 'FN');
    const at = `${entry.row},${entry.column}`;
    assert.ok(!seen.has(at), `${at} appears once`);
    seen.add(at);
  }
  assert.equal(su68FnLayer.length, 48);
});

test("MMPanel's board legends sit on the keys its screenshots show", () => {
  const legend = Object.fromEntries(su68FnLayer.map(entry => [labelAt(entry.row, entry.column), entry.label]));
  assert.deepEqual(['1', '2', '0', '-', '='].map(key => legend[key]), ['F1', 'F2', 'F10', 'F11', 'F12']);
  assert.equal(legend.ESC, '3x Bri');
  assert.equal(legend.BACK, 'Calc');
  assert.equal(legend.TAB, 'Back On/Off');
  assert.deepEqual([legend.Q, legend.A], ['', ''], 'MMPanel lists Q and A but shows no legend on them');
  // MMPanel's board draws RST on I, but its list says O and Fn + O was measured as the factory reset.
  assert.equal(legend.O, 'RST');
  assert.equal(legend.I, undefined);
  assert.deepEqual(['P', '[', ']', '\\', 'DEL'].map(key => legend[key]), ['Print', 'Slk', 'Pause', 'Enter On/Off', 'Mute']);
  assert.deepEqual(['CAPS', 'F', 'G', 'H', 'J', 'K', 'L', ';', "'", 'ENTER', 'PU'].map(key => legend[key]),
    ['Under On/Off', 'Pair', 'RT 1', 'RT 2', 'RT 3', 'RT Fix', 'Insert', 'Home', 'PgUp', 'Single RGB On/Off', 'Vol+']);
  assert.deepEqual(['V', 'B', 'N', 'M', ',', '.', '/', '↑', 'PD'].map(key => legend[key]),
    ['Layer1', 'Layer2', 'Layer3', 'MAC', 'Del', 'End', 'PgDn', 'Bright+', 'Vol-']);
  assert.deepEqual(['WIN', 'SPACE', '←', '↓', '→'].map(key => legend[key]), ['WIN Lock', 'Play / Pause', 'Prev', 'Bright-', 'Next']);
});

test("the list follows MMPanel's three columns and names", () => {
  const columns = fnListed(labelAt).map(column => column.map(entry => `${fnCombo(entry, labelAt(entry.row, entry.column))} = ${entry.name ?? entry.label}`));
  assert.deepEqual(columns, [
    ['Fn + Tab = Back On/Off', 'Fn + Q = Switch light mode', 'Fn + Caps = Under On/Off', 'Fn + A = Switch Under light',
      'Fn + \\ = Enter On/Off', 'Fn + Enter = Single RGB On/Off', 'Fn + ↑ = Bright+', 'Fn + ↓ = Bright-', 'Fn + ← = Prev', 'Fn + → = Next'],
    ['Fn + O = RST', 'Fn + Space = Play / Pause', 'Fn + Back = Calc', 'Fn + PD = Vol-', 'Fn + PU = Vol+', 'Fn + DEL = Mute', 'Fn + Esc = 3x Bright'],
    ['Fn + G = RT 1', 'Fn + H = RT 2', 'Fn + J = RT 3', 'Fn + K = RT Fix', 'Fn + Right Alt + V = Layer1', 'Fn + Right Alt + B = Layer2',
      'Fn + Right Alt + N = Layer3', 'Fn + Right Alt + M = MAC', 'Fn + WIN = WIN Lock'],
  ]);
});

test('only the measured combos are marked tested, and only Fn + O warns', () => {
  const tested = su68FnLayer.filter(entry => entry.measured).map(entry => fnCombo(entry, labelAt(entry.row, entry.column)));
  assert.deepEqual(tested, ['Fn + O', 'Fn + Right Alt + V', 'Fn + Right Alt + B', 'Fn + Right Alt + N', 'Fn + Right Alt + M']);
  assert.deepEqual(su68FnLayer.filter(entry => entry.warning).map(entry => entry.label), ['RST']);
  assert.equal(fnEntryAt(4, 10), undefined, 'Fn has no entry');
});
