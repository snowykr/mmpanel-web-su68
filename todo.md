# SU68 Configurator — Feature Parity Todo

Reference: [Venom web driver](https://venom.how/) audited on 2026-11-21 in desktop Chromium via Ego Browser (demo mode, `VENOM87HE RGB 6.25U`). Venom supplies the feature categories, not protocol or hardware evidence. This matrix covers the observed SU68 (`2233:0061`, firmware 1.5.7) and its `MI_02`/J2W68 settings collection. Protocol claims come from MMPanel analysis or SU68 traffic, as noted below; a declaration or a UI control alone does not prove device behavior.

Status: **done** = implemented and verified on this sample for the stated scope; **partial** = a verified subset is implemented; **protocol only** = observed on hardware but not exposed as a Studio write; **re** = device behavior or protocol still needs investigation; **host** = implemented locally without device traffic; **out** = not pursued under the existing safety scope or without evidence that this firmware exposes the data.

## 1. Magnetic banks and Programming layers

- **Magnetic settings (AP/RT):** M1/M2/M3 bank selectors `0x19`/`0x1a`/`0x1b`, with CRC selectors `0xc7`/`0xc8`/`0xc9`. The reader uses the verified startup prefix and `HAND` pacing. Each bank has 75 × 14-byte records plus two uninterpreted trailing bytes. Studio can read all three banks and display the reported active magnetic layer. Only active M1 (layer `0` as reported by `DEV_INIT`) is writable, using a single type-1 `08 31 01` record, ACK and complete bank comparison. The other two actuation banks remain read-only. See [bank transfer](docs/PROTOCOL.md#observed-mmpanel-bank-transfer) and [magnetic edit and restoration](docs/PROTOCOL.md#observed-single-record-edit-and-restoration).
- **Programming (remap):** layer 1 → page `0x02`, layer 2 → `0x04`, layer 3 → `0x13`. Studio sends the captured `08 02 05 00 <zero-based index> …` selector and verifies the single-record remap on the selected layer's page. Selection is not independently read back. Verified remaps on layers 2 and 3 do not establish a write path for M2/M3 actuation. Page-token selectors are separate from the magnetic CRC selectors; a token rewrite is not a compare-and-swap guard. See [Programming layers](docs/PROTOCOL.md#the-three-layers-are-three-pages) and [page checksums](docs/PROTOCOL.md#configuration-page-checksums).

## 2. Feature matrix

| # | Category | Status | Verified scope and limits |
| --- | --- | --- | --- |
| 1 | Connect / device identity | **done** | WebHID `2233:0061`, usage `0x0c/0x00`, report `0x04`, 20-byte payload. Chooser alone is permission-only; the separate snapshot action opens the collection. |
| 2 | Firmware version | **done** | `0x10` reply reported 1.5.7 in the live panel. |
| 3 | Actuation point | **done** | Active M1 only. `fixedPress` is editable as a raw value; physical A suppression was verified on this sample. Other stock key labels are not a physical mapping test. |
| 4 | Rapid trigger | **partial** | Studio edits the raw M1 RT flag and press/release thresholds. Stock `Key Range` per-key saves were separately replayed and read back on `0x19`; that path is not exposed because its field-group/slot mapping and per-key defaults are not fully decoded. |
| 5 | RT head / fixed release / deadzone | **done** | `rtHead`, `fixedRelease` and `fixedDead` are editable raw M1 fields; physical units and behavior are not verified. |
| 6 | Bulk AP/RT / Apply to all | **out** | Multi-select in the key grid is not a device write. Type `7` is a static lead only; the stock `Apply to all, and restart.` action was not exercised and remains outside the current safety scope. |
| 7 | Magnetic banks M2/M3 | **partial** | Live read and active-layer display; no M2/M3 actuation write or restoration path. |
| 8 | Layered remap / modifier slots | **partial** | Mode-1 remap is limited to record 5 on layers 1–3 and record 6 on layer 1 only. Record 21 is blocked after a trial changed additional bytes that the mode-0 write did not restore. Studio verifies by page diff, not by assuming a fixed stride. Column 0 is a modifier slot; only row 4 (left Shift) was physically observed. |
| 9 | DKS / FN / media / shared clear | **partial** | Only record 5, with Programming layer 3 explicitly selected before the transaction and readback on `0x13`. DKS readback confirms the command byte, not the trigger key; changing the trigger affected physical output without exposing that key in the pages read. The table-`0x02` clear removes an assignment; it cannot reconstruct a previous DKS trigger. |
| 10 | Counter-strafe modes | **done** | The bare WASD DKS, SNAP and off selectors were replayed and verified on page `0x13`. This is not a general SOCD pair editor or a physical behavior test of those modes. |
| 11 | Combo / configurable SOCD (including A-SOCD) / Tap Hold / OKS / Focus Keys | **re** | No verified device transaction for these controls. Static declarations and Venom screens are not proof of SU68 availability. |
| 12 | Lighting presets | **partial** | 22 captured presets; Studio sends `08 05` and confirms the index at page `0x06` byte 0. The captured parameter bytes are not a restorable snapshot. Brightness, sensitivity, style, direction, speed, EQ mode and gain had no observed write in the captured stock session. |
| 13 | Macro assignment and steps | **protocol only** | A wrapped record/step transaction and a matching clear changed layer 1, page `0x02`. This proves a device write and assignment clear, not playback, general key mapping or exact rollback. See [macro evidence and blockers](#macro-blockers). |
| 14 | Macro hold / repeat | **re** | No immediate output report in one no-save toggle trial. Save-time encoding and actual playback behavior remain unknown. See [macro evidence and blockers](#macro-blockers). |
| 15 | Polling rate / NKRO / locks / sleep | **re** | Static rate and sleep declarations do not establish a J2W68 report family or stock control on this hardware. |
| 16 | Profiles / import / export | **host** | Named snapshots can be imported and stored in this browser. Draft import and presets update the separate host draft only; draft import rejects unrelated JSON. Neither type of import writes to the device. |
| 17 | Debug transcript / probes | **done** | Current-session masked transcript and read-only firmware, page and page-token probes. |
| 18 | Live analog key depth | **out** | Three held depths yielded only binary keyboard report `0x01` and no vendor payloads; no analog source was observed. Windows did not expose that keyboard collection to WebHID. See the [HID inventory](docs/USB_HID_INVENTORY.md#verified-interface-traffic-on-the-wire). |
| 19 | Calibration checklist | **host** | Manual checklist only. The startup calibration-data read is not a calibration-start action. |
| 20 | Firmware update / bootloader / factory reset / calibration start | **out** | Excluded by the existing safety gates. |

## 3. Work plan

### Verified milestones

- [x] Ship the active-M1 raw editor for all seven fields, firmware read, masked Debug log and stock-labelled key grid. Read all three magnetic banks without enabling M2/M3 actuation writes.
- [x] Ship local profiles, validated draft import/export and draft-only presets.
- [x] Ship the verified remap and DKS/FN/media/clear subsets listed above, plus bare counter-strafe mode selection and backlight presets.
- [x] Capture and replay the stock per-key `Key Range` save and the layer-1 macro write/clear. These are protocol milestones, not Studio write features.

### Open work and blockers

- [ ] Establish mapping and a verified recovery path for any additional AP/RT write scope: M2/M3 actuation or the stock per-key `Key Range` variant. Do not infer a magnetic write path from Programming-layer support.
- [ ] Establish record-specific evidence and a safe recovery path before extending the remap or DKS/FN/media/clear allowlists. Do not use the record 21 trial as evidence for enabling that slot.
- [ ] Investigate the unverified advanced/focus keys, system settings and lighting parameters listed in the matrix. Keep declarations and no-write captures separate from live protocol evidence.
- [ ] Resolve the macro rollback and playback/repeat blockers below before exposing a macro writer. Leave excluded operations out of the checklist.

### Macro blockers

- **What landed:** The direct replay with the captured session bookends wrote macro state on layer 1; replaying the clear removed assignment fields. Bare record/step replay alone did not establish success. Recorded key presses while creating a macro are not playback verification. Example key bytes from the captures do not validate a general assigned-key mapping. See [macro write and clear evidence](docs/PROTOCOL.md#macro-transfer-framing-and-layer-1-readback).
- **Rollback is not verified:** A clear removed assignment fields but left macro-associated block bytes. On layer 1, `page 0x02[1328]` changed `0x00 → 0x05` after SNAP on, `0x05 → 0x01` after the macro write, and `0x01 → 0x00` after clear. The last byte value did not restore the pre-macro `0x05`; the meaning of this overlap and its effect on counter-strafe behavior are unknown. A clear is not a restoration of the original state. A writer needs a verified baseline and restoration of the previous assignment and affected settings, not a guessed page write.
- **Hold/repeat is not verified:** Four no-save toggle clicks produced no immediate output report in one capture. The saves compared used different assigned keys/steps and did not hold `press hold` constant, so they do not establish whether `press repeat` is encoded on save. Repeating `abc` and many `x` characters were reported in earlier playback trials. Playback of the repeat-off save was not tested. A controlled comparison must keep the layer, assigned key, steps and timing, and `press hold` fixed, change only `press repeat`, compare the full save transaction and readback, and separately verify playback with a tap and a hold under the existing approval and recovery gates. See [repeat evidence](docs/PROTOCOL.md#macro-playback-observations-and-repeat-limits).

### Recovery limits and non-goals

- The active-M1 magnetic editor has a separate verified recovery path: fresh comparison, complete expected-bank readback, and at most one layer-checked restoration when a failed write can be safely followed by another transaction. Recovery after power loss or physical interruption is unverified.
- An unconfirmed remap stops without a second write. A changed page offset alone does not identify the original binding. The successful tests that explicitly wrote a known original value back do not establish automatic rollback. Programming readback does not imply a backup of hidden state or an automatic restore for other families.
- Firmware update, bootloader, factory reset, calibration-start and unknown reports stay out unless the repository safety gates change and the operator explicitly approves a documented command with rollback. Follow the existing [capture safety procedure](docs/WINDOWS_CAPTURE.md).
