#!/usr/bin/env bash
set -uo pipefail
set +x

# Credential-free, task-owned PostgreSQL network comparison. Only the bridge
# case is a required positive; the internal-network case records where access
# is blocked so it can be compared without hiding expected negative probes.
image=${1:?pinned PostgreSQL 17 image is required}
evidence_dir=${2:?private evidence directory is required}
case "$image" in *@sha256:????????????????????????????????????????????????????????????????) ;; *) echo 'PostgreSQL image must be digest-pinned.' >&2; exit 2 ;; esac
run_id=${GITHUB_RUN_ID:?workflow run id is required}
attempt=${GITHUB_RUN_ATTEMPT:?workflow attempt is required}
[[ "$run_id" =~ ^[0-9]+$ && "$attempt" =~ ^[0-9]+$ ]] || { echo 'Invalid workflow ownership identity.' >&2; exit 2; }

mkdir -p "$evidence_dir"
chmod 700 "$evidence_dir"
runner_temp=${RUNNER_TEMP:-/tmp}
private_tmp=$(mktemp -d "$runner_temp/pg-network-diagnostic.XXXXXX")
case "$private_tmp" in "$runner_temp"/pg-network-diagnostic.*) ;; *) echo 'Temporary certificate directory escaped runner temp.' >&2; exit 2 ;; esac
chmod 700 "$private_tmp"
umask 077
containers=()
networks=()
cleanup_failed=0
unexpected_mount_observed=0

data_tmpfs_configured() {
  local container=$1
  timeout 10s docker inspect --format '{{if index .HostConfig.Tmpfs "/var/lib/postgresql/data"}}true{{else}}false{{end}}' "$container" 2>/dev/null
}

data_tmpfs_mounted() {
  local container=$1
  timeout 10s docker exec "$container" sh -c \
    "awk '\$2 == \"/var/lib/postgresql/data\" && \$3 == \"tmpfs\" { found=1 } END { print found ? \"true\" : \"false\" }' /proc/mounts" 2>/dev/null
}

data_directory_has_persistent_mount() {
  local container=$1 mounts
  mounts=$(timeout 10s docker inspect --format '{{range .Mounts}}{{.Type}}@{{.Destination}};{{end}}' "$container" 2>/dev/null) || return 1
  if [[ "$mounts" =~ (^|;)(volume|bind)@/var/lib/postgresql/data(/|;) ]]; then
    printf 'true\n'
  else
    printf 'false\n'
  fi
}

data_directory_storage_is_ephemeral() {
  local container=$1 configured mounted persistent
  configured=$(data_tmpfs_configured "$container") || return 1
  mounted=$(data_tmpfs_mounted "$container") || return 1
  persistent=$(data_directory_has_persistent_mount "$container") || return 1
  [[ "$configured" == true && "$mounted" == true && "$persistent" == false ]]
}

