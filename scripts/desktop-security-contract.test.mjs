import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const packageJson = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
const packageLock = JSON.parse(await readFile(resolve(root, 'package-lock.json'), 'utf8'));
const desktopMain = await readFile(resolve(root, 'desktop/main.cjs'), 'utf8');
const desktopPreload = await readFile(resolve(root, 'desktop/preload.cjs'), 'utf8');
const ciWorkflow = await readFile(resolve(root, '.github/workflows/ci.yml'), 'utf8');
const ciSecretsWorkflow = await readFile(resolve(root, '.github/workflows/ci-secrets.yml'), 'utf8');
const lockEntries = Object.entries(packageLock.packages);
const versionsFor = (name) => lockEntries
  .filter(([path]) => path === `node_modules/${name}` || path.endsWith(`/node_modules/${name}`))
  .map(([, entry]) => entry.version);
const versionTuple = (version) => version.split('.').map((part) => Number.parseInt(part, 10));

test('desktop uses the patched Electron line and supported host Node', () => {
  assert.equal(packageJson.devDependencies.electron, '45.8.0');
  assert.equal(packageLock.packages['node_modules/electron']?.version, '45.8.0');
  assert.equal(packageJson.engines.node, '>=22.12.0');
  assert.equal(packageLock.packages['']?.engines?.node, '>=22.12.0');
  assert.equal(packageLock.packages['node_modules/extract-zip'], undefined);
  assert.equal(packageLock.packages['node_modules/@electron-internal/extract-zip']?.version, '1.0.11');
  assert.doesNotMatch(ciWorkflow, /node-version:\s*['\"]?18\b/);
  assert.doesNotMatch(ciSecretsWorkflow, /node-version:\s*['\"]?18\b/);
});

test('Windows packaging uses a generated high-resolution app icon, not the web favicon', () => {
  assert.equal(packageJson.build.win.icon, 'desktop-build-assets/scrolith-win.ico');
  assert.equal(packageJson.scripts['desktop:dist:nsis'].startsWith('node scripts/generate-desktop-icon.cjs && electron-builder'), true);
  assert.equal(packageJson.scripts['desktop:dist:portable'].startsWith('node scripts/generate-desktop-icon.cjs && electron-builder'), true);
  assert.ok(!packageJson.build.files.includes('desktop-build-assets/**/*'));

  const jobStart = ciWorkflow.indexOf('  desktop-packaging-validation:');
  const job = ciWorkflow.slice(jobStart, ciWorkflow.indexOf('\n  deploy:', jobStart));
  assert.match(job, /npm run desktop:dist:nsis[\s\S]*npm run desktop:dist:portable/);
});

test('tar remediation is scoped to Electron packaging consumers and resolves patched tar', () => {
  assert.equal(packageJson.overrides['app-builder-lib']?.tar, '8.1.9');
  assert.equal(packageJson.overrides['@electron/rebuild']?.['node-gyp']?.tar, '8.1.9');
  assert.equal(packageJson.overrides.tar, undefined);
  assert.equal(packageLock.packages['node_modules/tar']?.version, '8.1.9');
});

test('Electron packaging transitive overrides resolve patched stable packages', () => {
  assert.equal(packageJson.overrides['@electron/asar']?.['.'], '4.3.4');
  assert.equal(packageJson.overrides['@electron/asar']?.minimatch, '11.0.13');
  assert.equal(packageJson.overrides['@electron/universal'], '3.0.6');
  assert.equal(packageJson.overrides.glob?.minimatch, '11.0.13');
  assert.equal(packageJson.overrides['app-builder-lib']?.minimatch, '11.0.13');
  assert.equal(packageJson.overrides['app-builder-lib']?.semver, '7.8.6');
  assert.equal(packageJson.overrides['electron-winstaller']?.temp?.rimraf, '6.1.5');
  const asarEntries = lockEntries.filter(([path]) => path.endsWith('/node_modules/@electron/asar'));
  assert.ok(asarEntries.length >= 1);
  assert.ok(asarEntries.every(([, entry]) => entry.version === '4.3.4'));
  assert.equal(packageLock.packages['node_modules/@electron/universal']?.version, '3.0.6');
  assert.equal(packageLock.packages['node_modules/app-builder-lib/node_modules/semver']?.version, '7.8.6');
  assert.equal(packageLock.packages['node_modules/rimraf']?.version, '6.1.5');
  assert.equal(packageLock.packages['node_modules/filelist/node_modules/minimatch']?.version, '5.1.9');

  for (const version of versionsFor('tar')) assert.equal(version, '8.1.9');
  for (const version of versionsFor('rimraf')) assert.equal(version, '6.1.5');
  for (const version of versionsFor('glob')) {
    const [major, minor, patch] = versionTuple(version);
    assert.ok(major > 14 || (major === 14 && (minor > 0 || (minor === 0 && patch >= 6))), `vulnerable glob version ${version}`);
  }
  for (const version of versionsFor('minimatch')) {
    const [major, minor, patch] = versionTuple(version);
    if (major >= 7) {
      assert.ok(major > 11 || (major === 11 && (minor > 0 || (minor === 0 && patch >= 10))), `vulnerable minimatch version ${version}`);
    }
  }
  for (const version of versionsFor('semver')) {
    const [major, minor, patch] = versionTuple(version);
    if (major === 7) assert.ok(minor > 8 || (minor === 8 && patch >= 6), `vulnerable semver version ${version}`);
  }
});

test('desktop retains sandbox boundaries and trusted-origin permission checks', () => {
  assert.match(desktopMain, /contextIsolation:\s*true/);
  assert.match(desktopMain, /sandbox:\s*true/);
  assert.match(desktopMain, /nodeIntegration:\s*false/);
  assert.match(desktopMain, /webSecurity:\s*true/);
  assert.equal((desktopMain.match(/'display-capture'/g) ?? []).length, 2);
  assert.match(desktopMain, /if\s*\(!isTrustedUrl\(origin\)\)\s*\{\s*callback\(false\)/);
  assert.match(desktopPreload, /require\('electron'\)/);
  assert.doesNotMatch(desktopPreload, /require\('(?!electron(?:\/renderer|\/common)?')[^']+'\)/);
  assert.doesNotMatch(desktopPreload, /\b(Buffer|setImmediate|clearImmediate)\b/);
  assert.equal(packageJson.build.npmRebuild, false);
});

test('PR CI validates unsigned Windows packaging without release credentials or publishing', () => {
  const jobStart = ciWorkflow.indexOf('  desktop-packaging-validation:');
  assert.notEqual(jobStart, -1);
  const job = ciWorkflow.slice(jobStart, ciWorkflow.indexOf('\n  deploy:', jobStart));
  assert.match(job, /runs-on:\s*windows-latest/);
  assert.match(job, /permissions:\s*\n\s+contents:\s*read/);
  assert.match(job, /node-version:\s*'22'/);
  assert.match(job, /npm ci --no-audit --no-fund/);
  assert.match(job, /npm explain \$package/);
  assert.match(job, /npm audit --audit-level=low/);
  assert.match(job, /\$electronOutput/);
  assert.match(job, /Select-Object -Last 1/);
  assert.match(job, /v45\.8\.0/);
  assert.match(job, /CSC_IDENTITY_AUTO_DISCOVERY:\s*'false'/);
  assert.match(job, /--publish never/);
  assert.doesNotMatch(job, /\b(id-token:\s*write|contents:\s*write|secrets\.)/);
  assert.doesNotMatch(job, /upload-artifact|action-gh-release|google-github-actions\/auth/);
});
