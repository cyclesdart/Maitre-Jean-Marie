#!/usr/bin/env bash
# Déploiement sur le VPS OVH. À lancer depuis deploy/ovh/ sur le serveur.
#   ./deploy.sh            construit, migre, démarre
#   ./deploy.sh --status   état des services
# Jamais de secret affiché. Aucune option ne désactive une garde de sécurité.
set -euo pipefail
cd "$(dirname "$0")"

ENV_FILE=".env.production"
COMPOSE=(docker compose --env-file "$ENV_FILE" -f docker-compose.yml)

die() { echo "ERREUR : $*" >&2; exit 1; }

command -v docker >/dev/null || die "docker introuvable."
docker compose version >/dev/null 2>&1 || die "docker compose (v2) introuvable."
[ -f "$ENV_FILE" ] || die "$ENV_FILE manquant (copiez .env.production.example et remplissez-le)."

if [ "${1:-}" = "--status" ]; then
  "${COMPOSE[@]}" ps
  exit 0
fi

# Refuse un fichier d'environnement non rempli (les valeurs d'exemple commencent par REPLACE_).
if grep -q "REPLACE_" "$ENV_FILE"; then
  die "$ENV_FILE contient encore des valeurs REPLACE_* : $(grep -c 'REPLACE_' "$ENV_FILE") ligne(s) à renseigner."
fi
[ -f secrets/db-ca.pem ] || die "secrets/db-ca.pem manquant (certificat racine du PostgreSQL managé)."
grep -q '^ENABLE_DEMO_AUTH="false"' "$ENV_FILE" || die "ENABLE_DEMO_AUTH doit valoir \"false\" en production."

echo "==> Construction de l'image"
"${COMPOSE[@]}" build app

echo "==> Démarrage de ClamAV (téléchargement des signatures au premier lancement)"
"${COMPOSE[@]}" up -d clamav
echo "    attente de l'état healthy (peut durer plusieurs minutes)..."
for _ in $(seq 1 60); do
  state="$("${COMPOSE[@]}" ps --format '{{.Health}}' clamav 2>/dev/null || true)"
  [ "$state" = "healthy" ] && break
  sleep 5
done
[ "${state:-}" = "healthy" ] || die "ClamAV n'est pas healthy : le dépôt de pièces resterait bloqué (fail-closed)."

echo "==> Migrations de base de données"
"${COMPOSE[@]}" run --rm --no-deps app node dist-server/scripts/migrate.mjs up

echo "==> Démarrage de l'application, du worker et du proxy"
"${COMPOSE[@]}" up -d app hermes caddy

echo "==> Vérification de santé"
for _ in $(seq 1 30); do
  if "${COMPOSE[@]}" exec -T app curl -fsS http://127.0.0.1:3000/api/v1/health >/dev/null 2>&1; then
    echo "OK : application saine."
    "${COMPOSE[@]}" ps
    exit 0
  fi
  sleep 3
done
"${COMPOSE[@]}" logs --tail=50 app >&2 || true
die "l'application ne répond pas sur /api/v1/health."
