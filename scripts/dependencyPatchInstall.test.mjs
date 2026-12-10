import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { applyDependencyPatches } = require('./applyDependencyPatches.cjs');

async function createTempFixture(t, source) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'scrolith-dependency-patch-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const sourcePath = path.join(root, 'node_modules', 'temp', 'lib', 'temp.js');
  await mkdir(path.dirname(sourcePath), { recursive: true });
  await writeFile(path.join(root, 'node_modules', 'temp', 'package.json'), '{"name":"temp"}');
  await writeFile(sourcePath, source);
  return { root, sourcePath };
}

test('production-only install skips the development-only temp patch', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'scrolith-production-install-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const statuses = [];

  assert.equal(applyDependencyPatches({
    projectRoot: root,
    resolvePatchPackage: () => assert.fail('patch-package must not be resolved for production-only install'),
    report: (status) => statuses.push(status),
  }), 'not-needed');
  assert.deepEqual(statuses, ['not-needed']);
});

test('install fails closed when temp is present but patch-package is unavailable', async (t) => {
  const { root } = await createTempFixture(t, 'module.exports = {};\n');

  assert.throws(() => applyDependencyPatches({
    projectRoot: root,
    resolvePatchPackage: () => { throw new Error('resolver details are intentionally omitted'); },
    run: () => assert.fail('patch runner must not start when the CLI cannot be resolved'),
    report: () => assert.fail('failed installation must not report success'),
  }), /patch-package is unavailable while temp is installed/);
});

test('install applies the patch once and verifies the compatibility markers', async (t) => {
  const { root, sourcePath } = await createTempFixture(t, 'module.exports = {};\n');
  const statuses = [];
  const cli = path.join(root, 'node_modules', 'patch-package', 'index.js');
  let invocation;

  const result = applyDependencyPatches({
    projectRoot: root,
    resolvePatchPackage: () => cli,
    run: (executable, args, options) => {
      invocation = { executable, args, options };
      const patch = "const rimrafModule = require('rimraf');\nconst rimrafSync = rimrafModule.rimrafSync || rimraf.sync;\nconst removePath = (target, callback) => {};\n";
      require('node:fs').writeFileSync(sourcePath, patch);
      return { status: 0, error: undefined };
    },
    report: (status) => statuses.push(status),
  });

  assert.equal(result, 'applied');
  assert.deepEqual(invocation, {
    executable: process.execPath,
    args: [cli, '--error-on-fail'],
    options: { cwd: root, stdio: 'inherit', windowsHide: true },
  });
  assert.deepEqual(statuses, ['applied']);
  assert.match(await readFile(sourcePath, 'utf8'), /const removePath =/);
});

test('already-patched temp source is idempotent and does not invoke patch-package', async (t) => {
  const source = 'const rimrafModule = require(\'rimraf\');\n'
    + 'const rimrafSync = rimrafModule.rimrafSync || rimraf.sync;\n'
    + 'const removePath = (target, callback) => {};\n';
  const { root } = await createTempFixture(t, source);
  const statuses = [];

  assert.equal(applyDependencyPatches({
    projectRoot: root,
    resolvePatchPackage: () => assert.fail('already-patched source must not resolve patch-package'),
    run: () => assert.fail('already-patched source must not rerun patch-package'),
    report: (status) => statuses.push(status),
  }), 'already-applied');
  assert.deepEqual(statuses, ['already-applied']);
});
