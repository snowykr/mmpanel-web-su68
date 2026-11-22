# SU68 Windows reversing handoff

## Workspace and evidence

- Host: `snowy@snowin`, Windows x64, PowerShell. Repository: `C:\Users\snowy\Documents\coding\mmpanel-web-su68`.
- Open `todo.md` and `docs/UNKNOWNS.md` first. The complete stock protocol and WebHID parity objective is **still active**; the shipped reversible subset is not full parity. The private handoff under `artifacts/windows-handoff/` includes a snapshot of G001's `brief.md`, `goals.json` and `ledger.jsonl`, plus the repository's project session JSONL and relevant local helpers. Use the ledger and captures for evidence; transcripts contain historical commands and machine-specific paths, not fresh authorization or portable agent state.
- `artifacts/` contains vendor inputs and offline analysis output. `captures/readback-preflight/` contains the attributed raw USBPcap recordings. Additional local inputs in the private handoff are labeled separately. These directories, raw session contents, and the vendor installer stay out of Git. The handoff manifest inventories the snapshot's relative paths, byte counts and SHA-256 digests. Captures may contain device serials or input traffic; keep them local.
- Prior analysis pins MMPanel 4.64 executable SHA-256 `6407ec5175e27acf2a80653220755095d108054dd6b2a9da3f23df056b16779f`. The newly installed **5.4.1.0** executable at `C:\Program Files (x86)\MMPanel\MMPanel.exe` is unsigned and is a distinct x86 managed PE (`20,695,552` bytes, SHA-256 `a92dfca91d99f27ecaaa2114537b78dbd1d8727a32f3bf9922ee51f7fe649cb5`). The user-supplied `MMPanel_Setup 5.41.exe` has SHA-256 `9861261802853d7f17920d9ac8105e767e334f3f9150374a8c67b77d079c17bc`. SU68 firmware is still reported as 1.5.7. Do not reuse 4.64 tokens, resource keys, captures, or protocol conclusions as 5.4.1.0 evidence without checking.

## Tools on `snowin`

| Tool | Entry point / version | Verified scope |
| --- | --- | --- |
| REA | `rea` on SSH PATH, 6.10.1; pinned app under `%LOCALAPPDATA%\SU68-Reversing` | Execution-free inspection of installed MMPanel 5.4.1.0 identified x86 PE/CLI; target digest unchanged |
| REA in OMP | `~\.omp\agent\mcp.json`, stdio | OMP 19.1.0 discovered the REA catalog and managed and capture tools without a model call |
| REA in Claude Code | `~\.claude.json`, user-scoped stdio | `claude mcp get rea` reports Connected; original configuration backed up as `.claude.json.rea.backup` |
| Ghidra / Temurin | Ghidra 12.2, JDK 25.0.5.1; paths set by both MCP entries and the `rea` launcher | `rea doctor --provider ghidra` passed; static native analysis of Windows `where.exe` completed without executing it |
| dnSpyEx | `tools\dnspyex-6.6.0\dnSpy.exe` | Verified portable executable on disk; use desktop GUI to browse CIL, resources and types |
| x64dbg | `tools\x64dbg-2026.05.27\release\x64\x64dbg.exe` and `release\x32\x32dbg.exe` under the same version directory | Verified both executables on disk; use the x86 build for verified x86 native targets |
| Frida | `frida` 17.23.2 (frida-tools 14.11.0) on SSH PATH; REA Node binding 17.23.2 | CLI version and MCP provider local-device discovery; no attach or launch of MMPanel |
| TShark / USBPcap | `tshark` 4.6.10 on SSH PATH; existing USBPcap service | `tshark -n -r` reproduced frames 187 and 531 of the saved brightness capture on bus 2/address 2, endpoint `0x03`. REA's TShark-backed MCP inspection requires Linux; use the Windows CLI here. No new capture driver installed. |

Portable tool paths above are relative to `$env:LOCALAPPDATA\SU68-Reversing`. Verify SSH and client discovery:

```powershell
ssh snowy@snowin
Set-Location "$HOME\Documents\coding\mmpanel-web-su68"
rea doctor --provider ghidra --json
claude mcp get rea
rea inspect-managed-artifact 'C:\Program Files (x86)\MMPanel\MMPanel.exe' --json
```

In OMP, `/mcp` shows the server and its tool inventory. GUI tools require the interactive Windows desktop; command-line discovery over SSH does not prove Windows GUI control is available inside either agent. No automated desktop connector was configured by this setup.

## Where to restart the analysis

1. Confirm the 5.4.1.0 digest and retain the same file for each comparison. Start with REA's managed artifact, members, and native-boundary inspection, and dnSpyEx for CIL and resources. Record incomplete or malformed metadata rather than treating it as an absent code path.
2. Use the [4.64 HID dispatch reconstruction](MMPanel_STATIC_ANALYSIS.md#reconstructed-hid-dispatch) as a search map: identify the SU68/J2W68 navigation and settings models, HID open/read/write boundaries, resource-backed delegate dispatch, and serializers. The [5.4.1.0 delegate reconstruction](MMPanel_STATIC_ANALYSIS.md#mmpanel-5410-delegate-comparison) supplies fresh HID and unload-helper tokens and identifies the protected body resource. Use the per-build hashes and recover new call chains rather than copying 4.64 offsets. Use Ghidra on identified native libraries rather than as the first tool for managed UI logic.
3. Compare candidate fields and call paths against the recorded full pages and writes in [the protocol record](PROTOCOL.md). Prior gaps include exact macro inverse and occupied bindings, M2/M3 beyond the admitted Space case, persistent commit and real interruption recovery, auxiliary lighting/EQ, and advanced Programming/device settings. Maintain the distinction between host cache, USB transfer completion, full readback, physical effect and persistence.
4. The operator ended manual black-box trials. The original [hardware safety gates](WINDOWS_CAPTURE.md) still apply: no unknown reports, firmware, calibration, reset, or aggregate restart; do not start MMPanel with a live SU68 on the assumption that observing is harmless. No debugger was attached to MMPanel and no hardware reports were sent during this setup. A controlled runtime session is a separate operation from static analysis.
