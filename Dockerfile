# syntax=docker/dockerfile:1

# ---------------------------------------------------------------------------
# Stage 1: Install full dependencies & build frontend + compiled Node server
# ---------------------------------------------------------------------------
FROM node:22-bookworm-slim AS builder

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build

# ---------------------------------------------------------------------------
# Stage 2: Install production-only dependencies (includes native argon2 + pg)
# ---------------------------------------------------------------------------
FROM node:22-bookworm-slim AS prod-deps

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# ---------------------------------------------------------------------------
# Stage 3: Minimal Cloud Run runtime image (no devDependencies, no secrets)
# ---------------------------------------------------------------------------
FROM node:22-bookworm-slim AS runner

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=8080
ENV AUTO_MIGRATE_ON_STARTUP=false

COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/dist-server ./dist-server
COPY --from=builder /app/migrations ./migrations

RUN chown -R node:node /app
USER node

EXPOSE 8080

# Cloud Run service entrypoint (also supports Cloud Run Job via `node dist-server/scripts/migrate.mjs up`)
CMD ["node", "dist-server/server.mjs"]
