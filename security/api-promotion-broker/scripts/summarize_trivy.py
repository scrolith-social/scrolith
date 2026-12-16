#!/usr/bin/env python3
"""Emit an allowlisted Trivy inventory without raw descriptions or secret matches."""

from __future__ import annotations

from collections import Counter
import datetime
import json
from pathlib import Path
import re
import sys
from urllib.parse import urlsplit

SHA_RE = re.compile(r"[0-9a-f]{40}\Z")
DIGEST_RE = re.compile(r"sha256:[0-9a-f]{64}\Z")
IMAGE_REF_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9./:_-]{0,254}@sha256:[0-9a-f]{64}\Z")
SEVERITIES = ("UNKNOWN", "LOW", "MEDIUM", "HIGH", "CRITICAL")
TOKEN_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:+/@-]{0,255}\Z")
VERSION_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:+, <>!=|~^/()_-]{0,255}\Z")
PATH_PART_RE = re.compile(r"[A-Za-z0-9._@+-]{1,160}\Z")
SAFE_ADVISORY_HOSTS = {
    "access.redhat.com", "avd.aquasec.com", "cve.org", "github.com",
    "nvd.nist.gov", "osv.dev", "salsa.debian.org", "security-tracker.debian.org",
    "ubuntu.com", "www.cve.org",
}
SAFE_STATUSES = {
    "affected", "fixed", "not_affected", "under_investigation",
    "will_not_fix", "wont_fix", "end_of_life",
}


def safe_target(value: object) -> str:
    """Keep useful scanner labels but never export runner or filesystem paths."""
    if not isinstance(value, str) or not value:
        return "unknown"
    if value == "Node.js":
        return value
    if value.startswith(("/", "\\")) or re.match(r"^[A-Za-z]:[\\/]", value):
        return "image filesystem"
    if "/" in value or "\\" in value:
        return "image component"
    if re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9 ._-]{0,79}", value):
        return value
    return "image component"


def safe_scalar(value: object, maximum: int = 256) -> str | None:
    if not isinstance(value, str) or len(value) > maximum or not TOKEN_RE.fullmatch(value):
        return None
    return value


def safe_version(value: object, maximum: int = 256) -> str | None:
    if not isinstance(value, str) or len(value) > maximum or not VERSION_RE.fullmatch(value):
        return None
    return value


def safe_package_path(value: object) -> str | None:
    if not isinstance(value, str) or "\\" in value or "\x00" in value:
        return None
    normalized = value
    if normalized.startswith("/rootfs/"):
        normalized = normalized[len("/rootfs"):]
    elif normalized.startswith("rootfs/"):
        normalized = "/" + normalized[len("rootfs/"):]
    elif not normalized.startswith("/"):
        normalized = "/" + normalized
    parts = normalized.split("/")[1:]
    if any(part in ("", ".", "..") for part in parts):
        return None
    if not any(normalized.startswith(prefix) for prefix in ("/usr/", "/nodejs/", "/app/")):
        return None
    if any(not PATH_PART_RE.fullmatch(part) for part in parts):
        return None
    if len(normalized) > 512:
        return None
    return normalized


def _package_map(result: dict) -> dict[str, dict]:
    packages = result.get("Packages") or []
    if not isinstance(packages, list):
        return {}
    output: dict[str, dict] = {}
    for package in packages:
        if not isinstance(package, dict):
            continue
        identifier = package.get("Identifier") or package.get("PkgIdentifier")
        uid = identifier.get("UID") if isinstance(identifier, dict) else None
        if isinstance(uid, str) and uid:
            output[uid] = package
    return output


def _purl_type(identifier: object, package: dict) -> str | None:
    candidates = []
    if isinstance(identifier, dict):
        candidates.append(identifier.get("PURL"))
    package_identifier = package.get("Identifier") or package.get("PkgIdentifier")
    if isinstance(package_identifier, dict):
        candidates.append(package_identifier.get("PURL"))
    for purl in candidates:
        if isinstance(purl, str):
            match = re.match(r"^pkg:([A-Za-z0-9.+-]+)/", purl)
            if match:
                return match.group(1).lower()
    return None


def _safe_label(value: object, maximum: int = 160) -> str | None:
    if not isinstance(value, str) or len(value) > maximum:
        return None
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9 ._+-]*", value):
        return None
    return value


def _advisory_source(item: dict) -> dict:
    source = item.get("DataSource")
    if not isinstance(source, dict):
        return {"name": None, "host": None}
    name = _safe_label(source.get("Name"), 120)
    host = None
    url = source.get("URL")
    if isinstance(url, str):
        try:
            parsed = urlsplit(url)
            if (parsed.scheme == "https" and parsed.hostname in SAFE_ADVISORY_HOSTS and
                    not parsed.username and not parsed.password and not parsed.query and not parsed.fragment):
                host = parsed.hostname.lower()
        except ValueError:
            pass
    return {"name": name, "host": host}


