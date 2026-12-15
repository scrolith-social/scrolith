#!/usr/bin/env python3
"""Classify scanner failures from a bounded private log without echoing it."""

from __future__ import annotations

import json
from pathlib import Path
import sys

MAX_LOG_BYTES = 64 * 1024

SAFE_DETAILS: dict[str, tuple[str, str]] = {
    "scanner_cli_option_rejected": (
        "trivy_cli_option_rejected",
        "Trivy rejected a command-line option; the scan did not produce an accepted report.",
    ),
    "vulnerability_database_download_failed": (
        "vulnerability_database_unavailable",
        "Trivy could not obtain the vulnerability database.",
    ),
    "scanner_timeout": (
        "scanner_execution_timeout",
        "The Trivy process reported a timeout.",
    ),
    "image_format_unsupported": (
        "unsupported_image_media_type",
        "Trivy rejected an image media type.",
    ),
    "oci_archive_input_not_layout_directory": (
        "oci_archive_passed_where_layout_directory_required",
        "The OCI archive file was passed to a reader that requires an extracted OCI layout directory.",
    ),
    "scanner_initialization_failed": (
        "scanner_initialization_error",
        "Trivy could not initialize its scanner.",
    ),
    "image_archive_processing_failed": (
        "image_input_processing_error",
        "Trivy could not process the supplied image input.",
    ),
    "scanner_resource_access_failed": (
        "scanner_file_access_error",
        "Trivy could not access a required local file.",
    ),
    "scanner_resource_exhausted": (
        "scanner_resource_exhaustion",
        "The scanner process reported resource exhaustion.",
    ),
    "scanner_internal_error": (
        "scanner_internal_error",
        "Trivy reported an internal error.",
    ),
    "unclassified_scanner_failure": (
        "no_allowlisted_error_signature_matched",
        "No allowlisted Trivy error signature matched; the failure remains unclassified.",
    ),
    "scanner_log_unavailable": (
        "private_scanner_log_unavailable",
        "The private Trivy diagnostic log was unavailable.",
    ),
    "diagnostic_formatter_failed": (
        "diagnostic_formatter_failed",
        "The diagnostic formatter failed; the scan remains failed.",
    ),
}


def classify(text: str) -> str:
    message = text.lower()
    if "unknown flag" in message or "flag provided but not defined" in message:
        return "scanner_cli_option_rejected"
    if ("failed to download" in message or "unable to download" in message) and (
        "db" in message or "database" in message
    ):
        return "vulnerability_database_download_failed"
    if "context deadline exceeded" in message or "timed out" in message or "timeout" in message:
        return "scanner_timeout"
    if "unsupported media type" in message or "unexpected media type" in message:
        return "image_format_unsupported"
    if ("index.json" in message and "not a directory" in message and
            ("oci image" in message or "oci layout" in message)):
        return "oci_archive_input_not_layout_directory"
    if "failed to initialize scanner" in message or "unable to initialize scanner" in message:
        return "scanner_initialization_failed"
    if "failed to load image" in message or "failed to extract image" in message or "unable to parse image" in message:
        return "image_archive_processing_failed"
    if "no such file or directory" in message or "permission denied" in message or "cannot open" in message:
        return "scanner_resource_access_failed"
    if any(token in message for token in ("out of memory", "oom-kill", "cannot allocate memory")):
        return "scanner_resource_exhausted"
    if "panic:" in message or "runtime error:" in message:
        return "scanner_internal_error"
    return "unclassified_scanner_failure"


def classify_private_log(path: Path) -> dict[str, str]:
    """Read only a bounded tail and return fixed, non-user-controlled fields."""
    try:
        with path.open("rb") as stream:
            stream.seek(0, 2)
            size = stream.tell()
            stream.seek(max(0, size - MAX_LOG_BYTES))
            text = stream.read(MAX_LOG_BYTES).decode("utf-8", errors="replace")
        category = classify(text)
    except OSError:
        category = "scanner_log_unavailable"
    except Exception:
        category = "diagnostic_formatter_failed"
    code, summary = SAFE_DETAILS.get(category, SAFE_DETAILS["diagnostic_formatter_failed"])
    return {"failureClass": category, "diagnosticCode": code, "safeSummary": summary}


def main() -> None:
    if len(sys.argv) != 3:
        # Fixed output is safe even when the formatter is invoked incorrectly.
        result = SAFE_DETAILS["diagnostic_formatter_failed"]
        print(json.dumps({"failureClass": "diagnostic_formatter_failed",
                          "diagnosticCode": result[0], "safeSummary": result[1]}))
        return
    result = classify_private_log(Path(sys.argv[1]))
    try:
        destination = Path(sys.argv[2])
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    except Exception:
        # Do not surface exception text; the caller still has the scanner's nonzero exit.
        result = {"failureClass": "diagnostic_formatter_failed",
                  "diagnosticCode": SAFE_DETAILS["diagnostic_formatter_failed"][0],
                  "safeSummary": SAFE_DETAILS["diagnostic_formatter_failed"][1]}
    print(json.dumps(result, separators=(",", ":")))


if __name__ == "__main__":
    main()
