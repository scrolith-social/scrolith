#!/usr/bin/env python3
"""Fail-closed verification of the retained, already-published API release evidence."""

from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import sys
from typing import Any, Callable

sys.path.insert(0, str(Path(__file__).resolve().parent))
from backend_api_oci_metadata import inspect_oci_archive

SOURCE_SHA = "ab145b9bdf6902f8d1b19d7d5f06843ab580d355"
FRONTEND_GITLINK = "97a00403fc2c95ca560731fa1bd8038b704ca391"
IMAGE_DIGEST = "sha256:53fd94a7d55dec31e9e23d2a5ba8f6981d854750db70a9e4bf1aba5f1dd7fb63"
PLATFORM_MANIFEST_DIGEST = "sha256:40942e39ea4e7d9605549728c1bc1b488a327c3a2ac995b09948fa40eb2d3d0b"
IMAGE_CONFIG_DIGEST = "sha256:aeef25fd393ce73c3c3975365dd347a88480a629584f1fb06be7cc6a916fcdef"
OCI_ARCHIVE_SHA256 = "a0d1edf391cf8433377f0885ba401f5c44bd09eaa08e032ca9c043b07b6c23d6"
BUILD_RUN_ID = "49266663948"
BUILD_RUN_ATTEMPT = "1"
REGISTRY = "scrolithprodsea2026.azurecr.io"
REPOSITORY = "scrolith-backend-runtime"
RELEASE_TAG = "api-ab145b9bdf6902f8d1b19d7d5f06843ab580d355-49266663948-1"
TRIVY_VERSION = "0.76.2"
SEVERITIES = ("UNKNOWN", "LOW", "MEDIUM", "HIGH", "CRITICAL")
BUILD_COMMAND = (
    "docker buildx build --pull --no-cache --platform linux/amd64 --target runtime "
    "--provenance=mode=max --sbom=true --output type=oci --file deploy/docker/backend.Dockerfile ."
)
EXPECTED_IDENTITY = {
    "imageDigest": IMAGE_DIGEST,
    "platformManifestDigest": PLATFORM_MANIFEST_DIGEST,
    "imageConfigDigest": IMAGE_CONFIG_DIGEST,
    "platform": "linux/amd64",
    "sourceCommit": SOURCE_SHA,
    "frontendGitlink": FRONTEND_GITLINK,
    "ociArchiveSha256": OCI_ARCHIVE_SHA256,
    "dockerfile": "deploy/docker/backend.Dockerfile",
}


class EvidenceError(ValueError):
    """A mismatch in retained release evidence; messages intentionally avoid file contents."""


def _read_json(path: Path, label: str) -> dict[str, Any]:
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        raise EvidenceError(f"{label} is missing or invalid JSON") from error
    if not isinstance(value, dict):
        raise EvidenceError(f"{label} is not a JSON object")
    return value


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    try:
        with path.open("rb") as stream:
            for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                digest.update(chunk)
    except OSError as error:
        raise EvidenceError("Required evidence file is unavailable") from error
    return digest.hexdigest()


def _scan_findings(report: dict[str, Any]) -> dict[str, int]:
    counts = {severity: 0 for severity in SEVERITIES}
    results = report.get("Results")
    if not isinstance(results, list):
        raise EvidenceError("Trivy report has no parsed Results array")
    for result in results:
        if not isinstance(result, dict):
            raise EvidenceError("Trivy report contains an invalid result")
        vulnerabilities = result.get("Vulnerabilities") or []
        if not isinstance(vulnerabilities, list):
            raise EvidenceError("Trivy report contains an invalid vulnerability list")
        for vulnerability in vulnerabilities:
            if not isinstance(vulnerability, dict):
                raise EvidenceError("Trivy report contains an invalid finding")
            severity = vulnerability.get("Severity") or "UNKNOWN"
            if severity not in counts:
                severity = "UNKNOWN"
            counts[severity] += 1
    return counts


def _verify_scan(evidence: Path, prefix: str, expected_digest: str) -> None:
    summary = _read_json(evidence / f"{prefix}trivy-summary.json", f"{prefix}Trivy summary")
    report = _read_json(evidence / f"{prefix}trivy-report.json", f"{prefix}Trivy report")
    if summary.get("imageDigest") != expected_digest:
        raise EvidenceError(f"{prefix}Trivy summary is not bound to the approved digest")
    if summary.get("scanner") != f"Trivy {TRIVY_VERSION}":
        raise EvidenceError(f"{prefix}Trivy scanner version differs from the retained release record")
    if summary.get("exitCode") != 0 or summary.get("findingCount") != 0:
        raise EvidenceError(f"{prefix}Trivy scan did not pass with zero findings")
    if summary.get("scanStatus") != "completed-no-findings" or summary.get("noSuppressions") is not True:
        raise EvidenceError(f"{prefix}Trivy scan is suppressed or incomplete")
    if summary.get("severityCounts") != {severity: 0 for severity in SEVERITIES}:
        raise EvidenceError(f"{prefix}Trivy severity summary is not zero at all levels")
    if summary.get("findings") != [] or not isinstance(summary.get("database"), dict):
        raise EvidenceError(f"{prefix}Trivy summary lacks complete report metadata")
    if not isinstance(report.get("Metadata"), dict):
        raise EvidenceError(f"{prefix}Trivy raw report lacks scanner metadata")
    if any(_scan_findings(report).values()):
        raise EvidenceError(f"{prefix}Trivy raw report contains vulnerabilities")


