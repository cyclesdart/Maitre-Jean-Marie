# Déployer Hermes sur le VPS OVH (pas à pas)

Ce guide déploie **uniquement le worker Hermes**. L'application (front + API) reste sur Netlify, la base sur Supabase.

**État :** déployé et exploité depuis le 2026-11-26 (modèle réel DeepSeek, lecture minimale D17 appliquée le 2026-11-28). Docker n'est pas installé sur la machine de développement : tout ce qui touche `deploy/ovh/` se vérifie sur le VPS. Les écrans de Supabase, Netlify et OVH changent : les chemins de menu ci-dessous sont à vérifier dans leur documentation.

## 1. Qui fait quoi

| Élément | Hébergé sur | Rôle |
|---|---|---|
| Application (front + API) | Netlify | Console du facilitateur, approbation et exécution des propositions, interrupteur d'arrêt |
| Base de données | Supabase (PostgreSQL) | Dossiers, `hermes_actions`, audit |
| Worker Hermes | VPS OVH | Lit les dossiers, **écrit seulement des propositions** (PROPOSED) |

Le VPS héberge aussi, **hors de ce dépôt**, un conteneur FreeLLMAPI et un reverse proxy Caddy, et sert à d'autres activités du fondateur : ne supposez pas que le serveur n'exécute que Hermes (voir `deploy/ovh/README.md`).

Le worker **ne parle pas à Netlify** à l'étape 1 : il lit et écrit directement dans la base Supabase. Le lien avec Netlify passe donc par la base :

```
Worker OVH --écrit--> hermes_actions (Supabase) <--lit/décide-- Application Netlify <-- Maître Jean-Marie
```

L'approbation et l'exécution d'une relance se font dans l'application Netlify, jamais sur le VPS. Si le VPS est compromis, il peut écrire des propositions, mais ne peut ni envoyer de message ni changer un statut sans clic humain.

## 2. Prérequis côté Netlify et Supabase (avant le VPS)

1. **Fusionner le code dans `main`** et laisser Netlify redéployer : les routes `/facilitation/propositions` et l'onglet « Propositions » doivent exister.
2. **Appliquer les migrations sur Supabase** depuis votre machine (pas depuis le VPS). Le worker attend le schéma complet (016 à ce jour) :
   - renseigner `MIGRATION_DATABASE_URL` (connexion directe ou session, pas le pooler en mode transaction sur le port 6543, que le script de migration refuse) ;
   - fournir le certificat racine de Supabase par `DATABASE_SSL_CA_PATH` (sans lui, la connexion échoue avec `SELF_SIGNED_CERT_IN_CHAIN`, comme lors du test précédent ; ne désactivez jamais la vérification TLS) ;
   - lancer `npm run migrate:status`, puis `npm run migrate:up`.
3. **Variable Netlify `HERMES_ENABLED="true"`** (Site configuration, Environment variables). Sans elle, l'application affiche « Automatisation désactivée » et **refuse d'exécuter** une proposition approuvée. Les propositions restent alors en attente.
4. **Vérifier la région du projet Supabase.** La souveraineté des données dépend de l'endroit où est la base, pas seulement du VPS. Si le projet n'est pas en UE, le VPS en France ne règle pas la question.

## 3. Préparer le VPS OVH

1. Commander un VPS (France). Choix d'offre, taille et prix : non évalués ici. Le worker est léger (un processus Node), mais je n'ai rien mesuré.
2. Se connecter en SSH, créer un utilisateur non root, **désactiver la connexion SSH par mot de passe** (clé uniquement), mettre à jour le système.
3. Pare-feu : n'autoriser en entrée que SSH (22). **Aucun autre port entrant** : le worker n'écoute rien. En sortie, il doit pouvoir joindre Supabase (ports 5432 ou 6543, selon la chaîne de connexion).
4. Installer Docker Engine et le plugin Compose v2 en suivant la documentation officielle Docker pour votre distribution.

## 4. Récupérer les deux éléments Supabase

- **`DATABASE_URL`** : la chaîne de connexion de la base. Mode de connexion : prenez celui que l'application utilise déjà sur Netlify, ou une connexion directe/session. À vérifier : le worker ouvre des transactions, donc évitez un mode qui ne les supporte pas.
- **Certificat racine** : le fichier PEM que Supabase fournit pour vérifier la connexion TLS (section SSL des réglages de base de données). À copier sur le VPS en `deploy/ovh/secrets/db-ca.pem`.

