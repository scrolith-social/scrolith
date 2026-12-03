#!/usr/bin/env python3
"""Validate the exact OCI archive, its platform image, and Buildx metadata."""

from __future__ import annotations

import hashlib
import json
import sys
import tarfile
from pathlib import PurePosixPath


def fail(message: str) -> None:
    raise ValueError(message)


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
        fail("OCI descriptor has an unsupported digest")
    hex_digest = digest.removeprefix("sha256:")
    if len(hex_digest) != 64 or any(char not in "0123456789abcdef" for char in hex_digest):
        fail("OCI descriptor digest is malformed")
    member_name = f"blobs/sha256/{hex_digest}"
    member = members.get(member_name)
    if member is None or not member.isfile():
        fail("OCI descriptor blob is missing")
    stream = archive.extractfile(member)
    if stream is None:
        fail("OCI descriptor blob cannot be read")
    with stream:
        observed_digest, observed_size = sha256_stream(stream)
    if observed_digest != hex_digest or observed_size != size:
        fail("OCI descriptor blob integrity check failed")
    if not load_content:
        return b""
    stream = archive.extractfile(member)
    if stream is None:
        fail("OCI descriptor blob cannot be read")
    with stream:
        return stream.read()


def main() -> int:
    if len(sys.argv) != 3:
        fail("usage: kyc-candidate-oci-archive.py ARCHIVE BUILDX_METADATA")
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
                fail("OCI archive contains an unsafe or duplicate path")
            members[member.name] = member

        for required in ("oci-layout", "index.json"):
            if required not in members or not members[required].isfile():
                fail("OCI archive is missing its layout index")
        layout_stream = archive.extractfile(members["oci-layout"])
        index_stream = archive.extractfile(members["index.json"])
        if layout_stream is None or index_stream is None:
            fail("OCI archive layout files cannot be read")
        with layout_stream:
            layout = json.load(layout_stream)
        with index_stream:
            index_bytes = index_stream.read()
        if layout.get("imageLayoutVersion") != "1.0.0":
            fail("OCI layout version is unsupported")
        index = json.loads(index_bytes)
        descriptors = index.get("manifests")
        if not isinstance(descriptors, list) or not descriptors:
            fail("OCI image index has no manifests")

        platform_descriptors = [
            item for item in descriptors
            if item.get("platform", {}).get("os") == "linux"
            and item.get("platform", {}).get("architecture") == "amd64"
        ]
        if len(platform_descriptors) != 1:
            fail("OCI image index must contain exactly one linux/amd64 image")
        attestations = [
            item for item in descriptors
            if item.get("annotations", {}).get("vnd.docker.reference.type") == "attestation-manifest"
        ]
        if not attestations:
            fail("OCI image index is missing its Buildx attestation manifest")

        platform = platform_descriptors[0]
        platform_manifest_bytes = descriptor_blob(archive, members, platform)
        platform_manifest = json.loads(platform_manifest_bytes)
        config = platform_manifest.get("config")
        layers = platform_manifest.get("layers")
        if not isinstance(config, dict) or not isinstance(layers, list):
            fail("Platform image manifest is malformed")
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
                fail("Buildx attestation manifest is malformed")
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
        fail("Buildx metadata digest does not identify the OCI index or platform manifest")
    if buildx_config_digest is not None and buildx_config_digest != config_digest:
        fail("Buildx metadata config digest differs from the OCI archive")
    if buildx_descriptor is not None and (
        not isinstance(buildx_descriptor, dict)
        or buildx_descriptor.get("digest") not in (index_digest, platform_digest)
    ):
        fail("Buildx metadata descriptor does not identify the OCI index or platform manifest")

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
    except Exception:
        # Keep paths, file contents, and parser diagnostics out of public logs.
        print("OCI archive validation failed; details are omitted.", file=sys.stderr)
        raise SystemExit(1)
