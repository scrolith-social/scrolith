import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const CANDIDATE_ROOT_SHA = '4443d68e78064dcb03af64f622bb8503bcd8c52b';
export const CANDIDATE_ANCESTOR_SHA = 'eee4fa18f3a84d554aadea5ac0b2073f0dd51efb';
export const APPROVED_APP_SHA = 'c45ae40c8f054abd35c8698f838056be9122663d';
export const FRONTEND_SHA = '4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e';

function git(repo, ...args) {
  const result = spawnSync('git', ['-c', 'gc.auto=0', '-c', 'maintenance.auto=false', '-C', repo, ...args], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (result.status !== 0) throw new Error('source provenance Git check failed');
  return result.stdout.trim();
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

export function validationContextFromEnvironment(environment = process.env) {
  return {
    eventName: environment.GITHUB_EVENT_NAME,
    ref: environment.GITHUB_REF,
    branch: environment.GITHUB_HEAD_REF || environment.GITHUB_REF_NAME,
    expectedCheckoutSha: environment.VALIDATION_HEAD_SHA || environment.GITHUB_SHA,
    pullRequestHeadSha: environment.PR_HEAD_SHA || '',
    pullRequestBaseSha: environment.PR_BASE_SHA || '',
    pullRequestBaseRef: environment.PR_BASE_REF || environment.GITHUB_BASE_REF || '',
    pullRequestNumber: environment.PR_NUMBER || '',
    runId: environment.GITHUB_RUN_ID,
    runAttempt: environment.GITHUB_RUN_ATTEMPT,
    runnerOs: environment.RUNNER_OS,
    imageOs: environment.ImageOS,
    imageVersion: environment.ImageVersion,
  };
}

export function validateProvenanceBindings({ checkoutSha, candidateSha, frontendGitlinkSha, frontendHeadSha, context }) {
  if (!context.expectedCheckoutSha || checkoutSha !== context.expectedCheckoutSha) {
    throw new Error('checked-out source does not match the event head SHA');
  }
  if (context.pullRequestHeadSha && checkoutSha !== context.pullRequestHeadSha) {
    throw new Error('pull request job is not testing the exact head commit');
  }
  if (context.pullRequestBaseSha && !/^[0-9a-f]{40}$/i.test(context.pullRequestBaseSha)) {
    throw new Error('pull request base SHA is missing or malformed');
  }
  if (candidateSha !== CANDIDATE_ROOT_SHA || frontendGitlinkSha !== FRONTEND_SHA || frontendHeadSha !== FRONTEND_SHA) {
    throw new Error('candidate root or frontend source pin mismatch');
  }
}

export async function buildValidationProvenance({ workspace, candidateRoot, context }) {
  const root = resolve(workspace);
  const candidate = resolve(candidateRoot);
  const checkoutSha = git(root, 'rev-parse', 'HEAD');
  if (context.pullRequestBaseSha) {
    git(root, 'cat-file', '-e', `${context.pullRequestBaseSha}^{commit}`);
  }
  const candidateSha = git(candidate, 'rev-parse', 'HEAD');
  const frontendGitlinkSha = git(candidate, 'rev-parse', 'HEAD:geezle');
  const frontendHeadSha = git(resolve(candidate, 'geezle'), 'rev-parse', 'HEAD');
  validateProvenanceBindings({ checkoutSha, candidateSha, frontendGitlinkSha, frontendHeadSha, context });
  git(candidate, 'merge-base', '--is-ancestor', CANDIDATE_ANCESTOR_SHA, candidateSha);
  git(candidate, 'merge-base', '--is-ancestor', APPROVED_APP_SHA, candidateSha);

  const files = {
    releaseControlPackageLock: resolve(root, 'package-lock.json'),
    candidateBackendPackageLock: resolve(candidate, 'geezle-backend/package-lock.json'),
    candidateMobilePackageLock: resolve(candidate, 'mobile/package-lock.json'),
    candidateFrontendPackageLock: resolve(candidate, 'geezle/package-lock.json'),
  };
  const lockfileHashes = {};
  for (const [name, path] of Object.entries(files)) lockfileHashes[name] = sha256(await readFile(path));
  const version = (command) => {
    const result = spawnSync(command, ['--version'], { encoding: 'utf8', windowsHide: true });
    if (result.status !== 0) throw new Error(`${command} version query failed`);
    return result.stdout.trim().split(/\r?\n/)[0];
  };
  const actualTreeSha = git(root, 'rev-parse', 'HEAD^{tree}');
  const candidateTreeSha = git(candidate, 'rev-parse', 'HEAD^{tree}');
  return {
    schemaVersion: 1,
    provenance: {
      kind: 'unsigned-validation-metadata',
      signedAttestation: false,
    },
    event: context.eventName,
    ref: context.ref,
    branch: context.branch || null,
    pullRequest: context.pullRequestNumber ? {
      number: context.pullRequestNumber,
      headSha: context.pullRequestHeadSha,
      baseSha: context.pullRequestBaseSha,
      mergeBaseSha: context.pullRequestBaseSha ? git(root, 'merge-base', context.pullRequestBaseSha, checkoutSha) : null,
      baseRef: context.pullRequestBaseRef,
    } : null,
    run: { id: context.runId, attempt: context.runAttempt },
    releaseControl: { checkoutSha, treeSha: actualTreeSha },
    candidate: {
      integrationSha: candidateSha,
      treeSha: candidateTreeSha,
      approvedApplicationSha: APPROVED_APP_SHA,
      requiredAncestorSha: CANDIDATE_ANCESTOR_SHA,
      frontendGitlinkSha,
      frontendHeadSha,
    },
    lockfileSha256: lockfileHashes,
    runner: {
      os: context.runnerOs,
      imageOs: context.imageOs || null,
      imageVersion: context.imageVersion || null,
      node: version(process.execPath),
      npm: version('npm'),
    },
  };
}

async function main() {
  const [candidatePath, outputPath] = process.argv.slice(2);
  if (!candidatePath || !outputPath) throw new Error('usage: write-validation-provenance.mjs <candidate-root> <output-json>');
  const context = validationContextFromEnvironment();
  const output = await buildValidationProvenance({ workspace: process.cwd(), candidateRoot: candidatePath, context });
  const destination = resolve(outputPath);
  await writeFile(destination, `${JSON.stringify(output, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  console.log(`validation_provenance kind=${output.provenance.kind} signed_attestation=${output.provenance.signedAttestation} checkout=${output.releaseControl.checkoutSha} candidate=${output.candidate.integrationSha} frontend=${output.candidate.frontendHeadSha} lockfiles=${Object.keys(output.lockfileSha256).length}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`validation provenance rejected: ${error.message}`);
    process.exitCode = 1;
  });
}
