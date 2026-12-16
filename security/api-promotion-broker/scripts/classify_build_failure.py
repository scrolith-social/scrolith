from __future__ import annotations

import argparse
import json
from pathlib import Path
import re
from typing import Any

MAX_LOG_BYTES = 64 * 1024
MAX_DURATION_SECONDS = 24 * 60 * 60

# These fixed messages are the only diagnostic text allowed into retained evidence.
# Match emitted sentinel lines only, never the Dockerfile command echoed by BuildKit.
_OUTPUT = r"(?m)^(?:#[0-9]+ +[0-9.]+ +)?"
_NPM = _OUTPUT + r"npm (?:error|ERR!) +(?:code +)?"
_NPM_CODES = (
    "EACCES", "EPERM", "ENOSPC", "ENOMEM", "ERESOLVE", "EUSAGE", "EINTEGRITY",
    "ECONNRESET", "ETIMEDOUT", "EAI_AGAIN",
)
DIAGNOSTICS = (
    (re.compile(_OUTPUT + r"BROKER_WORKDIR_DENIED$"), "dependency_permissions", "working_directory_permission_failed", "The non-root dependency directory ownership or write probe failed."),
    (re.compile(_OUTPUT + r"BROKER_HOME_DENIED$"), "dependency_permissions", "home_directory_permission_failed", "The dependency user's home directory was not writable."),
    (re.compile(_OUTPUT + r"BROKER_CACHE_CLEAN_FAILED$"), "dependency_cache", "npm_cache_cleanup_failed", "npm cache cleanup failed after the locked installation."),
    (re.compile(_NPM + r".*(?:can only install packages when .*in sync|can only install with an existing package-lock|Invalid: .*lock file|Missing: .*from lock file|unsupported lockfile version|ELOCKVERIFY|ELOCKFILE)", re.I), "dependency_install", "npm_lockfile_incompatible", "npm rejected the dependency lockfile."),
    (re.compile(_NPM + r".*(?:CERT_[A-Z_]+|UNABLE_TO_(?:VERIFY_LEAF_SIGNATURE|GET_ISSUER_CERT(?:_LOCALLY)?)|SELF_SIGNED_CERT_IN_CHAIN|DEPTH_ZERO_SELF_SIGNED_CERT|self[- ]signed certificate|unable to verify the first certificate|certificate has expired)", re.I), "dependency_install", "npm_certificate_validation_failed", "npm reported a certificate validation failure."),
    (re.compile(_NPM + r"(?:E(?:404|429|5[0-9]{2}|CONNREFUSED|NOTFOUND)|(?:404|429|5[0-9]{2}) )\b"), "dependency_install", "npm_registry_unavailable", "The npm registry or requested resource was unavailable."),
    *((re.compile(_NPM + code + r"\b"), "dependency_install", "npm_" + code.lower(), "npm reported " + code + " during locked installation.") for code in _NPM_CODES),
    (re.compile(r"(?i)no space left on device|disk quota exceeded|insufficient storage"), "resource_exhaustion", "runner_storage_exhausted", "Buildx reported runner storage exhaustion."),
    (re.compile(r"(?i)out of memory|oomkilled|process was killed"), "resource_exhaustion", "runner_memory_exhausted", "Buildx reported a killed or out-of-memory build process."),
    (re.compile(r"(?i)failed to calculate checksum|failed to compute cache key|not found in build context"), "build_context", "build_context_input_missing", "Buildx could not resolve a declared build-context input."),
    (re.compile(r"(?i)failed to resolve source metadata|manifest unknown|pull access denied|failed to fetch.*manifest"), "base_image_resolution", "base_image_resolution_failed", "Buildx could not resolve a pinned source image."),
    (re.compile(r"(?i)TLS handshake timeout|i/o timeout|context deadline exceeded|connection reset|temporary failure in name resolution|network is unreachable|\b(EAI_AGAIN|ECONNRESET|ETIMEDOUT|ENOTFOUND)\b"), "network_or_registry", "build_network_request_failed", "A build network request failed or timed out."),
    (re.compile(r"(?i)npm ERR!|npm error|ERESOLVE|EINTEGRITY"), "dependency_install", "locked_dependency_install_failed", "The locked dependency installation returned an error."),
    (re.compile(r"(?i)unknown (?:flag|option)|unsupported .*exporter|exporter.*(?:not supported|unknown option)"), "build_configuration", "build_option_rejected", "Buildx rejected a build or exporter option."),
    (re.compile(r"(?i)failed to export|exporter failed|exporting to (?:oci|docker) image format.*failed"), "image_export", "image_export_failed", "Buildx failed while exporting the image archive."),
    (re.compile(r"(?i)executor failed running|did not complete successfully|process .* exit code: [1-9]"), "dockerfile_command", "dockerfile_operation_returned_nonzero", "A Dockerfile operation returned a non-zero status."),
)

