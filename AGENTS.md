# Repository Guidelines

## Layout and checks

- `web/` is the static WebHID probe. Serve it directly; there is no build step or generated bundle. From the repo root: `python3 -m http.server 8000 --bind 127.0.0.1 --directory web`. Use Chrome at <http://127.0.0.1:8000/>.
- `demo/` is a separate React configurator. Enter through **Continue in test mode** or use the HID chooser for permission-only preview. The separate **Read M1 snapshot** action may open the verified settings collection for the captured read sequence. The live per-key editor supports the verified type-1 record format only on active M1/layer zero, with fresh-state comparison, readback, and at most one layer-checked restoration attempt on failure. The Programming controls write only the verified families: the layer-select frame plus the single-record remap frame (including modifier-slot column 0), the DKS, FN and media records, the shared clear record, and the bare counter-strafe mode frames and the bare backlight-preset frame, each confirmed by reading the page that owns it (layer 1 is page 0x02, layer 2 is 0x04, layer 3 is 0x13, and the preset index is page 0x06 byte 0) — layer 1 is page 0x02, layer 2 is 0x04 and layer 3 is 0x13. No calibration-start, reset, all-key, or firmware reports are exposed, and no macro writer ships while the assigned-key byte is only mapped for two keys. Keep the raw snapshot separate from the illustrative demo draft. Run `npm --prefix demo ci` then `npm --prefix demo run dev`. Verify with `npm --prefix demo run build`; serve or deploy `demo/dist/` without committing it.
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
