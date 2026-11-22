import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

function tapeFromCapture(path) {
  const bytes = readFileSync(path);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), '8153efd97f07f51850596d2c339cb5132d610cd0f50c1e5b478cda58e7569b44');
  const packets = [];
  for (let i = 24, frame = 1; i + 16 <= bytes.length; frame++) {
    const length = bytes.readUInt32LE(i + 8);
    const at = i + 16;
    const header = bytes.readUInt16LE(at);
    const endpoint = bytes[at + 21];
    const completion = bytes[at + 16] & 1;
    if (length - header === 21 && bytes[at + 22] === 1 && bytes.readUInt16LE(at + 17) === 2 &&
        bytes.readUInt16LE(at + 19) === 2 && ((endpoint === 3 && !completion) || (endpoint === 0x83 && completion))) {
      packets.push({ frame, endpoint, wire: bytes.subarray(at + header + 1, at + length).toString('hex') });
    }
    i = at + length;
  }
  const select = (first, last) => packets.filter(({ frame }) => frame >= first && frame <= last).map(({ endpoint, wire }) => [endpoint, wire]);
  // Initial M2 browser read, full preimage, one captured write and receipt,
  // then the full edited image. The full walks were separate in the archive.
  const tape = [...select(713, 1617), ...select(713, 1977), ...select(3791, 3793), ...select(4701, 5965)];
  assert.equal(tape.length, 1721);
  return tape;
}

// Use an agent-owned Ego page on a loopback Vite server. No real HID chooser or I/O.
export async function verifyM2SpaceHead(page, url, capturePath) {
  const origin = new URL(url).origin;
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  const tape = tapeFromCapture(capturePath);
  function installMock(origin, tape, drift) {
    if (location.origin !== origin) return;
    const fromHex = hex => Uint8Array.from(hex.match(/../g), byte => parseInt(byte, 16));
    const toHex = wire => Array.from(wire, byte => byte.toString(16).padStart(2, '0')).join('');
    let cursor = 0;
    let writes = 0;
    const report = [{ reportId: 4, items: [{ reportSize: 8, reportCount: 20 }] }];
    class Device extends EventTarget {
      vendorId = 0x2233;
      productId = 0x0061;
      collections = [{ usagePage: 12, usage: 0, inputReports: report, outputReports: report }];
      opened = false;
      async open() { this.opened = true; }
      async close() { this.opened = false; }
      async sendReport(id, wire) {
        const [endpoint, expected] = tape[cursor++] ?? [];
        // HAND tails are randomized; every other output is compared exactly.
        if (!this.opened || id !== 4 || endpoint !== 3 || (wire[0] === 0x8a ? !expected.startsWith('8a') : toHex(wire) !== expected)) {
          throw Error(`Mock wire mismatch at event ${cursor}`);
        }
        if (wire[0] === (8 ^ 0x8e) && wire[1] === (0x31 ^ 0x96)) writes++;
        if (tape[cursor]?.[0] !== 0x83) return;
        const reply = fromHex(tape[cursor++][1]);
        if (drift && cursor === tape.length - 1) reply[15] ^= 1; // M3 trailer, final fragment.
        this.dispatchEvent(Object.assign(new Event('inputreport'), { reportId: 4, data: new DataView(reply.buffer) }));
      }
    }
    const device = new Device();
    Object.defineProperty(navigator, 'hid', { value: Object.assign(new EventTarget(), {
      getDevices: async () => [device], requestDevice: async () => { throw Error('Mock only; no physical chooser'); },
    }) });
    window.m2Mock = { device, get cursor() { return cursor; }, get writes() { return writes; } };
  }

  await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  try {
    const results = [];
    for (const drift of [false, true]) {
      const script = await page.cdp('Page.addScriptToEvaluateOnNewDocument', {
        source: `(${installMock.toString()})(${JSON.stringify(origin)},${JSON.stringify(tape)},${drift});`,
      });
      try {
        await page.goto(url);
        const result = await page.evaluate(async drift => {
          const mock = window.m2Mock;
          if (!mock) throw Error('Mock missing; stopping before UI interaction');
          const poll = async (label, read) => {
            for (let i = 0; i < 200; i++) {
              const found = read();
              if (found) return found;
              await new Promise(resolve => setTimeout(resolve, 25));
            }
            throw Error(`Missing ${label}: ${document.querySelector('[role=alert]')?.textContent ?? ''}`);
          };
          const button = label => [...document.querySelectorAll('button')].find(el => !el.disabled && el.textContent.trim() === label);
          const click = async label => (await poll(label, () => button(label))).click();
          await click('Request HID permission');
          const select = await poll('Magnetic bank picker', () => [...document.querySelectorAll('label')]
            .find(el => el.firstElementChild?.textContent === 'Magnetic bank')?.querySelector('select'));
          select.value = '2';
          select.dispatchEvent(new Event('change', { bubbles: true }));
          await click('Read M2 snapshot');
          await click('Set M2 Space RT Head to 149');
          const expected = drift ? 'nothing was restored' : 'No other magnetic bank bytes or device configuration changed';
          await poll(expected, () => [...document.querySelectorAll(drift ? '[role=alert]' : '[role=status]')]
            .find(el => el.textContent.includes(expected)));
          return { cursor: mock.cursor, writes: mock.writes, opened: mock.device.opened,
            reverse: !!button('Set M2 Space RT Head to 150'), viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth };
        }, drift);
        assert.deepEqual(result, { cursor: tape.length, writes: 1, opened: false, reverse: !drift, viewport: [1280, 720], width: result.width });
        assert.ok(result.width <= 1280);
        results.push({ drift, ...result });
      } finally {
        await page.cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier: script.identifier });
      }
    }
    return results;
  } finally {
    await page.cdp('Emulation.clearDeviceMetricsOverride');
  }
}
