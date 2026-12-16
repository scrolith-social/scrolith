#!/usr/bin/env python3
"""Canonicalize the runner-specific Trivy CycloneDX metadata component name only."""

from __future__ import annotations

import json
from pathlib import Path
import re
import sys

DIGEST_RE = re.compile(r"sha256:[0-9a-f]{64}\Z")
MAX_BYTES = 64 * 1024 * 1024
RUNNER_PATH_RE = re.compile(r"(?:/home/runner/work/|/Users/runner/|[A-Za-z]:\\Users\\runneradmin\\|[A-Za-z]:\\a\\)", re.IGNORECASE)


def sanitize(document_path: Path, identity_path: Path, output_path: Path) -> dict:
    if document_path.stat().st_size <= 0 or document_path.stat().st_size > MAX_BYTES:
        raise ValueError("CycloneDX input size is outside accepted bounds")
    document = json.loads(document_path.read_text(encoding="utf-8"))
    identity = json.loads(identity_path.read_text(encoding="utf-8"))
    digest = identity.get("ociIndexDigest") if isinstance(identity, dict) else None
    if not isinstance(digest, str) or not DIGEST_RE.fullmatch(digest):
        raise ValueError("verified OCI index identity is invalid")
    if not isinstance(document, dict) or document.get("bomFormat") != "CycloneDX":
        raise ValueError("input is not CycloneDX")
    metadata = document.get("metadata")
    component = metadata.get("component") if isinstance(metadata, dict) else None
    if not isinstance(component, dict) or not isinstance(component.get("name"), str):
        raise ValueError("CycloneDX metadata component name is missing")
    component["name"] = f"api-promotion-broker@{digest}"

    def reject_runner_paths(value: object) -> None:
        if isinstance(value, dict):
            for child in value.values():
                reject_runner_paths(child)
        elif isinstance(value, list):
            for child in value:
                reject_runner_paths(child)
        elif isinstance(value, str) and RUNNER_PATH_RE.search(value):
            raise ValueError("CycloneDX contains an unnormalized runner path")

    reject_runner_paths(document)
    output_path.write_text(json.dumps(document, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    return {
        "bomFormat": "CycloneDX",
        "metadataComponent": component["name"],
        "ociIndexDigest": digest,
        "runnerSpecificFieldNormalized": "metadata.component.name",
        "componentsPreserved": True,
        "dependenciesPreserved": True,
    }


def main() -> None:
    if len(sys.argv) != 4:
        print("CycloneDX sanitization failed: invalid invocation")
        raise SystemExit(1)
    try:
        result = sanitize(Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3]))
        print(json.dumps(result, sort_keys=True))
    except Exception as error:
        print(f"CycloneDX sanitization failed: {type(error).__name__}")
        raise SystemExit(1) from None


if __name__ == "__main__":
    main()
