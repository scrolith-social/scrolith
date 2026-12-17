# Use the official Redis 7.4.12 linux/amd64 image only as a binary source.
# The clean runtime stage below does not inherit its OS image layers or history.
ARG REDIS_SOURCE_IMAGE=redis:7.4.12-alpine3.22@sha256:e4ee3e03ce8f75471f40937a7c6b2b0e500390b6812fcdf5cb32c01295ded446
FROM --platform=linux/amd64 ${REDIS_SOURCE_IMAGE} AS redis-source

# Official Alpine v3.24.4 linux/amd64 base manifest, pinned by digest.
FROM --platform=linux/amd64 alpine:3.24.4@sha256:0f49f331d9212aff11b932863be4eb01cdf962969aa86dab7d1ee21ac6f5f52b AS runtime

# Install the fixed official Alpine v3.24 APK archives by exact version and
# SHA-512. apk verifies the package signatures against keys in the pinned base.
# An empty repository list prevents mutable index resolution.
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
  fetch_apk https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/libgcc-15.2.0-r5.apk /tmp/libgcc-15.2.0-r5.apk; \
  fetch_apk https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/zlib-1.4-r0.apk /tmp/zlib-1.4-r0.apk; \
  fetch_apk https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/libssl3-3.5.10-r0.apk /tmp/libssl3-3.5.10-r0.apk; \
  fetch_apk https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/libcrypto3-3.5.10-r0.apk /tmp/libcrypto3-3.5.10-r0.apk; \
  fetch_apk https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/busybox-1.37.0-r32.apk /tmp/busybox-1.37.0-r32.apk; \
  fetch_apk https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/busybox-binsh-1.37.0-r32.apk /tmp/busybox-binsh-1.37.0-r32.apk; \
  fetch_apk https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/ssl_client-1.37.0-r32.apk /tmp/ssl_client-1.37.0-r32.apk; \
  echo '95D8EAB89B9BE812BE4FEA93AE9FA7498FE8DB0D551AED2318B10EB05B9DE1FC407568D6E545E93DEC5012032CDDCD0A8DC9D95CF5113BD0519E409BC9E17993  /tmp/libgcc-15.2.0-r5.apk' | sha512sum -c -; \
  echo '34F0FEE4793044C61680139BDAF635D425E25FF3A363FD3B516FE43882A35AC2361C881257748870CE9DF08B5A1352932106C73295DE097D830C6DD0A45D7F59  /tmp/zlib-1.4-r0.apk' | sha512sum -c -; \
  echo 'AAABF6A796C42EBE151492B1AC122A839CDDB44B5C499BDAAEBBB6E9AB11AD744AD43559CD3BE9B8FF57C0A97328819447253B16E1CC7E1F6E7473A24533D616  /tmp/libssl3-3.5.10-r0.apk' | sha512sum -c -; \
  echo '120BF59132E9C31A55BB04CA520621D1A521F3F3936AAA5CCECE9DE4ED43B7E71326DB91B2E5B4CC359E9486B7A526AE0B56BB9971C210CA0371DE8AC7F78E17  /tmp/libcrypto3-3.5.10-r0.apk' | sha512sum -c -; \
  echo '4879E4E5DA49448FB75283DBC78CAE3B02457ED66D662C1BE86DA322F6059288496D0F7EE8F04B2C6CEA2A821E7CBD2F748C68B77B9049856134997DAF1FF203  /tmp/busybox-1.37.0-r32.apk' | sha512sum -c -; \
  echo '2B01D3E21109D73AC5DDB718CA6CBB7A1C92F82128E09DB711B63CA076CA374CEBDD2DD38881198D61BA13BCE7612F4ECBD25E050BBEFFE5FD9005465A18E6F6  /tmp/busybox-binsh-1.37.0-r32.apk' | sha512sum -c -; \
  echo '00BC11C55E69C16C7BCF2738AC3D69B6F0C65FF70B898E8CE2BCDC6AAD0705DFE5342290729D66E896295D55A4BFC0CFB31BD5ECC979A9A23654B95EFA5A941F  /tmp/ssl_client-1.37.0-r32.apk' | sha512sum -c -; \
  apk --repositories-file /dev/null add --no-cache \
    /tmp/libgcc-15.2.0-r5.apk /tmp/zlib-1.4-r0.apk \
    /tmp/libssl3-3.5.10-r0.apk /tmp/libcrypto3-3.5.10-r0.apk \
    /tmp/busybox-1.37.0-r32.apk /tmp/busybox-binsh-1.37.0-r32.apk \
    /tmp/ssl_client-1.37.0-r32.apk; \
  apk list -I | grep -F 'libgcc-15.2.0-r5 '; \
  apk list -I | grep -F 'zlib-1.4-r0 '; \
  apk list -I | grep -F 'libssl3-3.5.10-r0 '; \
  apk list -I | grep -F 'libcrypto3-3.5.10-r0 '; \
  apk list -I | grep -F 'busybox-1.37.0-r32 '; \
  apk list -I | grep -F 'busybox-binsh-1.37.0-r32 '; \
  apk list -I | grep -F 'ssl_client-1.37.0-r32 '; \
  rm -f /tmp/libgcc-15.2.0-r5.apk /tmp/zlib-1.4-r0.apk \
    /tmp/libssl3-3.5.10-r0.apk /tmp/libcrypto3-3.5.10-r0.apk \
    /tmp/busybox-1.37.0-r32.apk /tmp/busybox-binsh-1.37.0-r32.apk \
    /tmp/ssl_client-1.37.0-r32.apk

COPY --from=redis-source /usr/local/bin/redis-server /usr/local/bin/redis-server
COPY --from=redis-source /usr/local/bin/redis-cli /usr/local/bin/redis-cli
COPY --from=redis-source /usr/local/lib/ /usr/local/lib/

RUN addgroup -S -g 1000 redis \
  && adduser -S -u 999 -G redis redis \
  && mkdir -p /data \
  && chown 999:1000 /data \
  && redis-server --version | grep -F '7.4.12' \
  && redis-cli --version | grep -F '7.4.12'

ENV REDIS_VERSION=7.4.12
WORKDIR /data
VOLUME ["/data"]
USER 999:1000
EXPOSE 6379
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["redis-cli", "--raw", "-h", "127.0.0.1", "PING"]
CMD ["redis-server"]
