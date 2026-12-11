#!/usr/bin/env bash
set -euo pipefail
set +x
umask 077

readonly source_profile_name="${KYC_SOURCE_PROFILE:-approved-release}"
readonly source_profile_json="$(node "${WORKFLOW_TOOLS_DIR:?WORKFLOW_TOOLS_DIR is required}/scripts/kyc-candidate-source-profiles.mjs" "$source_profile_name")"
readonly expected_root_sha="$(jq -er '.rootCommit' <<< "$source_profile_json")"
readonly expected_frontend_sha="$(jq -er '.frontendGitlink' <<< "$source_profile_json")"
readonly archive_suffix="$(jq -er '.archiveSuffix' <<< "$source_profile_json")"
readonly candidate_registry_target='scrolithkycpr179cand20261203.azurecr.io'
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
printf 'key\trepository\tlocal_tag\tarchive_sha256\tindex_digest\tplatform_manifest_digest\tconfig_digest\tsource_image\tarchive_file\tsbom_sha256\tscan_summary_sha256\tscan_input_identity_sha256\n' \
  > "$evidence_dir/local-images.tsv"

actual_root_sha="$(git -C "$source_dir" rev-parse HEAD)"
test "$actual_root_sha" = "$expected_root_sha"
while IFS= read -r required_ancestor; do
  [[ "$required_ancestor" =~ ^[a-f0-9]{40}$ ]]
  git -C "$source_dir" merge-base --is-ancestor "$required_ancestor" "$expected_root_sha"
done < <(jq -er '.requiredRootAncestors[]' <<< "$source_profile_json")
gitlink="$(git -C "$source_dir" ls-tree "$expected_root_sha" geezle | awk '$1 == "160000" {print $3}')"
test "$gitlink" = "$expected_frontend_sha"
actual_frontend_sha="$(git -C "$source_dir/geezle" rev-parse HEAD)"
test "$actual_frontend_sha" = "$expected_frontend_sha"
while IFS= read -r required_frontend_ancestor; do
  [[ "$required_frontend_ancestor" =~ ^[a-f0-9]{40}$ ]]
  git -C "$source_dir/geezle" merge-base --is-ancestor "$required_frontend_ancestor" "$expected_frontend_sha"
done < <(jq -er '.requiredFrontendAncestors[]' <<< "$source_profile_json")

root_parents="$(git -C "$source_dir" show -s --format=%P "$expected_root_sha")"
set +e
docker version --format 'client={{.Client.Version}} server={{.Server.Version}}' > "$private_dir/docker-version.raw" 2>&1
docker_version_status=$?
docker buildx version > "$private_dir/buildx-version.raw" 2>&1
buildx_version_status=$?
docker info --format '{{.Driver}}|{{json .DriverStatus}}' > "$private_dir/image-store.raw" 2>&1
image_store_status=$?
timeout 60s docker buildx inspect --bootstrap > "$private_dir/buildx-inspect.log" 2>&1
buildkit_inspect_status=$?
set -e
mkdir -p "$evidence_dir/buildx-diagnostics"
node "$tools_dir/scripts/kyc-candidate-buildkit-version.mjs" \
  "$private_dir/buildx-inspect.log" "$private_dir/buildkit-version.txt"
node "$tools_dir/scripts/kyc-candidate-buildx-diagnostics.mjs" runner \
  "$private_dir/docker-version.raw" "$private_dir/buildx-version.raw" \
  "$private_dir/buildx-inspect.log" "$private_dir/image-store.raw" \
  "$docker_version_status" "$buildx_version_status" "$image_store_status" "$buildkit_inspect_status" \
  "$evidence_dir/buildx-diagnostics/runner-diagnostics.json" \
  > "$private_dir/buildx-runner-summary.log" 2>&1
rm -f -- "$private_dir/docker-version.raw" "$private_dir/buildx-version.raw" \
  "$private_dir/buildkit-version.txt" "$private_dir/image-store.raw" \
  "$private_dir/buildx-inspect.log"
trivy --version > "$evidence_dir/trivy-version.txt"
skopeo --version > "$evidence_dir/skopeo-version.txt"
date -u +'%Y-%m-%dT%H:%M:%SZ' > "$evidence_dir/trivy-db-refresh-started-utc.txt"
trivy --cache-dir "$cache_dir" image --download-db-only > "$private_dir/trivy-db-update.log" 2>&1
date -u +'%Y-%m-%dT%H:%M:%SZ' > "$evidence_dir/trivy-db-refresh-completed-utc.txt"
cp "$cache_dir/db/metadata.json" "$evidence_dir/trivy-db-metadata.json"

printf 'source_profile=%s\nroot_commit=%s\nroot_parents=%s\nfrontend_gitlink=%s\nfrontend_commit=%s\nartifact_destination=local-oci-archive\npublished=false\ncandidate_registry_target=%s\nplatform=linux/amd64\n' \
  "$source_profile_name" "$actual_root_sha" "$root_parents" "$gitlink" "$actual_frontend_sha" "$candidate_registry_target" \
  > "$evidence_dir/source-verification.txt"

