#!/usr/bin/env bash
# Surveillance du worker Hermes : alerte (webhook Discord/Slack, e-mail facultatif) si le conteneur n'est
# plus « running », redémarre en boucle, n'a terminé aucune passe récemment ou accumule des erreurs.
# À lancer par cron toutes les 5 minutes sur le VPS (voir docs/DEPLOY_OVH_STEP_BY_STEP.md, section 7).
#
#   monitor-worker.sh             vérifie, alerte si besoin (code 0 : OK, 1 : problème, 2 : configuration)
#   monitor-worker.sh --status    affiche l'état de chaque contrôle, sans rien envoyer
#   monitor-worker.sh --test      envoie un message de test (vérifie le canal d'alerte)
#   monitor-worker.sh --dry-run   comme sans option, mais affiche le message au lieu de l'envoyer
#
# Configuration : ~/.hermes-monitor.env (chmod 600, jamais versionné), voir hermes-monitor.env.example.
# Le message d'alerte ne contient ni extrait de journal, ni URL, ni secret : seulement l'état et des
# indications (nombre d'erreurs, catégorie probable).
set -uo pipefail

CONFIG="${HERMES_MONITOR_CONFIG:-$HOME/.hermes-monitor.env}"
STATE_DIR="${HERMES_MONITOR_STATE_DIR:-$HOME/.hermes-monitor}"
DOCKER="${DOCKER_BIN:-docker}"
CURL="${CURL_BIN:-curl}"
MAIL="${MAIL_BIN:-mail}"

# shellcheck disable=SC1090
if [ -f "$CONFIG" ]; then
  if [ -n "$(find "$CONFIG" -perm /077 2>/dev/null)" ]; then
    echo "AVERTISSEMENT : $CONFIG est lisible par d'autres utilisateurs (chmod 600 recommandé)." >&2
  fi
  . "$CONFIG"
fi

CONTAINER="${HERMES_CONTAINER:-lrp-hermes-hermes-1}"
HEARTBEAT_MAX_MIN="${HERMES_HEARTBEAT_MAX_MIN:-15}"   # une passe a lieu toutes les 5 min par défaut
ERRORS_MAX="${HERMES_ERRORS_MAX:-2}"                  # nombre d'erreurs de passe tolérées sur la période
REMINDER_MIN="${HERMES_REMINDER_MIN:-60}"             # rappel tant que le problème dure
HOST_LABEL="${HERMES_HOST_LABEL:-$(hostname 2>/dev/null || echo vps)}"
WEBHOOK="${ALERT_WEBHOOK_URL:-}"
EMAIL="${ALERT_EMAIL:-}"
TIMON_URL="${TIMON_WEBHOOK_URL:-}"
TIMON_SECRET="${TIMON_WEBHOOK_SECRET:-}"
TIMON_HEADER="${TIMON_SIGNATURE_HEADER:-X-Timon-Signature}"
TIMON_TS_HEADER="${TIMON_TIMESTAMP_HEADER:-X-Timon-Timestamp}"
TIMON_ORDER="${TIMON_SIGNED_ORDER:-timestamp_first}"   # timestamp_first : « ts.corps » ; body_first : « corps.ts »
TIMON_SEP="${TIMON_SIGNED_SEPARATOR-.}"                # séparateur entre les deux (vide autorisé)
TIMON_PREFIX="${TIMON_SIGNATURE_PREFIX:-}"   # ex. « sha256= » si Timon attend ce préfixe
HEARTBEAT_URL="${HEARTBEAT_URL:-}"

MODE="check"
case "${1:-}" in
  --status) MODE="status" ;;
  --test) MODE="test" ;;
  --dry-run) MODE="dry" ;;
  "") ;;
  *) echo "Option inconnue : $1" >&2; exit 2 ;;
esac

if [ "$MODE" != "status" ] && [ "$MODE" != "dry" ] && [ -z "$WEBHOOK" ] && [ -z "$EMAIL" ] && [ -z "$TIMON_URL" ]; then
  echo "ERREUR : aucun canal d'alerte (ALERT_WEBHOOK_URL, TIMON_WEBHOOK_URL ou ALERT_EMAIL) dans $CONFIG." >&2
  exit 2
fi
if [ -n "$TIMON_URL" ] && [ -z "$TIMON_SECRET" ]; then
  echo "ERREUR : TIMON_WEBHOOK_URL est défini sans TIMON_WEBHOOK_SECRET dans $CONFIG." >&2
  exit 2
fi

