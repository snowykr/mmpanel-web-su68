import test from 'node:test';
import assert from 'node:assert/strict';
import { bases, cases, programmingTokens } from '../fixtures/j2w68-hardware.mjs';
import { createFakeSu68 } from '../fixtures/fake-su68-hid.mjs';
import { j2w68Crc32 } from '../../protocol/j2w68_expect.ts';
import {
  J2w68FirmwareError, J2w68StaleError, readJ2w68ImagesOnOpenHidDevice, runJ2w68MagBatchOnOpenHidDevice, runJ2w68SaveOnOpenHidDevice,
  runJ2w68WriteOnOpenHidDevice, runJ2w68WritesOnOpenHidDevice,
} from '../../protocol/j2w68_transaction.ts';

const unhex = text => Uint8Array.from(Buffer.from(text, 'hex'));
const hex = bytes => Buffer.from(bytes).toString('hex');
const pad = text => text.padEnd(40, '0');
const byName = name => {
  const found = cases.find(c => c.name === name);
  assert.ok(found, `fixture ${name}`);
  return found;
};
const withPatch = (base, patch) => {
  const bytes = typeof base === 'string' ? unhex(base) : Uint8Array.from(base);
  for (const [offset, value] of patch) bytes[offset] = value;
  return bytes;
};
const programming = token => withPatch(bases.programming, [...unhex(token)].map((value, i) => [i, value]));
// claude-k-auxlight-20261122t194020z page 0x09.
const mcPage = '030000ff00ff70170000000000001027000000000000b80b000000000000c409000000000000d4300000000000008813000000ff00ff0000000000ff00ffe803000000ff00ff8813000000ff00ff8813000000ff00ffc409000000ff00ff9411000000ff00ffb0040000';

const selectorOf = { page02: 0x02, page04: 0x04, page13: 0x13, page06: 0x06, page11: 0x11, devInit: 0x01, page0f: 0x0f, page0d: 0x0d };
const keyReceipt = id => { const r = new Uint8Array(20); r[1] = id; r[14] = 0xff; return r; };

// Fixture-driven firmware: a frame that equals a measured frame replaces the
// image with the measured after-image; others fall through to the fake's model.
function fixtureWrites(names, extra) {
  return (logical, fake) => {
    const c = names.map(byName).find(candidate => candidate.frames.length === 1 && candidate.frames[0] === hex(logical));
    if (!c) return extra?.(logical, fake);
    const selector = selectorOf[c.image];
    const before = withPatch(bases[c.base], c.beforePatch);
    if (c.base === 'programming') before.set(fake.pages[selector].subarray(0, 4), 0);
    assert.deepEqual(fake.pages[selector], before, `${c.name}: fake state is the measured preimage`);
    const after = withPatch(bases[c.base], c.afterPatch);
    if (c.base === 'programming') after.set(fake.pages[selector].subarray(0, 4), 0);
    fake.pages[selector].set(after);
    const result = extra?.(logical, fake);
    if (result !== undefined) return result;
    return c.base === 'programming' ? [keyReceipt([0xc1, 0xc2, 0xc8][fake.pages[0x01][2]])] : [];
  };
}

async function device({ dev = bases.devInit, ...pages } = {}, options = {}) {
  const fake = createFakeSu68({
    pages: {
      0x01: dev, 0x19: bases.magBank, 0x1a: bases.magBank, 0x1b: bases.magBank,
      0x02: programming(programmingTokens['02']), 0x04: programming(programmingTokens['04']),
      0x13: programming(programmingTokens['13']), 0x06: bases.mb, 0x11: bases.lightCfg, 0x0d: bases.combo,
      0x0f: bases.g24, 0x09: mcPage, ...pages,
    },
    bankTokens: [0xdac516f4, 0x2f8071f0, 0x33333333],
  }, options);
  await fake.device.open();
  return fake;
}

const fast = { receiptTimeoutMs: 20, settleMs: 5, saveEndTimeoutMs: 40 };
const write = (fake, request, base, extra = {}) =>
  runJ2w68WriteOnOpenHidDevice(fake.device, request, base, { signal: AbortSignal.timeout(30_000), ...fast, ...extra });
const save = (fake, request, base, extra = {}) =>
  runJ2w68SaveOnOpenHidDevice(fake.device, request, base, { signal: AbortSignal.timeout(30_000), ...fast, ...extra });
const devWith = (index, value) => withPatch(bases.devInit, [[index, value]]);

test('magnetic: an M3 record is written from active M1 and verified against all three banks and DEV_INIT', async () => {
  const fake = await device();
  const result = await write(fake, { kind: 'mag', bank: 2, row: 4, col: 5, patch: { fixDownValue: 190 } }, unhex(bases.magBank));
  const c = byName('mag inactive M3 fix_down 190');
  assert.equal(result.outcome, 'applied');
  assert.equal(result.persistence, 'ram');
  assert.equal(result.framesSent, 1);
  assert.equal(hex(result.frame), c.frames[0]);
  assert.deepEqual(fake.log.writes, c.frames);
  assert.equal(result.receipt, 'present');
  assert.deepEqual(result.statuses.map(s => s.kind), ['mag-receipt']);
  assert.deepEqual(fake.pages[0x1b], withPatch(bases.magBank, c.afterPatch));
  assert.deepEqual(result.after.images.m3, withPatch(bases.magBank, c.afterPatch));
  assert.deepEqual(result.after.images.m1, unhex(bases.magBank));
  assert.deepEqual(Object.keys(result.after.images).sort(), ['dev', 'm1', 'm2', 'm3']);
});

test('magnetic: a collateral byte in another bank makes the write unconfirmed after exactly one frame', async () => {
  const fake = await device({}, {
    onWrite(logical, f) {
      if (logical[1] !== 0x31) return undefined;
      f.pages[0x19][5] ^= 1; // M1 changes too
      return undefined;
    },
  });
  // The fake model still applies the M3 record; onWrite returning undefined falls through to it.
  const result = await write(fake, { kind: 'mag', bank: 2, row: 4, col: 5, patch: { fixDownValue: 190 } }, unhex(bases.magBank));
  assert.equal(result.outcome, 'unconfirmed');
  assert.equal(result.persistence, null);
  assert.equal(result.framesSent, 1);
  assert.equal(fake.log.writes.length, 1);
  assert.match(result.problems.join(' '), /m1 image changed/);
});

test('magnetic: an implausible status class or a missing readback is unconfirmed, never retried', async () => {
  const wrongClass = await device({}, { onWrite: (logical, f) => { f.pages[0x1b][918] = 190; return [f.saveEnd()]; } });
  const a = await write(wrongClass, { kind: 'mag', bank: 2, row: 4, col: 5, patch: { fixDownValue: 190 } }, unhex(bases.magBank));
  assert.equal(a.outcome, 'unconfirmed');
  assert.match(a.problems.join(' '), /Unexpected status frame class: save-end/);
  assert.equal(wrongClass.log.writes.length, 1);

  const silent = await device({}, { onWrite: () => [] });
  const b = await write(silent, { kind: 'mag', bank: 2, row: 4, col: 5, patch: { fixDownValue: 190 } }, unhex(bases.magBank));
  assert.equal(b.outcome, 'unconfirmed', 'nothing landed');
  assert.equal(b.receipt, 'missing');
  assert.equal(silent.log.writes.length, 1);
});

