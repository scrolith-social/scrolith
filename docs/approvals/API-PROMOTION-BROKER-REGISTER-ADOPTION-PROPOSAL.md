# ADR register adoption proposal — API promotion broker

**Status:** Proposed controlled process only. The official Scrolith decision-register location and filing have not been verified.

## Location proposed for owner adoption

Use the existing owner-controlled **Scrolith Project Library** and ask its administrator to establish or identify:

`Governance / Architecture Decision Register / ADR-API-PROMOTION-001 / Revision 2`

This is a proposed path label, not an assertion that the folder exists and not a designation of an official register. The Project Owner must adopt this location or name the existing authoritative register. The coding workspace must not be treated as the authoritative register.

## Access and administration

- Register administrator: named Project Library administrator appointed by the Project Owner; identity and group **UNVERIFIED**.
- Read access: engineering, operations, compliance and reviewers with a documented business need.
- Filing/edit access: register administrator and explicitly delegated governance steward only.
- Decision authority: Project Owner for architecture adoption; a separately identified Security Owner for security-risk decisions; the relevant resource owner for cloud-spend/test/deployment approvals.
- Authors may submit source artifacts but cannot edit/replace an approved record or impersonate its approvers.
- Require organization-managed authentication, MFA, least-privilege groups, access review, audit logs, retention/version history and recovery controls. Do not permit public links or anonymous edits.

## Immutable record and history rules

1. Preserve the exact original `ADR-API-PROMOTION-001-r2.md`, owner-provided approval artifact, decision sheet, change log and handoff manifest as received bytes. Preserve SHA-256 `9fe3920dbf891e27e5e74d2c1288d26ec27767d4057a174d3c5c3ebaad48525c` for the ADR and its verified handoff metadata; do not normalize or edit the original bytes.
2. Store a read-only approved revision and its manifest. Corrections create a new revision or signed addendum with a new identifier/hash; never overwrite history.
3. Each record includes decision ID/revision, exact artifact hashes, source provenance, approver identity/authority, decision scope, conditions/exclusions, UTC timestamp, review record, and links to related PR/source SHAs.
4. Preserve append-only change history, access/download events, approval events, retention and recovery evidence. Record any security-owner disposition as its own signed decision ID, linked to but separate from the architecture ADR.
5. A filing receipt must identify the actual register path/ID, administrator, uploaded object versions, checksums verified in the register, access controls, retention class and timestamp.

## Owner filing action

The Project Owner or delegated register administrator must:

1. Confirm the authoritative existing register or explicitly adopt the proposed Project Library path above.
2. File the original ADR and supplied approval artifacts unchanged with the manifest; verify the ADR SHA-256 against the value above.
3. Record that the owner artifact says **APPROVED WITH CONDITIONS** for architecture adoption, controlled implementation, offline validation and review PRs only. It does not authorize cloud provisioning/spending, cloud tests, production promotion/deployment or rollback.
4. Record the approver's verified identity/authority and provide the durable register URL/record ID and filing receipt.
5. Route the separate [security-owner decision record](../security/API-PROMOTION-BROKER-SECURITY-OWNER-DECISIONS.md) to the verified Security Owner. Do not conflate architecture filing with security approval.

Until the register owner returns the filing receipt, repository documentation must continue to state **filing pending**. No official location or independent security approval is claimed here.
