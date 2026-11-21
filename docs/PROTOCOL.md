# SU68 Configuration Protocol

**Stock captures verify all three magnetic banks. Independent native Windows and real Ego WebHID clients verify complete M1 reads; real browser AP/RT edits and restoration are verified by readback on this sample.** Static analysis alone does not establish live behavior, physical units, or persistence. Do not reuse values from VIA, the SU64, or other MMPanel models.

Record verified findings in this order:

1. **Device matching:** Record VID/PID, USB interface, usage page and usage for the target collection, and report IDs and directions. Record OS inventory and Chrome visibility separately.
2. **Read commands:** Record the capture hash and frame numbers, device and firmware revisions, transfer type, report ID, whether the ID byte is included, payload length, request/response pairing, and evidence that the command is read-only. Compare repeated captures and values shown by MMPanel. Leave unverified bytes and units unspecified.
3. **Browser verification:** Match only verified devices and implement `connect`, `disconnect`, `getDeviceInfo`, and `readConfig`. Allow only independently verified reads and validated per-key AP/RT transactions; do not add a raw hex editor or arbitrary report transmission. Test pure decoders with sanitized real responses, including wrong IDs, invalid lengths, and truncated responses. Display actual device responses and export JSON locally only.

The connected SU68 enumerated as `2233:0061` on macOS. [The interface inventory](USB_HID_INVENTORY.md#physical-observations) maps interface 2 to Report `0x04` and interface 3 to Report `0x05`, each with 20-byte input and output payloads. The [Ego Browser metadata probe](USB_HID_INVENTORY.md#browser-observations) exposed both reports after the user selected the SU68. The [MMPanel 4.64 device table and regular J2W68 callback](MMPanel_STATIC_ANALYSIS.md#su68-device-routing) point to interface 2 for this VID/PID, making Report `0x04` the settings candidate. Windows report I/O on `MI_02` is confirmed for the version query below. The role of `0x05` is not established.

The current `web/` probe only supports device selection and metadata display. It does not read settings or firmware versions. [The reconstructed MMPanel dispatch table and recovered method bodies](MMPanel_STATIC_ANALYSIS.md#recovered-method-bodies) identify native and stream call sites. The [J2W68 magnetic analysis](MMPanel_STATIC_ANALYSIS.md#j2w68-magnetic-settings) recovers internal settings-bank request prefixes and response fragment layout, and is cross-checked against the live request sequence below. The offline codec encodes fresh-queue version, bank CRC, and bank read frames and decodes the two directions with separate masks. The separate live Studio panel uses the verified M1 session and per-key write transaction described below. The static `web/` probe remains metadata-only.

Inspect a classic USBPcap capture with `node tools/inspect_su68_capture.mjs captures/su68.pcap`. Include enumeration in the same capture: the tool binds to one normal-mode `2233:0061` using a matching device descriptor request and completion, then reports only `MI_02` interrupt submissions (`0x03`) and completions (`0x83`). It emits frame numbers, decoded command selectors, version/CRC replies, and bank coverage, not raw settings or unrelated USB payloads. A bank is complete only after an observed request and all 88 valid, distinct fragments; an incomplete or ambiguous transfer yields zero decoded records. A captured output submission is not proof of delivery or firmware effect. `pcapng`, control-path HID reports, and captures without USB identity evidence are outside the supported input. The [physical enumeration trace](WINDOWS_CAPTURE.md) verifies device attribution, not a live settings exchange; bank reassembly is verified with synthetic reports and the [stock selection capture](#observed-mmpanel-bank-transfer).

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

Exactly one host-to-device report with logical head `0x04` (`HAND`) appears between every successive pair of bank fragments, including M1 frames 201 → 203 → 205 (fragment 1 → HAND → fragment 2). The capture inspector reports this as 87 of 87 observed fragment gaps with exactly one outbound `HAND` submission in each bank. This count is separate from transfer validity and does not imply successful completion of the outbound reports. The standalone capture instead contains no `HAND` and no second fragment. [Restored host CIL](MMPanel_STATIC_ANALYSIS.md#j2w68-magnetic-settings) explains the variation: the transport fills a buffer with `System.Random.NextBytes`, overwrites the first logical byte with `0x04`, and applies the ordinary output mask. The pure encoder reconstructed all 1,680 captured `HAND` frames (332 distinct wire values) from their decoded tails. This verifies framing, not independent-client scheduling or whether a fixed tail suffices. The operator observed no update screen; the capture and polling did not show J2W68 IAP. No manual update, edit, or save was requested. Physical key mapping and persistence remain unverified. The subsequently verified native stock-independent read is described below.

## Independent M1 reader

`tools/read_j2w68.ts` implements the observed startup prefix through M1. It validates each expected input report, sends one `HAND` after each accepted reply, and returns no snapshot until all 88 M1 fragments pass. It aborts on an unexpected report or a 10-second session deadline; it sends no retries, recovery, save, or update commands. `tools/read_j2w68_webhid.ts` adapts an already-open interface by buffering at most one input report. The separate **Read M1 snapshot** action calls this adapter; the permission chooser alone does not. Replaying capture frames 7–551 matched all 273 send/receive events, including 140 exact output frames when the captured `HAND` tails were supplied. This replay uses no USB. Native and real Windows Ego WebHID reads are now verified below; the effects of interrupted startup sessions remain unverified.

The approved independent Windows trial used only those 140 captured host reports (2,940 bytes, concatenated SHA-256 `98c49cdca373294a12e2dfd1163b0a36123687f2f77a7e3729d7e8c6920fe332`). It waits for the expected reply before every `HAND` and subsequent selector and stops on mismatch, disconnect, or a 10-second deadline, with no retries. `MAG_CAL_INIT` here requests the existing calibration data; the trial does not issue a calibration-start, edit, save, reset, recovery, or update report. The Windows harness compiled and checked the report hash without opening HID. Closing the handles cancels host I/O; it does not guarantee rollback of any transient firmware state. With MMPanel stopped, it completed 133 validated input replies. USBPcap (29,671 bytes, SHA-256 `a7f3985cdac4b26ca9ef92df674028c0fef746dda7c1354603f87fbf1ef86114`) verifies the complete M1 exchange with 88 unique fragments and 87/87 HAND-paced gaps. All 75 decoded records match the earlier stock capture exactly. This capture verifies the native Windows client. A subsequent real Ego Browser WebHID session read the same 75 records and all 1,052 raw bytes. Its downloaded `su68.matrix.v1` export (23,168 bytes, SHA-256 `0deeb16a5ab3d5c462b98a3832b5cf6b67c074cd8a6b7f87b01de8dd48a9296f`) matches the native baseline, including retained unknown bytes. The browser closed the HID handle after reading.

## Observed single-record edit and restoration

With MMPanel stopped, real Windows Ego WebHID changed only M1 matrix position `(2,1)` `fixedPress` from 180 to 190, preserving all other serialized fields, then read back all 75 records. The only raw-bank byte difference was offset 442. It restored the original value and read back an exact match to the original export, including all 1,052 raw bytes and reported CRC. The edit wire frame was `04 86 a7 cf 6a f0 73 98 42 58 6b 27 52 e8 24 7f 1f 95 ee ed 2f`; restoration changed wire byte 14 from `24` to `2e`.

The scoped USBPcap has 59,310 bytes, SHA-256 `c076f725c1dc7f14001ba9646d637fe0e452a4d5b59449ab39f50aa1bcd37da0`. Setting submissions are frames 7 and 557; both following M1 transfers are complete. This proves per-record AP serialization and restoration for this sample, not reboot persistence, physical travel units, or a mechanical mapping of this position to the key labeled A in the stock view. No firmware, calibration-start, factory reset, or explicit save operation was used.

The browser binds each snapshot to the exact in-memory HID device, rather than reselecting another device with matching settings. Fresh preflight, one acknowledged setting submission, and complete readback run on one owned handle, rejecting stale bytes or a nonzero active magnetic layer. Verification compares all 75 records and the complete expected raw bank, including preserved unknown bytes. After a safely closed forward failure, recovery rereads the original device and confirms layer zero before sending at most one original-record restoration; an already-original bank needs no write. Unsettled native I/O or close quarantines that device until cleanup settles and schedules no later recovery report. Proven pre-send cancellation sends no restoration. Operation and cleanup errors are both retained. The active layer comes from `DEV_INIT` field 11 (`dev_cfg_t.mag_cfg_layer`, field token `0x040060b9` in the pinned assembly's sequential byte-only structure). Only active M1/layer zero is currently editable. Other banks can be decoded offline but are not offered as live edits.

### Edit acknowledgement and integrated UI verification

The first integrated transaction exposed an ordering bug: a setting ACK could arrive after the next `INIT_START` request and be rejected as an unexpected INIT reply. Capture `fd803807b884557b4d7f262d478080d6e85ee502f8bdd8ae7ca404597ed2648c` (177,010 bytes) shows setting output frame 3291, INIT output 3293, setting ACK 3294, and INIT reply 3297. All six observed setting ACKs across two captures decode to `00 c9 00 00 00 00 00 00 00 00 00 00 ff 00 00 00 00 00 00 00`. Their individual fields are not interpreted. `tools/write_j2w68_webhid.ts` now arms reception before submission and consumes this exact ACK before closing the write handle and starting readback; it never treats the ACK as an INIT reply.

After the fix, the real Ego UI changed `(2,1)` `fixedPress` 180→190 and both RT thresholds 10→20, verified the exact expected set of 75 records, and restored all original records, raw bytes, and CRC. The edited and restored exports have SHA-256 `30f714f1510e933321e685580de8baa75a94f60d8b6b6bba01df7cc22467127d` and `124565d00231f9eb06e307ce600fdc08f372ab3fa7086941cc4ac99d3fed3e43`; each is 23,196 bytes with active layer zero. The UI also verified RT flag 1→0→1. The final one-handle implementation repeated the physical AP/RT roundtrip successfully; its final restored export again has SHA-256 `124565d00231f9eb06e307ce600fdc08f372ab3fa7086941cc4ac99d3fed3e43`. A separate synthetic-device test in the real React/Ego UI verified that an unverified restoration remains write-locked across Read and Disconnect, and that only an exact original-device/original-bank read clears it. It also verified that a pre-send failure preserves undo across a matching reread. These injected-device scenarios are not physical failure trials.

### Physical key mapping and rapid-trigger effect

A separate operator-performed check corroborated one stock coordinate mechanically. With `(2,1)` set to `rtFlag=0`, `fixedPress=800` and every other record unchanged, the operator pressed physical `A` three times and physical `S` three times in a focused browser field. The page observed **zero** `KeyA` events and **three** `KeyS` events, so the raised actuation point suppressed the physical `A` key while the adjacent control still reported. The session then restored its bound original record, and the downloaded export matched all 75 records, 1,052 raw bytes and the CRC of the original baseline (SHA-256 `124565d00231f9eb06e307ce600fdc08f372ab3fa7086941cc4ac99d3fed3e43`).

An earlier trial with `fixedPress=800` but `rtFlag=1` still registered a `KeyA` event on every press. That is consistent with rapid trigger governing actuation while enabled, but it remains a behavioral observation rather than a decoded firmware rule. Practically, a raised actuation point alone does not isolate a key while rapid trigger stays on.

Limits: only `(2,1)` was checked against a physical key; the other 67 labels remain the stock BAML mapping rather than individually observed keys. The test proves actuation on/off, not press depth, so it establishes no millimeter scale or firmware limit. `S` served as a neighboring control and its own coordinate was not asserted.

The raw field limits are serialization limits, not verified firmware travel limits. RT head, fixed release, and fixed dead remain read-only in the live editor and are preserved during writes.


### Bank reading and device information

The live client now walks the banks in the same order as the stock capture (`c7/19 → c8/1a → c9/1b`) instead of jumping to a later selector, and it queries device information with the single `0x10` request. A real Windows Ego session on firmware 1.5.7 read all three banks and reported firmware `1.5.7`. M1 still matched the restored baseline byte-for-byte with CRC `0x8a008659`; M2 returned 75 records with CRC `0xba07ffaf` and both `0` and `1` RT flags; M3 returned 75 records with CRC `0xafaa72de` and only `0` RT flags. M2 and M3 differ from M1, which is consistent with per-layer storage and not yet proof of layer semantics. No settings report was sent in this round: the bank read is read-only, and editing stays restricted to M1 on active magnetic layer 0.

## Observed remap write (Programming tab)

Two scoped USBPcap sessions on 2026-11-21 recorded the stock MMPanel 4.64 Programming tab while the operator changed and reset one key. The stock UI does not have an Apply button for this screen: the flow is select key → `modify` → press the target key → `저장` (save), and `reset` clears the binding.

Two saves that differed only in the target key produced one differing payload byte, so the record layout is partly pinned:

```
OUT 08 e1                                        write begin
OUT 08 03 01 00 00 00 00 05 00 00 03 05 00 00 00 00 01 00 00 00   5 -> G
OUT 08 03 01 00 00 00 00 05 00 00 03 06 00 00 00 00 01 00 00 00   5 -> H
IN  00 c8 00 c9 ...                             ack
OUT 08 c8 00 <crc32>                             new bank CRC
OUT 08 e2                                        write end
OUT 08 03 02 00 00 00 00 05 00 00 00 ...         second page, unchanged by this edit
OUT 08 c8 00 ea ad 4c 74
OUT 08 f2
OUT 08 e2 ff
```

Byte 4 of the 17-byte payload carries the edited key's index (`0x05` for the key labelled `5`), byte 8 carries the target key id (`0x05`=G, `0x06`=H, `0x01`=A in a separate session), and byte 3 took `0x00` and `0x02` in two sessions, which is most consistent with a layer selector than with a row index. These are observed correlations, not a decoded record schema.

The save is CRC-guarded end to end: the host first sends `08 c8 02 <expected crc>`, and a client that cannot reproduce that value cannot produce an accepted write. An earlier reading of this capture said the value was the checksum read at startup; the full-session capture below disproves that, because MMPanel sent `08 c8 02 c0fb1c1f` immediately after reading `0xc1 = 0xdf908cca`. Reproducing the guard is the current blocker, and the evidence says it is not a content hash:

The startup read of a page is a fragment stream of the form `08 00 <op> <total:LE16> <index:LE16> <len> <data>`; the observed pages are `0x02` and `0x13` (401 × 8 B each, identical bodies), `0x06` (19 × 2 B), `0x07` (63 × 6 B), `0x09` (9 × 10 B), `0x0d` (19 × 4 B) and `0x18` (38 × 6 B). Assembling every page from a default-state capture and from a capture taken while `5 → G` was active shows **identical bodies for every page**, including `0x02` and `0x13`, while their leading four bytes changed (`e5bbf54c → eaad4c74` for `0x02`, `8c171fcb → b4c0dae0` for `0x13`). Two pages with byte-identical bodies carry different leading values, and `zlib.crc32` of the body matches none of them, so that value is not a hash over the page it precedes. It is a device-side state token over something this client cannot yet read — possibly the logical record set before masking.

Consequence: a remap write cannot be made safe from the evidence in hand. The `03 01` record shape is known, but the guard value, the page that actually stores the binding, and the record stride of the logical table are all still unknown. No host write to this family has been attempted, and the captured PCAPs were deleted after extracting these facts.

### Verified remap write

The Programming save is decoded and reimplemented. One session is three reports and the device answers none of them:

```
OUT 08 e1                                            write begin
OUT 08 03 01 00 00 00 00 05 00 00 03 07 00 00 00 00 01 00 00 00    record: key 5 -> row 3, column 7
OUT 08 e2                                            write end
```

The 17 payload bytes are addressed as `d[0..16]` after the `08 03 01` prefix. Only four positions are proven, and every other byte is zero exactly as the stock client sends it:

| Payload byte | Meaning | Page effect |
| --- | --- | --- |
| `d[4]` | record index | selects `page[4 + 44 * d[4]]` |
| `d[7]` | target row (1-5) | lands in `page[4 + 44 * d[4] + 1]` |
| `d[8]` | target column (1-15) | lands in `page[4 + 44 * d[4] + 2]` |
| `d[13]` | mode, `1` for a binding | required for the row/column pair to apply |

Proof on firmware 1.5.7, key 5 on the experimental layer, every step judged by re-reading page `0x13`:

```
before      page[225] = 0x01  page[226] = 0x05     (key 5 bound to itself)
write J     page[225] = 0x03  page[226] = 0x07     (key 5 -> row 3, column 7)
write back  page[225] = 0x01  page[226] = 0x05     (restored, page identical to before)
```

The write is selective: the record's other bytes are untouched. `page[238] = 0x1e` (an internal delay value) and `page[262..263] = 0x14 0xff` were unchanged by all of these writes, so sending zeros in the unproven payload positions does not clear the rest of the record.

**The page is not a fixed-stride array.** Repeating the same experiment on key 21 showed the pair at a different offset: the same `mode = 1` record moved `page[910]` (`0x06 → 0x03`) and `page[913]` (`0x00 → 0x01`), not `page[225]`/`page[226]`. Each key owns a packed record whose field offsets depend on which sub-records the key carries, so a client must address a binding by key index and target only, and verify by diffing the page rather than by computing an offset. Two side effects of the key-21 experiment were not reversed by a `mode = 0` write: `page[937]` went `0x02 → 0x01` and `page[938]` went `0x06 → 0x15` (decimal 21, the key index), which looks like a second table recording the edited key. Later `mode = 0` writes moved only the mode byte, so that entry is sticky in this client. MMPanel re-syncs the page from its own state on its next save; the current device content differs from the post-reset baseline by exactly those two bytes.

The client implements this as `encodeJ2w68RemapSession` (`tools/encode_j2w68_remap.ts`), `remapJ2w68BindingOnOpenHidDevice` (`tools/read_j2w68_webhid.ts`) and the Studio action **Write remap**. The action reads page `0x13`, sends the session, re-reads the page and looks for the requested `(row, column)` pair at an offset the write actually moved, then replays the bytes the device held before if the write did not land; a page that does not return to its previous content raises instead of reporting success. Nothing here assumes a record stride, because the record layout is packed per key.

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

Every readable selector was then swept to make sure nothing was missed: `0x00`, `0x01`, `0x02`, `0x04`, `0x06`, `0x07`, `0x08`, `0x09`, `0x0d`, `0x0f`, `0x11`, `0x13`, `0x18` and the bank pages `0x19`/`0x1a`/`0x1b` (704 bytes each) all answer, and selectors with no page echo the previous page header instead. Reading all of them with the DKS saved and again after the reset showed the only content difference anywhere is `page[220]` on page `0x13`. The trigger key is therefore not in the page space the client can read, and the earlier statement that the device ignores it is wrong.

The trigger survives a power cycle. The SU68 was unplugged and reconnected, and the next three presses of `5` again injected `z` after 0.4 ms for about 19 ms each. So the trigger key and the interval are held in device flash, not in panel memory and not in RAM alone.

What follows is that the page read is a partial view. Every answerable selector was read with the trigger saved and again after the reset, and the only content difference in the whole space is `page[220]` on page `0x13`; the trigger key is simply not part of what the device serialises back. A client can therefore *write* a trigger (command-type record with the trigger row and column) but can never read it back, so it can neither display nor back up an existing assignment. That also explains why the stock panel keeps the assignment in its own cache file rather than re-reading it.

The DKS target key did not appear anywhere in the page diff. A second save on the same key with a different target (`X` instead of `Z`) made page `0x13` byte-identical to the `Z` save, and page `0x02` was unchanged as well, so the device does not record the chosen target in either page we can read; only the type byte distinguishes a DKS assignment. Pages `0x06`, `0x07`, `0x09`, `0x0d` and `0x18` were byte-identical across the save, the reset and the earlier baseline.

The first reading of page `0x02` was wrong and the later layer experiments replaced it. Writing a verified binding to key 5 while the stock panel had layer 3 selected changed `page[225]` and `page[226]` on `0x13` and left `0x02` byte-identical — but that is because `0x13` is the layer-3 table, not because `0x02` is a stored copy. Selecting layer 1 puts the same record write on `0x02` and selecting layer 2 puts it on `0x04`; see [the three layers are three pages](#the-three-layers-are-three-pages).

Three side effects noticed while reading: the earlier key-21 experiment's stray entry at `page[937..938]` was normalised by the stock client's own save from `(1, 21)` to `(2, 6)` — the row and column of key 21 — so that pair records the last edited key rather than a per-key field. `page[737]`/`page[738]` moved from `00 00` to `02 02`, and `page[13]`/`page[17]` from `00 00` to `01 ff`, during the first save; those four bytes were not reverted by the reset.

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
| `d[4]` | record slot | 1-based key number |
| `d[5]` | `page[220]` for key 5 | command type, `0x04` = DKS |
| `d[7]`/`d[8]` | — | trigger key row and column, **never serialised** |
| `d[14]` | `page[262]` for key 5 | pulse length in milliseconds |

Writing interval `0x32` changed `page[262]` from `0x14` to `0x32`; writing `0x14` changed it back. Clearing uses a different table with only the key index set — `08 03 02` followed by sixteen zero bytes — and changes only `page[220]` back to `0x00`, leaving the interval intact. All three writes were made from this client's own frames, without the stock client's `08 c8` guard frame, so that frame is optional for a settings save.

The behaviour matches the fields exactly. With key 5 assigned trigger `Z` the device injected `z` 0.4 ms after every release of `5` and held it for 18.7–21.1 ms, which tracks the interval; after assigning trigger `X` from this client the injection became `x` for 18.1–19.0 ms; after the clear, releasing `5` injected nothing at all. The assignment also survived an unplug and reconnect, so it is stored in device flash.

The one hard limit is readback. Every answerable selector was swept — `0x00`, `0x01`, `0x02`, `0x04`, `0x06`, `0x07`, `0x08`, `0x09`, `0x0d`, `0x0f`, `0x11`, `0x13`, `0x18` and the bank pages `0x19`/`0x1a`/`0x1b` of 704 bytes each; selectors with no page echo the previous page header instead — and the only bytes a DKS save moves anywhere are `page[220]` and `page[262]` on page `0x13`. The trigger key is simply not part of the serialised page, so a client can write an assignment but can never display, back up, or restore one; clearing is the only recovery it can perform on its own. The stock panel avoids this by keeping the assignment in its own cache file.

A first attempt at this write failed because it sent `d[5] = 0` with zeroed row and column, which the device accepted as a different record and which damaged `page[262]`. A stock save plus Reset repaired it, and the lesson is recorded here: never send a command record with a zero type; use the table-`0x02` clear frame instead.

### The three layers are three pages

The stock panel has three layer icons above the keyboard grid. Switching layer sends one bare frame with no begin/end wrapper:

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

The evidence is three write-and-clear pairs with every candidate page read each time:

- layer 1 selected, key 5 written as row 2 / column 3 → only `page[226]` of page `0x02` moved (`05` → `03`), pages `0x04` and `0x13` were byte-identical; the clear restored it.
- layer 1 selected, key 6 written as row 1 / column 1 → only `page[270]` of page `0x02` moved (`06` → `01`); the clear restored it.
- layer 2 selected, key 5 written the same way → only `page[226]` of page `0x04` moved; the clear restored it.
- layer 3 selected, key 5 written the same way → only `page[226]` of page `0x13` moved, which is the behaviour documented below.

Layer selection is not independently readable — no page reports which layer is live — so the only honest confirmation is that the write changed the page that belongs to the layer that was selected, and no other. From this client the sequence is: send the layer frame, read that layer's page, write the record, read the page again, and diff it; a mismatch replays the binding the diff found.

After restoring, pages `0x02` and `0x13` matched their baselines byte for byte, token included, and the checksum selectors `0xc1`, `0xc2` and `0xc8` (`KEY_M1_CRC`, `KEY_M2_CRC`, `KEY_M3_CRC`) still reported `ce 7e 22 74`, `e2 19 3c 96` and `af ff 07 ba`. Selector `0x14` sits between these pages but does not answer a read, so no fourth table is reachable.

The served page reports the layer in its own words: `Record 5 on layer 1 now targets row 2, column 3 (confirmed by page 0x2 readback).` followed by `Record 5 on layer 1 now targets row 1, column 5 (confirmed by page 0x2 readback).` when the original binding was written back.

### The per-key type byte and the three record families

A key's Programming assignment is a *type* plus family-specific fields, and the packed per-key layout puts the type byte at a different offset for every key: key 5's type byte is `page[220]`, while key 6's fields sit at `page[264]`, `page[269]`, `page[270]` and `page[273]`. That is why every write is verified by diffing the page instead of computing an address.

Three distinct record families were captured from the stock panel in one session — each sent inside an `08 e1` / `08 e2` session, each followed by a `08 c8 00` token write — and then replayed from this client:

| family | payload | page effect for key 5 |
| --- | --- | --- |
| binding | `d[5]=00`, `d[7]=row`, `d[8]=col`, `d[13]=01` | `page[225]` = row, `page[226]` = col |
| FN (type 3) | `d[5]=03`, `d[6]=01` | `page[220]` = `0x03` only |
| media (type 2) | `d[5]=02`, `d[6]=type`, `d[7]=index` | `page[220]` = `0x02`, `page[222]` = `d[6]`, `page[223]` = `d[7]` |
| DKS | `d[5]=04`, `d[7]`/`d[8]` = trigger, `d[14]` = ms | `page[220]` = `0x04`, `page[262]` = ms |

Every family clears with the same table-`0x02` record that carries only the key index, and each clear returned the page to its exact previous content, token included.

The labels come from the operator's own sequence in that captured session, MOD then FN then MEDIA, which is also the order the three set/clear pairs appear in the capture.

Two negative results bound the fields. For FN (type 3), `d[6]` is a constant: writing `0`, `1` and `2` all produced `page[220] = 0x03` and nothing else, so FN has no serialised payload of its own. For media (type 2) the payload is `d[6]` and `d[7]` only: writing `d[6]=4` moved `page[222]` from its baseline `0x01` to `0x04`, and writing `d[7]=5` moved `page[223]` to `0x05`.

MOD turned out to be the plain binding family rather than a fourth command: the captured record was `d[5]=00`, `d[7]=04`, `d[8]=00`, `d[13]=01`, which wrote `page[225]=0x04` and `page[226]=0x00`. Replaying it and pressing key 5 made the keyboard send report `01 02 00 …` on the keyboard collection — modifier byte `0x02` (left Shift) with no keycode — so column 0 addresses a modifier slot instead of a physical key. The Studio therefore accepts column 0 in the remap controls, labelled as a modifier slot, and says that only row 4 has been observed there.

Clearing is a single table-`0x02` record for every family, and what it leaves behind depends on what was there: a DKS record loses its command byte, while a binding has its row and column returned to the key's defaults (`225:04->01`, `226:00->05`). The clear verdict is therefore "something changed and no command byte remains", reported with the offsets it touched.

All three families were replayed from this client and confirmed by readback in the served Studio page: `Record 5: FN applied (page changed at 220 to 0x3)`, then cleared back to zero, then `Record 5: Media applied (page changed at 220, 223 to 0x2, 0x2)`, then cleared again, leaving page `0x13` byte-identical to its pre-test content, token included.

Key 6 behaves differently from key 5 for the same records — a type-3 write there touched `page[264]` and `page[270]` rather than a type byte at the key-5 offsets — so the families are proven for key 5's slot only. Any client that writes them must discover the effect from the diff and treat an unexpected byte as unconfirmed.

### Macro transfer uses its own opcode, captured but not replayed

Saving a three-step macro on key 5 produced one `08 03 01` record followed by a stream of `08 04` frames, a command family that appears nowhere else in the traffic collected so far:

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

A page diff after that reset shows the reset is partial: the record's type byte and binding returned to their defaults (`page[220] = 0x00`, `page[225]/[226] = 01/05`), but four step records stayed behind at `page[240..256)` — `78 35 00 20`, `88 35 00 20`, `a8 35 00 20`, `b8 35 00 20` where the pre-macro page was all zero. So a macro reset clears the assignment but not the stored steps, and the residue is inert while the type byte stays zero. Any client that later replays a macro record must clear those bytes itself rather than assume the reset did.

Only the framing is established by that earlier capture. A second capture recorded a real three-key macro from the physical keyboard — `A`, then `B`, then `C`, with the operator leaving a pause between them — and it decodes cleanly, because the panel's own list showed the same numbers:

```
08 03 01 00 06 00 00 05 01 06 00 00 01 1e 00 …
08 04 01 06 00 00 00 01 05 00 06 00 01 00 00 00 00 01 03 01
08 04 01 06 00 01 00 01 05 00 06 00 5e 00 00 00 00 01 03 00
08 04 01 06 00 02 00 01 05 00 06 00 29 09 00 00 00 05 04 01
08 04 01 06 00 03 00 01 05 00 06 00 9c 00 00 00 00 05 04 00
08 04 01 06 00 04 00 01 05 00 06 00 25 0a 00 00 00 03 04 01
08 04 01 06 00 05 00 01 05 00 06 00 7c 00 00 00 00 03 04 00
```

The panel listed the six steps as `1`, `94 A`, `2345 B`, `156 B` (and, below the fold, `2597 C`, `124 C`). Bytes 12–13 of each `08 04` frame are exactly those numbers little-endian — `01 00`, `5e 00`, `29 09`, `9c 00`, `25 0a`, `7c 00` — so a step carries a delay or hold in milliseconds and the press/release kind sits in byte 19 (`01` then `00`). The only byte that differs between the three keys is byte 17 (`01`, `05`, `03`), which is therefore the key code the protocol uses here; it is not the HID usage, not ASCII, and not the key index the remap family uses.

Saving that list changed four things on layer 1's page: `page 0x02[220]` became `0x01` (the type byte for this family, alongside `0x02` media, `0x03` FN and `0x04` DKS), `page 0x02[232]` became the target key, and `page 0x02[240..256)` received four 4-byte groups — `e0 35 00 20`, `f0 35 00 20`, `10 36 00 20`, `20 36 00 20`. Those groups are not the step data: none of `94`, `2345`, `2597` or `156` appears anywhere in the page.

Replaying only the record and step frames from this client gets no reply and changes nothing. The missing piece turned out to be the transaction's bookends: the panel opens a program session with a bare `08 e1` and `08 e2` pair, then sends the record and the steps, then reads the layer's checksum, then closes with `08 e2 ff`. With those bookends the same frames do land, and the page proves it:

| frame set | page `0x02` |
| --- | --- |
| `08 e1`, `08 e2`, record, two steps, `08 c1 00`, `08 e2 ff` | `[4]` `0x00`→`0x02`, `[348]` `0x00`→`0x01`, `[360]` `0x00`→`0x02`, four words in the block at `[368..384)` |

Pressing the assigned key afterwards typed the macro, so the write is real in behaviour as well as in the page. Clearing uses the same bookends and a `08 03 02` record with `d[4]` set to the assigned key: that turned `[4]` back to `0x00`, `[348]` back to `0x00` and `[360]` back to `0x00`.

The step frame's key fields are the panel's own matrix coordinates, not HID usages: bytes 17 and 18 are the typed key's column and row **plus one**, which the three recorded letters confirm — `A` is row 3 column 1, `B` is row 4 column 5, `C` is row 4 column 3, and the captured frames carry exactly `(03, 01)`, `(04, 05)` and `(04, 03)`.

The record's assigned-key byte is the panel's own row-major key index: `(row − 1) × 15 + column`, with one-based rows and zero-based columns, which is exactly the order of the 75 `MMPanel.Keyboard.J2W68.key` records in the host cache (`KEY_M1.bin`). The panel sent `5` and `8` for the number-row keys of those names and our own record with `0x1f` (= 31) reached `A`, which is row 3 column 1.

That index is why no writer ships. A record for key 31 wrote a macro block that reached `page 0x02[1328]` — the same byte a stock `08 03 0b` (SNAP on) writes `0x05` to. The page is a packed structure whose offsets move as macro blocks appear, so the same byte is reached by two unrelated features. The matching clear put `[1328]` back to `0x00` and the device behaved normally afterwards, but until that overlap is understood a macro writer could silently change the counter-strafe mode, which is out of scope for a settings client.

A reset or a clear leaves the block bytes behind — `[240..256)` after the first macro, `[368..384)` after the second — which is why a cleared key is not byte-identical to a key that never had a macro. Only the type byte and the key field return to zero.

### Macro repeat is panel-local and never reaches the device

A macro written this way repeats without end while the key is held, and the panel offers two toggles for that — `press hold` and `press repeat` — so the repeat looked like a frame we had not found. It is not.

Clicking either toggle sends **no frame at all**. In a capture of one panel session, all 179 configuration frames arrive in the first three seconds as the panel synchronises, then nothing is written until the panel closes with `08 e2 ff` at 28 s, even though both toggles were clicked four times in between.

The value is not carried inside the macro either. A macro recorded and saved with `press repeat` off produced a record byte-identical to one saved with it on — `08 03 01 00 04 00 00 07 01 04 00 00 01 1e …`, same `01 1e` at bytes 12 and 13, same step frames. Only the step count and delays differed, because they describe different keys.

So the toggle is a panel-side preference with no protocol representation on this firmware. A client can neither read it nor change it, and the device repeats macros by default. That is the second reason the macro family stays documentation: writing one is possible, but writing one that plays a single time is not.

The first capture of this family had one weakness: the steps were produced by clicking the panel's own on-screen keys, so they could not show how a physically pressed key is encoded. The second capture closes that — every step in it came from a real key press on the keyboard, and the physical presses appear in the same capture as `0x01` report traffic from the device — and the three keys differ only in byte 17.

### The backlight preset is one bare frame

The `Back Light` view holds a brightness slider and a grid of 22 preset tiles. Two different things happen there, and only one of them reaches the device:

- **Choosing a preset applies it.** Clicking a tile opens that preset's settings page, and leaving the page sends one bare frame of its own family, with no wrapper:

```
OUT 08 05 <preset index> 00 <preset parameters …>
```

  The device stores the index at page `0x06` byte 0. That byte is content, not a token: it is stable across reads and moves exactly when a preset is applied.

- **Dragging the brightness slider does nothing at all.** A capture of a full session in that view contains page reads and no writes — not `08 11`, not `08 05`, nothing. The operator confirmed the keyboard did not change brightness. The same is true of every other control on the preset page (Sensitivity, Style, Direction, Grad Speed, EQ Mode, Gain): the panel never transmits them for this model, so they are inert in this version (1.5.7). Only the preset index was ever written.

Walking the grid in order recovered the whole mapping. Each tile was clicked and its settings page left, and each departure produced one frame:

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

The Studio now writes each preset by replaying the frame the panel itself sent for that preset, then reading page `0x06` and requiring its byte 0 to hold the index. The served page reported `Backlight preset 8 is applied (page 0x6 index 8).` and then `Backlight preset 22 is applied (page 0x6 index 22).`, and a final page read was byte-identical to the state before the test.

A preset's parameters are not modelled yet, so a write applies the parameters that were captured with that frame rather than whatever the keyboard currently holds. No automatic rollback is attempted on a failed preset write, because restoring a page whose field layout is only partially known would be a blind write.

### Key Range writes per-key rapid-trigger thresholds to page `0x19`

The sidebar's `Key Range` view is the panel's rapid-trigger editor, not a bulk remap. Selecting a key paints two badges on it — a green badge above the key label and a red one below — and the `RT` button opens a panel with `Head`, `Trig` and `Release` sliders, a note reading `When the top is 0, it is in full RT mode`, and a separate `Apply to all, and restart.` control that restarts the keyboard. The operator checked the colours against the sliders: **green is the release depth and red is the trigger depth**, so the badge above the key is release and the badge below is trigger; `Head` is the initial press depth the panel shows separately. Only the per-key save was exercised here; the restart path is out of scope.

Saving that panel sends one bare frame:

```
08 31 01 00 <key> 01 01 <head> <trig> <release> b4 00 1e 00 00 00 00
```

with every threshold in units of 1/200 mm, so `0.050` is `0x0a` and `0.100` is `0x14`. Two saves of key `A` prove it:

| action | frame bytes 7–12 | page `0x19` |
| --- | --- | --- |
| save unchanged (`Head` `0.050`) | `0a 00 0a 00 0a 00` | no change at all |
| raise `Head` to `0.100`, save | `14 00 0a 00 0a 00` | `[292]` `0x0a` → `0x14` |
| replay `0a 00 0a 00 0a 00` from this client | — | `[292]` `0x14` → `0x0a` |

That last row is the important one: unlike the macro family, this client can send the frame and the device applies it. The device answered each write with a `08 c9` status record, and the page readback is a real verification.

The slot model is only partly decoded, and two probes show why it cannot be guessed. Writing with the fifth byte set to `2` changed `page 0x19[300]` and `[302]`, while writing with it set to `1` changed `[290]` and `[292]` no matter whether the sixth byte held `1`, `3` or `5`:

| frame bytes 4–6 | head | page `0x19` |
| --- | --- | --- |
| `02 01 01` (the panel's own A save) | `0x0a` | `[292]` |
| `02 01 03` | `0x0b` | `[290]` `0x01`→`0x03`, `[292]` `0x0a`→`0x0b` |
| `02 01 05` | `0x0c` | `[290]` `0x03`→`0x05`, `[292]` `0x0b`→`0x0c` |
| `02 02 02` | `0x0b` | `[300]` `0x00`→`0x02`, `[302]` `0x32`→`0x0b` |
| `02 02 00` | `0x32` | `[300]` `0x02`→`0x00`, `[302]` `0x0b`→`0x32` |

So byte 4 selects the field group, byte 5 selects a ten-byte slot (`0x19[290 + 10 × (slot − 1)]`), byte 6 is stored in the slot's first word, and bytes 7–8 are the head in 1/200 mm. Slots 4 and up do not follow that shape — `0x19[320)`, `[330)` and `[340)` begin `1e 00 1e 00 b4 00`, which is the `0.150` press threshold the panel shows on most keys — so the section is not a uniform key-indexed array and the panel's key numbering has not been tied to a slot.

Every probe above was restored, and the final read of page `0x19` is byte-identical to the read taken before the experiment, key 2's untouched header word included. A writer would therefore have to read the page first, change one head, and prove the change landed where it predicted; shipping a knob that guesses the slot would be a blind write, so the Studio exposes nothing for this family.

### The counter-strafe modes are bare selector frames

The panel's top-left segment is an immediate global mode, not a per-key record: the stock client sends one record that carries only a table selector, with no `08 e1`/`08 e2` wrapper and an otherwise zero payload. The three selectors line up exactly with the stock command enum — `WASD_DKS_ON`, `WASD_DKS_SNAP_OFF`, `SNAP_TAB_ON` — and each was replayed on firmware 1.5.7 with a page diff:

| frame | page `0x13` |
| --- | --- |
| `08 03 09 00…` (WASD DKS) | `page[732]`, `page[1328]`, `page[1372]` `0x00` → `0x04` |
| `08 03 0b 00…` (SNAP) | `page[1328]` → `0x05` |
| `08 03 0a 00…` (off) | all three → `0x00` |

`page[1328]` is therefore the mode byte, with the observed values `0x00` off, `0x04` WASD DKS and `0x05` SNAP, and `0x0a` is the shared off for both modes. Because the selector is the whole message and the result is serialised, this is the one advanced mode this client can set **and** read back; the Studio shows the mode after any page `0x13` read and offers all three through one control.

Verified from this client in the served Studio page against the real device: `Counter-strafe mode is now WASD DKS (page changed at 732, 1328, 1372)`, then `now SNAP (page changed at 1328)`, then `now off (page changed at 732, 1328, 1372)`, leaving page `0x13` byte-identical to its pre-test content.

Two facts about the stock UI matter for operators. These modes apply immediately with no save step, so a client that only models saved records will miss them, and the panel's segment indicator can stay on DKS while another mode is active, so the indicator is not state evidence — `page[1328]` is.

### Which selectors answer

Probing every selector from `0x00` to `0x2f` with the stock page request separates the real pages from the rest. A selector with no page answers with a status frame instead of a fragment stream, usually echoing the header of the last page that did answer, which is how `0x0a`–`0x0c`, `0x0e`, `0x12`, `0x14`–`0x17` and everything from `0x1c` up behave. `0x14` answers with `00 fe …` and `0x03`, `0x05` with `00 fe 00 00 00 c8 …`.

| selector | fragments | bytes | content |
| --- | --- | --- | --- |
| `0x00`, `0x01` | 1–2 | 4 | small status values |
| `0x02` | 401 | 3208 | key table for layer 1 |
| `0x04` | 401 | 3208 | key table for layer 2 |
| `0x06` | 19 | 38 | backlight settings; byte 0 is the preset index |
| `0x07` | 63 | 378 | small table |
| `0x08` | 51 | 612 | table, not part of the startup read set |
| `0x09` | 9 | 90 | small table |
| `0x0d` | 19 | 76 | small table |
| `0x0f` | 1 | 5 | `04 09 cd 20 ab` |
| `0x11` | 2 | 12 | light zones and colours, `ff ff ff 40 …` |
| `0x13` | 401 | 3208 | key table for layer 3 |
| `0x18` | 38 | 228 | magnetic calibration |
| `0x19`, `0x1a`, `0x1b` | 88 | 704 | M1, M2 and M3 settings banks |

That is the whole readable space: no selector outside this table returns a page. Pages `0x02`, `0x04` and `0x13` all hold the same per-key layout because they are the three layers of the key table, not copies of one table; which one a record write reaches depends on the layer selected first, as [the next section](#the-three-layers-are-three-pages) records.

### Configuration page checksums

The four checksum selectors that the stock startup stream reports are directly readable with one request each:

```
OUT 08 <c1|c2|c5|c6> 00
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

`0xc2` staying fixed while `0xc1` moves is consistent with `0xc1` guarding the settings page that a remap edit changes, but which table each selector covers is still unproven. These values are opaque device-side checksums: no algorithm in this repository reproduces them, and `zlib.crc32` over every assembled page body matches none of them.

### Remap record semantics from the host cache

MMPanel caches its own decode of each page as a .NET BinaryFormatter graph under `%APPDATA%\MMPanel\J2W68\<serial>\MEM\`. `KEY_M1.bin`, `KEY_M2.bin` and `KEY_M3.bin` each hold 75 `MMPanel.Keyboard.J2W68.key` records, and every record contains `mod`, `layer`, `prog`, `media` and `dks` sub-records. This is host-side application state and it is not committed to this repository.

Diffing `KEY_M3.bin` before and after a single `5 → G` save changes exactly two fields:

```
$.key[5].mod.key_row : 1 -> 3
$.key[5].mod.mode    : 0 -> 1
```

That pins the record. `mod.key_row` and `mod.key_col` are 1-based target coordinates (`G` is row 3, column 5; the key labelled `5` itself is row 1, column 5), and `mod.mode` becomes 1 once a binding exists. Cross-reading the cached fields against the captured 17-byte payload explains every captured byte:

| Payload byte | Meaning | Evidence |
| --- | --- | --- |
| 3 | layer, 0-based (`00` = M1, `02` = M3) | the `A` session carried `02`, the `5` sessions `00` |
| 4 | source key column | `05` for the key labelled `5` |
| 7 | target row, 1-based | `03` for `G` and for `A` |
| 8 | target column, 1-based | `05` for `G`, `06` for `H` |
| 13 | `mod.mode` | `01` in every bound record |

So the write payload is the `mod_key` record, not a raw key id. This does not by itself unblock the write, because the guard value and the storage page are still unknown.

### Compare-only guard probe

Sending `08 c8 02 <value>` alone, with no begin, data or commit report, returns one fixed reply:

```
OUT 08 c8 02 <value>
IN  00 fe 00 00 00 c8 00 c9 ... ff 00
```

The reply is byte-identical for the current `0xc1` value and for a deliberately wrong one, so outside the write sequence that frame is not a validated compare-and-swap verdict. It also produced no state change. No write to this family has been attempted from this repository.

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

This is the decisive negative result. The `c8 02` payload `0xc0fb1c1f` is **not** the `c1` value it had just read (`0xdf908cca`), and neither value is `zlib.crc32` or `zlib.adler32` of any page body reassembled from this capture (`0x02` 3,208 B, `0x06` 38 B, `0x07` 378 B, `0x09` 90 B, `0x0d` 76 B, `0x13` 3,208 B, `0x18` 228 B). `c1` and `c6` differ by one (`…ca` / `…cb`) while pages `0x02` and `0x13` carry byte-identical bodies, which is impossible for a content hash of either page.

So the guard is host-side state that MMPanel never re-derives from the device, and a remap write still cannot be made verifiable. The sequence also shows that MMPanel sends its close-time frames without a preceding `e1`, which is why they are answered by that fixed frame rather than by a verdict.

### Pages the stock client never reads at startup

The read frame `08 00 <selector> 00` also answers selectors that MMPanel never asks for during startup. A read-only enumeration (`[Su68PageCrcProbe]::RunEnumerate`) found three more pages, one reply delivered late, which is why the enumeration reads stale frames:

```
0x04  401 fragments, data begins e2 19 3c 96   -> token is the c2 value (0x963c19e2)
0x05    1 fragment of 12 bytes: 09 00 00 ff 00 ff 70 17 00 00 00 00
0x08    1 fragment of 12 bytes: 54 56 55 09 00 00 01 00 ff 00 ff 00  (token is c5)
```

So the checksum selectors map to page selectors: `0xc1 -> 0x02`, `0xc2 -> 0x04`, `0xc5 -> 0x08`, `0xc6 -> 0x13`. Pages `0x04` and `0x05` are not part of the startup read set. `0x05` never answered a whole-page read (the client now reports that instead of hanging) and no capture shows the stock client requesting it, so it is not exposed as an action; `0x04` reads 401 fragments and its first four bytes are `c2`.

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

Each page body begins with its own checksum in little-endian, so the token/checksum pair confirms the same bytes travel through both selector families. Page `0x05` was listed as a candidate but never answered: the read now fails after 60 s with an explicit message instead of hanging, and the button is gone because no capture ever showed the stock client requesting that page.

A write session answers with status frames the client does not consume (`00 c8 00 c9` in the stock capture), so the remap writer runs in a channel that tolerates unsolicited frames while the page reads before and after it stay strict. Without that split the second write aborted the whole session with `Unexpected or duplicate SU68 input report`.

### The live remap table is page `0x13`

Reading the same page before and after a `5 → G` → `5 → H` change isolates it completely. Page `0x13` differs in five bytes: the four-byte token and one body byte.

```
page 0x13  offset 226: 0x05 -> 0x06      (target column G -> H)
page 0x13  offsets 225: 0x03 unchanged   (target row, home row)
page 0x02  body unchanged, token changed
page 0x07, 0x09, 0x0d  unchanged
```

Offset 225/226 is a `(row, column)` pair and matches the host cache exactly (`mod.key_row = 3`, `mod.key_col = 6` after the change). The body is preceded by a four-byte token, and that token is the same value the `c6` selector returns: `08 00 c6 00` answered `c0 fb 1c 1f`, which is byte-identical to the first four bytes of the page. Page `0x02` still carries the same 3,204-byte body but its token changed on its own, so the token is a per-page version value rather than a content hash of the bytes the device streams.

This finally gives a readback target for a remap write: after a write the client can re-read page `0x13` and require that exactly the intended `(row, column)` bytes changed. The write frame itself is still the captured `08 03 01 <17 bytes>` family followed by `08 c8 02 <token>`, and the token that must accompany it is still not computable from the page, so the write stays unverified and unimplemented.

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

An all-current-values "idempotent" record (each of the 16 data bytes set to the value already stored) produced **no page change**, which is the strongest available evidence that the record frame is accepted and applied rather than dropped.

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

`d[0]`, `d[3]`, `d[5]`, `d[9]`, `d[10]`, `d[11]`, `d[12]` and `d[16]` never changed a byte, and an all-zero payload is a clean no-op that restores the page. The base offset is not constant (`d[1]`/`d[2]` land at index + 3, `d[7]`/`d[8]` at index + 6, `d[13..15]` at index + 4) and `d[6]` moves two bytes, so a single-byte sweep proves which positions participate but not an address formula: the parse depends on earlier bytes and on the mode. The `mode = 1` writer uses only the four positions proven for it (`d[4]`, `d[7]`, `d[8]`, `d[13]`).

The eight unmapped positions stay unmapped on purpose. Each blind write to page `0x13` risks leaving entries this client cannot revert (the key-21 experiment left `page[937]`/`page[938]` set, which MMPanel only normalises on its next save), so the correct next step is a stock capture of a save on a key that carries DKS or program data, not more sweeps.

No magnetic setting, AP/RT value, or unselected profile was touched: only page `0x13` changed, and MMPanel's own `reset` + save on the affected key normalised its binding byte (`page[225]=3, page[226]=6` became `1, 5`). One byte (`page[17] = 0xff`) was left over by a partial restore and MMPanel did not normalise it; sending the same record with `d[13] = 0` wrote it back to `0x00`, and the page then matched the post-reset page except for that repaired byte. A remap write is therefore now

* **framing: proven** — `e1` + `03 01` + `e2`, accepted without any acknowledgement;
* **readback: proven** — a page re-read is a valid success check;
* **payload layout: `mode = 1` decoded** — `d[4]` is the record index, `d[7]`/`d[8]` the target row/column and `d[13]` the mode byte, which is what the verified single-record writer uses (see *Verified remap write*). `mode = 0` records are not decoded and no other position is claimed.

The same capture binds the two large pages to their selectors: page `0x02` begins `ca 8c 90 df` and page `0x13` begins `cb 8c 90 df`, which are exactly the `c1` and `c6` values. A later single-session read of all four pages settles the relationship: page `0x02` starts with `cbaf7ba3`, `0x04` with `963c19e2`, `0x08` with `09555654` and `0x13` with `ac1507c7`, byte-reversed matches of `c1`, `c2`, `c5` and `c6` read in that same session. The value is therefore each page's own identifier, not a hash of the body in any form tested (`crc32`, `crc32` with the selector folded in, `adler32`, zeroed header), and the earlier "identical bodies, different token" observation came from two captures in different device states. The remaining pages do not begin with a token at all: their first four bytes are ordinary data (`0x06` starts `02 0d ff ff`).

One more consequence for the write family: the captured save used `08 c8 00 <value>` for the new checksum and `08 f2` to apply, while this close sequence used `08 c8 02 <value>` followed by the same `f2`. The two arguments of `c8` are therefore still not conclusively separated into compare and write.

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

## Browser implementation

Studio targets desktop Chromium with a viewport of at least 1280 × 720 CSS pixels. Mobile and smaller viewports are not supported. A desktop Chrome smoke test at 1280 × 720 replayed the real independent capture through mocked WebHID: 140 sends, one open/close, 75 displayed matrix rows, no alerts and no page-wide horizontal overflow. This Chrome run used recorded replies; real Windows Ego WebHID verification is documented separately above. The final native Ego page at 1280 × 720 displayed 75 records and 68 stock-coordinate choices, with no page-wide horizontal overflow or alerts after restoration. The Windows hardware page is served over a loopback-only tunnel and operated through the installed Ego CLI using its non-elevated console token. Browser-owned HID permission was granted by the operator; later reads reuse that grant rather than opening another chooser.

- **Use TypeScript for the codec and WebHID adapter.** Decode request and response bytes with `Uint8Array` and `DataView` and explicit lengths and endianness. Keep the codec pure so captured responses can be tested without Chrome. A separate session adapter owns the chooser, device matching, report I/O, request ordering, timeouts, and disconnect cleanup. Match responses before updating the UI. A verified request may send a report to read settings; that does not authorize arbitrary reports or settings writes.
- **Keep device state separate from app state.** Keep the last verified device snapshot separate from unsaved edits and host preferences. Export a versioned JSON snapshot locally. Do not mirror undocumented MMPanel storage or imply that a browser preference or export has been saved to the keyboard.
- **Keep UI independent of report I/O.** `demo/` edits a typed preview profile (`demo/src/profile.ts`) independently of the static probe in `web/`. Arrow keys move focus; Enter or Space selects a key. Drafts, session presets, and checklist state are in memory only. **Export draft** downloads versioned JSON; it is an app draft, not an MMPanel file or a firmware payload. Reload restores the initial profile. See the feature matrix below.

  ```sh
  npm --prefix demo ci
  npm --prefix demo run dev
  ```

  Open <http://127.0.0.1:5173/> and select **Continue in test mode** to enter Studio without hardware. **Request HID permission** filters Chrome’s chooser to `2233:0061` and Consumer usage page `0x0c`. Studio enters **Device workspace** only when a returned device exposes a `0x0c/0x00` collection with 20-byte input and output reports, both using ID `0x04`. This is a descriptor match, not a settings session. The separate **Read M1 snapshot** action reuses an unambiguous existing grant (otherwise showing the chooser), opens the settings interface, runs the verified read prefix, shows 75 raw matrix records only after a complete response, and closes it. **Disconnect** aborts pending I/O; there is no automatic retry. The live per-key editor applies only the verified AP/RT record fields with fresh-state checking, ACK, full readback, and one restoration attempt on failure. A stock-labelled key map shows the live raw actuation value per key, a host-only profile library stores snapshots in this browser, and a Debug view lists the masked 20-byte transcript of the current session. It sends no firmware update, calibration-start or reset command. The controls below it remain an independent demo draft. Reload returns to onboarding. Build with `npm --prefix demo run build`; serve `demo/dist/` as a separate static site. Use HTTPS for deployment and localhost for development.
- **Do not port the Windows EXE to WebAssembly.** The WPF UI, SetupAPI, Windows HID bindings, and runtime bootstrap are host-specific. WebAssembly would still need browser host calls for WebHID permission and I/O; it cannot make a protected collection available. Revisit WASM only for an existing portable codec worth reusing or an independently measured CPU bottleneck. Firmware changes are separate from this browser design.

## Feature coverage

Public references: [MonstarGear product listing](https://www.monstargear.co.kr/1655/?idx=1198), [MonstarGear MMPanel notice](https://www.monstargear.co.kr/257/?bmode=view&idx=57926609), and [DPQP's SU68 review and specs](https://dpqp.jp/keyboard/everglide-su68). MMPanel 4.64 contains multiple board namespaces. The [static type declarations](MMPanel_STATIC_ANALYSIS.md#feature-declarations) identify application features, but do not establish which are reached through the matched J2W68 path on hardware. The following table describes only the separate illustrative draft controls, which do not write to the device. The verified live M1 AP/RT panel is described above.

| Feature | Evidence | Studio preview |
| --- | --- | --- |
| Actuation and rapid trigger | SU68 product/spec listings and [stock J2W68 slider and RT display conversions](MMPanel_STATIC_ANALYSIS.md#j2w68-magnetic-settings) | Per-key actuation, RT toggle, press and release sensitivity, and use for all keys. Edit millimeters with sliders or numeric fields. DPQP reports 0.005 mm and 0.05 mm for different modes. The preview uses 0.005–4.000 mm in 0.005 mm steps; its range and granularity are not firmware constraints. Export version 2 encodes these values in `actuationMm`, `pressMm`, and `releaseMm`. |
| LED | SU68 backlight and case lighting are documented; MMPanel declares multiple lighting views | Live keyboard visualization with effect, color, brightness, and animation speed. Effects are not asserted to match firmware options or zones. |
| Response speed | DPQP reports Beast/Eye modes and an 8 kHz polling specification | Choose a response mode locally. Balanced is a studio option; mode encodings and any configurable polling rates are unknown. |
| Key custom and Fn | MMPanel full-key, Fn, and media view-model declarations | Edit Base and Fn bindings, including media keys. Fn inheritance is a studio convention until verified. |
| Advanced functions | DPQP lists SOCD support; MonstarGear lists macro capability; MMPanel declares DKS and combo views | Draft one SOCD key pair, per-key DKS action slots, and macro steps. No playback or device writes. Combo handling and exact semantics are unverified. |
| Presets | MMPanel/SU68 device slot count, preset formats, and persistence are unverified | Built-in studio profiles, named session snapshots, and JSON draft export. |
| Calibration | MonstarGear's MMPanel notice explicitly calls for calibration after an initial firmware update | Manual key checklist only. No sensor data, calibration command, or firmware action. |

The visual design uses original CSS and system fonts. No VIA, vendor, or design-library assets are bundled.

## VIA reuse decision

Audited [`the-via/app` at `75a7275`](https://github.com/the-via/app/commit/75a7275fd4e13b20f6d646583c5b6cbac8a9e92d). The [keyboard canvas](https://github.com/the-via/app/blob/75a7275fd4e13b20f6d646583c5b6cbac8a9e92d/src/components/two-string/keyboard-canvas.tsx) is a reference for layout and selection. Do not import the app wholesale: its [device store](https://github.com/the-via/app/blob/75a7275fd4e13b20f6d646583c5b6cbac8a9e92d/src/store/devicesSlice.ts) and [keyboard API](https://github.com/the-via/app/blob/75a7275fd4e13b20f6d646583c5b6cbac8a9e92d/src/utils/keyboard-api.ts) assume VIA definitions and VIA command exchanges, including a protocol-version request. Those must not run against the SU68. The upstream build also generates VIA definitions; our app does not need that pipeline.

No source or assets were imported. Prefer an independent UI inspired by VIA for now. A later copied UI subset must be limited to presentation components, pinned with provenance, and reviewed for dependencies and asset rights. Distribution of copied or adapted [GPLv3-covered code](https://github.com/the-via/app/blob/75a7275fd4e13b20f6d646583c5b6cbac8a9e92d/LICENSE), including JavaScript bundles delivered to browsers, requires preserving notices and providing corresponding source under the license terms. A private repository alone does not address distribution.
