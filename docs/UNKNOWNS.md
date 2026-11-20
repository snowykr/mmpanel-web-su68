# Open Questions and Priorities

| Priority | Open question | How to verify |
| --- | --- | --- |
| 1 | What are the SU68 VID/PID, board and firmware revisions, target interface, usages, and reports? Which collections does Chrome expose? | Follow the [Mac USB/HID procedure](USB_HID_INVENTORY.md) and compare with Windows enumeration. Requires a physical SU68. |
| 2 | Which restored MMPanel methods bind the SU68, construct packets, and persist settings? Can automatic updates be prevented during capture? | Trace the [reconstructed dispatch map and JIT bootstrap](MMPanel_STATIC_ANALYSIS.md) offline, then cross-check with a [Windows capture](WINDOWS_CAPTURE.md). Do not connect through MMPanel until the safety conditions are met. |
| 3 | Can WebHID perform the verified read? What are the field layouts, units, and ranges for actuation point (AP) and rapid trigger (RT)? | Follow the [protocol evidence requirements](PROTOCOL.md), test the decoder with captures, and exercise only verified reads on hardware. |

Board compatibility, persistence, and recovery remain unverified. Writes, firmware, bootloader, and calibration are deferred. Automatic calibration at boot, if present, does not establish that host-triggered calibration is safe.
