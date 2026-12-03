#!/usr/bin/env python3
"""Validate the exact OCI archive, its platform image, and Buildx metadata."""

from __future__ import annotations

import hashlib
import json
import sys
import tarfile
from pathlib import PurePosixPath


class ValidationError(ValueError):
    def __init__(self, classification: str, details: str | None = None) -> None:
        super().__init__(classification)
        self.classification = classification
        self.details = details


def fail(classification: str, details: str | None = None) -> None:
    raise ValidationError(classification, details)


def media_type_class(value: object) -> str:
    if not isinstance(value, str):
        return "other"
    return {
        "application/vnd.oci.image.manifest.v1+json": "oci_manifest",
        "application/vnd.oci.image.index.v1+json": "oci_index",
        "application/vnd.docker.distribution.manifest.v2+json": "docker_manifest",
        "application/vnd.docker.distribution.manifest.list.v2+json": "docker_index",
    }.get(value, "other")


def artifact_type_class(value: object) -> str:
    if value is None:
        return "none"
    if not isinstance(value, str):
        return "other"
    if value == "application/vnd.docker.attestation.manifest.v1+json":
        return "docker_attestation"
    return "other"


def annotation_class(descriptor: dict) -> str:
    annotations = descriptor.get("annotations")
    if not isinstance(annotations, dict):
        return "none"
    if annotations.get("vnd.docker.reference.type") == "attestation-manifest":
        return "legacy_attestation"
    if "vnd.docker.reference.type" not in annotations:
        return "none"
    return "other"


def sha256_stream(stream) -> tuple[str, int]:
    digest = hashlib.sha256()
    size = 0
    while chunk := stream.read(1024 * 1024):
        digest.update(chunk)
        size += len(chunk)
    return digest.hexdigest(), size


def descriptor_blob(
    archive: tarfile.TarFile,
    members: dict[str, tarfile.TarInfo],
    descriptor: dict,
    *,
    load_content: bool = True,
) -> bytes:
    digest = descriptor.get("digest")
    size = descriptor.get("size")
    if not isinstance(digest, str) or not digest.startswith("sha256:"):
        fail("descriptor_digest_algorithm_unsupported")
    hex_digest = digest.removeprefix("sha256:")
    if len(hex_digest) != 64 or any(char not in "0123456789abcdef" for char in hex_digest):
        fail("descriptor_digest_malformed")
    member_name = f"blobs/sha256/{hex_digest}"
    member = members.get(member_name)
    if member is None or not member.isfile():
        fail("descriptor_blob_missing")
    stream = archive.extractfile(member)
    if stream is None:
        fail("descriptor_blob_unreadable")
    with stream:
        observed_digest, observed_size = sha256_stream(stream)
    if observed_digest != hex_digest or observed_size != size:
        fail("descriptor_blob_integrity_mismatch")
    if not load_content:
        return b""
    stream = archive.extractfile(member)
    if stream is None:
        fail("descriptor_blob_unreadable")
    with stream:
        return stream.read()