cleanup() {
  local container network labels mounts volume_file volume_name volume_count container_cleanup_failed
  set +e
  for container in "${containers[@]}"; do
    container_cleanup_failed=0
    volume_file="$private_tmp/${container}.anonymous-volumes"
    if docker container inspect "$container" >/dev/null 2>&1; then
      labels=$(docker inspect --format '{{index .Config.Labels "com.scrolith.task"}}|{{index .Config.Labels "com.scrolith.workflow-run"}}|{{index .Config.Labels "com.scrolith.workflow-attempt"}}' "$container" 2>/dev/null)
      if [[ "$labels" != "kyc-candidate-inspector-network-diagnostic|$run_id|$attempt" ]]; then
        echo 'Refusing cleanup of a container without the exact task ownership labels.' >&2
        cleanup_failed=1
        continue
      fi
      if ! data_directory_storage_is_ephemeral "$container"; then
        # This uniquely task-owned container was created here without volume
        # arguments; any attached image-declared anonymous volume is task-owned.
        unexpected_mount_observed=1
      fi
      docker inspect --format '{{range .Mounts}}{{if eq .Type "volume"}}{{.Name}}{{"\n"}}{{end}}{{end}}' "$container" \
        > "$volume_file" 2>/dev/null || { cleanup_failed=1; container_cleanup_failed=1; }
      docker rm --force --volumes "$container" >/dev/null 2>&1 || { cleanup_failed=1; container_cleanup_failed=1; }
      docker container inspect "$container" >/dev/null 2>&1 && { cleanup_failed=1; container_cleanup_failed=1; }
    fi
    volume_count=0
    if [[ -f "$volume_file" ]]; then
      while IFS= read -r volume_name; do
        [[ -n "$volume_name" ]] || continue
        volume_count=$((volume_count + 1))
        if docker volume inspect "$volume_name" >/dev/null 2>&1; then
          cleanup_failed=1
          container_cleanup_failed=1
        fi
      done < "$volume_file"
    fi
    printf '%s_anonymous_volume_count=%s\n' "${container#scrolith-pg-netdiag-}" "$volume_count" >> "$evidence_dir/cleanup.txt"
    if [[ "$container_cleanup_failed" == 0 ]]; then
      printf '%s_anonymous_volumes_removed=true\n' "${container#scrolith-pg-netdiag-}" >> "$evidence_dir/cleanup.txt"
    else
      printf '%s_anonymous_volumes_removed=unverified\n' "${container#scrolith-pg-netdiag-}" >> "$evidence_dir/cleanup.txt"
    fi
  done
  for network in "${networks[@]}"; do
    if docker network inspect "$network" >/dev/null 2>&1; then
      labels=$(docker network inspect --format '{{index .Labels "com.scrolith.task"}}|{{index .Labels "com.scrolith.workflow-run"}}|{{index .Labels "com.scrolith.workflow-attempt"}}' "$network" 2>/dev/null)
      if [[ "$labels" != "kyc-candidate-inspector-network-diagnostic|$run_id|$attempt" ]]; then
        echo 'Refusing cleanup of a network without the exact task ownership labels.' >&2
        cleanup_failed=1
        continue
      fi
      docker network rm "$network" >/dev/null 2>&1 || cleanup_failed=1
      docker network inspect "$network" >/dev/null 2>&1 && cleanup_failed=1
    fi
  done
  if [[ "$cleanup_failed" == 0 ]]; then
    printf 'containers_removed=true\nnetworks_removed=true\n' > "$evidence_dir/cleanup.txt.tmp"
    # Preserve per-container anonymous-volume results accumulated above.
    if [[ -f "$evidence_dir/cleanup.txt" ]]; then
      cat "$evidence_dir/cleanup.txt" >> "$evidence_dir/cleanup.txt.tmp"
    fi
    mv "$evidence_dir/cleanup.txt.tmp" "$evidence_dir/cleanup.txt"
    if [[ "$unexpected_mount_observed" == 0 ]]; then
      printf 'postgres_data_volume_created=false\n' >> "$evidence_dir/cleanup.txt"
    else
      printf 'unexpected_mount_observed=true\n' >> "$evidence_dir/cleanup.txt"
    fi
  else
    printf 'cleanup=failed_or_unverified\n' >> "$evidence_dir/cleanup.txt"
  fi
  rm -rf -- "$private_tmp"
  [[ "$cleanup_failed" == 0 ]]
}
trap cleanup EXIT

# A disposable local CA and server leaf exercise the same verified TLS name
# and address separation as the harness (host=localhost, hostaddr=127.0.0.1).
openssl req -x509 -newkey rsa:2048 -nodes \
  -keyout "$private_tmp/test-ca.key" -out "$private_tmp/test-ca.crt" -days 1 \
  -subj '/CN=Scrolith disposable PostgreSQL test CA' \
  -addext 'basicConstraints=critical,CA:TRUE,pathlen:0' \
  -addext 'keyUsage=critical,keyCertSign,cRLSign' >/dev/null 2>&1 || { echo 'Disposable test CA generation failed.' >&2; exit 1; }
