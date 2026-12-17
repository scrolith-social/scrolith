# Minimal PostgreSQL 17 client-only runner. Pin the official Alpine linux/amd64
# child manifest, all installed package versions, and the OpenSSL APK artifacts.
# Alpine v3.24 remains supported through 2028-06-01.
FROM alpine:3.24.4@sha256:0f49f331d9212aff11b932863be4eb01cdf962969aa86dab7d1ee21ac6f5f52b

ARG POSTGRESQL17_CLIENT_VERSION=17.12-r0
ARG CA_CERTIFICATES_BUNDLE_VERSION=20261020-r0
ARG ZLIB_RUNTIME_VERSION=1.4-r0

LABEL org.opencontainers.image.title="Scrolith production metadata inspector"
LABEL org.opencontainers.image.description="Runs only the checked-in read-only Scrolith PostgreSQL inspection report"

# The signed package URLs and their hashes avoid dependence on mirror index timing.
# Local APK installation also verifies Alpine signatures using the pinned base's trusted keyring.
RUN set -eux; \
    openssl_version='3.5.10-r0'; \
    openssl_repository='https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64'; \
    busybox_version='1.37.0-r34'; \
    busybox_sha512='26a8a3e17e45528c1c42c99317f604e44073b1b158c8c921a1d89a50e242079a0c65921b3d072ee293d3699c31acc1c632e808529a1d9be1e91748bc73931d0f'; \
    busybox_binsh_sha512='e9f54a6ecdca0d1f1c9daa4c6de9180d6c3b8b2838938ad28cb17a5a854044ef2dc147614455b1177384bf2935c8cd26bef41b1240582cfdf192643f8efbb1be'; \
    ssl_client_sha512='79dfdc2d06243ddfce41842da2263340da08395b2160a02c155bb5d041941f3d9b0279acff5cf7dc49eb977a18017ca28cff60106748f3ac9b4db5eca2554cf7'; \
    libcrypto3_sha512='120bf59132e9c31a55bb04ca520621d1a521f3f3936aaa5ccece9de4ed43b7e71326db91b2e5b4cc359e9486b7a526ae0b56bb9971c210ca0371de8ac7f78e17'; \
    libssl3_sha512='aaabf6a796c42ebe151492b1ac122a839cddb44b5c499bdaaebbb6e9ab11ad744ad43559cd3be9b8ff57c0a97328819447253b16e1cc7e1f6e7473a24533d616'; \
    test "$(apk --print-arch)" = x86_64; \
    apk add --no-cache "ca-certificates-bundle=${CA_CERTIFICATES_BUNDLE_VERSION}"; \
    openssl_apk_dir="$(mktemp -d)"; \
    trap 'rm -rf "$openssl_apk_dir"' EXIT; \
    wget -O "$openssl_apk_dir/libcrypto3.apk" \
      "${openssl_repository}/libcrypto3-${openssl_version}.apk"; \
    wget -O "$openssl_apk_dir/libssl3.apk" \
      "${openssl_repository}/libssl3-${openssl_version}.apk"; \
    wget -O "$openssl_apk_dir/busybox.apk" \
      "${openssl_repository}/busybox-${busybox_version}.apk"; \
    wget -O "$openssl_apk_dir/busybox-binsh.apk" \
      "${openssl_repository}/busybox-binsh-${busybox_version}.apk"; \
    wget -O "$openssl_apk_dir/ssl_client.apk" \
      "${openssl_repository}/ssl_client-${busybox_version}.apk"; \
    printf '%s  %s\n' "$libcrypto3_sha512" "$openssl_apk_dir/libcrypto3.apk" | sha512sum -c -; \
    printf '%s  %s\n' "$libssl3_sha512" "$openssl_apk_dir/libssl3.apk" | sha512sum -c -; \
    printf '%s  %s\n' "$busybox_sha512" "$openssl_apk_dir/busybox.apk" | sha512sum -c -; \
    printf '%s  %s\n' "$busybox_binsh_sha512" "$openssl_apk_dir/busybox-binsh.apk" | sha512sum -c -; \
    printf '%s  %s\n' "$ssl_client_sha512" "$openssl_apk_dir/ssl_client.apk" | sha512sum -c -; \
    apk add --no-cache \
      "postgresql17-client=${POSTGRESQL17_CLIENT_VERSION}" \
      "$openssl_apk_dir/libcrypto3.apk" \
      "$openssl_apk_dir/libssl3.apk" \
      "$openssl_apk_dir/busybox.apk" \
      "$openssl_apk_dir/busybox-binsh.apk" \
      "$openssl_apk_dir/ssl_client.apk" \
      "zlib=${ZLIB_RUNTIME_VERSION}"; \
    test -x /usr/libexec/postgresql17/psql; \
    psql --version | grep -F "${POSTGRESQL17_CLIENT_VERSION%-r*}"; \
    test -r /etc/ssl/certs/ca-certificates.crt; \
    apk info -e postgresql17-client >/dev/null; \
    apk info -e ca-certificates-bundle >/dev/null; \
    assert_apk_version() { \
      awk -v package="$1" -v version="$2" ' \
        /^P:/ { installed_package = substr($0, 3) } \
        /^V:/ { installed_version = substr($0, 3) } \
        /^$/ { \
          if (installed_package == package && installed_version == version) matches++; \
          installed_package = ""; installed_version = ""; \
        } \
        END { \
          if (installed_package == package && installed_version == version) matches++; \
          exit matches == 1 ? 0 : 1; \
        }' /lib/apk/db/installed; \
    }; \
    assert_apk_version libcrypto3 "$openssl_version"; \
    assert_apk_version libssl3 "$openssl_version"; \
    assert_apk_version busybox "$busybox_version"; \
    assert_apk_version busybox-binsh "$busybox_version"; \
    assert_apk_version ssl_client "$busybox_version"; \
    if apk info -e postgresql17 >/dev/null 2>&1; then exit 1; fi; \
    test ! -e /usr/libexec/postgresql17/postgres; \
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
