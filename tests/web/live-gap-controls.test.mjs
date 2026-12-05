import test from 'node:test';
import assert from 'node:assert/strict';
import { bases } from '../fixtures/j2w68-hardware.mjs';
import { createFakeSu68 } from '../fixtures/fake-su68-hid.mjs';
import {
  applyOwnedSu68Edit, readOwnedSu68Scene, readOwnedSu68Session, resetOwnedSu68MagneticRecord, writeOwnedSu68,
} from '../../web/src/liveReadSession.ts';
import {
  adoptSnapshot, afterMagneticEdit, backlightModeOnlyPresets, backlightPresetModes, emptyLiveState, mixCircleModeOnlyModes,
  offeredMixCircleModes, shownBacklightPreset, shownMixCircleMode, unsavedFamilyOf, writeBase,
} from '../../web/src/liveState.ts';
import { J2W68_LIGHT_CFG_FIELDS, J2W68_MB_MODE } from '../../protocol/j2w68_protocol.ts';
import { j2w68WriteTarget, predictJ2w68Write } from '../../protocol/j2w68_transaction.ts';

// The controls of todo.md group A that the transaction already supported:
// MixCircle modes 0/14/15, backlight presets NONE/Associate/DARK, raw LIGHT_CFG
// switch values, AirRate 2/3 and the magnetic single reset. Each is checked for
// its exact frame and its exact predicted after-image on the simulated keyboard
// (tests/fixtures/fake-su68-hid.mjs, modelled on the cited captures).

const unhex = text => Uint8Array.from(Buffer.from(text, 'hex'));
const hex = bytes => Buffer.from(bytes).toString('hex');
const signal = () => AbortSignal.timeout(30_000);
const SPACE = (4 * 15 + 5) * 14;

function mcPage(mode) {
  const page = new Uint8Array(106);
  page[0] = mode;
  for (let k = 0; k < 13; k++) page.set([1, 0x11 * (k + 1), 0x22, 0x33, 20, 0, 0, 0], 2 + 8 * k);
  return page;
}

function rig(options = {}) {
  const fake = createFakeSu68({
    pages: {
      0x01: bases.devInit, 0x19: bases.magBank, 0x1a: bases.magBank, 0x1b: bases.magBank,
      0x06: bases.mb, 0x11: bases.lightCfg, 0x09: mcPage(3), 0x0f: bases.g24,
    },
  }, options);
  const hid = Object.assign(new EventTarget(), {
    getDevices: async () => [fake.device],
    requestDevice: async () => { throw new Error('No chooser in tests'); },
  });
  return { fake, hid };
}

test('magnetic single reset: 08 31 02 on an inactive bank, verified as the firmware default record (claude-m-subcommands)', async () => {
  const { fake, hid } = rig();
  const snapshot = await readOwnedSu68Session(hid, signal(), undefined, { bank: 3 });
  assert.equal(snapshot.activeMagneticLayer, 0, 'M1 is active, as in the capture');
  // The measured case: the factory record (RT off, 50/30/30/180/30/0); only rt_on changes.
  const { result, snapshot: next, original } = await resetOwnedSu68MagneticRecord(hid, snapshot, 4, 5, signal());
  assert.equal(result.outcome, 'applied');
  assert.equal(result.persistence, 'ram');
  assert.deepEqual(fake.log.writes, ['0831020204050000000000000000000000000000']);
  assert.deepEqual(result.statuses.map(s => s.kind), ['mag-receipt']);
  assert.equal(hex(next.rawBank.subarray(SPACE, SPACE + 14)), '010032001e001e00b4001e000000');
  assert.deepEqual([...next.rawBank].flatMap((b, i) => b === snapshot.rawBank[i] ? [] : [i]), [SPACE]);
  assert.equal(original.rtFlag, 0);
  assert.equal(fake.device.opened, false);

  // The UI keeps the record before the reset so "Restore previous record" writes it back (type 1).
  const state = afterMagneticEdit(adoptSnapshot(emptyLiveState, snapshot), { result, snapshot: next, original }, 3, 'M3 reset', false);
  assert.deepEqual(state.state.unsaved.map(entry => entry.family), ['m3']);
  assert.deepEqual(state.state.previous.record, original);
  const restored = await applyOwnedSu68Edit(hid, next, original, signal());
  assert.equal(restored.result.outcome, 'applied');
  assert.equal(fake.log.writes[1], '0831010204050032001e001e00b4001e00000000');
  assert.deepEqual(restored.snapshot.rawBank, snapshot.rawBank);
});

