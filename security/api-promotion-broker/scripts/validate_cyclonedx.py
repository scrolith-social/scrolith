#!/usr/bin/env python3
"""Validate Trivy's CycloneDX JSON and emit only source-bound safe metadata."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
import re
import sys
from typing import Any

MAX_SBOM_BYTES = 64 * 1024 * 1024
SHA_RE = re.compile(r"[0-9a-f]{40}\Z")
DIGEST_RE = re.compile(r"sha256:[0-9a-f]{64}\Z")


def validate(sbom_path: Path, identity_path: Path, expected_source: str,
             scanner_version: str) -> dict[str, Any]:
    size = sbom_path.stat().st_size
    if size <= 0 or size > MAX_SBOM_BYTES:
        raise ValueError("CycloneDX document size is outside the accepted bounds")
    raw = sbom_path.read_bytes()
    document = json.loads(raw)
    if not isinstance(document, dict) or document.get("bomFormat") != "CycloneDX":
        raise ValueError("document is not CycloneDX JSON")
    spec_version = document.get("specVersion")
    if not isinstance(spec_version, str) or not re.fullmatch(r"\d+\.\d+", spec_version):
        raise ValueError("CycloneDX specification version is invalid")
    version = document.get("version")
    if not isinstance(version, int) or isinstance(version, bool) or version < 1:
        raise ValueError("CycloneDX document version is invalid")
    components = document.get("components")
    dependencies = document.get("dependencies", [])
    metadata = document.get("metadata", {})
    if not isinstance(components, list) or not components or any(not isinstance(item, dict) for item in components):
        raise ValueError("CycloneDX component inventory is missing or malformed")
    if not isinstance(dependencies, list) or any(not isinstance(item, dict) for item in dependencies):
        raise ValueError("CycloneDX dependency inventory is malformed")
    if not isinstance(metadata, dict):
        raise ValueError("CycloneDX metadata is malformed")

    identity = json.loads(identity_path.read_text(encoding="utf-8"))
    source = identity.get("sourceCommit")
    index_digest = identity.get("ociIndexDigest")
    platform_digest = identity.get("platformManifestDigest")
    archive_sha = identity.get("ociArchiveSha256")
    if (not isinstance(expected_source, str) or not SHA_RE.fullmatch(expected_source) or
            not isinstance(source, str) or not SHA_RE.fullmatch(source) or source != expected_source or
            not isinstance(index_digest, str) or not DIGEST_RE.fullmatch(index_digest) or
            not isinstance(platform_digest, str) or not DIGEST_RE.fullmatch(platform_digest) or
            not isinstance(archive_sha, str) or not re.fullmatch(r"[0-9a-f]{64}", archive_sha) or
            identity.get("platform") != "linux/amd64"):
        raise ValueError("verified OCI identity is incomplete")
    component = metadata.get("component")
    if (not isinstance(component, dict) or
            component.get("name") != f"api-promotion-broker@{index_digest}"):
        raise ValueError("CycloneDX runner metadata was not canonicalized to the OCI identity")
    if not re.fullmatch(r"\d+\.\d+\.\d+", scanner_version):
        raise ValueError("Trivy version is invalid")

    return {
        "bomFormat": "CycloneDX",
        "specVersion": spec_version,
        "documentVersion": version,
        "componentCount": len(components),
        "dependencyCount": len(dependencies),
        "sbomSha256": hashlib.sha256(raw).hexdigest(),
        "scanner": f"Trivy {scanner_version}",
        "sourceCommit": source,
        "ociIndexDigest": index_digest,
        "platformManifestDigest": platform_digest,
        "ociArchiveSha256": archive_sha,
        "platform": "linux/amd64",
    }


def main() -> None:
    if len(sys.argv) != 6:
        print("CycloneDX validation failed: invalid invocation")
        raise SystemExit(1)
    sbom_path, identity_path, expected_source, scanner_version, output_path = sys.argv[1:]
    try:
        result = validate(Path(sbom_path), Path(identity_path), expected_source, scanner_version)
        Path(output_path).write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
        print("CycloneDX JSON schema shape and source-bound identity validated")
    except Exception as error:
        # Exception text can contain attacker-controlled input. Emit only its type.
        print(f"CycloneDX validation failed: {type(error).__name__}")
        raise SystemExit(1) from None


if __name__ == "__main__":
    main()