_STAGE_LINE = re.compile(r"^#(?P<id>\d+)\s+\[(?P<stage>[A-Za-z0-9_-]+)(?:\s+\d+/\d+)?\]\s+(?P<operation>RUN|COPY|ADD|FROM)\b", re.I)
_STAGE_ERROR = re.compile(r"^#(?P<id>\d+)\s+ERROR\b", re.I)
_VERSION = re.compile(r"\bv(?P<version>[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4})(?=\s|$)")


def _stage_and_operation(text: str) -> tuple[str, str]:
    steps: dict[str, tuple[str, str]] = {}
    failed_ids: list[str] = []
    for line in text.splitlines():
        stage_match = _STAGE_LINE.match(line.strip())
        if stage_match:
            stage = stage_match.group("stage").lower()
            stage = stage if stage in {"dependencies", "runtime"} else "unknown"
            operation = stage_match.group("operation").upper()
            steps[stage_match.group("id")] = (stage, operation)
        error_match = _STAGE_ERROR.match(line.strip())
        if error_match:
            failed_ids.append(error_match.group("id"))
    for step_id in reversed(failed_ids):
        if step_id in steps:
            return steps[step_id]
    # Some Buildx versions omit the numbered error line. Use a stage only when
    # the bounded log contains exactly one distinct operation; never expose it.
    distinct = set(steps.values())
    return next(iter(distinct)) if len(distinct) == 1 else ("unknown", "unknown")


def classify(text: str) -> dict[str, str]:
    for pattern, category, code, excerpt in DIAGNOSTICS:
        if pattern.search(text):
            stage, operation = _stage_and_operation(text)
            return {
                "failureCategory": category,
                "diagnosticCode": code,
                "safeExcerpt": excerpt,
                "stage": stage,
                "operation": operation,
            }
    stage, operation = _stage_and_operation(text)
    return {
        "failureCategory": "unknown",
        "diagnosticCode": "unclassified_build_failure",
        "safeExcerpt": "No allowlisted Buildx diagnostic pattern matched.",
        "stage": stage,
        "operation": operation,
    }


def _read_version(path: Path) -> str:
    try:
        with path.open("rb") as stream:
            value = stream.read(4096).decode("utf-8", errors="replace")
    except OSError:
        return "unavailable"
    match = _VERSION.search(value[:4096])
    return f"v{match.group('version')}" if match else "unavailable"


def classify_private_log(
    log_path: Path,
    version_path: Path,
    output_path: Path,
    exit_code: int,
    duration_seconds: int,
) -> dict[str, Any]:
    try:
        raw_size = log_path.stat().st_size
        with log_path.open("rb") as stream:
            if raw_size > MAX_LOG_BYTES:
                stream.seek(-MAX_LOG_BYTES, 2)
            raw = stream.read(MAX_LOG_BYTES + 1)
        raw = raw[-MAX_LOG_BYTES:]
        decoded = raw.decode("utf-8", errors="replace")
        diagnosis = classify(decoded)
        log_present = True
        bytes_examined = len(raw)
    except OSError:
        diagnosis = {
            "failureCategory": "diagnostic_unavailable",
            "diagnosticCode": "build_log_unavailable",
            "safeExcerpt": "The private Buildx diagnostic log was unavailable to the formatter.",
            "stage": "unknown",
            "operation": "unknown",
        }
        log_present = False
        bytes_examined = 0

    try:
        output_size = output_path.stat().st_size
        output_present = output_size > 0
    except OSError:
        output_size = 0
        output_present = False

    safe_exit_code = exit_code if isinstance(exit_code, int) and 0 <= exit_code <= 255 else 1
    safe_duration = duration_seconds if isinstance(duration_seconds, int) and 0 <= duration_seconds <= MAX_DURATION_SECONDS else 0
    return {
        "tool": "docker-buildx",
        "toolVersion": _read_version(version_path),
        "failureClass": "buildx_nonzero_exit",
        "failureCategory": diagnosis["failureCategory"],
        "diagnosticCode": diagnosis["diagnosticCode"],
        "safeExcerpt": diagnosis["safeExcerpt"],
        "stage": diagnosis["stage"],
        "operation": diagnosis["operation"],
        "exitCode": safe_exit_code,
        "durationSeconds": safe_duration,
        "privateLogPresent": log_present,
        "logBytesExamined": min(bytes_examined, MAX_LOG_BYTES),
        "outputPresent": output_present,
        "outputBytes": output_size,
        "rawLogIncluded": False,
    }