test('stale base snapshot: no frame is sent', async () => {
  const fake = await device();
  const stale = withPatch(bases.magBank, [[918, 200]]);
  await assert.rejects(write(fake, { kind: 'mag', bank: 2, row: 4, col: 5, patch: { fixDownValue: 190 } }, stale), J2w68StaleError);
  const page = programming(programmingTokens['02']);
  page[0] ^= 1; // a different token is a different image
  await assert.rejects(write(fake, { kind: 'key-reset', layer: 0, row: 2, col: 1 }, page), J2w68StaleError);
  await assert.rejects(write(fake, { kind: 'key-reset', layer: 1, row: 2, col: 1 }, programming(programmingTokens['04'])),
    J2w68StaleError, 'layer 2 is not active');
  assert.deepEqual(fake.log.writes, []);
});

test('Programming: remap and single reset of a non-zero row on the active layer verify the complete page', async () => {
  const fake = await device({}, { onWrite: fixtureWrites(['key remap layer 1', 'key reset layer 1']) });
  const start = programming(programmingTokens['02']);
  const remap = await write(fake, { kind: 'key-remap', layer: 0, row: 2, col: 1, desRow: 4, desCol: 5 }, start);
  assert.equal(remap.outcome, 'applied');
  assert.equal(hex(remap.frame), byName('key remap layer 1').frames[0]);
  assert.deepEqual(remap.statuses.map(s => s.kind), ['key-receipt']);
  assert.deepEqual(Object.keys(remap.after.images).sort(), ['dev', 'p1']);
  const reset = await write(fake, { kind: 'key-reset', layer: 0, row: 2, col: 1 }, remap.after.images.p1);
  assert.equal(reset.outcome, 'applied');
  assert.equal(hex(reset.frame), byName('key reset layer 1').frames[0]);
  assert.deepEqual(reset.after.images.p1, start);
  assert.equal(fake.log.writes.length, 2);
  // Resetting a default record needs no frame.
  const noop = await write(fake, { kind: 'key-reset', layer: 0, row: 2, col: 1 }, start);
  assert.equal(noop.outcome, 'unchanged');
  assert.equal(fake.log.writes.length, 2);
});

test('Programming: remap and reset on layer 2 carry KEY_MEM 1 and the layer-2 page', async () => {
  const fake = await device({ dev: devWith(2, 1) }, { onWrite: fixtureWrites(['key remap layer 2', 'key reset layer 2']) });
  const page = programming(programmingTokens['04']);
  const remap = await write(fake, { kind: 'key-remap', layer: 1, row: 2, col: 1, desRow: 4, desCol: 5 }, page);
  assert.equal(remap.outcome, 'applied');
  assert.equal(hex(remap.frame), byName('key remap layer 2').frames[0]);
  const reset = await write(fake, { kind: 'key-reset', layer: 1, row: 2, col: 1 }, remap.after.images.p2);
  assert.equal(reset.outcome, 'applied');
  assert.deepEqual(reset.after.images.p2, page);
});

test('Programming: DKS on layer 3 stores the pair and interval; a remap over it replaces it (claude-x-keyover)', async () => {
  const fake = await device({ dev: devWith(2, 2) }, { onWrite: fixtureWrites(['key dks layer 3']) });
  const page = programming(programmingTokens['13']);
  const dks = await write(fake, { kind: 'key-dks', layer: 2, row: 0, col: 5, desRow: 4, desCol: 2, interval: 20 }, page);
  assert.equal(dks.outcome, 'applied');
  assert.equal(hex(dks.frame), byName('key dks layer 3').frames[0]);
  const record = 8 + 64 * 5;
  assert.deepEqual([dks.after.images.p3[record], dks.after.images.p3[record + 53], dks.after.images.p3[record + 54]], [4, 4, 2]);
  const remap = await write(fake, { kind: 'key-remap', layer: 2, row: 0, col: 5, desRow: 3, desCol: 1 }, dks.after.images.p3);
  assert.equal(remap.outcome, 'applied');
  const p3 = remap.after.images.p3;
  assert.deepEqual([p3[record], p3[record + 9], p3[record + 10], p3[record + 17], p3[record + 53], p3[record + 54]], [0, 3, 1, 1, 1, 5],
    'the DKS pair returns to its default (1,5); the remap target and mod mode are stored');
  // A record with a field no write sets is still refused before sending.
  const locked = Uint8Array.from(p3);
  locked[record + 1] = 1;
  fake.pages[0x13].set(locked);
  await assert.rejects(write(fake, { kind: 'key-fn', layer: 2, row: 0, col: 5, layerNum: 2 }, locked), /locked.*unlock it first/);
  assert.equal(fake.log.writes.length, 2);
});

test('Programming: FN and MEDIA writes are verified against the measured record fields', async () => {
  const onWrite = (logical, f) => {
    if (logical[1] !== 0x03) return undefined;
    const page = f.pages[0x02];
    const o = 8 + 64 * (logical[6] * 15 + logical[7]);
    if (logical[8] === 3) { page[o] = 3; page[o + 4] = logical[9]; }
    if (logical[8] === 2) { page[o] = 2; page[o + 2] = logical[9]; page[o + 3] = logical[10]; }
    return [keyReceipt(0xc1)];
  };
  const fake = await device({}, { onWrite });
  const page = programming(programmingTokens['02']);
  const fn = await write(fake, { kind: 'key-fn', layer: 0, row: 0, col: 7, layerNum: 2 }, page);
  assert.equal(fn.outcome, 'applied');
  assert.equal(hex(fn.frame), pad('08030100000000070302'));
  const fake2 = await device({}, { onWrite });
  const media = await write(fake2, { kind: 'key-media', layer: 0, row: 0, col: 7, index: 3, data: 0xe9 }, page);
  assert.equal(media.outcome, 'applied');
  assert.equal(hex(media.frame), pad('080301000000000702' + '03e900'));
});

test('LIGHT_CFG: one field is built from the fresh page and verified with page 0x06 unchanged', async () => {
  const fake = await device();
  const result = await write(fake, { kind: 'light', field: 'baoheR', value: 0xde }, unhex(bases.lightCfg));
  const c = byName('light_cfg byte 0');
  assert.equal(result.outcome, 'applied');
  assert.equal(result.persistence, 'ram');
  assert.equal(hex(result.frame), c.frames[0]);
  assert.equal(result.receipt, 'not-expected');
  assert.deepEqual(result.after.images.light, withPatch(bases.lightCfg, c.afterPatch));
  assert.deepEqual(result.after.images.mb, unhex(bases.mb));
});

