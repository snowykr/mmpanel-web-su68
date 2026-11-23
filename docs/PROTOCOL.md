# SU68 Configuration Protocol

**Stock captures verify all three magnetic banks. Independent native Windows and real Ego WebHID clients verify complete reads. Studio's verified write and save transaction was exercised on the real wired SU68 (firmware 1.5.7) in Ego Browser at 1280 × 720 for the paths listed in [Studio hardware rounds](#studio-hardware-rounds).** Static analysis alone does not establish live behavior, physical units, or persistence. Do not reuse values from VIA, the SU64, or other MMPanel models.

Record verified findings in this order:

1. **Device matching:** Record VID/PID, USB interface, usage page and usage for the target collection, and report IDs and directions. Record OS inventory and Chrome visibility separately.
2. **Read commands:** Record the capture hash and frame numbers, device and firmware revisions, transfer type, report ID, whether the ID byte is included, payload length, request/response pairing, and evidence that the command is read-only. Compare repeated captures and values shown by MMPanel. Leave unverified bytes and units unspecified.
3. **Browser verification:** Match only verified devices and implement `connect`, `disconnect`, `getDeviceInfo`, and `readConfig`. Allow only independently verified reads and the scoped write transactions documented below; do not add a raw hex editor or arbitrary report transmission. Test pure decoders with sanitized real responses, including wrong IDs, invalid lengths, and truncated responses. Display actual device responses and export JSON locally only.

The connected SU68 enumerated as `2233:0061` on macOS. [The interface inventory](USB_HID_INVENTORY.md#physical-observations) maps interface 2 to Report `0x04` and interface 3 to Report `0x05`, each with 20-byte input and output payloads. The [Ego Browser metadata probe](USB_HID_INVENTORY.md#browser-observations) exposed both reports after the user selected the SU68. The [MMPanel 4.64 device table and regular J2W68 callback](MMPanel_STATIC_ANALYSIS.md#su68-device-routing) point to interface 2 for this VID/PID, making Report `0x04` the settings candidate. Windows report I/O on `MI_02` is confirmed for the version query below. The role of `0x05` is not established.

The current `web/` probe only supports device selection and metadata display. It does not read settings or firmware versions. [The reconstructed MMPanel dispatch table and recovered method bodies](MMPanel_STATIC_ANALYSIS.md#recovered-method-bodies) identify native and stream call sites. The [J2W68 magnetic analysis](MMPanel_STATIC_ANALYSIS.md#j2w68-magnetic-settings) recovers internal settings-bank request prefixes and response fragment layout, and is cross-checked against the live request sequence below. The offline codec encodes fresh-queue version, bank CRC, and bank read frames and decodes the two directions with separate masks. The separate live Studio panel uses the [verified write and save transaction](#studio-verified-writes-and-saves). The static `web/` probe remains metadata-only.

Inspect a classic USBPcap capture with `node tools/inspect_su68_capture.mjs captures/su68.pcap`. Include enumeration in the same capture: the tool binds to one normal-mode `2233:0061` using a matching device descriptor request and completion, then decodes `MI_02` interrupt submissions (`0x03`) and completions (`0x83`). It reports observed settings, replies, and bank coverage plus separate alternate-interface transport metadata, without exposing unrelated USB payloads. A bank is complete only after an observed request and all 88 valid, distinct fragments; an incomplete or ambiguous transfer yields zero decoded records. A captured output submission is not proof of delivery or firmware effect. `pcapng`, control-path HID reports, and captures without USB identity evidence are outside the supported input. The [physical enumeration trace](WINDOWS_CAPTURE.md) verifies device attribution, not a live settings exchange; bank reassembly is verified with synthetic reports and the [stock selection capture](#observed-mmpanel-bank-transfer).

## Protocol dictionary

The command and field names below are static metadata from the pinned **MMPanel 5.4.1.0** assembly (namespace `MMPanel.Keyboard.J2W68`), dumped by enum constant and sequential `TypeDef` field order without executing the vendor code; see [the static dictionary](MMPanel_STATIC_ANALYSIS.md#j2w68-protocol-dictionary-5410-metadata). A name is a host-side label, not proof of firmware behavior. The hardware columns cite the [native 2026-11-22 series](#native-hardware-series-2026-11-22) or earlier sections. All byte positions are **logical** (after the HID Report ID and the transport XOR mask), counted from zero.

### Command bytes

| Logical byte | Enum | Values |
| --- | --- | --- |
| 0 | `HEAD_CMD` | `DEV_INFO=0x10`, `FAST_CONN=0x02`, `HAND=0x04`, `MASTER_PROC=0x08`, `MONITOR_PIC=0x20`, `MONITOR_GIF=0x40`, `MONITOR_SPEC=0x80`, `BOARDCAST_INFO=0xa1` |
| 1 after `08` | `MASTER_CMD` | `DRIVER_INIT=0x00` (the `08 00 <INIT_CMD>` read family), `DEV=0x02`, `KEY=0x03`, `KEY_SEQ=0x04`, `MB=0x05`, `MB_EQ=0x06`, `MA=0x07`, `MT=0x08`, `ME=0x09`, `ME_SEQ=0x0a`, `MC=0x0b`, `KEY_LAYER=0x0c`, `CBK=0x0d`, `G24_SET=0x0f`, `LIGHT_CFG=0x11`, `MONITOR_CFG=0x12`, `MONITOR_PIC_ADD/DATA/DEL=0x13/0x14/0x15`, `MONITOR_GIF_ADD/DATA=0x16/0x17`, `MONITOR_GET_GIF_FRAME=0x18`, `MONITOR_GIF_DEL=0x19`, `TOUCH_BAR_CFG=0x1a`, `BK=0x1b`, `MAG_CAL=0x30`, `MAG_CFG=0x31`, `MAG_MODEL=0x33`, `ASSOCIATE_CMD=0xab`, `BAT=0xb1`, `KEY_M1_CRC=0xc1`, `KEY_M2_CRC=0xc2`, `ME_CRC=0xc5`, `MONITOR_PIC_CRC=0xc6`, `MONITOR_GIF_CRC=0xc7`, `KEY_M3_CRC=0xc8`, `MAG_CFG_M1/M2/M3_CRC=0xc9/0xca/0xcb`, `FACTORY_RESET=0xcc`, `IAP_MODE=0xdd`, `LAG_TEST=0xde`, `HOOK_OP=0xe1`, `HOOK_ED=0xe2`, `DRIVER_OP=0xf1`, `DRIVER_ED=0xf2`, `FN_OP=0xf3`, `FN_ED=0xf4`, `PLAY_NEXT/PREVIOUS/PAUSE=0xf5/0xf6/0xf7`, `SAVE_END=0xfe` |
| 2 of `08 00 xx` | `INIT_CMD` | `INIT_START=0x00`, `DEV_INIT=0x01`, `KEY_M1_INIT=0x02`, `KEY_M1_SEQ_INIT=0x03`, `KEY_M2_INIT=0x04`, `KEY_M2_SEQ_INIT=0x05`, `MB_INIT=0x06`, `MT_INIT=0x07`, `ME_INIT=0x08`, `MC_INIT=0x09`, `CBK_M1_INIT=0x0d`, `G24_INIT=0x0f`, `LIGHT_INIT=0x11`, `MONITOR_CFG_INIT=0x12`, `KEY_M3_INIT=0x13`, `KEY_M3_SEQ_INIT=0x14`, `TOUCH_BAR_INIT=0x15`, `KNOB_CFG1/2_INIT=0x16/0x17`, `MAG_CAL_INIT=0x18`, `MAG_CFG_M1/M2/M3_INIT=0x19/0x1a/0x1b`, `KEY_M1/M2_CRC_INIT=0xc1/0xc2`, `ME_CRC_INIT=0xc5`, `KEY_M3_CRC_INIT=0xc6`, `MAG_CFG_M1/M2/M3_CRC_INIT=0xc7/0xc8/0xc9`, `DRIVER_SLAVE_TEST=0xee`, `INIT_END=0xfe` |

`INIT_INDEX` names the read-reply fields: `INIT_MODE=2`, `INIT_ALL_PACK_CNT=3` (LE16 fragment count), `INIT_CUR_PACK_CNT=5` (LE16 one-based index), `INIT_LAST_PACK_SIZE=7`, `INIT_DATA=8`. This matches the [measured fragment framing](#fragment-projections-and-candidate-record-layout): nonfinal fragments carry 12 data bytes even when byte 7 advertises fewer.

The token **read** selectors and the token **write** commands use different numbers for layer 3 and the magnetic banks: `08 00 c6` reads the layer-3 token but `08 c8` writes it; `08 00 c7/c8/c9` read the M1/M2/M3 tokens but `08 c9/ca/cb` write them. `08 00 c8` is therefore the M2 token read, as [observed earlier](#full-startup-capture-and-the-unresolved-guard-value), while `08 c8` is `KEY_M3_CRC`. The [persistence section](#persistence-and-save-commands) records what the write commands do on hardware. `FACTORY_RESET`, `IAP_MODE`, `LAG_TEST`, `MAG_CAL` and `MAG_MODEL` were never sent.

### Frame field indexes

| Frame | Enum and logical indexes | Hardware status |
| --- | --- | --- |
| `08 02` DEV | `DEV_INDEX`: `DEV_MODE=2`, `TRANS_MODE=3`, `KEY_LAYER=4`, `PFM_MODE=5`, `CBK_ACTIVED=6`, `WIN_LOCK=7`, `WIRELESS_SLEEP=8`, `SLEEP_DELAY=9`, `FAST_SLEEP=10`, `FAST_SLEEP_DELAY=11`, `IS_FN_ALT_SWAP=12`, `MAG_CFG_LAYER=13`, `DYN_SCAN=14` (the UI's FPS Enhance) | Frame byte `i` is `DEV_INIT[i − 2]`; [one-field writes](#device-settings-writes) verified for bytes 4, 6–13; byte 14 reboots the keyboard |
| `08 11` LIGHT_CFG | `LIGHT_CFG_INDEX`: `BAOHE_R/G/B=2/3/4`, `SW_BRIGHT=5`, `DYN_BRIGHT=6`, `BUTTOM_ACTIVED=7`, `TOP_ACTIVED=8`, `ENTER_ACTIVED=9`, `ENTER_UNIFY=10`, `CIRCLE_ACTIVED=11`, `CIRCLE_BRIGHT=12`, `CIRCLE_SYNC_ACTIVED=13`, `PLATE_SYNC_ACTIVED=14`, `MONITOR_ACTIVED=15`, `MT_BREATH_SPEED=16`, `MT_GRADIENT_SPEED=17`, `ME_ARGB_SPEED=18`, `ME_SPREAD_SPEED=19` | Frame byte `i` is page `0x11[i − 2]`; [all 18 verified](#complete-light_cfg-and-per-preset-mb-fields) |
| `08 05` MB | `MB_INDEX`: `MODE=2`, `DIR=3`, `SPEED1=4` (LE16), `SPEED2=6` (LE16), `IS_CUSTOM_RGB=8`, `R/G/B=9/10/11`. EQ form: `EQ_MODE=8`, `EQ_BUTTOM_MODE=9`, `EQ_MAIN_GAIN=10`, `EQ_SPEC_GAIN=11` onward (six bytes) | Activates the preset and stores a [preset-dependent field subset](#complete-light_cfg-and-per-preset-mb-fields); EQ gains have no readback |
| `08 03` KEY | `KEY_PROG_INDEX`: `KEY_CMD_TYPE=2`, `KEY_MEM=3`, `KEY_ALL_STEP=4` (LE16), `KEY_ROW=6`, `KEY_COL=7`, `KEY_MODE=8`, `KEY_TYPE=9`, `DES_ROW=10`, `DES_COL=11`, `DES_MOUSE_BUTTON=10`, `DES_MOUSE_X=11`, `DES_MOUSE_Y=13`, `DES_MOUSE_WHEEL=15`, `MODE=16`, `KEY_HOT_INTERVAL=17`, `KEY_DKS_INTERVAL=17`, `KEY_DKS_INTERVAL_TO_ALL=19`; macro header `KEY_STEP=9` (LE16), `KEY_IS_ROLL=11`, `KEY_IS_COMBO_MODE=12`, `KEY_ROLL_DELAY=13` (LE16); media `MEIDA_BYTE=9`, `MEIDA_DATA=10`, `MEIDA_UP_CLEAR=11`; FN `LAYER_NUM=9` | [Source by `KEY_ROW`/`KEY_COL`, `KEY_MEM` ignored](#programming-record-addressing-and-complete-page-readback); FN `layer_num` and media `index`/`data` [read back](#fn-media-and-hook-sub-commands) |
| `08 03` `PROG_CMD` (byte 2) | `PROG_SINGE_SET=1`, `PROG_SINGE_RESET=2`, `PROG_ALL_SET=3`, `PROG_ALL_RESET=4`, `PROG_ALL_DATA_START=5`, `PROG_ALL_DATA_GET=6`, `APPLY_TO_ALL=7`, `WASD_DKS_SET_ON=9`, `WASD_DKS_SNAP_SET_OFF=10`, `SNAP_TAB_SET_ON=11` | 1, 2, 9, 10 and 11 measured; 3–7 never sent |
| `key_mode_t` | `MOD=0`, `PROG=1` (macro), `MEDIA=2`, `FN=3`, `DKS=4`, `SNAP=5` | Matches the measured record mode bytes |
| `08 04` KEY_SEQ | `SEQ_INDEX`: `SEQ_CMD=2`, `ALL_PACK_CNT=3`, `CUR_PACK_NUM=5`, `LAST_PACK_STEP=7`, `KEY_COL=8`, `KEY_ROW=9`, `ALL_STEP=10`, `STEP_INTERVAL=12`, `STEP_TYPE=16`, `STEP_COL=17`, `STEP_ROW=18`, `STEP_MOUSE=17`, `STEP_STATUS=19` | Matches the [captured step frames](#macro-transfer-framing-and-layer-1-readback) |
| `08 31` MAG_CFG | `MAG_CFG_INDEX`: `MAG_CFG_CMD_TYPE=2`, `MAG_CFG_KEY_LAYER=3`, `MAG_CFG_KEY_ROW=4`, `MAG_CFG_KEY_COL=5`, `RT_ON=6`, `RT_HEAD_VALUE=7`, `RT_DOWN_VALUE=9`, `RT_UP_VALUE=11`, `FIX_DOWN_VALUE=13`, `FIX_UP_VALUE=15`, `FIX_DEAD_VALUE=17` (all values LE16) | [Byte 3 selects the target bank](#magnetic-bank-selection-byte-m3-writes-and-rt-off-restoration) |
| `08 <*_CRC>` | `CRC_INDEX`: `CRC_LAYER=2`, `CRC_VALUE=3` (four bytes) | The command id selects the table [saved](#persistence-and-save-commands); `CRC_LAYER` selects the token slot (0, 1, 2) that receives the value |
| `08 08` MT | `SendMTData`: `<cmd> <col> <row> <actived or ff> <mode> <a> <r> <g> <b>` at bytes 2–10 (cmd 1 = single, 7 = all-data start) | [Single write verified](#auxiliary-lighting-writes); table is column-major |
| `08 09` ME | `SendMEData`: `<cmd> 00 00 <col> <row> <locked> <mode> <follow> <custom> <r> <g> <b>` at bytes 2–13 | [Cmd 1 verified](#auxiliary-lighting-writes); column-major; receipt `00 c5 …` |
| `08 0b` MC | `08 0b 00 <mode> <speed1 LE16> <speed2 LE16> <custom> <r> <g> <b>` | [Verified for three modes](#auxiliary-lighting-writes) |
| `08 0d` CBK | `CBK_CFG_INDEX`: `CBK_CMD=2`, `CBK_NUM=3`, `CBK_KEY_ACTIVED=4`, `CBK_DATA=5`; `CBK_CMD`: `CBK_TRIG_SET=1`, `CBK_CMD_SET=2`, `CBK_RESET=3`, `CBK_IMPORT_START=4`, `CBK_IMPORT_GET=5`, `CBK_IMPORT_TRIG_SET=6`, `CBK_IMPORT_CMD_SET=7`, `CBK_CLEAR=8` | 1–3 [verified on slot 0](#first-occupied-combo-readback) |
| `08 0f` G24 | `G24_INDEX`: `G24_SPEED=2` | [Round trip verified](#wireless-airrate-round-trip) |
| `08 0c` KEY_LAYER | `KEY_LAYER_CONFIG_INDEX`: `KEY_LAYER=2`, `KEY_LAYER1_ACTIVE=3`, `LAYER_KEY_ROW=4`, `LAYER_KEY_COL=5` | Never sent |
| `08 30`, `08 33` | `MAG_CAL_CMD`: `MANUAL_CAL_START=1`, `MANUAL_CAL_END=2`, `MANUAL_CAL_CANCEL=3`, `MANUAL_CAL_RESET=4`; `MAG_MODEL_CMD`: `KEY_MODEL_SINGLE_SET=1`, `KEY_MODEL_ALL_SET=2` | Never sent; excluded |

### Wire structures

All are declared `sequential` with one-byte fields unless noted. Offsets are relative to the structure.

| Structure | Bytes | Layout |
| --- | ---: | --- |
| `full_key_prog_t` (pages `0x02`/`0x04`/`0x13`) | 4,808 | `u4 crc_value`, `u4 all_step`, `key_t key[5,15]`; record `(row, col)` starts at `8 + 64 × (row × 15 + col)` |
| `key_t` | 64 | `[0] mode` (`key_mode_t`), `[1] locked`, `[2..4) media_key_t {index, data}`, `[4..8) layer_key_t {layer_num, 3 pad}`, `[8..20) mod_key_t {type, key_row, key_col, ms_button, u2 ms_x, u2 ms_y, ms_wheel, mode, u2 interval}`, `[20..52) prog_key_t {u2 step, is_roll, is_combo, u2 roll_delay, 2 pad, 6 × u4 with obfuscated names}`, `[52..64) dks_key_t {type, key_row, key_col, ms_button, u2 ms_x, u2 ms_y, ms_wheel, 1 unnamed, u2 interval}` |
| `mag_cfg_t` (banks `0x19`–`0x1b`) | 4 + 1,050 | `u4 crc_value`, `mag_key_cfg_t key[5,15]`; the bank read starts at `key[0,0]`, so record `(row, col)` is at `14 × (row × 15 + col)` in the 1,052-byte image |
| `mag_key_cfg_t` | 14 | `rt_on`, pad, `u2 rt_head_value`, `u2 rt_down_value`, `u2 rt_up_value`, `u2 fix_down_value`, `u2 fix_up_value`, `u2 fix_dead_value` |
| `dev_cfg_t` (`DEV_INIT`) | 14 | `dev_mode`, `trans_mode`, `key_layer`, `pfm_mode`, `cbk_actived`, `is_win_lock`, `wireless_sleep`, `sleep_delay`, `fast_sleep`, `fast_sleep_delay`, `is_fn_alt_swap`, `mag_cfg_layer`, `fps_enhance`, one unnamed |
| `light_cfg_t` (page `0x11`) | 18 | `baohe_r/g/b`, `sw_bright`, `highlight`, `buttom_actived`, `top_actived`, `enter_actived`, `enter_unify`, `circle_actived`, `circle_bright`, `circle_sync`, `plate_sync_actived`, `monitor_actived`, `mt_breath_speed`, `mt_gradient_speed`, `me_argb_speed`, `me_spread_speed` |
| `mix_buttom` (page `0x06`) | 218 | `mode`, `mb_associate {mode}`, `mb_eq {mode, back_mode, u2 back_speed, u2 spec_style}`, then 21 × `mb_light {dir, pad, isCustomRGB, r, g, b, u2 speed1, u2 speed2}` in the order normally, breath, gradient, stream, star, roll, ripple, wind, wave, ladder, rain, cross, bump, wv, rotation, blink, donut, love, moba, fps, helix |
| `combo_key_t` (page `0x0d`) | 22 × 10 | `is_actived`, one unnamed, `trig1..5 (row, col)`, `cmd1..5 (row, col)` |
| `g24_config` (`G24_INIT`) | 8 host, 5 read | three pad bytes, `g24_speed`, `u4 addr`; the reply starts at `g24_speed` |
| `mix_enter_t` (page `0x08`) | 612 | `u4 crc`, `u2 pad`, `unifyMode`, `unifyCustomRGB`, `unifyR/G/B`, one unnamed, `me_key_t key[5,15]` with `me_key_t {locked, mode, is_follow, pad, is_custom_rgb, r, g, b}` |
| `mag_cal_t` (page `0x18`) | 450 host | `mag_cal_val_t cal_val[5,15]` with `{model, 1 unnamed, u2 min, u2 max}` |

The `full_key_prog_t` layout maps every historical projected Programming offset onto a field. With the 12-to-8 projection rule `full = 12 × floor(p / 8) + (p mod 8)`, projected `[220]`, `[222,223]`, `[225,226]` and `[262]` for key `(0,5)` are full `[328]` (`mode`), `[330,331]` (`media.index`, `media.data`), `[337,338]` (`mod.key_row`, `mod.key_col`) and `[390]` (`dks.interval`). `layer.layer_num` (`[332]`), `mod.mode` (`[345]`) and `dks.key_row`/`dks.key_col` (`[381,382]`) fall in bytes the projection omits. The apparent per-slot offsets of key 6 (projected `[264]`, `[269,270]`, `[273]` → full `[396]`, `[401,402]`, `[409]`) are the same fields 64 bytes later.

Default records on the measured pages (the state found at the start of the 2026-11-22 series, not the result of a factory reset) are: `mode 0`, `media {1, 0}`, `layer_num 0xff`, `mod {type 0, key_row r + 1, key_col c, …, mode 0}`, `prog {step 0, is_roll 0, is_combo 1, roll_delay 30, words 0}` and `dks {type 0, key_row r + 1, key_col c, …, interval 20}`. Rows inside `mod_key_t` and `dks_key_t` are one-based and columns zero-based. The default `dks` pair is the key itself except for W ↔ S, A ↔ D, Up ↔ Down and Left ↔ Right, which point at the opposite key, as in record `(1,2)` = `dks (3,2)` in [the starting baseline](#native-hardware-series-2026-11-22). The `dks` pair is what a DKS frame carries in `DES_ROW`/`DES_COL`: the key the DKS action emits, called the "trigger" in earlier sections.

### Device status frames

Device-to-host status frames have logical byte 0 `00`. **Receipt byte 1 is the CRC id of the active magnetic bank (`c9`/`ca`/`cb`) or the active Programming layer (`c1`/`c2`/`c8`), never of the bank or layer named in the frame.** A tally of every type-1/type-2 magnetic and KEY write in the native step logs of the 2026-11-22 series found: `08 31` with M1 active and target byte 0, 1 or 2 → `c9` (5, 4 and 6 frames); M2 active, target 1 → `ca` (3); M3 active, target 2 → `cb` (3); `08 03` with layer 1 active and `KEY_MEM` 0 or 1 → `c1` (17 and 3); layer 2 → `c2` (5); layer 3 → `c8` (5). Five `08 03 01` macro headers had no reply. The later bytes are sticky copies: a KEY receipt carries the last magnetic id at byte 3 (`00 c1 00 c9`), and `SAVE_END` carries the last KEY id at byte 5 and the last magnetic id at byte 7 (for example `00 fe 00 00 00 c8 …` after the `c2` and `c1` saves in `claude-j-macro2-…`); a `SAVE_END` in a session with no earlier write has neither. They do not mark unsaved changes. `LIGHT_CFG`, MB, MC and DEV writes produce no reply frame. The Studio transaction records receipts by class and never matches their bytes; the exact-shape matching described in older sections applied to the deleted writers.

| Shape | Observed after | Notes |
| --- | --- | --- |
| `00 <c9+bank> 00 …` with `ff` at byte 12, with `ff` at bytes 6/10/12, or with `ff` at byte 12 and tail `08 01 00 19 00` | `08 31 01` type-1 writes | Byte 1 is `c9`, `ca` or `cb` for the **active** magnetic bank, also when byte 3 targeted another bank. `00 cb` was first seen in the 2026-11-22 series. The three tails are the shapes the [former M1 writer matched](#physical-key-mapping-and-rapid-trigger-effect). |
| `00 <c1/c2/c8> 00 <00/c9/ca> …` with `ff` at bytes 8/12/14, or at byte 14 only | `08 03 01`/`08 03 02` records and the counter-strafe selectors | Byte 1 follows the active Programming layer (`KEY_M1/M2/M3_CRC`), independently of `KEY_MEM`. Byte 3 is the sticky last magnetic id. |
| `00 <c1/c2/c8> 00 … ff 00 <tail>` (`ff` at byte 14) | Final `08 04` pack of a macro | One frame per macro, not per step; the tail was `3d 08 00 00` once and zero in the later macros |
| `00 c5 <xx> 14 01 ff 01 ff ff 01 18 18 18 18 18 18 18 18 01 00` | `08 09` MixEnter writes | Byte 2 varied (`64`, `4c`, `5f`) |
| `00 fe 00 00 00 <00/c1/c2/c8> 00 <00/c9> 00 … ff 00` (`ff` at byte 18) | `*_CRC`, `08 f2`, `08 0d`, `08 0f`; also unsolicited before sequence replies | `SAVE_END` (`0xfe`). Bytes 5 and 7 are sticky values, not flags. |
| The same with `ff` also at bytes 12 and 16 (and a sticky `e2` at byte 10 once) | Every `SAVE_END` after the first Fn release of a power session, solicited or not, until the keyboard restarts | [Sticky flags](#a-fn-release-saves-dev-and-lighting); KEY receipts then carry `ff` at bytes 8, 12 and 14 |

### Stock outbound frame inventory

A static store-by-store listing of every send-queue byte store in the recovered bodies of all 1,389 J2W68 view-model methods ([static inventory](MMPanel_STATIC_ANALYSIS.md#stock-outbound-frame-inventory)) bounds what stock MMPanel can send to this keyboard. The `MASTER_CMD` values those methods build are exactly:

| Byte 1 | Built by stock J2W68 code |
| --- | --- |
| `00` | INIT reads |
| `02` | DEV |
| `03` | KEY: Mod/Fn/Media/DKS/Prog single set, single reset, the WASD/SNAP selectors, sub 5 import start |
| `04` | KEY_SEQ |
| `05` | MB, one worker per preset including EQ and Associate |
| `08` | MT single (sub 1); sub 7 all-data start |
| `09` | ME subs 1, 2, 5 and the general sender |
| `0b` | MC, one worker per mode |
| `0d` | CBK trigger, command, reset (3), import (4), clear (8) |
| `0f` | G24 |
| `11` | LIGHT_CFG |
| `30`, `33` | MAG_CAL, MAG_MODEL (excluded) |
| `31` | MAG_CFG: Fixed and Rapid senders, reset (2) |
| `cc`, `dd`, `de` | FACTORY_RESET, IAP_MODE, LAG_TEST (excluded) |
| `f2` | DRIVER_ED |
| `<*_CRC>` | Generic builder `08 <cmd> <layer> <LE32>` |

No J2W68 view model builds `KEY_LAYER` (`0c`), `MA`, `MB_EQ`, `ME_SEQ`, `BK`, the monitor and touch-bar commands, `ASSOCIATE_CMD`, `BAT`, `DRIVER_OP`, `FN_OP`/`FN_ED` or `PLAY_*`; `HOOK_OP`/`HOOK_ED` come from the shared `USBLib.UsbDevice`. The stock feature set for the SU68 is therefore bounded by these frames; a dictionary entry outside the list is not evidence of a reachable SU68 feature. This is static coverage of the recovered bodies, not proof that each branch is reachable in the UI.

## Native hardware series 2026-11-22

On `snowin`, with MMPanel closed, a native Windows harness (private, `artifacts/mmpanel/claude/`: `su68bridge.exe` with `lib.mjs` and `exp.mjs`) drove the wired SU68 `2233:0061` on firmware 1.5.7 over `MI_02`. Every experiment ran inside an address-filtered USBPcap capture (bus/address `2/2`). Before and after each step the harness took a **snapshot**: `DEV_INFO`, the startup prefix, all three magnetic banks with their tokens, and the complete pages `0x0f`, `0x11`, `0x06`, `0x07`, `0x08`, `0x09`, `0x0d`, `0x02`, `0x04` and `0x13` (12 data bytes from each nonfinal fragment). It compared each snapshot with the expected image and stopped on any other difference. Pages `0x00`, `0x18` and the sequence selectors are not part of the snapshot. Every capture directory under `captures/readback-preflight/` also holds `notes.json` (step log with the exact frames, replies, reply delays and byte diffs), `states.json` (complete images per step) and `hid-log.json` (every raw report with timestamps); the settings run kept only `trace.pcap`. They stay out of Git.

| Capture directory (`trace.pcap`) | SHA-256 prefix | Content |
| --- | --- | --- |
| `claude-baseline-20261122t185345z` | `d2269ab82428196f` | Starting snapshot, no writes |
| `claude-a-magnetic-20261122t190316z` | `74c9ec07005b05b5` | [Magnetic bank byte, M2/M3 writes and RT-off restoration](#magnetic-bank-selection-byte-m3-writes-and-rt-off-restoration) |
| `claude-b-programming-20261122t190432z` | `ec290b00b32c3b11` | [Programming addressing, layers 1–3, DKS](#programming-record-addressing-and-complete-page-readback) |
| `claude-c-settings-20261122t190551z` | `32d258775cd9f216` | [One-field `08 02` writes](#device-settings-writes); the final FPS Enhance write rebooted the keyboard |
| `claude-after-fps-reboot-20261122t190704z` | `a21634184b03b703` | Snapshot after that reboot |
| `claude-d-persist1-20261122t190819z` | `699ceac8b3529290` | [Persistence: staged edits, two `*_CRC` saves, reboot](#reboot-experiments) |
| `claude-d-persist2-stage-e2ff-20261122t191741z` | `f29c894ffcd1b765` | Restoration with `*_CRC`; lighting staged; `08 e2 ff`; reboot |
| `claude-d-persist2-stage-f2-20261122t191805z` | `0b7aa05cfed301b0` | Lighting staged; `08 f2`; reboot |
| `claude-d-persist2-restore-f2-20261122t191842z` | `8887ee1cda453313` | Lighting restored and unsaved M1/Programming edits; `08 f2`; reboot |
| `claude-d-persist2-none-none-20261122t191905z` | `8c87d6b5a3eb5140` | Reboot only; final image equals the starting baseline |
| `claude-e-lighting-20261122t192005z` | `54427b73df0d8f47` | [All 18 `LIGHT_CFG` bytes](#complete-light_cfg-and-per-preset-mb-fields); stopped at the first MB field check |
| `claude-restore-normal-20261122t192105z` | `c7610754fb9bad06` | Restored the Normal record left by the stopped run |
| `claude-e2-lighting-20261122t192143z` | `5e13c7e3e8524996` | All 21 non-EQ MB records and the EQ form |
| `claude-f-macro-20261122t192436z`, `…192518z`, `…192601z` | `5e6a620a02e50b0f`, `1edc8e9bd1f5059b`, `c3f3b732233c6745` | [Macro write, pre-save reads, save, reboot, reset](#macro-write-save-readback-and-clear-life-cycle) |
| `claude-baseline2-20261122t192736z` | `add50680d1aeaaa8` | Snapshot after the macro trial |
| `claude-g-combo-20261122t192759z` | `16d3894c097e3ee5` | [Combo slot 0 set and reset](#first-occupied-combo-readback) |
| `claude-h-misc-20261122t192832z` | `244ce6e78a451d20` | [AirRate round trip](#wireless-airrate-round-trip) and [one `MI_03` query](USB_HID_INVENTORY.md#verified-interface-traffic-on-the-wire) |
| `claude-j-macro2-20261122t193749z` | `1700f97b5cb4a9de` | [Macros on three layers](#macro-generality-on-three-layers), saves, reboot, resets |
| `claude-k-auxlight-20261122t194020z` | `01ba7413ae2f4aba` | [MixCircle, MixTop and MixEnter writes](#auxiliary-lighting-writes) |
| `claude-baseline3-20261122t194138z` | `26d97d8f2a65be98` | Current reference snapshot |
| `claude-l-persist3-phase1-20261122t194150z`, `…-phase2-…194211z`, `…-none-…194229z`, `…-none-…194249z` | `69679e45dc3d7d08`, `c15c7c81e7abd23f`, `890b4e300aa58069`, `c0a76186480329be` | [Saving MC, MT, ME and Combo](#save-command-summary) |
| `claude-m-subcommands-20261122t194424z` | `e91a8161c5a821a9` | [Magnetic single reset, FN, media, `HOOK_OP`/`HOOK_ED`](#fn-media-and-hook-sub-commands) |
| `claude-n-evidence-20261122t195244z` | `7f0df0d732ad3d8a` | One-field `08 02` writes repeated with complete logs; zero-step sequence reads; pages `0x18`/`0x00` and EQ |
| `claude-o-persist4-stage-20261122t195357z`, `…-restore-…195651z`, `…195707z`, `…195729z` | `23d2ff428ae19a8e`, `e551c9960767498b`, `60a113339e364d28`, `f7cd2bc2982d06f8` | [Token slots, new tokens, self-saving CBK/G24, no deferred save](#token-slots-and-new-tokens) |
| `claude-q-virtual-probe-20261122t200019z`, `…200052z` | `38b6632f717d6882`, `532677007a9b0d1c` | [Threshold-only actuation probe](#physical-key-mapping-and-rapid-trigger-effect) |
| `claude-t-counter-20261122t213616z`, `…213636z` | `0cf3652a3e04941b`, `ac8bd962d3e23419` | [Complete counter-strafe transition matrix](#the-counter-strafe-modes-are-bare-selector-frames) |
| `claude-u-stock-stage-…`, `…-compat-…`, `…-compat2-…`, `…-compat3-…`, `…-restore-…`, `…-control-…` | see [stock MMPanel after a Studio save](#stock-mmpanel-after-a-studio-save) | Stock 5.4.1.0 entering the SU68 page after a new-token save |
| `claude-s-tokens-set-*`/`…-restore-*` (with `…-afterrestart-…` reads) | see [token slots](#token-slots-and-new-tokens) | New tokens on KEY and MixEnter saves |
| `claude-studio-*` | see [Studio hardware rounds](#studio-hardware-rounds) | Studio in Ego Browser on the real keyboard, with native `…-verify-…` and `…-afterrestart-…` reads |
| `claude-r-restart-stage-…`/`claude-r-restart-check-…` (14 directories, 20:01–20:06Z) | see [host-side restart](#host-side-restart-experiments) | DEV, HOOK and magnetic saves across a host-side device restart |
| `claude-phys-*`, `claude-fn-save-*`, `claude-coord-*` and their `claude-r-restart-check-…` reads (2026-11-23, 04:50–05:14Z) | see [operator sessions](#operator-physical-sessions-2026-11-23) | Macro toggles, Combo, Win lock, Fn/Alt swap, magnetic coordinates and thresholds, stale-record macro rewrite, [Fn-release save](#a-fn-release-saves-dev-and-lighting), [real cable unplug](#real-cable-unplug) |
| `claude-w-limits-20261123t053348z`, `claude-w-limits-save-20261123t053457z`, `…-save-20261123t053552z` | `2cb4a8bf1f4e44e5`, `22870f46b0ecb2e4`, `a2365f1b781e3118` | [16-step macro, sequence reads around a save, Combo slot 9](#macro-limits-and-sequence-reads-around-a-save) |

The starting baseline was active M1, Programming 1, custom Normal at raw brightness 64 (`0x11` = `ffffff40000101010000400000010a070850`), all three magnetic banks byte-identical (every record `(0,50,30,30,180,30,0)`) with the same reported token, no macro, and ten empty Combo slots. Its `DEV_INIT` was `050000010100010a013700000100`. Its `G24_INIT` started with `01` (`01 09 cd 20 ab`), not the `04` of the [earlier stock image](#auxiliary-lighting-pages); no capture in this series attributes that earlier change. "Factory" in the harness logs means this state as found; it was not produced by `FACTORY_RESET`. Its calibration page `0x18` (450 bytes, 75 × `mag_cal_val_t`) held `00 00 fc 08 c4 09` in every record (model 0, min 2300, max 2500), and page `0x00` returned `08 00 00 01`. The current reference is `claude-baseline3-…`: the starting baseline plus the six stale RAM-address words (see [macro life cycle](#macro-write-save-readback-and-clear-life-cycle)) in five records, layer-1 `(0,5)`, `(0,6)`, `(2,1)`, layer-2 `(0,5)` and layer-3 `(0,5)`. Every later step was checked against it. Since the [stale-record macro rewrite](#macro-rewrite-onto-a-record-with-stale-words) of 2026-11-23 the device's reference state is `claude-after-stale`: `claude-baseline3-…` with five different stale words in layer-1 record `(0,6)`, all tokens original. The operator's [calibration](#magnetic-thresholds-and-physical-coordinates) later that day left this snapshot unchanged but replaced the default page `0x18` with per-key values. The [16-step native runs](#macro-limits-and-sequence-reads-around-a-save) and the Studio macro rounds each left new stale words in the record they used (layer-1 `(1,5)` and `(0,7)`, layer-2 `(0,5)`); after the [Studio rounds](#studio-hardware-rounds) the reference is `claude-after-macro-studio2`, with all tokens original.

## Operator physical sessions 2026-11-23

On `snowin`, with MMPanel closed, the native harness staged each fixture while the operator pressed keys on cue. Each session started from `claude-baseline3-…` (complete state identical) unless stated, was captured with USBPcap, and ended with a native comparison of the complete state. Keyboard input was recorded on endpoint `0x82` (16-byte NKRO reports); all times below come from those reports.

| Capture `trace.pcap` directory | SHA-256 prefix | Content |
| --- | --- | --- |
| `claude-phys-macro-20261123t045023z` | `6b9c3899ee1e4361` | [Macro toggles](#macro-toggle-playback) |
| `claude-phys-combo-20261123t045306z` | `6d76dabe0d395855` | [Combo slot 0](#combo-slot-playback) |
| `claude-phys-settings-20261123t045511z`, `…-restore-20261123t045759z` | `5a36c47ca8de1d6f`, `b8a1f714d41d939f` | [Win lock and Fn/Alt swap](#win-lock-and-fnalt-swap); first [Fn-release save](#a-fn-release-saves-dev-and-lighting) and its restoration |
| `claude-fn-save-stage-20261123t045906z`, `claude-r-restart-check-20261123t045959z` | `233f2485dca62d8b`, `2949b75e96d3eb51` | Fn-release save with four unsaved families, then a host-side restart |
| `claude-fn-save-idle-20261123t050022z` | `2dfdeec67b40f6cd` | Fn release with nothing unsaved |
| `claude-phys-mapping-20261123t050126z` | `195c00ebe0ee6719` | [Thresholds on ten M1 keys, four layer-1 remaps](#magnetic-thresholds-and-physical-coordinates) |
| `claude-coord-20261123t050404z`, `claude-coord-half-20261123t050641z`, `claude-coord-light-20261123t050833z` | `36106662c4080e7a`, `16ce86afb290649d`, `1fe1ef3340d75528` | Full, half and light presses on A/S/D/F |
| `claude-phys-stale-20261123t051129z` | `1969bf74ebaa8d5c` | [Macro onto a record with stale words](#macro-rewrite-onto-a-record-with-stale-words) |
| `claude-fn-save-stage-20261123t051247z`, `claude-r-restart-check-20261123t051340z` | `f8b06dd70fb50174`, `c3d16159a5932f13` | [Real cable unplug](#real-cable-unplug) |
| `claude-cal-after-20261123t051826z` | `994141cf54577e68` | Page `0x18` after the operator's [calibration in stock MMPanel](#magnetic-thresholds-and-physical-coordinates) |
| `claude-coord-cal-20261123t051900z` | `31bb468984f672f9` | Half and full presses with raised thresholds after calibration |
| `claude-coord-grade-20261123t052604z` | `4c51146a53fb096d` | Graded thresholds 100–400 on J/K/L/`;` after calibration |

### Macro toggle playback

Three unsaved layer-1 macros used the same four steps, `X↓ (50) X↑ (150) Y↓ (300) Y↑ (100)`, and header delay (`roll_delay`, header bytes 13–14) 30; only the toggles differed (`claude-phys-macro-…`). **The step interval is the delay before that step**, matching the vendor tooltip `按键前摇` ([static](MMPanel_STATIC_ANALYSIS.md#macro-toggle-serialization)): the measured gaps were 160, 321 and 107 ms for 150, 300 and 100, about ×1.07 on every key.

| `is_roll`, `is_combo` | Key, steps | Observed playback |
| --- | --- | --- |
| `0`, `0` | key 0, T/Y | A tap and a hold of about 2 s each play the sequence exactly once; the release does nothing. |
| `1`, `0` | key 9, E/R | A tap plays it once. While the key is held, the whole sequence repeats (three runs in the hold) with a gap of 33 ms between runs, about the header delay 30; the run in progress completes after the release. |
| `0`, `1` | key 8, Q/W | All down steps fire at once on the press (Q and W in the same report; their intervals are ignored) and stay held while the key is held. The up steps run on the release with their intervals (Q↑ about 150 ms after the release, W↑ 107 ms later). Tap: Q↑ 364 ms after the press; hold: Q↑ 1638 ms after it. |

So `is_roll` is "repeat while held", with `roll_delay` as the gap between repetitions, and `is_combo` ("同步触发", "hold while pressed") is a press-and-hold chord. This explains the [earlier A/C fixture](#macro-playback-observations-and-repeat-limits) (`is_combo 1`): both keys down together and held. The resets left the usual stale words (RAM only); two `fps_enhance` reboots followed, and the final state was identical to the starting one.

### Combo slot playback

`claude-phys-combo-…` set slot 0 to trigger Z+X `(4,1),(4,2)` → command G `(3,5)`, the [native slot-0 fixture](#first-occupied-combo-readback). **The trigger keys are not withheld:** the first report already holds X and Z; the next report, in the same millisecond, holds G with X and Z released. G stays held while both triggers are held (Windows autorepeat produced a run of `g`). When the chord breaks, G is released and the trigger key still down is re-emitted as a one-report tap: Z 87 ms later after a quick tap, X after a 2 s hold. Z and X pressed separately are ordinary keys. Typed text: `xzgz` (tap), `zxggg…gx` (hold), `zx` (separate presses). `CBK_RESET` restored the slot; final state identical.

### Win lock and Fn/Alt swap

In `claude-phys-settings-…`, with `is_win_lock 1` the Win key produced an empty keyboard report: the GUI bit is suppressed. **`is_fn_alt_swap 1` had no visible effect on single taps:** LAlt still reported LALT and RAlt RALT, and Fn reported an empty keyboard report plus zero reports on endpoint `0x81` report IDs 2 and 3. In the second operator session (`claude-phys2-20261123t065213z`, `eec5e3232aeaf672`) it had no effect in combinations either: RAlt + `=` reported RAlt + `=`, and Fn + `=` reported F12 (the normal Fn layer). On a wired Windows host the swap has no observable effect. The Fn tap in the first session saved DEV ([below](#a-fn-release-saves-dev-and-lighting)).

### Magnetic thresholds and physical coordinates

The keyboard had never been calibrated before these sessions: page `0x18` held the default `00 00 fc 08 c4 09` (model 0, min 2300, max 2500, a 200-count range) in all 75 records. The first four items below, and every earlier threshold trial in this file, ran with that default range; the last three items ran after the operator's calibration.

- **Uncalibrated, thresholds far above the default did not disable a key.** In `claude-phys-mapping-…`, `fix_down` 1200 with RT off on ten M1 positions (Esc, `=`, Tab, `\`, S, Enter, LShift, ↑, Space, →) suppressed none of them on full presses. In `claude-coord-…`, A and S at 800 and D at 1200 (the same record bytes as the [old A trial](#physical-key-mapping-and-rapid-trigger-effect)) still actuated on full presses, before and after an M1 → M2 → M1 re-activation.
- **Half presses** (`claude-coord-half-…`, S and D at 300 against A and F at 180) all reported; the operator's press depth was not controlled closely enough to separate them.
- **Light touches** (`claude-coord-light-…`, RAM only): with S and D at `fix_down` 20 and A and F at 180, very light touches registered S 3/3, D 2/3, A 0/3 and F 1/3. So **an unsaved type-1 edit takes effect immediately**, a lower `fix_down` actuates earlier, and M1 `(2,2)` is physical S and `(2,3)` physical D. The harness then saved M1 with the original token, restored the records and saved again; `claude-coord-light-afterrestart` was identical to the starting state.
- **Layer-1 remaps** P → M, `;` → N, `/` → B and RCtrl → V all worked, which confirms the KEY source coordinates `(1,10)`, `(2,10)`, `(3,10)` and `(4,11)` physically.
- **Calibration by the operator in stock MMPanel** (about 05:17Z; Studio and the harness never send a calibration command). The standard snapshot afterwards (`claude-after-calibration`) was identical to `claude-after-stale`: calibration changed no table of the snapshot set and no token. Page `0x18` (`claude-cal-after-20261123t051826z`, `994141cf54577e68`) changed to per-key values with model 1, min 1332–1931 and max 2545–2916 (a span of about 1000–1250 counts). **Exactly seven records stayed `00 00 00 00 00 00`: `(2,12)`, `(3,11)`, `(4,3)`, `(4,4)`, `(4,6)`, `(4,7)`, `(4,8)`**, the seven unbound positions of the stock layout. So the 68 populated magnetic coordinates are physically the 68 stock positions; which key is which among them is confirmed only for A, S and D and by the label order.
- **Thresholds after calibration** (`claude-coord-cal-20261123t051900z`, `31bb468984f672f9`; RT off, S `fix_down` 300, D 1200, A and F 180). Half presses: A 3/3, S 3/3, D 0/3, F 3/3. Full presses: 3/3 on every key. **With calibration a value beyond the travel actuates only at bottom-out: it is clamped, not a way to disable a key.** The uncalibrated "800/1200 does not suppress" results above are an artefact of the 200-count default range. The records were restored; final state identical.
- **Graded thresholds after calibration** (`claude-coord-grade-20261123t052604z`, `4c51146a53fb096d`; M1, RAM only, RT off): J `(2,7)` 100, K `(2,8)` 200, L `(2,9)` 300 and `;` `(2,10)` 400, each pressed three times at three depths and counted from the keyboard reports. Light presses (about a quarter of the travel): J 3, K 3, L 1, `;` 1. Half presses: 3 on every key. Full presses: 3 on every key. Actuation is monotonic in the stored value and fits the stock display scale of **0.005 mm per raw unit** ([`CZTextValueJWConverter`, raw ÷ 200](MMPanel_STATIC_ANALYSIS.md#j2w68-magnetic-settings)): 100/200/300/400 = 0.5/1.0/1.5/2.0 mm, the default 180 = 0.9 mm, 20 = 0.1 mm (the hair trigger of the light-touch test), and 1200 = 6.0 mm, beyond the travel, so bottom-out only. A scale of 0.01 mm per unit does not fit: 400 would then be 4.0 mm and should not actuate on a half press while 1200 still blocks one. The press depths were by hand, so this corroborates the stock scale; it is not a calibration of the unit. Restored; final state identical.

### Macro rewrite onto a record with stale words

`claude-phys-stale-…` wrote a two-step macro onto layer-1 key `(0,6)`, whose record still held [stale RAM-address words](#macro-write-save-readback-and-clear-life-cycle). The keyboard did not hang. The firmware replaced the record's six words with new addresses (`0x20003568` … `0x200035b8`), and `08 c1 00 af 12 a4 3c` was answered by `SAVE_END` after 614 ms. In the sequence read `0x03` the first reply was stale buffer content (the token bytes); the second and third carried the real steps `14001e00 00000101 02020000 0100`. Physical key `(0,6)` typed `q` (Q↓, then Q↑ 31 ms later). The macro and its steps survived a DEV reboot. A reset, a save and another reboot left only five words different from `claude-baseline3-…`: page `0x02` `[424]` `58 → 50`, `[428]` `68 → 60`, `[432]` `78 → 70`, `[436]` `88 → 80`, `[440]` `98 → 90` (snapshot `claude-after-stale`). The words stay inert; this is now the device's reference state, with all tokens original.

## Persistence and save commands

Edit reports change the working configuration, and readback shows the change at once. A separate command stores a page in nonvolatile memory; without it the edit is lost when the firmware restarts. The one exception found is the keyboard itself: [every Fn release](#a-fn-release-saves-dev-and-lighting) performs the `08 f2` save of DEV and lighting without any host frame. The commands below were each answered by a `SAVE_END` status frame (`00 fe …`) after a delay that depends on the page, while the edit reports themselves return a receipt within about 1 ms.

### Offline capture timeline

A timestamp-ordered replay of the archived captures (170 SHA-256-distinct classic pcap files under `captures/` and `artifacts/`, including this series) lists every complete M1 image and every `08 c9`/`08 e2`/`08 f2` submission. The last captured `08 c9 00` before the [USB reconnect trial](#completed-m1-write-did-not-survive-usb-reconnection) is stock frame 713/715 of `m1-rt-press-release-stock-apply.pcap` (`08 c9 00 f4 16 c5 da`, 2026-11-21 18:28:33Z). The RAM M1 image at that moment, read at requests 921 and 1827, has SHA-256 prefix `da14d8f439697343`. The later reads restored M1 to `8f7d5fc72856705f` and kept it there; `08 e2 ff` at `settings-stock-navigation.pcap` frame 701 (18:39:08Z) and `stock-macro-save-20261122-1306.pcap` frame 729 (04:09:20Z), and `08 e2 00` at frame 707 of the latter (04:09:00Z), were sent while RAM held that image. The first read after the reconnect (2026-11-22 05:42:27Z, `strict-retention-reconnected-20261122-144222.pcap` request 203) returned `da14d8f439697343` again. The flash image therefore equals RAM at the last `08 c9` save, not at a later `08 e2 ff`. This bounds the captured traffic only: uncaptured sessions between those times cannot be excluded by the archive.

Stock `*_CRC` submissions are answered by `00 fe …` after about 175 ms (magnetic) or 615 ms (Programming); the same delays recur in the hardware experiments below.

### Reboot experiments

Changing `dev_cfg_t.fps_enhance` (`08 02` byte 14, `DYN_SCAN`) in an otherwise unchanged `08 02` frame makes the keyboard leave the bus 178–192 ms later and re-enumerate; the harness reopened it after 1,682–1,697 ms. Afterwards only `DEV_INIT[12]` differs from the preceding RAM image, so the firmware saved the DEV configuration and rebooted. This was first seen at frame 101405 of `claude-c-settings-…` and is used below as a software reboot. A reboot is not a power removal, but it reloads every page from nonvolatile storage: each unsaved edit below reverted.

| Capture | Staged before the reboot | Save command and reply | After the reboot |
| --- | --- | --- | --- |
| `claude-d-persist1-…` | M1 Space `fix_down` 180→190; M2 Space the same; Programming-1 A `(2,1)` → B; Programming-2 A → B; `0x11[3]` brightness 64→128; Normal RGB `c5 00 ff` → `00 ff 00` | `08 ca 00 f0 71 80 2f` (existing M2 token) → `00 fe 00 00 00 00 00 c9 … ff 00` at 173 ms; `08 c2 01 3a 30 56 8d` (existing layer-2 token) → `00 fe 00 00 00 c2 00 c9 … ff 00` at 613 ms | M2 and `0x04` edits kept; M1, `0x02`, `0x11` and `0x06` edits reverted |
| `claude-d-persist2-stage-e2ff-…` | M2 and `0x04` restored to the baseline and saved with the same two commands (167 ms, 623 ms); brightness and Normal colour staged again | `08 e2 ff` → no reply | M2/`0x04` restorations kept; lighting reverted |
| `claude-d-persist2-stage-f2-…` | Brightness and Normal colour staged | `08 f2` → `00 fe 00 00 … ff 00` at 368 ms | `0x11` and `0x06` edits kept |
| `claude-d-persist2-restore-f2-…` | Lighting restored; M1 Space and Programming-1 A → B staged without a save | `08 f2` → `00 fe 00 00 00 c1 00 c9 … ff 00` at 375 ms | Lighting restoration kept; M1 and `0x02` edits reverted |
| `claude-d-persist2-none-none-…` | Nothing | None | Complete image equal to the starting baseline byte for byte |

The [macro trial](#macro-write-save-readback-and-clear-life-cycle) adds `08 c1 00 af 12 a4 3c` (existing layer-1 token) → `00 fe 00 00 00 c1 00 … ff 00` at 613–618 ms; the saved macro and its later reset both survived reboots.

### Save command summary

| Command | Saves | Evidence |
| --- | --- | --- |
| `08 c1 00 <token>` `KEY_M1_CRC` | Page `0x02` | Macro saves and resets survived reboots (`claude-f-macro-…`, `claude-j-macro2-…`) |
| `08 c2 01 <token>` `KEY_M2_CRC` | Page `0x04` | Remap, macro and their single resets survived reboots |
| `08 c8 02 <token>` `KEY_M3_CRC` | Page `0x13` | Layer-3 macro and its reset survived reboots (`claude-j-macro2-…`); the stock-saved DKS assignment [survived a power cycle](#a-dks-record-on-the-same-page-family) |
| `08 c9 00 <token>` `MAG_CFG_M1_CRC` | M1 bank | M1 edit and its restoration survived host-side restarts (`claude-r-restart-…`); offline timeline above |
| `08 ca 01 <token>` `MAG_CFG_M2_CRC` | M2 bank | M2 edit and its restoration survived reboots (sent as `ca 00` in `claude-d-…`, which wrote the token into M1's slot) |
| `08 cb 02 <token>` `MAG_CFG_M3_CRC` | M3 bank | M3 edit and its restoration survived host-side restarts |
| `08 c5 00 <token>` `ME_CRC` | MixEnter (`0x08`) | ME edit and its restoration survived reboots (`claude-l-persist3-…`, `SAVE_END` after 338–340 ms); an ME edit followed only by `08 f2` reverted |
| `08 f2` `DRIVER_ED` | `LIGHT_CFG` (`0x11`), MB (`0x06`), MT (`0x07`), MC (`0x09`) and `DEV_INIT` | Each edit and its restoration survived a reboot or host-side restart (`SAVE_END` after 197–391 ms). It did **not** save a pending M1 type-1 edit, Programming-1 remap or MixEnter edit. |
| Fn key release on the keyboard (no host frame) | `DEV_INIT` and `LIGHT_CFG`; presumably MB, MC and MT as well (not tested) | Unsolicited `SAVE_END` about 200 ms after every Fn release; DEV and `0x11` edits kept, M1 and `0x02` edits reverted after a restart ([Fn-release save](#a-fn-release-saves-dev-and-lighting)) |
| `08 e2 ff` (`HOOK_ED` with tag `ff`) | Nothing | No reply; pending lighting reverted |
| `08 e1` / `08 e2` (`HOOK_OP`/`HOOK_ED`, byte 2 zero) | Nothing | No reply and no change in any image; a wrapped remap reverted on restart |
| `08 02` with a changed `fps_enhance` | `DEV_INIT`, then reboots | `DEV_INIT[12]` kept. Any other plain `08 02` write is not saved. |
| `08 0d` CBK, `08 0f` G24 | Their own page (self-saving) | Each answered by `00 fe 00 … ff 00` after 168–181 ms; a Combo slot and `G24_SET 4` survived a reboot without any other save, and their restorations did as well (`claude-o-persist4-…`, `claude-l-persist3-…`) |

### Token slots and new tokens

The token bytes (`CRC_VALUE`) are chosen by the host and stored as sent: the `*_CRC` frame carries them in the same order as the page header and the token read reply. Stock MMPanel computes the magnetic tokens over its own cache files ([reproduced byte for byte](MMPanel_STATIC_ANALYSIS.md#j2w68-magnetic-cache-tokens)) and compares the read token with its cache at startup. The device does not compute or check them against the page content.

**`CRC_LAYER` (byte 2) selects the token slot, by index 0–2, independently of the command id; the command id selects which table is written to flash.** In `claude-o-persist4-stage-…`, `08 ca 00 11 22 33 44` with M1 active changed M1's reported token (in RAM) to `11 22 33 44`, left M2's token alone and did not save M1: after the reboot M1's token and its unsaved edit were back. In `claude-o-persist4-restore-…195651z`, `08 ca 01 55 66 77 88` changed M2's token and the new token survived the reboot; `08 ca 01 f0 71 80 2f` restored it, also across a reboot (`…195707z`, `…195729z`). A token different from the stored one is therefore accepted and persisted, so a client can deliberately invalidate the vendor app's host cache by saving with a new token.

The same holds for the KEY and MixEnter families (`claude-s-tokens-*`, 20:47–20:53Z, one step per capture, a host-side restart and a full read after each). `08 c1 00 11 22 33 44` (`SAVE_END` after 615 ms; `…set-l1-20261122t204656z`, `7fc0e8cd8f58e98c`) changed only page `0x02` bytes 0–3 to `11 22 33 44`. With layer 2 selected by a plain `08 02` (no reply frame), `08 c2 01 a1 b2 c3 d4` (612 ms; `…set-l2-20261122t204916z`, `77b008be78777b60`) set page `0x04` bytes 0–3; with layer 3, `08 c8 02 55 66 77 88` (612 ms; `…set-l3-20261122t204743z`, `3e079dd7110e29b9`) set page `0x13` bytes 0–3; `08 c5 00 99 aa bb cc` (337 ms; `…set-me-20261122t204826z`, `7fa8c798c7e5ea0c`) set page `0x08` bytes 0–3. Each new token survived the restart, while the unsaved layer selection did not. The `…restore-*` steps sent the original tokens (`af 12 a4 3c`, `3a 30 56 8d`, `3a 30 56 8d`, `c1 6f 02 ef`), and each following restart returned `claude-baseline3-…` exactly. Every `*_CRC` family therefore stores an arbitrary host token in bytes 0–3 of its own page (wire order equals page order) and keeps it across a restart.

This explains two archived observations: the earlier `08 ca 00` after an M2 edit (stock, and `claude-d-persist1-…`) saved M2 while writing its token into M1's slot, and the [page `0x02` token change after a layer-3 save](#layer-3-remap-readback-on-page-0x13) came from stock `08 c8 00 …`, which saves layer 3 but writes the layer-1 slot. A save should use the matching pair: `c1 00`, `c2 01`, `c8 02`, `c9 00`, `ca 01`, `cb 02`, the forms stock uses in its startup sync.

### Stock MMPanel after a Studio save

`claude-u-stock-stage-20261122t213832z` (`6f54b1589b708129`) staged natively the exact frames Studio sends: M3 Space fixed press 190 and `08 cb 02 84 99 f3 ff` (Studio's CRC-32 token), answered by `SAVE_END` after 171 ms. The app's roaming data was backed up first. Stock MMPanel 5.4.1.0 was then started through the `mmpanel-uac` task. In `claude-u-stock-compat-20261122t213854z` (`4cde5598b0675e98`) and `…compat2-20261122t214019z` (`0b24fbca586464a6`) the SU68 page was not entered: the only settings-interface OUTs were `10` (`DEV_INFO`), `01` and `02` (`FAST_CONN`, reply `02 00 00 00 01 02 0f 01`), plus `HAND`. A UI Automation Invoke on the SU68 tile did nothing; a real mouse click was needed to enter the page.

| Run (SHA-256 prefix) | `08 00 xx` reads in order | Other outbound frames | Keyboard afterwards (native read) |
| --- | --- | --- | --- |
| `claude-u-stock-compat3-20261122t214158z` (`e152a1e34fd20c02`), M3 token differs from the cache | `00 0f 01 11 18 c7 c8 c9 1b c1 c2 c6 0d 06 09 07 c5 fe` | `10`, `01`, `02`; `08 cb 02 d1 53 20 77` → `00 fe 00 00 00 c8 00 c9 … ff` (180 ms) | M3[918] still `be`; M3 token `d1 53 20 77` (`claude-u-stock-after-…`) |
| `claude-u-stock-control-20261122t214402z` (`6dcaa7df4c1a36cb`), original tokens restored | `00 0f 01 11 18 c7 c8 c9 c1 c2 c6 0d 06 09 07 c5 fe` | `10`, `01`, `02` | Equal to `claude-baseline3-…` (`claude-u-stock-control-after-…`) |

On entering the SU68 page, stock reads the three magnetic tokens (`c7 c8 c9`), the three KEY tokens (`c1 c2 c6`) and the MixEnter token (`c5`), and downloads only a table whose token differs from the checksum of its cache file: here bank `0x1b` (M3). It then stores its own checksum as the token with the matching save pair (`08 cb 02`). It wrote no table content, so the Studio-saved value survived. According to the session digest, only `MAG_CFG_M3.bin` changed in the host cache. With matching tokens it downloaded no bank and sent no write, so it shows its cached values.

Consequences:

- A save with a new token is what makes MMPanel pick up Studio's changes.
- RAM-only Studio edits (token unchanged) are invisible to MMPanel until they are saved.
- After MMPanel has run, the token is MMPanel's checksum again, not Studio's CRC-32.

Restoration: native `08 31 01 02 04 05 … b4 …` and `08 cb 02 f0 71 80 2f` (`claude-u-stock-restore-20261122t214333z`, `59223423aefda9bf`), `MAG_CFG_M3.bin` copied back from the backup, and a host-side restart. The control run then confirmed that keyboard and cache agree. This is the live counterpart of the [static cache-token comparison](MMPanel_STATIC_ANALYSIS.md#j2w68-magnetic-cache-tokens).

### Host-side restart experiments

Because the `fps_enhance` reboot itself saves DEV, the later runs also used a host-side restart of the SU68 composite device instance (`pnputil /restart-device`; no frame is sent to the keyboard). Each `claude-r-restart-stage-…` capture staged changes and each following `claude-r-restart-check-…` capture read the complete state after the restart:

| Stage (SHA-256 prefix) | Staged | Check after the restart (SHA-256 prefix) |
| --- | --- | --- |
| `…stage-20261122t200130z` (`3c57a5715277a0a1`) | Unsaved `0x11[3]` `40 → 41` and a plain `08 02` with `is_win_lock` 1 | `…check-…200148z` (`11d6910e60310071`): both back; equal to `claude-baseline3-…` |
| `…stage-dev-f2-…200230z` (`6ff2fd4d1276bc62`) | `is_win_lock` 1, then `08 f2` (`SAVE_END` after 197 ms) | `…check-…200247z` (`9d721f7fbe90108a`): `DEV_INIT[5] = 01` kept; the original frame plus `08 f2` restored it, confirmed after another restart (`…200306z`, `0001a553f6facbaf`) |
| `…stage-hook-…200317z` (`e0d8da3741135ffa`) | `08 e1`, Programming-1 remap A → B, `08 e2` (no `*_CRC`) | `…check-…200337z` (`068e0760691c29ca`): reverted |
| `…stage-hook-end-…200406z` (`37de76d0dfbb24f0`) | Bare remap, then `08 e2` | `…check-…200426z` (`5ff4da6d079609a9`): reverted |
| `…stage-mag-…200513z` (`5e6b66b73a26fba9`) | M1 Space `fix_down` 190 + `08 c9 00 <token>` (174 ms); M3 Space (inactive) `fix_down` 190 + `08 cb 02 <token>` (169 ms) | `…check-…200531z` (`0de3cc061c3662f5`): both kept; restored the same way, confirmed after another restart (`…200550z`, `890e852eb2718e54`) |

So any USB re-enumeration loses unsaved settings (a [real cable unplug](#real-cable-unplug) behaves the same); **plain `08 02` writes are not persistent and `08 f2` saves DEV**, and so does [any Fn release](#a-fn-release-saves-dev-and-lighting); the `08 e1`/`08 e2` wrapper saves nothing. In `claude-o-persist4-stage-…` an unsaved `LIGHT_CFG` change, an unsaved M1 type-1 edit and an unsaved Programming-1 remap carrying `KEY_MEM = 1` were left untouched for 120 s and all reverted on reboot: there is no deferred save, and `KEY_MEM` is not a commit flag. The same run set a Combo slot and `G24_SET 4` with no `08 f2`; both survived the reboot, and `CBK_RESET` and `G24_SET 1` restored them, also across a reboot.

**Consequences.** An edit is stored only by its table's save command, or, for DEV and lighting, by a Fn release on the keyboard; a reboot, a host-side restart, a USB reconnect or a cable unplug discards anything unsaved. Studio therefore keeps writes and saves separate: a write is RAM-only, and an explicit [save action](#studio-verified-writes-and-saves) sends the matching command. DEV and lighting writes stay RAM-only only until the next Fn release. The earlier Studio writers sent no save, and their M1 edit [reverted after a USB reconnect](#completed-m1-write-did-not-survive-usb-reconnection). The `08 e1`/`08 e2` bookends that the deleted remap writer sent save nothing; the current KEY frames are bare. The earlier report that an `e1`/`e2`-wrapped DKS write [survived an unplug](#the-dks-record-verified-end-to-end) was not reproduced by the controlled runs above and is superseded; a Fn release does not explain it either, because it does not save Programming layers. The stock exit sequence `08 c1 00 … / 08 c8 02 … / 08 f2 / 08 e2 ff` and the `08 f2` navigation unload fit the model: the `*_CRC` reports and `08 f2` save, and `08 e2 ff` does not.

### A Fn release saves DEV and lighting

During the [Fn/Alt swap check](#win-lock-and-fnalt-swap), about 200 ms after the Fn key was released, the keyboard sent an unsolicited `SAVE_END` on `MI_02` (`00fe00000000000000000000ff000000ff00ff00`) although the host had sent no frame. After a host-side restart `DEV_INIT` still had `[5]` (`is_win_lock`) = 1 and `[10]` (`is_fn_alt_swap`) = 1 (`claude-phys-settings-afterrestart`). They were restored with `08 02 <original DEV_INIT>` + `08 f2` and a restart (`claude-phys-settings-restored`, identical to the starting state).

- `claude-fn-save-stage-20261123t045906z` (`233f2485dca62d8b`) left four families unsaved: `LIGHT_CFG` `sw_bright` 0x41, DEV `is_win_lock` 1, M1 Space `fix_down` 190 and a layer-1 remap. One Fn tap produced `SAVE_END` `00fe000000c100c9…ff000000ff00ff00`. After the restart (`claude-r-restart-check-20261123t045959z`, `2949b75e96d3eb51`) DEV and `0x11` kept their edits, while M1 and `0x02` had reverted. **A Fn release is an implicit `08 f2`** (DEV and the lighting group). It does not save magnetic banks or Programming layers and changes no token.
- `claude-fn-save-idle-20261123t050022z` (`2dfdeec67b40f6cd`): with nothing unsaved, a Fn tap still produced `SAVE_END` (`00fe0000000000000000e200ff000000ff00ff00`). The save is unconditional on every Fn release.
- In `claude-phys2-20261123t065213z` (`eec5e3232aeaf672`) a Fn tap with unsaved MixCircle (breath RGB `12 34 56`), MixTop record 7 and MixEnter record 7 edits, then a restart: MixCircle and MixTop kept their edits, MixEnter reverted. This fits a Fn release running the `08 f2` group (`DEV_INIT`, `0x11`, `0x06`, `0x09`, `0x07`); MixEnter has its own save. MB (`0x06`) under a Fn tap was not tested separately.

These unsolicited frames carry `ff` at bytes 12 and 16 as well as 18. **That is not a marker of the Fn frame.** In the Studio rounds `claude-studio-fnspam-20261123t064623z` (`cf1b9588d1703dde`) and `claude-studio-fnspam-clean-20261123t064845z` (`f794392c5809f47b`), after the first Fn release of the power session every later status frame carried those flags until the keyboard restarted. Studio's own `08 c1 00 <token>` was answered by `00fe000000c1000000000000ff000000ff00ff00` after 622 ms. A KEY single reset was answered by `00c1000000000000ff000000ff00ff0000000000` instead of `00c1000000000000000000000000ff0000000000`. A native save right after also got the flagged form, and after a host-side restart `08 f2` was answered by `00fe00000000000000000000000000000000ff00` again. A Fn release's `SAVE_END` is therefore byte-identical to any other `SAVE_END` of that session; it can be recognised only as an extra or unexpected status. Any physical test that touches Fn also persists whatever DEV and lighting state is in RAM at that moment. Studio's handling is described [below](#studio-verified-writes-and-saves).

### Real cable unplug

`claude-fn-save-stage-20261123t051247z` (`f8b06dd70fb50174`) staged the same four unsaved edits (`LIGHT_CFG`, DEV, M1, layer-1 remap). The operator unplugged the cable for 5 s and plugged it in again without touching a key. In the following read (`claude-r-restart-check-20261123t051340z`, `c3d16159a5932f13`) all four had reverted, the same result as a host-side restart. A real unplug discards every unsaved edit; the host-side restart is a faithful stand-in for it.

## Studio verified writes and saves

Since commit `a7eec0d` (hardened through `db902c9` and, after a second review, `1aab0f7`), every Studio settings write and save runs through one transaction in `tools/j2w68_transaction.ts` on one owned, already-open WebHID handle. The single-purpose writers and allowlists described in older sections of this file (active-M1 editor, M2 Space Head pair, measured activation pairs, record 5/6 remap, layer-3-only DKS/FN/media, lighting allowlists, FPS speed pair) were deleted in `a7eec0d` and `988f9cc`; those sections remain as hardware evidence.

**Write.** (1) Read `DEV_INFO` and refuse unless the firmware is exactly 1.5.7. (2) Read the complete preimage of every image the write can affect (for a magnetic write `DEV_INIT` and all three banks with their tokens; for KEY `DEV_INIT` and the active layer's page; for lighting `0x11` and `0x06`, plus `0x09` for MixCircle). (3) Require the target image to equal the image the UI shows; otherwise no frame is sent. (4) Build the frame from the fresh preimage with the `tools/j2w68_frames.ts` encoders; unpatched fields come from the fresh record. (5) Send it exactly once, unless the expected image equals the preimage. (6) Collect status frames; a receipt is recorded but its bytes are never matched, and a status frame of a class the family never produces makes the result unconfirmed. (7) Re-read every image: the target must equal the exact after-image predicted by `tools/j2w68_expect.ts` and every other image (and every bank token) its preimage. The outcome is `applied`, `unchanged`, `sent-unverifiable` (EQ: the frame was sent, the readback is unchanged as predicted, and no readable field reflects the gains), `applied-steps-unverified` (a macro, below) or `unconfirmed`. Nothing is retried or rolled back. A batch runs one such transaction per record and stops at the first result that is not `applied` or `unchanged`. KEY writes wait up to 3.5 s for their receipt, because a KEY frame after sequence reads was [answered about 1.7 s late](#macro-limits-and-sequence-reads-around-a-save).

**Macro write (multi-frame).** A macro set is the only write with several frames: one `08 03 01` header (`KEY_MEM` 0, `KEY_ALL_STEP` = the layer's total after this write, `KEY_MODE` 1, step count, `is_roll`, `is_combo`, `roll_delay`) and one `08 04 01` pack per step. All frames and the complete expected page are planned from the fresh preimage before the first frame. The frames go out in order with a 60 ms gap. Any status or other report after a frame other than the last stops the sequence: the remaining frames are not sent and the result is `unconfirmed`. The last pack must be answered by exactly one KEY receipt. The readback must equal the predicted page byte for byte except the six LE32 words of the written record, each of which must lie in `0x20000000`–`0x2000ffff` (their spacing is not checked because [it is not uniform](#macro-limits-and-sequence-reads-around-a-save)); every other record keeps its words exactly. Because the sequence page does not report unsaved steps, a confirmed macro write is `applied-steps-unverified`: mode, counts, flags, `roll_delay`, the layer total and the words are verified, the steps are not. A macro is set on a default record (stale words allowed) or over an existing macro record (an edit; on hardware the firmware kept the record's six words and changed `is_roll` and `roll_delay` as sent, see [Studio hardware rounds](#studio-hardware-rounds)); any other assignment is refused. An edit is also accepted while other macros exist on the layer, a combination not measured on its own: if the firmware moved their words, the exact comparison of the other records makes the result `unconfirmed`, never a false `applied`. The preimage and readback are `DEV_INIT` and all three Programming pages: the layer total after the write may be at most 64 steps and the total across the three layers at most 64, the [measured limit](#macro-totals-word-allocation-and-step-keys). Steps are matrix positions and emit that position's default code; a step on the macro's own key or on a remapped key is accepted ([measured](#macro-totals-word-allocation-and-step-keys)). Clear is the existing single reset with the remaining layer total; it keeps the six words. Every KEY write (remap, DKS, FN, media, reset, counter-strafe and macro) refuses a page whose `all_step` differs from the sum of its macro records before any frame, because the reset total is computed from it.

**Combo write.** `CBK_TRIG_SET`, `CBK_CMD_SET` and `CBK_RESET` of slot 0–9 are single-frame writes of page `0x0d` (preimage and readback: `0x0d` and `DEV_INIT`), predicted by `expectJ2w68ComboAfter`. Each is answered by `SAVE_END` and saves itself: the outcome is `applied` with persistence `self-saved` (or `unknown` without `SAVE_END`). The Combo `SAVE_END` (sticky ids at bytes 5 and 7, and the sticky `ff` flags after a Fn release) is a status of that class. A second `SAVE_END` up to the end of the readback (for example a Fn release's) makes a Combo write `unconfirmed`. A Combo write whose only `SAVE_END` came from a Fn release (its own missing) cannot be told apart: the page readback decides, and the write is reported self-saved. Combo and `G24_SET` wait up to 3.5 s for their `SAVE_END`, like KEY receipts. Setting command keys on a slot without trigger keys is refused (every measured slot got its triggers first).

**Save.** A separate action sends one save command: `08 c9 00`/`ca 01`/`cb 02` for M1/M2/M3, `08 c1 00`/`c2 01`/`c8 02` for the **active** Programming layer, `08 c5 00` for MixEnter, and `08 f2` for `DEV_INIT`, `0x11`, `0x06`, `0x09` and `0x07` together. The five `08 f2` images must all have been read and must still be unchanged. The token is a new CRC-32 computed by Studio over the saved content (page bytes 4 onward for KEY and MixEnter, the 1,052-byte image for a bank). It is not the value stock MMPanel derives from its cache files, so after a Studio save stock re-downloads that table on its next start and stores its own checksum as the token ([stock MMPanel after a Studio save](#stock-mmpanel-after-a-studio-save)). The save waits for `SAVE_END`, re-reads, and requires the saved image to be unchanged apart from the new token (bank tokens are compared in the `*_CRC_INIT` replies). The outcome is `saved`, `persistence-unknown` (no `SAVE_END`, readback otherwise as expected) or `unconfirmed`. A save is never resent.

**Saved-step check.** A Programming save carries the steps this page session wrote on that layer, by record index. When the save is otherwise confirmed (`SAVE_END` and readback) and the layer holds macros with known steps, Studio reads the layer's sequence page (`0x03`/`0x05`/`0x14`) up to three times. The expected content is the layer's macro records in row-major order, each as its six arrays ([layout](#macro-generality-on-three-layers)), 7 bytes per step of the layer total. A read is accepted only if it carries every known record's block and the read before or after it is byte-identical. The reader accepts any consistent fragment shape and drops (and counts) unsolicited `SAVE_END`-class frames before and between the fragments of these replies only. The result is `verified`, `partly-verified` (records written by another tool or session are not compared), `not-verified` (no known steps, the save itself not confirmed, or a page total that disagrees with its records; the save outcome is unchanged) or `failed`, which makes the save `unconfirmed` (it is not resent). A known record whose step count on the saved page differs from the steps the session wrote is `failed` without a sequence read. Sequence content is never compared before a save, because identical reads were wrong then.

**Session state.** `demo/src/liveState.ts` keeps a per-family list of verified RAM-only changes (M1, M2, M3, each Programming layer, the `08 f2` group, MixEnter) for the page session, bound to the keyboard it was recorded on; a save clears its family. `G24_SET` and Combo save themselves and never enter the list. The steps of each macro written in the session are kept, bound to the same keyboard, for the saved-step check: an applied clear forgets that record; an unconfirmed or interrupted macro write or clear, or one in progress at the UI Disconnect, marks it as unknown, so a later save says that a macro write on that record was not confirmed; the UI Disconnect keeps the rest; a HID disconnect or reading another keyboard clears them. A self-saving write (Combo, AirRate) in progress at the UI Disconnect is listed separately as "outcome unknown, may already be saved", not as a RAM edit, until its page is read again. The UI **Disconnect** drops the shown images but keeps the list, because the keyboard still holds those RAM edits; a write or save that was in progress when it was pressed is listed with an "outcome unknown" entry. A HID `disconnect` event of the bound keyboard clears the snapshot, the read images, the restore handle and the list. Reading a different keyboard starts a new list. A task that finishes after either kind of disconnect changes nothing. Because [every Fn release saves DEV and lighting](#a-fn-release-saves-dev-and-lighting), the Save panel states that pressing Fn on the keyboard may already have saved the `08 f2` group, marks that list entry accordingly, and DEV and lighting write notes say so; magnetic and Programming entries are unaffected.

**Fn release during a transaction.** `classifyJ2w68Status` accepts `SAVE_END` and KEY/magnetic receipts with or without the [sticky `ff` flags](#a-fn-release-saves-dev-and-lighting) (all captured forms are in `tests/j2w68-protocol.test.mjs`); a Fn release's `SAVE_END` is a `SAVE_END` like any other, so the transaction detects it by count and timing. The input listener is attached only while a transaction or read runs, so a Fn release at any other time is never seen. In a pre-read or a read-only session no status is expected: a status frame inside a page or bank read fails the read, and a pre-read then sends no frame. After a frame of a family that never answers (DEV, `LIGHT_CFG`, MB, MC), between macro frames, or of a class the family never produces (a `SAVE_END` after a KEY or magnetic write), any status frame up to the end of the readback makes the result `unconfirmed`; statuses inside the readback are recorded, not dropped. A write or save answered by one status (KEY, magnetic, `G24_SET`, Combo, `*_CRC`, `08 f2`) is `unconfirmed` when a second one arrives before the readback completes, whichever came first. A lone foreign `SAVE_END` in place of a missing real one cannot be told apart: the readback decides (for a save, the new token or the `08 f2` images; for `G24_SET` and Combo, the page). A frame left over before the send is tolerated if it is a status frame; any other report makes the transaction refuse with no frame sent. Nothing is retried in any of these cases (`tests/j2w68-transaction.test.mjs`, simulated keyboard). On hardware, under fast Fn tapping (`claude-studio-fnspam-…`) every Programming read failed (no macro frame was sent) and a Combo reset was reported not confirmed although it had applied. An unconfirmed write, or one interrupted after its frame, forgets the images it read, including the snapshot's stored `DEV_INIT` after a DEV write; a batch in which every record was skipped adopts nothing. In a multi-step run (counter-strafe, batches) each step is compared only against the images that step reads. A Fn release between macro frames stops the sequence. One inside a sequence-page reply of the saved-step check is dropped with the reply's own unsolicited frames, which it equals byte for byte; the step content still decides, and a Fn release saves only DEV and lighting.

| Area | What Studio sends | Limits in the code |
| --- | --- | --- |
| Magnetic | Type-1 `08 31 01 <bank>` for any of the seven raw fields of any stock-labelled record in M1, M2 or M3, active or not; multi-record batch of one field; "Restore previous record" | `rt_on` 0/1, other fields 0–65535 (serialization bounds, not travel limits) |
| Magnetic activation | One-field `08 02` write of `mag_cfg_layer` to any bank, verified against `DEV_INIT` and all three banks | No `08 11` companion |
| Programming | Remap, DKS (pair and interval 1–255), FN (layer 1 or 2), media (raw index/data) and single reset of any stock-labelled key on the **active** layer | Set writes only on a default record (reset first); reset restores the default, not a previous assignment; the page total must equal the sum of its macro records |
| Macro | Header and 1–16 packs on any stock-labelled key except Fn of the **active** layer; clear by single reset | Steps: stock-labelled keys except Fn (keyboard type 0 only), balanced press/release (no release before its press, no second press of a held key, all released at the end), delay before each step 0–6000 ms; `roll_delay` 1–6000; `is_roll` with `is_combo` refused; set only on a default record or over a macro; the page total must equal the sum of its macro records; at most 64 steps on the layer and 64 across the three layers after the write |
| Programming layer selection | One-field `08 02` write of `key_layer` | — |
| Counter-strafe | `08 03 09`/`0b`/`0a`, after selecting layer 3 with a verified `08 02` when needed; the mode frame waits up to 6.5 s for its receipt and is verified against the complete page `0x13` | Planned from the shown pages before any frame (`demo/src/liveCounterStrafe.ts`): a request for the mode the page already holds sends nothing and does not select layer 3; unmeasured markers, or a W/A/S/D record that differs from its default apart from the mode byte, are refused before the layer select; after an applied layer select every outcome says so |
| Lighting | Any of the 18 `LIGHT_CFG` bytes (switch fields 0/1 only); any non-EQ preset with its stored fields; EQ configuration and gains (outcome `sent-unverifiable` for the gains); MixCircle for the three measured modes (breath, normally, apm_gradient) | No MixTop or MixEnter record writes |
| Device settings | One field of `cbk_actived`, `is_win_lock`, `wireless_sleep`, `sleep_delay`, `fast_sleep`, `fast_sleep_delay`, `is_fn_alt_swap` | `fps_enhance` (reboots), `dev_mode`, `trans_mode`, `pfm_mode` are refused |
| AirRate | `08 0f 01` / `08 0f 04` | Self-saving |
| Combo | `08 0d 01`/`02` (trigger 2–5 keys, command 1–5 keys) and `08 0d 03` of slots 1–10; self-saving | Stock-labelled keys except Fn, one-based rows, no repeated key and no key in both lists of a slot; fewer keys than the slot holds needs a reset first; command keys only after trigger keys; `is_actived` is always sent as 1 and must already be 1 |
| Read-only | Macro descriptors, the four-step layer-1 macro read, all page reads | — |

### Studio hardware rounds

On `snowin`, Studio ran in Ego Browser (Chromium) at 1280 × 720 CSS pixels from `http://127.0.0.1:8766` with the existing HID grant, against the real wired SU68 on firmware 1.5.7. Each round was captured with USBPcap; afterwards a native read compared the complete state (`DEV_INIT`, three banks with tokens, ten pages) with `claude-baseline3-…`, and saves were checked again after a host-side restart. Outbound frames below were re-extracted from the captures (logical, trailing zeros dropped; replies with their delay). The first block used build `e50ca5f`, the second the reviewed build (`988f9cc` plus the notice fix, `db902c9`), and the rows from `fix3-counter-strafe` to `fix4-gaps` the build after the second review (`1aab0f7`), except the two layer-2 rows, which ran on `db902c9`. The four `macro-*` rows (2026-11-23) used build `10ac350` with the macro and Combo writers; their native reads were compared with the reference current at the time, which each round's restoration replaced (see the macro and Combo paragraph below the table).

| Round `claude-studio-…` (SHA-256 prefix) | Studio actions | Outbound frames and replies | Native result |
| --- | --- | --- | --- |
| `mag-m3-apply-20261122t203551z` (`6605fee49b2c54ee`) | Read M3 while M1 is active; Space fixed press 180 → 190 | `08 31 01 02 04 05 00 32 00 1e 00 1e 00 be 00 1e` → `00 c9` (1 ms) | Only M3[918] `b4 → be` (`…apply-verify-20261122t203621z`, `d01eb9a20c7ab116`) |
| `mag-m3-restore-20261122t203730z` (`20560e51eb5336ab`) | Apply 180, "Restore previous record", apply 180 | Three type-1 frames (`b4`, `be`, `b4`), each `00 c9` | Equal to baseline3 |
| `reads-20261122t203837z` (`6ec37498094fd33d`) | Programming layers, lighting pages, device settings, Combo slots, MixEnter page | None | Equal |
| `mag-m3-save-20261122t204146z` (`6521aa40b294c7c0`) | Edit 190, "Save M3 to keyboard" | Type-1 frame; `08 cb 02 84 99 f3 ff` → `00 fe 00 00 00 00 00 c9 … ff` (168 ms) | M3[918] `be` and token `fff39984`, both kept after the restart |
| `mag-m3-save-back-20261122t204255z` (`d7ad901bcb7013bb`) | Edit 180, save | Type-1 frame; `08 cb 02 5d d0 f4 6d` (180 ms) | Only the token differed; native `08 cb 02 f0 71 80 2f` and a restart restored baseline3 |
| `prog-l1-key07-20261122t204431z` (`0e2d2b7272013345`) | Key `(0,7)`: remap to row 4 column 5, DKS pair `(1,8)` interval 20, FN layer 2, media 3/2, each followed by reset | `08 03 01 00 00 00 00 07 00 00 04 05 … 01`, `… 07 04 00 01 08 … 14`, `… 07 03 02`, `… 07 02 03 02`, and four `08 03 02 00 00 00 00 07`; each `00 c1` (1 ms) | Equal |
| `light-cfg-20261122t205113z` (`11fe463464b6a341`) | Back Light off/on; `sw_bright` 64 → 65 → 64 | Four `08 11` frames, no reply | Equal |
| `preset-mc-dev-g24-20261122t205243z` (`d4da497a98120b31`) | Preset Gradient then Normal; MixCircle 7 then 3; `is_win_lock` 1 then 0; AirRate 4 then 1 | `08 05 04 00 10 27`, `08 05 02 … 01 c5 00 ff`, `08 0b 00 07 …`, `08 0b 00 03 70 17 …`, two `08 02`, `08 0f 04`/`08 0f 01` → `00 fe …` (183/173 ms); no other replies | Equal |
| `activate-layer-20261122t205542z` (`616591da324a1692`) | Activate M2, then M3 directly from M2, then M1; select Programming 2, 3, 1 | Six `08 02` frames differing only in byte 13 (1, 2, 0) or byte 4 (1, 2, 0), no reply | Equal |
| `prog-l1-save-20261122t205728z` (`8153cf243dd7eefe`) | Remap `(0,7)` to row 4 column 5, "Save Programming layer 1" | Remap frame; `08 c1 00 9c fa af ab` → `00 fe 00 00 00 c1 …` (613 ms) | `0x02[465,466,473]` and token `9c fa af ab`, kept after the restart |
| `prog-l1-save-back-20261122t205829z` (`7b644f29aa62723b`) | Reset `(0,7)`, save | Reset frame; `08 c1 00 65 5a 99 7c` (610 ms) | Only the token; native `08 c1 00 af 12 a4 3c` and a restart restored baseline3 |
| `fix-inventory-20261122t211011z` (`7ac8d2c7d7e71e29`) | "Read device settings and lighting", "Read Programming layers" | None | Equal |
| `fix-regress-20261122t211115z` (`69d8943acc1db346`) | One page session: M3 Space 190/180, key `(0,7)` remap/reset, Back Light off/on, preset Gradient/Normal, MixCircle 7/3, `is_win_lock` 1/0, AirRate 4/1, Activate M2/M1, layer 2/1 | 18 frames: two `08 31`, two `08 03`, two `08 11`, two `08 05`, two `08 0b`, six `08 02`, two `08 0f` | Equal (`…verify-20261122t211430z`, `0d167e8f168aa47e`) |
| `fix-f2-save-20261122t211453z` (`3e8c3de09095fcb7`) | `sleep_delay` 10 → 11, "Save device settings and lighting" | `08 02 … 0b …`; `08 f2` → `00 fe 00 00 00 c1 00 c9 … ff` (193 ms) | `DEV_INIT[7]` `0a → 0b`, kept after the restart |
| `fix-f2-save-back-20261122t211555z` (`6f288254e6adab33`) | `sleep_delay` 11 → 10, save | `08 02 … 0a …`; `08 f2` (204 ms) | Equal, also after the restart |
| `fix-counter-strafe-20261122t211705z` (`9f990ca3a15ba455`) | WASD DKS, SNAP, Off, select layer 1 | `08 02` (layer 3), `08 03 09`, `08 03 0b`, `08 03 0a` (each `00 c8` after 1 ms), `08 02` (layer 1) | Equal |
| `fix-batch-me-eq-20261122t211919z` (`23ba900acc9c9b65`) | Batch fixed press 190 then 180 on Q and W of M3; "Save MixEnter"; "Send EQ"; preset Normal | Four `08 31 01 02 01 0x …` (each `00 c9`); `08 c5 00 dc 3d c4 02` → `00 fe 00 00 00 c8 00 c9 … ff` (337 ms); `08 05 01 00 f4 01 01 00 02 05 46`; `08 05 02 … c5 00 ff` | Only the `0x08` token; native `08 c5 00 c1 6f 02 ef` and a restart restored baseline3 |
| `fix-reread-after-disconnect-20261122t212227z` (`662a0a95a3fb78c0`), `fix2-…-20261122t212400z` (`33bd55f5f994b08e`) | Unsaved M3 edit, host-side restart under the open page, then "Read M3 snapshot" | None in the captures (the edit preceded them) | Equal |
| `fix-prog-l2-save-20261122t214605z` (`ea0f0a7e091c57f0`) | Select layer 2, remap key `(0,7)` to row 4 column 5, "Save Programming layer 2", select layer 1 | `08 02` (layer 2); `08 03 01 01 00 00 00 07 00 00 04 05 … 01` → `00 c2` (1 ms); `08 c2 01 6b eb 33 94` → `00 fe 00 00 00 c2 …` (609 ms); `08 02` (layer 1) | Page `0x04[465,466,473]` and token `6b eb 33 94`, kept after the restart |
| `fix-prog-l2-save-back-20261122t214724z` (`e0fc84957bd70c32`) | Select layer 2, reset `(0,7)`, save, select layer 1 | `08 02`; `08 03 02 01 00 00 00 07` → `00 c2`; `08 c2 01 92 4b 05 43` (618 ms); `08 02` | Only the token; native `08 c2 01 3a 30 56 8d` and a restart restored baseline3 |
| `fix3-counter-strafe-20261122t214926z` (`0884d5a6ac3d8173`) | With layer 1 active: Off (page already off), SNAP, SNAP again, WASD DKS, SNAP, WASD DKS, Off, select layer 1 | Seven frames: `08 02` (layer 3), `08 03 0b`, `08 03 09`, `08 03 0b`, `08 03 09`, `08 03 0a` (each `00 c8` after 1 ms), `08 02` (layer 1). The two presses for the mode the page already held sent nothing, and the first did not select layer 3 | Equal |
| `fix3-regress-20261122t215112z` (`942038d76591f621`) | The all-families session of `fix-regress` again | The same 18 frames | Equal |
| `fix3-reread-after-disconnect-20261122t215508z` (`a33d320f2cfb8054`) | Unsaved M3 edit, host-side restart under the open page, re-read | None in the capture | Equal |
| `fix4-gaps-20261122t220237z` (`c26f80394be08152`), build `0099274` | Save M1; read M2 and Save M2; select layer 3, remap key `(0,7)`, Save Programming layer 3; remap W `(1,2)` and press WASD DKS; reset W and `(0,7)`; Save Programming layer 3; select layer 1 | Ten frames: `08 c9 00 5d d0 f4 6d` and `08 ca 01 5d d0 f4 6d` (`SAVE_END` after 172 and 180 ms), `08 02` (layer 3), `08 03 01 02 00 00 00 07 00 00 04 05 00 00 00 00 01`, `08 c8 02 9b 9c 50 e7` (612 ms), the W remap `08 03 01 02 00 00 01 02 00 00 04 05 …`, two `08 03 02 02` resets, `08 c8 02 62 3c 66 30` (612 ms), `08 02` (layer 1). The counter-strafe request with the remapped W record was refused and sent nothing | Only the M1, M2 and page `0x13` tokens; native `08 c9 00 f0 71 80 2f`, `08 ca 01 f0 71 80 2f` and `08 c8 02 3a 30 56 8d`, then a restart → equal |
| `macro-set-20261123t061151z` (`98b54c30bea2dffc`) | Layer 1 key 7 `(0,7)` (default record without stale words): set a four-step macro E↓ 0, E↑ 30, R↓ 50, R↑ 30 ms, play once; "Save Programming layer 1" | `08 03 01` header and four `08 04 01` packs, one `00 c1` after the last pack only; write note "page verified, steps not verifiable until saved"; `08 c1 00 <token>` → `SAVE_END` (622 ms); saved-step check "Macro steps verified on the sequence page (3 reads)" | Token, `all_step` 4, the record's macro fields and six new words `0x20003608`…`0x20003658`. Operator: a tap and a 2 s hold of key 7 each typed `erer` (once per press) |
| `macro-edit-combo-20261123t061335z` (`cc6a0e9ab9aab9f5`) | New page session: overwrite the macro on `(0,7)` with `is_roll` 1, `roll_delay` 200; save layer 1; Combo slot 1 Z+X → G with Set trigger and Set command | Macro header and packs; save; two `08 0d` frames, each → `SAVE_END` (about 175 ms) | Edit verified with the six words unchanged (the firmware reused the same addresses); saved steps verified; Combo slot verified. Operator: a ~2 s hold of key 7 typed `erererer`; Z+X typed `zxgx` (trigger leak and re-emit, as [natively](#combo-slot-playback)) |
| `macro-clear-20261123t061534z` (`f3229e0c82219e3f`) | Clear the macro on `(0,7)`, save layer 1, Reset Combo slot 1 | Single reset → `00 c1`; save; `08 0d 03` → `SAVE_END` | All verified. After a native restore of the layer-1 token and a restart only the six stale words of layer-1 `(0,7)` differ from the previous reference (new reference `claude-after-macro-studio`) |
| `sticky-l3-20261123t065816z` (`62ccd40f305133a4`), build `67aac61` | After one Fn tap (so every status carried the sticky `ff` flags): select layer 3, two-step macro on layer-3 key 5 `(0,5)` (a stale-word record), save layer 3, Clear, save layer 3, select layer 1, Combo slot 1 Set trigger and Reset | KEY receipts `00 c8 … ff 00 00 00 ff 00 ff 00`, `SAVE_END` `00 fe 00 00 00 c8 … ff 00 00 00 ff 00 ff 00` (save after 609 ms, steps verified in 3 reads) | All reported applied or verified. After a native restore of the layer-3 token and a restart only the six words of layer-3 `(0,5)` changed (reference `claude-after-sticky-l3`) |
| `macro-l2-16-20261123t061729z` (`85e6a7900ce77806`) | Select layer 2; 16-step press-and-hold chord macro (A…K down/up, delays 10…160 ms) on layer-2 key 5 `(0,5)`, a record with stale words; save layer 2; Clear and save again; select layer 1; Combo slot 10 Set trigger, Set command, Reset | `08 02`; header and 16 packs, one `00 c2` after the last pack only; `08 c2 01 <token>` → `SAVE_END` (609 ms); the saved-step check read `0x05` three times: read 1 stale (token bytes), reads 2 and 3 the exact 112-byte steps, each reply with one unsolicited `00 fe` frame inside it and no 1.7 s delay | All verified. After a native restore of the layer-2 token and a restart only the six words of layer-2 `(0,5)` changed (now `0x20003568`…`0x200035f0`; new reference `claude-after-macro-studio2`) |

The SAVE_END timings match the native measurements. In both Studio counter-strafe rounds the `00 c8` status arrived after 1 ms. Every later native and Studio mode frame was answered within 1–2 ms; the delays of about two seconds were seen only in the three [18:06–18:08Z captures](#delayed-mode-status-and-interrupted-physical-test), which is why the transaction still waits up to 6.5 s. The disconnect behavior in the two disconnect rows (notice shown and cleared by the re-read, snapshot and unsaved list cleared, save buttons disabled, re-read showing 180) is recorded in the session's digest, not in the captures. According to the same digest, the unsaved list named M3, Programming layer 1 and the `08 f2` group during the regression round and was empty after the `08 f2` save.

**Macro and Combo writers on hardware.** The four `macro-*` rounds ran the Studio macro writer, the saved-step check and the Combo writer on the real keyboard. Hardware-verified: a macro set on a default record (layer 1, four steps) and on a record with stale words (layer 2, 16 steps, header and 16 packs answered only after the last); an edit over an existing macro; play once, repeat while held and press-and-hold headers; clear by single reset; Save Programming layers 1 and 2 with the saved-step check `verified` (the stale first read and the unsolicited frames inside the sequence reply were handled; the 1.7 s delay of the [native 16-step runs](#macro-limits-and-sequence-reads-around-a-save) did not recur); and Combo Set trigger, Set command and Reset on Studio slots 1 and 10, each self-saved with `SAVE_END` and verified. **Editing over an existing macro is now measured:** the page verified with the record's six words unchanged (the firmware reused the same addresses) while `is_roll` and `roll_delay` changed as sent. **The operator observed playback of Studio-written macros and Combo:** the four-step play-once macro typed `erer` once per press on a tap and on a 2 s hold; after the edit to `is_roll` 1 with `roll_delay` 200, a ~2 s hold typed `erererer`; the Studio-set Combo Z+X → G typed `zxgx`, the trigger leak and re-emit of the [native slot](#combo-slot-playback). Each round ended with a native token restore, a restart and a full read in which only the six stale words of the written record differed; the reference is now `claude-after-macro-studio2`. **Still not exercised on hardware:** a Fn press during a Combo or macro write, the "steps could not be verified" (`failed`) save path, a layer-3 macro through Studio, and physical playback of a 16-step macro. Those paths are covered only by `tests/fixtures/fake-su68-hid.mjs` (`tests/j2w68-macro-combo.test.mjs`, `tests/live-state.test.mjs`, browser regression `tests/macro-combo-writes.browser.mjs`).

**Not exercised on hardware:** the firmware-version refusal (only 1.5.7 was available), the `persistence-unknown` outcome, any `unconfirmed` path, the UI Disconnect during a write or save, the counter-strafe refusal for unmeasured markers (the refusal for a non-default W/A/S/D record was), restart persistence of Save M1, Save M2 and Save Programming layer 3 through Studio (their frames, `SAVE_END` and readback were; the native trials covered the restart), MixCircle modes other than 3 and 7, LIGHT_CFG fields other than Back Light and `sw_bright`, presets other than Gradient and Normal, and DEV fields other than `is_win_lock` and `sleep_delay`. Those paths are covered by the simulated keyboard (`tests/fixtures/fake-su68-hid.mjs`) and the Node and browser regressions only.

**Software checks.** After the review fixes (`9e8cd15`), `node --test tests/*.test.mjs` (274 tests) and `npm --prefix demo run build` pass; the browser regressions were not re-run for those fixes. With the macro and Combo writers (262 tests) the following held: The browser regressions `tests/macro-combo-writes.browser.mjs` (macro, combo and stray scenarios) and `tests/verified-writes.browser.mjs` (clean and collateral) pass in Ego at 1280 × 720 against a static copy of `demo/dist` served on `127.0.0.1:8766` with `?fake=1` (simulated keyboard). At `1aab0f7`, `node --test tests/*.test.mjs` (240 tests, re-run for this document) and `npm --prefix demo run build` passed. The browser regressions `tests/verified-writes.browser.mjs` (simulated SU68: clean write/save path and a collateral-change path that must end `unconfirmed` after exactly one frame), `macro-descriptor`, `live-key-editor` and `snapshot-profile` pass in Ego at 1280 × 720 against the Vite dev server without a HID grant.

## Observed version query

On Windows 11 Pro build 26200 (`snowin`), a one-shot HID stream probe with MMPanel stopped sent one 21-byte `DEV_INFO` report to SU68 `2233:0061` `MI_02`. The Windows frame includes the report ID: `04 9e 96 ce 6a f2 72 99 48 58 61 27 58 e8 9a 7f 01 95 ee ed 2f`. This matched the offline trace of `DEV_INFO_CMD` (`0x06000061`) and the stream output path (`0x0600005a`). The probe recorded one 21-byte input report (unsanitized frame SHA-256 `c925614bc02c3ba83cf07271e3c62f133f0b58deb4563184f5f63c3861df4259`), not a USBPcap capture. The separate RX mask from `GetInputReportData20` decoded payload byte 0 to `0x10` and bytes 8–10 to `01 05 07`, matching the stock J2W68 version parser and reporting firmware **1.5.7**. Offsets exclude the report ID. Unidentified reply bytes are omitted from the public fixture.

The probe did not retry, send a settings report, or run MMPanel. It did not measure settings before and after the version query. This result does not establish the board revision, browser I/O, read-bank prerequisites, or persistence.

## First settings read: partial response

The Windows `MI_02` M1 probe is separate from the approved version exchange. Its sole output is `04 86 96 d7 6a f2 72 99 48 58 61 27 58 e8 9a 7f 01 95 ee ed 2f`, from the [offline CIL trace](MMPanel_STATIC_ANALYSIS.md#j2w68-magnetic-settings). It targets exactly one `2233:0061` `MI_02` with 21-byte input/output and no Feature reports, with MMPanel stopped. It queues one Windows input read before sending and uses a 5-second total deadline. The expected outcome is 88 distinct 21-byte input reports decoding to one 1,050-byte M1 matrix. The expected response head is `08 00 19`; total, index and final size are checked. The result is written to a local ignored capture only after all fragments pass; no partial settings are presented.

The approved `snowin` test sent this frame once and accepted **one** input fragment with report ID `0x04`, logical header `08 00 19`, and total 88. The 5-second deadline expired before a second valid fragment. The probe reports a count, not the accepted fragment's index or data, on failure; it retained no capture or settings snapshot. No INIT, CRC, retry, settings edit, save, or recovery report was sent. This shows a response to the standalone request, not a working bank read. Stock queues M1 after an INIT CRC reply and cache miss; it has not been established whether that earlier exchange, another session or transport condition, or receiver behavior explains the incomplete reply.

A separate diagnostic tests the stock CRC prerequisite without general MMPanel startup. It sends one M1 CRC read (`04 86 96 09 6a f2 72 99 48 58 61 27 58 e8 9a 7f 01 95 ee ed 2f`) on the same `MI_02` stream. Only a 21-byte `0x04` response decoding to `08 00 c7` permits sending the M1 request once. The CRC response is interpreted as an unsigned LE32 value at logical bytes 8–11. This is not a settings write. Stop without retry or recovery on any mismatch or timeout, with no more than these two output reports. On partial success retain only the count, indices, and reported CRC in diagnostics, never a settings snapshot. In the controlled `snowin` run, the CRC reply reported `0x15fc664c`. The subsequent M1 request produced fragment index 1 of 88 and then timed out. The probe stopped without retries or other reports and retained no settings snapshot. The CRC exchange alone was not sufficient to obtain the full bank.

A Windows UCX header-only diagnostic could uniquely correlate the idle target's port route, but the instrumented invocation did not return a correlated result before its SSH deadline. This does not establish whether Windows or the device limited the transfer. The independent macOS diagnostic matches the VID/PID and Consumer/Undefined collection and checks that its descriptor has only ID `0x04`, exactly 160 input and output payload bits, and no Feature report. It defaults to metadata-only and uses the same standalone M1 frame for the comparison, with no CRC or initialization follow-on. Compilation and synthetic descriptor and fragment checks passed. On the connected Mac, exactly one descriptor matched. One standalone M1 output yielded valid fragment index 1 of 88 and no second accepted fragment. The diagnostic stopped without a retry or retaining a snapshot. It did not distinguish a timeout from an invalid subsequent event in its summary. This reproduces the incomplete transfer on a second OS and makes a Windows-only explanation less likely; it does not identify the missing condition. Browser report I/O and the full bank remain unverified.

### USBPcap correlation of a standalone M1 read

With MMPanel stopped, a separately approved Windows run sent the same standalone M1 frame once. `USBPcap2` was filtered to bus 2/address 2, verified by a device descriptor injected by USBPcap before the probe. The retained local capture is 674 bytes, SHA-256 `4b151b27e01f1f61bce5fe568737172f08204a4710548ef41f5de648ca64b392`. Frame 7 is the 21-byte submission to `0x03`; frame 8 is its successful completion. Frame 9 is the only 21-byte completion from `0x83`, 0.535 ms after frame 7; it decodes to M1 fragment 1 of 88. Frame 10 is another input submission to `0x83`, 0.014 ms after frame 9, with no further completion recorded during the five-second probe. The HID reader also accepted only fragment 1. This rules out the probe discarding or misdecoding another captured completion; USBPcap does not see physical USB handshakes or prove why the later input did not complete. No CRC, retries, settings edits, or firmware commands were sent. Do not repeat the standalone query to infer the stock startup prerequisites.

## Observed MMPanel bank transfer

On `snowin`, MMPanel 4.64 first exchanged device information and discovery reports. Selecting SU68 in the device list then triggered a full startup on firmware 1.5.7. In the target-filtered capture (364,046 bytes, 6,802 records, SHA-256 `301e4a10c981f41798ab9b50853d79717780b27d5feb7b1ad0eb8722e10cb78f`), the observed INIT requests were `00 → 0f → 01 → 11 → 18 → c7 → 19 → c8 → 1a → c9 → 1b`, with other initialization after the magnetic banks. The first request is frame 7, and the M1/M2/M3 requests are frames 199/559/919. Through the first M1 request, all INIT requests have a zero-filled tail. Final response sizes for `INIT_START`, `G24_INIT`, `DEV_INIT`, `LIGHT_INIT`, and `MAG_CAL_INIT` are 4, 5, 2, 6, and 6 respectively, with 1, 1, 2, 2, and 38 fragments. Observed `HAND` submissions follow these replies and the CRC reply before the subsequent INIT request. All 88 indexed replies arrived for each bank; final replies are frames 549/909/1269. The final length field is **8** rather than the statically inferred 6. The assembled transfer comprises 1,052 bytes: the codec reads the first 1,050 bytes as 75 records and makes no claim about the final two bytes.

In a separate replay of 120 distinct captures (106 descriptor-attributed), all 17,512 observed bank fragments advertised eight bytes, including nonfinal fragments; all 364 `DEV_INIT` fragments advertised two. The codec and capture inspector reject magnetic fragments with any other advertised length rather than reconstructing a complete bank. The live reader also checks the measured length on every startup fragment before sending HAND, including both `DEV_INIT` replies before accepting the active layer. The complete bank still takes 12 data bytes from each nonfinal reply and eight from the final one. Replaying the corpus through the stricter inspector preserved the request and final-fragment frames and every image byte compared with the previous inspector: 134 M1, 43 M2, 22 M3, and 182 complete `DEV_INIT` images.

Exactly one host-to-device report with logical head `0x04` (`HAND`) appears between every successive pair of bank fragments, including M1 frames 201 → 203 → 205 (fragment 1 → HAND → fragment 2). The capture inspector reports this as 87 of 87 observed fragment gaps with exactly one outbound `HAND` submission in each bank. This count is separate from transfer validity and does not imply successful completion of the outbound reports. The standalone capture instead contains no `HAND` and no second fragment. [Restored host CIL](MMPanel_STATIC_ANALYSIS.md#j2w68-magnetic-settings) explains the variation: the transport fills a buffer with `System.Random.NextBytes`, overwrites the first logical byte with `0x04`, and applies the ordinary output mask. The pure encoder reconstructed all 1,680 captured `HAND` frames (332 distinct wire values) from their decoded tails. This verifies framing, not independent-client scheduling or whether a fixed tail suffices. The operator observed no update screen; the capture and polling did not show J2W68 IAP. No manual update, edit, or save was requested. Physical key mapping and persistence remain unverified. The subsequently verified native stock-independent read is described below.

## Independent M1 reader

`tools/read_j2w68.ts` implements the observed startup prefix through M1. It validates each expected input report, sends one `HAND` after each accepted reply, and returns no snapshot until all 88 M1 fragments pass. It aborts on an unexpected report or a 10-second session deadline; it sends no retries, recovery, save, or update commands. `tools/read_j2w68_webhid.ts` adapts an already-open interface by buffering at most one input report. The separate **Read M1 snapshot** action calls this adapter; the permission chooser alone does not. Replaying capture frames 7–551 matched all 273 send/receive events, including 140 exact output frames when the captured `HAND` tails were supplied. A replay of the entire three-bank startup from the same capture (frames 7–1271) matched all 633 send/receive events, including 322 exact output frames, and assembled the same 1,052-byte M3 image as the capture inspector (SHA-256 prefix `7716ac1eb6732383`). These replays use no USB. Native and real Windows Ego WebHID reads are verified below; the effects of interrupted startup sessions remain unverified.

The approved independent Windows trial used only those 140 captured host reports (2,940 bytes, concatenated SHA-256 `98c49cdca373294a12e2dfd1163b0a36123687f2f77a7e3729d7e8c6920fe332`). It waits for the expected reply before every `HAND` and subsequent selector and stops on mismatch, disconnect, or a 10-second deadline, with no retries. `MAG_CAL_INIT` here requests the existing calibration data; the trial does not issue a calibration-start, edit, save, reset, recovery, or update report. The Windows harness compiled and checked the report hash without opening HID. Closing the handles cancels host I/O; it does not guarantee rollback of any transient firmware state. With MMPanel stopped, it completed 133 validated input replies. USBPcap (29,671 bytes, SHA-256 `a7f3985cdac4b26ca9ef92df674028c0fef746dda7c1354603f87fbf1ef86114`) verifies the complete M1 exchange with 88 unique fragments and 87/87 HAND-paced gaps. All 75 decoded records match the earlier stock capture exactly. This capture verifies the native Windows client. A subsequent real Ego Browser WebHID session read the same 75 records and all 1,052 raw bytes. Its downloaded `su68.matrix.v1` export (23,168 bytes, SHA-256 `0deeb16a5ab3d5c462b98a3832b5cf6b67c074cd8a6b7f87b01de8dd48a9296f`) matches the native baseline, including retained unknown bytes. The browser closed the HID handle after reading.

## Observed single-record edit and restoration

With MMPanel stopped, real Windows Ego WebHID changed only M1 matrix position `(2,1)` `fixedPress` from 180 to 190, preserving all other serialized fields, then read back all 75 records. The only raw-bank byte difference was offset 442. It restored the original value and read back an exact match to the original export, including all 1,052 raw bytes and reported CRC. The edit wire frame was `04 86 a7 cf 6a f0 73 98 42 58 6b 27 52 e8 24 7f 1f 95 ee ed 2f`; restoration changed wire byte 14 from `24` to `2e`.

The scoped USBPcap has 59,310 bytes, SHA-256 `c076f725c1dc7f14001ba9646d637fe0e452a4d5b59449ab39f50aa1bcd37da0`. Setting submissions are frames 7 and 557; both following M1 transfers are complete. This proves per-record AP serialization and restoration for this sample, not reboot persistence, physical travel units, or a mechanical mapping of this position to the key labeled A in the stock view. No firmware, calibration-start, factory reset, or explicit save operation was used.

The browser binds each snapshot to the exact in-memory HID device, rather than reselecting another device with matching settings. Fresh preflight, one acknowledged setting submission, and complete readback run on one owned handle, rejecting stale bytes or a nonzero active magnetic layer. Verification compares all 75 records and the complete expected raw bank, including preserved unknown bytes. After a safely closed forward failure, recovery rereads the original device and confirms layer zero before sending at most one original-record restoration; an already-original bank needs no write. Unsettled native I/O or close quarantines that device until cleanup settles and schedules no later recovery report. Proven pre-send cancellation sends no restoration. Operation and cleanup errors are both retained. The active layer comes from `DEV_INIT` field 11 (`dev_cfg_t.mag_cfg_layer`, field token `0x040060b9` in the pinned assembly's sequential byte-only structure). Only active M1/layer zero was editable by that writer; the [current transaction](#studio-verified-writes-and-saves) edits any bank, active or not. Other banks can be decoded offline but are not offered as live edits.

### Edit acknowledgement and integrated UI verification

The first integrated transaction exposed an ordering bug: a setting ACK could arrive after the next `INIT_START` request and be rejected as an unexpected INIT reply. Capture `fd803807b884557b4d7f262d478080d6e85ee502f8bdd8ae7ca404597ed2648c` (177,010 bytes) shows setting output frame 3291, INIT output 3293, setting ACK 3294, and INIT reply 3297. All six observed setting ACKs across two captures decode to `00 c9 00 00 00 00 00 00 00 00 00 00 ff 00 00 00 00 00 00 00`. Their individual fields are not interpreted. `tools/write_j2w68_webhid.ts` now arms reception before submission and consumes this exact ACK before closing the write handle and starting readback; it never treats the ACK as an INIT reply.

After the fix, the real Ego UI changed `(2,1)` `fixedPress` 180→190 and both RT thresholds 10→20, verified the exact expected set of 75 records, and restored all original records, raw bytes, and CRC. The edited and restored exports have SHA-256 `30f714f1510e933321e685580de8baa75a94f60d8b6b6bba01df7cc22467127d` and `124565d00231f9eb06e307ce600fdc08f372ab3fa7086941cc4ac99d3fed3e43`; each is 23,196 bytes with active layer zero. The UI also verified RT flag 1→0→1. The final one-handle implementation repeated the physical AP/RT roundtrip successfully; its final restored export again has SHA-256 `124565d00231f9eb06e307ce600fdc08f372ab3fa7086941cc4ac99d3fed3e43`. A separate synthetic-device test in the real React/Ego UI verified that an unverified restoration remains write-locked across Read and Disconnect, and that only an exact original-device/original-bank read clears it. It also verified that a pre-send failure preserves undo across a matching reread. These injected-device scenarios are not physical failure trials.

### Physical key mapping and rapid-trigger effect

A separate operator-performed check corroborated one stock coordinate mechanically. With `(2,1)` set to `rtFlag=0`, `fixedPress=800` and every other record unchanged, the operator pressed physical `A` three times and physical `S` three times in a focused browser field. The page observed **zero** `KeyA` events and **three** `KeyS` events. This was first read as the raised actuation point suppressing physical `A`; the [2026-11-23 sessions](#magnetic-thresholds-and-physical-coordinates) contradict that reading (see the correction below). The session then restored its bound original record, and the downloaded export matched all 75 records, 1,052 raw bytes and the CRC of the original baseline (SHA-256 `124565d00231f9eb06e307ce600fdc08f372ab3fa7086941cc4ac99d3fed3e43`).

An earlier trial with `fixedPress=800` but `rtFlag=1` still registered a `KeyA` event on every press. That is consistent with rapid trigger governing actuation while enabled, but it remains a behavioral observation rather than a decoded firmware rule.

In a later native test, `(2,2)` alone changed from `fixedPress=180` to `800` with RT off. Unlike the A trial, physical A, S and D each still produced three down/up pairs in `su68-overlap-matrix-key-s-raised-20261122T174918051Z/trace.pcap` (SHA-256 prefix `a082b1d6c3090d1f`, frames 7–41). At the time this was read as not validating S's coordinate.

**Correction (2026-11-23).** In `claude-coord-20261123t050404z` (`36106662c4080e7a`), A and S at 800 and D at 1200, with the same record bytes as the A trial above, all still actuated on full presses, and in `claude-phys-mapping-20261123t050126z` (`195c00ebe0ee6719`) `fix_down` 1200 suppressed none of ten keys ([operator sessions](#magnetic-thresholds-and-physical-coordinates)). Those trials, like every threshold trial before them, ran on the uncalibrated default range (page `0x18`: min 2300, max 2500). After the operator calibrated the keyboard, D at 1200 no longer actuated on half presses but still did at bottom-out (`claude-coord-cal-20261123t051900z`, `31bb468984f672f9`): a value beyond the travel is clamped to bottom-out, so a raised `fix_down` never disables a key. A [graded trial](#magnetic-thresholds-and-physical-coordinates) (`claude-coord-grade-20261123t052604z`) corroborates the stock scale of 0.005 mm per raw unit, which puts 800 and 1200 at 4 and 6 mm. The zero `KeyA` events above are best explained by presses that did not reach the raised point. The `(2,2)` result is consistent with that, not a sign of a wrong coordinate. The light-touch test (`claude-coord-light-20261123t050833z`, `1fe1ef3340d75528`) then confirmed `(2,2)` = S and `(2,3)` = D physically: with `fix_down` 20 they registered on very light touches that A and F at 180 mostly missed. `(2,1)` = A rests on the A trial, read as A needing a deeper press than S at 180. The calibration left exactly the seven unbound stock positions all-zero, so the 68 populated magnetic coordinates are the 68 stock positions; individual keys beyond A, S and D have no physical check. The layer-1 KEY coordinates `(1,10)`, `(2,10)`, `(3,10)` and `(4,11)` were confirmed by remaps.

**Thresholds cannot actuate an untouched key.** Two operator-free native probes (`claude-q-virtual-probe-20261122t200019z`, SHA-256 prefix `38b6632f717d6882`, and `…200052z`, `532677007a9b0d1c`) wrote A `(2,1)` on M1 with a sequence of raw records and held each for about 186 ms while watching the keyboard endpoint. With RT off, `fix_down` took 150, 120, 100, 80, 60, 40, 20, 10, 5, 2, 1 and 0; further records set `fix_down` 1, 32768 and 65535, `fix_up` 0 and 65535, and RT-on records with Head/Down/Up of 0 or 1 (one with Head 65535). Neither capture contains a single data-bearing `0x82` report, and the final complete state equalled `claude-baseline3-…`. An untouched key never reports, whatever the stored thresholds. Physical coordinate checks therefore need an operator pressing the key; the light-touch method above works.

The raw field limits are serialization limits, not verified firmware travel limits. After calibration, hand-pressed graded thresholds corroborate the stock display scale of 0.005 mm per raw unit ([graded trial](#magnetic-thresholds-and-physical-coordinates)), but the unit is not instrument-calibrated. The live M1 editor now exposes RT head, fixed release, and fixed dead as raw fields; allowing a value in the editor does not establish its physical meaning or range.

A later Studio trial on the same firmware observed a second exact M1 type-1 receipt: `00 c9 00 00 00 00 00 00 00 00 00 00 ff 00 00 08 01 00 19 00`. In `m1-batch-first-attempt.pcap` (SHA-256 prefix `ca70ecd3147ea3ab`), frames 1101/1651 followed the apply and single-record restoration reports at 1099/1649. The original matcher rejected both and stopped the batch. A complete read between the two reports confirmed that only M1 offset 484 changed from `b4` to `be`. The subsequent read-only capture `m1-batch-first-recovery.pcap` (`dadd768bdc3a073f`) verified the original active layer and all three complete banks; no additional setting report was needed.

The native `(2,2)` trial observed a third exact M1 receipt, `00 c9 00 00 00 00 ff 00 00 00 ff 00 ff 00 00 00 00 00 00 00`, at frame 1425 after the OUT and matched completion at 1423/1424 in both `su68-overlap-matrix-s-raised-20261122T174834075Z/trace.pcap` and `su68-overlap-matrix-s-restore-20261122T175029751Z/trace.pcap`. The forward orchestration timed out during postflight; an independent read-only recovery capture (`su68-overlap-matrix-s-after-timeout-20261122T174904731Z/trace.pcap`, SHA-256 prefix `e0a3b5cbe5225507`) established exactly the applied full state before physical input or restoration. The explicitly approved inverse changed only full M1 bytes `456/457` back to `b4 00`. All three complete banks and `DEV_INIT` matched the original images afterwards. No blind repeat was sent.

The former Studio writer accepted all three exact M1 receipt shapes, without allowing near variants or changing the separate M2 receipt. The current transaction records receipts by class and never matches their bytes. None identifies the target record, and none replaced full-bank verification. Desktop Chromium at 1280 × 720, with the two native images and new receipt replayed over mock HID, displayed `800` after **Apply key edit** and `180` after **Restore previous record**, with one forward report, one inverse and a closed handle. The actual SU68 used the native round trip, not this browser replay.

### Multi-key magnetic edits without restart

Stock **Key Range** permits ordinary clicks on multiple tiles before **RT → Save**. This is distinct from **Apply to all, and restart.**. Two selected M1 records, `F` and `G`, shared the exact preimage `(rtFlag=0, rtHead=50, rtPress=30, rtRelease=30, fixedPress=180, fixedRelease=30, fixedDead=0)`. Saving without moving sliders sent separate type-1 writes at 7/13 in `m1-rt-stock-multi.pcap` (`a1c8ea99d0ff1b6a`); receipts were 9/15. The subsequent full read changed only M1 offsets 476 and 490 (`0→1`) relative to `m1-rt-stock-preflight.pcap` (`a202e71ea4977704`). Two existing Studio per-key RT edits at 1125/2221 reversed those changes; intermediate and final full reads confirmed exact M1 restoration, with M2/M3 still matching the last three-bank baseline. No type-7 report or device restart was used.

The [stock host](MMPanel_STATIC_ANALYSIS.md#magnetic-rt-open-save-and-reset) copies the working record for the last newly selected tile onto all checked tiles. In this trial their starting thresholds were identical; the capture does not show stock merging a changed field into heterogeneous records.

*Former writer, replaced by the [transaction batch](#studio-verified-writes-and-saves), which works on any bank:* Studio's **Live M1 multi-key magnetic edit** applied one raw `fixedPress`, `rtHead`, `rtPress`, `rtRelease`, or `rtFlag` value (`0` or `1` for the flag) to explicitly selected eligible positions, or to all stock-labelled positions with RT flag `0` or `1`. Threshold edits preserved rather than enabled the RT flag. The unsigned 16-bit inputs are serialization bounds, not measured firmware or physical ranges. It skipped unchanged records and used a separate type-1 `08 31 01` transaction per record. Each transaction reread active M1, wrote one record, and checked the whole bank against the expected bytes. All other fields were preserved. The operation was not atomic: it stopped on the first failure and did not automatically undo previously verified records. It did not send a type-7 aggregate report or restart the keyboard.

After a partial batch, Studio retains the transaction outcome for each selected record: verified, skipped, stopped with an unverified edit, or not attempted. A subsequent complete active-M1 read on the original device compares the raw bank with the last verified full image (the original preimage when no edit completed). The view shows differences within each selected record and counts differences outside the selection, including the two uninterpreted trailer bytes. Matching the failed record's old bytes does not prove whether a report took effect before a recovery attempt. The comparison never sends a write or relaxes the existing recovery lock. This failure UI and read-only follow-up were exercised with mock HID and controlled Chromium data; no new hardware failure was induced.

At 1280 × 720 CSS pixels, Studio used a real SU68 on firmware 1.5.7 to change the stock-labelled `F` and `G` records `(2,4)` and `(2,5)` from `180` to `190`, then restore both to `180`. The apply capture `m1-batch-apply.pcap` (`745a5efccc82806a`) and restore capture `m1-batch-restored.pcap` (`e1432d3320d73062`) each show exactly two `08 31 01` reports at frames 1099/2195. In each capture the two OUT completions at 1100/2196 have status zero; the next IN frames 1101/2197 match the M1 receipt shape. Full M1 reads at 745–1095 and 1295–1645 bracket the first write; reads at 1841–2191 and 2391–2741 bracket the second. Only byte 484 (F) and then byte 498 (G) change, one byte per write in each direction. Separate full reads after the two writes prove M2/M3 unchanged and, after restoration, all three banks equal to the original 1,052-byte preimages. The RT-flag batch was separately verified on the same two positions in Windows Chrome at 1280 × 720. In `m1-rt-studio-roundtrip.pcap` (`e6fec2191bcc35df`) frames 1099/2195 set the flags, then 3291/4387 restored them; each was independently followed by a complete active-M1 read within the session. The decoded changes were confined to offsets 476 and 490. Subsequent full reads showed M2/M3 unchanged and all three banks back at their original bytes.

For RT thresholds the independent `m1-rt-threshold-preflight.pcap` (`86b47261e230bd6b`) established D `(2,3)` and C `(3,3)` with RT enabled and Head/Press/Release `10/10/10`. Stock ordinary multi-select **RT → Save** changed Head to 20 in `m1-rt-head-stock-apply.pcap` (`8e6b4c5c3a653ab5`, writes 701/707, receipts 703/709), changing only M1 offsets 464 and 674. A second stock save sent `20/11/11` in `m1-rt-press-release-stock-apply.pcap` (`69d334aeb7824819`, same write/receipt frame numbers), changing only offsets 464/466/468 and 674/676/678. The stock view retained Head 20 after the prior external restoration; the fresh hardware preimage, not that view, establishes the changes. Both stock trials were reversed by the existing per-key editor at 1099/2195, with exact final three-bank equality in `m1-rt-head-stock-restored.pcap` (`f85ef6cbaef54c06`) and `m1-rt-press-release-stock-restored.pcap` (`037b7654518a16b6`).

Windows Chrome at 1280 × 720 ran the new Studio batch editor on that same SU68. `m1-rt-threshold-studio-roundtrip.pcap` (`b35b17138261b21c`) recorded Head `10→20→10`, Press `10→11→10`, and Release `10→11→10` on D and C as separate batches. The 12 type-1 writes at frames 1099 through 13155 each received the observed receipt two frames later and had exact complete M1 readback before the next write. No other setting report was present. Final reads of all three 1,052-byte banks exactly matched the independent baseline. These are two-record hardware trials, not physical key behavior tests, full-matrix hardware writes, or tests of the vendor's restart-dependent aggregate RT path. A mock-HID test submits all 68 eligible positions: it checks the 67 individual writes and full readbacks, the already-correct skipped key, and all seven unlabelled records remaining untouched.

A guarded Windows WebHID trial passed all 68 eligible positions to the Studio batch transaction with raw RT Head `50`. Sixty-three already matched; only `4`, `A`, `D`, `Z`, and `C` changed. The exact original records were retained and restored in two batches (four at `10`, one at `20`), only after full intermediate comparisons. `strict-m1-all-eligible-webhid-20261122-135754.pcap` (SHA-256 `0c67dd376f6412e6b61e6af52d090f42570b140a2011baacb3bc3c7446cca63d`) contains five type-1 writes at 2457/3553/4649/5745/6841, then five inverse writes at 9295/10391/11487/12583/15037. Each has status-zero USB completion, the known M1 receipt, and a complete M1 readback changing only its RT Head byte. All observed `DEV_INIT` images, sampled M2/M3 images and both lighting pages matched the original. Final bank requests 15783/16143/16503 independently matched the full original banks, including unlabelled records and trailer bytes. The handle closed. This exercises all-eligible selection and skipping with five differing records; it is not a write to all 68 records, a Studio button test or a stock type-7 trial.

A read-only smoke check of the final Studio bundle (`index-DmpvTGcQ.js`) in Windows Chrome at 1280 × 720 showed 75 M1 records, active layer 0, restored F/G thresholds and flags, all four lighting switches on, and raw brightness 255. The target trace `studio-final-readonly.pcap` (`e194ac49d255195f7`) includes the M1 request at 199 and the explicit `0x11` request at 553 with replies 555/559. It contains no settings write; the earlier captures remain the write and restoration evidence.


An offline audit of 120 SHA-256-distinct captures from `captures/`, `artifacts/mmpanel/`, and the inspected `/tmp` paths attributed 106 to the SU68. It found 42 type-1 M1 submissions in 14 captures and four type-1 M2 submissions in three captures (one stock apply, one stock restore, and two Studio writes). No attributed `08 31` OUT used M3 or subtype 7. This bounds what the archive can prove; it is not a claim that stock lacks the aggregate action. The [capture inspector](WINDOWS_CAPTURE.md#capture-readiness-for-a-stock-panel-action) exposes exact submissions and the full bank images separately. Rechecking the two M1 fixed-press captures against those images confined each report to offset 484 or 498 with exact final M1 restoration. The M2 Studio capture confined both changes to byte 912 and restored all three banks. The [pinned aggregate SAVE trace](MMPanel_STATIC_ANALYSIS.md#magnetic-rt-open-save-and-reset) shows one type-7 queue entry and 75 separate host-model replacements. The panel's cached values cannot substitute for bank reads after a device reconnect. The M3 navigation capture has no `08 31` submission; its final banks match the separate `m2-space-head-studio-return-m1.pcap` baseline. It does not have a same-capture pre-selection bank sweep.

All 46 submissions in that audit had a recorded successful USB OUT completion. Before the next decoded target OUT, 36 M1 submissions had the exact `00 c9` receipt with the `08 01 00 19 00` tail, four M1 submissions had the exact zero-tail `00 c9` receipt, and the four M2 submissions had the measured `00 ca` receipt. The other two M1 windows were empty: in `edit-boundary-e01.pcap` (`fd803807b884557b`), writes 3291/3299 were followed by `INIT_START` at 3293/3301 and the exact zero-tail `00 c9` shapes arrived later at 3294/3303. The inspector retains those shapes without assigning them across the intervening command. This confirms the ordering hazard rather than a missing response or rejected write. Neither the M1/M2 opcode pattern nor USB completion establishes a receipt shape for M3 or the aggregate restart path. The later [native M3 writes](#magnetic-bank-selection-byte-m3-writes-and-rt-off-restoration) observed `00 cb` with M3 active; the aggregate path remains untested.

Rechecking 119 SHA-256-distinct files from `captures/`, `artifacts/`, and top-level `/tmp` (105 descriptor-attributed) with `magneticReadbacks` found 32 isolated type-1 comparisons with complete target-bank reads among 46 submissions: 30 for M1 and two for M2. Every qualifying postimage matched the exact expected target-bank bytes. On M2, Studio frames 3791 and 7779 changed only offset 912 (`150→149→150`), and the first preimage and last postimage were byte-identical. Stock M2 apply and restore do not individually qualify for this same-capture comparison; their documented evidence uses separate baselines. In `m1-rt-stock-multi.pcap` only the two Studio reversals qualify because stock frames 7 and 13 share one later readback. All 32 comparisons also bracket the report with complete, byte-identical `DEV_INIT` reads whose magnetic index matches the destination bank. Only the two Studio M2 comparisons bracket an individual report with complete reads of both non-target banks. At frame 3791, the M1 request pair is 3077/3987 and the M3 pair is 1625/5613; at frame 7779, the pairs are 7065/7975 and 5613/9601. All four pairs are byte-identical. The M3 read at 5613 is shared between the two brackets. This shows unchanged non-target bank bytes at those read points, not uninterrupted invariance or persistence. Neither comparison establishes an M3 write or the stock restart action.

### Completed M1 write did not survive USB reconnection

On `snowin`, MMPanel remained closed and the wired SU68 reported firmware 1.5.7, active M1 and Programming 1. The [full magnetic bank walk](#bank-reading-and-device-information) and complete lighting pages established the baseline. Windows removed the device instance and USBPcap topology entry while the operator disconnected the USB cable. The operator reported the lights were off. After reconnecting to the same physical port, a fresh topology query and matched descriptors identified the same Windows device instance at bus/address `2/2`. This verifies a USB detach/reconnect with the lights observed off, not a measurement of internal power rails.

| Capture | SHA-256 | Observed result |
| --- | --- | --- |
| `strict-retention-preflight-20261122-143342.pcap` | `e079ee4bd8487f525a37a3caf1566ce8cea3f6bb690a55a31628126dc6e3dbd8` | Three complete baseline banks; A `(2,1)` RT Head 20. No writes. |
| `strict-retention-apply-20261122-144114.pcap` | `22717ff7e216c1c0918f9e291438c10503a8eeeccc27e47df6d223040fb22eee` | Sole settings OUT 1365, successful completion 1366 and M1 receipt 1367. Full reads bracketing it show that only M1[436] changed from `0x14` to `0x32` (A RT Head `20→50`). The handle closed before unplugging. |
| `strict-retention-reconnected-20261122-144222.pcap` | `42e91124ea181fcb62d3d3773a84cb19669921ed5f0d1a96c74989c12b6a7433` | A was already back to 20. Compared with the preflight, D `(2,3)` and C `(3,3)` each changed RT Head/Press/Release from `10/10/10` to `20/11/11`, at offsets 464/466/468 and 674/676/678. |
| `strict-retention-confirm-20261122-144259.pcap` | `bf26c9dd52c2360a8968c376e6553f7045b49b58502abcc6ba7e9cb63954b6a0` | An independent read on a new handle reproduced all three post-reconnect bank images. Both reconnect captures contain 332 HAND and no settings reports. |

`DEV_INIT`, M2/M3, and full lighting pages `0x06` and `0x11` matched the baseline throughout. All 1,052 M1 bytes after reconnect exactly match the earlier **stock-saved** image in `m1-rt-press-release-stock-apply.pcap` (requests 921 and 1827); the earlier independent D/C restorations had been confirmed by readback before disconnect, not by reconnect. The stock capture has additional `08 c9` and `08 e2` submissions after the two type-1 writes. The evidence is consistent with returning to an earlier saved state but does not isolate a persistence command, timing rule, or storage mechanism. A no longer needed an inverse, and the changed D/C image was outside the approved preimage, so no restoration write was sent. Exact full-baseline restoration across reconnect and recovery from an **interrupted** write remain unverified. Do not replay the stock bookends as a save procedure.

In the stock-saved capture, M1 token replies changed from raw `d0 e6 90 e4` (frame 207) to `f4 16 c5 da` (917); the two `08 c9 00` OUTs at 713/715 carry the latter bytes, and `08 e2 ff` follows at 721. The independent D/C restoration, A edit, and reconnect each reported the same `f4 16 c5 da` across different full M1 images. In this trial the token did not distinguish the original, edited, and reconnected banks. The `08 c9 00` submission is also distinct from the `08 00 c9` M3 token read. The [pinned host checksum and serializer](MMPanel_STATIC_ANALYSIS.md#j2w68-magnetic-cache-tokens) reproduce the three device tokens from MMPanel's cache files, not from the three wire images. Neither the correlation nor the host code identifies which stock action, if any, stores the bank to nonvolatile memory. Studio distinguishes immediate readback from persistence and advises rereading the bank after reconnecting. Live matrix and saved profile views label the magnetic value as a cache token, not a checksum of the bank bytes. Profile comparison reports token differences separately from record and trailer differences. Snapshot JSON retains the existing `crc` field for that reported token; it is not a backup verification or integrity field.

**Later resolution.** The [persistence experiments](#persistence-and-save-commands) identify the mechanism this trial could not isolate. `08 c9 00 <token>` (`MAG_CFG_M1_CRC`) saves the M1 bank; the type-1 edit reports only change the working copy. The reconnected image equals RAM at the stock `08 c9` frames 713/715, the last captured M1 save before the reconnect, and the Studio A edit reverted because no save followed it. The token stays the same across different banks because it is the host's value stored by the save, not a checksum the device computes. The conclusion "a readback-confirmed type-1 write is not persistent" is therefore specific to writes without a save command.

### Stock exit reports and persistence limits

The offline replay deduplicated 153 classic USBPcap files by SHA-256 and attributed 139 to a single normal-mode SU68. Among decoded `MI_02` OUTs, it found 43 `08 e2 ff` submissions in 43 captures and 10 `08 e2 00` submissions in eight captures; all had a zero tail after byte 2. Both forms occur even in traces without another non-INIT `08` OUT other than `e1`/`e2`: `settings-stock-navigation.pcap` frame 701, `light2-e26.pcap` frame 27837 and `tog-e53.pcap` frame 707 have `ff`; `macro1-e36.pcap` frame 32411 has `00`. These are counts for the retained corpus, not proof that unobserved forms are invalid.

In `settings-stock-navigation.pcap` (SHA-256 prefix `e05d7107713caf2f`), frame 701 has a status-zero USB completion at 702. Complete page `0x11` at requests 41 and 709 matched byte-for-byte. In `m1-rt-press-release-stock-apply.pcap` (`69d334aeb7824819`), `08 e2 ff` at 721/722 follows the two type-1 submissions and two cache-token submissions. Neither capture contains an attributed `08 f2` submission. The [two-build CIL trace](MMPanel_STATIC_ANALYSIS.md#stock-hook-end-and-navigation-unload) identifies `DRV_OFF_HOOK_END_CMD` as an explicit producer of `08 e2 ff`, distinct from generic `HOOK_ED_CMD` (which does not set byte 2) and the `08 f2` navigation unload helper. The same `e2 ff` occurs without a preceding edit, so it does not establish that a specific edit was made durable. Presence or absence of `f2` in these captures neither establishes nor rules out a persistence mechanism. No stock exit report was replayed to the device.

A separate MMPanel **5.4.1.0** launch and tray exit on `snowin` reproduced this distinction on the wire. In `stock-541-exit-20261122T171707507Z/trace.pcap` (855 bytes, SHA-256 `7d4c5dd2b183f4ae1820af069a01498fbffa6076133e24c28e7e4c9607e47054`), the only attributed settings-interface submission was `08 e2 ff` followed by a zero tail (frame 7, endpoint `0x03`, matched status-zero completion 8). The simultaneous passive Frida hooks reported the same 21-byte buffer at both `KernelBase!WriteFile` and `ntdll!NtWriteFile` (REA `ev_2663a8cc44a5597eb97dd338aafd37c794195814776fede1e9868da5c06c6440`). These are two observations of the same call chain, not two USB submissions. No `08 f2` appeared in this tray-exit window. There was no preceding edit in this session and no reconnect test: this verifies shutdown transport, not a persistence command.

An offline scan of 110 distinct descriptor-attributed classic captures retained on this Windows workspace found one `08 f2` submission: `light-navigation.pcap` (74,290 bytes, SHA-256 `45bc6403a07b8a3510cafd4b9fd82445943a66ac4535b40c4c55f49078268e28`). The historical session identifies it as a stock Light navigation trace. Frame 701 is `08 f2` with a zero tail; its matched completion at 702 has status zero. The next input at 703, 29.3 ms after submission, is `00 fe 00 00 00 c1 00 c9 00 00 00 00 00 00 00 00 00 00 ff 00`. This is not the same status payload as the later macro interleave. The next `INIT_START` is at 705. Complete `DEV_INIT` and both lighting pages match before and after, with no other non-INIT `08` OUT. This attributes the unload report to real traffic and bounds the observed effect on those pages; it does not show which UI event queued it or whether it commits a preceding edit.

**Later resolution.** The [reboot experiments](#reboot-experiments) replayed both exit forms after staged edits. `08 f2` (`DRIVER_ED`) saved pending `0x11` and `0x06` edits and was answered by `SAVE_END` after 368–375 ms; it did not save a pending M1 type-1 edit or Programming-1 remap. `08 e2 ff` received no reply and saved nothing observed. The 29.3 ms reply above, with no pending lighting edit, is consistent with a save that had nothing to write, but this was not isolated.

### Stock 5.4.1.0 startup on the wired SU68

USBPcap was armed before running the installed stock panel. The operator authorized stock startup with the live device; the test selected **SU68** once, observed the J2W68 settings view and displayed firmware `1.5.7`, and made no settings changes. `stock-541-startup-20261122T171542426Z/trace.pcap` (37,589 bytes, SHA-256 `a00a51e372fd23e1d301b6bc93692096c9dc5825d70087f97b63ef741ddd302e`) attributes the normal-mode device at bus/address `2/2`. All 20 non-HAND Report `0x04` submissions through `INIT_END` are byte-identical to the corresponding startup submissions in the retained 4.64 `settings-stock-navigation.pcap`; 162 HAND reports complete the outbound trace. The captured responses include complete `DEV_INIT`, `G24_INIT`, Combo, preset and zone lighting, MixTop and MixCircle pages. The Combo response is byte-identical to the independent empty baseline. Startup queried the three magnetic cache tokens but did not transfer full magnetic banks or Programming descriptors in this session. The final `INIT_END` reply at frame 697 begins logical `08 00 fe`, unlike the unsolicited `00 fe … ff 00` found in the macro archive. No IAP transition or firmware action was observed. This does not establish that an update is impossible or that other startup/cache states emit the same sequence.

An independent post-exit read (`stock-541-postflight-20261122T171849503Z/trace.pcap`, SHA-256 `5f24e2f429c8dce6ad427ef0f90a6b684114143efe7a5884d557668105042865`) matched the [pre-launch baseline](#current-read-only-su68-baseline) byte-for-byte for the complete Combo page, M3 bank, and layer-1 descriptor. The layer-1 token, counts and all opaque blocks remained unchanged. This brackets the measured no-edit startup and exit; it does not bracket a save, establish a macro inverse or test power-loss retention.

In a second 5.4.1.0 session, Windows UI Automation opened `btnFullKeyProg`, selected the number-row `5` tile, and opened **Prog** without recording or saving. `btnComboKeyProg` was present but offscreen. **WASD counter strafe**, **WASD Default** and **SOCD** were visible. The macro editor exposed an unnamed, focusable `btnFocus` and the `cbRoll`/`cbComboMode` controls. The focus element was not activated and is not evidence of a separately programmable Focus Keys feature. The capture `stock-541-programming-20261122T172250783Z/trace.pcap` (37,984 bytes, SHA-256 `4009fc5f90f9e131291e9af33f3778a0c542c8ec9aec2de992df949d042e430b`) brackets the actions between normal startup and tray exit (frame 701). The only non-INIT `08` OUT was that `08 e2 ff`; no Programming selector, assignment, Combo report, or macro record was sent. This confirms the visible controls and inactive Combo entry for this session, not the absence of a route under all device configurations.

### Bank reading and device information

The live client now walks the banks in the same order as the stock capture (`c7/19 → c8/1a → c9/1b`) instead of jumping to a later selector, and it queries device information with the single `0x10` request. A real Windows Ego session on firmware 1.5.7 read all three banks and reported firmware `1.5.7`. M1 still matched the restored baseline byte-for-byte with CRC `0x8a008659`; M2 returned 75 records with CRC `0xba07ffaf` and both `0` and `1` RT flags; M3 returned 75 records with CRC `0xafaa72de` and only `0` RT flags. M2 and M3 differ from M1, which is consistent with per-layer storage and not yet proof of layer semantics. No settings report was sent in this read-only round. The later scoped M2 write is documented below.

In a later stock MMPanel 4.64 session, the operator opened **Key Range** and selected its second, third, then first layer icon. Capture `stock-key-range.pcap` (SHA-256 prefix `ef34ec3b826508f7`) contains target SU68 startup traffic, but no action-bracketing transactions and no independently sampled active-layer values between clicks. That first capture was inconclusive. Controlled follow-ups established that the second and third icons change the device-reported active magnetic layer to `1` and `2`, respectively, and that the first icon restores `0` after each test. The selected layer survived app exit and the independent reader's startup. No AP/RT settings were saved.

| Capture | SHA-256 prefix | Selected state and reports |
| --- | --- | --- |
| `magnetic-browser-baseline.pcap` | `7c933bbdb54310f7` | No stock app running. `DEV_INIT` reply 21 has active magnetic layer `0`. |
| `magnetic-stock-m2.pcap` | `52ae5a8941a97a4e` | Stock `DEV_INIT` reply 33 starts at `0`. The second icon sends `08 02 05 00 00 01 01 00 01 0a 01 37 00 01 01 00 00 00 00 00` (701), then an `08 11` write of the existing zone payload (703). After app exit, independent `DEV_INIT` reply 727 reports `1`. |
| `magnetic-stock-m1-restored.pcap` | `cfca748862de61d1` | Stock `DEV_INIT` reply 33 starts at `1`. First-icon frames 701/703 have the same shapes; logical byte 13 of `08 02` is now `00`, and the zone payload is unchanged. Independent reply 727 reports `0`. |
| `magnetic-stock-m3.pcap` | `c8689615a2d5213b` | Stock reply 33 starts at `0`. Third-icon frames 701/703 use the same shapes, with logical byte 13 of `08 02` equal to `02`. Independent reply 727 reports `2`. |
| `magnetic-stock-m1-after-m3.pcap` | `0b387800202ffdcf` | Stock reply 33 starts at `2`. First-icon frames 701/703 change byte 13 back to `00` and repeat the same lighting payload. Independent reply 727 reports `0`. |

The M1 bank's 1,052 bytes were identical across all five independent reads (SHA-256 prefix `8f7d5fc72856705f`). Logical byte 13 of the `08 02` report is distinct from the [Programming layer](#the-three-layers-are-three-pages) field at logical byte 4. Offline replay of the four stock selector captures confirms complete `DEV_INIT` reads at requests 31 and 725. Their 14-byte data is `05 00 00 01 01 00 01 0a 01 37 00 <magnetic-layer> 01 00`; only offset 11 changes in each direction. Every measured `08 02` at frame 701 contains the resulting 14-byte data plus four zero tail bytes. Every companion `08 11` at 703 carries `ffffffff000101010001400100010a070850`, exactly matching both full lighting page reads (requests 41 and 735). In each trace the settings and companion submissions have IRP-matched status-zero completions at 702 and 704, and stock teardown sends `08 e2 ff` at 705 before the independent readback. Each trace has only a pre-action full `0x06` read (319) and only a post-action M1 read (905–1255). The independent M1 reads agree across sessions, but none is a before/after three-bank or preset comparison in the same trace. These captures do not isolate the effect of `08 02` from its companion or teardown, verify other preimages, or establish Studio selection hardware behavior.

A current read-only Windows Studio preflight (`magnetic-selector-current-baseline.pcap`, SHA-256 `1993cdd4a17f408cc42c05d12ff9651f4b64f5edb4e4341d5644e262c1f9b22a`) matched normal-mode `2233:0061` and reported firmware 1.5.7. The complete `DEV_INIT` at request 19 matched the measured stock M1 preimage above. The three 1,052-byte bank hashes start with `8f7d5fc72856705f`, `3d35081cee266b1b`, and `7716ac1eb6732383` (requests 199, 559, and 919). Full `0x11` at 29 and 1355 matched the stock companion payload. Page `0x06` at 1277 reported active FPS at raw speed 10000 (218-byte SHA-256 `905f3081043f14478d7886251394740647b5cdd4fa25c176d6b593f2b0c60b1c`). This is an initial complete comparison baseline, not a selector trial; the capture contained only version, INIT and HAND reports. Any separately approved selector trial must reread the exact preimage immediately before writing, compare all three banks and the two lighting pages after each transition, and return to the original layer with the observed M1 pair only from a known reversible state.

Studio's **Read active layers** action independently requests `DEV_INIT` without selecting a layer or opening the magnetic bank transfer. It uses the complete measured 14-byte image and reports the Programming layer and magnetic bank separately. Windows Chromium at 1280 × 720 displayed Programming layer 1 and magnetic bank M1. `active-layers-studio-read.pcap` (SHA-256 `354878479e6eb609b168a7db837d60e8e3b9be0564aa4db333636114e06e58c4`) contains request 7, replies 9/13, and only two additional outbound HAND reports. An unrecognized shape or out-of-range layer is shown as unknown. This is readback, not a Studio layer switch.

### Studio magnetic activation on the measured baseline

*Former activation writer, replaced in `a7eec0d` by a one-field `08 02` write to any bank without the `08 11` companion ([current transaction](#studio-verified-writes-and-saves)); the trials below remain the hardware evidence for these pairs, and the Studio round `claude-studio-activate-layer-…` later activated M3 directly from M2.* The **Magnetic bank** picker only chose which bank to read. After a live snapshot, **Activate M1/M2/M3** was a separate device action on the same bound HID device. Studio allowed M1 ↔ M2 and M1 ↔ M3 only. It required firmware 1.5.7, the complete measured `DEV_INIT` with Programming 1 and the expected source bank, the original three 1,052-byte bank images, and the measured FPS 10000 and all-zones-on brightness-255 images. An altered M2 RT Head or other custom setting did not qualify for activation. A mismatch sent no settings report. For each allowed transition it sent the captured `08 02` plus the unchanged `08 11` companion, without a Programming edit, teardown, restart or per-key write. Afterwards the requested `DEV_INIT` had to match exactly, and all three raw banks and both lighting pages had to remain byte-identical. It replaced the snapshot only after verification and HID close. An unconfirmed switch cleared the snapshot and never automatically retried or returned to the original bank.

An independent Windows Ego WebHID probe first verified this pair and both round trips in `strict-magnetic-select-webhid-20261122-134208.pcap` (SHA-256 `4ded5dd06951453af00d07578ebac8a98645e8b4a2fe8341769134ac193b5152`). On the production Studio build at 1280 × 720, Windows Ego Browser displayed each confirmed bank and closed the HID handle after each activation. `strict-magnetic-select-studio-20261122-134406.pcap` (SHA-256 `9c3079bccf474bf5a3386681df3c6e8d3d548c3cdfad92a4f3a7c55b5a1062d0`) contained the following four and only four settings/lighting pairs, each with matched status-zero USB completions immediately following the submissions. Request numbers for full readback are shown below.

| Transition | `08 02` / `08 11` OUT | `DEV_INIT` before → after | M1 / M2 / M3 before → after | `0x06` before → after | `0x11` before → after |
| --- | --- | --- | --- | --- | --- |
| M1 → M2 | 1911 / 1913 | 569 → 1927 | 749 / 1109 / 1469 → 2107 / 2467 / 2827 | 1823 → 3181 | 1901 → 1937 |
| M2 → M1 | 4627 / 4629 | 3285 → 4643 | 3465 / 3825 / 4185 → 4823 / 5183 / 5543 | 4539 → 5897 | 4617 → 4653 |
| M1 → M3 | 7343 / 7345 | 6001 → 7359 | 6181 / 6541 / 6901 → 7539 / 7899 / 8259 | 7255 → 8613 | 7333 → 7369 |
| M3 → M1 | 10059 / 10061 | 8717 → 10075 | 8897 / 9257 / 9617 → 10255 / 10615 / 10975 | 9971 → 11329 | 10049 → 10085 |

Only `DEV_INIT[11]` changed in every leg, and the final M1 scene matched all six original images. The archive-backed browser regression (`tests/magnetic-activation.browser.mjs`, deleted in `e50ca5f`) also verifies that picking and reading M3 does not activate it, an initial M3 trailer mismatch prevents both writes, and the same mismatch in readback prevents any follow-up activation. This did not establish direct M2 ↔ M3 (later exercised by Studio in `claude-studio-activate-layer-…`), activation from other configurations, power-loss persistence or broader magnetic record writes.

### Stock M2 rapid-trigger write and restoration

With the stock **Key Range** second icon active, the on-screen Space record `(4,5)` already had RT enabled. The **RT** editor's single-record **Save** changed only Head `0.750 → 0.745` (raw `150 → 149`) and subsequently restored it. `m2-space-head-apply.pcap` (`3fe1b0a7c7c4aad6`) captured frame 705 `08 31 01 01 04 05 01 95 00 40 01 04 01 b4 00 1e 00 00 00 00`; `m2-space-head-restored.pcap` (`a23439fe4eb6dc63`) captured frame 1417 with byte 7 changed back to `96`. IRP-matched OUT completions at 706/1418 have status zero. IN frames 707/1419 match the exact receipt shape `00 ca 00 00 00 00 00 00 00 00 00 00 ff 00 00 08 01 00 19 00`.

Independent full reads after closing MMPanel showed only M2 byte 912 changed on apply, with M1 and M3 unchanged. After restoration all three 1,052-byte banks were byte-for-byte identical to their original preimages and the device reported active M1 (`0`). M2's separately reported CRC did not return to its original value (`0xba07ffaf → 0x3b80de74`); it is not a substitute for the raw comparison. This proves a scoped stock RT-head round trip, not a general M2 AP path, an M3 edit, or physical actuator behavior.

*Former writer, deleted in `a7eec0d`:* Studio exposed only the opposite value (149 or 150) for the exact active-M2 Space record: RT flag 1, RT press 320, RT release 260, fixed press 180, fixed release 30, fixed dead 0. It did not select a bank. On the same device, Studio read `DEV_INIT` and all three banks before and after the one type-1 report. The fresh M2 bytes had to match the selected snapshot and still hold the exact opposite Space state, with active magnetic index 1 and a measured Programming index (0–2). After the observed acknowledgement, only the requested M2 Space Head bytes could differ; every byte of M1, M3 and `DEV_INIT` had to be unchanged. CRCs were not compared. Unconfirmed writes invalidated the UI snapshot without retrying or restoring.

The real Windows Chrome check at 1280 × 720 (`m2-space-head-studio.pcap`, SHA-256 prefix `8153efd97f07f518`) produced only two browser settings reports, frames 3791/7779, with matching M2 receipts 3793/7781. Earlier stock traffic in that file includes the M2 select and the unchanged lighting payload. IRP-matched completions 3792/7780 have status zero. Full M2 reads at 3437–3787 and 4347–4697 bracket the first write, and 7425–7775 and 8335–8685 bracket the reversal. These pairs differ only at byte 912 (`150→149→150`), and the full three-bank reads after each write confirm M1/M3 unchanged and exact final restoration. Offline replay through the current state reader matched all 1,899 send/receive events across the three complete walks in that capture (713–1977, 4701–5965, 8689–9953), including exact HAND bytes using the captured tails. `DEV_INIT` and both non-target banks matched in all three. These archived full walks were separate from the write-bound M2 walks. A 1280 × 720 Chromium regression (`tests/m2-space-head.browser.mjs`, deleted in `e50ca5f`) splices them around the captured report and receipt using mock HID. Each branch consumes all 1,721 events, sends exactly one simulated write, and closes the device. The clean replay offers the reverse edit; an injected change to the M3 trailer reports an unconfirmed write and does not offer reversal. This verifies the current single-session Studio path in replay, not a new hardware transaction. The follow-up `m2-space-head-studio-return-m1.pcap` (`e89404b5f653542e`) confirmed the return from active M2 to M1 and the same three raw banks after the stock panel exited, with no magnetic edit report.

A separate production Windows Ego trial at 1280 × 720 verified the current stricter transaction end to end. It started at the measured M1 baseline, activated M2, changed Space Head `150 → 149 → 150`, then activated M1 only after M2 readback matched the original bank. `strict-m2-space-strict-studio-20261122-134526.pcap` (SHA-256 `65bda426842f7b816359bbb0b32fb31cc5300547a8521d507475829d8a6ddd6e`) contains only activation pairs at 1911/1913 and 9699/9701 plus the type-1 frames shown below. Both sends received status-zero USB completions and the measured `00 ca` input receipt.

| Space RT Head | OUT / completion / receipt | Full M2 requests | `DEV_INIT` requests | Full M1 and M3 requests |
| --- | --- | --- | --- | --- |
| `150 → 149` | 4535 / 4536 / 4537 | 3821 → 5091 | 3281 → 4551 | 3461 / 4181 → 4731 / 5451 |
| `149 → 150` | 7071 / 7072 / 7073 | 6357 → 7627 | 5817 → 7087 | 5997 / 6717 → 7267 / 7987 |

Only M2 byte 912 changed. `DEV_INIT`, M1, and M3 were identical around each edit. The final post-activation reads matched all six original images; the browser closed its handle. No other record or value was exercised.

In stock M3, Space opens the RT editor and displays Head `0.250`, Trig `0.150`, Release `0.150`. The corresponding raw record was `(4,5, rtFlag=0, rtHead=50, rtPress=30, rtRelease=30, fixedPress=180, fixedRelease=30, fixedDead=0)`. The RT view offered Save and the separate restart action but no explicit RT-off switch. The trial exited without saving and returned to M1. `m3-space-rt-navigation.pcap` (`fc3bcfd5c39d055b`) has the select/return at 701/705, no `08 31` report, and post-exit reads matching all three banks. Reopening the editor is not evidence of a write. The [stock RT and Reset paths](MMPanel_STATIC_ANALYSIS.md#magnetic-rt-open-save-and-reset) do not offer a verified restoration of that original RT-off record. A scan of 120 distinct classic pcap files (106 descriptor-attributed) found 22 complete M3 reads across 20 captures. Every 1,052-byte image had SHA-256 `7716ac1eb6732383e80f207ebfc2a2fbcd97c3165317d2dcf2a76719c666fc24` and all 75 RT flags zero. This archive contains no already-RT-on M3 record to which the tested stock M2 Save and reversal could be adapted without changing the flag. It does not establish the state of another unit or a future session. The stock UI limitation stands, but an independent type-1 frame carrying `rt_on = 0` [restored this exact RT-off record on M3](#magnetic-bank-selection-byte-m3-writes-and-rt-off-restoration).

### Magnetic bank selection byte, M3 writes and RT-off restoration

In `claude-a-magnetic-…` the native harness wrote Space `(4,5)` with the type-1 frame `08 31 01 <bank> 04 05 <rt_on> <head> <down> <up> <fix_down> <fix_up> <fix_dead>` (six LE16 values). The Space record is record 65, so its `rt_on` is full bank offset 910 and `fix_down` is 918. Every step was checked against complete images of `DEV_INIT`, all three banks and the ten snapshot pages.

| Active bank | Frame byte 3 | Change | Receipt | Complete readback |
| --- | --- | --- | --- | --- |
| M1 | `02` | `fix_down` 180 → 190 | `00 c9 …` | Only M3[918] `b4 → be`; the original frame restored M3 exactly |
| M1 | `01` | `fix_down` 180 → 190 | `00 c9 …` | Only M2[918]; restored exactly |
| M3 | `02` | `fix_down` 180 → 190 | `00 cb …` | Only M3[918] |
| M3 | `02` | `rt_on` 0 → 1 (with `fix_down` 190) | `00 cb …` | Only M3[910] `00 → 01` |
| M3 | `02` | Original record `(0,50,30,30,180,30,0)` | `00 cb …` | M3 equal to its original image byte for byte |
| M2 | `01` | Same three steps | `00 ca …` | Only M2[918], then M2[910], then the original M2 image |

`MAG_CFG_KEY_LAYER` (byte 3) selects the target bank independently of the active bank, and the receipt's byte 1 follows the active bank. The activations used the bare captured `08 02` frame with byte 13 set to `02`, `01` or `00` and no `08 11` companion; each changed only `DEV_INIT[11]`. After each return to M1 the complete scene matched the original. No type-2 reset, type-7 aggregate or save command was sent, so these edits are RAM-only.

The magnetic single reset `08 31 02 02 04 05` (M3, Space; `claude-m-subcommands-…`, receipt `00 c9 …` with M1 active) changed only M3[910] `00 → 01`. The firmware reset default is therefore `rt_on 1, head 50, down 30, up 30, fix_down 180, fix_up 30, dead 0`, not the host `MagCfgReset` literals `0/50/50/50/200/100/10`. A single set with the original record restored the bank exactly. On a bank whose records are RT-off, a reset is not a restoration.

This verifies, for one record and raw values on firmware 1.5.7, M3 writes, writes to an inactive bank, and exact restoration of an RT-off record on M3 (and M2) by an independent type-1 frame. It does not establish physical behavior, other records or the aggregate path. Saving an inactive-bank M3 edit with `08 cb 02 <token>` was later [verified across a host-side restart](#host-side-restart-experiments). The [current Studio transaction](#studio-verified-writes-and-saves) exposes these writes; its round `claude-studio-mag-m3-…` repeated the inactive-bank M3 Space write, its restoration and `08 cb 02` on hardware.

## Observed remap write (Programming tab)

Two scoped USBPcap sessions on 2026-11-21 recorded the stock MMPanel 4.64 Programming tab while the operator changed and reset one key. The stock UI does not have an Apply button for this screen: the flow is select key → `modify` → press the target key → `저장` (save), and `reset` clears the binding.

Two saves that differed only in the target key produced one differing payload byte, so the record layout is partly pinned:

```
OUT 08 e1                                        write begin
OUT 08 03 01 00 00 00 00 05 00 00 03 05 00 00 00 00 01 00 00 00   5 -> G
OUT 08 03 01 00 00 00 00 05 00 00 03 06 00 00 00 00 01 00 00 00   5 -> H
IN  00 c8 00 c9 ...                             ack
OUT 08 c8 00 <4-byte value>                      stock-supplied token
OUT 08 e2                                        write end
OUT 08 03 02 00 00 00 00 05 00 00 00 ...         table-0x02 record
OUT 08 c8 00 ea ad 4c 74
OUT 08 f2
OUT 08 e2 ff
```

Byte 4 of the 17-byte payload carries the edited record index (`0x05` for the key labelled `5`), and byte 8 carries the target column (`0x05` for `G`, `0x06` for `H`, and `0x01` for `A` in a separate session). Byte 3 took `0x00` and `0x02` in two stock sessions; its role is not established by that comparison. The verified layer selection uses a [separate frame](#the-three-layers-are-three-pages).

**Correction from the dictionary and complete-page trials.** Payload byte `d[k]` is logical byte `k + 3`. `d[3]` is `KEY_ROW` and `d[4]` is `KEY_COL`: the zero-based source row and column, not a record index. The key labelled `5` is `(0,5)`, so `d[4] = 5` only coincides with its column. The `02` seen at `d[3]` in the A session is consistent with a row-2 source key, which that capture does not identify. `d[7]`/`d[8]` are `DES_ROW` (one-based) and `DES_COL` (zero-based). See [record addressing](#programming-record-addressing-and-complete-page-readback).

An early interpretation treated `08 c8 02 <value>` as a mandatory guard. The [full-session capture](#full-startup-capture-and-the-unresolved-guard-value) shows that its value was not the checksum just read at startup, and the independent remap below succeeded without a `c8` frame. `08 c8` is `KEY_M3_CRC`, the [layer-3 page save](#persistence-and-save-commands): the edit applies without it but is not stored.

The startup page response is a fragment stream of the form `08 00 <op> <total:LE16> <index:LE16> <len> <data>`. The initial captures included `0x02` and `0x13` (401 × 8 B each), `0x06` (19 × 2 B), `0x07` (63 × 6 B), `0x09` (9 × 10 B), `0x0d` (19 × 4 B) and `0x18` (38 × 6 B). The initial comparison used startup reads from different device states, not immediate reads around the edit. It found unchanged bodies but changed leading values (`e5bbf54c → eaad4c74` for `0x02`, `8c171fcb → b4c0dae0` for `0x13`). `zlib.crc32` of the body matched none of those values. The original scoped PCAPs were deleted after extraction; later before/after reads verified the binding on the selected layer's page.

### Verified remap write

The tested independent remap used three reports and landed despite receiving no reply:

```
OUT 08 e1                                            write begin
OUT 08 03 01 00 00 00 00 05 00 00 03 07 00 00 00 00 01 00 00 00    record: key 5 -> row 3, column 7
OUT 08 e2                                            write end
```

The 17 payload bytes are addressed as `d[0..16]` after the `08 03 01` prefix. Only four positions are proven, and every other byte is zero exactly as the stock client sends it:

| Payload byte | Meaning | Observed effect for key 5 on page `0x13` |
| --- | --- | --- |
| `d[4]` | `KEY_COL`, zero-based source column (`d[3]` is `KEY_ROW`, here `0`) | selects key `(0,5)` when set to `0x05`; record `(row, col)` starts at full offset `8 + 64 × (row × 15 + col)` |
| `d[7]` | `DES_ROW`, one-based target row (1–5) | `page[225]`, full `[337]` `mod.key_row` |
| `d[8]` | `DES_COL`, zero-based target column (0–14) | `page[226]`, full `[338]` `mod.key_col` |
| `d[13]` | `MODE`, `1` for a binding | full `[345]` `mod.mode`, omitted from the projection; required for the row/column pair to apply |

The middle column was originally inferred from the projection; the names and full offsets come from the later [dictionary and complete-page trials](#programming-record-addressing-and-complete-page-readback).

Proof on firmware 1.5.7, key 5 on the experimental layer, every step judged by re-reading page `0x13`:

```
before      page[225] = 0x01  page[226] = 0x05     (key 5 bound to itself)
write J     page[225] = 0x03  page[226] = 0x07     (key 5 -> row 3, column 7)
write back  page[225] = 0x01  page[226] = 0x05     (restored, page identical to before)
```

For this key the writes left the other bytes unchanged, including `page[238] = 0x1e` and `page[262..263] = 0x14 0xff`. This does not establish that other slots leave the same fields untouched.

The key-5 offsets do not establish a fixed stride. On key 21, the `mode = 1` record changed `page[910]` (`0x06 → 0x03`) and `page[913]` (`0x00 → 0x01`), and also changed `page[937]` from `0x02` to `0x01` and `page[938]` from `0x06` to `0x15` (decimal 21). Subsequent `mode = 0` writes did not reverse the latter pair. A stock save later returned it to `(2, 6)`, the stock row and column for key 21. The pair's meaning is unverified. Key 21 is outside the supported writer scope.

**Explanation from the record layout.** "Key 21" was `KEY_ROW 0`, `KEY_COL 21`, a column outside the 15-column row. The flat index `0 × 15 + 21` is record `(1,6)` (stock label `Y`), whose record starts at full offset 1352. The four projected offsets are its full `[1362]` `mod.key_col`, `[1369]` `mod.mode`, and `[1405,1406]` `dks.key_row`/`dks.key_col`. The default DKS target of `(1,6)` is `(2,6)`, and the collateral pair `(1, 21)` equals `(KEY_ROW + 1, KEY_COL)` from the frame. This is consistent with the firmware resetting the record's DKS target to a default computed from the frame coordinates; for an in-range key that default equals the stored value and leaves no difference. Record `(0,21)` does not exist, so this was never a valid key address. Studio keeps it blocked.

*Former writer, deleted in `988f9cc`:* The Studio action **Write remap** used `encodeJ2w68RemapSession` and `remapJ2w68BindingOnOpenHidDevice`. Its verification scope was key 5 on layers 1/2/3 (`0x02`/`0x04`/`0x13`, projected offsets `[225,226]`) and key 6 on layer 1 (`0x02`, `[269,270]`). It required the requested pair to change on the selected page and checked the complete candidate image for collateral differences. Only the opaque token, target pair and the recorded form of the target `mod.mode` change (`0→1`) were allowed. The mode byte could also stay unchanged; a mode-only change did not confirm a target remap. An unexpected diff was reported as an unconfirmed write that might have changed the keyboard; no guessed restoration was sent.

### A DKS record on the same page family

The Programming screen's `DKS` action produces the same three-frame session and the same `08 03 01 <17 bytes>` record shape as a plain remap, with one extra field set. Captured on 2026-11-21 with key `5` selected, the `DKS` action chosen, and the physical `Z` key pressed as the target:

```
OUT 08 e1
OUT 08 03 01 00 00 00 00 05 04 00 04 01 00 00 00 00 00 14 00 00
OUT 08 c8 00 eb 90 01 9e          the checksum value the stock client supplies
OUT 08 e2
IN  00 c8 ... / 00 fe ...          acknowledgements
OUT 08 03 02 00 00 00 00 05 00 00 00 00 00 00 00 00 00 00 00 00
OUT 08 c8 00 d2 ad 1d 90
```

Payload positions against the remap record: `d[4] = 5` is the record index, `d[5] = 0x04` is the command type (`0x00` for a plain binding), `d[7] = 4` / `d[8] = 1` is the target key (`Z`, the fourth letter row's first column), `d[13] = 0` where a binding sends `1`, and `d[14] = 0x14` matches `dks.interval = 20` in the host cache.

Two page reads bound what the device actually keeps. With the assignment saved, and again after the panel's `Reset` (the curved-arrow icon; the floppy icon is the save), page `0x13` differs by exactly one body byte:

```
page[220]  saved = 0x04   reset = 0x00
```

`page[220]` sits five bytes before key 5's binding pair at `page[225]`/`page[226]`, so a record is laid out `[type][…][row][column]`. The reset clears only that type byte: the binding pair was untouched by both operations. The target key is **applied by the firmware even though no page records it.** With key 5 assigned a DKS whose trigger was `Z`, every release of `5` injected `z` into the focused window after a 0.4 ms delay and held it for 18.7–21.1 ms, repeated on three presses, and the pulse length matches the interval value the panel sends. So the panel's trigger field is real, and the trigger key is stored somewhere the page reads do not expose.

Every readable selector was then swept to make sure nothing was missed: `0x00`, `0x01`, `0x02`, `0x04`, `0x06`, `0x07`, `0x08`, `0x09`, `0x0d`, `0x0f`, `0x11`, `0x13`, `0x18` and the bank pages `0x19`/`0x1a`/`0x1b` (704 bytes each) all answer, and selectors with no page echo the previous page header instead. Reading all of them with the DKS saved and again after the reset showed the only content difference anywhere is `page[220]` on page `0x13`. The trigger key was not identified in the bytes returned by that sweep. The physical test rules out the earlier claim that the device ignores it; the sweep's projection does not rule out storage in omitted bytes.

The trigger survives a power cycle. The SU68 was unplugged and reconnected, and the next three presses of `5` again injected `z` after 0.4 ms for about 19 ms each. So the trigger key and the interval are held in device flash, not in panel memory and not in RAM alone.

What follows is that the page read is a partial view (see the correction below: the projected read was partial, the complete page is not). Every answerable selector was read with the trigger saved and again after the reset, and the only content difference in the whole space is `page[220]` on page `0x13`; the trigger key is simply not part of what the device serialises back. A client can therefore *write* a trigger (command-type record with the trigger row and column) but can never read it back, so it can neither display nor back up an existing assignment. That also explains why the stock panel keeps the assignment in its own cache file rather than re-reading it.

The DKS target key did not appear anywhere in the page diff. A second save on the same key with a different target (`X` instead of `Z`) made page `0x13` byte-identical to the `Z` save, and page `0x02` was unchanged as well, so the device does not record the chosen target in either page we can read; only the type byte distinguishes a DKS assignment. Pages `0x06`, `0x07`, `0x09`, `0x0d` and `0x18` were byte-identical across the save, the reset and the earlier baseline.

**Superseded by the complete-page read.** These sweeps compared only the eight advertised bytes of each fragment. In `dks_key_t` the trigger is stored at record offsets 53/54 (`dks.key_row`, one-based, and `dks.key_col`), which for key `(0,5)` are full `0x13[381,382]`; both lie in the four bytes per fragment that the projection drops. A native DKS write on layer 3 with trigger `X` changed exactly full `[328]` `00 → 04`, `[381]` `01 → 04` and `[382]` `05 → 02` ([record addressing](#programming-record-addressing-and-complete-page-readback)). The trigger **is** serialized in the complete page. The conclusion that a client cannot display or back up a trigger applied only to the projection. The `Z`/`X` comparison above was made on the projection as well, so it does not show that the two saves were identical in full.

The first reading of page `0x02` was wrong and the later layer experiments replaced it. Writing a verified binding to key 5 while the stock panel had layer 3 selected changed `page[225]` and `page[226]` on `0x13` and left `0x02` byte-identical — but that is because `0x13` is the layer-3 table, not because `0x02` is a stored copy. Selecting layer 1 puts the same record write on `0x02` and selecting layer 2 puts it on `0x04`; see [the three layers are three pages](#the-three-layers-are-three-pages).

Other changes on `0x13` during the first save were `page[737]`/`page[738]` from `00 00` to `02 02` and `page[13]`/`page[17]` from `00 00` to `01 ff`. The reset did not revert these four bytes.

### The DKS record, verified end to end

A DKS assignment is a command-type record in the same three-frame session as a remap, and the device is now written from this client rather than only read:

```
OUT 08 e1
OUT 08 03 01 | 00 00 00 00 | 05 | 04 | 00 | 04 01 | 00 00 00 00 | 00 | 14 | 00 00
OUT 08 e2
                 keyslot    type      trigger  row column        ms
```

Three writes fixed the field map by diffing the page after each one, with everything else confirmed by a physical press:

| payload | page | meaning |
| --- | --- | --- |
| `d[4]` | — | `KEY_COL`, zero-based source column (with `KEY_ROW` `d[3] = 0`); it equals the label only for number-row keys |
| `d[5]` | `page[220]` for key 5 (full `[328]`) | `KEY_MODE`, `0x04` = DKS |
| `d[7]`/`d[8]` | full `[381]`/`[382]` for key 5 | trigger row (one-based) and column, stored in `dks.key_row`/`dks.key_col`; outside the advertised projection, not unserialized |
| `d[14]` | `page[262]` for key 5 (full `[390]`) | `KEY_DKS_INTERVAL`, pulse length in milliseconds |

The first version of this table read `d[4]` as a one-based key number and the trigger as never serialized; both conclusions came from the advertised projection and are corrected above.

Writing interval `0x32` changed `page[262]` from `0x14` to `0x32`; writing `0x14` changed it back. Clearing uses `08 03 02` plus 17 payload bytes, with only `d[4]` set to the key index. In this test it changed `page[220]` back to `0x00` and left the interval intact. All three writes succeeded without the stock client's `08 c8` frame.

The behaviour matches the fields exactly. With key 5 assigned trigger `Z` the device injected `z` 0.4 ms after every release of `5` and held it for 18.7–21.1 ms, which tracks the interval; after assigning trigger `X` from this client the injection became `x` for 18.1–19.0 ms; after the clear, releasing `5` injected nothing at all. The assignment also survived an unplug and reconnect, so it is stored in device flash. *Superseded: this retention result was not reproduced. In controlled [host-side restart runs](#host-side-restart-experiments) a Programming-1 remap wrapped in `08 e1`/`08 e2`, and a bare remap followed by `08 e2`, both reverted, and `08 e1`/`08 e2` alone changed no image. Only the `KEY_M*_CRC` save stores a Programming page. No capture covers the interval between this historical write and the reconnect, so an unrecorded save (for example by the stock panel) cannot be excluded.*

The one hard limit is readback. Every answerable selector was swept — `0x00`, `0x01`, `0x02`, `0x04`, `0x06`, `0x07`, `0x08`, `0x09`, `0x0d`, `0x0f`, `0x11`, `0x13`, `0x18` and the bank pages `0x19`/`0x1a`/`0x1b` of 704 bytes each; selectors with no page echo the previous page header instead — and the only bytes a DKS save moves anywhere are `page[220]` and `page[262]` on page `0x13`. No trigger field was identified in the sampled bytes. The client cannot currently display, back up, or restore the trigger; clearing an assignment is not restoration. The sweep used the advertised bytes only, not the [full fragment payload prefix](#fragment-projections-and-candidate-record-layout). The stock panel avoids this by keeping the assignment in its own cache file. The complete page does contain the trigger (`dks.key_row`/`dks.key_col`, full `[381,382]` for key 5), and a native single reset restored the whole page including that pair; see [record addressing](#programming-record-addressing-and-complete-page-readback). The current Studio transaction verifies the complete page, including that pair.

A first attempt at this write failed because it sent `d[5] = 0` with zeroed row and column, which the device accepted as a different record and which damaged `page[262]`. A stock save plus Reset repaired it, and the lesson is recorded here: never send a command record with a zero type; use the table-`0x02` clear frame instead.

### The three layers are three pages

The stock panel has three layer icons above the keyboard grid. The layer setting is a bare `08 02` frame with no begin/end wrapper. Stock Programming selection also sent a separate `08 11` lighting report in the capture below; replay observations of the bare frame are distinct from the stock transaction:

```
OUT 08 02 05 00 <layer - 1> 01 01 00 01 0a 01 37 00 00 01 00 00 00 00 00
```

Byte 4 is the zero-based layer index. What makes this family matter is that each layer is a *different page*, not an offset inside one page:

| layer | frame byte 4 | key table page |
| --- | --- | --- |
| 1 | `00` | `0x02` |
| 2 | `01` | `0x04` |
| 3 | `02` | `0x13` |

A record write lands in whichever table is live, so the same `08 03 01` frame is confirmed on a different page per layer. That also explains the earlier confusion about page `0x02`: it is not a stale copy of `0x13`, it is the layer-1 table, and it only looks idle because the stock panel had layer 3 selected.

The verification runs read the candidate pages after each write:

- layer 1 selected, key 5 written as row 2 / column 3 → only `page[226]` of page `0x02` moved (`05` → `03`), pages `0x04` and `0x13` were byte-identical; the clear restored it.
- layer 1 selected, key 6 written as row 1 / column 1 → only `page[270]` of page `0x02` moved (`06` → `01`); the clear restored it.
- layer 2 selected, key 5 written the same way → only `page[226]` of page `0x04` moved; the clear restored it.
- layer 3 selected, key 5 written the same way → only `page[226]` of page `0x13` moved, which is the behaviour documented below.

The experiments confirmed layer routing by reading the candidate pages. A separate stock capture, `layer-e32.pcap` (SHA-256 prefix `b0d48bbc53343e83`), starts with a complete `DEV_INIT` at request 8067: `050002010100010a013700000100` (Programming layer 3, magnetic M1). The advertised projection `05000100` omits both indices. The capture shows the panel send Programming indices `1`, `0`, and `2` at frames 10725, 11273, and 11577 respectively. Each is immediately followed by `08 11` at frames 10727, 11275, and 11579 carrying `ffffffff000101010001400100010a070850`, identical to the full lighting page read at request 8079. There is no later complete `DEV_INIT` or `0x11` read in that capture. The repeated payload therefore does not prove lighting preservation or that the companion is required. The later `fx1-e33.pcap` (SHA-256 prefix `4779c09a874e0ae0`) reports Programming layer 1 at `DEV_INIT` request 19705, but the capture gap prevents attributing it to a particular selector write.

Across 101 attributed captures (115 distinct files by SHA-256 from `captures/` and the top level of `/tmp`), 171 complete `DEV_INIT` pages reported 159 layer-1 and 12 layer-3 states, with no layer-2 state. Nine of 54 `08 02` submissions carried a nonzero Programming index: one layer-2 request above and eight layer-3 requests across `layer-e32`, `zone-e30` and `zone2-e31`. No complete before/after `DEV_INIT` pair in the same capture brackets a Programming-only transition. This absence is scoped to this archive; it does not invalidate the separate page-routing trials.

The separate **Read active layers** action now displays `DEV_INIT` offsets 2 (Programming) and 11 (magnetic) from the full 14-byte image. The real-device Studio read verified the layer-1/M1 display only. The captured selector carries the full 14-byte `DEV_INIT` image at logical bytes 2–15, followed by four zero bytes. It hard-codes logical byte 13 (magnetic bank) to `00`. *Former selector guard, deleted; Studio now selects a layer with a one-field `08 02` write verified against `DEV_INIT` ([transaction](#studio-verified-writes-and-saves)):* Studio checked a fresh complete `DEV_INIT` before replaying the selector: all bytes had to match the measured active-M1 configuration except the current Programming index, which had to be 0–2. An active M2/M3 bank or any unfamiliar setting blocked even the selector. After sending the bare frame, Studio required the full expected `DEV_INIT` before sending a remap, DKS, FN, media, clear, or counter-strafe record. An uncertain selection stopped without a retry or restoration. The ensuing write still checked its own Programming page. In desktop Chromium at 1280 × 720 with mock HID, the Studio remap action blocked an active-M2 preimage without sending a selector, stopped after one selector and no record when readback reported M3, and confirmed a layer-1 remap only after exact `DEV_INIT` readback. This is not a new hardware trial; the guard did not verify unchanged magnetic-bank contents or lighting pages.

An isolated Windows Ego browser trial used Studio's bare Programming selector, with no accompanying lighting report or assignment traffic. On SU68 1.5.7, `strict-programming-selector-webhid-20261122-135419.pcap` (SHA-256 `424381e437c61a1064ce4cdd1a609644f226d1e4eac9a9231767a862fc5e5f5a`) recorded only two settings submissions: `08 02` at 6193 (layer 1 → 2) and 18559 (layer 2 → 1), each followed by a status-zero completion. Full `DEV_INIT` reads at 6183/6195 and 18549/18561 changed only Programming index byte 2 (`00 → 01 → 00`). Around both legs the three full Programming pages, three magnetic banks and both lighting pages matched the independently captured baseline exactly. The handle closed with the original configuration restored. This verifies selection and its inverse in the measured scene, not a layer-2 record edit, direct evidence for other settings values, or mode-byte recovery. A later native trial [edited and exactly reset a layer-2 record](#programming-record-addressing-and-complete-page-readback), including `mod.mode`, against complete pages.

After the operator's restoration in the earlier record trial, pages `0x02` and `0x13` matched their baselines byte for byte, token included. Selectors `0xc1`, `0xc2` and `0xc8` still reported `ce 7e 22 74`, `e2 19 3c 96` and `af ff 07 ba`; `0xc8` is the magnetic M2 CRC, not the layer-3 page token. Selector `0x14` did not return a page.

The served page reports the layer in its own words: `Record 5 on layer 1 now targets row 2, column 3 (confirmed by page 0x2 readback).` followed by `Record 5 on layer 1 now targets row 1, column 5 (confirmed by page 0x2 readback).` when the original binding was written back.

### The per-key type byte and the three record families

A key's Programming assignment uses a *type* plus family-specific fields. Observed offsets differ by slot: key 5's type is at `page[220]`, while key 6's fields include `page[264]`, `page[269]`, `page[270]` and `page[273]`. The supported writer uses the observed offsets, not a general slot formula. The [`key_t` layout](#wire-structures) removes the apparent irregularity: records are 64 bytes apart, and the projection drops four of every twelve bytes. Key 6's projected offsets are full `[396]` (`layer.layer_num`), `[401,402]` (`mod.key_row`/`key_col`) and `[409]` (`mod.mode`), the same fields as key 5's full `[332]`, `[337,338]` and `[345]`; key 6's `mode` byte (full `[392]`) is not projected, while key 5's `layer_num` is not.

MOD (a binding), FN and media were captured from the stock panel in one session, each using `08 e1`, `08 e2` and a stock `08 c8 00` token frame. These and the separately observed DKS record were independently replayed:

| family | payload | page effect for key 5 |
| --- | --- | --- |
| binding | `d[5]=00`, `d[7]=row`, `d[8]=col`, `d[13]=01` | `page[225]` = row, `page[226]` = col (full `[337,338]`; `mod.mode` at full `[345]`) |
| FN (type 3) | `d[5]=03`, `d[6]=01` | `page[220]` = `0x03` only (`d[6]` is `LAYER_NUM`, stored at unprojected full `[332]`) |
| media (type 2) | `d[5]=02`, `d[6]=type`, `d[7]=index` | `page[220]` = `0x02`, `page[222]` = `d[6]`, `page[223]` = `d[7]` (`MEIDA_BYTE`/`MEIDA_DATA` into `media.index`/`media.data`) |
| DKS | `d[5]=04`, `d[7]`/`d[8]` = trigger, `d[14]` = ms | `page[220]` = `0x04`, `page[262]` = ms; trigger at unprojected full `[381,382]` |

The binding, FN, media and DKS controls use the same table-`0x02` clear record, with only the key index set. This result does not extend to [macro clearing and its residue](#macro-transfer-framing-and-layer-1-readback).

The labels come from the operator's own sequence in that captured session, MOD then FN then MEDIA, which is also the order the three set/clear pairs appear in the capture.

The observed FN (type 3) readback did not distinguish values of `d[6]`: writing `0`, `1` and `2` each produced only `page[220] = 0x03`. The layout places `layer.layer_num` at full `[332]`, which the projection omits, so this comparison could not have seen the value; a later complete-page trial [read it back](#fn-media-and-hook-sub-commands): `layer_num` took the sent value. For media (type 2), writing `d[6]=4` moved `page[222]` from `0x01` to `0x04`, and writing `d[7]=5` moved `page[223]` to `0x05`.

MOD turned out to be the plain binding family rather than a fourth command: the captured record was `d[5]=00`, `d[7]=04`, `d[8]=00`, `d[13]=01`, which wrote `page[225]=0x04` and `page[226]=0x00`. Replaying it and pressing key 5 made the keyboard send report `01 02 00 …` on the keyboard collection — modifier byte `0x02` (left Shift) with no keycode. This was first read as "column 0 addresses a modifier slot". The corrected reading: `DES_ROW` is one-based and `DES_COL` zero-based, so `(4,0)` is zero-based `(3,0)`, the physical left Shift key in the [stock layout](MMPanel_STATIC_ANALYSIS.md#stock-magnetic-key-coordinates). The binding made key 5 act as left Shift; column 0 is an ordinary physical column, not a special slot. Studio accepts column 0 in the remap controls and labels it a modifier slot; only `(4,0)` has been observed there.

*Former writer:* Studio restricted the DKS, FN, media and shared clear actions to key 5 on explicitly selected layer 3; the current transaction writes them on any stock-labelled key of the active layer. It read page `0x13` first and did not send an assignment record if the existing type was a macro or unrecognized. Readback checked the type at `[220]`, media fields at `[222,223]`, and the DKS interval at `[262]` as applicable, rejecting unrelated content changes. It did not verify the DKS trigger, although the complete page stores it at full `[381,382]`. The clear checked the known assignment fields, not complete restoration of the page: a DKS clear leaves the interval, while the tested binding clear restores the pair to defaults (`225:04->01`, `226:00->05`).

All three families were replayed from this client and confirmed by readback in the served Studio page: `Record 5: FN applied (page changed at 220 to 0x3)`, then cleared back to zero, then `Record 5: Media applied (page changed at 220, 223 to 0x2, 0x2)`, then cleared again, leaving page `0x13` byte-identical to its pre-test content, token included.

The same type-3 write on key 6 touched `page[264]` and `page[270]` rather than the key-5 fields. That slot is outside the FN writer's supported scope. They are full `[396]` (`layer.layer_num`) and `[402]` (`mod.key_col`) of record `(0,6)`; its `mode` byte at full `[392]` is not projected.

### Programming record addressing and complete-page readback

`claude-b-programming-…` checked every step against the complete 4,808-byte pages `0x02`, `0x04` and `0x13`, complete `DEV_INIT`, all three banks and the lighting pages. All records used the bare `08 03 01`/`08 03 02` frame with **no** `08 e1`/`08 e2` bookends; each was answered within 1 ms by a receipt whose byte 1 was the active layer's `KEY_M*_CRC` id (`c1`, `c2`, `c8`).

| Step | Frame (logical) | Complete-page result |
| --- | --- | --- |
| `KEY_MEM = 1` with Programming 1 active | `08 03 01 01 00 00 00 05 00 00 03 05 … 01 …` (key `(0,5)` → G) | Page `0x02` changed: `[337]` `01 → 03`, `[345]` `00 → 01`. `KEY_MEM` (byte 3) is ignored; the active `dev_cfg_t.key_layer` decides the page. |
| Single reset, same frame head | `08 03 02 01 00 00 00 05 …` | Page `0x02` restored byte for byte |
| Select Programming 1, 2, 3 | bare `08 02 05 00 <0/1/2> 01 01 00 01 0a 01 37 00 00 01 …` | Only `DEV_INIT[2]` changed |
| Remap A `(2,1)` → B on each layer | `08 03 01 <0/1/2> 00 00 02 01 00 00 04 05 00 00 00 00 01 …` | Only `[2001]` `03 → 04`, `[2002]` `01 → 05`, `[2009]` `00 → 01` on the active layer's page (`mod.key_row`, `mod.key_col`, `mod.mode` of record 31) |
| Single reset A on each layer | `08 03 02 <0/1/2> 00 00 02 01 …` | Page equal to its preimage (default records of the session baseline) byte for byte, on all three layers |
| DKS on layer 3, key `(0,5)`, trigger X, interval 20 | `08 03 01 02 00 00 00 05 04 00 04 02 00 00 00 00 00 14 …` | Only `0x13[328]` `00 → 04` (`mode`), `[381]` `01 → 04` and `[382]` `05 → 02` (`dks.key_row`/`dks.key_col`) |
| Single reset `(0,5)` on layer 3 | `08 03 02 02 00 00 00 05 …` | Page `0x13` equal to the preimage, including the DKS pair |

Thus the source key is addressed by `KEY_ROW` (byte 6) and `KEY_COL` (byte 7), both zero-based, and the record is at `8 + 64 × (row × 15 + col)`. `DES_ROW` is one-based and `DES_COL` zero-based, matching the default `mod` and `dks` pairs. `PROG_SINGE_RESET` restored the complete page exactly on all three layers, at least from these default-record preimages; it resets to the default record, not to an arbitrary previous record. Neither the `08 e1`/`08 e2` wrapper nor a `08 c8` frame is needed for the edit to apply. None of these steps sent a save, so they were RAM-only.

This supersedes the "record index" model and its per-slot offset tables for this firmware, verifies an exact layer-2 restoration for record 31, and makes the DKS trigger readable. Studio's former Programming writers used allowlists (key `(0,5)` on layers 1–3, `(0,6)` on layer 1, DKS/FN/media/clear on layer-3 `(0,5)` only) and projected-field checks. The [current transaction](#studio-verified-writes-and-saves) writes any stock-labelled key of the active layer, on a default record, and verifies the exact complete page.

### FN, media and HOOK sub-commands

`claude-m-subcommands-…` (SHA-256 prefix `e91a8161c5a821a9`) completed the single-key families on Programming 1, key `(0,7)` (record at full offset 456), against the complete snapshot:

| Frame (logical) | Page `0x02` change | After `08 03 02 … 07` single reset |
| --- | --- | --- |
| `08 03 01 00 00 00 00 07 03 01` (FN, `LAYER_NUM 1`) | `[456]` `00 → 03` (`mode`), `[460]` `ff → 01` (`layer.layer_num`) | Page equal to the preimage |
| Same with `LAYER_NUM 2` | `[456]` `00 → 03`, `[460]` `ff → 02` | Equal |
| `08 03 01 … 07 02 04 05` (media, `MEIDA_BYTE 4`, `MEIDA_DATA 5`) | `[456]` `00 → 02`, `[458]` `01 → 04` (`media.index`), `[459]` `00 → 05` (`media.data`) | Equal |
| `08 03 01 … 07 02 02 01 01` (`MEIDA_UP_CLEAR 1`) | `[456]`, `[458]` `→ 02`, `[459]` `→ 01`; the up-clear byte left no visible field | Equal |

FN `layer_num` and both media fields are therefore readable in the complete page. Receipts were `00 c1 00 c9 … ff 00` at byte 14. `08 e1` (`HOOK_OP`) and then `08 e2` (`HOOK_ED`) with no key pressed produced no reply and no change in any snapshot image.

### Macro transfer framing and layer 1 readback

Saving a macro entered with MMPanel's on-screen keys and assigned to `5` produced one `08 03 01` record (`d[5] = 0x01`) followed by four `08 04` step frames:

```
OUT 08 03 01 | 00 04 00 00 | 05 | 01 | 04 | 00 00 01 1e 00 00 00 00 00 00
OUT 08 04 01 04 00 00 00 01 05 00 04 00 01 00 00 00 00 01 03 01
OUT 08 04 01 04 00 01 00 01 05 00 04 00 41 00 00 00 00 01 03 00
OUT 08 04 01 04 00 02 00 01 05 00 04 00 38 01 00 00 00 01 03 01
OUT 08 04 01 04 00 03 00 01 05 00 04 00 51 00 00 00 00 01 03 00
```

Resetting the assignment sent the usual table-`0x02` clear for key 5 followed by a record whose command byte is `0x10`:

```
OUT 08 03 02 | 00 00 00 00 | 05 | 00 00 00 00 00 00 00 00 00 00 00 00
OUT 08 03 01 | 00 00 00 00 | 05 | 10 00 00 00 00 00 00 00 00 00 00 00
```

After that stock reset, layer 1's page `0x02` reported the default type and binding (`page[220] = 0x00`, `page[225]/[226] = 01/05`), but `page[240..256)` still held `78 35 00 20`, `88 35 00 20`, `a8 35 00 20`, `b8 35 00 20` where the pre-macro page was all zero. The bytes are not decoded; neither their effect after reset nor a way to restore them was verified. The later [macro life cycle](#macro-write-save-readback-and-clear-life-cycle) identifies such words as stale firmware RAM addresses of the step arrays that a reset leaves in place.

A second stock capture (`macro2-e37.pcap`) recorded `A`, `B` and `C` from the physical keyboard, with a pause between keys. Report `0x01` traffic corroborates those recording inputs; it is not a capture of macro playback:

```
08 03 01 00 06 00 00 05 01 06 00 00 01 1e 00 …
08 04 01 06 00 00 00 01 05 00 06 00 01 00 00 00 00 01 03 01
08 04 01 06 00 01 00 01 05 00 06 00 5e 00 00 00 00 01 03 00
08 04 01 06 00 02 00 01 05 00 06 00 29 09 00 00 00 05 04 01
08 04 01 06 00 03 00 01 05 00 06 00 9c 00 00 00 00 05 04 00
08 04 01 06 00 04 00 01 05 00 06 00 25 0a 00 00 00 03 04 01
08 04 01 06 00 05 00 01 05 00 06 00 7c 00 00 00 00 03 04 00
```

The offline capture inspector recognizes the observed outbound record and adjacent step shapes, reporting zero-based destination row and column, separate aggregate and per-record counts, ordered event coordinates, delays, and press/release edges. It keeps record bytes 11–14 opaque. An `observed` group accounts for all declared step frames in order, not an acknowledgement, a page readback or a verified device write. Missing steps remain `partial`; malformed or conflicting steps are not silently joined to another transfer.

The panel listed the six steps as `1`, `94 A`, `2345 B`, `156 B`, `2597 C` and `124 C`. At zero-based offsets in the 20-byte logical `08 04` frame (excluding the HID report ID):

| Offsets | Observed encoding |
| --- | --- |
| 12–13 | Little-endian values `01 00`, `5e 00`, `29 09`, `9c 00`, `25 0a`, `7c 00` match the panel's millisecond timings. Playback timing was not measured. |
| 17–18 | **Column, then row** in the stock layout: `A = 01 03`, `B = 05 04`, `C = 03 04`. The column is zero-based and the row is one-based (`row + 1` from Studio's zero-based matrix). These pairs encode the recorded key event, not the destination at bytes 8–9. |
| 19 | `01` on the recorded press, `00` on the recorded release. |

The stock save and a **separate** native read are linked by more than the step count. The archived `macread.ps1` used the MI_02 `RunReadPage` probe and saved only each fragment's advertised bytes. Its layer-1 `ma-02.bin` (3,208 bytes, SHA-256 prefix `03451ea5920a21a7`) starts with `4a 19 b9 e2`, the exact token after `08 c1 00` at frame 39587 of `macro2-e37.pcap`. The header and all six step submissions at frames 39569–39583 have matched status-zero USB completions. The dump's LE16 aggregate and destination step count are both six, and the other two projections from the same read (`ma-04.bin`, `ma-13.bin`) have zero aggregate. This corroborates a nonempty layer-1 **descriptor projection**, not a same-capture readback bracket, a content hash, or a verified sequence read. Later experimental replay inputs also reuse the token; token equality alone cannot distinguish which steps were programmed.

| Layer-1 advertised projection | `ma-02.bin` | Later `chk3-02.bin` (SHA-256 prefix `341a7ca10073c063`) |
| --- | --- | --- |
| `[0..4)` opaque token | `4a 19 b9 e2` | `d5 5a ca 37` |
| `[4..6)` aggregate LE16 | `06 00` | `00 00` |
| `[220]` destination mode | `01` | `00` |
| `[232..234)` destination count LE16 | `06 00` | `00 00` |
| `[240..256)` opaque words | `e0350020 f0350020 10360020 20360020` | Identical |

Those are all seven changed bytes across the two 3,208-byte files. The later zero-count image leaves the opaque words even though the assignment is gone. Restoring the visible binding or clearing a macro is therefore not evidence of whole-page restoration. These offsets refer to the projection (the mode and count start at 328 and 348 in the 4,808-byte candidate); the older dump did not preserve the nonfinal tails. The distinctive step timings `94`, `2345`, `2597` and `156` do not appear verbatim in the projection. The words do not establish where the firmware stores the sequence or how to reconstruct it. (Later identified as firmware RAM addresses; see the [macro life cycle](#macro-write-save-readback-and-clear-life-cycle).)

The complete layer-1 capture corpus resolves two words the projection omitted. Of the 11 complete layer-1 images in the 120-file archive, six have zeroes at page `0x02[356..380)` (record 5 offsets `[28..52)`), and five have the same six LE32 words: `0x200035c8`, `0x200035e0`, `0x200035f0`, `0x20003600`, `0x20003610`, `0x20003620`. For example, `stock-selection-e01.pcap` (`301e4a10c981f417`, request 1279) and `programming-bindings-native-read.pcap` (`20ea9c39ccc7ba20`, request 7) represent the two groups. The other bytes of that 64-byte record match across both groups, including mode 0 and step count 0. The old projection omitted record offsets `[28..32)` and `[40..44)`. These are cross-capture observations, not a complete image of the six-step save or proof of a word-to-array mapping; the [stock metadata and receiver](MMPanel_STATIC_ANALYSIS.md#macro-descriptors-sequence-reads-and-import) help bound their interpretation.

The [recovered 5.4.1.0 packed descriptor](MMPanel_STATIC_ANALYSIS.md#5410-macro-clear-and-reload) places six LE32 fields at that block. The restored host code does not reference them individually; its clear path resets semantic state and does not send a raw inverse. Matching layout does not identify the words as pointers or explain how to restore them; the hardware [macro life cycle](#macro-write-save-readback-and-clear-life-cycle) does identify them as RAM addresses, and no tested command clears them.

A fresh native read-only baseline on `snowin`, with MMPanel closed, matched `2233:0061` at capture bus/address `2/2`. `descriptor-baseline-20261122-125935.pcap` (SHA-256 `b34de7e398c2f146fb6bdf5c12de95977371029fec23242009e909938ff9295b`) contains complete 4,808-byte descriptors at requests 15 (`0x02`), 1619 (`0x04`), and 3223 (`0x13`). All three aggregate counts and mode-1 sums are zero; layer 1 still has the nonzero block above. The only MI_02 OUTs were six known page requests and 1,220 `HAND`s. A read-only copy of the three stock `KEY_M*.bin` files also contained zero aggregate and per-record step counts. Those host files are separate evidence, not a device read or a backup of the opaque words. No new macro was saved, cleared or played.

#### Current read-only SU68 baseline

After exiting the idle MMPanel chooser on `snowin`, an independent native Windows probe confirmed exactly one normal-mode `2233:0061` MI_02 collection (21-byte input and output, zero feature length). The console-owned, address-filtered USBPcap capture `strict-live-evidence-20261122T171154922Z/trace.pcap` (109,386 bytes, SHA-256 `12939c2c94febe660d57335499548c000d7ebe2cffb83ce23d41a97634923e2e`) attributes the device at bus/address `2/2`, descriptor frame 2. TShark confirmed 21-byte requests on `0x03` and replies on `0x83`; the offline inspector independently reconstructed:

| Read | Request → last reply | Result |
| --- | --- | --- |
| `10` DEV_INFO | 7 → 9 | Firmware `1.5.7`. |
| `08 00 0d` Combo | 11 → 85 | 19 fragments, 220 bytes, byte-identical to the archived ten empty slots. |
| `08 00 1b` magnetic M3 | 87 → 437 | 88 fragments, 1,052 bytes, byte-identical to the [prior M3 baseline](#studio-magnetic-activation-on-the-measured-baseline), with all 75 RT flags zero. |
| `08 00 02` Programming layer 1 | 439 → 2041 | 401 fragments, 4,808 bytes, aggregate and mode-1 count both zero. |

Those requests and 505 `HAND` reports were the only attributed settings-interface OUTs. No settings reports, sequence request, or physical input test was needed. This was an independent client, not a capture of stock MMPanel 5.4.1.0 traffic.

A subsequent normal-mode native capture `su68-current-fixture-20261122T180429724Z/trace.pcap` (SHA-256 `fab640cb73f6563b6f86451af10e6ce2ca803b17e59dd9be96988bfc5312ae6d`) sent only the seven INIT requests at frames `7/15/1619/3223/4827/4903/4911` and 1,238 HANDs. The complete `DEV_INIT` is `050000010100010a013700000100` (Programming 1, magnetic M1); all 4,808 bytes of each Programming page matched the final restored A/D scene, with zero aggregate steps and a zero record-5 storage block. Both lighting pages match the custom Normal/64 preimage, and the 220-byte Combo page is still all ten empty slots. This check did not read magnetic banks again or change settings.

Compared with `descriptor-baseline-20261122-125935.pcap`, the complete new layer-1 image differs only in the four-byte token (`fdbc7979` → `af12a43c`) and the opaque `[28..52)` blocks of records 5, 7, 8 and 31. Those were the only nonzero blocks of that kind in the older zero-count baseline; all 75 are zero in the current read. The blocks therefore differ between two zero-count observations, but the capture does not show when or why they became zero. It provides neither a restore procedure nor an occupied macro fixture for testing repeat or reload.

A later full magnetic read (`su68-overlap-matrix-baseline-20261122T174722865Z/trace.pcap`, SHA-256 prefix `3ec2f573bd199525`) found all three 1,052-byte images identical (bank SHA-256 `7716ac1eb6732383e80f207ebfc2a2fbcd97c3165317d2dcf2a76719c666fc24`) with M1 / Programming 1 selected. An independent native full read matched the same images. This is not the earlier RT-enabled M2 Space preimage, and it does not unlock that writer. The M1 `(2,2)` test proved the banks are not always mirrored: only M1 changed and then returned to the original image.

#### Historical write and clear replay

An early independent replay of the record and steps produced no reply and no page diff, both bare and with only the usual `08 e1`/`08 e2` record wrapper. A later independent run on firmware 1.5.7 succeeded by replaying the fuller stock sequence on layer 1. The test verified the following page changes, not which individual surrounding frames are necessary:

| Transaction | Page `0x02` readback |
| --- | --- |
| `08 e1`, `08 e2`, `08 03 01` record, two `08 04` steps, `08 c1 00`, `08 e2 ff` | `[4]` `0x00` → `0x02`, `[348]` `0x00` → `0x01`, `[360]` `0x00` → `0x02`; four words appeared at `[368..384)`. |
| Same framing with `08 03 02`, the assignment's `d[4]` set and no steps | `[4]`, `[348]` and `[360]` returned to `0x00`; the words at `[368..384)` remained. |

The retained stock saves do not all have the same surrounding traffic. The table lists the nearest preceding `08 e1`/`08 e2 00` submissions, the macro record and final step, and the first `08 c1` or `08 c8` OUT after that step. All listed OUTs have an unambiguous matching USB completion with status zero; frame numbers are local to each capture.

| Capture | Preceding `e1` / `e2 00` | Record → final step | First following token OUT | Later `e2` |
| --- | --- | --- | --- | --- |
| `macro2-e37.pcap` | None captured | 39569 → 39583 | 39587: `08 c1 00 4a 19 b9 e2` | None captured |
| `prog-e23.pcap` | 20841 / 26243 | 27809 → 27817 | 27821: `08 c8 00 08 8a 69 40` | 83707: `08 e2 ff` |
| `repof-e54.pcap` | 723 / 715 | 747 → 755 | 759: `08 c1 00 11 a1 a2 c2` | 761: `08 e2 00` |
| `reset-e43.pcap` | 6391 / 6407 | 6415 → 6419 | 6423: `08 c1 00 0f c3 44 13` | 6435: `08 e2 ff` after a separate `08 03` OUT at 6427 and a second `08 c1` at 6431 |

The token reports have a zero tail after the seven bytes shown. Proximity and successful USB transport do not prove that any of these reports is required, that `c1` and `c8` are interchangeable, or that a missing bookend was never sent. The scoped replay above remains a distinct observation; none of these stock saves is bracketed by a complete nonempty descriptor and sequence read.

**Macro destination and counts.** The [pinned stock serializer](MMPanel_STATIC_ANALYSIS.md#macro-destination-and-counts) copies the selected key's zero-based row and column to logical header bytes 6–7 and repeats them in column-then-row order at logical step bytes 8–9. The header's little-endian bytes 4–5 count all host macro steps; bytes 9–10 count this record's steps. Step frames carry the per-record count at 3–4 and 10–11. The four archived saves, in the order listed above, use destinations `(0,5)`, `(0,5)`, `(0,7)`, `(0,8)`. Their aggregate and per-record counts are equal in each save: 6, 4, 4 and 2, respectively. The earlier row-major index hypothesis is not the stock serializer's model: the manual `d[4] = 0x1f` trial left the row byte zero and is not evidence of assigning `A`. The captures do not verify a stock save and readback for any nonzero destination row or unequal counts.

**Overlap with SNAP.** In a separate layer-1 experiment, projected `0x02[1328]` changed `0x00` → `0x05` after SNAP on (`08 03 0b`), `0x05` → `0x01` after a manual macro write with `d[4] = 0x1f` (outside the stock column range), and `0x01` → `0x00` after clearing that macro. The projection and recovered layout put this byte at full `0x02[1992]`, candidate `key_t.mode` for record 31, not in the step sequence or a region shifted by macro insertion. This does not prove the firmware's handling of an out-of-range column or the effect on SNAP playback. The [counter-strafe readback](#the-counter-strafe-modes-are-bare-selector-frames) is separately verified on page `0x13`. The clear did not restore `0x05` on `0x02`; it is not a byte-for-byte rollback. A narrow independent four-step readback is verified; nonzero-row assignment, general step readback, and safe restoration are not.

Five additional captures outside the original macro audit (`artifacts/mmpanel/` and `/tmp/tabcap/`) are SHA-256-distinct from that corpus and contain an attributable normal-mode device descriptor. Two contain complete Programming descriptors: `stock-selection-e01.pcap` (`301e4a10c981f417`, requests 1279/2891/4503 on `0x02`/`0x04`/`0x13`) and `tab.pcap` (`ade3d06f54441f43`, requests 245/1863 on `0x02`/`0x13`). All five of these descriptors report zero `all_step`. None of the five additional captures contains an attributable sequence request. The combined macro audit covered 120 distinct captures, of which 106 were attributed. Inspecting logical bytes 12–13 of every attributed first descriptor fragment found only the 28 complete zero-count exchanges: no positive first fragment even in an incomplete or unpaired exchange, and no nonempty descriptor/sequence pair. Rechecking the full 4,808-byte images in the same 120-file corpus found no mode-1 records under the pinned host layout in any of the 28 complete descriptors; every per-record sum was zero as well. This rules out a positive count hidden behind an inconsistent zero header in those complete candidates. It does not verify the tentative sequence layout or show that the firmware cannot return steps.

A separate passive lead search screened the twelve local USBPcap files in `/tmp` that lacked an unambiguous normal-mode descriptor. It looked for 21-byte report-ID-4 interrupt frames matching the known first-descriptor shape and standalone sequence request or first-reply shapes. Only `remap-e03.pcap` (`2f16197aad422272`) and `remap-e04.pcap` (`f8c427d8b8a0691d`) had matching first descriptors, both at frames 241 (`0x02`) and 1859 (`0x13`), all with a zero step count. No matched sequence request or first reply appeared. None of these files was promoted to device-attributed evidence; a shape match cannot substitute for device identification.

### Saved test macro: descriptor echo on reload

On `snowin` with the wired SU68 (`2233:0061`, firmware 1.5.7), stock MMPanel 4.64 saved one keyboard macro to Programming layer 1 key `5` (record 5, zero-based `(0,5)`). On-screen recording produced `A↓`, `A↑`, `C↓`, `C↑` at raw delays `1, 17, 536, 10` ms. The save capture `stock-macro-save-20261122-1306.pcap` (SHA-256 `ab103e001b0e04b9ae5982601b72a82a65373cd7073f9dd240c09f5ecf07641c`) has one header at 713 and four ordered steps at 715/717/719/721, all with matched status-zero completions. The post-save `KEY_M1.bin` model also contains exactly those counts, intervals, event coordinates and statuses. Host-cache agreement is not device step readback.

After quitting MMPanel from its tray, the experiment renamed only `KEY_M1.bin` out of the way, retained its original contents, and captured a new stock launch via the pinned Windows Start shortcut. A second trial used the Windows native read-only probe with MMPanel closed, requesting `0x03` only after `0x02` confirmed the same four-step record. Both captures are attributed to bus/address `2/2`:

| Capture (SHA-256) | Complete `0x02` descriptor | `08 00 03` and its three replies | Observed payload |
| --- | --- | --- | --- |
| `stock-macro-reload-20261122-1309.pcap` (`dfa4eb5822fee166b9ce557a4830ababedfe8eb9e49ed588e0d39636d970c6c1`) | Request 229, final reply 1831; aggregate and record 5 counts both 4 | Request 1835; replies 1837/1841/1845 | First 24 bytes equal the same capture's `0x02` prefix. Final four bytes `01 00 01 00` match the saved statuses, but the earlier fields do not match the saved steps. |
| `stock-macro-reload-20261122-1311-native.pcap` (`d6f0c9b06ae27c57d3d60bb78e934233c5a5df9864c41081b028b4fae768a207`) | Request 7; same counts and mode-1 record | Request 1611; replies 1613/1617/1621 | All 28 reconstructed bytes equal the native capture's own `0x02` prefix, including its different token. This run sent only page reads and `HAND` reports. |

Both replies advertise four bytes per fragment; retaining the two full 12-byte nonfinal payloads and four final bytes gives exactly `7 × 4 = 28`. Length and count agreement therefore did not verify content. The stock reply begins `f4 4f fc 93`, the descriptor's token, and its layout interpretation incorrectly yields intervals `20468, 37884, 4, 0` and a column of `255`. The cold-generated host cache contains those same values. Opening **Prog** for key `5` after the cold reload terminated MMPanel; Windows Application event 1026 reported `System.IndexOutOfRangeException` in `FullKeyProgViewModel.ProgFlagInit`. The independent native reply begins `65 77 4f 3a`, matching its separate descriptor; it reproduces the descriptor echo without relying on MMPanel's UI or cache. The source of the echoed bytes inside the device remains unverified; the order controls below establish a working native read for this fixture.

Compared with the earlier full empty `0x02` baseline, the new complete native image changed only the opaque token, the aggregate count, and record 5's mode, count, and six opaque words. The cold stock startup also sent `08 c1 00 65 77 4f 3a` at frame 2325, explaining the token seen by the subsequent native read. The original post-save host cache was put back without overwriting the cold-generated evidence. This restores the file, not the device token; stock cache reuse after that change was not tested. The four-step assignment was left on the keyboard as authorized, with no clear or physical playback test. The offline inspector now retains these complete replies as raw evidence but withholds the host-layout interpretation when the first two full payloads repeat the paired descriptor prefix.

**Independent readback succeeds with a different read order.** With the same assignment left intact and MMPanel closed, a capture containing only `0x03 → 0x06 → 0x03` plus `HAND` (`stock-macro-reload-20261122-1314-order.pcap`, SHA-256 `f7286c761d288dbc21f75ab9c2aa81a327e1f7d938bf168cf776e0e6d658b00d`) returned identical correct bodies for both `0x03` requests (frames 7 and 97). A separate paired capture `stock-macro-reload-20261122-1315-spaced.pcap` (SHA-256 `77be62e23a0558eeb1f17e3db2b2231a6cb777f97994d8f42bfa2bfcc6ee36ef`) issued only `0x02 → 0x06 → 0x03` and `HAND`. The complete descriptor (7–1609) identifies record 5 with four steps; the full lighting read (1611–1685) separates it from the step request 1687 and replies 1689/1693/1697. Each page was read using the native probe's own handle open/close, not one persistent WebHID handle.

The 28 reconstructed bytes in all three successful replies were `0100110018020a000000000001010303030304040000000001000100`. The field-wise decode matches the stock save and post-save host model on all six arrays: intervals `1,17,536,10`, types `0,0,0,0`, columns `1,1,3,3`, rows `3,3,4,4`, mouse buttons `0,0,0,0`, and statuses `1,0,1,0`. This verifies native stored-step readback and record attribution for one four-step layer-1 fixture on firmware 1.5.7. It does not establish why an immediately preceding `0x02` changes the reply or whether any intervening read works. In the later [macro life cycle](#macro-write-save-readback-and-clear-life-cycle), an immediate `02 → 03` returned the correct steps after a save and reboot, so read order alone does not explain the echo. The [three-layer trial](#macro-generality-on-three-layers) found one-request-behind sequence replies in the power session that wrote the macros and correct replies after a restart; the archived echo, read in the session of the stock save, is consistent with that, although the later `02 → 06 → 03` reads of the same session returned correct steps.

**Studio WebHID:** A persistent-handle Windows Ego Browser probe returned the same payload. The production Studio **Read layer 1 macro steps** action then reproduced it at 1280 × 720 with the real SU68. `stock-macro-reload-20261122-132117-studio-webhid.pcap` (SHA-256 `bcc381390c342c44b83dbc57a8b1c5185137823e8eee83b1d462174a0044f1e2`) contains only device info and the three read requests at 7/11/1617/1695 plus 423 `HAND` reports. Replies 1697/1701/1705 matched all 28 bytes; the UI showed all four events and closed its handle. The action requires firmware 1.5.7, one four-step mode-1 record at index 5, the complete read spacer, and the measured three-by-four advertised fragment shape. It rejects descriptor echoes and non-keyboard or out-of-bounds fields. Ordinary Programming page buttons still read descriptors only. No Programming writes, general macro layout, playback, or rollback are enabled by this result.

For that same narrow read, Studio also displays raw descriptor fields `is_roll`, `is_combo` and LE16 `roll_delay`, independently of what the steps do when played. The four bytes are `[350..354)` for record 5, not bytes from the sequence buffer. Desktop Chromium at 1280 × 720 replayed the original descriptor and three sequence fragments, displayed `0`, `1`, and `30` alongside the four steps, issued only the existing read sequence, and closed the handle. The current empty fixture was not modified to recreate the archived assignment.

Capture timing does not support replacing the `0x06` read with a fixed minimum wait. Measured from the final descriptor fragment to the sequence request, the failing direct native read took 21.825 ms, while the successful persistent-browser and production runs took 14.652 ms and 15.552 ms, respectively, including the full `0x06` read. A separate successful native run took 2,036.211 ms. The short browser gaps are evidence for keeping the measured order, not proof of the firmware's internal cause or that every intervening request would work.

After the [completed M1 write and USB reconnect trial](#completed-m1-write-did-not-survive-usb-reconnection), a new `0x02` read still identified the same four steps on record 5. Replaying the complete descriptors from the paired native read before reconnect (request 7) and the diagnostic after reconnect (request 11) found exactly 12 changed bytes: the low two bytes of each of the six LE32 words in `[356..380)`. The page token stayed `65774f3a`, all other descriptor bytes matched, and both independent `0x03` bodies were the same 28 bytes. The words changed from `0x20003810`–`0x20003860` to `0x20005430`–`0x20005490`, with a larger first gap. Neither a matching token nor a changed block is a reliable indicator of changed macro content. Keep those bytes in full-state comparisons; their firmware meaning was unknown at the time; the [macro life cycle](#macro-write-save-readback-and-clear-life-cycle) reproduced the same post-restart values and identifies them as RAM addresses.

In the local capture subset, all 17 complete positive descriptors across 13 captures represented the same layer-1 record 5 with four steps and raw `[350..354)` of `00 01 1e 00`. Six captures yielded the independent matching 28-byte step decode; the six storage-like words occurred in the two groups above. The separate original six-step capture `macro2-e37.pcap` is present in the private handoff and contains the stock record/steps but no complete descriptor. Neither fixture demonstrates the nonzero destination row, the positive-count read on another layer, or a second independent toggle state.

Two initial read-only runs aborted before accepting the first `0x03` fragment when an unexpected logical input `00fe00000000000000000000000000000000ff00` arrived first (`strict-retention-macro-check-20261122-144342.pcap`, frames 1705/1707/1709, SHA-256 `2db5f8bffe26d546db448585aaa2bde59de8874a9f93ec086a4523d2f5248b4c`). A diagnostic run withheld only that exact input, once, before the first sequence fragment; other inbound validation and the request order were unchanged. `strict-retention-macro-diagnostic-20261122-144449.pcap` (SHA-256 `96f8687aaf5748922ff7fc95fa0728eccf48988d7d33d34806bfbc85b507b1db`) has sequence request 1695, extra input 1697, and indexed fragments 1699/1703/1707. All 28 bytes matched the pre-reconnect sequence. No settings were sent and the handle closed. This verifies stored steps for one previously stock-saved macro after a USB reconnect, not arbitrary macro persistence, playback after reconnect, or the purpose of the extra input.

Production Studio now permits that exact extra input once, only while waiting for the first reply to its scoped `0x03` read. The input is shown in the trace but cannot satisfy the pending read or trigger HAND. Other readers and later fragments remain strict; duplicate, altered, and out-of-phase variants are rejected by tests. The production action on the reconnected SU68 at 1280 × 720 read the same four steps and closed the handle. `strict-retention-macro-studio-20261122-144651.pcap` (SHA-256 `7bf50f5fe518ddb04072ad729f867dcbc74e858c2cbf65ddb6a0f8cace87a4ab`) contains the same extra input at 1697, fragments 1699/1703/1707, exactly 423 HAND, and no settings reports.

The [recovered 5.4.1.0 handler](MMPanel_STATIC_ANALYSIS.md#5410-macro-clear-and-reload) uses logical byte 1 `0xfe` to adjust a host UI enable counter when it is negative. This is separate from the indexed INIT path. It does not identify the cause of the historical extra frame or justify widening the measured Studio exception.

### Macro playback observations and repeat limits

After the stock assignment, the operator pressed physical `5` and saw repeating `abc`. In a separate trial after the independent client's replay, the operator observed many `x` characters and explicitly reported that the repetition was not endless. These are playback observations, not a controlled tap-versus-hold comparison or evidence of the default repeat mode. They do not verify the `0x1f` assignment to physical `A`.

A separate operator-controlled trial on `snowin` used the saved four-step assignment above, with MMPanel closed and the SU68 connected. The focused Windows Ego input logger recorded two independent five-second windows, without WebHID or a USB capture during input. The retained browser log `physical-macro-playback-20261122-142048.json` (SHA-256 `d6949d4569e7950115b67709afbbaa2cb296a87878bd2a55c1bc121343ac9449`) has only trusted events:

| Physical gesture on top-row `5` | Browser-observed output |
| --- | --- |
| Brief tap | `KeyA↓`, `KeyC↓`, `KeyA↑`, `KeyC↑`; no `Digit5` and no repeat flags. The first two downs were 0.5 ms apart. |
| One hold | The same initial downs, then five pairs of repeat-flagged A/C downs, then A/C ups. The first repeat followed A-down by 509.2 ms, with subsequent pairs about 31 ms apart. No `Digit5`. |

The event order and spacing do not match the sequential stored steps and intervals. The timing is consistent with Windows key repeat while A/C were logically held, but DOM `repeat` does not establish whether repeat was generated by Windows or firmware. The actual switch hold duration was not instrumented, the repeat/hold settings were not varied, and no switch-level USB trace exists for these gestures. A subsequent read-only postflight `strict-macro-playback-postflight-20261122-142129.pcap` (SHA-256 `ae9cb7783771046743c2cc29c6d8a3ad840df84a29648f870912b122853b8be4`) verified active M1/Programming 1, an unchanged complete layer-1 descriptor and `0x06`, and all 28 original sequence bytes. Requests were 7/17/21/1627/1705, with 425 HAND and no settings writes; the HID handle closed. This establishes the sample's browser-visible playback, not arbitrary macro timing or the effects of either stock toggle.

A second tap/hold trial on the same fixture recorded the browser log and SU68-only USBPcap simultaneously. `strict-macro-wire-20261122-142649.pcap` (SHA-256 `518b7df836911629401782c7f7aacaae1360fceea2bdc55354fe125bb2982c13`) and `su68-wire-browser-20261122-142649.json` (`8ca889f0729fe163aad0ba580a03eb0fac9dd2a9ccffe04289ea6014c39cff4d`) agree on A/C and no `Digit5` or other keys. Each input window contains exactly four successful MI_01 reports: A+C, an identical sample, C only, and all released. On the tap these are frames 7/11/13/15; on the hold they are 17/21/23/25 at offsets 0/857.090/874.964/884.968 ms from the first report. No settings reports or invalid keyboard completions were captured.

The browser logged no repeats on the tap and 12 pairs of repeat-flagged A/C downs on the hold. The first 11 pairs occurred before the identical second USB report; the last pair preceded the first release. Thus this trial's repeated browser events were generated on the host from a continuously held USB state, not from repeated A/C transitions from the firmware. This does not establish what either stock macro toggle does, or how the firmware maps the stored timing to the initial A+C state and staggered releases.

After the earlier key-7 clear, a later read-only check found `0x02[304] = 0` with the previous nonzero block still present at `[324..340)`. With MMPanel closed, one operator tap of number-row `7` in a focused Windows Ego Browser logger produced one `Digit7` down/up pair about 99 ms apart, both with `repeat=false`, and no other recorded event. This confirms ordinary input for that tap in the cleared state, not playback of the saved repeat-off macro, firmware rollback, or harmlessness of every residual byte.

The outbound header audit allowed arbitrary values at logical bytes 11–14 while requiring matching keyboard-macro framing and consistent destination and per-record counts across its reports. Of 120 distinct captures, 106 were descriptor-attributed. Four files contain a matching header and complete submitted step sequence (`macro2-e37`, `prog-e23`, `repof-e54`, `reset-e43`); all four headers still contain `00 01 1e 00` at bytes 11–14. No variant of those four bytes was found within that framing. All four headers and all 16 matching steps have an IRP-matched MI_02 USB OUT completion with status zero. None of the four captures contains a descriptor request after its final step submission. The two complete descriptors in `prog-e23` finish at frames 11605 (`0x02`) and 13311 (`0x13`), both before its macro header at 27809. Those completions establish USB transport, not device acceptance. The archive therefore does not establish alternate toggle encodings, the full-image write footprint, nonempty stored step readback, or restoration.

The same 106 attributed captures contain 35 MI_02 OUT submissions beginning `08 03` or `08 04`, all with matching status-zero USB completions. The inspector's `programmingWrites` retains all 35: the 20 grouped keyboard-macro frames, six other `08 03 01` records, seven `08 03 02` records, and one each of `08 03 0b` and `08 03 0a`. In particular, `prog-e23.pcap` (`acd7a8caf4edb474`) has `08 03 02` at frames 32561 and 78345 and an `08 03 01` with type byte `0x10` at frame 66923, all after the four steps. `reset-e43.pcap` (`bb1cd57a0f88c61f`) has `08 03 02` at frame 6427, after the two steps. None of these later commands is a descriptor or sequence read; their successful USB completions cannot establish a stored macro or verify what clearing restored.

A later read-only Windows Chromium acquisition (`prog-current-baseline.pcap`, SHA-256 prefix `db25d07cb860cea1`) brackets future comparisons with four complete page reads and no setting report. Page `0x02` starts at request 7 and replies 9–1609, page `0x08` at request 1613 and replies 1615–1815, page `0x04` at request 1819 and replies 1821–3421, and page `0x13` at request 3425 and replies 3427–5027. The Programming pages each retain 4,808 candidate bytes. Page `0x08` has 51 fragments advertising 12 bytes each (612 bytes, 307 nonzero). The old cleared-key block is still `b0 37 00 20 d0 37 00 20 e0 37 00 20 00 38 00 20` at projected `0x02[324..340)`, with the assignment byte `[304]` still zero. The full candidate additionally retains the other two words: candidate `0x02[484..508)` contains `b0370020 c0370020 d0370020 e0370020 f0370020 00380020`. They align with six opaque fields in the [stock descriptor layout](MMPanel_STATIC_ANALYSIS.md#macro-descriptors-sequence-reads-and-import), not proven dereferenceable pointers (the later [macro life cycle](#macro-write-save-readback-and-clear-life-cycle) supports reading them as firmware RAM addresses). The candidate header bytes 4–7 were zero on all three descriptor pages, and none of the candidate mode offsets held command type `0x01`. Stock uses separate sequence selectors `0x03`/`0x05`/`0x14` when it sees a positive descriptor step count, not `0x08` (MixEnter lighting). Earlier bare sequence reads were unanswered. A SHA-256-deduplicated replay of 115 local pcap files from `captures/` and `/tmp/` attributed 101 files and rejected 14. All 23 complete Programming descriptors returned `descriptorAllStepCount = 0` at full bytes 4–5, the stock receiver's little-endian count. No attributed request for `0x03`/`0x05`/`0x14` appeared. The offline inspector now links a sequence request to its preceding complete, ordered same-layer descriptor only when no possible write or capture error breaks the context. Synthetic fixtures verify that correlation; this archive contains no such hardware pair. This does not rule out positive counts in other sessions. The historical two-step replay changed projected `0x02[4]` to `02`, but no attributable raw capture with a subsequent stock sequence read was located. This fresh baseline is not chronological post-save readback or a way to restore the opaque words. The current captures also reproduce the [layer-2 coordinate exception](#fragment-projections-and-candidate-record-layout), so the record layout is not a general write map.

In `tog-e53.pcap` (SHA-256 prefix `8a0d4c5e108612ea`), an offline scan found 183 data-bearing OUT submissions to endpoint `0x03` of the descriptor-matched SU68 (`2233:0061`): 3 in the first 2 s, 179 in the 2–4 s interval and 1 at close. There was no macro record header. Four `press hold`/`press repeat` clicks without saving produced no observed immediate OUT report; the last gap was 25.94 s before `08 e2 ff` on close at about 28 s. This does not rule out a setting sent on save.

The same OUT filter was used to compare full 20-byte logical macro record headers from three saves. They differed exactly at zero-based offsets 4, 7 and 9:

| Capture | SHA-256 prefix | Aggregate low byte 4 | Destination column 7 | Per-record low byte 9 | Bytes 12–13 |
| --- | --- | --- | --- | --- | --- |
| `macro2-e37.pcap` | `6404ca2abdba7c6b` | `06` | `05` | `06` | `01 1e` |
| `reset-e43.pcap` | `bb1cd57a0f88c61f` | `02` | `08` | `02` | `01 1e` |
| `repof-e54.pcap` (repeat off) | `02a80c9709cd7f6f` | `04` | `07` | `04` | `01 1e` |

Matching bytes 12–13 do not isolate a repeat setting: the assigned key and steps differed, and `press hold` was not controlled. Playback of the repeat-off save and a comparison across toggle states were not tested. The [MI_01 bitmap inspection](USB_HID_INVENTORY.md#verified-interface-traffic-on-the-wire) confirms that `repof-e54.pcap` contains key-state transitions while recording the macro (through frame 745, before submission at 747), but only a released state at frame 763 after the save. `macroplay-e41.pcap` (`ac2a2a8378b3878b`) contains no keyboard interrupt data. Neither archive attributes generated key repeat to firmware or Windows. The [stock serializer trace](MMPanel_STATIC_ANALYSIS.md#macro-toggle-serialization) identifies candidate header bytes 11–14 for the two flags and repeat delay, but the captures do not establish the values for each UI state or their playback effect.

**Later resolution.** The [2026-11-23 toggle session](#macro-toggle-playback) measured playback for `(is_roll, is_combo)` = `(0,0)`, `(1,0)` and `(0,1)` with fixed steps and delay. `(0,0)` plays once per press, `(1,0)` repeats the sequence while held with `roll_delay` as the gap between runs, and `(0,1)` presses all down steps at once, holds them while the key is held and plays the up steps on the release. Each step interval is the delay before that step. The A/C behavior above is the `(0,1)` case.

### Macro write, save, readback and clear life cycle

Three native captures (`claude-f-macro-…`) followed one four-step keyboard macro on layer 1, key `(0,5)`, from write to save, reboot and reset, comparing complete snapshots at every step. The steps were A↓, A↑, C↓, C↑ with intervals 1, 17, 536 and 10 ms, the same content as the earlier stock fixture.

1. **Write without a save.** The header `08 03 01 00 04 00 00 05 01 04 00 00 01 1e 00` (`KEY_MEM 0`, `all_step 4`, `KEY_ROW 0`, `KEY_COL 5`, `KEY_MODE 1`, `step 4`, `is_roll 0`, `is_combo 1`, `roll_delay 30`) and four `08 04 01` packs, without bookends or a `*_CRC`, applied at once. Page `0x02` changed only at `[4]` `00 → 04` (`all_step`), `[328]` `00 → 01` (`mode`), `[348]` `00 → 04` (`prog.step`) and the six LE32 words at `[356..380)`, which became `0x20003568`, `0x20003578`, `0x20003588`, `0x20003598`, `0x200035a8`, `0x200035b8`. Only the last pack was answered, by `00 c1 00 … ff 00 3d 08 00 00`.
2. **Reads before saving.** In seven orders (`02 → 06 → 03`, `02 → 03`, `03` alone, `02 → 11 → 03`, `02 → 0f → 03`, `04 → 03`, `02 → 02 → 03`) the `08 00 03` reply was 28 zero bytes, each preceded by an unsolicited `00 fe 00 00 00 c1 00 … ff 00`. An earlier attempt timed out on one read. The descriptor already showed the macro. The [three-layer trial](#macro-generality-on-three-layers) later showed that a save alone does not fix the sequence read: it is the firmware restart that does.
3. **Save.** `08 c1 00 af 12 a4 3c` (the existing layer-1 token) was answered by `SAVE_END` after 618 ms; the snapshot was unchanged.
4. **Reboot.** After the `fps_enhance` reboot the descriptor, counts and mode were unchanged, but the six words became `0x20005430`, `0x20005450`, `0x20005460`, `0x20005470`, `0x20005480`, `0x20005490`. Both `02 → 06 → 03` and `02 → 03` then returned the exact 28 stored step bytes, each preceded by one `00 fe 00 … ff 00`. Sequence reads were not tried between the save and the reboot in this run.
5. **Single reset and save.** `08 03 02 00 00 00 00 05 …` returned `mode`, `all_step` and `prog.step` to zero; the record was byte-for-byte the default record **except the six words**, which stayed `0x20005430…`. A second `08 c1 00 af 12 a4 3c` (613 ms) and a reboot kept that state.

**The six words are firmware RAM addresses.** They are `0x2000xxxx` values in the address range of on-chip SRAM, they change on every firmware restart while the macro content is unchanged, and their spacing follows the size of the six step arrays: 16 bytes apart for four steps here before the reboot (32 bytes for the first gap after it), with 24/16-byte gaps for the archived six-step save. The post-reboot values are identical to those the [earlier cable reconnect](#saved-test-macro-descriptor-echo-on-reload) produced for the same four-step fixture. The firmware evidently keeps pointers to its step arrays in `prog_key_t` and saves them as plain bytes with the page. `PROG_SINGE_RESET` clears the step count but not the pointers, and the stale values are then saved and reloaded verbatim. No tested command zeroes them, although an untraced event between [two earlier baselines](#current-read-only-su68-baseline) did. This explains the residual "opaque words" seen after every historical clear; it is an interpretation of the observed values, not a firmware disassembly.

Consequences: the macro write path, its save and the reset are verified on hardware for this one fixture. A byte-for-byte restoration of a page that held a macro is not possible with the tested commands, because the stale pointers remain: after this trial the device differed from the starting baseline only in those 24 bytes of `0x02[356..380)` (`claude-baseline2-…`). The read-order dependency is also narrower than earlier believed: the [descriptor echo](#saved-test-macro-descriptor-echo-on-reload) occurred on an immediate `02 → 03`, but here `02 → 03` returned the correct steps after a save and reboot. Playback for each toggle state was measured later ([toggle session](#macro-toggle-playback)). Studio's [macro writer](#studio-verified-writes-and-saves) uses this write path and the single reset.

### Macro generality on three layers

`claude-j-macro2-…` wrote, on Programming 1, a six-step macro on key `(0,6)` with `is_roll 1`, `is_combo 0`, `roll_delay 45` and a two-step macro on `(2,1)`, plus one two-step macro each on key `(0,5)` of Programming 2 and 3 (`is_combo 1`, `roll_delay 30`). The header's `KEY_ALL_STEP` (bytes 4–5) carried the running total of the layer (6, then 8) and bytes 9–10 the record's own count. Readback showed page `0x02` `all_step` = 8 and each record's `step`, `is_roll` (`+22`), `is_combo` (`+23`) and `roll_delay` (`+24..+26`) exactly as sent, with six RAM-address words allocated per record. Each layer was saved with its matching command while that layer was active: `08 c2 01 3a 30 56 8d`, `08 c8 02 3a 30 56 8d`, `08 c1 00 af 12 a4 3c` (`SAVE_END` after 612–622 ms each).

The sequence selectors are `0x03` (layer 1), `0x05` (layer 2) and `0x14` (layer 3). **After the reboot** each returned its layer's steps on the first read, after one leading `00 fe 00 … ff 00`. Layer 1 returned 56 bytes: the records in row-major order (`(0,6)`, then `(2,1)`), each as six consecutive arrays (LE16 intervals, type, `key_col`, `key_row`, mouse button, status), matching the [stock receiver](MMPanel_STATIC_ANALYSIS.md#macro-descriptors-sequence-reads-and-import). A step interval sent as 70000 ms (`70 11 01 00` in the step frame) was stored and read back as 4464, the low 16 bits.

**Before the reboot**, in the power session that wrote and saved the macros, the same three reads were wrong in a one-request-behind pattern: `0x03` returned the header of the previously read page `0x02` followed by part of the layer-1 sequence, `0x05` returned the first 14 bytes of the layer-1 sequence, and `0x14` returned the layer-2 sequence. This is the same class of failure as the archived descriptor echo. Sequence content read in the session that wrote it is therefore not trustworthy; descriptor fields (counts, flags) are. On a device with no stored steps (`claude-n-evidence-…`, order `03 03 05 05 14 14`), every sequence selector returned one 12-byte pack equal to the first 12 bytes of page `0x08`, stale transfer-buffer content, after a leading `00 fe …`. A sequence reply is meaningful only when the descriptor reports steps, and only after a restart.

Single resets carrying the remaining `ALL_STEP` total, the three saves and a reboot restored every logical field on all three pages. Each record that had held a macro kept its six stale words. The current reference `claude-baseline3-…` therefore differs from the starting baseline only in those words, in layer-1 records `(0,5)`, `(0,6)`, `(2,1)`, layer-2 `(0,5)` and layer-3 `(0,5)`. Writing a new macro onto such a record [works](#macro-rewrite-onto-a-record-with-stale-words): the firmware allocates new words, and the macro saves, plays and survives a reboot.

### Macro totals, word allocation and step keys

`claude-w-total-20261123t071534z` (`040d0312243304ee`, native) wrote four 16-step macros on layer-1 keys 1–4 `(0,1)`–`(0,4)`, each header carrying the running total 16, 32, 48 and 64. Every one was accepted with the page `all_step` and every record count exact. Nothing above 64 was tried, and the step arrays of all layers share one firmware heap, so Studio refuses a layer total above 64 and a total above 64 across the three layers. The four records got word blocks `0xa0` apart (`0x20003568`, `0x20003608`, `0x200036a8`, `0x20003748`). Every measured spacing fits arrays of 8-byte header plus content, rounded up to 8 bytes: `0x28` then `0x18` for 16 steps, `0x10` gaps for 2 and 4 steps, 24 and 16 for 6. An edit with the same step count kept the record's words (`claude-studio-macro-edit-combo-…`). The simulated keyboard follows this model; Studio still checks only the range.

In the third operator session (`claude-phys3-20261123t071652z`, `4a90c293ba17f197`, RAM only, restarted afterwards with an identical state), a layer-1 macro on key 9 `(0,9)` whose steps tap key 9 typed `9` once (9↓, 9↑ 32 ms later), with no recursion. With layer-1 key 0 `(0,10)` remapped to M, a macro on `-` `(0,11)` whose steps tap the 0 position typed `0`, while pressing physical 0 typed `m`. **Macro steps emit the default keycode of the matrix position**, ignoring that layer's remap or macro on the step key. In the second session (`claude-phys2-…`) one tap of an unsaved 16-step macro (A…K down/up, 10 ms delays) typed `asdfghjk`, the 16 events 10.7–11 ms apart (the same ×1.07 timer scale as in the [toggle session](#macro-toggle-playback)).

### Macro limits and sequence reads around a save

Three native runs on 2026-11-23 (`claude-w-limits-…`, captures in the [series table](#native-hardware-series-2026-11-22)), the first starting from `claude-after-stale`, wrote a 16-step macro on layer-1 key `(1,5)` (T): header `08 03 01 00 10 00 01 05 01 10 00 00 00 1e 00` and sixteen packs about 60 ms apart. No frame but the last pack was answered, by `00 c1 00 <00|c9> … ff 00` (`ff` at byte 14) within 1 ms. Page `0x02` changed at `[4]` (`all_step` `00 → 10`), `[1288]` (`mode` `→ 01`), `[1308]` (`prog.step` `→ 10`), `[1311]` (`is_combo` `01 → 00`, as sent) and the six words at `[1316..1340)`, which became `0x20003568`, `0x20003590`, `0x200035a8`, `0x200035c0`, `0x200035d8`, `0x200035f0`. **The words are not uniformly spaced** (first gap `0x28`, then `0x18`): only their range `0x2000xxxx` is a stable property. A single reset reverted every field except those words.

**Sequence reads before a save do not show the RAM steps.** With zero steps, `08 00 03` returned 12 bytes equal to page `0x08[0..12)` (stale transfer buffer). After the unsaved 16-step write, three consecutive reads each returned 112 bytes (16 × 7, the right length; ten fragments advertising 4 bytes) with identical but wrong content in the first two runs. In the third run the same three reads returned the correct steps, because the previous run's save had left exactly these steps in storage. Every reply was preceded by an unsolicited `00 fe 00 00 00 c1 00 <00|c9> … ff 00`. **Identical reads prove nothing before a save; only the descriptor fields of page `0x02` are trustworthy then.**

**After the save** (`08 c1 00 af 12 a4 3c`, `SAVE_END` after 612–616 ms), reading `0x02` and then `0x03` three times gave a stale first reply (the head of page `0x02`), then the exact 112-byte sequence twice. Each of those reply streams began about 1.7 s after the request, and an unsolicited `00 fe 00 00 00 c1 …` frame arrived **between two fragments** of the stream as well as before it (the native reader rejected it, so its log lists these reads as failed; the capture holds the fragments). The next KEY frame, a single reset, was answered by its `00 c1` receipt about 1.35–1.7 s late, while the following save was already waiting. This matches the [stale-record rewrite](#macro-rewrite-onto-a-record-with-stale-words): the sequence page reports saved steps, one request behind.

The first run also set Combo slot 9 with five trigger pairs and five command pairs (`08 0d 01 09 01 04 01 04 02 04 03 04 04 04 05`, `08 0d 02 09 01 02 01 02 02 02 03 02 04 02 05`): page `0x0d[200..210)` and `[210..220)` took the pairs as sent, so slot `k` starts at `22 × k`. Each frame and `08 0d 03 09` were answered by `00 fe 00 00 00 c1 00 c9 … ff 00` (`ff` at byte 18, the sticky ids at 5 and 7) after 173–177 ms; the reset restored the empty slot exactly. The first run ended identical to `claude-after-stale` apart from the six words of record `(1,5)`, which kept the values above; the two save runs restored the original token and ended identical to their starting state.

### The backlight preset is one bare frame

The `Back Light` view holds a global brightness slider and a grid of 22 preset tiles. Choosing a preset and changing brightness use separate report families:

- **Choosing a preset applies it.** The observed tile-open/leave intervals include one bare preset report, with no wrapper:

```
OUT 08 05 <preset index> 00 <preset parameters …>
```

  The device stores the index at page `0x06` byte 0. That byte is content, not a token: it is stable across reads and moves exactly when a preset is applied.

- **Earlier parameter trial.** That slider session had no `08 11` or `08 05` write, and the operator did not see a brightness change. A later isolated drag did verify [global brightness](#global-back-light-brightness). The captured sessions do not associate Sensitivity, Style, Direction, Grad Speed, EQ Mode or Gain with a verified write. This is not evidence that those controls can never send a value. Historical page `0x06` snapshots `e0-06.bin` and `e8-06.bin` from a preset probe differ at `[0]` (`01→08`), `[12]` (`00→46`) and `[13]` (`ff→00`); the last two changes have no isolated control attribution or exact rollback evidence.

Walking the grid in order recovered the whole mapping. Each tile was opened and left. These intervals each contain one settings frame; the [stock worker trace](MMPanel_STATIC_ANALYSIS.md#lighting-parameter-queues-and-readback) does not identify departure as the producer:

| preset | index | preset | index | preset | index |
| --- | --- | --- | --- | --- | --- |
| EQ | 1 | Ripple | 8 | Bump | 15 |
| Normal | 2 | Wind | 9 | Wave | 16 |
| Breath | 3 | Seagull | 10 | Rotation | 17 |
| Gradient | 4 | Ladder | 11 | Horse | 18 |
| Stream | 5 | Rain | 12 | Donut | 19 |
| Star | 6 | Cross | 14 | Love (爱心) | 20 |
| Roll | 7 | Helix | 23 | MOBA | 21 |
| | | | | FPS | 22 |

Index 13 belongs to no tile on this firmware. Two presets were confirmed a second time, independently of the walk order — Ripple as 8 and Normal as 2 — which is what validates the alignment; a preset frame sent by hand with only the index changed also moved `page[0x06][0]` to 8 and back.

The historical browser replay of presets 8 and 22 confirmed the requested index and restored the 38-byte projection. The other 180 bytes were not compared in that trial. *Former preset writer, deleted in `a7eec0d`; the [current transaction](#studio-verified-writes-and-saves) sends any non-EQ preset with its stored fields and verifies both pages:* Studio required complete 218-byte preset (`0x06`) and 18-byte zone (`0x11`) images before sending the bare frame. It compared the stored target preset fields against the captured frame first and sent nothing on a mismatch. If the requested index was already active, Studio also sent no settings report regardless of its parameters. In the 1280 × 720 Mac Ego mock-HID test, both an already-active FPS preset and an inactive FPS preset with custom raw speed 10426 kept that speed and sent zero settings reports. It confirmed a switch only when `0x06` changed solely at byte 0 to the requested index and `0x11` was byte-identical. Mock-HID tests rejected collateral in both images, including offsets omitted from the advertised projections, and prevented writes when either preimage was incomplete. Desktop Chromium at 1280 × 720 also confirmed that the UI reports zone drift as an unconfirmed write and an unchanged zone page as success when the preset index is the only change. The 1280 × 720 Chromium regression (`tests/lighting-preset.browser.mjs`, deleted in `e50ca5f`) with mock HID and FPS at raw speed 10426 confirmed that selecting FPS reads only the two lighting pages and reports that no settings were written. Both browser runs used mock HID. That writer's stricter switch check was later verified on hardware (see the next subsections); it did not compare other pages or retry or restore on a mismatch.

A scan of the USBPcap archive before the isolated FPS trial found no `08 05` report bracketed by two complete 218-byte page reads in the same capture. The subsequent FPS speed trial below is a parameter edit on an already-active preset, not a complete-page verification of general preset selection. Comparing complete page reads across the historical sessions did identify precisely what the smaller projection missed: `light5-e29.pcap` (last reply 11857) and the later `zone-e30.pcap` (last reply 14229) both show preset 1, but their full bytes 70–75 differ from `00 ff 00 ff b8 0b` to `02 05 46 00 f4 01`. Only full bytes 72–73 were visible in the 38-byte projection. Those six bytes align with the [stock Ripple fields](MMPanel_STATIC_ANALYSIS.md#lighting-parameter-queues-and-readback), but the cross-session comparison does not assign the change to a particular command or control. Independent `light-param-baseline.pcap` retains the later six-byte value with preset 22. A second Windows-native read (`preset-parameter-preflight.pcap`, SHA-256 prefix `394a6a6fa75090bf`, request 7 and replies 9–81) matched all 218 bytes. In both reads the FPS record at `[198..208)` was `00 00 01 ff ff ff 10 27 00 00`, consistent with the captured FPS payload. A scan of the archive before the isolated speed trial found the same FPS record in 44 complete active-FPS reads and one FPS frame shape, `08 05 16 00 10 27 00 00 01 ff ff ff 00 00 00 00 00 00 00 00`.

The archive also retains two different stock Ripple submissions: `light3-e27.pcap` (`6ea2b71a577c633f`, frame 21865) carries the magenta/3000 parameter bytes, matching the active-Ripple record in the next `light4-e28.pcap` (`f4059fe9aa491504`, request 8993). The later `fx1-e33.pcap` (`4779c09a874e0ae0`, frame 34945) carries `02 05 46 00 f4 01` in the corresponding flag, RGB, and speed fields, matching the Ripple record in its own startup page (request 20079, preset 1). This shows the panel sent different parameters for the same preset; it does not identify the cause of drift between sessions or demonstrate the inverse. Neither variant was bracketed by complete reads showing a mode change in the same capture.

In the expanded audit (120 distinct files, 106 descriptor-attributed), the 32 captured `08 05` and 84 captured `08 11` submissions all had matching status-zero USB OUT completions. The 75 complete preset reads and 279 complete zone reads include four same-capture preset-page changes: all were the known FPS speed changes below, with identical bracketing zone pages. No same-capture change of the active preset index was observed between complete preset reads.

In that same 120-file corpus, the inspector's stricter single-report `lightingReadbacks` check found five comparisons: `enter-light-bare.pcap` frames 107/285 changed only `0x11[7]`; `fps-speed-native-restored.pcap` frame 91 and `fps-speed-studio-roundtrip.pcap` frames 173/351 changed only `0x06[204..206)`. Each had complete preimages and postimages of both lighting pages. None changed the preset index. The stock FPS drag has two `08 05` submissions before readback and is not an isolated single-report comparison. The stock brightness adjust and restore captures each surround the `08 11` at frame 703 with `08 02` at 701 and `08 e2` at 705. They verify the stock transaction's effect, not the effect of that `08 11` in isolation. Studio's brightness round trip isolates each bare write on `0x11`, but its `0x06` reads bracket the two writes together. None of these brightness captures qualifies for a single-report comparison of both pages.

A cross-file comparison found complete EQ, Breath, and FPS preset pages that differ only at index byte 0 (`01`, `03`, `16`). All three sessions also returned the same complete all-on zone image, `ffffffff000101010001400100010a070850`.

| Capture (SHA-256 prefix) | Complete `0x06` request → last reply | Complete `0x11` request → last reply | Last preset OUT → successful USB completion |
| --- | --- | --- | --- |
| `fx1-e33.pcap` (`4779c09a874e0ae0`) | 20079 → 20445, EQ | 19715 → 19721 | 49035 → 49036, Breath |
| `fx2-e34.pcap` (`b9e5e47bb3fdab6c`) | 11876 → 12080, Breath | 11152 → 11158 | 66726 → 66727, FPS |
| `magnetic-selector-current-baseline.pcap` (`1993cdd4a17f408c`) | 1277 → 1351, FPS | 1355 → 1361 | None (read-only) |

`fx1-e33.pcap` and `fx2-e34.pcap` also contain other preset writes before the final one and `08 e2` traffic afterward (57551 and 73874, respectively). The read-only FPS baseline is a separate session. These snapshots strengthen the case for an index-only switch on this particular lighting image, but are not same-session full-page readbacks of isolated switches or proof of the inverse. In the 119-file replay (105 descriptor-attributed), no two consecutive complete `0x06` reads in one capture showed a preset-index change. Of 116 lighting OUTs with successful matched USB completions, five qualified for isolated full `0x06` and `0x11` comparisons: the two native Enter Light writes (`enter-light-bare.pcap` 107/285, only `0x11[7]`) and three FPS speed writes (`fps-speed-native-restored.pcap` 91, `fps-speed-studio-roundtrip.pcap` 173/351, only `0x06[204..206)`). This stricter comparison does not count the stock multi-report actions or confirm a preset or brightness change. Do not treat cross-file matches as authorization to replay.

The read-only baseline `magnetic-selector-current-baseline.pcap` (request 1277) has active FPS, with Gradient's candidate record `0x06[28..38)` equal to `00000000000010270000` and FPS's `0x06[198..208)` equal to `000001ffffff10270000`. The stock Gradient report in `fx1-e33.pcap` (submission/completion 27705/27706) carries the already-stored raw speed `10 27`; the original FPS report in `fps-speed-stock-drag.pcap` (701/702) matches the baseline FPS parameters. These archived frames and their matching stored parameters supplied the two directions for a controlled trial.

#### Full-page FPS → Gradient → FPS round trip

On a real SU68 running 1.5.7, Windows Ego Browser used the Studio WebHID writer on one owned handle, without using the Studio controls. The trial required exact preimages for both legs and issued the return frame only after both pages confirmed the first transition. `strict-fps-gradient-webhid-20261122-133941.pcap` (SHA-256 `7b7db7c6a66da31c099e3771cdd19b15e59390098fc582564ac617db6759e62d`) contains only two bare settings reports, interleaved with version, page reads and `HAND`:

| Leg | OUT / completion | `0x06` before → after request | `0x11` before → after request | Exact changes |
| --- | --- | --- | --- | --- |
| FPS → Gradient | 99 / 100 | 11 → 101 | 89 → 179 | `0x06[0]`: `16 → 04` hex |
| Gradient → FPS | 277 / 278 | 189 → 279 | 267 → 357 | `0x06[0]`: `04 → 16` hex |

Independent capture comparison confirmed both isolated changes. Before the return frame, the fresh page matched the first readback. Final requests 367 and 445 matched the original full 218-byte preset and 18-byte zone images byte-for-byte; the browser closed the HID handle. This proves restoration for this pair and exact starting images, not other presets, physical LED behavior, or power-loss persistence.

A later read-only Windows Ego WebHID preflight (`stock-macro-reload-20261122-132241-parity-preflight.pcap`, SHA-256 `712a462fa77185c9b566c85a9fec67ab31c5234fc32fad607f2264a0d195edf0`) matched the exact 14-byte active-M1/Programming-1 `DEV_INIT` (`050000010100010a013700000100`), all three original 1,052-byte banks, the full FPS preset image above and the all-on brightness-255 zone page. No setting was sent. On that image, all 21 non-EQ captured preset frames also agree with their stored ten-byte records: page offset `8 + 10 × (index − 2 − (index > 13 ? 1 : 0))` holds logical frame bytes `[6..12)`, `[4..6)`, then `[12..14)` (this alignment is only coincidentally right; see the [measured field mapping](#complete-light_cfg-and-per-preset-mb-fields)). The separate six-byte EQ block at `[2..8)` matches logical frame bytes `[8..10)` followed by `[4..8)`; this does not account for EQ gain bytes outside that block. The same field comparison matches all 22 presets on the archived lighting and parameter preflights. Captures with the isolated FPS speed change disagree for FPS only while raw 10426 is stored, then match again after reversal. This checks the captured frame templates against measured readbacks; it is not proof of firmware switch behavior or safety on other device images.

#### Complete-page non-EQ preset cycle

A Windows Ego WebHID trial used the Studio writer from the same archived FPS and all-on zone images. Each captured frame was independently matched against the stock templates in `fx1-e33.pcap`/`fx2-e34.pcap` or the verified FPS baseline. The trial refreshed complete exact preimages on every leg and stopped unless only the preset index changed. In `strict-lighting-non-eq-cycle-20261122-140102.pcap` (SHA-256 `a75bde7c74446acb82a60e68d84eabb8f982bc52ad7cb4c710e87dd5f661da75`), the order was `22 → 2 → 3 → 5 → 6 → 7 → 8 → 9 → 10 → 11 → 12 → 14 → 15 → 16 → 17 → 18 → 19 → 20 → 21 → 23 → 22`. All 20 bare `08 05` submissions (187–3569 at steps of 178) had status-zero USB completions, and independent capture comparison verified only `0x06[0]` differed each time; `0x11` remained byte-identical. Final requests 3659/3737 exactly matched both original images, and the handle closed.

Together with the separate Gradient round trip, every captured non-EQ preset has been selected and left on the measured image with full-page readback. This is not a test of every starting pair, wireless behavior, LED output, or persistence. The [EQ worker and host cache](MMPanel_STATIC_ANALYSIS.md#lighting-parameter-queues-and-readback) account for seven more wire bytes than the six-byte EQ record can validate; a later native test [measured](#complete-light_cfg-and-per-preset-mb-fields) that no snapshot page reflects them. The former writer left EQ out of the write picker and refused actual switches to or from EQ even if both lighting pages otherwise match the captured templates. EQ is still recognizable in captured frames and reads.

#### Isolated FPS speed on the active preset

On the same `2233:0061` SU68 (firmware 1.5.7), opening the already-active FPS preset in MMPanel 4.64 emitted the original frame. A focused thumb click and ArrowLeft attempt produced no further setting report, and independent native reads showed no change (`fps-speed-stock-adjust.pcap`, `85722b43f980dbd1`, original report 701, page requests 711 and 787). This does not establish whether MMPanel received the key event.

In `fps-speed-stock-drag.pcap` (`f506d179f90ffbe9`), frame 701 repeats the FPS baseline value `10 27`. A separate, short pointer drag of the FPS Speed thumb emitted `08 05 16 00 ba 28 00 00 01 ff ff ff 00 00 00 00 00 00 00 00` at frame 703; the two reports differ only in speed bytes 4–5. Stock startup page `0x06` request 319 and the independent post-exit request 713 bracket the change. The only difference across all 218 bytes was `[204..206)` `10 27 → ba 28` (raw `10000 → 10426`); the 18-byte zone page was unchanged at requests 41 and 789. No programming, layer-selector, or restart action was needed for the speed change.

With MMPanel closed, an independent native client compared both complete fresh pages with the measured edited values, sent the exact original frame once, and reread both pages. `fps-speed-native-restored.pcap` (`a0a247f388c7d4a0`) has the original stock-format report at frame 91, preimage requests 7 and 15, and restored requests 93 and 169. Offline comparison confirmed all 218 preset bytes and 18 zone bytes matched the pre-trial state. This verifies one raw speed round trip, not the full slider range, other FPS parameters, displayed units, physical animation, or power-loss persistence. Raw `9999` (`0f 27`) remains unsubstantiated: no attributed packet showing that value was found. A restoration helper is not packet evidence. Across the same 101 descriptor-attributed files audited for macro reads, comparisons of consecutive complete `0x06` reads at the same preset found four changed pairs, all at `[204..206)` in the stock, native restoration, and Studio FPS captures. No same-preset parameter difference was observed for another mode in this corpus; preset switches and projected snapshots are not isolated parameter tests.

*Former FPS speed writer, deleted in `a7eec0d`:* Studio exposed the other measured value after **Read page 0x6** recognized the exact active FPS image. It reused the same device and compared a fresh 218-byte preset page and exact all-on brightness-255 zone page before a single bare frame, then checked both pages again. It did not retry or restore automatically after an uncertain result. On Windows Chrome at 1280 × 720 with real hardware, `fps-speed-studio-roundtrip.pcap` (`97107805bbef05c8`) shows exactly two writes at 173 and 351. The verified preset reads at 175 and 353 match the native changed and original images respectively. Zone reads at 163, 253, 341 and 431 match each other and the original 18-byte image. The final preset page was byte-identical to the start and there were no other setting reports.

Apart from the isolated FPS speed pair, the former writer did not model custom preset parameters; the current transaction patches any stored preset field. For a supported non-EQ selection, the former writer sent the captured parameter bytes only when they matched the target's stored fields, and it did not attempt automatic rollback on an unconfirmed switch.

### Complete LIGHT_CFG and per-preset MB fields

**`LIGHT_CFG` (`08 11`).** In `claude-e-lighting-…`, starting from the custom Normal/64 image, each of the 18 payload bytes was changed alone (`baohe_r/g/b` `ff → de`, `sw_bright` `40 → 61`, `highlight` `00 → 01`, the switch and sync bytes toggled, `circle_bright` `40 → 61`, the four speeds raised by 33) and then restored. Every frame changed exactly page `0x11[i]` for frame byte `i + 2` and nothing else in the snapshot, confirming the [`LIGHT_CFG_INDEX`](#frame-field-indexes) map for all 18 fields. Raw `sw_bright` values 0, 1, 97 and 255 were accepted. The original frame restored the page. No frame received a reply. Physical effects were not observed, and none of these edits was saved.

**MB (`08 05`).** Sending `08 05 <mode> …` makes that preset active (`0x06[0]`) and stores **some** fields of its ten-byte record at `0x06[8 + 10 × k]`. `claude-e2-lighting-…` sent each of the 21 non-EQ presets once with distinctive values in every field (`dir 1`, a new speed1, `speed2 0x0203`, custom flag, RGB `12 34 56`), then the preset's own stored values, and compared the complete page:

| Stored from the frame | Presets |
| --- | --- |
| `r`, `g`, `b` | Normal (2) |
| `speed1` | Gradient (4) |
| `r`, `g`, `b`, `speed1` | Star (6) |
| `dir`, `r`, `g`, `b`, `speed1` | Wind (9) |
| `dir`, custom flag, `r`, `g`, `b`, `speed1` | Stream (5), Roll (7), Ladder (11), Blink (18) |
| custom flag, `r`, `g`, `b`, `speed1` | Breath (3), Ripple (8), Wave (10), Rain (12), Cross (14), Bump (15), Wv (16), Rotation (17), Donut (19), Love (20), MOBA (21), FPS (22), Helix (23) |

`speed2` was never stored. Within a record, `dir` is at `+0` (frame byte 3), the custom flag at `+2` (frame byte 8), RGB at `+3..+5` (frame bytes 9–11) and `speed1` at `+6..+7` (frame bytes 4–5). Writing each preset's stored values back restored its record. After the return to Normal the complete page matched the original image. No reply frames; none of these edits was saved.

This corrects the frame-to-record comparison described in the [parity preflight](#full-page-fps--gradient--fps-round-trip): it aligned record bytes `[0..6)` with frame bytes `[6..12)` and record `[8..10)` with frame bytes `[12..14)`, so `dir`/pad were compared with the frame's `speed2` and the record's `speed2` with two zero bytes. It agreed with every captured frame only because those fields were zero. The deleted `matchesStoredLightPreset` used that alignment. The current transaction builds the preset frame from the measured record offsets and predicts the stored subset per preset.

**EQ (`08 05 01`).** The frame maps `back_speed` (bytes 4–5), `spec_style` (6–7), `EQ_MODE` (8) and `EQ_BUTTOM_MODE` (9) to `0x06[4..6)`, `[6..8)`, `[2]` and `[3]`; changing them changed exactly those bytes and the original frame restored them. The seven gain bytes (frame bytes 10–16, `MainGain` and `SpecGain1`–`6`) changed nothing: distinctive gains `47 01 02 03 04 05 06` and the stock defaults `46 00 00 00 00 00 00` produced identical complete snapshots (`DEV_INIT`, three banks and the ten pages). **No readable page in the snapshot reflects EQ gain**, so a gain preimage cannot be read back. `claude-n-evidence-…` repeated the comparison with pages `0x18` (calibration, 450 bytes) and `0x00` added: they too were identical with distinctive and default gains, and the standard snapshot was again identical. Sequence selectors were not part of the read set. Whether the device applies or keeps the gains was not observed.

### Lighting zone state in omitted fragment bytes

The stock zone control sends `08 11` followed by 18 payload bytes, distinct from the `08 05` preset command. The page `0x11` response has two fragments advertising 6 bytes each. Keeping the first 12 payload bytes of fragment 1 and the first 6 of fragment 2 yields an 18-byte sequence. The generic 12-byte projection skipped six bytes of fragment 1, including bytes that changed in the zone captures.

| Capture | Target frame(s) | Observation |
| --- | --- | --- |
| `zone-e30.pcap` (`6d2cdeee7b26`) | OUT 15853, 17235 | Payload byte 6 toggled `0→1`; the final 18 bytes were `ffffffff000101000001400100010a070850`. |
| `zone2-e31.pcap` (`982950425eb4`) | IN 14417, 14421 | The reconstructed startup page exactly matched that prior final payload. |
| `zone2-e31.pcap` | OUT 17327, 17335, 18019, 18675, 18689 | Individual frame comparisons isolate byte 9 (`0→1`), byte 7 (`0→1`), and byte 6 (`1→0→1`). The final payload was `ffffffff000101010001400100010a070850`. |
| `lightw-e35.pcap` (`01526191365b`) | IN 37, 41 | The reconstructed startup page exactly matched the prior final payload again. |

The matches demonstrate readable zone state across these panel sessions, not restoration of the pre-experiment state or retention across power loss. With MMPanel closed, two independent Windows page reads returned the same 18-byte baseline as the final row. One receipt is `light-baseline.pcap` (SHA-256 `04b7fd0c581175ed6ce0290052581d8798e7c55790737b756ddb9c7a8db6d4c3`, request frame 7 and reply frames 9/13). A subsequent navigation capture showed no lighting write, so it does not verify a switch reversal. They do not by themselves isolate every visible switch name. Before exposing a zone write, verify one stock switch and its reversal against an exact 18-byte baseline and independent page `0x11` readbacks. Keep other zone bytes unchanged and do not apply a preset during the same test. The initial `Enter Light` trial below met the baseline-and-readback requirement for one switch. Later [named-zone trials](#four-named-lighting-zones) mapped and verified all four switches independently, then separately traversed all 16 switch states.

### Named `Enter Light` stock round trip

A separate trial on MMPanel 4.64 / SU68 1.5.7 operated only the visible `Enter Light` switch. It recorded the baseline, the switch off, and the switch back on, then read page `0x11` again with the panel closed. The payload frames differ only at zero-based offset 7 (`01 ⇄ 00`). The [pinned stock control](MMPanel_STATIC_ANALYSIS.md#j2w68-enter-light-and-mixenter) binds this byte to the MixEnter per-key lighting feature, not an LED specific to the Enter key. The visible effect and what triggers it remain unverified.

| Receipt | SHA-256 prefix | Frames | Observation |
| --- | --- | --- | --- |
| `enter-light-prelaunch.pcap` | `84544c239ae1cd14` | request 7, replies 9/13 | Standalone page read. Baseline 18 bytes: `ffffffff000101010001400100010a070850` (offset 7 `01`). |
| `enter-light-off.pcap` | `9d640e03244c5472` | 7, 9, 11; 19/21/25 | Frame 7 selects Programming layer 1 with `08 02 05 00 00 01 01 00 01 0a 01 37 00 00 01 00 00 00 00 00`. Frame 9 writes `08 11 ff ff ff ff 00 01 01 00 00 01 40 01 00 01 0a 07 08 50` 2.6 ms later, changing offset 7 `01 → 00`. Frame 11 is the `08 e2 ff` exit 51 s later. After MMPanel quit, independent request 19 with replies 21/25 read page `0x11`. |
| `enter-light-restored.pcap` | `089ca558c53458a8` | 701, 703, 705; 713/715/719 | Frames 701/703 repeat the same select-then-write sequence with the baseline payload, changing offset 7 `00 → 01`. Frame 705 is the `08 e2 ff` exit 25 s later. Independent request 713 with replies 715/719 returned exactly all 18 baseline bytes. |

The OFF and ON exchanges independently confirm the mapping and exact page `0x11` restoration for this one named switch. The stock layer-select report immediately precedes the write; the `08 e2 ff` report occurred at teardown, long after the write.

A separate native round trip with MMPanel closed captured exactly two non-read setting reports, the bare `08 11` OFF and ON reports at frames 107 and 285 in `enter-light-bare.pcap` (SHA-256 prefix `e4960194cc6ed303`). Each had a fresh exact 18-byte preimage and a fresh full readback; only offset 7 changed, and the final 18 bytes matched the original baseline. The advertised 38-byte projection of preset page `0x06` matched before and after each write. No layer-select, begin, or commit report was required. Neither trial establishes what other switch names map to, what other page shapes are writable, physical LED output, or retention across power loss.

The first Windows Chrome trial used the Enter-only control. Capture `enter-light-studio.pcap` (SHA-256 prefix `f06023a92f550fd9`) contains only the two bare setting reports at frames 37 and 59; separate native replies 73/77 confirm all 18 original bytes were restored.

### Four named lighting zones

Stock MMPanel 4.64 on SU68 1.5.7 names these zero-based offsets in the `08 11` payload: **Back Light** 5, **Under Light** 9, **Enter Light** 7, **Single Light** 6. On is `01`; off is `00`. These are offsets after the two command bytes.

| Receipt | SHA-256 prefix | What it verifies |
| --- | --- | --- |
| `zones-stock-baseline.pcap` | `afac36064c38d7dd` | Independent replies 9/13 reconstruct all-on `ffffffff000101010001400100010a070850`. |
| `zones-stock-off.pcap` | `8352c263d2ffee17` | Frames 1419/1423/1427 switched Back, Under and Single off in order. Each frame changed only that switch. Independent replies 1439/1443 reconstructed `ffffffff000000010000400100010a070850`. |
| `zones-stock-restored.pcap` | `2a5a83cf9a814d4f` | Frames 703/707/711 restored Single, Under and Back in reverse order. Independent replies 723/727 matched the all-on baseline. |
| `zones-stock-single-off.pcap` | `3370eac6c829ae5c` | Frames 703/707/711/715 captured independent Under and Single OFF→ON cycles; replies 727/731 matched the all-on baseline. |
| `zones-studio.pcap` | `ae6edc695f559c45` | Real Windows Chrome at 1280 × 720 CSS pixels. Bare reports 27/49, 71/93, 115/137 and 159/181 turned each switch off and back on in Back, Under, Enter, Single order. Each report had a fresh full preimage and exact 18-byte readback; no other setting reports occurred. Independent native replies 195/199 matched all baseline bytes. |
| `zones-stock-matrix.pcap` | `5be2d76598a55ce8` | Frames 703–763 (stride 4) traverse all 16 binary switch combinations one switch at a time and end at all-on. Replies 775/779 independently confirmed the restored 18-byte baseline. |
| `zones-studio-matrix.pcap` | `3b5152332b98915e` | Windows Chrome at 1280 × 720 sent the same 16 payloads as bare writes at frames 27–357 (stride 22), with exact reads immediately before and after each write and no other settings reports. Independent native replies 371/375 matched all 18 baseline bytes. |

*Former zone writer, deleted in `a7eec0d`; the current transaction writes any `LIGHT_CFG` byte (switch fields 0/1 only):* **Read lighting zones** bound the page to the selected HID device. Studio permitted all 16 measured combinations of the four `00`/`01` bytes; all other bytes had to match the captured baseline. It reread and compared the bound preimage before a write, sent one bare report changing one switch, and compared all 18 bytes afterwards. Unexpected readback invalidated the bound page; no retry was sent. The hardware trial visited every combination; the codec tests cover every directed single-switch edge. That matrix trial verified bytes, not physical LED output or power-loss retention.

The later read-only `su68-overlap-lighting-baseline-20261122T173952487Z/trace.pcap` (SHA-256 `f4bfad80089f36c261820477a3ec5b099ae6cc7fc231e0bf3ef2a23791dd72e3`) read `DEV_INIT`, `0x06` and `0x11` with no settings write. The two lighting pages exactly match the earlier 5.4.1.0 startup captures: active Normal (`0x06[0]=2`), Normal record `000001c500ff00000000` at `0x06[8..18)`, and zone body `ffffff40000101010000400000010a070850`. Raw brightness is 64, the Under flag is clear, and `0x11[11]` also differs from the measured writable scenes. Neither the captured default Normal frame nor the Studio zone/brightness write profiles matches this state. The Enter and Single Light physical tests were not started on this preimage; no writes were attempted to prepare the old scene.

On a complete `0x06` read, **Read page 0x6** shows the active preset index, the stored Normal custom flag and RGB from `[10..14)`, and the separate six EQ configuration bytes from `[2..8)`. It does not identify any of those EQ bytes as gain readback. Desktop Chromium at 1280 × 720 replayed the stock 5.4.1.0 response and displayed Normal (2), custom `1`, RGB `c5 00 ff` and EQ config `02 05 f4 01 01 00`. A subsequent one-fragment reply did not display stale values. Only two read requests and their HAND reports were issued; no write scope changed.

For a complete `0x11` response, **Read lighting zones** displays the raw brightness byte and the four named switch settings when all four values are binary, independently of whether the page is writable. An unfamiliar shape has no decoded settings; a complete page with a nonbinary switch value does not claim switch states. The native brightness-64 image replayed at 1280 × 720 in Chromium as Back/Enter/Single ON, Under OFF, without any zone or brightness write control or settings command. Supported write profiles and their exact preimage checks are unchanged.

#### Physical Under Light observation

On `snowin`, with MMPanel closed and SU68 firmware 1.5.7 at USBPcap bus/address `2/2`, a separate read-only preflight captured complete M1/M2/M3, `DEV_INIT`, and both lighting pages (`strict-enter-physical-preflight-20261122-152416.pcap`, SHA-256 `b1221d63e5e1c1a593ec7604335720f2919c12718e3250cd894814d51c69a283`). The hardware fixture was first considered for Enter Light, but the operator selected Under Light before any write.

The Windows Ego Browser WebHID helper (not the Studio buttons) used one owned handle. `strict-under-physical-roundtrip-20261122-152538.pcap` (SHA-256 `3514db481b3d4fbcd8abbd5509ee7ad3c5d5f6311f801c02b2eacbcfda1c9714`) records just two settings reports:

| Under Light | OUT / USB completion | Complete `0x11` request, before → after | Complete `0x06` request, before → after |
| --- | --- | --- | --- |
| On → off | 109 / 110 | 99 → 111, only byte 9 `01 → 00` | 11 → 121, all 218 bytes unchanged |
| Off → on | 297 / 298 | 287 → 299, byte 9 `00 → 01` | 199 → 309, all 218 bytes unchanged |

The original `0x11` body, `ffffffff000101010001400100010a070850`, was restored exactly. Both completions had status zero and the handle closed. The submissions were 6.549 seconds apart. The operator watched the keyboard and reported seeing the underglow go out and come back on. This is a direct visual observation on one wired sample at brightness 255 and the measured FPS preset; no light level was measured. It does not establish the physical output of Back, Enter or Single Light, other modes, or retention across power loss.

#### Physical Back Light observation

A separate Windows Ego Browser WebHID round trip on the same wired SU68 and FPS/255 scene changed only Back Light. In `strict-back-physical-roundtrip-20261122-152748.pcap` (SHA-256 `2cd003b2f33ea85ad55bfd7806eea68e845aaea071f6eab07b8cc3c458cbc1ac`), the only settings OUTs were 109/297, with status-zero completions 110/298, 6.550 seconds apart. Complete `0x11` reads 99 → 111 and 287 → 299 show only offset 5 changing `01 → 00 → 01`; **Under Light at offset 9 stayed `01` throughout**. All four complete `0x06` reads (11, 121, 199, 309) matched byte-for-byte, the original 18-byte `0x11` was restored exactly, and the handle closed.

The operator reported that both the key backlight and underglow went out and came back on together. Thus the separate switch bytes do not imply independent visible output on this fixture. The stock Back Light submissions at `zones-stock-off.pcap` frame 1419 and `zones-stock-restored.pcap` frame 711 match the respective bare test reports byte-for-byte, and each capture includes the same complete FPS preset image. Stock also sent companion `08 02` reports (1417 and 709) and other zone writes during those sessions. The physical observation was made with MMPanel closed; matching payloads support, but do not directly verify, the same visual effect in MMPanel. No LED circuit topology or behavior on other presets or firmware was measured.

### Global Back Light brightness

The Back Light grid's top slider is separate from preset details. The controlled MMPanel 4.64 trial dragged the thumb from maximum to a lower position and reopened the panel before returning it to maximum. `brightness-stock-adjust.pcap` (`c74a63fef9204267`) frame 703 carries `08 11` with body `ffffffd8000101010001400100010a070850`; independent replies 791/795 match it. `brightness-stock-restored.pcap` (`7572abbde8512205`) frame 703 carries `08 11` with the original body `ffffffff000101010001400100010a070850`; independent replies 789/793 match it. Thus only payload offset 3 changed (`255 → 216 → 255`) with all four switches on. The complete 218-byte preset page `0x06` matched before, between and after these changes. This supersedes the earlier no-write observation for the slider, but does not establish other brightness values, custom preset parameters, physical luminance or persistence across power loss.

*Former brightness writer, deleted in `a7eec0d`:* Studio exposed only the opposite raw value for these two exact all-zones-on states. While the page held `216`, only the brightness restoration was supported; zone writes still required their measured `255` states. On real Windows Chrome at 1280 × 720, `brightness-studio-roundtrip.pcap` (`df2be5573f6fd5de`) has just the two bare settings reports at 105/127, each bracketed by exact 18-byte preimage/readback. Independent replies 295/299 match the original page. Complete `0x06` exchanges at 9–81, 141–213 and 219–291 also match the original 218-byte candidate byte-for-byte. Those historical `0x06` reads bracket the pair of bare writes, not each write individually; all seven full preset images across the stock adjust, stock restore and Studio round-trip captures are byte-identical. That writer later checked the complete `0x06` image before and after each brightness change, in the same HID session as the exact `0x11` readback. A malformed preimage prevented the write; an unconfirmed result invalidated the bound page without retrying or restoring. The 1280 × 720 Chromium mock-HID tests (`tests/lighting-preset.browser.mjs`, deleted in `e50ca5f`) also cover deliberate preset drift. The strict success path was then verified on real SU68 1.5.7 from Windows Ego Browser at 1280 × 720. The separate read-only `strict-bank-preflight-20261122-130131.pcap` (`47e845a764a582c1`) attributed the device and captured all 88 M1 fragments at frames 203–553; the app reported firmware 1.5.7 and 75 records.

The action capture `strict-brightness-20261122-130226.pcap` (SHA-256 `f959da7244a5508cbddd6b498b90f7cd2323683adcc1a207aca67c8464812327`) contains exactly two settings reports, both bare `08 11` with status-zero USB completions. Independent capture comparison confirms the nearest complete preimage and postimage of both pages for each report:

| Raw brightness | OUT / completion | `0x06` before → after request | `0x11` before → after request |
| --- | --- | --- | --- |
| `255 → 216` | 183 / 184 | 105 → 195, no changes in 218 bytes | 95 → 185, only byte 3 |
| `216 → 255` | 361 / 362 | 283 → 373, no changes in 218 bytes | 273 → 363, only byte 3 |

Fresh final page requests 451/529 matched both pre-trial images byte-for-byte, including the all-on brightness-255 state. This verifies the strict brightness transition and reversal on that preimage, not preset switching, physical LED output, power-loss retention, or a hardware-induced mismatch.

#### Physical brightness observation

On the wired SU68 running firmware 1.5.7, a Windows Ego WebHID helper held raw brightness `216` for about 6.58 seconds and restored `255`. `strict-brightness-physical-roundtrip-20261122-233721.pcap` (SHA-256 `5e748bda729cfe98e79efe74613aaf2adc7394976fa9ff3846ce34e1b40bc894`) has exactly two settings OUTs, 187/531, with status-zero completions 188/532. Complete `0x11` reads at 99 → 189 and 443 → 533 show only byte 3 changing; final request 699 matches the original all-on image. All eight complete 218-byte `0x06` reads matched the original FPS image. The handle closed.

The operator saw no difference in either the key backlight or underglow at these two settings and reported also seeing no difference with MMPanel's brightness control or the keyboard shortcut. This verifies the setting change and exact restoration, not a luminance change or a hardware fault. The operator separately described **Single Light** as fixed lighting for selected keys independent of the preset, and **Enter Light** as an effect triggered by keypresses with selectable modes. These reports guide further analysis; they were not captured as controlled visual tests against the two switch bytes.

### Key Range writes per-key rapid-trigger thresholds to page `0x19`

The sidebar's `Key Range` view is the panel's rapid-trigger editor, not a bulk remap. Selecting a key paints two badges on it — a green badge above the key label and a red one below — and the `RT` button opens a panel with `Head`, `Trig` and `Release` sliders, a note reading `When the top is 0, it is in full RT mode`, and a separate control labelled `Apply to all, and restart.`. The operator checked the colours against the sliders: **green is the release depth and red is the trigger depth**, so the badge above the key is release and the badge below is trigger; `Head` is the initial press depth the panel shows separately. Only the per-key save was exercised here; the restart path is out of scope.

Saving that panel sends one bare frame:

```
08 31 01 00 02 01 01 <head:LE16> <trig:LE16> <release:LE16> b4 00 1e 00 00 00 00
```

with every threshold in units of 1/200 mm, so `0.050` is `0x0a` and `0.100` is `0x14`. Two saves of key `A` prove it:

| action | frame bytes 7–12 | page `0x19` |
| --- | --- | --- |
| save unchanged (`Head` `0.050`) | `0a 00 0a 00 0a 00` | no change at all |
| raise `Head` to `0.100`, save | `14 00 0a 00 0a 00` | `[292]` `0x0a` → `0x14` |
| replay `0a 00 0a 00 0a 00` from this client | — | `[292]` `0x14` → `0x0a` |

An independent replay changed the page as shown in the last row. The device answered each write with an `00 c9` status record; the page diff confirms where the value landed.

The historical diffs used only eight advertised bytes per fragment. These projected offsets looked like variable-width slots:

| frame bytes 4–6 | head | page `0x19` |
| --- | --- | --- |
| `02 01 01` (the panel's own A save) | `0x0a` | `[292]` |
| `02 01 03` | `0x0b` | `[290]` `0x01`→`0x03`, `[292]` `0x0a`→`0x0b` |
| `02 01 05` | `0x0c` | `[290]` `0x03`→`0x05`, `[292]` `0x0b`→`0x0c` |
| `02 02 02` | `0x0b` | `[300]` `0x00`→`0x02`, `[302]` `0x32`→`0x0b` |
| `02 02 00` | `0x32` | `[300]` `0x02`→`0x00`, `[302]` `0x0b`→`0x32` |

The captures support the existing type-1 magnetic layout instead of a field-group/slot model. In the full capture projection described below, `[290,292]` become `[434,436]` (key `(2,1)` flag/head) and `[300,302]` become `[448,450]` (key `(2,2)` flag/head). Bytes 4–6 of the captured A save (`02 01 01`) are consistent with row 2, column 1 and RT flag 1, matching the stock serializer. The final 704-byte projection matched the earlier 704-byte projection; the historical probe did not check every byte of the 1,052-byte bank. Studio already exposes type-1 settings through its complete-bank-verified M1 editor, not through a separate slot writer. This does not establish an M2/M3 edit or bulk write.

### Auxiliary lighting pages

Stock startup in `brightness-stock-adjust.pcap` (SHA-256 `c74a63fef9204267d0ec2dac420a81f4504d65a31e9fb3f23423727d67c40687`) read two further lighting tables on the descriptor-attributed SU68. The [pinned receiver and layouts](MMPanel_STATIC_ANALYSIS.md#lighting-parameter-queues-and-readback) identify them as MixTop and MixCircle, not input features. All replies in each exchange advertise the last-fragment length. The offline inspector retains 12 bytes from each nonfinal fragment and only the advertised bytes from the last.

| Selector | Request → replies | Fragments × advertised bytes | Full image | Image SHA-256 |
| --- | --- | --- | --- | --- |
| `0x07` MixTop | 435 → 437–685 | 63 × 6 | 750 bytes | `e1fc15e239917925410fc812ea59e806114be1160ac27177f82bcc69522703ad` |
| `0x09` MixCircle | 397 → 399–431 | 9 × 10 | 106 bytes | `fe87aab72bc64158bbac66b072dce32a134253c3d97befd3a139e94347bba8de` |

The MixTop image is 75 identical ten-byte records (`0001ffff00ff00ff00ff`). The MixCircle image begins `09 00` before thirteen eight-byte records. In an audit of 76 distinct descriptor-attributed local captures, all 30 complete reads of each selector matched these images. The named stock brightness write at frame 703 was `08 11`, after both reads. Separately, `prog-current-baseline.pcap` (SHA-256 `db25d07cb860cea1d3a49aabcb0af6f23ee6275f69db8b7d45c87dfc86a374e4`) has an independent `0x08` MixEnter request at 1613 and 51 × 12 replies at 1615–1815. Its full 612 bytes (SHA-256 `f9908b0116632732bcb0c07fb7aa0e95bdf610d50fa6eb9a2735201fe4a97e3b`) match the host layout's 12-byte header plus 75 eight-byte entries.

On the real SU68 in Windows Ego Browser, the shared WebHID reader reported firmware 1.5.7 and read `0x09 → 0x07 → 0x08` on one owned handle. `strict-bank-preflight-20261122-133544-auxiliary-lighting-webhid.pcap` (SHA-256 `37a9ed008396033e74b77a65d455f083ae4912604fe85e2b2efb0ab70cc71d8f`) has requests 11, 49 and 303, with indexed replies through 45, 299 and 505 respectively. Both projections of all three replies matched the corresponding archived image byte-for-byte. The capture contains a firmware-version query, those three INIT requests and 123 `HAND` reports; no settings writes. The browser closed the handle. That trial exercised the protocol reader directly. In a later production Studio run on the real SU68 at 1280 × 720, **Read MixTop**, **Read MixEnter**, and **Read MixCircle** displayed complete candidate sizes 750, 612 and 106 bytes. **Read wireless configuration** displayed raw AirRate `4` from the five-byte `0x0f` image `04 09 cd 20 ab`, exactly matching stock. `strict-auxiliary-pages-studio-20261122-135959.pcap` (SHA-256 `0477afc11d0bd9e08ff0b304d5e2593f6beeb45b7d4c9cbf32d232e3ad77c2fd`) records complete exchanges at 7–257, 261–463, 467–501 and 505–507; it contains four INIT requests, 124 HAND reports and no writes. The three lighting images matched the independent WebHID capture; the handle closed after each read. Neither wireless operation, wired polling, physical light output, editing nor rollback was tested.

### Auxiliary lighting writes

`claude-k-auxlight-…` (SHA-256 prefix `01ba7413ae2f4aba`) wrote the three auxiliary tables with the frames of the [stock builders](MMPanel_STATIC_ANALYSIS.md#stock-outbound-frame-inventory) and compared complete snapshots. Each original record restored its page exactly.

- **MixCircle (`08 0b 00 <mode> <speed1 LE16> <speed2 LE16> <custom> <r> <g> <b>`).** The frame activates the mode (`0x09[0]`) and stores some fields of that mode's eight-byte record `{custom, r, g, b, u2 speed1, u2 speed2}`, at `0x09[2 + 8 × k]` in the order breath, gradient, stream, star, apmGradient, apmStream, normally, blink, apm_reptile, timer, bump, lazer, horse. Mode 3 (breath, `k = 0`) stored custom, RGB and `speed1`; mode 7 (normally, `k = 6`) stored RGB only; mode 1 (apm_gradient, `k = 4`) stored `speed1` only. `speed2` was not stored. No reply frames.
- **MixTop (`08 08 01 <col> <row> <actived> <mode> <a> <r> <g> <b>`, cmd 1 = single).** Column 1, row 2 changed record 7 of page `0x07` (ten-byte `mt_led` records): bytes `[73..76)`, the normally R/G/B at record `+3..+5`. No reply.
- **MixEnter (`08 09 01 00 00 <col> <row> <locked> <mode> <follow> <custom> <r> <g> <b>`).** Column 1, row 2 changed record 7 of the `me_key_t` array (page `0x08[68..76)`): `mode` `03 → 02`, custom flag and RGB. Each write was answered within 1 ms by `00 c5 64 14 01 ff 01 ff ff 01 18 18 18 18 18 18 18 18 01 00`.

MixTop and MixEnter records are therefore **column-major**: index = `col × 5 + row` (zero-based), unlike the row-major KEY and MAG tables. MixCircle, MixTop and the lighting pages are saved by `08 f2`, MixEnter by `08 c5 00 <token>` ([save summary](#save-command-summary)). Only these records and fields were exercised and visible effects were not observed. Studio writes MixCircle for the three measured modes and saves MixEnter; it sends no MixTop or MixEnter record writes.

### Fragment projections and candidate record layout

The `bytes` field of the generic page reader and the historical Windows probe copy the advertised fragment length. For this firmware that omits bytes carried in some replies. `readJ2w68Page` also yields `candidateFullBytes` for the observed 2 × 2 shape on `0x01`, the 401 × 8 shapes on `0x02`/`0x04`/`0x13`, the 19 × 2 shape on `0x06`, and the 2 × 6 shape on `0x11`. The 19 × 4 shape on `0x0d` yields a 220-byte Combo candidate in both Studio and the offline capture inspector. It rejects inconsistent total counts, indexes and lengths outside 1–12; a valid stream of a different shape retains only the advertised projection. Ordinary remap and counter-strafe compare complete candidates for collateral bytes; per-key DKS, FN, media and clear verify only their measured projected fields. General preset selection, isolated FPS speed, zone switch, and global brightness writes compare the relevant `candidateFullBytes`. For a captured transfer in which each fragment advertises 8, projected offset `p` maps to candidate full offset `12 × floor(p / 8) + (p mod 8)`. Use this only for those validated transfers.

- **Backlight:** `light-param-baseline.pcap` (SHA-256 prefix `53694e7723f6b791`, frames 9–81) has 19 replies advertising two bytes each. Assembling 18 × 12 + 2 yields a 218-byte candidate alongside the 38 advertised bytes, consistent with the [stock receiver](MMPanel_STATIC_ANALYSIS.md#lighting-parameter-queues-and-readback). The capture reported current preset 22 and no settings reports. This new read-only projection does not authorize a parameter write.
- **Magnetic:** `lightw-e35.pcap` (SHA-256 prefix `01526191365bb2a0`) contains all 88 indexed M1 replies, all advertising 8. Taking the first 8 of each produces 704 bytes identical to `rt-19.bin` and `rt5-19.bin`; `rt2-19.bin` differs only at `[292]` (`0a→14`). The canonical M1 reader uses all 12 nonfinal payload bytes and 8 final bytes (1,052 total), so the old 704-byte comparison cannot establish full restoration. The `08 31 01` reports in `keyrange-e39.pcap` and `rt2-e40.pcap` differ only at that A head value.
- **Programming:** In both `full-e24.pcap` (`d859d509e617c2dd`) and `fam-e21.pcap` (`032f94cee136ed66`), pages `0x02` and `0x13` have 401 indexed replies each, all advertising 8. The advertised projection is 3,208 bytes; taking 12 nonfinal bytes and 8 final bytes yields a 4,808-byte candidate. All 75 coordinate pairs match `(row + 1, column)` at candidate offset `64 × keyIndex + 17` in each of the four exchanges. This supports fixed 64-byte spacing of these coordinate fields, not a complete schema. A separate read-only Windows preflight (`captures/readback-preflight/pages.pcap`, SHA-256 `0885980ea5c35ba6ad2387a4fbde81f40ec5fbd7121b140310d85f66f0209477`) captured 401 replies per page `0x02`, `0x04`, and `0x13`, with matching native projections. Coordinate matches were 75/75, 74/75, and 75/75 respectively. Record 14 in `0x04` holds `(0,4)` at these coordinates instead of `(1,14)`; the read alone does not explain the difference. No setting was written. The capture inspector reports these checks as `programmingPages`, not as validation of arbitrary record writes.
- **Implication for previous diffs:** Projected binding pairs `[225,226]`, `[269,270]`, and `[909,910]` map to the same relative candidate offsets `[17,18]` for records 5, 6, and 21. Projected mode markers `[732]`, `[1328]`, `[1372]` map to complete offsets `[1096]`, `[1992]`, `[2056]`: the first byte of records 17, 31, and 32 after the eight-byte page header. Record 33's first byte, full offset `[2120]`, is past the eighth byte in its fragment and has no projected index. The marker at `[1328]` and the historical `0x1f` macro write therefore fit one record, rather than offsets shifting.

The stock modifier capture `mod-e22.pcap` (SHA-256 prefix `ae5fa6b9e5f33cd1`) brackets a single `08 03` submission at frame 2381 with complete page `0x13` reads at 769–2371 and 6001–7603. The only other decoded `08` OUTs between those reads are `08 e1` at 2373 and `08 e2` at 2385. The 4,808-byte candidates (SHA-256 prefixes `1a4cdca9f54fa6a4` and `7f9f746bf81feda7`) differ at exactly offsets 337 (`01→04`), 338 (`05→00`), and 345 (`00→01`). The projection exposes the row and column changes at 225/226 but omits 345. The final values at all three offsets equal logical write bytes 10, 11 and 16. The [host field layout](MMPanel_STATIC_ANALYSIS.md#j2w68-full-key-programming-remap) and independent cache diff corroborate byte 345 as the candidate `mod.mode` byte for this record. Its exact reversal remains unverified; a projected pair comparison cannot prove a complete descriptor transition. This is a stock modifier capture, not a browser round trip or evidence that the same hidden byte changes on every remap.

*Former remap writer, deleted in `988f9cc`:* Before a remap, Studio read the full selected page without activating it. It refused a nonordinary record or a record with a nonzero macro step count before any settings report. After confirming the requested layer, it reread the selected page and required exact equality with the first read before sending the record. The 4,808-byte comparison after the write rejected even those collateral bytes hidden by the advertised projection. The former Node mock-HID regression in `tests/j2w68-remap-write.test.mjs` allowed the stock layer-3 `mod.mode` transition and rejected unprojected corruption on layer 2. The production build at 1280 × 720 Chromium also displayed the unconfirmed-write alert on a matching pair with a hidden collateral byte, sent no second record, and closed the mock HID handle. This change was not exercised by a new SU68 write and does not establish an exact layer-2 inverse or check collateral effects on other tables.

`strict-programming-scene-baseline-20261122-135056.pcap` (SHA-256 `0ff2f20f08785e19e661b150fcc1d47d2174e1ecac169e8ed34ddd27152f6ab6`) independently confirmed the current scene on one Windows WebHID handle. The complete pages `0x02`, `0x04`, and `0x13` at requests 1365, 2971 and 4577 matched the saved four-step layer-1 descriptor and the two archived zero-step pages, respectively. All three record-5 target pairs still contained `01/05`, but the layer-1 record was a macro. The layer-2 record has ordinary mode and inner `mod.mode` byte 345 = `00`; the projected return pair alone cannot establish restoration of that mode byte. No settings were sent in this acquisition.

A current native preflight on `snowin` (`stock-541-l2-preflight-20261122T172447986Z/trace.pcap`, SHA-256 `85932a6c4cf7d0c7dd2cbb25e84485413d4640f200a0d5a9a823add569137555`) read `DEV_INIT` (7 → 13) and both complete Programming layer-2/3 pages (`0x04` 15 → 1617, `0x13` 1619 → 3221). `DEV_INIT` is the known active-M1, Programming-1 image. The two 4,808-byte descriptors are identical. Record 5 has ordinary mode, no steps, pair `(1,5)` and `mod.mode=0` in both. Only the three reads and 801 HAND reports were sent. Rewriting the original row/column through another mode-1 remap is not a demonstrated inverse of a transition to `mod.mode=1`; the preflight did not send a selector or edit.

A follow-up scan of 142 digest-distinct classic PCAPs from the repo capture tree and local scratch capture directories found 128 attributed to the normal SU68. For each Programming selector, it checked adjacent, nonoverlapping complete 4,808-byte images in the same file for exactly one intervening `08 03` or `08 04` submission with a matched status-zero completion. Only the layer-3 modifier interval above met that filter. In particular, no layer-2 assignment or mode-0 inverse in that corpus can be confirmed from a complete isolated before/after pair. This does not rule out writes with incomplete or grouped readback.

On a real SU68 at 1280 × 720, production Studio reported layer-1 record 5 as an unknown assignment rather than a normal binding and refused **Write remap** for it. An independent read-only browser fence blocked no reports. `strict-remap-macro-protection-20261122-135314.pcap` (SHA-256 `68d0046b0169f3058b674e1283c3c93b742ccfbf0872d0a989d4353a1a8cb601`) has only two full `0x02` exchanges (requests 7 and 1613) and 802 HAND reports, with no selector or assignment write. Both images exactly match the saved macro descriptor. Selector-induced page drift and malformed preimages were verified with mocks, not injected on hardware.

### Read-only Programming binding display

Studio's existing **Read page** buttons for `0x02`, `0x04`, and `0x13` show the last readback without selecting a Programming layer. For the observed 401-fragment layout, the display reports the measured target pair for record 5 on all three pages and record 6 on layer 1. Only record 5 on page `0x13` can classify the specific FN, media, or DKS marker. A normal target pair is reported only when the complete record has ordinary mode and zero stored steps; otherwise the pair may be stale and is withheld. Media shows the two read-back payload bytes; DKS does not identify the trigger. Unlisted records and unverified assignment types remain unknown. The display is cleared before a new page read or Programming write; it is not a backup or an undo mechanism.

The same buttons show the raw aggregate **Macro descriptor step count** (candidate bytes 4–5, LE16) and compare it to the sum of the step counts in the pinned host layout's mode-1 records. Studio and the capture inspector use the same decoder on the full 4,808-byte candidate from the measured 401 × 8 framing, not the 3,208-byte advertised projection. At 1280 × 720 the [Chromium mock-HID regression](../tests/macro-descriptor.browser.mjs) checks matching zero and positive counts, a mismatch, and an unmeasured fragment length reported as unknown. Only descriptor INIT and HAND reports are sent. A matching positive count identifies a candidate fixture for further investigation, not verified stored data. These descriptor buttons do not request macro sequences, read playback steps, or change any setting. The separate [layer 1 macro action](#saved-test-macro-descriptor-echo-on-reload) requests the measured sequence without writing.

Offline replay of the three attributed exchanges in `prog-current-baseline.pcap` confirmed `(1,5)` for record 5 on all layers and `(1,6)` for record 6 on layer 1. The layer-2 record-14 exception is not decoded as a binding. Mock-HID tests verified that reading the three pages emits only the respective INIT requests and HAND pacing, with no selector or settings write.

A fresh real-SU68 check at 1280 × 720 in Windows Chromium (`index-D9RlsobE.js`) showed those same bindings on all three layers without alerts. The M1 startup read reported magnetic layer 0. Each complete Studio page matched the independent Windows-native read byte-for-byte, including all 4,808 candidate bytes and the 3,208 advertised bytes:

| Page | Native request → replies | Studio request → replies |
| --- | --- | --- |
| `0x02` | 7 → 9–1609 | 553 → 555–2155 |
| `0x04` | 1611 → 1613–3213 | 2159 → 2161–3761 |
| `0x13` | 3215 → 3217–4817 | 3765 → 3767–5367 |

`programming-bindings-native-read.pcap` (SHA-256 `20ea9c39ccc7ba20ceb4e165525ff98d4cae0857f09f8f2d3fb99bae7be94fc9`) contains only the three page reads and pacing. `programming-bindings-studio-read.pcap` (SHA-256 `1586889ffcfbc44ed2b1812c2723ef85ee6b09eec675ca03f7488c55622470d1`) adds the ordinary startup and M1 bank read; no layer-select or settings write was sent. All six complete descriptors report `all_step = 0`. This fresh state is not a positive macro fixture, and no sequence request was attempted.

### The counter-strafe modes are bare selector frames

The stock mode segment applies one bare table selector (no `08 e1` or `08 e2` wrapper or save step), with the rest of the 20-byte logical payload zero. The panel's indicator can remain on DKS after another mode is selected; use readback instead.

Complete native USBPcap reads on firmware 1.5.7 showed these changes relative to Off. The four offsets begin records 17, 31, 32 and 33 (stock W, A, S and D); the old projection omitted offset `2120`.

| Bare mode selector | Full `0x13[1096,1992,2056,2120]` |
| --- | --- |
| `08 03 09` (`WASD_DKS_ON`) | `04 04 04 04` |
| `08 03 0b` (`SNAP_TAB_ON`, from Off) | `00 05 00 05` |
| `08 03 0a` (`WASD_DKS_SNAP_OFF`) | `00 00 00 00` from either |

For each isolated round trip, the complete 4,808-byte pages `0x02` and `0x04` were unchanged, only the specified bytes changed on `0x13`, and full `DEV_INIT` changed only at byte 2 when selecting or returning from Programming 3. The three mode commands recorded a successful matched OUT completion and an identical `00 c8 00 00 00 00 00 00 ff 00 00 00 ff 00 ff 00 00 00 00 00` input status; readback, not that status, confirms the state. The two Off inverses restored all three pages exactly and Programming 1 was restored. In `captures/readback-preflight/`, the baseline `su68-overlap-baseline-20261122T172947012Z/trace.pcap` hashes to `5191f0d5394e298babd7b2c03d0855807e65f9c2222e3b8366410b40e9a48ec5`; the WASD and SNAP apply captures are `su68-overlap-layer3-wasd-20261122T173139576Z/trace.pcap` and `su68-overlap-layer3-snap-20261122T173506502Z/trace.pcap` with report/completion/status at frames 3223/3224/3225 in both. Final restore captures are `su68-overlap-layer1-restored-20261122T173400727Z/trace.pcap` and `su68-overlap-snap-layer1-restored-20261122T173627583Z/trace.pcap`.

**Complete transition matrix.** `claude-t-counter-20261122t213636z` (SHA-256 prefix `ac8bd962d3e23419`), native, with layer 3 active, sent every command from each of the four consistent marker states and read the complete page `0x13` after each frame. Values are the mode bytes of W `[1096]`, A `[1992]`, S `[2056]` and D `[2120]`; no other byte of the page changed in any step, and the W/A/S/D records were otherwise at their defaults.

| State before (W A S D) | `08 03 0a` Off | `08 03 09` WASD DKS | `08 03 0b` SNAP |
| --- | --- | --- | --- |
| off `0 0 0 0` | unchanged | `4 4 4 4` | `0 5 0 5` |
| WASD DKS `4 4 4 4` | `0 0 0 0` | unchanged | `4 5 4 5` |
| SNAP `0 5 0 5` | `0 0 0 0` | `4 4 4 4` | unchanged |
| WASD DKS with A/D SNAP `4 5 4 5` | `0 0 0 0` | `4 4 4 4` | unchanged |

Off always writes 0 to all four, WASD DKS always writes 4 to all four, and SNAP writes 5 to A and D only. All twelve transitions are measured, superseding earlier statements that some were not. Each of the 15 mode frames was answered by `00 c8 … ff` after 1–2 ms. A first run (`claude-t-counter-20261122t213616z`, `0cf3652a3e04941b`) stopped on a harness error right after selecting layer 3 and sent no mode frame; the measured run started from that RAM-only selection. After reselecting layer 1 the final state equalled `claude-baseline3-…`.

*Former writer; the current transaction verifies the exact complete page `0x13` after each mode frame:* The older Studio hardware sequence WASD DKS → SNAP → Off compared only the 3,208-byte projection. The next Studio guard checked the complete page before selecting the layer, verified selection did not alter the page, and compared all bytes after the single mode frame. For SNAP it required both A/D markers to become `05` and W/S to stay unchanged. It required matching W/S and A/D pairs with known values; it did not retry or restore an unconfirmed write. The read-only Studio label uses all four markers from the complete `0x13` image, not projected offset `[1328]` alone. That projected offset is not a general counter-strafe indicator on other pages (see [layer-1 macro overlap](#macro-transfer-framing-and-layer-1-readback)).

Desktop Chromium at 1280 × 720 replayed the measured complete page images through mock HID. Studio confirmed WASD DKS and Off, rejected a SNAP response with correct mode bytes but an additional change at unprojected offset `2121`, sent each mode once, and closed the owned handle. The isolated native round trips and physical input captures above used the real SU68; this browser verification did not make additional hardware writes.

The read-only browser check replayed the archived SNAP image as **A/D SNAP** and a second complete image with only unprojected D offset `2120` changed to zero as **unknown**, even though the projected A marker remained `05`. Both reads closed the handle without a device write.

#### Delayed mode status and interrupted physical test

On `snowin`, `su68-wasd-ws-20261122T180614099Z/trace.pcap` (SHA-256 prefix `f3e70da8a9f8c4e03`) confirmed the layer selector, then submitted one `08 03 09` at 9817 (status-zero completion 9818). The `00 c8 00 00 …` mode status arrived at 9821, **2.013 s** after submission and ahead of the first reply to the intervening `DEV_INIT` request at 9819. The strict native reader stopped rather than treating the status as an INIT fragment. The operator was not cued to press keys in that capture.

A fresh independent read in `su68-wasd-ws-recovery-20261122T180728302Z/trace.pcap` (SHA-256 prefix `8dc309bf65a9cb655`) confirmed the exact Layer 3 WASD preimage (`04 04 04 04` and no other table changes). Its only settings OUT was the approved Off at 4911/4912. At 4913, **2.012 s** after submission, it returned `00c800c900000000ff000000ff00ff0000000000`, differing from the earlier status only at logical byte 3. Subsequent independent reads in `su68-wasd-ws-off-postflight-20261122T180758481Z/trace.pcap` (SHA-256 prefix `14d3b823301500db`) confirmed that Off had applied exactly. The only settings OUT there was returning to Programming 1 at 4911/4912. Final `DEV_INIT`, all three complete Programming tables and both lighting pages matched the original scene byte-for-byte. Neither WASD nor Off was resent.

A second WASD capture, `su68-wasd-ws-20261122T180850908Z/trace.pcap` (SHA-256 prefix `8b2680eb1e9eebe4c`), independently returned the same `c9` variant at 9819, 2.012 s after `08 03 09` at 9817/9818, with no intervening read. It is therefore not an Off-only distinction or evidence of a specific command outcome on its own.

The former writer waited for one of the two exact observed mode statuses before starting `0x13` readback for at most 6.5 seconds (the current transaction also waits up to 6.5 s, for any status of the KEY receipt class). Neither status identifies the selected mode or replaces the full-page comparison; an unexpected or missing status stopped that writer without retry or automatic restoration. The delayed status replayed against complete pages in 1280 × 720 Chromium for WASD and Off. Each operation reported success and closed the mock HID handle. This software verification did not send hardware writes.

#### Physical A/D overlap

On `snowin`, with MMPanel closed and no settings writes, the operator made isolated physical A, S and D presses, then overlapped A → D and D → A with the second key released first. `stock-541-physical-read-20261122T172814840Z/trace.pcap` (SHA-256 `7f99b015ef7ea73a96778cff91d209fcd4104b8c9aebd41503deafed347714a`) contains a matched `2233:0061` descriptor and exactly 14 successful `MI_01` input reports. Frames 7–17 gave isolated A, S, D states, each followed by release. Frames 19/21/23/25 gave `A → A+D → A → released`; 27/29/31/33 gave `D → A+D → D → released`. No other keys or settings traffic appeared. These establish normal overlapping output on the unchanged Programming-1 fixture, not the behavior of the three selected Programming-3 modes. They do not independently verify S or D's magnetic matrix coordinates.

The operator then repeated both overlap orders on confirmed Programming-3 fixtures. Adjacent duplicate reports are collapsed below, not treated as new presses. Empty keyboard states are shown as `∅`.

| Mode | Physical A first | Physical D first | Capture `trace.pcap` directory, SHA-256 prefix |
| --- | --- | --- | --- |
| Off | `A → A+D → A → ∅` | `D → A+D → D → ∅` | `su68-overlap-key-off-20261122T173051459Z`, `3a8ea63d0f2400bf3` |
| WASD DKS | `A → A+D → A → ∅ → D → ∅` | `D → A+D → D → ∅ → A → ∅` | `su68-overlap-key-wasd-observed-20261122T173212420Z`, `c18066d04d7be393` |
| SNAP | `A → D → A → ∅` | `D → A → D → ∅` | `su68-overlap-key-snap-observed-20261122T173534483Z`, `6a245e6c9d0391a9` |

WASD DKS emitted the previously released key for 19.749 ms or 19.625 ms after release of the last held key. SNAP sampled only the last-pressed key while both were down, then returned to the other still-held key. The Off capture has a separate Down arrow press and release at frames 23/25, after both planned sequences; SNAP contains no arrow usages. These are two physical A/D sequences per mode on this fixture, not W/S playback, all release orders, a configured SOCD pair editor, or retention after reconnect.

#### Physical W/S overlap in WASD DKS

The input capture `su68-wasd-ws-input-20261122T180947258Z/trace.pcap` (SHA-256 `4ede4148799204f714150e14c847cf24b0b70714fc7ad50a7c9c647dfd719bc5`) independently confirmed the active Programming-3 WASD image before the operator cue and again before restoration. It contains no `0x82` transactions, so it cannot establish whether the intended W/S inputs reached the device, much less how the firmware processed them. Only Off at 6523/6524 and returning to Programming 1 at 11431/11432 were sent in that capture. Off changed only the four measured offsets; final `DEV_INIT` at 11433, all three complete tables, and both lighting pages again matched the original fixture. Require attributable key reports in a read-only W/S control capture before starting another settings cycle.

The read-only control `su68-ws-readonly-control-20261122T181249610Z/trace.pcap` (SHA-256 `ce92625d886f1a283131c0c924d4757813f4dc4da590cca8ba0f2fd5e2a6e292`) captured `W → ∅ → S → ∅` at `0x82` frames 7/9/11/13, with no vendor reports. The operator performed the keys while the blocking form was open and then submitted it.

The subsequent form-driven test `su68-wasd-ws-form-20261122T181338389Z/trace.pcap` (SHA-256 `1511ebc0b5995534ac1626040a4867a62ef2de376631f977971e193a07d05ede`) verified the active WASD scene before opening the form. Complete `0x13` reads at 8129/13037 changed only offsets `[1096,1992,2056,2120]` from `00` to `04`. All thirteen key reports came from `0x82`; the repeated S state at 14743 is not a transition.

| Physical order | Captured state transitions | Retrigger after the last release |
| --- | --- | --- |
| W first, S released first | `W → W+S → W → ∅ → S → ∅` (14725–14735) | S started after 0.250 ms and lasted 20.370 ms. |
| S first, W released first | `S → W+S → S → ∅ → W → ∅` (14737–14749) | W started after 0.373 ms and lasted 20.125 ms. |

The only settings OUTs were Programming 3 at 4911, WASD at 9817, Off at 16363, and Programming 1 at 21271, each with a matched status-zero completion. Final `DEV_INIT` at 21273, three Programming pages at 21281/22885/24489, and both lighting pages at 26093/26169 all matched the original fixture. This verifies the tested W/S WASD DKS sequences, not W/S in SNAP, other release orders, magnetic coordinate mapping, or retention after reconnect.

#### Physical W/S overlap in A/D SNAP

`su68-wasd-snap-ws-form-20261122T182107509Z/trace.pcap` (SHA-256 `3b23b03f34c18c6e343e10cc0ce050353792a4f7dfb3f423dd827abfff96818d`) sent `08 03 0b` at 9817 after confirming Programming 3 and the complete Off scene. The status-zero OUT completion was 9818; frame 9819 decoded to `00 c8 00 c9 00 00 00 00 ff 00 00 00 ff 00 ff 00 00 00 00 00`. The old matcher rejected this exact status for SNAP and stopped before any further command. No SNAP report was retried. The independent `su68-snap-ws-confirmed-state-20261122T182143338Z/trace.pcap` (SHA-256 `d53e12a43b4f883426cac5ce1fc4b988ccd3c27c05a2b9d13ec7fd2a68866ae2`) confirmed that only page `0x13` bytes 1992 and 2120 changed from `00` to `05`, as in the earlier A/D SNAP trial. This establishes the second status shape for all three measured mode selectors.

After verifying the entire SNAP scene, the operator held W and S in both orders, releasing the second key first. Frames 4911/4913/4915/4917 recorded `W → W+S → W → ∅`; 4919/4921/4923/4925 recorded `S → W+S → S → ∅`. There were no retrigger pulses between the last releases and the inverse, nor any `MI_03` interrupt packets. Thus W/S remained ordinary overlap in this A/D SNAP scene, unlike the measured WASD DKS behavior. Off at 6539 and returning to Programming 1 at 11447 were the only settings reports in the second capture. Final reads at 11449/11457/13061/14665/16269/16345 restored the original `DEV_INIT`, all three Programming pages, and both lighting pages byte-for-byte.

At 1280 × 720, rebuilt Studio accepted the `c9` status in a mock-HID replay of these full SNAP and Off images. The visible **SNAP** button sent exactly one `08 03 0b`, reported confirmation after the final `0x13` read, and closed the handle. The real SU68 trial above used the native Windows probe, not the browser replay.

### Combo page baseline

The stock J2W68 client names selector `0x0d` `CBK_M1_INIT`. In `brightness-stock-adjust.pcap` (SHA-256 `c74a63fef9204267d0ec2dac420a81f4504d65a31e9fb3f23423727d67c40687`), stock startup request 241 has 19 indexed replies at frames 243–315, each advertising four bytes. The offline inspector retains both the 76-byte projection and a 220-byte candidate (18 × 12 nonfinal bytes plus four final bytes). Across 63 local descriptor-attributed captures, 28 complete exchanges in 27 captures returned the same candidate (SHA-256 `4dedc09b9e4c5c95df2a6406bbfd82c95421e9aeea0b296dbd53ef9e7dadab23`). None contained an attributed `08 0d` OUT submission. The full image is ten identical 22-byte records: `01 00` followed by twenty `ff` bytes. The [stock receiver and reset routines](MMPanel_STATIC_ANALYSIS.md#j2w68-combo-page) corroborate the ten-record geometry, the five trigger and five command coordinate pairs, and `ff ff` as the empty sentinel for each pair. `01` in the first byte also appears in stock reset defaults and does not indicate a populated mapping. The same layout was directly rechecked in `settings-stock-navigation.pcap` and `m3-space-rt-navigation.pcap` (both request 241). No populated assignment or working writer had been verified at that point; the later [native slot-0 trial](#first-occupied-combo-readback) wrote, read back and reset one slot. This page is not identified with configurable SOCD, Tap Hold, OKS, or Focus Keys.

Studio's **Read Combo page** reports whether each slot matches the known empty baseline. It names differing slots without decoding their assignments and labels other fragment shapes unknown. At 1280 × 720 on a real SU68 in Windows Ego Browser, `stock-macro-reload-20261122-132808-combo-studio.pcap` (SHA-256 `cb6f6810d7d125ec3989bc9a71f9f44e1c3c15e23ec827f6eff084313c40b02f`) contained a single `08 00 0d` at frame 7 and 19 `HAND` reports, with no settings writes. The complete reply through frame 81 matched the stock 220-byte image byte-for-byte. The UI reported ten empty-baseline slots and closed the HID handle. Changed-slot and unknown-shape states were exercised with mock HID, not a populated real Combo table.

The [5.4.1.0 resource and CIL comparison](MMPanel_STATIC_ANALYSIS.md#5410-wpf-markup-comparison) confirms the same `Hidden` default for Combo navigation and the same empty-record layout. The `SOCD` text in 5.4.1.0 still points to the stock SNAP selector, not to a verified configurable SOCD or Combo assignment.

### First occupied Combo readback

`claude-g-combo-…` wrote slot 0 natively with the `CBK_CFG_INDEX` frame shape of the [stock serializers](MMPanel_STATIC_ANALYSIS.md#j2w68-protocol-dictionary-5410-metadata) and compared the complete 220-byte page after each step:

| Frame (logical) | Reply | Page `0x0d` slot 0 afterwards |
| --- | --- | --- |
| `08 0d 01 00 01 04 01 04 02 ff ff ff ff ff ff` (`CBK_TRIG_SET`, slot 0, active, triggers Z `(4,1)` and X `(4,2)`) | `00 fe 00 … ff 00` after 168 ms | `01 00 04 01 04 02 ff…`: only bytes `[2..6)` changed |
| `08 0d 02 00 01 03 05 ff …` (`CBK_CMD_SET`, command G `(3,5)`) | same after 173 ms | Bytes `[12,13]` changed to `03 05` |
| `08 0d 03 00` (`CBK_RESET`, slot 0) | same after 174 ms | `01 00` and twenty `ff`, the empty baseline; the complete page equal to the preimage |

Rows were sent one-based, as in `mod_key_t`; the page stores the bytes as sent. The `combo_key_t` layout is confirmed for trigger 1–2 and command 1. Each command was answered by `SAVE_END` without a separate save. The Combo page saves itself: a slot set the same way survived a reboot with no other save command, and `CBK_RESET` restored it, also across a reboot ([persistence](#host-side-restart-experiments); `claude-o-persist4-…`, `claude-l-persist3-…`). `DEV_INIT[4]` (`cbk_actived`) stayed `1` throughout. The [2026-11-23 playback](#combo-slot-playback) of the same slot showed that Z+X does emit G, which confirms the one-based rows as the firmware reads them: the triggers are not withheld, G is held while both triggers are held, and the trigger still down is re-emitted as a tap when the chord breaks. Slot 9 with five trigger and five command pairs was [verified later](#macro-limits-and-sequence-reads-around-a-save); `CBK_CLEAR` and import were not tested. Studio's [Combo writer](#studio-verified-writes-and-saves) sends the trigger, command and reset frames; the **Read Combo page** probe still only compares slots with the empty image.

### Which selectors answer

Probing every selector from `0x00` to `0x2f` with the stock page request separates the real pages from the rest. A selector with no page answers with a status frame instead of a fragment stream, usually echoing the header of the last page that did answer, which is how `0x0a`–`0x0c`, `0x0e`, `0x12`, `0x14`–`0x17` and everything from `0x1c` up behave. `0x14` answers with `00 fe …` and `0x03`, `0x05` with `00 fe 00 00 00 c8 …`.

| selector | fragments | bytes | content |
| --- | --- | --- | --- |
| `0x00`, `0x01` | 1–2 | 4 | small status values |
| `0x02` | 401 | 3208 | key table for layer 1 |
| `0x04` | 401 | 3208 | key table for layer 2 |
| `0x06` | 19 | 38 | backlight settings; byte 0 is the preset index |
| `0x07` | 63 | 378 projected; 750 candidate | [MixTop lighting](#auxiliary-lighting-pages) |
| `0x08` | 51 | 612 | [MixEnter lighting](MMPanel_STATIC_ANALYSIS.md#macro-descriptors-sequence-reads-and-import), not part of this startup read set |
| `0x09` | 9 | 90 projected; 106 candidate | [MixCircle lighting](#auxiliary-lighting-pages) |
| `0x0d` | 19 | 76 projected; 220 candidate | [Combo page baseline](#combo-page-baseline) |
| `0x0f` | 1 | 5 | `04 09 cd 20 ab` |
| `0x11` | 2 | 12 projected; 18 by matching the captured zone payload | [Lighting zone state](#lighting-zone-state-in-omitted-fragment-bytes) |
| `0x13` | 401 | 3208 | key table for layer 3 |
| `0x18` | 38 | 228 | magnetic calibration |
| `0x19`, `0x1a`, `0x1b` | 88 | 704 projected; 1,052 with the magnetic bank reader | M1, M2 and M3 settings banks |

These are the pages identified in the selector sweep. Pages `0x02`, `0x04` and `0x13` are separate key tables, not copies. Which page a record write reaches depends on the [Programming layer selected first](#the-three-layers-are-three-pages).

### Configuration page checksums

The four checksum selectors that the stock startup stream reports are directly readable with one request each:

```
OUT 08 00 <c1|c2|c5|c6> 00
IN  08 00 <selector> 01 00 01 00 04 <value:LE32>
```

The reply is a single fragment whose advertised length is 4. It is slow: a 2 s deadline missed `0xc2`, `0xc5` and `0xc6` and the late frames then landed on the next read, so the client uses a 20 s deadline and the Windows probe waits 6 s per selector. Reading them is now implemented read-only in `readJ2w68PageCrc` (`tools/read_j2w68.ts`), in the Studio action **Read page checksums**, and in `artifacts/mmpanel/windows-page-crc-probe.cs`.

Measured on firmware 1.5.7:

```
0xc1 = df908cca   changed from eaad4c74 in an earlier state
0xc2 = 963c19e2   unchanged in every state observed so far
0xc5 = 09555654
0xc6 = b4c0dae0
```

`zlib.crc32` over the assembled page bodies does not reproduce them. [Whole-page reads](#pages-the-stock-client-never-reads-at-startup) match them to page headers. They are not checksums the device computes over the page: each is the four-byte `CRC_VALUE` that the host last sent with the page's `*_CRC` save command, stored in the page header (`full_key_prog_t.crc_value`). Stock MMPanel computes the value over its own cache file and uses it at startup to decide whether to reuse that cache. The [persistence experiments](#persistence-and-save-commands) re-sent existing tokens and also saved [new tokens](#token-slots-and-new-tokens), which the device accepted and kept; there is no compare-and-swap guard. Byte 2 of the save frame selects which page's token slot receives the value.

### Remap record semantics from the host cache

MMPanel caches its own decode of each page as a .NET BinaryFormatter graph under `%APPDATA%\MMPanel\J2W68\<serial>\MEM\`. `KEY_M1.bin`, `KEY_M2.bin` and `KEY_M3.bin` each hold 75 `MMPanel.Keyboard.J2W68.key` records, and every record contains `mod`, `layer`, `prog`, `media` and `dks` sub-records. This is host-side application state and it is not committed to this repository.

Diffing `KEY_M3.bin` before and after a single `5 → G` save changes exactly two fields:

```
$.key[5].mod.key_row : 1 -> 3
$.key[5].mod.mode    : 0 -> 1
```

The host fields `mod.key_row` and `mod.key_col` match target coordinates (`G` is row 3, column 5; the key labelled `5` is row 1, column 5), and `mod.mode` became 1 for the tested binding. The cache and stock payload provide the following correlations:

| Payload byte | Meaning | Evidence |
| --- | --- | --- |
| 3 | `KEY_ROW`, zero-based source row (originally unverified) | the `A` session carried `02`, the `5` sessions `00` |
| 4 | `KEY_COL`, zero-based source column (originally read as a record index) | `05` for the key labelled `5` |
| 7 | `DES_ROW`, target row, 1-based | `03` for `G` and for `A` |
| 8 | `DES_COL`, target column, zero-based (originally listed as 1-based) | `05` for `G`, `06` for `H` |
| 13 | `MODE`, stored as `mod.mode` | `01` in every bound record |

The cache comparison corroborates the tested binding fields; it does not identify every byte or establish a firmware layout for other command types. The names in the middle column come from the later [dictionary](#frame-field-indexes). `G` is zero-based column 5 of the third row (`CAPS, A, S, D, F, G`), so `DES_COL` is zero-based.

### Compare-only guard probe

Sending `08 c8 02 <value>` alone, with no begin, data or commit report, returns one fixed reply:

```
OUT 08 c8 02 <value>
IN  00 fe 00 00 00 c8 00 c9 ... ff 00
```

The reply was byte-identical for the current `0xc1` value and for a deliberately different one, so it is not a compare-and-swap verdict. This probe did not show a state change; the later page-token experiment below did. The reply is the `SAVE_END` frame of a [`KEY_M3_CRC` save](#persistence-and-save-commands), which stores the supplied value as the layer-3 page token.

### Full startup capture and the unresolved guard value

A capture of the whole MMPanel session (`windows-tab-capture-start.ps1` / `-stop.ps1`, operator opens the Programming tab without editing) resolves the request shapes and closes the loop on the read values:

```
OUT 08 00 c1 00             IN 08 00 c1 01 00 01 00 04 ca 8c 90 df   -> 0xdf908cca
OUT 08 00 c2 00             IN 08 00 c2 01 00 01 00 04 e2 19 3c 96   -> 0x963c19e2
OUT 08 00 c6 00             IN 08 00 c6 01 00 01 00 04 cb 8c 90 df   -> 0xdf908ccb
OUT 08 00 c5 00             IN 08 00 c5 01 00 01 00 04 54 56 55 09   -> 0x09555654
OUT 08 00 c8 00             IN 08 00 c8 01 00 01 00 04 af ff 07 ba   -> 0xba07ffaf (M2 bank CRC)
```

The `08 00 <selector> 00` form (byte 1 zero, selector in byte 2) is the startup read frame, and the four checksum selectors answer in it too. The independent Windows probe read exactly the same four values, so the read path is confirmed by two independent implementations.

On exit, with no edit made, MMPanel sent a different family and every frame was answered with the same fixed `00 fe 00 00 00 c8 00 c9 ... ff 00` reply:

```
OUT 08 c1 00 ce 7e 22 74
OUT 08 c8 02 c0 fb 1c 1f
OUT 08 f2 00
OUT 08 e2 ff
```

The `c8 02` payload `0xc0fb1c1f` differs from the just-read `c1` value (`0xdf908cca`). Neither value matched `zlib.crc32` or `zlib.adler32` of any page body reassembled in this capture (`0x02` 3,208 B, `0x06` 38 B, `0x07` 378 B, `0x09` 90 B, `0x0d` 76 B, `0x13` 3,208 B, `0x18` 228 B). MMPanel sent these close-time frames without a preceding `e1`; the fixed reply does not explain where MMPanel got the value or what `f2` does. In the [dictionary](#protocol-dictionary) these are `KEY_M1_CRC`, `KEY_M3_CRC` with `CRC_LAYER` 2, `DRIVER_ED` and the tagged `HOOK_ED`. The fixed reply is `SAVE_END`. The [persistence experiments](#persistence-and-save-commands) show that the first three save pages `0x02`, `0x13` and the lighting pages (plus MixTop, MixCircle and `DEV_INIT`), so this exit stores the panel's current Programming and lighting state with tokens taken from its cache; `08 e2 ff` saves nothing observed.

### Pages the stock client never reads at startup

The read frame `08 00 <selector> 00` also answers selectors not requested in the observed stock startup. An early read-only enumeration (`[Su68PageCrcProbe]::RunEnumerate`) returned these observations, including a late reply whose selector attribution was not reliable:

```
0x04  401 fragments, data begins e2 19 3c 96   -> token is the c2 value (0x963c19e2)
0x05    1 fragment of 12 bytes: 09 00 00 ff 00 ff 70 17 00 00 00 00
0x08    1 fragment of 12 bytes: 54 56 55 09 00 00 01 00 ff 00 ff 00  (token is c5)
```

Whole-page reads later confirmed the token mapping `0xc1 -> 0x02`, `0xc2 -> 0x04`, `0xc5 -> 0x08`, `0xc6 -> 0x13`. The apparent `0x05` fragment did not reproduce in a whole-page read and does not establish a readable page.

Reading a whole 401-fragment page from the probe fails at the second write with `ERROR_INVALID_PARAMETER`, so `RunReadPage` is only usable for pages small enough to finish inside one probe call; the browser client has the working path, `readJ2w68Page` (`tools/read_j2w68.ts`) behind the Studio actions **Read page 0x02 / 0x04 / 0x08 / 0x13** and `readOwnedSu68Page`.

That path is hardware-verified end to end on 1.5.7 through the served Studio page in a desktop Chromium with the HID grant already present:

| action | result | head token |
|---|---|---|
| Read page checksums | `c1 = cbaf7ba3`, `c2 = 963c19e2`, `c5 = 09555654`, `c6 = ac15c07c` | — |
| Read page `0x02` | 401 fragments, 3,208 bytes | `cbaf7ba3` (`c1`) |
| Read page `0x04` | 401 fragments, 3,208 bytes | `963c19e2` (`c2`) |
| Read page `0x08` | 51 fragments, 612 bytes | `09555654` (`c5`) |
| Read page `0x13` | 401 fragments, 3,208 bytes | `ac15c07c` (`c6`) |
| Read device info | `1.5.7` | — |
| Read M1 snapshot | 75 records | — |

Each of the four confirmed page reads begins with the same four bytes returned by its token query, interpreted little-endian. `0x05` is not exposed as a Studio read action.

The stock write session can produce unsolicited status frames (`00 c8 00 c9` in the capture). The remap writer tolerates unsolicited frames during the write, while its before/after page reads stay strict. Without that split the second write aborted the whole session with `Unexpected or duplicate SU68 input report`.

### Layer 3 remap readback on page `0x13`

Reading the same page before and after a `5 → G` → `5 → H` change isolates it completely. Page `0x13` differs in five bytes: the four-byte token and one body byte.

```
page 0x13  offset 226: 0x05 -> 0x06      (target column G -> H)
page 0x13  offsets 225: 0x03 unchanged   (target row, home row)
page 0x02  body unchanged, token changed
page 0x07, 0x09, 0x0d  unchanged
```

Offsets 225/226 match the host cache's `(row, column)` for key 5 (`mod.key_row = 3`, `mod.key_col = 6` after the change). The four-byte token matches the reply to `08 00 c6 00` (`c0 fb 1c 1f`). Page `0x02`'s token changed even though its 3,204-byte body did not. Thus a token change alone is not evidence of a remap. The later [token-slot result](#token-slots-and-new-tokens) explains it: the stock layer-3 save `08 c8 00 …` writes its value into the layer-1 slot. The [verified write](#verified-remap-write) reads back the observed key fields and does not use `08 c8 02`.

### Write frames proven on hardware

A first controlled write experiment on the remap page established these facts. The keyboard was on the experimental layer with key 5 bound, and every step was judged by re-reading page `0x13`.

```
08 c8 02 <4 bytes>     rewrites the page token: the four payload bytes are stored
                       byte-reversed in page[0..3] and the reply is the fixed
                       `00 fe ...` frame, which therefore carries no verdict.
                       Two runs moved the token there and back, so this is proven
                       rather than inferred.

08 e1 / 08 03 01 <17 bytes> / 08 e2
                       a record session. No reply arrives within 2.5 s even when
                       the edit lands, so silence is not evidence of failure; the
                       page must be re-read to judge the result.
```

A record constructed to reproduce the current values produced no page change. That does not distinguish an accepted idempotent write from a dropped frame.

The 17-byte payload is not a flat field list. A byte-by-byte sweep set exactly one data byte at a time with `d[13] = 0` and recorded every page byte that moved:

| Data byte | Page bytes that moved |
| --- | --- |
| `d[1]` | `page[4]` |
| `d[2]` | `page[5]` |
| `d[4]` | `page[737]`, `page[738]` |
| `d[6]` | `page[12]`, `page[13]` |
| `d[7]` | `page[13]` |
| `d[8]` | `page[14]` |
| `d[13]` | `page[17]` |
| `d[14]` | `page[18]` |
| `d[15]` | `page[19]` |

Varying `d[0]`, `d[3]`, `d[5]`, `d[9]`, `d[10]`, `d[11]`, `d[12]` or `d[16]` did not change a byte in this sweep. An all-zero payload returned the swept values to baseline in that run; it is not a general no-op or a safe restoration. The `mode = 0` sweep neither establishes a page address formula nor rules out effects of these bytes in other command types. With the later [dictionary and layout](#wire-structures), the moved bytes are consistent with known fields: `d[1]`/`d[2]` (`KEY_ALL_STEP`) at the page header's `all_step` (full `[4,5]`); `d[6]`–`d[8]`, `d[13]` and `d[14]`/`d[15]` at the `mod` fields of record `(0,0)` (projected `[12..14]` and `[17..19]` are full `[16..18]` and `[25..27]`); and `d[4]` (`KEY_COL`) at projected `[737,738]`, full `[1105,1106]`, the `mod.key_row`/`mod.key_col` of flat record 17. The sweep value for `d[4]` was not recorded here, so this mapping is a consistency check, not a new measurement. The `mode = 1` writer uses only the four positions verified for it (`d[4]`, `d[7]`, `d[8]`, `d[13]`).

No magnetic setting, AP/RT value, or unselected profile was touched: only page `0x13` changed, and MMPanel's own `reset` + save on the affected key normalised its binding byte (`page[225]=3, page[226]=6` became `1, 5`). One byte (`page[17] = 0xff`) was left over by a partial restore and MMPanel did not normalise it; sending the same record with `d[13] = 0` wrote it back to `0x00`, and the page then matched the post-reset page except for that repaired byte. A remap write is therefore now

* **framing: proven** — `e1` + `03 01` + `e2`, accepted without any acknowledgement;
* **readback: proven** — a page re-read is a valid success check;
* **payload layout: `mode = 1` decoded** — `d[4]` is the record index (later corrected: `d[3]`/`d[4]` are `KEY_ROW`/`KEY_COL`; see [record addressing](#programming-record-addressing-and-complete-page-readback)), `d[7]`/`d[8]` the target row/column and `d[13]` the mode byte, which is what the verified single-record writer uses (see *Verified remap write*). `mode = 0` records are not decoded and no other position is claimed.

In the earlier capture, `0x02` began `ca 8c 90 df` and `0x13` began `cb 8c 90 df`, matching `c1` and `c6`. The later single-session [whole-page reads](#pages-the-stock-client-never-reads-at-startup) match the headers of `0x02`, `0x04`, `0x08` and `0x13` to `c1`, `c2`, `c5` and `c6`. No tested `crc32` or `adler32` variant reproduced those tokens. Not every page starts with a token: page `0x06` starts with preset and settings data (`02 0d ff ff` in this capture).

The stock save included `08 c8 00 <value>` and `08 f2`; the close sequence included `08 c8 02 <value>` and `08 f2`. These captures do not determine the roles of both `c8` variants or whether `f2` commits anything. The later [dictionary](#protocol-dictionary) names `08 c8` `KEY_M3_CRC` (the layer-3 page save) with `CRC_LAYER` at byte 2, and the [reboot experiments](#reboot-experiments) show that `08 f2` saves the lighting pages but not Programming. Byte 2 is `CRC_LAYER`, which selects the [token slot](#token-slots-and-new-tokens): `08 c8 00` saves page `0x13` but writes the layer-1 token, which is why page `0x02`'s token changed after the stock layer-3 save; `08 c8 02` writes the layer-3 token.

### The keyboard collection has no analog depth

A hub-wide capture with keys held at three travel depths answers what the vendor
collections do while a key moves: nothing. The keyboard collection emitted only
press/release pairs of a 16-byte report `0x01` with a single bit set per key, the
other collections produced only zero-length completions, and no frame changed
continuously with key travel. The full payload table is in
[the HID inventory](USB_HID_INVENTORY.md#verified-interface-traffic-on-the-wire).

This closes the last open question about hidden analog traffic: the SU68 reports
key state as a bitmap over the standard keyboard collection, and depth exists
only inside the device's own actuation logic. Any future proposal for a live
travel display would need new firmware evidence, not a new client feature.

## Device settings and wireless writes

### Device settings writes

`claude-c-settings-…` sent the captured `08 02` frame (`DEV_INIT` image at frame bytes 2–15 plus four zero bytes) with one field changed, read the complete `DEV_INIT`, then sent the original frame. No `08 11` companion was sent and no reply frame arrived. Each write changed only the matching `DEV_INIT` byte (`DEV_INIT[i] = frame[i + 2]`), and each original frame restored it:

| Field | Frame byte | `DEV_INIT` change | OUT frames (change / restore) |
| --- | --- | --- | --- |
| `cbk_actived` | 6 | `[4]` `01 → 00 → 01` | 6765 / 13525 |
| `is_win_lock` | 7 | `[5]` `00 → 01 → 00` | 20285 / 27045 |
| `wireless_sleep` | 8 | `[6]` `01 → 00 → 01` | 33805 / 40565 |
| `sleep_delay` | 9 | `[7]` `0a → 0b → 0a` | 47325 / 54085 |
| `fast_sleep` | 10 | `[8]` `01 → 00 → 01` | 60845 / 67605 |
| `fast_sleep_delay` | 11 | `[9]` `37 → 38 → 37` | 74365 / 81125 |
| `is_fn_alt_swap` | 12 | `[10]` `00 → 01 → 00` | 87885 / 94645 |
| `fps_enhance` | 14 | `[12]` `01 → 00`, then reboot | 101405 |

All OUTs had matched status-zero completions. The capture inspector marks the `DEV_INIT` read after the last restoration (request 94663) invalid for exchange-attribution reasons, and this run kept no step log; the post-reboot snapshot `claude-after-fps-reboot-…` shows every byte except `[12]` equal to the starting image. The same seven one-field writes were repeated with complete logs in `claude-n-evidence-…` (SHA-256 prefix `7f0df0d732ad3d8a`), with frames built from the fresh `DEV_INIT`: each changed only its byte and the original frame restored the complete scene. `dev_mode`, `trans_mode` and `pfm_mode` were not changed (the stock UI warns that the performance mode reboots and that the transport mode changes sleep behavior). Programming and magnetic selection by bytes 4 and 13 are documented [above](#programming-record-addressing-and-complete-page-readback). These are byte-level results. Later [physical checks](#win-lock-and-fnalt-swap) showed that `is_win_lock 1` suppresses the Win key and that `is_fn_alt_swap 1` has no visible effect on single taps of LAlt, RAlt or Fn (Fn combinations untested); the delay units were not observed. A plain `08 02` edit is [not persistent](#host-side-restart-experiments) unless followed by `08 f2` or [a Fn release](#a-fn-release-saves-dev-and-lighting). Studio now exposes these seven one-field writes and the `08 f2` save through the [transaction](#studio-verified-writes-and-saves); `fps_enhance`, `dev_mode`, `trans_mode` and `pfm_mode` are refused.

Changing `fps_enhance` saves `DEV_INIT` and reboots the keyboard; see the [reboot experiments](#reboot-experiments).

### Wireless AirRate round trip

In `claude-h-misc-…`, `08 0f 04` changed only `G24_INIT[0]` from `01` to `04` and `08 0f 01` restored it; the complete scene then matched the original. Each frame was answered by `00 fe 00 … ff 00` after 180 and 176 ms, the `SAVE_END` shape, without a separate save command. `G24_SET` saves itself: `G24_SET 4` survived a reboot with no other save, and `G24_SET 1` restored it, also across a reboot (`claude-o-persist4-…`). Wireless behavior was not exercised; this is not a wired polling setting.

## Browser implementation

Studio targets desktop Chromium with a viewport of at least 1280 × 720 CSS pixels. Mobile and smaller viewports are not supported. A desktop Chrome smoke test at 1280 × 720 replayed the real independent capture through mocked WebHID: 140 sends, one open/close, 75 displayed matrix rows, no alerts and no page-wide horizontal overflow. This Chrome run used recorded replies; real Windows Ego WebHID verification is documented separately above. The final native Ego page at 1280 × 720 displayed 75 records and 68 stock-coordinate choices, with no page-wide horizontal overflow or alerts after restoration. The Windows hardware page is served over a loopback-only tunnel and operated through the installed Ego CLI using its non-elevated console token. Browser-owned HID permission was granted by the operator; later reads reuse that grant rather than opening another chooser.

- **Use TypeScript for the codec and WebHID adapter.** Decode request and response bytes with `Uint8Array` and `DataView` and explicit lengths and endianness. Keep the codec pure so captured responses can be tested without Chrome. A separate session adapter owns the chooser, device matching, report I/O, request ordering, timeouts, and disconnect cleanup. Match responses before updating the UI. A verified request may send a report to read settings; that does not authorize arbitrary reports or settings writes.
- **Keep device state separate from app state.** Keep the last verified device snapshot separate from unsaved edits and host preferences. Export a versioned JSON snapshot locally. Do not mirror undocumented MMPanel storage or imply that a browser preference or export has been saved to the keyboard.
- **Keep UI independent of report I/O.** `demo/` edits a typed preview profile (`demo/src/profile.ts`) independently of the static probe in `web/`. Arrow keys move focus; Enter or Space selects a key. Drafts, session presets, and checklist state are in memory only. **Export draft** downloads versioned JSON; it is an app draft, not an MMPanel file or a firmware payload. Reload restores the initial profile. See the feature matrix below.

  ```sh
  npm --prefix demo ci
  npm --prefix demo run dev
  ```

  Open <http://127.0.0.1:5173/> and select **Continue in test mode** to enter Studio without hardware. **Request HID permission** filters Chrome’s chooser to `2233:0061` and Consumer usage page `0x0c`. Studio enters **Device workspace** only when a returned device exposes a `0x0c/0x00` collection with 20-byte input and output reports, both using ID `0x04`. This is a descriptor match, not a settings session. The separate **Read M1 snapshot** action reuses an unambiguous existing grant (otherwise showing the chooser), opens the settings interface, runs the verified read prefix, shows 75 raw matrix records only after a complete response, and closes it. **Disconnect** aborts pending I/O; there is no automatic retry. Every live write and save uses the [verified transaction](#studio-verified-writes-and-saves): firmware check, fresh complete preimage equal to the shown image, one frame, exact complete readback, no retry or rollback, and a separate save action per table. A stock-labelled key map shows the live raw actuation value per key, a host-only profile library stores snapshots in this browser, and a Debug view lists the masked 20-byte transcript of the current session. It sends no firmware update, calibration-start or reset command. Magnetic, Programming, counter-strafe, lighting, device-settings and AirRate controls share that transaction. The demo draft is independent and never sends those reports. Reload returns to onboarding. Build with `npm --prefix demo run build`; serve `demo/dist/` as a separate static site. Use HTTPS for deployment and localhost for development.
- **Do not port the Windows EXE to WebAssembly.** The WPF UI, SetupAPI, Windows HID bindings, and runtime bootstrap are host-specific. WebAssembly would still need browser host calls for WebHID permission and I/O; it cannot make a protected collection available. Revisit WASM only for an existing portable codec worth reusing or an independently measured CPU bottleneck. Firmware changes are separate from this browser design.

### Local magnetic snapshots

The Studio **Profiles** library saves, opens, imports, and exports named single-bank snapshots in the browser. It accepts a named export or a bare `su68.matrix.v1` snapshot only when the 75 decoded records agree with all their corresponding fields in the 1,052-byte raw bank. The format also retains the uninterpreted record bytes, two trailing bytes, reported cache token (`crc` in JSON), and active magnetic layer. Validation checks internal consistency, not device identity or provenance.

An opened profile compares only with a current read of the same bank. It shows raw byte differences by record, lists trailing-byte differences separately, and reports cache-token and active-layer changes independently. None of the library actions sends a device report, changes the live editor's snapshot, or authorizes restoration. A saved bank is not a full-device backup.

## Feature coverage

Public references: [MonstarGear product listing](https://www.monstargear.co.kr/1655/?idx=1198), [MonstarGear MMPanel notice](https://www.monstargear.co.kr/257/?bmode=view&idx=57926609), and [DPQP's SU68 review and specs](https://dpqp.jp/keyboard/everglide-su68). MMPanel 4.64 contains multiple board namespaces. The [static type declarations](MMPanel_STATIC_ANALYSIS.md#feature-declarations) identify application features, but do not establish which are reached through the matched J2W68 path on hardware. The following table describes only the illustrative draft controls, which do not write to the device. Live writes use separate controls described in [Studio verified writes and saves](#studio-verified-writes-and-saves).

| Feature | Evidence | Studio preview |
| --- | --- | --- |
| Actuation and rapid trigger | SU68 product/spec listings and [stock J2W68 slider and RT display conversions](MMPanel_STATIC_ANALYSIS.md#j2w68-magnetic-settings) | Per-key actuation, RT toggle, press and release sensitivity, and use for all keys. Edit millimeters with sliders or numeric fields. DPQP reports 0.005 mm and 0.05 mm for different modes. The preview uses 0.005–4.000 mm in 0.005 mm steps; its range and granularity are not firmware constraints. Export version 2 encodes these values in `actuationMm`, `pressMm`, and `releaseMm`. |
| LED | SU68 backlight and case lighting are documented; MMPanel declares multiple lighting views | Live keyboard visualization with effect, color, brightness, and animation speed. Effects are not asserted to match firmware options or zones. |
| Response speed | DPQP reports Beast/Eye modes and an 8 kHz polling specification | Choose a response mode locally. Balanced is a studio option; mode encodings and any configurable polling rates are unknown. |
| Key custom and Fn | MMPanel full-key, Fn, and media view-model declarations | Edit Base and Fn bindings, including media keys. Fn inheritance is a studio convention until verified. |
| Advanced functions | DPQP lists SOCD support; MonstarGear lists macro capability; MMPanel declares DKS and combo views. [Macro writes and clears](#macro-transfer-framing-and-layer-1-readback) have scoped readback evidence; the operator also observed [playback in two trials](#macro-playback-observations-and-repeat-limits). Native trials measured [playback per macro toggle](#macro-toggle-playback) and [one Combo slot](#combo-slot-playback). | Draft one SOCD key pair, per-key DKS action slots, and macro steps. No draft playback or device writes. The live Studio panel has a [macro and Combo writer](#studio-verified-writes-and-saves), exercised on the real keyboard with operator-observed playback ([Studio hardware rounds](#studio-hardware-rounds)). |
| Presets | MMPanel/SU68 device slot count, preset formats, and persistence are unverified | Built-in studio profiles, named session snapshots, and JSON draft export. |
| Calibration | MonstarGear's MMPanel notice explicitly calls for calibration after an initial firmware update. The operator calibrated this sample once in stock MMPanel; it changed page `0x18` and nothing in the standard snapshot ([result](#magnetic-thresholds-and-physical-coordinates)) | Manual key checklist only. No sensor data, calibration command, or firmware action. |

The visual design uses original CSS and system fonts. No VIA, vendor, or design-library assets are bundled.

## VIA reuse decision

Audited [`the-via/app` at `75a7275`](https://github.com/the-via/app/commit/75a7275fd4e13b20f6d646583c5b6cbac8a9e92d). The [keyboard canvas](https://github.com/the-via/app/blob/75a7275fd4e13b20f6d646583c5b6cbac8a9e92d/src/components/two-string/keyboard-canvas.tsx) is a reference for layout and selection. Do not import the app wholesale: its [device store](https://github.com/the-via/app/blob/75a7275fd4e13b20f6d646583c5b6cbac8a9e92d/src/store/devicesSlice.ts) and [keyboard API](https://github.com/the-via/app/blob/75a7275fd4e13b20f6d646583c5b6cbac8a9e92d/src/utils/keyboard-api.ts) assume VIA definitions and VIA command exchanges, including a protocol-version request. Those must not run against the SU68. The upstream build also generates VIA definitions; our app does not need that pipeline.

No source or assets were imported. Prefer an independent UI inspired by VIA for now. A later copied UI subset must be limited to presentation components, pinned with provenance, and reviewed for dependencies and asset rights. Distribution of copied or adapted [GPLv3-covered code](https://github.com/the-via/app/blob/75a7275fd4e13b20f6d646583c5b6cbac8a9e92d/LICENSE), including JavaScript bundles delivered to browsers, requires preserving notices and providing corresponding source under the license terms. A private repository alone does not address distribution.
