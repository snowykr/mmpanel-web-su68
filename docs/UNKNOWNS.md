# Open Questions and Priorities

| Priority | Open question | How to verify |
| --- | --- | --- |
| 1 | Which interface carries settings? What are the board and firmware revisions? | Correlate Windows enumeration and verified MMPanel traffic with the [physical and browser HID inventory](USB_HID_INVENTORY.md). WebHID metadata exposes both candidate reports; their purposes remain unknown. |
| 2 | Which restored MMPanel methods bind the SU68, construct packets, and persist settings? Can automatic updates be prevented during capture? | Trace the [recovered CIL and delegate bindings](MMPanel_STATIC_ANALYSIS.md#recovered-method-bodies) offline, then cross-check with a [Windows capture](WINDOWS_CAPTURE.md). Do not connect through MMPanel until the safety conditions are met. |
| 3 | Can WebHID perform the verified read? What are the field layouts, units, and ranges for actuation point (AP) and rapid trigger (RT)? | Follow the [protocol evidence requirements](PROTOCOL.md), test the decoder with captures, and exercise only verified reads on hardware. |

Board compatibility, persistence, and recovery remain unverified. Writes, firmware, bootloader, and calibration are deferred. Automatic calibration at boot, if present, does not establish that host-triggered calibration is safe.
