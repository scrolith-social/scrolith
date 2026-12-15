import { spawnSync } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const files = [];
for (const directory of ['src', 'test', 'scripts']) {
  for (const entry of await readdir(resolve(root, directory), { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith('.mjs')) files.push(resolve(root, directory, entry.name));
  }
}

for (const file of files.sort()) {
  const result = spawnSync(process.execPath, ['--check', file], { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

const testDirectory = resolve(root, 'test') + sep;
const testFiles = files.filter(file => file.startsWith(testDirectory) && file.endsWith('.test.mjs'));
const tests = spawnSync(process.execPath, ['--test', '--test-reporter=spec', ...testFiles], {
  cwd: root,
  stdio: 'inherit',
});
if (tests.error) throw tests.error;
process.exit(tests.status ?? 1);
