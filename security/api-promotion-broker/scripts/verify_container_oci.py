#!/usr/bin/env python3
"""Verify a Buildx OCI archive, linux/amd64 image, and bound BuildKit attestations."""

from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
from pathlib import Path, PurePosixPath
import re
import sys
import tarfile
from typing import Any
from urllib.parse import parse_qs, urlparse

SHA_RE = re.compile(r"[0-9a-f]{40}\Z")
DIGEST_RE = re.compile(r"sha256:[0-9a-f]{64}\Z")
BLOB_RE = re.compile(r"blobs/sha256/[0-9a-f]{64}\Z")
OCI_INDEX = "application/vnd.oci.image.index.v1+json"
OCI_MANIFEST = "application/vnd.oci.image.manifest.v1+json"
OCI_CONFIG = "application/vnd.oci.image.config.v1+json"
ATTESTATION = "application/vnd.docker.attestation.manifest.v1+json"
PROVENANCE = "https://slsa.dev/provenance/v1"
SPDX = "https://spdx.dev/Document"
MAX_JSON_BYTES = 16 * 1024 * 1024
MAX_ARCHIVE_BYTES = 4 * 1024 * 1024 * 1024
MAX_MEMBERS = 20_000


def safe_failure_code(error: Exception) -> str:
    """Return a fixed diagnostic category without exposing exception text."""
    message = str(error)
    categories = (
        ("Buildx metadata does not identify", "buildx_metadata_not_immutable_index"),
        ("Buildx metadata and OCI archive index differ", "buildx_metadata_index_mismatch"),
        ("Buildx metadata descriptor size", "buildx_descriptor_size_mismatch"),
        ("Buildx metadata has no", "buildx_metadata_digest_missing"),
        ("Buildx descriptor digest", "buildx_descriptor_digest_mismatch"),
        ("Buildx output is not", "buildx_output_media_type_mismatch"),
        ("Expected exactly one linux/amd64 image manifest", "runtime_platform_manifest_count_mismatch"),
        ("Expected one linux/amd64 image and one Buildx attestation", "oci_index_descriptor_count_mismatch"),
        ("Image config", "image_config_contract_mismatch"),
        ("BuildKit provenance", "buildkit_provenance_invalid"),
        ("BuildKit predicate", "buildkit_predicate_invalid"),
        ("Buildx attestation", "buildx_attestation_invalid"),
        ("Unknown-platform", "unknown_platform_descriptor_invalid"),
        ("OCI archive member", "oci_archive_member_invalid"),
        ("OCI archive contains", "oci_archive_invalid"),
        ("OCI archive is missing", "oci_archive_member_missing"),
        ("OCI archive exceeds", "oci_archive_size_limit"),
        ("OCI index", "oci_index_invalid"),
        ("OCI descriptor", "oci_descriptor_invalid"),
        ("OCI image manifest", "oci_image_manifest_invalid"),
        ("OCI image contains", "oci_runtime_platform_invalid"),
        ("OCI layout", "oci_layout_invalid"),
        ("Platform manifest", "platform_manifest_invalid"),
        ("Image layer", "image_layer_invalid"),
        ("Buildx image index", "buildx_image_index_invalid"),
        ("Buildx attestation is missing", "buildx_attestation_evidence_missing"),
        ("Source commit", "source_commit_invalid"),
        ("source SHA", "source_commit_invalid"),
        ("Frontend gitlink", "frontend_gitlink_invalid"),
        ("the shared OCI metadata verifier", "shared_oci_metadata_verifier_unavailable"),
    )
    for prefix, code in categories:
        if message.startswith(prefix):
            return code
    error_type = re.sub(r"[^A-Za-z0-9]", "", type(error).__name__).lower() or "error"
    return f"unclassified_{error_type}"

REPOSITORY_ROOT = Path(__file__).resolve().parents[3]
OCI_METADATA_HELPER = REPOSITORY_ROOT / "scripts" / "backend_api_oci_metadata.py"
OCI_METADATA_SPEC = importlib.util.spec_from_file_location("backend_api_oci_metadata", OCI_METADATA_HELPER)
if OCI_METADATA_SPEC is None or OCI_METADATA_SPEC.loader is None:
    raise RuntimeError("the shared OCI metadata verifier is unavailable")
OCI_METADATA = importlib.util.module_from_spec(OCI_METADATA_SPEC)
sys.modules[OCI_METADATA_SPEC.name] = OCI_METADATA
OCI_METADATA_SPEC.loader.exec_module(OCI_METADATA)


def _json_bytes(data: bytes, description: str) -> dict[str, Any]:
    if len(data) > MAX_JSON_BYTES:
        raise ValueError(f"{description} exceeds the metadata size limit")
    value = json.loads(data)
    if not isinstance(value, dict):
        raise ValueError(f"{description} is not an object")
    return value


