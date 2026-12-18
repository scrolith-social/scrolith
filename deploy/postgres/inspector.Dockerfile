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
    busybox_version='1.37.0-r35'; \
    busybox_sha512='df847edccc5161e004e9253ee97d001ab8e8b5c41436cbb6de997f6b85bc091a624328e01a6b5b85176d1a77187aa7ff67f4e4565b5357c805cd57ace5413fea'; \
    busybox_binsh_sha512='5f07a57e45edbcbf7dd59c6430189e43f10952965be10122187e9f5230192569750ac815bf0459f1f677fa64655d0ca00202977923fa64b207da9bc94ca32cbc'; \
    ssl_client_sha512='40baa2d935b9e6be083e14d1d7f42fee55f5fd618c3852272ca8da049e6ca4d5693dfffe9231d01b7dcf4083327fe8a1d0c1bdbe1118976e65974dbffb3b4705'; \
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
