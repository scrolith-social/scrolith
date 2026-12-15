#!/usr/bin/env python3
"""Classify scanner failures using fixed labels; never echo private log text."""

from __future__ import annotations

from pathlib import Path
import sys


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
    if "failed to initialize scanner" in message or "unable to initialize scanner" in message:
        return "scanner_initialization_failed"
    if "failed to load image" in message or "failed to extract image" in message or "unable to parse image" in message:
        return "image_archive_processing_failed"
    if "no such file or directory" in message or "permission denied" in message or "cannot open" in message:
        return "scanner_resource_access_failed"
    return "unclassified_scanner_failure"


def main() -> None:
    if len(sys.argv) != 2:
        raise SystemExit("usage: classify_trivy_failure.py PRIVATE_LOG")
    try:
        log_text = Path(sys.argv[1]).read_text(encoding="utf-8", errors="replace")
    except OSError:
        print("scanner_log_unavailable")
        return
    print(classify(log_text))


if __name__ == "__main__":
    main()
