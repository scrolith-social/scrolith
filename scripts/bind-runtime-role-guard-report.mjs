import { readFile, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const EXPECTED_CANDIDATE_ROOT_SHA = '4443d68e78064dcb03af64f622bb8503bcd8c52b';
export const EXPECTED_FRONTEND_GITLINK_SHA = '4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e';

export function bindRuntimeRoleGuardReport(jest, observed) {
  if (!jest || !Array.isArray(jest.testResults)) throw new Error('machine-readable Jest report is required');
  if (observed?.rootSha !== EXPECTED_CANDIDATE_ROOT_SHA) throw new Error('candidate backend source pin mismatch');
  if (observed?.frontendGitlinkSha !== EXPECTED_FRONTEND_GITLINK_SHA ||
      observed?.frontendHeadSha !== EXPECTED_FRONTEND_GITLINK_SHA) {
    throw new Error('candidate frontend source pin mismatch');
  }
  return {
    schemaVersion: 1,
    source: {
      rootSha: observed.rootSha,
      frontendGitlinkSha: observed.frontendGitlinkSha,
      checkedOutAt: new Date().toISOString(),
    },
    jest,
  };
}

function git(repo, ...args) {
  const result = spawnSync('git', ['-c', 'gc.auto=0', '-c', 'maintenance.auto=false', '-C', repo, ...args], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (result.status !== 0) throw new Error('git source identity inspection failed');
  return result.stdout.trim();
}

async function main() {
  const [inputPath, candidateRoot, outputPath] = process.argv.slice(2);
  if (!inputPath || !candidateRoot || !outputPath) {
    throw new Error('usage: bind-runtime-role-guard-report.mjs <jest-json> <candidate-root> <output-json>');
  }
  const root = resolve(candidateRoot);
  const frontend = resolve(root, 'geezle');
  const raw = JSON.parse(await readFile(inputPath, 'utf8'));
  const observed = {
    rootSha: git(root, 'rev-parse', 'HEAD'),
    frontendGitlinkSha: git(root, 'rev-parse', 'HEAD:geezle'),
    frontendHeadSha: git(frontend, 'rev-parse', 'HEAD'),
  };
  const bound = bindRuntimeRoleGuardReport(raw, observed);
  const destination = resolve(outputPath);
  await writeFile(destination, `${JSON.stringify(bound, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  console.log(`runtime_role_guard_source root=${observed.rootSha} frontend=${observed.frontendHeadSha} report=bound`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`runtime-role guard report rejected: ${error.message}`);
    process.exitCode = 1;
  });
}
