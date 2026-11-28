#!/usr/bin/env bash
# Sauvegarde de la base Supabase : pg_dump, chiffrement, envoi vers OVH Object Storage (dossier database-backups/).
# À lancer sur le VPS, après backup-storage.sh (cron 03:30).
#   ./backup-database.sh                 dump, contrôle, chiffrement, envoi
#   ./backup-database.sh --check         contrôle l'accès à la base (rôle, droits) et à la destination, rien n'est envoyé
#   ./backup-database.sh --verify-latest récupère la dernière sauvegarde, vérifie l'empreinte, la déchiffre et la relit (pg_restore --list)
#   ./backup-database.sh --status        date et résultat de la dernière exécution
# Configuration :
#   secrets/backup-db.env  accès base + phrase de chiffrement (chmod 600, modèle backup-db.env.example)
#   secrets/backup.env     destination OVH (DST_*), partagée avec backup-storage.sh
# La base contient des données personnelles en clair : le dump est chiffré (AES-256) AVANT de quitter le VPS.
# Aucun secret en argument de commande ni dans les journaux.
set -euo pipefail
cd "$(dirname "$0")"

DB_CONFIG="${BACKUP_DB_CONFIG:-secrets/backup-db.env}"
DST_CONFIG="${BACKUP_CONFIG:-secrets/backup.env}"
STATE_DIR="${BACKUP_STATE_DIR:-$HOME/.lrp-backup}"
RCLONE="${RCLONE_BIN:-rclone}"
CURL="${CURL_BIN:-curl}"
DOCKER="${DOCKER_BIN:-docker}"
OPENSSL="${OPENSSL_BIN:-openssl}"
REMOTE_DIR="database-backups"
die() { echo "ERREUR : $*" >&2; exit 1; }

cfg() { local n="CFG_$1"; printf '%s' "${!n:-}"; }   # bash 3.2 (macOS) : pas de tableau associatif
setcfg() { printf -v "CFG_$1" '%s' "$2"; }

# load_file FICHIER STRICT CLE... : lit KEY=VALUE (jamais de « source »). STRICT=1 : clé inconnue = erreur.
load_file() {
  local file="$1" strict="$2"; shift 2
  [ -f "$file" ] || die "$file manquant (voir le modèle .example correspondant)."
  local perm; perm="$(stat -c '%a' "$file" 2>/dev/null || stat -f '%Lp' "$file")"
  [ "$perm" = "600" ] || die "$file doit être en chmod 600 (actuel : $perm)."
  local line key val allowed k
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in ''|\#*) continue ;; esac
    key="${line%%=*}"; val="${line#*=}"
    val="${val%\"}"; val="${val#\"}"
    allowed=0
    for k in "$@"; do [ "$k" = "$key" ] && allowed=1; done
    if [ "$allowed" = 1 ]; then setcfg "$key" "$val"
    elif [ "$strict" = 1 ]; then die "clé inconnue dans $file : $key"
    fi
  done < "$file"
}

load_all() {
  load_file "$DB_CONFIG" 1 DB_HOST DB_PORT DB_NAME DB_USER DB_PASSWORD DB_SSLMODE DB_BACKUP_PASSPHRASE DB_PG_IMAGE BACKUP_DB_HEARTBEAT_URL
  load_file "$DST_CONFIG" 0 DST_ENDPOINT DST_REGION DST_BUCKET DST_ACCESS_KEY_ID DST_SECRET_ACCESS_KEY
  local key
  for key in DB_HOST DB_NAME DB_USER DB_PASSWORD DB_BACKUP_PASSPHRASE DST_ENDPOINT DST_REGION DST_BUCKET DST_ACCESS_KEY_ID DST_SECRET_ACCESS_KEY; do
    [ -n "$(cfg "$key")" ] || die "$key vide ou absent (secrets/backup-db.env ou secrets/backup.env)."
    case "$(cfg "$key")" in *REPLACE_*) die "$key contient encore une valeur REPLACE_*." ;; esac
  done
  [ -n "$(cfg DB_PORT)" ] || setcfg DB_PORT 5432
  [ -n "$(cfg DB_SSLMODE)" ] || setcfg DB_SSLMODE require
  [ -n "$(cfg DB_PG_IMAGE)" ] || setcfg DB_PG_IMAGE "postgres:17-alpine"
  case "$(cfg DB_SSLMODE)" in require|verify-ca|verify-full) ;; *) die "DB_SSLMODE doit être require, verify-ca ou verify-full (connexion non chiffrée interdite)." ;; esac
  case "$(cfg DB_PORT)" in 6543) die "DB_PORT 6543 est le pooler en mode transaction : pg_dump n'y fonctionne pas. Utilisez le pooler en mode session (5432) ou la connexion directe." ;; esac
  [ "${#CFG_DB_BACKUP_PASSPHRASE}" -ge 20 ] || die "DB_BACKUP_PASSPHRASE trop courte (20 caractères minimum)."
  case "$(cfg DST_ENDPOINT)" in https://*) ;; *) die "DST_ENDPOINT doit être en https://." ;; esac
  case "$(cfg DB_USER)" in postgres|postgres.*) echo "AVERTISSEMENT : $(cfg DB_USER) a tous les droits. Préférez le rôle lecture seule lrp_backup (deploy/ovh/lrp_backup_role.sql)." >&2 ;; esac
}

