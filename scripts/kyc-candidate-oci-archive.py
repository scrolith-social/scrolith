#!/usr/bin/env python3
"""Validate the exact OCI archive, its platform image, and Buildx metadata."""

from __future__ import annotations

import hashlib
import json
import sys
import tarfile
from pathlib import PurePosixPath


class ValidationError(ValueError):
    def __init__(self, classification: str) -> None:
        super().__init__(classification)
        self.classification = classification


def fail(classification: str) -> None:
    raise ValidationError(classification)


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

        platform_descriptors = [
            item for item in descriptors
            if item.get("platform", {}).get("os") == "linux"
            and item.get("platform", {}).get("architecture") == "amd64"
        ]
        if len(platform_descriptors) != 1:
            fail("oci_platform_descriptor_count_invalid")
        attestations = [
            item for item in descriptors
            if item.get("annotations", {}).get("vnd.docker.reference.type") == "attestation-manifest"
        ]
        if not attestations:
            fail("buildx_attestation_descriptor_missing")

        platform = platform_descriptors[0]
        platform_manifest_bytes = descriptor_blob(archive, members, platform)
        platform_manifest = json.loads(platform_manifest_bytes)
        config = platform_manifest.get("config")
        layers = platform_manifest.get("layers")
        if not isinstance(config, dict) or not isinstance(layers, list):
            fail("platform_manifest_malformed")
        config_bytes = descriptor_blob(archive, members, config)
        for layer in layers:
            descriptor_blob(archive, members, layer, load_content=False)

        # Verify every top-level attestation manifest and all of its referenced blobs.
        for descriptor in attestations:
            attestation_bytes = descriptor_blob(archive, members, descriptor)
            attestation = json.loads(attestation_bytes)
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
