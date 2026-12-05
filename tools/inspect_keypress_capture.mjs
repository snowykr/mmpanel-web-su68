#!/usr/bin/env node
// Read-only analysis of a USBPcap capture taken while keys were pressed.
// It identifies the SU68 by its device descriptor, then reports every endpoint
// the device used with frame counts and distinct payloads. A keyboard interface
// shows a handful of states; an analog depth stream would show many distinct
// payloads whose bytes track how far the key travelled.
//
// Usage: node tools/inspect_keypress_capture.mjs <capture.pcap> [maxDistinct]
// Set SU68_BUS and SU68_ADDRESS when the capture started after enumeration and
// therefore has no device descriptor to identify the keyboard with.
import { readFileSync } from 'node:fs';
import { decodeJ2w68Input, decodeJ2w68Output } from '../protocol/decode_j2w68.ts';

const path = process.argv[2];
const maxDistinct = Number(process.argv[3] ?? 24);
if (!path) throw new Error('Usage: node tools/inspect_keypress_capture.mjs <capture.pcap> [maxDistinct]');

const bytes = readFileSync(path);
const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
if (view.getUint32(0, true) !== 0xa1b2c3d4) throw new RangeError('Not a little-endian pcap file');
if (view.getUint16(4, true) !== 2 || view.getUint16(6, true) !== 4 || view.getUint32(20, true) !== 249) {
  throw new RangeError('Expected a little-endian USBPcap pcap v2.4 (link type 249)');
}

// A capture can contain records whose lengths do not line up (USBPcap writes
// truncated payloads when -s is smaller than the transfer). Every candidate
// header is validated, and a rejected one advances a single byte so the scan
// resynchronises instead of misreading the rest of the file.
function* packets() {
  let frame = 0;
  let resync = 0;
  for (let cursor = 24; cursor + 16 <= bytes.length;) {
    const retained = view.getUint32(cursor + 8, true);
    const original = view.getUint32(cursor + 12, true);
    const start = cursor + 16;
    const plausible = retained >= 27 && retained <= original && start + retained <= bytes.length;
    const headerLength = plausible ? view.getUint16(start, true) : 0;
    const dataLength = plausible ? view.getUint32(start + 23, true) : 0;
    const transfer = plausible ? bytes[start + 22] : 255;
    // Isochronous packets carry an array of packet descriptors, so their header
    // is longer than 28 bytes; they are recorded but never interpreted here.
    const valid = plausible && headerLength >= 27 && headerLength <= 4096
      && transfer <= 4 && dataLength <= 65535 && headerLength + dataLength === original;
    if (!valid) { resync++; cursor++; continue; }
    cursor = start + retained;
    yield {
      frame: ++frame,
      status: view.getUint32(start + 10, true),
      completion: (bytes[start + 16] & 1) !== 0,
      bus: view.getUint16(start + 17, true),
      address: view.getUint16(start + 19, true),
      endpoint: bytes[start + 21],
      transfer,
      stage: headerLength >= 28 ? bytes[start + 27] : null,
      isochronousHeader: headerLength > 28,
      truncated: retained !== original,
      payload: bytes.subarray(start + headerLength, start + headerLength + dataLength),
    };
  }
  if (resync) console.log(`(resynchronised over ${resync} bytes)`);
}

const devices = new Map();
const all = [];
for (const packet of packets()) {
  all.push(packet);
  if (packet.transfer !== 2 || (packet.endpoint & 0x7f) !== 0 || packet.truncated) continue;
  // A device descriptor response is 18 bytes starting with 12 01 whether or not
  // the record carries the control stage byte (USBPcap omits it for 27-byte
  // headers), so the payload is what identifies the device.
  if (packet.completion) {
    const key = `${packet.bus}:${packet.address}`;
    const data = packet.payload;
    if (data.length >= 18 && data[0] === 0x12 && data[1] === 0x01) {
      devices.set(key, {
        bus: packet.bus,
        address: packet.address,
        vid: data[8] | (data[9] << 8),
        pid: data[10] | (data[11] << 8),
        frame: packet.frame,
      });
    }
  }
}

