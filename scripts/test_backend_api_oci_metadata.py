#!/usr/bin/env python3
"""Focused tests for Buildx OCI index and platform-manifest verification."""

from __future__ import annotations

import hashlib
import importlib.util
from io import BytesIO
import json
from pathlib import Path
import sys
import tarfile
import tempfile
from typing import Any
import unittest

HELPER = Path(__file__).with_name("backend_api_oci_metadata.py")
SPEC = importlib.util.spec_from_file_location("backend_api_oci_metadata", HELPER)
assert SPEC and SPEC.loader
MODULE = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = MODULE
SPEC.loader.exec_module(MODULE)


def _digest(data: bytes) -> str:
    return f"sha256:{hashlib.sha256(data).hexdigest()}"


def _json_bytes(value: dict[str, Any]) -> bytes:
    return json.dumps(value, separators=(",", ":")).encode("utf-8")


def _add_blob(blobs: dict[str, bytes], data: bytes) -> dict:
    digest = _digest(data)
    blobs[digest] = data
    return {"digest": digest, "size": len(data)}


def _fixture(root: Path, *, architecture: str = "amd64", duplicate_platform: bool = False):
    blobs: dict[str, bytes] = {}
    config = _json_bytes({"os": "linux", "architecture": architecture})
    config_descriptor = _add_blob(blobs, config)
    manifest = _json_bytes(
        {
            "schemaVersion": 2,
            "mediaType": MODULE.OCI_MANIFEST,
            "config": {"mediaType": "application/vnd.oci.image.config.v1+json", **config_descriptor},
            "layers": [],
        }
    )
    manifest_descriptor = {
        "mediaType": MODULE.OCI_MANIFEST,
        **_add_blob(blobs, manifest),
        "platform": {"os": "linux", "architecture": "amd64"},
    }

    empty_config = _json_bytes({})
    empty_config_descriptor = _add_blob(blobs, empty_config)
    spdx_layer = _add_blob(blobs, _json_bytes({"spdxVersion": "SPDX-2.3"}))
    provenance_layer = _add_blob(blobs, _json_bytes({"_type": "https://in-toto.io/Statement/v1"}))
    attestation = _json_bytes(
        {
            "schemaVersion": 2,
            "mediaType": MODULE.OCI_MANIFEST,
            "artifactType": "application/vnd.docker.attestation.manifest.v1+json",
            "config": {"mediaType": "application/vnd.oci.empty.v1+json", **empty_config_descriptor},
            "subject": {"mediaType": MODULE.OCI_MANIFEST, **{key: manifest_descriptor[key] for key in ("digest", "size")}},
            "layers": [
                {"mediaType": "application/vnd.in-toto+json", **spdx_layer, "annotations": {"in-toto.io/predicate-type": "https://spdx.dev/Document"}},
                {"mediaType": "application/vnd.in-toto+json", **provenance_layer, "annotations": {"in-toto.io/predicate-type": "https://slsa.dev/provenance/v1"}},
            ],
        }
    )
    attestation_descriptor = {
        "mediaType": MODULE.OCI_MANIFEST,
        **_add_blob(blobs, attestation),
        "platform": {"os": "unknown", "architecture": "unknown"},
        "annotations": {
            MODULE.ATTESTATION_TYPE: "attestation-manifest",
            "vnd.docker.reference.digest": manifest_descriptor["digest"],
        },
    }
    descriptors = [manifest_descriptor, attestation_descriptor]
    if duplicate_platform:
        descriptors.append(manifest_descriptor.copy())
    root_index = _json_bytes({"schemaVersion": 2, "mediaType": MODULE.OCI_INDEX, "manifests": descriptors})
    root_descriptor = {
        "mediaType": MODULE.OCI_INDEX,
        **_add_blob(blobs, root_index),
        "annotations": {"org.opencontainers.image.ref.name": "fixture"},
    }
    outer_index = _json_bytes({"schemaVersion": 2, "mediaType": MODULE.OCI_INDEX, "manifests": [root_descriptor]})
    with tarfile.open(root, "w") as archive:
        marker = _json_bytes({"imageLayoutVersion": "1.0.0"})
        for name, data in [("oci-layout", marker), ("index.json", outer_index)]:
            info = tarfile.TarInfo(name)
            info.size = len(data)
            archive.addfile(info, BytesIO(data))
        for digest, data in blobs.items():
            info = tarfile.TarInfo(f"blobs/sha256/{digest.split(':', 1)[1]}")
            info.size = len(data)
            archive.addfile(info, BytesIO(data))
    metadata = {
        "containerimage.digest": _digest(root_index),
        "containerimage.descriptor": {"mediaType": MODULE.OCI_INDEX, "digest": _digest(root_index), "size": len(root_index)},
    }
    return metadata, _digest(manifest)


class OciMetadataTests(unittest.TestCase):
    def test_resolves_nested_buildx_index_and_skips_verified_attestation(self):
        with tempfile.TemporaryDirectory() as directory:
            archive = Path(directory) / "image.oci.tar"
            metadata, expected_manifest = _fixture(archive)
            identity = MODULE.inspect_oci_archive(archive, metadata)
            self.assertEqual(identity["imageDigest"], metadata["containerimage.digest"])
            self.assertEqual(identity["platformManifestDigest"], expected_manifest)
            self.assertEqual(identity["platform"], "linux/amd64")

    def test_rejects_image_config_that_disagrees_with_amd64_descriptor(self):
        with tempfile.TemporaryDirectory() as directory:
            archive = Path(directory) / "image.oci.tar"
            metadata, _ = _fixture(archive, architecture="arm64")
            with self.assertRaisesRegex(ValueError, "does not confirm linux/amd64"):
                MODULE.inspect_oci_archive(archive, metadata)

    def test_rejects_duplicate_amd64_manifests(self):
        with tempfile.TemporaryDirectory() as directory:
            archive = Path(directory) / "image.oci.tar"
            metadata, _ = _fixture(archive, duplicate_platform=True)
            with self.assertRaisesRegex(ValueError, "Expected exactly one linux/amd64"):
                MODULE.inspect_oci_archive(archive, metadata)

    def test_rejects_metadata_digest_that_does_not_match_layout_root(self):
        with tempfile.TemporaryDirectory() as directory:
            archive = Path(directory) / "image.oci.tar"
            metadata, _ = _fixture(archive)
            metadata["containerimage.digest"] = "sha256:" + "0" * 64
            metadata["containerimage.descriptor"]["digest"] = metadata["containerimage.digest"]
            with self.assertRaisesRegex(ValueError, "does not reference the Buildx image digest"):
                MODULE.inspect_oci_archive(archive, metadata)


if __name__ == "__main__":
    unittest.main(verbosity=2)
