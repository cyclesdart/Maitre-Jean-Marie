#!/usr/bin/env bash
# Pile ClamAV (clamd + proxy TLS/mTLS) sur le VPS OVH. À lancer depuis deploy/ovh/ sur le serveur.
#   ./deploy-clamav.sh            démarre / met à jour la pile
#   ./deploy-clamav.sh --status   état, santé de clamd, mémoire, journaux
#   ./deploy-clamav.sh --stop     arrête la pile (les signatures restent dans le volume)
# Aucun secret n'est affiché.
set -euo pipefail
cd "$(dirname "$0")"

COMPOSE=(docker compose -f docker-compose.clamav.yml)
TLS_DIR="secrets/clamav-tls"
die() { echo "ERREUR : $*" >&2; exit 1; }

command -v docker >/dev/null || die "docker introuvable."
docker compose version >/dev/null 2>&1 || die "docker compose (v2) introuvable."

case "${1:-}" in
  --status)
    "${COMPOSE[@]}" ps
    docker stats --no-stream --format 'mémoire {{.Name}} : {{.MemUsage}} ({{.MemPerc}})' $("${COMPOSE[@]}" ps -q) 2>/dev/null || true
    free -h | head -2
    "${COMPOSE[@]}" logs --tail=15
    exit 0 ;;
  --stop) "${COMPOSE[@]}" down; echo "Pile arrêtée (signatures conservées)."; exit 0 ;;
  "") ;;
  *) die "option inconnue : $1" ;;
esac

for f in ca.crt server.crt server.key; do [ -f "$TLS_DIR/$f" ] || die "$TLS_DIR/$f manquant (voir clamav/make-tls.sh, à lancer sur ton poste)."; done
[ ! -f "$TLS_DIR/ca.key" ] || die "$TLS_DIR/ca.key ne doit PAS être sur le VPS : supprime-le (la clé de la CA reste sur ton poste)."
perm="$(stat -c '%a' "$TLS_DIR/server.key" 2>/dev/null || stat -f '%Lp' "$TLS_DIR/server.key")"
[ "$perm" = "600" ] || die "$TLS_DIR/server.key doit être en chmod 600 (actuel : $perm)."
openssl verify -CAfile "$TLS_DIR/ca.crt" "$TLS_DIR/server.crt" >/dev/null 2>&1 || die "server.crt n'est pas signé par ca.crt (ou expiré)."

avail_mb="$(free -m | awk '/^Mem:/ {print $7}')"
[ "${avail_mb:-0}" -ge 1500 ] || echo "ATTENTION : seulement ${avail_mb} Mo de mémoire disponible ; ClamAV demande ~1,5 Go. Risque de saturation." >&2

echo "==> Démarrage de la pile ClamAV (le premier démarrage télécharge les signatures : plusieurs minutes)"
"${COMPOSE[@]}" pull
"${COMPOSE[@]}" up -d

echo "==> Attente de clamd (300 s max)"
for i in $(seq 1 30); do
  health="$("${COMPOSE[@]}" ps --format '{{.Health}}' clamav 2>/dev/null || true)"
  [ "$health" = "healthy" ] && break
  sleep 10
done
[ "$health" = "healthy" ] || { "${COMPOSE[@]}" logs --tail=40 clamav >&2 || true; die "clamd n'est pas « healthy » (état : ${health:-inconnu})."; }
state="$("${COMPOSE[@]}" ps --format '{{.State}}' tlsproxy 2>/dev/null || true)"
[ "$state" = "running" ] || { "${COMPOSE[@]}" logs --tail=40 tlsproxy >&2 || true; die "le proxy TLS ne tourne pas (état : ${state:-inconnu})."; }
echo "OK : ClamAV et proxy TLS démarrés. Ouvrir le port : sudo ufw allow 3311/tcp"
