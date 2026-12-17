#!/usr/bin/env bash
set -euo pipefail
set +x

readonly expected_root_sha='c45ae40c8f054abd35c8698f838056be9122663d'
readonly expected_frontend_sha='4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e'
readonly registry='scrolithkycpr179cand20261203.azurecr.io'
readonly evidence_dir="${BUILD_EVIDENCE_DIR:?BUILD_EVIDENCE_DIR is required}"
readonly archive_dir="${IMAGE_ARCHIVE_DIR:?IMAGE_ARCHIVE_DIR is required}"
readonly private_dir="${PRIVATE_SCAN_DIR:?PRIVATE_SCAN_DIR is required}"
readonly published_dir="${PUBLISHED_EVIDENCE_DIR:?PUBLISHED_EVIDENCE_DIR is required}"
readonly tools_dir="${WORKFLOW_TOOLS_DIR:?WORKFLOW_TOOLS_DIR is required}"
readonly cache_dir="${TRIVY_CACHE_DIR:?TRIVY_CACHE_DIR is required}"
readonly docker_config_dir="${DOCKER_CONFIG:?DOCKER_CONFIG is required}"
readonly acr_auth_file="$docker_config_dir/config.json"
readonly entra_token_file="${ACR_ENTRA_TOKEN_FILE:?ACR_ENTRA_TOKEN_FILE is required}"
readonly run_id="${GITHUB_RUN_ID:?GITHUB_RUN_ID is required}"
readonly run_attempt="${GITHUB_RUN_ATTEMPT:?GITHUB_RUN_ATTEMPT is required}"

test "$registry" = "${REGISTRY:?REGISTRY is required}"
mkdir -p "$private_dir" "$published_dir" "$cache_dir"
chmod 700 "$private_dir"
chmod 700 "$docker_config_dir"
umask 077
export DOCKER_CONFIG

cleanup_credentials() {
  rm -f -- "$acr_auth_file" "$entra_token_file"
}
trap cleanup_credentials EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

test -s "$acr_auth_file"
chmod 600 "$acr_auth_file"

source_file="$evidence_dir/source-verification.txt"
images_file="$evidence_dir/local-images.tsv"
test -s "$source_file"
test -s "$images_file"
test "$(awk -F= '$1 == "root_commit" {count++} END {print count+0}' "$source_file")" -eq 1
test "$(awk -F= '$1 == "frontend_gitlink" {count++} END {print count+0}' "$source_file")" -eq 1
readonly validated_root_sha="$(awk -F= '$1 == "root_commit" {print $2}' "$source_file")"
test "$validated_root_sha" = "$expected_root_sha"
[[ "$validated_root_sha" =~ ^[0-9a-f]{40}$ ]]
test "$(awk -F= '$1 == "frontend_gitlink" {print $2}' "$source_file")" = "$expected_frontend_sha"
readonly source_tag_suffix="${validated_root_sha:0:8}"

expected_rows=$'api\tscrolith/kyc-api\n'
expected_rows+=$'migrator\tscrolith/kyc-migrator\n'
expected_rows+=$'frontend\tscrolith/kyc-frontend-candidate\n'
expected_rows+=$'clamav\tscrolith/clamav\n'
expected_rows+=$'clamav-tls-bridge\tscrolith/clamav-tls-bridge\n'
expected_rows+=$'redis\tscrolith/kyc-redis'
actual_rows="$(tail -n +2 "$images_file" | cut -f1-2)"
test "$actual_rows" = "$expected_rows"
[[ "$(wc -l < "$images_file")" -eq 7 ]]
for key in api migrator frontend clamav clamav-tls-bridge redis; do
  test -s "$archive_dir/$key.tar"
  test -s "$evidence_dir/${key}-source-image-provenance.json"
  test -s "$evidence_dir/${key}-sbom.cdx.json"
done
node "$tools_dir/scripts/kyc-candidate-oci-handoff.mjs" "$evidence_dir" "$archive_dir"

