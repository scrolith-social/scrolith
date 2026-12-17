# New account release-plan checks

This offline check rejects unverified identifiers, mutable image tags, mismatched registry references, reused publisher and deployer client IDs, and missing owner data decisions. The example deliberately fails until independently verified nonsecret identifiers and decision references are available. Never place credentials, connection strings, private keys, tokens or user data in the plan.

The check validates syntax and consistency only. It does not establish that the subscription is the approved new account, that the identities or registry exist, that the image was scanned or published, that OIDC and role assignments are correct, that a decision was authorized, or that a backup is valid. It cannot authorize or execute a deployment. The existing account-specific promotion workflow remains blocked until the new identity and target pins are independently reviewed and updated.

For restoration, record a verified recoverable backup and restoration evidence separately. For a clean first deployment, record the owner's explicit decision after the old data recovery assessment. Neither option is inferred. A separate owner-approved procedure must validate target scope, credentials, permissions, network access, private storage and restoration or initialization before creating a database.

The first launch needs a no-existing-revision procedure with health checks and a way to disable exposure on failure. Later promotions require a verified prior healthy revision and rollback image. No first-launch or promotion operation is automated by this check.
