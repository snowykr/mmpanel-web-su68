import assert from 'node:assert/strict';

// The shared Dropdown (web/src/ui.tsx) mounted on its own: the rules it keeps
// from the browser's own select, its keys, and where its list is drawn.
export async function verifyDropdown(page) {
  const result = await page.evaluate(async () => {
    const dep = async (source, name) => (await (await fetch(source)).text()).match(new RegExp(`"([^"]*/\\.vite/deps/${name}\\.js[^"]*)"`))[1];
    const { default: React } = await import(await dep('/src/ui.tsx', 'react'));
    const { default: { createRoot } } = await import(await dep('/src/main.tsx', 'react-dom_client'));
    const { act } = React;
    const { Dropdown } = await import('/src/ui.tsx');
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    const previousActEnvironment = globalThis.IS_REACT_ACT_ENVIRONMENT;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    const options = [
      { value: 0, label: 'Off' }, { value: 1, label: 'Mac', disabled: true }, { value: 2, label: 'Media' },
      { value: 3, label: 'Mouse' }, { value: 4, label: 'Macro' },
    ];
    const changes = [];
    const render = (value, extra = {}) => act(() => root.render(React.createElement(Dropdown, {
      label: 'Mode', value, options, onChange: next => changes.push(next), ...extra,
    })));
    const button = () => host.querySelector('[role="combobox"]');
    const list = () => document.querySelector('[role="listbox"]');
    const option = value => list()?.querySelector(`[role="option"][data-value="${value}"]`);
    const key = (name, init = {}) => act(() => { button().dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init })); });
    const activeLabel = () => document.getElementById(button().getAttribute('aria-activedescendant') ?? '')?.textContent ?? null;
    const state = () => [button().getAttribute('aria-expanded'), list() !== null, changes.length];

    await render(2);
    // Closed: one button, no list, nothing holding auto-save.
    const shownText = () => button().querySelector('.dropdown-shown').textContent;
    const closedCost = [shownText(), button().dataset.value, list(), document.querySelector('[data-editing]')];
    // Re-choosing the current option changes nothing; another one changes once.
    await act(() => button().click());
    const openState = [state(), document.querySelector('[data-editing]') !== null, option(2).getAttribute('aria-selected'), activeLabel()];
    await act(() => option(2).click());
    const sameChoice = state();
    await act(() => button().click());
    await act(() => option(1).click());
    const disabledChoice = state();
    await act(() => option(3).click());
    const otherChoice = [...state(), changes.at(-1)];
    await render(3);
    // A value with no option shows blank and selects nothing.
    await render(9);
    await act(() => button().click());
    const unknown = [shownText().trim(), button().dataset.value, [...list().querySelectorAll('[aria-selected="true"]')].length, activeLabel()];
    await act(() => button().click());
    await render(2);
    // Disabled while open: closes without choosing.
    await act(() => button().click());
    await key('ArrowDown');
    await render(2, { disabled: true });
    const disabledWhileOpen = [...state(), button().disabled];
    await render(2);
    // Keys: a closed list only opens; arrows move, skipping the disabled option; Enter chooses.
    const before = changes.length;
    await key('ArrowUp');
    const openedByKey = [state()[0], activeLabel(), changes.length - before];
    await key('ArrowUp');
    await key('ArrowUp');
    const movedUp = activeLabel();
    await key('End');
    const atEnd = activeLabel();
    await key('Enter');
    const enterChose = [...state(), changes.at(-1)];
    await render(4);
    // Escape closes without choosing and goes no further (a confirmation around it stays open).
    let escapes = 0;
    const onEscape = event => { if (event.key === 'Escape') escapes++; };
    document.addEventListener('keydown', onEscape);
    await key('ArrowDown');
    await key('Home');
    await key('Escape');
    document.removeEventListener('keydown', onEscape);
    const escaped = [...state(), escapes];
    // Typeahead: typing opens at the match without choosing; Tab chooses it.
    await key('m');
    const typed = [state()[0], activeLabel(), changes.length];
    await key('o');
    const typedMore = activeLabel();
    await key('Tab');
    const tabChose = [...state(), changes.at(-1)];
    await render(3);
    // A press elsewhere closes without choosing.
    await act(() => button().click());
    await act(() => { document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); });
    const outside = state();
    // As wide as the longest option, whichever is chosen (nothing beside it moves).
    host.style.cssText = 'display: inline-block;';
    await render(0);
    const narrow = button().getBoundingClientRect().width;
    await render(3);
    const widths = [narrow === button().getBoundingClientRect().width, narrow > 0];
    // Near the bottom of the window the list opens above the button.
    host.style.cssText = 'position: fixed; left: 40px; bottom: 6px; width: 180px;';
    await act(() => button().click());
    await new Promise(resolve => requestAnimationFrame(resolve));
    const up = [Math.round(list().getBoundingClientRect().bottom) <= Math.round(button().getBoundingClientRect().top), list().getBoundingClientRect().top >= 0];
    await act(() => button().click());
    host.style.cssText = 'position: fixed; left: 40px; top: 6px; width: 180px;';
    await act(() => button().click());
    await new Promise(resolve => requestAnimationFrame(resolve));
    const down = Math.round(list().getBoundingClientRect().top) >= Math.round(button().getBoundingClientRect().bottom);
    await act(() => button().click());
    // A click on the caption named by labelledBy focuses the dropdown and opens nothing.
    const caption = document.body.appendChild(Object.assign(document.createElement('span'), { id: 'dropdown-caption', textContent: 'Mode' }));
    await act(() => root.render(React.createElement(Dropdown, { labelledBy: 'dropdown-caption', value: 2, options, onChange: next => changes.push(next) })));
    button().blur();
    await act(() => caption.click());
    const captionClick = [document.activeElement === button(), button().getAttribute('aria-expanded'), list() !== null];
    caption.remove();

    await act(() => root.unmount());
    host.remove();
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
    return { closedCost, openState, sameChoice, disabledChoice, otherChoice, unknown, disabledWhileOpen, openedByKey, movedUp, atEnd, enterChose,
      escaped, typed, typedMore, tabChose, outside, widths, up, down, captionClick };
  });
  assert.deepEqual(result, {
    closedCost: ['Media', '2', null, null],
    openState: [['true', true, 0], true, 'true', 'Media'],
    sameChoice: ['false', false, 0],
    disabledChoice: ['true', true, 0],
    otherChoice: ['false', false, 1, 3],
    unknown: ['', '', 0, 'Off'],
    disabledWhileOpen: ['false', false, 1, true],
    openedByKey: ['true', 'Media', 0],
    movedUp: 'Off',
    atEnd: 'Macro',
    enterChose: ['false', false, 2, 4],
    escaped: ['false', false, 2, 0],
    typed: ['true', 'Media', 2],
    typedMore: 'Mouse',
    tabChose: ['false', false, 3, 3],
    outside: ['false', false, 3],
    widths: [true, true],
    up: [true, true],
    down: true,
    captionClick: [true, 'false', false],
  });
  return result;
}
