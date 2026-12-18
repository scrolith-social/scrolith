const APPROVAL_ENVIRONMENT = 'production-api-promotion';
const EXPECTED_REPOSITORY = 'scrolith-social/scrolith';
const EXPECTED_WORKFLOW_REF = 'scrolith-social/scrolith/.github/workflows/api-promotion.yml@refs/heads/main';

function jobCheckRunId(job) {
  const url = job?.check_run_url;
  if (typeof url !== 'string') return null;
  const match = /\/check-runs\/([1-9][0-9]*)$/.exec(url);
  return match?.[1] ?? null;
}

export async function verifyExecutionApproval({
  context, request, github, allowedReviewerIds, expectedWorkflowPath,
  expectedWorkflowSha, expectedEnvironmentId,
}) {
  if (!Array.isArray(allowedReviewerIds) || allowedReviewerIds.length === 0 ||
      allowedReviewerIds.some(id => !/^[1-9][0-9]*$/.test(String(id)))) {
    throw new Error('Independent promotion approver IDs are not pinned');
  }
  if (String(expectedEnvironmentId ?? '') === '' || expectedEnvironmentId === 'UNVERIFIED') {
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
      !/^[0-9a-f]{64}$/.test(request?.requestSha256 ?? '')) {
    throw new Error('Promotion request hash is not canonical');
  }

  const [run, jobs, approvals, environment] = await Promise.all([
    github.getRunAttempt(context.runId, context.runAttempt),
    github.listRunJobs(context.runId, context.runAttempt),
    github.listRunApprovals(context.runId),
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
      String(run?.actor?.id ?? '') === '') {
    throw new Error('Promotion run metadata does not match the OIDC caller');
  }
  if (!contextMatchesRun(context, request.request.promotion)) {
    throw new Error('Promotion run or attempt differs from the frozen request');
  }

  const matchingJobs = jobs.filter(job => job.name === 'execute-api-promotion' &&
    String(jobCheckRunId(job)) === context.checkRunId &&
    job.status === 'in_progress' && job.conclusion == null);
  if (matchingJobs.length !== 1) throw new Error('Exact promotion job is not active');

  const approvalsForEnvironment = approvals.filter(item =>
    Array.isArray(item.environments) &&
    item.environments.some(e => e.name === APPROVAL_ENVIRONMENT &&
      String(e.id) === String(expectedEnvironmentId)));
  if (approvalsForEnvironment.some(item => item.state === 'rejected')) {
    throw new Error('Promotion environment has a rejected approval');
  }
  const eligible = approvalsForEnvironment.filter(item =>
    item.state === 'approved' &&
    item.comment === 'approve:' + request.requestSha256);
  if (eligible.length !== 1 ||
      String(eligible[0].user?.id ?? '') === String(run.actor.id) ||
      !allowedReviewerIds.map(String).includes(String(eligible[0].user?.id))) {
    throw new Error('No unique independent approval is bound to this request hash');
  }

  return Object.freeze({
    reviewerId: String(eligible[0].user.id),
    actorId: String(run.actor.id),
    environmentId: String(expectedEnvironmentId),
    environment: APPROVAL_ENVIRONMENT,
    runId: context.runId,
    runAttempt: context.runAttempt,
    checkRunId: context.checkRunId,
    requestSha256: request.requestSha256,
    approvalState: 'approved',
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