test('MB: a preset frame with not-stored field values changes only the stored fields', async () => {
  const fake = await device({}, { onWrite: fixtureWrites(['mb set 2']) });
  const c = byName('mb set 2');
  const result = await write(fake, {
    kind: 'mb', mode: 2, patch: { dir: 1, speed1: 0x0101, speed2: 0x0203, isCustomRgb: 0, r: 0x12, g: 0x34, b: 0x56 },
  }, unhex(bases.mb));
  assert.equal(result.outcome, 'applied');
  assert.equal(hex(result.frame), c.frames[0]);
  assert.deepEqual(result.after.images.mb, withPatch(bases.mb, c.afterPatch));
  // Patching only not-stored fields of the active preset would change no stored byte: nothing is sent.
  const fake2 = await device();
  const noop = await write(fake2, { kind: 'mb', mode: 2, patch: { speed1: 5 } }, unhex(bases.mb));
  assert.equal(noop.outcome, 'unchanged');
  assert.deepEqual(fake2.log.writes, []);
});

test('MB EQ is always sent and verified only on its readable configuration bytes', async () => {
  const fake = await device({}, { onWrite: fixtureWrites(['mb eq distinctive gains']) });
  const result = await write(fake, {
    kind: 'mb-eq', mode: 2, backMode: 5, backSpeed: 0x01f4, specStyle: 1, mainGain: 0x47, specGains: [1, 2, 3, 4, 5, 6],
  }, unhex(bases.mb));
  assert.equal(result.outcome, 'applied', 'the switch to EQ is readable on page 0x06[0]');
  assert.equal(hex(result.frame), byName('mb eq distinctive gains').frames[0]);
});

test('MB EQ with no readable change is "sent, not verifiable", never applied', async () => {
  // EQ already active with the same configuration: only the unreadable gains differ.
  const page = withPatch(bases.mb, [[0, 1]]);
  const fake = await device({ 0x06: page }, { onWrite: fixtureWrites(['mb eq default gains']) });
  const result = await write(fake, {
    kind: 'mb-eq', mode: 2, backMode: 5, backSpeed: 0x01f4, specStyle: 1, mainGain: 0x46, specGains: [0, 0, 0, 0, 0, 0],
  }, page);
  assert.equal(result.outcome, 'sent-unverifiable');
  assert.equal(result.framesSent, 1);
  assert.equal(hex(result.frame), byName('mb eq default gains').frames[0]);
  assert.deepEqual(result.after.images.mb, page);
});

test('MC: a measured MixCircle mode is verified on page 0x09', async () => {
  const onWrite = (logical, f) => {
    if (logical[1] !== 0x0b) return undefined;
    f.pages[0x09].set(withPatch(mcPage, [[2, 1], [3, 18], [4, 52], [5, 86], [6, 113], [7, 24]]));
    return [];
  };
  const fake = await device({}, { onWrite });
  const result = await write(fake, { kind: 'mc', mode: 3, patch: { isCustomRgb: 1, r: 0x12, g: 0x34, b: 0x56, speed1: 6257, speed2: 0x0203 } }, unhex(mcPage));
  assert.equal(result.outcome, 'applied');
  assert.equal(hex(result.frame), '080b000371180302011234560000000000000000');
  await assert.rejects(write(fake, { kind: 'mc', mode: 16, patch: { speed1: 1 } }, result.after.images.mc), /Not a J2W68 MixCircle mode/);
});

test('DEV: one field from the fresh DEV_INIT; forbidden fields are refused before any I/O', async () => {
  const fake = await device();
  const result = await write(fake, { kind: 'dev', field: 'isWinLock', value: 1 }, unhex(bases.devInit));
  assert.equal(result.outcome, 'applied');
  assert.equal(result.persistence, 'ram');
  assert.equal(hex(result.frame), '0802050000010101010a01370000010000000000');
  assert.deepEqual(result.after.images.dev, devWith(5, 1));
  for (const field of ['devMode', 'transMode', 'pfmMode', 'fpsEnhance', 'reserved']) {
    await assert.rejects(write(fake, { kind: 'dev', field, value: 0 }, result.after.images.dev), RangeError, field);
  }
  await assert.rejects(write(fake, { kind: 'dev', field: 'isWinLock', value: 2 }, result.after.images.dev), RangeError);
  assert.equal(fake.log.writes.length, 1);
  assert.equal(fake.log.requests.length, 2, 'refused requests read nothing');
});

test('DEV: key_layer 3 (the Mac layer, Fn + RAlt + M) is one verified DEV write; 4 is refused before any I/O', async () => {
  const fake = await device();
  const result = await write(fake, { kind: 'dev', field: 'keyLayer', value: 3 }, unhex(bases.devInit));
  assert.equal(result.outcome, 'applied');
  assert.equal(hex(result.frame), '0802050003010100010a01370000010000000000');
  assert.deepEqual(result.after.images.dev, devWith(2, 3));
  await assert.rejects(write(fake, { kind: 'dev', field: 'keyLayer', value: 4 }, result.after.images.dev), RangeError);
  // KEY writes are refused while the Mac layer is active: no Programming page belongs to it.
  await assert.rejects(write(fake, { kind: 'key-reset', layer: 0, row: 2, col: 1 }, fake.pages[0x02].slice()), J2w68StaleError);
  assert.equal(fake.log.writes.length, 1);
});

test('DEV: magnetic bank activation checks all three banks and only DEV_INIT[11] may change', async () => {
  const fake = await device();
  const result = await write(fake, { kind: 'dev', field: 'magCfgLayer', value: 2 }, unhex(bases.devInit));
  assert.equal(result.outcome, 'applied');
  assert.equal(hex(result.frame), byName('dev magnetic layer M3').frames[0]);
  assert.deepEqual(Object.keys(result.after.images).sort(), ['dev', 'm1', 'm2', 'm3']);
});

test('out-of-range coordinates and values are refused before any I/O', async () => {
  const fake = await device();
  const bank = unhex(bases.magBank);
  const page = programming(programmingTokens['02']);
  for (const request of [
    { kind: 'mag', bank: 0, row: 5, col: 0, patch: { fixDownValue: 1 } },
    { kind: 'mag', bank: 0, row: 0, col: 15, patch: { fixDownValue: 1 } },
    { kind: 'mag', bank: 3, row: 0, col: 0, patch: { fixDownValue: 1 } },
    { kind: 'mag', bank: 0, row: 0, col: 0, patch: { rtOn: 2 } },
    { kind: 'mag', bank: 0, row: 0, col: 0, patch: { fixDownValue: 65536 } },
    { kind: 'key-remap', layer: 0, row: 5, col: 0, desRow: 1, desCol: 0 },
    { kind: 'key-reset', layer: 0, row: -1, col: 0 },
    { kind: 'key-fn', layer: 0, row: 0, col: 15, layerNum: 1 },
  ]) {
    await assert.rejects(write(fake, request, request.kind === 'mag' ? bank : page), RangeError, JSON.stringify(request));
  }
  // Destination coordinates are validated by the encoders after the preimage read, still before sending.
  await assert.rejects(write(fake, { kind: 'key-remap', layer: 0, row: 0, col: 0, desRow: 0, desCol: 0 }, page), RangeError);
  await assert.rejects(write(fake, { kind: 'key-remap', layer: 0, row: 0, col: 0, desRow: 1, desCol: 15 }, page), RangeError);
  await assert.rejects(write(fake, { kind: 'key-fn', layer: 0, row: 0, col: 0, layerNum: 4 }, page), RangeError);
  assert.deepEqual(fake.log.writes, []);
});

