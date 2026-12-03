#!/usr/bin/env python3
"""Tests for pinned Scrolitha Core OCI provenance and model evidence."""

from __future__ import annotations

from io import BytesIO
import json
import os
from pathlib import Path
import sys
import tarfile
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import scrolitha_core_oci_evidence as core


def _json_bytes(value: dict) -> bytes:
    return json.dumps(value, separators=(",", ":")).encode("utf-8")


def _blob(blobs: dict[str, bytes], value: bytes) -> dict:
    import hashlib

    digest = f"sha256:{hashlib.sha256(value).hexdigest()}"
    blobs[digest] = value
    return {"digest": digest, "size": len(value)}


def _oci_fixture(root: Path) -> tuple[dict, str]:
    blobs: dict[str, bytes] = {}
    config_descriptor = _blob(blobs, _json_bytes({"os": "linux", "architecture": "amd64"}))
    image_manifest = _json_bytes(
        {
            "schemaVersion": 2,
            "mediaType": core._OCI.OCI_MANIFEST,
            "config": {
                "mediaType": "application/vnd.oci.image.config.v1+json",
                **config_descriptor,
            },
            "layers": [],
        }
    )
    image_digest_descriptor = _blob(blobs, image_manifest)
    platform_digest = image_digest_descriptor["digest"]
    platform_size = image_digest_descriptor["size"]
    platform_descriptor = {
        "mediaType": core._OCI.OCI_MANIFEST,
        **image_digest_descriptor,
        "platform": {"os": "linux", "architecture": "amd64"},
    }

    slsa_statement = {
        "_type": "https://in-toto.io/Statement/v1",
        "subject": [{"name": "scrolitha-core", "digest": {"sha256": platform_digest.removeprefix("sha256:")}}],
        "predicateType": core.SLSA_PREDICATE,
        "predicate": {
            "buildDefinition": {
                "resolvedDependencies": [
                    {
                        "uri": f"https://{core.SOURCE_REPOSITORY}.git#{core.APPROVED_SOURCE_SHA}:geezle-backend/infra/scrolitha-core",
                        "digest": {"gitCommit": core.APPROVED_SOURCE_SHA},
                    }
                ]
            }
        },
    }
    sbom_statement = {
        "_type": "https://in-toto.io/Statement/v1",
        "subject": [{"name": "scrolitha-core", "digest": {"sha256": platform_digest.removeprefix("sha256:")}}],
        "predicateType": core.SPDX_PREDICATE,
        "predicate": {"spdxVersion": "SPDX-2.3", "packages": []},
    }
    slsa_layer = _blob(blobs, _json_bytes(slsa_statement))
    sbom_layer = _blob(blobs, _json_bytes(sbom_statement))
    empty_config = _blob(blobs, _json_bytes({}))
    attestation_manifest = _json_bytes(
        {
            "schemaVersion": 2,
            "mediaType": core._OCI.OCI_MANIFEST,
            "artifactType": "application/vnd.docker.attestation.manifest.v1+json",
            "config": {"mediaType": "application/vnd.oci.empty.v1+json", **empty_config},
            "subject": {
                "mediaType": core._OCI.OCI_MANIFEST,
                "digest": platform_digest,
                "size": platform_size,
            },
            "layers": [
                {
                    "mediaType": "application/vnd.in-toto+json",
                    **slsa_layer,
                    "annotations": {"in-toto.io/predicate-type": core.SLSA_PREDICATE},
                },
                {
                    "mediaType": "application/vnd.in-toto+json",
                    **sbom_layer,
                    "annotations": {"in-toto.io/predicate-type": core.SPDX_PREDICATE},
                },
            ],
        }
    )
    attestation_descriptor = {
        "mediaType": core._OCI.OCI_MANIFEST,
        **_blob(blobs, attestation_manifest),
        "platform": {"os": "unknown", "architecture": "unknown"},
        "annotations": {
            core._OCI.ATTESTATION_TYPE: "attestation-manifest",
            "vnd.docker.reference.digest": platform_digest,
        },
    }
    root_index_data = _json_bytes(
        {
            "schemaVersion": 2,
            "mediaType": core._OCI.OCI_INDEX,
            "manifests": [platform_descriptor, attestation_descriptor],
        }
    )
    import hashlib

    root_digest = f"sha256:{hashlib.sha256(root_index_data).hexdigest()}"
    root_descriptor = {
        "mediaType": core._OCI.OCI_INDEX,
        "digest": root_digest,
        "size": len(root_index_data),
    }
    outer_index = _json_bytes(
        {"schemaVersion": 2, "mediaType": core._OCI.OCI_INDEX, "manifests": [root_descriptor]}
    )
    with tarfile.open(root, "w") as archive:
        for name, data in (
            ("oci-layout", _json_bytes({"imageLayoutVersion": "1.0.0"})),
            ("index.json", outer_index),
            (f"blobs/sha256/{root_digest.split(':', 1)[1]}", root_index_data),
        ):
            member = tarfile.TarInfo(name)
            member.size = len(data)
            archive.addfile(member, BytesIO(data))
        for digest, data in blobs.items():
            member = tarfile.TarInfo(f"blobs/sha256/{digest.split(':', 1)[1]}")
            member.size = len(data)
            archive.addfile(member, BytesIO(data))
    metadata = {
        "containerimage.digest": root_digest,
        "containerimage.descriptor": {
            "mediaType": core._OCI.OCI_INDEX,
            "digest": root_digest,
            "size": len(root_index_data),
        },
    }
    return metadata, platform_digest


