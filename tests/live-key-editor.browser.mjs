import assert from 'node:assert/strict';

// Run on an agent-owned Ego page pointing to the local Studio Vite dev server.
// This mounts the real UI with controlled snapshots and never touches WebHID.
export async function verifyLiveKeyEditor(page) {
  const result = await page.evaluate(async () => {
    const { default: React } = await import('/node_modules/.vite/deps/react.js');
    const { default: { createRoot } } = await import('/node_modules/.vite/deps/react-dom_client.js');
    const { act } = React;
    const { LiveSnapshot } = await import('/src/LiveSnapshot.tsx');
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    const previousActEnvironment = globalThis.IS_REACT_ACT_ENVIRONMENT;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;

    const matrix = fixedPress => ({
      bank: 1, activeMagneticLayer: 0, crc: 0, rawBank: new Uint8Array(1052),
      records: [
        { row: 2, column: 1, fixedPress, fixedRelease: 30, fixedDead: 0, rtFlag: 0, rtHead: 50, rtPress: 30, rtRelease: 30 },
        { row: 4, column: 5, fixedPress: 240, fixedRelease: 30, fixedDead: 0, rtFlag: 0, rtHead: 60, rtPress: 31, rtRelease: 29 },
      ],
    });
    let applyCalls = 0;
    const props = {
      status: 'ready', error: null, recoveryBaseline: null, batch: null, m2SpaceHead: null,
      restorePosition: null, bank: 1, firmware: null, pageCrcs: null, page: null, remap: null,
      lighting: null, fpsSpeed: null, trace: [], canRestore: false, onApply: () => { applyCalls++; },
    };
    const render = snapshot => act(() => root.render(React.createElement(LiveSnapshot, { ...props, snapshot })));
    const select = () => [...host.querySelectorAll('label')].find(label => label.firstElementChild?.textContent === 'Matrix key').querySelector('select');
    const field = () => [...host.querySelectorAll('label')].find(label => label.firstElementChild?.textContent === 'Fixed press (raw)').querySelector('input');
    const apply = () => [...host.querySelectorAll('button')].find(button => button.textContent === 'Apply key edit');
    const capture = () => [select().value, Number(field().value), apply().disabled];
    const choose = value => act(() => {
      select().value = value;
      select().dispatchEvent(new Event('change', { bubbles: true }));
    });
    const edit = value => act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field(), String(value));
      field().dispatchEvent(new Event('input', { bubbles: true }));
    });
    const byGrid = () => act(() => host.querySelector('button[aria-label="SPACE, row 4, column 5"]').click());

    try {
      await render(matrix(180));
      await choose('2:1');
      const initial = capture();
      await edit(190);
      const draftBeforeGrid = capture();
      await byGrid();
      const grid = capture();
      await choose('2:1');
      const returned = capture();
      await edit(191);
      const draftBeforeDropdown = capture();
      await choose('4:5');
      const dropdown = capture();
      await choose('2:1');
      await edit(192);
      const draftBeforeRefresh = capture();
      await render(matrix(220));
      const refreshed = capture();
      return { initial, draftBeforeGrid, grid, returned, draftBeforeDropdown, dropdown, draftBeforeRefresh, refreshed, applyCalls,
        width: innerWidth, height: innerHeight };
    } finally {
      await act(() => root.unmount());
      globalThis.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
      host.remove();
    }
  });
  assert.deepEqual(result, {
    initial: ['2:1', 180, true], draftBeforeGrid: ['2:1', 190, false], grid: ['4:5', 240, true],
    returned: ['2:1', 180, true], draftBeforeDropdown: ['2:1', 191, false], dropdown: ['4:5', 240, true],
    draftBeforeRefresh: ['2:1', 192, false], refreshed: ['2:1', 220, true], applyCalls: 0,
    width: 1280, height: 720,
  });
  return result;
}
