#!/usr/bin/env bash
set -euo pipefail
set +x

readonly expected_root_sha='eee4fa18f3a84d554aadea5ac0b2073f0dd51efb'
readonly expected_frontend_sha='4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e'
readonly registry='scrolithkycpr179cand20261203.azurecr.io'
readonly redis_source='redis:7-alpine@sha256:858f009f9709ce576febc734aa78b8f6d624b82571f9ddb6bda4377c833b3499'
readonly source_dir="${SOURCE_DIR:?SOURCE_DIR is required}"
readonly tools_dir="${WORKFLOW_TOOLS_DIR:?WORKFLOW_TOOLS_DIR is required}"
readonly evidence_dir="${EVIDENCE_DIR:?EVIDENCE_DIR is required}"
readonly private_dir="${PRIVATE_SCAN_DIR:?PRIVATE_SCAN_DIR is required}"
readonly archive_dir="${IMAGE_ARCHIVE_DIR:?IMAGE_ARCHIVE_DIR is required}"
readonly cache_dir="${TRIVY_CACHE_DIR:?TRIVY_CACHE_DIR is required}"
readonly run_id="${GITHUB_RUN_ID:?GITHUB_RUN_ID is required}"
readonly run_attempt="${GITHUB_RUN_ATTEMPT:?GITHUB_RUN_ATTEMPT is required}"

mkdir -p "$evidence_dir" "$private_dir" "$archive_dir" "$cache_dir"
chmod 700 "$private_dir" "$archive_dir"
printf 'key\trepository\tlocal_tag\tlocal_config_digest\tsource_image\n' > "$evidence_dir/local-images.tsv"

actual_root_sha="$(git -C "$source_dir" rev-parse HEAD)"
test "$actual_root_sha" = "$expected_root_sha"
gitlink="$(git -C "$source_dir" ls-tree "$expected_root_sha" geezle | awk '$1 == "160000" {print $3}')"
test "$gitlink" = "$expected_frontend_sha"
actual_frontend_sha="$(git -C "$source_dir/geezle" rev-parse HEAD)"
test "$actual_frontend_sha" = "$expected_frontend_sha"

root_parents="$(git -C "$source_dir" show -s --format=%P "$expected_root_sha")"
docker --version > "$evidence_dir/docker-version.txt"
docker buildx version > "$evidence_dir/buildx-version.txt"
trivy --version > "$evidence_dir/trivy-version.txt"
date -u +'%Y-%m-%dT%H:%M:%SZ' > "$evidence_dir/trivy-db-refresh-started-utc.txt"
trivy --cache-dir "$cache_dir" image --download-db-only > "$private_dir/trivy-db-update.log" 2>&1
date -u +'%Y-%m-%dT%H:%M:%SZ' > "$evidence_dir/trivy-db-refresh-completed-utc.txt"
cp "$cache_dir/db/metadata.json" "$evidence_dir/trivy-db-metadata.json"

printf 'root_commit=%s\nroot_parents=%s\nfrontend_gitlink=%s\nfrontend_commit=%s\nregistry=%s\nplatform=linux/amd64\n' \
  "$actual_root_sha" "$root_parents" "$gitlink" "$actual_frontend_sha" "$registry" \
  > "$evidence_dir/source-verification.txt"

failures=0
private_files_retained=false

