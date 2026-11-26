# syntax=docker/dockerfile:1
# Production image for the OVH VPS. Build context = repository root (see docker-compose.yml).
# One image, two entrypoints: the web app (default) and the Hermes worker (compose overrides CMD).

FROM node:22-bookworm-slim AS builder
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# Public build-time flags (VITE_* are baked into the frontend bundle).
ARG VITE_ADSENSE_CLIENT_ID=""
ARG VITE_ENABLE_CERT_VERIFIER="false"
ENV VITE_ADSENSE_CLIENT_ID=$VITE_ADSENSE_CLIENT_ID
ENV VITE_ENABLE_CERT_VERIFIER=$VITE_ENABLE_CERT_VERIFIER
RUN npm run build

FROM node:22-bookworm-slim AS prod-deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

FROM node:22-bookworm-slim AS runner
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production \
    APP_ENV=production \
    PORT=3000 \
    AUTO_MIGRATE_ON_STARTUP=false
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/dist-server ./dist-server
COPY --from=builder /app/migrations ./migrations
RUN chown -R node:node /app
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD curl -fsS http://127.0.0.1:3000/api/v1/health >/dev/null || exit 1
CMD ["node", "dist-server/server.mjs"]
