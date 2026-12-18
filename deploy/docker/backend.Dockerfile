# Node 22 on Alpine 3.24; amd64 immutable builder/runtime manifest digest.
FROM node:22-alpine3.24@sha256:947e5454e08bfe0b8ddda604915ad76275276c774f47da90d0137252c793a778 AS node-base
# Alpine v3.24/main secdb records OpenSSL 3.5.10-r0 as fixing the
# CVE-2026-84785/84786/107494/120666/121482 findings, and BusyBox 1.37.0-r35
# as the fixed version reported for CVE-2026-124747, CVE-2026-38755, and CVE-2025-60876. Install those exact official APK archives. Their SHA-512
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
  fetch_apk https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/libssl3-3.5.10-r0.apk /tmp/libssl3-3.5.10-r0.apk; \
  fetch_apk https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/libcrypto3-3.5.10-r0.apk /tmp/libcrypto3-3.5.10-r0.apk; \
  fetch_apk https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/busybox-1.37.0-r35.apk /tmp/busybox-1.37.0-r35.apk; \
  fetch_apk https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/busybox-binsh-1.37.0-r35.apk /tmp/busybox-binsh-1.37.0-r35.apk; \
  fetch_apk https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/ssl_client-1.37.0-r35.apk /tmp/ssl_client-1.37.0-r35.apk; \
  echo '34F0FEE4793044C61680139BDAF635D425E25FF3A363FD3B516FE43882A35AC2361C881257748870CE9DF08B5A1352932106C73295DE097D830C6DD0A45D7F59  /tmp/zlib-1.4-r0.apk' | sha512sum -c -; \
  echo 'AAABF6A796C42EBE151492B1AC122A839CDDB44B5C499BDAAEBBB6E9AB11AD744AD43559CD3BE9B8FF57C0A97328819447253B16E1CC7E1F6E7473A24533D616  /tmp/libssl3-3.5.10-r0.apk' | sha512sum -c -; \
  echo '120BF59132E9C31A55BB04CA520621D1A521F3F3936AAA5CCECE9DE4ED43B7E71326DB91B2E5B4CC359E9486B7A526AE0B56BB9971C210CA0371DE8AC7F78E17  /tmp/libcrypto3-3.5.10-r0.apk' | sha512sum -c -; \
  echo 'DF847EDCCC5161E004E9253EE97D001AB8E8B5C41436CBB6DE997F6B85BC091A624328E01A6B5B85176D1A77187AA7FF67F4E4565B5357C805CD57ACE5413FEA  /tmp/busybox-1.37.0-r35.apk' | sha512sum -c -; \
  echo '5F07A57E45EDBCBF7DD59C6430189E43F10952965BE10122187E9F5230192569750AC815BF0459F1F677FA64655D0CA00202977923FA64B207DA9BC94CA32CBC  /tmp/busybox-binsh-1.37.0-r35.apk' | sha512sum -c -; \
  echo '40BAA2D935B9E6BE083E14D1D7F42FEE55F5FD618C3852272CA8DA049E6CA4D5693DFFFE9231D01B7DCF4083327FE8A1D0C1BDBE1118976E65974DBFFB3B4705  /tmp/ssl_client-1.37.0-r35.apk' | sha512sum -c -; \
  apk --repositories-file /dev/null add --no-cache \
    /tmp/zlib-1.4-r0.apk /tmp/libssl3-3.5.10-r0.apk /tmp/libcrypto3-3.5.10-r0.apk \
    /tmp/busybox-1.37.0-r35.apk /tmp/busybox-binsh-1.37.0-r35.apk /tmp/ssl_client-1.37.0-r35.apk; \
  apk list -I | grep -F 'zlib-1.4-r0 '; \
  apk list -I | grep -F 'libssl3-3.5.10-r0 '; \
  apk list -I | grep -F 'libcrypto3-3.5.10-r0 '; \
  apk list -I | grep -F 'busybox-1.37.0-r35 '; \
  apk list -I | grep -F 'busybox-binsh-1.37.0-r35 '; \
  apk list -I | grep -F 'ssl_client-1.37.0-r35 '; \
  rm -f /tmp/zlib-1.4-r0.apk /tmp/libssl3-3.5.10-r0.apk /tmp/libcrypto3-3.5.10-r0.apk \
    /tmp/busybox-1.37.0-r35.apk /tmp/busybox-binsh-1.37.0-r35.apk /tmp/ssl_client-1.37.0-r35.apk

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

FROM node-base AS migrator
WORKDIR /app/geezle-backend/migrator
COPY geezle-backend/deploy/migrator/package*.json ./
ENV NPM_CONFIG_REGISTRY=https://registry.npmjs.org
ENV NPM_CONFIG_REPLACE_REGISTRY_HOST=always
RUN npm ci --no-audit --no-fund --replace-registry-host=always \
  --fetch-retries=5 --fetch-retry-mintimeout=20000 --fetch-retry-maxtimeout=120000 \
  && npm cache clean --force \
  && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx /root/.npm
COPY geezle-backend/prisma ./prisma
COPY geezle-backend/prisma.config.ts ./prisma.config.ts
RUN addgroup -S migrator \
  && adduser -S -G migrator migrator \
  && chown -R migrator:migrator /app/geezle-backend/migrator
ENV NODE_ENV=production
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
