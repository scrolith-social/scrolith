const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const PATCHED_SOURCE_MARKERS = [
  'const removePath = (target, callback) => {',
  'const rimrafSync = rimrafModule.rimrafSync || rimraf.sync;',
];

function applyDependencyPatches({
  projectRoot = path.resolve(__dirname, '..'),
  run = spawnSync,
  resolvePatchPackage = () => require.resolve('patch-package/index.js', { paths: [projectRoot] }),
  report = (status) => console.log(`dependency_patch_status=${status}`),
} = {}) {
  const tempPackage = path.join(projectRoot, 'node_modules', 'temp', 'package.json');
  if (!fs.existsSync(tempPackage)) {
    report('not-needed');
    return 'not-needed';
  }

  const tempSource = path.join(projectRoot, 'node_modules', 'temp', 'lib', 'temp.js');
  if (!fs.existsSync(tempSource)) {
    throw new Error('dependency patch failed: installed temp source is missing');
  }

  const source = fs.readFileSync(tempSource, 'utf8');
  if (PATCHED_SOURCE_MARKERS.every((marker) => source.includes(marker))) {
    report('already-applied');
    return 'already-applied';
  }

  let patchPackageCli;
  try {
    patchPackageCli = resolvePatchPackage();
  } catch {
    throw new Error('dependency patch failed: patch-package is unavailable while temp is installed');
  }

  const result = run(process.execPath, [patchPackageCli, '--error-on-fail'], {
    cwd: projectRoot,
    stdio: 'inherit',
    windowsHide: true,
  });
  if (result.error || result.status !== 0) {
    throw new Error(`dependency patch failed with exit status ${result.status ?? 'unknown'}`);
  }

  const patchedSource = fs.readFileSync(tempSource, 'utf8');
  if (!PATCHED_SOURCE_MARKERS.every((marker) => patchedSource.includes(marker))) {
    throw new Error('dependency patch failed: expected compatibility changes were not applied');
  }

  report('applied');
  return 'applied';
}

if (require.main === module) {
  try {
    applyDependencyPatches();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { applyDependencyPatches };
