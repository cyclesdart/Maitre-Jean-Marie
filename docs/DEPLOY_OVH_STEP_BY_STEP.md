# Déployer Hermes sur le VPS OVH (pas à pas)

Ce guide déploie **uniquement le worker Hermes**. L'application (front + API) reste sur Netlify, la base sur Supabase.

**État :** préparé, non testé. Docker n'est pas installé sur la machine de développement, donc rien de `deploy/ovh/` n'a été exécuté. Le premier déploiement sert de test. Les écrans de Supabase, Netlify et OVH changent : les chemins de menu ci-dessous sont à vérifier dans leur documentation.

## 1. Qui fait quoi

| Élément | Hébergé sur | Rôle |
|---|---|---|
| Application (front + API) | Netlify | Console du facilitateur, approbation et exécution des propositions, interrupteur d'arrêt |
| Base de données | Supabase (PostgreSQL) | Dossiers, `hermes_actions`, audit |
| Worker Hermes | VPS OVH | Lit les dossiers, **écrit seulement des propositions** (PROPOSED) |

Le worker **ne parle pas à Netlify** à l'étape 1 : il lit et écrit directement dans la base Supabase. Le lien avec Netlify passe donc par la base :

```
Worker OVH --écrit--> hermes_actions (Supabase) <--lit/décide-- Application Netlify <-- Maître Jean-Marie
```

L'approbation et l'exécution d'une relance se font dans l'application Netlify, jamais sur le VPS. Si le VPS est compromis, il peut écrire des propositions, mais ne peut ni envoyer de message ni changer un statut sans clic humain.

## 2. Prérequis côté Netlify et Supabase (avant le VPS)

1. **Fusionner le code dans `main`** et laisser Netlify redéployer : les routes `/facilitation/propositions` et l'onglet « Propositions » doivent exister.
2. **Appliquer la migration 012 sur Supabase** depuis votre machine (pas depuis le VPS) :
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
2. Exécutez le script. La dernière requête affiche 14 lignes : la colonne `ok` doit être `true` partout.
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

Il construit l'image, démarre le worker, attend 15 secondes et vérifie qu'il tourne. Si la migration 012 manque, le worker s'arrête avec « Schéma base de données non initialisé » : appliquez-la (section 2) puis relancez.

Commandes utiles : `./deploy.sh --status` (état et journal), `./deploy.sh --stop`.

## 6. Activer Hermes (par paliers)

1. Worker démarré avec `HERMES_ENABLED="false"` : il tourne mais ne fait rien (le journal le dit).
2. Passer `HERMES_ENABLED="true"` dans `.env.production`, puis `./deploy.sh`.
3. Dans l'application Netlify, connexion facilitateur, onglet **« Propositions »** : les propositions apparaissent après un passage du worker (toutes les 5 minutes par défaut).
4. Mettre `HERMES_ENABLED="true"` sur Netlify (section 2, étape 3) avant d'approuver une relance, sinon l'exécution reste en attente.
5. L'administrateur peut tout arrêter à tout moment avec « Arrêter l'automatisation » : le worker le relit à chaque passage.

À l'étape 1, le modèle est factice (`HERMES_MODEL="fake"`) : aucun appel externe, aucun fichier envoyé à un tiers.

## 7. Contrôles et exploitation

- Journal : `docker compose --env-file .env.production logs -f hermes`.
- Mise à jour : `git pull && cd deploy/ovh && ./deploy.sh`.
- Si le schéma de la base change, appliquer les migrations **avant** de redémarrer le worker (depuis votre machine, section 2).
- Pas de supervision ni d'alerte en place : si le worker tombe, personne n'est prévenu. À prévoir.
- Pas de sauvegarde sur le VPS : il ne stocke rien (tout est dans Supabase).

## 8. Points ouverts et risques à connaître

1. **Droits de la base : rôle `hermes_worker`.** Ne mettez **pas** la `DATABASE_URL` de l'application sur le VPS : elle donne tous les droits. Le script [`deploy/ovh/hermes_worker_role.sql`](../deploy/ovh/hermes_worker_role.sql) crée un rôle limité (lecture des tables de dossiers, insertion dans `hermes_actions` et `audit_logs`, verrous dans `hermes_settings`, aucune modification de dossier, aucun accès aux mots de passe). Il est **non testé** : à exécuter d'abord sur le projet de test, puis en production, après avoir vérifié que Supabase accepte un rôle `BYPASSRLS`. Voir la section 4 bis.
   **Limite restante :** le worker lit encore des données personnelles (texte OCR des pièces, noms, messages des héritiers) parce que `getCaseDetail` charge tout le dossier. Un rôle limité réduit ce qu'un vol d'identifiants permet d'écrire, pas ce qu'il permet de lire. Une lecture dédiée aux seules colonnes utiles est un chantier à part.
2. **Antivirus de l'application Netlify.** Une fonction Netlify ne peut pas faire tourner ClamAV. En production, le code exige un accès à un serveur clamd **par TLS** (`CLAMAV_HOST` avec `CLAMAV_TLS=true`) ou par socket Unix. Aucun clamd distant n'est défini dans l'infrastructure décrite : sans lui, le dépôt de pièces reste bloqué (fail-closed). Décision ouverte ; le VPS OVH pourrait l'héberger, mais ce n'est pas ce guide.
3. **Gemini.** Garder `GEMINI_API_KEY` vide, sur le VPS et sur Netlify, tant que la pseudonymisation n'existe pas : avec une clé, les pièces complètes partent chez Google.
4. **Délai de relance** (168 h par défaut) : valeur provisoire, à fixer avec le juriste.
5. **Textes légaux** (hébergeurs, sous-traitants) : à valider avec le juriste.
