import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));
const workflow = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');

const compareVersions = (left, right) => {
  const a = left.split('.').map(Number);
  const b = right.split('.').map(Number);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = (a[index] || 0) - (b[index] || 0);
    if (difference !== 0) return difference;
  }
  return 0;
};

const packageEntries = (name) => Object.entries(lock.packages)
  .filter(([key]) => key === `node_modules/${name}` || key.endsWith(`/node_modules/${name}`));

const assertEveryCopyAtLeast = (name, minimum) => {
  const entries = packageEntries(name);
  assert.ok(entries.length > 0, `package-lock.json must contain ${name}`);
  for (const [key, entry] of entries) {
    assert.ok(compareVersions(entry.version, minimum) >= 0, `${key} must be >= ${minimum}; found ${entry.version}`);
    assert.ok(entry.integrity?.startsWith('sha512-'), `${key} must retain its SHA-512 integrity`);
    assert.match(entry.resolved, /^https:\/\/registry\.npmjs\.org\//, `${key} must use the canonical npm registry`);
  }
};

test('active build and test tools are on patched compatible release lines', () => {
  assert.equal(manifest.devDependencies['@vitejs/plugin-react'], '^5.2.0');
  assert.equal(manifest.devDependencies.cypress, '^15.21.2');
  assert.equal(manifest.devDependencies.electron, '^42.11.16');
  assert.equal(manifest.devDependencies['electron-builder'], '^26.18.1');
  assert.equal(manifest.devDependencies.vite, '^6.4.6');
  assert.equal(manifest.devDependencies.vitest, '^4.1.12');
  assert.equal(manifest.devDependencies['png-to-ico'], '^3.0.2');
  assert.equal(manifest.devDependencies['patch-package'], '8.0.1');
  assert.equal(manifest.devDependencies.postcss, '^8.5.10');
  assert.equal(manifest.devDependencies['to-ico'], undefined);
});

test('lockfile retains reviewed fixed floors for the active desktop packaging subtree', () => {
  assertEveryCopyAtLeast('electron', '42.11.16');
  assertEveryCopyAtLeast('electron-builder', '26.18.1');
  assertEveryCopyAtLeast('@electron/asar', '4.3.4');
  assertEveryCopyAtLeast('@electron/universal', '3.0.6');
  assertEveryCopyAtLeast('glob', '15.0.3');
  assertEveryCopyAtLeast('minimatch', '11.0.12');
  assertEveryCopyAtLeast('tar', '8.1.7');

  const rimraf = packageEntries('rimraf');
  assert.ok(rimraf.some(([key, entry]) => key === 'node_modules/rimraf' && compareVersions(entry.version, '6.1.4') >= 0));
  for (const [key, entry] of rimraf) {
    assert.ok(compareVersions(entry.version, '6.1.4') >= 0, `${key} must not use a vulnerable rimraf; found ${entry.version}`);
  }

  assert.equal(lock.packages['node_modules/temp'].dependencies.rimraf, '~2.6.2');
  assert.equal(manifest.scripts.postinstall, 'node scripts/applyDependencyPatches.cjs');
  assert.ok(lock.packages['node_modules/patch-package']?.integrity?.startsWith('sha512-'));
  assert.ok(lock.packages['node_modules/temp'].version === '0.9.4');
  const tempCompatibilityPatch = readFileSync(new URL('../patches/temp+0.9.4.patch', import.meta.url), 'utf8');
  assert.match(tempCompatibilityPatch, /maxRetries: 6/);
  assert.match(tempCompatibilityPatch, /rimrafModule\.rimrafSync \|\| rimraf\.sync/);
  assert.match(tempCompatibilityPatch, /rimrafModule\.rimraf/);
  const addedPatchLines = tempCompatibilityPatch.split(/\r?\n/).filter((line) => line.startsWith('+') && !line.startsWith('+++'));
  assert.doesNotMatch(addedPatchLines.join('\n'), /maxBusyTries/);
});

test('every previously vulnerable shared tool dependency resolves to a patched release', () => {
  for (const [name, minimum] of [
    ['patch-package', '8.0.1'],
    ['@xmldom/xmldom', '0.8.15'],
    ['baseline-browser-mapping', '2.11.0'],
    ['browserslist', '4.28.7'],
    ['cross-spawn', '7.1.1'],
    ['postcss-selector-parser', '6.1.5'],
    ['rollup', '4.59.0'],
    ['tmp', '0.2.6'],
    ['yaml', '2.8.3'],
  ]) {
    assertEveryCopyAtLeast(name, minimum);
  }

  const picomatch = packageEntries('picomatch');
  assert.ok(picomatch.some(([, entry]) => compareVersions(entry.version, '2.3.2') >= 0 && entry.version.startsWith('2.')));
  assert.ok(picomatch.some(([, entry]) => compareVersions(entry.version, '4.0.4') >= 0 && entry.version.startsWith('4.')));
});

test('obsolete vulnerable favicon conversion chain is absent', () => {
  for (const name of ['to-ico', 'resize-img', 'jimp', 'request']) {
    assert.equal(packageEntries(name).length, 0, `${name} must not return to the locked graph`);
  }
  assert.ok(lock.packages['node_modules/png-to-ico']);
});

test('Windows packaging uses the existing 512px icon source', () => {
  assert.equal(manifest.build.win.icon, 'public/icon-512.png');
  assert.ok(manifest.build.files.includes('public/icon-512.png'));
  const icon = readFileSync(new URL('../public/icon-512.png', import.meta.url));
  assert.deepEqual([...icon.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(icon.readUInt32BE(16), 512);
  assert.equal(icon.readUInt32BE(20), 512);
});

test('frontend and desktop CI stays credential-free and cannot publish packages', () => {
  assert.match(workflow, /^permissions:\s*\r?\n\s+contents:\s*read/m);
  assert.equal((workflow.match(/persist-credentials:\s*false/g) ?? []).length, 3);
  assert.doesNotMatch(workflow, /\$\{\{\s*secrets\./);
  assert.doesNotMatch(workflow, /id-token:\s*write|azure\/login@|pull_request_target/);
  assert.equal((workflow.match(/--publish never/g) ?? []).length, 2);
  assert.doesNotMatch(workflow, /desktop:publish:gcs/);
});
