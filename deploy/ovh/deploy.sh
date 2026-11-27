#!/usr/bin/env bash
# Déploie le worker Hermes sur le VPS OVH. À lancer depuis deploy/ovh/ sur le serveur.
#   ./deploy.sh            construit et (re)démarre le worker
#   ./deploy.sh --status   état et dernières lignes de journal
#   ./deploy.sh --stop     arrête le worker
#   WITH_FREELLM=1 ./deploy.sh   idem, avec accès au réseau de FreeLLMAPI (optionnel)
# Les migrations ne se lancent PAS d'ici (voir le guide) : le worker ne modifie pas le schéma.
# Aucun secret n'est affiché.
set -euo pipefail
cd "$(dirname "$0")"

ENV_FILE=".env.production"
COMPOSE=(docker compose --env-file "$ENV_FILE" -f docker-compose.yml)
# Optionnel : WITH_FREELLM=1 rattache le worker au réseau de FreeLLMAPI (voir docker-compose.freellm.yml).
if [ "${WITH_FREELLM:-}" = "1" ]; then COMPOSE+=(-f docker-compose.freellm.yml); fi

die() { echo "ERREUR : $*" >&2; exit 1; }

command -v docker >/dev/null || die "docker introuvable."
docker compose version >/dev/null 2>&1 || die "docker compose (v2) introuvable."
[ -f "$ENV_FILE" ] || die "$ENV_FILE manquant (copiez .env.production.example et remplissez-le)."

case "${1:-}" in
  --status) "${COMPOSE[@]}" ps; "${COMPOSE[@]}" logs --tail=20 hermes; exit 0 ;;
  --stop) "${COMPOSE[@]}" down; echo "Worker arrêté."; exit 0 ;;
  "") ;;
  *) die "option inconnue : $1" ;;
esac

grep -q "REPLACE_" "$ENV_FILE" && die "$ENV_FILE contient encore des valeurs REPLACE_*."
[ -f secrets/db-ca.pem ] || die "secrets/db-ca.pem manquant (certificat racine de Supabase)."
grep -q '^DATABASE_SSL_REJECT_UNAUTHORIZED="true"' "$ENV_FILE" || die 'DATABASE_SSL_REJECT_UNAUTHORIZED doit valoir "true".'
for forbidden in SESSION_SECRET S3_SECRET_ACCESS_KEY DOC_ENCRYPTION_MASTER_KEY GEMINI_API_KEY; do
  if grep -Eq "^${forbidden}=\"?[^\"]" "$ENV_FILE"; then
    die "$forbidden ne doit pas être présent sur le VPS Hermes (le worker n'en a pas besoin)."
  fi
done

echo "==> Construction de l'image"
"${COMPOSE[@]}" build hermes

echo "==> Démarrage du worker"
"${COMPOSE[@]}" up -d hermes

echo "==> Vérification (15 s)"
sleep 15
state="$("${COMPOSE[@]}" ps --format '{{.State}}' hermes 2>/dev/null || true)"
if [ "$state" != "running" ]; then
  "${COMPOSE[@]}" logs --tail=40 hermes >&2 || true
  die "le worker ne tourne pas (état : ${state:-inconnu}). Causes fréquentes : certificat de base, URL, migration 012 non appliquée."
fi
"${COMPOSE[@]}" logs --tail=10 hermes
echo "OK : worker démarré. HERMES_ENABLED=$(grep -E '^HERMES_ENABLED=' "$ENV_FILE" | cut -d= -f2)."
