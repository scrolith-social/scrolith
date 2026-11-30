#!/bin/sh
set -eu
umask 077

# Interactive operator helper for the reviewed, guarded language-preference
# ACL procedure. This is not the Prisma migrator image or an automatic job.
# It accepts only one action, the fixed production target, and the fixed SQL
# source revision. Never enable shell tracing around this script.

source_commit='c3f5a072b26dc404b7003f652e2ee28075c8aabd'
policy_commit='7a331e133e0a560652ca77c0d9975d4cbf3bef0e'
postgres_host='psql-scrolith-prod-sea-2026.postgres.database.azure.com'
database='scrolith'
db_user='scrolith_migrator'
ca_bundle='/etc/ssl/certs/ca-certificates.crt'
raw_base="https://raw.githubusercontent.com/scrolith-social/scrolith/$source_commit/deploy/postgres"

case "${1:-}" in
  apply) sql_entry='scrolith-production-user-language-preferences-apply.sql' ;;
  rollback) sql_entry='scrolith-production-user-language-preferences-rollback.sql' ;;
  *) printf '%s\n' 'Usage: sh run-production-language-preferences-change.sh {apply|rollback}' >&2; exit 64 ;;
esac
[ "$#" -eq 1 ] || { printf '%s\n' 'Only one operation argument is accepted.' >&2; exit 64; }

[ -x /usr/libexec/postgresql17/psql ] || command -v psql >/dev/null 2>&1 || {
  printf '%s\n' 'PostgreSQL client is unavailable; stopped.' >&2
  exit 69
}
[ -r "$ca_bundle" ] || { printf '%s\n' 'Approved CA bundle is unavailable; stopped.' >&2; exit 78; }
command -v awk >/dev/null 2>&1 || { printf '%s\n' 'AWK is unavailable; stopped.' >&2; exit 69; }
command -v sha256sum >/dev/null 2>&1 || { printf '%s\n' 'SHA-256 verifier is unavailable; stopped.' >&2; exit 69; }
[ -t 0 ] && [ -t 2 ] || { printf '%s\n' 'A private interactive terminal is required; stopped.' >&2; exit 78; }

work_dir="$(mktemp -d /tmp/scrolith-language-grant.XXXXXX)"
pgpass_file=''
tty_state="$(stty -g)"
restore_terminal() { stty "$tty_state" >/dev/null 2>&1 || true; }
cleanup() {
  restore_terminal
  if [ -n "$pgpass_file" ]; then rm -f "$pgpass_file"; fi
  rm -rf "$work_dir"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

fetch_source() {
  source_name=$1
  source_path="$work_dir/$source_name"
  if command -v busybox >/dev/null 2>&1; then
    busybox wget -q -O "$source_path" "$raw_base/$source_name"
  elif command -v wget >/dev/null 2>&1; then
    wget -q -O "$source_path" "$raw_base/$source_name"
  elif command -v curl >/dev/null 2>&1; then
    curl --fail --location --silent --show-error "$raw_base/$source_name" --output "$source_path"
  else
    printf '%s\n' 'No HTTPS downloader is available; stopped.' >&2
    return 69
  fi
}

verify_hash() {
  expected=$1
  source_name=$2
  actual="$(sha256sum "$work_dir/$source_name" | awk '{print $1}')"
  [ "$actual" = "$expected" ] || {
    printf 'Source hash mismatch for %s; stopped.\n' "$source_name" >&2
    return 78
  }
}

fetch_source scrolith-production-target-guard.sql
fetch_source scrolith-production-user-language-preferences-preflight.sql
fetch_source scrolith-production-user-language-preferences-apply.sql
fetch_source scrolith-production-user-language-preferences-rollback.sql
verify_hash d5c8182ab7ab00c45829df0e0f528f65060ed70f168a99ed3980036cdad76ef2 scrolith-production-target-guard.sql
verify_hash 19d104f63c13792f95d9043ec1acf5582d34ec67ef1b2e4c1c2f15a9318f42de scrolith-production-user-language-preferences-preflight.sql
verify_hash e40c6174c716ee0f4ad853bc9b1e75c59ff0604dbef0438b7be6cec4cf8b9c9c scrolith-production-user-language-preferences-apply.sql
verify_hash 0c11f297b895acf9ba377fe3a4e322cff96a8833a4598848ee9f522705f1f722 scrolith-production-user-language-preferences-rollback.sql

printf '%s\n' 'Enter the versioned Key Vault DATABASE_URL value (input hidden). Do not paste it into a command.' >&2
stty -echo
database_url=''
if ! IFS= read -r database_url; then
  restore_terminal
  printf '%s\n' 'No connection value received; stopped.' >&2
  exit 78
fi
restore_terminal
printf '\n' >&2

pgpass_file="$(mktemp "$work_dir/pgpass.XXXXXX")"
chmod 600 "$pgpass_file"
if ! printf '%s\n' "$database_url" | LC_ALL=C awk -f "$(dirname "$0")/production-migrator-url-to-pgpass.awk" >"$pgpass_file"; then
  database_url=''
  printf '%s\n' 'Connection value was rejected; no database connection was attempted.' >&2
  exit 78
fi
database_url=''
[ -s "$pgpass_file" ] || { printf '%s\n' 'Credential file was not created; stopped.' >&2; exit 78; }

unset DATABASE_URL PGPASSWORD PGHOST PGHOSTADDR PGPORT PGDATABASE PGUSER PGSSLMODE PGSSLROOTCERT PGSSLCERT PGSSLKEY PGPASSFILE PGSERVICE PGSERVICEFILE PGOPTIONS PGTARGETSESSIONATTRS PGGSSENCMODE PGCHANNELBINDING
export PGPASSFILE="$pgpass_file"
export PGHOST="$postgres_host"
export PGPORT='5432'
export PGDATABASE="$database"
export PGUSER="$db_user"
export PGSSLMODE='verify-full'
export PGSSLROOTCERT="$ca_bundle"
export PGCONNECT_TIMEOUT='10'
export PGAPPNAME='scrolith-production-user-language-preferences-change'

printf 'Running guarded %s procedure against the fixed production target.\n' "$1" >&2
psql -X -w -v ON_ERROR_STOP=1 \
  -v SCROLITH_PRODUCTION_CHANGE_APPROVED=true \
  -v expected_server_fqdn="$postgres_host" \
  -v expected_source_commit="$source_commit" \
  -v expected_policy_source_commit="$policy_commit" \
  -f "$work_dir/$sql_entry"
