import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectHid } from '../web/probe.mjs';

test('projects descriptor metadata without accessing any report or device operations', async () => {
  const device = new Proxy({
    productName: 'Synthetic HID',
    vendorId: 1,
    productId: 0xabcd,
    collections: [{
      usagePage: 0xff00,
      usage: 1,
      type: 1,
      inputReports: [{ reportId: 0, items: [{ reportSize: 8 }] }],
      outputReports: [{ reportId: 2 }],
      children: [{ usagePage: 0xff00, usage: 2, type: 0, featureReports: [{ reportId: 2 }] }],
    }],
  }, {
    get(target, key) {
      assert.ok(Object.hasOwn(target, key), `Unexpected device access: ${String(key)}`);
      return Reflect.get(target, key);
    },
  });
  const result = await inspectHid({
    async requestDevice(options) {
      assert.deepEqual(options, { filters: [] });
      return [device];
    },
  });
  assert.deepEqual(result, [{
    productName: 'Synthetic HID', vendorId: '0x0001', productId: '0xabcd',
    collections: [{
      usagePage: 0xff00, usage: 1, type: 1,
      inputReportIds: [0], outputReportIds: [2], featureReportIds: [],
      children: [{
        usagePage: 0xff00, usage: 2, type: 0,
        inputReportIds: [], outputReportIds: [], featureReportIds: [2], children: [],
      }],
    }],
  }]);
});

test('does not infer device absence from an empty chooser result', async () => {
  assert.deepEqual(await inspectHid({ requestDevice: async () => [] }), []);
});

test('propagates browser access errors instead of reporting no devices', async () => {
  const denied = new DOMException('Permission denied', 'NotAllowedError');
  await assert.rejects(inspectHid({ requestDevice: async () => { throw denied; } }), { name: denied.name });
});
