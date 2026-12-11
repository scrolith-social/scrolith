# Candidate-only PostgreSQL 17 metadata inspector. Build, scan and run by
# immutable digest; never publish this image through the production workflow.
FROM alpine:3.24.4@sha256:0f49f331d9212aff11b932863be4eb01cdf962969aa86dab7d1ee21ac6f5f52b

ARG POSTGRESQL17_CLIENT_VERSION=17.12-r0
ARG CA_CERTIFICATES_BUNDLE_VERSION=20261020-r0
ARG ZLIB_RUNTIME_VERSION=1.4-r0

RUN set -eux; \
    openssl_version='3.5.10-r0'; \
    openssl_repository='https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64'; \
    busybox_version='1.37.0-r32'; \
    busybox_sha512='4879e4e5da49448fb75283dbc78cae3b02457ed66d662c1be86da322f6059288496d0f7ee8f04b2c6cea2a821e7cbd2f748c68b77b9049856134997daf1ff203'; \
    busybox_binsh_sha512='2b01d3e21109d73ac5ddb718ca6cbb7a1c92f82128e09db711b63ca076ca374cebdd2dd38881198d61ba13bce7612f4ecbd25e050bbeffe5fd9005465a18e6f6'; \
    ssl_client_sha512='00bc11c55e69c16c7bcf2738ac3d69b6f0c65ff70b898e8ce2bcdc6aad0705dfe5342290729d66e896295d55a4bfc0cfb31bd5ecc979a9a23654b95efa5a941f'; \
    libcrypto3_sha512='120bf59132e9c31a55bb04ca520621d1a521f3f3936aaa5ccece9de4ed43b7e71326db91b2e5b4cc359e9486b7a526ae0b56bb9971c210ca0371de8ac7f78e17'; \
    libssl3_sha512='aaabf6a796c42ebe151492b1ac122a839cddb44b5c499bdaaebbb6e9ab11ad744ad43559cd3be9b8ff57c0a97328819447253b16e1cc7e1f6e7473a24533d616'; \
    test "$(apk --print-arch)" = x86_64; \
    apk add --no-cache "ca-certificates-bundle=${CA_CERTIFICATES_BUNDLE_VERSION}"; \
    apk_dir="$(mktemp -d)"; \
    trap 'rm -rf "$apk_dir"' EXIT; \
    for package in libcrypto3 libssl3 busybox busybox-binsh ssl_client; do \
      case "$package" in libcrypto3|libssl3) version="$openssl_version" ;; *) version="$busybox_version" ;; esac; \
      wget -O "$apk_dir/$package.apk" "$openssl_repository/$package-$version.apk"; \
    done; \
    printf '%s  %s\n' "$libcrypto3_sha512" "$apk_dir/libcrypto3.apk" | sha512sum -c -; \
    printf '%s  %s\n' "$libssl3_sha512" "$apk_dir/libssl3.apk" | sha512sum -c -; \
    printf '%s  %s\n' "$busybox_sha512" "$apk_dir/busybox.apk" | sha512sum -c -; \
    printf '%s  %s\n' "$busybox_binsh_sha512" "$apk_dir/busybox-binsh.apk" | sha512sum -c -; \
    printf '%s  %s\n' "$ssl_client_sha512" "$apk_dir/ssl_client.apk" | sha512sum -c -; \
    apk add --no-cache \
      "postgresql17-client=${POSTGRESQL17_CLIENT_VERSION}" \
      "$apk_dir/libcrypto3.apk" "$apk_dir/libssl3.apk" \
      "$apk_dir/busybox.apk" "$apk_dir/busybox-binsh.apk" \
      "$apk_dir/ssl_client.apk" "zlib=${ZLIB_RUNTIME_VERSION}"; \
    test -x /usr/libexec/postgresql17/psql; \
    psql --version | grep -F "${POSTGRESQL17_CLIENT_VERSION%-r*}"; \
    test -r /etc/ssl/certs/ca-certificates.crt; \
    assert_apk_version() { \
      awk -v package="$1" -v version="$2" ' \
        /^P:/ { installed_package = substr($0, 3) } \
        /^V:/ { installed_version = substr($0, 3) } \
        /^$/ { if (installed_package == package && installed_version == version) matches++; installed_package = ""; installed_version = "" } \
        END { if (installed_package == package && installed_version == version) matches++; exit matches == 1 ? 0 : 1 }' \
        /lib/apk/db/installed; \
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
    for tool in /usr/libexec/postgresql17/*; do [ "${tool##*/}" = psql ] || rm -f "$tool"; done; \
    for tool in clusterdb createdb createuser dropdb dropuser pg_amcheck pg_basebackup pg_dump pg_dumpall pg_isready pg_receivewal pg_recvlogical pg_restore pg_verifybackup pgbench reindexdb vacuumdb; do rm -f "/usr/bin/$tool"; done; \
    rm -f /usr/bin/pg_versions; \
    test -x /usr/libexec/postgresql17/psql; \
    test -L /usr/bin/psql; \
    test "$(id -u scrolith-inspector)" = 10001

WORKDIR /opt/scrolith
COPY deploy/postgres/kyc-candidate-inspector/inspect.sql /opt/scrolith/inspect.sql
COPY deploy/postgres/kyc-candidate-inspector/run-inspector.sh /opt/scrolith/run-inspector.sh
RUN chmod 0555 /opt/scrolith/run-inspector.sh && test -r /opt/scrolith/inspect.sql

USER 10001:10001
ENV HOME=/nonexistent
ENTRYPOINT ["/bin/sh", "/opt/scrolith/run-inspector.sh"]
