from __future__ import annotations

import gzip
import hashlib
import importlib.util
from io import BytesIO
import json
from pathlib import Path
import sys
import tarfile
import tempfile
import unittest

SCRIPT = Path(__file__).parents[1] / "scripts" / "verify_container_oci.py"
SPEC = importlib.util.spec_from_file_location("verify_container_oci", SCRIPT)
assert SPEC and SPEC.loader
MODULE = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = MODULE
SPEC.loader.exec_module(MODULE)

SUMMARY_SCRIPT = Path(__file__).parents[1] / "scripts" / "summarize_trivy.py"
SUMMARY_SPEC = importlib.util.spec_from_file_location("summarize_trivy", SUMMARY_SCRIPT)
assert SUMMARY_SPEC and SUMMARY_SPEC.loader
SUMMARY_MODULE = importlib.util.module_from_spec(SUMMARY_SPEC)
sys.modules[SUMMARY_SPEC.name] = SUMMARY_MODULE
SUMMARY_SPEC.loader.exec_module(SUMMARY_MODULE)

CLASSIFIER_SCRIPT = Path(__file__).parents[1] / "scripts" / "classify_trivy_failure.py"
CLASSIFIER_SPEC = importlib.util.spec_from_file_location("classify_trivy_failure", CLASSIFIER_SCRIPT)
assert CLASSIFIER_SPEC and CLASSIFIER_SPEC.loader
CLASSIFIER_MODULE = importlib.util.module_from_spec(CLASSIFIER_SPEC)
sys.modules[CLASSIFIER_SPEC.name] = CLASSIFIER_MODULE
CLASSIFIER_SPEC.loader.exec_module(CLASSIFIER_MODULE)

BUILD_CLASSIFIER_SCRIPT = Path(__file__).parents[1] / "scripts" / "classify_build_failure.py"
BUILD_CLASSIFIER_SPEC = importlib.util.spec_from_file_location("classify_build_failure", BUILD_CLASSIFIER_SCRIPT)
assert BUILD_CLASSIFIER_SPEC and BUILD_CLASSIFIER_SPEC.loader
BUILD_CLASSIFIER_MODULE = importlib.util.module_from_spec(BUILD_CLASSIFIER_SPEC)
sys.modules[BUILD_CLASSIFIER_SPEC.name] = BUILD_CLASSIFIER_MODULE
BUILD_CLASSIFIER_SPEC.loader.exec_module(BUILD_CLASSIFIER_MODULE)

SBOM_SCRIPT = Path(__file__).parents[1] / "scripts" / "validate_cyclonedx.py"
SBOM_SPEC = importlib.util.spec_from_file_location("validate_cyclonedx", SBOM_SCRIPT)
assert SBOM_SPEC and SBOM_SPEC.loader
SBOM_MODULE = importlib.util.module_from_spec(SBOM_SPEC)
sys.modules[SBOM_SPEC.name] = SBOM_MODULE
SBOM_SPEC.loader.exec_module(SBOM_MODULE)

SANITIZER_SCRIPT = Path(__file__).parents[1] / "scripts" / "sanitize_cyclonedx.py"
SANITIZER_SPEC = importlib.util.spec_from_file_location("sanitize_cyclonedx", SANITIZER_SCRIPT)
assert SANITIZER_SPEC and SANITIZER_SPEC.loader
SANITIZER_MODULE = importlib.util.module_from_spec(SANITIZER_SPEC)
sys.modules[SANITIZER_SPEC.name] = SANITIZER_MODULE
SANITIZER_SPEC.loader.exec_module(SANITIZER_MODULE)

SOURCE = "1234567890abcdef1234567890abcdef12345678"
IMAGE_TAG = f"api-promotion-broker:source-{SOURCE}"


def digest(data: bytes) -> str:
    return "sha256:" + hashlib.sha256(data).hexdigest()


def json_bytes(value: dict) -> bytes:
    return json.dumps(value, separators=(",", ":")).encode()


def add_blob(blobs: dict[str, bytes], data: bytes) -> dict:
    blob_digest = digest(data)
    blobs[blob_digest] = data
    return {"digest": blob_digest, "size": len(data)}


