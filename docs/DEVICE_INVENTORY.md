# Device and Asset Inventory

| Asset | Status |
| --- | --- |
| Everglide/MonstarGear SU68 | Detected over USB on macOS as `2233:0061` (M.M Studio). See the [physical HID inventory](USB_HID_INVENTORY.md#physical-observations). Board revision and firmware version remain unverified. |
| Development environment | Apple Silicon macOS (`arm64`), Chrome `157.0.8103.79`. |
| Windows capture environment | A separate Windows PC was reported in the handoff. USBPcap setup and captures have not been performed. |
| MMPanel installer | Local `MMPanel_Setup 4.64.exe` in the repository root. Extracted without installing or running it. See [formats and hashes](MMPanel_STATIC_ANALYSIS.md). |

The [vendor's SU68 notice](https://www.monstargear.co.kr/257/?bmode=view&idx=57926609) links to MMPanel 4.64 for Windows and warns of automatic firmware updates. The [vendor's web configurator list](https://www.monstargear.co.kr/keywebset) included the SU64, but not the SU68, when checked. Do not connect the SU68 to a configurator for a different model.

Backup and restore are unverified. Preserve any existing profile backups or screenshots. Do not connect the SU68 to an unverified MMPanel session just to record its current settings.
