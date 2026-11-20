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

## Reconstructed HID dispatch

Method `0x06007533` reads the 59,640-byte resource `FAsRLZLhUKE73PCJDP.vyoXU3GvRYkIkEemyM` at `IL_003d–IL_0042`. After deobfuscation it builds a field-token → encoded method-token dictionary (`IL_0408–IL_043b`), masks the method token with `0x3fffffff`, resolves it with `Module.ResolveMethod`, and assigns a delegate (`IL_0472–IL_04e9`, `IL_0656–IL_065b`). The offline reconstruction produced 7,455 unique pairs; every field and masked target points into the expected metadata table. The decoded bytes have SHA-256 `2ed4d9d7c13991fa3c7628b9502943786de9a9b5f5840cd5b69242bc8af065d9`.

| Delegate field | Resolved target | API role (not observed traffic) |
| --- | --- | --- |
| `0x04007a22`, `0x04007a25`, `0x04007a26` | `SetupDiGetClassDevs`, `SetupDiEnumDeviceInterfaces`, `SetupDiGetDeviceInterfaceDetail` | Enumerate interfaces |
| `0x04007a87`, `0x04007a88` | `CreateFile`, `HidD_GetAttributes` | Open a handle and query HID identity |
| `0x04007a43`, `0x04007a44` | `HidD_GetPreparsedData`, `HidP_GetCaps` | Query HID capabilities |
| `0x04007a45`, `0x04007a46` | `HidD_GetFeature`, `HidD_GetInputReport` | Receive feature and input reports |
| `0x04007a47`, `0x04007a48` | `HidD_SetFeature`, `HidD_SetOutputReport` | Send feature and output reports |

Reproduce on macOS with `uv` from the repository root (the command reads bytes; it does not load or execute MMPanel):

```sh
uv run tools/inspect_mmpanel.py artifacts/mmpanel/4.64.J3tTqb/app/MMPanel.exe > artifacts/mmpanel/dispatch.json
```

The JSON separates declaration, delegate binding, and static field loads. There are 17 mapped SetupAPI/HID/`CreateFile` targets, but the file-backed CIL scan found no direct calls or `ldsfld` loads of those fields. The mapping alone does not show which transports the SU68 uses or their call order. `dnfile` emits a stream-size diagnostic while parsing this build; the tool also checks the input hash, decoded hash, and token bounds.

## Startup and settings evidence

