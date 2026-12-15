# API promotion broker source and release separation proposal

**Status: PROPOSAL ONLY — no privileged broker runtime or independent release boundary is established.**

## Current boundary

The broker reference code and the Scrolith application share `scrolith-social/scrolith`. Contributors and workflows able to change this repository can change both ordinary application source and the broker source. A protected environment approval can gate a job, but it does not by itself make source governance independent of the application repository. The repository's main branch protection endpoint returned no configured protection; no repository rulesets were returned. Organization ruleset inspection was unavailable to the current GitHub credential, so organization-level policy is not determined.

PR #250 is an offline reference package and review material. It has no production identity values, active credential, deployable composition root, container image, or verified Azure assignment. Its IaC is closed by default. The separate `offline-reference-runtime.mjs` is a synthetic-fixture harness that binds to loopback; it does not verify GitHub OIDC tokens or instantiate Azure adapters. Neither artifact is suitable for deployment or production authority.

## Required independent boundary

Before implementing or operating a privileged broker, the owner and security authority should select and record:

1. A security-owned repository or equivalent control plane whose administrators and required reviewers are independent of routine Scrolith application changes.
2. Repository-level rules requiring protected default-branch changes, independent security approval, signed/pinned workflow dependencies, and no contributor-controlled production workflow edits.
3. A broker-specific identity and federated credential restricted to the exact security repository, protected branch, workflow path, and environment. No identity, client ID, subject, or role is approved by this proposal.
4. A separately governed, immutable broker image release with provenance, SBOM, unsuppressed scans, retention, and a production environment approval. The application repository must not be able to publish or replace that broker image.
5. Exact target-scoped Azure permissions and a tested change-freeze/single-writer procedure. The current app-level image update permission is not field-scoped; competing writers and ambiguous ARM outcomes remain explicit risks.
6. An independent audit/state service, bounded retention, access review, incident response, and separately reviewed rollback authorization.

## Offline implementation boundary

The package may continue development and tests only with injected synthetic fixtures and adapters. Tests must make no cloud requests, use no Azure credentials, and use only loopback networking. Production assembly, credential resolution, token issuance, Azure identity wiring, container packaging, and privileged deployment remain excluded until the security-owned boundary and approvals exist.

Acceptance evidence for the offline harness is not evidence of GitHub OIDC, Azure RBAC/ABAC, Container Apps behavior, network isolation, or production deployment safety.

## Owner decisions required

- Identify the security owner and security-controlled repository/control plane; record its administrators and reviewers.
- Have an organization administrator verify effective repository and organization rulesets, including permissions not visible to the current integration.
- Approve the independent identity, federated claims, exact role scopes, runtime network path, data retention, hosting cost, and operations ownership in the official decision register.
- Complete a separate disposable-cloud test authorization before any cloud-connected test or provisioning.
- Require a new exact-request approval before production promotion and a separate approval for rollback.

Until those decisions are recorded and verified, the only permitted broker work in this repository remains nonprivileged offline reference development. No production API image, Container App, traffic, database, setting, identity, or secret is changed by this proposal.