def format_console_summary(result: dict[str, Any], phase: str) -> str:
    """Return a one-line summary containing only fixed allowlisted diagnostics."""
    if phase not in {"oci", "runtime"}:
        raise ValueError("invalid build phase")
    diagnostic_by_code = {
        code: (category, excerpt)
        for _pattern, category, code, excerpt in DIAGNOSTICS
    }
    diagnostic_by_code["build_log_unavailable"] = (
        "diagnostic_unavailable",
        "The private Buildx diagnostic log was unavailable to the formatter.",
    )
    diagnostic_by_code["unclassified_build_failure"] = (
        "unknown", "No allowlisted Buildx diagnostic pattern matched.",
    )
    category, excerpt = diagnostic_by_code.get(
        result.get("diagnosticCode"), (None, None)
    )
    if result.get("tool") != "docker-buildx":
        raise ValueError("invalid diagnostic tool")
    if result.get("failureClass") != "buildx_nonzero_exit":
        raise ValueError("invalid build failure class")
    if category is None or result.get("failureCategory") != category or result.get("safeExcerpt") != excerpt:
        raise ValueError("diagnostic does not match the allowlist")
    if result.get("stage") not in {"dependencies", "runtime", "unknown"}:
        raise ValueError("invalid build stage")
    if result.get("operation") not in {"RUN", "COPY", "ADD", "FROM", "unknown"}:
        raise ValueError("invalid build operation")
    if not re.fullmatch(r"(?:v[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}|unavailable)", str(result.get("toolVersion"))):
        raise ValueError("invalid Buildx version")

    numeric_fields = ("exitCode", "durationSeconds", "logBytesExamined", "outputBytes")
    for field in numeric_fields:
        value = result.get(field)
        if not isinstance(value, int) or isinstance(value, bool) or value < 0 or value > 2**63 - 1:
            raise ValueError(f"invalid numeric diagnostic field: {field}")
    if not 1 <= result["exitCode"] <= 255:
        raise ValueError("invalid failed build exit code")
    if result["durationSeconds"] > MAX_DURATION_SECONDS or result["logBytesExamined"] > MAX_LOG_BYTES:
        raise ValueError("diagnostic bound exceeded")
    if not isinstance(result.get("privateLogPresent"), bool) or not isinstance(result.get("outputPresent"), bool):
        raise ValueError("invalid diagnostic presence field")
    if result.get("rawLogIncluded") is not False:
        raise ValueError("raw build log must never be included")

    safe = {
        "phase": phase,
        "tool": "docker-buildx",
        "toolVersion": result["toolVersion"],
        "failureClass": "buildx_nonzero_exit",
        "failureCategory": category,
        "diagnosticCode": result["diagnosticCode"],
        "safeExcerpt": excerpt,
        "stage": result["stage"],
        "operation": result["operation"],
        "exitCode": result["exitCode"],
        "durationSeconds": result["durationSeconds"],
        "privateLogPresent": result["privateLogPresent"],
        "logBytesExamined": result["logBytesExamined"],
        "outputPresent": result["outputPresent"],
        "outputBytes": result["outputBytes"],
        "rawLogIncluded": False,
    }
    return "build_failure_diagnostic=" + json.dumps(safe, sort_keys=True, separators=(",", ":"))


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--log", type=Path, required=True)
    parser.add_argument("--version-file", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--output-path", type=Path, required=True)
    parser.add_argument("--summary-file", type=Path, required=True)
    parser.add_argument("--prefix", choices=("oci", "runtime"), required=True)
    parser.add_argument("--exit-code", type=int, required=True)
    parser.add_argument("--duration-seconds", type=int, required=True)
    args = parser.parse_args()

    result = classify_private_log(
        args.log, args.version_file, args.output_path, args.exit_code, args.duration_seconds
    )
    console = format_console_summary(result, args.prefix)
    args.output.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, sort_keys=True) + "\n", encoding="utf-8")
    values = (
        (f"{args.prefix}_build_status", "failed"),
        (f"{args.prefix}_build_failure_class", result["failureClass"]),
        (f"{args.prefix}_build_category", result["failureCategory"]),
        (f"{args.prefix}_build_diagnostic_code", result["diagnosticCode"]),
        (f"{args.prefix}_build_stage", result["stage"]),
        (f"{args.prefix}_build_operation", result["operation"]),
        (f"{args.prefix}_build_tool_version", result["toolVersion"]),
        (f"{args.prefix}_build_exit_code", str(result["exitCode"])),
        (f"{args.prefix}_build_duration_seconds", str(result["durationSeconds"])),
        (f"{args.prefix}_build_private_log_present", str(result["privateLogPresent"]).lower()),
        (f"{args.prefix}_build_log_bytes_examined", str(result["logBytesExamined"])),
        (f"{args.prefix}_archive_present", str(result["outputPresent"]).lower()),
        (f"{args.prefix}_archive_bytes", str(result["outputBytes"])),
        (f"{args.prefix}_raw_log_included", str(result["rawLogIncluded"]).lower()),
    )
    args.summary_file.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with args.summary_file.open("a", encoding="utf-8") as summary:
        for key, value in values:
            summary.write(f"{key}={value}\n")
    print(console, flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