scan_report() {
  local name="$1" raw_path="$2" log_path="$3" summary_path="$4"
  shift 4
  local scan_status redaction_log summary_status

  set +e
  "$@" > "$log_path" 2>&1
  scan_status=$?
  set -e

  printf 'scanner_exit_code=%s\n' "$scan_status" > "$evidence_dir/${name}-scan-status.txt"
  if [[ ! -s "$raw_path" ]]; then
    private_files_retained=true
    printf 'KYC_SCAN_PRIVATE_FILES_RETAINED=true\n' >> "${GITHUB_ENV:-/dev/null}"
    echo "Scan $name did not produce a report; private diagnostics were retained on the ephemeral runner." >&2
    return 1
  fi

  redaction_log="$private_dir/${name}-redaction.log"
  if ! node "$tools_dir/scripts/kyc-candidate-trivy-report.mjs" "$raw_path" "$summary_path" > "$redaction_log" 2>&1 || [[ ! -s "$summary_path" ]]; then
    private_files_retained=true
    printf 'KYC_SCAN_PRIVATE_FILES_RETAINED=true\n' >> "${GITHUB_ENV:-/dev/null}"
    echo "Scan $name report redaction failed; raw report and diagnostics were retained on the ephemeral runner." >&2
    return 1
  fi

  mv -- "$summary_path" "$evidence_dir/${name}-redacted.json"
  rm -f -- "$raw_path" "$log_path" "$redaction_log"

  set +e
  node --input-type=module - "$evidence_dir/${name}-redacted.json" <<'NODE'
import { readFileSync } from 'node:fs';
const report = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const counts = report.findingCounts;
if (!counts || counts.vulnerabilities + counts.misconfigurations + counts.secrets !== 0) process.exit(1);
NODE
  summary_status=$?
  set -e

  if [[ "$scan_status" -ne 0 || "$summary_status" -ne 0 ]]; then
    printf 'findings_or_scanner_failure=true\n' >> "$evidence_dir/${name}-scan-status.txt"
    return 1
  fi
  return 0
}

