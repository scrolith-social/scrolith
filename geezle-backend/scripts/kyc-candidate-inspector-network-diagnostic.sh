#!/usr/bin/env bash
set -uo pipefail
set +x
umask 077

# Credential-free comparison of an internal Docker bridge and a user-defined
# bridge with loopback-only host publication. Both cases use the same pinned
# PostgreSQL image, certificate, TLS configuration, and bounded probes.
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
containers=()
networks=()
cleanup_failed=0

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

run_safe_command() {
  local mode=$1 category=$2 error_file rc failure_class
  shift 2
  error_file="$private_tmp/${mode}-${category}.stderr"
  : > "$error_file"
  chmod 600 "$error_file"
  if timeout 10s "$@" >/dev/null 2>"$error_file"; then
    rm -f -- "$error_file"
    printf '%s_%s=0\n' "$mode" "$category" >> "$evidence_dir/probes.txt"
    return 0
  else
    rc=$?
    failure_class=$(classify_safe_command_failure "$error_file")
    rm -f -- "$error_file"
    printf '%s_%s=1\n%s_%s_exit=%s\n%s_%s_class=%s\n' \
      "$mode" "$category" "$mode" "$category" "$rc" "$mode" "$category" "$failure_class" >> "$evidence_dir/probes.txt"
    return 1
  fi
}

record_server_settings() {
  local mode=$1 phase=$2 container=$3 expected_ssl=$4 settings listen port ssl cert key rc=0
  if settings=$(timeout 10s docker exec --user postgres "$container" psql -X -A -t -q -v ON_ERROR_STOP=1 -d postgres \
      -c "SELECT current_setting('listen_addresses') || '|' || current_setting('port') || '|' || current_setting('ssl') || '|' || current_setting('ssl_cert_file') || '|' || current_setting('ssl_key_file')" 2>/dev/null); then
    printf '%s\n' "$settings" > "$evidence_dir/${mode}-${phase}-server-settings.txt"
    IFS='|' read -r listen port ssl cert key <<< "$settings"
    [[ "$listen" == '*' && "$port" == 5432 && "$ssl" == "$expected_ssl" && "$cert" == server.crt && "$key" == server.key ]] || rc=1
  else
    printf 'unavailable\n' > "$evidence_dir/${mode}-${phase}-server-settings.txt"
    rc=1
  fi
  printf '%s_server_settings_%s=%s\n' "$mode" "$phase" "$rc" >> "$evidence_dir/probes.txt"
}

