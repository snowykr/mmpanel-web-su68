# USB/HID and WebHID Inventory

## Physical observations

On 2026-11-20, macOS identified **SU68** (USB manufacturer string **M.M Studio**) as `2233:0061`, with USB device release `bcdDevice=0x0100`. This release field is not proof of the MMPanel firmware version. macOS also exposed a keyboard input service for the SU68. The simultaneously connected VENOM87HE was a separate device (`534b:4200`).

`hidutil list` and the IOService USB-interface ancestry in `ioreg -a -l -p IOService -w 0` associate these report descriptors with the connected SU68:

| USB interface | Top-level usage page / usage | Input reports | Output reports | Descriptor bytes |
| --- | --- | --- | --- | ---: |
| 0 | Generic Desktop / Mouse (`0x01/0x02`), Consumer / Consumer Control (`0x0c/0x01`) | `0x02`: 6 B; `0x03`: 2 B | — | 127 |
| 1 | Generic Desktop / Keyboard (`0x01/0x06`) | `0x01`: 15 B | `0x01`: 1 B | 57 |
| 2 | Consumer / Undefined (`0x0c/0x00`) | `0x04`: 20 B | `0x04`: 20 B | 29 |
| 3 | Consumer / Undefined (`0x0c/0x00`) | `0x05`: 20 B | `0x05`: 20 B | 29 |

Lengths are descriptor-declared payload bytes excluding the one-byte Report ID. No feature reports were declared. The descriptors do not establish what interfaces 2 and 3 do. Later captures and live tests verify interface 2 for settings; the role of interface 3 remains unverified. These results describe the connected sample, not every hardware revision.

## Windows observations

Windows 11 Pro build 26200 enumerated `2233:0061` as a USB composite device. All ten related PnP nodes returned `OK`; five active HID collection paths belonged to USB interfaces `MI_00` through `MI_03`. `HidD_GetPreparsedData` and `HidP_GetCaps` returned the following lengths:

| USB interface | Windows collection | Usage page / usage | Input bytes | Output bytes | Feature bytes |
| --- | --- | --- | ---: | ---: | ---: |
| `MI_00` | `Col01` | `0x01/0x02` | 7 | 0 | 0 |
| `MI_00` | `Col02` | `0x0c/0x01` | 3 | 0 | 0 |
| `MI_01` | — | `0x01/0x06` | 16 | 2 | 0 |
| `MI_02` | — | `0x0c/0x00` | 21 | 21 | 0 |
| `MI_03` | — | `0x0c/0x00` | 21 | 21 | 0 |

