# The official Node distribution is used only to resolve the locked, platform-independent
# production dependencies. The final image contains only the supported Distroless
# Node 26 runtime, application source, and production node_modules.
FROM node:26.15.0-trixie-slim@sha256:d1bc497dd8ceb2b022365a924f667bca16d1cfe64079911ede70f426a8346818 AS dependencies

WORKDIR /app
COPY --chown=node:node package.json package-lock.json ./
RUN chown node:node /app
USER node
RUN test "$(id -un)" = node && test "$(id -u)" -ne 0 \
    && test "$(stat -c '%u:%g' /app)" = "$(id -u):$(id -g)" \
    && test -w /app && mkdir node_modules && rmdir node_modules \
    || { echo BROKER_WORKDIR_DENIED >&2; exit 1; }
RUN test -w "$HOME" || { echo BROKER_HOME_DENIED >&2; exit 1; }
RUN test -w /app \
    && test -w "$HOME" \
    && npm ci --omit=dev --ignore-scripts --no-audit --no-fund --registry=https://registry.npmjs.org \
    && { npm cache clean --force || { rc=$?; echo BROKER_CACHE_CLEAN_FAILED >&2; exit "$rc"; }; }
COPY --chown=node:node src ./src

# Distroless signs its images with keyless Cosign. The credential-free CI verifies
# this exact digest before building. Preserve its Node entrypoint; supply only CMD.
FROM gcr.io/distroless/nodejs26-debian13:nonroot@sha256:98f3e55809fbef854a14bbcfc7a83e70906ff818643b60ff1c997a1c9ff49ac9 AS runtime

ARG VCS_REF
LABEL org.opencontainers.image.source="https://github.com/scrolith-social/scrolith" \
      org.opencontainers.image.revision="$VCS_REF"

ENV NODE_ENV=production \
    PORT=8080

WORKDIR /app
COPY --from=dependencies --chown=65532:65532 /app/node_modules ./node_modules
COPY --from=dependencies --chown=65532:65532 /app/src ./src

USER 65532:65532
EXPOSE 8080
CMD ["src/runtime-composition.mjs"]