def _verify_sbom(evidence: Path) -> None:
    sbom = _read_json(evidence / "image-sbom.cdx.json", "CycloneDX SBOM")
    if sbom.get("bomFormat") != "CycloneDX" or sbom.get("specVersion") != "1.7":
        raise EvidenceError("CycloneDX SBOM format or version is unexpected")
    components = sbom.get("components")
    if not isinstance(components, list) or not components:
        raise EvidenceError("CycloneDX SBOM contains no package inventory")
    tools = (sbom.get("metadata") or {}).get("tools") or {}
    tool_components = tools.get("components") if isinstance(tools, dict) else None
    if not isinstance(tool_components, list) or not any(
        item.get("name") == "trivy" and item.get("version") == TRIVY_VERSION
        for item in tool_components if isinstance(item, dict)
    ):
        raise EvidenceError("CycloneDX SBOM does not identify the retained Trivy generator")


def _validate_index(raw_manifest: bytes) -> None:
    try:
        manifest = json.loads(raw_manifest)
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise EvidenceError("Registry manifest is invalid JSON") from error
    if manifest.get("mediaType") != "application/vnd.oci.image.index.v1+json":
        raise EvidenceError("Registry manifest is not the approved OCI image index")
    matching = [item for item in manifest.get("manifests", [])
                if item.get("platform") == {"architecture": "amd64", "os": "linux"}]
    if len(matching) != 1 or matching[0].get("digest") != PLATFORM_MANIFEST_DIGEST:
        raise EvidenceError("Registry index does not contain the approved linux/amd64 manifest")