mkdir -p "$STATE_DIR" 2>/dev/null && chmod 700 "$STATE_DIR" 2>/dev/null
STATE_FILE="$STATE_DIR/state"
[ -f "$STATE_FILE" ] && . "$STATE_FILE"
LAST_STATUS="${LAST_STATUS:-OK}"
LAST_ALERT="${LAST_ALERT:-0}"
LAST_FINGERPRINT="${LAST_FINGERPRINT:-}"
LAST_RESTARTS="${LAST_RESTARTS:-}"

save_state() {
  {
    echo "LAST_STATUS='$1'"
    echo "LAST_ALERT='$2'"
    echo "LAST_FINGERPRINT='$3'"
    echo "LAST_RESTARTS='$4'"
  } > "$STATE_FILE"
}

# ---------------------------------------------------------------- contrôles
PROBLEMS=()
RESTARTS="$LAST_RESTARTS"
NOW="$(date +%s)"

INSPECT="$("$DOCKER" inspect -f '{{.State.Status}} {{.State.Restarting}} {{.RestartCount}}' "$CONTAINER" 2>/dev/null)"
if [ -z "$INSPECT" ]; then
  PROBLEMS+=("conteneur $CONTAINER introuvable (docker inspect a échoué)")
else
  read -r C_STATUS C_RESTARTING RESTARTS <<<"$INSPECT"
  if [ "$C_STATUS" != "running" ]; then
    PROBLEMS+=("le conteneur est à l'état « $C_STATUS » au lieu de « running »")
  elif [ "$C_RESTARTING" = "true" ]; then
    PROBLEMS+=("le conteneur redémarre en boucle")
  fi
  if [ -n "$LAST_RESTARTS" ] && [ "$RESTARTS" -gt "$LAST_RESTARTS" ] 2>/dev/null; then
    PROBLEMS+=("le conteneur a redémarré $((RESTARTS - LAST_RESTARTS)) fois depuis la dernière vérification")
  fi

  LOGS="$("$DOCKER" logs --since "${HEARTBEAT_MAX_MIN}m" "$CONTAINER" 2>&1)"
  # Une passe terminée écrit « Passe Hermes terminée », « Hermes désactivé » ou une ligne par dossier.
  if ! printf '%s\n' "$LOGS" | grep -qE 'Passe Hermes terminée|Hermes désactivé|: (completed|disabled|locked|failed|case_not_found|stopped_injection),'; then
    PROBLEMS+=("aucune passe terminée depuis ${HEARTBEAT_MAX_MIN} minutes (worker bloqué ou arrêté ?)")
  fi
  ERRORS="$(printf '%s\n' "$LOGS" | grep -cE 'Passage Hermes échoué|run-hermes a échoué')"
  if [ "${ERRORS:-0}" -ge "$ERRORS_MAX" ]; then
    HINT=""
    printf '%s\n' "$LOGS" | grep -qiE 'permission denied' && HINT=" (droits PostgreSQL : « permission denied »)"
    [ -z "$HINT" ] && printf '%s\n' "$LOGS" | grep -qiE 'password authentication' && HINT=" (mot de passe de la base refusé)"
    [ -z "$HINT" ] && printf '%s\n' "$LOGS" | grep -qiE 'SELF_SIGNED|certificate' && HINT=" (certificat TLS de la base)"
    [ -z "$HINT" ] && printf '%s\n' "$LOGS" | grep -qiE 'checksum|intégrité' && HINT=" (migrations : checksum ou schéma)"
    [ -z "$HINT" ] && printf '%s\n' "$LOGS" | grep -qiE 'timeout|ETIMEDOUT|ECONNREFUSED' && HINT=" (base injoignable)"
    PROBLEMS+=("${ERRORS} passes en erreur sur les ${HEARTBEAT_MAX_MIN} dernières minutes${HINT}")
  fi
fi

if [ "$MODE" = "status" ]; then
  echo "Conteneur : $CONTAINER   état précédent : $LAST_STATUS"
  if [ "${#PROBLEMS[@]}" -eq 0 ]; then echo "OK : aucun problème détecté."; exit 0; fi
  for p in "${PROBLEMS[@]}"; do echo "PROBLÈME : $p"; done
  exit 1
fi

