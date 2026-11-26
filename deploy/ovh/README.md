# Déploiement sur VPS OVH (France)

Docker Compose orchestre quatre services : `app` (application), `hermes` (worker administratif), `clamav` (antivirus) et `caddy` (HTTPS).

**État de ce dossier : préparé, non testé.** Docker n'est pas installé sur la machine de développement : aucun fichier d'ici n'a été exécuté. Le premier déploiement sert de test, idéalement sur un VPS de préproduction. Points à vérifier en premier : démarrage de ClamAV et son socket, connexion TLS à PostgreSQL, accès S3.

## Ce qu'il faut avant de commencer

| Élément | Pourquoi | Note |
|---|---|---|
| VPS avec Docker et Docker Compose v2 | exécution | taille et offre : à choisir, rien n'est chiffré ici |
| Nom de domaine pointant vers le VPS (enregistrement A) | certificat HTTPS automatique | ports 80 et 443 ouverts |
| PostgreSQL managé en France/UE | l'application exige TLS strict en production | ex. offre PostgreSQL d'OVH ; non vérifiée ici |
| Stockage objet compatible S3 en France/UE | `STORAGE_BACKEND=s3` est obligatoire en production | ex. Object Storage d'OVH (endpoint à relever dans leur console) |
| Certificat racine du PostgreSQL | vérification TLS | à copier dans `deploy/ovh/secrets/db-ca.pem` |

L'application refuse de démarrer en production si le stockage local, la base sans TLS ou un antivirus en TCP clair sont configurés. Aucune option ne désactive ces gardes.

## Déployer

Sur le VPS :

```bash
git clone <URL du dépôt> lrp && cd lrp/deploy/ovh
cp .env.production.example .env.production
chmod 600 .env.production
mkdir -p secrets && cp /chemin/vers/ca-postgres.pem secrets/db-ca.pem
nano .env.production        # remplacer toutes les valeurs REPLACE_*
./deploy.sh
```

`deploy.sh` s'arrête avec un message clair si une valeur `REPLACE_*` reste, si le certificat de base manque, ou si `ENABLE_DEMO_AUTH` n'est pas `"false"`. Il construit l'image, attend que ClamAV soit `healthy`, lance les migrations, démarre les services, puis vérifie `/api/v1/health`.

État des services : `./deploy.sh --status`. Journaux : `docker compose --env-file .env.production logs -f app` (ou `hermes`, `clamav`).

## Secrets

- Générer : `openssl rand -hex 48` (`SESSION_SECRET`), `openssl rand -hex 32` (`DOC_ENCRYPTION_MASTER_KEY`).
- `.env.production` et `secrets/` sont ignorés par git. Ne les commitez jamais.
- Sauvegardez `DOC_ENCRYPTION_MASTER_KEY` hors du serveur : sans elle, les pièces chiffrées sont illisibles.

## Hermes

- Le service `hermes` tourne en continu mais ne fait rien tant que `HERMES_ENABLED` n'est pas `"true"`. Il se désactive aussi par l'interrupteur d'arrêt de la console (administrateur).
- Étape 1 : modèle factice (`HERMES_MODEL="fake"`), aucune sortie vers un service externe. Hermes propose seulement ; Maître Jean-Marie approuve dans l'onglet « Propositions ».
- Garder `GEMINI_API_KEY` **vide** tant que la pseudonymisation n'est pas codée : avec une clé, les pièces complètes partiraient chez Google (voir `founder/hermes-architecture.md`, section 6).
- Pour activer : passer `HERMES_ENABLED="true"` dans `.env.production`, puis `docker compose --env-file .env.production up -d hermes`.

## Mises à jour

```bash
git pull && cd deploy/ovh && ./deploy.sh
```

Les migrations sont appliquées avant le redémarrage. Pas de retour arrière automatique : pour revenir en arrière, `git checkout <commit précédent>`, `./deploy.sh`, et `node dist-server/scripts/migrate.mjs down` si une migration doit être annulée.

## Limites connues

- `clamav/clamav:stable` n'est pas épinglé : fixer un tag ou un digest après le premier déploiement réussi.
- `clamd.conf` (socket Unix partagé, `LocalSocketMode 666` dans un volume privé) n'est pas testé. Si l'application répond « Service antivirus indisponible », vérifier le socket : `docker compose exec clamav ls -l /run/clamav`.
- Aucune sauvegarde de base ni de stockage n'est configurée ici : à régler côté fournisseur.
- Pas de supervision ni d'alerte. Pas de plan de reprise documenté.
- Les textes légaux (hébergement, sous-traitants) restent à valider avec le juriste.
