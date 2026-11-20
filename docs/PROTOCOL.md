# SU68 Configuration Protocol

**No commands have been verified on the device.** API declarations from [static analysis](MMPanel_STATIC_ANALYSIS.md) do not establish report direction, IDs, lengths, opcodes, response formats, units, or persistence. Do not reuse values from VIA, the SU64, or other MMPanel models.

Record verified findings in this order:

1. **Device matching:** Record VID/PID, USB interface, usage page and usage for the target collection, and report IDs and directions. Record OS inventory and Chrome visibility separately.
2. **Read commands:** Record the capture hash and frame numbers, device and firmware revisions, transfer type, report ID, whether the ID byte is included, payload length, request/response pairing, and evidence that the command is read-only. Compare repeated captures and values shown by MMPanel. Leave unverified bytes and units unspecified.
3. **Browser verification:** Match only verified devices and implement `connect`, `disconnect`, `getDeviceInfo`, and `readConfig`. Allow only verified reads; do not add a raw hex editor or arbitrary report transmission. Test pure decoders with sanitized real responses, including wrong IDs, invalid lengths, and truncated responses. Display actual device responses and export JSON locally only.

The connected SU68 enumerated as `2233:0061` on macOS. [The interface inventory](USB_HID_INVENTORY.md#physical-observations) maps interface 2 to Report `0x04` and interface 3 to Report `0x05`, each with 20-byte input and output payloads. The [Ego Browser metadata probe](USB_HID_INVENTORY.md#browser-observations) exposed both reports after the user selected the SU68. Neither report I/O nor a settings command has been verified.

The current `web/` probe only supports device selection and metadata display. It does not read settings or firmware versions. [The reconstructed MMPanel dispatch table and recovered method bodies](MMPanel_STATIC_ANALYSIS.md#recovered-method-bodies) identify native and stream call sites, but do not yet establish a SU68 settings request.

## Browser implementation

Studio targets desktop Chrome with a viewport of at least 1280 × 720 CSS pixels. Mobile and smaller viewports are not supported.

- **Use TypeScript for the codec and WebHID adapter.** Decode request and response bytes with `Uint8Array` and `DataView` and explicit lengths and endianness. Keep the codec pure so captured responses can be tested without Chrome. A separate session adapter owns the chooser, device matching, report I/O, request ordering, timeouts, and disconnect cleanup. Match responses before updating the UI. A verified request may send a report to read settings; that does not authorize arbitrary reports or settings writes.
- **Keep device state separate from app state.** Keep the last verified device snapshot separate from unsaved edits and host preferences. Export a versioned JSON snapshot locally. Do not mirror undocumented MMPanel storage or imply that a browser preference or export has been saved to the keyboard.
- **Keep UI independent of report I/O.** `demo/` edits a typed preview profile (`demo/src/profile.ts`) independently of the static probe in `web/`. Arrow keys move focus; Enter or Space selects a key. Drafts, session presets, and checklist state are in memory only. **Export draft** downloads versioned JSON; it is an app draft, not an MMPanel file or a firmware payload. Reload restores the initial profile. See the feature matrix below.

  ```sh
  npm --prefix demo ci
  npm --prefix demo run dev
  ```

  Open <http://127.0.0.1:5173/> and select **Continue in test mode** to enter Studio without hardware. **Connect keyboard** requests Chrome WebHID permission from a user click. The prototype chooser is unfiltered and does not yet enforce the observed SU68 identity or identify a usable configuration interface; choosing any HID device enters **HID preview**, not a verified SU68 session. Studio never opens the selected device or exchanges reports. Reload returns to onboarding. Build with `npm --prefix demo run build`; serve `demo/dist/` as a separate static site. Use HTTPS for deployment and localhost for development.
- **Do not port the Windows EXE to WebAssembly.** The WPF UI, SetupAPI, Windows HID bindings, and runtime bootstrap are host-specific. WebAssembly would still need browser host calls for WebHID permission and I/O; it cannot make a protected collection available. Revisit WASM only for an existing portable codec worth reusing or an independently measured CPU bottleneck. Firmware changes are separate from this browser design.

## Feature coverage

Public references: [MonstarGear product listing](https://www.monstargear.co.kr/1655/?idx=1198), [MonstarGear MMPanel notice](https://www.monstargear.co.kr/257/?bmode=view&idx=57926609), and [DPQP's SU68 review and specs](https://dpqp.jp/keyboard/everglide-su68). MMPanel 4.64 contains multiple board namespaces. The [static type declarations](MMPanel_STATIC_ANALYSIS.md#feature-declarations) identify application features, but do not identify the code path used by the SU68. No device control below has been verified.

| Feature | Evidence | Studio preview |
| --- | --- | --- |
| Actuation and rapid trigger | SU68 product/spec listings and MMPanel fixed/rapid trigger views | Per-key actuation, RT toggle, press and release sensitivity, and use for all keys. Edit millimeters with sliders or numeric fields. DPQP reports 0.005 mm and 0.05 mm for different modes. The preview uses 0.005–4.000 mm in 0.005 mm steps; its range and granularity are not firmware constraints. Export version 2 encodes these values in `actuationMm`, `pressMm`, and `releaseMm`. |
| LED | SU68 backlight and case lighting are documented; MMPanel declares multiple lighting views | Live keyboard visualization with effect, color, brightness, and animation speed. Effects are not asserted to match firmware options or zones. |
| Response speed | DPQP reports Beast/Eye modes and an 8 kHz polling specification | Choose a response mode locally. Balanced is a studio option; mode encodings and any configurable polling rates are unknown. |
| Key custom and Fn | MMPanel full-key, Fn, and media view-model declarations | Edit Base and Fn bindings, including media keys. Fn inheritance is a studio convention until verified. |
| Advanced functions | DPQP lists SOCD support; MonstarGear lists macro capability; MMPanel declares DKS and combo views | Draft one SOCD key pair, per-key DKS action slots, and macro steps. No playback or device writes. Combo handling and exact semantics are unverified. |
| Presets | MMPanel/SU68 device slot count, preset formats, and persistence are unverified | Built-in studio profiles, named session snapshots, and JSON draft export. |
| Calibration | MonstarGear's MMPanel notice explicitly calls for calibration after an initial firmware update | Manual key checklist only. No sensor data, calibration command, or firmware action. |

The visual design uses original CSS and system fonts. No VIA, vendor, or design-library assets are bundled.

## VIA reuse decision

Audited [`the-via/app` at `75a7275`](https://github.com/the-via/app/commit/75a7275fd4e13b20f6d646583c5b6cbac8a9e92d). The [keyboard canvas](https://github.com/the-via/app/blob/75a7275fd4e13b20f6d646583c5b6cbac8a9e92d/src/components/two-string/keyboard-canvas.tsx) is a reference for layout and selection. Do not import the app wholesale: its [device store](https://github.com/the-via/app/blob/75a7275fd4e13b20f6d646583c5b6cbac8a9e92d/src/store/devicesSlice.ts) and [keyboard API](https://github.com/the-via/app/blob/75a7275fd4e13b20f6d646583c5b6cbac8a9e92d/src/utils/keyboard-api.ts) assume VIA definitions and VIA command exchanges, including a protocol-version request. Those must not run against the SU68. The upstream build also generates VIA definitions; our app does not need that pipeline.

No source or assets were imported. Prefer an independent UI inspired by VIA for now. A later copied UI subset must be limited to presentation components, pinned with provenance, and reviewed for dependencies and asset rights. Distribution of copied or adapted [GPLv3-covered code](https://github.com/the-via/app/blob/75a7275fd4e13b20f6d646583c5b6cbac8a9e92d/LICENSE), including JavaScript bundles delivered to browsers, requires preserving notices and providing corresponding source under the license terms. A private repository alone does not address distribution.