openssl req -new -newkey rsa:2048 -nodes \
  -keyout "$private_tmp/server.key" -out "$private_tmp/server.csr" -days 1 \
  -subj '/CN=localhost' >/dev/null 2>&1 || { echo 'Disposable server key generation failed.' >&2; exit 1; }
cat > "$private_tmp/server.ext" <<'EOF'
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=DNS:localhost,IP:127.0.0.1
EOF
openssl x509 -req -in "$private_tmp/server.csr" -CA "$private_tmp/test-ca.crt" \
  -CAkey "$private_tmp/test-ca.key" -CAcreateserial -days 1 \
  -extfile "$private_tmp/server.ext" -out "$private_tmp/server.crt" >/dev/null 2>&1 || { echo 'Disposable server certificate signing failed.' >&2; exit 1; }
chmod 600 "$private_tmp/test-ca.key" "$private_tmp/server.key"
chmod 644 "$private_tmp/test-ca.crt" "$private_tmp/server.crt"

record_probe() {
  local label=$1 rc=0
  shift
  if timeout 10s "$@" >/dev/null 2>&1; then rc=0; else rc=$?; fi
  printf '%s=%s\n' "$label" "$rc" >> "$evidence_dir/probes.txt"
}

record_expected() {
  local label=$1 expected=$2 actual rc=0
  shift 2
  if actual=$(timeout 10s "$@" 2>/dev/null); then
    [[ "$actual" == "$expected" ]] || rc=1
  else
    rc=$?
  fi
  printf '%s=%s\n' "$label" "$rc" >> "$evidence_dir/probes.txt"
}

record_data_storage() {
  local mode=$1 container=$2 phase=$3 configured mounted persistent rc=0
  configured=$(data_tmpfs_configured "$container" 2>/dev/null) || configured=unavailable
  mounted=$(data_tmpfs_mounted "$container" 2>/dev/null) || mounted=unavailable
  persistent=$(data_directory_has_persistent_mount "$container" 2>/dev/null) || persistent=unavailable
  [[ "$configured" == true ]] || rc=1
  [[ "$mounted" == true ]] || rc=1
  [[ "$persistent" == false ]] || rc=1
  printf '%s_tmpfs_configured_%s=%s\n' "$mode" "$phase" "$([[ "$configured" == true ]] && echo 0 || echo 1)" >> "$evidence_dir/probes.txt"
  printf '%s_tmpfs_mounted_%s=%s\n' "$mode" "$phase" "$([[ "$mounted" == true ]] && echo 0 || echo 1)" >> "$evidence_dir/probes.txt"
  printf '%s_no_persistent_data_mount_%s=%s\n' "$mode" "$phase" "$([[ "$persistent" == false ]] && echo 0 || echo 1)" >> "$evidence_dir/probes.txt"
  if [[ "$rc" == 0 ]]; then
    printf '%s_data_storage=tmpfs_no_docker_volume\n' "$mode" >> "$evidence_dir/probes.txt"
  else
    printf '%s_data_storage=unexpected\n' "$mode" >> "$evidence_dir/probes.txt"
  fi
  return 0
}

classify_safe_command_failure() {
  local error_file=$1
  if grep -Eqi 'operation not permitted|permission denied' "$error_file"; then
    printf 'permission_denied\n'
  elif grep -Eqi 'no such file or directory|cannot stat' "$error_file"; then
    printf 'target_missing\n'
  elif grep -Eqi 'invalid user|unknown user|unknown group|invalid group' "$error_file"; then
    printf 'identity_missing\n'
  elif grep -Eqi 'read-only file system' "$error_file"; then
    printf 'read_only_filesystem\n'
  elif grep -Eqi 'no space left on device' "$error_file"; then
    printf 'storage_exhausted\n'
  else
    printf 'unclassified\n'
  fi
}

