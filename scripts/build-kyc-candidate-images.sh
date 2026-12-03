#!/usr/bin/env bash
set -euo pipefail
set +x
umask 077

readonly expected_root_sha='eee4fa18f3a84d554aadea5ac0b2073f0dd51efb'
readonly expected_frontend_sha='4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e'
readonly registry='scrolithkycpr179cand20261203.azurecr.io'
readonly redis_source='redis:7.4.12-alpine3.22@sha256:e4ee3e03ce8f75471f40937a7c6b2b0e500390b6812fcdf5cb32c01295ded446'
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
docker version --format 'client={{.Client.Version}} server={{.Server.Version}}' > "$evidence_dir/docker-version.txt"
docker buildx version > "$evidence_dir/buildx-version.txt"
set +e
timeout 60s docker buildx inspect --bootstrap > "$private_dir/buildx-inspect.log" 2>&1
buildkit_inspect_status=$?
set -e
printf 'buildkit_inspect_exit_code=%s\n' "$buildkit_inspect_status" > "$evidence_dir/buildkit-version.txt"
awk -F': ' '/^BuildKit version:/ { print "buildkit_version=" $2; found=1 } END { if (!found) print "buildkit_version=unavailable" }' \
  "$private_dir/buildx-inspect.log" >> "$evidence_dir/buildkit-version.txt"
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
if [[ "$buildkit_inspect_status" -ne 0 ]] || ! grep -Eq '^buildkit_version=v[0-9]' "$evidence_dir/buildkit-version.txt"; then
  printf 'builder_diagnostics=incomplete\n' >> "$evidence_dir/buildkit-version.txt"
  failures=1
fi

run_buildx_exporter_canary() {
  local context="$private_dir/buildx-canary-context"
  local metadata="$evidence_dir/buildx-canary-metadata.json"
  local log="$private_dir/buildx-canary-build.log"
  local summary_path="$evidence_dir/buildx-canary-build-failure.json"
  local local_tag="kyc-buildx-canary:${run_id}-${run_attempt}"
  local status image_id
  local -a args=(buildx build --platform linux/amd64 --pull --no-cache --load --provenance=mode=max --metadata-file "$metadata")

  mkdir -p "$context"
  chmod 700 "$context"
  cat > "$context/Dockerfile" <<'DOCKERFILE'
FROM --platform=linux/amd64 alpine:3.24.4@sha256:0f49f331d9212aff11b932863be4eb01cdf962969aa86dab7d1ee21ac6f5f52b
RUN printf 'buildx exporter and provenance canary\n' > /buildx-canary.txt
DOCKERFILE
  args+=(--tag "$local_tag" --file "$context/Dockerfile" "$context")

  set +e
  timeout 90s docker "${args[@]}" > "$log" 2>&1
  status=$?
  set -e
  printf 'build_exit_code=%s\n' "$status" > "$evidence_dir/buildx-canary-status.txt"
  if [[ "$status" -ne 0 ]]; then
    if ! node "$tools_dir/scripts/kyc-candidate-build-failure-summary.mjs" \
      --image buildx-canary --command-category buildx-build --exit-code "$status" \
      --log-file "$log" --output "$summary_path" > "$private_dir/buildx-canary-summary.log" 2>&1 || [[ ! -s "$summary_path" ]]; then
      rm -f -- "$summary_path"
      printf '{"schemaVersion":1,"image":"buildx-canary","commandCategory":"buildx-build","exitCode":%s,"classification":"summary-generation-failed"}\n' \
        "$status" > "$summary_path"
    fi
    chmod 600 "$summary_path"
    echo 'The public Buildx exporter/provenance canary failed; its allowlisted classification is in the evidence artifact. Raw diagnostics remain private on the ephemeral runner.' >&2
    failures=1
    return 0
  fi

  if [[ ! -s "$metadata" ]]; then
    printf 'build_metadata=missing\n' >> "$evidence_dir/buildx-canary-status.txt"
    echo 'The public Buildx canary completed without metadata; shared exporter/provenance validation failed.' >&2
    failures=1
    return 0
  fi
  if ! image_id="$(docker image inspect --format '{{.Id}}' "$local_tag" 2>"$private_dir/buildx-canary-image-inspect.log")"; then
    printf 'local_image_config_digest=unavailable\n' >> "$evidence_dir/buildx-canary-status.txt"
    echo 'The Buildx canary image could not be inspected; diagnostics remain private on the ephemeral runner.' >&2
    failures=1
    return 0
  fi
  if [[ ! "$image_id" =~ ^sha256:[0-9a-f]{64}$ ]]; then
    printf 'local_image_config_digest=invalid\n' >> "$evidence_dir/buildx-canary-status.txt"
    echo 'The public Buildx canary did not produce a valid local image config digest.' >&2
    failures=1
    return 0
  fi
  printf 'build_metadata=present\nlocal_image_config_digest=%s\n' "$image_id" \
    >> "$evidence_dir/buildx-canary-status.txt"
  docker image rm "$local_tag" > "$private_dir/buildx-canary-cleanup.log" 2>&1 || true
}

