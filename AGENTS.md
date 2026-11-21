# Repository Guidelines

## Layout and checks

- `web/` is the static WebHID probe. Serve it directly; there is no build step or generated bundle. From the repo root: `python3 -m http.server 8000 --bind 127.0.0.1 --directory web`. Use Chrome at <http://127.0.0.1:8000/>.
- `demo/` is a separate React configurator. Enter through **Continue in test mode** or use the HID chooser for permission-only preview. The separate **Read M1 snapshot** action may open the verified settings collection. Keep the raw snapshot separate from the illustrative demo draft. Run `npm --prefix demo ci` then `npm --prefix demo run dev`. Verify with `npm --prefix demo run build`; serve or deploy `demo/dist/` without committing it.
  - **Magnetic settings (AP/RT):** Read M1/M2/M3, but write the verified type-1 record only on active M1 (reported magnetic layer `0`). Use fresh-state comparison, complete bank readback, and at most one layer-checked restoration attempt on a recoverable failure. Programming-layer support does not authorize M2/M3 actuation writes.
  - **Programming:** Layer 1 uses page `0x02`, layer 2 uses `0x04`, and layer 3 uses `0x13`. Single-record remap (including modifier-slot column 0) is limited to record 5 on layers 1–3 and record 6 on layer 1 only. Record 21 is blocked because its trial changed additional bytes the mode-0 write did not restore. An unconfirmed remap stops without guessing a restoration. DKS, FN, media and shared clear are limited to record 5 with layer 3 explicitly selected and page `0x13` readback. The bare counter-strafe modes are confirmed on `0x13`; the bare backlight-preset frame is confirmed by page `0x06` byte 0.
  - **Not exposed:** No calibration-start, device reset, all-key or firmware update reports. The observed macro write and clear are not enough to ship a writer: key mapping is not fully verified, repeat/playback is unknown, and clear does not demonstrate rollback of the previous state. See [the feature matrix and blockers](todo.md).
- `tests/` contains Node tests. On Node 22.18 or newer, run `node --test tests/*.test.mjs` before opening a PR. For browser behavior changes, smoke-test on desktop Chrome at the minimum supported viewport of 1280 × 720 CSS pixels. State whether a real SU68 was tested. Mobile and smaller viewports are out of scope.
- `tools/` contains offline analysis scripts. `inspect_mmpanel.py` uses `uv` to inspect a hash-pinned local assembly without executing it. See [reproduction instructions](docs/MMPanel_STATIC_ANALYSIS.md).
- `docs/` records device evidence, protocol findings, and capture procedures. Keep generated output, vendor binaries, and raw captures out of Git. Keep analysis artifacts in `artifacts/` and raw captures in `captures/`. Stage by explicit path and check the staged diff; do not rely on `.gitignore` alone.

## Device safety

- Keep the probe metadata-only until the device and read protocol are verified. Separate static findings from hardware observations; do not guess IDs or report formats.
- Follow [the capture safety procedure](docs/WINDOWS_CAPTURE.md). Do not send unknown reports or run firmware, bootloader, or calibration operations. Obtain explicit approval with the exact command and rollback steps before any device write.
- Treat protocol discovery, browser integration, and verification as one delivery goal. An intermediate finding is not a handoff: continue offline analysis, reversible capture setup, and verification without requesting approval for each step. The operator has explicitly authorized the scoped implementation, tests, and restoration work; do not repeatedly request approval for covered actions. Keep report changes exact and backed up, stop on unexpected behavior, and do not infer firmware/reset/calibration authorization from a settings test. When only the operator can unblock a step, name the exact action, host, and expected observable result. Use the interactive ask tool to confirm operator availability before starting a physical-input test, and proceed only after they confirm readiness. Do not silently wait for real key input.

## Documentation and PRs

- Write repository documentation and GitHub issue and PR titles and bodies in English.
- Update affected docs in the same PR whenever behavior, setup, project layout, or protocol findings change. Include verification results and hardware limitations in the PR description.
