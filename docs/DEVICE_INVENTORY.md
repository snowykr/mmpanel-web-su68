# Device and Asset Inventory

| Asset | Status |
| --- | --- |
| Everglide/MonstarGear SU68 | Detected over USB on macOS as `2233:0061` (M.M Studio). See the [physical HID inventory](USB_HID_INVENTORY.md#physical-observations). The Windows `DEV_INFO` exchange reported [firmware 1.5.7](PROTOCOL.md#observed-version-query) on this sample; `bcdDevice` is a separate USB field. The board revision remains unverified. |
| Development environment | Apple Silicon macOS (`arm64`); Chrome `157.0.8103.79` recorded in the development inventory. The [macOS chooser observation](USB_HID_INVENTORY.md#browser-observations) used Ego Browser (Chromium 156), not that Chrome build. |
| Windows capture environment | Windows 11 Pro build 26200 (`snowin`). USBPcap was installed and verified in the recorded trial; local captures include enumeration, stock settings traffic, and independent reads. See the [capture procedure](WINDOWS_CAPTURE.md) for rechecking readiness before a new run. |
| MMPanel installer | Local `MMPanel_Setup 4.64.exe` in the repository root. Extracted without running the installer during static analysis. The stock MMPanel app was run separately on Windows for approved captures. See [formats and hashes](MMPanel_STATIC_ANALYSIS.md#files). |

The [vendor's SU68 notice](https://www.monstargear.co.kr/257/?bmode=view&idx=57926609) links to MMPanel 4.64 for Windows and warns of automatic firmware updates. The [vendor's web configurator list](https://www.monstargear.co.kr/keywebset) included the SU64, but not the SU68, when checked. Do not connect the SU68 to a configurator for a different model.

Exact original M1 bank restoration was verified for [scoped AP/RT edits](PROTOCOL.md#edit-acknowledgement-and-integrated-ui-verification). This is not a full-device backup or recovery procedure. Each table is stored only by its [save command](PROTOCOL.md#save-command-summary) (or, for DEV and lighting, by a Fn release); saved tables survived firmware reboots and host-side restarts, and unsaved edits are lost on any re-enumeration, including a [real cable unplug](PROTOCOL.md#real-cable-unplug). Recovery after power loss during a save is unverified. Preserve existing profile backups or screenshots. Do not open an unapproved MMPanel session just to record current settings.