def verify_release_evidence(
    build_dir: Path,
    publication_dir: Path,
    source_dir: Path,
    *,
    oci_inspector: Callable[[Path, dict[str, Any]], dict[str, str]] = inspect_oci_archive,
    manifest_digest_calculator: Callable[[bytes], str] = lambda raw: f"sha256:{hashlib.sha256(raw).hexdigest()}",
    expected_archive_sha256: str = OCI_ARCHIVE_SHA256,
) -> dict[str, Any]:
    build_evidence = build_dir / "backend-api-release-evidence"
    archive = build_dir / "scrolith-backend-runtime.oci.tar"
    identity = _read_json(build_evidence / "image-identity.json", "Build image identity")
    provenance = _read_json(build_evidence / "build-provenance.json", "Build provenance")
    metadata = _read_json(build_evidence / "build-metadata.json", "Build metadata")

    expected_identity = {**EXPECTED_IDENTITY, "ociArchiveSha256": expected_archive_sha256}
    for key, expected in expected_identity.items():
        if identity.get(key) != expected:
            raise EvidenceError(f"Build image identity has an unexpected {key}")
    if provenance.get("sourceCommit") != SOURCE_SHA or provenance.get("frontendGitlink") != FRONTEND_GITLINK:
        raise EvidenceError("Build provenance does not match the approved source tree")
    if str(provenance.get("workflowRunId")) != BUILD_RUN_ID or str(provenance.get("workflowRunAttempt")) != BUILD_RUN_ATTEMPT:
        raise EvidenceError("Build provenance does not match the approved workflow run")
    if provenance.get("builder") != "GitHub-hosted ubuntu-24.04 / Docker Buildx":
        raise EvidenceError("Build provenance has an unexpected builder")
    if provenance.get("buildCommand") != BUILD_COMMAND or provenance.get("buildMetadata") != metadata:
        raise EvidenceError("Build command or metadata differs from the retained release record")
    if provenance.get("image") != identity:
        raise EvidenceError("Build provenance and image identity disagree")
    dockerfile = source_dir / "deploy" / "docker" / "backend.Dockerfile"
    if _sha256(dockerfile) != provenance.get("dockerfileSha256"):
        raise EvidenceError("Checked-out source Dockerfile differs from the reviewed build provenance")
    actual_archive_sha = _sha256(archive)
    if actual_archive_sha != expected_archive_sha256 or actual_archive_sha != identity.get("ociArchiveSha256"):
        raise EvidenceError("Build OCI archive checksum differs from the approved release evidence")
    checksum_text = (build_evidence / "oci-archive.sha256").read_text(encoding="utf-8").strip()
    if checksum_text != f"{expected_archive_sha256}  scrolith-backend-runtime.oci.tar":
        raise EvidenceError("Build OCI checksum record does not match the archive")

    computed = oci_inspector(archive, metadata)
    if computed != {
        "imageDigest": IMAGE_DIGEST,
        "platformManifestDigest": PLATFORM_MANIFEST_DIGEST,
        "imageConfigDigest": IMAGE_CONFIG_DIGEST,
        "platform": "linux/amd64",
    }:
        raise EvidenceError("OCI archive content does not match the approved image identity")

    _verify_sbom(build_evidence)
    _verify_scan(build_evidence, "", IMAGE_DIGEST)

    published_identity = _read_json(publication_dir / "acr-image-identity.json", "Published ACR identity")
    expected_published = {
        "registry": REGISTRY,
        "repository": REPOSITORY,
        "tag": RELEASE_TAG,
        "digest": IMAGE_DIGEST,
        "sourceCommit": SOURCE_SHA,
    }
    if published_identity != expected_published:
        raise EvidenceError("Publication identity differs from the approved registry image")
    if (publication_dir / "skopeo-pushed-digest.txt").read_text(encoding="utf-8").strip() != IMAGE_DIGEST:
        raise EvidenceError("Publisher digest record differs from the approved image digest")
    request_lines = (publication_dir / "publish-request.txt").read_text(encoding="utf-8").splitlines()
    if request_lines != [
        f"sourceSHA={SOURCE_SHA}",
        f"releaseTag={RELEASE_TAG}",
        f"expectedDigest={IMAGE_DIGEST}",
    ]:
        raise EvidenceError("Publication request record differs from the approved source and digest")
    raw_manifest = (publication_dir / "acr-manifest.json").read_bytes()
    if manifest_digest_calculator(raw_manifest) != IMAGE_DIGEST:
        raise EvidenceError("Retained registry manifest bytes do not hash to the approved digest")
    _validate_index(raw_manifest)
    _verify_scan(publication_dir, "post-push-", IMAGE_DIGEST)

    return {
        "sourceCommit": SOURCE_SHA,
        "frontendGitlink": FRONTEND_GITLINK,
        "buildRunId": BUILD_RUN_ID,
        "buildRunAttempt": BUILD_RUN_ATTEMPT,
        "registryImage": f"{REGISTRY}/{REPOSITORY}@{IMAGE_DIGEST}",
        "imageDigest": IMAGE_DIGEST,
        "platformManifestDigest": PLATFORM_MANIFEST_DIGEST,
        "ociArchiveSha256": OCI_ARCHIVE_SHA256,
        "sbomComponentCount": len(_read_json(build_evidence / "image-sbom.cdx.json", "CycloneDX SBOM").get("components", [])),
        "historicalVulnerabilityScans": "zero findings; vulnerability-only; no secret or misconfiguration scan claim",
    }


def verify_registry_archive(
    archive: Path,
    build_provenance_path: Path,
    *,
    oci_inspector: Callable[[Path, dict[str, Any]], dict[str, str]] = inspect_oci_archive,
) -> dict[str, str]:
    provenance = _read_json(build_provenance_path, "Approved build provenance")
    if provenance.get("sourceCommit") != SOURCE_SHA or provenance.get("image", {}).get("imageDigest") != IMAGE_DIGEST:
        raise EvidenceError("Approved build provenance does not match the registry image")
    metadata = provenance.get("buildMetadata")
    if not isinstance(metadata, dict):
        raise EvidenceError("Approved Buildx metadata is missing")
    computed = oci_inspector(archive, metadata)
    expected = {
        "imageDigest": IMAGE_DIGEST,
        "platformManifestDigest": PLATFORM_MANIFEST_DIGEST,
        "imageConfigDigest": IMAGE_CONFIG_DIGEST,
        "platform": "linux/amd64",
    }
    if computed != expected:
        raise EvidenceError("Pulled registry OCI archive does not match the approved image and platform")
    return {**computed, "ociArchiveSha256": _sha256(archive)}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--build-artifact", type=Path)
    parser.add_argument("--publication-artifact", type=Path)
    parser.add_argument("--source", type=Path)
    parser.add_argument("--registry-archive", type=Path)
    parser.add_argument("--build-provenance", type=Path)
    args = parser.parse_args()
    try:
        if args.registry_archive:
            if not args.build_provenance:
                raise EvidenceError("Registry archive verification requires approved build provenance")
            result = verify_registry_archive(args.registry_archive, args.build_provenance)
        else:
            if not args.build_artifact or not args.publication_artifact or not args.source:
                raise EvidenceError("Build artifact, publication artifact, and source checkout are required")
            result = verify_release_evidence(args.build_artifact, args.publication_artifact, args.source)
    except (EvidenceError, OSError, ValueError, KeyError) as error:
        print(f"Release evidence rejected: {error}", file=sys.stderr)
        return 1
    print(json.dumps(result, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