const found = [...devices.values()].filter(device => device.vid === 0x2233 && device.pid === 0x0061);
console.log(`devices=${devices.size} su68=${found.length}`);
for (const device of devices.values()) {
  console.log(`  bus=${device.bus} address=${device.address} vid=${device.vid.toString(16)} pid=${device.pid.toString(16)} firstFrame=${device.frame}`);
}
// `-A` captures devices that were already enumerated, so the SU68 may have no
// descriptor frames; fall back to an address override or to listing everything.
const override = Number(process.env.SU68_ADDRESS ?? '');
const target = found[0] ?? (Number.isFinite(override) && override > 0 ? { bus: target_bus(), address: override } : null);
function target_bus() { return Number(process.env.SU68_BUS ?? '0'); }
if (!target) {
  const summary = new Map();
  for (const packet of all) {
    if (packet.truncated || packet.transfer === 2 || packet.isochronousHeader) continue;
    const key = `bus=${packet.bus} addr=${packet.address} ep=0x${packet.endpoint.toString(16)}`;
    const row = summary.get(key) ?? { count: 0, distinct: new Set(), sample: '' };
    row.count++;
    const hex = Buffer.from(packet.payload).toString('hex');
    if (row.distinct.size < 200) row.distinct.add(hex);
    row.sample = hex;
    summary.set(key, row);
  }
  console.log('\nNo SU68 descriptor in this capture; set SU68_ADDRESS and SU68_BUS to select it.');
  for (const [key, row] of [...summary].sort((a, b) => b[1].count - a[1].count)) {
    console.log(`${key} frames=${row.count} distinct=${row.distinct.size} last=${row.sample}`);
  }
  process.exit(0);
}

// --frames prints every interrupt frame in capture order, which is what a
// settings-session analysis needs: the OUT frames carry the command and record
// payloads, and their order is the transaction.
if (process.argv.includes('--frames')) {
  let printed = 0;
  for (const packet of all) {
    if (packet.bus !== target.bus || packet.address !== target.address) continue;
    if (packet.transfer !== 1 || packet.truncated) continue;
    const hex = Buffer.from(packet.payload).toString('hex');
    if (!hex) continue;
    let detail = hex;
    // A settings report is the report ID followed by twenty masked bytes; the
    // decoder is the same one the client sends with, so the printed bytes are
    // the logical frame the firmware acts on.
    if (process.argv.includes('--decode') && packet.payload[0] === 0x04 && packet.payload.length === 21) {
      const wire = new DataView(packet.payload.buffer, packet.payload.byteOffset + 1, 20);
      const logical = (packet.endpoint & 0x80) ? decodeJ2w68Input(0x04, wire) : decodeJ2w68Output(0x04, wire);
      detail = hex + ' -> ' + Buffer.from(logical).toString('hex');
    }
    console.log(`${packet.frame} ${packet.endpoint & 0x80 ? 'in ' : 'out'} ep0x${packet.endpoint.toString(16)} ${detail}`);
    const limit = Number(process.env.FRAME_LIMIT ?? 4000);
    if (++printed >= limit) { console.log(`(stopped after ${limit} frames; raise FRAME_LIMIT)`); break; }
  }
  process.exit(0);
}

const channels = new Map();
for (const packet of all) {
  if (packet.bus !== target.bus || packet.address !== target.address) continue;
  if (packet.truncated) continue;
  const key = `${packet.transfer === 1 ? 'interrupt' : packet.transfer === 2 ? 'control' : packet.transfer === 3 ? 'bulk' : 'other'}:ep0x${packet.endpoint.toString(16)}`;
  let channel = channels.get(key);
  if (!channel) {
    channel = { key, count: 0, first: null, last: null, distinct: new Map(), tail: [] };
    channels.set(key, channel);
  }
  channel.count++;
  channel.last = packet.frame;
  if (channel.first === null) channel.first = packet.frame;
  const hex = Buffer.from(packet.payload).toString('hex');
  channel.distinct.set(hex, (channel.distinct.get(hex) ?? 0) + 1);
  channel.tail.push(`${packet.frame}:${hex}`);
  if (channel.tail.length > 12) channel.tail.shift();
}

console.log(`\nSU68 bus=${target.bus} address=${target.address} packets=${[...channels.values()].reduce((sum, c) => sum + c.count, 0)}`);
for (const [key, channel] of [...channels].sort((a, b) => b[1].count - a[1].count)) {
  console.log(`\n${key} frames=${channel.count} distinct=${channel.distinct.size} span=${channel.first}..${channel.last}`);
  if (key.startsWith('control')) continue;
  const rows = [...channel.distinct.entries()].sort((a, b) => b[1] - a[1]).slice(0, maxDistinct);
  for (const [hex, count] of rows) console.log(`  x${count} ${hex}`);
  if (channel.distinct.size > rows.length) console.log(`  … ${channel.distinct.size - rows.length} more distinct payloads`);
  console.log(`  last frames: ${channel.tail.join(' ')}`);
}
