#!/usr/bin/env python3
"""Verify and record the pinned Scrolitha Core OCI image and attestations."""

from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import sys
import tarfile
from typing import Any
from urllib.parse import urlsplit

APPROVED_SOURCE_SHA = "b592a147814420b5a0ebc9055699bf5e389c2e18"
APPROVED_MODEL_MANIFEST_SHA256 = "500a1f067a9f782620b40bee6f7b0c89e17ae61f686b92c24933e4ca4b2b8b41"
SOURCE_REPOSITORY = "github.com/scrolith-social/scrolith"
SLSA_PREDICATE = "https://slsa.dev/provenance/v1"
SPDX_PREDICATE = "https://spdx.dev/Document"

_METADATA_PATH = Path(__file__).with_name("backend_api_oci_metadata.py")
_SPEC = importlib.util.spec_from_file_location("backend_api_oci_metadata", _METADATA_PATH)
if _SPEC is None or _SPEC.loader is None:
    raise RuntimeError("OCI metadata verifier could not be loaded")
_OCI = importlib.util.module_from_spec(_SPEC)
sys.modules[_SPEC.name] = _OCI
_SPEC.loader.exec_module(_OCI)


def verify_source_sha(value: str) -> None:
    if not re.fullmatch(r"[0-9a-f]{40}", value):
        raise ValueError("Source commit must be a full lowercase Git SHA")
    if value != APPROVED_SOURCE_SHA:
        raise ValueError("Source commit differs from the approved Scrolitha Core pin")


def verify_qwen_manifest(path: Path) -> str:
    data = path.read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    if digest != APPROVED_MODEL_MANIFEST_SHA256:
        raise ValueError("Qwen 3 8B manifest differs from the approved immutable manifest")
    manifest = json.loads(data)
    if manifest.get("schemaVersion") != 2:
        raise ValueError("Qwen model manifest has an unexpected schema version")
    if manifest.get("config", {}).get("digest") != "sha256:05a61d37b08453e59290add468e3bb2f688e23a01e967fecb0e2fa41218cea76":
        raise ValueError("Qwen model config digest differs from the reviewed manifest")
    layers = manifest.get("layers")
    if not isinstance(layers, list) or not layers:
        raise ValueError("Qwen model manifest has no model layers")
    model = layers[0]
    if model.get("digest") != "sha256:a3de86cd1c132c822487ededd47a324c50491393e6565cd14bafa40d0b8e686f":
        raise ValueError("Qwen model layer digest differs from the reviewed manifest")
    if model.get("size") != 5225374496:
        raise ValueError("Qwen model layer size differs from the reviewed manifest")
    return digest


def _is_canonical_source_uri(uri: str) -> tuple[bool, str | None]:
    """Accept only the exact canonical GitHub repository URI, never a substring match."""
    candidate = uri[4:] if uri.startswith("git+") else uri
    try:
        parsed = urlsplit(candidate)
        port = parsed.port
    except ValueError:
        return False, None
    if (
        parsed.scheme != "https"
        or parsed.hostname != "github.com"
        or parsed.username is not None
        or parsed.password is not None
        or port is not None
        or parsed.query
        or parsed.path not in {"/scrolith-social/scrolith", "/scrolith-social/scrolith.git"}
    ):
        return False, None
    revision = parsed.fragment.split(":", 1)[0].lower() if parsed.fragment else None
    return True, revision


def _contains_source_reference(value: Any, source_sha: str) -> bool:
    """Require a canonical repository URI and exact commit claim in one provenance dependency."""
    if isinstance(value, dict):
        uri = value.get("uri")
        digest = value.get("digest")
        if isinstance(uri, str):
            canonical_uri, uri_revision = _is_canonical_source_uri(uri)
            if not canonical_uri:
                return any(_contains_source_reference(child, source_sha) for child in value.values())
            if isinstance(digest, dict):
                commit_digests = [
                    item.lower()
                    for key, item in digest.items()
                    if key.lower() in {"gitcommit", "sha1", "commit"} and isinstance(item, str)
                ]
                if commit_digests and not all(commit == source_sha for commit in commit_digests):
                    return False
            else:
                commit_digests = []
            return uri_revision == source_sha or bool(commit_digests)
        return any(_contains_source_reference(child, source_sha) for child in value.values())
    if isinstance(value, list):
        return any(_contains_source_reference(child, source_sha) for child in value)
    return False


