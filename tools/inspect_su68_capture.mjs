import { createReadStream } from 'node:fs';
import { inspectSu68Capture, maxCaptureBytes } from './inspect_su68_capture.ts';

try {
  const [path, ...rest] = process.argv.slice(2);
  if (!path || rest.length) throw new Error('Usage: node tools/inspect_su68_capture.mjs <capture.pcap|->');
  const chunks = [];
  let size = 0;
  for await (const chunk of path === '-' ? process.stdin : createReadStream(path)) {
    size += chunk.length;
    if (size > maxCaptureBytes) throw new RangeError('Capture exceeds 32 MiB');
    chunks.push(chunk);
  }
  console.log(JSON.stringify(inspectSu68Capture(Buffer.concat(chunks, size)), null, 2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
