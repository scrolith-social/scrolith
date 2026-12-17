#!/usr/bin/env python3
"""Validate the exact OCI archive, its platform image, and Buildx metadata."""

from __future__ import annotations

import hashlib
import json
import sys
import tarfile
from pathlib import PurePosixPath

OCI_INDEX = "application/vnd.oci.image.index.v1+json"
DOCKER_INDEX = "application/vnd.docker.distribution.manifest.list.v2+json"
OCI_MANIFEST = "application/vnd.oci.image.manifest.v1+json"
DOCKER_MANIFEST = "application/vnd.docker.distribution.manifest.v2+json"
OCI_INDEX_TYPES = {OCI_INDEX, DOCKER_INDEX}
OCI_MANIFEST_TYPES = {OCI_MANIFEST, DOCKER_MANIFEST}
MAX_INDEX_DEPTH = 4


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
    if not isinstance(descriptor, dict):
        fail("descriptor_malformed")
    digest = descriptor.get("digest")
    size = descriptor.get("size")
    if not isinstance(digest, str) or not digest.startswith("sha256:"):
        fail("descriptor_digest_algorithm_unsupported")
    hex_digest = digest.removeprefix("sha256:")
    if len(hex_digest) != 64 or any(char not in "0123456789abcdef" for char in hex_digest):
        fail("descriptor_digest_malformed")
    member_name = f"blobs/sha256/{hex_digest}"
    if not isinstance(size, int) or isinstance(size, bool) or size < 0:
        fail("descriptor_size_malformed")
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


def validate_index(value: object, expected_media_type: str | None = None) -> list:
    if not isinstance(value, dict) or value.get("schemaVersion") != 2:
        fail("oci_index_manifest_malformed")
    media_type = value.get("mediaType")
    if media_type not in OCI_INDEX_TYPES or (expected_media_type is not None and media_type != expected_media_type):
        fail("oci_index_media_type_mismatch")
    descriptors = value.get("manifests")
    if not isinstance(descriptors, list) or not descriptors:
        fail("oci_index_manifests_missing")
    return descriptors


def collect_image_and_attestations(
    archive: tarfile.TarFile,
    members: dict[str, tarfile.TarInfo],
    descriptors: list,
    *,
    depth: int = 0,
    ancestors: frozenset[str] = frozenset(),
) -> tuple[list, list]:
    if depth > MAX_INDEX_DEPTH:
        fail("oci_index_depth_exceeded")
    platform_images = []
    attestations = []
    for descriptor in descriptors:
        if not isinstance(descriptor, dict):
            fail("oci_descriptor_malformed")
        media_type = descriptor.get("mediaType")
        digest = descriptor.get("digest")
        manifest_bytes = descriptor_blob(archive, members, descriptor)
        if media_type in OCI_INDEX_TYPES:
            if digest in ancestors:
                fail("oci_index_cycle_detected")
            nested = json.loads(manifest_bytes)
            children = validate_index(nested, media_type)
            child_images, child_attestations = collect_image_and_attestations(
                archive,
                members,
                children,
                depth=depth + 1,
                ancestors=ancestors | {digest},
            )
            platform_images.extend(child_images)
            attestations.extend(child_attestations)
            continue
        if media_type not in OCI_MANIFEST_TYPES:
            fail("oci_descriptor_media_type_unsupported")

        manifest = json.loads(manifest_bytes)
        if not isinstance(manifest, dict) or manifest.get("mediaType") != media_type:
            fail("oci_manifest_media_type_mismatch")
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
                f"descriptor_media={media_type_class(media_type)};"
                f"manifest_media={media_type_class(manifest.get('mediaType'))};"
                f"descriptor_artifact={artifact_type_class(descriptor.get('artifactType'))};"
                f"manifest_artifact={artifact_type_class(artifact_type)};"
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
            if not isinstance(layer, dict):
                fail("oci_layer_descriptor_malformed")
            descriptor_blob(archive, members, layer, load_content=False)
        platform_images.append((descriptor, config, config_bytes))
    return platform_images, attestations


