# Repository Guidelines

## Layout and checks

- `web/` is the static WebHID probe. Serve it directly; there is no build step or generated bundle. From the repo root: `python3 -m http.server 8000 --bind 127.0.0.1 --directory web`. Use Chrome at <http://127.0.0.1:8000/>.
- `demo/` is a separate React configurator. Enter through **Continue in test mode** or use the Chrome HID chooser for permission-only preview; do not open the device or exchange reports. Run `npm --prefix demo ci` then `npm --prefix demo run dev`. Verify with `npm --prefix demo run build`; serve or deploy `demo/dist/` without committing it.
- `tests/` contains Node tests. On Node 22.18 or newer, run `node --test tests/*.test.mjs` before opening a PR. For browser behavior changes, smoke-test on desktop Chrome at the minimum supported viewport of 1280 × 720 CSS pixels. State whether a real SU68 was tested. Mobile and smaller viewports are out of scope.
- `tools/` contains offline analysis scripts. `inspect_mmpanel.py` uses `uv` to inspect a hash-pinned local assembly without executing it. See [reproduction instructions](docs/MMPanel_STATIC_ANALYSIS.md).
- `docs/` records device evidence, protocol findings, and capture procedures. Keep generated output, vendor binaries, and raw captures out of Git. Keep analysis artifacts in `artifacts/` and raw captures in `captures/`. Stage by explicit path and check the staged diff; do not rely on `.gitignore` alone.

## Device safety

- Keep the probe metadata-only until the device and read protocol are verified. Separate static findings from hardware observations; do not guess IDs or report formats.
- Follow [the capture safety procedure](docs/WINDOWS_CAPTURE.md). Do not send unknown reports or run firmware, bootloader, or calibration operations. Obtain explicit approval with the exact command and rollback steps before any device write.
- Complete independent offline analysis and remote preparation without waiting for physical access. When only the operator can unblock a step, name the exact action, host, and expected observable result.

## Documentation and PRs

- Write repository documentation and GitHub issue and PR titles and bodies in English.
- Update affected docs in the same PR whenever behavior, setup, project layout, or protocol findings change. Include verification results and hardware limitations in the PR description.