test('magnetic single reset on an edited record predicts all seven default fields; a firmware that keeps them is unconfirmed', async () => {
  const { fake, hid } = rig();
  const snapshot = await readOwnedSu68Session(hid, signal(), undefined, { bank: 2 });
  const space = snapshot.records.find(r => r.row === 4 && r.column === 5);
  const edited = (await applyOwnedSu68Edit(hid, snapshot, { ...space, rtHead: 60, fixedPress: 190, fixedDead: 5 }, signal())).snapshot;
  const reset = await resetOwnedSu68MagneticRecord(hid, edited, 4, 5, signal());
  assert.equal(reset.result.outcome, 'applied');
  assert.equal(fake.log.writes[1], '0831020104050000000000000000000000000000', 'byte 3 selects M2');
  assert.equal(hex(reset.snapshot.rawBank.subarray(SPACE, SPACE + 14)), '010032001e001e00b4001e000000');

  // If the firmware set only rt_on on such a record (not measured), the exact readback catches it.
  const other = rig({ onWrite(logical, f) {
    if (logical[1] !== 0x31 || logical[2] !== 0x02) return undefined;
    f.pages[0x1a][SPACE] = 1;
    return [f.status([1, 0xc9], [12, 0xff])];
  } });
  const base = await readOwnedSu68Session(other.hid, signal(), undefined, { bank: 2 });
  const spaceB = base.records.find(r => r.row === 4 && r.column === 5);
  const editedB = (await applyOwnedSu68Edit(other.hid, base, { ...spaceB, fixedPress: 190 }, signal())).snapshot;
  const unconfirmed = await resetOwnedSu68MagneticRecord(other.hid, editedB, 4, 5, signal());
  assert.equal(unconfirmed.result.outcome, 'unconfirmed');
  assert.equal(unconfirmed.snapshot, null);
  assert.equal(other.fake.log.writes.length, 2, 'one reset frame, never retried');
});

test('magnetic single reset: refusals before any frame, unchanged on a default record, bank family and base', async () => {
  const { fake, hid } = rig();
  assert.throws(() => j2w68WriteTarget({ kind: 'mag-reset', bank: 0, row: 2, col: 12 }), /stock-labelled/);
  assert.throws(() => j2w68WriteTarget({ kind: 'mag-reset', bank: 3, row: 4, col: 5 }), RangeError);
  assert.deepEqual(j2w68WriteTarget({ kind: 'mag-reset', bank: 1, row: 4, col: 5 }), { target: 'm2', reads: ['dev', 'm1', 'm2', 'm3'] });
  assert.equal(unsavedFamilyOf({ kind: 'mag-reset', bank: 2, row: 4, col: 5 }), 'm3');

  const snapshot = await readOwnedSu68Session(hid, signal(), undefined, { bank: 1 });
  const state = adoptSnapshot(emptyLiveState, snapshot);
  assert.equal(writeBase(state, { kind: 'mag-reset', bank: 0, row: 4, col: 5 }, 'm1'), snapshot.rawBank, 'the shown snapshot bank is the base');
  // A reserved byte other than 0 was not measured: refused without a frame.
  const odd = Uint8Array.from(snapshot.rawBank);
  odd[SPACE + 1] = 1;
  const scene = { images: { m1: odd, m2: snapshot.rawBank, m3: snapshot.rawBank, dev: snapshot.configuration }, bankTokens: {} };
  assert.throws(() => predictJ2w68Write({ kind: 'mag-reset', bank: 0, row: 4, col: 5 }, scene), /reserved byte/);
  // A record already at the default: nothing to send.
  const first = await resetOwnedSu68MagneticRecord(hid, snapshot, 0, 0, signal());
  assert.equal(first.result.outcome, 'applied');
  const again = await resetOwnedSu68MagneticRecord(hid, first.snapshot, 0, 0, signal());
  assert.equal(again.result.outcome, 'unchanged');
  assert.equal(fake.log.writes.length, 1);
});