class ScrolithaCoreEvidenceTests(unittest.TestCase):
    def test_source_must_be_the_full_approved_commit(self) -> None:
        core.verify_source_sha(core.APPROVED_SOURCE_SHA)
        for invalid in (core.APPROVED_SOURCE_SHA[:12], "f" * 40):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                core.verify_source_sha(invalid)

    def test_pinned_qwen_manifest_is_verified_from_source(self) -> None:
        source = Path(os.environ["SCROLITHA_CORE_SOURCE_DIR"])
        self.assertEqual(
            core.verify_qwen_manifest(source / "model-manifests" / "qwen3-8b.json"),
            core.APPROVED_MODEL_MANIFEST_SHA256,
        )

    def test_manifest_hash_mismatch_is_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "manifest.json"
            path.write_text("{}\n", encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "approved immutable manifest"):
                core.verify_qwen_manifest(path)

    def test_slsa_provenance_binds_repository_commit_and_image_subject(self) -> None:
        source_sha = core.APPROVED_SOURCE_SHA
        image_digest = "sha256:" + "a" * 64
        statement = {
            "predicateType": core.SLSA_PREDICATE,
            "subject": [{"digest": {"sha256": image_digest.removeprefix("sha256:")}}],
            "predicate": {
                "buildDefinition": {
                    "resolvedDependencies": [
                        {
                            "uri": f"https://{core.SOURCE_REPOSITORY}.git#{source_sha}:geezle-backend/infra/scrolitha-core",
                            "digest": {"gitCommit": source_sha},
                        }
                    ]
                }
            },
        }
        core.verify_slsa_source(statement, source_sha, image_digest)

    def test_slsa_rejects_wrong_source_repository_commit_or_subject(self) -> None:
        source_sha = core.APPROVED_SOURCE_SHA
        image_digest = "sha256:" + "a" * 64
        base = {
            "predicateType": core.SLSA_PREDICATE,
            "subject": [{"digest": {"sha256": image_digest.removeprefix("sha256:")}}],
            "predicate": {
                "buildDefinition": {
                    "resolvedDependencies": [
                        {
                            "uri": f"https://{core.SOURCE_REPOSITORY}.git#{source_sha}:core",
                            "digest": {"gitCommit": source_sha},
                        }
                    ]
                }
            },
        }
        mutations = (
            lambda value: value["predicate"]["buildDefinition"]["resolvedDependencies"][0]["digest"].update(gitCommit="f" * 40),
            lambda value: value["predicate"]["buildDefinition"]["resolvedDependencies"][0].update(uri="https://example.invalid/repo#" + source_sha),
            lambda value: value["subject"][0]["digest"].update(sha256="b" * 64),
        )
        for mutate in mutations:
            statement = json.loads(json.dumps(base))
            mutate(statement)
            with self.subTest(statement=statement), self.assertRaises(ValueError):
                core.verify_slsa_source(statement, source_sha, image_digest)

    def test_slsa_rejects_repository_lookalikes_and_noncanonical_urls(self) -> None:
        source_sha = core.APPROVED_SOURCE_SHA
        image_digest = "sha256:" + "a" * 64
        for uri in (
            f"https://github.com/scrolith-social/scrolith.evil.git#{source_sha}",
            f"https://github.com/scrolith-social/scrolith-fork.git#{source_sha}",
            f"https://github.com/scrolith-social/scrolith.git.evil#{source_sha}",
            f"https://attacker@github.com/scrolith-social/scrolith.git#{source_sha}",
            f"https://github.com/scrolith-social/scrolith.git?redirect=attacker#{source_sha}",
            f"http://github.com/scrolith-social/scrolith.git#{source_sha}",
        ):
            statement = {
                "predicateType": core.SLSA_PREDICATE,
                "subject": [{"digest": {"sha256": image_digest.removeprefix("sha256:")}}],
                "predicate": {
                    "buildDefinition": {
                        "resolvedDependencies": [{"uri": uri, "digest": {"gitCommit": source_sha}}]
                    }
                },
            }
            with self.subTest(uri=uri), self.assertRaises(ValueError):
                core.verify_slsa_source(statement, source_sha, image_digest)

    def test_spdx_subject_must_match_scanned_platform_manifest(self) -> None:
        image_digest = "sha256:" + "a" * 64
        statement = {"subject": [{"digest": {"sha256": "b" * 64}}]}
        with self.assertRaisesRegex(ValueError, "SPDX SBOM subject"):
            core.verify_attestation_subject(statement, image_digest, "SPDX SBOM")

    def test_oci_evidence_extracts_and_records_bound_slsa_and_spdx_statements(self) -> None:
        source = Path(os.environ["SCROLITHA_CORE_SOURCE_DIR"])
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            archive = root / "core.oci.tar"
            metadata, platform_digest = _oci_fixture(archive)
            metadata_path = root / "metadata.json"
            metadata_path.write_text(json.dumps(metadata), encoding="utf-8")
            output = root / "evidence"
            identity = core.record_core_evidence(
                archive,
                metadata_path,
                core.APPROVED_SOURCE_SHA,
                source,
                output,
            )
            self.assertEqual(identity["platformManifestDigest"], platform_digest)
            self.assertEqual(identity["qwenModel"], "qwen3:8b")
            self.assertTrue((output / "image-identity.json").is_file())
            provenance = json.loads((output / "build-provenance.json").read_text(encoding="utf-8"))
            self.assertEqual(provenance["sourceCommit"], core.APPROVED_SOURCE_SHA)
            sbom = json.loads((output / "sbom.spdx.json").read_text(encoding="utf-8"))
            self.assertEqual(sbom["predicateType"], core.SPDX_PREDICATE)


if __name__ == "__main__":
    unittest.main()