[Windows `HIDP_CAPS` lengths](https://learn.microsoft.com/en-us/windows-hardware/drivers/ddi/hidpi/ns-hidpi-_hidp_caps) include the Report ID byte when a report is present. `HidP_GetValueCaps` independently confirmed input and output IDs `0x04` on `MI_02` and `0x05` on `MI_03`: a 21-byte Windows buffer corresponds to the 20-byte payload described above. Queries used handles with zero desired access and only parsed Windows HID metadata. MMPanel was not running, and no report I/O was attempted.

### Wired interrupt schedule

Windows reported negotiated `UsbHighSpeed` (`Speed=2`) for the device at root-hub port 3, USB address 2, configuration 1. The [hub connection query](https://learn.microsoft.com/en-us/windows-hardware/drivers/ddi/usbioctl/ns-usbioctl-_usb_node_connection_information_ex) opened the PnP-reported parent hub with zero desired access, used only `IOCTL_USB_GET_NODE_CONNECTION_INFORMATION_EX`, and matched `2233:0061` in the returned device descriptor. It returned seven open interrupt pipes, all with `bInterval=1`. The keyboard IN endpoint `0x82` has maximum packet size 16. The local JSON record `artifacts/mmpanel/su68-hub-connection.json` has SHA-256 `8699873ceed1108fc3480d0a1c558108a484a9bc9a1a78bdfa08f81433fe1167`.

Independently, Windows TShark reports the same intervals and maximum sizes for endpoints `0x81/82/02/83/03/84/04` in configuration descriptors at frames 10 and 3048 of `e10-root2-alternate-hid.pcap`; device descriptors at 8 and 3044 match the VID/PID and `bcdUSB=0x0200`. `bcdUSB` alone does not show negotiated speed. Under the [Windows high-speed interrupt interval mapping](https://learn.microsoft.com/en-us/windows-hardware/drivers/ddi/usbspec/ns-usbspec-_usb_endpoint_descriptor#members), `bInterval=1` is one 125 µs microframe, or up to 8,000 service opportunities per second. This is a descriptor-derived wired USB schedule, not a measurement of 8,000 keyboard reports per second, switch scan rate, physical latency, or FPS Enhance effect. The wireless AirRate field is separate. No HID collection was opened and no device setting was sent.

**Report spacing on the wire (2026-11-23).** Across 645 keyboard reports (endpoint `0x82`, 16-byte NKRO) in the operator captures of that day (`claude-phys-*`, `claude-coord-*`, `claude-fn-save-*`, Studio macro rounds), the shortest gaps were 121, 238, 245, 256, 348 and 368 µs, all inside the firmware-generated Combo replacement in `claude-phys-combo-20261123t045306z` (SHA-256 prefix `6d76dabe0d395855`), where the keyboard releases the trigger keys and presses the command key in consecutive reports. A 121 µs gap is one high-speed microframe: when the firmware has several reports queued, the host does collect them in consecutive 125 µs microframes, so the 8 kHz schedule is real on this link, not only declared. Human key transitions were never closer than about 1 ms, and firmware macro steps are about 10.7 ms apart. This still does not measure the switch scan rate or the press-to-report latency, which need an external stimulus.

## Verified interface traffic on the wire

The [enumeration trace](WINDOWS_CAPTURE.md) maps interfaces to endpoints. A
separate whole-root-hub USBPcap capture on 2026-11-21 (firmware 1.5.7, one A/S/D
press sequence at three travel depths) shows the traffic below.
`tools/inspect_keypress_capture.mjs` accepts classic USBPcap `.pcap`; when the
capture has no SU68 descriptor, use `SU68_BUS` and `SU68_ADDRESS` only after
independently confirming the bus and address for that connection.

| Endpoint | Direction | Report | Observed payload |
| --- | --- | --- | --- |
| `0x82` | IN | `0x01` | 16 bytes, one bit set per pressed key, every other byte zero |
| `0x81`, `0x83`, `0x84` | IN | — | only zero-length completions during the press sequence |
| `0x03` | OUT | `0x04` | stock settings traffic: 1-byte Report ID followed by 20 masked bytes |
| `0x80`/`0x00` | control | — | descriptor and feature requests; this does not establish a Feature report for `MI_02` or `MI_03` |

The keyboard report is a binary bitmap, not an analog reading. The 57-byte MI_01 report descriptor (request/reply 3079/3080 in `e10-root2-alternate-hid.pcap`, descriptor SHA-256 `eb1a9339f256077e100f62e900f3b5efcf1286ff46102db647e5aca18c70c74f`) defines Report ID `0x01`, an eight-bit modifier bitmap, then 112 bits for keyboard usages `0x04`–`0x73` in ascending order. For example, `A` and `C` are byte 2 bits `0x01` and `0x04`; number-row `5` is byte 5 bit `0x40`, counting the Report ID at byte 0.

The same capture contains the raw `MI_02` and `MI_03` HID report descriptors at frames 3086 and 3092. The immediately preceding requests address interface indices 2 and 3, respectively. Both replies are 29 bytes and differ only at zero-based offset 7, the Report ID value (`04` versus `05`). They declare identical Consumer-page usages `0x01`–`0x08`, 20 eight-bit values in each direction, and no Feature item. Descriptor SHA-256: `78560dba89eb97620a69d3cc0abc1605f0564219ec2785428ad216d4c7492bb4` (ID `04`), `706506d7b74fe76d13551c8b0c20a53a34beeb84e86ce714cdda6e90a3f508c4` (ID `05`). This establishes descriptor equivalence apart from the ID, not protocol equivalence; do not replay Report `04` traffic on Report `05`.

Use the opt-in `inspectSu68KeyboardReports(bytes, usages)` export from `tools/inspect_su68_capture.ts` to compare frame order and microsecond PCAP timestamps for explicitly named usages. It requires a matched device descriptor and exact successful, untruncated `0x82` input completions, omits empty polls, and records other active keys only as a boolean. Its output describes sampled device state; duplicate identical reports are not up/down transitions. The default settings inspector does not expose keyboard content.

A physical arrow-key control on firmware 1.5.7, with MMPanel closed and no settings reports, captured Left (`0x50`), Up (`0x52`), Down (`0x51`) and Right (`0x4f`) on `MI_01` in that order. Frames 7/9, 11/13, 15/17 and 19/21 are the four press/release pairs in `su68-arrow-readonly-20261122T181945133Z/trace.pcap` (SHA-256 `fa250f5d9d3f8ea3aec656054e04e6636b9b45eeb75b6344443ae89ea384f6f4`). No other key was active in these reports and there were no `MI_03` interrupt records. This establishes digital usages on the SU68 itself, not magnetic row/column coordinates or the source of an earlier keystroke on another keyboard.

Frames captured
while keys were held part-way down alternate between one bit set and all zeros:

```
01 00 00 04 00 00 00 00 00 00 00 00 00 00 00 00      a key on byte 3 (bit 0x04)
01 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00      released
01 00 08 00 00 00 00 00 00 00 00 00 00 00 00 00      a key on byte 2 (bit 0x08)
01 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00      released
01 00 01 00 00 00 00 00 00 00 00 00 00 00 00 00      a third key (byte 2, bit 0x01)
```

No captured keyboard report carried an intermediate value, and neither
vendor collection returned nonempty input during those presses. No analog
travel stream was observed for this sequence on firmware 1.5.7. This gives
Studio no verified source for a live depth view, but does not rule out other
modes, host requests, or revisions. The keyboard collection was absent from
the recorded WebHID chooser result below; the bitmap was observed by USBPcap,
not by this WebHID client.

The [later SU68-only A/S/D and overlap trial](PROTOCOL.md#the-counter-strafe-modes-are-bare-selector-frames) contained 14 successful `0x82` input reports and no interrupt traffic at all on either vendor endpoint pair. This narrows the passive wired observation; it still does not establish what Report `0x05` does.

A separate offline scan checked both vendor endpoint pairs after each matched normal-mode device descriptor in six attributed USBPcap captures. It counted complete, data-bearing interrupt OUT submissions and IN completions at the SU68 bus/address; zero-length completions and control transfers are excluded.

| Capture | `MI_02` OUT / IN (`0x03` / `0x83`) | `MI_03` OUT / IN (`0x04` / `0x84`) |
| --- | ---: | ---: |
| `prog-current-baseline.pcap` | 1258 / 1254 | 0 / 0 |
| `settings-stock-navigation.pcap` | 185 / 167 | 0 / 0 |
| `fps-speed-stock-drag.pcap` | 206 / 186 | 0 / 0 |
| `zones-stock-matrix.pcap` | 217 / 167 | 0 / 0 |
| `m1-rt-threshold-studio-roundtrip.pcap` | 4205 / 4003 | 0 / 0 |
| `m3-space-rt-navigation.pcap` | 740 / 698 | 0 / 0 |

This extends the absence of observed `MI_03` data to these specific stock settings, lighting, layer-navigation and Studio read/write intervals. None is a monitor-mode or `MI_03` command test. The interface remains unidentified; the single request sent to it later is described below.

A wider offline audit of 143 SHA-256-distinct captures found 129 with an unambiguous normal-mode descriptor. Exactly one had any interrupt record on the alternate endpoints after that descriptor: `e10-root2-alternate-hid.pcap` (SHA-256 `79f8b67282f36449e82acfbc23a028545d16d7515c16121951f8e86623fb1c4f`). Its `0x84` completions at frames 3019/3025 have status `0xc0000011`/`0xc0010000` and zero payload; submissions at 3093/3094 are zero-length. The interface-3 control setups in the same trace are `SET_IDLE` and `GET_DESCRIPTOR`, not HID Report data transfers. No attributable `0x04` interrupt records, nonempty `0x84` completions, or interface-3 `GET_REPORT`/`SET_REPORT` setup packets were found. The strict capture inspector reports this metadata as `alternateHidInterrupts`, without decoding a report payload. These are capture observations only. An empty endpoint list does not prove the host opened the interface or enabled polling.

With MMPanel closed, a separate Windows trial opened exactly one `2233:0061` `MI_03` collection with `GENERIC_READ`, an overlapped handle and a 21-byte `FileStream.ReadAsync`; no writer or feature report was used. The native read was pending from `17:53:51.9030914Z` until cancellation at `17:54:28.5023251Z`, with zero data reports in 36.599 s. During that window, the operator slowly pressed and released A, then tapped D. USBPcap independently recorded their four successful `MI_01` states at frames 7/9/11/13, with no interrupt activity on `0x04` or `0x84`. The capture is `su68-overlap-mi03-physical-read-20261122T175347576Z/trace.pcap` (SHA-256 `35579993d38bb8b447e2df7196cf3615a61514e1aad8c2489cc928db9b13aa10`); `native-reader.json` records settled cancellation. This rules out an unsolicited Report `0x05` stream for the measured presses on this fixture, including with a host read pending. It does not test a request-driven, wireless or otherwise different mode.

A later native request test sent one report to `MI_03`: the `DEV_INFO` query (logical `10`, the same read-only request that `MI_02` answers with the firmware version) with Report ID `0x05` and the `MI_02` output mask. The 21-byte submission to endpoint `0x04` is frame 20289, with a status-zero completion at 20290; no `0x84` interrupt record follows. No input arrived on `MI_03` within 1.5 s, and the complete settings snapshot before and after (`DEV_INIT`, three magnetic banks, ten pages) was identical. The capture is `captures/readback-preflight/claude-h-misc-20261122t192832z/trace.pcap` (SHA-256 prefix `244ce6e78a451d20`). This shows that `MI_03` does not answer the `MI_02` version query in that framing. It does not rule out a different mask, opcode or mode; no other report was sent to `MI_03`.

## Browser observations

On 2026-11-20, the user selected `SU68` in the WebHID chooser in Ego Browser (Chromium 156, as reported by its user agent) on macOS. The localhost metadata probe (the former `web/` page, since removed) received three `HIDDevice` objects with VID/PID `2233:0061`; `navigator.hid.getDevices()` independently confirmed their metadata after the grant.

- Both `0x0c/0x00` collections were exposed: one with Report `0x04`, the other with Report `0x05`. Both reports described 160 bits (20 bytes) of payload in each direction, matching USB interfaces 2 and 3.
- The third object exposed Reports `0x02` and `0x03`, matching the mouse and consumer-control interface. No keyboard collection or Report `0x01` was present in the returned objects.
- All three objects reported `opened: false`. The probe did not open a device or exchange any reports. This chooser-only observation did not establish report I/O or the roles of the two collections.

## With an SU68 connected

1. Keep MMPanel closed. Run the commands below before connecting the SU68, then connect it over USB and run them again with `out=artifacts/usb/after`. Compare manufacturer, product, VID/PID, USB location, and interface number. Keep any OS-exposed report descriptor local.

   ```sh
   out=artifacts/usb/before
   mkdir -p "$out"
   system_profiler SPUSBDataType > "$out/system_profiler.txt"
   ioreg -p IOUSB -l -w0 > "$out/ioreg_usb.txt"
   ioreg -r -c IOHIDDevice -l -w0 > "$out/ioreg_hid.txt"
   hidutil list > "$out/hidutil.txt"
   ```

2. This step used the metadata-only WebHID probe, the former `web/` page served from the repository root with `python3 -m http.server 8000 --bind 127.0.0.1 --directory web` and opened at <http://127.0.0.1:8000/> in desktop Chrome. It was removed when `web/` became SU68 Studio; to repeat the step, restore `web/index.html` and `web/probe.mjs` from the Git history before the su68-driver layout change. Studio's own chooser is filtered to `2233:0061` and usage page `0x0c`, so it does not list the other collections. Click the device selection button. Select only a positively identified SU68; otherwise, cancel.
3. Compare VID/PID, usage page and usage, report direction, and report IDs per collection with the OS inventory. Matching names or VID/PID do not establish that interfaces are the same. Remove serial numbers and host paths before sharing. The probe does not show the raw report descriptor or USB interface number.

The [MMPanel 4.64 device routing](MMPanel_STATIC_ANALYSIS.md#su68-device-routing) matches `2233:0061` on `MI_02` to ordinary J2W68 settings. In the [complete 5.4.1.0 product table](MMPanel_STATIC_ANALYSIS.md#recovered-5410-bodies-and-j2w68-transport), all explicit `MI_03` / Report `0x05` rows target different PIDs. The bundled key tester follows a Windows key-event hook, not an SU68-specific analog input path. None of those host observations identifies this SU68's `MI_03`.

**Subsequent verification:** on the firmware 1.5.7 sample, Windows Ego WebHID opened `MI_02`, [read M1, M2 and M3](PROTOCOL.md#bank-reading-and-device-information), and [applied and restored per-key AP/RT settings on M1](PROTOCOL.md#edit-acknowledgement-and-integrated-ui-verification). These were separate from the macOS chooser observation. The role of `MI_03` and behavior on other hardware revisions remain unverified. An empty result cannot distinguish disconnection, cancellation, or browser filtering. Chooser visibility alone does not establish that `open()` or report I/O will work.