test('save: magnetic bank save uses the matching layer byte and a fresh token, confirmed by SAVE_END and readback', async () => {
  const fake = await device();
  const written = await write(fake, { kind: 'mag', bank: 2, row: 4, col: 5, patch: { fixDownValue: 190 } }, unhex(bases.magBank));
  const bank = written.after.images.m3;
  const result = await save(fake, { kind: 'mag', bank: 2 }, { m3: bank });
  const token = j2w68Crc32(bank);
  assert.equal(result.outcome, 'saved');
  assert.equal(result.saveEnd, true);
  assert.equal(result.token, token);
  assert.equal(result.previousToken, 0x33333333);
  const le = Buffer.alloc(4);
  le.writeUInt32LE(token);
  assert.equal(hex(result.frame), pad('08cb02' + le.toString('hex')));
  assert.equal(fake.bankTokens[2], token);
  assert.equal(result.after.bankTokens.m3, token);
  assert.equal(fake.log.writes.length, 2);
});

test('save: Programming save requires the active layer and writes the new token into page bytes 0–3', async () => {
  const fake = await device({ dev: devWith(2, 1) });
  const page = programming(programmingTokens['04']);
  await assert.rejects(save(fake, { kind: 'key', layer: 0 }, { p1: programming(programmingTokens['02']) }), J2w68StaleError);
  const result = await save(fake, { kind: 'key', layer: 1 }, { p2: page });
  const token = j2w68Crc32(page.subarray(4));
  assert.equal(result.outcome, 'saved');
  assert.equal(hex(result.frame).slice(0, 6), '08c201');
  assert.equal(new DataView(result.after.images.p2.buffer).getUint32(0, true), token);
  assert.deepEqual(result.after.images.p2.subarray(4), page.subarray(4));
  assert.equal(fake.log.writes.length, 1);
});

const driverBase = () => ({
  dev: unhex(bases.devInit), light: unhex(bases.lightCfg), mb: unhex(bases.mb), mc: unhex(mcPage), mt: new Uint8Array(750),
});

test('save: DRIVER_ED saves the DEV and lighting group and requires all five shown images unchanged', async () => {
  const fake = await device();
  const result = await save(fake, { kind: 'driver' }, driverBase());
  assert.equal(result.outcome, 'saved');
  assert.equal(result.restsOnSaveEnd, true, '08 f2 carries no token');
  assert.equal(hex(result.frame), pad('08f2'));
  assert.deepEqual(Object.keys(result.after.images).sort(), ['dev', 'light', 'mb', 'mc', 'mt']);
  assert.equal(fake.log.writes.length, 1);
});

test('save: DRIVER_ED refuses a partial base and a stale MT page before any frame', async () => {
  const fake = await device();
  for (const missing of ['dev', 'light', 'mb', 'mc', 'mt']) {
    const base = driverBase();
    delete base[missing];
    await assert.rejects(save(fake, { kind: 'driver' }, base), new RegExp(`Read ${missing}`));
  }
  const stale = driverBase();
  stale.mt[100] = 1;
  await assert.rejects(save(fake, { kind: 'driver' }, stale), /mt image no longer matches/);
  assert.deepEqual(fake.log.writes, []);
});

test('save: a missing SAVE_END is "persistence unknown" and the save is never resent', async () => {
  const fake = await device({}, {
    onWrite(logical, f) {
      if (logical[1] !== 0xcb) return undefined;
      f.bankTokens[2] = new DataView(logical.buffer).getUint32(3, true);
      return [];
    },
  });
  const result = await save(fake, { kind: 'mag', bank: 2 }, { m3: unhex(bases.magBank) });
  assert.equal(result.outcome, 'persistence-unknown');
  assert.equal(result.saveEnd, false);
  assert.equal(fake.log.writes.length, 1);

  const ignored = await device({}, { onWrite: logical => (logical[1] === 0xcb ? [] : undefined) });
  const unconfirmed = await save(ignored, { kind: 'mag', bank: 2 }, { m3: unhex(bases.magBank) });
  assert.equal(unconfirmed.outcome, 'unconfirmed', 'the token did not change');
  assert.match(unconfirmed.problems.join(' '), /m3 token/);
  assert.equal(ignored.log.writes.length, 1);
});

test('G24 AirRate is self-saving when SAVE_END answers it', async () => {
  const fake = await device();
  const result = await write(fake, { kind: 'g24', speed: 4 }, unhex(bases.g24));
  assert.equal(result.outcome, 'applied');
  assert.equal(result.persistence, 'self-saved');
  assert.equal(hex(result.frame), byName('g24 speed 4').frames[0]);
  await assert.rejects(write(fake, { kind: 'g24', speed: 5 }, result.after.images.g24), RangeError);
  // 2 and 3 are stored as sent (claude-airrate-02/03-20261123t1443*).
  let image = result.after.images.g24;
  for (const speed of [2, 3]) {
    const stored = await write(fake, { kind: 'g24', speed }, image);
    assert.equal(stored.outcome, 'applied');
    assert.equal(stored.persistence, 'self-saved');
    assert.equal(hex(stored.frame), `080f0${speed}`.padEnd(40, '0'));
    assert.equal(stored.after.images.g24[0], speed);
    image = stored.after.images.g24;
  }
});

test('magnetic batch reuses each readback as the next preimage and stops at the first unconfirmed write', async () => {
  let calls = 0;
  const fake = await device({}, {
    onWrite(logical, f) {
      if (logical[1] === 0x31 && ++calls === 2) f.pages[0x19][0] ^= 1;
      return undefined;
    },
  });
  const edits = [[2, 1], [2, 2], [2, 3]].map(([row, col]) => ({ row, col, patch: { fixDownValue: 150 } }));
  const results = await runJ2w68MagBatchOnOpenHidDevice(fake.device, 1, edits, unhex(bases.magBank),
    { signal: AbortSignal.timeout(30_000), ...fast });
  assert.deepEqual(results.map(r => r.outcome), ['applied', 'unconfirmed']);
  assert.equal(fake.log.writes.length, 2);
});

test('the read-only session sends only read requests and HAND', async () => {
  const fake = await device();
  const scene = await readJ2w68ImagesOnOpenHidDevice(fake.device, ['m1', 'p1', 'light', 'mb', 'mc', 'combo', 'g24'],
    AbortSignal.timeout(30_000));
  assert.deepEqual(fake.log.writes, []);
  assert.deepEqual(scene.images.p1, programming(programmingTokens['02']));
  assert.deepEqual(scene.images.mc, unhex(mcPage));
  assert.equal(scene.bankTokens.m1, 0xdac516f4);
});

