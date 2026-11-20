# MMPanel 4.64 Static Analysis

## Files

| Local file | Identification | SHA-256 |
| --- | --- | --- |
| `MMPanel_Setup 4.64.exe` | PE32 GUI, Inno Setup Setup Data 5.5.0 | `0bc0e11afd5093c568a15f56118999fdac028ecf8ca6b9feb061f316568aed16` |
| `artifacts/mmpanel/4.64.J3tTqb/app/MMPanel.exe` | PE32, .NET Framework 4.5 CIL, `MMPanel` assembly version 4.6.4.0 | `6407ec5175e27acf2a80653220755095d108054dd6b2a9da3f23df056b16779f` |

`innoextract` tested and extracted the installer. It also contains `tester.exe`, `bass.dll`, `boot.bat`, `rom/`, and a .NET redistributable. ROM filenames do not establish SU68 compatibility or update behavior. None of the extracted files were executed.

## Bundled SU68 firmware

The [MonstarGear SU68 download post](https://www.monstargear.co.kr/505/?bmode=view&idx=57926609) serves `MMPanel_Setup 4.64.zip` through its public attachment link. A fresh download was 67,826,950 bytes (SHA-256 `1e9a93ff8f96c3d5eb545c68c2f44df612858fa3de229fc2b4a1e3445f90794c`). Its sole EXE matches the pinned installer above. `innoextract` extracted the two ROMs below; both matched the earlier extraction byte-for-byte. No vendor code was executed. A search of the [public keyboard firmware catalog](https://www.monstargear.co.kr/260) for SU68 did not find a standalone listing. The public attachment is a software package, not an in-app firmware API.

The J2W68 IAP receive handler `0x06000bb1` joins `Directory.GetCurrentDirectory()` with `\\rom\\J2W68-1.bin` (`IL_14e4`–`IL_1512`) or `\\rom\\J2W68-2.bin` (`IL_06c9`–`IL_06f7`). Both pass a local path to `0x06000bb4`, which creates a read-only `FileStream` (`IL_00c0`–`IL_00c8`) and reads it with `BinaryReader.ReadBytes` (`IL_005d`–`IL_006c`). No network download is needed for this path, and no firmware download API was found in the inspected build. The post warns that connecting to the app can trigger an automatic update; local sourcing does not make startup safe.

| Update file | Bytes | IAP display version | Stored-prefix CRC | SHA-256 |
| --- | ---: | --- | --- | --- |
| `j2w68-1.bin` | 229,376 | `1.5.7.0` | `bc3d7d29` | `ea2741ca49f83b5c444804f16a2f70cab2e087ef19cbc9ee30ca524d07305350` |
| `j2w68-2.bin` | 65,536 | `1.5.7.0` | `70e8d366` | `b7018b1616e11e90a18402cbe4c2b78d173158982d1df3983c42d01807d25e28` |

`0x06000bb6 IL_0042`–`IL_005a` initializes the 16-byte metadata mask from FieldRVA `0x0400796e`. `0x06000bb1` XORs it backward from file offsets `0x33fff` and `0xefff` (e.g. `IL_2113`–`IL_2130`, `IL_0a5f`–`IL_0a7c`). The four version bytes in each decoded metadata region are `00 07 05 01`; the version formatter uses reverse file order (`IL_0d92`–`IL_0e32`, `IL_23b6`–`IL_2456`). Both regions also contain `00 61 22 33`, consistent with the observed `2233:0061` identity. The stored prefixes match the table-based CRC from `0x06000bb5` after interpreting the stored field as big-endian and reversing the `0x159d1f4b` XOR. This is an integrity check, not a signature or compatibility check.

Reproduce with `uv run --offline tools/inspect_mmpanel.py --j2w68-rom-dir /path/to/extracted/app/rom /path/to/extracted/app/MMPanel.exe`. Both ROMs match the sample's reported `1.5.7` in the first three version components. No newer verified release was found. Neither the version nor the model marker identifies the sample's exact board revision or distinguishes which payload applies. The payloads remain opaque: the metadata transform does not decode their code regions, and no device-side M1 handler has been identified. No image was flashed.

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

`MMPanel.MainWindowViewModel.PageCmd_Execute` (`0x0600051d`) references IAP navigation instance setters for A68, J3W68, J2W68, and JW68 at `IL_06d5`, `IL_086e`, `IL_117e`, and `IL_11a4`, respectively. These cross-namespace references locate an IAP UI entry point, not an automatic-update guard. A separate method, `MainWindowViewModel.kfCRUikccj` (`0x06000528`), references the `UsbDevice` constructor at 19 sites; both regular keyboard and IAP view models also reference that constructor. A transport constructor alone cannot distinguish updater traffic from normal settings traffic. The model strings used by those paths are stored separately from the restored code.

## SU68 device routing

```sh
uv run --offline tools/inspect_mmpanel.py --string-resource artifacts/mmpanel/4.64.J3tTqb/app/MMPanel.exe
```

Method `0x06007535` loads the 126,260-byte string resource at `IL_302b`. A byte-only CIL data-flow trace and the keyed rolling decoder produced identical bytes (SHA-256 `d1f70fb337b8d5f82d002fcc8fee17e60cfb9ffcab01433c5b40907b7d81d485`). The decoded resource parses to exactly 1,847 records, each with a little-endian 32-bit byte count followed by UTF-16LE text. The following anchors are specific to the pinned build:

| Method | Static evidence |
| --- | --- |
| `MainWindowViewModel..ctor` (`0x06000502`) | `PRODUCT_ID_LIST` row 130 contains `vid_2233`, `pid_0061`, `mi_02`, and `4`. The four string-offset loads are `IL_2f6b`, `IL_2f86`, `IL_2fa1`, and `IL_2fbc`. |
| `DeviceManagement.SearchDevice` (`0x06000010`) | Requires all three HID path substrings in columns 0–2 (`IL_0120`–`IL_0169`) before adding the path. It does not use column 3 for matching. |
| `MainWindowViewModel.kfCRUikccj` (`0x06000528`) | Loads row 130, column 3 at `IL_9b50`–`IL_9b5b`, wires the regular `MMPanel.Keyboard.J2W68.NavigationViewModel.HidRcvProc` at `IL_9b6a`, then constructs `UsbDevice` at `IL_9b90`. |

The matching table and regular J2W68 callback make **MI_02 / Report `0x04`** the supported candidate for tracing this sample's settings path. The report ID comes from the physical [Windows HID capabilities](USB_HID_INVENTORY.md#windows-observations), not from interpreting the table string `4`. Other 68-key branches also use the SU68 display label, so it cannot substitute for the VID/PID/interface match. This establishes static routing in 4.64, not the live report exchange, AP/RT field semantics, or safety of MMPanel startup.

## J2W68 magnetic settings

- `NavigationViewModel.HidRcvProc` (`0x0600623b`) takes its payload pointer from `rcvBuf[1]` at `IL_2d0d`–`IL_2d15` and `IL_c325`–`IL_c328`. The `IL_1eae` switch handles INIT CRC responses `0xc7`–`0xc9`. It reads the reported CRC from payload bytes 8–11 and compares it with host cache data through `0x0600623d`. If the corresponding cache cannot be reused, it queues the magnetic bank request `0x19`, `0x1a`, or `0x1b` (`IL_3344`, `IL_baa0`, `IL_9f06`). `0x0600623c` writes logical payload bytes `[0..2] = 08 00 <opcode>` and advances the queue. These are internal bytes, not a complete wire report. A bounded trace of `0x0600623c` and `0x0600005a`, modeling the normal connected branch and a fresh zeroed queue slot, yielded M1 frame `04 86 96 d7 6a f2 72 99 48 58 61 27 58 e8 9a 7f 01 95 ee ed 2f`. M2 and M3 change byte 3 (counting the ID at zero) to `d4` and `d5`. The trace itself did not exchange reports. The [hardware probe](PROTOCOL.md#first-settings-read-partial-response) subsequently verified only the first M1 response fragment, not the complete snapshot.
- `IL_33f3` dispatches the three bank replies. Payload bytes 3–4 are the little-endian fragment count (`IL_73cf`), bytes 5–6 are the one-based fragment index (`IL_2504`), and data starts at byte 8 (`IL_2892`). Each fragment goes to offset `12 × (index − 1)` (`IL_852c`). Non-final copies use 12 bytes (`IL_c0cd`, `IL_3a03`, `IL_2249`); final copies use the length at byte 7 (`IL_795c`, `IL_5086`, `IL_b2f8`). The destination is the first field of `mag_cfg_t.key[0,0]` (e.g. `IL_6dc5`–`IL_6dd6`), not the preceding CRC field. The five-by-fifteen array contains sequential `mag_key_cfg_t` records: two bytes followed by six unsigned 16-bit fields, yielding a derived 1,050-byte matrix. The [stock capture](PROTOCOL.md#observed-mmpanel-bank-transfer) shows a final length of 8, for 1,052 transfer bytes. `tools/decode_j2w68.ts` validates the captured framing, decodes the 1,050-byte matrix, and leaves the final two bytes uninterpreted. The decoder preserves raw values and does not map matrix slots to physical keys.
- The stock J2W68 fixed and rapid trigger views bind their sliders through `CZValueConverter` (`0x060062e3`, `IL_00dd` and `IL_0172`; `0x060062ec`, `IL_018f`, `IL_0224`, and `IL_02b9`). Conversion integer-divides the raw value by 10 (`0x06000305`, `IL_0030`–`IL_003e`), and conversion back multiplies by 10 (`0x06000306`, `IL_004a`–`IL_0058`). The RT text bindings use `CZTextValueJWConverter` (`0x060062ec`, `IL_00ed`, `IL_034e`, `IL_03e3`), which divides by 200, displays `OFF` below `0.005`, and otherwise formats three decimal places (`0x06000347`, `IL_006f`–`IL_0084`, `IL_00ba`–`IL_0119`). Hence one raw unit represents 0.005 in the stock RT display, and one integer slider unit represents 0.050 there. These are UI conversions, not confirmed physical travel or permissible firmware ranges.
- `MagCfgViewModel.ReloadMagCfg` (`0x06005e67`) reads the existing model; it does not query hardware. The fixed and rapid trigger setters (`0x06005e8c`, `0x06005ea2`) instead enqueue `08 31 …`, a separate edit path. Both emit the same 19-byte logical prefix: `08 31 <type> <mag_cfg_layer> <row> <column> <rt_on>` and six LE16 fields in order `rt_head`, `rt_down`, `rt_up`, `fix_down`, `fix_up`, `fix_dead`. For example, fixed `IL_091e`–`IL_0922` and rapid `IL_078d`–`IL_0791` take the type from the caller; fixed `IL_0585`–`IL_059a` takes `mag_cfg_layer` from `dev_cfg_t`, not the ordinary remap layer. The serializer emits both AP and RT values even for a single-key edit. The fixed and rapid `PageCmd_Execute` methods dispatch `SAVE` through their `ApplyToAll` getter and choose type `1` when false (`0x06005e8a IL_03ee`–`IL_03f4`, `0x06005ea0 IL_0889`–`IL_088f`), or type `7` when true (`IL_01cf`–`IL_01d5`, `IL_0331`–`IL_0337`). A bounded offline dispatch check exercised both branches of both stock editors. This establishes the stock UI choice, not live semantics or persistence. The serializer has no explicit `SAVE_END` but that does not establish volatility. A verified original record, explicit approval and live readback are required before any edit or restoration is considered. `MagCfgViewModel.MemCmd_Execute` (`0x06005e60`) can change the selected host model. Neither the host cache nor the edit queue proves when device values are persisted.
- The regular `OPEN` path queues `INIT_START` (`08 00 00`) after setting the stock connection mode (`0x0600623a`, `IL_06a7`–`IL_06ad`, `IL_0e64`, `IL_02ce`–`IL_02d5`). The matching INIT reply takes case 0 of `IL_33f3` and queues `G24_INIT` (`IL_93e2`–`IL_93ea`) instead of parsing a settings payload. This is a distinct session handshake. Static analysis alone did not establish its firmware effects or incomplete-session safety. Subsequent captured and independent-client tests validate the complete startup/HAND prefix through M1, resolving the earlier one-fragment read failure; interrupted-session effects remain unknown. In contrast, on the stock nonfinal M1 path, the copy at `IL_c0cd` reaches `ret` at `IL_5052` through dispatcher states 11, 1434, 1260, 1000, and 557 without queuing another J2W68 report. This does not rule out a separate transport condition. The `set_ConnMode(2)` method itself (`0x0600004d`, `IL_0093`–`IL_0096`, `IL_00dc`–`IL_00e4`, `IL_0061`–`IL_0071`) only updates host fields and signals a host event; it does not send a report. A bounded synthetic trace starting at the `G24_INIT` reply arm (`0x0600623b IL_177e`) models a final four-byte payload copy at `IL_9162` and then queues `DEV_INIT` at `IL_ca56`. This extends the stock host sequence, but it neither validates the synthetic payload on hardware nor establishes what the firmware does on receipt.
- The final `DEV_INIT` reply (selector `0x01` of `0x0600623b IL_33f3`) copies the last fragment into the host `dev_cfg_t` (`IL_2b57`–`IL_2b66`), clears `FastConn.is_low_power` (`IL_3785`), and notifies `DevMode` (`IL_5054`–`IL_5068`). Dispatcher case 1055 reaches the `IsUsbMode` notification (`IL_7e50`–`IL_7e64`). When the field `0x0400658f` tested by predicates `0x06006249`/`0x0600624a` is null, the path continues through `IsBLEMode`, `IsG24Mode`, `WirelessSleep`, `SleepDelay`, and `IsWinLock` notifications (`IL_bf7c`–`IL_bf90`, `IL_c275`–`IL_c289`, `IL_30ba`–`IL_30ce`, `IL_c57a`–`IL_c58e`, `IL_caa9`–`IL_cabd`). This verified prefix ends at dispatcher case 1346. These direct calls are host notifications, not verified USB reports. The next enqueue and any effects of notification subscribers are unverified.
- The varying `HAND` (`0x04`) reports are generated by the stock USB transport, not the magnetic bank callback. `GetInputReportData20` constructs `System.Random` and calls `NextBytes` on the send buffer (`0x06000057 IL_0271`–`IL_0281`), overwrites byte zero with `0x04` (`IL_03ca`–`IL_03d3`), and copies into the queue field `0x0400004a` (`IL_0230`–`IL_0252`). The sender routes this queue through the normal masked output routine (`0x06000064 IL_0408`–`IL_0413`). The [stock capture](PROTOCOL.md#observed-mmpanel-bank-transfer) shows one `HAND` between every pair of bank fragments. This identifies construction, not a complete independent-client scheduling contract.
- The host-cache comparison at `0x0600623d IL_02c0` uses `0x0600062b` (`IL_0b49`–`IL_0b55`) to compute a checksum over a local file. `0x0600062b` reads the file into a zero-initialized buffer rounded up to a multiple of four bytes, then calls a checksum helper (`IL_00e7`–`IL_00ef`, `IL_015a`–`IL_0161`, `IL_0215`–`IL_0223`, `IL_010d`–`IL_011d`). The cache is also deserialized into a model in this routine's caller. The comparison does not establish the checksum input format for the raw 1,052-byte bank reconstructed from HID fragments (1,050 record bytes plus two uninterpreted bytes); do not use it as a raw-bank integrity gate without further evidence.
- Stock queues `MAG_CAL_INIT` (`0x18`, `0x0600623b IL_932d`–`IL_9334`) after notifying `MonitorActived` and `MC_Sync` (`IL_3a53`–`IL_3a73`, `IL_46d9`). This is distinct from the host UI action that starts calibration. The reply arm for subcode `0x18` (`IL_7db5`) reassembles calibration data across fragments; the final copy (`IL_c93e`–`IL_c94d`) precedes initialization of the host's per-key calibration model. The loop exits at `IL_c638` and reaches the M1 CRC queue (`IL_6049`–`IL_6053`) after updating `calChanged`, `calWell`, and `calTick`. These checkpoints establish the host-side predecessor. The complete captured startup sequence has since been reproduced by the independent native and browser clients; firmware-side implementation details remain unknown.
- `UsbDevice..ctor` converts the product-table string `4` to a byte at `IL_0313`–`IL_031e`. `UsbDevice.BxcdTvBto` (`0x0600005a`) copies the queue to the output buffer starting after the ID (`IL_00e4`–`IL_0102`), sets byte zero (`IL_0573`–`IL_0581`), and XORs the following bytes with the table from FieldRVA `0x040079c7` (`IL_0533`–`IL_0550`) on its stream-write path (`IL_034e`–`IL_0353`). `GetInputReportData20` has a separate receive mask at `IL_044b`–`IL_0468`. A bounded offline trace of `DEV_INFO_CMD` (`0x06000061`) and the queue-to-stream path (`0x0600005a`) with a fresh queue slot and a 21-byte output buffer produced `04 9e 96 ce 6a f2 72 99 48 58 61 27 58 e8 9a 7f 01 95 ee ed 2f`. The trace recorded the bytes in memory; it did not run MMPanel or access USB. The expected unmasked response head is `0x10`, with displayed version components from payload bytes 8–10 (`0x0600623b`, `IL_8bac`, `IL_bf67`–`IL_bf6f`, `IL_4f7b`–`IL_4f84`, `IL_5d5c`–`IL_5d65`). This is a single device-information candidate, not a verified settings query or evidence that device-side effects are absent. Live use requires explicit approval; no automatic retry or follow-on command is permitted in that test.

### J2W68 full-key programming (remap)

Three non-obfuscated structures describe the Programming screen's device format, and their field tokens make the traffic traceable:

| type | TypeDef | fields |
| --- | --- | --- |
| `MMPanel.Keyboard.J2W68.full_key_prog` | 3487 | `uid` `0x04005e82`, `all_step` `0x04005e83`, `key` `0x04005e84` |
| `MMPanel.Keyboard.J2W68.full_key_prog_t` | 3562 | `crc_value` `0x0400616f`, `all_step` `0x04006170`, `key` `0x04006171` |
| `MMPanel.Keyboard.J2W68.full_key_prog_page_cmd` | 3641 | `OPEN MOD PROG MEDIA FN DKS RESET LOCK SELECTOR_RETURN IMPORT EXPORT WASD_DKS_ON WASD_DKS_SNAP_OFF SNAP_TAB_ON SUB_CLOSE SUB_CLOSE_OVER CLOSE` |

The single `crc_value` per command matches the captured traffic, where one remap save carried exactly one `08 c8 00 <value>` per page write and the preceding `08 c8 02 <value>` guard replayed the value the host had cached from the device. A field-reference scan over all 27,659 protected bodies finds only six call sites for these structures: `ProgModeViewModel.PageCmd_Execute` (`0x06005def`), `ProgModeViewModel.SendProgData` (`0x06005df4`), `ProgModeViewModel.b98Eqb3oTLB` (`0x06005df5`), `NavigationViewModel.HidRcvProc` (`0x0600623b`, 180 references), `MemToBinFile` (`0x0600623e`) and `BinFileToMem` (`0x0600623f`). The receive engine is a single 52,322-byte flattened body, and the two binary-file routines are the stock import/export pair, so the remap record layout is not copied byte-for-byte from a struct: the serializer assembles it from `key`, `all_step` and the cached CRC inside those methods.

The frame builder `b98Eqb3oTLB` (2,580 bytes) and the dispatcher `SendProgData` (5,710 bytes) both read the queue fields `step`, `roll_delay`, `interval`, `is_roll` and `is_combo`, so the observed `08 e1` / `08 03 <seq>` / `08 c8` / `08 e2` grouping is produced there rather than in the view model.

Two negative results bound the remaining work. First, operand names cannot identify call targets: the obfuscator gives over 1,700 distinct methods the same name `aFdQxmG42`, so only the metadata token plus its declaring type distinguishes them, and those declaring types are themselves obfuscated shells. Second, the decimal constants in `HidRcvProc` are flattened state-machine labels, not report opcodes: `ldc.i4 226` and `ldc.i4 242` sit beside `switch` cases that the dispatcher jumps to, and the same body both reads magnetic banks and parses remap replies. Searching those literals for the captured `0xe1`/`0xe2`/`0xf2` byte values therefore produces false matches. Recovering the remap record layout from IL now needs a body-restoring PE rewrite so a real decompiler can consume it, or a capture that varies a single known field.



### Stock magnetic key coordinates

The pinned executable's loader `0x06007638` opens resource `Px2OVFDWU0BIyVrWeQ.IFsT9brwaxQd8jeeAA` at `IL_0f10`–`IL_0f1f`. Its rolling transform adds a cyclic LE32 key word (`IL_0ccf`–`IL_0cf8`, `IL_2bb1`–`IL_2bb6`), followed by the shared word recurrence, with a three-byte tail. The offline CIL trace matched the first 80 decoded bytes. Applying that transform and inflating the complete raw DEFLATE stream yielded a 10,463,232-byte PE/CLI resource assembly (SHA-256 `61333a5000e8006e14da11e6baa14d50eddb37ba5eec1284e426892ef530da3c`). The bytes were parsed, not loaded in a CLR. Run `uv run --offline tools/inspect_mmpanel.py --layout-resource /path/to/extracted/MMPanel.exe` to reproduce the carrier and J2W68 BAML identities without extracting files.

`MMPanel.g.resources` contains `view/keyboard/j2w68/magcfg/magcfgview.baml` (SHA-256 `1bea534e7ab9f3814895e0568c845e0496b4ffdc5220b5151a5f0689536c63b3`). Its 68 `MagCfgButton` elements have unique zero-based `RowNum` and `ColNum` coordinates. The getters are ordinary field reads (`0x06000d8a`, `0x06000d8c`); the constructor (`0x06000d8e`) does not assign those fields, so an omitted coordinate is zero. `0x06005e57 IL_01f4`–`IL_0214` indexes `mcb` using both properties; `ReloadMagCfg` indexes the button and magnetic record by the same row and column (e.g. `0x06005e67 IL_01bd`–`IL_01e9`).

| Row | Stock key labels in columns 0–14, in order |
| --- | --- |
| 0 | ESC, 1, 2, 3, 4, 5, 6, 7, 8, 9, 0, -, =, BACK, `~` |
| 1 | TAB, Q, W, E, R, T, Y, U, I, O, P, `[`, `]`, `\`, DEL |
| 2 | CAPS, A, S, D, F, G, H, J, K, L, `;`, `'`, —, ENTER, PU |
| 3 | SHIFT, Z, X, C, V, B, N, M, `,`, `.`, `/`, —, SHIFT, ↑, PD |
| 4 | CTRL, WIN, ALT, —, —, SPACE, —, —, —, ALT, FN, CTRL, ←, ↓, → |

The seven dashes are unbound stock UI positions, not evidence of unpopulated firmware records. This is MMPanel's stock J2W68 UI mapping, not an observed physical mapping on the sample. Do not equate these coordinates with the standalone Studio's illustrative key IDs. This extraction itself performed no device I/O. The separate live editor now uses these stock labels and the independently verified write transaction; its mechanical mapping remains unverified.

## Feature declarations

A byte-only `dnfile` scan of the pinned assembly found these TypeDef declarations under `MMPanel.Keyboard.J3W68`:

| Area | Types |
| --- | --- |
| Triggers and calibration | `MagCalViewModel` (`0x02000d25`), `MagCfgViewModel` (`0x02000d27`), `MagFixTrigViewModel` (`0x02000d29`), `MagRapidTrigViewModel` (`0x02000d2a`) |
| Assignment and functions | `ComboKeyProgViewModel` (`0x02000d14`), `DKSModeViewModel` (`0x02000d15`), `FnModeViewModel` (`0x02000d19`), `FullKeyProgViewModel` (`0x02000d1a`), `MediaModeViewModel` (`0x02000d1b`) |
| Lighting | `MB_BreathViewModel` (`0x02000d2d`), `MB_GradientViewModel` (`0x02000d33`), `MB_WaveViewModel` (`0x02000d3f`), `MixCircleViewModel` (`0x02000d50`), `MixTopViewModel` (`0x02000d54`) |

`MagCfgViewModel` declares `get_RtOn`/`set_RtOn`; `MagRapidTrigViewModel` declares `get_ApplyToAll`/`set_ApplyToAll`. A `MagRapidTrigViewModel` also appears under `JW68`, `J2W68`, and `A68`. Similar names across namespaces make it unsafe to identify the user's board by the feature list. These are declarations in this build, not an inventory of controls reachable on a particular SU68 revision. See [the feature matrix](PROTOCOL.md#feature-coverage) for what public SU68 sources independently corroborate.

A byte-only pass across the 33,722 file-backed CIL bodies in the pinned build found no direct `ldc.i4`/`ldc.i4.s` literal for VID `0x2233` or either tested 32-bit packing of `2233:0061` (`0x00612233`, `0x22330061`), and no `ldstr` value containing `SU68` or `VID_2233`. The standalone PID value `0x61` appeared in 12 integer loads, which does not identify a board. The file-backed scan does not cover runtime-computed values or model identity stored in resources; the resource-based match above explains why scanning literal opcodes did not find this VID/PID.

The protected CIL is available for tracing. `tools/dump_mmpanel_il.py` disassembles it on macOS without any Windows tooling: it reads the protected body resource from the pinned `MMPanel.exe`, matches each record to its `MethodDef` by `Rva + stub header size`, and resolves call/field operands against the metadata tables. It verified against the pinned 4.64 build, where all 27,659 protected records map to exactly one method. Bodies for `MMPanel.Keyboard.QC64.FullKeyProgViewModel` disassemble with real sizes (`PageCmd_Execute` 3,128 bytes, `MemCmd_Execute` 2,282 bytes, `SendProgData` 1,344 lines), while the PE itself only holds `nop`/`ret` stubs, so the stub view must never be used to judge whether a method is implemented.

Twelve `SendProgData` implementations exist, one per keyboard family, and none contains a literal `0xe1`, `0xe2`, `0xf2` or `0xc8` constant, which matches the earlier finding that command opcodes are passed through the queue field rather than materialised as `ldc.i4`. Identifying which of the twelve drives the observed SU68 needs the product-to-family mapping, not opcode archaeology. The J2W68 family that already produced this repository's decoders declares `ProgModeViewModel.SendProgData` at `0x06005df4`; its body is a paced dispatcher over `step`, `roll_delay`, `interval`, `is_roll`, `is_combo`, `writeAddr` and `data`, so it consumes queued frames instead of building the 17-byte remap payload. The payload builder is therefore above it, in the `key_row`/`key_col`/`key`/`type` path. The [stock capture](PROTOCOL.md#observed-mmpanel-bank-transfer) validates the magnetic bank framing and shows `HAND` traffic between fragments; the per-key edit path is now cross-checked against live packets and real browser AP/RT readback and restoration in [the protocol evidence](PROTOCOL.md#edit-acknowledgement-and-integrated-ui-verification). Physical travel calibration, firmware constraints, the automatic-update guard, and on-device persistence remain unverified. Correlate restored methods with [capture evidence](WINDOWS_CAPTURE.md) before implementing or replaying any command.
