import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const registry = 'https://registry.npmjs.org';
const scopeSets = {
  root: [
    { name: 'root-production', project: '.', omitDev: true, policy: 'production' },
    { name: 'root-full', project: '.', omitDev: false, policy: 'full' },
  ],
  'candidate-backend': [
    { name: 'backend-production', project: 'test-dependencies/candidate-integration/geezle-backend', omitDev: true, policy: 'production' },
    { name: 'backend-full', project: 'test-dependencies/candidate-integration/geezle-backend', omitDev: false, policy: 'full' },
    { name: 'migrator-production', project: 'test-dependencies/candidate-integration/geezle-backend/deploy/migrator', omitDev: true, policy: 'production' },
  ],
  'candidate-frontend': [
    { name: 'candidate-frontend-production', project: 'test-dependencies/candidate-integration/geezle', omitDev: true, policy: 'production' },
    { name: 'candidate-frontend-full', project: 'test-dependencies/candidate-integration/geezle', omitDev: false, policy: 'full' },
  ],
};

const hash = (value) => createHash('sha256').update(value).digest('hex');
const safeExit = (result) => Number.isInteger(result?.status) ? result.status : 127;

function classifyStderr(stderr) {
  const text = String(stderr || '').toLowerCase();
  if (!text) return 'empty';
  if (/eai_again|enotfound|econnreset|etimedout|network|fetch failed/.test(text)) return 'network';
  if (/e401|e403|unauthorized|forbidden/.test(text)) return 'registry-auth-or-permission';
  if (/enoent|not found/.test(text)) return 'command-or-file-missing';
  return 'other';
}

export async function runAuditScopes({
  workspace,
  reportDir,
  scopeSet,
  spawnImpl = spawnSync,
  validateImpl,
}) {
  const scopes = scopeSets[scopeSet];
  if (!workspace || !reportDir || !scopes) throw new Error('invalid audit scope invocation');
  await mkdir(reportDir, { recursive: true, mode: 0o700 });
  const root = resolve(workspace);
  const reportRoot = resolve(reportDir);
  const privateDir = resolve(reportRoot, '.private');
  await mkdir(privateDir, { recursive: true, mode: 0o700 });
  await chmod(reportRoot, 0o700);
  await chmod(privateDir, 0o700);
  const userConfig = resolve(privateDir, 'npmrc');
  await writeFile(userConfig, '', { mode: 0o600 });
  await chmod(userConfig, 0o600);
  const safeEnvironmentKeys = ['PATH', 'HOME', 'TMPDIR', 'TEMP', 'TMP', 'LANG', 'LC_ALL'];
  if (process.platform === 'win32') safeEnvironmentKeys.push('SystemRoot', 'ComSpec', 'PATHEXT');
  const baseEnv = Object.fromEntries(
    safeEnvironmentKeys
      .filter((key) => typeof process.env[key] === 'string')
      .map((key) => [key, process.env[key]]),
  );
  Object.assign(baseEnv, {
    npm_config_registry: registry,
    npm_config_userconfig: userConfig,
    npm_config_cache: resolve(privateDir, 'npm-cache'),
    npm_config_audit: 'true',
    npm_config_fund: 'false',
    npm_config_update_notifier: 'false',
  });

  let failed = false;
  const results = [];
  for (const scope of scopes) {
    const projectDir = resolve(root, scope.project);
    const reportPath = resolve(reportRoot, `${scope.name}.json`);
    const stderrPath = resolve(privateDir, `${scope.name}.stderr`);
    const packagePath = resolve(projectDir, 'package.json');
    const lockPath = resolve(projectDir, 'package-lock.json');
    const args = [
      'audit', '--package-lock-only', '--json', `--registry=${registry}`,
      ...(scope.omitDev ? ['--omit=dev'] : []),
    ];
    let auditResult;
    try {
      auditResult = spawnImpl('npm', args, {
        cwd: projectDir,
        env: baseEnv,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        windowsHide: true,
      });
    } catch (error) {
      auditResult = { status: null, stdout: '', stderr: error?.code || 'spawn-error' };
    }
    const stdout = String(auditResult?.stdout || '');
    const stderr = String(auditResult?.stderr || '');
    await writeFile(reportPath, stdout, { mode: 0o600 });
    await writeFile(stderrPath, stderr, { mode: 0o600 });
    await chmod(reportPath, 0o600);
    await chmod(stderrPath, 0o600);
    const npmExit = safeExit(auditResult);

    let packageHash = null;
    let lockHash = null;
    try { packageHash = hash(await readFile(packagePath)); } catch { /* recorded as missing */ }
    try { lockHash = hash(await readFile(lockPath)); } catch { /* recorded as missing */ }
    const reportHash = hash(stdout);
    const stderrClass = classifyStderr(stderr);

    let validation = { status: 127, stdout: '', stderr: 'validator unavailable' };
    if (validateImpl) {
      validation = await validateImpl({ reportPath, scope: scope.policy, npmExit, scopeName: scope.name });
    } else {
      const checker = fileURLToPath(new URL('./check-npm-audit-report.mjs', import.meta.url));
      validation = spawnImpl(process.execPath, [checker, reportPath, scope.policy, String(npmExit)], {
        cwd: root,
        env: baseEnv,
        encoding: 'utf8',
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
      });
    }
    const validationStatus = safeExit(validation);
    if (validation?.stdout) process.stdout.write(String(validation.stdout));
    if (validationStatus !== 0) failed = true;
    results.push({
      name: scope.name,
      project: scope.project,
      command: 'npm audit --package-lock-only --json --registry=https://registry.npmjs.org',
      omitDev: scope.omitDev,
      npmExit,
      npmSignal: auditResult?.signal || null,
      auditOutputBytes: Buffer.byteLength(stdout),
      auditOutputSha256: reportHash,
      stderrClass,
      packageJsonSha256: packageHash,
      packageLockSha256: lockHash,
      report: basename(reportPath),
      validatorExit: validationStatus,
    });
  }

  const metadataPath = resolve(reportRoot, 'metadata.json');
  await writeFile(metadataPath, `${JSON.stringify({ scopeSet, results }, null, 2)}\n`, { mode: 0o600 });
  await chmod(metadataPath, 0o600);
  console.log(`npm_audit_scope_set=${scopeSet} scopes=${results.length} reports_retained=true decision=${failed ? 'fail' : 'pass'}`);
  return { failed, results };
}

const [scopeSet, reportDir] = process.argv.slice(2);
if (scopeSet || reportDir) {
  try {
    const result = await runAuditScopes({ workspace: process.cwd(), reportDir, scopeSet });
    if (result.failed) process.exitCode = 1;
  } catch {
    console.error('npm audit scope runner failed closed: invalid invocation or report setup error');
    process.exitCode = 1;
  }
}