failures=0
private_files_retained=false
if [[ "$docker_version_status" -ne 0 || "$buildx_version_status" -ne 0 || "$image_store_status" -ne 0 || "$buildkit_inspect_status" -ne 0 ]] || ! node --input-type=module - "$evidence_dir/buildx-diagnostics/runner-diagnostics.json" <<'NODE'
import { readFileSync } from 'node:fs';
const report = JSON.parse(readFileSync(process.argv[2], 'utf8'));
if ([report.dockerClientVersion, report.dockerServerVersion, report.buildxVersion,
  report.builderDriver, report.buildkitVersion, report.imageStoreType].includes('unavailable')) process.exit(1);
NODE
then
  printf 'builder_diagnostics=incomplete\n' >> "$evidence_dir/source-verification.txt"
  failures=1
fi

run_buildx_comparison() {
  local comparison="$1" mode="$2"
  local context="$private_dir/buildx-canary-context"
  local metadata="$private_dir/buildx-${comparison}.metadata.json"
  local log="$private_dir/buildx-${comparison}.log"
  local result_path="$evidence_dir/buildx-diagnostics/${comparison}.json"
  local output_archive="$private_dir/buildx-${comparison}.oci.tar"
  local local_tag="kyc-buildx-canary:${run_id}-${run_attempt}-${comparison}"
  local status started ended elapsed
  local -a args=(buildx build --platform linux/amd64 --pull --no-cache)

  mkdir -p "$context"
  chmod 700 "$context"
  cat > "$context/Dockerfile" <<'DOCKERFILE'
FROM --platform=linux/amd64 alpine:3.24.4@sha256:0f49f331d9212aff11b932863be4eb01cdf962969aa86dab7d1ee21ac6f5f52b
RUN printf 'buildx exporter and provenance canary\n' > /buildx-canary.txt
DOCKERFILE
  case "$mode" in
    load-provenance-max)
      args+=(--load --provenance=mode=max --metadata-file "$metadata")
      ;;
    load-provenance-false)
      args+=(--load --provenance=false --metadata-file "$metadata")
      ;;
    oci-provenance-max)
      args+=(--output "type=oci,dest=$output_archive" --provenance=mode=max --metadata-file "$metadata")
      ;;
    *)
      echo 'Unsupported Buildx diagnostic comparison.' >&2
      failures=1
      return 0
      ;;
  esac
  args+=(--tag "$local_tag" --file "$context/Dockerfile" "$context")

  started="$(date +%s)"
  set +e
  timeout 90s docker "${args[@]}" > "$log" 2>&1
  status=$?
  set -e
  ended="$(date +%s)"
  elapsed=$((ended - started))
  if ! node "$tools_dir/scripts/kyc-candidate-buildx-diagnostics.mjs" comparison \
    "$comparison" "$status" "$elapsed" "$log" "$result_path" \
    > "$private_dir/buildx-${comparison}-summary.log" 2>&1 || [[ ! -s "$result_path" ]]; then
    rm -f -- "$result_path"
    printf '{"schemaVersion":1,"comparison":"%s","result":"failed","exitCode":%s,"elapsedSeconds":%s,"classification":"summary-generation-failed","safeErrorExcerpt":"Safe excerpt: diagnostic summary generation failed."}\n' \
      "$comparison" "$status" "$elapsed" > "$result_path"
    failures=1
  fi

  if [[ "$mode" == load-provenance-max || "$mode" == load-provenance-false ]]; then
    docker image rm "$local_tag" > "$private_dir/buildx-${comparison}-image-cleanup.log" 2>&1 || true
  fi
  rm -f -- "$output_archive" "$metadata"
  # The exporter matrix is diagnostic only. A known --load/provenance failure
  # must not mask the real release result; the six OCI builds and their scans
  # below are the release gates.
}

run_buildx_comparison load_provenance_max load-provenance-max
run_buildx_comparison load_provenance_false load-provenance-false
run_buildx_comparison oci_provenance_max oci-provenance-max
if ! node "$tools_dir/scripts/kyc-candidate-buildx-diagnostics.mjs" matrix \
  "$evidence_dir/buildx-diagnostics/load_provenance_max.json" \
  "$evidence_dir/buildx-diagnostics/load_provenance_false.json" \
  "$evidence_dir/buildx-diagnostics/oci_provenance_max.json" \
  "$evidence_dir/buildx-diagnostics/comparison-matrix.json" \
  > "$private_dir/buildx-matrix-summary.log" 2>&1; then
  printf '{"schemaVersion":1,"interpretation":"incomplete-comparison","interpretationLimit":"Comparison summary generation failed; inspect only the individual sanitized results."}\n' \
    > "$evidence_dir/buildx-diagnostics/comparison-matrix.json"
  failures=1