run_tls_command() {
  local mode=$1 category=$2 rc=0 error_file failure_class
  shift 2
  error_file="$private_tmp/${mode}-${category}.stderr"
  : > "$error_file"
  chmod 600 "$error_file"
  if timeout 10s "$@" >/dev/null 2>"$error_file"; then
    rm -f -- "$error_file"
    printf '%s_tls_%s=passed\n' "$mode" "$category" >> "$evidence_dir/probes.txt"
  else
    rc=$?
    failure_class=$(classify_safe_command_failure "$error_file")
    rm -f -- "$error_file"
    printf '%s_tls_%s=failed_exit_%s_class_%s\n' "$mode" "$category" "$rc" "$failure_class" >> "$evidence_dir/probes.txt"
    return 1
  fi
}

record_server_settings() {
  local mode=$1 phase=$2 container=$3 expected_ssl=$4 settings listen_addresses port ssl_enabled cert_path key_path rc=0
  if settings=$(timeout 10s docker exec --user postgres "$container" psql -X -A -t -q -v ON_ERROR_STOP=1 -d postgres \
      -c "SELECT current_setting('listen_addresses') || '|' || current_setting('port') || '|' || current_setting('ssl') || '|' || current_setting('ssl_cert_file') || '|' || current_setting('ssl_key_file')" 2>/dev/null); then
    printf '%s\n' "$settings" > "$evidence_dir/${mode}-${phase}-server-settings.txt"
    IFS='|' read -r listen_addresses port ssl_enabled cert_path key_path <<< "$settings"
    [[ "$listen_addresses" == '*' && "$port" == 5432 && "$ssl_enabled" == "$expected_ssl" ]] || rc=1
  else
    printf 'unavailable\n' > "$evidence_dir/${mode}-${phase}-server-settings.txt"
    rc=1
  fi
  printf '%s_server_settings_%s=%s\n' "$mode" "$phase" "$rc" >> "$evidence_dir/probes.txt"
}

record_ssl_file_settings() {
  local mode=$1 phase=$2 container=$3 output_file
  output_file="$evidence_dir/${mode}-${phase}-ssl-file-settings.txt"
  if ! timeout 10s docker exec --user postgres "$container" psql -X -A -t -q -v ON_ERROR_STOP=1 -d postgres \
      -c "SELECT regexp_replace(coalesce(sourcefile, ''), '^.*/', '') || '|' || name || '|' || setting || '|' || applied::text || '|' || (error IS NOT NULL)::text FROM pg_file_settings WHERE name IN ('ssl', 'ssl_cert_file', 'ssl_key_file') ORDER BY seqno" \
      > "$output_file" 2>/dev/null; then
    printf 'unavailable\n' > "$output_file"
  fi
}

