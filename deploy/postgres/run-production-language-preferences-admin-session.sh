#!/bin/sh
set -eu
umask 077

# Interactive administrator helper for the temporary scrolith_migrator
# LOGIN/NOLOGIN transition. It never accepts a password or connection URL as
# an argument or environment value; psql prompts privately with -W.
# Never enable shell tracing around this script.

source_commit='c3f5a072b26dc404b7003f652e2ee28075c8aabd'
policy_commit='7a331e133e0a560652ca77c0d9975d4cbf3bef0e'
postgres_host='psql-scrolith-prod-sea-2026.postgres.database.azure.com'
database='scrolith'
admin_user='scrolith_bootstrap'
ca_bundle='/etc/ssl/certs/ca-certificates.crt'

case "${1:-}" in
  open) sql_entry='scrolith-production-migrator-session-open.sql' ;;
  close) sql_entry='scrolith-production-migrator-session-close.sql' ;;
  *) printf '%s\n' 'Usage: sh run-production-language-preferences-admin-session.sh {open|close}' >&2; exit 64 ;;
esac
[ "$#" -eq 1 ] || { printf '%s\n' 'Only one operation argument is accepted.' >&2; exit 64; }

command -v psql >/dev/null 2>&1 || {
  printf '%s\n' 'PostgreSQL client is unavailable; stopped.' >&2
  exit 69
}
[ -r "$ca_bundle" ] || { printf '%s\n' 'Approved CA bundle is unavailable; stopped.' >&2; exit 78; }
[ -r "$(dirname "$0")/$sql_entry" ] || {
  printf '%s\n' 'Reviewed role-transition SQL is unavailable; stopped.' >&2
  exit 78
}
[ -t 0 ] && [ -t 2 ] || {
  printf '%s\n' 'A private interactive terminal is required; stopped.' >&2
  exit 78
}

unset DATABASE_URL PGPASSWORD PGHOST PGHOSTADDR PGPORT PGDATABASE PGUSER PGSSLMODE PGSSLROOTCERT PGSSLCERT PGSSLKEY PGPASSFILE PGSERVICE PGSERVICEFILE PGOPTIONS PGTARGETSESSIONATTRS PGGSSENCMODE PGCHANNELBINDING
export PGHOST="$postgres_host"
export PGPORT='5432'
export PGDATABASE="$database"
export PGUSER="$admin_user"
export PGSSLMODE='verify-full'
export PGSSLROOTCERT="$ca_bundle"
export PGCONNECT_TIMEOUT='10'
export PGAPPNAME="scrolith-production-migrator-session-$1"
# Prevent a default ~/.pgpass from bypassing the explicit private prompt.
export PGPASSFILE='/dev/null'

printf "Opening the fixed-target administrator connection for %s. Enter the DBA password only at psql's hidden prompt.\n" "$1" >&2
psql -X -W -v ON_ERROR_STOP=1 \
  -v SCROLITH_PRODUCTION_CHANGE_APPROVED=true \
  -v expected_server_fqdn="$postgres_host" \
  -v expected_source_commit="$source_commit" \
  -v expected_policy_source_commit="$policy_commit" \
  -f "$(dirname "$0")/$sql_entry"