test('MixCircle modes 0, 14 and 15: offered, mode byte only (claude-x-gaps2)', async () => {
  assert.deepEqual(mixCircleModeOnlyModes, [0, 14, 15]);
  assert.deepEqual(offeredMixCircleModes, [3, 4, 5, 6, 1, 2, 7, 8, 9, 10, 11, 12, 13, 0, 14, 15]);
  const { fake, hid } = rig();
  let scene = await readOwnedSu68Scene(hid, signal(), ['light', 'mb', 'mc']);
  assert.equal(shownMixCircleMode(null, scene.images.mc), 3);
  for (const mode of [0, 14, 15]) {
    const before = scene.images.mc;
    const result = await writeOwnedSu68(hid, signal(), { kind: 'mc', mode, patch: {} }, before, scene);
    assert.equal(result.outcome, 'applied', `mode ${mode}`);
    assert.equal(fake.log.writes.at(-1), `080b00${mode.toString(16).padStart(2, '0')}`.padEnd(40, '0'));
    assert.deepEqual([...result.after.images.mc].flatMap((b, i) => b === before[i] ? [] : [i]), [0], 'only page 0x09 byte 0');
    assert.equal(result.after.images.mc[0], mode);
    assert.deepEqual(result.after.images.light, scene.images.light);
    scene = result.after;
    // The select now shows the device's mode instead of falling back to breath.
    assert.equal(shownMixCircleMode(null, scene.images.mc), mode);
  }
});

test('backlight presets NONE (0), Associate (13) and DARK (254): offered, active preset byte only (claude-x-gaps)', async () => {
  assert.deepEqual(backlightModeOnlyPresets, [J2W68_MB_MODE.NONE, J2W68_MB_MODE.ASSOCIATE, J2W68_MB_MODE.DARK]);
  for (const mode of backlightModeOnlyPresets) assert.ok(backlightPresetModes.includes(mode));
  const { fake, hid } = rig();
  let scene = await readOwnedSu68Scene(hid, signal(), ['light', 'mb']);
  for (const mode of [254, 13, 0]) {
    const before = scene.images.mb;
    const result = await writeOwnedSu68(hid, signal(), { kind: 'mb', mode, patch: {} }, before, scene);
    assert.equal(result.outcome, 'applied', `preset ${mode}`);
    assert.equal(fake.log.writes.at(-1), `0805${mode.toString(16).padStart(2, '0')}`.padEnd(40, '0'));
    assert.deepEqual([...result.after.images.mb].flatMap((b, i) => b === before[i] ? [] : [i]), [0]);
    assert.equal(result.after.images.mb[0], mode);
    scene = result.after;
    assert.equal(shownBacklightPreset(null, scene.images.mb), mode, 'the select shows the device preset');
  }
});

test('LIGHT_CFG switch fields take a raw value behind the explicit control: 2 is stored as sent (claude-x-gaps)', async () => {
  const { fake, hid } = rig();
  const scene = await readOwnedSu68Scene(hid, signal(), ['light', 'mb']);
  for (const field of ['enterUnify', 'topActived']) {
    const index = J2W68_LIGHT_CFG_FIELDS.indexOf(field);
    const before = fake.pages[0x11].slice();
    const result = await writeOwnedSu68(hid, signal(), { kind: 'light', field, value: 2 }, before, scene);
    assert.equal(result.outcome, 'applied', field);
    const expected = Uint8Array.from(before);
    expected[index] = 2;
    assert.deepEqual(result.after.images.light, expected);
    assert.equal(fake.log.writes.at(-1), `0811${hex(expected)}`);
  }
  assert.throws(() => j2w68WriteTarget({ kind: 'light', field: 'enterUnify', value: 256 }), RangeError);
});

test('AirRate 2 and 3: self-saving, stored as sent (claude-airrate-02/03)', async () => {
  const { fake, hid } = rig();
  let scene = await readOwnedSu68Scene(hid, signal(), ['dev', 'g24']);
  for (const speed of [2, 3]) {
    const result = await writeOwnedSu68(hid, signal(), { kind: 'g24', speed }, scene.images.g24, scene);
    assert.equal(result.outcome, 'applied');
    assert.equal(result.persistence, 'self-saved');
    assert.equal(fake.log.writes.at(-1), `080f0${speed}`.padEnd(40, '0'));
    assert.equal(result.after.images.g24[0], speed);
    scene = result.after;
  }
  assert.equal(unsavedFamilyOf({ kind: 'g24', speed: 2 }), null);
});