test('firmware gate: anything but 1.5.7 refuses writes and saves with zero frames sent', async () => {
  for (const firmware of [[1, 5, 6], [1, 5, 8], [2, 0, 0]]) {
    const fake = createFakeSu68({ firmware, pages: { 0x01: bases.devInit, 0x19: bases.magBank, 0x1a: bases.magBank, 0x1b: bases.magBank } });
    await fake.device.open();
    await assert.rejects(write(fake, { kind: 'dev', field: 'isWinLock', value: 1 }, unhex(bases.devInit)), J2w68FirmwareError);
    await assert.rejects(write(fake, { kind: 'mag', bank: 0, row: 0, col: 0, patch: { fixDownValue: 1 } }, unhex(bases.magBank)), /firmware 1\.5\.7/);
    await assert.rejects(save(fake, { kind: 'mag', bank: 0 }, { m1: unhex(bases.magBank) }), J2w68FirmwareError);
    assert.deepEqual(fake.log.writes, []);
    assert.equal(fake.log.versionReads, 3);
  }
});

test('receipts are optional: an omitted magnetic receipt is recorded as missing and the readback still decides', async () => {
  const fake = await device({}, { omitReceipts: true });
  const result = await write(fake, { kind: 'mag', bank: 2, row: 4, col: 5, patch: { fixDownValue: 190 } }, unhex(bases.magBank));
  assert.equal(result.outcome, 'applied');
  assert.equal(result.receipt, 'missing');
});

test('stale base and collateral changes for MB, MC and DEV writes', async () => {
  const cases = [
    { request: { kind: 'mb', mode: 2, patch: { r: 1 } }, base: bases.mb, other: [0x11, 0] },
    { request: { kind: 'mc', mode: 7, patch: { r: 1 } }, base: mcPage, other: [0x11, 0] },
    { request: { kind: 'dev', field: 'isFnAltSwap', value: 1 }, base: bases.devInit, other: [0x01, 13] },
  ];
  for (const { request, base, other } of cases) {
    const stale = await device();
    const changed = withPatch(base, [[3, unhex(base)[3] ^ 1]]);
    await assert.rejects(write(stale, request, changed), J2w68StaleError, request.kind);
    assert.deepEqual(stale.log.writes, [], request.kind);

    const collateral = await device({}, {
      onWrite(logical, f) {
        // Apply the stored fields, then disturb one byte the write must not touch.
        if (logical[1] === 0x05) f.pages[0x06].set(logical.subarray(9, 12), 8 + 3);
        if (logical[1] === 0x0b) { f.pages[0x09][0] = logical[3]; f.pages[0x09].set(logical.subarray(9, 12), 2 + 8 * 6 + 1); }
        if (logical[1] === 0x02) f.pages[0x01].set(logical.subarray(2, 15), 0);
        f.pages[other[0]][other[1]] ^= 1;
        return [];
      },
    });
    const result = await write(collateral, request, unhex(base));
    assert.equal(result.outcome, 'unconfirmed', request.kind);
    assert.equal(result.framesSent, 1);
    assert.equal(collateral.log.writes.length, 1);
  }
});

test('G24 without SAVE_END is applied with persistence unknown', async () => {
  const fake = await device({}, { onWrite: (logical, f) => { f.pages[0x0f][0] = logical[2]; return []; } });
  const result = await write(fake, { kind: 'g24', speed: 4 }, unhex(bases.g24));
  assert.equal(result.outcome, 'applied');
  assert.equal(result.persistence, 'unknown');
  assert.equal(result.receipt, 'missing');
});

test('save: hardware SAVE_END delays are waited for, and a SAVE_END during the readback still counts', async () => {
  const fake = await device({}, { hardwareTimings: true });
  const timed = await save(fake, { kind: 'mag', bank: 0 }, { m1: unhex(bases.magBank) }, { saveEndTimeoutMs: 3000 });
  assert.equal(timed.outcome, 'saved');
  assert.deepEqual(timed.statuses.map(s => s.kind), ['save-end']);

  // No reply within the window; SAVE_END lands while the readback bank walk runs.
  let saved = false;
  let injected = false;
  const late = await device({}, {
    onWrite(logical, f) {
      if (logical[1] !== 0xc9) return undefined;
      f.bankTokens[0] = new DataView(logical.buffer).getUint32(3, true);
      saved = true;
      return [];
    },
    onRequest(logical, f) {
      if (saved && !injected && logical[0] === 0x08 && logical[1] === 0 && logical[2] === 0x0f) {
        injected = true;
        f.emit(f.saveEnd());
      }
    },
  });
  const result = await save(late, { kind: 'mag', bank: 0 }, { m1: unhex(bases.magBank) }, { saveEndTimeoutMs: 5 });
  assert.equal(result.outcome, 'saved');
  assert.equal(result.saveEnd, true);
  assert.equal(late.log.writes.length, 1);
});

test('save: KEY saves on layers 1 and 3 with the matching layer byte and hardware timing', async () => {
  for (const [layer, key, selector, id] of [[0, 'p1', 0x02, '08c100'], [2, 'p3', 0x13, '08c802']]) {
    const fake = await device({ dev: devWith(2, layer) }, { hardwareTimings: true });
    const page = Uint8Array.from(fake.pages[selector]);
    const result = await save(fake, { kind: 'key', layer }, { [key]: page }, { saveEndTimeoutMs: 3000 });
    const token = j2w68Crc32(page.subarray(4));
    assert.equal(result.outcome, 'saved', key);
    assert.equal(hex(result.frame).slice(0, 6), id);
    assert.equal(new DataView(fake.pages[selector].buffer).getUint32(0, true), token);
    assert.equal(result.restsOnSaveEnd, false);
  }
});

test('save: MixEnter writes the new token into page 0x08 bytes 0-3 (claude-s-tokens set-me)', async () => {
  const me = new Uint8Array(612);
  me.set(unhex('c16f02ef'), 0);
  me[20] = 7;
  const fake = await device({ 0x08: me }, { hardwareTimings: true });
  const result = await save(fake, { kind: 'mix-enter' }, { me }, { saveEndTimeoutMs: 3000 });
  const token = j2w68Crc32(me.subarray(4));
  assert.equal(result.outcome, 'saved');
  assert.equal(result.previousToken, 0xef026fc1);
  const le = Buffer.alloc(4);
  le.writeUInt32LE(token);
  assert.equal(hex(result.frame), pad('08c500' + le.toString('hex')));
  assert.deepEqual(result.after.images.me.subarray(4), me.subarray(4));
});