capture_metadata() {
  local mode=$1 container=$2 port=$3 phase=$4 network=$5
  docker inspect --format '{"status":"{{.State.Status}}","running":{{.State.Running}},"exitCode":{{.State.ExitCode}},"health":"{{if .State.Health}}{{.State.Health.Status}}{{else}}missing{{end}}","startedAt":"{{.State.StartedAt}}","restartCount":{{.RestartCount}},"hostPortBindings":{{json .HostConfig.PortBindings}},"publishedPorts":{{json .NetworkSettings.Ports}},"configuredTmpfs":{{json .HostConfig.Tmpfs}},"mountTypes":"{{range .Mounts}}{{.Type}}@{{.Destination}};{{end}}","networkNames":"{{range $name, $item := .NetworkSettings.Networks}}{{$name}};{{end}}"}' "$container" > "$evidence_dir/${mode}-${phase}-container.json" 2>/dev/null || printf '{"inspection":"unavailable"}\n' > "$evidence_dir/${mode}-${phase}-container.json"
  docker network inspect --format '{"id":"{{.Id}}","name":"{{.Name}}","driver":"{{.Driver}}","internal":{{.Internal}},"subnets":"{{range .IPAM.Config}}{{.Subnet}};{{end}}"}' "$network" > "$evidence_dir/${mode}-network.json" 2>/dev/null || printf '{"inspection":"unavailable"}\n' > "$evidence_dir/${mode}-network.json"
  docker inspect --format '{{range .Mounts}}{{.Type}}@{{.Destination}};{{end}}' "$container" > "$evidence_dir/${mode}-${phase}-mount-types.txt" 2>/dev/null || :
  docker exec --user postgres "$container" psql -X -A -t -q -v ON_ERROR_STOP=1 -d postgres \
    -c "SELECT current_setting('listen_addresses') || '|' || current_setting('port') || '|' || current_setting('ssl') || '|' || current_setting('ssl_cert_file') || '|' || current_setting('ssl_key_file')" \
    > "$evidence_dir/${mode}-${phase}-server-settings.txt" 2>/dev/null || printf 'unavailable\n' > "$evidence_dir/${mode}-${phase}-server-settings.txt"
}