setup_rclone_env() {
  export RCLONE_CONFIG=/dev/null
  export RCLONE_CONFIG_DST_TYPE=s3 RCLONE_CONFIG_DST_PROVIDER=Other
  export RCLONE_CONFIG_DST_ENDPOINT="$(cfg DST_ENDPOINT)" RCLONE_CONFIG_DST_REGION="$(cfg DST_REGION)"
  export RCLONE_CONFIG_DST_ACCESS_KEY_ID="$(cfg DST_ACCESS_KEY_ID)" RCLONE_CONFIG_DST_SECRET_ACCESS_KEY="$(cfg DST_SECRET_ACCESS_KEY)"
  export RCLONE_CONFIG_DST_NO_CHECK_BUCKET=true   # la clé de sauvegarde ne peut pas créer de bucket
}
DST_PATH() { printf 'DST:%s/%s' "$(cfg DST_BUCKET)" "$REMOTE_DIR"; }

# Exécute un outil PostgreSQL : conteneur postgres (version à jour, rien à installer) ou binaires locaux si PG_LOCAL=1.
# Le mot de passe passe par l'environnement (-e PGPASSWORD sans valeur), jamais par argv.
pgrun() {
  export PGPASSWORD="$(cfg DB_PASSWORD)" PGSSLMODE="$(cfg DB_SSLMODE)"
  if [ -n "${PG_LOCAL:-}" ]; then "$@"
  else "$DOCKER" run --rm -i -e PGPASSWORD -e PGSSLMODE "$(cfg DB_PG_IMAGE)" "$@"; fi
}
pgconn() { printf '%s\n' --host "$(cfg DB_HOST)" --port "$(cfg DB_PORT)" --username "$(cfg DB_USER)" --dbname "$(cfg DB_NAME)"; }

record() { mkdir -p "$STATE_DIR"; chmod 700 "$STATE_DIR"; printf '%s %s\n' "$(date -u +%FT%TZ)" "$1" > "$STATE_DIR/last-db-$2"; }
enc() { DB_BACKUP_PASSPHRASE="$(cfg DB_BACKUP_PASSPHRASE)" "$OPENSSL" enc -aes-256-cbc -pbkdf2 -iter 600000 -salt -pass env:DB_BACKUP_PASSPHRASE "$@"; }
sha() { "$OPENSSL" dgst -sha256 -r "$1" | cut -d' ' -f1; }
table_data_count() { grep -c 'TABLE DATA' "$1" || true; }

case "${1:-}" in
  --status)
    for k in success failure; do
      if [ -f "$STATE_DIR/last-db-$k" ]; then echo "dernier $k : $(cat "$STATE_DIR/last-db-$k")"; else echo "dernier $k : jamais"; fi
    done
    exit 0 ;;
  --check|--verify-latest|"") ;;
  *) die "option inconnue : $1" ;;
esac

command -v "$RCLONE" >/dev/null || die "rclone introuvable (sudo apt-get install -y rclone)."
command -v "$OPENSSL" >/dev/null || die "openssl introuvable."
if [ -z "${PG_LOCAL:-}" ]; then command -v "$DOCKER" >/dev/null || die "docker introuvable (ou PG_LOCAL=1 avec pg_dump installé)."; fi
load_all
setup_rclone_env

mkdir -p "$STATE_DIR"; chmod 700 "$STATE_DIR"
umask 077

case "${1:-}" in
  --check)
    echo "==> Base : $(cfg DB_HOST):$(cfg DB_PORT)/$(cfg DB_NAME) en tant que $(cfg DB_USER)"
    conn=(); while IFS= read -r a; do conn+=("$a"); done < <(pgconn)
    info="$(pgrun psql "${conn[@]}" --no-psqlrc --tuples-only --no-align --field-separator ' ' \
      --command "select current_user, rolsuper, (select count(*) from information_schema.tables where table_schema='public' and table_type='BASE TABLE') from pg_roles where rolname = current_user")" \
      || die "connexion à la base impossible (hôte, port, mot de passe, SSL, rôle ?)."
    set -- $info
    echo "rôle : $1, superutilisateur : $2, tables dans public : $3"
    [ "${3:-0}" -ge 1 ] || die "aucune table dans le schéma public : mauvaise base ?"
    [ "$2" != "t" ] || echo "AVERTISSEMENT : ce rôle est superutilisateur ; utilisez lrp_backup (lecture seule)." >&2
    echo "==> Destination : $(DST_PATH)"
    "$RCLONE" lsf --max-depth 1 "$(DST_PATH)" >/dev/null || die "destination inaccessible (clés, région, nom du bucket ?)."
    echo "OK : la base et la destination répondent."
    exit 0 ;;