build_and_scan_image() {
  local key="$1" repository="$2" dockerfile="$3" context="$4" target="$5" source_image="$6"
  local local_tag="kyc-candidate-local:${key}-${run_id}-${run_attempt}-${expected_root_sha:0:8}"
  local metadata="$evidence_dir/${key}-buildx-metadata.json"
  local build_log="$private_dir/${key}-build.log"
  local build_status image_id dockerfile_sha256 provenance_path raw_report scan_log summary sbom_path

  if [[ "$key" == 'redis' ]]; then
    set +e
    docker buildx imagetools inspect "$source_image" > "$evidence_dir/${key}-upstream-manifest.txt" 2> "$build_log"
    build_status=$?
    if [[ "$build_status" -eq 0 ]]; then
      docker pull --platform linux/amd64 "$source_image" >> "$build_log" 2>&1
      build_status=$?
    fi
    set -e
    if [[ "$build_status" -ne 0 ]]; then
      printf 'build_exit_code=%s\n' "$build_status" > "$evidence_dir/${key}-build-status.txt"
      echo "Pinned Redis source acquisition failed; diagnostics are omitted." >&2
      failures=1
      return 0
    fi
    docker tag "$source_image" "$local_tag"
    docker image inspect --format '{{json .RepoDigests}}' "$local_tag" > "$evidence_dir/${key}-upstream-repo-digests.json"
    expected_source_digest="${source_image##*@}"
    repo_digests="$(cat "$evidence_dir/${key}-upstream-repo-digests.json")"
    if [[ "$repo_digests" != *"$expected_source_digest"* ]]; then
      echo "Pinned Redis source digest was not present in local image metadata." >&2
      failures=1
      return 0
    fi
  else
    local -a build_args=(buildx build --platform linux/amd64 --pull --no-cache --load --provenance=mode=max --metadata-file "$metadata")
    if [[ -n "$target" ]]; then build_args+=(--target "$target"); fi
    if [[ "$key" == 'frontend' ]]; then
      build_args+=(
        --build-arg 'VITE_API_URL=https://ca-kyc-pr179-api-cand.greenstone-a48e47cf.southeastasia.azurecontainerapps.io/api'
        --build-arg 'VITE_BACKEND_URL=https://ca-kyc-pr179-api-cand.greenstone-a48e47cf.southeastasia.azurecontainerapps.io'
        --build-arg 'VITE_SCROLITH_ENV=staging'
        --build-arg 'VITE_PUBLIC_APP_DOMAIN=kyc-candidate.invalid'
        --build-arg 'VITE_MESSAGES_TRACE_DEBUG=false'
        --build-arg 'VITE_INSTANT_GRAPH_ENABLED=false'
      )
    fi
    build_args+=(--tag "$local_tag" --file "$source_dir/$dockerfile" "$source_dir/$context")
    set +e
    docker "${build_args[@]}" > "$build_log" 2>&1
    build_status=$?
    set -e
    printf 'build_exit_code=%s\n' "$build_status" > "$evidence_dir/${key}-build-status.txt"
    if [[ "$build_status" -ne 0 ]]; then
      echo "Image build $key failed; build diagnostics are omitted from the workflow log." >&2
      failures=1
      return 0
    fi
    if [[ ! -s "$metadata" ]]; then
      echo "Image build $key did not produce Buildx provenance metadata; publication is blocked." >&2
      failures=1
      return 0
    fi
  fi

  image_id="$(docker image inspect --format '{{.Id}}' "$local_tag")"
  if [[ ! "$image_id" =~ ^sha256:[0-9a-f]{64}$ ]]; then
    echo "Image $key did not produce a valid local image configuration digest." >&2
    failures=1
    return 0
  fi
  if [[ "$key" != 'redis' ]]; then
    dockerfile_sha256="$(sha256sum "$source_dir/$dockerfile" | cut -d ' ' -f1)"
  else
    dockerfile_sha256='upstream-image-mirror'
  fi

  provenance_path="$evidence_dir/${key}-source-image-provenance.json"
  IMAGE_KEY="$key" IMAGE_REPOSITORY="$repository" SOURCE_IMAGE="$source_image" \
    LOCAL_IMAGE_TAG="$local_tag" LOCAL_IMAGE_ID="$image_id" DOCKERFILE_SHA256="$dockerfile_sha256" \
    BUILD_METADATA_PATH="$metadata" ROOT_PARENTS="$root_parents" node --input-type=module > "$provenance_path" <<'NODE'
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const metadataPath = process.env.BUILD_METADATA_PATH;
let buildMetadata = null;
if (metadataPath && metadataPath !== 'undefined') {
  try { buildMetadata = JSON.parse(readFileSync(metadataPath, 'utf8')); } catch { buildMetadata = null; }
}
const record = {
  schemaVersion: 1,
  source: {
    repository: 'scrolith-social/scrolith',
    rootCommit: 'eee4fa18f3a84d554aadea5ac0b2073f0dd51efb',
    rootParents: process.env.ROOT_PARENTS,
    frontendGitlink: '4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e'
  },
  build: {
    platform: 'linux/amd64',
    noCache: process.env.IMAGE_KEY !== 'redis',
    dockerfileSha256: process.env.DOCKERFILE_SHA256,
    buildxMetadataSha256: buildMetadata ? createHash('sha256').update(JSON.stringify(buildMetadata)).digest('hex') : null,
    sourceImage: process.env.SOURCE_IMAGE || null
  },
  artifact: {
    repository: process.env.IMAGE_REPOSITORY,
    localTag: process.env.LOCAL_IMAGE_TAG,
    localConfigDigest: process.env.LOCAL_IMAGE_ID
  }
};
process.stdout.write(`${JSON.stringify(record, null, 2)}\n`);
NODE

  printf 'local_image_tag=%s\nlocal_config_digest=%s\nrepository=%s\n' \
    "$local_tag" "$image_id" "$repository" > "$evidence_dir/${key}-local-image-identity.txt"
  printf '%s\t%s\t%s\t%s\t%s\n' "$key" "$repository" "$local_tag" "$image_id" "$source_image" \
    >> "$evidence_dir/local-images.tsv"
  if [[ "$key" != 'redis' ]]; then cp "$metadata" "$evidence_dir/${key}-buildx-metadata.json"; fi

  raw_report="$private_dir/${key}-image-scan.raw.json"
  scan_log="$private_dir/${key}-image-scan.log"
  summary="$private_dir/${key}-image-scan-redacted.json"
  if ! scan_report "${key}-image" "$raw_report" "$scan_log" "$summary" \
    trivy --cache-dir "$cache_dir" image --skip-db-update --timeout 45m \
      --scanners vuln,misconfig,secret --image-config-scanners misconfig,secret \
      --ignorefile /dev/null --severity UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL --exit-code 1 \
      --format json --output "$raw_report" "$local_tag"; then
    failures=1
  fi

  sbom_path="$evidence_dir/${key}-sbom.cdx.json"
  set +e
  trivy --cache-dir "$cache_dir" image --skip-db-update --timeout 45m \
    --format cyclonedx --output "$sbom_path" "$local_tag" > "$private_dir/${key}-sbom.log" 2>&1
  build_status=$?
  set -e
  rm -f -- "$private_dir/${key}-sbom.log"
  if [[ "$build_status" -ne 0 || ! -s "$sbom_path" ]]; then
    echo "SBOM generation failed for $key; diagnostics are omitted." >&2
    failures=1
  fi

  if [[ "$failures" -eq 0 ]]; then
    docker save --output "$archive_dir/${key}.tar" "$local_tag"
  fi
}

