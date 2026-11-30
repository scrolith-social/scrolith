# Node 22.23.2 Alpine 3.24; amd64 immutable build-stage digest. This matches
# the repository's supported Node 22 range and current frontend toolchain engines.
FROM node:22.23.2-alpine3.24@sha256:b64da1de5a51067ab8e75f0bc8dbd0905d8894baa22261f439a4572f41291e50 AS build

WORKDIR /workspace/geezle

COPY geezle/package*.json ./
ENV NPM_CONFIG_REGISTRY=https://registry.npmjs.org
ENV NPM_CONFIG_REPLACE_REGISTRY_HOST=always
ENV CYPRESS_INSTALL_BINARY=0
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
RUN npm ci --include=dev --no-audit --no-fund --replace-registry-host=always \
  --fetch-retries=5 --fetch-retry-mintimeout=20000 --fetch-retry-maxtimeout=120000

COPY geezle/ ./

ARG VITE_API_URL=https://api.scrolith.com/api
ARG VITE_BACKEND_URL=https://api.scrolith.com
ARG VITE_SCROLITH_ENV=production
ARG VITE_PUBLIC_APP_DOMAIN=scrolith.com
ARG VITE_MESSAGES_TRACE_DEBUG=false
ARG VITE_INSTANT_GRAPH_ENABLED=false

RUN npm run build -- --base=/

# Official Alpine 3.24.4 linux/amd64 manifest digest, verified in Docker
# Library's repo-info. Nginx 1.30.8-r0 is installed from signed Alpine
# v3.24/main x86_64 APKs below; its package source commit is
# fef45c5886183b25b05b2eb14885d6d62040bb29. APK signatures and SHA-512 hashes
# are verified during the build. This avoids inheriting unrelated upstream
# Dockerfile history from the official Nginx image.
# Provenance: https://github.com/docker-library/repo-info/blob/master/repos/alpine/tag-details.md
# https://pkgs.alpinelinux.org/package/v3.24/main/x86_64/nginx
FROM alpine:3.24.4@sha256:0f49f331d9212aff11b932863be4eb01cdf962969aa86dab7d1ee21ac6f5f52b AS runtime