date -u +'%Y-%m-%dT%H:%M:%SZ' > "$published_dir/trivy-db-refresh-started-utc.txt"
if ! trivy --cache-dir "$cache_dir" image --download-db-only > "$private_dir/trivy-db-update.log" 2>&1; then
  printf 'KYC_SCAN_PRIVATE_FILES_RETAINED=true\n' >> "${GITHUB_ENV:-/dev/null}"
  echo 'Trivy database refresh failed; diagnostics remain private on the ephemeral runner.' >&2
  exit 1
fi
date -u +'%Y-%m-%dT%H:%M:%SZ' > "$published_dir/trivy-db-refresh-completed-utc.txt"
cp "$cache_dir/db/metadata.json" "$published_dir/trivy-db-metadata.json"
trivy --version > "$published_dir/trivy-version.txt"
rm -f -- "$private_dir/trivy-db-update.log"

printf 'image_key\trepository\ttag\tmanifest_digest\timmutable_reference\tplatform_manifest_digest\tconfig_digest\tarchive_sha256\tsbom_sha256\tscan_summary_sha256\tscan_input_identity_sha256\n' \
  > "$published_dir/published-images.tsv"
failures=0
private_files_retained=false

while IFS=$'\t' read -r key repository local_tag archive_sha256 index_digest platform_manifest_digest config_digest source_image archive_file sbom_sha256 scan_summary_sha256 scan_input_identity_sha256; do
  [[ "$key" == 'key' ]] && continue
  case "$key:$repository" in
    api:scrolith/kyc-api|migrator:scrolith/kyc-migrator|frontend:scrolith/kyc-frontend-candidate|clamav:scrolith/clamav|clamav-tls-bridge:scrolith/clamav-tls-bridge|redis:scrolith/kyc-redis) ;;
    *) echo 'Build artifact contained an unapproved image repository; publishing is blocked.' >&2; exit 1 ;;
  esac
  [[ "$archive_sha256" =~ ^[0-9a-f]{64}$ ]]
  [[ "$index_digest" =~ ^sha256:[0-9a-f]{64}$ ]]
  [[ "$platform_manifest_digest" =~ ^sha256:[0-9a-f]{64}$ ]]
  [[ "$config_digest" =~ ^sha256:[0-9a-f]{64}$ ]]
  [[ "$sbom_sha256" =~ ^[0-9a-f]{64}$ ]]
  [[ "$scan_summary_sha256" =~ ^[0-9a-f]{64}$ ]]
  [[ "$scan_input_identity_sha256" =~ ^[0-9a-f]{64}$ ]]
  case "$key:$source_image" in
    api:none|migrator:none|frontend:none|clamav:none) ;;
    clamav-tls-bridge:golang:1.27.4-alpine3.24@sha256:ea30e25680a5470bac02b08bb0e0a735fb75bd0ab7d431b9b95ee0abef362586) ;;
    redis:redis:7.4.12-alpine3.22@sha256:e4ee3e03ce8f75471f40937a7c6b2b0e500390b6812fcdf5cb32c01295ded446) ;;
    *) echo "Build artifact contained an unapproved base image for $key; publishing is blocked." >&2; exit 1 ;;
  esac
  [[ "$local_tag" == "kyc-candidate-local:${key}-${run_id}-${run_attempt}-${source_tag_suffix}" ]]
  [[ "$archive_file" == "$key.tar" ]]
  archive="$archive_dir/$archive_file"
  test -s "$archive"
  transferred_archive_sha256="$(sha256sum "$archive" | cut -d ' ' -f1)"
  if [[ "$transferred_archive_sha256" != "$archive_sha256" ]]; then
    echo "The transferred $key OCI archive differs from the archive scanned by the build job; publishing is blocked." >&2
    failures=1
    continue
  fi
  identity_file="$private_dir/${key}-oci-archive-identity.json"
  if ! python3 "$tools_dir/scripts/kyc-candidate-oci-archive.py" \
    "$archive" "$evidence_dir/${key}-buildx-metadata.json" \
    > "$identity_file" 2> "$private_dir/${key}-archive-validation.log"; then
    echo "The transferred $key OCI archive failed identity validation; publishing is blocked." >&2
    failures=1
    continue
  fi
  if ! jq -e --arg archive "$archive_sha256" --arg index "$index_digest" \
    --arg platform "$platform_manifest_digest" --arg config "$config_digest" \
    '.archiveSha256 == $archive and .indexDigest == $index and
     .platformManifestDigest == $platform and .configDigest == $config and
     .attestationManifestCount > 0' "$identity_file" >/dev/null; then
    echo "The transferred $key OCI identity differs from the scanned build evidence; publishing is blocked." >&2
    failures=1
    continue
  fi
  scan_input_identity="$evidence_dir/${key}-scan-input-identity.json"
  expected_scan_reference="${local_tag#*:}"
  if [[ "$(sha256sum "$scan_input_identity" | cut -d ' ' -f1)" != "$scan_input_identity_sha256" ]] || \
    ! jq -e --arg archive "$archive_sha256" --arg platform "$platform_manifest_digest" \
      --arg reference "$expected_scan_reference" \
      '.schemaVersion == 1 and .inputType == "oci-layout-directory" and
       .reference == $reference and
       .archiveSha256 == $archive and .platformManifestDigest == $platform and
       .scanInputManifestDigest == $platform and
       (.ociLayoutIndexSha256 | test("^[a-f0-9]{64}$"))' "$scan_input_identity" >/dev/null; then
    echo "The $key Trivy input identity does not match its scanned OCI archive; publishing is blocked." >&2
    failures=1
    continue
  fi
  if ! jq -e --arg root "$validated_root_sha" --arg frontend "$expected_frontend_sha" \
    --arg archive "$archive_sha256" --arg index "$index_digest" \
    --arg platform "$platform_manifest_digest" --arg config "$config_digest" \
    '.source.rootCommit == $root and .source.frontendGitlink == $frontend and
     .artifact.ociArchiveSha256 == $archive and .artifact.ociIndexDigest == $index and
     .artifact.platformManifestDigest == $platform and .artifact.configDigest == $config' \
    "$evidence_dir/${key}-source-image-provenance.json" >/dev/null; then
    echo "The $key source provenance does not match its scanned archive evidence; publishing is blocked." >&2
    failures=1
    continue
  fi

  readonly_tag="kyc-${run_id}-${run_attempt}-${key}-${source_tag_suffix}"
  image_tag="$registry/$repository:$readonly_tag"
  image_log="$private_dir/${key}-push.log"
  manifest_file="$private_dir/${key}-manifest.json"
  platform_manifest_file="$private_dir/${key}-platform-manifest.json"
  archive_tag="${local_tag##*:}"
  archive_ref="oci-archive:$archive:$archive_tag"
  if ! skopeo copy --all --preserve-digests --dest-authfile "$acr_auth_file" \
    "$archive_ref" "docker://$image_tag" > "$image_log" 2>&1; then
    echo "Candidate push failed for $key; registry diagnostics omitted." >&2
    failures=1
    continue
  fi
  if ! skopeo inspect --raw --authfile "$acr_auth_file" "docker://$image_tag" \
    > "$manifest_file" 2> "$private_dir/${key}-inspect.log"; then
    echo "Candidate registry manifest verification failed for $key; diagnostics omitted." >&2
    failures=1
    continue
  fi
  registry_digest="sha256:$(sha256sum "$manifest_file" | cut -d ' ' -f1)"
  if [[ "$registry_digest" != "$index_digest" ]]; then
    echo "Candidate registry digest differs from the scanned OCI index for $key." >&2
    failures=1
    continue
  fi
  image_ref="$registry/$repository@$registry_digest"
  if ! skopeo inspect --raw --authfile "$acr_auth_file" \
    "docker://$registry/$repository@$platform_manifest_digest" \
    > "$platform_manifest_file" 2> "$private_dir/${key}-platform-inspect.log"; then
    echo "Could not read the immutable candidate platform manifest for $key; diagnostics omitted." >&2
    failures=1
    continue
  fi
  registry_config_digest="$(python3 - "$platform_manifest_file" <<'PY'