record_data_volume() {
  local mode=$1 container=$2 phase=$3 mount_info type name file
  file="$private_tmp/${container}.data-volume"
  if mount_info=$(timeout 10s docker inspect --format '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Type}}|{{.Name}}{{"\n"}}{{end}}{{end}}' "$container" 2>/dev/null); then
    printf '%s' "$mount_info" > "$file"
  else
    mount_info=''
  fi
  mapfile -t mounts < "$file" 2>/dev/null || mounts=()
  type=''; name=''
  if [[ ${#mounts[@]} -eq 1 ]]; then IFS='|' read -r type name <<< "${mounts[0]}"; fi
  [[ "$type" == volume && "$name" =~ ^[0-9a-f]{64}$ ]] || name=invalid
  printf '%s_data_volume_%s=%s\n' "$mode" "$phase" "$([[ "$name" != invalid ]] && echo valid || echo invalid)" >> "$evidence_dir/probes.txt"
  printf '%s|%s\n' "$type" "$name"
}

capture_metadata() {
  local mode=$1 container=$2 network=$3 phase=$4
  docker inspect --format '{"id":"{{.Id}}","name":"{{.Name}}","labels":{{json .Config.Labels}},"status":"{{.State.Status}}","running":{{.State.Running}},"startedAt":"{{.State.StartedAt}}","restartCount":{{.RestartCount}},"portBindings":{{json .HostConfig.PortBindings}},"publishedPorts":{{json .NetworkSettings.Ports}},"mounts":"{{range .Mounts}}{{.Type}}@{{.Destination}}={{.Name}};{{end}}","networks":"{{range $name, $item := .NetworkSettings.Networks}}{{$name}};{{end}}"}' "$container" > "$evidence_dir/${mode}-${phase}-container.json" 2>/dev/null || printf '{"inspection":"unavailable"}\n' > "$evidence_dir/${mode}-${phase}-container.json"
  docker network inspect --format '{"id":"{{.Id}}","name":"{{.Name}}","driver":"{{.Driver}}","internal":{{.Internal}},"subnets":"{{range .IPAM.Config}}{{.Subnet}};{{end}}"}' "$network" > "$evidence_dir/${mode}-network.json" 2>/dev/null || printf '{"inspection":"unavailable"}\n' > "$evidence_dir/${mode}-network.json"
  docker inspect --format '{{json .NetworkSettings.Ports}}' "$container" > "$evidence_dir/${mode}-${phase}-published-ports.json" 2>/dev/null || printf 'unavailable\n' > "$evidence_dir/${mode}-${phase}-published-ports.json"
  docker inspect --format '{{json .HostConfig.PortBindings}}' "$container" > "$evidence_dir/${mode}-${phase}-requested-port-bindings.json" 2>/dev/null || printf 'unavailable\n' > "$evidence_dir/${mode}-${phase}-requested-port-bindings.json"
  docker port "$container" 5432/tcp > "$evidence_dir/${mode}-${phase}-docker-port.txt" 2>/dev/null || :
}

cleanup() {
  local original_status=$? container network labels volume_file volume_name mount_info expected_mount removed
  local containers_removed=true networks_removed=true
  local -a expected_mounts actual_mounts
  trap - EXIT
  set +e
  if ! docker info >/dev/null 2>&1; then
    printf 'cleanup_verification=docker_unavailable\ncontainers_removed=unknown\nnetworks_removed=unknown\n' >> "$evidence_dir/cleanup.txt"
    exit 1
  fi
  for container in "${containers[@]}"; do
    volume_file="$private_tmp/${container}.data-volume"
    if docker container inspect "$container" >/dev/null 2>&1; then
      labels=$(docker inspect --format '{{index .Config.Labels "com.scrolith.task"}}|{{index .Config.Labels "com.scrolith.workflow-run"}}|{{index .Config.Labels "com.scrolith.workflow-attempt"}}' "$container" 2>/dev/null)
      if [[ "$labels" != "kyc-candidate-inspector-network-diagnostic|$run_id|$attempt" ]]; then
        echo 'Refusing cleanup of a container without the exact task ownership labels.' >&2
        cleanup_failed=1
        continue
      fi
      mount_info=$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Type}}|{{.Name}}{{"\n"}}{{end}}{{end}}' "$container" 2>/dev/null)
      if [[ -f "$volume_file" ]]; then
        mapfile -t expected_mounts < "$volume_file"
        expected_mount=${expected_mounts[0]:-}
      else
        expected_mount=''
      fi
      mapfile -t actual_mounts <<< "$mount_info"
      if [[ ${#actual_mounts[@]} -ne 1 || "${actual_mounts[0]}" != "$expected_mount" || ! "$expected_mount" =~ ^volume\|[0-9a-f]{64}$ ]]; then
        echo 'Refusing to delete an unexpected PostgreSQL data volume.' >&2
        cleanup_failed=1
        continue
      fi
      docker rm --force "$container" >/dev/null 2>&1 || cleanup_failed=1
      if docker container inspect "$container" >/dev/null 2>&1; then
        cleanup_failed=1
        continue
      fi
      if [[ "$expected_mount" =~ ^volume\|([0-9a-f]{64})$ ]]; then
        volume_name=${BASH_REMATCH[1]}
        removed=true
        if docker volume inspect "$volume_name" >/dev/null 2>&1; then
          docker volume rm "$volume_name" >/dev/null 2>&1 || removed=false
        fi
        if docker volume inspect "$volume_name" >/dev/null 2>&1; then removed=false; fi
        [[ "$removed" == true ]] || cleanup_failed=1
        printf '%s_anonymous_volume_removed=%s\n' "${container#scrolith-pg-netdiag-}" "$removed" >> "$evidence_dir/cleanup.txt"
      fi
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
  for container in "${containers[@]}"; do
    if docker container ls --all --quiet --filter "name=^/${container}$" | grep -q .; then containers_removed=false; fi
  done
  for network in "${networks[@]}"; do
    if docker network ls --quiet --filter "name=^${network}$" | grep -q .; then networks_removed=false; fi
  done
  [[ "$containers_removed" == true ]] || cleanup_failed=1
  [[ "$networks_removed" == true ]] || cleanup_failed=1
  printf 'containers_removed=%s\nnetworks_removed=%s\n' "$containers_removed" "$networks_removed" >> "$evidence_dir/cleanup.txt"
  rm -f -- "$private_tmp/test-ca.key" "$private_tmp/test-ca.crt" "$private_tmp/server.key" "$private_tmp/server.crt" \
    "$private_tmp/server.csr" "$private_tmp/server.ext" "$private_tmp/test-ca.srl" \
    "$private_tmp/cert-public-key.sha256" "$private_tmp/key-public-key.sha256" \
    "$private_tmp"/*.stderr "$private_tmp"/*.data-volume \
    "$private_tmp"/*.postmaster-before "$private_tmp"/*.postmaster-after \
    "$private_tmp"/*.container-before "$private_tmp"/*.container-after
  if find "$private_tmp" -mindepth 1 -maxdepth 1 -print -quit | grep -q .; then
    echo 'Task temporary directory has unexpected files; refusing recursive cleanup.' >&2
    cleanup_failed=1
  else
    rmdir -- "$private_tmp" || cleanup_failed=1
  fi
  [[ $cleanup_failed -eq 0 ]] || original_status=1
  exit "$original_status"
}
trap cleanup EXIT

openssl req -x509 -newkey rsa:2048 -nodes -keyout "$private_tmp/test-ca.key" -out "$private_tmp/test-ca.crt" -days 1 \
  -subj '/CN=Scrolith disposable PostgreSQL test CA' -addext 'basicConstraints=critical,CA:TRUE,pathlen:0' \
  -addext 'keyUsage=critical,keyCertSign,cRLSign' >/dev/null 2>&1 || { echo 'Disposable test CA generation failed.' >&2; exit 1; }
openssl req -new -newkey rsa:2048 -nodes -keyout "$private_tmp/server.key" -out "$private_tmp/server.csr" -subj '/CN=localhost' >/dev/null 2>&1 || { echo 'Disposable server key generation failed.' >&2; exit 1; }
cat > "$private_tmp/server.ext" <<'EOF'
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=DNS:localhost,IP:127.0.0.1
EOF
openssl x509 -req -in "$private_tmp/server.csr" -CA "$private_tmp/test-ca.crt" -CAkey "$private_tmp/test-ca.key" \
  -CAcreateserial -days 1 -extfile "$private_tmp/server.ext" -out "$private_tmp/server.crt" >/dev/null 2>&1 || { echo 'Disposable server certificate signing failed.' >&2; exit 1; }
chmod 600 "$private_tmp/test-ca.key" "$private_tmp/server.key"
chmod 644 "$private_tmp/test-ca.crt" "$private_tmp/server.crt"

probe_topology() {
  local mode=$1 port=$2 network container internal_expected=false health=false status i data_mount type data_volume_name
  network="scrolith-pg-netdiag-${mode}-${run_id}-${attempt}"
  container="scrolith-pg-netdiag-${mode}-${run_id}-${attempt}"
  [[ "$mode" == internal ]] && internal_expected=true
  local extra=()
  [[ "$mode" == internal ]] && extra+=(--internal)
  networks+=("$network")
  containers+=("$container")
  if ! docker network create "${extra[@]}" --label com.scrolith.task=kyc-candidate-inspector-network-diagnostic \
      --label "com.scrolith.workflow-run=$run_id" --label "com.scrolith.workflow-attempt=$attempt" "$network" \
      > "$evidence_dir/${mode}-network-id.txt" 2>/dev/null; then
    printf '%s_network_create=1\n' "$mode" >> "$evidence_dir/probes.txt"
    return 1
  fi
  printf '%s_network_create=0\n' "$mode" >> "$evidence_dir/probes.txt"
  if ! docker run --detach --name "$container" --label com.scrolith.task=kyc-candidate-inspector-network-diagnostic \
      --label "com.scrolith.workflow-run=$run_id" --label "com.scrolith.workflow-attempt=$attempt" \
      --network "$network" --publish "127.0.0.1:${port}:5432" \
      --env POSTGRES_USER=postgres --env POSTGRES_DB=postgres --env POSTGRES_HOST_AUTH_METHOD=trust \
      --health-cmd='pg_isready -U postgres -d postgres -t 2' --health-interval=2s --health-timeout=3s --health-retries=30 \
      "$image" > "$evidence_dir/${mode}-container-id.txt" 2>/dev/null; then
    printf '%s_container_create=1\n' "$mode" >> "$evidence_dir/probes.txt"
    return 1
  fi
  printf '%s_container_create=0\n' "$mode" >> "$evidence_dir/probes.txt"
  data_mount=$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Type}}|{{.Name}}{{"\n"}}{{end}}{{end}}' "$container" 2>/dev/null)
  mapfile -t data_mounts <<< "$data_mount"
  if [[ ${#data_mounts[@]} -ne 1 ]]; then
    printf '%s_data_volume_identity=1\n' "$mode" >> "$evidence_dir/probes.txt"
    return 1
  fi
  IFS='|' read -r type data_volume_name <<< "${data_mounts[0]}"
  if [[ "$type" != volume || ! "$data_volume_name" =~ ^[0-9a-f]{64}$ ]]; then
    printf '%s_data_volume_identity=1\n' "$mode" >> "$evidence_dir/probes.txt"
    return 1
  fi
  printf '%s_data_volume_identity=0\n' "$mode" >> "$evidence_dir/probes.txt"
  printf '%s\n' "${data_mounts[0]}" > "$private_tmp/${container}.data-volume"
  for i in $(seq 1 60); do
    status=$(docker inspect --format '{{.State.Health.Status}}' "$container" 2>/dev/null || true)
    if [[ "$status" == healthy ]]; then health=true; break; fi
    sleep 2
  done
  printf '%s_container_healthy=%s\n' "$mode" "$([[ "$health" == true ]] && echo 0 || echo 1)" >> "$evidence_dir/probes.txt"
  record_expected "${mode}_container_running_before_tls" true docker inspect --format '{{.State.Running}}' "$container"
  record_expected "${mode}_postgres_process_before_tls" postgres docker exec "$container" sh -c 'cat /proc/1/comm'
  record_probe "${mode}_postgres_unix_socket_before_tls" docker exec "$container" pg_isready -U postgres -d postgres -t 3
  record_probe "${mode}_postgres_internal_ipv4_before_tls" docker exec "$container" pg_isready -h 127.0.0.1 -p 5432 -U postgres -d postgres -t 3
  record_expected "${mode}_network_driver_before_tls" bridge docker network inspect --format '{{.Driver}}' "$network"
  record_expected "${mode}_network_internal_before_tls" "$internal_expected" docker network inspect --format '{{.Internal}}' "$network"
  record_expected "${mode}_container_network_before_tls" "$network" docker inspect --format '{{range $name, $item := .NetworkSettings.Networks}}{{$name}}{{end}}' "$container"
  record_expected "${mode}_loopback_host_binding_requested_before_tls" "127.0.0.1:$port" docker inspect --format '{{with index .HostConfig.PortBindings "5432/tcp"}}{{(index . 0).HostIp}}:{{(index . 0).HostPort}}{{end}}' "$container"
  record_probe "${mode}_host_tcp_before_tls" bash -c "exec 3<>/dev/tcp/127.0.0.1/$port"
  record_probe "${mode}_host_protocol_before_tls" pg_isready -h 127.0.0.1 -p "$port" -U postgres -d postgres -t 3
  record_expected "${mode}_docker_port_before_tls" "127.0.0.1:$port" docker port "$container" 5432/tcp
  record_expected "${mode}_data_volume_type_before_tls" volume docker inspect --format '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Type}}{{end}}{{end}}' "$container"
  record_expected "${mode}_data_volume_id_before_tls" "$data_volume_name" docker volume inspect --format '{{.Name}}' "$data_volume_name"
  record_server_settings "$mode" before-tls "$container" off
  docker exec --user postgres "$container" psql -X -A -t -q -v ON_ERROR_STOP=1 -d postgres \
    -c "SELECT setting || '|' || source FROM pg_settings WHERE name='ssl'" > "$evidence_dir/${mode}-ssl-before-tls.txt" 2>/dev/null || printf 'unavailable\n' > "$evidence_dir/${mode}-ssl-before-tls.txt"
  capture_metadata "$mode" "$container" "$network" before-tls
  printf '%s\n' "$(docker inspect --format '{{json .NetworkSettings.Ports}}' "$container" 2>/dev/null || echo unavailable)" > "$evidence_dir/${mode}-published-ports-before-tls.json"
  [[ "$health" == true ]] || return 1

  docker exec --interactive --user postgres "$container" sh -c 'umask 022; cat > /var/lib/postgresql/data/server.crt' < "$private_tmp/server.crt" 2>/dev/null || { printf '%s_certificate_copy=1\n' "$mode" >> "$evidence_dir/probes.txt"; return 1; }
  docker exec --interactive --user postgres "$container" sh -c 'umask 077; cat > /var/lib/postgresql/data/server.key' < "$private_tmp/server.key" 2>/dev/null || { printf '%s_private_key_copy=1\n' "$mode" >> "$evidence_dir/probes.txt"; return 1; }
  timeout 10s docker exec --user postgres "$container" stat -c '%U:%G:%a' /var/lib/postgresql/data/server.crt /var/lib/postgresql/data/server.key > "$evidence_dir/${mode}-tls-file-ownership.txt" 2>/dev/null || return 1
  printf 'postgres:postgres:644\npostgres:postgres:600\n' | diff - "$evidence_dir/${mode}-tls-file-ownership.txt" >/dev/null || return 1
  openssl x509 -in "$private_tmp/server.crt" -noout -dates -ext subjectAltName -ext extendedKeyUsage > "$evidence_dir/${mode}-certificate-identity.txt" 2>/dev/null || :
  run_safe_command "$mode" certificate_hostname openssl x509 -in "$private_tmp/server.crt" -noout -checkhost localhost
  run_safe_command "$mode" certificate_ip openssl x509 -in "$private_tmp/server.crt" -noout -checkip 127.0.0.1
  run_safe_command "$mode" certificate_trust openssl verify -CAfile "$private_tmp/test-ca.crt" "$private_tmp/server.crt"
  run_safe_command "$mode" pg_hba_tls_rule docker exec --user root "$container" \
    sed -i '1i hostssl all scrolith_kyc_acceptance_inspector_login 0.0.0.0/0 scram-sha-256' \
    /var/lib/postgresql/data/pg_hba.conf || return 1
  run_safe_command "$mode" set_ssl docker exec --user postgres "$container" \
    psql -X -v ON_ERROR_STOP=1 -d postgres -c "ALTER SYSTEM SET ssl='on'" || return 1
  run_safe_command "$mode" set_ssl_cert_file docker exec --user postgres "$container" \
    psql -X -v ON_ERROR_STOP=1 -d postgres -c "ALTER SYSTEM SET ssl_cert_file='server.crt'" || return 1
  run_safe_command "$mode" set_ssl_key_file docker exec --user postgres "$container" \
    psql -X -v ON_ERROR_STOP=1 -d postgres -c "ALTER SYSTEM SET ssl_key_file='server.key'" || return 1
  record_expected "${mode}_ssl_configuration_applied" t docker exec --user postgres "$container" psql -X -A -t -q -v ON_ERROR_STOP=1 -d postgres \
    -c "SELECT count(*)=3 AND bool_and(applied) AND bool_and(error IS NULL) AND bool_and(CASE name WHEN 'ssl' THEN setting='on' WHEN 'ssl_cert_file' THEN setting='server.crt' WHEN 'ssl_key_file' THEN setting='server.key' ELSE false END) FROM pg_file_settings WHERE name IN ('ssl', 'ssl_cert_file', 'ssl_key_file')"
  docker exec --user postgres "$container" psql -X -A -t -q -v ON_ERROR_STOP=1 -d postgres \
    -c "SELECT pg_postmaster_start_time()" > "$private_tmp/${container}.postmaster-before" 2>/dev/null || return 1
  docker inspect --format '{{.State.StartedAt}}' "$container" > "$private_tmp/${container}.container-before" 2>/dev/null || return 1
  timeout 20s docker restart "$container" >/dev/null 2>&1 || { printf '%s_tls_restart=1\n' "$mode" >> "$evidence_dir/probes.txt"; return 1; }
  health=false
  for i in $(seq 1 45); do
    status=$(docker inspect --format '{{.State.Health.Status}}' "$container" 2>/dev/null || true)
    if [[ "$status" == healthy ]]; then health=true; break; fi
    sleep 2
  done
  printf '%s_container_healthy_after_tls=%s\n' "$mode" "$([[ "$health" == true ]] && echo 0 || echo 1)" >> "$evidence_dir/probes.txt"
  docker exec --user postgres "$container" psql -X -A -t -q -v ON_ERROR_STOP=1 -d postgres \
    -c "SELECT pg_postmaster_start_time()" > "$private_tmp/${container}.postmaster-after" 2>/dev/null || return 1
  docker inspect --format '{{.State.StartedAt}}' "$container" > "$private_tmp/${container}.container-after" 2>/dev/null || return 1
  if cmp -s "$private_tmp/${container}.container-before" "$private_tmp/${container}.container-after" ||
     cmp -s "$private_tmp/${container}.postmaster-before" "$private_tmp/${container}.postmaster-after"; then
    printf '%s_process_restart_proven=1\n' "$mode" >> "$evidence_dir/probes.txt"
  else
    printf '%s_process_restart_proven=0\n' "$mode" >> "$evidence_dir/probes.txt"
  fi
  record_probe "${mode}_postgres_unix_socket_after_tls" docker exec "$container" pg_isready -U postgres -d postgres -t 3
  record_probe "${mode}_postgres_internal_ipv4_after_tls" docker exec "$container" pg_isready -h 127.0.0.1 -p 5432 -U postgres -d postgres -t 3
  record_probe "${mode}_host_tcp_after_tls" bash -c "exec 3<>/dev/tcp/127.0.0.1/$port"
  record_probe "${mode}_host_protocol_after_tls" pg_isready -h 127.0.0.1 -p "$port" -U postgres -d postgres -t 3
  record_expected "${mode}_docker_port_after_tls" "127.0.0.1:$port" docker port "$container" 5432/tcp
  record_expected "${mode}_data_volume_id_after_tls" "$data_volume_name" docker inspect --format '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Name}}{{end}}{{end}}' "$container"
  record_server_settings "$mode" after-tls "$container" on
  if output=$(timeout 10s psql "host=localhost hostaddr=127.0.0.1 port=$port dbname=postgres user=postgres sslmode=verify-full sslrootcert=$private_tmp/test-ca.crt" \
       --no-psqlrc --set=ON_ERROR_STOP=1 --no-align --tuples-only \
       --command="SELECT CASE WHEN ssl THEN 'TLS_VERIFY_FULL=true' ELSE 'TLS_VERIFY_FULL=false' END FROM pg_stat_ssl WHERE pid=pg_backend_pid()" 2>/dev/null) && [[ "$output" == TLS_VERIFY_FULL=true ]]; then
    printf 'TLS_VERIFY_FULL=true\n' > "$evidence_dir/${mode}-tls-query.txt"
    printf '%s_tls_verify_full_query=0\n' "$mode" >> "$evidence_dir/probes.txt"
  else
    : > "$evidence_dir/${mode}-tls-query.txt"
    printf '%s_tls_verify_full_query=1\n' "$mode" >> "$evidence_dir/probes.txt"
  fi
  capture_metadata "$mode" "$container" "$network" after-tls
  if [[ "$mode" == bridge ]]; then
    for required_probe in \
      bridge_container_healthy=0 bridge_container_running_before_tls=0 bridge_postgres_process_before_tls=0 \
      bridge_postgres_unix_socket_before_tls=0 bridge_postgres_internal_ipv4_before_tls=0 \
      bridge_network_driver_before_tls=0 bridge_network_internal_before_tls=0 bridge_container_network_before_tls=0 \
      bridge_loopback_host_binding_requested_before_tls=0 bridge_host_tcp_before_tls=0 bridge_host_protocol_before_tls=0 \
      bridge_docker_port_before_tls=0 bridge_data_volume_type_before_tls=0 bridge_data_volume_id_before_tls=0 \
      bridge_server_settings_before-tls=0 bridge_certificate_hostname=0 bridge_certificate_ip=0 bridge_certificate_trust=0 \
      bridge_ssl_configuration_applied=0 bridge_container_healthy_after_tls=0 bridge_process_restart_proven=0 \
      bridge_postgres_unix_socket_after_tls=0 bridge_postgres_internal_ipv4_after_tls=0 bridge_host_tcp_after_tls=0 \
      bridge_host_protocol_after_tls=0 bridge_docker_port_after_tls=0 bridge_data_volume_id_after_tls=0 \
      bridge_server_settings_after-tls=0 bridge_tls_verify_full_query=0; do
      grep -qx "$required_probe" "$evidence_dir/probes.txt" || return 1
    done
  fi
  return 0
}

: > "$evidence_dir/probes.txt"
internal_result=0
bridge_result=0
probe_topology internal 55432 || internal_result=$?
probe_topology bridge 55433 || bridge_result=$?
printf 'comparison=internal_and_bridge_tested\ninternal_network_create_or_setup_exit=%s\nbridge_required_path_exit=%s\nselected_topology=bridge_loopback_publication\n' \
  "$internal_result" "$bridge_result" > "$evidence_dir/network-comparison.txt"
for label in internal_container_healthy internal_postgres_unix_socket_before_tls internal_postgres_internal_ipv4_before_tls \
  internal_host_tcp_before_tls internal_host_protocol_before_tls internal_host_tcp_after_tls internal_host_protocol_after_tls \
  internal_tls_verify_full_query bridge_host_tcp_before_tls bridge_host_protocol_before_tls bridge_host_tcp_after_tls \
  bridge_host_protocol_after_tls bridge_tls_verify_full_query; do
  value=$(awk -F= -v key="$label" '$1==key {print $2; exit}' "$evidence_dir/probes.txt")
  printf '%s=%s\n' "$label" "${value:-not_recorded}" >> "$evidence_dir/network-comparison.txt"
done
first_failed_probe() {
  local label value
  for label in "$@"; do
    value=$(awk -F= -v key="$label" '$1 == key { print $2; exit }' "$evidence_dir/probes.txt")
    if [[ -z "$value" ]]; then
      printf '%s_not_recorded\n' "$label"
      return
    fi
    if [[ "$value" != 0 ]]; then
      printf '%s\n' "$label"
      return
    fi
  done
  printf 'none\n'
}
for mode in internal bridge; do
  pre_tls_first=$(first_failed_probe \
    "${mode}_network_create" "${mode}_container_create" "${mode}_data_volume_identity" \
    "${mode}_container_healthy" "${mode}_container_running_before_tls" "${mode}_postgres_process_before_tls" \
    "${mode}_postgres_unix_socket_before_tls" "${mode}_postgres_internal_ipv4_before_tls" \
    "${mode}_network_driver_before_tls" "${mode}_network_internal_before_tls" "${mode}_container_network_before_tls" \
    "${mode}_loopback_host_port_binding_requested_before_tls" "${mode}_host_tcp_before_tls" \
    "${mode}_host_protocol_before_tls" "${mode}_docker_port_before_tls" \
    "${mode}_data_volume_type_before_tls" "${mode}_data_volume_id_before_tls" "${mode}_server_settings_before-tls" \
    "${mode}_certificate_hostname" "${mode}_certificate_ip" "${mode}_certificate_trust")
  post_tls_first=$(first_failed_probe \
    "${mode}_pg_hba_tls_rule" "${mode}_set_ssl" "${mode}_set_ssl_cert_file" \
    "${mode}_set_ssl_key_file" "${mode}_ssl_configuration_applied" \
    "${mode}_container_healthy_after_tls" "${mode}_process_restart_proven" \
    "${mode}_postgres_unix_socket_after_tls" "${mode}_postgres_internal_ipv4_after_tls" \
    "${mode}_host_tcp_after_tls" "${mode}_host_protocol_after_tls" \
    "${mode}_docker_port_after_tls" "${mode}_data_volume_id_after_tls" \
    "${mode}_server_settings_after-tls" "${mode}_tls_verify_full_query")
  printf '%s_first_failed_layer_before_tls=%s\n%s_first_failed_layer_after_tls=%s\n' \
    "$mode" "$pre_tls_first" "$mode" "$post_tls_first" >> "$evidence_dir/network-comparison.txt"
done
[[ "$bridge_result" == 0 ]] || { echo 'Required loopback bridge PostgreSQL TLS path did not pass; per-layer probe statuses are retained.' >&2; exit 1; }