def verify_slsa_source(statement: dict[str, Any], source_sha: str, image_manifest_digest: str) -> None:
    if statement.get("predicateType") != SLSA_PREDICATE:
        raise ValueError("Buildx provenance statement has an unexpected predicate type")
    subjects = statement.get("subject")
    expected_sha = image_manifest_digest.removeprefix("sha256:")
    if not isinstance(subjects, list) or not any(
        isinstance(subject, dict)
        and isinstance(subject.get("digest"), dict)
        and subject["digest"].get("sha256") == expected_sha
        for subject in subjects
    ):
        raise ValueError("SLSA provenance subject does not match the scanned OCI platform manifest")
    predicate = statement.get("predicate")
    if not isinstance(predicate, dict):
        raise ValueError("SLSA provenance has no predicate")
    build_definition = predicate.get("buildDefinition")
    if not isinstance(build_definition, dict):
        raise ValueError("SLSA provenance has no build definition")
    resolved = build_definition.get("resolvedDependencies")
    if not _contains_source_reference(resolved, source_sha):
        external = build_definition.get("externalParameters")
        if not _contains_source_reference(external, source_sha):
            raise ValueError("SLSA provenance does not bind the canonical repository to the approved source commit")


def verify_attestation_subject(statement: dict[str, Any], image_manifest_digest: str, label: str) -> None:
    expected_sha = image_manifest_digest.removeprefix("sha256:")
    subjects = statement.get("subject")
    if not isinstance(subjects, list) or not any(
        isinstance(subject, dict)
        and isinstance(subject.get("digest"), dict)
        and subject["digest"].get("sha256") == expected_sha
        for subject in subjects
    ):
        raise ValueError(f"{label} subject does not match the scanned OCI platform manifest")


def _extract_buildx_statements(
    archive_path: Path, image_manifest_digest: str
) -> tuple[dict[str, Any], dict[str, Any]]:
    with tarfile.open(archive_path, "r:*") as archive:
        outer = _OCI._parse_json(_OCI._read_archive_member(archive, "index.json"), "OCI layout index")
        root_descriptor = outer["manifests"][0]
        root_index = _OCI._parse_json(
            _OCI._read_blob(archive, root_descriptor["digest"], "OCI root index", root_descriptor["size"]),
            "OCI root index",
        )
        provenance: dict[str, Any] | None = None
        sbom: dict[str, Any] | None = None
        for descriptor in root_index.get("manifests", []):
            platform = descriptor.get("platform") or {}
            if (platform.get("os"), platform.get("architecture")) != ("unknown", "unknown"):
                continue
            manifest = _OCI._parse_json(
                _OCI._read_blob(archive, descriptor["digest"], "Buildx attestation manifest", descriptor["size"]),
                "Buildx attestation manifest",
            )
            manifest_subject = manifest.get("subject")
            if not isinstance(manifest_subject, dict) or manifest_subject.get("digest") != image_manifest_digest:
                raise ValueError("Buildx attestation manifest subject does not match the scanned OCI platform manifest")
            for layer in manifest.get("layers", []):
                annotations = layer.get("annotations") or {}
                predicate_type = annotations.get("in-toto.io/predicate-type")
                if predicate_type not in (SLSA_PREDICATE, SPDX_PREDICATE):
                    continue
                payload = _OCI._parse_json(
                    _OCI._read_blob(archive, layer["digest"], "Buildx attestation statement", layer["size"]),
                    "Buildx attestation statement",
                )
                if payload.get("predicateType") != predicate_type:
                    raise ValueError("Buildx attestation annotation and statement predicate do not match")
                if predicate_type == SLSA_PREDICATE:
                    if provenance is not None:
                        raise ValueError("OCI archive contains ambiguous duplicate SLSA provenance statements")
                    provenance = payload
                elif predicate_type == SPDX_PREDICATE:
                    if sbom is not None:
                        raise ValueError("OCI archive contains ambiguous duplicate SPDX SBOM statements")
                    sbom = payload
        if provenance is None:
            raise ValueError("Buildx SLSA provenance statement is missing")
        if sbom is None:
            raise ValueError("Buildx SPDX SBOM statement is missing")
        return provenance, sbom


