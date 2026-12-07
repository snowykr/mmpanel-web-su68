import assert from 'node:assert/strict';

// Use a new agent-owned Ego page against Studio. Install the mock before navigation.
export async function verifyMacroDescriptorReadback(page, url) {
  const origin = new URL(url).origin;
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  function installMock(origin) {
    if (location.origin !== origin) return;
    const hex = text => Uint8Array.from(text.match(/../g), byte => parseInt(byte, 16));
    const tx = hex('8e96ce6af272994858612758e89a7f0195eeed2f');
    const rx = hex('6a6d64663f2ef0430a41ea8f2bfce0e7d5527ba5');
    const reports = [{ reportId: 4, items: [{ reportSize: 8, reportCount: 20 }] }];
    const requests = [];
    let selector, index, hands = 0, image;
    class Device extends EventTarget {
      vendorId = 0x2233;
      productId = 0x0061;
      collections = [{ usagePage: 0x0c, usage: 0, inputReports: reports, outputReports: reports }];
      opened = false;
      async open() { this.opened = true; }
      async close() { this.opened = false; }
      emit() {
        if (++index > 401) return;
        const payload = new Uint8Array(20);
        payload.set([8, 0, selector, 0x91, 1, index & 0xff, index >> 8, selector === 0x13 ? 9 : 8]);
        const offset = (index - 1) * 12;
        payload.set(image.subarray(offset, offset + 12), 8);
        const wire = payload.map((byte, i) => byte ^ rx[i]);
        this.dispatchEvent(Object.assign(new Event('inputreport'), { reportId: 4, data: new DataView(wire.buffer) }));
      }
      async sendReport(id, data) {
        if (!this.opened || id !== 4) throw Error('Unexpected HID report');
        const logical = data.map((byte, i) => byte ^ tx[i]);
        if (logical[0] === 4) { hands++; this.emit(); return; }
        requests.push(Array.from(logical));
        if (logical[0] !== 8 || logical[1] !== 0 || ![2, 4, 0x13].includes(logical[2])) {
          throw Error('Only descriptor page requests are allowed');
        }
        selector = logical[2];
        image = new Uint8Array(4808);
        if (selector !== 0x02) {
          image.set([2, 1], 4); // 258 steps in the header.
          image[4744] = 1; // The last record, outside the advertised projection.
          image.set(requests.length === 2 ? [2, 1] : [3, 1], 4764);
        }
        index = 0;
        this.emit();
      }
    }
    const device = new Device();
    window.macroDescriptorMock = { device, requests, get hands() { return hands; } };
    Object.defineProperty(navigator, 'hid', { value: Object.assign(new EventTarget(), {
      getDevices: async () => [device], requestDevice: async () => { throw Error('Real chooser is not allowed'); },
    }) });
  }

  await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  let script;
  try {
    script = await page.cdp('Page.addScriptToEvaluateOnNewDocument', { source: `(${installMock.toString()})(${JSON.stringify(origin)});` });
    // The raw page reads are under Debug, shown in debug mode only.
    const target = new URL(url);
    target.searchParams.set('debug', '1');
    // These scenarios start from the unread state: no read on connect.
    target.searchParams.set('autoread', '0');
    await page.goto(target.href);
    assert.equal(new URL(await page.url()).origin, origin);
    const result = await page.evaluate(async () => {
      const mock = window.macroDescriptorMock;
      if (!mock) throw Error('Mock was not installed; stopping before UI interaction');
      const poll = async (label, read) => {
        for (let i = 0; i < 100; i++) {
          const found = read();
          if (found) return found;
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        throw Error(`Missing ${label}: ${document.querySelector('[role="alert"]')?.textContent ?? ''}`);
      };
      const button = label => poll(label, () => [...document.querySelectorAll('button')]
        .find(el => !el.disabled && el.textContent.trim() === label));
      (await button('Request HID permission')).click();
      (await poll('Debug section', () => [...document.querySelectorAll('nav[aria-label="Sections"] button')]
        .find(el => el.textContent.trim().endsWith('Debug')))).click();
      const messages = [];
      for (const selector of ['2', '4', '4', '13']) {
        const previousHands = mock.hands;
        (await button(`Read page 0x${selector}`)).click();
        messages.push(await poll(`macro readback for page ${selector}`, () => {
          if (mock.hands !== previousHands + 401 || mock.device.opened || ![...document.querySelectorAll('p')]
            .some(el => el.textContent.startsWith(`Last page read, 0x${selector}:`))) return null;
          return [...document.querySelectorAll('[role="status"]')]
            .find(el => el.textContent.startsWith('Macro descriptor step count'))?.textContent;
        }));
      }
      return { messages, requests: mock.requests, hands: mock.hands, opened: mock.device.opened,
        viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth };
    });
    assert.deepEqual(result.viewport, [1280, 720]);
    assert.ok(result.width <= 1280);
    assert.deepEqual(result.messages, [
      'Macro descriptor step count: 0. Candidate mode-1 record total: 0 (matches header). No macro sequence was read.',
      'Macro descriptor step count: 258. Candidate mode-1 record total: 258 (matches header). No macro sequence was read.',
      'Macro descriptor step count: 258. Candidate mode-1 record total: 259 (does not match header). No macro sequence was read.',
      'Macro descriptor step count unknown: the page did not match the measured fragment shape.',
    ]);
    assert.deepEqual(result.requests, [2, 4, 4, 0x13].map(selector => [8, 0, selector, ...Array(17).fill(0)]));
    assert.equal(result.hands, 4 * 401);
    assert.equal(result.opened, false);
    return { viewport: result.viewport, messages: result.messages, selectors: result.requests.map(request => request[2]), hands: result.hands, settingsWrites: 0 };
  } finally {
    try {
      if (script) await page.cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier: script.identifier });
    } finally { await page.cdp('Emulation.clearDeviceMetricsOverride'); }
  }
}
