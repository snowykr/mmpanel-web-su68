# SU68 Windows reversing handoff

## Workspace and evidence

- Host: `snowy@snowin`, Windows x64, PowerShell. Repository: `C:\Users\snowy\Documents\coding\mmpanel-web-su68`.
- Open `todo.md` and `docs/UNKNOWNS.md` first. The complete stock protocol and WebHID parity objective is **still active**; the shipped reversible subset is not full parity. The private handoff under `artifacts/windows-handoff/` includes a snapshot of G001's `brief.md`, `goals.json` and `ledger.jsonl`, plus the repository's project session JSONL and relevant local helpers. Use the ledger and captures for evidence; transcripts contain historical commands and machine-specific paths, not fresh authorization or portable agent state.
- `artifacts/` contains vendor inputs and offline analysis output. `captures/readback-preflight/` contains the attributed raw USBPcap recordings. Additional local inputs in the private handoff are labeled separately. These directories, raw session contents, and the vendor installer stay out of Git. The handoff manifest inventories the snapshot's relative paths, byte counts and SHA-256 digests. Captures may contain device serials or input traffic; keep them local.
- Prior analysis pins MMPanel 4.64 executable SHA-256 `6407ec5175e27acf2a80653220755095d108054dd6b2a9da3f23df056b16779f`. The newly installed **5.4.1.0** executable at `C:\Program Files (x86)\MMPanel\MMPanel.exe` is unsigned and is a distinct x86 managed PE (`20,695,552` bytes, SHA-256 `a92dfca91d99f27ecaaa2114537b78dbd1d8727a32f3bf9922ee51f7fe649cb5`). The user-supplied `MMPanel_Setup 5.41.exe` has SHA-256 `9861261802853d7f17920d9ac8105e767e334f3f9150374a8c67b77d079c17bc`. SU68 firmware is still reported as 1.5.7. Do not reuse 4.64 tokens, resource keys, captures, or protocol conclusions as 5.4.1.0 evidence without checking.
- The Mac `gjc` session used captures and archive replay to establish the reversible subset. On Windows, continue in OMP: recover managed execution, WPF markup and native HID call sites first, then use controlled runtime observation only to distinguish remaining hypotheses. The private `gjc` transcripts are evidence, not the active task runner.

## Tools on `snowin`

| Tool | Entry point / version | Verified scope |
| --- | --- | --- |
| REA | `rea` on SSH PATH, 6.10.1; pinned app under `%LOCALAPPDATA%\SU68-Reversing` | Execution-free inspection of installed MMPanel 5.4.1.0 identified x86 PE/CLI; target digest unchanged |
| REA in OMP | `~\.omp\agent\mcp.json`, stdio | OMP 19.1.0 discovered the REA catalog and managed and capture tools without a model call |
| REA in Claude Code | `~\.claude.json`, user-scoped stdio | `claude mcp get rea` reports Connected; original configuration backed up as `.claude.json.rea.backup` |
| Ghidra / Temurin | Ghidra 12.2, JDK 25.0.5.1; paths set by both MCP entries and the `rea` launcher | `rea doctor --provider ghidra` passed; static native analysis of Windows `where.exe` completed without executing it |
| dnSpyEx | `tools\dnspyex-6.6.0\dnSpy.exe` | Started its 64-bit GUI in interactive Windows session 1 and closed it. No target was loaded. Use it to browse CIL, resources and types. |
| x64dbg | `tools\x64dbg-2026.05.27\release\x64\x64dbg.exe` and `release\x32\x32dbg.exe` under the same version directory | Started and closed both GUI builds in interactive session 1 without attaching. Use x32dbg for a verified x86 native target. |
| Frida | `frida` 17.23.2 (frida-tools 14.11.0) on SSH PATH; REA Node binding 17.23.2 | CLI and MCP local-device discovery; passive attach to the already-open stock process verified `ia32`, `clr.dll`, `clrjit.dll`, `hid.dll`, `setupapi.dll` and WPF native modules |
| TShark / USBPcap | `tshark` 4.6.10 on SSH PATH; existing USBPcap service | `tshark -n -r` reproduced frames 187 and 531 of the saved brightness capture on bus 2/address 2, endpoint `0x03`. REA's TShark-backed MCP inspection requires Linux; use the Windows CLI here. No new capture driver installed. |

Portable tool paths above are relative to `$env:LOCALAPPDATA\SU68-Reversing`. Verify SSH and client discovery:

```powershell
ssh snowy@snowin
Set-Location "$HOME\Documents\coding\mmpanel-web-su68"
rea doctor --provider ghidra --json
claude mcp get rea
rea inspect-managed-artifact 'C:\Program Files (x86)\MMPanel\MMPanel.exe' --json
```

In OMP, `/mcp` shows the server and tool inventory. The OMP session can also reach the interactive Windows desktop. A prior desktop smoke exercised minimize, tray exit and relaunch through the operator's Task Scheduler setup; this is not automatic approval for stock launch with a live device. In the later passive check, Windows UI Automation saw `MMPanel.DevData` and the `SU68` tile on the existing chooser. Frida enumerated module metadata only (REA `ev_534323b2de0700e961e9f28a7e30465673924930b4c3de46d346b391585ed5e7`); there were no function hooks, tile clicks or settings reports sent by the investigation. This proves inspection access and the running architecture, not the live 5.4.1.0 report path.