def _advisory_url(item: dict) -> str | None:
    value = item.get("PrimaryURL")
    if not isinstance(value, str):
        return None
    try:
        parsed = urlsplit(value)
        if (parsed.scheme != "https" or parsed.hostname not in SAFE_ADVISORY_HOSTS or
                parsed.username or parsed.password or parsed.query or parsed.fragment or
                not re.fullmatch(r"/[A-Za-z0-9._~!$&'()*+,;=:@%/-]{1,400}", parsed.path) or
                any(part in (".", "..") for part in parsed.path.split("/"))):
            return None
        return f"https://{parsed.hostname.lower()}{parsed.path}"
    except ValueError:
        return None


def _origin(purl_type: str | None, path: str | None) -> str:
    if path and path.startswith("/usr/local/lib/node_modules/npm/"):
        return "Node distribution bundled npm CLI tooling"
    if path and path.startswith("/app/"):
        return "application dependency tree"
    if path and path.startswith("/nodejs/"):
        return "Node runtime distribution"
    if purl_type == "deb" or (path and path.startswith("/usr/")):
        return "OS base-image package"
    if purl_type in {"npm", "node"}:
        return "Node package; image path unavailable"
    return "image package; origin not classified by retained metadata"


def _record(item: dict, result: dict, package_map: dict[str, dict], severity: str) -> dict:
    identifier = item.get("PkgIdentifier")
    package_metadata = {}
    if isinstance(identifier, dict) and isinstance(identifier.get("UID"), str):
        package_metadata = package_map.get(identifier["UID"], {})
    purl_type = _purl_type(identifier, package_metadata)
    ecosystem = {
        "deb": "Debian OS",
        "npm": "npm",
        "node": "Node.js package",
        "apk": "Alpine OS",
        "rpm": "RPM OS",
        "pypi": "PyPI",
        "golang": "Go module",
        "gem": "RubyGems",
    }.get(purl_type, _safe_label(result.get("Type"), 40) or "unknown")
    path = safe_package_path(item.get("PkgPath")) or safe_package_path(package_metadata.get("FilePath"))
    affected_range_raw = item.get("AffectedRange") or item.get("AffectedVersion") or item.get("VersionRange")
    affected_range = safe_version(affected_range_raw)
    status_value = item.get("Status")
    status = status_value if isinstance(status_value, str) and status_value in SAFE_STATUSES else "unknown"
    return {
        "scanner": "vulnerability",
        "id": safe_scalar(item.get("VulnerabilityID"), 96) or "unclassified-advisory",
        "advisorySource": _advisory_source(item),
        "advisoryUrl": _advisory_url(item),
        "package": safe_scalar(item.get("PkgName"), 160) or "unknown-package",
        "installedVersion": safe_version(item.get("InstalledVersion"), 160),
        "fixedVersion": safe_version(item.get("FixedVersion")),
        "affectedRange": affected_range,
        "affectedRangeEvidence": (
            "reported by Trivy" if affected_range is not None
            else "not emitted by this Trivy JSON schema; consult the linked advisory"
        ),
        "status": status,
        "ecosystem": ecosystem,
        "packagePath": path,
        "origin": _origin(purl_type, path),
        "runtimeExposure": "present in scanned image; application call-path reachability not assessed",
        "severity": severity,
    }


def _identity(identity_path: Path, source_sha: str) -> dict:
    identity = json.loads(identity_path.read_text(encoding="utf-8"))
    if (not isinstance(identity, dict) or identity.get("sourceCommit") != source_sha or
            identity.get("platform") != "linux/amd64" or
            not DIGEST_RE.fullmatch(str(identity.get("ociIndexDigest", ""))) or
            not DIGEST_RE.fullmatch(str(identity.get("platformManifestDigest", ""))) or
            not re.fullmatch(r"[0-9a-f]{64}", str(identity.get("ociArchiveSha256", "")))):
        raise ValueError("verified image identity is incomplete or does not match source")
    return identity


