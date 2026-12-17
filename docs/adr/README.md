# Scrolith architecture decision register

This version-controlled `docs/adr/` directory is Scrolith's architecture decision register, as authorized by Project Owner Ibrahim Muhammed Jibrin. A decision is filed when its reviewed change is merged to protected `main`; a draft PR is not a filed decision.

The Project Owner also serves as Service Owner and Register Custodian. The custodian preserves accepted records and indexes amendments as new revisions instead of silently replacing accepted history. Git commit history and protected pull requests record authorship, review, and change. Never store credentials, secret values, or personal data here.

Architecture approval does not replace an approval required by enforced repository policy, protected environment authorization, or a security exception. Each decision must state its operational boundaries.

## Accepted decisions

| Decision | Status | Scope |
|---|---|---|
| [ADR-API-PROMOTION-001](ADR-API-PROMOTION-001.md) | Owner-approved with conditions; register filing takes effect when the reviewed PR is merged | Direct GitHub Actions Azure OIDC promotion of the already-published immutable Scrolith API image. |

The original ADR Revision 2 checksum was verified in the project handoff. The hash recorded in the amendment identifies that original source; the amendment is not the original-byte artifact.
