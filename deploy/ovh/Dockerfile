# syntax=docker/dockerfile:1
# Image du worker Hermes UNIQUEMENT (VPS OVH). L'application tourne sur Netlify, la base sur Supabase.
# Contexte de build = racine du dépôt (voir docker-compose.yml). Pas de frontend, pas de port exposé.

FROM node:22-bookworm-slim AS builder
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# Compile uniquement le serveur et les scripts (dont run-hermes), pas le frontend.
RUN npm run build:server

FROM node:22-bookworm-slim AS prod-deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

FROM node:22-bookworm-slim AS runner
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production \
    APP_ENV=production
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/dist-server ./dist-server
# Lu par la vérification de schéma au démarrage (liste des migrations attendues).
COPY --from=builder /app/migrations ./migrations
RUN chown -R node:node /app
USER node
CMD ["node", "dist-server/scripts/run-hermes.mjs", "--loop", "--interval-ms=300000"]
