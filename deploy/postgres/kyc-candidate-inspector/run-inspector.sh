#!/bin/sh
set -eu
umask 077

# Candidate-only runner. The password is supplied only through a private,
# read-only libpq passfile; it is never an argument or environment value.
[ "${PGHOST:-}" = 'scrolithkycpg179sea27.postgres.database.azure.com' ] || exit 78
[ "${PGPORT:-}" = '5432' ] || exit 78
[ "${PGDATABASE:-}" = 'scrolith_kyc_acceptance_test' ] || exit 78
[ "${PGUSER:-}" = 'scrolith_kyc_acceptance_inspector_login' ] || exit 78
[ "${PGSSLMODE:-}" = 'verify-full' ] || exit 78
[ "${PGSSLROOTCERT:-}" = '/run/secrets/postgres-ca.pem' ] || exit 78
[ -r "$PGSSLROOTCERT" ] || exit 78
[ "${PGPASSFILE:-}" = '/run/secrets/inspector.pgpass' ] || exit 78
[ -f "$PGPASSFILE" ] && [ ! -L "$PGPASSFILE" ] && [ -r "$PGPASSFILE" ] || exit 78
[ "$(stat -c '%a' "$PGPASSFILE" 2>/dev/null)" = '600' ] || exit 78
[ "$(stat -c '%u' "$PGPASSFILE" 2>/dev/null)" = "$(id -u)" ] || exit 78
[ -z "${PGPASSWORD+x}" ] || exit 78

export PGCONNECT_TIMEOUT=5
export PGAPPNAME=scrolith-kyc-candidate-inspector
unset PGHOSTADDR PGSERVICE PGSERVICEFILE PGOPTIONS PGTARGETSESSIONATTRS
unset PGPASSWORD

# Buffer output so only a complete successful report reaches stdout. psql
# errors and partial output are discarded; the exit status remains observable.
report_file="$(mktemp /tmp/kyc-inspector-report.XXXXXX)"
trap 'rm -f "$report_file"' EXIT HUP INT TERM
if timeout -k 5 45 psql -X -q -w -v ON_ERROR_STOP=1 \
    -v "expected_server_fqdn=$PGHOST" \
    --file=/opt/scrolith/inspect.sql >"$report_file" 2>/dev/null; then
  cat "$report_file"
else
  status=$?
  exit "$status"
fi
