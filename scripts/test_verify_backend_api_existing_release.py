from __future__ import annotations

import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import verify_backend_api_existing_release as verifier


COMPUTED_IMAGE = {
    "imageDigest": verifier.IMAGE_DIGEST,
    "platformManifestDigest": verifier.PLATFORM_MANIFEST_DIGEST,
    "imageConfigDigest": verifier.IMAGE_CONFIG_DIGEST,
    "platform": "linux/amd64",
}


class ExistingReleaseEvidenceTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory(prefix="api-release-evidence-test-")
        self.root = Path(self.temp.name)
        self.build = self.root / "build"
        self.publication = self.root / "publication"
        self.source = self.root / "source"
        self.evidence = self.build / "backend-api-release-evidence"
        self.evidence.mkdir(parents=True)
        self.publication.mkdir()
        dockerfile = self.source / "deploy" / "docker" / "backend.Dockerfile"
        dockerfile.parent.mkdir(parents=True)
        dockerfile.write_text("FROM node:22\n", encoding="utf-8")
        self.dockerfile_sha = hashlib.sha256(dockerfile.read_bytes()).hexdigest()
        self.archive = self.build / "scrolith-backend-runtime.oci.tar"
        self.archive.write_bytes(b"synthetic-archive-for-validator-unit-test")
        self.archive_sha = hashlib.sha256(self.archive.read_bytes()).hexdigest()
        identity = {**verifier.EXPECTED_IDENTITY, "ociArchiveSha256": self.archive_sha}
        (self.evidence / "image-identity.json").write_text(json.dumps(identity), encoding="utf-8")
        metadata = {
            "containerimage.digest": verifier.IMAGE_DIGEST,
            "containerimage.descriptor": {
                "digest": verifier.IMAGE_DIGEST,
                "mediaType": "application/vnd.oci.image.index.v1+json",
            },
            "buildx.build.provenance": "synthetic-attestation-reference",
        }
        provenance = {
            "builder": "GitHub-hosted ubuntu-24.04 / Docker Buildx",
            "workflowRunId": verifier.BUILD_RUN_ID,
            "workflowRunAttempt": verifier.BUILD_RUN_ATTEMPT,
            "sourceCommit": verifier.SOURCE_SHA,
            "frontendGitlink": verifier.FRONTEND_GITLINK,
            "buildCommand": verifier.BUILD_COMMAND,
            "dockerfileSha256": self.dockerfile_sha,
            "buildMetadata": metadata,
            "image": identity,
        }
        (self.evidence / "build-provenance.json").write_text(json.dumps(provenance), encoding="utf-8")
        (self.evidence / "build-metadata.json").write_text(json.dumps(metadata), encoding="utf-8")
        (self.evidence / "oci-archive.sha256").write_text(
            f"{self.archive_sha}  scrolith-backend-runtime.oci.tar\n", encoding="utf-8"
        )
        (self.evidence / "image-sbom.cdx.json").write_text(json.dumps({
            "bomFormat": "CycloneDX",
            "specVersion": "1.7",
            "metadata": {"tools": {"components": [{"name": "trivy", "version": verifier.TRIVY_VERSION}]}},
            "components": [{"name": "express", "version": "5.2.1"}],
        }), encoding="utf-8")
        self._write_scan(self.evidence, "")

        manifest = {
            "schemaVersion": 2,
            "mediaType": "application/vnd.oci.image.index.v1+json",
            "manifests": [{
                "mediaType": "application/vnd.oci.image.manifest.v1+json",
                "digest": verifier.PLATFORM_MANIFEST_DIGEST,
                "platform": {"architecture": "amd64", "os": "linux"},
            }],
        }
        manifest_bytes = json.dumps(manifest, separators=(",", ":")).encode()
        (self.publication / "acr-manifest.json").write_bytes(manifest_bytes)
        (self.publication / "acr-image-identity.json").write_text(json.dumps({
            "registry": verifier.REGISTRY,
            "repository": verifier.REPOSITORY,
            "tag": verifier.RELEASE_TAG,
            "digest": verifier.IMAGE_DIGEST,
            "sourceCommit": verifier.SOURCE_SHA,
        }), encoding="utf-8")
        (self.publication / "skopeo-pushed-digest.txt").write_text(verifier.IMAGE_DIGEST + "\n", encoding="utf-8")
        (self.publication / "publish-request.txt").write_text(
            f"sourceSHA={verifier.SOURCE_SHA}\nreleaseTag={verifier.RELEASE_TAG}\nexpectedDigest={verifier.IMAGE_DIGEST}\n",
            encoding="utf-8",
        )
        self._write_scan(self.publication, "post-push-")
        self.provenance_path = self.evidence / "build-provenance.json"

    def tearDown(self) -> None:
        self.temp.cleanup()

    @staticmethod
    def _write_scan(directory: Path, prefix: str) -> None:
        counts = {severity: 0 for severity in verifier.SEVERITIES}
        report = {"Metadata": {"SchemaVersion": 2}, "Results": []}
        summary = {
            "imageDigest": verifier.IMAGE_DIGEST,
            "scanner": f"Trivy {verifier.TRIVY_VERSION}",
            "database": {"UpdatedAt": "2026-12-14T00:00:00Z"},
            "scanStatus": "completed-no-findings",
            "severityCounts": counts,
            "findingCount": 0,
            "exitCode": 0,
            "noSuppressions": True,
            "findings": [],
        }
        (directory / f"{prefix}trivy-report.json").write_text(json.dumps(report), encoding="utf-8")
        (directory / f"{prefix}trivy-summary.json").write_text(json.dumps(summary), encoding="utf-8")

    def _verify(self):
        return verifier.verify_release_evidence(
            self.build,
            self.publication,
            self.source,
            oci_inspector=lambda _archive, _metadata: dict(COMPUTED_IMAGE),
            manifest_digest_calculator=lambda _raw: verifier.IMAGE_DIGEST,
            expected_archive_sha256=self.archive_sha,
        )

    def test_accepts_exact_build_publication_source_and_artifact_evidence(self) -> None:
        result = self._verify()
        self.assertEqual(result["sourceCommit"], verifier.SOURCE_SHA)
        self.assertEqual(result["registryImage"], f"{verifier.REGISTRY}/{verifier.REPOSITORY}@{verifier.IMAGE_DIGEST}")

    def test_rejects_mismatched_source_and_frontend_gitlink(self) -> None:
        provenance_path = self.evidence / "build-provenance.json"
        provenance = json.loads(provenance_path.read_text())
        provenance["sourceCommit"] = "0" * 40
        provenance_path.write_text(json.dumps(provenance))
        with self.assertRaisesRegex(verifier.EvidenceError, "approved source tree"):
            self._verify()

    def test_rejects_tampered_archive_checksum_before_oci_inspection(self) -> None:
        self.archive.write_bytes(b"tampered")
        with self.assertRaisesRegex(verifier.EvidenceError, "archive checksum"):
            self._verify()

    def test_rejects_changed_provenance_dockerfile_sbom_and_scan(self) -> None:
        dockerfile = self.source / "deploy" / "docker" / "backend.Dockerfile"
        dockerfile.write_text("FROM unreviewed:latest\n")
        with self.assertRaisesRegex(verifier.EvidenceError, "Dockerfile differs"):
            self._verify()
        dockerfile.write_text("FROM node:22\n")
        sbom = json.loads((self.evidence / "image-sbom.cdx.json").read_text())
        sbom["components"] = []
        (self.evidence / "image-sbom.cdx.json").write_text(json.dumps(sbom))
        with self.assertRaisesRegex(verifier.EvidenceError, "no package inventory"):
            self._verify()
        sbom["components"] = [{"name": "express", "version": "5.2.1"}]
        (self.evidence / "image-sbom.cdx.json").write_text(json.dumps(sbom))
        scan = json.loads((self.publication / "post-push-trivy-summary.json").read_text())
        scan["noSuppressions"] = False
        (self.publication / "post-push-trivy-summary.json").write_text(json.dumps(scan))
        with self.assertRaisesRegex(verifier.EvidenceError, "suppressed or incomplete"):
            self._verify()

    def test_rejects_wrong_registry_repository_and_vulnerability_report_mismatch(self) -> None:
        identity_path = self.publication / "acr-image-identity.json"
        identity = json.loads(identity_path.read_text())
        identity["repository"] = "another-repository"
        identity_path.write_text(json.dumps(identity))
        with self.assertRaisesRegex(verifier.EvidenceError, "Publication identity"):
            self._verify()
        identity["repository"] = verifier.REPOSITORY
        identity_path.write_text(json.dumps(identity))
        report = json.loads((self.publication / "post-push-trivy-report.json").read_text())
        report["Results"] = [{"Vulnerabilities": [{"Severity": "HIGH"}]}]
        (self.publication / "post-push-trivy-report.json").write_text(json.dumps(report))
        with self.assertRaisesRegex(verifier.EvidenceError, "raw report contains vulnerabilities"):
            self._verify()

    def test_registry_copy_must_preserve_index_platform_and_config_digests(self) -> None:
        result = verifier.verify_registry_archive(
            self.archive,
            self.provenance_path,
            oci_inspector=lambda _archive, _metadata: dict(COMPUTED_IMAGE),
        )
        self.assertEqual(result["imageDigest"], verifier.IMAGE_DIGEST)
        with self.assertRaisesRegex(verifier.EvidenceError, "Pulled registry OCI archive"):
            verifier.verify_registry_archive(
                self.archive,
                self.provenance_path,
                oci_inspector=lambda _archive, _metadata: {**COMPUTED_IMAGE, "platformManifestDigest": "sha256:" + "0" * 64},
            )


if __name__ == "__main__":
    unittest.main(verbosity=2)