probe_topology() {
  local mode=$1
  local port=$2
  local network container
  network="scrolith-pg-netdiag-${mode}-${run_id}-${attempt}"
  container="scrolith-pg-netdiag-${mode}-${run_id}-${attempt}"
  local healthy=false i status tls_ok=false
  local extra=()
  [[ "$mode" == internal ]] && extra+=(--internal)
  networks+=("$network")
  containers+=("$container")
  if ! docker network create "${extra[@]}" \
      --label com.scrolith.task=kyc-candidate-inspector-network-diagnostic \
      --label "com.scrolith.workflow-run=$run_id" \
      --label "com.scrolith.workflow-attempt=$attempt" "$network" > "$evidence_dir/${mode}-network-id.txt" 2>/dev/null; then
    printf '%s_network_create=failed\n' "$mode" >> "$evidence_dir/probes.txt"
    return 1
  fi
  if ! docker run --detach --name "$container" \
      --label com.scrolith.task=kyc-candidate-inspector-network-diagnostic \
      --label "com.scrolith.workflow-run=$run_id" \
      --label "com.scrolith.workflow-attempt=$attempt" \
      --network "$network" --publish "127.0.0.1:${port}:5432" \
      --tmpfs /var/lib/postgresql/data:rw,nosuid,nodev,noexec,size=512m,mode=0700 \
      --env POSTGRES_USER=postgres --env POSTGRES_DB=postgres \
      --env POSTGRES_HOST_AUTH_METHOD=trust \
      --health-cmd='pg_isready -U postgres -d postgres -t 2' \
      --health-interval=2s --health-timeout=3s --health-retries=30 \
      "$image" > "$evidence_dir/${mode}-container-id.txt" 2>/dev/null; then
    printf '%s_container_create=failed\n' "$mode" >> "$evidence_dir/probes.txt"
    return 1
  fi
  docker inspect --format '{{range .Mounts}}{{if eq .Type "volume"}}{{.Name}}{{"\n"}}{{end}}{{end}}' "$container" \
    > "$private_tmp/${container}.anonymous-volumes"

  for i in $(seq 1 45); do
    status=$(docker inspect --format '{{.State.Health.Status}}' "$container" 2>/dev/null || true)
    if [[ "$status" == healthy ]]; then healthy=true; break; fi
    sleep 2
  done
  printf '%s_initial_health=%s\n' "$mode" "$([[ "$healthy" == true ]] && echo 0 || echo 1)" >> "$evidence_dir/probes.txt"
  record_expected "${mode}_container_running_before_tls" true docker inspect --format '{{.State.Running}}' "$container"
  record_expected "${mode}_postgres_pid1_before_tls" postgres docker exec "$container" sh -c 'cat /proc/1/comm'
  record_probe "${mode}_postgres_unix_socket_before_tls" docker exec "$container" pg_isready -U postgres -d postgres -t 3
  record_probe "${mode}_postgres_internal_ipv4_before_tls" docker exec "$container" pg_isready -h 127.0.0.1 -p 5432 -U postgres -d postgres -t 3
  record_expected "${mode}_network_driver_before_tls" bridge docker network inspect --format '{{.Driver}}' "$network"
  expected_internal=false
  [[ "$mode" == internal ]] && expected_internal=true
  record_expected "${mode}_network_internal_before_tls" "$expected_internal" docker network inspect --format '{{.Internal}}' "$network"
  record_expected "${mode}_container_network_before_tls" "$network" docker inspect --format '{{range $name, $item := .NetworkSettings.Networks}}{{$name}}{{end}}' "$container"
  record_expected "${mode}_loopback_host_port_binding_before_tls" "127.0.0.1:$port" docker inspect --format '{{with index .HostConfig.PortBindings "5432/tcp"}}{{(index . 0).HostIp}}:{{(index . 0).HostPort}}{{end}}' "$container"
  record_probe "${mode}_host_tcp_before_tls" bash -c "exec 3<>/dev/tcp/127.0.0.1/$port"
  record_probe "${mode}_host_protocol_before_tls" pg_isready -h 127.0.0.1 -p "$port" -U postgres -d postgres -t 3
  docker port "$container" 5432/tcp > "$evidence_dir/${mode}-docker-port.txt" 2>&1 || :
  record_expected "${mode}_docker_port_before_tls" "127.0.0.1:$port" cat "$evidence_dir/${mode}-docker-port.txt"
  record_data_storage "$mode" "$container" before_tls
  capture_metadata "$mode" "$container" "$port" before-tls "$network"
  record_server_settings "$mode" before-tls "$container" off
  [[ "$healthy" == true ]] || return 1

  if [[ "$healthy" == true ]]; then
    run_tls_command "$mode" certificate_copy docker exec --interactive --user postgres "$container" \
      sh -c 'umask 022; cat > /var/lib/postgresql/data/server.crt' < "$private_tmp/server.crt" || return 1
    run_tls_command "$mode" private_key_copy docker exec --interactive --user postgres "$container" \
      sh -c 'umask 077; cat > /var/lib/postgresql/data/server.key' < "$private_tmp/server.key" || return 1
    if ! timeout 10s docker exec --user postgres "$container" stat -c '%U:%G:%a' /var/lib/postgresql/data/server.crt /var/lib/postgresql/data/server.key > "$evidence_dir/${mode}-tls-file-ownership.txt" 2>/dev/null ||
      ! grep -qx 'postgres:postgres:644' "$evidence_dir/${mode}-tls-file-ownership.txt" ||
      ! grep -qx 'postgres:postgres:600' "$evidence_dir/${mode}-tls-file-ownership.txt"; then
      printf '%s_tls_file_metadata=failed\n' "$mode" >> "$evidence_dir/probes.txt"
      return 1
    fi
    printf '%s_tls_file_metadata=passed\n' "$mode" >> "$evidence_dir/probes.txt"
    openssl x509 -in "$private_tmp/server.crt" -noout -dates -ext subjectAltName -ext extendedKeyUsage > "$evidence_dir/${mode}-certificate-identity.txt" 2>/dev/null || :
    openssl x509 -in "$private_tmp/server.crt" -noout -checkhost localhost >/dev/null 2>&1 || { printf '%s_tls_hostname=failed\n' "$mode" >> "$evidence_dir/probes.txt"; return 1; }
    openssl x509 -in "$private_tmp/server.crt" -noout -checkip 127.0.0.1 >/dev/null 2>&1 || { printf '%s_tls_ip=failed\n' "$mode" >> "$evidence_dir/probes.txt"; return 1; }
    openssl verify -CAfile "$private_tmp/test-ca.crt" "$private_tmp/server.crt" > "$evidence_dir/${mode}-certificate-trust.txt" 2>&1 || { printf '%s_tls_trust=failed\n' "$mode" >> "$evidence_dir/probes.txt"; return 1; }
    printf '%s_tls_certificate_identity=passed\n' "$mode" >> "$evidence_dir/probes.txt"
    run_tls_command "$mode" enable_ssl docker exec --user postgres "$container" psql -X -q -v ON_ERROR_STOP=1 -d postgres -c "ALTER SYSTEM SET ssl='on'" || return 1
    run_tls_command "$mode" set_certificate_path docker exec --user postgres "$container" psql -X -q -v ON_ERROR_STOP=1 -d postgres -c "ALTER SYSTEM SET ssl_cert_file='server.crt'" || return 1
    run_tls_command "$mode" set_private_key_path docker exec --user postgres "$container" psql -X -q -v ON_ERROR_STOP=1 -d postgres -c "ALTER SYSTEM SET ssl_key_file='server.key'" || return 1
    record_ssl_file_settings "$mode" before-restart "$container"
    printf '%s_tls_configured=true\n' "$mode" >> "$evidence_dir/probes.txt"
  else
    printf '%s_tls_config=not_reached_initial_health_failed\n' "$mode" >> "$evidence_dir/probes.txt"
  fi

  if [[ "$healthy" == true ]]; then
    docker restart "$container" >/dev/null 2>&1 || { printf '%s_tls_restart=failed\n' "$mode" >> "$evidence_dir/probes.txt"; return 1; }
    healthy=false
    for i in $(seq 1 45); do
      status=$(docker inspect --format '{{.State.Health.Status}}' "$container" 2>/dev/null || true)
      if [[ "$status" == healthy ]]; then healthy=true; break; fi
      sleep 2
    done
    printf '%s_tls_restart_health=%s\n' "$mode" "$([[ "$healthy" == true ]] && echo 0 || echo 1)" >> "$evidence_dir/probes.txt"
    record_ssl_file_settings "$mode" after-restart "$container"
    record_expected "${mode}_container_running_after_tls" true docker inspect --format '{{.State.Running}}' "$container"
    record_expected "${mode}_postgres_pid1_after_tls" postgres docker exec "$container" sh -c 'cat /proc/1/comm'
    record_probe "${mode}_postgres_unix_socket_after_tls" docker exec "$container" pg_isready -U postgres -d postgres -t 3
    record_probe "${mode}_postgres_internal_ipv4_after_tls" docker exec "$container" pg_isready -h 127.0.0.1 -p 5432 -U postgres -d postgres -t 3
    record_expected "${mode}_network_driver_after_tls" bridge docker network inspect --format '{{.Driver}}' "$network"
    record_expected "${mode}_network_internal_after_tls" "$expected_internal" docker network inspect --format '{{.Internal}}' "$network"
    record_expected "${mode}_container_network_after_tls" "$network" docker inspect --format '{{range $name, $item := .NetworkSettings.Networks}}{{$name}}{{end}}' "$container"
    record_expected "${mode}_loopback_host_port_binding_after_tls" "127.0.0.1:$port" docker inspect --format '{{with index .HostConfig.PortBindings "5432/tcp"}}{{(index . 0).HostIp}}:{{(index . 0).HostPort}}{{end}}' "$container"
    record_probe "${mode}_host_tcp_after_tls" bash -c "exec 3<>/dev/tcp/127.0.0.1/$port"
    record_probe "${mode}_host_protocol_after_tls" pg_isready -h 127.0.0.1 -p "$port" -U postgres -d postgres -t 3
    docker port "$container" 5432/tcp > "$evidence_dir/${mode}-docker-port-after-tls.txt" 2>&1 || :
    record_expected "${mode}_docker_port_after_tls" "127.0.0.1:$port" cat "$evidence_dir/${mode}-docker-port-after-tls.txt"
    record_data_storage "$mode" "$container" after_tls
    if output=$(timeout 10s psql "host=localhost hostaddr=127.0.0.1 port=$port dbname=postgres user=postgres sslmode=verify-full sslrootcert=$private_tmp/test-ca.crt" \
        --no-psqlrc --set=ON_ERROR_STOP=1 --no-align --tuples-only \
        --command="SELECT CASE WHEN ssl THEN 'TLS_VERIFY_FULL=true' ELSE 'TLS_VERIFY_FULL=false' END FROM pg_stat_ssl WHERE pid=pg_backend_pid()" \
        2>/dev/null) && [[ "$output" == 'TLS_VERIFY_FULL=true' ]]; then
      printf '%s\n' "$output" > "$evidence_dir/${mode}-tls-query.txt"
      grep -qx 'TLS_VERIFY_FULL=true' "$evidence_dir/${mode}-tls-query.txt" && tls_ok=true
    else
      : > "$evidence_dir/${mode}-tls-query.txt"
    fi
    printf '%s_tls_verify_full_query=%s\n' "$mode" "$([[ "$tls_ok" == true ]] && echo 0 || echo 1)" >> "$evidence_dir/probes.txt"
    capture_metadata "$mode" "$container" "$port" after-tls "$network"
    record_server_settings "$mode" after-tls "$container" on
  else
    printf '%s_tls_restart=not_reached_initial_health_failed\n' "$mode" >> "$evidence_dir/probes.txt"
    printf '%s_tls_verify_full_query=not_reached_initial_health_failed\n' "$mode" >> "$evidence_dir/probes.txt"
    capture_metadata "$mode" "$container" "$port" after-tls "$network"
  fi

  if [[ "$mode" == bridge ]]; then
    [[ "$healthy" == true && "$tls_ok" == true ]] || return 1
    for required_probe in \
      bridge_container_running_before_tls bridge_postgres_pid1_before_tls bridge_postgres_unix_socket_before_tls \
      bridge_postgres_internal_ipv4_before_tls bridge_network_driver_before_tls bridge_network_internal_before_tls \
      bridge_container_network_before_tls bridge_loopback_host_port_binding_before_tls bridge_host_tcp_before_tls \
      bridge_host_protocol_before_tls bridge_docker_port_before_tls bridge_tmpfs_configured_before_tls \
      bridge_tmpfs_mounted_before_tls bridge_no_persistent_data_mount_before_tls \
      bridge_server_settings_before-tls bridge_container_running_after_tls bridge_postgres_pid1_after_tls \
      bridge_postgres_unix_socket_after_tls bridge_postgres_internal_ipv4_after_tls bridge_network_driver_after_tls \
      bridge_network_internal_after_tls bridge_container_network_after_tls bridge_loopback_host_port_binding_after_tls \
      bridge_host_tcp_after_tls bridge_host_protocol_after_tls bridge_docker_port_after_tls \
      bridge_tmpfs_configured_after_tls bridge_tmpfs_mounted_after_tls bridge_no_persistent_data_mount_after_tls \
      bridge_server_settings_after-tls bridge_tls_verify_full_query; do
      grep -qx "$required_probe=0" "$evidence_dir/probes.txt" || return 1
    done
  fi
  return 0
}

: > "$evidence_dir/probes.txt"
internal_result=0
bridge_result=0
probe_topology internal 55432 || internal_result=$?
probe_topology bridge 55433 || bridge_result=$?
printf 'comparison=internal_and_bridge_tested\ninternal_diagnostic_exit=%s\nbridge_required_path_exit=%s\nselected_topology=bridge_loopback_publication\n' \
  "$internal_result" "$bridge_result" > "$evidence_dir/network-comparison.txt"
[[ "$bridge_result" == 0 ]] || { echo 'Required loopback bridge PostgreSQL TLS path did not pass; evidence recorded with allowlisted probe statuses.' >&2; exit 1; }