def _read_json(path: Path, description: str) -> dict[str, Any]:
    if path.stat().st_size > MAX_JSON_BYTES:
        raise ValueError(f"{description} exceeds the metadata size limit")
    return _json_bytes(path.read_bytes(), description)


def _digest_bytes(data: bytes) -> str:
    return "sha256:" + hashlib.sha256(data).hexdigest()


def _copy_archive(archive_path: Path, layout: Path) -> None:
    if layout.exists() and any(layout.iterdir()):
        raise ValueError("OCI destination must be empty")
    layout.mkdir(parents=True, exist_ok=True)
    seen: set[str] = set()
    total = 0
    count = 0
    with tarfile.open(archive_path, "r:*") as archive:
        for member in archive:
            count += 1
            if count > MAX_MEMBERS:
                raise ValueError("OCI archive exceeds member limit")
            name = member.name.rstrip("/")
            pure = PurePosixPath(name)
            if pure.is_absolute() or not name or any(part in (".", "..") for part in pure.parts):
                raise ValueError("OCI archive contains an unsafe path")
            allowed_dir = name in {"blobs", "blobs/sha256"} and member.isdir()
            allowed_file = name in {"oci-layout", "index.json"} or bool(BLOB_RE.fullmatch(name))
            if name in seen or not (allowed_dir or (allowed_file and member.isfile())):
                raise ValueError("OCI archive contains an unexpected or duplicate entry")
            seen.add(name)
            if member.isdir():
                (layout / Path(*pure.parts)).mkdir(parents=True, exist_ok=True)
                continue
            if member.size < 0:
                raise ValueError("OCI archive contains an invalid member size")
            total += member.size
            if total > MAX_ARCHIVE_BYTES:
                raise ValueError("OCI archive exceeds uncompressed size limit")
            destination = layout.joinpath(*pure.parts)
            destination.parent.mkdir(parents=True, exist_ok=True)
            source = archive.extractfile(member)
            if source is None:
                raise ValueError("OCI archive member cannot be read")
            digest = hashlib.sha256()
            copied = 0
            with source, destination.open("xb") as target:
                while chunk := source.read(1024 * 1024):
                    copied += len(chunk)
                    if copied > member.size:
                        raise ValueError("OCI archive member exceeds declared size")
                    digest.update(chunk)
                    target.write(chunk)
            if copied != member.size:
                raise ValueError("OCI archive member size does not match")
            if BLOB_RE.fullmatch(name) and digest.hexdigest() != PurePosixPath(name).name:
                raise ValueError("OCI blob content does not match its path digest")
    if "oci-layout" not in seen or "index.json" not in seen:
        raise ValueError("OCI archive is missing its layout index")


def _blob(layout: Path, descriptor: dict[str, Any], description: str) -> bytes:
    digest = descriptor.get("digest")
    size = descriptor.get("size")
    if not isinstance(digest, str) or not DIGEST_RE.fullmatch(digest):
        raise ValueError(f"{description} has an invalid digest")
    if not isinstance(size, int) or isinstance(size, bool) or size < 0:
        raise ValueError(f"{description} has an invalid size")
    path = layout / "blobs" / "sha256" / digest.removeprefix("sha256:")
    if not path.is_file() or path.stat().st_size != size:
        raise ValueError(f"{description} is missing or has a mismatched size")
    if _digest_bytes(path.read_bytes()) != digest:
        raise ValueError(f"{description} content digest does not match")
    if size > MAX_JSON_BYTES:
        raise ValueError(f"{description} exceeds the metadata size limit")
    return path.read_bytes()


def _verify_blob_file(layout: Path, descriptor: dict[str, Any], description: str) -> None:
    digest = descriptor.get("digest")
    size = descriptor.get("size")
    if not isinstance(digest, str) or not DIGEST_RE.fullmatch(digest):
        raise ValueError(f"{description} has an invalid digest")
    if not isinstance(size, int) or isinstance(size, bool) or size < 0:
        raise ValueError(f"{description} has an invalid size")
    path = layout / "blobs" / "sha256" / digest.removeprefix("sha256:")
    if not path.is_file() or path.stat().st_size != size:
        raise ValueError(f"{description} is missing or has a mismatched size")
    hasher = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            hasher.update(chunk)
    if "sha256:" + hasher.hexdigest() != digest:
        raise ValueError(f"{description} content digest does not match")


def _statement_subject_matches(statement: dict[str, Any], digest: str) -> bool:
    subjects = statement.get("subject")
    if not isinstance(subjects, list):
        return False
    expected = digest.removeprefix("sha256:")
    return any(isinstance(item, dict) and isinstance(item.get("digest"), dict) and
               item["digest"].get("sha256") == expected for item in subjects)


