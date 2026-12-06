import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { importSpecifiers } from '../support/import-specifiers.mjs';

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

// Vite's default resolve.extensions, tried for extensionless specifiers and
// folder indexes. Every executable module format among them is walked; any
// other local target must be a plain asset, and any bare specifier one of the
// app's packages, so a new kind of import fails the test instead of being skipped.
const extensions = ['.mjs', '.js', '.mts', '.ts', '.jsx', '.tsx', '.json'];
const executable = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const asset = /\.(?:css|json|svg|png|jpe?g|gif|webp|ico|woff2?)$/;
const packages = /^(?:react|react-dom)(?:\/|$)/;
const resolveLocal = (from, spec) => {
  const base = path.resolve(path.dirname(from), spec);
  return [base, ...extensions.map(ext => `${base}${ext}`), ...extensions.map(ext => path.join(base, `index${ext}`))]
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
    for (const spec of importSpecifiers(text)) {
      if (!spec.startsWith('.')) {
        assert.match(spec, packages, `${path.relative(root, file)} imports ${spec}, which is neither relative nor an app package`);
        continue;
      }
      const target = resolveLocal(file, spec);
      assert.ok(target, `${path.relative(root, file)} imports ${spec}, which does not resolve`);
      if (executable.test(target)) pending.push(target);
      else assert.match(target, asset, `${path.relative(root, file)} imports ${spec}, which is neither a module nor an asset`);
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
