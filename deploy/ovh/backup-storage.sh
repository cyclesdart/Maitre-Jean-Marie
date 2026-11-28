#!/usr/bin/env bash
# Sauvegarde du bucket SeaweedFS vers OVH Object Storage, avec rclone. À lancer sur le VPS.
#   ./backup-storage.sh                    copie les nouveaux objets (jamais de suppression côté destination)
#   ./backup-storage.sh --check            contrôle la configuration et l'accès aux deux côtés (rien n'est copié)
#   ./backup-storage.sh --verify           compare source et destination (tout objet source doit exister en sauvegarde)
#   ./backup-storage.sh --restore-test DIR restaure 3 objets de la sauvegarde dans DIR (test de restauration)
#   ./backup-storage.sh --status           date et résultat de la dernière exécution
# Configuration : secrets/backup.env (chmod 600), modèle backup.env.example. Aucun secret en argument de commande ni dans les journaux.
# Les objets sont déjà chiffrés par l'application (AES-256-GCM) : la destination ne voit jamais de clair.
set -euo pipefail
cd "$(dirname "$0")"

CONFIG="${BACKUP_CONFIG:-secrets/backup.env}"
STATE_DIR="${BACKUP_STATE_DIR:-$HOME/.lrp-backup}"
RCLONE="${RCLONE_BIN:-rclone}"
CURL="${CURL_BIN:-curl}"
die() { echo "ERREUR : $*" >&2; exit 1; }

# --- lecture de la configuration (analyse KEY=VALUE, jamais de « source ») ---
cfg() { local n="CFG_$1"; printf '%s' "${!n:-}"; }   # bash 3.2 (macOS) : pas de tableau associatif
setcfg() { printf -v "CFG_$1" '%s' "$2"; }
load_config() {
  [ -f "$CONFIG" ] || die "$CONFIG manquant (copiez backup.env.example et remplissez-le)."
  local perm; perm="$(stat -c '%a' "$CONFIG" 2>/dev/null || stat -f '%Lp' "$CONFIG")"
  [ "$perm" = "600" ] || die "$CONFIG doit être en chmod 600 (actuel : $perm)."
  local line key val
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in ''|\#*) continue ;; esac
    key="${line%%=*}"; val="${line#*=}"
    val="${val%\"}"; val="${val#\"}"
    case "$key" in
      SRC_ENDPOINT|SRC_REGION|SRC_BUCKET|SRC_ACCESS_KEY_ID|SRC_SECRET_ACCESS_KEY|\
      DST_ENDPOINT|DST_REGION|DST_BUCKET|DST_PREFIX|DST_ACCESS_KEY_ID|DST_SECRET_ACCESS_KEY|BACKUP_HEARTBEAT_URL)
        setcfg "$key" "$val" ;;
      *) die "clé inconnue dans $CONFIG : $key" ;;
    esac
  done < "$CONFIG"
  for key in SRC_ENDPOINT SRC_BUCKET SRC_ACCESS_KEY_ID SRC_SECRET_ACCESS_KEY \
             DST_ENDPOINT DST_REGION DST_BUCKET DST_ACCESS_KEY_ID DST_SECRET_ACCESS_KEY; do
    [ -n "$(cfg "$key")" ] || die "$key vide ou absent dans $CONFIG."
    case "$(cfg "$key")" in *REPLACE_*) die "$key contient encore une valeur REPLACE_*." ;; esac
  done
  [ -n "$(cfg SRC_REGION)" ] || setcfg SRC_REGION us-east-1
  local pfx; pfx="$(cfg DST_PREFIX)"; pfx="${pfx#/}"; pfx="${pfx%/}"; setcfg DST_PREFIX "$pfx"
  if [ "$(cfg SRC_ENDPOINT)" = "$(cfg DST_ENDPOINT)" ] && [ "$(cfg SRC_BUCKET)" = "$(cfg DST_BUCKET)" ]; then
    die "source et destination identiques : la sauvegarde écraserait la source."
  fi
  case "$(cfg DST_ENDPOINT)" in https://*) ;; *) die "DST_ENDPOINT doit être en https://." ;; esac
}

