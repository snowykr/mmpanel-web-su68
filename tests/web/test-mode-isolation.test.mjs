import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

// Continue in test mode renders DraftStudio (web/src/main.tsx), an illustrative
// draft with no keyboard behind it. Nothing it can reach may talk to the SU68:
// no module of the device library (protocol/), none of the live HID session or
// chooser modules, and no WebHID call of its own. Type-only imports count too,
// so a future runtime import cannot slip in beside one.
const root = path.resolve(import.meta.dirname, '..', '..');
const entry = path.join(root, 'web', 'src', 'DraftStudio.tsx');
const liveModules = [
  'DeviceStudio.tsx', 'hidIdentity.ts', 'liveCounterStrafe.ts', 'liveReadSession.ts', 'liveState.ts', 'useLiveRead.ts',
].map(name => path.join('web', 'src', name));

// Static `import … from`, `export … from`, side-effect `import '…'` and dynamic
// `import('…')`, with either quote style.
const specifiers = text => [
  ...text.matchAll(/(?:^|\n)\s*(?:import|export)\b[^'"`;]*?\bfrom\s*(['"])([^'"]+)\1/g),
  ...text.matchAll(/(?:^|\n)\s*import\s*(['"])([^'"]+)\1/g),
  ...text.matchAll(/\bimport\s*\(\s*(['"])([^'"]+)\1\s*\)/g),
].map(match => match[2]);

// Vite resolves extensionless specifiers to .ts/.tsx files or a folder index.
const resolveLocal = (from, spec) => {
  const base = path.resolve(path.dirname(from), spec);
  return [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts'), path.join(base, 'index.tsx')]
    .find(candidate => existsSync(candidate) && statSync(candidate).isFile()) ?? null;
};

function reachable() {
  const files = new Map();
  const pending = [entry];
  while (pending.length) {
    const file = pending.pop();
    if (files.has(file)) continue;
    const text = readFileSync(file, 'utf8');
    files.set(file, text);
    for (const spec of specifiers(text)) {
      if (!spec.startsWith('.')) continue; // packages: react, react-dom
      const target = resolveLocal(file, spec);
      assert.ok(target, `${path.relative(root, file)} imports ${spec}, which does not resolve`);
      if (/\.tsx?$/.test(target)) pending.push(target);
    }
  }
  return files;
}

test('test mode (DraftStudio) never reaches protocol/, the live HID session modules or WebHID', () => {
  const main = readFileSync(path.join(root, 'web', 'src', 'main.tsx'), 'utf8');
  assert.match(main, /mode === 'test' \? <DraftStudio \/> :/, 'main.tsx renders DraftStudio for test mode');
  const files = reachable();
  const reached = [...files.keys()].map(file => path.relative(root, file));
  assert.ok(reached.includes(path.join('web', 'src', 'Shell.tsx')), `the walk follows imports: ${reached.join(', ')}`);
  for (const file of reached) {
    assert.ok(file.startsWith(`web${path.sep}src${path.sep}`), `test mode reaches ${file}`);
    assert.ok(!liveModules.includes(file), `test mode reaches the live module ${file}`);
  }
  for (const [file, text] of files) {
    assert.doesNotMatch(text, /navigator\s*(?:as\b[^)]*\))?\s*\.\s*hid\b|\.(?:requestDevice|getDevices|sendReport|sendFeatureReport)\s*\(/,
      `${path.relative(root, file)} touches WebHID`);
  }
});