The [native read-only USBPcap run](PROTOCOL.md#current-read-only-su68-baseline) left MMPanel closed and verified all four requests and replies on the physical SU68. This fixture has no layer-1 macro, ten empty Combo slots, and all 75 M3 records RT-off. Do not assume the older saved macro still exists. The installed 5.4.1.0 ROM files match the pinned 4.64 package byte-for-byte, but neither file yielded a validated settings handler or identifies the payload running on this board.

After the operator explicitly approved stock startup, a [5.4.1.0 stock USBPcap run](PROTOCOL.md#stock-5410-startup-on-the-wired-su68) verified the real J2W68 navigation path and byte-for-byte agreement with the 4.64 startup frames. A separate [tray-exit capture](PROTOCOL.md#stock-exit-reports-and-persistence-limits) matched the USB report to Frida's `WriteFile` and `NtWriteFile` observations. The panel is closed after the test. No settings edit, IAP transition or reconnect occurred, and no persistence inference follows.

With MMPanel closed, a [physical counter-strafe comparison](PROTOCOL.md#the-counter-strafe-modes-are-bare-selector-frames) covered Off, WASD DKS and SNAP on Programming 3. Full reads exposed an unprojected fourth mode byte; the operator captured both A/D overlap orders, and native recovery verified the full original three Programming tables and returned to Programming 1. This does not establish a configurable SOCD pair editor, W/S playback, or persistence.

The [current read-only lighting preimage](PROTOCOL.md#four-named-lighting-zones) is custom Normal at raw brightness 64, not the older FPS/255 fixture. Ghidra identified the bundled key tester's [Windows keyboard hook](MMPanel_STATIC_ANALYSIS.md#recovered-5410-bodies-and-j2w68-transport), not an analog HID route. The [Focus button's own markup](MMPanel_STATIC_ANALYSIS.md#5410-wpf-markup-comparison) lacks a direct command or event. Do not use the tester or the Focus control as evidence of a separate protocol.

The [latest magnetic fixture](PROTOCOL.md#current-read-only-su68-baseline) has identical all-RT-off M1/M2/M3 images, not the older RT-enabled M2 Space fixture. The isolated `(2,2)` threshold test changed and restored only its two M1 bytes, but did not suppress S. A [pending read-only `MI_03` trial](USB_HID_INVENTORY.md#verified-interface-traffic-on-the-wire) returned no data while physical A/D reports were verified on `MI_01`; its role remains unknown.

The live Windows hub reports `UsbHighSpeed`, and the [keyboard endpoint descriptor](USB_HID_INVENTORY.md#wired-interrupt-schedule) requests service every 125 µs. This limits the wired service interval on the observed path; it does not turn the separate AirRate field into a wired polling setting.

The original macro capture replays in Studio with four steps and raw roll/combo/delay `0/1/30`; the live table is still empty. The [5.4.1.0 Combo file command trace](MMPanel_STATIC_ANALYSIS.md#j2w68c-import-is-not-a-read-only-probe) distinguishes host-only export from import that can enter the USB send queue. Do not use import to try to reveal the hidden Combo editor. The local 134-capture audit found no occupied Combo page or Combo write.

The [fresh native fixture](PROTOCOL.md#current-read-only-su68-baseline) confirms that all three Programming pages still match the restored scene, both lighting pages match custom Normal/64, and neither a macro nor a Combo assignment is present. Use the full images, not the native helper's short projections, as the baseline for further comparisons.

The [follow-up mode captures](PROTOCOL.md#delayed-mode-status-and-interrupted-physical-test) measured a roughly two-second status delay and a second status shape now observed for WASD DKS, Off, and SNAP. Studio waits for the scoped status before requesting the complete mode page. After a positive read-only control, the [blocking-form W/S WASD trial](PROTOCOL.md#physical-ws-overlap-in-wasd-dks) captured both overlap orders and about 20 ms of retrigger output after the last release. The [W/S SNAP trial](PROTOCOL.md#physical-ws-overlap-in-ad-snap) instead confirmed ordinary overlap. Both trials restored all six baseline pages.

## Where to restart the analysis

1. Confirm the 5.4.1.0 digest and retain the same file for each comparison. Start with REA's managed artifact, members, and native-boundary inspection, and dnSpyEx for CIL and resources. Record incomplete or malformed metadata rather than treating it as an absent code path.
2. Use the [5.4.1.0 CIL and delegate reconstruction](MMPanel_STATIC_ANALYSIS.md#recovered-5410-bodies-and-j2w68-transport) and the [WPF carrier comparison](MMPanel_STATIC_ANALYSIS.md#5410-wpf-markup-comparison). Reproduce both with `uv` on the saved binaries. Start at `0x06008514` for receive dispatch, `0x060080ca`/`0x06008047` for macro save/clear, `0x06008517`/`0x06008518` for host cache I/O and `0x06000054`–`0x06000064` for the HID boundary. Use Ghidra for identified native libraries rather than for managed UI logic.
3. Keep host CIL, historical USB, full readback, physical effect and persistence separate. The [host-side comparison](MMPanel_STATIC_ANALYSIS.md#5410-host-side-paths-beyond-the-verified-writes) narrows the next tests: macro reload order and exact prior-state recovery, M3 RT-off restoration, occupied Combo and an actual reachable UI route, EQ gain readback, settings effects and persistence. Do not spend another capture toggling screens until there is a specific predicted report/page diff and a known recovery gate.
4. The operator ended manual black-box trials. The [hardware safety gates](WINDOWS_CAPTURE.md) still apply: no unknown reports, firmware, calibration, reset or aggregate restart. Start any active instrumentation disconnected; do not open an unverified live-device route to test a guess. If a subsequent device write is needed, document the exact logical report, preimage, capture/attribution plan, and verified rollback before asking for approval. Stop on unexpected results; no blind retry.
