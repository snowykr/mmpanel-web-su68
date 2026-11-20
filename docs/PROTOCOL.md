# SU68 Configuration Protocol

**No commands have been verified on the device.** API declarations from [static analysis](MMPanel_STATIC_ANALYSIS.md) do not establish report direction, IDs, lengths, opcodes, response formats, units, or persistence. Do not reuse values from VIA, the SU64, or other MMPanel models.

Record verified findings in this order:

1. **Device matching:** Record VID/PID, USB interface, usage page and usage for the target collection, and report IDs and directions. Record OS inventory and Chrome visibility separately.
2. **Read commands:** Record the capture hash and frame numbers, device and firmware revisions, transfer type, report ID, whether the ID byte is included, payload length, request/response pairing, and evidence that the command is read-only. Compare repeated captures and values shown by MMPanel. Leave unverified bytes and units unspecified.
3. **Browser verification:** Match only verified devices and implement `connect`, `disconnect`, `getDeviceInfo`, and `readConfig`. Allow only verified reads; do not add a raw hex editor or arbitrary report transmission. Test pure decoders with sanitized real responses, including wrong IDs, invalid lengths, and truncated responses. Display actual device responses and export JSON locally only.

The current `web/` probe only supports device selection and metadata display. It does not read settings or firmware versions. [The reconstructed MMPanel dispatch table](MMPanel_STATIC_ANALYSIS.md) adds static evidence of API bindings, not wire values.

## Browser implementation

- **Use TypeScript for the codec and WebHID adapter.** Decode request and response bytes with `Uint8Array` and `DataView` and explicit lengths and endianness. Keep the codec pure so captured responses can be tested without Chrome. A separate session adapter owns the chooser, device matching, report I/O, request ordering, timeouts, and disconnect cleanup. Match responses before updating the UI. A verified request may send a report to read settings; that does not authorize arbitrary reports or settings writes.
- **Keep device state separate from app state.** Keep the last verified device snapshot separate from unsaved edits and host preferences. Export a versioned JSON snapshot locally. Do not mirror undocumented MMPanel storage or imply that a browser preference or export has been saved to the keyboard.
- **Keep UI independent of report I/O.** The React + TypeScript + Vite prototype in `demo/` uses a synthetic 68-key layout and per-key AP/RT values (0–10 demo units, defaults 5 and 3). Arrow keys move focus; Enter or Space selects a key. Reset or reload clears all edits. The demo has no device access, persistent storage, or dependency on the static probe in `web/`.

  ```sh
  npm --prefix demo ci
  npm --prefix demo run dev
  ```

  Open <http://127.0.0.1:5173/>. Build with `npm --prefix demo run build`; serve `demo/dist/` as a separate static site. Use HTTPS for deployment and localhost for development.
- **Do not port the Windows EXE to WebAssembly.** The WPF UI, SetupAPI, Windows HID bindings, and runtime bootstrap are host-specific. WebAssembly would still need browser host calls for WebHID permission and I/O; it cannot make a protected collection available. Revisit WASM only for an existing portable codec worth reusing or an independently measured CPU bottleneck. Firmware changes are separate from this browser design.

## VIA reuse decision

Audited [`the-via/app` at `75a7275`](https://github.com/the-via/app/commit/75a7275fd4e13b20f6d646583c5b6cbac8a9e92d). The [keyboard canvas](https://github.com/the-via/app/blob/75a7275fd4e13b20f6d646583c5b6cbac8a9e92d/src/components/two-string/keyboard-canvas.tsx) is a reference for layout and selection. Do not import the app wholesale: its [device store](https://github.com/the-via/app/blob/75a7275fd4e13b20f6d646583c5b6cbac8a9e92d/src/store/devicesSlice.ts) and [keyboard API](https://github.com/the-via/app/blob/75a7275fd4e13b20f6d646583c5b6cbac8a9e92d/src/utils/keyboard-api.ts) assume VIA definitions and VIA command exchanges, including a protocol-version request. Those must not run against the SU68. The upstream build also generates VIA definitions; our app does not need that pipeline.

No source or assets were imported. Prefer an independent UI inspired by VIA for now. A later copied UI subset must be limited to presentation components, pinned with provenance, and reviewed for dependencies and asset rights. Distribution of copied or adapted [GPLv3-covered code](https://github.com/the-via/app/blob/75a7275fd4e13b20f6d646583c5b6cbac8a9e92d/LICENSE), including JavaScript bundles delivered to browsers, requires preserving notices and providing corresponding source under the license terms. A private repository alone does not address distribution.