def build_fixture(archive_path: Path, metadata_path: Path, *, source_sha: str = SOURCE,
                  label_sha: str = SOURCE, user: str = "65532:65532", include_spdx: bool = True,
                  unsafe_path: bool = False, runtime_archive_path: Path | None = None,
                  runtime_layer_transform=bytes) -> str:
    blobs: dict[str, bytes] = {}
    layer_stream = BytesIO()
    with tarfile.open(fileobj=layer_stream, mode="w") as rootfs_layer:
        file_data = b"synthetic broker runtime file"
        info = tarfile.TarInfo("synthetic.txt")
        info.size = len(file_data)
        rootfs_layer.addfile(info, BytesIO(file_data))
    layer_data = layer_stream.getvalue()
    layer_diff_id = digest(layer_data)
    image_config = json_bytes({
        "architecture": "amd64", "os": "linux",
        "config": {
            "User": user,
            "Labels": {
                "org.opencontainers.image.source": "https://github.com/scrolith-social/scrolith",
                "org.opencontainers.image.revision": label_sha,
            },
            "WorkingDir": "/app",
            "Entrypoint": ["/nodejs/bin/node"],
            "Cmd": ["src/runtime-composition.mjs"],
            "Env": ["NODE_ENV=production", "PORT=8080"],
            "ExposedPorts": {"8080/tcp": {}},
        },
        "rootfs": {"type": "layers", "diff_ids": [layer_diff_id]},
    })
    config_descriptor = add_blob(blobs, image_config)
    layer_descriptor = add_blob(blobs, layer_data)
    image_manifest = json_bytes({
        "schemaVersion": 2, "mediaType": MODULE.OCI_MANIFEST,
        "config": {"mediaType": MODULE.OCI_CONFIG, **config_descriptor},
        "layers": [{"mediaType": "application/vnd.oci.image.layer.v1.tar", **layer_descriptor}],
    })
    image_descriptor = {
        "mediaType": MODULE.OCI_MANIFEST, **add_blob(blobs, image_manifest),
        "platform": {"os": "linux", "architecture": "amd64"},
    }
    predicate_layers = []
    if include_spdx:
        spdx = json_bytes({"_type": "https://in-toto.io/Statement/v1", "predicateType": MODULE.SPDX,
            "subject": [{"name": "broker", "digest": {"sha256": image_descriptor["digest"].removeprefix("sha256:")}}],
            "predicate": {"spdxVersion": "SPDX-2.3"}})
        predicate_layers.append({"mediaType": "application/vnd.in-toto+json", **add_blob(blobs, spdx),
            "annotations": {"in-toto.io/predicate-type": MODULE.SPDX}})
    provenance = json_bytes({"_type": "https://in-toto.io/Statement/v1", "predicateType": MODULE.PROVENANCE,
        "subject": [{"name": "broker", "digest": {"sha256": image_descriptor["digest"].removeprefix("sha256:")}}],
        "predicate": {"buildDefinition": {"externalParameters": {"configSource": {
            "uri": f"https://github.com/scrolith-social/scrolith.git?ref={source_sha}&checksum={source_sha}&subdir=security/api-promotion-broker",
            "digest": {"gitCommit": source_sha}}}}, "runDetails": {"metadata": {"buildkit_completeness": {"resolvedDependencies": True}}}}})
    predicate_layers.append({"mediaType": "application/vnd.in-toto+json", **add_blob(blobs, provenance),
        "annotations": {"in-toto.io/predicate-type": MODULE.PROVENANCE}})
    empty_config_descriptor = add_blob(blobs, json_bytes({}))
    attestation = json_bytes({
        "schemaVersion": 2, "mediaType": MODULE.OCI_MANIFEST,
        "artifactType": MODULE.ATTESTATION,
        "config": {"mediaType": "application/vnd.oci.empty.v1+json", **empty_config_descriptor},
        "subject": {"mediaType": MODULE.OCI_MANIFEST, "digest": image_descriptor["digest"], "size": image_descriptor["size"]},
        "layers": predicate_layers,
    })
    attestation_descriptor = {
        "mediaType": MODULE.OCI_MANIFEST, **add_blob(blobs, attestation),
        "platform": {"os": "unknown", "architecture": "unknown"},
        "annotations": {"vnd.docker.reference.type": "attestation-manifest",
            "vnd.docker.reference.digest": image_descriptor["digest"]},
    }
    root_index = json_bytes({"schemaVersion": 2, "mediaType": MODULE.OCI_INDEX,
        "manifests": [image_descriptor, attestation_descriptor]})
    root_digest = digest(root_index)
    root_blob = add_blob(blobs, root_index)
    outer_index = json_bytes({"schemaVersion": 2, "mediaType": MODULE.OCI_INDEX,
        "manifests": [{"mediaType": MODULE.OCI_INDEX, **root_blob}]})
    with tarfile.open(archive_path, "w") as archive:
        members = {"oci-layout": json_bytes({"imageLayoutVersion": "1.0.0"}), "index.json": outer_index}
        for name, content in members.items():
            info = tarfile.TarInfo(name)
            info.size = len(content)
            archive.addfile(info, BytesIO(content))
        if unsafe_path:
            info = tarfile.TarInfo("../escape")
            info.size = 1
            archive.addfile(info, BytesIO(b"x"))
        for blob_digest, content in blobs.items():
            info = tarfile.TarInfo(f"blobs/sha256/{blob_digest.removeprefix('sha256:')}")
            info.size = len(content)
            archive.addfile(info, BytesIO(content))
    metadata_path.write_text(json.dumps({"containerimage.digest": root_digest,
        "containerimage.descriptor": {"mediaType": MODULE.OCI_INDEX, "digest": root_digest, "size": len(root_index)}}))
    if runtime_archive_path is not None:
        runtime_manifest = json_bytes([{
            "Config": config_descriptor["digest"].removeprefix("sha256:") + ".json",
            "RepoTags": [IMAGE_TAG],
            "Layers": ["layer/layer.tar"],
        }])
        with tarfile.open(runtime_archive_path, "w") as archive:
            for name, content in {
                "manifest.json": runtime_manifest,
                config_descriptor["digest"].removeprefix("sha256:") + ".json": image_config,
                "layer/layer.tar": runtime_layer_transform(layer_data),
            }.items():
                info = tarfile.TarInfo(name)
                info.size = len(content)
                archive.addfile(info, BytesIO(content))
    return root_digest

