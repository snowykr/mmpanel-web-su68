# MMPanel 4.64 Static Analysis

## Files

| Local file | Identification | SHA-256 |
| --- | --- | --- |
| `MMPanel_Setup 4.64.exe` | PE32 GUI, Inno Setup Setup Data 5.5.0 | `0bc0e11afd5093c568a15f56118999fdac028ecf8ca6b9feb061f316568aed16` |
| `artifacts/mmpanel/4.64.J3tTqb/app/MMPanel.exe` | PE32, .NET Framework 4.5 CIL, `MMPanel` assembly version 4.6.4.0 | `6407ec5175e27acf2a80653220755095d108054dd6b2a9da3f23df056b16779f` |

`innoextract` tested and extracted the installer. It also contains `tester.exe`, `bass.dll`, `boot.bat`, `rom/`, and a .NET redistributable. ROM filenames do not establish SU68 compatibility or update behavior. None of the extracted files were executed.

## Observed entry points

- `objdump -p` showed `mscoree.dll` as the sole native import library. REA/Ghidra 12.1.4 found an indirect jump from the PE entry at `0x12e0efe` to `_CorExeMain` (`ev_db16d3d58532d2b12f7f4cf431fd3401b07412b5e7f570c10e2eddfa2e225129`). Examine managed CIL for application logic; the CLI entry token is `0x06007660`.
- `dnfile` 0.18.0 found these P/Invoke declarations in `ImplMap`. Tokens apply only to the extracted binary with the hash above.

  | Library | Selected declarations |
  | --- | --- |
  | `setupapi.dll` | `SetupDiEnumDeviceInterfaces` `0x06000016`, `SetupDiGetClassDevs` `0x06000017`, `SetupDiGetDeviceInterfaceDetail` `0x06000018` |
  | `kernel32.dll` | `CreateFile` `0x06000029` |
  | `hid.dll` | `HidD_GetAttributes` `0x0600003c`, `HidD_GetFeature` `0x0600003d`, `HidD_GetInputReport` `0x0600003e`, `HidD_GetPreparsedData` `0x06000041`, `HidD_SetFeature` `0x06000042`, `HidD_SetOutputReport` `0x06000044`, `HidP_GetCaps` `0x06000045` |

- `dncil` 1.0.2 decoded 33,722 managed method bodies. The scan found no direct MethodDef calls or function-pointer references to the selected HID declarations. Their presence does not establish runtime reachability, indirect calls, or use with the SU68. The `Stream.Read` candidate `0x06007546` creates a file stream, and the `Stream.Write` candidate `0x06007549` creates a `CryptoStream`. Neither is evidence of HID traffic.
- REA `inspect_managed_artifact` (`ev_d94a9c416902bc17c627e4ef6ff579a2dcf5ce60f4b2c0f690a319bb4c8b8417`) reported duplicate Module/Assembly rows, invalid GUID/Blob indices, and an unknown MVID. Coverage is partial. Obfuscated names and missing direct calls warrant further tracing, but no indirect calling mechanism was verified.

## Hypothesis and gaps

One possible path is SetupAPI enumeration, opening a device handle, then exchanging HID reports or stream data. SU68 model matching, the actual call path, settings serialization and units, read requests, and update branches remain unmapped. Compare static findings with [capture evidence](WINDOWS_CAPTURE.md). Do not construct or send reports based on API declarations alone.
