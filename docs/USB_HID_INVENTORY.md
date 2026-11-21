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

Lengths are descriptor-declared payload bytes excluding the one-byte Report ID. No feature reports were declared. Interfaces 2 and 3 are candidates for configuration traffic; their purpose and protocol are not established by the descriptor. These results describe the connected sample, not every hardware revision.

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

## Verified interface traffic on the wire

A USBPcap capture of the whole root hub on 2026-11-21 (firmware 1.5.7, one A/S/D
press sequence at three travel depths) maps the interfaces to their endpoints and
shows what each one actually sends. `tools/inspect_keypress_capture.mjs` reads
such a capture; it needs `SU68_BUS`/`SU68_ADDRESS` when the capture started after
enumeration and therefore carries no device descriptor.

| Endpoint | Direction | Report | Observed payload |
| --- | --- | --- | --- |
| `0x82` | IN | `0x01` | 16 bytes, one bit set per pressed key, every other byte zero |
| `0x81`, `0x83`, `0x84` | IN | — | only zero-length completions; no data during the press sequence |
| `0x03` | OUT | masked 20-byte frames | the stock client's settings writes (`04 <var> <payload>`) |
| `0x80`/`0x00` | control | — | descriptor and feature requests |

The keyboard report is a binary bitmap, not an analog reading. Frames captured
while keys were held part-way down alternate between one bit set and all zeros:

```
01 00 00 04 00 00 00 00 00 00 00 00 00 00 00 00      a key on byte 3 (bit 0x04)
01 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00      released
01 00 08 00 00 00 00 00 00 00 00 00 00 00 00 00      a key on byte 2 (bit 0x08)
01 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00      released
01 00 01 00 00 00 00 00 00 00 00 00 00 00 00 00      a third key (byte 2, bit 0x01)
```

No byte carried an intermediate value, and the two vendor collections stayed
silent for the whole sequence. The device therefore does not stream per-key
travel depth, so a Venom-style live depth view has no data source here. Windows
also owns this collection exclusively, so a WebHID client cannot read it even as
a bitmap; the capture above is the only way to observe it.

## Browser observations

On 2026-11-20, the user selected `SU68` in the WebHID chooser in Ego Browser (Chromium 156, as reported by its user agent) on macOS. The localhost probe received three `HIDDevice` objects with VID/PID `2233:0061`; `navigator.hid.getDevices()` independently confirmed their metadata after the grant.

- Both `0x0c/0x00` collections were exposed: one with Report `0x04`, the other with Report `0x05`. Both reports described 160 bits (20 bytes) of payload in each direction, matching USB interfaces 2 and 3.
- The third object exposed Reports `0x02` and `0x03`, matching the mouse and consumer-control interface. No keyboard collection or Report `0x01` was present in the returned objects.
- All three objects reported `opened: false`. The probe did not open a device or exchange any reports. Exposed report metadata does not establish that report I/O works or that either report carries settings.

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

2. From the repository root, run `python3 -m http.server 8000 --bind 127.0.0.1 --directory web` and open <http://127.0.0.1:8000/> in desktop Chrome. Click the device selection button. Select only a positively identified SU68; otherwise, cancel.
3. Compare VID/PID, usage page and usage, report direction, and report IDs per collection with the OS inventory. Matching names or VID/PID do not establish that interfaces are the same. Remove serial numbers and host paths before sharing. The probe does not show the raw report descriptor or USB interface number.

Separately, [MMPanel 4.64 static analysis](MMPanel_STATIC_ANALYSIS.md#su68-device-routing) matches `2233:0061` on `MI_02` to the regular J2W68 handler. This does not change the scope of the observations above.

**Subsequent verification:** real Windows Ego WebHID opens `MI_02`, reads all M1 records, and applies/restores per-key AP/RT settings as documented in [the protocol evidence](PROTOCOL.md#edit-acknowledgement-and-integrated-ui-verification). The role of `MI_03` and behavior on other hardware revisions remain unverified. An empty result cannot distinguish disconnection, cancellation, or browser filtering. Chooser visibility alone does not establish that `open()` or report I/O will work.