class ContainerOciTests(unittest.TestCase):
    def test_trivy_failure_classifier_emits_only_fixed_categories(self):
        cases = {
            "FATAL failed to download vulnerability DB from https://host/private?token=secret":
                "vulnerability_database_download_failed",
            "failed to extract image from /private/path": "image_archive_processing_failed",
            "context deadline exceeded for https://host/?credential=secret": "scanner_timeout",
            "unable to open /tmp/private.oci.tar as an OCI Image: stat /tmp/private.oci.tar/index.json: not a directory":
                "oci_archive_input_not_layout_directory",
            "fatal error: runtime error: out of memory near private/host/path":
                "scanner_resource_exhausted",
            "opaque secret-bearing failure text": "unclassified_scanner_failure",
        }
        for message, expected in cases.items():
            with self.subTest(expected=expected):
                result = CLASSIFIER_MODULE.classify(message)
                self.assertEqual(result, expected)
                self.assertNotIn("secret", result)
                self.assertNotIn("private", result)

    def test_trivy_diagnostic_reads_a_bounded_tail_and_emits_only_allowlisted_text(self):
        malicious = ("Bearer SECRET_TOKEN private-host.example /home/agent/private\n" * 2000 +
                     "unable to open /private/archive.tar as an OCI Image: "
                     "stat /private/archive.tar/index.json: not a directory\n" +
                     "password=hunter2\n")
        with tempfile.TemporaryDirectory() as directory:
            log = Path(directory) / "private.log"
            log.write_text(malicious, encoding="utf-8")
            result = CLASSIFIER_MODULE.classify_private_log(log)
        serialized = json.dumps(result)
        self.assertLessEqual(CLASSIFIER_MODULE.MAX_LOG_BYTES, 64 * 1024)
        self.assertEqual(result["failureClass"], "oci_archive_input_not_layout_directory")
        self.assertEqual(result["diagnosticCode"], "oci_archive_passed_where_layout_directory_required")
        for forbidden in ("SECRET_TOKEN", "private-host", "/home/agent", "hunter2", "archive.tar"):
            self.assertNotIn(forbidden, serialized)

    def test_trivy_diagnostic_formatter_fails_closed_when_log_is_missing(self):
        result = CLASSIFIER_MODULE.classify_private_log(Path("/missing/private/trivy.log"))
        self.assertEqual(result["failureClass"], "scanner_log_unavailable")
        self.assertNotIn("/missing", json.dumps(result))

    def test_build_failure_classifier_uses_only_fixed_allowlisted_categories(self):
        cases = (
            ("no space left on device at private/path", "resource_exhaustion", "runner_storage_exhausted"),
            ("failed to calculate checksum for private/path", "build_context", "build_context_input_missing"),
            ("failed to resolve source metadata for private/image", "base_image_resolution", "base_image_resolution_failed"),
            ("TLS handshake timeout for https://private.example/?token=secret", "network_or_registry", "build_network_request_failed"),
            ("npm ERR! ERESOLVE private-package password=hunter2", "dependency_install", "npm_eresolve"),
            ("npm error unrecognized failure password=hunter2", "dependency_install", "locked_dependency_install_failed"),
            ("exporter failed writing /private/archive.tar", "image_export", "image_export_failed"),
            ('#7 [dependencies 3/4] RUN npm ci\\n#7 ERROR: process "/bin/sh -c npm ci" did not complete successfully: exit code: 1',
             "dockerfile_command", "dockerfile_operation_returned_nonzero"),
            ("opaque token=DO-NOT-LEAK-THIS-SECRET", "unknown", "unclassified_build_failure"),
        )
        for log, category, code in cases:
            with self.subTest(code=code):
                result = BUILD_CLASSIFIER_MODULE.classify(log)
                self.assertEqual(result["failureCategory"], category)
                self.assertEqual(result["diagnosticCode"], code)
                self.assertNotIn("DO-NOT-LEAK-THIS-SECRET", json.dumps(result))
                self.assertNotIn("private.example", json.dumps(result))
                self.assertNotIn("hunter2", json.dumps(result))

    def test_npm_failure_codes_and_specific_causes_are_allowlisted(self):
        cases = {
            "npm error code " + code: "npm_" + code.lower()
            for code in ("EACCES", "EPERM", "ENOSPC", "ENOMEM", "ERESOLVE", "EUSAGE",
                         "EINTEGRITY", "ECONNRESET", "ETIMEDOUT", "EAI_AGAIN")
        }
        cases.update({
            "npm error code EUSAGE\n#7 0.9 npm error npm ci can only install packages when package.json and package-lock.json are in sync": "npm_lockfile_incompatible",
            "npm ERR! code CERT_HAS_EXPIRED": "npm_certificate_validation_failed",
            "npm error code UNABLE_TO_VERIFY_LEAF_SIGNATURE": "npm_certificate_validation_failed",
            "npm error code E503": "npm_registry_unavailable",
            "npm ERR! code ENOTFOUND": "npm_registry_unavailable",
            "npm error code EACCES\n#7 1.1 BROKER_CACHE_CLEAN_FAILED": "npm_cache_cleanup_failed",
            "BROKER_WORKDIR_DENIED": "working_directory_permission_failed",
            "BROKER_HOME_DENIED": "home_directory_permission_failed",
        })
        for message, code in cases.items():
            with self.subTest(code=code):
                log = ("#7 [dependencies 6/7] RUN npm ci && npm cache clean --force || echo BROKER_CACHE_CLEAN_FAILED\n"
                       "#7 0.9 " + message + "\n#7 ERROR: /private/example ::error::private-test-payload")
                result = BUILD_CLASSIFIER_MODULE.classify(log)
                self.assertEqual(result["diagnosticCode"], code)
                self.assertEqual((result["stage"], result["operation"]), ("dependencies", "RUN"))
                self.assertNotIn("private", json.dumps(result))

    def test_unknown_payload_and_untrusted_version_suffix_cannot_enter_build_summary(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            log, version = root / "private", root / "version"
            log.write_text("::warning:: BROKER_CACHE_CLEAN_FAILED /private/example\n"
                           "payload=EACCES\n::set-output name=name::private-test-payload")
            version.write_text("buildx v0.37.1-private-test-payload")
            result = BUILD_CLASSIFIER_MODULE.classify_private_log(log, version, root / "output", 1, 7)
            self.assertEqual(result["diagnosticCode"], "unclassified_build_failure")
            self.assertEqual(result["toolVersion"], "unavailable")
            line = BUILD_CLASSIFIER_MODULE.format_console_summary(result, "oci")
            for text in ("::", "EACCES", "/private", "private-test-payload"):
                self.assertNotIn(text, line)
            with self.assertRaises(ValueError):
                BUILD_CLASSIFIER_MODULE.format_console_summary(
                    {**result, "diagnosticCode": "untrusted", "failureCategory": None, "safeExcerpt": None}, "oci")

    def test_build_failure_diagnostic_is_bounded_and_redacts_malicious_log_content(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            log = root / "private-buildx.log"
            version = root / "buildx-version.txt"
            output = root / "partial.oci.tar"
            version.write_text("buildx=github.com/docker/buildx v0.37.1\n", encoding="utf-8")
            output.write_bytes(b"partial archive")
            hostile = "Bearer SECRET_TOKEN private-runner.example /home/runner/private password=hunter2\n"
            log.write_text(
                hostile * 3000
                + '#12 [dependencies 2/4] RUN npm ci\n'
                + '#12 ERROR: process "/bin/sh -c npm ci" did not complete successfully: exit code: 1\n',
                encoding="utf-8",
            )

            result = BUILD_CLASSIFIER_MODULE.classify_private_log(
                log, version, output, exit_code=1, duration_seconds=9
            )
            serialized = json.dumps(result)
            self.assertEqual(result["tool"], "docker-buildx")
            self.assertEqual(result["toolVersion"], "v0.37.1")
            self.assertEqual(result["failureCategory"], "dockerfile_command")
            self.assertEqual(result["diagnosticCode"], "dockerfile_operation_returned_nonzero")
            self.assertEqual(result["stage"], "dependencies")
            self.assertEqual(result["operation"], "RUN")
            self.assertEqual(result["exitCode"], 1)
            self.assertEqual(result["durationSeconds"], 9)
            self.assertTrue(result["privateLogPresent"])
            self.assertEqual(result["logBytesExamined"], BUILD_CLASSIFIER_MODULE.MAX_LOG_BYTES)
            self.assertTrue(result["outputPresent"])
            self.assertEqual(result["outputBytes"], len(b"partial archive"))
            self.assertFalse(result["rawLogIncluded"])
            for forbidden in ("SECRET_TOKEN", "private-runner.example", "/home/runner", "hunter2", "npm ci", "private-buildx.log"):
                self.assertNotIn(forbidden, serialized)


    def test_build_failure_console_summary_is_allowlisted_and_rejects_untrusted_fields(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            log = root / "private-buildx.log"
            version = root / "buildx-version.txt"
            output = root / "partial.oci.tar"
            version.write_text("buildx=github.com/docker/buildx v0.37.1\n", encoding="utf-8")
            output.write_bytes(b"partial archive")
            log.write_text(
                "Bearer SECRET_TOKEN private-runner.example /home/runner/private password=hunter2\n"
                + '#12 [dependencies 2/4] RUN npm ci\n'
                + '#12 ERROR: process "/bin/sh -c npm ci" did not complete successfully: exit code: 1\n',
                encoding="utf-8",
            )
            result = BUILD_CLASSIFIER_MODULE.classify_private_log(log, version, output, 1, 9)
            line = BUILD_CLASSIFIER_MODULE.format_console_summary(result, "oci")
            self.assertTrue(line.startswith("build_failure_diagnostic={"))
            summary = json.loads(line.split("=", 1)[1])
            self.assertEqual(summary["failureCategory"], "dockerfile_command")
            self.assertEqual(summary["diagnosticCode"], "dockerfile_operation_returned_nonzero")
            self.assertEqual(summary["stage"], "dependencies")
            self.assertEqual(summary["operation"], "RUN")
            self.assertFalse(summary["rawLogIncluded"])
            for forbidden in ("SECRET_TOKEN", "private-runner.example", "/home/runner", "hunter2", "npm ci", "private-buildx.log"):
                self.assertNotIn(forbidden, line)

            for field, value in (("toolVersion", "v0.37.1 token=secret"), ("stage", "/home/runner/private"), ("safeExcerpt", "raw private log")):
                corrupted = dict(result)
                corrupted[field] = value
                with self.assertRaises(ValueError):
                    BUILD_CLASSIFIER_MODULE.format_console_summary(corrupted, "oci")

    def test_build_failure_diagnostic_records_unavailable_private_log_without_path(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            result = BUILD_CLASSIFIER_MODULE.classify_private_log(
                root / "missing-private.log", root / "missing-version.txt",
                root / "missing-output.tar", exit_code=1, duration_seconds=0
            )
            self.assertEqual(result["failureClass"], "buildx_nonzero_exit")
            self.assertEqual(result["failureCategory"], "diagnostic_unavailable")
            self.assertEqual(result["diagnosticCode"], "build_log_unavailable")
            self.assertEqual(result["toolVersion"], "unavailable")
            self.assertFalse(result["privateLogPresent"])
            self.assertFalse(result["outputPresent"])
            self.assertNotIn(str(root), json.dumps(result))

    def test_cyclonedx_sbom_is_validated_and_bound_to_verified_oci_identity(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            sbom = root / "image.cdx.json"
            identity = root / "identity.json"
            sbom.write_text(json.dumps({
                "bomFormat": "CycloneDX", "specVersion": "1.6", "version": 1,
                "metadata": {"timestamp": "2026-12-16T00:00:00Z", "component": {"type": "container", "name": "api-promotion-broker@sha256:" + "a" * 64}},
                "components": [{"type": "library", "name": "synthetic", "version": "1.0.0"}],
                "dependencies": [{"ref": "synthetic@1.0.0", "dependsOn": []}],
            }), encoding="utf-8")
            identity.write_text(json.dumps({
                "sourceCommit": SOURCE, "platform": "linux/amd64",
                "ociIndexDigest": "sha256:" + "a" * 64,
                "platformManifestDigest": "sha256:" + "b" * 64,
                "ociArchiveSha256": "c" * 64,
            }), encoding="utf-8")
            result = SBOM_MODULE.validate(sbom, identity, SOURCE, "0.77.0")
            self.assertEqual(result["bomFormat"], "CycloneDX")
            self.assertEqual(result["sourceCommit"], SOURCE)
            self.assertEqual(result["componentCount"], 1)
            self.assertRegex(result["sbomSha256"], r"^[a-f0-9]{64}$")

            sbom.write_text(json.dumps({"bomFormat": "SPDX", "components": []}), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "not CycloneDX"):
                SBOM_MODULE.validate(sbom, identity, SOURCE, "0.77.0")

    def test_cyclonedx_sbom_rejects_identity_from_another_source(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            sbom = root / "image.cdx.json"
            identity = root / "identity.json"
            sbom.write_text(json.dumps({
                "bomFormat": "CycloneDX", "specVersion": "1.6", "version": 1,
                "components": [{"type": "library", "name": "synthetic"}],
            }), encoding="utf-8")
            identity.write_text(json.dumps({
                "sourceCommit": "f" * 40, "platform": "linux/amd64",
                "ociIndexDigest": "sha256:" + "a" * 64,
                "platformManifestDigest": "sha256:" + "b" * 64,
                "ociArchiveSha256": "c" * 64,
            }), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "identity is incomplete"):
                SBOM_MODULE.validate(sbom, identity, SOURCE, "0.77.0")

    def test_safe_failure_code_classifies_known_errors_without_returning_exception_text(self):
        known = ValueError("Buildx metadata and OCI archive index differ: secret-like-detail")
        unknown = ValueError("DO-NOT-LEAK-THIS-SECRET")

        self.assertEqual(MODULE.safe_failure_code(known), "buildx_metadata_index_mismatch")
        self.assertEqual(MODULE.safe_failure_code(unknown), "unclassified_valueerror")
        self.assertNotIn("DO-NOT-LEAK-THIS-SECRET", MODULE.safe_failure_code(unknown))

    def test_valid_oci_and_docker_runtime_archives_are_source_and_rootfs_bound(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            archive, metadata = root / "image.oci.tar", root / "metadata.json"
            runtime_archive = root / "image.runtime.docker.tar"
            build_fixture(archive, metadata, runtime_archive_path=runtime_archive)
            evidence = MODULE.verify_oci_archive(
                archive, metadata, SOURCE, root / "layout", runtime_archive, IMAGE_TAG
            )
            self.assertEqual(evidence["sourceCommit"], SOURCE)
            self.assertEqual(evidence["platform"], "linux/amd64")
            self.assertEqual(evidence["runtimeUser"], "65532:65532")
            self.assertEqual(evidence["runtimeEntrypoint"], ["/nodejs/bin/node"])
            self.assertEqual(evidence["runtimeCmd"], ["src/runtime-composition.mjs"])
            self.assertEqual(evidence["attestations"], [MODULE.PROVENANCE, MODULE.SPDX])
            self.assertRegex(evidence["ociArchiveSha256"], r"^[a-f0-9]{64}$")
            self.assertRegex(evidence["dockerRuntimeArchiveSha256"], r"^[a-f0-9]{64}$")

    def test_wrong_provenance_source_fails(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            archive, metadata = root / "image.oci.tar", root / "metadata.json"
            build_fixture(archive, metadata, source_sha="f" * 40, label_sha=SOURCE)
            with self.assertRaisesRegex(ValueError, "source commit"):
                MODULE.verify_oci_archive(archive, metadata, SOURCE, root / "layout")

    def test_provenance_source_must_be_exact_repository_and_commit_digest(self):
        self.assertTrue(MODULE._source_matches({
            "uri": f"https://github.com/scrolith-social/scrolith.git?ref={SOURCE}&checksum={SOURCE}&subdir=security/api-promotion-broker",
            "digest": {"gitCommit": SOURCE},
        }, SOURCE))
        self.assertTrue(MODULE._source_matches({
            "uri": "https://github.com/scrolith-social/scrolith.git",
            "digest": {"sha1": SOURCE},
        }, SOURCE))
        for uri in (
            f"https://github.com/scrolith-social/scrolith.git?ref=prefix{SOURCE}&subdir=security/api-promotion-broker",
            f"https://github.com/scrolith-social/scrolith.git?ref={SOURCE}&checksum=other",
            f"https://github.com/scrolith-social/scrolith-malicious.git?ref={SOURCE}",
            f"https://attacker.example/scrolith-social/scrolith.git?ref={SOURCE}",
        ):
            self.assertFalse(MODULE._source_matches({"uri": uri, "digest": {"gitCommit": SOURCE}}, SOURCE))
        self.assertFalse(MODULE._source_matches({
            "uri": "https://github.com/scrolith-social/scrolith.git",
            "digest": {"other": SOURCE},
        }, SOURCE))

    def test_root_user_fails(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            archive, metadata = root / "image.oci.tar", root / "metadata.json"
            build_fixture(archive, metadata, user="0")
            with self.assertRaisesRegex(ValueError, "non-root contract"):
                MODULE.verify_oci_archive(archive, metadata, SOURCE, root / "layout")

    def test_missing_buildkit_sbom_fails(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            archive, metadata = root / "image.oci.tar", root / "metadata.json"
            build_fixture(archive, metadata, include_spdx=False)
            with self.assertRaisesRegex(ValueError, "missing its SBOM"):
                MODULE.verify_oci_archive(archive, metadata, SOURCE, root / "layout")

    def test_unsafe_archive_paths_are_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            archive, metadata = root / "image.oci.tar", root / "metadata.json"
            build_fixture(archive, metadata, unsafe_path=True)
            with self.assertRaisesRegex(ValueError, "unsafe path"):
                MODULE.verify_oci_archive(archive, metadata, SOURCE, root / "layout")

    def test_trivy_secret_match_content_never_enters_summary(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            report = root / "trivy.json"
            report.write_text(json.dumps({"SchemaVersion": 2, "Results": [{"Target": "runtime", "Secrets": [{
                "RuleID": "test-rule", "Category": "private-key", "Severity": "HIGH",
                "StartLine": 4, "Match": "DO-NOT-LEAK-THIS-SECRET", "Code": {"Lines": ["raw"]},
            }]}]}))
            identity = root / "identity.json"
            identity.write_text(json.dumps({
                "sourceCommit": SOURCE,
                "platform": "linux/amd64",
                "ociIndexDigest": "sha256:" + "a" * 64,
                "platformManifestDigest": "sha256:" + "b" * 64,
                "ociArchiveSha256": "c" * 64,
            }))
            summary = SUMMARY_MODULE.summarize(report, SOURCE, "0.77.0", 1, identity)
            serialized = json.dumps(summary)
            self.assertNotIn("DO-NOT-LEAK-THIS-SECRET", serialized)
            self.assertNotIn("raw", serialized)
            self.assertEqual(summary["findingCount"], 1)
            self.assertEqual(summary["scanStatus"], "completed-with-findings")
            self.assertEqual(summary["ociIndexDigest"], "sha256:" + "a" * 64)

    def test_trivy_summary_normalizes_host_paths_and_classifies_empty_error(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            report = root / "trivy.json"
            report.write_text(json.dumps({"SchemaVersion": 2, "Results": [{
                "Target": "/home/runner/work/private/repository/_temp/image (debian 12.15)",
                "Vulnerabilities": [{"VulnerabilityID": "TEST-CVE", "PkgName": "libx",
                    "InstalledVersion": "1.0", "FixedVersion": "1.1", "Severity": "HIGH"}],
            }]}))
            identity = root / "identity.json"
            identity.write_text(json.dumps({
                "sourceCommit": SOURCE,
                "platform": "linux/amd64",
                "ociIndexDigest": "sha256:" + "a" * 64,
                "platformManifestDigest": "sha256:" + "b" * 64,
                "ociArchiveSha256": "c" * 64,
            }))
            summary = SUMMARY_MODULE.summarize(report, SOURCE, "0.77.0", 1, identity)
            serialized = json.dumps(summary)
            self.assertIn('"target": "image filesystem"', serialized)
            self.assertNotIn("/home/runner", serialized)
            self.assertNotIn("private/repository", serialized)
            self.assertEqual(summary["scanStatus"], "completed-with-findings")

            report.write_text(json.dumps({"SchemaVersion": 2, "Results": [{"Target": "Node.js"}]}))
            summary = SUMMARY_MODULE.summarize(report, SOURCE, "0.77.0", 1, identity)
            self.assertEqual(summary["scanStatus"], "completed-with-error")

    def test_trivy_summary_rejects_identity_for_another_source(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            report = root / "trivy.json"
            report.write_text(json.dumps({"SchemaVersion": 2, "Results": [{"Target": "runtime"}]}))
            identity = root / "identity.json"
            identity.write_text(json.dumps({
                "sourceCommit": "f" * 40,
                "platform": "linux/amd64",
                "ociIndexDigest": "sha256:" + "a" * 64,
                "platformManifestDigest": "sha256:" + "b" * 64,
                "ociArchiveSha256": "c" * 64,
            }))
            with self.assertRaisesRegex(ValueError, "does not match source"):
                SUMMARY_MODULE.summarize(report, SOURCE, "0.77.0", 0, identity)

    def test_trivy_summary_rejects_missing_or_empty_scan_results(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            identity = root / "identity.json"
            identity.write_text(json.dumps({
                "sourceCommit": SOURCE,
                "platform": "linux/amd64",
                "ociIndexDigest": "sha256:" + "a" * 64,
                "platformManifestDigest": "sha256:" + "b" * 64,
                "ociArchiveSha256": "c" * 64,
            }))
            report = root / "trivy.json"
            for content in ({}, {"SchemaVersion": 2, "Results": []}):
                report.write_text(json.dumps(content))
                with self.assertRaisesRegex(ValueError, "schema or result set"):
                    SUMMARY_MODULE.summarize(report, SOURCE, "0.77.0", 0, identity)


    def test_docker_exporter_gzip_layer_is_verified_against_uncompressed_diff_id(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            archive, metadata, runtime = root / "oci.tar", root / "meta.json", root / "docker.tar"
            build_fixture(archive, metadata, runtime_archive_path=runtime, runtime_layer_transform=gzip.compress)
            identity = MODULE.verify_oci_archive(archive, metadata, SOURCE, root / "layout", runtime, IMAGE_TAG)
            self.assertEqual(identity["dockerGzipLayersVerified"], 1)
            self.assertEqual(identity["dockerRuntimeArchiveSha256"], hashlib.sha256(runtime.read_bytes()).hexdigest())

    def test_docker_exporter_gzip_layer_rejects_modified_and_truncated_payloads(self):
        for transform in (lambda data: gzip.compress(data + b"modified"), lambda data: gzip.compress(data)[:-4]):
            with self.subTest(), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                archive, metadata, runtime = root / "oci.tar", root / "meta.json", root / "docker.tar"
                build_fixture(archive, metadata, runtime_archive_path=runtime, runtime_layer_transform=transform)
                with self.assertRaisesRegex(ValueError, "Docker archive layer"):
                    MODULE.verify_oci_archive(archive, metadata, SOURCE, root / "layout", runtime, IMAGE_TAG)

    def test_docker_runtime_archive_rejects_tampered_layer_bytes(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            archive, metadata = root / "image.oci.tar", root / "metadata.json"
            runtime_archive = root / "image.runtime.docker.tar"
            build_fixture(archive, metadata, runtime_archive_path=runtime_archive)
            tampered = root / "tampered.runtime.docker.tar"
            with tarfile.open(runtime_archive, "r") as original, tarfile.open(tampered, "w") as output:
                for member in original.getmembers():
                    source = original.extractfile(member)
                    data = source.read() if source is not None else b""
                    if member.name == "layer/layer.tar":
                        data += b"tampered"
                    copied = tarfile.TarInfo(member.name)
                    copied.size = len(data)
                    output.addfile(copied, BytesIO(data))
            with self.assertRaisesRegex(ValueError, "layer differs"):
                MODULE.verify_oci_archive(
                    archive, metadata, SOURCE, root / "layout", tampered, IMAGE_TAG
                )

    def test_loaded_image_inspection_requires_the_exact_nonroot_runtime_contract(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            archive, metadata = root / "image.oci.tar", root / "metadata.json"
            runtime_archive = root / "image.runtime.docker.tar"
            build_fixture(archive, metadata, runtime_archive_path=runtime_archive)
            identity = MODULE.verify_oci_archive(
                archive, metadata, SOURCE, root / "layout", runtime_archive, IMAGE_TAG
            )
            identity_path, inspect_path = root / "identity.json", root / "inspect.json"
            identity_path.write_text(json.dumps(identity), encoding="utf-8")
            inspect = {
                "Id": identity["imageConfigDigest"], "Os": "linux", "Architecture": "amd64",
                "Config": {
                    "User": "65532:65532", "Entrypoint": ["/nodejs/bin/node"],
                    "Cmd": ["src/runtime-composition.mjs"], "WorkingDir": "/app",
                    "Env": ["NODE_ENV=production", "PORT=8080"], "ExposedPorts": {"8080/tcp": {}},
                },
                "RootFS": {"Layers": identity["rootfsDiffIds"]},
            }
            inspect_path.write_text(json.dumps(inspect), encoding="utf-8")
            result = MODULE.verify_loaded_runtime_image(inspect_path, identity_path)
            self.assertEqual(result["runtimeUser"], "65532:65532")
            inspect["Config"]["User"] = "0"
            inspect_path.write_text(json.dumps(inspect), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "differs from verified OCI identity"):
                MODULE.verify_loaded_runtime_image(inspect_path, identity_path)

    def test_cyclonedx_runner_path_is_normalized_only_for_image_identity_and_rejected_elsewhere(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            document_path, identity_path, output_path = root / "raw.cdx.json", root / "identity.json", root / "safe.cdx.json"
            original = {
                "bomFormat": "CycloneDX", "specVersion": "1.6", "version": 1,
                "metadata": {"component": {"type": "container", "name": "/home/runner/work/_temp/broker-layout"}},
                "components": [{"type": "library", "name": "synthetic", "version": "1.0.0"}],
                "dependencies": [{"ref": "synthetic@1.0.0", "dependsOn": []}],
            }
            identity = {"ociIndexDigest": "sha256:" + "a" * 64}
            document_path.write_text(json.dumps(original), encoding="utf-8")
            identity_path.write_text(json.dumps(identity), encoding="utf-8")
            result = SANITIZER_MODULE.sanitize(document_path, identity_path, output_path)
            safe = json.loads(output_path.read_text(encoding="utf-8"))
            self.assertEqual(result["metadataComponent"], "api-promotion-broker@" + identity["ociIndexDigest"])
            self.assertEqual(safe["components"], original["components"])
            self.assertEqual(safe["dependencies"], original["dependencies"])
            self.assertEqual(safe["metadata"]["component"]["name"], result["metadataComponent"])
            original["components"][0]["name"] = "/home/runner/work/leak/path"
            document_path.write_text(json.dumps(original), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "unnormalized runner path"):
                SANITIZER_MODULE.sanitize(document_path, identity_path, output_path)

if __name__ == "__main__":
    unittest.main()
