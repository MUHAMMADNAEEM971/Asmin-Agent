// Every front-end file must parse: one stray bracket stops the whole app at "Loading".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = path.join(import.meta.dirname, '..', '..', 'public', 'js');
const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : e.name.endsWith('.js') ? [path.join(dir, e.name)] : []));
const parses = (file) => { try { execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' }); return true; } catch { return false; } };

test('every front-end script parses', () => {
  const all = files(root);
  assert.ok(all.length > 20, `found only ${all.length} files`);
  const bad = all.filter((f) => !parses(f)).map((f) => path.relative(root, f));
  assert.deepEqual(bad, []);
});

test('NEGATIVE: the check catches an extra bracket', () => {
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'syn-')), 'broken.mjs');
  fs.writeFileSync(tmp, "export const x = f(a, b));\n");
  assert.equal(parses(tmp), false);
});