def _source_matches(config_source: dict[str, Any], source_sha: str) -> bool:
    uri = config_source.get("uri")
    digests = config_source.get("digest")
    if not isinstance(uri, str):
        return False
    parsed = urlparse(uri)
    if (parsed.scheme != "https" or parsed.netloc != "github.com" or
            parsed.path != "/scrolith-social/scrolith.git"):
        return False
    query = parse_qs(parsed.query, keep_blank_values=True)
    if any(key in query and query[key] != [source_sha] for key in ("ref", "checksum")):
        return False
    digest_binds_source = (isinstance(digests, dict) and any(
        digests.get(key) == source_sha for key in ("gitCommit", "sha1")
    ))
    return digest_binds_source


def verify_oci_archive(archive_path: Path, metadata_path: Path, source_sha: str, layout: Path) -> dict[str, Any]:
    if not SHA_RE.fullmatch(source_sha):
        raise ValueError("source SHA must be a full lowercase Git commit")
    metadata = _read_json(metadata_path, "Buildx metadata")
    canonical_identity = OCI_METADATA.inspect_oci_archive(archive_path, metadata)
    image_digest = metadata.get("containerimage.digest")
    descriptor = metadata.get("containerimage.descriptor")
    if (not isinstance(image_digest, str) or not DIGEST_RE.fullmatch(image_digest) or
            not isinstance(descriptor, dict) or descriptor.get("digest") != image_digest or
            descriptor.get("mediaType") != OCI_INDEX or
            canonical_identity.get("platform") != "linux/amd64"):
        raise ValueError("Buildx metadata does not identify an immutable OCI index")

    archive_hasher = hashlib.sha256()
    with archive_path.open("rb") as archive_stream:
        for chunk in iter(lambda: archive_stream.read(1024 * 1024), b""):
            archive_hasher.update(chunk)
    archive_sha = archive_hasher.hexdigest()
    _copy_archive(archive_path, layout)
    layout_marker = _read_json(layout / "oci-layout", "OCI layout marker")
    if layout_marker.get("imageLayoutVersion") != "1.0.0":
        raise ValueError("OCI layout version is unsupported")
    outer = _read_json(layout / "index.json", "OCI layout index")
    roots = outer.get("manifests")
    if outer.get("schemaVersion") != 2 or outer.get("mediaType") != OCI_INDEX or not isinstance(roots, list) or len(roots) != 1:
        raise ValueError("OCI layout index is malformed")
    root_descriptor = roots[0]
    if (not isinstance(root_descriptor, dict) or root_descriptor.get("digest") != image_digest or
            root_descriptor.get("mediaType") != OCI_INDEX or root_descriptor.get("size") != descriptor.get("size")):
        raise ValueError("Buildx metadata and OCI archive index differ")
    root_bytes = _blob(layout, root_descriptor, "Buildx image index")
    if _digest_bytes(root_bytes) != image_digest:
        raise ValueError("Buildx index digest differs from metadata")
    root_index = _json_bytes(root_bytes, "Buildx image index")
    manifests = root_index.get("manifests")
    if root_index.get("schemaVersion") != 2 or root_index.get("mediaType") != OCI_INDEX or not isinstance(manifests, list):
        raise ValueError("Buildx image index is malformed")

    platform: list[tuple[dict[str, Any], dict[str, Any]]] = []
    attestations: list[tuple[dict[str, Any], dict[str, Any]]] = []
    for item in manifests:
        if not isinstance(item, dict) or item.get("mediaType") != OCI_MANIFEST:
            raise ValueError("Buildx index has an unsupported descriptor")
        manifest = _json_bytes(_blob(layout, item, "OCI manifest"), "OCI manifest")
        descriptor_platform = item.get("platform")
        if isinstance(descriptor_platform, dict) and descriptor_platform.get("os") == "linux" and descriptor_platform.get("architecture") == "amd64":
            platform.append((item, manifest))
        elif isinstance(descriptor_platform, dict) and descriptor_platform.get("os") == "unknown" and descriptor_platform.get("architecture") == "unknown":
            annotations = item.get("annotations")
            if not isinstance(annotations, dict) or annotations.get("vnd.docker.reference.type") != "attestation-manifest":
                raise ValueError("Unknown platform descriptor is not a Buildx attestation")
            if manifest.get("artifactType") != ATTESTATION:
                raise ValueError("Buildx attestation artifact type is invalid")
            attestations.append((item, manifest))
        else:
            raise ValueError("OCI index contains an unexpected runtime platform")
    if len(platform) != 1 or len(attestations) != 1:
        raise ValueError("Expected one linux/amd64 image and one Buildx attestation manifest")

    image_descriptor, image_manifest = platform[0]
    platform_digest = image_descriptor.get("digest")
    if not isinstance(platform_digest, str) or not DIGEST_RE.fullmatch(platform_digest):
        raise ValueError("Platform manifest has no immutable digest")
    if platform_digest != canonical_identity.get("platformManifestDigest"):
        raise ValueError("platform manifest differs from the shared OCI verifier")
    attestation_descriptor, attestation_manifest = attestations[0]
    annotations = attestation_descriptor.get("annotations", {})
    if annotations.get("vnd.docker.reference.digest") != platform_digest:
        raise ValueError("Buildx attestation descriptor references another image")
    subject = attestation_manifest.get("subject")
    if not isinstance(subject, dict) or subject.get("digest") != platform_digest or subject.get("size") != image_descriptor.get("size"):
        raise ValueError("Buildx attestation subject does not match the platform image")

    config_descriptor = image_manifest.get("config")
    if not isinstance(config_descriptor, dict) or config_descriptor.get("mediaType") != OCI_CONFIG:
        raise ValueError("OCI image config descriptor is invalid")
    layers = image_manifest.get("layers")
    if not isinstance(layers, list):
        raise ValueError("OCI image manifest has no layers list")
    for layer_descriptor in layers:
        if not isinstance(layer_descriptor, dict):
            raise ValueError("OCI image manifest has an invalid layer descriptor")
        _verify_blob_file(layout, layer_descriptor, "Image layer")
    image_config = _json_bytes(_blob(layout, config_descriptor, "Image config"), "Image config")
    runtime_config = image_config.get("config")
    labels = runtime_config.get("Labels") if isinstance(runtime_config, dict) else None
    if (image_config.get("os") != "linux" or image_config.get("architecture") != "amd64" or
            not isinstance(runtime_config, dict) or runtime_config.get("User") != "node" or
            not isinstance(labels, dict) or labels.get("org.opencontainers.image.revision") != source_sha or
            labels.get("org.opencontainers.image.source") != "https://github.com/scrolith-social/scrolith"):
        raise ValueError("Image config does not match the source, architecture, or non-root contract")

    predicate_types: set[str] = set()
    for layer in attestation_manifest.get("layers", []):
        if not isinstance(layer, dict) or layer.get("mediaType") != "application/vnd.in-toto+json":
            raise ValueError("Buildx attestation contains an invalid predicate layer")
        layer_annotations = layer.get("annotations")
        predicate_type = layer_annotations.get("in-toto.io/predicate-type") if isinstance(layer_annotations, dict) else None
        statement = _json_bytes(_blob(layout, layer, "BuildKit predicate"), "BuildKit predicate")
        if statement.get("predicateType") != predicate_type or not _statement_subject_matches(statement, platform_digest):
            raise ValueError("BuildKit predicate is not bound to the platform image")
        if predicate_type == PROVENANCE:
            predicate = statement.get("predicate")
            build_definition = predicate.get("buildDefinition") if isinstance(predicate, dict) else None
            external = build_definition.get("externalParameters") if isinstance(build_definition, dict) else None
            config_source = external.get("configSource") if isinstance(external, dict) else None
            if not isinstance(config_source, dict) or not _source_matches(config_source, source_sha):
                raise ValueError("BuildKit provenance does not identify the exact source commit")
            run_details = predicate.get("runDetails")
            completion = run_details.get("metadata", {}).get("buildkit_completeness") if isinstance(run_details, dict) else None
            resolved_dependencies = completion.get("resolvedDependencies") if isinstance(completion, dict) else None
        elif predicate_type not in {SPDX}:
            raise ValueError("Buildx attestation lacks the required SPDX or SLSA predicate")
        predicate_types.add(predicate_type)
    if not {SPDX, PROVENANCE}.issubset(predicate_types):
        raise ValueError("Buildx attestation is missing its SBOM or provenance")

    return {
        "schemaVersion": 1,
        "sourceRepository": "scrolith-social/scrolith",
        "sourceCommit": source_sha,
        "ociIndexDigest": image_digest,
        "platform": "linux/amd64",
        "platformManifestDigest": platform_digest,
        "imageConfigDigest": config_descriptor.get("digest"),
        "runtimeUser": "node",
        "ociArchiveSha256": archive_sha,
        "attestations": sorted(predicate_types),
        "buildkitResolvedDependencies": resolved_dependencies if isinstance(resolved_dependencies, bool) else None,
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("archive", type=Path)
    parser.add_argument("metadata", type=Path)
    parser.add_argument("source_sha")
    parser.add_argument("layout", type=Path)
    parser.add_argument("evidence", type=Path)
    args = parser.parse_args()
    try:
        result = verify_oci_archive(args.archive, args.metadata, args.source_sha, args.layout)
        args.evidence.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
        print("OCI identity, provenance, SBOM, platform, and runtime-user checks passed")
    except Exception as error:
        print(f"OCI verification failed: {safe_failure_code(error)}")
        raise SystemExit(1) from None


if __name__ == "__main__":
    main()