def _summarize_report(report_path: Path, version: str, exit_code: int) -> tuple[dict, list[dict], Counter]:
    if not re.fullmatch(r"\d+\.\d+\.\d+", version):
        raise ValueError("invalid Trivy version")
    report = json.loads(report_path.read_text(encoding="utf-8"))
    results = report.get("Results") if isinstance(report, dict) else None
    if (not isinstance(report, dict) or not isinstance(report.get("SchemaVersion"), int) or
            not isinstance(results, list) or not results or
            any(not isinstance(result, dict) for result in results)):
        raise ValueError("Trivy report schema or result set is incomplete")
    counts: Counter = Counter()
    findings: list[dict] = []
    for result in results:
        target = safe_target(result.get("Target"))
        package_map = _package_map(result)
        for item in result.get("Vulnerabilities") or []:
            if not isinstance(item, dict):
                raise ValueError("Trivy vulnerability result is malformed")
            severity = item.get("Severity") if item.get("Severity") in SEVERITIES else "UNKNOWN"
            counts[("vulnerability", severity)] += 1
            record = _record(item, result, package_map, severity)
            record["target"] = target
            findings.append(record)
        for item in result.get("Misconfigurations") or []:
            if not isinstance(item, dict):
                raise ValueError("Trivy misconfiguration result is malformed")
            severity = item.get("Severity") if item.get("Severity") in SEVERITIES else "UNKNOWN"
            counts[("misconfiguration", severity)] += 1
            findings.append({
                "scanner": "misconfiguration", "target": target,
                "id": safe_scalar(item.get("ID"), 96) or "unknown-rule",
                "title": _safe_label(item.get("Title"), 160),
                "severity": severity,
            })
        for item in result.get("Secrets") or []:
            if not isinstance(item, dict):
                raise ValueError("Trivy secret result is malformed")
            severity = item.get("Severity") if item.get("Severity") in SEVERITIES else "UNKNOWN"
            counts[("secret", severity)] += 1
            line = item.get("StartLine")
            findings.append({
                "scanner": "secret", "target": target,
                "id": safe_scalar(item.get("RuleID"), 96) or "unknown-rule",
                "category": _safe_label(item.get("Category"), 120),
                "startLine": line if type(line) is int and line >= 0 else None,
                "severity": severity,
            })
    return report.get("Metadata") or {}, findings, counts


def _summary(metadata: dict, findings: list[dict], counts: Counter, version: str,
             exit_code: int, *, identity: dict | None = None,
             image_ref: str | None = None, comparison_only: bool = False) -> dict:
    scan_status = ("completed-with-findings" if findings else
                   "completed-no-findings" if exit_code == 0 else "completed-with-error")
    summary = {
        "scanner": f"Trivy {version}",
        "database": {
            key: metadata.get(key)
            for key in ("Version", "Type", "UpdatedAt", "NextUpdate", "DownloadedAt")
            if key in metadata and isinstance(metadata.get(key), (str, int, float, type(None)))
        },
        "exitCode": int(exit_code),
        "suppressionFilesDisabled": True,
        "severityCounts": {
            kind: {severity: counts[(kind, severity)] for severity in SEVERITIES}
            for kind in ("vulnerability", "misconfiguration", "secret")
        },
        "findingCount": len(findings),
        "scanStatus": scan_status,
        "generatedAtUtc": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "findings": findings,
    }
    if identity is not None:
        summary.update({
            "sourceCommit": identity["sourceCommit"],
            "ociIndexDigest": identity["ociIndexDigest"],
            "platformManifestDigest": identity["platformManifestDigest"],
            "ociArchiveSha256": identity["ociArchiveSha256"],
            "platform": identity["platform"],
        })
    if image_ref is not None:
        summary["imageReference"] = image_ref
        summary["imageDigest"] = image_ref.rsplit("@", 1)[1]
    if comparison_only:
        summary["comparisonOnly"] = True
        summary["interpretation"] = "Base-image comparison context only; not the final broker-image security gate."
    return summary


def summarize(report_path: Path, source_sha: str, version: str, exit_code: int,
              identity_path: Path) -> dict:
    if not SHA_RE.fullmatch(source_sha):
        raise ValueError("invalid source SHA")
    identity = _identity(identity_path, source_sha)
    metadata, findings, counts = _summarize_report(report_path, version, int(exit_code))
    return _summary(metadata, findings, counts, version, int(exit_code), identity=identity)


def summarize_base(report_path: Path, image_ref: str, version: str, exit_code: int) -> dict:
    if not IMAGE_REF_RE.fullmatch(image_ref):
        raise ValueError("base image reference must include an immutable digest")
    metadata, findings, counts = _summarize_report(report_path, version, int(exit_code))
    return _summary(metadata, findings, counts, version, int(exit_code),
                    image_ref=image_ref, comparison_only=True)


def main() -> None:
    if len(sys.argv) == 7 and sys.argv[1] == "--base-image":
        _, _, raw, image_ref, version, exit_code, output = sys.argv
        try:
            summary = summarize_base(Path(raw), image_ref, version, int(exit_code))
            Path(output).write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
            print(f"Trivy base comparison: findings={summary['findingCount']}")
        except Exception as error:
            print(f"Trivy base summary failed: {type(error).__name__}")
            raise SystemExit(1) from None
        return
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
