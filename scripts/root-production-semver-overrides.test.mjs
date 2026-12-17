import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const packageJson = JSON.parse(await readFile(resolve(repoRoot, 'package.json'), 'utf8'));
const packageLock = JSON.parse(await readFile(resolve(repoRoot, 'package-lock.json'), 'utf8'));

test('production semver parents resolve only to the patched same-major release', () => {
  const parents = ['electron-updater', 'jsonwebtoken'];

  for (const parent of parents) {
    assert.equal(packageJson.overrides[parent]?.semver, '7.8.6');

    const parentPackage = packageLock.packages[`node_modules/${parent}`];
    const semverPackage = packageLock.packages[`node_modules/${parent}/node_modules/semver`];

    assert.ok(parentPackage, `${parent} must remain in the root lockfile`);
    assert.match(parentPackage.dependencies?.semver ?? '', /^([~^])7\./);
    assert.equal(semverPackage?.version, '7.8.6');
  }

  // Keep this scoped to the audited parents: unrelated consumers retain their
  // own compatible semver lines instead of receiving a global override.
  assert.equal(packageJson.overrides.semver, undefined);
  assert.equal(packageJson.overrides['app-builder-lib']?.semver, '7.8.6');
  assert.equal(packageLock.packages['node_modules/app-builder-lib/node_modules/semver']?.version, '7.8.6');
});
