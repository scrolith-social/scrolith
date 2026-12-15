# ADR-API-PROMOTION-001, Revision 2 — owner decision record

**Status:** OWNER-DIRECTIVE-RECORDED / OFFICIAL-REGISTER-FILING-PENDING
**Decision stated in the owner-provided implementation directive:** APPROVED WITH CONDITIONS
**Decision date stated there:** 2026-12-15
**Authorized scope:** Architecture, implementation, offline tests, and review pull requests.

## Provenance and integrity

The owner-provided directive states that ADR-API-PROMOTION-001 revision 2 is approved with conditions and gives the expected SHA-256 `9fe3920dbf891e27e5e74d2c1288d26ec27767d4057a174d3c5c3ebaad48525c`. The original ADR bytes and an official decision-register entry were not present in this worktree or the supplied directive attachment. Therefore the stated checksum has **not** been independently recomputed, the source ADR has not been authenticated, and this file is a transcription of the owner's directive metadata—not a signature, replacement ADR, or independent approval. The owner/security-governance administrator must file the source record and verify the checksum in the controlled register.

The directive authorizes no production provisioning, Azure spending, disposable Azure testing, production deployment, or rollback execution. Those remain separate decisions. It also requires independent security approval; none is represented by this record.

## Decision-register entry prepared for owner filing

| Field | Record |
|---|---|
| ADR | ADR-API-PROMOTION-001, revision 2 |
| Decision | Approved with conditions, as stated by the owner |
| Approval source | Owner-provided implementation directive, dated 2026-12-15; source ADR/signature record not attached here |
| Expected ADR SHA-256 | `9fe3920dbf891e27e5e74d2c1288d26ec27767d4057a174d3c5c3ebaad48525c` (unverified) |
| Authorized work | Design, implementation, offline validation, review PR preparation |
| Independent security review | Pending; must be recorded by the authorized reviewer |
| Azure infrastructure/spend | Not authorized |
| Disposable Azure tests | Not authorized |
| Production activation/deployment | Not authorized |
| Production rollback | Not authorized; separate approval required |

## Approval boundaries

Architecture approval does not grant implementation authors authority to approve their own security boundary. Implementation authorization does not grant authority to provision infrastructure. A future disposable-cloud approval must identify the subscription, resource scope, operations, time window, spending ceiling, evidence retention, and cleanup owner. Production promotion requires a fresh exact-image request and a distinct environment approval. Rollback requires a separately reviewed and approved operation.

**Owner-controlled filing action:** attach the original ADR revision 2 and approval record to the official register, verify its raw-byte checksum, and add the register reference here. Do not replace this file's current status without that evidence.
