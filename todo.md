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
- Remap capture (2026-11-21, `remap-capture-e02`) recorded while an MMPanel remap edit was applied shows a distinct transaction family — `08 e1` · `08 03 <seq> <17 bytes>` page fragments · `08 c8 00 <crc32>` · `08 e2`/`08 f2` — none of which the current client emits. The framing is observed, not decoded: field layout and page identity are still unknown.
- M2/M3 bank selectors (`0x1a`/`0x1b`, CRC `0xc8`/`0xc9`) are known from static analysis and the stock capture, but this client has only exercised M1.

## 2. Feature matrix

| # | Venom category | SU68 capability | Status | Evidence / next step |
| --- | --- | --- | --- | --- |
| 1 | Connect / device identity | WebHID `2233:0061`, `0x0c/0x00`, report `0x04`, 20-byte payload | **done** | Descriptor match, grant reuse, real Ego reads |
| 2 | Firmware version | `0x10` reply, 1.5.7 on this unit | partial (read) | Decoder verified; expose in the UI |
| 3 | Actuation point (AP) | `fixedPress` raw per key | **done** | Real write/readback, physical suppression test |
| 4 | Rapid trigger | `rtFlag`, `rtPress`, `rtRelease` | **done** | Real write/readback, RT-on/off behavior observed |
| 5 | RT head / hysteresis | `rtHead` raw field | partial | Serialized today but read-only in the UI; expose with raw units |
| 6 | Fixed release / deadzone | `fixedRelease`, `fixedDead` raw fields | partial | Serialized today but read-only in the UI; expose with raw units |
| 7 | Multi-key edit | serializer supports per-key frames only so far | re | `ApplyToAll` type `7` branch is traced statically; needs framing and live proof |
| 8 | Layers | `dev_cfg_t.mag_cfg_layer` + M2/M3 banks | partial | Read M2/M3; layer semantics for writes unverified |
| 9 | Remap / layer assignment | `FullKeyProgViewModel` exists | re | Save family captured (`e1`/`03 01`/`c8 00`/`e2`). Record semantics pinned from the MMPanel host cache: payload is the `mod_key` record with layer at byte 3, source column at byte 4, target row/column at bytes 7/8 and `mod.mode` at byte 13. Page checksums are readable (`c1`/`c2`/`c5`/`c6`, implemented read-only and confirmed by two implementations), but a full-session capture shows the write guard `c8 02 c0fb1c1f` is host-side state, not the just-read `c1` and not crc32/adler32 of any page body, so a verifiable write is still blocked |
| 10 | Advanced keys (SOCD, A-SOCD, DKS, Tap Hold, OKS, Modifier) | `ComboKeyProgViewModel`, `DKSModeViewModel` exist | re | No verified report family |
| 11 | Focus keys | not found in the J2W68 path | re | Scan static analysis before claiming support |
| 12 | Lighting | separate `MMLight` device/ROM in MMPanel | re | Not part of the verified `MI_02` family; investigate before any attempt |
| 13 | Macro record | `MediaModeViewModel`, macro declarations exist | re | No verified report family |
| 14 | Polling rate / NKRO / locks / tap-hold | `IsRate1kChecked`, `IsRate4kChecked`, sleep fields exist | re | No verified report family |
| 15 | Profiles / presets | browser-local snapshot + draft presets | **host** | Already partly present; add import and named profiles |
| 16 | Import / export | JSON snapshot export | partial | Add import that only fills a draft and never writes automatically |
| 17 | Debug | decoded protocol transcript | partial | Live frame log is implemented |
| 17b | Debug key view (per-key live press depth) | Venom streams a live depth value per key; the SU68 has no decoded live-depth stream yet | re | Needs an input-stream capture while keys are pressed; implement read-only once the report layout is known |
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

Remap capture status (2026-11-21): the MMPanel Programming tab writes through the `0x03` page family, not the `0x31` surname used by the magnetic-config editor. A save is guarded by a compare-and-swap on the bank CRC (`c8 02 <expected>`) that the host learned from a startup read, so a host that cannot read the page and recompute the CRC cannot produce an accepted write. Page reads use `08 00 <op> <total:LE16> <index:LE16> <len> <data>` fragments for ops `0x06` (19×2 B), `0x07` (63×6 B), `0x09` (9×10 B), `0x0d` (19×4 B), `0x18` (38×6 B) and `0x02`/`0x13` (401×8 B); none of them has been identified as the remap table yet.

Offline status (2026-11-21): the send queue field `0x0400004a` is only reached through `ldflda` plus helper copies in the protected bodies (15 sites, 4 methods), so command opcodes are not literal `ldc.i4` values that can be read out of the IL. The two pinned J2W68 update images contain no matching ASCII feature strings. Deriving the remap, advanced-key, lighting, or rate/NKRO families offline is therefore not possible from the files already in the repository; each family needs at least one stock capture of that screen on this hardware.

IL reader status (2026-11-21): `tools/dump_mmpanel_il.py` now disassembles the protected bodies on macOS and resolves call and field operands, which recovered the remap data structures — `J2W68.full_key_prog_t` = `crc_value`, `all_step`, `key`, and `J2W68.full_key_prog_page_cmd` naming the Programming commands. Reading the serializer is still blocked by two facts: the obfuscator reuses a single display name for over a thousand distinct accessor methods, so names cannot identify a call target, and every byte-level pack in `ProgModeViewModel` routes through those accessors instead of `stelem.i1`. Recovering the 17-byte payload needs either operand-token-level work with a per-token owner map, or one more capture that varies a single known field.

- [ ] M2/M3 write transaction (needs layer semantics and a live proof). Do not send a layered type-1 frame until the layer byte is proven; an unverified write could leave a non-M1 bank altered with no verified rollback.
- [ ] Multi-key / apply-to-all framing. `MagRapidTrigViewModel.ApplyToAll` exists, but the captured edit frames only cover one record, so the all-key frame layout is unproven.
- [ ] Remap and layer assignment.
- [ ] DKS/Combo/SOCD/tap-hold/OKS.
- [ ] Lighting, if it lives in a reachable interface at all.
- [ ] Polling rate, NKRO, key locks, sleep.
- [ ] Macro transfer.
- [ ] Live key-depth monitor (Venom's Debug view): a read-only per-key depth display driven by the device's live stream.

### Non-goals

- Firmware update, bootloader, factory reset, calibration-start, or any unknown report family. These stay out unless the repository safety gates change and the operator explicitly approves a documented command with rollback.
