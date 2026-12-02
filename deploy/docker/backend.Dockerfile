# Node 22 on Alpine 3.24; amd64 immutable builder/runtime manifest digest.
FROM node:22-alpine3.24@sha256:947e5454e08bfe0b8ddda604915ad76275276c774f47da90d0137252c793a778 AS node-base
# Alpine v3.24/main secdb records OpenSSL 3.5.9-r2 as fixing
# CVE-2026-124709/CVE-2026-107493 and BusyBox 1.37.0-r32 as fixing
# CVE-2026-140044. Install those exact official APK archives. Their SHA-512
# values are pinned below; apk verifies Alpine signatures using keys shipped
# in the digest-pinned base image. The empty repository list prevents mutable
# APKINDEX resolution.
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
  fetch_apk https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/zlib-1.4-r0.apk /tmp/zlib-1.4-r0.apk; \
  fetch_apk https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/libssl3-3.5.9-r2.apk /tmp/libssl3-3.5.9-r2.apk; \
  fetch_apk https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/libcrypto3-3.5.9-r2.apk /tmp/libcrypto3-3.5.9-r2.apk; \
  fetch_apk https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/busybox-1.37.0-r32.apk /tmp/busybox-1.37.0-r32.apk; \
  fetch_apk https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/busybox-binsh-1.37.0-r32.apk /tmp/busybox-binsh-1.37.0-r32.apk; \
  fetch_apk https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/ssl_client-1.37.0-r32.apk /tmp/ssl_client-1.37.0-r32.apk; \
  echo '34F0FEE4793044C61680139BDAF635D425E25FF3A363FD3B516FE43882A35AC2361C881257748870CE9DF08B5A1352932106C73295DE097D830C6DD0A45D7F59  /tmp/zlib-1.4-r0.apk' | sha512sum -c -; \
  echo '14AA78B6F249A10EE167817B94D38E75C34833AC3AC1AF191BEB7B3B8040B6C6256BA042B2D962461CAB34203DBCF268A8A801C323D70DB228343F1BB4DBE87E  /tmp/libssl3-3.5.9-r2.apk' | sha512sum -c -; \
  echo '7DACD010FE25240D311E7740C3AB9E3E54883F0AD0F7C34AD1414C7B4BFBB48F4D53893F6C8B1FC17D65E3C810452E1E8330594E54B456555A2B95A1EEF6D7A5  /tmp/libcrypto3-3.5.9-r2.apk' | sha512sum -c -; \
  echo '4879E4E5DA49448FB75283DBC78CAE3B02457ED66D662C1BE86DA322F6059288496D0F7EE8F04B2C6CEA2A821E7CBD2F748C68B77B9049856134997DAF1FF203  /tmp/busybox-1.37.0-r32.apk' | sha512sum -c -; \
  echo '2B01D3E21109D73AC5DDB718CA6CBB7A1C92F82128E09DB711B63CA076CA374CEBDD2DD38881198D61BA13BCE7612F4ECBD25E050BBEFFE5FD9005465A18E6F6  /tmp/busybox-binsh-1.37.0-r32.apk' | sha512sum -c -; \
  echo '00BC11C55E69C16C7BCF2738AC3D69B6F0C65FF70B898E8CE2BCDC6AAD0705DFE5342290729D66E896295D55A4BFC0CFB31BD5ECC979A9A23654B95EFA5A941F  /tmp/ssl_client-1.37.0-r32.apk' | sha512sum -c -; \
  apk --repositories-file /dev/null add --no-cache \
    /tmp/zlib-1.4-r0.apk /tmp/libssl3-3.5.9-r2.apk /tmp/libcrypto3-3.5.9-r2.apk \
    /tmp/busybox-1.37.0-r32.apk /tmp/busybox-binsh-1.37.0-r32.apk /tmp/ssl_client-1.37.0-r32.apk; \
  apk list -I | grep -F 'zlib-1.4-r0 '; \
  apk list -I | grep -F 'libssl3-3.5.9-r2 '; \
  apk list -I | grep -F 'libcrypto3-3.5.9-r2 '; \
  apk list -I | grep -F 'busybox-1.37.0-r32 '; \
  apk list -I | grep -F 'busybox-binsh-1.37.0-r32 '; \
  apk list -I | grep -F 'ssl_client-1.37.0-r32 '; \
  rm -f /tmp/zlib-1.4-r0.apk /tmp/libssl3-3.5.9-r2.apk /tmp/libcrypto3-3.5.9-r2.apk \
    /tmp/busybox-1.37.0-r32.apk /tmp/busybox-binsh-1.37.0-r32.apk /tmp/ssl_client-1.37.0-r32.apk

FROM node-base AS builder
WORKDIR /app/geezle-backend
COPY geezle-backend/package*.json ./
ENV NPM_CONFIG_REGISTRY=https://registry.npmjs.org
ENV NPM_CONFIG_REPLACE_REGISTRY_HOST=always
RUN npm ci --include=dev --no-audit --no-fund --replace-registry-host=always \
  --fetch-retries=5 --fetch-retry-mintimeout=20000 --fetch-retry-maxtimeout=120000 \
  && npm cache clean --force
COPY geezle-backend/src ./src
COPY geezle-backend/prisma ./prisma
COPY geezle-backend/prisma.config.ts ./
COPY geezle-backend/scripts ./scripts
COPY geezle-backend/tsconfig*.json ./
RUN DATABASE_URL=postgresql://127.0.0.1:5432/prisma_build \
  SHADOW_DATABASE_URL=postgresql://127.0.0.1:5432/prisma_build_shadow \
  npm run prisma:generate
RUN npm run build:prod
RUN find dist -type f -name '*.map' -delete

FROM builder AS migrator
ENV NODE_ENV=production
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx /root/.npm
RUN addgroup -S migrator \
  && adduser -S -G migrator migrator
USER migrator
CMD ["./node_modules/.bin/prisma", "migrate", "deploy"]

FROM node-base AS runtime
WORKDIR /app/geezle-backend
COPY geezle-backend/package*.json ./
ENV NPM_CONFIG_REGISTRY=https://registry.npmjs.org
ENV NPM_CONFIG_REPLACE_REGISTRY_HOST=always
RUN npm ci --omit=dev --no-audit --no-fund --replace-registry-host=always \
  --fetch-retries=5 --fetch-retry-mintimeout=20000 --fetch-retry-maxtimeout=120000 \
  && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx /root/.npm \
    node_modules/prisma node_modules/@prisma/dev node_modules/@prisma/config \
    node_modules/@prisma/studio-core node_modules/@visx node_modules/mysql2 \
    node_modules/deepmerge-ts node_modules/typescript
COPY --from=builder /app/geezle-backend/dist ./dist
COPY --from=builder /app/geezle-backend/node_modules/.prisma ./node_modules/.prisma
RUN addgroup -S appgroup \
  && adduser -S -G appgroup appuser \
  && mkdir -p uploads \
  && chown appuser:appgroup uploads
ENV NODE_ENV=production
USER appuser
EXPOSE 5000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||5000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "dist/server.js"]
