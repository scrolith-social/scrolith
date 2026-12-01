# Minimal PostgreSQL 17 client-only runner. Pin the official Alpine linux/amd64
# child manifest and the directly installed client and CA-bundle versions.
# OpenSSL runtime libraries use versioned official APKs with SHA-512 pins and are
# installed from local files so a mutable APKINDEX cannot select a mismatched pair.
# Alpine v3.24 remains supported through 2028-06-01.
FROM alpine:3.24.4@sha256:0f49f331d9212aff11b932863be4eb01cdf962969aa86dab7d1ee21ac6f5f52b

ARG POSTGRESQL17_CLIENT_VERSION=17.12-r0
ARG CA_CERTIFICATES_BUNDLE_VERSION=20261020-r0
ARG OPENSSL_RUNTIME_VERSION=3.5.9-r2
ARG ZLIB_RUNTIME_VERSION=1.4-r0

LABEL org.opencontainers.image.title="Scrolith production metadata inspector"
LABEL org.opencontainers.image.description="Runs only the checked-in read-only Scrolith PostgreSQL inspection report"

RUN set -eux; \
    fetch_apk() { \
      url="$1"; dest="$2"; attempt=1; \
      while [ "$attempt" -le 5 ]; do \
        if wget -q -T 30 -O "$dest" "$url"; then return 0; fi; \
        rm -f "$dest"; \
        if [ "$attempt" -eq 5 ]; then return 1; fi; \
        sleep "$attempt"; \
        attempt=$((attempt + 1)); \
      done; \
      return 1; \
    }; \
    test "$(apk --print-arch)" = "x86_64"; \
    fetch_apk "https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/libcrypto3-${OPENSSL_RUNTIME_VERSION}.apk" "/tmp/libcrypto3-${OPENSSL_RUNTIME_VERSION}.apk"; \
    fetch_apk "https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/libssl3-${OPENSSL_RUNTIME_VERSION}.apk" "/tmp/libssl3-${OPENSSL_RUNTIME_VERSION}.apk"; \
    echo '7DACD010FE25240D311E7740C3AB9E3E54883F0AD0F7C34AD1414C7B4BFBB48F4D53893F6C8B1FC17D65E3C810452E1E8330594E54B456555A2B95A1EEF6D7A5  /tmp/libcrypto3-3.5.9-r2.apk' | sha512sum -c -; \
    echo '14AA78B6F249A10EE167817B94D38E75C34833AC3AC1AF191BEB7B3B8040B6C6256BA042B2D962461CAB34203DBCF268A8A801C323D70DB228343F1BB4DBE87E  /tmp/libssl3-3.5.9-r2.apk' | sha512sum -c -; \
    apk add --no-cache \
      "postgresql17-client=${POSTGRESQL17_CLIENT_VERSION}" \
      "ca-certificates-bundle=${CA_CERTIFICATES_BUNDLE_VERSION}" \
      "zlib=${ZLIB_RUNTIME_VERSION}"; \
    apk --repositories-file /dev/null add --no-cache \
      "/tmp/libcrypto3-${OPENSSL_RUNTIME_VERSION}.apk" \
      "/tmp/libssl3-${OPENSSL_RUNTIME_VERSION}.apk"; \
    test -x /usr/libexec/postgresql17/psql; \
    psql --version | grep -F "${POSTGRESQL17_CLIENT_VERSION%-r*}"; \
    test -r /etc/ssl/certs/ca-certificates.crt; \
    apk info -e postgresql17-client >/dev/null; \
    apk info -e ca-certificates-bundle >/dev/null; \
    apk list -I | grep -F "libcrypto3-${OPENSSL_RUNTIME_VERSION} "; \
    apk list -I | grep -F "libssl3-${OPENSSL_RUNTIME_VERSION} "; \
    if apk info -e postgresql17 >/dev/null 2>&1; then exit 1; fi; \
    test ! -e /usr/libexec/postgresql17/postgres; \
    rm -f "/tmp/libcrypto3-${OPENSSL_RUNTIME_VERSION}.apk" "/tmp/libssl3-${OPENSSL_RUNTIME_VERSION}.apk"; \
    addgroup -S -g 10001 scrolith-inspector; \
    adduser -S -D -H -u 10001 -G scrolith-inspector -h /nonexistent scrolith-inspector; \
    for client_tool in /usr/libexec/postgresql17/*; do \
      [ "${client_tool##*/}" = psql ] || rm -f "$client_tool"; \
    done; \
    for client_tool in clusterdb createdb createuser dropdb dropuser pg_amcheck \
      pg_basebackup pg_dump pg_dumpall pg_isready pg_receivewal pg_recvlogical \
      pg_restore pg_verifybackup pgbench reindexdb vacuumdb; do \
      rm -f "/usr/bin/${client_tool}"; \
    done; \
    rm -f /usr/bin/pg_versions; \
    test -x /usr/libexec/postgresql17/psql; \
    test -L /usr/bin/psql; \
    psql --version | grep -F "${POSTGRESQL17_CLIENT_VERSION%-r*}"

WORKDIR /opt/scrolith
COPY deploy/postgres/scrolith-production-user-language-preferences-inspect.sql /opt/scrolith/inspect.sql
COPY deploy/postgres/run-production-inspector.sh /opt/scrolith/run-inspector.sh

USER 10001:10001
RUN set -eu; \
    test "$(id -u)" = 10001; \
    test -r /etc/ssl/certs/ca-certificates.crt; \
    test -w /tmp; \
    psql --version | grep -F "${POSTGRESQL17_CLIENT_VERSION%-r*}"; \
    ! command -v postgres >/dev/null 2>&1; \
    ! command -v pg_dump >/dev/null 2>&1

ENTRYPOINT ["/bin/sh", "/opt/scrolith/run-inspector.sh"]
