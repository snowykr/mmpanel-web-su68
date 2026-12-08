# su68-driver

SU68 Studio is a browser configurator for the SU68 magnetic keyboard (USB `2233:0061`, firmware 1.5.7). It talks to the keyboard over WebHID, with no installed driver. It is served at <https://su68-driver.vercel.app/> (desktop Chrome). The repository also holds the protocol library it is built on, and the evidence behind that library.

This is an independent project. It is not affiliated with or endorsed by the keyboard's maker or the authors of its stock MMPanel software.

## What Studio does

- **Reads every table the keyboard returns:** magnetic banks M1–M3, Programming layers 1–3, lighting, device settings, Combo slots and key calibration. The Mac layer's own key records are not among them.
- **Edits through one verified transaction.** A write starts from a fresh read of the affected tables (the preimage). It is sent once and then checked against the exact predicted result; anything else is reported as *unconfirmed*: never retried, never rolled back. Three exceptions are reported as such:
  - EQ gains are sent but cannot be read back;
  - macro steps cannot be read back until the layer is saved;
  - calibration restarts the keyboard, which is read again and checked when it returns.
- **Edits:**
  - actuation and rapid trigger per key, in millimetres (the stock display scale);
  - remaps, DKS, Fn, media and mouse targets, macros and Combo;
  - counter-strafe (WASD DKS or SNAP) and a Windows/Mac layout per layer;
  - backlight, underglow, per-key colours and press effects;
  - device settings and the two reboot actions (FPS Enhance, performance mode);
  - manual calibration.
- **Saves once you stop editing.** Most edits live in the keyboard's RAM until saved. Auto-save, on by default (the "Auto-save" button in the save bar, or `?autosave=0`), saves each changed table about two seconds after the last edit; the save bar lists what is unsaved and keeps a Save button.
  - A save the keyboard did not confirm is not repeated by itself: read the keyboard and press Save.
  - A layer that is not the active one is saved once you switch to it.
  - What a restore or a profile apply leaves unsaved stays unsaved until you press Save.
  - Closing the tab within those two seconds leaves the edit unsaved, and releasing Fn on the keyboard during a save can leave it unconfirmed.
- **Some things save without Studio's save:**
  - Combo and AirRate writes save themselves at once;
  - every Fn release on the keyboard saves the device settings and lighting (not the magnetic banks, Programming layers or press effects);
  - the reboot actions (FPS Enhance, performance mode) save the device settings and restart the keyboard, and finishing a calibration saves it and restarts. A restart discards every other unsaved edit.
- **Backs up what Studio can read and restores what it can reproduce,** and saves single-bank profiles. A restore shows its plan, including every record it cannot reproduce exactly, before sending anything. A backup does not cover:
  - the Mac layer's keys, which no page returns;
  - macro steps, except those written and verified in the current page session;
  - key calibration, which is archived but never restored.
- **Test mode** shows an illustrative draft with no keyboard attached and never touches WebHID.

What is verified on the real keyboard, and what only on the simulated one, is recorded per feature in [AGENTS.md](AGENTS.md) and [docs/PROTOCOL.md](docs/PROTOCOL.md).

> [!CAUTION]
> Studio writes to the keyboard. It refuses frames whose stored result has not been measured (a stored setting's physical effect is not always observed), and it never sends firmware, bootloader or factory-reset commands, or performance modes 2 and 3 (mode 2 made a wired SU68 drop off USB after every boot). Export a backup (Profiles & backup → **Export full-device backup JSON**) before you change anything, and keep in mind what it does not cover (above): an existing macro you overwrite may not be recoverable from it.

## Requirements

- Node 22 (`>=22.18 <23`, see `engines.node`) and npm.
- Desktop Chrome (the tested browser) at 1280 × 720 or larger. WebHID needs HTTPS or `localhost`.

## Quick start

```sh
npm ci
npm run dev        # Studio at http://127.0.0.1:5173/
```

Close MMPanel, open the page, choose **Request HID permission**, and pick the SU68 if the browser shows its HID chooser (a keyboard already granted to the page is used directly). Studio then reads the whole keyboard by itself, and again whenever the keyboard comes back (a replug, a calibration or a reboot). After a reload, a keyboard already granted opens Studio directly. After a change that could not be confirmed, and when you return to the window, it reads the keyboard again by itself. Because the open tab reads the keyboard, press **Disconnect** or close the tab before using MMPanel. Outside debug mode the only read button is **Read keyboard**, shown while part of the keyboard is not shown. **Disconnect** returns to the connect screen, and nothing is read until you choose **Request HID permission** again. **Continue in test mode** looks around without a keyboard; while a granted keyboard is plugged in, reach it through **Disconnect** or by opening the page with `?autoread=0`.

| Command | What it does |
| --- | --- |
| `npm run build` | Typecheck, then build the static site to `web/dist/` |
| `npm run preview` | Serve the built site locally |
| `npm test` | Node tests (`tests/**/*.test.mjs`) |
| `npm run test:browser` | Studio checks in headless Chromium against a simulated SU68. First run `npx playwright install chromium`. On Debian or Ubuntu, `npx playwright install --with-deps chromium` also installs Chromium's system libraries with apt; on other Linux distributions install them with the distribution's package manager |

## Layout

| Path | Contents |
| --- | --- |
| `web/` | SU68 Studio (React, Vite root) |
| `protocol/` | The device library: frame encoders, decoders, write predictions, the WebHID transaction and calibration. Imports nothing outside itself |
| `tools/` | Offline analysis scripts: capture inspectors and MMPanel static-analysis helpers. Never used by the app |
| `tests/` | `protocol/`, `web/` and `tools/` tests, shared `fixtures/` (including the simulated SU68) and the `browser/` checks |
| `docs/` | Protocol findings, device and USB inventories, capture procedures, static analysis and deployment |

`tests/protocol/layering.test.mjs` enforces the import boundaries: `protocol/` imports only itself, and `web/src` reaches device code only through `protocol/`.

## Documentation

- [AGENTS.md](AGENTS.md): contributor guide, with per-feature behaviour and verification status, device-safety rules and the branch, CI and deployment flow.
- [docs/PROTOCOL.md](docs/PROTOCOL.md): the configuration protocol and the evidence for each finding.
- [docs/USB_HID_INVENTORY.md](docs/USB_HID_INVENTORY.md), [docs/DEVICE_INVENTORY.md](docs/DEVICE_INVENTORY.md): interfaces, reports and assets.
- [docs/UNKNOWNS.md](docs/UNKNOWNS.md), [todo.md](todo.md): open questions and the open list.
- [docs/WINDOWS_CAPTURE.md](docs/WINDOWS_CAPTURE.md), [docs/MMPanel_STATIC_ANALYSIS.md](docs/MMPanel_STATIC_ANALYSIS.md), [docs/FIRMWARE_STATIC_ANALYSIS.md](docs/FIRMWARE_STATIC_ANALYSIS.md), [docs/WINDOWS_REVERSING_HANDOFF.md](docs/WINDOWS_REVERSING_HANDOFF.md): how the evidence was gathered.
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md): Vercel deployment of `main` and `develop`.

## Contributing

- Branch from `develop` and open pull requests against it. `develop` is promoted to `main` by a pull request, and both are merged with merge commits.
- CI runs Check (actionlint, build), Test and Browser on every pull request.
- Documentation, issues and pull requests are written in English.
- See [AGENTS.md](AGENTS.md) before touching device code.
