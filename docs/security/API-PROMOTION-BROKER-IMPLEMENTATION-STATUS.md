# API promotion broker — implementation status

**Code status:** Offline reference implementation and closed IaC proposal prepared for independent review.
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
6. Independently verify original ADR bytes and register filing; obtain security, infrastructure/spend, disposable-test and production approvals.

The reference package cannot be activated by changing environment variables: missing or `UNVERIFIED` policy values must fail closed. The current source package has no entrypoint that reads real pins or contacts Azure/GitHub. Do not describe the broker as deployed or operational.
