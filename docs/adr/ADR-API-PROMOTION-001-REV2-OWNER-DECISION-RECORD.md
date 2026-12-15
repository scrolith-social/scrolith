# ADR-API-PROMOTION-001, Revision 2 — prepared owner decision-register entry

**Decision recorded in supplied approval artifact:** APPROVED WITH CONDITIONS
**Approval artifact date:** December 15, 2026 (Asia/Manila)
**Exact authorized scope:** Architecture adoption, controlled implementation, and offline validation.
**Official register filing:** PENDING; no register URI or adopted entry is available in this PR.
**Independent security-owner approval:** PENDING.

This file is a prepared register entry and provenance record. It is not itself the official decision-register filing, a cryptographic signature, or an independent security approval.

## Decision and scope

The owner-provided approval artifact records the decision **“APPROVED WITH CONDITIONS”** for ADR-API-PROMOTION-001 revision 2. It authorizes architecture adoption, controlled implementation, offline validation, and independently reviewed pull requests. It does not authorize Azure provisioning, spending, cloud tests, production promotion/deployment, production rollback, or changes to production resources or settings. Those actions require separate approvals.

The artifact states the following architecture conditions, preserved here without expanding their authority:

- GitHub has no direct Container App write permission; use a dedicated, independently controlled deployment broker with minimum resource-level update authority.
- Broker code, policy, identity, and administration require separate control and security review.
- Each future promotion uses one immutable request, run attempt 1, an independent reviewer, and an exact request-hash approval. A completed publication approval is not a promotion approval.
- Production execution requires a documented single-writer process and explicit acceptance by the authorized security owner of the remaining out-of-band writer race.
- Preserve the recorded vulnerability-only publication evidence and its limitations; do not imply secret or misconfiguration scan coverage.
- Permit at most one update submission per approved request. Ambiguous outcomes require read-only reconciliation; rollback requires a separate reviewed and approved request.
- The hosting/network, resource inventory, identities/permissions, retention, cost, operational ownership, disposable tests, and future production promotion remain separately gated.

The owner approval artifact provisionally accepts public HTTPS with strict GitHub OIDC as a design option, but expressly leaves final ingress and isolation to security review. The current PR scaffold instead configures internal app ingress and does not provide a verified GitHub Actions network path. No final ingress decision is represented here.

## Original-byte provenance and checksums

The handoff manifest says the ADR, owner decision sheet, and change log were materialized as raw files from the Scrolith Project Library; it identifies the owner approval as the original uploaded text attachment. The ZIP and each uncompressed entry were independently hashed in this workspace. These hashes verify byte integrity of the supplied handoff; the manifest does not independently authenticate the source system, the submitter's identity, or the submitter's authority.

| Handoff item | Bytes | SHA-256 | Provenance/disposition |
|---|---:|---|---|
| `ADR-API-PROMOTION-001-r2.md` | 129,074 | `9fe3920dbf891e27e5e74d2c1288d26ec27767d4057a174d3c5c3ebaad48525c` | Matches the reported original ADR revision 2 hash. |
| `ADR-API-PROMOTION-001-owner-decisions.md` | 11,739 | `6cf3a58b419b6e6d6e391b6b61f87394cbac67e3091e3db3f430d6118e3a36a6` | Handoff identifies this as an unsigned sheet; it says its decisions are pending and is not security approval. |
| `ADR-API-PROMOTION-001-change-log.md` | 4,889 | `dca67df0f895d0b4727d2ed2945405aee1e23a293a1149d86322b145c2352bf8` | Hash of supplied handoff entry. |
| `SCROLITH-OWNER-ARCHITECTURE-APPROVAL-as-uploaded.txt` | 12,798 | `b4db2a84aab85ea5414da2d026b610ceb2f01e12d4d49b704735fa1a22d4c55d` | Exact-byte owner-provided approval artifact; contents record the decision and limits above. |
| `HANDOFF-MANIFEST.txt` | 1,762 | `00d36269e73f84927a8370c488b6e5ec7038f6b3decb6f4d217edd5d750cfe45` | Provenance statements and limitations as supplied. |
| `Scrolith-ADR-API-PROMOTION-001-r2-HANDOFF.zip` | 57,334 | `e6fa4724427fe4ad80a338d180e01752ac6a968efd0eb56e40f7b873744d1767` | Exact received ZIP bytes. |

The owner approval artifact names the approving authority as “Scrolith Project Owner” and says the project owner must confirm adoption into the approved decision register. This workspace cannot independently authenticate that identity or authority. The approval artifact is not a signed security-owner review. The accompanying decision sheet is unsigned and explicitly pending.

## Prepared register fields

| Register field | Prepared value |
|---|---|
| Decision ID/revision | ADR-API-PROMOTION-001, revision 2 |
| Decision | APPROVED WITH CONDITIONS, as recorded by the supplied owner approval artifact |
| Original ADR SHA-256 | `9fe3920dbf891e27e5e74d2c1288d26ec27767d4057a174d3c5c3ebaad48525c` |
| Decision date | December 15, 2026 (Asia/Manila), as stated in the approval artifact; no precise timestamp was supplied |
| Authorized activities | Architecture adoption, controlled implementation, offline validation, and review PRs |
| Explicitly excluded | Azure provisioning/spending, cloud tests, production deploy/promotion/rollback, and production changes |
| Conditions | Independently controlled broker boundary; security review; separate provisioning/test authorization; one-shot mutation and reconciliation; separate rollback authorization; all other conditions summarized above |
| Official register URL / record ID | Not supplied or located; owner-controlled filing remains pending |
| Security-owner review | Pending, separately from the owner architecture decision |

## Filing and approval state

The source checksum is verified. The official decision-register filing is **not verified and has not been performed from this workspace**. The connected project sources available to this task did not expose an authoritative register destination or record ID. The owner or register administrator must file the original ADR and approval artifact through the controlled process, verify the source checksum there, record the authorized actor/date, and provide the durable register URL/ID. Do not change the filing state to complete without that evidence.

The security decision sheet remains unsigned/pending. An authorized independent security owner must review the final broker source and explicitly disposition residual risks; the owner architecture decision does not satisfy that gate.

## Separate authorization gates

Architecture approval and offline implementation do not authorize cloud activity. Before any cloud test or provisioning, the owner/platform/security authorities must separately record the exact subscription/resource scopes, operations, identities, network path, time window, spending/budget alert plan, evidence retention, and cleanup owner. Production promotion requires a new immutable request and a distinct exact-request approval. Rollback is a separate request and approval.
