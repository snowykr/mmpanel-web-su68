import assert from 'node:assert/strict';

// NumberField's up and down buttons (web/src/ui.tsx), mounted on their own.
export async function verifyNumberField(page) {
  const result = await page.evaluate(async () => {
    const dep = async (source, name) => (await (await fetch(source)).text()).match(new RegExp(`"([^"]*/\\.vite/deps/${name}\\.js[^"]*)"`))[1];
    const { default: React } = await import(await dep('/src/ui.tsx', 'react'));
    const { default: { createRoot } } = await import(await dep('/src/main.tsx', 'react-dom_client'));
    const { act } = React;
    const { NumberField } = await import('/src/ui.tsx');
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    const previousActEnvironment = globalThis.IS_REACT_ACT_ENVIRONMENT;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    const changes = [];
    let setOuter;
    function Harness({ start, disabled }) {
      const [value, setValue] = React.useState(start);
      setOuter = setValue;
      return React.createElement(NumberField, { label: 'Speed', value, min: 0, max: 5, disabled, onChange: next => { changes.push(next); setValue(next); } });
    }
    const render = (start, disabled = false) => act(() => root.render(React.createElement(Harness, { key: `${start}:${disabled}`, start, disabled })));
    const input = () => host.querySelector('input');
    const up = () => host.querySelector('button[aria-label="Speed: increase"]');
    const down = () => host.querySelector('button[aria-label="Speed: decrease"]');
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

    await render(2);
    // A click steps once; the ends disable their button.
    await act(() => up().click());
    await act(() => up().click());
    const clicks = [input().value, changes.slice()];
    await act(() => up().click());
    await act(() => up().click());
    const atMax = [input().value, up().disabled, down().disabled, changes.length];
    await render(0);
    const atMin = [down().disabled, up().disabled];
    // A draft above the range steps down into it (Apply still writes only what is shown).
    await render(7);
    const above = [up().disabled, down().disabled];
    await act(() => down().click());
    above.push(input().value);
    // Empty starts from the minimum.
    await act(() => setOuter(NaN));
    await act(() => down().click());
    const fromEmpty = input().value;
    // Held: one step at once, then repeating until released.
    changes.length = 0;
    await act(() => setOuter(0));
    await act(() => { up().dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })); });
    const atPress = [changes.length, host.querySelector('[data-editing]') !== null];
    // Outside act(), so each repeat renders before the next, as in the browser.
    globalThis.IS_REACT_ACT_ENVIRONMENT = false;
    await wait(560);
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    await act(() => { up().dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 })); up().click(); });
    const held = [...atPress, changes.length >= 3, input().value, host.querySelector('[data-editing]') === null];
    const afterRelease = changes.length;
    await wait(200);
    const stopped = changes.length === afterRelease;
    // Held to the end and never released (a disabled button gets no pointerup): the
    // repeat ends there, so a value set afterwards stays.
    await act(() => setOuter(3));
    await act(() => { up().dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })); });
    globalThis.IS_REACT_ACT_ENVIRONMENT = false;
    await wait(700);
    const heldToEnd = [input().value, up().disabled];
    await act(() => setOuter(1));
    globalThis.IS_REACT_ACT_ENVIRONMENT = false;
    await wait(250);
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    heldToEnd.push(input().value);
    // A pointer's press, release and click (detail 1) is one step, not two.
    await act(() => setOuter(1));
    changes.length = 0;
    await act(() => {
      up().dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
      up().dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
      up().dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    });
    const pointerClick = [changes.slice(), input().value];
    // A click on the label text focuses the input and presses nothing.
    changes.length = 0;
    await act(() => host.querySelector('.field > span').click());
    const labelClick = [document.activeElement === input(), changes.length];
    // Disabled: both buttons are.
    await render(3, true);
    const disabled = [up().disabled, down().disabled];

    await act(() => root.unmount());
    host.remove();
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
    return { clicks, atMax, atMin, above, fromEmpty, held, stopped, heldToEnd, pointerClick, labelClick, disabled };
  });
  assert.deepEqual(result, {
    clicks: ['4', [3, 4]],
    atMax: ['5', true, false, 3],
    atMin: [true, false],
    above: [true, false, '5'],
    fromEmpty: '0',
    held: [1, true, true, String(result.held[3]), true],
    stopped: true,
    heldToEnd: ['5', true, '1'],
    pointerClick: [[2], '2'],
    labelClick: [true, 0],
    disabled: [true, true],
  });
  assert.ok(Number(result.held[3]) >= 3, `holding repeats (reached ${result.held[3]})`);
  return result;
}