build_and_scan_image api scrolith/kyc-api deploy/docker/backend.Dockerfile . runtime ''
build_and_scan_image migrator scrolith/kyc-migrator deploy/docker/backend.Dockerfile . migrator ''
build_and_scan_image frontend scrolith/kyc-frontend-candidate deploy/docker/frontend.Dockerfile . '' ''
build_and_scan_image clamav scrolith/clamav geezle-backend/deploy/clamav/Dockerfile geezle-backend/deploy/clamav '' ''
build_and_scan_image clamav-tls-bridge scrolith/clamav-tls-bridge geezle-backend/deploy/clamav/tlsbridge/Dockerfile geezle-backend/deploy/clamav/tlsbridge '' ''
build_and_scan_image redis scrolith/kyc-redis '' '' '' "$redis_source"

for dockerfile in \
  deploy/docker/backend.Dockerfile \
  deploy/docker/frontend.Dockerfile \
  geezle-backend/deploy/clamav/Dockerfile \
  geezle-backend/deploy/clamav/tlsbridge/Dockerfile; do
  key="config-$(printf '%s' "$dockerfile" | tr '/.' '--')"
  raw_report="$private_dir/${key}.raw.json"
  scan_log="$private_dir/${key}.log"
  summary="$private_dir/${key}-redacted.json"
  if ! scan_report "$key" "$raw_report" "$scan_log" "$summary" \
    trivy --cache-dir "$cache_dir" config --timeout 45m --ignorefile /dev/null \
      --severity UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL --exit-code 1 --format json \
      --output "$raw_report" "$source_dir/$dockerfile"; then
    failures=1
  fi
done

raw_report="$private_dir/source-secrets.raw.json"
scan_log="$private_dir/source-secrets.log"
summary="$private_dir/source-secrets-redacted.json"
if ! scan_report source-secrets "$raw_report" "$scan_log" "$summary" \
  trivy --cache-dir "$cache_dir" fs --skip-db-update --timeout 45m --scanners secret \
    --skip-dirs .git --ignorefile /dev/null --severity UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL \
    --exit-code 1 --format json --output "$raw_report" "$source_dir"; then
  failures=1
fi

if [[ "$private_files_retained" == true ]]; then
  echo 'Private raw scan files remain only on the ephemeral runner because redaction did not complete.' >&2
fi

if [[ "$failures" -ne 0 ]]; then
  echo 'At least one build, unsuppressed scan, or SBOM step failed; publication is blocked.' >&2
  exit 1
fi

find "$archive_dir" -maxdepth 1 -type f -name '*.tar' | wc -l | awk '$1 == 6 {ok=1} END {exit !ok}'
echo 'All six candidate images built, scanned without suppressions, and archived with source provenance.'