def main() -> int:
    if len(sys.argv) != 3:
        fail("invalid_argument_count")
    archive_path, metadata_path = sys.argv[1:]
    archive_hash = hashlib.sha256()
    with open(archive_path, "rb") as source:
        while chunk := source.read(1024 * 1024):
            archive_hash.update(chunk)

    with tarfile.open(archive_path, mode="r:*") as archive:
        members: dict[str, tarfile.TarInfo] = {}
        for member in archive.getmembers():
            path = PurePosixPath(member.name)
            if path.is_absolute() or ".." in path.parts or member.name in members:
                fail("archive_path_unsafe_or_duplicate")
            members[member.name] = member

        for required in ("oci-layout", "index.json"):
            if required not in members or not members[required].isfile():
                fail("archive_layout_file_missing")
        layout_stream = archive.extractfile(members["oci-layout"])
        index_stream = archive.extractfile(members["index.json"])
        if layout_stream is None or index_stream is None:
            fail("archive_layout_file_unreadable")
        with layout_stream:
            layout = json.load(layout_stream)
        with index_stream:
            index_bytes = index_stream.read()
        if layout.get("imageLayoutVersion") != "1.0.0":
            fail("oci_layout_version_unsupported")
        index = json.loads(index_bytes)
        descriptors = index.get("manifests")
        if not isinstance(descriptors, list) or not descriptors:
            fail("oci_index_manifests_missing")

        attestations = []
        platform_images = []
        for descriptor in descriptors:
            if not isinstance(descriptor, dict):
                fail("oci_descriptor_malformed")
            manifest_bytes = descriptor_blob(archive, members, descriptor)
            manifest = json.loads(manifest_bytes)
            annotations = descriptor.get("annotations")
            legacy_attestation = (
                isinstance(annotations, dict)
                and annotations.get("vnd.docker.reference.type") == "attestation-manifest"
            )
            artifact_type = manifest.get("artifactType")
            oci_artifact_attestation = artifact_type == "application/vnd.docker.attestation.manifest.v1+json"
            if artifact_type is not None and not oci_artifact_attestation:
                fail("oci_artifact_type_unexpected")
            if legacy_attestation or oci_artifact_attestation:
                attestations.append((descriptor, manifest))
                continue
            config = manifest.get("config")
            layers = manifest.get("layers")
            if not isinstance(config, dict) or not isinstance(layers, list):
                if isinstance(manifest.get("manifests"), list):
                    shape = "nested_index"
                elif config is None and layers is None:
                    shape = "config_and_layers_missing"
                elif config is None:
                    shape = "config_missing"
                elif layers is None:
                    shape = "layers_missing"
                else:
                    shape = "fields_wrong_type"
                details = (
                    f"descriptor_media={media_type_class(descriptor.get('mediaType'))};"
                    f"manifest_media={media_type_class(manifest.get('mediaType'))};"
                    f"descriptor_artifact={artifact_type_class(descriptor.get('artifactType'))};"
                    f"manifest_artifact={artifact_type_class(manifest.get('artifactType'))};"
                    f"annotation={annotation_class(descriptor)};shape={shape};"
                    f"subject={'present' if isinstance(manifest.get('subject'), dict) else 'absent'}"
                )
                fail("platform_manifest_malformed", details)
            config_bytes = descriptor_blob(archive, members, config)
            image_config = json.loads(config_bytes)
            if not isinstance(image_config, dict):
                fail("platform_config_malformed")
            image_os = image_config.get("os")
            image_architecture = image_config.get("architecture")
            descriptor_platform = descriptor.get("platform")
            if descriptor_platform is not None:
                if not isinstance(descriptor_platform, dict):
                    fail("descriptor_platform_malformed")
                descriptor_os = descriptor_platform.get("os")
                descriptor_architecture = descriptor_platform.get("architecture")
                if ((descriptor_os is not None and descriptor_os != image_os)
                    or (descriptor_architecture is not None and descriptor_architecture != image_architecture)):
                    fail("descriptor_config_platform_mismatch")
            if image_os != "linux" or image_architecture != "amd64":
                fail("oci_image_config_platform_unexpected")
            for layer in layers:
                descriptor_blob(archive, members, layer, load_content=False)
            platform_images.append((descriptor, config, config_bytes))

        if len(platform_images) != 1:
            fail("oci_platform_image_count_invalid")
        platform, config, config_bytes = platform_images[0]
        if not attestations:
            fail("buildx_attestation_descriptor_missing")

        # Verify every top-level attestation manifest and all of its referenced blobs.
        for descriptor, attestation in attestations:
            annotations = descriptor.get("annotations")
            reference_digest = annotations.get("vnd.docker.reference.digest") if isinstance(annotations, dict) else None
            subject = attestation.get("subject")
            subject_digest = subject.get("digest") if isinstance(subject, dict) else None
            if ((reference_digest is not None and reference_digest != platform["digest"])
                or (subject is not None and subject_digest != platform["digest"])
                or (reference_digest is None and subject_digest != platform["digest"])):
                fail("buildx_attestation_subject_mismatch")
            attestation_config = attestation.get("config")
            attestation_layers = attestation.get("layers")
            if not isinstance(attestation_config, dict) or not isinstance(attestation_layers, list):
                fail("buildx_attestation_manifest_malformed")
            descriptor_blob(archive, members, attestation_config, load_content=False)
            for layer in attestation_layers:
                descriptor_blob(archive, members, layer, load_content=False)

    with open(metadata_path, "r", encoding="utf-8") as metadata_file:
        metadata = json.load(metadata_file)
    buildx_digest = metadata.get("containerimage.digest")
    buildx_config_digest = metadata.get("containerimage.config.digest")
    buildx_descriptor = metadata.get("containerimage.descriptor")
    index_digest = "sha256:" + hashlib.sha256(index_bytes).hexdigest()
    platform_digest = platform["digest"]
    config_digest = config["digest"]
    if buildx_digest not in (index_digest, platform_digest):
        fail("buildx_metadata_digest_mismatch")
    if buildx_config_digest is not None and buildx_config_digest != config_digest:
        fail("buildx_metadata_config_digest_mismatch")
    if buildx_descriptor is not None and (
        not isinstance(buildx_descriptor, dict)
        or buildx_descriptor.get("digest") not in (index_digest, platform_digest)
    ):
        fail("buildx_metadata_descriptor_mismatch")

    result = {
        "schemaVersion": 1,
        "archiveSha256": archive_hash.hexdigest(),
        "indexDigest": index_digest,
        "platform": "linux/amd64",
        "platformManifestDigest": platform_digest,
        "configDigest": config_digest,
        "buildxContainerImageDigest": buildx_digest,
        "buildxConfigDigest": buildx_config_digest,
        "attestationManifestCount": len(attestations),
        "configSize": len(config_bytes),
    }
    print(json.dumps(result, sort_keys=True))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except ValidationError as error:
        print(
            f"OCI archive validation failed; classification={error.classification}.",
            file=sys.stderr,
        )
        if error.details is not None:
            print(f"OCI archive validation details; {error.details}.", file=sys.stderr)
        raise SystemExit(1)
    except json.JSONDecodeError:
        print("OCI archive validation failed; classification=json_invalid.", file=sys.stderr)
        raise SystemExit(1)
    except tarfile.TarError:
        print("OCI archive validation failed; classification=archive_format_invalid.", file=sys.stderr)
        raise SystemExit(1)
    except OSError:
        print("OCI archive validation failed; classification=archive_io_error.", file=sys.stderr)
        raise SystemExit(1)
    except Exception:
        # Keep paths, file contents, and parser diagnostics out of public logs.
        print("OCI archive validation failed; classification=unexpected_error.", file=sys.stderr)
        raise SystemExit(1)
