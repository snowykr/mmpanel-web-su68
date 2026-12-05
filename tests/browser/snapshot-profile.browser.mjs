import assert from 'node:assert/strict';

// Run on an agent-owned Ego page pointing to the local Studio Vite dev server.
export async function verifySnapshotProfiles(page) {
  const result = await page.evaluate(async () => {
    // Use the same pre-bundled React module URLs as the app, so there is one React.
    const dep = async (source, name) => (await (await fetch(source)).text()).match(new RegExp(`"(/node_modules/\\.vite/deps/${name}\\.js[^"]*)"`))[1];
    const { default: React } = await import(await dep('/src/sections/Profiles.tsx', 'react'));
    const { default: { createRoot } } = await import(await dep('/src/main.tsx', 'react-dom_client'));
    const { LiveProfiles } = await import('/src/sections/Profiles.tsx');
    const { readStoredProfile } = await import('/src/snapshotProfile.ts');
    const storageKey = 'su68.profiles.v1';
    const oldStorage = localStorage.getItem(storageKey);
    const oldAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
    const oldClick = HTMLAnchorElement.prototype.click;
    const oldCreateUrl = URL.createObjectURL;
    const host = document.body.appendChild(document.createElement('div'));
    let root = createRoot(host);
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.removeItem(storageKey);
    let exportBlob;
    let download;
    URL.createObjectURL = blob => { exportBlob = blob; return oldCreateUrl.call(URL, blob); };
    HTMLAnchorElement.prototype.click = function () { download = this.download; };

    const data = (bank, changed = false, crc = 7) => {
      const rawBank = new Uint8Array(1052);
      const records = Array.from({ length: 75 }, (_, slot) => ({
        row: Math.floor(slot / 15), column: slot % 15,
        rtFlag: 0, rtHead: 0, rtPress: 0, rtRelease: 0, fixedPress: 0, fixedRelease: 0, fixedDead: 0,
      }));
      if (changed) { rawBank[8] = records[0].fixedPress = 200; rawBank[1051] = 9; }
      return { bank, crc, activeMagneticLayer: 0, rawBank, records };
    };
    // Spies: opening, comparing and exporting a profile must neither run a plan nor read.
    let writes = 0;
    const render = snapshot => React.act(() => root.render(React.createElement(LiveProfiles, {
      snapshot, reading: false, debug: true, scene: null, onRunPlan: () => { writes++; }, onReadScene: () => { writes++; },
    })));
    const library = () => host.querySelector('[aria-label="Profile library"]');
    const openProfile = () => host.querySelector('section[aria-label="Opened snapshot"]');
    const click = predicate => React.act(() => Array.from(library().querySelectorAll('button')).find(predicate).click());
    try {
      await render(data(1));
      const name = library().querySelector('input[type=text]');
      await React.act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(name, 'Fresh M1');
        name.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await click(button => button.textContent === 'Save current snapshot');
      const persisted = JSON.parse(localStorage.getItem(storageKey));
      await React.act(() => root.unmount());
      root = createRoot(host);
      await render(data(2));
      await click(button => button.getAttribute('aria-label') === 'Open Fresh M1');
      const sameBankRequired = openProfile().textContent.includes('Read M1 under Key travel to compare');
      await render(data(1));
      const same = openProfile().textContent.includes('All bank bytes match the current M1 snapshot');
      const tokenLabel = openProfile().textContent.includes('Cache token 0x00000007');
      await render(data(1, false, 9));
      const tokenOnly = ['All bank bytes match the current M1 snapshot', 'The reported cache token differs.']
        .every(value => openProfile().textContent.includes(value));
      await render(data(1, true));
      const text = openProfile().textContent;
      const bytesOnly = ['1 changed record(s); 1 changed trailing byte(s).', 'Row 0, column 0', '[8] 00 → c8', '[1051] 00 → 09']
        .every(value => text.includes(value)) && !text.includes('The reported cache token differs.');
      await click(button => button.textContent === 'Export opened profile JSON');
      const exported = JSON.parse(await exportBlob.text());
      const validExport = readStoredProfile(exported)?.name === 'Fresh M1';
      const importFile = async (filename, payload) => {
        const input = library().querySelector('input[type=file]');
        const file = new File([JSON.stringify(payload)], filename, { type: 'application/json' });
        const done = new Promise(resolve => {
          const text = file.text.bind(file);
          file.text = async () => {
            const content = await text();
            setTimeout(resolve, 0);
            return content;
          };
        });
        const transfer = new DataTransfer();
        transfer.items.add(file);
        await React.act(async () => {
          input.files = transfer.files;
          input.dispatchEvent(new Event('change', { bubbles: true }));
          await done;
        });
      };
      await importFile('Imported.json', exported.snapshot);
      const validImport = openProfile().textContent.includes('Imported') && library().querySelector('[aria-label="Open Imported"]') !== null;
      const invalid = structuredClone(exported.snapshot);
      invalid.records[0].fixedPress = 99;
      await importFile('Invalid.json', invalid);
      const rejectedImport = library().querySelector('[role=alert]')?.textContent.includes('Not a consistent SU68 matrix snapshot') &&
        library().querySelector('[aria-label="Open Invalid"]') === null;
      return { sameBankRequired, same, tokenLabel, tokenOnly, bytesOnly, download, exported, saved: persisted[0], validExport, validImport, rejectedImport, writes, size: [innerWidth, innerHeight], scrollWidth: document.documentElement.scrollWidth };
    } finally {
      await React.act(() => root.unmount());
      HTMLAnchorElement.prototype.click = oldClick;
      URL.createObjectURL = oldCreateUrl;
      globalThis.IS_REACT_ACT_ENVIRONMENT = oldAct;
      if (oldStorage === null) localStorage.removeItem(storageKey); else localStorage.setItem(storageKey, oldStorage);
      host.remove();
    }
  });
  const { scrollWidth, exported, saved, ...verified } = result;
  assert.ok(scrollWidth <= 1280);
  assert.deepEqual(exported, saved);
  assert.equal(exported.snapshot.rawBank.length, 1052);
  assert.ok(exported.snapshot.rawBank.every(byte => byte === 0));
  assert.equal(exported.snapshot.crc, 7);
  assert.deepEqual(verified, { sameBankRequired: true, same: true, tokenLabel: true, tokenOnly: true, bytesOnly: true, download: 'su68-m1-profile.json',
    validExport: true, validImport: true, rejectedImport: true, writes: 0, size: [1280, 720] });
  return result;
}