fi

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

  if [[ "$name" == *-image ]]; then
    local image_name="${name%-image}"
    local policy_path="$evidence_dir/${name}-policy-disposition.json"
    set +e
    node "$tools_dir/scripts/kyc-candidate-scan-policy.mjs" \
      "$evidence_dir/${name}-redacted.json" "$image_name" "$policy_path" \
      > "$private_dir/${name}-policy-check.log" 2>&1
    summary_status=$?
    set -e
    rm -f -- "$private_dir/${name}-policy-check.log"
  else
    set +e
    node --input-type=module - "$evidence_dir/${name}-redacted.json" <<'NODE'
import { readFileSync } from 'node:fs';
const report = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const counts = report.findingCounts;
if (!counts || counts.vulnerabilities + counts.misconfigurations + counts.secrets !== 0) process.exit(1);
NODE
    summary_status=$?
    set -e
  fi

  if [[ "$scan_status" -ne 0 || "$summary_status" -ne 0 ]]; then
    printf 'findings_or_scanner_failure=true\n' >> "$evidence_dir/${name}-scan-status.txt"
    return 1
  fi
  return 0
}

write_image_phase() {
  local key="$1" phase="$2" phase_path="$evidence_dir/${key}-phase-status.txt"
  case "$key" in api|migrator|frontend|clamav|clamav-tls-bridge|redis) ;; *) return 1 ;; esac
  case "$phase" in
    build_started|build_failed|build_completed|archive_validation_started|archive_validation_failed|archive_validated|runtime_smoke_started|runtime_smoke_failed|runtime_smoke_passed|provenance_started|provenance_recorded|scan_input_started|scan_input_failed|scan_input_verified|image_scan_started|image_scan_failed|image_scan_passed|sbom_started|sbom_failed|sbom_generated|image_evidence_recorded) ;;
    *) return 1 ;;
  esac
  printf 'image=%s\nphase=%s\n' "$key" "$phase" > "$phase_path.tmp"
  mv -f -- "$phase_path.tmp" "$phase_path"
}

