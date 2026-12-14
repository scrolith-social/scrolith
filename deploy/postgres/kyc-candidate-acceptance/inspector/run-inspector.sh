#!/bin/sh
set -eu
umask 077

# Fail closed on any target drift. The ACA job is private and uses the
# canonical hostname so libpq verify-full performs certificate-name checks.
[ "${PGHOST:-}" = 'scrolithkycpg179sea27.postgres.database.azure.com' ] || exit 78
[ "${PGPORT:-}" = '5432' ] || exit 78
[ "${PGDATABASE:-}" = 'scrolith_kyc_acceptance_test' ] || exit 78
[ "${PGUSER:-}" = 'scrolith_kyc_acceptance_inspector_login' ] || exit 78
[ "${PGSSLMODE:-}" = 'verify-full' ] || exit 78
[ "${PGSSLROOTCERT:-}" = '/etc/ssl/certs/ca-certificates.crt' ] || exit 78
[ -r "$PGSSLROOTCERT" ] || exit 78
[ -n "${PGPASSWORD:-}" ] || exit 78

# Buffer the report so a partial catalog report is never emitted on failure.
# Never enable tracing, dump environment, print psql stderr, or persist raw
# connection details. ACA job metadata contains only its exit status.
report_file="$(mktemp /tmp/kyc-inspection.XXXXXX)"
trap 'rm -f "$report_file"' EXIT HUP INT TERM
if psql -X -q -w -v ON_ERROR_STOP=1 --file=/opt/scrolith/inspect.sql >"$report_file" 2>/dev/null; then
  cat "$report_file"
else
  result=$?
  exit "$result"
fi