# --- remotes rclone passés par l'environnement (les secrets ne passent jamais par argv) ---
setup_rclone_env() {
  export RCLONE_CONFIG=/dev/null
  export RCLONE_CONFIG_SRC_TYPE=s3 RCLONE_CONFIG_SRC_PROVIDER=Other
  export RCLONE_CONFIG_SRC_ENDPOINT="$(cfg SRC_ENDPOINT)" RCLONE_CONFIG_SRC_REGION="$(cfg SRC_REGION)"
  export RCLONE_CONFIG_SRC_ACCESS_KEY_ID="$(cfg SRC_ACCESS_KEY_ID)" RCLONE_CONFIG_SRC_SECRET_ACCESS_KEY="$(cfg SRC_SECRET_ACCESS_KEY)"
  export RCLONE_CONFIG_SRC_FORCE_PATH_STYLE=true RCLONE_CONFIG_SRC_NO_CHECK_BUCKET=true
  export RCLONE_CONFIG_DST_TYPE=s3 RCLONE_CONFIG_DST_PROVIDER=Other
  export RCLONE_CONFIG_DST_ENDPOINT="$(cfg DST_ENDPOINT)" RCLONE_CONFIG_DST_REGION="$(cfg DST_REGION)"
  export RCLONE_CONFIG_DST_ACCESS_KEY_ID="$(cfg DST_ACCESS_KEY_ID)" RCLONE_CONFIG_DST_SECRET_ACCESS_KEY="$(cfg DST_SECRET_ACCESS_KEY)"
  export RCLONE_CONFIG_DST_NO_CHECK_BUCKET=true   # la clé de sauvegarde n'a pas le droit de créer de bucket
}
SRC_PATH() { printf 'SRC:%s' "$(cfg SRC_BUCKET)"; }
DST_PATH() { printf 'DST:%s%s' "$(cfg DST_BUCKET)" "$([ -n "$(cfg DST_PREFIX)" ] && printf '/%s' "$(cfg DST_PREFIX)")"; }

record() { mkdir -p "$STATE_DIR"; chmod 700 "$STATE_DIR"; printf '%s %s\n' "$(date -u +%FT%TZ)" "$1" > "$STATE_DIR/last-$2"; }

case "${1:-}" in
  --status)
    for k in success failure; do
      if [ -f "$STATE_DIR/last-$k" ]; then echo "dernier $k : $(cat "$STATE_DIR/last-$k")"; else echo "dernier $k : jamais"; fi
    done
    exit 0 ;;
  --check|--verify|--restore-test|"") ;;
  *) die "option inconnue : $1" ;;
esac

command -v "$RCLONE" >/dev/null || die "rclone introuvable (sudo apt-get install -y rclone)."
load_config
setup_rclone_env

case "${1:-}" in
  --check)
    echo "==> Source : $(SRC_PATH)"
    "$RCLONE" lsf --max-depth 1 "$(SRC_PATH)" >/dev/null || die "source inaccessible (clés, endpoint, nom du bucket ?)."
    echo "==> Destination : $(DST_PATH)"
    "$RCLONE" lsf --max-depth 1 "$(DST_PATH)" >/dev/null || die "destination inaccessible (clés, région, nom du bucket ?)."
    echo "OK : les deux côtés répondent."
    exit 0 ;;
  --verify)
    echo "==> Vérification : chaque objet de la source doit exister, identique, en sauvegarde"
    "$RCLONE" check "$(SRC_PATH)" "$(DST_PATH)" --one-way \
      || die "écart détecté entre la source et la sauvegarde (voir ci-dessus)."
    echo "OK : la sauvegarde contient tous les objets de la source."
    exit 0 ;;
  --restore-test)
    dir="${2:-}"; [ -n "$dir" ] || die "usage : --restore-test DOSSIER"
    if [ -e "$dir" ]; then
      [ -d "$dir" ] && [ -z "$(ls -A "$dir")" ] || die "$dir doit être un dossier vide ou inexistant."
    fi
    mkdir -p "$dir"
    objs="$("$RCLONE" lsf --files-only -R "$(DST_PATH)" | head -3)"
    [ -n "$objs" ] || die "aucun objet dans la sauvegarde."
    while IFS= read -r obj; do
      [ -n "$obj" ] || continue
      "$RCLONE" copyto "$(DST_PATH)/$obj" "$dir/$obj" || die "restauration de $obj impossible."
      echo "restauré : $obj"
    done <<< "$objs"
    echo "OK : objets restaurés dans $dir. Déchiffrez-en un avec l'application et DOC_ENCRYPTION_MASTER_KEY pour finir le test."
    exit 0 ;;
esac

# --- sauvegarde ---
mkdir -p "$STATE_DIR"; chmod 700 "$STATE_DIR"
LOCK="$STATE_DIR/lock"
mkdir "$LOCK" 2>/dev/null || die "une sauvegarde est déjà en cours (ou $LOCK est resté après un arrêt brutal)."
trap 'rmdir "$LOCK" 2>/dev/null || true' EXIT

echo "==> Sauvegarde $(SRC_PATH) vers $(DST_PATH)"
# « copy » n'efface jamais côté destination ; --immutable refuse de modifier un objet déjà sauvegardé.
if "$RCLONE" copy "$(SRC_PATH)" "$(DST_PATH)" --immutable --transfers 4 --checkers 8 --retries 3 --stats-one-line -v; then
  record "ok" success
  echo "OK : sauvegarde terminée."
  if [ -n "$(cfg BACKUP_HEARTBEAT_URL)" ]; then
    "$CURL" -fsS -m 10 --retry 2 -o /dev/null "$(cfg BACKUP_HEARTBEAT_URL)" || echo "AVERTISSEMENT : signal de vie non envoyé." >&2
  fi
else
  record "echec" failure
  die "la sauvegarde a échoué (un objet déjà sauvegardé a-t-il été modifié à la source ?)."
fi
