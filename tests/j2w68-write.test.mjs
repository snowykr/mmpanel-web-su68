import test from 'node:test';
import assert from 'node:assert/strict';
import { writeJ2w68KeyOnOpenHidDevice } from '../tools/write_j2w68_webhid.ts';
const mask = Buffer.from('6a6d64663f2ef0430a41ea8f2bfce0e7d5527ba5', 'hex');
const ack = Buffer.from('00c900000000000000000000ff00000000000000', 'hex');
const record = { row: 2, column: 1, rtFlag: 1, rtHead: 10, rtPress: 10, rtRelease: 10, fixedPress: 190, fixedRelease: 30, fixedDead: 0 };
class Hid extends EventTarget {
  opened = true;
  sends = 0;
  listeners = 0;
  addEventListener(type, callback) { this.listeners++; super.addEventListener(type, callback); }
  removeEventListener(type, callback) { this.listeners--; super.removeEventListener(type, callback); }
  input(logical = ack) {
    const bytes = logical.map((v, i) => v ^ mask[i]);
    this.dispatchEvent(Object.assign(new Event('inputreport'), { reportId: 4, data: new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength) }));
  }
}
function deferred() { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; }

test('does not complete an edit on send alone; consumes its captured ACK before readback can start', async () => {
  const hid = new Hid();
  hid.sendReport = async () => { hid.sends++; };
  let complete = false;
  let attempts = 0;
  const operation = writeJ2w68KeyOnOpenHidDevice(hid, record, new AbortController().signal, () => { attempts++; })
    .then(() => { complete = true; });
  assert.equal(attempts, 0, 'queuing a send is not an attempt');
  await Promise.resolve();
  assert.equal(complete, false);
  assert.equal(hid.sends, 1);
  assert.equal(attempts, 1);
  hid.input();
  await operation;
  assert.equal(complete, true);
  assert.equal(hid.listeners, 0);
});

test('accepts an ACK delivered during send, but waits for the output promise too', async () => {
  const hid = new Hid(), sent = deferred();
  hid.sendReport = async () => { hid.sends++; hid.input(); await sent.promise; };
  let complete = false;
  const operation = writeJ2w68KeyOnOpenHidDevice(hid, record, new AbortController().signal).then(() => { complete = true; });
  await Promise.resolve();
  assert.equal(complete, false);
  sent.resolve();
  await operation;
  assert.equal(hid.listeners, 0);
});

test('rejects a mismatched ACK and never retries the output', async () => {
  const hid = new Hid();
  hid.sendReport = async () => { hid.sends++; const wrong = Buffer.from(ack); wrong[1] = 0xc8; hid.input(wrong); };
  await assert.rejects(writeJ2w68KeyOnOpenHidDevice(hid, record, new AbortController().signal), /Unexpected acknowledgement/);
  assert.equal(hid.sends, 1);
  assert.equal(hid.listeners, 0);
});

test('cancels after the ACK even when the output promise is still pending', async () => {
  const hid = new Hid(), controller = new AbortController(), sent = deferred();
  hid.sendReport = async () => { hid.sends++; hid.input(); await sent.promise; };
  const operation = writeJ2w68KeyOnOpenHidDevice(hid, record, controller.signal);
  await Promise.resolve();
  controller.abort();
  let timer;
  const bounded = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Write ignored cancellation after ACK')), 100); });
  try {
    await assert.rejects(Promise.race([operation, bounded]), { name: 'AbortError' });
    assert.equal(hid.sends, 1);
    assert.equal(hid.listeners, 0);
  } finally {
    clearTimeout(timer);
    sent.resolve();
    await operation.catch(() => {});
  }
});

test('rejects a duplicate ACK while the output is still settling', async () => {
  const hid = new Hid(), sent = deferred();
  hid.sendReport = async () => { hid.sends++; hid.input(); hid.input(); await sent.promise; };
  try {
    await assert.rejects(writeJ2w68KeyOnOpenHidDevice(hid, record, new AbortController().signal), /Duplicate acknowledgement/);
    assert.equal(hid.sends, 1);
    assert.equal(hid.listeners, 0);
  } finally { sent.resolve(); }
});

test('rejects cancellation before native dispatch without reporting an attempt', async () => {
  const hid = new Hid(), controller = new AbortController();
  hid.sendReport = async () => { hid.sends++; };
  let attempts = 0;
  const operation = writeJ2w68KeyOnOpenHidDevice(hid, record, controller.signal, () => { attempts++; });
  controller.abort();
  await assert.rejects(operation, { name: 'AbortError' });
  assert.equal(attempts, 0);
  assert.equal(hid.sends, 0);
  assert.equal(hid.listeners, 0);
});

test('rejects an ACK received before native dispatch without sending', async () => {
  const hid = new Hid();
  hid.sendReport = async () => { hid.sends++; };
  const operation = writeJ2w68KeyOnOpenHidDevice(hid, record, new AbortController().signal);
  hid.input();
  await assert.rejects(operation, /Unexpected acknowledgement before SU68 key edit/);
  assert.equal(hid.sends, 0);
  assert.equal(hid.listeners, 0);
});

test('rejects an ACK truncated to the two identifying bytes', async () => {
  const hid = new Hid();
  hid.sendReport = async () => { hid.sends++; hid.input(ack.subarray(0, 13)); };
  await assert.rejects(writeJ2w68KeyOnOpenHidDevice(hid, record, new AbortController().signal), /report ID or length/);
  assert.equal(hid.sends, 1);
  assert.equal(hid.listeners, 0);
});

test('cancels a missing ACK without a retry or retained listener', async () => {
  const hid = new Hid(), controller = new AbortController();
  hid.sendReport = async () => { hid.sends++; };
  const operation = writeJ2w68KeyOnOpenHidDevice(hid, record, controller.signal);
  await Promise.resolve();
  controller.abort();
  await assert.rejects(operation, { name: 'AbortError' });
  assert.equal(hid.sends, 1);
  assert.equal(hid.listeners, 0);
});
