import assert from 'node:assert/strict';
import { test } from 'node:test';
import { magneticValueText, rtPairGivesWay, rtPairOther, RT_HEAD_RAW_FLOOR, RT_HEAD_RAW_MAX, RT_TRAVEL_RAW, travelMm, travelRaw } from '../../web/src/travelUnits.ts';

test('raw magnetic values are shown at the stock scale of 0.005 mm per unit', () => {
  assert.equal(travelMm(180), '0.900');
  assert.equal(travelMm(30), '0.150');
  assert.equal(travelMm(0), '0.000');
  assert.equal(travelMm(1), '0.005');
  // Values off the slider grid or beyond the travel are shown exactly.
  assert.equal(travelMm(185), '0.925');
  assert.equal(travelMm(1200), '6.000');
  assert.equal(travelMm(65535), '327.675');
});

test('typed millimetres map back to the raw value they display as', () => {
  for (const raw of [0, 1, 20, 30, 50, 180, 185, 800, 1200, 65535]) assert.equal(travelRaw(travelMm(raw)), raw);
  assert.equal(travelRaw('0.9'), 180);
  assert.equal(travelRaw(' 1.5 '), 300);
  // Between two raw units the nearer one is taken.
  assert.equal(travelRaw('0.902'), 180);
  assert.equal(travelRaw('0.903'), 181);
});

test('text that is not a value of the 16-bit field is refused', () => {
  for (const text of ['', '  ', 'abc', '-0.005', '327.68', 'Infinity', 'NaN']) assert.equal(travelRaw(text), null, text);
});

test('a typed value just outside a bound is refused, not rounded onto it', () => {
  // Without bounds: the 16-bit field.
  for (const text of ['-0.001', '-0.0000001', '-0.000000001', '-1e-12', '327.676']) assert.equal(travelRaw(text), null, text);
  assert.ok(Object.is(travelRaw('-0'), 0), 'minus zero is zero');
  // With a field's bounds (raw 10–400, as the actuation slider has).
  for (const text of ['0.049', '0.0499', '2.001', '2.0024', '0']) assert.equal(travelRaw(text, 10, 400), null, text);
  // The bounds themselves are allowed although 0.05 × 200 is not exactly 10 in binary.
  assert.equal(travelRaw('0.05', 10, 400), 10);
  assert.equal(travelRaw('2', 10, 400), 400);
  assert.equal(travelRaw('0.902', 10, 400), 180);
});

test('RT head and RT press share 3.400 mm of travel, as on the stock screen', () => {
  assert.equal(travelMm(RT_TRAVEL_RAW), '3.400');
  assert.equal(travelMm(RT_HEAD_RAW_MAX), '1.500');
  assert.deepEqual([rtPairOther('rtHead'), rtPairOther('rtPress')], ['rtPress', 'rtHead']);
  // The three points seen in MMPanel: press 3.400 turns the head off, head 1.500 leaves press
  // 1.900, and head 0.050 leaves press 3.350.
  assert.equal(rtPairGivesWay('rtPress', 680, 50), 0);
  assert.equal(rtPairGivesWay('rtHead', 300, 680), 380);
  assert.equal(rtPairGivesWay('rtHead', 10, 680), 670);
  // A pair that fits is left alone, the limit itself included.
  assert.equal(rtPairGivesWay('rtHead', 300, 30), null);
  assert.equal(rtPairGivesWay('rtHead', 300, 380), null);
  assert.equal(rtPairGivesWay('rtHead', 0, 680), null);
  // Never below zero, whatever is entered.
  assert.equal(rtPairGivesWay('rtPress', 700, 50), 0);
  // A stored head beyond its own range (written in debug mode) that has to give way to the press
  // lands on the head's top, not on a value above it; where the pair fits it is left alone.
  assert.equal(rtPairGivesWay('rtPress', 300, 400), RT_HEAD_RAW_MAX);
  assert.equal(rtPairGivesWay('rtPress', 100, 400), null);
  assert.equal(rtPairGivesWay('rtHead', 300, 700), 380);
  // A head that would land between off and its lowest value goes off.
  assert.equal(rtPairGivesWay('rtPress', 675, 50), 0);
  assert.equal(rtPairGivesWay('rtPress', 670, 50), RT_HEAD_RAW_FLOOR);
  // The head's zero reads as off, like the stock "OFF".
  assert.equal(magneticValueText('rtHead', 0), 'off');
  assert.equal(magneticValueText('rtHead', 50), '0.250 mm');
  assert.equal(magneticValueText('rtPress', 0), '0.000 mm');
});

test('a floor is checked on the entered value, before rounding', () => {
  // The RT head takes 0 (off) or 0.050 mm and above.
  assert.equal(travelRaw('0', 0, 300, RT_HEAD_RAW_FLOOR), 0);
  assert.equal(travelRaw('0.05', 0, 300, RT_HEAD_RAW_FLOOR), 10);
  assert.equal(travelRaw('0.055', 0, 300, RT_HEAD_RAW_FLOOR), 11);
  // 0.049 mm would round to raw 10 and 0.001 mm to raw 0: both are refused, like 0.020 mm.
  for (const text of ['0.049', '0.0499', '0.001', '0.0001', '0.02', '0.045']) assert.equal(travelRaw(text, 0, 300, RT_HEAD_RAW_FLOOR), null, text);
  // Without a floor the same texts round as before.
  assert.equal(travelRaw('0.049', 0, 300), 10);
  assert.equal(travelRaw('0.001', 0, 300), 0);
});
