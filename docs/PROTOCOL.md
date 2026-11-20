# SU68 Configuration Protocol

**No commands have been verified on the device.** API declarations from [static analysis](MMPanel_STATIC_ANALYSIS.md) do not establish report direction, IDs, lengths, opcodes, response formats, units, or persistence. Do not reuse values from VIA, the SU64, or other MMPanel models.

Record verified findings in this order:

1. **Device matching:** Record VID/PID, USB interface, usage page and usage for the target collection, and report IDs and directions. Record OS inventory and Chrome visibility separately.
2. **Read commands:** Record the capture hash and frame numbers, device and firmware revisions, transfer type, report ID, whether the ID byte is included, payload length, request/response pairing, and evidence that the command is read-only. Compare repeated captures and values shown by MMPanel. Leave unverified bytes and units unspecified.
3. **Browser verification:** Match only verified devices and implement `connect`, `disconnect`, `getDeviceInfo`, and `readConfig`. Allow only verified reads; do not add a raw hex editor or arbitrary report transmission. Test pure decoders with sanitized real responses, including wrong IDs, invalid lengths, and truncated responses. Display actual device responses and export JSON locally only.

The current `web/` probe only supports device selection and metadata display. It does not read settings or firmware versions.
