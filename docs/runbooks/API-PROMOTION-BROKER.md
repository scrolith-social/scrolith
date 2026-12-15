# API image promotion broker — operator runbook draft

**Status:** REVIEW ONLY. No broker infrastructure exists from this change. Production release, provisioning, test access, and rollback are not authorized by this runbook.

## Purpose and role separation

The broker is intended to promote only the already-published immutable API digest listed in the security review package, after a separate exact-request approval. The image publisher approval is not the deployment approval. Application release authors do not administer the broker identity, protected environments, or role assignments. The eventual security owner, production change coordinator, Azure operator, and rollback approver must be named in the authorization record before activation; names are currently **UNVERIFIED**.

## Preconditions before any deployment can be requested

1. File and checksum-verify ADR-API-PROMOTION-001 rev2 in the official register; obtain independent security-owner approval tied to the broker PR head.
2. Establish an independently controlled broker release boundary. This source repository alone is not the required boundary.
3. Approve the hosting resource group, existing ACA environment, region, sizing, private endpoint/network/DNS plan, cost worksheet/ceiling, monitoring and cleanup owner. None is selected here.
4. Create and verify distinct control, preparation, execution, and image-pull identities and exact role scopes from the permission matrix. Keep all identity/workflow/environment IDs `UNVERIFIED` until verified by read-only evidence.
5. Confirm protected GitHub environments, reviewer allowlist and exact REST approval evidence behavior in a disposable environment. Do not treat the original publication approval as a promotion approval.
6. Select audit retention duration and lock policy under separately approved compliance controls. Verify create-only append and startup policy read without granting runtime deletion or policy mutation.
7. Produce a fresh exact-image scan and complete evidence package. The last recorded result is vulnerability-only with unavailable DB update time; it is insufficient for an all-category security claim.
8. Verify the exact target app baseline, current digest, owner change freeze, application health endpoints, image pull access and database compatibility. Do not retrieve secret values.

## Future request lifecycle (not executable from this draft)

1. An authorized prepare workflow requests an OIDC token for the prepare audience and protected preparation environment. It supplies only the fixed publication run/attempt—not caller-provided image data.
2. The broker verifies GitHub's immutable run/artifact evidence, source and digest, reads the fixed ACA app without secret values, and creates a short-lived canonical request bound to the complete app-baseline hash.
3. A human reviewer independently approves the exact request in the designated promotion environment. The recorded approval must be associated with the exact request hash, run, attempt, check-run/job, environment ID, and allowlisted reviewer; the initiator cannot approve their own request.
4. A distinct execute workflow obtains the execute-only OIDC token. It references the request ID and hash. The broker verifies the approval again from GitHub and reserves one execution idempotency key.
5. A single worker fences the operation durably before sending exactly one image-only PATCH. It never retries an ambiguous PATCH. If the request outcome is uncertain, leave it in reconciliation and inspect read-only state; do not manually repeat the PATCH.
6. Completion requires ARM operation success, ready revision, actual serving digest and traffic verification, unchanged non-image configuration, app-level health, and immutable audit append. If any post-PATCH check fails, stop and use the separately reviewed reconciliation/rollback procedure.
7. Status uses a separate OIDC audience and read-only broker route. It cannot call prepare/execute or alter the operation.

## Safe handling and evidence

OIDC tokens and managed-identity access tokens must remain in memory/SDK authorization headers only. Never print tokens, request bodies, claims, GitHub App keys, secret values, storage keys, database credentials, or raw ARM responses containing app configuration. Logs use fixed route labels, request IDs, operation states, and enumerated failure codes only. Persist the request hash and redacted fields, not raw provider responses. Audit objects are create-only and immutable after a separately approved locked retention policy is verified.

Record source and image digest, publication run/attempt, request hash, approver ID, environment/run/check-run IDs, execution run/attempt, ARM client request ID and operation status, old/new revision names, old/new image digests, health contract result, baseline comparison, audit object identifier, timestamps, and workflow links. Do not record user data or secret values.

## Failure and recovery

- **Before durable request reservation:** no operation exists; fix only after verifying no reservation was accepted.
- **Queued but not armed:** the message remains retryable; do not manually delete it. Verify the operation and outbox fence first.
- **Worker lease lost before PATCH:** the queue message must remain available; a later worker re-reads durable state.
- **PATCH may have been sent / client timeout:** state is `RECONCILIATION_REQUIRED`; never repeat PATCH and do not infer success/failure from a client timeout. An operator performs read-only verification of current digest, revision, traffic and full baseline.
- **New revision or health check fails:** no automatic rollback is exposed. Stop changes, keep the change coordinator engaged, and prepare a separate rollback request using the preserved prior revision/image. Rollback requires independent review and its own exact-request production approval.
- **Audit storage unavailable or locked-policy check fails:** readiness is false; do not execute promotion.

Do not provide runnable Azure production commands until IDs, package/identity split, and exact ARM APIs have passed review. The sample interfaces are reference code and are not wired to a production app.
