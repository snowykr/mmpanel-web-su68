# SU68 Configurator — Feature Parity Todo

Reference: [Venom web driver](https://venom.how/) audited on 2026-11-21 in a desktop Chromium via Ego Browser (demo mode, `VENOM87HE RGB 6.25U`). Its sections are Quick Setup, Actuation Point, Remap, Advanced Keys, Focus Keys, Lighting Effect, Macro Record, Setting, and Debug. This file maps each category onto what the observed SU68 (`2233:0061`, firmware 1.5.7) can actually do with the verified `MI_02`/J2W68 protocol, and records what still needs protocol recovery.

Scope rule: Venom supplies the *feature shape* only (what a user can do and how the screen behaves). Every protocol fact, implementation, and test is established from MMPanel and this SU68's own traffic. Never infer SU68 capability from a Venom screen, and never cite a Venom screen as evidence that MMPanel has that screen.

Status legend: **done** = implemented, tested, and verified on this SU68 · **partial** = implemented for a verified subset · **re** = needs new protocol recovery before any write · **host** = browser-local only, no device traffic · **out** = excluded by the repository safety gates or by hardware reality.

## 1. Verified device protocol today

- Startup prefix `INIT_START 00 → G24 0f → DEV_INIT 01 → LIGHT 11 → MAG_CAL 18`, then per-bank CRC and bank reads with `HAND` pacing.
- M1 settings bank: 75 records × 14 bytes (5 rows × 15 columns) plus 2 uninterpreted trailing bytes.
- Per-record fields: `rtFlag`, `rtHead`, `rtPress`, `rtRelease`, `fixedPress`, `fixedRelease`, `fixedDead`.
- Single-key write (`08 31 01`), captured 20-byte ACK, full-bank readback, at most one layer-checked restoration.
- Device information reply (`0x10`) yields the firmware version.
- Remap write family is characterised end to end on this SU68: `08 e1` · `08 03 01 <17 bytes>` · `08 e2`, silently applied (no reply even on success), plus `08 c8 02 <4 bytes>` which rewrites the page token byte-reversed. The live remap table is page `0x13` and its token is the `c6` selector.
- Configuration page checksums `c1`/`c2`/`c5`/`c6` are read-only selectors and map to pages `0x02`/`0x04`/`0x08`/`0x13`. Pages `0x04` and `0x08` are not part of the startup read set. A single-session read of all four pages shows each body starting with its own selector value (`0x02` → `cbaf7ba3`, `0x04` → `963c19e2`, `0x08` → `09555654`, `0x13` → `ac1507c7`). Page `0x05` was dropped from the client: it never answered and no capture shows the stock client requesting it.
- DKS assignment is the remap family with one extra field: `d[5] = 0x04` marks the record as a DKS command and `d[13] = 0` replaces the binding mode. Readback proves the device stores it as a single type byte five bytes before the key's binding pair (`page[220]` for key 5) and that the panel's `Reset` icon clears that byte. Saving with two different target keys left page `0x13`, page `0x02` and pages `0x00`/`0x01`/`0x0f`/`0x11` unchanged, so the chosen trigger key and duration are not stored in any page this client can read.
- M2/M3 bank selectors (`0x1a`/`0x1b`, CRC `0xc8`/`0xc9`) are read by this client; M2 returned `0xba07ffaf` and M3 `0xafaa72de` on firmware 1.5.7. Writes stay limited to M1.

## 2. Feature matrix

| # | Venom category | SU68 capability | Status | Evidence / next step |
| --- | --- | --- | --- | --- |
| 1 | Connect / device identity | WebHID `2233:0061`, `0x0c/0x00`, report `0x04`, 20-byte payload | **done** | Descriptor match, grant reuse, real Ego reads |
| 2 | Firmware version | `0x10` reply, 1.5.7 on this unit | **done** | Decoder verified; the live panel shows `1.5.7` from one request and one reply |
| 3 | Actuation point (AP) | `fixedPress` raw per key | **done** | Real write/readback, physical suppression test |
| 4 | Rapid trigger | `rtFlag`, `rtPress`, `rtRelease` | **done** | Real write/readback, RT-on/off behavior observed |
| 5 | RT head / hysteresis | `rtHead` raw field | **done** | Editable in the live editor as a raw integer; the unit is not millimetres and no physical test exists |
| 6 | Fixed release / deadzone | `fixedRelease`, `fixedDead` raw fields | **done** | Editable in the live editor as raw integers; the same unit caveat as RT head |
| 7 | Multi-key edit | serializer supports per-key frames only so far | re | `ApplyToAll` type `7` branch is traced statically; needs framing and live proof |
| 8 | Layers | `dev_cfg_t.mag_cfg_layer` + M2/M3 banks | partial | Read M2/M3; layer semantics for writes unverified |
| 9 | Remap / layer assignment | one record per key, written into page `0x13` | **done** | Hardware-verified: `08 e1` / `08 03 01 <17 B>` / `08 e2` with `d[4]` = record index, `d[7]` = target row, `d[8]` = target column, `d[13]` = mode 1. Key 5 was written to row 3 / column 7 and restored; key 21 confirmed that the record layout is packed per key (its pair sits at 909/910, mode at 913), so verification diffs the page instead of computing offsets. Studio exposes **Write remap** with readback verification, exercised through the served page in a desktop Chromium: `record 5 -> row 3, column 7` was confirmed by readback and writing the old pair back left page `0x13` byte-identical to its pre-test content. Only `mode = 1` records are decoded, and a key-21 side entry at `page[937..938]` is not cleared by this client |
| 10 | Advanced keys (SOCD, A-SOCD, DKS, Tap Hold, OKS, Modifier) | DKS, FN, media, modifier targets and the counter-strafe modes are verified; Tap Hold and OKS have no traffic yet | partial | Each family is one record in the `08 03 01` path, confirmed by a page diff: `d[5]=0x04` DKS, `0x03` FN, `0x02` media with `d[6]`/`d[7]` payload, and a plain binding with `d[13]=1`; column 0 of a binding is a modifier slot (key 5 to row 4, column 0 sent left Shift with no keycode). The shared clear is the stock table-`0x02` record with only the key index. The counter-strafe segment is three bare selector frames: `08 03 09` WASD DKS (`page[732]`, `page[1328]`, `page[1372] = 0x04`), `08 03 0b` SNAP (`page[1328] = 0x05`), `08 03 0a` off (all zero). Macro framing is captured and documented but not replayed. See [the protocol notes](docs/PROTOCOL.md#the-per-key-type-byte-and-the-three-record-families). |
| 11 | Focus keys | not found in the J2W68 path | re | Scan static analysis before claiming support |
| 12 | Lighting | `08 05` preset frame → page `0x06` | done | All 22 preset tiles were walked on firmware 1.5.7 and mapped (`EQ` 1, `Normal` 2, `Ripple` 8, `Helix` 23, …); index 13 belongs to no tile. The Studio applies a preset by replaying the frame the panel sent and requires `page[0x06][0]` to hold the index: `Backlight preset 8 is applied (page 0x6 index 8)`, then `22`, with the page byte-identical to its pre-test state afterwards. The brightness, sensitivity, style, direction, speed, EQ-mode and gain controls send nothing at all for this model, so they stay out of the client. |
| 13 | Macro record | `MediaModeViewModel`, macro declarations exist | re | No verified report family |
| 14 | Polling rate / NKRO / locks / tap-hold | `IsRate1kChecked`, `IsRate4kChecked`, sleep fields exist | re | No verified report family |
| 15 | Profiles / presets | browser-local snapshot + draft presets | **host** | Named profiles persist in this browser only (`su68.profiles.v1`); applying one fills the draft and never writes to the device |
| 16 | Import / export | JSON snapshot export | **done** | Snapshot export plus a validated draft import that replaces in-memory state only and reports unrelated JSON |
| 17 | Debug | decoded protocol transcript | **done** | Masked 20-byte transcript of the current session, plus read-only page, page-checksum and firmware probes |
| 17b | Debug key view (per-key live press depth) | the keyboard collection sends a 16-byte binary bitmap (report `0x01`) and the vendor collections stay silent while keys move | out | Captured on 2026-11-21 with keys held at three depths: only one bit per key, never an intermediate value, and no byte ever changed continuously. No analog depth exists to display, and Windows owns the keyboard collection exclusively so a WebHID client cannot read even the bitmap |
| 18 | Calibration | `MAG_CAL_INIT` is a data read; calibration-start is a different action | host | Keep the manual checklist; no device calibration |
| 19 | Firmware update / factory reset / forget device | IAP and `fe` paths exist | out | Excluded by the safety gates; never exposed |

## 3. Work plan

### Phase 1 — verified protocol only (safe, no new report families)

- [x] Expose all seven record fields in the live editor with per-field integer validation; keep the RT flag limited to 0/1.
- [x] Add a firmware-version read to the live panel using the verified `0x10` query.
- [x] Add a read-only decoded frame log (Debug) for the live session.
- [x] Add a 68-key grid view using the stock BAML coordinates, with click-to-select and multi-select (Select all / Invert / Deselect).
- [x] Read M1/M2/M3 banks and show which one the device reports as active; keep writes limited to the verified M1/layer-0 path until M2/M3 writes are proven.
- [x] Host-side named profiles, draft import/export, and preset application to the draft only.
- [x] Surface the capability matrix in the UI so unverified categories are visibly unavailable.

### Phase 1 results (verified 2026-11-21 on firmware 1.5.7)

- All seven record fields are editable for M1/layer 0 with per-field integer validation; M2/M3 stay read-only.
- The `0x10` device-information query returns `1.5.7` in a real Ego session, one request and one reply.
- The bank reader walks `c7/19 → c8/1a → c9/1b` like the stock client. M1 matched the restored baseline (CRC `0x8a008659`), M2 returned CRC `0xba07ffaf` with mixed `0`/`1` RT flags, and M3 returned CRC `0xafaa72de` with only `0` flags.
- The 75-cell key map renders the stock labels with the live raw actuation value per key and no page-wide horizontal overflow at the default viewport; selecting a key drives the editor.
- Host profiles save/restore snapshots in this browser only (75 records, 1,052 bytes, CRC preserved), and import accepts a snapshot file without touching the device.
- The Studio draft gained an import control: an exported draft round-trips, unrelated JSON is rejected with a visible message, and the import only replaces in-memory draft state. Three unit tests cover the validator and a real browser run confirmed both the rejection and the acceptance path.
- The Debug panel shows the masked 20-byte transcript for the frames of the current session.

### Phase 2 — protocol recovery required

Remap status (2026-11-22, hardware-verified): the Programming tab writes through the `08 03 01 <17 bytes>` record family inside an `08 e1` / `08 e2` session. Success produces no reply, so the only valid success check is re-reading the page. The live remap table is page `0x13` (401 fragments, 3,208 bytes, token readable through the `c6` selector): a `5 -> G` then `5 -> H` change moved exactly `page[226]` from `0x05` to `0x06` with `page[225] = 0x03` as the target row, matching `mod.key_row`/`mod.key_col` in the host cache. `08 c8 02 <4 bytes>` rewrites the page token byte-reversed and carries no verdict, so the earlier "CRC compare-and-swap guard" reading was wrong. An idempotent record (every data byte set to the value already stored) changes nothing, which proves the frame is applied rather than dropped. Still unknown: the 17-byte payload layout. `d[1] -> page[4]`, `d[5] -> page[48]` and `d[13] -> page[17]` were each set and restored, but no linear stride relates them, so a record that addresses an arbitrary key cannot yet be constructed and no user-facing remap write exists.

Offline status (2026-11-21): the send queue field `0x0400004a` is only reached through `ldflda` plus helper copies in the protected bodies (15 sites, 4 methods), so command opcodes are not literal `ldc.i4` values that can be read out of the IL. The two pinned J2W68 update images contain no matching ASCII feature strings. Deriving the remap, advanced-key, lighting, or rate/NKRO families offline is therefore not possible from the files already in the repository; each family needs at least one stock capture of that screen on this hardware.

IL reader status (2026-11-21): `tools/dump_mmpanel_il.py` now disassembles the protected bodies on macOS and resolves call and field operands, which recovered the remap data structures — `J2W68.full_key_prog_t` = `crc_value`, `all_step`, `key`, and `J2W68.full_key_prog_page_cmd` naming the Programming commands. Reading the serializer is still blocked by two facts: the obfuscator reuses a single display name for over a thousand distinct accessor methods, so names cannot identify a call target, and every byte-level pack in `ProgModeViewModel` routes through those accessors instead of `stelem.i1`. Recovering the 17-byte payload needs either operand-token-level work with a per-token owner map, or one more capture that varies a single known field.

- [x] Layered writes: the stock layer frame `08 02 05 00 <0-based layer>` is captured, and each layer owns its own page — layer 1 is `0x02`, layer 2 is `0x04`, layer 3 is `0x13`. Replayed on 1.5.7: key 5 written to layer 1 landed on `page 0x02[226]`, the same write on layer 2 landed on `page 0x04[226]`, and layer 3 keeps landing on `0x13`; every clear restored its page. The Studio now selects the layer first and confirms the write on that layer's page (`Record 5 on layer 1 now targets row 2, column 3 (confirmed by page 0x2 readback)`), and writing 1/5 back left pages `0x02` and `0x13` byte-identical to their baselines with the M1/M2/M3 checksums unchanged.
- [ ] Multi-key / apply-to-all framing. `MagRapidTrigViewModel.ApplyToAll` exists, but the captured edit frames only cover one record, so the all-key frame layout is unproven.
- [x] Remap and layer assignment: page `0x13`, token and the four proven payload positions are implemented with readback verification. Browser-verified on 1.5.7 through the served Studio page: `record 5 -> row 3, column 7` reported `now targets row 3, column 7 (confirmed by page readback)`, and writing the old pair back left page `0x13` byte-identical to its pre-test content (diff 0), with `page[225] = 1`, `page[226] = 5` afterwards. `mode = 0` records still need decoding before clearing a binding through this client.
- [ ] DKS/Combo/SOCD/tap-hold/OKS. DKS is implemented end to end (set/clear with page readback; the trigger key is not serialised, so it cannot be displayed). The counter-strafe segment is implemented both ways: the stock panel's bare `08 03 09` / `08 03 0b` / `08 03 0a` frames were replayed from this client and moved `page[1328]` between `0x00` (off), `0x04` (WASD DKS) and `0x05` (SNAP), plus `page[732]`/`page[1372]` for WASD DKS, so this is the first advanced mode this client can set **and** read back. Combo, SOCD, tap-hold, OKS and Modifier still need their own stock capture; see [the SNAP evidence](docs/PROTOCOL.md#snap-is-a-bare-mode-frame-verified-from-this-client).
- [ ] Combo, SOCD, tap-hold, OKS and Modifier. `MOD`, `FN`, `MEDIA`, `DKS` and the counter-strafe modes are implemented and verified. A macro save was captured and documented (`08 03 01` with command `0x01`, then `08 04` step frames, reset via a command `0x10` record) but not replayed, because no recovery path is established for that family. The enum names are internal and must not be read as screen labels — there is no `LOCK` tab.
- [x] Lighting presets: implemented through `08 05` with page `0x06` readback. The remaining light controls (brightness, sensitivity, style, direction, speed, EQ mode, gain) are inert in panel 1.5.7 — a full session in that view transmits no writes — so nothing more can be implemented for them from this evidence.
- [ ] Polling rate, NKRO, key locks, sleep.
- [ ] Macro transfer.
- [x] Live key-depth monitor (Venom's Debug view): closed as impossible. A hub-wide USBPcap capture with keys held at three depths shows the keyboard collection sends a 16-byte binary bitmap (report `0x01`, one bit per key) and that the two vendor collections stay silent, so there is no depth value to render. The bitmap itself is unreadable from the browser because Windows holds that collection exclusively, so no read-only client can show it either. Evidence in [the HID inventory](docs/USB_HID_INVENTORY.md#verified-interface-traffic-on-the-wire).

### Non-goals

- Firmware update, bootloader, factory reset, calibration-start, or any unknown report family. These stay out unless the repository safety gates change and the operator explicitly approves a documented command with rollback.
