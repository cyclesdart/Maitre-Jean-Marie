#!/usr/bin/env bash
# Génère l'autorité privée (CA), le certificat SERVEUR du proxy ClamAV et le certificat CLIENT de l'API.
# À lancer sur TON POSTE (pas sur le VPS), jamais dans le dépôt : la clé de la CA (ca.key) ne doit pas quitter ton poste.
#   ./make-tls.sh [dossier-de-sortie]      défaut : ~/clamav-tls  (refusé s'il est dans un dépôt Git)
# Réutilise la CA si elle existe déjà ; régénère toujours les certificats serveur et client.
# Variables : CLAMAV_TLS_HOST (défaut clamav.m432hz.com), CERT_DAYS (défaut 365).
set -euo pipefail

HOST="${CLAMAV_TLS_HOST:-clamav.m432hz.com}"
DAYS="${CERT_DAYS:-365}"
OUT="${1:-$HOME/clamav-tls}"
command -v openssl >/dev/null || { echo "ERREUR : openssl introuvable." >&2; exit 1; }

mkdir -p "$OUT"; chmod 700 "$OUT"
OUT="$(cd "$OUT" && pwd)"
if git -C "$OUT" rev-parse --show-toplevel >/dev/null 2>&1; then
  echo "ERREUR : $OUT est dans un dépôt Git. Choisissez un dossier hors dépôt." >&2; exit 1
fi
cd "$OUT"; umask 077

genkey() { openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out "$1"; }

cat > ca.cnf <<CNF
[req]
distinguished_name = dn
prompt = no
[dn]
CN = LRP ClamAV private CA
[v3_ca]
basicConstraints = critical,CA:true
keyUsage = critical,keyCertSign,cRLSign
subjectKeyIdentifier = hash
CNF
cat > server.ext <<CNF
basicConstraints = CA:false
keyUsage = critical,digitalSignature
extendedKeyUsage = serverAuth
subjectAltName = DNS:$HOST
CNF
cat > client.ext <<CNF
basicConstraints = CA:false
keyUsage = critical,digitalSignature
extendedKeyUsage = clientAuth
CNF

if [ ! -f ca.key ] || [ ! -f ca.crt ]; then
  genkey ca.key
  openssl req -x509 -new -key ca.key -days 3650 -config ca.cnf -extensions v3_ca -out ca.crt
  echo "CA créée (valable 10 ans)."
else
  echo "CA existante réutilisée."
fi

sign() {  # $1 = nom, $2 = CN, $3 = fichier d'extensions
  genkey "$1.key"
  openssl req -new -key "$1.key" -subj "/CN=$2" -out "$1.csr"
  openssl x509 -req -in "$1.csr" -CA ca.crt -CAkey ca.key -CAcreateserial -days "$DAYS" -sha256 -extfile "$3" -out "$1.crt" 2>/dev/null
  rm -f "$1.csr"
}
sign server "$HOST" server.ext
sign client "lrp-api-netlify" client.ext
rm -f ca.cnf server.ext client.ext ca.srl

openssl verify -CAfile ca.crt server.crt client.crt >/dev/null
chmod 600 ca.key server.key client.key; chmod 644 ca.crt server.crt client.crt

cat <<MSG

Fichiers dans $OUT (valables $DAYS jours, à renouveler avant échéance) :
  ca.crt, server.crt, server.key  -> à copier sur le VPS dans ~/lrp/deploy/ovh/secrets/clamav-tls/ (server.key en chmod 600)
  ca.crt (contenu)                -> Netlify : CLAMAV_TLS_CA
  client.crt (contenu)            -> Netlify : CLAMAV_TLS_CERT
  client.key (contenu, SECRET)    -> Netlify : CLAMAV_TLS_KEY
  ca.key                          -> reste ICI, hors Git, sauvegardé ailleurs (permet de renouveler les certificats)
MSG
