#!/usr/bin/env bash
set -euo pipefail
set +x

readonly expected_root_sha='eee4fa18f3a84d554aadea5ac0b2073f0dd51efb'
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
test "$(awk -F= '$1 == "root_commit" {print $2}' "$source_file")" = "$expected_root_sha"
test "$(awk -F= '$1 == "frontend_gitlink" {print $2}' "$source_file")" = "$expected_frontend_sha"

expected_rows=$'api\tscrolith/kyc-api\n'
expected_rows+=$'migrator\tscrolith/kyc-migrator\n'
expected_rows+=$'frontend\tscrolith/kyc-frontend-candidate\n'
expected_rows+=$'clamav\tscrolith/clamav\n'
expected_rows+=$'clamav-tls-bridge\tscrolith/clamav-tls-bridge\n'
expected_rows+=$'redis\tscrolith/kyc-redis'
actual_rows="$(tail -n +2 "$images_file" | cut -f1-2)"
test "$actual_rows" = "$expected_rows"
[[ "$(wc -l < "$images_file")" -eq 7 ]]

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

printf 'image_key\trepository\ttag\tmanifest_digest\timmutable_reference\tlocal_config_digest\n' \
  > "$published_dir/published-images.tsv"
failures=0
private_files_retained=false

while IFS=$'\t' read -r key repository local_tag local_config_digest source_image; do
  [[ "$key" == 'key' ]] && continue
  case "$key:$repository" in
    api:scrolith/kyc-api|migrator:scrolith/kyc-migrator|frontend:scrolith/kyc-frontend-candidate|clamav:scrolith/clamav|clamav-tls-bridge:scrolith/clamav-tls-bridge|redis:scrolith/kyc-redis) ;;
    *) echo 'Build artifact contained an unapproved image repository; publishing is blocked.' >&2; exit 1 ;;
  esac
  [[ "$local_config_digest" =~ ^sha256:[0-9a-f]{64}$ ]]
  [[ "$local_tag" =~ ^kyc-candidate-local:[a-z0-9-]+$ ]]
  archive="$archive_dir/$key.tar"
  test -s "$archive"
  docker load --input "$archive" > "$private_dir/${key}-docker-load.log" 2>&1 || {
    echo "Could not load the scanned $key artifact; diagnostics omitted." >&2
    failures=1
    continue
  }
  loaded_config_digest="$(docker image inspect --format '{{.Id}}' "$local_tag")"
  if [[ "$loaded_config_digest" != "$local_config_digest" ]]; then
    echo "The transferred $key image identity differs from its scanned build; publishing is blocked." >&2
    failures=1
    continue
  fi

  readonly_tag="kyc-${run_id}-${run_attempt}-${key}-eee4fa18"
  image_tag="$registry/$repository:$readonly_tag"
  image_log="$private_dir/${key}-push.log"
  inspect_file="$published_dir/${key}-registry-manifest-inspect.txt"
  manifest_file="$private_dir/${key}-manifest.json"
  docker tag "$local_tag" "$image_tag"
  if ! docker push "$image_tag" > "$image_log" 2>&1; then
    echo "Candidate push failed for $key; registry diagnostics omitted." >&2
    failures=1
    continue
  fi
  pushed_digest="$(sed -nE 's/.*digest: (sha256:[0-9a-f]{64}).*/\1/p' "$image_log" | tail -n 1)"
  if [[ ! "$pushed_digest" =~ ^sha256:[0-9a-f]{64}$ ]]; then
    echo "Candidate push did not return a valid immutable digest for $key." >&2
    failures=1
    continue
  fi
  if ! docker buildx imagetools inspect "$image_tag" > "$inspect_file" 2> "$private_dir/${key}-inspect.log"; then
    echo "Candidate registry manifest verification failed for $key; diagnostics omitted." >&2
    failures=1
    continue
  fi
  registry_digest="$(awk '$1 == "Digest:" { print $2; exit }' "$inspect_file")"
  if [[ "$registry_digest" != "$pushed_digest" ]]; then
    echo "Candidate registry digest differs from the push result for $key." >&2
    failures=1
    continue
  fi
  image_ref="$registry/$repository@$registry_digest"
  if ! docker buildx imagetools inspect --raw "$image_ref" > "$manifest_file" 2> "$private_dir/${key}-raw-manifest.log"; then
    echo "Could not read the immutable candidate manifest for $key; diagnostics omitted." >&2
    failures=1
    continue
  fi
  registry_config_digest="$(python3 - "$manifest_file" <<'PY'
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
  if [[ "$registry_config_digest" != "$local_config_digest" ]]; then
    echo "Published candidate $key config digest differs from the scanned local image." >&2
    failures=1
    continue
  fi
  printf '%s\t%s\t%s\t%s\t%s\t%s\n' \
    "$key" "$repository" "$image_tag" "$registry_digest" "$image_ref" "$local_config_digest" \
    >> "$published_dir/published-images.tsv"
  rm -f -- "$image_log" "$private_dir/${key}-docker-load.log" "$private_dir/${key}-inspect.log" \
    "$private_dir/${key}-raw-manifest.log" "$manifest_file"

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
  summary_status=0
  node --input-type=module - "$published_dir/${key}-remote-scan-redacted.json" <<'NODE' || summary_status=$?
import { readFileSync } from 'node:fs';
const summary = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const counts = summary.findingCounts;
if (!counts || counts.vulnerabilities + counts.misconfigurations + counts.secrets !== 0) process.exit(1);
NODE
  if [[ "$scan_status" -ne 0 || "$summary_status" -ne 0 ]]; then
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