def main() -> int:
    if len(sys.argv) != 3:
        fail("invalid_argument_count")
    archive_path, metadata_path = sys.argv[1:]
    with open(metadata_path, "r", encoding="utf-8") as metadata_file:
        metadata = json.load(metadata_file)
    if not isinstance(metadata, dict):
        fail("buildx_metadata_malformed")
    buildx_digest = metadata.get("containerimage.digest")
    buildx_config_digest = metadata.get("containerimage.config.digest")
    buildx_descriptor = metadata.get("containerimage.descriptor")
    if not isinstance(buildx_digest, str) or len(buildx_digest) != 71 or not buildx_digest.startswith("sha256:"):
        fail("buildx_metadata_digest_malformed")
    if any(char not in "0123456789abcdef" for char in buildx_digest[7:]):
        fail("buildx_metadata_digest_malformed")
    if buildx_descriptor is not None and (
        not isinstance(buildx_descriptor, dict)
        or buildx_descriptor.get("digest") != buildx_digest
        or buildx_descriptor.get("mediaType") not in OCI_INDEX_TYPES | OCI_MANIFEST_TYPES
    ):
        fail("buildx_metadata_descriptor_mismatch")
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
        if not isinstance(layout, dict) or layout.get("imageLayoutVersion") != "1.0.0":
            fail("oci_layout_version_unsupported")
        index = json.loads(index_bytes)
        outer_descriptors = validate_index(index)
        outer_index_digest = "sha256:" + hashlib.sha256(index_bytes).hexdigest()
        logical_index_digest = outer_index_digest
        target_descriptors = outer_descriptors
        target_index_media_type = index.get("mediaType")

        if buildx_digest != outer_index_digest:
            matching_roots = [item for item in outer_descriptors if isinstance(item, dict) and item.get("digest") == buildx_digest]
            if len(matching_roots) == 1 and matching_roots[0].get("mediaType") in OCI_INDEX_TYPES:
                root_descriptor = matching_roots[0]
                if len(outer_descriptors) != 1:
                    fail("oci_layout_root_descriptor_count_invalid")
                nested_bytes = descriptor_blob(archive, members, root_descriptor)
                nested_index = json.loads(nested_bytes)
                target_descriptors = validate_index(nested_index, root_descriptor.get("mediaType"))
                logical_index_digest = buildx_digest
                target_index_media_type = root_descriptor.get("mediaType")
                if (buildx_descriptor is not None
                    and buildx_descriptor.get("mediaType") != target_index_media_type):
                    fail("buildx_metadata_descriptor_mismatch")
                descriptor_size = buildx_descriptor.get("size") if buildx_descriptor is not None else None
                if descriptor_size is not None and descriptor_size != len(nested_bytes):
                    fail("buildx_metadata_descriptor_size_mismatch")
            elif len(matching_roots) > 1:
                fail("oci_layout_root_descriptor_ambiguous")

        platform_images, attestations = collect_image_and_attestations(
            archive,
            members,
            target_descriptors,
            ancestors=frozenset({logical_index_digest}),
        )

        if len(platform_images) != 1:
            fail("oci_platform_image_count_invalid")
        platform, config, config_bytes = platform_images[0]
        if not attestations:
            fail("buildx_attestation_descriptor_missing")

        # Verify each Buildx attestation and bind it to the selected platform manifest.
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
                if not isinstance(layer, dict):
                    fail("buildx_attestation_layer_malformed")
                descriptor_blob(archive, members, layer, load_content=False)

    index_digest = logical_index_digest
    platform_digest = platform["digest"]
    config_digest = config["digest"]
    if buildx_digest not in (index_digest, platform_digest):
        fail("buildx_metadata_digest_mismatch")
    if buildx_config_digest is not None and buildx_config_digest != config_digest:
        fail("buildx_metadata_config_digest_mismatch")
    if buildx_descriptor is not None and (
        not isinstance(buildx_descriptor, dict)
        or buildx_descriptor.get("digest") not in (index_digest, platform_digest)
        or (buildx_descriptor.get("digest") == index_digest
            and buildx_descriptor.get("mediaType") != target_index_media_type)
        or (buildx_descriptor.get("digest") == platform_digest
            and buildx_descriptor.get("mediaType") != platform.get("mediaType"))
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
