import assert from 'node:assert/strict';

// Run on an agent-owned Ego page pointing to the local Studio Vite dev server.
// This mounts the real UI with controlled snapshots and never touches WebHID.
export async function verifyLiveKeyEditor(page) {
  const result = await page.evaluate(async () => {
    // Use the same pre-bundled React module URLs as the app, so there is one React.
    const dep = async (source, name) => (await (await fetch(source)).text()).match(new RegExp(`"([^"]*/\\.vite/deps/${name}\\.js[^"]*)"`))[1];
    const { default: React } = await import(await dep('/src/sections/KeyTravel.tsx', 'react'));
    const { default: { createRoot } } = await import(await dep('/src/main.tsx', 'react-dom_client'));
    const { act } = React;
    const { KeyTravel } = await import('/src/sections/KeyTravel.tsx');
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    const previousActEnvironment = globalThis.IS_REACT_ACT_ENVIRONMENT;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;

    // A (2,1) with the given actuation point and SPACE (4,5) at 240.
    const matrix = fixedPress => ({
      bank: 1, activeMagneticLayer: 0, crc: 0, rawBank: new Uint8Array(1052),
      records: [
        { row: 2, column: 1, fixedPress, fixedRelease: 30, fixedDead: 0, rtFlag: 0, rtHead: 50, rtPress: 30, rtRelease: 30 },
        { row: 4, column: 5, fixedPress: 240, fixedRelease: 30, fixedDead: 0, rtFlag: 0, rtHead: 60, rtPress: 31, rtRelease: 29 },
      ],
    });
    // Every onApply call: the position and the whole record to write.
    const applied = [];
    const patches = [];
    const batches = [];
    // Debug mode shows the matrix-key select the test drives besides the board.
    const props = {
      status: 'ready', debug: true, batch: null, restorePosition: null, bank: 1, canRestore: false,
      onApplyMagneticBatch: (positions, change) => { batches.push([positions.length, change.field, change.value, change.rtOn]); },
      onApply: (row, column, patch) => { applied.push([row, column, patch.fixedPress, patch.rtFlag, patch.rtHead]); patches.push(patch); },
    };
    const render = (snapshot, options = {}) => act(() => root.render(React.createElement(KeyTravel, { ...props, snapshot, ...options })));
    // A Studio dropdown: the combobox named by the field's label; its value is data-value.
    const dropdownOf = (scope, label) => [...scope.querySelectorAll('.field')].find(el => el.firstElementChild?.textContent === label)?.querySelector('[role="combobox"]');
    const pick = async (combobox, value) => {
      await act(() => combobox.click());
      await act(() => document.getElementById(combobox.getAttribute('aria-controls')).querySelector(`[role="option"][data-value="${value}"]`).click());
    };
    const select = () => dropdownOf(host, 'Matrix key');
    const field = () => host.querySelector('input[aria-label="Actuation point (mm)"]');
    const slider = () => host.querySelector('input[type="range"][aria-label="Actuation point"]');
    const capture = () => [select().dataset.value, field().value, slider().getAttribute('aria-valuetext'), applied.length];
    const choose = value => pick(select(), value);
    const setValue = (input, value) => Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, String(value));
    const type = value => act(() => {
      setValue(field(), value);
      field().dispatchEvent(new Event('input', { bubbles: true }));
    });
    const leave = () => act(() => { field().dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
    const escape = () => act(() => { field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    const drag = value => act(() => {
      setValue(slider(), value);
      slider().dispatchEvent(new Event('input', { bubbles: true }));
    });
    const release = () => act(() => { slider().dispatchEvent(new Event('change', { bubbles: true })); });
    const byGrid = () => act(() => host.querySelector('button[aria-label="SPACE, row 4, column 5"]').click());

    try {
      const first = matrix(180);
      await render(first);
      await choose('2:1');
      const initial = capture();
      // Typing writes nothing until the field is left; Escape drops the text.
      await type('0.95');
      const typing = capture();
      await escape();
      const escaped = capture();
      // Leaving the field writes the whole record once, with only that field changed.
      await type('0.95');
      await leave();
      const committed = capture();
      // The same value, text that is not a value, and a value outside the field write nothing.
      await type('0.900');
      await leave();
      await type('-1');
      await leave();
      await type('400');
      await leave();
      const refusedTexts = capture();
      // While the write runs the committed value stays shown and the controls are disabled.
      await type('1');
      await leave();
      await render(first, { status: 'reading' });
      const writing = [...capture(), field().disabled, slider().disabled];
      await render(matrix(200));
      const written = capture();
      // The slider shows the dragged value at once and writes on release, never while dragging.
      await drag(300);
      const dragging = capture();
      await release();
      const released = capture();
      // The other key, by the board and by the select: its own stored values, no write.
      await byGrid();
      const grid = capture();
      await choose('2:1');
      // A stored value off the 0.05 mm slider grid is shown exactly and is not rewritten by selecting the key.
      await render(matrix(185));
      const offGrid = capture();
      // The rapid trigger switch writes at once.
      await act(() => host.querySelector('[role="switch"][aria-label="Rapid trigger"]').click());
      const lastApplied = applied.at(-1);
      const boardValue = host.querySelector('button[aria-label="A, row 2, column 1"] .key-value').textContent;
      // Typed text is dropped when another task disables the field: it was never written.
      await type('1.1');
      await render(matrix(185), { status: 'reading' });
      await render(matrix(185));
      const droppedOnDisable = [field().value, applied.length];
      // Debug mode takes any value of the 16-bit field; otherwise a typed value must lie in the slider's
      // range, so the raw number typed by habit (180 would be 180 mm) is refused. A stored value beyond
      // the range is still shown exactly.
      await type('5');
      await leave();
      const debugBeyond = applied.at(-1);
      await render(matrix(1200), { debug: false });
      const storedBeyond = [field().value, field().type, slider().value];
      // A stored RT head between Off and the floor (raw 9, 0.045 mm) is outside too: a text field.
      await render({ ...matrix(1200), records: matrix(1200).records.map((record, i) => i === 0 ? { ...record, rtHead: 9 } : record) }, { debug: false });
      const headInGap = [host.querySelector('input[aria-label="RT head (mm)"]').type, host.querySelector('input[aria-label="Actuation point (mm)"]').type];
      await render(matrix(1200), { debug: false });
      // An arrow key never pulls a stored value beyond the range into it: on 6.000 mm (above the
      // field's 2.000) neither ArrowUp nor ArrowDown does anything, and leaving the field writes nothing.
      const beforeBeyond = applied.length;
      const beyondAfter = [];
      for (const key of ['ArrowUp', 'ArrowDown']) {
        await act(() => { field().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); });
        beyondAfter.push(field().value);
        await leave();
      }
      // Nor can the browser's own step (spin buttons, wheel): the field is a text field for it.
      beyondAfter.push(field().type);
      // The slider shows it at its end (2.000): its keys do nothing either. The key's default is
      // prevented, and a step the browser made anyway (here simulated) is not taken or written.
      const sliderKeys = [];
      const keysOnSlider = async () => {
        for (const key of ['ArrowDown', 'End']) {
          const down = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
          await act(() => { slider().dispatchEvent(down); });
          await act(() => { setValue(slider(), 390); slider().dispatchEvent(new Event('input', { bubbles: true })); });
          await act(() => { slider().dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true })); });
          sliderKeys.push([down.defaultPrevented, slider().getAttribute('aria-valuetext')]);
        }
      };
      await keysOnSlider();
      // Debug mode: the field takes 6.000 mm, the slider still ends at 2.000.
      await render(matrix(1200), { debug: true });
      await keysOnSlider();
      const beyondStep = [...beyondAfter, field().value, applied.length - beforeBeyond, sliderKeys];
      // A deliberate drag still replaces the value: one write. So does one with Shift held, which
      // commits when Shift is released (a modifier is not a key that moves the slider).
      await render(matrix(1200), { debug: false });
      await drag(380);
      await release();
      await render(matrix(1200), { debug: false });
      await act(() => { slider().dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', bubbles: true, cancelable: true })); });
      await drag(360);
      await release();
      await act(() => { slider().dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', bubbles: true })); });
      const beyondDrag = [applied.length - beforeBeyond, applied.at(-2)?.[2], applied.at(-1)?.[2]];
      // The slider runs top to bottom, deeper further down, and Studio steps it itself: ArrowDown
      // goes one slider step deeper, End to the slider's end, each written on the key's release.
      await render(matrix(180), { debug: false });
      const keyOnSlider = async key => {
        await act(() => { slider().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); });
        await act(() => { slider().dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true })); });
        return applied.at(-1)?.[2];
      };
      const beforeSliderKeys = applied.length;
      const sliderSteps = [await keyOnSlider('ArrowDown'), await keyOnSlider('End'), await keyOnSlider('Home'), applied.length - beforeSliderKeys];
      // The buttons beside the slider step by 0.005 mm; quick presses are written once, after a pause.
      const pause = () => act(() => new Promise(resolve => setTimeout(resolve, 900)));
      const stepButton = (label, which) => host.querySelector(`button[aria-label="${label}: ${which}"]`);
      const headField = () => host.querySelector('input[type="number"][aria-label="RT head (mm)"]');
      const beforePresses = applied.length;
      for (let i = 0; i < 5; i++) await act(() => stepButton('Actuation point', 'more').click());
      const pressing = [field().value, applied.length - beforePresses];
      await pause();
      const pressed = [applied.length - beforePresses, applied.at(-1)?.[2]];
      // RT head: "more" from Off goes to 0.050 (the floor) and turns rapid trigger on with it.
      await render({ ...matrix(180), records: matrix(180).records.map((record, i) => i === 0 ? { ...record, rtHead: 0 } : record) }, { debug: false });
      await act(() => stepButton('RT head', 'more').click());
      const headFromOff = headField().value;
      await pause();
      const headPressed = applied.at(-1)?.slice(3);
      // A stored value outside the range: neither button moves it, and nothing is written.
      await render(matrix(1200), { debug: false });
      const beforeOutside = applied.length;
      await act(() => stepButton('Actuation point', 'less').click());
      await act(() => stepButton('Actuation point', 'more').click());
      await pause();
      const outsidePresses = [field().value, applied.length - beforeOutside];
      // A press waiting for its pause is never written to another key: selecting SPACE inside the
      // pause drops it (in a browser, focus leaving the column writes it to its own key first).
      await render(matrix(180), { debug: false });
      const beforeSwitch = applied.length;
      await act(() => stepButton('Actuation point', 'more').click());
      await byGrid();
      await pause();
      const switchedInPause = [applied.length - beforeSwitch, field().value];
      // Leaving the column writes a pending press at once, to its own key.
      await act(() => host.querySelector('button[aria-label^="A, row 2, column 1"]').click());
      const beforeLeave = applied.length;
      await act(() => stepButton('Actuation point', 'more').click());
      await act(() => { stepButton('Actuation point', 'more').dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
      const leftColumn = [applied.length - beforeLeave, applied.at(-1)?.slice(0, 3)];
      // The same for another bank shown inside the pause (M2's snapshot under the M2 tab).
      await render(matrix(180), { debug: false });
      const beforeBank = applied.length;
      await act(() => stepButton('Actuation point', 'more').click());
      await render({ ...matrix(180), bank: 2 }, { bank: 2, debug: false });
      await pause();
      const bankInPause = [applied.length - beforeBank, field().value];
      await render(matrix(180), { bank: 1, debug: false });
      const before = applied.length;
      for (const text of ['180', '5', '2.005', '2.001', '0.049', '0.01']) { await type(text); await leave(); }
      const refusedOutside = applied.length - before;
      await type('2');
      await leave();
      const insideRange = applied.at(-1);
      // RT head and RT press share the 3.400 mm of travel, as in the stock RT view: a value that
      // would exceed it pulls the other one back, shown while typing and written in the same record.
      const rt = label => host.querySelector(`input[aria-label="${label} (mm)"]`);
      const typeIn = (label, value) => act(() => { setValue(rt(label), value); rt(label).dispatchEvent(new Event('input', { bubbles: true })); });
      const leaveOf = label => act(() => { rt(label).dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
      const pairOf = patch => [patch.rtHead, patch.rtPress, patch.rtRelease];
      await render(matrix(180), { debug: false });
      const ranges = ['RT press', 'RT release', 'RT head'].map(label => host.querySelector(`input[type="range"][aria-label="${label}"]`).max);
      // Changing an RT value turns rapid trigger on, as stock's RT view does when it saves: the
      // switch shows it while typing and the flag goes in the same record. Typing the stored value
      // previews nothing.
      const rtSwitch = () => host.querySelector('button[role="switch"]').getAttribute('aria-checked');
      const switchBefore = rtSwitch();
      await typeIn('RT press', '0.15');
      const switchSame = rtSwitch();
      await typeIn('RT press', '3.4');
      const pressPreview = [rt('RT head').value, host.querySelector('.travel-zero')?.textContent ?? ''];
      const switchPreview = rtSwitch();
      await leaveOf('RT press');
      const pressToTop = pairOf(patches.at(-1));
      const rtAuto = [switchBefore, switchSame, switchPreview, patches.at(-1).rtFlag];
      // Release is independent, and a head that still fits moves nothing else.
      await typeIn('RT release', '3.4');
      await leaveOf('RT release');
      const releaseToTop = pairOf(patches.at(-1));
      rtAuto.push(patches.at(-1).rtFlag);
      // An actuation edit leaves the flag alone.
      const actuation = host.querySelector('input[aria-label="Actuation point (mm)"]');
      await act(() => { setValue(actuation, '1'); actuation.dispatchEvent(new Event('input', { bubbles: true })); });
      await act(() => { actuation.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
      rtAuto.push(patches.at(-1).fixedPress, patches.at(-1).rtFlag);
      await typeIn('RT head', '1.5');
      await leaveOf('RT head');
      const headFits = pairOf(patches.at(-1));
      // The head takes 0 (off) or 0.050 mm and above: a value between them is refused.
      // That holds for a value that would round onto 0.050 mm or onto zero, and whether the
      // input event carries an inputType (typing) or not (a plain event, as some entries send).
      const beforeLow = patches.length;
      const lowInvalid = [];
      for (const [text, init] of [['0.02', undefined], ['0.049', undefined], ['0.001', undefined], ['0.02', { inputType: 'insertText' }]]) {
        await act(() => { setValue(rt('RT head'), text); rt('RT head').dispatchEvent(init ? new InputEvent('input', { bubbles: true, ...init }) : new Event('input', { bubbles: true })); });
        lowInvalid.push(rt('RT head').value, rt('RT head').getAttribute('aria-invalid'));
        await leaveOf('RT head');
      }
      const headLow = [lowInvalid.join(' '), patches.length - beforeLow];
      // The arrow keys step by 0.005 mm and cross the gap in one step: from the stored 0.250 down
      // to 0.245, and (below) between off and 0.050 in both directions.
      const arrow = key => act(() => { rt('RT head').dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); });
      const escapeHead = () => act(() => { rt('RT head').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
      await arrow('ArrowDown');
      const headSteps = [rt('RT head').value];
      await escapeHead();
      // A press that leaves less than 0.050 mm for the head turns the head off, in the preview and in the write.
      await typeIn('RT press', '3.375');
      headLow.push(rt('RT head').value);
      await leaveOf('RT press');
      headLow.push(...pairOf(patches.at(-1)));
      // From press 3.400 with the head off: raising the head lowers the press by as much.
      const writesBeforeSteps = patches.length;
      const full = matrix(180);
      full.records[0] = { ...full.records[0], rtHead: 0, rtPress: 680 };
      await render(full, { debug: false });
      const headOff = host.querySelector('.travel-zero')?.textContent ?? '';
      await arrow('ArrowUp');
      headSteps.push(rt('RT head').value);
      await arrow('ArrowUp');
      headSteps.push(rt('RT head').value);
      await arrow('ArrowDown');
      await arrow('ArrowDown');
      headSteps.push(rt('RT head').value, patches.length - writesBeforeSteps);
      await escapeHead();
      await typeIn('RT head', '0.05');
      const headPreview = rt('RT press').value;
      await leaveOf('RT head');
      const headSmall = pairOf(patches.at(-1));
      await typeIn('RT head', '1.5');
      await leaveOf('RT head');
      const headToTop = pairOf(patches.at(-1));
      const writesForPair = patches.length;
      // Debug mode writes exactly what is entered.
      await render(full, { debug: true });
      await typeIn('RT head', '1.5');
      await leaveOf('RT head');
      const debugPair = pairOf(patches.at(-1));
      rtAuto.push(patches.at(-1).rtFlag);
      // A stored pair beyond the limit is shown exactly, and showing it writes nothing.
      const over = matrix(180);
      over.records[0] = { ...over.records[0], rtHead: 300, rtPress: 680 };
      const beforeOver = patches.length;
      await render(over, { debug: false });
      const storedOver = [rt('RT head').value, rt('RT press').value, patches.length - beforeOver];
      // A stored head above its range gives way to the head's top at most, in the preview and in the write.
      const high = matrix(180);
      high.records[0] = { ...high.records[0], rtHead: 400, rtPress: 400 };
      await render(high, { debug: false });
      await typeIn('RT press', '1.5');
      const highPreview = rt('RT head').value;
      await leaveOf('RT press');
      const highWritten = pairOf(patches.at(-1));
      // Several keys never moves the other field of the pair: a value that would need a key's other
      // field to give way is refused with the key named, and nothing is sent.
      const many = matrix(180);
      many.records.push(...[2, 3, 4].map(column => ({ ...many.records[0], column })));
      await render(many, { debug: false });
      await act(() => [...host.querySelectorAll('[role="tab"]')].find(el => el.textContent.trim() === 'Several keys').click());
      const several = () => host.querySelector('section[aria-label="Several keys"]');
      await pick(dropdownOf(several(), 'Setting'), 'rtPress');
      const newPress = () => several().querySelector('input[aria-label="New RT press (mm)"]');
      const setNew = async value => {
        await act(() => {
          setValue(newPress(), value);
          newPress().dispatchEvent(new Event('input', { bubbles: true }));
        });
        await act(() => { newPress().dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
      };
      await act(() => host.querySelector('[aria-label="Keys to edit together"] button[aria-label^="A, row 2, column 1"]').click());
      const applyButton = () => [...several().querySelectorAll('button')].find(el => el.textContent.trim().startsWith('Apply RT press'));
      await setNew('3.4');
      // Four keys over the limit: three are named, the rest counted.
      const others = async () => { for (const name of ['S', 'D', 'F']) await act(() => host.querySelector(`[aria-label="Keys to edit together"] button[aria-label^="${name}, row 2"]`).click()); };
      await others();
      const batchMany = several().querySelector('p.status')?.textContent.replace(/\s+/g, ' ').trim() ?? '';
      await others();
      const batchRefused = [applyButton().disabled, several().querySelector('p.status')?.textContent.replace(/\s+/g, ' ').trim() ?? '', batches.length];
      await setNew('3.15');
      const batchAllowed = [applyButton().disabled, several().querySelector('p.status') === null];
      await act(() => applyButton().click());
      const batchSent = batches.at(-1);
      // Apply inside the pause of a less/more press sends the value shown, not the one before it.
      // (3.150 is the most A's RT head allows, so the press goes down.)
      await act(() => host.querySelector('section[aria-label="Several keys"] button[aria-label="New RT press: less"]').click());
      const pressedBatchText = applyButton().textContent.trim();
      await act(() => applyButton().click());
      const batchPressed = batches.at(-1).slice(0, 3);
      // Back to 3.150 for what follows (leaving the field writes the value it shows).
      await act(() => host.querySelector('section[aria-label="Several keys"] button[aria-label="New RT press: more"]').click());
      await act(() => { newPress().dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
      // An RT value also turns rapid trigger on: A, already at the value with rapid trigger off,
      // still counts as a change. In debug mode the batch is the one raw field, and A is skipped.
      const willChange = () => several().querySelector('.button-row .hint')?.textContent ?? '';
      const atValue = { ...many, records: many.records.map(record => ({ ...record, rtPress: 630 })) };
      await render(atValue, { debug: false });
      const batchFlagOnly = [applyButton().disabled, willChange()];
      await act(() => applyButton().click());
      const batchFlagSent = batches.at(-1);
      // A flag-only key whose stored pair is over the travel is refused like any other.
      await render({ ...many, records: many.records.map(record => ({ ...record, rtPress: 630, rtHead: 100 })) }, { debug: false });
      const batchFlagOver = [applyButton().disabled, several().querySelector('p.status')?.textContent.replace(/\s+/g, ' ').trim() ?? ''];
      await render(atValue, { debug: true });
      const batchDebug = [applyButton().disabled, willChange()];
      await render({ ...many, records: many.records.map(record => ({ ...record, rtPress: 600 })) }, { debug: true });
      await act(() => applyButton().click());
      const batchDebugSent = batches.at(-1);
      await render(many, { debug: false });
      // RT head 0 reads Off in this editor too.
      await pick(dropdownOf(several(), 'Setting'), 'rtHead');
      const newHead = several().querySelector('input[aria-label="New RT head (mm)"]');
      await act(() => { setValue(newHead, '0'); newHead.dispatchEvent(new Event('input', { bubbles: true })); });
      await act(() => { newHead.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
      const batchHeadOff = [several().querySelector('.travel-zero')?.textContent ?? '', applyButton()?.textContent ?? [...several().querySelectorAll('button')].find(el => el.textContent.trim().startsWith('Apply'))?.textContent.trim()];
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
      return { initial, typing, escaped, committed, refusedTexts, writing, written, dragging, released, grid, offGrid, lastApplied, boardValue,
        droppedOnDisable, debugBeyond, storedBeyond, headInGap, beyondStep, beyondDrag, sliderSteps, pressing, pressed, headFromOff, headPressed, outsidePresses, switchedInPause, leftColumn, bankInPause, refusedOutside, insideRange, ranges, pressPreview, rtAuto, pressToTop, releaseToTop, headFits, headLow, headSteps, headOff,
        headPreview, headSmall, headToTop, debugPair, storedOver, highPreview, highWritten, batchMany, batchRefused, batchAllowed, batchSent, pressedBatchText, batchPressed, batchFlagOnly, batchFlagSent, batchFlagOver, batchDebug, batchDebugSent, batchHeadOff, applied: applied.slice(0, 4), unresolved, reconciliation, collateral, width: innerWidth, height: innerHeight };
    } finally {
      await act(() => root.unmount());
      globalThis.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
      host.remove();
    }
  });
  assert.deepEqual(result, {
    initial: ['2:1', '0.900', '0.900 mm', 0], typing: ['2:1', '0.95', '0.950 mm', 0], escaped: ['2:1', '0.900', '0.900 mm', 0],
    committed: ['2:1', '0.900', '0.900 mm', 1], refusedTexts: ['2:1', '0.900', '0.900 mm', 1],
    writing: ['2:1', '1.000', '1.000 mm', 2, true, true], written: ['2:1', '1.000', '1.000 mm', 2],
    dragging: ['2:1', '1.500', '1.500 mm', 2], released: ['2:1', '1.000', '1.000 mm', 3],
    grid: ['4:5', '1.200', '1.200 mm', 3], offGrid: ['2:1', '0.925', '0.925 mm', 3],
    lastApplied: [2, 1, 185, 1, 50], boardValue: '0.925',
    droppedOnDisable: ['0.925', 4], debugBeyond: [2, 1, 1000, 0, 50],
    beyondStep: ['6.000', '6.000', 'text', '6.000', 0, [[true, '6.000 mm'], [true, '6.000 mm'], [true, '6.000 mm'], [true, '6.000 mm']]],
    beyondDrag: [2, 380, 360],
    sliderSteps: [190, 400, 10, 3], pressing: ['0.925', 0], pressed: [1, 185], headFromOff: '0.050', headPressed: [1, 10],
    outsidePresses: ['6.000', 0], switchedInPause: [0, '1.200'], leftColumn: [1, [2, 1, 181]], bankInPause: [0, '0.900'],
    storedBeyond: ['6.000', 'text', '400'], headInGap: ['text', 'text'], refusedOutside: 0, insideRange: [2, 1, 400, 0, 50],
    // Off, still off for the stored value, previewed on, written on (press, release); actuation 1.000 keeps off; debug keeps off.
    rtAuto: ['false', 'false', 'true', 1, 1, 200, 0, 0],
    ranges: ['680', '680', '300'], pressPreview: ['0.000', 'Off'], pressToTop: [0, 680, 30], releaseToTop: [50, 30, 680], headFits: [300, 30, 30],
    headLow: ['0.02 true 0.049 true 0.001 true 0.02 true', 0, '0.000', 0, 675, 30],
    headSteps: ['0.245', '0.050', '0.055', '0.000', 0],
    headOff: 'Off', headPreview: '3.350', headSmall: [10, 670, 30], headToTop: [300, 380, 30], debugPair: [300, 680, 30],
    storedOver: ['1.500', '3.400', 0],
    highPreview: '1.500', highWritten: [300, 300, 30],
    batchRefused: [true, 'Not sent: over 3.400 mm with the RT head of A.', 0],
    batchMany: 'Not sent: over 3.400 mm with the RT head of A, S, D and 1 more.',
    batchAllowed: [false, true], batchSent: [1, 'rtPress', 630, true],
    pressedBatchText: 'Apply RT press 3.145 mm to 1 selected', batchPressed: [1, 'rtPress', 629],
    batchFlagOnly: [false, '1 selected · 1 will change'], batchFlagSent: [1, 'rtPress', 630, true],
    batchFlagOver: [true, 'Not sent: over 3.400 mm with the RT head of A.'],
    batchDebug: [true, '1 selected · 0 will change'], batchDebugSent: [1, 'rtPress', 630, false], batchHeadOff: ['Off', 'Apply RT head off to 1 selected'],
    applied: [[2, 1, 190, 0, 50], [2, 1, 200, 0, 50], [2, 1, 300, 0, 50], [2, 1, 185, 1, 50]],
    unresolved: Array(4).fill('Not compared'),
    reconciliation: [['Applied and verified', 'Matches verified edit'], ['Stopped here (edit unverified)', '1 byte(s) differ from pre-batch record'],
      ['Skipped (already set)', 'Matches pre-batch record'], ['Not attempted', 'Matches pre-batch record']], collateral: true,
    width: 1280, height: 720,
  });
  return result;
}
