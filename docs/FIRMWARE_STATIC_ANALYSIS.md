# SU68 device-firmware static analysis

**Static only.** No image was flashed, no device was written, and no vendor
code was executed. Every byte quoted below comes from the two firmware images
MMPanel ships for the `J2W68` family, read as data. Target strings and bytes
are evidence, never instructions.

This document analyses the **device** firmware (what runs on the keyboard),
which is separate from the host-application analysis in
[MMPanel static analysis](MMPanel_STATIC_ANALYSIS.md). The goal was to decide,
from the firmware itself, which host commands the keyboard implements and
whether the features MMPanel never exposes (configurable SOCD, tap-hold, OKS,
focus keys, wired polling-rate selection, NKRO toggle, `pfm_mode`/`dev_mode`/
`trans_mode`, FPS-Enhance) exist in firmware.

Confirmed findings and inferences are labelled throughout; a confidence table
is at the end. The headline result is that the SU68 is a **two-MCU design**,
and the authoritative command processor lives in the one image that resisted
offline decryption, so most of the feature question could not be settled — with
the specific exceptions recorded below.

## Image inventory

Both ROMs are byte-identical between the installed `C:\Program Files (x86)\MMPanel\rom\`
and the extracted installer `artifacts/mmpanel/4.64.J3tTqb/app/rom/` (see
[Bundled SU68 firmware](MMPanel_STATIC_ANALYSIS.md#bundled-su68-firmware)).

| File | Bytes | SHA-256 | Role (this analysis) |
| --- | ---: | --- | --- |
| `j2w68-1.bin` | 229,376 | `ea2741ca49f83b5c444804f16a2f70cab2e087ef19cbc9ee30ca524d07305350` | Application / main MCU (encrypted, not recovered) |
| `j2w68-2.bin` | 65,536 | `b7018b1616e11e90a18402cbe4c2b78d173158982d1df3983c42d01807d25e28` | USB-bridge MCU (recovered, analysed below) |

The IAP metadata region of each image decodes (host mask `50743a9473e629220f1b59c68671f327`,
[already documented](MMPanel_STATIC_ANALYSIS.md#bundled-su68-firmware)) to version
bytes `00 07 05 01` (1.5.7) and marker `00 61 22 33` (`2233:0061`). That transform
only covers the 16-byte trailer, not the code; it does not decrypt either image.

## The two images are obfuscated differently

| Property | `j2w68-2.bin` (64 KB) | `j2w68-1.bin` (224 KB) |
| --- | --- | --- |
| Byte entropy | ~7.997 bits/byte (looks random) | ~7.999 bits/byte (looks random) |
| Equal bytes at distance 4096 | 897 / 4096 (≈3.5× random) | 216 / 4096 (≈random) |
| Best XOR period found (16–20000) | **exactly 4096** (ratio 3.5×) | none (all ≤1.22× random) |

`j2w68-2.bin` is a **4096-byte-periodic XOR stream cipher** (page-granular
keystream, reused for every 4 KB flash page). `j2w68-1.bin` shows no periodicity
at any tested period, and no two images in the ROM directory share a keystream
(cross-file same-offset equality is random for every pair except the unrelated
`qc64-2`/`qc64-22`). A periodic-XOR / many-time-pad attack therefore works on
`-2` but is impossible on `-1` from a single sample; `-1` is a true stream or
block cipher (or compressed). **Confirmed** by the period scan
(`artifacts/firmware/tools/`, reproduction below).

## Recovering `j2w68-2.bin` (the USB MCU)

The 16 pages are XOR of plaintext with one 4096-byte keystream `K`. Recovery
(fully offline, reproducible):

1. **Many-time-pad.** Treat the 16 pages as 16 ciphertexts under the same pad.
   A per-position Viterbi over key bytes, scored by a plaintext byte-bigram
   model trained on a RISC-V reference corpus (openwch `wchble_rom.hex`,
   SHA-256 `5a4331c8…`, converted with `tools/ihex.py`), recovers ~99% of `K`
   on a synthetic self-test and the great majority of the real pad
   (`tools/mtp.py`).
2. **Self-training refinement.** Re-train the bigram model on the current
   decryption of the code pages and re-run; iterate to a fixed point
   (`tools/mtp.py` with the enlarged corpus).
3. **Decode-validity local search.** For key indices where the decrypted code
   pages still fail to disassemble as RV32IMC (+ the WCH XW compressed
   extension) or produce out-of-range jump targets, locally re-optimise each key
   byte jointly for bigram likelihood and decode validity across all code pages
   (`tools/fixkey.py`).

Result: recovered keystream SHA-256 `9f3dba58adf1e0e21de3c7fba354287a8809111901634f092b106411c0747371`
(`artifacts/firmware/key_cur.bin`), decrypted image SHA-256
`cc48756ad0f77a0a871902c73c3a7ef8ea1250752912b0fdf2a2f989106f8fef`
(`artifacts/firmware/j2w68-2.dec.bin`). The **code** pages (0x8000–0x11000)
decrypt cleanly; a residual ~400 half-words in the **data/rodata** pages
(≈0x13000–0x18000) still mis-decode because no plaintext model constrains them,
so byte-exact values read from those pages (parts of some descriptors, jump
tables above 0x13d00) carry a small bit-error risk and are flagged where used.

### Core, load map, reset

**Confirmed.** The image is a **WCH QingKe RISC-V** core, RV32IMC plus the
vendor **XW** compressed load/store extension (`c.lbu`/`c.lhu`/`c.sb`/`c.sh`,
which reuse the `c.fld`/`c.fsd`/`c.fldsp`/`c.fsdsp` encodings the core does not
implement). The 64 KB size matches a **CH32V203** (QingKe V4). Evidence:

- The reset path at `0x0f5a8` is the canonical QingKe startup: `auipc gp` /
  `auipc sp` GP+SP setup, `.data` copy loop, `.bss` zero loop, then
  `csrw 0xbc0`, `csrw 0x804`, `csrs mstatus`, `csrw mtvec` (with `ori …,3` =
  vectored mode), `csrw mepc`, `mret` into `main`.
- The reset vector at file offset 0 is `6f 70 80 5a` = `j 0x0f5a8` with link
  base **0x08008000** (branch/`auipc` targets only resolve self-consistently at
  that base; a vendor bootloader occupies flash below 0x08008000).
- The exception vector table (file 0x38–0x1a0) is a word array of handler
  addresses in `0x0f4ea…0x13xxx`; most entries point at `0x0f4ea` which is a run
  of `c.j .` (`01 a0`) self-loops — the weak default IRQ handlers. Non-default
  vectors point into the USB ISR and link ISRs below.
- Key-store code uses the XW byte/half loads throughout (e.g. `0x09ef2`
  `xw.lbu`, `0x0b8f2` frame packing), confirming the ISA.

Peripheral bases referenced match CH32V20x: `0x40010800` GPIOA, `0x40011xxx`
GPIO/AFIO, `0x40012400` ADC1, `0x40020000`/`0x40020044` DMA, `0x40021000`
RCC, `0x40023400` USBHS device. RAM is `0x20000000`-based (SP ≈ 0x2000_8000,
GP = 0x2000_08a8); peak RAM use seen is only ~`0x20005000`.

## `j2w68-2.bin` is the USB front-end, not the config processor

### USB device descriptors (Confirmed; data-page bit-error caveat)

Device descriptor at `0x13ce4`:
`12 01 00 02 00 00 00 40 33 22 61 00 00 01 01 02 03 01`
→ USB 2.00, bMaxPacketSize0 0x40, **idVendor 0x2233, idProduct 0x0061**,
bcdDevice 0x0100, 1 configuration. Matches the sample's `2233:0061`.

Configuration descriptor at `0x13c60`: 4 HID interfaces. Per-interface HID
report descriptors and report IDs (decoded from the recovered image):

| Report ID | Collection | Decoded meaning |
| --- | --- | --- |
| **1** | Keyboard | `05 07` modifiers E0–E7 (8 bits) **then `19 00 29 71` usages, `95 70 75 01` = 112 keys × 1 bit** → **NKRO bitmap (not 6-key array)**; plus LED output (`05 08`, 5 bits + 3 pad) |
| 2 | Mouse / pointer | `05 01 09 02` generic desktop pointer, buttons + axes |
| 3 | Consumer | 15 consumer usages (mute, vol±, play/pause, prev/next, AC search/home/back/forward/stop/refresh/bookmarks) |
| **4** | **Vendor (FF00)** | `85 04 15 00 25 ff 19 00 29 08 95 14 75 08 81 02` = **20-byte Input**, `19 01 29 08 91 02` = **20-byte Output** → the host configuration channel (report ID 4, 20-byte payload) |
| 5 | Vendor/other | additional collection(s) |

The vendor collection **exactly matches the host protocol's report ID 4,
20-byte masked payload**. Endpoints decode as several interrupt IN endpoints
(0x81/0x82/0x83/0x84) and OUT endpoints (0x02/0x03/0x04); a few endpoint fields
sit in a bit-errored data page so their exact `wMaxPacketSize`/`bInterval` are
not byte-reliable.

Embedded USB string descriptors in the same region spell `M.M Studio`, `SU68`,
and `0123456789`.

### USB stack and interrupt handler (Confirmed)

The USBHS device ISR is at `0x09de4` (a non-default vector). It services setup,
IN and OUT tokens on `0x40023400`, formats HID Input reports from RAM staging
buffers (`0x20000d3c` = GP+0x494 and neighbours) with the XW byte/half ops
(`0x09ee4`+), and advances per-endpoint busy flags at `0x20001b7c`. The standard
USB request dispatcher is a 59-entry jump table at `0x11468` (all targets in
`0x9f30–0xa43e`), indexed by request code. `Big_SendData`-style EP transmit is
`0x09cc4` (EP index in a0, length in a2). Endpoint buffer descriptors are
programmed at `0x09c24` (EP0 TX buf = 0x20000d3c, further EP bufs at
0x2000117c/137c/157c/177c/197c).

### Inter-MCU link (Confirmed structure; cautious interpretation)

The firmware maintains two DMA-driven ring buffers in RAM — a receive ring at
`0x20004ca0` (24-byte records) and a transmit ring at `0x20004e24` (records of
stride 0x16 = 22 and 0x13 = 19 bytes). A DMA ISR (`0x0ee30`, writing
`0x40020044`) fills the RX ring. The main loop at `0x0c2fe` drains the RX ring
and dispatches.

The link frame builders (`0x0b8b0`, `0x0f000`, `0x0aa36`) prepend a small header
`[type, 0x04, payload…]` where `0x04` is the vendor report ID and `type` is
`0x20` or `0x30`; this is the keyboard side emitting toward its peer. The RX
dispatcher (`0x0c40a`+) reads a command byte at record offset +2 and branches on
values `0x12, 0x30, 0x31, 0x33, 0x3f, 0xed, 0xee, 0xfe` (and a sub-type at
offset +3, e.g. `0x33` with sub 1/2 writing 90-byte records into a
`0x20003000+` RAM table). A global mode byte at `0x200000a8` gates the loop into
states `0xc0`/`0xc1`.

These values are the **CH32↔peer transport**, not necessarily the host USB
command set — some overlap (`0x30`/`0x31`/`0x33` resemble the host `MAG_*`
numbers; `0x3f` resembles a full-travel marker) but the mapping is **not**
proven. They are recorded as evidence, not as the host command table.

### What is NOT in this MCU (Confirmed by absence)

- **No HID XOR masks.** Neither the TX mask `8e96ce6a…ed2f` nor the RX mask
  `6a6d6466…7ba5` (nor any ≥10/20-byte fuzzy match) appears anywhere in the
  decrypted 64 KB. The CH32 does not unmask report ID 4; it relays the masked
  payload to its peer, which unmasks.
- **No settings tables.** RAM use tops out near 0x20005000 (small rings and EP
  buffers). There is no room for, and no code building, the full key-map
  (layers × keys × 0x18-byte records), the magnetic banks (3 × keys × 7 fields),
  or the lighting tables.
- **No master/save opcodes.** The master-process marker `0x08`, the save
  commands `0xc9/0xca/0xcb/0xc5/0xc1/0xc2/0xc8/0xf2`, and `0xe1/0xe2` do **not**
  appear as compared constants anywhere in the CH32 code (`0xc0`/`0xc1` appear
  only as the link-state byte, unrelated to the host save commands).

**Conclusion (Confirmed):** `j2w68-2.bin` is the USB bridge. It enumerates the
keyboard, formats HID input reports from peer data, and relays the vendor OUT
channel to the application MCU. The host command dispatch (`0x08 …`), the
settings RAM tables, the save/CRC logic, and the key-processing modes are **in
`j2w68-1.bin`**, the application MCU — which could not be decrypted.

## `j2w68-1.bin` (the application MCU) — not recovered

This is the image that would answer the feature question. It is 224 KB, shows no
XOR periodicity at any period 16–20000 (best 1.22× random vs. 3.5× for the
recoverable image), and shares a keystream with no other shipped ROM, so:

- The many-time-pad method used for `-2` is **inapplicable** (needs ≥2
  ciphertexts under one pad, or periodicity within one file; neither exists).
- No plaintext crib (the HID masks, version strings, a known vector table) was
  found under any simple transform (raw, reversed/host mask, 16-byte XOR with
  either HID mask).
- With a single encrypted sample and no key, offline recovery of a real stream
  or block cipher is not feasible.

Therefore the authoritative firmware command table and key-processing logic
**could not be extracted statically**. Settling the hidden-feature question for
this image would require either a plaintext dump from a live device (SWD/read-out
of running flash, or a `DRIVER_INIT` read family capture — out of scope and not
performed) or a second firmware revision that reuses the same keystream.

## Answers to the four analysis questions

### 1. Image format, core, USB handler

**Confirmed** for `j2w68-2.bin`: 4096-byte-periodic XOR-obfuscated raw image for
a WCH QingKe **CH32V203** (RV32IMC + XW), link base 0x08008000, reset `0x0f5a8`,
USBHS device ISR `0x09de4`, standard-request table `0x11468`, vendor channel =
HID report ID 4, 20-byte IN/OUT (descriptor at `0x139d2`). The report ID 4
XOR codec (TX/RX masks) is **not** in this MCU — unmasking is downstream.
`j2w68-1.bin` format: unknown (non-periodic cipher, not recovered).

### 2. Master command dispatch and the full command list

**Not recoverable.** The `0x08 MASTER_PROC` dispatch and every master
command/sub-command (`KEY 0x03`, `KEY_SEQ 0x04`, `MB 0x05`, `DEV 0x02`,
`LIGHT_CFG 0x11`, `MT 0x08`, `ME 0x09`, `MC 0x0b`, `CBK 0x0d`, `G24 0x0f`,
`MAG_CFG 0x31`, the saves `0xc1…`, `0xf2`, etc.) live in `j2w68-1.bin`, which is
encrypted. From the CH32 the only thing that can be stated is the **transport**
frame types it relays (`0x12/0x30/0x31/0x33/0x3f/0xed/0xee/0xfe` at record +2),
which are the internal link protocol, not proven to equal the host opcodes. No
command can be confirmed or flagged against `tools/j2w68_protocol.ts` from
firmware, because the dispatcher is not in the readable image.

### 3. Hidden/unexposed features (SOCD, tap-hold, OKS, focus, polling, NKRO, pfm/dev/trans, FPS-Enhance)

| Feature | Verdict from firmware | Basis |
| --- | --- | --- |
| **NKRO** | **Present and always advertised** (Confirmed) | HID report ID 1 is a 112-bit key bitmap (`95 70 75 01 81 02`), not a 6-key array. No separate 6KRO report collection is advertised; a host NKRO *toggle* would act on the peer MCU and is not visible here. |
| Wired polling rate (8K/4K/1K/500) | **No host-switchable logic in the CH32** (Inferred, caution) | A single static configuration descriptor; no code re-enumerates or rewrites `bInterval` on command. The interval fields sit in a bit-errored data page, so the exact advertised rate is not byte-reliable, and a peer-driven re-enumeration cannot be fully excluded. |
| Configurable SOCD / counter-strafe beyond the known markers | **Undetermined** | Key processing is on `j2w68-1` (encrypted). |
| Tap-hold / mod-tap | **Undetermined** | same |
| OKS (one-key-swap) | **Undetermined** | same |
| Focus keys | **Undetermined** | same |
| `pfm_mode` / `dev_mode` / `trans_mode` effects | **Undetermined** | DEV_INIT handling is on `j2w68-1`. The CH32 holds the USB descriptors, so a `dev_mode` that changed the USB personality *could* involve this image, but no such branch was found. |
| FPS-Enhance (`DYN_SCAN`) scan-loop effect | **Undetermined** | The matrix/hall scan loop is on `j2w68-1`; the CH32 only reads ADC1 for what appears to be a small number of channels (likely battery), not a 68-key hall matrix. |

**No exact trigger frames can be given** for any unexposed feature, because the
command decoder is in the encrypted image. This is the honest result: the static
evidence neither confirms nor manufactures these features. The one firm
statement is that the device reports **NKRO by default** over USB.

### 4. Key-processing mode bytes (0 MOD … 5 SNAP, others?)

**Not recoverable from firmware.** The per-key mode switch that would reveal mode
values (and any mode the host never exposes) is part of the key handler on
`j2w68-1.bin`. The CH32 only relays already-decided key events from its peer and
formats them into the NKRO report; it contains no `mode`-byte switch over a
Programming record. The host-side meaning of modes 0–5 documented in
[the protocol notes](PROTOCOL.md) therefore stands as host metadata, unconfirmed
against device firmware.

## Reproduction

All inputs and scripts are under `artifacts/firmware/` (git-ignored, as required;
nothing below commits firmware bytes). Scripts run with `uv` and `capstone`/`numpy`;
no vendor code is executed and nothing touches a device.

| Script | SHA-256 | Purpose |
| --- | --- | --- |
| `tools/ihex.py` | `b77dfa8b53c495965e01218b7feb111a29689be54efe9425ec3e8dabb1adc6c6` | Intel-HEX → raw (reference corpus) |
| `tools/mtp.py` | `86ef730b77e72d270883b1ea307c849ba8d04d3610ac69f26098778cf29b438a` | Many-time-pad keystream recovery |
| `tools/fixkey.py` | `944c5c413c5e18588e8a811e5af8c664fbde10692f3a94474166bcc64edc13d0` | Decode-validity key refinement |
| `tools/listing.py` | `47f578f446fedade3c34b837be9ab5cfbd4079285280498158b14da497745c9c` | RV32IMC+XW annotated listing |
| `tools/dis.py` | `b2e5b3083e32b846edde708658dfe349a4869a6f45b29e00a2b144e4c363d4a1` | Ad-hoc XW-unaware disassembly |
| `tools/mkelf.py` | `54aff4085822d05bcfb83a58c23b0bea629c4a64504cef725a487fb4ff2a66be` | Wrap raw image as RISC-V ELF |

Reference corpus: openwch `ch32v20x/EVT/EXAM/BLE/LIB/wchble_rom.hex`
(SHA-256 `5a4331c80f71dda3fc28e13481e185bda6877d8be7977cbfa0238c2f0baadf23`),
public and unrelated to the target, used only to train a RISC-V byte-bigram
model.

Recovered artifacts: keystream `9f3dba58…` (`key_cur.bin`), decrypted image
`cc48756a…` (`j2w68-2.dec.bin`), listing `j2w68-2.lst`. The WCH XW compressed
encodings follow the public reverse-engineered description at
`gist.github.com/ArcaneNibble/461edd3bc88a5284098d48941172bfa4` (not
hardware-verified by its author; our use is corroborated by self-consistent
disassembly of the recovered code).

## Confidence summary

| Claim | Confidence |
| --- | --- |
| `j2w68-2.bin` is a 4096-periodic XOR stream; recovery method is sound | High (reproducible, synthetic self-test ~99%) |
| `j2w68-2.bin` is a WCH QingKe CH32V203 (RV32IMC+XW) | High (reset/CSR idiom, XW decode, size, peripheral map) |
| `j2w68-2.bin` is the USB bridge, holds no settings tables or master/save dispatch | High (descriptors present; opcodes and masks absent) |
| USB exposes NKRO (112-bit) + mouse + consumer + vendor 20-byte RID4 | High (HID report descriptors decode cleanly) |
| HID TX/RX masks are absent from the CH32 (unmasking is downstream) | High (exhaustive exact + fuzzy search) |
| Exact endpoint intervals / a couple of trailing descriptor fields | Low (bit-errored data page) |
| Link frame-type bytes `0x12/0x30/0x31/0x33/0x3f/0xed/0xee/0xfe` map to host opcodes | Low (internal transport; mapping unproven) |
| `j2w68-1.bin` holds the authoritative command/key logic and is not periodic-XOR | High (period scan; role by elimination) |
| SOCD/tap-hold/OKS/focus/`pfm`/`dev`/`trans`/FPS presence in firmware | Undetermined (decoder is in the encrypted image) |
| Wired polling rate is fixed (not host-switchable) | Medium-low (no switch logic in CH32; peer not readable) |
