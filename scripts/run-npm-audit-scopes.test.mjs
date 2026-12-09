import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runAuditScopes } from './run-npm-audit-scopes.mjs';

const zeroReport = JSON.stringify({
  auditReportVersion: 2,
  vulnerabilities: {},
  metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0 } },
});

test('every audit scope runs after a prior failure and its machine report remains available', async () => {
  const root = await mkdtemp(join(tmpdir(), 'scrolith-audit-helper-'));
  const reportDir = join(root, 'reports');
  await writeFile(join(root, 'package.json'), '{}\n');
  await writeFile(join(root, 'package-lock.json'), '{}\n');
  const commands = [];
  const validations = [];
  const protectedNames = ['NODE_AUTH_TOKEN', 'GITHUB_TOKEN', 'NPM_CONFIG_USERCONFIG', 'AZURE_CLIENT_SECRET', 'AWS_SECRET_ACCESS_KEY'];
  const originalValues = Object.fromEntries(protectedNames.map((key) => [key, process.env[key]]));
  for (const key of protectedNames) process.env[key] = `synthetic-${key}-must-not-be-inherited`;
  try {
    const result = await runAuditScopes({
      workspace: root,
      reportDir,
      scopeSet: 'root',
      spawnImpl(executable, args, options) {
        commands.push({ executable, args, options });
        assert.equal(executable, 'npm');
        for (const key of protectedNames) assert.equal(options.env[key], undefined, `${key} must not reach npm`);
        assert.deepEqual(
          Object.keys(options.env).filter((key) => !/^(?:PATH|HOME|TMPDIR|TEMP|TMP|LANG|LC_ALL|SystemRoot|ComSpec|PATHEXT|CI|npm_config_)/.test(key)),
          [],
          'npm receives only the documented nonsecret process environment',
        );
        assert.equal(options.env.npm_config_registry, 'https://registry.npmjs.org');
        return { status: commands.length === 1 ? 1 : 0, stdout: zeroReport, stderr: 'diagnostic token=must-not-be-logged' };
      },
      async validateImpl(input) {
        validations.push(input);
        assert.equal(await readFile(input.reportPath, 'utf8'), zeroReport);
        return { status: validations.length === 1 ? 1 : 0, stdout: `validated ${input.scopeName}\n` };
      },
    });

    assert.equal(result.failed, true);
    assert.deepEqual(commands.map(({ args }) => args.includes('--omit=dev')), [true, false]);
    assert.deepEqual(validations.map(({ scopeName }) => scopeName), ['root-production', 'root-full']);
    assert.equal(await readFile(join(reportDir, 'root-production.json'), 'utf8'), zeroReport);
    assert.equal(await readFile(join(reportDir, 'root-full.json'), 'utf8'), zeroReport);
    const metadata = await readFile(join(reportDir, 'metadata.json'), 'utf8');
    assert.match(metadata, /"npmExit": 1/);
    assert.match(metadata, /"validatorExit": 1/);
    assert.match(metadata, /"auditOutputSha256":/);
    assert.doesNotMatch(metadata, /must-not-be-logged|unit-test-token/);
  } finally {
    for (const key of protectedNames) {
      if (originalValues[key] === undefined) delete process.env[key];
      else process.env[key] = originalValues[key];
    }
    await rm(root, { recursive: true, force: true });
  }
});

test('backend and candidate frontend audit scope sets include all declared lockfiles independently', async () => {
  for (const [scopeSet, expected] of [
    ['candidate-backend', ['backend-production', 'backend-full', 'migrator-production']],
    ['candidate-frontend', ['candidate-frontend-production', 'candidate-frontend-full']],
  ]) {
    const root = await mkdtemp(join(tmpdir(), 'scrolith-audit-scope-set-'));
    const reportDir = join(root, 'reports');
    const called = [];
    try {
      const result = await runAuditScopes({
        workspace: root,
        reportDir,
        scopeSet,
        spawnImpl(executable, args) {
          called.push(args.at(-1));
          return { status: 0, stdout: zeroReport, stderr: '' };
        },
        validateImpl: async () => ({ status: 0, stdout: '' }),
      });
      assert.equal(result.failed, false);
      assert.equal(called.length, expected.length);
      const metadata = JSON.parse(await readFile(join(reportDir, 'metadata.json'), 'utf8'));
      assert.deepEqual(metadata.results.map(({ name }) => name), expected);
      for (const name of expected) assert.equal(await readFile(join(reportDir, `${name}.json`), 'utf8'), zeroReport);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
});