def record_core_evidence(
    archive_path: Path,
    metadata_path: Path,
    source_sha: str,
    source_dir: Path,
    evidence_dir: Path,
) -> dict[str, str]:
    verify_source_sha(source_sha)
    dockerfile = source_dir / "Dockerfile"
    manifest_path = source_dir / "model-manifests" / "qwen3-8b.json"
    if not dockerfile.is_file():
        raise ValueError("Pinned Core Dockerfile is missing")
    manifest_sha = verify_qwen_manifest(manifest_path)
    dockerfile_text = dockerfile.read_text(encoding="utf-8")
    if "SCROLITHA_OLLAMA_MODEL=qwen3:8b" not in dockerfile_text or "ollama pull qwen3:8b" not in dockerfile_text:
        raise ValueError("Pinned Core Dockerfile does not build and configure Qwen 3 8B")
    metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
    image = _OCI.inspect_oci_archive(archive_path, metadata)
    provenance, sbom = _extract_buildx_statements(archive_path, image["platformManifestDigest"])
    verify_slsa_source(provenance, source_sha, image["platformManifestDigest"])
    verify_attestation_subject(sbom, image["platformManifestDigest"], "SPDX SBOM")
    archive_hasher = hashlib.sha256()
    with archive_path.open("rb") as archive_file:
        for chunk in iter(lambda: archive_file.read(1024 * 1024), b""):
            archive_hasher.update(chunk)
    archive_sha = archive_hasher.hexdigest()
    dockerfile_sha = hashlib.sha256(dockerfile.read_bytes()).hexdigest()
    image.update(
        {
            "sourceCommit": source_sha,
            "sourceRepository": "https://github.com/scrolith-social/scrolith",
            "coreDockerfileSha256": dockerfile_sha,
            "qwenModel": "qwen3:8b",
            "qwenManifestSha256": manifest_sha,
            "ociArchiveSha256": archive_sha,
        }
    )
    evidence_dir.mkdir(parents=True, exist_ok=True)
    (evidence_dir / "image-identity.json").write_text(json.dumps(image, indent=2) + "\n", encoding="utf-8")
    build_record = {
        "builder": "GitHub Actions larger runner / Docker Buildx OCI output",
        "workflowRunId": os.environ.get("GITHUB_RUN_ID"),
        "workflowRunAttempt": os.environ.get("GITHUB_RUN_ATTEMPT"),
        "sourceCommit": source_sha,
        "sourceRepository": "https://github.com/scrolith-social/scrolith",
        "qwenModel": "qwen3:8b",
        "qwenManifestSha256": manifest_sha,
        "dockerfileSha256": dockerfile_sha,
        "buildMetadata": metadata,
        "image": image,
        "slsaProvenanceStatement": provenance,
    }
    (evidence_dir / "build-provenance.json").write_text(json.dumps(build_record, indent=2) + "\n", encoding="utf-8")
    (evidence_dir / "sbom.spdx.json").write_text(json.dumps(sbom, indent=2) + "\n", encoding="utf-8")
    (evidence_dir / "oci-archive.sha256").write_text(f"{archive_sha}  {archive_path.name}\n", encoding="utf-8")
    return image


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", required=True, type=Path)
    parser.add_argument("--metadata-file", required=True, type=Path)
    parser.add_argument("--source-sha", required=True)
    parser.add_argument("--source-dir", required=True, type=Path)
    parser.add_argument("--evidence-dir", required=True, type=Path)
    args = parser.parse_args()
    try:
        image = record_core_evidence(
            args.archive,
            args.metadata_file,
            args.source_sha,
            args.source_dir,
            args.evidence_dir,
        )
    except (OSError, tarfile.TarError, ValueError, KeyError, json.JSONDecodeError) as error:
        print(f"Core OCI evidence verification failed: {error}", file=sys.stderr)
        return 2
    output_path = os.environ.get("GITHUB_OUTPUT")
    if output_path:
        with Path(output_path).open("a", encoding="utf-8") as output:
            output.write(f"image_digest={image['imageDigest']}\n")
    print(f"Verified pinned Core source and OCI image digest: {image['imageDigest']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
