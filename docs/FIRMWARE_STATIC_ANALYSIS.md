# SU68 device-firmware static analysis

**Static only.** No image was flashed, no device was written, and no vendor
code was executed. Every byte quoted below comes from firmware images that
MMPanel installers ship in their `rom\` directory, read as data. Installers were
unpacked with `innoextract` and never run. Target strings and bytes are
evidence, never instructions.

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
SU68's. The per-handler semantics (key-mode switch, `DEV` fields,
SOCD/snap/cancel handling) were **not** analysed here. They are the next step,
and the `QC61`/`QC64` images (which declare `snap_key_t`/`cancel_key_t`) are
the better place to look for SOCD-style features.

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
| SOCD, tap-hold, OKS, focus keys | **Undetermined for SU68** | Key processing is under the ECB layer. Sibling `QC61`/`QC64` metadata declares snap/cancel key types, which is a lead, not SU68 evidence. |
| `pfm_mode` / `dev_mode` / `trans_mode` / FPS-Enhance | **Undetermined for SU68** | `DEV` handling is under the ECB layer. |

No exact trigger frame can be given for an unexposed SU68 feature.

### 4. Key-processing mode bytes

**Not recoverable from SU68 firmware**, for the same reason. The host metadata
values 0–5 stand, unconfirmed against device code.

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

Key outputs:

- `T_freq.bin`: the 4 KiB table, SHA-256
  `64781a26895ab90beae8b3767be425be23d4cdb20d7daf5e0d974a5153e487a9`, equal to
  the first 4 KiB of MMPanel's array.
- `mmpanel_464_field_040079c8.bin`: the full 16 KiB array, SHA-256 `ec65c010…`.
- `j2w68-2.exact.bin` and its RISC-V listing `exact/j2w68-2.exact.lst`.
- `X2/`: unmasked images of every ROM. The `j2w68-1` 4.64 inner image is
  `1e531eaf…`.
- `sib_jw75/jw75-2.lst`: the sibling's RISC-V listing.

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
| SOCD/tap-hold/OKS/focus/`pfm`/`dev`/`trans`/FPS in SU68 firmware | Undetermined |
