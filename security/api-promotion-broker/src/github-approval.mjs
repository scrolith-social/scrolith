import { createHash, createPublicKey, verify } from 'node:crypto';
import { canonicalize } from './canonical-json.mjs';

const APPROVAL_ENVIRONMENT = 'production-api-promotion';
const EXPECTED_REPOSITORY = 'scrolith-social/scrolith';
const EXPECTED_WORKFLOW_REF = 'scrolith-social/scrolith/.github/workflows/api-promotion.yml@refs/heads/main';
const APPROVAL_SCHEMA = 'scrolith-api-promotion-approval/v1';
const SIGNATURE_BYTES = 64;
const ISO_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const ATTESTATION_FIELDS = Object.freeze([
  'schema', 'keyId', 'decision', 'requestSha256',
  'preparationRunId', 'preparationRunAttempt', 'preparationCheckRunId',
  'executionRunId', 'executionRunAttempt', 'executionCheckRunId',
  'executionWorkflowRef', 'executionWorkflowSha', 'environment', 'environmentId',
  'actorId', 'reviewerId', 'issuedAt', 'expiresAt',
]);

function exactKeys(value, expected) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const keys = Object.keys(value).sort();
  const wanted = [...expected].sort();
  return keys.length === wanted.length && keys.every((key, index) => key === wanted[index]);
}

function safeIntegerString(value) { return /^[1-9][0-9]{0,19}$/.test(String(value ?? '')); }
function validTimestamp(value) { return typeof value === 'string' && ISO_TIME.test(value) && Number.isFinite(Date.parse(value)); }
function jobCheckRunId(job) {
  const match = /\/check-runs\/([1-9][0-9]*)$/.exec(job?.check_run_url ?? '');
  return match?.[1] ?? null;
}

function decodeSignature(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{86}$/.test(value)) return null;
  const bytes = Buffer.from(value, 'base64url');
  return bytes.length === SIGNATURE_BYTES && bytes.toString('base64url') === value ? bytes : null;
}

function validateAttestationSignature({ attestation, publicKeyPem, keyId }) {
  if (!exactKeys(attestation, ['payload', 'signature']) || !exactKeys(attestation.payload, ATTESTATION_FIELDS) ||
      typeof publicKeyPem !== 'string' || !publicKeyPem.includes('BEGIN PUBLIC KEY') ||
      typeof keyId !== 'string' || keyId.length === 0 || keyId === 'UNVERIFIED') {
    throw new Error('Independent request approval attestation is not configured');
  }
  const payload = attestation.payload;
  const signature = decodeSignature(attestation.signature);
  if (!signature || payload.schema !== APPROVAL_SCHEMA || payload.keyId !== keyId || payload.decision !== 'approve') {
    throw new Error('Independent request approval attestation is malformed');
  }
  let publicKey;
  try { publicKey = createPublicKey(publicKeyPem); } catch { throw new Error('Independent approval verification key is invalid'); }
  if (publicKey.asymmetricKeyType !== 'ed25519') throw new Error('Independent approval key algorithm is not permitted');
  let valid = false;
  try { valid = verify(null, Buffer.from(canonicalize(payload), 'utf8'), publicKey, signature); } catch { valid = false; }
  if (!valid) throw new Error('Independent request approval signature is invalid');
  return payload;
}

/**
 * Verify a signed security-owner decision for one frozen promotion request.
 * GitHub's environment gate remains necessary; the signed payload supplies
 * the request-hash binding that GitHub's approval-history read API lacks.
 */