test('save: an unexpected status class is not confirmed; an unchanged token rests on SAVE_END alone', async () => {
  const odd = await device({}, {
    onWrite(logical, f) {
      if (logical[1] !== 0xc9) return undefined;
      f.bankTokens[0] = new DataView(logical.buffer).getUint32(3, true);
      return [f.status([1, 0xc9], [12, 0xff]), f.saveEnd()];
    },
  });
  const a = await save(odd, { kind: 'mag', bank: 0 }, { m1: unhex(bases.magBank) });
  assert.equal(a.outcome, 'unconfirmed');
  assert.match(a.problems.join(' '), /Unexpected status frame class: mag-receipt/);

  const bank = unhex(bases.magBank);
  const same = createFakeSu68({ pages: { 0x01: bases.devInit, 0x19: bases.magBank, 0x1a: bases.magBank, 0x1b: bases.magBank },
    bankTokens: [j2w68Crc32(bank), 2, 3] });
  await same.device.open();
  const b = await save(same, { kind: 'mag', bank: 0 }, { m1: bank });
  assert.equal(b.outcome, 'saved');
  assert.equal(b.token, b.previousToken);
  assert.equal(b.restsOnSaveEnd, true);
});

test('counter-strafe: a verified KEY transaction on page 0x13 with layer 3 active', async () => {
  const fake = await device({ dev: devWith(2, 2) });
  const page = Uint8Array.from(fake.pages[0x13]);
  const snap = await write(fake, { kind: 'counter-strafe', mode: 'snap' }, page);
  assert.equal(snap.outcome, 'applied');
  assert.equal(hex(snap.frame), pad('08030b'));
  assert.deepEqual(diffOffsets(page, snap.after.images.p3), [1992, 2120]);
  const off = await write(fake, { kind: 'counter-strafe', mode: 'off' }, snap.after.images.p3);
  assert.equal(off.outcome, 'applied');
  assert.deepEqual(off.after.images.p3, page);
  // Layer 1 active: refused before sending.
  const other = await device();
  await assert.rejects(write(other, { kind: 'counter-strafe', mode: 'wasdDks' }, Uint8Array.from(other.pages[0x13])), J2w68StaleError);
  await assert.rejects(write(other, { kind: 'counter-strafe', mode: 'bogus' }, page), RangeError);
  assert.deepEqual(other.log.writes, []);
});

// claude-x-cs-allstep-20261123t181817z / -allstep2-20261123t181851z (digest §51): with layer 3
// active and a 4-step macro on key 7 (all_step 4), a selector with bytes 4–5 = 0 set all_step
// to 0; with `04 00` only the markers changed. The fake models "bytes 4–5 → all_step".
function layer3WithMacro() {
  const page = programming(programmingTokens['13']);
  const view = new DataView(page.buffer);
  const o = 8 + 64 * 7;
  page[o] = 1; // mode PROG
  view.setUint16(o + 20, 4, true);
  [0, 0x10, 0x20, 0x30, 0x40, 0x50].forEach((gap, i) => view.setUint32(o + 28 + 4 * i, 0x20004000 + gap, true));
  view.setUint32(4, 4, true);
  return page;
}

test('counter-strafe on a layer-3 page holding a macro carries its total and keeps all_step (§51 regression)', async () => {
  const allStep = page => new DataView(page.buffer, page.byteOffset).getUint32(4, true);
  // The fake reproduces the bug with the frame Studio used to send.
  const raw = await device({ dev: devWith(2, 2), 0x13: layer3WithMacro() });
  const { frameJ2w68Output } = await import('../../protocol/decode_j2w68.ts');
  const old = frameJ2w68Output(unhex('08030b'));
  await raw.device.sendReport(old.reportId, old.data);
  assert.equal(allStep(raw.pages[0x13]), 0, 'a zero-total selector destroys the page total (4 → 0)');

  const page = layer3WithMacro();
  const fake = await device({ dev: devWith(2, 2), 0x13: page });
  let current = page;
  for (const mode of ['snap', 'wasdDks', 'off']) {
    const result = await write(fake, { kind: 'counter-strafe', mode }, current);
    assert.equal(result.outcome, 'applied', mode);
    assert.equal(hex(result.frame).slice(6, 12), '000400', `${mode}: bytes 3–5 carry the total 4`);
    assert.equal(allStep(result.after.images.p3), 4, mode);
    current = result.after.images.p3;
  }
  assert.deepEqual(current, page, 'off again: every byte as before, macro and total included');
});

test('KEY sets and resets on a page holding a macro already carry the right total (every KEY frame stores bytes 4–5)', async () => {
  const allStep = page => new DataView(page.buffer, page.byteOffset).getUint32(4, true);
  const page = layer3WithMacro();
  const fake = await device({ dev: devWith(2, 2), 0x13: page });
  let current = page;
  for (const request of [
    { kind: 'key-remap', layer: 2, row: 0, col: 5, desRow: 3, desCol: 5 },
    { kind: 'key-dks', layer: 2, row: 0, col: 6, desRow: 1, desCol: 8, interval: 30 },
    { kind: 'key-fn', layer: 2, row: 1, col: 1, layerNum: 1 },
    { kind: 'key-media', layer: 2, row: 1, col: 2, index: 3, data: 2 },
    { kind: 'key-reset', layer: 2, row: 0, col: 5 },
    { kind: 'key-dks', layer: 2, row: 0, col: 6, desRow: 1, desCol: 8, interval: 42, intervalToAll: true },
  ]) {
    const result = await write(fake, request, current);
    assert.equal(result.outcome, 'applied', request.kind);
    assert.equal(hex(result.frame).slice(8, 12), '0400', `${request.kind}: bytes 4–5 carry the total 4`);
    assert.equal(allStep(result.after.images.p3), 4, request.kind);
    current = result.after.images.p3;
  }
  // The DKS interval to all reached every record, the macro record included.
  for (let i = 0; i < 75; i++) assert.equal(current[8 + 64 * i + 62], 42, `record ${i}`);
  assert.equal(current[8 + 64 * 7], 1, 'the macro record keeps its mode');
});

test('cancellation inside the send window ends as not confirmed, with one frame sent', async () => {
  const fake = await device({}, { sendDelayMs: logical => (logical[1] === 0x02 ? 200 : 0) });
  const controller = new AbortController();
  setTimeout(() => controller.abort(new Error('cancelled')), 50);
  const result = await runJ2w68WriteOnOpenHidDevice(fake.device, { kind: 'dev', field: 'isWinLock', value: 1 },
    unhex(bases.devInit), { signal: controller.signal, ...fast });
  assert.equal(result.outcome, 'unconfirmed');
  assert.equal(result.framesSent, 1);
  assert.equal(result.after, null);
  assert.match(result.problems.join(' '), /did not complete: cancelled/);
});

function diffOffsets(a, b) {
  const out = [];
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) out.push(i);
  return out;
}

