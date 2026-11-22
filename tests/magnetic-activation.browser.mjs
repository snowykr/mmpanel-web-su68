import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const captureHash = '4ded5dd06951453af00d07578ebac8a98645e8b4a2fe8341769134ac193b5152';
const sceneRanges = [[11, 1363], [1369, 2721], [2723, 4075], [4081, 5433],
  [5435, 6787], [6793, 8145], [8147, 9499], [9505, 10857]];
const writeRanges = [[1365, 1368], [4077, 4080], [6789, 6792], [9501, 9504]];

function tapeFromCapture(path, fault) {
  const capture = readFileSync(path);
  assert.equal(createHash('sha256').update(capture).digest('hex'), captureHash);
  const packets = [];
  for (let offset = 24, frame = 1; offset + 16 <= capture.length; frame++) {
    const length = capture.readUInt32LE(offset + 8);
    const at = offset + 16;
    const header = capture.readUInt16LE(at);
    const endpoint = capture[at + 21];
    const completion = capture[at + 16] & 1;
    if (length - header === 21 && capture[at + header] === 4 && capture[at + 22] === 1 &&
        capture.readUInt16LE(at + 17) === 2 && capture.readUInt16LE(at + 19) === 2 &&
        ((endpoint === 3 && !completion) || (endpoint === 0x83 && completion))) {
      packets.push({ frame, endpoint, wire: capture.subarray(at + header + 1, at + length) });
    }
    offset = at + length;
  }
  const range = (first, last) => packets.filter(p => p.frame >= first && p.frame <= last);
  const tape = range(11, 1275); // Read M3 snapshot without activating it.
  const version = range(7, 9);
  for (let i = 0; i < (fault ? 1 : writeRanges.length); i++) {
    tape.push(...version, ...range(...sceneRanges[2 * i]));
    if (fault === 'preimage') break;
    tape.push(...range(...writeRanges[i]), ...range(...sceneRanges[2 * i + 1]));
  }
  const changedFrame = fault === 'preimage' ? 1273 : fault === 'readback' ? 2631 : null;
  if (changedFrame !== null) assert(tape.some(p => p.frame === changedFrame && p.endpoint === 0x83));
  return tape.map(({ frame, endpoint, wire }) => {
    const data = Buffer.from(wire);
    if (frame === changedFrame) data[15] ^= 1; // Byte 1051 of the M3 bank.
    return [endpoint, data.toString('hex')];
  });
}

// Use an agent-owned loopback browser. Install mock HID before any navigation.
export async function verifyMagneticActivation(page, url, capturePath) {
  const origin = new URL(url).origin;
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  function installMock(origin, tape) {
    if (location.origin !== origin) return;
    const fromHex = hex => Uint8Array.from(hex.match(/../g), byte => parseInt(byte, 16));
    const toHex = wire => Array.from(wire, byte => byte.toString(16).padStart(2, '0')).join('');
    const report = [{ reportId: 4, items: [{ reportSize: 8, reportCount: 20 }] }];
    let cursor = 0;
    let settings = 0;
    class Device extends EventTarget {
      vendorId = 0x2233;
      productId = 0x0061;
      collections = [{ usagePage: 12, usage: 0, inputReports: report, outputReports: report }];
      opened = false;
      async open() { this.opened = true; }
      async close() { this.opened = false; }
      async sendReport(id, wire) {
        const [ep, expected] = tape[cursor++] ?? [];
        if (!this.opened || id !== 4 || ep !== 3 || (wire[0] === 0x8a ? !expected.startsWith('8a') : toHex(wire) !== expected)) {
          throw Error(`Unexpected frame at replay event ${cursor}`);
        }
        if (wire[0] === 0x86 && [0x02, 0x11].includes(wire[1] ^ 0x96)) settings++;
        if (tape[cursor]?.[0] !== 0x83) return;
        const reply = fromHex(tape[cursor++][1]);
        this.dispatchEvent(Object.assign(new Event('inputreport'), { reportId: 4, data: new DataView(reply.buffer) }));
      }
    }
    const device = new Device();
    Object.defineProperty(navigator, 'hid', { value: Object.assign(new EventTarget(), {
      getDevices: async () => [device], requestDevice: async () => { throw Error('Mock only'); },
    }) });
    window.activationMock = { device, get cursor() { return cursor; }, get settings() { return settings; } };
  }
  await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  const result = [];
  try {
    for (const fault of [null, 'preimage', 'readback']) {
      const tape = tapeFromCapture(capturePath, fault);
      const injection = await page.cdp('Page.addScriptToEvaluateOnNewDocument', {
        source: `(${installMock.toString()})(${JSON.stringify(origin)},${JSON.stringify(tape)});`,
      });
      try {
        await page.goto(url);
        const observed = await page.evaluate(async fault => {
          const mock = window.activationMock;
          if (!mock) throw Error('No HID mock installed; stopping before any device action');
          const poll = async (description, read) => {
            for (let i = 0; i < 300; i++) {
              const value = read();
              if (value) return value;
              await new Promise(resolve => setTimeout(resolve, 20));
            }
            throw Error(`Missing ${description}: ${document.querySelector('[role=alert]')?.textContent ?? ''}`);
          };
          const button = label => [...document.querySelectorAll('button')].find(b => !b.disabled && b.textContent.trim() === label);
          const click = async label => (await poll(label, () => button(label))).click();
          const active = async bank => poll(`active M${bank}`, () => [...document.querySelectorAll('[role=status]')]
            .find(el => el.textContent === `Active magnetic bank: M${bank}.`));
          const snapshot = async bank => poll(`M${bank} snapshot`, () => [...document.querySelectorAll('[role=status]')]
            .find(el => el.textContent.includes(`M${bank} snapshot available`)));
          await click('Request HID permission');
          const picker = await poll('read bank picker', () => [...document.querySelectorAll('label')]
            .find(el => el.firstElementChild?.textContent === 'Magnetic bank')?.querySelector('select'));
          picker.value = '3';
          picker.dispatchEvent(new Event('change', { bubbles: true }));
          await click('Read M3 snapshot');
          await snapshot(3);
          await active(1);
          if (mock.settings !== 0) throw Error('A read changed settings');
          for (const bank of fault ? [2] : [2, 1, 3, 1]) {
            await click(`Activate M${bank}`);
            if (fault) {
              const reason = fault === 'preimage' ? 'no settings were written' : 'nothing was retried or restored';
              await poll(reason, () => [...document.querySelectorAll('[role=alert]')].find(el => el.textContent.includes(reason)));
              if ([1, 2, 3].some(n => button(`Activate M${n}`))) throw Error('An unconfirmed state permits more activation');
            } else {
              await active(bank);
              await snapshot(bank);
              if (bank !== 1 && button(`Activate M${bank === 2 ? 3 : 2}`)) throw Error('Direct M2/M3 transition exposed');
            }
          }
          return { cursor: mock.cursor, settings: mock.settings, opened: mock.device.opened,
            viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth };
        }, fault);
        assert.deepEqual(observed, { cursor: tape.length, settings: fault === 'preimage' ? 0 : fault === 'readback' ? 2 : 8,
          opened: false, viewport: [1280, 720], width: observed.width });
        assert.ok(observed.width <= 1280);
        result.push({ fault, ...observed });
      } finally {
        await page.cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier: injection.identifier });
      }
    }
    return result;
  } finally {
    await page.cdp('Emulation.clearDeviceMetricsOverride');
  }
}
