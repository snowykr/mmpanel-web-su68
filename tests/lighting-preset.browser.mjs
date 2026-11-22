import assert from 'node:assert/strict';

// Run on a new agent-owned Ego page against the local Studio Vite server.
// Install the mock before navigation: a real chooser must never be reached.
export async function verifyLightingPreset(page, url) {
  const active = await verifyLighting(page, url, 'preset');
  const inactiveEdited = await verifyLighting(page, url, 'preset-mismatch');
  return { active, inactiveEdited };
}

export async function verifyBacklightBrightness(page, url) {
  const clean = await verifyLighting(page, url, 'brightness');
  const drift = await verifyLighting(page, url, 'brightness-drift');
  return { clean, drift };
}

export function verifyReadOnlyLighting(page, url) {
  return verifyLighting(page, url, 'lighting-readonly');
}

async function verifyLighting(page, url, scenario) {
  const origin = new URL(url).origin;
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  function installMock(origin, scenario) {
    if (location.origin !== origin) return;
    const hex = text => Uint8Array.from(text.match(/../g), byte => parseInt(byte, 16));
    const tx = hex('8e96ce6af272994858612758e89a7f0195eeed2f');
    const rx = hex('6a6d64663f2ef0430a41ea8f2bfce0e7d5527ba5');
    const preset = new Uint8Array(218);
    preset[0] = scenario === 'preset-mismatch' ? 4 : 22;
    preset.set([0xba, 0x28], 204); // edited FPS speed 10426
    const zones = hex(scenario === 'lighting-readonly'
      ? 'ffffff40000101010000400000010a070850' : 'ffffffff000101010001400100010a070850');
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
        if (scenario.startsWith('brightness') && logical[0] === 8 && logical[1] === 0x11) {
          const expected = hex('0811ffffffd8000101010001400100010a070850');
          if (logical.some((byte, i) => byte !== expected[i])) throw Error('Unexpected brightness payload');
          zones.set(logical.subarray(2));
          if (scenario === 'brightness-drift') preset[74] ^= 1;
          return;
        }
        if (logical[0] !== 8 || logical[1] !== 0 || ![6, 17].includes(logical[2])) {
          throw Error('Unexpected settings command in lighting fixture');
        }
        selector = logical[2];
        index = 0;
        this.emit();
      }
    }
    const device = new Device();
    window.lightingPresetMock = { device, preset, sends, replies, scenario };
    Object.defineProperty(navigator, 'hid', { value: Object.assign(new EventTarget(), {
      getDevices: async () => [device],
      requestDevice: async () => { throw Error('Real chooser is not allowed in this fixture'); },
    }) });
  }

  await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  let script;
  try {
    script = await page.cdp('Page.addScriptToEvaluateOnNewDocument', { source: `(${installMock.toString()})(${JSON.stringify(origin)}, ${JSON.stringify(scenario)});` });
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
      if (mock.scenario.startsWith('preset')) {
        const select = await poll('Backlight preset', () => document.querySelector('select[aria-label="Backlight preset"]'));
        if (select.options.length !== 21 || [...select.options].some(option => option.value === '1')) {
          throw Error('Expected only the 21 non-EQ presets in the apply picker');
        }
        select.value = '22';
        select.dispatchEvent(new Event('change', { bubbles: true }));
        (await button('Apply preset')).click();
      } else {
        const warning = await poll('physical lighting note', () => [...document.querySelectorAll('p')].find(p =>
          p.getClientRects().length > 0 && p.textContent.includes('Back Light off also darkened the underglow even though Under Light still read ON.')));
        if (!warning.textContent.includes('not a measurement of the LEDs')) throw Error('Physical lighting note implies an LED measurement');
        (await button('Read lighting zones')).click();
        await poll('reported zone flags', () => [...document.querySelectorAll('[role="status"]')].find(p =>
          p.textContent.startsWith('Reported switches: ') &&
          p.textContent.includes(mock.scenario === 'lighting-readonly' ? 'Under Light OFF' : 'Under Light ON')));
        if (mock.scenario !== 'lighting-readonly') (await button('Set backlight brightness to 216')).click();
      }
      const outcome = mock.scenario.startsWith('preset') ? 'Backlight preset 22' :
        mock.scenario === 'lighting-readonly' ? 'Backlight brightness: 64 (raw).' : 'Backlight brightness is 216';
      const message = await poll('lighting result', () => [...document.querySelectorAll('[role="status"], [role="alert"]')]
        .find(el => el.getAttribute('role') === 'alert' || el.textContent.includes(outcome))?.textContent);
      return {
        viewport: [innerWidth, innerHeight], width: document.documentElement.scrollWidth, message,
        sends: mock.sends, replies: mock.replies, speed: mock.preset[204] | (mock.preset[205] << 8), opened: mock.device.opened,
        reverse: [...document.querySelectorAll('button')].some(el => !el.disabled && el.textContent.trim() === 'Set backlight brightness to 255'),
        zoneWriteControls: [...document.querySelectorAll('button')].filter(el =>
          !el.disabled && /^(Turn (on|off) .* Light|Set backlight brightness to \d+)$/.test(el.textContent.trim())).length,
      };
    });
    assert.deepEqual(result.viewport, [1280, 720]);
    assert.ok(result.width <= 1280);
    assert.equal(result.speed, 10426);
    assert.equal(result.opened, false);
    const requests = scenario.startsWith('preset') ? [6, 17] : scenario === 'lighting-readonly' ? [17] : [17, 17, 6, 17, 6];
    const settings = result.sends.filter(([, command]) => command !== 0);
    assert.deepEqual(result.sends.filter(([, command]) => command === 0),
      requests.map(selector => [8, 0, selector, ...Array(17).fill(0)]));
    assert.deepEqual(result.replies, requests.flatMap(selector => Array(selector === 6 ? 19 : 2).fill(selector)));
    if (scenario.startsWith('preset')) {
      assert.equal(result.message, scenario === 'preset'
        ? 'Backlight preset 22 is already active; no settings were written.'
        : 'The stored parameters for FPS differ from the captured preset. No settings were written.');
      assert.deepEqual(settings, []);
    } else if (scenario === 'lighting-readonly') {
      assert.match(result.message, /Back Light ON.*Under Light OFF.*Enter Light ON.*Single Light ON.*brightness: 64 \(raw\).*writes are disabled/);
      assert.equal(result.zoneWriteControls, 0);
      assert.deepEqual(settings, []);
    } else {
      const drift = scenario === 'brightness-drift';
      assert.deepEqual(settings, [[...Buffer.from('0811ffffffd8000101010001400100010a070850', 'hex')]]);
      assert.equal(result.sends.indexOf(settings[0]), 3);
      assert.equal(result.reverse, !drift);
      if (drift) assert.match(result.message, /not confirmed by complete readback of pages 0x06 and 0x11.*nothing was restored/);
      else assert.match(result.message, /page 0x11 exact readback; page 0x06 unchanged/);
    }
    return { viewport: result.viewport, message: result.message, requests, settingsWrites: settings.length, speed: result.speed };
  } finally {
    try {
      if (script) await page.cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier: script.identifier });
    } finally { await page.cdp('Emulation.clearDeviceMetricsOverride'); }
  }
}