# Pin the official Alpine v3.24 package archives by SHA-512. The fixed-version
# URLs are immutable package artifacts; using an empty APK repository list avoids
# resolving through a mutable APKINDEX. apk still verifies each archive's Alpine
# signing key against the trusted keys shipped in the digest-pinned base image.
# xz-libs supplies liblzma required by the pinned libxml2 runtime package.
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
  fetch_apk https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/nginx-1.30.8-r0.apk /tmp/nginx-1.30.8-r0.apk; \
  fetch_apk https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/pcre2-10.49-r0.apk /tmp/pcre2-10.49-r0.apk; \
  fetch_apk https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/zlib-1.4-r0.apk /tmp/zlib-1.4-r0.apk; \
  fetch_apk https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/libxslt-1.1.43-r4.apk /tmp/libxslt-1.1.43-r4.apk; \
  fetch_apk https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/libxml2-2.13.9-r5.apk /tmp/libxml2-2.13.9-r5.apk; \
  fetch_apk https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/libexpat-2.11.0-r0.apk /tmp/libexpat-2.11.0-r0.apk; \
  fetch_apk https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/xz-libs-5.8.4-r0.apk /tmp/xz-libs-5.8.4-r0.apk; \
  fetch_apk https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/libssl3-3.5.9-r1.apk /tmp/libssl3-3.5.9-r1.apk; \
  fetch_apk https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/libcrypto3-3.5.9-r1.apk /tmp/libcrypto3-3.5.9-r1.apk; \
  echo '2C32E7A8771D468DBB05738779E5DCB992CB46C655F8DB459B509A08DAE9A9FCE942E6321EFE7635E0A43CA1CE9E92C67068E6123C798E8C552F937726DF4949  /tmp/nginx-1.30.8-r0.apk' | sha512sum -c -; \
  echo 'F62D0F11946845D5D1D43FF9A14D1ED69CE5601742CD65783D060ACEBF55999A2813A701C794C47FC25FFA0E03B39481302FD2A20EDB22340E672A9F80795C5A  /tmp/pcre2-10.49-r0.apk' | sha512sum -c -; \
  echo '34F0FEE4793044C61680139BDAF635D425E25FF3A363FD3B516FE43882A35AC2361C881257748870CE9DF08B5A1352932106C73295DE097D830C6DD0A45D7F59  /tmp/zlib-1.4-r0.apk' | sha512sum -c -; \
  echo '682BAF3D62F2CA2DD28C09DE72627E3967BBE9AD13D87CE3B0AF1940BF400F2BF43039B78D422A389C31E497E24C59F71E2B020FC6811D8FAAB7A8D9695C6145  /tmp/libxslt-1.1.43-r4.apk' | sha512sum -c -; \
  echo 'EB934C534299DB9E4A3FA8A113FA52E765C80439834CB1BBF3F54A80222B947E500EA4CA91F419C99633B96B7C27FC97E9D0391AF240D8006DF1C16AA40CFAC1  /tmp/libxml2-2.13.9-r5.apk' | sha512sum -c -; \
  echo 'D1E0C1A05604580CF15C0CB668FE1B8D316053DD63474A2E7CA6D37D6477B65FBA2824AAB814DC67B611754D519A85414850B778CA5E859BB251AFF57E46ED9C  /tmp/libexpat-2.11.0-r0.apk' | sha512sum -c -; \
  echo '1B44037E6C5A974B579F17165A61425E1CA9B8B7B4908E8FE03A3C7F993728C2AD7D2E2BB28EEB9BE6DF94FD7870A7EF00BAC72EA5E176A387EF743A1E0EBC71  /tmp/xz-libs-5.8.4-r0.apk' | sha512sum -c -; \
  echo 'A0B0CC88EC040D18AE8373C240A10132E3D21A7350FAEFC54327D21DC739D17CC773D68D2D0667174B64B2F1A5610AB61DC8B7317D0E0714723D275A41B38636  /tmp/libssl3-3.5.9-r1.apk' | sha512sum -c -; \
  echo '605130CBC99DAB98DE459BDDCAD4DDEC8B1AD963FE438EEA593A28858B4144F90A154E295C08FAD7E176B3D978B2408EF3F327BDF7215790B4F37EB947FCBE3B  /tmp/libcrypto3-3.5.9-r1.apk' | sha512sum -c -; \
  apk --repositories-file /dev/null add --no-cache \
    /tmp/nginx-1.30.8-r0.apk /tmp/pcre2-10.49-r0.apk \
    /tmp/zlib-1.4-r0.apk /tmp/libxslt-1.1.43-r4.apk /tmp/libxml2-2.13.9-r5.apk \
    /tmp/libexpat-2.11.0-r0.apk /tmp/xz-libs-5.8.4-r0.apk \
    /tmp/libssl3-3.5.9-r1.apk /tmp/libcrypto3-3.5.9-r1.apk; \
  apk list -I | grep -F 'zlib-1.4-r0 '; \
  apk list -I | grep -F 'nginx-1.30.8-r0 '; \
  apk list -I | grep -F 'pcre2-10.49-r0 '; \
  apk list -I | grep -F 'libxslt-1.1.43-r4 '; \
  apk list -I | grep -F 'libxml2-2.13.9-r5 '; \
  apk list -I | grep -F 'libexpat-2.11.0-r0 '; \
  apk list -I | grep -F 'xz-libs-5.8.4-r0 '; \
  apk list -I | grep -F 'libssl3-3.5.9-r1 '; \
  apk list -I | grep -F 'libcrypto3-3.5.9-r1 '; \
  rm -f /tmp/nginx-1.30.8-r0.apk /tmp/pcre2-10.49-r0.apk \
    /tmp/zlib-1.4-r0.apk /tmp/libxslt-1.1.43-r4.apk /tmp/libxml2-2.13.9-r5.apk \
    /tmp/libexpat-2.11.0-r0.apk /tmp/xz-libs-5.8.4-r0.apk \
    /tmp/libssl3-3.5.9-r1.apk /tmp/libcrypto3-3.5.9-r1.apk

# Alpine's packaged nginx.conf loads virtual hosts from http.d (conf.d is a
# root-context include), so place the frontend server block in http.d.
COPY deploy/nginx/frontend.conf /etc/nginx/http.d/default.conf
COPY --from=build /workspace/geezle/dist /usr/share/nginx/html

RUN mkdir -p /var/cache/nginx /var/log/nginx /var/lib/nginx /run \
  && ln -sf /dev/stdout /var/log/nginx/access.log \
  && ln -sf /dev/stderr /var/log/nginx/error.log \
  && chown -R nginx:nginx /var/cache/nginx /var/log/nginx /var/lib/nginx /run /usr/share/nginx/html

USER nginx

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["wget", "--spider", "--quiet", "http://127.0.0.1:8080/"]

CMD ["nginx", "-g", "daemon off;"]
