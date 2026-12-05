import assert from 'node:assert/strict';
import test from 'node:test';
import { requestSu68Device, requestSu68Preview } from '../../web/src/hidIdentity.ts';

const report = (reportId = 0x04, items = [{ reportSize: 8, reportCount: 20 }]) => ({ reportId, items });
const collection = (overrides = {}) => ({
  usagePage: 0x0c, usage: 0x00,
  inputReports: [report()], outputReports: [report()], ...overrides,
});
const device = (collections = [collection()], overrides = {}) => ({ vendorId: 0x2233, productId: 0x0061, collections, ...overrides });
const requestFrom = (...devices) => requestSu68Preview({ requestDevice: async () => devices });

function metadataOnly(device) {
  return new Proxy(device, {
    get(target, key) {
      if (key === 'then') return undefined; // Promise resolution checks thenables.
      assert.ok(Object.hasOwn(target, key), `Unexpected device access: ${String(key)}`);
      return Reflect.get(target, key);
    },
  });
}

const report05 = () => device([collection({ inputReports: [report(0x05)], outputReports: [report(0x05)] })]);

test('filters the chooser and recognizes the settings collection among returned interfaces using only metadata', async () => {
  const other = device([
    collection({ usagePage: 0x01, usage: 0x02, inputReports: [report(0x02)], outputReports: [] }),
    collection({ usage: 0x01, inputReports: [report(0x03)], outputReports: [] }),
  ]);
  const settings = device([collection({ inputReports: [report(0x04, [
    { reportSize: 8, reportCount: 19 }, { reportSize: 1, reportCount: 8 },
  ])] })]);
  let requests = 0;
  const result = await requestSu68Preview({
    async requestDevice(options) {
      requests++;
      assert.deepEqual(options, { filters: [{ vendorId: 0x2233, productId: 0x0061, usagePage: 0x0c }] });
      return [other, report05(), settings].map(metadataOnly);
    },
  });
  assert.equal(result, 'selected');
  assert.equal(requests, 1);
});

test('returns the exact settings device and rejects ambiguous live selection', async () => {
  const settings = metadataOnly(device());
  assert.equal(await requestSu68Device({ requestDevice: async () => [report05(), settings] }), settings);
  await assert.rejects(requestSu68Device({ requestDevice: async () => [device(), device()] }), /exactly one/);
  assert.equal(await requestFrom(device(), device()), 'mismatch');
  await assert.rejects(requestSu68Device({ requestDevice: async () => [report05()] }), /exactly one/);
});

test('reuses one granted settings device without another chooser and rejects ambiguous grants', async () => {
  const settings = metadataOnly(device());
  const noChooser = () => { throw new Error('Chooser must not open'); };
  assert.equal(await requestSu68Device({ getDevices: async () => [report05(), settings], requestDevice: noChooser }), settings);
  assert.equal(await requestSu68Preview({ getDevices: async () => [report05(), settings], requestDevice: noChooser }), 'selected');
  assert.equal(await requestSu68Preview({ getDevices: async () => [device(), device()], requestDevice: noChooser }), 'mismatch');
  await assert.rejects(requestSu68Device({ getDevices: async () => [device(), device()], requestDevice: noChooser }), /exactly one/);
  assert.equal(await requestSu68Device({ getDevices: async () => [report05()], requestDevice: async () => [settings] }), settings);
});

test('rejects incorrect interface metadata even when the chooser returns a device', async () => {
  for (const [label, candidate] of [
    ['VID', device(undefined, { vendorId: 0x2234 })],
    ['PID', device(undefined, { productId: 0x0062 })],
    ['usage page', device([collection({ usagePage: 0x01 })])],
    ['usage', device([collection({ usage: 0x01 })])],
    ['report 0x05 only', report05()],
    ['input only', device([collection({ outputReports: [] })])],
    ['output only', device([collection({ inputReports: [] })])],
    ['feature report only', device([collection({ inputReports: [], outputReports: [], featureReports: [report()] })])],
    ['reports in separate collections', device([collection({ outputReports: [] }), collection({ inputReports: [] })])],
  ]) {
    assert.equal(await requestFrom(candidate), 'mismatch', label);
  }
  assert.equal(await requestFrom(device([collection({ outputReports: [] })]), device([collection({ inputReports: [] })])), 'mismatch');
});

test('requires 160 payload bits in both directions, excluding the report ID byte', async () => {
  const shortReport = report(0x04, [{ reportSize: 8, reportCount: 19 }]);
  const idIncluded = report(0x04, [{ reportSize: 8, reportCount: 21 }]);
  for (const overrides of [
    { inputReports: [shortReport] },
    { outputReports: [idIncluded] },
    { inputReports: [{ reportId: 0x04 }] },
    { outputReports: [report(0x04, [{ reportSize: 20 }])] },
  ]) {
    assert.equal(await requestFrom(device([collection(overrides)])), 'mismatch');
  }
});

test('distinguishes an empty chooser result from a mismatched selection and propagates permission errors', async () => {
  assert.equal(await requestFrom(), 'empty');
  const denied = new DOMException('Permission denied', 'NotAllowedError');
  await assert.rejects(requestSu68Preview({ requestDevice: async () => { throw denied; } }), { name: denied.name });
});
