import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

// The device library must stay usable without the app: protocol/ imports only
// itself, and the app reaches device code only through protocol/, never the
// offline analysis scripts in tools/.
const root = path.resolve(import.meta.dirname, '..', '..');
// Static `import … from`, `export … from`, side-effect `import '…'` and dynamic
// `import('…')`, with either quote style.
const specifiers = file => {
  const text = readFileSync(file, 'utf8');
  return [
    ...text.matchAll(/(?:^|\n)\s*(?:import|export)\b[^'"`;]*?\bfrom\s*(['"])([^'"]+)\1/g),
    ...text.matchAll(/(?:^|\n)\s*import\s*(['"])([^'"]+)\1/g),
    ...text.matchAll(/\bimport\s*\(\s*(['"])([^'"]+)\1\s*\)/g),
  ].map(m => m[2]);
};
const sources = dir => readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile() && /\.tsx?$/.test(entry.name))
  .map(entry => path.join(entry.parentPath, entry.name));

test('protocol/ imports only its own modules', () => {
  const files = sources(path.join(root, 'protocol'));
  assert.ok(files.length > 0);
  for (const file of files) {
    for (const spec of specifiers(file)) {
      assert.match(spec, /^\.\/[\w.-]+\.ts$/, `${path.relative(root, file)} imports ${spec}`);
      assert.ok(existsSync(path.resolve(path.dirname(file), spec)), `${path.relative(root, file)}: ${spec} does not exist`);
    }
  }
});

test('web/src reaches device code through protocol/ only, never tools/', () => {
  const files = sources(path.join(root, 'web', 'src'));
  assert.ok(files.length > 0);
  for (const file of files) {
    for (const spec of specifiers(file).filter(s => s.startsWith('.'))) {
      const target = path.relative(root, path.resolve(path.dirname(file), spec));
      assert.ok(target.startsWith(`web${path.sep}src${path.sep}`) || target.startsWith(`protocol${path.sep}`),
        `${path.relative(root, file)} imports ${target}`);
    }
  }
});