- `USBLib.UsbDevice` names `SendThreadInit20` (`0x06000055`), `GetInputReportData_Big` (`0x06000056`), and `GetInputReportData20` (`0x06000057`). `USBLib.UsbBigDevice` names `SendThreadInit` (`0x0600007b`), `GetInputReportData_Big` (`0x0600007c`), and `thread_send` (`0x0600007f`). These are anchors, not proof of protocol versions or packet lengths. Both send initializers and all three named input-report methods have four-byte `nop; nop; nop; ret` bodies in the file. They do not yet explain the [physically observed 20-byte report payloads](USB_HID_INVENTORY.md#physical-observations) or select either interface. Of the 33,722 decoded bodies, 27,249 have one of four trivial four-byte return shapes.
- Both inspected HID delegate type initializers (`0x060076f3`, `0x06007733`) call `0x0600753b` before binding via `0x06007533`. Method `0x0600753b` reads the 9,153,997-byte resource `lKt0jPlNL40xrN9Nb1.ScT2Fpw3Xcwpjj7pST`, compares module names against `clrjit.dll`, and takes a function pointer to `0x06007537` at `IL_4196`. That callback performs a table lookup and copies bytes into an allocated buffer before writing pointer/length fields and delegating again. Together with the tiny method bodies, this is strong static evidence of code restoration around JIT compilation. The body table has since been recovered offline; see below.
- The shipped `userappdata/MMPanel/setting.ini` contains only `[LanguageSetting]` with `Language = CN` and `DicomCharsetEncoding = "utf-8"`. `MMPanel.Properties.Settings` (`0x0200010d`) extends `System.Configuration.ApplicationSettingsBase`; its only declared property is `Default` (`0x1700005e`), with getter `0x0600070f`. This type does not declare AP/RT or profile properties. The dispatch map binds `RegistryKey.OpenBaseKey`, `OpenSubKey`, and `DeleteValue` (`0x0a0003db` through `0x0a0003dd`), but the file-backed scan found no associated direct references or delegate field loads. None of this establishes where AP/RT, keymaps, or profiles are persisted. Keep host preferences, profile exports, and device storage separate until the application paths are recovered.

## Recovered method bodies

```sh
uv run --offline tools/inspect_mmpanel.py --body-resource artifacts/mmpanel/4.64.J3tTqb/app/MMPanel.exe
```

The protected resource uses the dispatch recurrence with a separate repeating 32-byte key and a one-byte tail. The keyed decode matched the first 80 bytes from a separate static CIL data-flow trace. The loader then XORs each complete eight-byte block with `0x000000002e8b6ab0` (`0x0600753b`, `IL_2b82`–`IL_2b8f`). The resulting stream (SHA-256 `61987ee97443a18cc9d4cb21fbeed872d2a4ab3a31029822cacb8d76e543a2a2`) contains 19,659 eight-byte prefix entries and 27,659 method records. Each record contains a body RVA, a kind, a length, and exactly that many bytes. Every record maps uniquely to a MethodDef's RVA plus its on-disk method-header size; no record in this build used the callback's alternate `kind >= 0x70000000` path. All 27,659 payloads decoded as CIL in the offline scan. This does not reconstruct runtime state or validate behavior on hardware.

Restored CIL and the delegate map agree on these transport call sites:

| Method | Observed path |
| --- | --- |
| `DeviceManagement.SearchDevice` (`0x06000010`) | SetupAPI enumeration and interface detail (`IL_002e`, `IL_0068`, `IL_0090`, `IL_00dc`). |
| `UsbDevice.Connect` (`0x06000054`) | `HidD_GetAttributes` at `IL_02d4`, `CreateFile` at three sites, `SendThreadInit20` at `IL_01de`, and `BeginRead` at two sites. |
| `UsbDevice.GetInputReportData20` (`0x06000057`) | `EndRead` at `IL_00f5` and `BeginRead` at `IL_0727`. |
| `UsbBigDevice.thread_send` (`0x0600007f`) | Stream `get_CanWrite` at `IL_01a1` and `Write` at `IL_0216`. |

`MMPanel.MainWindowViewModel.PageCmd_Execute` (`0x0600051d`) references IAP navigation instance setters for A68, J3W68, J2W68, and JW68 at `IL_06d5`, `IL_086e`, `IL_117e`, and `IL_11a4`, respectively. These cross-namespace references locate an IAP UI entry point, not an automatic-update guard. A separate method, `MainWindowViewModel.kfCRUikccj` (`0x06000528`), references the `UsbDevice` constructor at 19 sites; both regular keyboard and IAP view models also reference that constructor. A transport constructor alone cannot distinguish updater traffic from normal settings traffic. No direct SU68 VID or name literal was found in the restored bodies either; encoded strings, data resources, and computed values remain possible.

## Feature declarations

A byte-only `dnfile` scan of the pinned assembly found these TypeDef declarations under `MMPanel.Keyboard.J3W68`:

| Area | Types |
| --- | --- |
| Triggers and calibration | `MagCalViewModel` (`0x02000d25`), `MagCfgViewModel` (`0x02000d27`), `MagFixTrigViewModel` (`0x02000d29`), `MagRapidTrigViewModel` (`0x02000d2a`) |
| Assignment and functions | `ComboKeyProgViewModel` (`0x02000d14`), `DKSModeViewModel` (`0x02000d15`), `FnModeViewModel` (`0x02000d19`), `FullKeyProgViewModel` (`0x02000d1a`), `MediaModeViewModel` (`0x02000d1b`) |
| Lighting | `MB_BreathViewModel` (`0x02000d2d`), `MB_GradientViewModel` (`0x02000d33`), `MB_WaveViewModel` (`0x02000d3f`), `MixCircleViewModel` (`0x02000d50`), `MixTopViewModel` (`0x02000d54`) |

`MagCfgViewModel` declares `get_RtOn`/`set_RtOn`; `MagRapidTrigViewModel` declares `get_ApplyToAll`/`set_ApplyToAll`. A `MagRapidTrigViewModel` also appears under `JW68`, `J2W68`, and `A68`. Similar names across namespaces make it unsafe to identify the user's board by the feature list. These are declarations in this build, not an inventory of controls reachable on a particular SU68 revision. See [the feature matrix](PROTOCOL.md#feature-coverage) for what public SU68 sources independently corroborate.

A byte-only pass across the 33,722 file-backed CIL bodies in the pinned build found no direct `ldc.i4`/`ldc.i4.s` literal for VID `0x2233` or either tested 32-bit packing of `2233:0061` (`0x00612233`, `0x22330061`), and no `ldstr` value containing `SU68` or `VID_2233`. The standalone PID value `0x61` appeared in 12 integer loads, which does not identify a board. The scan does not cover protected bodies, runtime-computed values, or model identity stored in resources. The [Windows HID metadata](USB_HID_INVENTORY.md#windows-observations) therefore does not yet establish which MMPanel model branch handles this device.

The protected CIL is now available for tracing. Packet bytes, payload layout, units, model selection, the automatic-update guard, and on-device persistence remain unverified. Correlate restored methods with [capture evidence](WINDOWS_CAPTURE.md) before implementing or replaying any command.