test('step runner: a magnetic write then a DEV write are both applied; only each step\'s images are compared', async () => {
  const fake = await device();
  const results = await runJ2w68WritesOnOpenHidDevice(fake.device, [
    { request: { kind: 'mag', bank: 0, row: 0, col: 0, patch: { fixDownValue: 150 } }, base: unhex(bases.magBank) },
    { request: { kind: 'dev', field: 'isWinLock', value: 1 }, base: scene => scene.images.dev },
  ], { signal: AbortSignal.timeout(30_000), ...fast });
  assert.deepEqual(results.map(r => [r.outcome, r.framesSent, r.problems]), [['applied', 1, []], ['applied', 1, []]]);
  assert.deepEqual(Object.keys(results[1].before.images), ['dev'], 'the DEV step reuses only DEV_INIT from the readback');
  assert.equal(fake.pages[0x01][5], 1);
});

test('firmware gate also covers AirRate, a Programming save, the 08 f2 save and the step runner', async () => {
  const fake = createFakeSu68({ firmware: [1, 5, 6], pages: {
    0x01: bases.devInit, 0x02: programming(programmingTokens['02']), 0x0f: bases.g24, 0x11: bases.lightCfg, 0x06: bases.mb,
  } });
  await fake.device.open();
  await assert.rejects(write(fake, { kind: 'g24', speed: 4 }, unhex(bases.g24)), J2w68FirmwareError);
  await assert.rejects(save(fake, { kind: 'key', layer: 0 }, { p1: programming(programmingTokens['02']) }), J2w68FirmwareError);
  await assert.rejects(save(fake, { kind: 'driver' }, { ...driverBase(), mc: new Uint8Array(106) }), J2w68FirmwareError);
  await assert.rejects(runJ2w68WritesOnOpenHidDevice(fake.device, [
    { request: { kind: 'dev', field: 'keyLayer', value: 2 }, base: unhex(bases.devInit) },
    { request: { kind: 'counter-strafe', mode: 'wasdDks' }, base: programming(programmingTokens['13']) },
  ], { signal: AbortSignal.timeout(30_000), ...fast }), J2w68FirmwareError);
  assert.deepEqual(fake.log.writes, []);
});

test('a KEY save waits out the measured 615 ms SAVE_END with the production default timeout', async () => {
  const fake = await device({}, { hardwareTimings: true });
  const page = programming(programmingTokens['02']);
  const started = Date.now();
  const result = await runJ2w68SaveOnOpenHidDevice(fake.device, { kind: 'key', layer: 0 }, { p1: page }, { signal: AbortSignal.timeout(30_000) });
  assert.equal(result.outcome, 'saved');
  assert.equal(result.saveEnd, true);
  assert.ok(Date.now() - started >= 600);
});

// claude-t-counter-20261122t213636z (digest section 22): mode bytes of W, A, S, D
// after each command from each consistent state, measured natively on layer 3.
const counterStrafeMatrix = {
  '0000': { off: '0000', wasdDks: '4444', snap: '0505' },
  '4444': { off: '0000', wasdDks: '4444', snap: '4545' },
  '0505': { off: '0000', wasdDks: '4444', snap: '0505' },
  '4545': { off: '0000', wasdDks: '4444', snap: '4545' },
};
const wasdOffsets = [1096, 1992, 2056, 2120];
const commandMode = { 0x0a: 'off', 0x09: 'wasdDks', 0x0b: 'snap' };
const markersOf = page => wasdOffsets.map(o => page[o]).join('');
function matrixDrivenWrites(logical, f) {
  if (logical[1] !== 0x03 || !(logical[2] in commandMode)) return undefined;
  const page = f.pages[0x13];
  const next = counterStrafeMatrix[markersOf(page)][commandMode[logical[2]]];
  wasdOffsets.forEach((o, i) => { page[o] = Number(next[i]); });
  return [f.status([1, 0xc8], [8, 0xff], [12, 0xff], [14, 0xff])];
}

test('counter-strafe: all twelve measured transitions, against a keyboard driven by the measured matrix', async () => {
  for (const [state, row] of Object.entries(counterStrafeMatrix)) {
    for (const [mode, after] of Object.entries(row)) {
      const page = programming(programmingTokens['13']);
      wasdOffsets.forEach((o, i) => { page[o] = Number(state[i]); });
      const fake = await device({ dev: devWith(2, 2), 0x13: page }, { onWrite: matrixDrivenWrites });
      const result = await write(fake, { kind: 'counter-strafe', mode }, page);
      const label = `${state} -> ${mode}`;
      if (after === state) {
        assert.equal(result.outcome, 'unchanged', label);
        assert.deepEqual(fake.log.writes, [], label);
      } else {
        assert.equal(result.outcome, 'applied', label);
        assert.equal(markersOf(result.after.images.p3), after, label);
      }
    }
  }
});

test('counter-strafe: a W/A/S/D record that is not its default record (apart from mode) is refused before sending', async () => {
  const page = programming(programmingTokens['13']);
  page[8 + 64 * (2 * 15 + 1) + 9] = 4; // A remapped: mod.key_row 3 -> 4
  const fake = await device({ dev: devWith(2, 2), 0x13: page });
  await assert.rejects(write(fake, { kind: 'counter-strafe', mode: 'wasdDks' }, page), /differs from its default record/);
  assert.deepEqual(fake.log.writes, []);
});

test('counter-strafe waits (bounded) for a late receipt so it cannot land in the readback', async () => {
  // 1-2 ms in 17 runs, 2.013 s once (su68-wasd-ws-20261122T180614099Z); here 300 ms.
  const fake = await device({ dev: devWith(2, 2) }, { receiptDelayMs: 300 });
  const page = Uint8Array.from(fake.pages[0x13]);
  const started = Date.now();
  const result = await write(fake, { kind: 'counter-strafe', mode: 'wasdDks' }, page);
  assert.equal(result.outcome, 'applied');
  assert.equal(result.receipt, 'present');
  assert.ok(Date.now() - started >= 300);
  const quick = await device({ dev: devWith(2, 2) });
  const t0 = Date.now();
  assert.equal((await write(quick, { kind: 'counter-strafe', mode: 'snap' }, Uint8Array.from(quick.pages[0x13]))).outcome, 'applied');
  assert.ok(Date.now() - t0 < 2000, 'returns as soon as the receipt arrives');
});

// The unsolicited SAVE_END the keyboard sends about 200 ms after every Fn release
// (claude-fn-save-stage-20261123t045906z). From then on every status frame of the
// power session carries ff at 12 and 16 (SAVE_END) or 8 and 12 (KEY receipts),
// so the Fn frame is byte-identical to a real SAVE_END (claude-studio-fnspam-*).
const fnReleaseSaveEnd = unhex('00fe000000c100c900000000ff000000ff00ff00');