## 4 bis. Créer le rôle limité du worker

1. Dans l'éditeur SQL du projet **de test** (`lrp-test`), ouvrez `deploy/ovh/hermes_worker_role.sql`, générez un mot de passe (`openssl rand -base64 32 | tr -d '/+=' | cut -c1-40`) et remplacez `REPLACE_WITH_GENERATED_PASSWORD` **dans l'éditeur uniquement**.
2. Exécutez le script. La dernière requête affiche une ligne par vérification : la colonne `ok` doit être `true` partout. Pour un rôle déjà créé, voir `deploy/ovh/hermes_worker_minimal_read.sql` (passage à la lecture minimale par colonnes : déployer d'abord le nouveau code du worker, exécuter ensuite le script).
3. Supprimez la requête de l'historique de l'éditeur (elle contient le mot de passe).
4. Testez le worker contre `lrp-test` avec ce rôle (voir ci-dessous) avant de répéter l'opération en production.

**Chaîne de connexion du rôle.** Dans Supabase, la chaîne d'une connexion directe ou en mode session a la forme `postgresql://hermes_worker:<mot_de_passe>@<hôte>:5432/postgres`. Sur le pooler, l'utilisateur est suffixé par la référence du projet (`hermes_worker.<ref>`). Reprenez l'hôte et le port de la chaîne de l'application et changez seulement l'utilisateur et le mot de passe ; à vérifier dans le tableau de bord. Utilisez le mode session ou direct (port 5432), pas le mode transaction (6543) : le worker ouvre des transactions.

**Dans `.env.production` du VPS :**

```
DATABASE_URL="postgresql://hermes_worker:<mot_de_passe>@<hôte>:5432/postgres"
DATABASE_SSL="true"
DATABASE_SSL_REJECT_UNAUTHORIZED="true"
DATABASE_SSL_CA_PATH="/run/secrets/db-ca.pem"
```

Rien d'autre ne change. Le mot de passe du rôle n'est connu que de ce fichier (`chmod 600`) et de votre gestionnaire de mots de passe. Pour le changer : `ALTER ROLE hermes_worker PASSWORD '...'` puis mettre à jour le fichier et relancer `./deploy.sh`.

**Test contre `lrp-test`, depuis votre machine :** appliquez les migrations sur `lrp-test`, mettez la chaîne du rôle dans `DATABASE_URL`, puis `HERMES_ENABLED=true npx tsx scripts/run-hermes.ts`. Le résultat attendu est une ligne par dossier ; une erreur `permission denied for table …` indique un droit manquant dans le script.

## 5. Déployer

```bash
git clone <URL du dépôt> lrp && cd lrp/deploy/ovh
cp .env.production.example .env.production
chmod 600 .env.production
mkdir -p secrets && cp /chemin/vers/le-certificat.pem secrets/db-ca.pem
nano .env.production       # remplacer DATABASE_URL ; laisser HERMES_ENABLED="false" pour l'instant
./deploy.sh
```

`deploy.sh` s'arrête avec un message clair si :
- une valeur `REPLACE_*` reste ;
- `secrets/db-ca.pem` manque ;
- `DATABASE_SSL_REJECT_UNAUTHORIZED` n'est pas `"true"` ;
- `.env.production` contient `SESSION_SECRET`, `S3_SECRET_ACCESS_KEY`, `DOC_ENCRYPTION_MASTER_KEY` ou `GEMINI_API_KEY` : le worker n'en a pas besoin, ne les mettez pas sur ce serveur.

Il construit l'image, démarre le worker, attend 15 secondes et vérifie qu'il tourne. Si une migration manque, le worker s'arrête avec « Schéma base de données non initialisé » : appliquez-la (section 2) puis relancez.

Commandes utiles : `./deploy.sh --status` (état et journal), `./deploy.sh --stop`.

## 6. Activer Hermes (par paliers)

1. Worker démarré avec `HERMES_ENABLED="false"` : il tourne mais ne fait rien (le journal le dit).
2. Passer `HERMES_ENABLED="true"` dans `.env.production`, puis `./deploy.sh`.
3. Dans l'application Netlify, connexion facilitateur, onglet **« Propositions »** : les propositions apparaissent après un passage du worker (toutes les 5 minutes par défaut).
4. Mettre `HERMES_ENABLED="true"` sur Netlify (section 2, étape 3) avant d'approuver une relance, sinon l'exécution reste en attente.
5. L'administrateur peut tout arrêter à tout moment avec « Arrêter l'automatisation » : le worker le relit à chaque passage.

Le modèle est réglé par `HERMES_MODEL` : `"fake"` (déterministe, aucun appel externe, pour un premier démarrage) ou `"llm"` (fournisseurs de `HERMES_LLM_ORDER`, aujourd'hui DeepSeek seul ; les données envoyées sont pseudonymisées, voir `docs/FICHE_JURISTE_HERMES.md`).

## 7. Contrôles et exploitation

- Journal : `docker compose --env-file .env.production logs -f hermes`.
- Mise à jour : `git pull && cd deploy/ovh && ./deploy.sh`.
- Si le schéma de la base change, appliquer les migrations **avant** de redémarrer le worker (depuis votre machine, section 2).
- **Surveillance** : voir « Alertes » ci-dessous.
- Pas de sauvegarde sur le VPS : il ne stocke rien (tout est dans Supabase).

### Alertes (surveillance du worker)

`deploy/ovh/monitor-worker.sh` tourne par cron toutes les 5 minutes et envoie un message (webhook Discord ou Slack, e-mail facultatif) si le conteneur n'est plus `running`, redémarre en boucle, n'a terminé aucune passe depuis 15 minutes ou accumule des erreurs de passe. Il envoie un seul message par problème, un rappel toutes les heures tant qu'il dure, puis un message « rétabli ». Le message ne contient ni extrait de journal, ni URL, ni secret.

Installation sur le VPS, **après avoir déployé la version qui écrit le signal de vie** (`Passe Hermes terminée`, sans quoi les anciens journaux se lisent par les lignes de dossier) :

```bash
cd ~/lrp && git pull --ff-only origin main
cp deploy/ovh/hermes-monitor.env.example ~/.hermes-monitor.env
chmod 600 ~/.hermes-monitor.env
nano ~/.hermes-monitor.env          # renseigner ALERT_WEBHOOK_URL (et, si souhaité, HEARTBEAT_URL)
deploy/ovh/monitor-worker.sh --test      # un message de test doit arriver sur le canal
deploy/ovh/monitor-worker.sh --status    # doit afficher « OK : aucun problème détecté »
crontab -e                               # ajouter la ligne ci-dessous
```
```
*/5 * * * * PATH=/usr/local/bin:/usr/bin:/bin /home/ubuntu/lrp/deploy/ovh/monitor-worker.sh >> /home/ubuntu/hermes-monitor.log 2>&1
```
Vérifier l'alerte réelle : `./deploy.sh --stop`, attendre au plus 5 minutes (message « PROBLÈME »), puis `./deploy.sh` (message « rétabli »).

**Limite** : le script ne peut pas prévenir si le VPS entier ou cron s'arrête. Pour ce cas, renseigner `HEARTBEAT_URL` avec un service de signal de vie externe (type healthchecks.io) qui alerte quand les signaux cessent.

**Canal Timon (facultatif)** : renseigner `TIMON_WEBHOOK_URL` (ex. `http://127.0.0.1:3100/api/triggers/hooks/alerte-worker-ovh` par le tunnel SSH) et `TIMON_WEBHOOK_SECRET` dans `~/.hermes-monitor.env` (jamais dans le dépôt). Le script envoie un corps JSON `{title, body, text, host}` avec deux en-têtes : `X-Timon-Timestamp` (secondes) et `X-Timon-Signature` (HMAC-SHA256 hexadécimal de `timestamp.corps`; ordre et séparateur réglables par `TIMON_SIGNED_ORDER` / `TIMON_SIGNED_SEPARATOR`) (nom modifiable par `TIMON_SIGNATURE_HEADER`, préfixe par `TIMON_SIGNATURE_PREFIX`). Les canaux configurés sont cumulables.
## 8. Points ouverts et risques à connaître

1. **Droits de la base : rôle `hermes_worker`.** Ne mettez **pas** la `DATABASE_URL` de l'application sur le VPS : elle donne tous les droits. Le rôle limité ([`hermes_worker_role.sql`](../deploy/ovh/hermes_worker_role.sql)) n'écrit que dans `hermes_actions`, ses verrous et le journal d'audit, et ne lit que des **colonnes précises** (décision D17, `server/hermes/minimalRead.ts`) : plus de texte OCR, de noms, de messages d'héritiers, de noms de fichiers ni de destinataires, et aucun droit sur la table des utilisateurs. La liste de colonnes du code et les `GRANT` sont vérifiés identiques par un test. Reste à la charge du juriste le périmètre de la pseudonymisation des données envoyées au modèle : voir `docs/FICHE_JURISTE_HERMES.md`.
2. **Antivirus de l'application Netlify.** Une fonction Netlify ne peut pas faire tourner ClamAV. En production, le code exige un accès à un serveur clamd **par TLS** (`CLAMAV_HOST` avec `CLAMAV_TLS=true`) ou par socket Unix. Aucun clamd distant n'est défini dans l'infrastructure décrite : sans lui, le dépôt de pièces reste bloqué (fail-closed). Décision ouverte ; le VPS OVH pourrait l'héberger, mais ce n'est pas ce guide.
3. **Gemini.** Garder `GEMINI_API_KEY` vide, sur le VPS et sur Netlify, tant que la pseudonymisation n'existe pas : avec une clé, les pièces complètes partent chez Google.
4. **Délai de relance** (168 h par défaut) : valeur provisoire, à fixer avec le juriste.
5. **Textes légaux** (hébergeurs, sous-traitants) : à valider avec le juriste.

## 9. Stockage S3 des documents (SeaweedFS + Caddy, pile séparée)

Pile `deploy/ovh/docker-compose.seaweedfs.yml`, indépendante du worker. Netlify l'appelle en HTTPS (`https://s3.m432hz.com`). Seul Caddy publie des ports (80, 443) ; SeaweedFS reste sur le réseau Docker interne.

```bash
cd ~/lrp/deploy/ovh
cp .env.storage.example .env.storage && nano .env.storage           # ACME_EMAIL, S3_BUCKET
cp seaweedfs/s3.json.example secrets/s3.json && chmod 600 secrets/s3.json
nano secrets/s3.json            # clés générées (openssl rand), nom du bucket partout
./deploy-storage.sh && ./deploy-storage.sh --create-bucket
```

Le volume `seaweedfs-data` survit aux redémarrages, mais **n'est pas une sauvegarde** (perdu par `docker compose down -v`). Sauvegarde nocturne vers OVH Object Storage : voir `docs/BACKUP_STOCKAGE_OVH.md`. Netlify : `STORAGE_BACKEND=s3`, `S3_ENDPOINT=https://s3.m432hz.com`, `S3_REGION=us-east-1`, `S3_FORCE_PATH_STYLE=true`, `S3_SERVER_SIDE_ENCRYPTION=none`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`.

## 10. Antivirus ClamAV (pile séparée, TLS + certificat client)

Pile `deploy/ovh/docker-compose.clamav.yml` : `clamd` (réseau Docker interne) et un proxy nginx `stream` qui publie **3311** en TLS, avec certificat client obligatoire (mTLS). Caddy ne convient pas : l'API parle le protocole binaire de clamd, pas HTTP. Le conteneur ClamAV est plafonné en mémoire (`CLAMAV_MEM_LIMIT`, 2g par défaut) pour protéger Hermes et SeaweedFS.

**Sur ton poste** (jamais sur le VPS, jamais dans le dépôt) :
```bash
deploy/ovh/clamav/make-tls.sh            # écrit dans ~/clamav-tls : ca.key reste là
scp ~/clamav-tls/{ca.crt,server.crt,server.key} ubuntu@<vps>:~/lrp/deploy/ovh/secrets/clamav-tls/
```
**Sur le VPS** :
```bash
cd ~/lrp/deploy/ovh && chmod 600 secrets/clamav-tls/server.key
sudo ufw allow 3311/tcp
./deploy-clamav.sh            # puis ./deploy-clamav.sh --status
```
**Netlify** : `CLAMAV_HOST=clamav.m432hz.com`, `CLAMAV_PORT=3311`, `CLAMAV_TLS=true`, `CLAMAV_TLS_REJECT_UNAUTHORIZED=true`, `CLAMAV_TLS_SERVERNAME=clamav.m432hz.com`, `CLAMAV_TLS_CA` (contenu de `ca.crt`), `CLAMAV_TLS_CERT` (contenu de `client.crt`), `CLAMAV_TLS_KEY` (contenu de `client.key`, secret).

Le serveur utilise la CA privée (pas Let's Encrypt) : une seule racine de confiance, pas de partage de certificat avec Caddy. Les certificats valent 365 jours : renouveler avant l'échéance en relançant `make-tls.sh` (la CA est réutilisée), puis recopier et redéployer.
