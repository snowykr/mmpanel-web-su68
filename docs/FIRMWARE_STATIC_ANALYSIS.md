# SU68 device-firmware static analysis

**Static only.** No image was flashed, the analysis wrote no device, and no vendor
code was executed. Every byte quoted below comes from firmware images that
MMPanel installers ship in their `rom\` directory, read as data. Installers were
unpacked with `innoextract` and never run. Target strings and bytes are
evidence, never instructions. Hardware results quoted here (the `all_step`
selector hazard and the candidate-frame outcomes) come from separate,
operator-approved SU68 trials recorded in [PROTOCOL](PROTOCOL.md).

This document analyses the **device** firmware (what runs on the keyboard),
which is separate from the host-application analysis in
[MMPanel static analysis](MMPanel_STATIC_ANALYSIS.md). The goal was to decide,
from the firmware itself, which host commands the keyboard implements and
whether the features MMPanel never exposes (configurable SOCD, tap-hold, OKS,
focus keys, wired polling-rate selection, NKRO toggle, `pfm_mode`/`dev_mode`/
`trans_mode`, FPS-Enhance) exist in firmware.

Confirmed findings and inferences are labelled throughout; a confidence table
is at the end. Headline results:

- The SU68 is a **two-MCU design**. `j2w68-2.bin` is the USB bridge (WCH
  QingKe RISC-V). It is now decrypted **exactly**.
- Every MMPanel ROM but one is masked with **one vendor whitening table**: a 16 KiB
  array MMPanel itself carries (FieldRVA `0x040079c8`). A per-file 32-bit seed
  in the IAP trailer selects the start offset. Bridge images use XOR alone.
- The application-MCU image `j2w68-1.bin` has a second layer under the XOR: a
  **128-bit block cipher in ECB mode with a different key in every build**. That
  layer is not breakable offline from the available material, so the SU68
  command dispatcher could not be read. What is blocking it, and what would
  unblock it, is stated in [the last section on `j2w68-1.bin`](#j2w68-1bin-the-application-mcu--scheme-proven-plaintext-not-recovered).
- Six single-MCU sibling images share the SU68's host protocol and are
  XOR-only, so their command dispatchers are now readable. They are evidence by
  analogy, not SU68 firmware.
- Their key handlers are [read in full](#sibling-key-processing-analogy-only-not-su68-evidence).
  QC61/QC64/C62 have per-key SNAP (last input) and cancel (neutral) pairs.
  JW75 and A68, whose 64-byte records match the SU68's, hard-code SNAP to A/D.
  No sibling has tap-hold, OKS or toggle keys. The section lists candidate
  SU68 frames, with predictions and risks, and a predicted `all_step`
  side effect of the counter-strafe selectors.
- On the SU68, the candidates with key modes 5–7 were then tested: stored but
  inert. The stock SNAP selector gives last-input priority on A/D. Configurable
  SOCD pairs, neutral mode, tap-hold and OKS are not present as far as can be
  determined.

## Image inventory

| Source | File | Bytes | SHA-256 | IAP version | Role |
| --- | --- | ---: | --- | --- | --- |
| MMPanel 4.64 (and 5.4.1.0, byte-identical) | `j2w68-1.bin` | 229,376 | `ea2741ca49f83b5c444804f16a2f70cab2e087ef19cbc9ee30ca524d07305350` | 1.5.7 | Application MCU (ECB + XOR, not recovered) |
| MMPanel 4.64 (and 5.4.1.0) | `j2w68-2.bin` | 65,536 | `b7018b1616e11e90a18402cbe4c2b78d173158982d1df3983c42d01807d25e28` | 1.5.7 | USB bridge (XOR, recovered exactly) |
| MMPanel 4.49 | `j2w68-1.bin` | 229,376 | `b2b426dbb1ba1cbf4c1bd53112392bae0d23acff91fde2c95a8c79ee6e3967c4` | 1.5.6 | Application MCU, older build |
| MMPanel 4.49 | `j2w68-2.bin` | 65,536 | `3c07723dab9cda1ef15b010b5b8fe9a07541b2e6ea10280c9d14d20156a804ad` | 1.5.6 | USB bridge, older build |

Installers:

- **4.64.** See [the SU68 download post](MMPanel_STATIC_ANALYSIS.md#bundled-su68-firmware).
- **4.49.** Linked as "Latest Firmware Download Link: MMPanel_Setup 4.49" from
  the public KBDfans x MM HE Google Doc
  (`docs.google.com/document/d/1RIzY7_cibF_sV45JVv5BEA2vt9KkybF4g2o7TLj1rAM`).
  The same Drive file is also linked from the EVERBLUES M6Lite+ FAQ
  (`everblues.net/mm-studio-m6lite-qa/`). The Drive object is
  `1CsBIswHsOANcdHQp1ZntALJSkdPiPm0-`. The download was an Inno Setup PE32 of
  67,965,231 bytes, SHA-256
  `46be5f1cf7a683de696e64e88be93bdd5738e9bc1c223aebed8bb6ca985ec654`.
  Its `MMPanel.exe` has SHA-256
  `70937f11df17b2a9a532a79cb2569add08d32bfb632736a54ca3dce51d2dc548`.

No installer newer than 4.64 or older than 4.49 was found on the public pages
searched. The 4.64 and 4.49 `rom\` directories hold 23 images for 14 product
families. Their hashes are recorded in the private working notes under
`artifacts/firmware/`.

### IAP trailer layout

Each image has a 16-byte trailer ending at `0x33fff` (224 KiB images) or
`0xefff` (64 KiB images). The trailer is stored under the host's metadata mask
`50743a9473e629220f1b59c68671f327`, as already
[documented](MMPanel_STATIC_ANALYSIS.md#bundled-su68-firmware). Decoded in
`inspect_mmpanel.py` order, the fields are:

| Bytes | Meaning | `j2w68-1` 4.64 | `j2w68-1` 4.49 |
| --- | --- | --- | --- |
| 0–3 | Version, reversed (`00 07 05 01` = 1.5.7) | `00070501` | `00060501` |
| 4–7 | **Whitening seed `s`**, read big-endian (new, see below) | `37daf9a9` | `aaf2a0d0` |
| 8–11 | Model marker `00 61 22 33` (`2233:0061`) | same | same |
| 12–15 | Stored-prefix CRC field (documented) | `3d9a1632` | `d6ed2e63` |

## One vendor whitening table masks the MMPanel ROMs

**Confirmed.** 22 of the 23 images in each installer are XOR-masked with the
same byte table `W`, at an offset fixed by the trailer seed:

```text
stored[x] = inner[x] XOR W[(x + s) mod N]
```

- `W` is the 16,384-byte array that **MMPanel itself carries** as FieldRVA
  `0x040079c8` in the 4.64 assembly. The field name
  `EC65C010F9BE14CADA5A5B6997A559E1039575B3A4BC62F165FF13A27E36A6FA` is the
  SHA-256 of its content. It sits at file offset `0xed780b`, right after the
  20-byte TX mask (`0x040079c7`). The 4.49 `MMPanel.exe` carries the same
  array at `0xecf8a9`.
- The constructor of every product's `IAP.NavigationViewModel` loads it. For
  J2W68 this is `0x06000bb6` at `IL_0679`–`IL_0693`, into
  `NavigationViewModel.EPZUGeK3x8` (`0x0400074c`). No method of the J2W68 IAP
  view model reads that field afterwards: the host neither removes nor adds
  this layer. The ROM files are stored already masked, and the host sends them
  as stored, as [documented before](MMPanel_STATIC_ANALYSIS.md#bundled-su68-firmware).
- `s` is the 32-bit trailer seed above. `N = 4096` (only the first 4 KiB of
  `W`) for the USB-bridge and single-MCU images: all `*-2.bin` 64–86 KiB files
  and the 104 KiB `j3w68-1.bin`. `N = 16384` for the 224 KiB application images
  (`j2w68-1`, `jw68-1`, `FZ32-1`, `M6UP-1`, `mm64cz2-1`, `mm64cz3-1`,
  `q84-1`) and the 128 KiB `mml4k.bin`. For each file, `N` was chosen by the
  count of repeated 16-byte blocks after unmasking. For `j2w68-1` 4.64 the
  counts are 85, 284 and 637 for `N` = 4096, 8192 and 16384.
- One image is not explained: the 224 KiB `mm64cz3-2.bin`, which is not an
  SU68 file. It shows no structure under either modulus.

How it was found (reproducible offline):

1. The 4.49 bridge image is the 4.64 bridge keystream **rotated by 46 bytes**
   (3,628 of 4,096 positions agree under that rotation; the rest were errors in
   the old key). Across both installers, the best rotation of every image
   against that keystream equals the trailer seed's low 12 bits plus a constant
   (43 of 46 images). Two of the three exceptions are `mm64cz3-2.bin`, the
   same file in both installers (see below). The third is the 4.49 `qc64-2`,
   where the first script read a false trailer window; the correct window at
   `0x13fff` fits.
2. A per-index frequency vote over all 21 distinct XOR-only images (≈1.5 MB of
   ciphertext under one pad) recovered the 4 KiB table with no low-margin
   index. It is **byte-identical** to the first 4,096 bytes of MMPanel's array.
3. With the full 16 KiB array, the application images unmask with `N = 16384`.

The old private keystream `key_cur.bin`, from the many-time-pad search, had
**250 wrong bytes** out of 4,096. That is about 6% of every page, data and code
alike. The decode-validity refinement had made those code pages disassemble
anyway. Everything below about the bridge is re-derived from the **exact**
image.

## `j2w68-2.bin`: the USB bridge (exact plaintext)

Exact plaintext: `stored XOR W[(x + 0xef450b56) mod 4096]`.

- 4.64: SHA-256 `abf617ee3b9f38f244b75b4ffa7a0be3521fb4f20812e578ec11e1c4acbf3c6b`
  (`artifacts/firmware/j2w68-2.exact.bin`).
- 4.49 / 1.5.6: SHA-256 `f873507c857ba408a9683af431717e125a60f8245a68c277fced747ce548845f`.

### Core, load map, reset

**Confirmed.** The image is **WCH QingKe RISC-V** code: RV32IMC plus the
vendor **XW** compressed load/store extension (`c.lbu`/`c.lhu`/`c.sb`/`c.sh`,
which reuse the `c.fld`/`c.fsd`/`c.fldsp`/`c.fsdsp` encodings that the core
does not implement). Link base is **0x08008000**; a vendor bootloader occupies
flash below it.

- The reset vector at file offset 0 is `j 0x0f5a8`.
- The startup code at `0x0f5a8` is the canonical QingKe sequence: GP/SP setup,
  `.data` copy, `.bss` zero, then `csrw 0xbc0`, `csrw 0x804` and vectored
  `mtvec` before `mret` into `main`.
- The exception vector table is at file `0x38`–`0x1a0`. The default handlers at
  `0x0f4ea` are `c.j .` loops.

**Correction.** The earlier "CH32V203" label came from image size alone. The
USB device block at `0x40023400` matches the WCH USBHS register block, and
Windows negotiated **high speed** with this device (see
[the wired interrupt schedule](USB_HID_INVENTORY.md#wired-interrupt-schedule)).
The bridge is therefore a QingKe part with a high-speed USB device, which the
CH32V203 does not have. The size of the 64 KiB application slot does not
identify the exact part number. (Inferred.)

### USB descriptors (Confirmed, now byte-exact)

Device descriptor at `0x13ce4`:
`12 01 00 02 00 00 00 40 33 22 61 00 00 01 01 02 03 01`. Configuration
descriptor at `0x13c60` (130 bytes, four HID interfaces, `bmAttributes 0xa0`,
500 mA):

| IF | Endpoints (address, `wMaxPacketSize`, `bInterval`) | HID report length |
| --- | --- | ---: |
| 0 | `0x81` IN 7, 1 | 127 |
| 1 | `0x82` IN 16, 1; `0x02` OUT 2, 1 | 57 |
| 2 | `0x83` IN 21, 1; `0x03` OUT 21, 1 | 29 |
| 3 | `0x84` IN 21, 1; `0x04` OUT 21, 1 | 29 |

All seven interrupt endpoints use `bInterval=1`. This matches the live Windows
hub query and the TShark descriptors **exactly** (keyboard IN `0x82`
`wMaxPacketSize` 16), which independently validates the exact decryption. At
the negotiated high speed, that is one 125 µs microframe, an 8 kHz schedule.
The single static configuration has no code path that rewrites it.

HID report descriptors (exact):

| Report ID | Content |
| --- | --- |
| 1 | Keyboard: 8 modifier bits (`E0`–`E7`) and a **112-bit key bitmap**, usages `0x04`–`0x73` (`95 70 75 01`). This is NKRO, not a 6-key array. LED output: 5 bits + 3 pad. |
| 2 | Mouse: 8 buttons, X/Y 16-bit (−32767…32767), wheel 8-bit |
| 3 | Consumer: 15 usages (`E2 E9 EA 194 192 CD B6 B5 221 223 224 225 226 227 22A`) |
| 4 | Usage page `0x0C`, usage `0x00`: 20-byte Input and 20-byte Output. This is the settings channel. (Earlier text said `FF00`; the exact bytes say `0x0C`/`0x00`, which matches the Windows `MI_02` caps.) |
| 5 | Same shape as 4 (the `MI_03` collection) |

String descriptors (UTF-16): `M.M Studio` at `0x13aaa`, `SU68` at `0x13ac2`,
`0123456789` at `0x13ada`.

### Bridge role (Confirmed; unchanged by the exact image)

- **No HID XOR masks.** The exact image contains no 4-byte run of either
  mask. The bridge does not unmask report ID 4.
- **Link records.** The link receive dispatcher at `0x0c40a` compares record
  byte +2 against `0x31`, `0x3f`, `0xee`, `0xfe` and `0xed`. Its lower
  branches (`0x0c986`, `0x0c9f0`) add `0x04`, `0x20`, `0x30`, `0x32`, `0x33`
  (with sub-byte 1 or 2) and values up to 3, which were not enumerated. These
  are the bridge↔application-MCU link records. They are not proven to equal
  host opcodes.
- **Not a settings processor.** There is no `0x08` master-process compare, no
  save-opcode compare and no settings table. The only `0xc1` constants compare
  the link-state byte `0x200000a8` (`0x08738`, `0x0c32e`). The only `0xc8`
  constants are arithmetic (200, next to `+100`, at `0x0cb42` and `0x0d7a8`).

The bridge enumerates the USB device, formats reports and relays the vendor
channel. The host command processor is in `j2w68-1.bin`.

## `j2w68-1.bin`: the application MCU — scheme proven, plaintext not recovered

Removing `W` (`N = 16384`, seed `0x37daf9a9`) leaves an image with the
signature of **ECB under a strong 128-bit block cipher**:

- **ECB.** 637 repeated 16-byte blocks at arbitrary 16-aligned displacements,
  including a 99-block run that is erased-flash padding. Byte equality is
  elevated only at multiples of 16 bytes (2.9–3.7× random at 16/32/48/64) and
  is random at every other displacement (1, 2, 4, 8, 15, 17).
- **Full 16-byte diffusion.** The blocks next to padding runs show no partial
  equality beyond chance, in any image. An apparent partial-equality structure
  in an earlier pass was an artifact of using only the first 4 KiB of `W`.
- **Per-build key.** No 16-byte block is shared between the 1.5.6 and 1.5.7
  `j2w68-1` images, or between any two of the 13 distinct application images.
  The padding block also differs in every file (`e0171c4a…` in 1.5.7,
  `655de532…` in 1.5.6). A fixed key would repeat unchanged code, vector-table
  slots and padding across builds. The key therefore changes per build or per
  file.
- **Layout.** Each `j2w68-1` image has a code region with many repeated blocks
  in `[0, 0x28000)`, a second region at `0x28000` that repeats the first
  region's vector-table blocks `0x150` and `0x1c0`–`0x1f0`, padding near
  `0x28650`–`0x28aa0`, and unique blocks to the end.

A **bounded** dictionary test checked whether the inner key is vendor material
already in hand. It is not.

- **Ciphers.** AES-128, -192 and -256 (encrypt and decrypt), SM4, and XXTEA
  (little- and big-endian).
- **Keys tried.** Every 16-, 24- and 32-byte window of `W` (forward and
  reversed); every window of the decrypted bridge image; all 43
  high-entropy MMPanel FieldRVA arrays; each file's own trailer (raw, decoded,
  reversed, mask-XORed); `W` at offsets derived from the seed; and MD5 of the
  seed or trailer.
- **Target.** The 10 per-file padding blocks, with plaintext `0x00`×16,
  `0xFF`×16 or any constant.
- **Result.** No hit.

Keys were **not** searched beyond these vendor-derived candidates.

### What blocks decryption, and what would unblock it

**Blocking.** The inner layer is a 128-bit ECB cipher keyed per build. Neither
the host nor the bridge has the key. The host has no use for it, and the bridge
has no AES/SM4 tables or TEA constants. It must live in the application MCU's
bootloader, which no installer ships. With ciphertext only, no offline attack
recovers such a key. Two builds encrypted under different keys do not help
either.

**Would unblock.**

1. A plaintext read-out of the application MCU: SWD/JTAG read of the running
   flash or its bootloader. This needs hardware access and is out of scope here.
2. A future installer whose `j2w68-1.bin` is XOR-only, the way every bridge
   image is.
3. The application MCU's bootloader image, which would contain the key
   derivation. The seed field is the only per-build value the bootloader can
   see in the file.

## Sibling firmware: same protocol, readable

Six single-MCU images are XOR-only (`N = 4096`) and contain both HID masks.
They are `A68-2`, `jw75-2`, `qc61-2`, `c62-2`, `qc64-2` and `qc64-22`. Their
USB product strings are, respectively, none (A68), `JW68`, `M61Lite+`,
`M61Lite+`, `M6 Lite+` and `M6 Lite+`. These keyboards run the whole
keyboard, including vendor-channel unmasking, on one QingKe RISC-V MCU.

In the pinned 4.64 metadata, the `A68`, `JW75`, `QC61` and `QC64` namespaces
declare a `MASTER_CMD` enum identical to J2W68's: all 52 names and values. The
`A68` and `JW75` wire types differ from J2W68 only in obfuscated private names,
J2W68's extra `high_light` field, and their extra `KEY_PROG_INDEX.KEY_CAN_BREAK`.
`QC61`/`QC64` additionally have `key_mode_t.CANCEL = 6`, `DEV_INDEX.AUTO_CAL`,
`snap_key_t`, `cancel_key_t` and `PROG_CMD.AD_CANCEL_SET_ON`. These siblings
are therefore the closest readable relatives of the SU68 command processor.
**They are not SU68 firmware.** Anything read from them about the SU68 is
analogy, not proof.

In `jw75-2.bin` (link base `0x08008000`, exact plaintext SHA-256
`0b7d9aa4dbba79adc49f9847222c5a9a606540e5628b9772e79f05b486682faf`):

- **Unmasking.** The host→device unmask at `0x0ad62`–`0x0ad92` XORs the 20
  received bytes with the host TX mask (`0x156a4`). It then branches on logical
  byte 0: `0x01`, `0x02`, `0x08` (master process) and `0x10`. The device→host
  path at `0x0a7ae` masks with the host RX mask (`0x156b8`).
- **Anti-clone check.** Before sending, the device→host path writes the report
  ID as `(UID[0x1ffff7e8] ^ [0x08026014] ^ [0x08026394]) + 4`. The ID is
  correct only when a provisioning word beyond the image matches the chip's
  unique ID. The receive path has a similar check at `0x0ad34`
  (`UID[0x1ffff7ec]`).
- **Master dispatcher.** The `08 <master>` dispatcher is at `0x0a906`. Logical
  byte 1 cases found by walking its compare tree, with names from the shared
  enum:

| Byte 1 | Enum name | Handler |
| --- | --- | --- |
| `0x00` | `DRIVER_INIT` (byte-2 sub-switch, see below) | `0x0a942` |
| `0x02` | `DEV` | `0x0acee` |
| `0x03` | `KEY` | `0x0acfc` |
| `0x05` | `MB` | `0x0a938` → `0x10fd0` |
| `0x08` | `MT` | `0x0ad0e` |
| `0x0b` | `MC` | `0x0a9be` → `0x11c0c` |
| `0x0d` | `CBK` | `0x0ad08` |
| `0x11` | `LIGHT_CFG` | `0x0acf6` |
| `0x30` | `MAG_CAL` | `0x0a9b2` → `0x0cbf8` |
| `0x31` | `MAG_CFG` | `0x0ad14` |
| `0x33` | `MAG_MODEL` | `0x0ad1a` |
| `0xc1`, `0xc2` | `KEY_M1_CRC`, `KEY_M2_CRC` (saves) | `0x0c0cc` |
| `0xc9`, `0xca` | `MAG_CFG_M1_CRC`, `MAG_CFG_M2_CRC` (saves) | `0x0ad02` |
| `0xdd` | `IAP_MODE` | `0x0aa1e` → `0x12408` |
| `0xe1`, `0xe2` | `HOOK_OP`, `HOOK_ED` | `0x0ad20`, `0x0ad26` |
| `0xf2` | `DRIVER_ED` | `0x0a9e8` → `0x1312c` |

Under `DRIVER_INIT` (`08 00 <sub>`), the byte-2 sub-switch handles `0x01`,
`0x04`, `0x06`, `0x07`, `0x09`, `0x0d`, `0x11`, `0x18`, `0x19`, `0x1a`,
`0xc1`, `0xc2`, `0xc7`, `0xc8` and `0xfe`, plus explicit `0x00` and `0x02`
branches. This sibling's `08` dispatcher has no case for `08 0f` (AirRate)
or for the saves `08 c5`, `08 c8` and `08 cb`, all of which the SU68 accepts
on hardware. Its save cases cover only the first two banks and layers
(`c1`/`c2`, `c9`/`ca`). Its feature set is therefore smaller than the
SU68's. The `KEY` handler, the key-mode switch and the SNAP/cancel logic are
analysed in the next section; the `DEV` fields are not.

## Sibling key processing (analogy only, not SU68 evidence)

**Everything in this section was read from sibling firmware, not from the SU68.**
The SU68 application image is still encrypted. These are the closest readable
implementations of the same `08 03` protocol. They predict SU68 behaviour by
analogy only. The analysis sent nothing to a keyboard; the later SU68 tests of
the candidate frames are marked as such.

Listings were regenerated with each image's own global pointer, taken from its
startup code (`auipc gp` + `addi`): QC61 `0x20003e18`, QC64 `0x200040f8`,
C62 `0x20003dc8`, JW75 and A68 `0x20002f08`. The earlier `sib_jw75/jw75-2.lst`
annotated `gp`-relative accesses with the bridge's `gp` (`0x200008a8`), so its
RAM annotations are wrong; its code addresses are unaffected. Addresses below
are listing addresses (file offset + `0x8000`); the code executes at these
addresses.

### Handlers and layouts

| Image (USB name) | Matrix, `key_t` size, layer stride | Key table (RAM) | `08 03` handler | Sub-command table (entries) | Mode-store table (entries) | Runtime |
| --- | --- | --- | --- | --- | --- | --- |
| `qc61-2` (M61Lite+) | 5 × 14, **68 B**, `0x12a0` | `0x20005518` | `0x0b454` | `0x16ec4` (13) | `0x16ef8` (7) | Event loop `0x0d1da`, mode switch at `0x0d2a8`; report filter `0x10736`–`0x1081a` calls SNAP `0x0abdc` and cancel `0x0ac88` |
| `qc64-2` (M6 Lite+), `c62-2` (M61Lite+) | as QC61 | — | `0x0b4fa`, `0x0b4ba` | `0x16e60`, `0x174a0` (13) | `0x16e94`, `0x174d4` (7) | Jump tables only; runtime not read separately |
| `jw75-2` (JW68) | 6 × 15, **64 B**, `0x1688` | `0x2000488c` | `0x0b880` | `0x156cc` (12) | `0x156fc` (5) | Per-key mode table `0x157b4` (6) at `0x0d95c`; A/D SNAP filter `0x0fcfc`–`0x0fd6a`; press stamps `0x0fa4c`–`0x0fa6e` |
| `A68-2` (no product string) | 5 × 15, **64 B**, `0x12c8` (the SU68's 4,808-byte page) | `0x20004634` | `0x0b778` | `0x155a4` (12) | `0x155d4` (5) | Per-key mode table `0x15624`; A/D SNAP filter `0x0fa5e`–`0x0fac8`; press stamps `0x0f7a8`–`0x0f7d0` |

In every image a layer image is `u4 crc, u4 all_step, key_t[rows][cols]`, as on
the SU68. The QC family's 68-byte `key_t` is the J2W68 record followed by
`snap_key_t {row, col}` at `+64` and `cancel_key_t {row, col}` at `+66`, which
matches the QC61/QC64 metadata. JW75 and A68 have the J2W68's 64-byte record
with no pair fields. A68's import order (68 coordinates at `0x158c8`) is the
SU68's stock key list except for two positions: `(3,11)` instead of `(3,1)` and
`(4,6)` instead of `(4,5)`.

### The `08 03` handler (all six images)

Common to all six images:

- **Byte 2 is masked to its low nibble** (`& 0x0f`) before the switch, so
  `08 03 11` would act as sub-command 1.
- **Set (including import answers), reset and the bare selectors 9, 10, 11
  (and 12 in the QC family) store frame bytes 4–5 into the layer's
  `all_step`.** Only the lock-toggle path and sub-command 5 leave it alone.
  The active layer comes from the `DEV` `key_layer` byte. `KEY_MEM` (byte 3) is
  ignored except by sub-command 5.
- **Receipt.** Sub-commands 1, 2, 9, 10, 11 and 12 end in one two-byte status
  frame, `00 c1` or `00 c2` depending on the active layer (JW75 `0x0b82c`,
  QC61 `0x0b40a`). This matches the SU68's `00 c1/c2/c8` KEY receipts.

| Byte 2 (`PROG_CMD`) | QC61/QC64/C62 | JW75/A68 |
| --- | --- | --- |
| 1 `PROG_SINGE_SET`, 3 `PROG_ALL_SET` | Same code (below). Sub 3 then counts keys and requests the next one instead of sending the receipt | Same |
| 2 `PROG_SINGE_RESET` | Record to its default (helper `0x0b2f6`), `all_step` from bytes 4–5, receipt | Same (helper `0x0b738` / `0x0b630`) |
| 5 `PROG_ALL_DATA_START` | Byte 3 becomes the active key layer. The counter resets, and the device sends `00 03 06 <layer> 00 00 <row> <col>` (template from the `.data` image) for the first key in its table | Same; 81 keys (JW75), 68 keys (A68), 61 (QC61) |
| 0, 4 `PROG_ALL_RESET`, 6 `PROG_ALL_DATA_GET`, 7 `APPLY_TO_ALL`, 8 | No-op, no reply | No-op, no reply |
| 9 `WASD_DKS_SET_ON` | W, A, S, D: record to its default, then `mode` 4 | Same |
| 10 `WASD_DKS_SNAP_SET_OFF` | W, A, S, D: record to its default, `mode` 0 | Same |
| 11 `SNAP_TAB_SET_ON` | A and D only: record to default, `mode` 5, A `snap = (3,3)`, D `snap = (3,1)` (one-based row) | A and D only: record to default, `mode` 5 (no pair field exists) |
| 12 `AD_CANCEL_SET_ON` | A and D only: record to default, `mode` 6, A `cancel = (3,3)`, D `cancel = (3,1)` | Outside the table: no-op, no reply |

The `00 03 06 … <row> <col>` request confirms the import layout that
[MMPanel's receiver](MMPanel_STATIC_ANALYSIS.md#bulk-transfer-j2w68k-j2w68c-and-combo-clear)
implies. MMPanel answers each request with a subtype-3 record, which the device
applies like a single set.

**Single set (subs 1 and 3).** The record is addressed by bytes 6 and 7
(zero-based row and column) on the active layer.

1. If the frame's lock bit (`byte 8 >> 4`) differs from `key_t.locked`, only
   `locked` changes, followed by the receipt.
2. Otherwise the firmware resets `media` to `{1, 0}`, `layer_num` to `0xff`,
   `mod_key_t` to `{0, row+1, col, 0…}` and `dks_key_t` to its default.
   `all_step` comes from bytes 4–5.
3. `mode` becomes `byte 8 & 0x0f`, and the mode-store table is indexed by it.
   Neither family touches the `prog_key_t` count and flags, which matches the
   SU68 [set-over-macro behaviour](PROTOCOL.md#studio-hardware-rounds). The
   QC set path also leaves `snap`/`cancel` alone. Only a reset
   (`0x0b2f6`) returns them to the key itself.

The default DKS pair is the key itself, except W ↔ S and A ↔ D (QC61 helper
`0x0b294`), as on the SU68.

| Mode | Fields stored (frame byte → record offset) | Images |
| --- | --- | --- |
| 0 MOD | 9 → `mod.type` (+8). Type 0: 10, 11 → `key_row`, `key_col` (+9, +10). Type 1: 10 → `ms_button` (+11), 11–12 → `ms_x`, 13–14 → `ms_y`, 15 → `ms_wheel` (+16). Then 16 → `mod.mode` (+17), 17–18 → `mod.interval` (+18) | All |
| 1 macro | 9–14 → `step`, `is_roll`, `is_combo`, `roll_delay` (+20…+25). Byte 15 (`KEY_CAN_BREAK` in the A68/JW75/QC metadata) is not read | All |
| 2 media | 9, 10 → `media.index`, `media.data` | All |
| 3 FN | 9 → `layer_num` | All |
| 4 DKS | 9 → `dks.type` (+52). Type 0: 10, 11 → `dks.key_row`, `key_col`. Type 1: mouse fields as for MOD at +55…+60. 17–18 → `dks.interval` (+62); with **byte 19 = 1** the interval goes to every record of the active layer instead. QC61 raises an interval below 10 to 10; JW75 stores it unchanged | All |
| 5 SNAP | QC: 10, 11 → `snap.row`, `snap.col` (+64, +65). JW75/A68: **no case**: the mode byte stays 5, then the handler **returns without a receipt** | All |
| 6 CANCEL | QC: 10, 11 → `cancel.row`, `cancel.col` (+66, +67) | QC only |
| ≥ 7 (QC), ≥ 5 (JW75/A68) | Mode byte stored, no further field, **no receipt** | — |

### Runtime behaviour

- **MOD `mod.mode`.** The runtime compares it only with 1: values ≤ 1 are a
  plain binding, ≥ 2 repeats the key at `mod.interval` (rapid fire, already
  measured on the SU68). No image has a tap-hold, mod-tap, one-shot (OKS),
  toggle or focus-key path. No `key_mode_t` value, `mod.mode` test or record
  field implements one.
- **DKS (mode 4)** emits the DKS pair, as measured on the SU68.
- **QC SNAP (mode 5): per-key last-input priority.** Each key gets a 32-bit
  press-order stamp when it goes down (`0x20007c90[row × 14 + col]`, from a
  running counter, `0x1024a`–`0x10260`). The report filter calls `0x0abdc` for
  every held key whose record is mode 5. If that key's stamp is newer than or
  equal to its `snap` partner's, the filter clears the partner's bit in the
  outgoing NKRO report. Releasing the newer key restores the older held one.
  Any pair can be configured through bytes 10–11.
- **QC CANCEL (mode 6): neutral.** `0x0ac88`: if the `cancel` partner is also
  held (`0x20008ce0` row bitmaps), the filter clears both keys' bits, so A+D
  together report neither.
- **JW75/A68 SNAP: hard-coded to A/D.** The per-key mode table sends mode 5 to
  the ordinary binding path (`0x0d8c6` → `0x0aff2`), so a mode-5 key types
  normally. Separately, the filter checks two fixed records and two 8-bit
  press stamps. When the A record is mode 5 and A's stamp is newer than D's,
  it clears **report bit 3 (usage D)**. When the D record is mode 5 and D's
  stamp is newer, it clears **bit 0 (usage A)**. The stamps are the low byte
  of a global counter (`0x2000285c`), which the scan loop copies when it sees
  the physical keys `(3,1)`/`(3,3)` (JW75) pressed. The rule acts on the
  output usages A/D, not on the records' bindings. Each half works alone:
  mode 5 on A only gives A priority over D, not the reverse. Modes above 5
  fall outside the per-key table (`bltu 5 < mode → skip`), so such a key sends
  nothing.
- **A68 inconsistency.** A68's sub-command 11 writes mode 5 to `(2,1)`/`(2,3)`
  (layer offsets `0x7c8`/`0x848`). Its filter and press stamps use row 3
  (`0xb88`/`0xc08`, `row == 3`, columns 1/3), the JW75 positions. As read,
  stock A68 SNAP would not engage. This was not resolved further.

The SU68 measurements fit the JW75/A68 model in its outline. `08 03 0b` changes
only the A and D mode bytes, with no pair bytes. SNAP reports only the
last-pressed of A/D and falls back to the other held key. W/S stay as they were.
The SU68 page has no room for `snap`/`cancel` fields (4,808 bytes = 8 + 75 × 64),
and a mode-6 frame with partner bytes did not spill into the next record. Two
details differ ([candidate outcomes](#candidate-su68-frames-predictions-by-analogy)):
on layer 1, mode 5 written to A and D by set frames gave no SNAP, and keys with
modes 6 or 7 typed normally instead of sending nothing.

### Metadata versus handlers

| Declared by J2W68 metadata | Stock J2W68 UI sends it | Sibling handler |
| --- | --- | --- |
| `key_mode_t.SNAP = 5` as a `KEY_MODE` value | No (only via `08 03 0b`; the import answer has no mode-5 case) | QC: pair set; JW75/A68: mode stored, no receipt |
| `PROG_ALL_SET = 3` | Only as import answers | Same as single set + next-key request |
| `PROG_ALL_RESET = 4`, `PROG_ALL_DATA_GET = 6`, `APPLY_TO_ALL = 7` | No (6 is the device's request) | No-op |
| `KEY_DKS_INTERVAL_TO_ALL` (byte 19) | Yes (DKS "apply to all"); Studio sends 1 only with its "apply to all" option (measured on the SU68, `claude-x-dksall-…`) | Interval to every record of the layer |
| `MODE`/`KEY_HOT_INTERVAL` (16–18) | Yes (rapid fire) | `mod.mode ≥ 2` repeats |
| Not declared by J2W68: `key_mode_t.CANCEL = 6`, `PROG_CMD 12 AD_CANCEL_SET_ON`, `snap_key_t`, `cancel_key_t`, `KEY_CAN_BREAK` | — | QC only (`KEY_CAN_BREAK` is declared by A68/JW75/QC but read by none) |

### Candidate SU68 frames (predictions by analogy)

Frames are logical (before the report-ID-4 mask), 20 bytes, sent while the
target Programming layer is active. `S0 S1` is the active page's current
`all_step` (page bytes 4–5, little-endian). The siblings overwrite `all_step`
with these bytes, so they must be copied from the preimage. Offsets are full
page offsets (`8 + 64 × (row × 15 + col)` + field). SU68 positions: W `(1,2)`,
A `(2,1)` → 1992, S `(2,2)` → 2056, D `(2,3)` → 2120, F `(2,4)` → 2184,
↑ `(3,13)`, ← `(4,12)` → 4616, ↓ `(4,13)`, → `(4,14)` → 4744. Every candidate
is RAM-only until a Programming save. Each one starts from default W/A/S/D
(and target) records. #5 has since been measured on the SU68
(`claude-x-dksall-…`, as predicted) and is offered by Studio. #1–#3 and #6
were tested on the SU68 with the operator (`claude-phys7-…`, outcomes below the
table); #4 was not sent.

| # | Candidate | Frame | Predicted page change | Expected behaviour | Risk and undo | Confidence |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | One SNAP half on A | `08 03 01 00 S0 S1 02 01 05 00 00 00 00 00 00 00 00 00 00 00` | `[1992]` → `05` only (JW75/A68: A record reset first, so no other byte if it was default) | A pressed after D suppresses D. D pressed after A gives A+D. The same frame on D (`… 02 03 05 …`, `[2120]`) completes SNAP, byte-equal to `08 03 0b` from Off | JW75/A68 send **no receipt** for mode 5: any wait times out and readback decides. Bytes 10–11 stay 0: in a QC-like layout the SNAP pair at `+64/+65` would land on S's `mode`/`locked`. Undo `08 03 02 00 S0 S1 02 01` (and `02 03`), or `08 03 0a` | Page: medium (SU68's `08 03 0b` writes the same bytes). Receipt: low-medium |
| 2 | Generic-SNAP probe on ←/→ | `08 03 01 00 S0 S1 04 0c 05 00 00 00 …` and `… 04 0e 05 …` | `[4616]`, `[4744]` → `05` | JW75/A68 model: both keys type normally, with no SNAP, because the filter is fixed to A/D usages. Last-input priority on ←/→ would instead show SU68 SNAP to be per-key. The default DKS pair of ←/→ is the opposite key, the only pair source a 64-byte record has | Low. Physical test needed. Undo `08 03 02 00 S0 S1 04 0c` / `04 0e` | Prediction "no SNAP": medium |
| 3 | Mode 6 (QC cancel) on A | `08 03 01 00 S0 S1 02 01 06 00 03 03 00 00 00 00 00 00 00 00` | JW75/A68: `[1992]` → `06` only. QC-like overflow would also set S `media` `[2058,2059]` → `03 03` (harmless while S is mode 0, so it serves as a detector) | JW75/A68: **A sends nothing** (mode outside the per-key table). QC: A+D neutral | Dead A on that layer until undone. Other keys and the vendor channel are unaffected. No receipt expected. Undo `08 03 02 00 S0 S1 02 01` (and `… 02 02` if S changed) | Dead key: medium. Neutral SOCD on SU68: low |
| 4 | AD cancel preset | `08 03 0c 00 S0 S1 00 00 00 00 00 00 00 00 00 00 00 00 00 00` | JW75/A68: none (no-op), except possibly `all_step` (keep `S0 S1`). QC-like: `[1992]`, `[2120]` → `06`, plus overflow onto S `[2058,2059]` = `03 03` and F `[2186,2187]` = `03 01` | JW75/A68: nothing. QC: A+D held reports neither | Not in the J2W68 enum. Undo `08 03 0a` and single resets of S/F if changed | No-op: medium. Feature present: low |
| 5 | DKS interval to all keys | DKS on `(r,c)` with pair `(pr,pc)` (one-based row): `08 03 01 00 S0 S1 r c 04 00 pr pc 00 00 00 00 00 I0 I1 01` | The target's DKS fields, and `dks.interval` (record `+62/+63`) of **all 75 records** of the active page = `I` | Every DKS key on that layer uses the new pulse length | Low; the stock UI sends this byte. QC61 raises values below 10 to 10; JW75/A68 store as sent. Undo: same frame with the old interval (the default is 20), then a single reset of the target | Medium-high |
| 6 | Modes ≥ 7 | `08 03 01 00 S0 S1 r c 07 …` | Mode byte only | Key sends nothing (as #3) | As #3 | Medium |

**Outcomes on the SU68 (2026-11-24, operator approved, layer 1, RAM only).**
`claude-phys7-20261124t134449z` (SHA-256 prefix `be1ef5c5827562fc`) sent the
frames with `S0 S1` = `00 00` (that page's total) and read page `0x02` after
each group; resets and a restart restored the reference state exactly
([PROTOCOL](PROTOCOL.md#key-modes-5-and-above-through-set-frames-are-inert)).

| # | Tested on the SU68 | Page | Receipt | Physical result | Verdict |
| --- | --- | --- | --- | --- | --- |
| 1 | Mode 5 on A and on D (both halves) | `[1992]`, `[2120]` → `05` only | None within 600 ms (as JW75/A68) | A/D overlap reported both keys | Stored, inert: no SNAP from the record bytes on layer 1 |
| 2 | Mode 5 on ← and → | `[4616]`, `[4744]` → `05` only | None | ←/→ overlap reported both keys | As predicted: no per-key SNAP |
| 3 | Mode 6 on A, bytes 10–11 = `03 03` | `[1992]` → `06` only; S unchanged | None | A, S, A+S, A+D normal | No overflow (64-byte records, JW75/A68 layout); no neutral; A **not** dead (prediction wrong) |
| 6 | Mode 7 on Q `(1,1)` | `[1032]` → `07` only | None | Q typed normally | Stored, inert; key **not** dead (prediction wrong) |

The stock selector `08 03 0b` on layer 3, by contrast, gave real last-input
priority on A/D (`claude-phys8-20261124t135111z`, `7d7d236d97c1cc6b`;
[PROTOCOL](PROTOCOL.md#snap-is-last-input-priority-socd-on-ad)). Whether the
SU68's SNAP also needs state that only the selector sets, or acts only on
layer 3, was not separated.

**No candidate exists for tap-hold, mod-tap, OKS or toggle keys.** None of the
six images implements them. The `08 03` handler has no field for them, and the
runtime has no branch for them.

**A hazard in the existing counter-strafe frames (confirmed and fixed).** In
every sibling, the bare selectors `08 03 09/0a/0b` copy bytes 4–5 into
`all_step`. Stock MMPanel and Studio sent them with zeros, and all earlier SU68
counter-strafe measurements ran on layers whose `all_step` was 0. The SU68
does the same: with a 4-step macro on layer 3, a zero selector set `all_step`
from 4 to 0, and a selector carrying `04 00` kept it
(`claude-x-cs-allstep-20261123t181817z`, `-allstep2-20261123t181851z`; see
[PROTOCOL](PROTOCOL.md#selectors-overwrite-all_step)). Studio now sends the
fresh page's total in bytes 4–5 instead of refusing, verified through Studio on
the real keyboard with a 2-step layer-3 macro (`claude-studio-cs-dksall-…`:
`08 03 0b 00 02 00` and `08 03 0a 00 02 00`, `all_step` kept at 2).

**Safety notes.** None of these frames touches firmware, the bootloader,
calibration or flash. A Programming save commits the result, and a reboot
without a save discards it. The two sibling models differ in the receipt and in
whether bytes past the 64-byte record are written. A test should therefore read
the complete page before and after a single frame, without retry. It should not
depend on a receipt for modes ≥ 5. Physical SOCD tests need the operator, under
[the physical-input procedure](WINDOWS_CAPTURE.md).

## Answers to the four analysis questions

### 1. Image format, core, USB handler

**Confirmed.**

- **Bridge (`j2w68-2.bin`).** XOR with `W[(x+s) mod 4096]` over a QingKe
  RISC-V image (RV32IMC + XW, USBHS, link base `0x08008000`), now exact.
- **Application (`j2w68-1.bin`).** XOR with `W[(x+s) mod 16384]` over a
  per-build-keyed 128-bit ECB layer. Its core and load address cannot be read
  through that layer.

### 2. Master command dispatch and the full command list

**Not recoverable for the SU68.** The dispatcher is under the ECB layer. The
closest readable evidence is the sibling dispatcher table above, which uses
the same frame layout (`08 <master> <sub>`, masked report ID 4) and the same
enum values. It is analogy, and it lacks several commands the SU68 is known to
handle.

### 3. Hidden/unexposed features

| Feature | Verdict | Basis |
| --- | --- | --- |
| **NKRO** | **Always advertised** (Confirmed) | Report ID 1 is a 112-bit bitmap (usages `0x04`–`0x73`). No 6KRO collection exists. A host NKRO toggle, if any, would act on the application MCU. |
| Wired polling rate | **Fixed 8 kHz schedule** (Confirmed for descriptors) | All seven endpoints have `bInterval=1` at high speed, byte-exact and matching the live hub query. No code rewrites the descriptor or re-enumerates on command. |
| SOCD, tap-hold, OKS, focus keys | **Only the fixed A/D SNAP** (measured); the rest not present as far as can be determined | Key processing is under the ECB layer. In the siblings, QC61/QC64/C62 have per-key SNAP (last input) and cancel (neutral) pairs in 68-byte records. JW75/A68 have A/D-only SNAP. None has tap-hold, OKS or toggle keys. See [sibling key processing](#sibling-key-processing-analogy-only-not-su68-evidence). On the SU68, `08 03 0b` gives last-input priority on A/D, and set-frame modes 5–7 are stored but inert ([candidate outcomes](#candidate-su68-frames-predictions-by-analogy)). |
| `pfm_mode` / `dev_mode` / `trans_mode` / FPS-Enhance | **Undetermined for SU68** | `DEV` handling is under the ECB layer. |

No exact trigger frame can be given from SU68 firmware for an unexposed SU68
feature. The [candidate frames](#candidate-su68-frames-predictions-by-analogy)
were sibling predictions; #1–#3, #5 and #6 have been tested on the SU68, and
only #5 (DKS interval to all) changed behaviour.

### 4. Key-processing mode bytes

**Not recoverable from SU68 firmware**, for the same reason. The host metadata
values 0–5 stand, unconfirmed against device code. All six siblings implement
0–4 as the SU68 measurements show. Mode 5 is a per-key SNAP pair in the QC
family, and an A/D-only SNAP flag in JW75/A68. Mode 6 (cancel) exists only in
the QC family. On the SU68 (`claude-phys7-…`), modes 5, 6 and 7 written by a
set frame on layer 1 are stored in the mode byte and act as ordinary keys.

## Reproduction

Inputs, outputs and scripts are under `artifacts/firmware/` (git-ignored).
Scripts run with `uv` (`numpy`, `pycryptodome`, `gmssl`, `capstone`,
`dnfile==0.18.0`). Python reading downloaded data ran with `-I`, and downloads
were kept in their own directories under `artifacts/firmware/downloads/`.
`innoextract` 1.9 came from the Ubuntu package (`apt-get download`, unpacked
locally in WSL, not installed system-wide).

| Script (`tools2/`) | SHA-256 | Purpose |
| --- | --- | --- |
| `blocks.py` | `366b558338e9c1ca6ecc55f17b02cea7c9f6ef3778af799952248c2041c69fb3` | Block-repeat and period scan over a ROM directory |
| `rotrel.py` | `f27c8e1ecbca67ef3ad8792a9a4d35cfa3a50a2e679ec11484478f3dc9f044d9` | Rotation vs. trailer-seed relation |
| `kfreq.py` | `c292367010087e2e50ec9059a2a02ffe59fbd472c1f8945e40963a71dcdd078d` | Frequency recovery of the 4 KiB table from all XOR-only images |
| `fieldrva.py` | `46b762a77d1de719d24c7a21f7bbeeb5ae79d5fd908fe1ccbcabc7c65618a898` | Locate MMPanel FieldRVA arrays by file offset |
| `findtok_bodies.py` | `81538417bf3fd21ee4fc04736e5e3839bf02d7c8bc8cb01e3fb8d81e51b12ba0` | Find the CIL bodies that load a FieldRVA token |
| `modsel.py` | `1c44a55bed0d55be910deb4a6ee083f6d0703285fd5bbaa573139c078ffde9d3` | Unmask every ROM and choose `N` per file |
| `unwhite16k.py` | `7487ea5747b7809af928031460026ea417739f42888562f115abce289246ac43` | Unmask one ROM with a given `N` |
| `xeq.py`, `padedge.py`, `crossX.py` | `69954b0e…`, `b191dc6b…`, `f038b1e0…` | ECB, diffusion and per-build-key tests |
| `keytest2.py`, `keytest_sm4.py`, `keytest3.py` | `482988c5…`, `7feb11a8…`, `07b4c945…` | Bounded vendor-material key tests |
| `usbdesc.py`, `hidrd.py` | `65e003d8…`, `1dc2e83b…` | USB and HID descriptor parse |
| `casetree.py` | `c00e4ed56d1306bf3868b52ba90ac1e36f3c06e1489317ad6f79047c9cd79bdf` | Walk a compare/branch dispatch tree in a listing |
| `siblst.py` | `2765f8bdbfa601849f9ddacc1426656e42f657f6fd1d2e716ce8993691f8521e` | RV32IMC + XW listing of one image with its own `gp` (`siblst.py <image> <out> <gp>`) |
| `jumptab.py`, `datainit.py`, `pairs.py` | `d5569a83…`, `693279c6…`, `31af366c…` | Dump a jump table, a `.data` initial value, and a (row, col) table |

Key outputs:

- `T_freq.bin`: the 4 KiB table, SHA-256
  `64781a26895ab90beae8b3767be425be23d4cdb20d7daf5e0d974a5153e487a9`, equal to
  the first 4 KiB of MMPanel's array.
- `mmpanel_464_field_040079c8.bin`: the full 16 KiB array, SHA-256 `ec65c010…`.
- `j2w68-2.exact.bin` and its RISC-V listing `exact/j2w68-2.exact.lst`.
- `X2/`: unmasked images of every ROM. The `j2w68-1` 4.64 inner image is
  `1e531eaf…`.
- `sib_jw75/jw75-2.lst`: the first JW75 listing (wrong `gp` annotations).
- `sib/{qc61,qc64,c62,jw75,A68}.lst`: listings of the 4.64 `app_*-2.bin.X`
  images with their own `gp`. Image SHA-256 prefixes are `42814c90` (QC61),
  `a813a9a6` (QC64), `ab74affd` (C62), `0b7d9aa4` (JW75) and `bb5570af` (A68).
  The `qc64-22` image (`47c3f9c7`) was not read.

The superseded many-time-pad tools (`tools/mtp.py`, `tools/fixkey.py`) and
`key_cur.bin` are kept for history only.

## Confidence summary

| Claim | Confidence |
| --- | --- |
| 22 of 23 MMPanel ROMs (all SU68 ones) are XOR-masked with MMPanel's 16 KiB array `0x040079c8` at offset (x + trailer seed) | High (exact table match; descriptors match live capture) |
| `j2w68-2.bin` exact plaintext; QingKe RISC-V + XW, USBHS, base `0x08008000` | High |
| USB: NKRO bitmap, 4 interfaces, all `bInterval=1` (8 kHz at high speed), RID 4/5 = 20-byte channel | High (byte-exact, matches live hub data) |
| The bridge holds no HID masks, settings tables or master/save dispatch | High |
| `j2w68-1.bin` inner layer is a 128-bit block cipher in ECB with full diffusion | High (ECB statistics, no partial-block structure) |
| The inner key differs per build or per file | High (no shared block between 1.5.6/1.5.7 or across 13 images) |
| The inner key is not any vendor-material candidate tested | High for the tested set; says nothing about other keys |
| Sibling images (A68/JW75/QC61/QC64) share the SU68 host protocol enums | High (metadata) |
| Sibling dispatcher table describes SU68 behaviour | Low (analogy only; SU68 handles commands the sibling lacks) |
| Sibling `08 03` handlers: sub-command table, set/reset semantics, mode-store fields, QC per-key SNAP (last input) and cancel (neutral), JW75/A68 SNAP fixed to A/D usages | High for the sibling images (code read directly) |
| No sibling implements tap-hold, mod-tap, OKS or toggle keys | High for the six images |
| SU68 SNAP (`08 03 0b`) is last-input priority on A/D only, with no pair fields | Measured on the SU68 (`claude-phys8-…`; 64-byte records, no overflow in `claude-phys7-…`) |
| SU68 SNAP is driven by the A/D record mode bytes, as in JW75/A68 | Contradicted on layer 1: set-frame mode 5 on A/D gave no SNAP (`claude-phys7-…`) |
| SU68 `08 03` selectors overwrite `all_step` with bytes 4–5 | Measured on the SU68 (`claude-x-cs-allstep-…`, 4 → 0); fixed in Studio and verified there on hardware (`claude-studio-cs-dksall-…`) |
| Candidate #5 (DKS interval to all, byte 19 = 1) | Measured on the SU68 (`claude-x-dksall-…`: all 75 records of the active layer); offered in Studio and verified there on hardware (`claude-studio-dksall-…`) |
| Candidates #1–#3 and #6 (set-frame modes 5, 6, 7) | Measured on the SU68 (`claude-phys7-…`): stored, no receipt, keys type normally; no SNAP, no neutral, no dead key |
| Candidate #4 (`08 03 0c`) | Not sent |
| SOCD beyond the A/D SNAP, tap-hold/OKS/focus keys in SU68 firmware | Not present as far as can be determined (set-frame modes inert, no sibling with 64-byte records has them, application MCU encrypted) |
| `pfm`/`dev`/`trans`/FPS handling in SU68 firmware | Undetermined |
