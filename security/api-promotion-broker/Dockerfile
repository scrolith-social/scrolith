# Docker Hub's official Node 26.15.0 Bookworm slim linux/amd64 manifest is
# pinned by digest. The release build must target linux/amd64.
FROM node:26.15.0-bookworm-slim@sha256:da84d761a68a1237f1305159c7230fb84b9b8f9c1ad14b59be8042c853902a40

ARG VCS_REF
LABEL org.opencontainers.image.source="https://github.com/scrolith-social/scrolith" \
      org.opencontainers.image.revision="$VCS_REF"

ENV NODE_ENV=production \
    PORT=8080

WORKDIR /app
COPY --chown=node:node package.json package-lock.json ./
RUN chown node:node /app

USER node
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund --registry=https://registry.npmjs.org \
    && npm cache clean --force

COPY --chown=node:node src ./src

EXPOSE 8080
ENTRYPOINT ["node", "src/runtime-composition.mjs"]
