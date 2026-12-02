#!/usr/bin/env python3
"""Verify a Buildx OCI archive and record its immutable image identity."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import sys
import tarfile
from typing import Any

DIGEST_RE = re.compile(r"sha256:[0-9a-f]{64}\Z")
OCI_INDEX = "application/vnd.oci.image.index.v1+json"
OCI_MANIFEST = "application/vnd.oci.image.manifest.v1+json"
DOCKER_MANIFEST = "application/vnd.docker.distribution.manifest.v2+json"
MAX_JSON_BLOB_BYTES = 16 * 1024 * 1024
MAX_INDEX_DEPTH = 8
ATTESTATION_TYPE = "vnd.docker.reference.type"


def _parse_json(data: bytes, label: str) -> dict[str, Any]:
    if len(data) > MAX_JSON_BLOB_BYTES:
        raise ValueError(f"{label} exceeds the metadata size limit")
    value = json.loads(data)
    if not isinstance(value, dict):
        raise ValueError(f"{label} is not a JSON object")
    return value


def _read_archive_member(archive: tarfile.TarFile, name: str) -> bytes:
    try:
        member = archive.getmember(name)
    except KeyError as error:
        raise ValueError(f"OCI archive is missing {name}") from error
    if not member.isfile() or member.size < 0 or member.size > MAX_JSON_BLOB_BYTES:
        raise ValueError(f"OCI archive member {name} is not a bounded regular file")
    stream = archive.extractfile(member)
    if stream is None:
        raise ValueError(f"OCI archive member {name} cannot be read")
    data = stream.read(MAX_JSON_BLOB_BYTES + 1)
    if len(data) != member.size:
        raise ValueError(f"OCI archive member {name} has an invalid length")
    return data


def _read_blob(
    archive: tarfile.TarFile,
    digest: str,
    label: str,
    expected_size: int | None = None,
) -> bytes:
    if not isinstance(digest, str) or not DIGEST_RE.fullmatch(digest):
        raise ValueError(f"{label} has an invalid SHA-256 digest")
    name = f"blobs/sha256/{digest.split(':', 1)[1]}"
    data = _read_archive_member(archive, name)
    if expected_size is not None and len(data) != expected_size:
        raise ValueError(f"{label} size does not match its OCI descriptor")
    actual = f"sha256:{hashlib.sha256(data).hexdigest()}"
    if actual != digest:
        raise ValueError(f"{label} content does not match its OCI descriptor digest")
    return data


def _verify_attestation(
    archive: tarfile.TarFile,
    descriptor: dict[str, Any],
    manifest: dict[str, Any],
) -> tuple[str, int]:
    annotations = descriptor.get("annotations")
    if not isinstance(annotations, dict) or annotations.get(ATTESTATION_TYPE) != "attestation-manifest":
        raise ValueError("Unknown-platform OCI descriptor is not a Buildx attestation")
    if manifest.get("artifactType") != "application/vnd.docker.attestation.manifest.v1+json":
        raise ValueError("Buildx attestation has an unexpected artifact type")
    subject = manifest.get("subject")
    reference_digest = annotations.get("vnd.docker.reference.digest")
    if not isinstance(subject, dict) or subject.get("digest") != reference_digest:
        raise ValueError("Buildx attestation subject does not match its image reference")
    if not isinstance(reference_digest, str) or not DIGEST_RE.fullmatch(reference_digest):
        raise ValueError("Buildx attestation has an invalid subject digest")
    subject_size = subject.get("size")
    if (
        subject.get("mediaType") not in (OCI_MANIFEST, DOCKER_MANIFEST)
        or not isinstance(subject_size, int)
        or subject_size <= 0
    ):
        raise ValueError("Buildx attestation subject has invalid manifest metadata")
    config = manifest.get("config")
    if (
        not isinstance(config, dict)
        or config.get("mediaType") != "application/vnd.oci.empty.v1+json"
        or not isinstance(config.get("size"), int)
    ):
        raise ValueError("Buildx attestation config descriptor is invalid")
    _read_blob(archive, config.get("digest"), "Buildx attestation config", config["size"])
    layers = manifest.get("layers")
    if not isinstance(layers, list):
        raise ValueError("Buildx attestation has no evidence layers")
    predicate_types: set[str] = set()
    for layer in layers:
        if not isinstance(layer, dict):
            raise ValueError("Buildx attestation contains an invalid evidence descriptor")
        if layer.get("mediaType") != "application/vnd.in-toto+json" or not isinstance(layer.get("size"), int):
            raise ValueError("Buildx attestation evidence descriptor is invalid")
        layer_annotations = layer.get("annotations")
        predicate_type = layer_annotations.get("in-toto.io/predicate-type") if isinstance(layer_annotations, dict) else None
        if isinstance(predicate_type, str):
            predicate_types.add(predicate_type)
        _read_blob(archive, layer.get("digest"), "Buildx attestation evidence", layer.get("size"))
    if not {"https://spdx.dev/Document", "https://slsa.dev/provenance/v1"}.issubset(predicate_types):
        raise ValueError("Buildx attestation is missing its SBOM or provenance statement")
    return reference_digest, subject_size


def _platform_manifests(
    archive: tarfile.TarFile,
    descriptors: list[Any],
    depth: int = 0,
    ancestors: frozenset[str] = frozenset(),
    attestation_subjects: set[tuple[str, int]] | None = None,
) -> list[tuple[str, dict[str, Any], int]]:
    if depth > MAX_INDEX_DEPTH:
        raise ValueError("OCI index nesting exceeds the supported depth")
    selected: list[tuple[str, dict[str, Any]]] = []
    for descriptor in descriptors:
        if not isinstance(descriptor, dict):
            raise ValueError("OCI index contains an invalid descriptor")
        digest = descriptor.get("digest")
        media_type = descriptor.get("mediaType")
        size = descriptor.get("size")
        if not isinstance(size, int) or size < 0:
            raise ValueError("OCI descriptor has an invalid size")
        if digest in ancestors:
            raise ValueError("OCI index contains a reference cycle")
        raw = _read_blob(archive, digest, "OCI descriptor", size)

        if media_type == OCI_INDEX or media_type == "application/vnd.docker.distribution.manifest.list.v2+json":
            nested = _parse_json(raw, "nested OCI index")
            child_descriptors = nested.get("manifests")
            if nested.get("schemaVersion") != 2 or nested.get("mediaType") != media_type or not isinstance(child_descriptors, list):
                raise ValueError("Nested OCI index is malformed")
            selected.extend(
                _platform_manifests(
                    archive,
                    child_descriptors,
                    depth + 1,
                    ancestors | {digest},
                    attestation_subjects,
                )
            )
            continue

        if media_type not in (OCI_MANIFEST, DOCKER_MANIFEST):
            raise ValueError("OCI index contains an unsupported descriptor type")
        manifest = _parse_json(raw, "OCI image manifest")
        if manifest.get("mediaType") != media_type:
            raise ValueError("OCI image manifest media type does not match its descriptor")
        platform = descriptor.get("platform")
        if isinstance(platform, dict) and platform.get("os") == "linux" and platform.get("architecture") == "amd64":
            selected.append((digest, manifest, size))
        elif isinstance(platform, dict) and platform.get("os") == "unknown" and platform.get("architecture") == "unknown":
            if attestation_subjects is None:
                raise ValueError("Buildx attestation verification state is unavailable")
            attestation_subjects.add(_verify_attestation(archive, descriptor, manifest))
        else:
            raise ValueError("OCI image contains an unexpected or missing runtime platform")
    return selected


def inspect_oci_archive(archive_path: Path, build_metadata: dict[str, Any]) -> dict[str, str]:
    digest = build_metadata.get("containerimage.digest")
    descriptor = build_metadata.get("containerimage.descriptor")
    if not isinstance(digest, str) or not DIGEST_RE.fullmatch(digest):
        raise ValueError("Buildx metadata has no full immutable SHA-256 image digest")
    if not isinstance(descriptor, dict) or descriptor.get("digest") != digest:
        raise ValueError("Buildx descriptor digest does not match the image digest")
    if descriptor.get("mediaType") != OCI_INDEX:
        raise ValueError("Buildx output is not the expected OCI image index")

    with tarfile.open(archive_path, "r:*") as archive:
        layout = _parse_json(_read_archive_member(archive, "oci-layout"), "OCI layout marker")
        if layout.get("imageLayoutVersion") != "1.0.0":
            raise ValueError("OCI layout marker has an unsupported version")
        outer_index = _parse_json(_read_archive_member(archive, "index.json"), "OCI layout index")
        root_descriptors = outer_index.get("manifests")
        if (
            outer_index.get("schemaVersion") != 2
            or outer_index.get("mediaType") != OCI_INDEX
            or not isinstance(root_descriptors, list)
        ):
            raise ValueError("OCI layout index is malformed")
        if len(root_descriptors) != 1:
            raise ValueError("OCI layout must reference exactly one Buildx output index")
        root_descriptor = root_descriptors[0]
        if not isinstance(root_descriptor, dict) or root_descriptor.get("digest") != digest:
            raise ValueError("OCI layout index does not reference the Buildx image digest")
        if root_descriptor.get("mediaType") != OCI_INDEX:
            raise ValueError("OCI layout root descriptor is not an OCI image index")
        root_data = _read_blob(
            archive,
            digest,
            "Buildx image index",
            root_descriptor.get("size"),
        )
        if descriptor.get("size") != len(root_data):
            raise ValueError("Buildx metadata descriptor size does not match the image index")
        root_index = _parse_json(root_data, "Buildx image index")
        root_manifests = root_index.get("manifests")
        if (
            root_index.get("schemaVersion") != 2
            or root_index.get("mediaType") != OCI_INDEX
            or not isinstance(root_manifests, list)
        ):
            raise ValueError("Buildx image index is malformed")
        attestation_subjects: set[tuple[str, int]] = set()
        manifests = _platform_manifests(
            archive,
            root_manifests,
            ancestors=frozenset({digest}),
            attestation_subjects=attestation_subjects,
        )
        if len(manifests) != 1:
            raise ValueError(f"Expected exactly one linux/amd64 image manifest, found {len(manifests)}")

        manifest_digest, manifest, manifest_size = manifests[0]
        if attestation_subjects != {(manifest_digest, manifest_size)}:
            raise ValueError("Buildx SBOM/provenance attestations do not match the selected image manifest")
        config_descriptor = manifest.get("config")
        if (
            not isinstance(config_descriptor, dict)
            or config_descriptor.get("mediaType") not in (
                "application/vnd.oci.image.config.v1+json",
                "application/vnd.docker.container.image.v1+json",
            )
            or not isinstance(config_descriptor.get("size"), int)
        ):
            raise ValueError("linux/amd64 image manifest has no config descriptor")
        config_data = _read_blob(
            archive,
            config_descriptor.get("digest"),
            "linux/amd64 image config",
            config_descriptor.get("size"),
        )
        config = _parse_json(config_data, "linux/amd64 image config")
        if config.get("os") != "linux" or config.get("architecture") != "amd64":
            raise ValueError("Image config does not confirm linux/amd64")

    return {
        "imageDigest": digest,
        "platformManifestDigest": manifest_digest,
        "imageConfigDigest": config_descriptor["digest"],
        "platform": "linux/amd64",
    }


def record_evidence(
    archive_path: Path,
    evidence_dir: Path,
    source_sha: str,
    frontend_gitlink: str,
    dockerfile_path: Path,
) -> dict[str, str]:
    if not re.fullmatch(r"[0-9a-f]{40}", source_sha):
        raise ValueError("Source commit must be a full lowercase Git SHA")
    if not re.fullmatch(r"[0-9a-f]{40}", frontend_gitlink):
        raise ValueError("Frontend gitlink must be a full lowercase Git SHA")
    metadata = json.loads((evidence_dir / "build-metadata.json").read_text(encoding="utf-8"))
    identity = inspect_oci_archive(archive_path, metadata)
    archive_hasher = hashlib.sha256()
    with archive_path.open("rb") as image_archive:
        for chunk in iter(lambda: image_archive.read(1024 * 1024), b""):
            archive_hasher.update(chunk)
    archive_sha = archive_hasher.hexdigest()
    identity.update(
        {
            "sourceCommit": source_sha,
            "frontendGitlink": frontend_gitlink,
            "ociArchiveSha256": archive_sha,
            "dockerfile": "deploy/docker/backend.Dockerfile",
        }
    )
    provenance = {
        "builder": "GitHub-hosted ubuntu-24.04 / Docker Buildx",
        "workflowRunId": os.environ.get("GITHUB_RUN_ID"),
        "workflowRunAttempt": os.environ.get("GITHUB_RUN_ATTEMPT"),
        "sourceCommit": source_sha,
        "frontendGitlink": frontend_gitlink,
        "buildCommand": "docker buildx build --pull --no-cache --platform linux/amd64 --target runtime --provenance=mode=max --sbom=true --output type=oci --file deploy/docker/backend.Dockerfile .",
        "dockerfileSha256": hashlib.sha256(dockerfile_path.read_bytes()).hexdigest(),
        "buildMetadata": metadata,
        "image": identity,
    }
    evidence_dir.mkdir(parents=True, exist_ok=True)
    (evidence_dir / "image-identity.json").write_text(json.dumps(identity, indent=2) + "\n", encoding="utf-8")
    (evidence_dir / "build-provenance.json").write_text(json.dumps(provenance, indent=2) + "\n", encoding="utf-8")
    (evidence_dir / "oci-archive.sha256").write_text(f"{archive_sha}  {archive_path.name}\n", encoding="utf-8")
    return identity


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", required=True, type=Path)
    parser.add_argument("--evidence-dir", required=True, type=Path)
    parser.add_argument("--source-sha", required=True)
    parser.add_argument("--frontend-gitlink", required=True)
    parser.add_argument("--dockerfile", required=True, type=Path)
    args = parser.parse_args()
    try:
        identity = record_evidence(
            args.archive,
            args.evidence_dir,
            args.source_sha,
            args.frontend_gitlink,
            args.dockerfile,
        )
    except (OSError, tarfile.TarError, ValueError, KeyError, json.JSONDecodeError) as error:
        print(f"OCI image identity verification failed: {error}", file=sys.stderr)
        return 2
    output_path = os.environ.get("GITHUB_OUTPUT")
    if output_path:
        with Path(output_path).open("a", encoding="utf-8") as output:
            output.write(f"image_digest={identity['imageDigest']}\n")
            output.write(f"archive_sha256={identity['ociArchiveSha256']}\n")
    print(f"Exact source and OCI image identity recorded: {identity['imageDigest']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