test('a Fn-release SAVE_END where no status is expected makes a write unconfirmed, never retried', async () => {
  // After a DEV write (a family that produces no reply at all).
  const afterSend = await device({}, {
    onWrite(logical, f) {
      if (logical[1] !== 0x02) return undefined;
      f.pages[0x01].set(logical.subarray(2, 15), 0);
      return [fnReleaseSaveEnd];
    },
  });
  const a = await write(afterSend, { kind: 'dev', field: 'isWinLock', value: 1 }, unhex(bases.devInit));
  assert.equal(a.outcome, 'unconfirmed');
  assert.match(a.problems.join(' '), /Unexpected status frame class: save-end/);
  assert.equal(afterSend.log.writes.length, 1);

  // In the middle of the readback of a lighting write: recorded, and it still decides.
  let sent = false;
  let injected = false;
  const duringRead = await device({}, {
    onWrite(logical) { if (logical[1] === 0x11) sent = true; return undefined; },
    onRequest(logical, f) {
      if (sent && !injected && logical[0] === 0x08 && logical[1] === 0 && logical[2] === 0x11) {
        injected = true;
        f.fnRelease();
      }
    },
  });
  const b = await write(duringRead, { kind: 'light', field: 'baoheR', value: 0xde }, unhex(bases.lightCfg));
  assert.equal(b.outcome, 'unconfirmed');
  assert.match(b.problems.join(' '), /Unexpected status frame class: save-end/);
  assert.equal(duringRead.log.writes.length, 1);

  // After a KEY write (answered by a KEY receipt, not a SAVE_END).
  const key = await device({ dev: devWith(2, 2) }, { onWrite: (logical, f) => (logical[1] === 0x03 ? (f.fnRelease(), undefined) : undefined) });
  const c = await write(key, { kind: 'counter-strafe', mode: 'snap' }, Uint8Array.from(key.pages[0x13]));
  assert.equal(c.outcome, 'unconfirmed');
  assert.equal(key.log.writes.length, 1);
});

test('two SAVE_ENDs for a save or a self-saving write are unconfirmed; a lone foreign one cannot be told apart', async () => {
  for (const replies of [f => [f.saveEnd(), fnReleaseSaveEnd], f => [fnReleaseSaveEnd, f.saveEnd()]]) {
    const fake = await device({}, {
      onWrite(logical, f) {
        if (logical[1] !== 0xc9) return undefined;
        f.bankTokens[0] = new DataView(logical.buffer).getUint32(3, true);
        return replies(f);
      },
    });
    const result = await save(fake, { kind: 'mag', bank: 0 }, { m1: unhex(bases.magBank) });
    assert.equal(result.outcome, 'unconfirmed');
    assert.match(result.problems.join(' '), /2 SAVE_END frames arrived where one answers this save/);
    assert.equal(fake.log.writes.length, 1);
  }
  const driver = await device({}, { onWrite: (logical, f) => logical[1] === 0xf2 ? [f.saveEnd(), fnReleaseSaveEnd] : undefined });
  assert.equal((await save(driver, { kind: 'driver' }, driverBase())).outcome, 'unconfirmed');
  assert.equal(driver.log.writes.length, 1);

  // A foreign SAVE_END first and the real one during the readback: still two.
  let saved = false;
  let injected = false;
  const late = await device({}, {
    onWrite(logical, f) {
      if (logical[1] !== 0xc9) return undefined;
      f.bankTokens[0] = new DataView(logical.buffer).getUint32(3, true);
      saved = true;
      f.fnRelease();
      return [];
    },
    onRequest(logical, f) {
      if (saved && !injected && logical[0] === 0x08 && logical[1] === 0 && logical[2] === 0x0f) { injected = true; f.emit(f.saveEnd()); }
    },
  });
  const d = await save(late, { kind: 'mag', bank: 0 }, { m1: unhex(bases.magBank) }, { saveEndTimeoutMs: 5 });
  assert.equal(d.outcome, 'unconfirmed');
  assert.match(d.problems.join(' '), /2 SAVE_END frames/);

  // AirRate: one real plus one foreign SAVE_END.
  const g24 = await device({}, { onWrite: (logical, f) => (logical[1] === 0x0f ? (f.pages[0x0f][0] = logical[2], [f.saveEnd(), fnReleaseSaveEnd]) : undefined) });
  const e = await write(g24, { kind: 'g24', speed: 4 }, unhex(bases.g24));
  assert.equal(e.outcome, 'unconfirmed');
  assert.match(e.problems.join(' '), /2 save-end status frames/);

  // The keyboard's SAVE_END missing and a Fn release's in its place: indistinguishable,
  // so the result rests on the readback (here the token did change).
  const alone = await device({}, {
    onWrite(logical, f) {
      if (logical[1] !== 0xc9) return undefined;
      f.bankTokens[0] = new DataView(logical.buffer).getUint32(3, true);
      return [fnReleaseSaveEnd];
    },
  });
  assert.equal((await save(alone, { kind: 'mag', bank: 0 }, { m1: unhex(bases.magBank) })).outcome, 'saved');
});

test('after a Fn release the sticky-ff SAVE_END and receipts still confirm a save and writes', async () => {
  const fake = await device({ dev: devWith(2, 2) }, { stickyFlags: true });
  const mag = await write(fake, { kind: 'mag', bank: 2, row: 4, col: 5, patch: { fixDownValue: 190 } }, unhex(bases.magBank));
  assert.equal(mag.outcome, 'applied');
  assert.equal(mag.statuses[0].flags, true);
  const strafe = await write(fake, { kind: 'counter-strafe', mode: 'snap' }, Uint8Array.from(fake.pages[0x13]));
  assert.equal(strafe.outcome, 'applied');
  assert.deepEqual(strafe.statuses.map(s => [s.kind, s.flags]), [['key-receipt', true]]);
  const saved = await save(fake, { kind: 'mag', bank: 2 }, { m3: mag.after.images.m3 });
  assert.equal(saved.outcome, 'saved');
  assert.deepEqual(saved.statuses.map(s => [s.kind, s.flags]), [['save-end', true]]);
  assert.ok(fake.log.statuses.includes('00fe00000000000000000000ff000000ff00ff00'), 'the measured sticky SAVE_END shape');
  // A KEY save of the active layer with the sticky SAVE_END, as Studio's 08 c1 save got it.
  const layer = await save(fake, { kind: 'key', layer: 2 }, { p3: strafe.after.images.p3 });
  assert.equal(layer.outcome, 'saved');
});

test('a SAVE_END during a pre-read or a read-only page read fails the read; no frame is sent', async () => {
  const reading = await device({}, { onRequest(logical, f) { if (logical[0] === 0x08 && logical[1] === 0 && logical[2] === 0x11) f.fnRelease(); } });
  await assert.rejects(readJ2w68ImagesOnOpenHidDevice(reading.device, ['light', 'mb'], AbortSignal.timeout(30_000)),
    /Unexpected save-end status frame during a page read/);
  const pre = await device({}, { onRequest(logical, f) { if (logical[0] === 0x08 && logical[1] === 0 && logical[2] === 0x11) f.fnRelease(); } });
  await assert.rejects(write(pre, { kind: 'light', field: 'baoheR', value: 0xde }, unhex(bases.lightCfg)), /during a page read/);
  assert.deepEqual(pre.log.writes, []);
});
