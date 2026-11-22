import assert from 'node:assert/strict';

// Run on a new agent-owned Ego page against the local Studio Vite server.
// Install the mock before navigation: a real chooser must never be reached.
export async function verifyLightingPreset(page, url) {
  const origin = new URL(url).origin;
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  function installMock(origin) {
    if (location.origin !== origin) return;
    const hex = text => Uint8Array.from(text.match(/../g), byte => parseInt(byte, 16));
    const tx = hex('8e96ce6af272994858612758e89a7f0195eeed2f');
    const rx = hex('6a6d64663f2ef0430a41ea8f2bfce0e7d5527ba5');
    const preset = new Uint8Array(218);
    preset[0] = 22;
    preset.set([0xba, 0x28], 204); // edited FPS speed 10426
    const zones = hex('ffffffff000101010001400100010a070850');
    const sends = [];
    const replies = [];
    const reports = [{ reportId: 4, items: [{ reportSize: 8, reportCount: 20 }] }];
    let selector, index;
    class Device extends EventTarget {
      vendorId = 0x2233;
      productId = 0x0061;
      collections = [{ usagePage: 0x0c, usage: 0, inputReports: reports, outputReports: reports }];
      opened = false;
      async open() { this.opened = true; }
      async close() { this.opened = false; }
      emit() {
        const fps = selector === 6;
        const count = fps ? 19 : 2;
        if (++index > count) return;
        const payload = new Uint8Array(20);
        payload.set([8, 0, selector, count, 0, index, 0, fps ? 2 : 6]);
        payload.set((fps ? preset : zones).subarray((index - 1) * 12, index * 12), 8);
        replies.push(selector);
        const wire = payload.map((byte, i) => byte ^ rx[i]);
        this.dispatchEvent(Object.assign(new Event('inputreport'), { reportId: 4, data: new DataView(wire.buffer) }));
      }
      async sendReport(id, data) {
        if (!this.opened || id !== 4) throw Error('Unexpected HID report');
        const logical = data.map((byte, i) => byte ^ tx[i]);
        if (logical[0] === 4) { this.emit(); return; }
        sends.push(Array.from(logical));
        if (logical[0] !== 8 || logical[1] !== 0 || ![6, 17].includes(logical[2])) {
          throw Error('An already-active preset may not send a settings command');
        }
        selector = logical[2];
        index = 0;
        this.emit();
      }
    }
    const device = new Device();
    window.lightingPresetMock = { device, preset, sends, replies };
    Object.defineProperty(navigator, 'hid', { value: Object.assign(new EventTarget(), {
      getDevices: async () => [device],
      requestDevice: async () => { throw Error('Real chooser is not allowed in this fixture'); },
    }) });
  }

  await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  let script;
  try {
    script = await page.cdp('Page.addScriptToEvaluateOnNewDocument', { source: `(${installMock.toString()})(${JSON.stringify(origin)});` });
    await page.goto(url);
    assert.equal(new URL(await page.url()).origin, origin);
    const result = await page.evaluate(async () => {
      const mock = window.lightingPresetMock;
      if (!mock) throw Error('Mock was not installed; stopping before UI interaction');
      const poll = async (label, read) => {
        for (let i = 0; i < 100; i++) {
          const found = read();
          if (found) return found;
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        throw Error(`Missing ${label}: ${document.body.innerText.slice(-800)}`);
      };
      const button = label => poll(label, () => [...document.querySelectorAll('button')]
        .find(el => !el.disabled && el.textContent.trim() === label));
      (await button('Request HID permission')).click();
      const select = await poll('Backlight preset', () => document.querySelector('select[aria-label="Backlight preset"]'));
      select.value = '22';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      (await button('Apply preset')).click();
      const message = await poll('preset result', () => [...document.querySelectorAll('[role="status"], [role="alert"]')]
        .find(el => el.getAttribute('role') === 'alert' || el.textContent.includes('Backlight preset 22'))?.textContent);
      return {
        viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth, message,
        sends: mock.sends, replies: mock.replies, speed: mock.preset[204] | (mock.preset[205] << 8), opened: mock.device.opened,
      };
    });
    assert.deepEqual(result.viewport, [1280, 720]);
    assert.ok(result.width <= 1280);
    assert.equal(result.message, 'Backlight preset 22 is already active; no settings were written.');
    assert.deepEqual(result.sends, [6, 17].map(selector => [8, 0, selector, ...Array(17).fill(0)]));
    assert.deepEqual(result.replies, [...Array(19).fill(6), 17, 17]);
    assert.equal(result.speed, 10426);
    assert.equal(result.opened, false);
    return { viewport: result.viewport, message: result.message, requests: [6, 17], settingsWrites: 0, speed: result.speed };
  } finally {
    try {
      if (script) await page.cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier: script.identifier });
    } finally { await page.cdp('Emulation.clearDeviceMetricsOverride'); }
  }
}