import json
import sys
with open(sys.argv[1], encoding='utf-8') as source:
    manifest = json.load(source)
config = manifest.get('config')
if not isinstance(config, dict) or not isinstance(config.get('digest'), str):
    raise SystemExit(1)
print(config['digest'])
PY
  )" || {
    echo "Candidate manifest config could not be verified for $key." >&2
    failures=1
    continue
  }
  if [[ "$registry_config_digest" != "$config_digest" ]]; then
    echo "Published candidate $key config digest differs from the scanned OCI archive." >&2
    failures=1
    continue
  fi
  printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' \
    "$key" "$repository" "$image_tag" "$registry_digest" "$image_ref" "$platform_manifest_digest" \
    "$config_digest" "$archive_sha256" "$sbom_sha256" "$scan_summary_sha256" "$scan_input_identity_sha256" \
    >> "$published_dir/published-images.tsv"
  rm -f -- "$image_log" "$private_dir/${key}-inspect.log" "$private_dir/${key}-platform-inspect.log" \
    "$manifest_file" "$platform_manifest_file" "$identity_file"

  raw_report="$private_dir/${key}-remote-scan.raw.json"
  scan_log="$private_dir/${key}-remote-scan.log"
  redaction_log="$private_dir/${key}-remote-scan-redaction.log"
  redacted_tmp="$private_dir/${key}-remote-scan-redacted.json"
  scan_status=0
  trivy --cache-dir "$cache_dir" image --skip-db-update --timeout 45m \
    --scanners vuln,misconfig,secret --image-config-scanners misconfig,secret \
    --ignorefile /dev/null --severity UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL --exit-code 1 \
    --format json --output "$raw_report" "$image_ref" > "$scan_log" 2>&1 || scan_status=$?
  printf 'scanner_exit_code=%s\nimage_reference=%s\n' "$scan_status" "$image_ref" \
    > "$published_dir/${key}-remote-scan-status.txt"
  if [[ ! -s "$raw_report" ]]; then
    private_files_retained=true
    printf 'KYC_SCAN_PRIVATE_FILES_RETAINED=true\n' >> "${GITHUB_ENV:-/dev/null}"
    echo "Remote scan for $key produced no report; diagnostics remain private on the ephemeral runner." >&2
    failures=1
    continue
  fi
  if ! node "$tools_dir/scripts/kyc-candidate-trivy-report.mjs" "$raw_report" "$redacted_tmp" > "$redaction_log" 2>&1 || [[ ! -s "$redacted_tmp" ]]; then
    private_files_retained=true
    printf 'KYC_SCAN_PRIVATE_FILES_RETAINED=true\n' >> "${GITHUB_ENV:-/dev/null}"
    echo "Remote scan redaction failed for $key; raw report and diagnostics remain private on the ephemeral runner." >&2
    failures=1
    continue
  fi
  mv -- "$redacted_tmp" "$published_dir/${key}-remote-scan-redacted.json"
  rm -f -- "$raw_report" "$scan_log" "$redaction_log"
  policy_file="$published_dir/${key}-remote-scan-policy.json"
  policy_log="$private_dir/${key}-remote-scan-policy.log"
  policy_status=0
  node "$tools_dir/scripts/kyc-candidate-scan-policy.mjs" \
    "$published_dir/${key}-remote-scan-redacted.json" "$key" "$policy_file" "$image_ref" \
    > "$policy_log" 2>&1 || policy_status=$?
  rm -f -- "$policy_log"
  if [[ "$policy_status" -ne 0 ]]; then
    echo "Remote scan policy rejected $key; findings retained in redacted evidence." >&2
    failures=1
  elif ! jq -e --argjson scanner_exit_code "$scan_status" '
    .decision == "pass" and
    ((.disposition == "no_findings" and $scanner_exit_code == 0) or
     (.image == "migrator" and
      .disposition == "accepted_one_shot_migrator_DS-0026" and
      $scanner_exit_code == 1))
  ' "$policy_file" >/dev/null; then
    echo "Remote scan status did not match the exact candidate policy for $key." >&2
    failures=1
  fi
done < "$images_file"

if [[ "$private_files_retained" == true ]]; then
  echo 'Private scan files are retained only on the ephemeral runner because redaction did not complete.' >&2
fi
if [[ "$failures" -ne 0 ]]; then
  echo 'At least one candidate push, digest check, or unsuppressed exact-digest scan failed.' >&2
  exit 1
fi

[[ "$(wc -l < "$published_dir/published-images.tsv")" -eq 7 ]]
echo 'All six candidate manifest digests were verified and scanned without suppressions.'
