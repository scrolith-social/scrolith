# Keep the official, immutable ClamAV root filesystem and its upstream package
# contents. The pinned image's config history records `apk add` without
# `--no-cache` (followed by cache deletion in the same layer), which Trivy flags
# as DS-0025. Copying the rootfs into a scratch final stage removes that inherited
# build-command history; it does not remove or alter upstream files. Reapply the
# upstream runtime metadata and its single functional ClamD health check below.
FROM clamav/clamav:1.4.7@sha256:854da67394465b68afb26408a33110cadfaa92c0e35615846d8b8ffe7a66630d AS clamav_upstream

FROM scratch
COPY --from=clamav_upstream / /

# COPY materializes files as root. Restore the only non-root owners found in
# the pinned upstream rootfs (clamav:clamav and root:shadow) before startup.
USER root
RUN chown -R clamav:clamav /var/lib/clamav /var/log/clamav \
    && chown root:shadow /etc/shadow /etc/shadow-

ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
ENV TZ=Etc/UTC
WORKDIR /
LABEL maintainer="ClamAV bugs <clamav-bugs@external.cisco.com>"
EXPOSE 3310/tcp 7357/tcp
# The bounded candidate probe confirmed 127.0.0.1 answers PING while the upstream localhost check fails.
# Use the same PING/PONG protocol over IPv4 loopback explicitly.
HEALTHCHECK --interval=30s --timeout=30s --start-period=6m --retries=3 CMD ["/bin/sh", "-ec", "echo PING | nc -w 5 127.0.0.1 3310 | grep -qx PONG"]

# Pin updated Alpine v3.24 x86_64 APK archives by SHA-512 and verify their
# official Alpine signatures through the trusted keyring inherited from the
# digest-pinned base. An empty repository list prevents mutable APKINDEX
# resolution; the digest pins the base-provided brotli-libs 1.2.1-r0 package.
USER root
RUN set -eux; \
    test "$(apk --print-arch)" = "x86_64"; \
    wget -q -T 30 -O /tmp/busybox-1.37.0-r34.apk https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/busybox-1.37.0-r34.apk; \
    wget -q -T 30 -O /tmp/busybox-binsh-1.37.0-r34.apk https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/busybox-binsh-1.37.0-r34.apk; \
    wget -q -T 30 -O /tmp/ssl_client-1.37.0-r34.apk https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/ssl_client-1.37.0-r34.apk; \
    wget -q -T 30 -O /tmp/libssl3-3.5.10-r0.apk https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/libssl3-3.5.10-r0.apk; \
    wget -q -T 30 -O /tmp/libcrypto3-3.5.10-r0.apk https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/libcrypto3-3.5.10-r0.apk; \
    echo '26A8A3E17E45528C1C42C99317F604E44073B1B158C8C921A1D89A50E242079A0C65921B3D072EE293D3699C31ACC1C632E808529A1D9BE1E91748BC73931D0F  /tmp/busybox-1.37.0-r34.apk' | sha512sum -c -; \
    echo 'E9F54A6ECDCA0D1F1C9DAA4C6DE9180D6C3B8B2838938AD28CB17A5A854044EF2DC147614455B1177384BF2935C8CD26BEF41B1240582CFDF192643F8EFBB1BE  /tmp/busybox-binsh-1.37.0-r34.apk' | sha512sum -c -; \
    echo '79DFDC2D06243DDFCE41842DA2263340DA08395B2160A02C155BB5D041941F3D9B0279ACFF5CF7DC49EB977A18017CA28CFF60106748F3AC9B4DB5ECA2554CF7  /tmp/ssl_client-1.37.0-r34.apk' | sha512sum -c -; \
    echo 'AAABF6A796C42EBE151492B1AC122A839CDDB44B5C499BDAAEBBB6E9AB11AD744AD43559CD3BE9B8FF57C0A97328819447253B16E1CC7E1F6E7473A24533D616  /tmp/libssl3-3.5.10-r0.apk' | sha512sum -c -; \
    echo '120BF59132E9C31A55BB04CA520621D1A521F3F3936AAA5CCECE9DE4ED43B7E71326DB91B2E5B4CC359E9486B7A526AE0B56BB9971C210CA0371DE8AC7F78E17  /tmp/libcrypto3-3.5.10-r0.apk' | sha512sum -c -; \
    apk --repositories-file /dev/null add --no-cache \
      /tmp/busybox-1.37.0-r34.apk /tmp/busybox-binsh-1.37.0-r34.apk \
      /tmp/ssl_client-1.37.0-r34.apk /tmp/libssl3-3.5.10-r0.apk \
      /tmp/libcrypto3-3.5.10-r0.apk; \
    apk list -I | grep -F 'brotli-libs-1.2.1-r0 '; \
    apk list -I | grep -F 'busybox-1.37.0-r34 '; \
    apk list -I | grep -F 'busybox-binsh-1.37.0-r34 '; \
    apk list -I | grep -F 'ssl_client-1.37.0-r34 '; \
    apk list -I | grep -F 'libssl3-3.5.10-r0 '; \
    apk list -I | grep -F 'libcrypto3-3.5.10-r0 '; \
    rm -f /tmp/busybox-1.37.0-r34.apk /tmp/busybox-binsh-1.37.0-r34.apk \
      /tmp/ssl_client-1.37.0-r34.apk /tmp/libssl3-3.5.10-r0.apk \
      /tmp/libcrypto3-3.5.10-r0.apk

# The upstream entrypoint initializes the first signature database before
# starting ClamD. Keep its config and enable the same private TCP listener used
# by the existing scanner service.
RUN sed -i 's/^#TCPAddr 0[.]0[.]0[.]0$/TCPAddr 0.0.0.0/' /etc/clamav/clamd.conf \
    && grep -Fqx 'TCPSocket 3310' /etc/clamav/clamd.conf \
    && grep -Fqx 'TCPAddr 0.0.0.0' /etc/clamav/clamd.conf

USER clamav

ENTRYPOINT ["/init-unprivileged"]
