# USB/HID and WebHID Inventory

## Observations

- On macOS, the initial `ioreg -p IOUSB -w0` listed only USB host controllers. USB-filtered `hidutil list` showed only Apple Keyboard Backlight. No SU68 was detected.
- In a separate headless Chrome `157.0.8103.79` profile, the probe page and module loaded at `http://127.0.0.1`, and the device selection button became enabled. This confirms WebHID API availability on localhost; the actual chooser was not opened.
- `node --test tests/probe.test.mjs` passed. The tests check that only metadata is accessed on a mock device and that an empty result is distinct from a permission error. No physical device reports were sent or received.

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

**Unverified:** SU68 VID/PID, interfaces, descriptor, report IDs and lengths, chooser visibility, protected usages and reports, and actual report access. An empty result cannot distinguish disconnection, cancellation, or browser filtering. Chooser visibility alone does not establish that `open()` or report I/O will work.
