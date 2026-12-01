# Environnements et projets Supabase

Décision du 2026-12-01 : le projet Supabase `viubgqcafpvmbkxprcxv`, renommé **`lrp-production`** dans la console, est la **production**. Il n'existe plus de projet staging. Le dépôt l'appelait « staging » jusque-là.

| Environnement | Base | `APP_ENV` | Remarques |
|---|---|---|---|
| Production | Supabase `lrp-production` (`viubgqcafpvmbkxprcxv`) | `production` | Netlify (API et front), VPS OVH (worker Hermes). Données réelles |
| Tests PostgreSQL distants | Supabase `lrp-test` (`afugxnknltuphtmhpdwn`) | `test` (avec `NODE_ENV=test`) | Seule base où les tests destructifs sont autorisés, avec marqueur et gardes |
| Tests PostgreSQL en CI | Conteneur éphémère | `test` | Aucun secret |
| Développement local | SQLite `data/platform.db` ou `.hermes-test/` | `development` | `DATABASE_URL` en commentaire dans `.env` |
| Staging | **Aucun** | `staging` | Refusé tant qu'un projet distinct n'est pas désigné par `STAGING_SUPABASE_REF` |

## Ce que le code impose
- `viubgqcafpvmbkxprcxv` est protégé en dur (`KNOWN_PRODUCTION_SUPABASE_REF`, `BUILTIN_PROTECTED_SUPABASE_REFS`) : aucun test destructif ne peut le viser. `KNOWN_STAGING_SUPABASE_REF` n'est qu'un ancien nom de la même valeur, conservé pour compatibilité.
- Toute migration (`up`, `down`, `status`) qui le vise exige `APP_ENV=production`. Un `.env` local mal réglé est donc refusé.
- `migrate:down` est interdit sur cette base, quelle que soit la configuration.
- En `APP_ENV=production`, `PRODUCTION_SUPABASE_REF` doit être renseignée explicitement (pas de valeur par défaut) et la cible de la migration doit lui correspondre.
- `APP_ENV=staging` exige `STAGING_SUPABASE_REF`, distinct de la production et du projet de test. Sans projet staging, la commande est refusée.
- `PRODUCTION_MIGRATION_DATABASE_URL` entre dans les contrôles de collision avec `TEST_DATABASE_URL`.

## Variables à régler
Netlify et le worker Hermes (VPS) : `APP_ENV=production`, `NODE_ENV=production`, `PRODUCTION_SUPABASE_REF=viubgqcafpvmbkxprcxv`, `PROTECTED_SUPABASE_REFS=viubgqcafpvmbkxprcxv`. Le modèle complet est `.env.production.example` (anciennement `.env.staging.example`). La valeur `viubgqcafpvmbkxprcxv` n'est pas un secret.

GitHub (Settings, puis Environments) : créer l'environnement **`production`** avec une approbation manuelle obligatoire, puis :

| Nom | Type | Rôle |
|---|---|---|
| `PRODUCTION_MIGRATION_DATABASE_URL` | secret de l'environnement | URL du pooler Supabase en mode session (5432), rôle privilégié de migration |
| `NETLIFY_AUTH_TOKEN` | secret | Déploiement Netlify (déjà utilisé) |
| `NETLIFY_PRODUCTION_SITE_ID` | secret | Remplace `NETLIFY_STAGING_SITE_ID` |
| `SUPABASE_ROOT_CA` | secret | Autorité de certificat Supabase (déjà utilisé) |
| `PRODUCTION_APP_URL` | variable | Adresse du site pour le test de santé après déploiement (facultatif) |

Les anciens `STAGING_MIGRATION_DATABASE_URL`, `NETLIFY_STAGING_SITE_ID`, `STAGING_APP_URL` et l'environnement `staging` ne sont plus utilisés : à supprimer une fois la production en place.

## Déployer en production
Le workflow `migrate-and-deploy-production` se lance **à la main** (Actions, « Run workflow » sur `main`, case `run_production_deploy`). Il attend les tests (`verify-and-build`, `pg-ephemeral-tests`), l'approbation de l'environnement `production`, puis exécute `migrate:up:prod`, déploie sur Netlify et teste `/api/v1/health`. Il n'a jamais été exécuté : le premier lancement est un essai réel sur la base de production, donc à faire avec une sauvegarde de la base fraîche (`backup-database.sh`).

## Nom du bucket
Le bucket S3 de production s'appelle encore `patrimoine-staging-documents-private`, du temps où le projet était « staging ». Le renommer exigerait de migrer les objets : ce n'est pas fait et sans conséquence fonctionnelle.
