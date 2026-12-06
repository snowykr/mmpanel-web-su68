import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { importSpecifiers as specifiersOf } from '../support/import-specifiers.mjs';

// The device library must stay usable without the app: protocol/ imports only
// itself, and the app reaches device code only through protocol/, never the
// offline analysis scripts in tools/.
const root = path.resolve(import.meta.dirname, '..', '..');
const specifiers = file => specifiersOf(readFileSync(file, 'utf8'));
const sources = dir => readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile() && /\.(?:[cm]?[jt]s|[jt]sx)$/.test(entry.name))
  .map(entry => path.join(entry.parentPath, entry.name));

test('the specifier scan sees every import form', () => {
  const text = [
    "import a from /* note */ './a.ts';",
    'import type { B } from "./b.ts";',
    "import './c.ts';",
    "export * from './d.ts';",
    "export { e } from\n  // note\n  './e.ts';",
    "const f = await import(/* note */ './f.ts');",
  ].join('\n');
  assert.deepEqual(specifiersOf(text), ['./a.ts', './b.ts', './c.ts', './d.ts', './e.ts', './f.ts']);
});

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