run_buildx_exporter_canary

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
  local effective_dockerfile="$source_dir/$dockerfile"
  local effective_dockerfile_label="$dockerfile"
  local effective_context="$source_dir/$context"
  local context_hash source_record_image="$source_image" workflow_tools_commit
  local summary_path="$evidence_dir/${key}-build-failure.json"
  local -a build_args=(buildx build --platform linux/amd64 --pull --no-cache --load --provenance=mode=max --metadata-file "$metadata")

  if [[ "$key" == 'redis' ]]; then
    effective_context="$private_dir/redis-build-context"
    mkdir -p "$effective_context"
    effective_dockerfile="$effective_context/Dockerfile"
    effective_dockerfile_label='deploy/docker/kyc-candidate-redis.Dockerfile'
    cp "$tools_dir/deploy/docker/kyc-candidate-redis.Dockerfile" "$effective_dockerfile"
    source_record_image="$redis_source"
    build_args+=(--build-arg "REDIS_SOURCE_IMAGE=$redis_source")
  elif [[ "$key" == 'clamav-tls-bridge' ]]; then
    effective_context="$private_dir/clamav-tls-bridge-build-context"
    mkdir -p "$effective_context/healthcheck"
    cp "$source_dir/geezle-backend/deploy/clamav/tlsbridge/go.mod" \
      "$source_dir/geezle-backend/deploy/clamav/tlsbridge/main.go" \
      "$source_dir/geezle-backend/deploy/clamav/tlsbridge/main_test.go" "$effective_context/"
    cp "$tools_dir/deploy/docker/clamav-tlsbridge-healthcheck/main.go" \
      "$tools_dir/deploy/docker/clamav-tlsbridge-healthcheck/main_test.go" \
      "$effective_context/healthcheck/"
    effective_dockerfile="$tools_dir/deploy/docker/kyc-candidate-clamav-tlsbridge.Dockerfile"
    effective_dockerfile_label='deploy/docker/kyc-candidate-clamav-tlsbridge.Dockerfile'
    source_record_image='golang:1.27.4-alpine3.24@sha256:ea30e25680a5470bac02b08bb0e0a735fb75bd0ab7d431b9b95ee0abef362586'
  fi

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
  build_args+=(--tag "$local_tag" --file "$effective_dockerfile" "$effective_context")
  set +e
  docker "${build_args[@]}" > "$build_log" 2>&1
  build_status=$?
  set -e
  printf 'build_exit_code=%s\n' "$build_status" > "$evidence_dir/${key}-build-status.txt"
  if [[ "$build_status" -ne 0 ]]; then
    if ! node "$tools_dir/scripts/kyc-candidate-build-failure-summary.mjs" \
      --image "$key" --command-category buildx-build --exit-code "$build_status" \
      --log-file "$build_log" --output "$summary_path" > "$private_dir/${key}-summary.log" 2>&1 || [[ ! -s "$summary_path" ]]; then
      rm -f -- "$summary_path"
      printf '{"schemaVersion":1,"image":"%s","commandCategory":"buildx-build","exitCode":%s,"classification":"summary-generation-failed"}\n' \
        "$key" "$build_status" > "$summary_path"
    fi
    chmod 600 "$summary_path"
    echo "Image build $key failed; a bounded redacted classification is included in evidence. Raw diagnostics remain private on the ephemeral runner." >&2
    failures=1
    return 0
  fi
  if [[ ! -s "$metadata" ]]; then
    echo "Image build $key did not produce Buildx provenance metadata; publication is blocked." >&2
    failures=1
    return 0
  fi

  image_id="$(docker image inspect --format '{{.Id}}' "$local_tag")"
  if [[ ! "$image_id" =~ ^sha256:[0-9a-f]{64}$ ]]; then
    echo "Image $key did not produce a valid local image configuration digest." >&2
    failures=1
    return 0
  fi

  if [[ "$key" == 'redis' ]]; then
    local smoke_container="kyc-redis-smoke-${run_id}-${run_attempt}"
    local smoke_log="$private_dir/redis-container-smoke.log"
    local ping_log="$private_dir/redis-container-smoke-ping.log"
    local smoke_status=0 ping_status=1 health_status=unknown running_status=false container_user
    container_user="$(docker image inspect --format '{{.Config.User}}' "$local_tag")"
    docker run --detach --name "$smoke_container" --network none "$local_tag" \
      redis-server --bind 127.0.0.1 --port 6379 --save '' --appendonly no \
      > "$smoke_log" 2>&1
    smoke_status=$?
    if [[ "$smoke_status" -eq 0 ]]; then
      for _ in $(seq 1 45); do
        docker exec "$smoke_container" redis-cli --raw -h 127.0.0.1 -p 6379 PING \
          > "$ping_log" 2>&1
        ping_status=$?
        health_status="$(docker inspect --format '{{.State.Health.Status}}' "$smoke_container" 2>> "$smoke_log")" || health_status=unknown
        running_status="$(docker inspect --format '{{.State.Running}}' "$smoke_container" 2>> "$smoke_log")" || running_status=false
        if [[ "$ping_status" -eq 0 && "$health_status" == 'healthy' && "$container_user" == '999:1000' ]]; then
          break
        fi
        if [[ "$running_status" != 'true' ]]; then
          smoke_status=1
          break
        fi
        sleep 1
      done
    fi
    if [[ "$ping_status" -ne 0 || "$health_status" != 'healthy' || "$container_user" != '999:1000' ]]; then
      smoke_status=1
      docker logs --tail 50 "$smoke_container" >> "$smoke_log" 2>&1 || true
    fi
    docker rm -f "$smoke_container" > "$private_dir/redis-container-cleanup.log" 2>&1 || smoke_status=1
    printf 'exit_code=%s\nredis_ping=%s\nhealth_status=%s\ncontainer_user=%s\n' \
      "$smoke_status" "$([[ "$ping_status" -eq 0 ]] && echo passed || echo failed)" \
      "$health_status" "$container_user" > "$evidence_dir/redis-container-smoke.txt"
    if [[ "$smoke_status" -ne 0 ]]; then
      if ! node "$tools_dir/scripts/kyc-candidate-build-failure-summary.mjs" \
        --image redis --command-category container-smoke --exit-code 1 \
        --log-file "$smoke_log" --output "$summary_path" > "$private_dir/redis-smoke-summary.log" 2>&1 || [[ ! -s "$summary_path" ]]; then
        rm -f -- "$summary_path"
        printf '{"schemaVersion":1,"image":"redis","commandCategory":"container-smoke","exitCode":1,"classification":"summary-generation-failed"}\n' \
          > "$summary_path"
      fi
      chmod 600 "$summary_path"
      echo 'Redis runtime smoke check failed; its bounded redacted classification is included in evidence. Raw diagnostics remain private on the ephemeral runner.' >&2
      failures=1
    fi
  fi

  dockerfile_sha256="$(sha256sum "$effective_dockerfile" | cut -d ' ' -f1)"
  context_hash="$(find "$effective_context" -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum | cut -d ' ' -f1)"
  workflow_tools_commit="$(git -C "$tools_dir" rev-parse HEAD)"

  provenance_path="$evidence_dir/${key}-source-image-provenance.json"
  IMAGE_KEY="$key" IMAGE_REPOSITORY="$repository" SOURCE_IMAGE="$source_record_image" \
    LOCAL_IMAGE_TAG="$local_tag" LOCAL_IMAGE_ID="$image_id" DOCKERFILE_SHA256="$dockerfile_sha256" \
    BUILD_CONTEXT_SHA256="$context_hash" WORKFLOW_TOOLS_COMMIT="$workflow_tools_commit" \
    EFFECTIVE_DOCKERFILE="$effective_dockerfile_label" BUILD_METADATA_PATH="$metadata" \
    ROOT_PARENTS="$root_parents" node --input-type=module > "$provenance_path" <<'NODE'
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
    frontendGitlink: '4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e',
    workflowToolsCommit: process.env.WORKFLOW_TOOLS_COMMIT
  },
  build: {
    platform: 'linux/amd64',
    noCache: true,
    dockerfileSha256: process.env.DOCKERFILE_SHA256,
    buildContextSha256: process.env.BUILD_CONTEXT_SHA256,
    effectiveDockerfile: process.env.EFFECTIVE_DOCKERFILE,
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
  printf '%s\t%s\t%s\t%s\t%s\n' "$key" "$repository" "$local_tag" "$image_id" "$source_record_image" \
    >> "$evidence_dir/local-images.tsv"
  cp "$metadata" "$evidence_dir/${key}-buildx-metadata.json"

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
  "$source_dir/deploy/docker/backend.Dockerfile" \
  "$source_dir/deploy/docker/frontend.Dockerfile" \
  "$source_dir/geezle-backend/deploy/clamav/Dockerfile" \
  "$tools_dir/deploy/docker/kyc-candidate-redis.Dockerfile" \
  "$tools_dir/deploy/docker/kyc-candidate-clamav-tlsbridge.Dockerfile"; do
  relative_name="${dockerfile#"$source_dir"/}"
  relative_name="${relative_name#"$tools_dir"/}"
  key="config-$(printf '%s' "$relative_name" | tr '/.' '--')"
  raw_report="$private_dir/${key}.raw.json"
  scan_log="$private_dir/${key}.log"
  summary="$private_dir/${key}-redacted.json"
  if ! scan_report "$key" "$raw_report" "$scan_log" "$summary" \
    trivy --cache-dir "$cache_dir" config --timeout 45m --ignorefile /dev/null \
      --severity UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL --exit-code 1 --format json \
      --output "$raw_report" "$dockerfile"; then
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

raw_report="$private_dir/workflow-tools-secrets.raw.json"
scan_log="$private_dir/workflow-tools-secrets.log"
summary="$private_dir/workflow-tools-secrets-redacted.json"
if ! scan_report workflow-tools-secrets "$raw_report" "$scan_log" "$summary" \
  trivy --cache-dir "$cache_dir" fs --skip-db-update --timeout 45m --scanners secret \
    --skip-dirs .git --ignorefile /dev/null --severity UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL \
    --exit-code 1 --format json --output "$raw_report" "$tools_dir"; then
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
