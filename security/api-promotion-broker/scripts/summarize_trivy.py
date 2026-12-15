#!/usr/bin/env python3
"""Write a safe Trivy summary that never includes secret match contents."""

from __future__ import annotations

from collections import Counter
import datetime
import json
from pathlib import Path
import re
import sys

SHA_RE = re.compile(r"[0-9a-f]{40}\Z")
SEVERITIES = ("UNKNOWN", "LOW", "MEDIUM", "HIGH", "CRITICAL")


def safe_target(value: object) -> str:
    """Keep useful scanner labels but never export runner or filesystem paths."""
    if not isinstance(value, str) or not value:
        return "unknown"
    if value == "Node.js":
        return value
    if value.startswith(("/", "\\\\")) or re.match(r"^[A-Za-z]:[\\/]", value):
        return "image filesystem"
    if "/" in value or "\\" in value:
        return "image component"
    if re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9 ._-]{0,79}", value):
        return value
    return "image component"


def summarize(report_path: Path, source_sha: str, version: str, exit_code: int,
              identity_path: Path) -> dict:
    if not SHA_RE.fullmatch(source_sha):
        raise ValueError("invalid source SHA")
    if not re.fullmatch(r"\d+\.\d+\.\d+", version):
        raise ValueError("invalid Trivy version")
    identity = json.loads(identity_path.read_text(encoding="utf-8"))
    if (identity.get("sourceCommit") != source_sha or identity.get("platform") != "linux/amd64" or
            not re.fullmatch(r"sha256:[0-9a-f]{64}", str(identity.get("ociIndexDigest", ""))) or
            not re.fullmatch(r"sha256:[0-9a-f]{64}", str(identity.get("platformManifestDigest", ""))) or
            not re.fullmatch(r"[0-9a-f]{64}", str(identity.get("ociArchiveSha256", "")))):
        raise ValueError("verified image identity is incomplete or does not match the source")
    report = json.loads(report_path.read_text(encoding="utf-8"))
    results = report.get("Results") if isinstance(report, dict) else None
    if (not isinstance(report, dict) or not isinstance(report.get("SchemaVersion"), int) or
            not isinstance(results, list) or not results or
            any(not isinstance(result, dict) for result in results)):
        raise ValueError("Trivy report schema or result set is incomplete")
    counts = Counter()
    safe_findings = []
    for result in results:
        target = safe_target(result.get("Target"))
        for item in result.get("Vulnerabilities") or []:
            if not isinstance(item, dict):
                raise ValueError("Trivy vulnerability result is malformed")
            severity = item.get("Severity") if item.get("Severity") in SEVERITIES else "UNKNOWN"
            counts[("vulnerability", severity)] += 1
            safe_findings.append({"scanner": "vulnerability", "target": target,
                "id": item.get("VulnerabilityID"), "package": item.get("PkgName"),
                "installedVersion": item.get("InstalledVersion"), "fixedVersion": item.get("FixedVersion"),
                "severity": severity})
        for item in result.get("Misconfigurations") or []:
            if not isinstance(item, dict):
                raise ValueError("Trivy misconfiguration result is malformed")
            severity = item.get("Severity") if item.get("Severity") in SEVERITIES else "UNKNOWN"
            counts[("misconfiguration", severity)] += 1
            safe_findings.append({"scanner": "misconfiguration", "target": target,
                "id": item.get("ID"), "title": item.get("Title"), "severity": severity})
        for item in result.get("Secrets") or []:
            if not isinstance(item, dict):
                raise ValueError("Trivy secret result is malformed")
            severity = item.get("Severity") if item.get("Severity") in SEVERITIES else "UNKNOWN"
            counts[("secret", severity)] += 1
            safe_findings.append({"scanner": "secret", "target": target,
                "id": item.get("RuleID"), "category": item.get("Category"),
                "startLine": item.get("StartLine"), "severity": severity})
    metadata = report.get("Metadata") or {}
    if safe_findings:
        scan_status = "completed-with-findings"
    elif int(exit_code) == 0:
        scan_status = "completed-no-findings"
    else:
        scan_status = "completed-with-error"
    summary = {
        "sourceCommit": source_sha,
        "ociIndexDigest": identity["ociIndexDigest"],
        "platformManifestDigest": identity["platformManifestDigest"],
        "ociArchiveSha256": identity["ociArchiveSha256"],
        "platform": identity["platform"],
        "scanner": f"Trivy {version}",
        "database": {key: metadata.get(key) for key in ("Version", "Type", "UpdatedAt", "NextUpdate", "DownloadedAt") if key in metadata},
        "exitCode": int(exit_code),
        "suppressionFilesDisabled": True,
        "severityCounts": {
            kind: {severity: counts[(kind, severity)] for severity in SEVERITIES}
            for kind in ("vulnerability", "misconfiguration", "secret")
        },
        "findingCount": len(safe_findings),
        "scanStatus": scan_status,
        "generatedAtUtc": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "findings": safe_findings,
    }
    return summary


def main() -> None:
    if len(sys.argv) != 7:
        raise SystemExit("usage: summarize_trivy.py REPORT OUTPUT SOURCE_SHA VERSION EXIT_CODE VERIFIED_IDENTITY")
    raw, output, source_sha, version, exit_code, identity = sys.argv[1:]
    try:
        summary = summarize(Path(raw), source_sha, version, int(exit_code), Path(identity))
        Path(output).write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
        print(f"Trivy sanitized summary: {summary['scanStatus']}; findings={summary['findingCount']}")
    except Exception as error:
        print(f"Trivy summary failed: {type(error).__name__}")
        raise SystemExit(1) from None


if __name__ == "__main__":
    main()
