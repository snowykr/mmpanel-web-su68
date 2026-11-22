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
    const render = (snapshot, options = {}) => act(() => root.render(React.createElement(LiveSnapshot, { ...props, snapshot, ...options })));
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
      const persistenceNotice = [...host.querySelectorAll('p')].some(p => p.getClientRects().length > 0 &&
        p.textContent.includes('A verified M1 RT Head edit was lost after USB reconnect. Reread the bank after reconnecting.'));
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
      const outcomes = [{ row: 2, column: 1, state: 'verified' }, { row: 4, column: 5, state: 'stopped' },
        { row: 0, column: 0, state: 'skipped' }, { row: 0, column: 1, state: 'not-attempted' }];
      const batch = { field: 'fixedPress', value: 220, applied: 1, skipped: 1, failure: { message: 'Stopped', outcomes }, readback: null };
      const readbackRows = () => [...host.querySelectorAll('caption')].find(caption => caption.textContent === 'Partial batch outcomes')
        .closest('table').tBodies[0].rows;
      await render(null, { batch, status: 'error' });
      const unresolved = [...readbackRows()].map(row => row.cells[2].textContent);
      await render(matrix(220), { batch: { ...batch, readback: { records: outcomes.map((outcome, i) => ({ ...outcome, changedBytes: i === 1 ? 1 : 0 })), outsideChangedBytes: 2 } } });
      const reconciliation = [...readbackRows()].map(row => [...row.cells].slice(1).map(cell => cell.textContent));
      const collateral = host.textContent.includes('2 changed byte(s) outside the selected records.');
      return { initial, persistenceNotice, draftBeforeGrid, grid, returned, draftBeforeDropdown, dropdown, draftBeforeRefresh, refreshed, unresolved, reconciliation, collateral, applyCalls,
        width: innerWidth, height: innerHeight };
    } finally {
      await act(() => root.unmount());
      globalThis.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
      host.remove();
    }
  });
  assert.deepEqual(result, {
    initial: ['2:1', 180, true], persistenceNotice: true, draftBeforeGrid: ['2:1', 190, false], grid: ['4:5', 240, true],
    returned: ['2:1', 180, true], draftBeforeDropdown: ['2:1', 191, false], dropdown: ['4:5', 240, true],
    draftBeforeRefresh: ['2:1', 192, false], refreshed: ['2:1', 220, true],
    unresolved: Array(4).fill('Not compared'),
    reconciliation: [['Applied and verified', 'Matches verified edit'], ['Stopped here (edit unverified)', '1 byte(s) differ from pre-batch record'],
      ['Skipped (already at requested value)', 'Matches pre-batch record'], ['Not attempted', 'Matches pre-batch record']], collateral: true, applyCalls: 0,
    width: 1280, height: 720,
  });
  return result;
}
