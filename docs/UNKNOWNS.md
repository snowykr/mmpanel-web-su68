# Open Questions and Priorities

| Priority | Open question | Current evidence and verification |
| --- | --- | --- |
| 1 | Do all 68 stock-view coordinates correspond to the physical keys on this sample? | All labels and coordinates match the hash-pinned J2W68 BAML. Real Ego WebHID edited AP, RT press/release and the RT flag at `(2,1)` and restored the original complete bank. With rapid trigger off and `(2,1)` actuation raised to raw 800, pressing physical A produced no key report while physical S still produced three, confirming `(2,1)` as A. The other 67 coordinates and sensor travel remain unobserved; the live editor labels its mapping as the stock view. |
| 2 | What firmware ranges and physical units apply, and do edits persist after power loss? | The [protocol record](PROTOCOL.md) verifies raw integer fields, complete readback, and exact restoration on firmware 1.5.7. Stock display conversions are recovered, but not calibrated physical measurements. The editor uses raw units. Reboot persistence, board revision, and recovery after physical interruption remain unverified. |
| 3 | How should an independent client edit other banks? | Stock MMPanel captures contain all three banks. Native and real Ego clients verify M1/layer zero. The editor rejects any other active layer instead of extrapolating a write flow. Report `0x05` remains unexplained. |

The live editor exposes only per-key AP (`fixedPress`), RT flag, RT press and RT release. Other fields are retained unchanged. Lighting, remapping, all-key edits, firmware, bootloader, calibration-start and factory reset are not implemented as device actions. The separate demo controls remain host-only drafts.

The operator explicitly accepted possible vendor auto-update for the stock capture. No update screen or IAP transition was observed. No firmware image was flashed by this project; the original settings were restored after every successful live edit test. Lack of an observed update is not an update-prevention interlock.
