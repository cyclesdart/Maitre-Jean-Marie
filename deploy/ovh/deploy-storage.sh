#!/usr/bin/env bash
# Pile de stockage S3 (SeaweedFS + Caddy) sur le VPS OVH. À lancer depuis deploy/ovh/ sur le serveur.
#   ./deploy-storage.sh                 démarre / met à jour la pile
#   ./deploy-storage.sh --create-bucket crée le bucket privé (idempotent)
#   ./deploy-storage.sh --status        état, journaux, espace disque
#   ./deploy-storage.sh --stop          arrête la pile (les données restent dans le volume)
# Aucun secret n'est affiché. Ne supprime jamais le volume (pas de « down -v »).
set -euo pipefail
cd "$(dirname "$0")"

ENV_FILE=".env.storage"
S3_JSON="secrets/s3.json"
COMPOSE=(docker compose --env-file "$ENV_FILE" -f docker-compose.seaweedfs.yml)
die() { echo "ERREUR : $*" >&2; exit 1; }

command -v docker >/dev/null || die "docker introuvable."
docker compose version >/dev/null 2>&1 || die "docker compose (v2) introuvable."
[ -f "$ENV_FILE" ] || die "$ENV_FILE manquant (copiez .env.storage.example et remplissez-le)."

bucket="$(grep -E '^S3_BUCKET=' "$ENV_FILE" | head -1 | cut -d= -f2- | tr -d '"')"

case "${1:-}" in
  --status)
    "${COMPOSE[@]}" ps
    "${COMPOSE[@]}" logs --tail=15
    df -h / | tail -1
    exit 0 ;;
  --stop) "${COMPOSE[@]}" down; echo "Pile arrêtée (volume conservé)."; exit 0 ;;
  --create-bucket)
    [ -n "$bucket" ] || die "S3_BUCKET vide dans $ENV_FILE."
    "${COMPOSE[@]}" exec -T seaweedfs sh -c "echo 's3.bucket.create -name $bucket' | weed shell -master=localhost:9333" \
      || die "création du bucket impossible (la pile tourne-t-elle ?)."
    echo "Buckets présents :"
    "${COMPOSE[@]}" exec -T seaweedfs sh -c "echo 's3.bucket.list' | weed shell -master=localhost:9333"
    exit 0 ;;
  "") ;;
  *) die "option inconnue : $1" ;;
esac

grep -q "REPLACE_" "$ENV_FILE" && die "$ENV_FILE contient encore des valeurs REPLACE_*."
[ -f "$S3_JSON" ] || die "$S3_JSON manquant (copiez seaweedfs/s3.json.example et mettez de vraies clés)."
grep -q "REPLACE_" "$S3_JSON" && die "$S3_JSON contient encore des valeurs REPLACE_*."
perm="$(stat -c '%a' "$S3_JSON" 2>/dev/null || stat -f '%Lp' "$S3_JSON")"
[ "$perm" = "600" ] || die "$S3_JSON doit être en chmod 600 (actuel : $perm)."

echo "==> Démarrage de la pile de stockage"
"${COMPOSE[@]}" pull
"${COMPOSE[@]}" up -d

echo "==> Vérification (20 s)"
sleep 20
for svc in seaweedfs caddy; do
  state="$("${COMPOSE[@]}" ps --format '{{.State}}' "$svc" 2>/dev/null || true)"
  if [ "$state" != "running" ]; then
    "${COMPOSE[@]}" logs --tail=40 "$svc" >&2 || true
    die "$svc ne tourne pas (état : ${state:-inconnu})."
  fi
done
echo "OK : pile démarrée. Étape suivante : ./deploy-storage.sh --create-bucket"