# ---------------------------------------------------------------- envoi
json_escape() { printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' | awk 'BEGIN{ORS="\\n"} {print}' | sed -e 's/\\n$//'; }

send() {   # $1 = titre, $2 = corps
  local title="$1" body="$2" ok=1
  local text="$title"$'\n'"$body"
  if [ "$MODE" = "dry" ]; then printf '%s\n' "$text"; return 0; fi
  if [ -n "$WEBHOOK" ]; then
    local payload
    payload="{\"content\":\"$(json_escape "$text")\",\"text\":\"$(json_escape "$text")\"}"   # Discord lit « content », Slack « text »
    "$CURL" -fsS -m 10 -H 'Content-Type: application/json' -d "$payload" "$WEBHOOK" >/dev/null 2>&1 && ok=0
  fi
  if [ -n "$TIMON_URL" ]; then
    # Corps JSON signé : HMAC-SHA256 hexadécimal du corps exact envoyé. Le secret passe par l'environnement (jamais par argv).
    local tpayload sig
    tpayload="{\"title\":\"$(json_escape "$title")\",\"body\":\"$(json_escape "$body")\",\"text\":\"$(json_escape "$text")\",\"host\":\"$(json_escape "$HOST_LABEL")\"}"
    local ts signed
    ts="$(date +%s)"
    if [ "$TIMON_ORDER" = "body_first" ]; then signed="$tpayload$TIMON_SEP$ts"; else signed="$ts$TIMON_SEP$tpayload"; fi
    sig="$(printf '%s' "$signed" | TIMON_KEY="$TIMON_SECRET" perl -MDigest::SHA=hmac_sha256_hex -e 'local $/; print hmac_sha256_hex(<STDIN>, $ENV{TIMON_KEY})' 2>/dev/null)"
    if [ -n "$sig" ]; then
      "$CURL" -fsS -m 10 -H 'Content-Type: application/json' -H "$TIMON_TS_HEADER: $ts" -H "$TIMON_HEADER: $TIMON_PREFIX$sig" --data-binary "$tpayload" "$TIMON_URL" >/dev/null 2>&1 && ok=0
    fi
  fi
  if [ -n "$EMAIL" ] && command -v "$MAIL" >/dev/null 2>&1; then
    printf '%s\n' "$body" | "$MAIL" -s "$title" "$EMAIL" >/dev/null 2>&1 && ok=0
  fi
  [ "$ok" -eq 0 ] || echo "ERREUR : l'alerte n'a pas pu être envoyée (webhook ou e-mail en échec)." >&2
  return "$ok"
}

stamp() { date '+%Y-%m-%d %H:%M:%S %Z'; }

if [ "$MODE" = "test" ]; then
  send "Hermes : message de test" "Canal d'alerte opérationnel (hôte $HOST_LABEL, $(stamp))."
  exit $?
fi

if [ "${#PROBLEMS[@]}" -eq 0 ]; then
  if [ "$LAST_STATUS" = "PROBLEM" ]; then
    send "Hermes : rétabli" "Le worker fonctionne de nouveau (hôte $HOST_LABEL, $(stamp))." && save_state OK 0 "" "$RESTARTS"
  else
    save_state OK "$LAST_ALERT" "" "$RESTARTS"
  fi
  # Signal de vie externe (service de type healthchecks.io) : son absence prévient si le VPS ou cron s'arrête.
  [ "$MODE" = "check" ] && [ -n "$HEARTBEAT_URL" ] && "$CURL" -fsS -m 10 "$HEARTBEAT_URL" >/dev/null 2>&1
  exit 0
fi

FINGERPRINT="$(printf '%s\n' "${PROBLEMS[@]}" | cksum | cut -d' ' -f1)"
BODY="Hôte : $HOST_LABEL ($(stamp))"$'\n'
for p in "${PROBLEMS[@]}"; do BODY+="- $p"$'\n'; done
BODY+="Vérifier : cd ~/lrp/deploy/ovh && ./deploy.sh --status"

AGE=$(( NOW - LAST_ALERT ))
if [ "$LAST_STATUS" != "PROBLEM" ] || [ "$FINGERPRINT" != "$LAST_FINGERPRINT" ] || [ "$AGE" -ge $(( REMINDER_MIN * 60 )) ]; then
  TITLE="Hermes : PROBLÈME"
  [ "$LAST_STATUS" = "PROBLEM" ] && [ "$FINGERPRINT" = "$LAST_FINGERPRINT" ] && TITLE="Hermes : PROBLÈME persistant"
  if send "$TITLE" "$BODY"; then
    [ "$MODE" = "dry" ] || save_state PROBLEM "$NOW" "$FINGERPRINT" "$RESTARTS"
  else
    # Échec d'envoi : état inchangé, nouvel essai à la prochaine vérification.
    [ "$MODE" = "dry" ] || save_state "$LAST_STATUS" "$LAST_ALERT" "$LAST_FINGERPRINT" "$RESTARTS"
  fi
else
  save_state PROBLEM "$LAST_ALERT" "$FINGERPRINT" "$RESTARTS"
fi
exit 1
