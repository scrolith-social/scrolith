# API promotion broker — implementation status

**Code status:** Offline reference implementation and closed IaC proposal prepared for independent review.
**Owner architecture decision:** The received approval artifact records ADR-API-PROMOTION-001 revision 2 as APPROVED WITH CONDITIONS for architecture adoption, controlled implementation, and offline validation. Its supplied-byte checksum is verified; official register adoption and artifact-authority authentication are not established here.
**Production runtime:** Not wired, provisioned, or authorized.
**Azure changes / permissions / spend:** None.

## Components in the review package

- Strict source-bound promotion request and canonical JSON hash.
- Route-specific GitHub Actions OIDC policy and replay checks; workflow/subject/environment pins remain `UNVERIFIED`.
- Exact independent approval verification model, including run, attempt, check-run, environment, reviewer and request-hash binding.
- Durable table reservation, outbox/queue arming, worker leases, idempotency, one-shot PATCH fence and read-only reconciliation.
- Image-only ACA patch construction that preserves the full container array and checks full baseline before and after the image change.
- Generic health/readiness and redacted structured error logging; no rollback route.
- Closed Bicep resource and authorization scaffolds in `infra/api-promotion-broker*.bicep`. Both templates constrain `deploymentGate` to `UNVERIFIED`, and all resource/role declarations are conditional. They are not deployable with current values and are not an approved final IaC plan.

## Required follow-up before any enablement

1. Establish the independently controlled broker release boundary and implement a deployment composition root with separate app identities. The checked-in modules currently require injected adapters and are not a runnable production service.
2. Verify every role operation and assignment scope in the actual tenant/subscription; prove forbidden actions are denied in an approved disposable scope.
3. Verify the exact GitHub OIDC subject, workflow SHA/ref, environment identities and API approval records, including behavior of request-specific environment approval comments.
4. Select the existing environment/network, verify private ingress/DNS and private runner route, finalize health endpoints, sizing and cost limits.
5. Approve audit-retention duration and perform an operator-controlled locked-policy setup, then prove runtime append/readiness and deny delete/update.
6. Complete owner-controlled filing of the original ADR and approval artifact in the official decision register, with a durable register URL/ID and authorized actor/date. The ADR source SHA-256 is verified in the supplied handoff; register filing is still pending.
7. Obtain independent security review, infrastructure/spend approval, disposable-test approval, and a separate future production promotion approval. The unsigned owner decision sheet is not an independent security approval.

## Review boundary and architectural decision

PR #250 is a reference package, not a runnable or deployable broker. It contains deterministic modules and closed IaC scaffolds but no composition root, production adapters/wiring, container image, independently controlled source/release boundary, or verified runtime identity pins. Do not deploy privileged broker code from the normal Scrolith application repository. A security-owned repository/release boundary must be established and reviewed before runtime implementation can be accepted.

The owner approval artifact provisionally accepts public HTTPS plus strict GitHub OIDC as a design option, while requiring security review of final ingress/isolation. This PR's IaC currently specifies internal ingress. No private GitHub Actions route has been verified, so the ingress choice and request path remain open design decisions; do not silently change either.

The source review identifies a residual time-of-check/time-of-use race: the ARM client rereads and hashes the API baseline immediately before one PATCH, but does not use a conditional ETag write. The exact-app `Microsoft.App/containerApps/write` permission is not field-scoped; code constructs the image-only patch and post-checks the full baseline, but Azure RBAC does not prevent another authorized writer from changing fields. Production use therefore still requires a verified single-writer freeze and security-owner acceptance of the residual race. No automatic rollback is implemented; an uncertain or unhealthy result requires read-only reconciliation and a separately authorized rollback request.

The GitHub approval, OIDC, Tables/Queues/Blob, ARM, readiness, and ingress behavior has only offline/mock coverage. No live cloud semantics are established. The existing successful API image remains the approved immutable reference recorded in the security review; its prior scan was vulnerability-only, the database timestamp is unavailable, and the SBOM has not been independently inspected.

The reference package cannot be activated by changing environment variables: missing or `UNVERIFIED` policy values must fail closed. The current source package has no entrypoint that reads real pins or contacts Azure/GitHub. Do not describe the broker as deployed or operational.