build_and_scan_image() {
  local key="$1" repository="$2" dockerfile="$3" context="$4" target="$5" source_image="$6"
  local local_tag="kyc-candidate-local:${key}-${run_id}-${run_attempt}-${expected_root_sha:0:8}"
  local metadata="$evidence_dir/${key}-buildx-metadata.json"
  local output_archive="$archive_dir/${key}${archive_suffix}.tar"
  local archive_identity="$evidence_dir/${key}-oci-archive-identity.json"
  local build_log="$private_dir/${key}-build.log"
  local build_status config_digest archive_sha256 index_digest platform_manifest_digest dockerfile_sha256 provenance_path raw_report scan_log summary sbom_path
  local scan_layout scan_input scan_input_identity_path scan_input_identity_sha256 oci_tag scan_input_log scan_input_status
  local effective_dockerfile="$source_dir/$dockerfile"
  local effective_dockerfile_label="$dockerfile"
  local effective_context="$source_dir/$context"
  local context_hash source_record_image="$source_image" workflow_tools_commit
  local summary_path="$evidence_dir/${key}-build-failure.json"
  local -a build_args=(buildx build --platform linux/amd64 --pull --no-cache --provenance=mode=max \
    --metadata-file "$metadata" --output "type=oci,dest=$output_archive")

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
    source_record_image='golang:1.27.5-alpine3.24@sha256:36cfc34f83827376c65008785f9be4be7928cfc9ac6c211f891b5380c15e4f5c'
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
  write_image_phase "$key" build_started
  set +e
  docker "${build_args[@]}" > "$build_log" 2>&1
  build_status=$?
  set -e
  printf 'build_exit_code=%s\n' "$build_status" > "$evidence_dir/${key}-build-status.txt"
  if [[ "$build_status" -ne 0 ]]; then
    write_image_phase "$key" build_failed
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
  write_image_phase "$key" build_completed
  if [[ ! -s "$metadata" || ! -s "$output_archive" ]]; then
    write_image_phase "$key" archive_validation_failed
    echo "Image build $key did not produce its OCI archive and Buildx metadata; publication is blocked." >&2
    failures=1
    return 0
  fi

  write_image_phase "$key" archive_validation_started
  if ! python3 "$tools_dir/scripts/kyc-candidate-oci-archive.py" \
    "$output_archive" "$metadata" > "$archive_identity" 2> "$private_dir/${key}-oci-archive-validation.log"; then
    validation_summary="$private_dir/${key}-oci-archive-failure-summary.json"
    if ! node "$tools_dir/scripts/kyc-candidate-oci-failure-summary.mjs" \
      --image "$key" --log-file "$private_dir/${key}-oci-archive-validation.log" \
      --output "$validation_summary" > "$private_dir/${key}-oci-archive-summary.log" 2>&1 || [[ ! -s "$validation_summary" ]]; then
      rm -f -- "$validation_summary"
      printf '{"schemaVersion":1,"image":"%s","status":"failed","classification":"summary-generation-failed"}\n' \
        "$key" > "$archive_identity"
      validation_classification=summary-generation-failed
    else
      chmod 600 "$validation_summary"
      cp -- "$validation_summary" "$archive_identity"
      validation_classification="$(jq -er '.classification' "$archive_identity")"
    fi
    write_image_phase "$key" archive_validation_failed
    echo "Image $key OCI archive validation failed ($validation_classification); details remain private." >&2
    failures=1
    return 0
  fi
  write_image_phase "$key" archive_validated
  archive_sha256="$(jq -er '.archiveSha256' "$archive_identity")"
  index_digest="$(jq -er '.indexDigest' "$archive_identity")"
  platform_manifest_digest="$(jq -er '.platformManifestDigest' "$archive_identity")"
  config_digest="$(jq -er '.configDigest' "$archive_identity")"
  [[ "$archive_sha256" =~ ^[0-9a-f]{64}$ ]]
  [[ "$index_digest" =~ ^sha256:[0-9a-f]{64}$ ]]
  [[ "$platform_manifest_digest" =~ ^sha256:[0-9a-f]{64}$ ]]
  [[ "$config_digest" =~ ^sha256:[0-9a-f]{64}$ ]]

  if [[ "$key" == 'redis' ]]; then
    local smoke_container="kyc-redis-smoke-${run_id}-${run_attempt}"
    local smoke_log="$private_dir/redis-container-smoke.log"
    local ping_log="$private_dir/redis-container-smoke-ping.log"
    local smoke_status=0 ping_status=1 health_status=unknown running_status=false container_user oci_tag loaded_config_digest
    oci_tag="${local_tag##*:}"
    write_image_phase "$key" runtime_smoke_started
    if ! skopeo copy --override-os linux --override-arch amd64 \
      "oci-archive:$output_archive:$oci_tag" "docker-daemon:$local_tag" \
      > "$private_dir/redis-oci-import.log" 2>&1; then
      smoke_status=1
    fi
    if [[ "$smoke_status" -eq 0 ]]; then
      container_user="$(docker image inspect --format '{{.Config.User}}' "$local_tag")"
      loaded_config_digest="$(docker image inspect --format '{{.Id}}' "$local_tag")"
      if [[ "$loaded_config_digest" != "$config_digest" ]]; then smoke_status=1; fi
    else
      container_user=unavailable
      loaded_config_digest=unavailable
    fi
    if [[ "$smoke_status" -eq 0 ]]; then
      docker run --detach --name "$smoke_container" --network none "$local_tag" \
        redis-server --bind 127.0.0.1 --port 6379 --save '' --appendonly no \
        > "$smoke_log" 2>&1 || smoke_status=1
    fi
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
    if [[ "$ping_status" -ne 0 || "$health_status" != 'healthy' || "$container_user" != '999:1000' || "$loaded_config_digest" != "$config_digest" ]]; then
      smoke_status=1
      if docker container inspect "$smoke_container" >/dev/null 2>&1; then
        docker logs --tail 50 "$smoke_container" >> "$smoke_log" 2>&1 || true
      fi
    fi
    if docker container inspect "$smoke_container" >/dev/null 2>&1; then
      docker rm -f "$smoke_container" > "$private_dir/redis-container-cleanup.log" 2>&1 || smoke_status=1
    fi
    docker image rm "$local_tag" > "$private_dir/redis-image-cleanup.log" 2>&1 || smoke_status=1
    printf 'exit_code=%s\nredis_ping=%s\nhealth_status=%s\ncontainer_user=%s\n' \
      "$smoke_status" "$([[ "$ping_status" -eq 0 ]] && echo passed || echo failed)" \
      "$health_status" "$container_user" > "$evidence_dir/redis-container-smoke.txt"
    printf 'archive_sha256=%s\nindex_digest=%s\nplatform_manifest_digest=%s\nconfig_digest=%s\n' \
      "$archive_sha256" "$index_digest" "$platform_manifest_digest" "$config_digest" \
      >> "$evidence_dir/redis-container-smoke.txt"
    if [[ "$smoke_status" -ne 0 ]]; then
      write_image_phase "$key" runtime_smoke_failed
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
    else
      write_image_phase "$key" runtime_smoke_passed
    fi
  fi

  if [[ "$key" == 'clamav' ]]; then
    local smoke_container="kyc-clamav-smoke-$run_id-$run_attempt"
    local smoke_log="$private_dir/clamav-container-smoke.log"
    local clean_scan_log="$private_dir/clamav-container-clean-scan.log"
    local eicar_scan_log="$private_dir/clamav-container-eicar-scan.log"
    local smoke_status=0 health_status=unknown running_status=false
    local container_user=unavailable loaded_config_digest=unavailable
    local clean_status=1 eicar_status=2 clean_result=not_run eicar_result=not_run
    local container_running=not_created container_exit_code=unknown
    local healthcheck_last_exit_code=not_available healthcheck_output_class=not_available
    local runtime_log_class=not_available healthcheck_output healthcheck_output_lc
    local localhost_probe_result=not_run ipv4_loopback_probe_result=not_run ipv6_loopback_probe_result=not_run
    local health_log_json="$private_dir/clamav-healthcheck-log.json"
    oci_tag="${local_tag##*:}"
    write_image_phase "$key" runtime_smoke_started
    if ! skopeo copy --override-os linux --override-arch amd64 \
      "oci-archive:$output_archive:$oci_tag" "docker-daemon:$local_tag" \
      > "$private_dir/clamav-oci-import.log" 2>&1; then
      smoke_status=1
    fi
    if [[ "$smoke_status" -eq 0 ]]; then
      container_user="$(docker image inspect --format '{{.Config.User}}' "$local_tag")"
      loaded_config_digest="$(docker image inspect --format '{{.Id}}' "$local_tag")"
      if [[ "$loaded_config_digest" != "$config_digest" || "$container_user" != 'clamav' ]]; then
        smoke_status=1
      fi
    fi
    if [[ "$smoke_status" -eq 0 ]]; then
      docker run --detach --name "$smoke_container" --network bridge --memory=4g --cpus=2 "$local_tag" \
        > "$smoke_log" 2>&1 || smoke_status=1
    fi
    if [[ "$smoke_status" -eq 0 ]]; then
      for _ in $(seq 1 720); do
        health_status="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}missing{{end}}' "$smoke_container" 2>> "$smoke_log")" || health_status=unknown
        running_status="$(docker inspect --format '{{.State.Running}}' "$smoke_container" 2>> "$smoke_log")" || running_status=false
        if [[ "$health_status" == 'healthy' ]]; then break; fi
        if [[ "$health_status" == 'unhealthy' || "$running_status" != 'true' ]]; then smoke_status=1; break; fi
        sleep 1
      done
      if [[ "$health_status" != 'healthy' ]]; then smoke_status=1; fi
    fi
    if [[ "$smoke_status" -eq 0 ]]; then
      docker exec "$smoke_container" /bin/sh -ec \
        "printf '%s\\n' 'Scrolith clean ClamAV smoke sample' > /tmp/kyc-clamav-clean.txt" \
        > "$private_dir/clamav-clean-sample-create.log" 2>&1 || smoke_status=1
    fi
    if [[ "$smoke_status" -eq 0 ]]; then
      set +e
      docker exec "$smoke_container" clamdscan --no-summary /tmp/kyc-clamav-clean.txt \
        > "$clean_scan_log" 2>&1
      clean_status=$?
      docker exec "$smoke_container" /bin/sh -ec \
        "printf '%s' 'WDVPIVAlQEFQWzRcUFpYNTQoUF4pN0NDKTd9JEVJQ0FSLVNUQU5EQVJELUFOVElWSVJVUy1URVNULUZJTEUhJEgrSCo=' | base64 -d > /tmp/kyc-eicar-test.com" \
        > "$private_dir/clamav-eicar-sample-create.log" 2>&1
      local eicar_create_status=$?
      if [[ "$eicar_create_status" -eq 0 ]]; then
        docker exec "$smoke_container" clamdscan --no-summary /tmp/kyc-eicar-test.com \
          > "$eicar_scan_log" 2>&1
        eicar_status=$?
      fi
      set -e
      if [[ "$clean_status" -eq 0 ]]; then clean_result=passed; else smoke_status=1; fi
      if [[ "$eicar_status" -eq 1 ]] && grep -Eiq 'Eicar.*FOUND|FOUND.*Eicar' "$eicar_scan_log"; then
        eicar_result=detected
      else
        smoke_status=1
      fi
    fi
    if docker container inspect "$smoke_container" >/dev/null 2>&1; then
      container_running="$(docker inspect --format '{{.State.Running}}' "$smoke_container" 2> "$private_dir/clamav-container-state-inspect.log")" || container_running=unknown
      container_exit_code="$(docker inspect --format '{{.State.ExitCode}}' "$smoke_container" 2>> "$private_dir/clamav-container-state-inspect.log")" || container_exit_code=unknown
      [[ "$container_exit_code" =~ ^[0-9]{1,3}$ ]] || container_exit_code=unknown
      if docker inspect --format '{{if .State.Health}}{{json .State.Health.Log}}{{else}}[]{{end}}' \
        "$smoke_container" > "$health_log_json" 2> "$private_dir/clamav-healthcheck-inspect.log"; then
        healthcheck_last_exit_code="$(jq -r 'if type == "array" and length > 0 then .[-1].ExitCode // "unknown" else "unknown" end' "$health_log_json" 2>/dev/null)" || healthcheck_last_exit_code=unknown
        [[ "$healthcheck_last_exit_code" =~ ^[0-9]{1,3}$ ]] || healthcheck_last_exit_code=unknown
        healthcheck_output="$(jq -r 'if type == "array" and length > 0 then .[-1].Output // "" else "" end' "$health_log_json" 2>/dev/null)" || healthcheck_output=''
        healthcheck_output_lc="$(printf '%s' "$healthcheck_output" | tr '[:upper:]' '[:lower:]')"
        case "$healthcheck_output_lc" in
          *pong*|*"ping ok"*|*"server responded"*) healthcheck_output_class=probe-response-success ;;
          *"unable to contact server"*|*"connection refused"*) healthcheck_output_class=clamd-unreachable ;;
          *timeout*|*"timed out"*) healthcheck_output_class=probe-timeout ;;
          *"not found"*|*"no such file"*) healthcheck_output_class=probe-command-missing ;;
          *) healthcheck_output_class=unclassified ;;
        esac
      else
        healthcheck_last_exit_code=unknown
        healthcheck_output_class=unavailable
      fi
      if [[ "$smoke_status" -ne 0 ]]; then
        if docker exec "$smoke_container" /bin/sh -ec \
          'response="$(printf "PING\n" | nc -w 3 localhost 3310)"; test "$response" = PONG' \
          > "$private_dir/clamav-probe-localhost.log" 2>&1; then
          localhost_probe_result=pong
        else
          localhost_probe_result=failed
        fi
        if docker exec "$smoke_container" /bin/sh -ec \
          'response="$(printf "PING\n" | nc -w 3 127.0.0.1 3310)"; test "$response" = PONG' \
          > "$private_dir/clamav-probe-ipv4.log" 2>&1; then
          ipv4_loopback_probe_result=pong
        else
          ipv4_loopback_probe_result=failed
        fi
        if docker exec "$smoke_container" /bin/sh -ec \
          'response="$(printf "PING\n" | nc -w 3 ::1 3310)"; test "$response" = PONG' \
          > "$private_dir/clamav-probe-ipv6.log" 2>&1; then
          ipv6_loopback_probe_result=pong
        else
          ipv6_loopback_probe_result=failed
        fi
      fi
    fi
    if [[ "$smoke_status" -ne 0 ]] && docker container inspect "$smoke_container" >/dev/null 2>&1; then
      docker logs --tail 50 "$smoke_container" >> "$smoke_log" 2>&1 || true
      cat "$clean_scan_log" "$eicar_scan_log" >> "$smoke_log" 2>/dev/null || true
      if grep -Eiq 'freshclam.{0,120}(failed|error)|database.{0,120}(missing|invalid|download failed)' "$smoke_log"; then
        runtime_log_class=database-bootstrap-failed
      elif grep -Eiq 'bind.{0,80}(failed|error)|address already in use|cannot bind' "$smoke_log"; then
        runtime_log_class=clamd-bind-failed
      elif grep -Eiq 'permission denied|no such file.{0,80}(clamd|database)' "$smoke_log"; then
        runtime_log_class=clamd-permission-or-path-error
      elif grep -Eiq 'clamd.{0,80}(started|ready|listening)' "$smoke_log"; then
        runtime_log_class=clamd-started
      else
        runtime_log_class=unclassified
      fi
    fi
    if docker container inspect "$smoke_container" >/dev/null 2>&1; then
      docker rm -f "$smoke_container" > "$private_dir/clamav-container-cleanup.log" 2>&1 || smoke_status=1
    fi
    docker image rm "$local_tag" > "$private_dir/clamav-image-cleanup.log" 2>&1 || smoke_status=1
    printf 'exit_code=%s\nhealth_status=%s\ncontainer_running=%s\ncontainer_exit_code=%s\nhealthcheck_last_exit_code=%s\nhealthcheck_output_class=%s\nruntime_log_class=%s\nlocalhost_probe_result=%s\nipv4_loopback_probe_result=%s\nipv6_loopback_probe_result=%s\ncontainer_user=%s\nclean_sample=%s\neicar_signature=%s\nnetwork_mode=bridge\n' \
      "$smoke_status" "$health_status" "$container_running" "$container_exit_code" \
      "$healthcheck_last_exit_code" "$healthcheck_output_class" "$runtime_log_class" \
      "$localhost_probe_result" "$ipv4_loopback_probe_result" "$ipv6_loopback_probe_result" \
      "$container_user" "$clean_result" "$eicar_result" \
      > "$evidence_dir/clamav-container-smoke.txt"
    printf 'archive_sha256=%s\nindex_digest=%s\nplatform_manifest_digest=%s\nconfig_digest=%s\n' \
      "$archive_sha256" "$index_digest" "$platform_manifest_digest" "$config_digest" \
      >> "$evidence_dir/clamav-container-smoke.txt"
    if [[ "$smoke_status" -ne 0 ]]; then
      write_image_phase "$key" runtime_smoke_failed
      if ! node "$tools_dir/scripts/kyc-candidate-build-failure-summary.mjs" \
        --image clamav --command-category container-smoke --exit-code 1 \
        --log-file "$smoke_log" --output "$summary_path" > "$private_dir/clamav-smoke-summary.log" 2>&1 || [[ ! -s "$summary_path" ]]; then
        rm -f -- "$summary_path"
        printf '{"schemaVersion":1,"image":"clamav","commandCategory":"container-smoke","exitCode":1,"classification":"summary-generation-failed"}\n' \
          > "$summary_path"
      fi
      chmod 600 "$summary_path"
      echo 'ClamAV runtime smoke check failed; its bounded redacted classification is included in evidence. Raw diagnostics remain private on the ephemeral runner.' >&2
      failures=1
    else
      write_image_phase "$key" runtime_smoke_passed
    fi
  fi

  write_image_phase "$key" provenance_started
  dockerfile_sha256="$(sha256sum "$effective_dockerfile" | cut -d ' ' -f1)"
  context_hash="$(find "$effective_context" -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum | cut -d ' ' -f1)"
  workflow_tools_commit="$(git -C "$tools_dir" rev-parse HEAD)"

  provenance_path="$evidence_dir/${key}-source-image-provenance.json"
  IMAGE_KEY="$key" IMAGE_REPOSITORY="$repository" SOURCE_IMAGE="$source_record_image" \
    LOCAL_IMAGE_TAG="$local_tag" OCI_ARCHIVE_SHA256="$archive_sha256" OCI_INDEX_DIGEST="$index_digest" \
    OCI_PLATFORM_MANIFEST_DIGEST="$platform_manifest_digest" OCI_CONFIG_DIGEST="$config_digest" \
    DOCKERFILE_SHA256="$dockerfile_sha256" \
    BUILD_CONTEXT_SHA256="$context_hash" WORKFLOW_TOOLS_COMMIT="$workflow_tools_commit" \
    EFFECTIVE_DOCKERFILE="$effective_dockerfile_label" BUILD_METADATA_PATH="$metadata" \
    ROOT_PARENTS="$root_parents" SOURCE_PROFILE="$source_profile_name" \
    ROOT_COMMIT="$expected_root_sha" FRONTEND_GITLINK="$expected_frontend_sha" \
    ARCHIVE_FILE="$(basename "$output_archive")" node --input-type=module > "$provenance_path" <<'NODE'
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
    sourceProfile: process.env.SOURCE_PROFILE,
    rootCommit: process.env.ROOT_COMMIT,
    rootParents: process.env.ROOT_PARENTS,
    frontendGitlink: process.env.FRONTEND_GITLINK,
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
    destination: 'local-oci-archive',
    published: false,
    registry: null,
    archiveFile: process.env.ARCHIVE_FILE,
    ociArchiveSha256: process.env.OCI_ARCHIVE_SHA256,
    ociIndexDigest: process.env.OCI_INDEX_DIGEST,
    platformManifestDigest: process.env.OCI_PLATFORM_MANIFEST_DIGEST,
    configDigest: process.env.OCI_CONFIG_DIGEST
  }
};
process.stdout.write(`${JSON.stringify(record, null, 2)}\n`);
NODE

  printf 'local_image_tag=%s\narchive_sha256=%s\nindex_digest=%s\nplatform_manifest_digest=%s\nconfig_digest=%s\nrepository=%s\n' \
    "$local_tag" "$archive_sha256" "$index_digest" "$platform_manifest_digest" "$config_digest" "$repository" \
    > "$evidence_dir/${key}-local-image-identity.txt"
  write_image_phase "$key" provenance_recorded

  # Trivy accepts Docker-compatible image tar files and OCI layout directories.
  # Materialize this exact archive as a digest-preserving linux/amd64 OCI layout
  # and verify its raw manifest before using it as the Trivy input.
  oci_tag="${local_tag##*:}"
  scan_layout="$private_dir/${key}-scan-oci-layout"
  scan_input="$scan_layout:$oci_tag"
  scan_input_identity_path="$evidence_dir/${key}-scan-input-identity.json"
  scan_input_log="$private_dir/${key}-scan-input-copy.log"
  mkdir -p "$scan_layout"
  write_image_phase "$key" scan_input_started
  set +e
  skopeo copy --preserve-digests --override-os linux --override-arch amd64 \
    "oci-archive:$output_archive:$oci_tag" "oci:$scan_layout:$oci_tag" \
    > "$scan_input_log" 2>&1
  scan_input_status=$?
  set -e
  if [[ "$scan_input_status" -ne 0 ]]; then
    if ! node "$tools_dir/scripts/kyc-candidate-build-failure-summary.mjs" \
      --image "$key" --command-category oci-scan-input --exit-code "$scan_input_status" \
      --log-file "$scan_input_log" --output "$summary_path" > "$private_dir/${key}-scan-input-summary.log" 2>&1 || [[ ! -s "$summary_path" ]]; then
      rm -f -- "$summary_path"
      printf '{"schemaVersion":1,"image":"%s","commandCategory":"oci-scan-input","exitCode":%s,"classification":"summary-generation-failed"}\n' \
        "$key" "$scan_input_status" > "$summary_path"
    fi
    chmod 600 "$summary_path"
    write_image_phase "$key" scan_input_failed
    echo "Image $key OCI scan input conversion failed; a bounded redacted classification is included in evidence." >&2
    failures=1
    return 0
  fi
  if ! node "$tools_dir/scripts/kyc-candidate-oci-layout.mjs" \
    "$scan_layout" "$oci_tag" "$platform_manifest_digest" "$archive_sha256" \
    > "$scan_input_identity_path" 2> "$private_dir/${key}-scan-input-validation.log"; then
    write_image_phase "$key" scan_input_failed
    echo "Image $key OCI scan layout did not match the validated archive manifest; scanning is blocked." >&2
    failures=1
    return 0
  fi
  scan_input_identity_sha256="$(sha256sum "$scan_input_identity_path" | cut -d ' ' -f1)"
  rm -f -- "$private_dir/${key}-scan-input-validation.log" "$scan_input_log"
  write_image_phase "$key" scan_input_verified

  raw_report="$private_dir/${key}-image-scan.raw.json"
  scan_log="$private_dir/${key}-image-scan.log"
  summary="$private_dir/${key}-image-scan-redacted.json"
  write_image_phase "$key" image_scan_started
  if ! scan_report "${key}-image" "$raw_report" "$scan_log" "$summary" \
    trivy --cache-dir "$cache_dir" image --input "$scan_input" --skip-db-update --timeout 45m \
      --scanners vuln,misconfig,secret --image-config-scanners misconfig,secret \
      --ignorefile /dev/null --severity UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL --exit-code 0 \
      --format json --output "$raw_report"; then
    failures=1
    write_image_phase "$key" image_scan_failed
  else
    write_image_phase "$key" image_scan_passed
  fi

  sbom_path="$evidence_dir/${key}-sbom.cdx.json"
  write_image_phase "$key" sbom_started
  set +e
  trivy --cache-dir "$cache_dir" image --input "$scan_input" --skip-db-update --timeout 45m \
    --format cyclonedx --output "$sbom_path" > "$private_dir/${key}-sbom.log" 2>&1
  build_status=$?
  set -e
  rm -f -- "$private_dir/${key}-sbom.log"
  if [[ "$build_status" -ne 0 || ! -s "$sbom_path" ]]; then
    echo "SBOM generation failed for $key; diagnostics are omitted." >&2
    failures=1
    write_image_phase "$key" sbom_failed
  else
    if ! SOURCE_PROFILE="$source_profile_name" ROOT_COMMIT="$expected_root_sha" \
      FRONTEND_GITLINK="$expected_frontend_sha" OCI_ARCHIVE_SHA256="$archive_sha256" \
      OCI_INDEX_DIGEST="$index_digest" node --input-type=module - "$sbom_path" \
      > "$private_dir/${key}-sbom-source-binding.log" 2>&1 <<'NODE'
