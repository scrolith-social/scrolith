# Official ClamAV 1.4.7 linux/amd64 manifest digest. The immutable upstream
# image is based on Alpine 3.24.4 and supplies brotli-libs 1.2.1-r0. Its image
# config has one functional HEALTHCHECK (CMD-SHELL clamdcheck.sh), which pings
# clamd on localhost:3310 after the signature-database startup delay. Keep that
# inherited check; defining another HEALTHCHECK would replace it and caused the
# duplicate-healthcheck finding in the prior derived image.
FROM clamav/clamav:1.4.7@sha256:854da67394465b68afb26408a33110cadfaa92c0e35615846d8b8ffe7a66630d

# Pin updated Alpine v3.24 x86_64 APK archives by SHA-512 and verify their
# official Alpine signatures through the trusted keyring inherited from the
# digest-pinned base. An empty repository list prevents mutable APKINDEX
# resolution; the digest pins the base-provided brotli-libs 1.2.1-r0 package.
USER root
RUN set -eux; \
    test "$(apk --print-arch)" = "x86_64"; \
    wget -q -T 30 -O /tmp/busybox-1.37.0-r32.apk https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/busybox-1.37.0-r32.apk; \
    wget -q -T 30 -O /tmp/busybox-binsh-1.37.0-r32.apk https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/busybox-binsh-1.37.0-r32.apk; \
    wget -q -T 30 -O /tmp/ssl_client-1.37.0-r32.apk https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/ssl_client-1.37.0-r32.apk; \
    wget -q -T 30 -O /tmp/libssl3-3.5.10-r0.apk https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/libssl3-3.5.10-r0.apk; \
    wget -q -T 30 -O /tmp/libcrypto3-3.5.10-r0.apk https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/libcrypto3-3.5.10-r0.apk; \
    echo '4879E4E5DA49448FB75283DBC78CAE3B02457ED66D662C1BE86DA322F6059288496D0F7EE8F04B2C6CEA2A821E7CBD2F748C68B77B9049856134997DAF1FF203  /tmp/busybox-1.37.0-r32.apk' | sha512sum -c -; \
    echo '2B01D3E21109D73AC5DDB718CA6CBB7A1C92F82128E09DB711B63CA076CA374CEBDD2DD38881198D61BA13BCE7612F4ECBD25E050BBEFFE5FD9005465A18E6F6  /tmp/busybox-binsh-1.37.0-r32.apk' | sha512sum -c -; \
    echo '00BC11C55E69C16C7BCF2738AC3D69B6F0C65FF70B898E8CE2BCDC6AAD0705DFE5342290729D66E896295D55A4BFC0CFB31BD5ECC979A9A23654B95EFA5A941F  /tmp/ssl_client-1.37.0-r32.apk' | sha512sum -c -; \
    echo 'AAABF6A796C42EBE151492B1AC122A839CDDB44B5C499BDAAEBBB6E9AB11AD744AD43559CD3BE9B8FF57C0A97328819447253B16E1CC7E1F6E7473A24533D616  /tmp/libssl3-3.5.10-r0.apk' | sha512sum -c -; \
    echo '120BF59132E9C31A55BB04CA520621D1A521F3F3936AAA5CCECE9DE4ED43B7E71326DB91B2E5B4CC359E9486B7A526AE0B56BB9971C210CA0371DE8AC7F78E17  /tmp/libcrypto3-3.5.10-r0.apk' | sha512sum -c -; \
    apk --repositories-file /dev/null add --no-cache \
      /tmp/busybox-1.37.0-r32.apk /tmp/busybox-binsh-1.37.0-r32.apk \
      /tmp/ssl_client-1.37.0-r32.apk /tmp/libssl3-3.5.10-r0.apk \
      /tmp/libcrypto3-3.5.10-r0.apk; \
    apk list -I | grep -F 'brotli-libs-1.2.1-r0 '; \
    apk list -I | grep -F 'busybox-1.37.0-r32 '; \
    apk list -I | grep -F 'busybox-binsh-1.37.0-r32 '; \
    apk list -I | grep -F 'ssl_client-1.37.0-r32 '; \
    apk list -I | grep -F 'libssl3-3.5.10-r0 '; \
    apk list -I | grep -F 'libcrypto3-3.5.10-r0 '; \
    rm -f /tmp/busybox-1.37.0-r32.apk /tmp/busybox-binsh-1.37.0-r32.apk \
      /tmp/ssl_client-1.37.0-r32.apk /tmp/libssl3-3.5.10-r0.apk \
      /tmp/libcrypto3-3.5.10-r0.apk

# The upstream health check uses the ClamD protocol on localhost:3310. This
# private TCP listener keeps the existing scanner endpoint; no duplicate check
# is declared in this derived Dockerfile.
RUN cp /etc/clamav/clamd.conf /etc/clamav/clamd-tcp.conf \
    && printf '\nTCPSocket 3310\nTCPAddr 0.0.0.0\n' >> /etc/clamav/clamd-tcp.conf

USER clamav

ENTRYPOINT ["/bin/sh", "-c"]
CMD ["freshclam --stdout || true; exec clamd --foreground --config-file=/etc/clamav/clamd-tcp.conf"]