esac

WORK="$(mktemp -d "$STATE_DIR/work.XXXXXX")"
LOCK="$STATE_DIR/db-lock"
cleanup() { rm -rf "$WORK"; rmdir "$LOCK" 2>/dev/null || true; }
mkdir "$LOCK" 2>/dev/null || { rm -rf "$WORK"; die "une sauvegarde de la base est déjà en cours (ou $LOCK est resté après un arrêt brutal)."; }
trap cleanup EXIT

case "${1:-}" in
  --verify-latest)
    latest="$("$RCLONE" lsf --files-only "$(DST_PATH)" | grep -E '^lrp-db-[0-9TZ]+\.dump\.enc$' | sort | tail -1 || true)"
    [ -n "$latest" ] || die "aucune sauvegarde de base trouvée dans $(DST_PATH)."
    echo "==> Dernière sauvegarde : $latest"
    "$RCLONE" copyto "$(DST_PATH)/$latest" "$WORK/$latest" || die "téléchargement impossible."
    "$RCLONE" copyto "$(DST_PATH)/$latest.sha256" "$WORK/$latest.sha256" || die "empreinte introuvable."
    [ "$(sha "$WORK/$latest")" = "$(cut -d' ' -f1 "$WORK/$latest.sha256")" ] || die "empreinte différente : sauvegarde corrompue ou altérée."
    enc -d -in "$WORK/$latest" -out "$WORK/restored.dump" || die "déchiffrement impossible (mauvaise phrase de chiffrement ?)."
    pgrun pg_restore --list < "$WORK/restored.dump" > "$WORK/list.txt" || die "le dump déchiffré n'est pas lisible par pg_restore."
    n="$(table_data_count "$WORK/list.txt")"
    [ "$n" -ge 1 ] || die "le dump ne contient aucune table de données."
    echo "OK : empreinte conforme, déchiffrement réussi, $n tables de données lisibles."
    exit 0 ;;
esac

# --- sauvegarde ---
name="lrp-db-$(date -u +%Y%m%dT%H%M%SZ).dump.enc"
fail() { record "echec" failure; die "$*"; }

echo "==> Dump de $(cfg DB_NAME) (schéma public)"
conn=(); while IFS= read -r a; do conn+=("$a"); done < <(pgconn)
pgrun pg_dump "${conn[@]}" --format=custom --schema=public --no-owner --no-acl --lock-wait-timeout=60s > "$WORK/plain.dump" \
  || fail "pg_dump a échoué (droits du rôle, version du serveur, réseau ?)."
size="$(wc -c < "$WORK/plain.dump" | tr -d ' ')"
[ "$size" -ge "${DB_BACKUP_MIN_BYTES:-1024}" ] || fail "dump anormalement petit ($size octets) : rien n'est envoyé."
pgrun pg_restore --list < "$WORK/plain.dump" > "$WORK/list.txt" || fail "le dump produit n'est pas lisible par pg_restore."
n="$(table_data_count "$WORK/list.txt")"
[ "$n" -ge 1 ] || fail "le dump ne contient aucune table de données : rien n'est envoyé."

echo "==> Chiffrement (AES-256, $n tables)"
enc -in "$WORK/plain.dump" -out "$WORK/$name" || fail "chiffrement impossible."
rm -f "$WORK/plain.dump"
printf '%s  %s\n' "$(sha "$WORK/$name")" "$name" > "$WORK/$name.sha256"

echo "==> Envoi vers $(DST_PATH)"
# --immutable : jamais d'écrasement. La clé OVH n'a pas le droit de supprimer : la purge se fait côté OVH (règle de cycle de vie).
"$RCLONE" copyto "$WORK/$name" "$(DST_PATH)/$name" --immutable --retries 3 \
  && "$RCLONE" copyto "$WORK/$name.sha256" "$(DST_PATH)/$name.sha256" --immutable --retries 3 \
  || fail "l'envoi vers OVH a échoué."

record "ok $name" success
echo "OK : $name sauvegardée."
if [ -n "$(cfg BACKUP_DB_HEARTBEAT_URL)" ]; then
  "$CURL" -fsS -m 10 --retry 2 -o /dev/null "$(cfg BACKUP_DB_HEARTBEAT_URL)" || echo "AVERTISSEMENT : signal de vie non envoyé." >&2
fi