import { readFileSync, writeFileSync } from 'node:fs';
const path = process.argv[2];
const document = JSON.parse(readFileSync(path, 'utf8'));
if (document.bomFormat !== 'CycloneDX' || !document.metadata || typeof document.metadata !== 'object') {
  process.exit(1);
}
const values = [
  ['scrolith.source.profile', process.env.SOURCE_PROFILE],
  ['scrolith.source.rootCommit', process.env.ROOT_COMMIT],
  ['scrolith.source.frontendGitlink', process.env.FRONTEND_GITLINK],
  ['scrolith.artifact.ociArchiveSha256', process.env.OCI_ARCHIVE_SHA256],
  ['scrolith.artifact.ociIndexDigest', process.env.OCI_INDEX_DIGEST],
];
if (values.some(([, value]) => typeof value !== 'string' || value.length === 0)) process.exit(1);
const prior = Array.isArray(document.metadata.properties) ? document.metadata.properties : [];
const names = new Set(values.map(([name]) => name));
document.metadata.properties = prior.filter((property) => !names.has(property?.name));
document.metadata.properties.push(...values.map(([name, value]) => ({ name, value })));
writeFileSync(path, `${JSON.stringify(document, null, 2)}\n`, { mode: 0o600 });
NODE
    then
      echo "SBOM source binding failed for $key; diagnostics are omitted." >&2
      failures=1
      write_image_phase "$key" sbom_failed
      return 0
    fi
    rm -f -- "$private_dir/${key}-sbom-source-binding.log"
    write_image_phase "$key" sbom_generated
  fi

  scan_summary_path="$evidence_dir/${key}-image-redacted.json"
  if [[ -s "$sbom_path" && -s "$scan_summary_path" ]]; then
    sbom_sha256="$(sha256sum "$sbom_path" | cut -d ' ' -f1)"
    scan_summary_sha256="$(sha256sum "$scan_summary_path" | cut -d ' ' -f1)"
    tsv_source_image="$source_record_image"
    [[ -n "$tsv_source_image" ]] || tsv_source_image='none'
    printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' \
      "$key" "$repository" "$local_tag" "$archive_sha256" "$index_digest" \
      "$platform_manifest_digest" "$config_digest" "$tsv_source_image" "$(basename "$output_archive")" \
      "$sbom_sha256" "$scan_summary_sha256" "$scan_input_identity_sha256" >> "$evidence_dir/local-images.tsv"
    write_image_phase "$key" image_evidence_recorded
  else
    echo "Image $key is missing its SBOM or redacted archive scan result; publication is blocked." >&2
    failures=1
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