export async function verifyExecutionApproval({
  context, request, approvalAttestation, github, allowedReviewerIds, expectedWorkflowPath,
  expectedWorkflowSha, expectedEnvironmentId, attestationPublicKeyPem, attestationKeyId,
  now = Date.now(),
}) {
  if (!Array.isArray(allowedReviewerIds) || allowedReviewerIds.length === 0 ||
      allowedReviewerIds.some(id => !/^[1-9][0-9]{0,17}$/.test(String(id)))) {
    throw new Error('Independent promotion approver IDs are not pinned');
  }
  if (!safeIntegerString(expectedEnvironmentId) || expectedEnvironmentId === 'UNVERIFIED') {
    throw new Error('Promotion environment ID is not independently pinned');
  }
  if (context?.route !== 'execute' || context.environment !== APPROVAL_ENVIRONMENT ||
      context.event !== 'workflow_dispatch' || context.ref !== 'refs/heads/main' ||
      context.runAttempt !== 1 || context.workflowSha !== expectedWorkflowSha ||
      context.workflowRef !== EXPECTED_WORKFLOW_REF ||
      expectedWorkflowPath !== '.github/workflows/api-promotion.yml') {
    throw new Error('Execution workflow identity does not match policy');
  }
  if (request?.requestSha256 !== request?.request?.requestSha256 ||
      !/^[0-9a-f]{64}$/.test(request?.requestSha256 ?? '') ||
      typeof github?.getRunAttempt !== 'function' || typeof github?.listRunJobs !== 'function' ||
      typeof github?.getEnvironment !== 'function') {
    throw new Error('Promotion request or GitHub evidence reader is invalid');
  }

  const payload = validateAttestationSignature({
    attestation: approvalAttestation,
    publicKeyPem: attestationPublicKeyPem,
    keyId: attestationKeyId,
  });
  const [run, jobs, environment] = await Promise.all([
    github.getRunAttempt(context.runId, context.runAttempt),
    github.listRunJobs(context.runId, context.runAttempt),
    github.getEnvironment(EXPECTED_REPOSITORY, APPROVAL_ENVIRONMENT),
  ]);
  if (String(environment?.id) !== String(expectedEnvironmentId) || environment?.name !== APPROVAL_ENVIRONMENT) {
    throw new Error('Production approval environment identity changed');
  }
  if (String(run?.id) !== context.runId || Number(run?.run_attempt) !== 1 ||
      run?.event !== 'workflow_dispatch' || run?.head_branch !== 'main' ||
      run?.path !== expectedWorkflowPath || run?.head_sha !== context.workflowSha ||
      String(run?.repository?.id) !== String(context.repositoryId) ||
      run?.repository?.full_name !== EXPECTED_REPOSITORY || run?.status !== 'in_progress' ||
      !safeIntegerString(run?.actor?.id)) {
    throw new Error('Promotion run metadata does not match the OIDC caller');
  }
  if (!contextMatchesRun(context, request.request.promotion)) {
    throw new Error('Promotion run or attempt differs from the frozen request');
  }

  const matchingJobs = jobs.filter(job => job.name === 'execute-api-promotion' &&
    String(jobCheckRunId(job)) === context.checkRunId &&
    job.status === 'in_progress' && job.conclusion == null);
  if (matchingJobs.length !== 1) throw new Error('Exact promotion job is not active');

  const prep = request.request.promotion;
  const exact = payload.schema === APPROVAL_SCHEMA &&
    payload.keyId === attestationKeyId && payload.decision === 'approve' &&
    payload.requestSha256 === request.requestSha256 &&
    payload.preparationRunId === String(prep.runId) && payload.preparationRunAttempt === prep.runAttempt &&
    payload.preparationCheckRunId === String(prep.checkRunId) &&
    payload.executionRunId === context.runId && payload.executionRunAttempt === context.runAttempt &&
    payload.executionCheckRunId === context.checkRunId &&
    payload.executionWorkflowRef === context.workflowRef && payload.executionWorkflowSha === context.workflowSha &&
    payload.environment === APPROVAL_ENVIRONMENT && String(payload.environmentId) === String(expectedEnvironmentId) &&
    payload.actorId === String(run.actor.id) && safeIntegerString(payload.reviewerId) &&
    String(payload.reviewerId) !== String(payload.actorId) &&
    allowedReviewerIds.map(String).includes(String(payload.reviewerId)) &&
    validTimestamp(payload.issuedAt) && validTimestamp(payload.expiresAt) &&
    Date.parse(payload.issuedAt) <= now + 30_000 && Date.parse(payload.issuedAt) >= now - 10 * 60_000 &&
    Date.parse(payload.expiresAt) > now && Date.parse(payload.expiresAt) - Date.parse(payload.issuedAt) <= 10 * 60_000;
  if (!exact) throw new Error('Independent request approval does not match this run, reviewer, and frozen request');

  const attestationHash = createHash('sha256')
    .update(canonicalize(payload), 'utf8')
    .update(Buffer.from(approvalAttestation.signature, 'base64url'))
    .digest('hex');
  return Object.freeze({
    reviewerId: String(payload.reviewerId),
    actorId: String(payload.actorId),
    environmentId: String(expectedEnvironmentId),
    environment: APPROVAL_ENVIRONMENT,
    runId: context.runId,
    runAttempt: 1,
    checkRunId: context.checkRunId,
    requestSha256: request.requestSha256,
    approvalState: 'approved',
    attestationKeyId: payload.keyId,
    attestationSha256: attestationHash,
  });
}

function contextMatchesRun(context, promotion) {
  return promotion &&
    String(promotion.runId) === context.runId &&
    promotion.runAttempt === context.runAttempt &&
    promotion.workflowSha === context.workflowSha &&
    promotion.workflowRef === context.workflowRef &&
    promotion.ref === context.ref &&
    promotion.event === context.event &&
    promotion.checkRunId !== context.checkRunId;
}

export const APPROVAL_ATTESTATION_SCHEMA = APPROVAL_SCHEMA;
