# Rapport de Remédiation Sécurité — La Route du Patrimoine (Lots S1 à S6)

**Dépôt de référence** : `cyclesdart/Maitre-Jean-Marie` (branche `main`)  
**Audit de référence** : commit `9454d98a6ca8c153adcb88d4bbb9042a620a4c75`  
**Environnement cible validé localement** : SQLite isolé + serveur HTTP éphémère + contrats PostgreSQL/Supabase (`001` à `005`)  
**Restriction stricte respectée** : aucune migration, connexion ou opération n'a été exécutée sur Supabase **staging** (`viubgqcafpvmbkxprcxv`) ni **production**.

---

## 1. Synthèse exécutive des correctifs S1 à S6

### Lot S1 — Protection absolue contre toute destruction de base Supabase staging / production
- **Registre fail-closed des projets protégés (`server/config.ts`)** :
  - `AUTHORIZED_TEST_SUPABASE_REF = 'afugxnknltuphtmhpdwn'` (`lrp-test`)
  - `KNOWN_STAGING_SUPABASE_REF = 'viubgqcafpvmbkxprcxv'` (`lrp-staging`) intégré en dur dans `BUILTIN_PROTECTED_SUPABASE_REFS` (impossible à désactiver par omission d'env) + fusion avec `PROTECTED_SUPABASE_REFS` et `PRODUCTION_SUPABASE_REF`.
- **Contrôles obligatoires (`assertDestructiveTestEnvironmentSafe`, `verifyPgServerTestTargetIdentity`, `assertSafeMigrationTarget`)** :
  - Exigence stricte de `NODE_ENV=test`, refus si `APP_ENV=staging|production` ou `STAGING_STRICT=true`.
  - Refus si `EXPECTED_TEST_SUPABASE_REF` ou `PROTECTED_SUPABASE_REFS` sont absents/vides, ou si l'URL n'expose pas de ref Supabase identifiable.
  - Détection de collision cross-host/cross-port (`:5432`, `:6543`, `db.*.supabase.co`) vis-à-vis de `DATABASE_URL` / `STAGING_*`.
  - Vérification SQL en lecture seule (`current_database()`, `current_user`, `application_name`, `lrp_environment_guard`) côté PostgreSQL avant toute réinitialisation dans `tests/pg-migrations.test.ts` et `tests/e2e-infra.test.ts`.
  - `scripts/migrate.ts` bloque `migrate:down` en production et le bloque par défaut sur staging.

### Lot S2 & S2-BIS — Isolation des acteurs, cycle utilisateur & intégrité documentaire inter-dossiers
- **Moteur d'autorisation centralisé (`server/authz.ts`)** :
  - `authorizeCaseAccess()` remplace les contrôles ad-hoc `req.user.role === 'user'` sur l'ensemble des routes (`/cases/*`, `/requirements/*`, `/documents/*`, `/facilitation/*`, `/transmissions/*`, `/chat/ask` RAG).
  - Politique **deny-by-default** : rejet des rôles absents de `KNOWN_USER_ROLES` et des comptes supprimés (`deleted_at`) ou désactivés (`disabled_at`).
  - Rôle `professional` : accès strictement limité à `read` et `message` sur les dossiers explicitement affectés dans `case_assignments` (`scope_status = 'ACTIVE'`, par `assignee_user_id` ou `organization_id`) avec `professional_accounts.access_active = 1`.
  - Rôle `facilitator` : contrôle `facilitators.active = 1`, gestion de `restricted_scope = 1` sur `listCasesForActor()` et `GET /api/v1/analysis/exceptions`.
- **Cycle de vie administrateur (`server/routes.ts`, `server/security.ts`)** :
  - Nouveaux endpoints admin : `POST /api/v1/admin/case-assignments`, `POST /api/v1/admin/users/:id/disable` (révoque instantanément les JWT en incrémentant `token_version` + `disabled_at` dans une transaction auditée), `POST /api/v1/admin/users/:id/enable`.
  - `resolveVerifiedUserFromRequest()`, `/users/login` et `/users/demo-session` refusent les comptes désactivés (`disabled_at`) et rôles inconnus.
- **Intégrité cross-case (`migrations/*/003_lot_s2_isolation_integrity.*`, `server/routes.ts`, `server/migrations.ts`)** :
  - Vérification stricte de `requirementId` dans `caseId` **avant** scan ClamAV / chiffrement / stockage / IA dans `POST /api/v1/documents/upload`, avec refus `409` si la pièce requise est déjà `HUMAN_VALIDATED`.
  - Mise à jour conditionnelle `WHERE id = ? AND case_id = ?` (`rowCount === 1`) lors de l'upload et de `/facilitation/validate-document`.
  - Contraintes base de données : index uniques composites `(id, case_id)`, clés étrangères composites en PostgreSQL et triggers `BEFORE INSERT/UPDATE` bidirectionnels en SQLite & PostgreSQL sur `documents`, `document_requirements`, `validations`, `transmissions` et `sale_proof_history`.
  - Correction de `splitSqlStatements()` dans `server/migrations.ts` pour gérer correctement l'imbrication `CASE ... END;` à l'intérieur des triggers SQLite `BEGIN ... END;`.

### Lot S3 — Moindre privilège PostgreSQL, RLS Supabase & fonctions SQL
- **Migrations `004_lot_s3_supabase_rls.{up,down}.sql` & `005_lot_s4_s5_rate_quota.up.sql`** :
  - `REVOKE ALL` sur les tables, séquences, fonctions et `ALTER DEFAULT PRIVILEGES` pour `PUBLIC`, `anon` et `authenticated` (plus `REVOKE USAGE ON SCHEMA public`).
  - `ENABLE ROW LEVEL SECURITY` (default-deny sans policy Data API) activé sur les **35 tables** du schéma (`schema_migrations` + 34 tables applicatives).
  - Fonctions triggers en `003` déclarées en `SECURITY INVOKER` avec `SET search_path = pg_catalog, public` (aucune fonction `SECURITY DEFINER`).
  - Audit détaillé et requêtes de vérification en lecture seule documentés dans `docs/security/SUPABASE_PRIVILEGES_AUDIT.md`.

### Lot S4 — Durcissement environnement, verrouillage des comptes démo & rate limiting distribué
- `isStrictSecurityEnv()` couvre désormais `APP_ENV=production` même si `NODE_ENV` diffère ; `isDemoOrSeedBlockedEnv()` et `assertStartupSeedAllowed()` interdisent `SEED_ON_STARTUP=true` et `seedDatabaseIfEmpty()` en staging/production.
- `scripts/migrate-sqlite-to-pg.ts` inclut les 34 tables applicatives et bloque l'import de comptes de démonstration vers staging/production (`assertSourceFreeOfDemoAccountsForStrictEnv()`).
- `getTrustProxyConfig()` & `app.set('trust proxy', ...)` configurables pour Cloud Run.
- Rate limiter distribué (`server/security.ts`) persistant dans `rate_limit_buckets` (migration `005`), transactionnel (`pg_advisory_xact_lock` côté PG, `AsyncLocalStorage` + `txMutex` côté SQLite) et fail-closed (`503`) en environnement strict.

### Lot S5 — Intégrité métier : Preuves de vente, Audit Fail-Closed & Quotas IA Atomiques
- **Preuves de vente (`src/shared/workflow.ts`, `src/shared/types.ts`, `server/routes.ts`, `src/components/FacilitatorDashboard.tsx`)** :
  - Une simple référence texte/regex sans document `CLEAN` + `HUMAN_VALIDATED` du même dossier ne peut **jamais** passer au stade `'JUSTIFIED'` ni valider `'VENTE RÉALISÉE'` (reste `'DECLARED'` au dépôt et renvoie HTTP `422` + trace `'REJECTED'` dans `sale_proof_history` à la tentative de validation).
  - Traçabilité enrichie via `sale_external_verification_status` et `sale_external_verification_note`.
- **Audit fail-closed (`server/security.ts`, `server/routes.ts`)** :
  - `writeAuditLog()` échoue en mode fail-closed (`AUDIT_LOG_FAILURE`) par défaut sur les opérations critiques et accepte un client transactionnel (`client: tx`) pour annuler la mutation en cas d'indisponibilité de l'audit.
  - Ajout d'audit explicite sur `/facilitation/messages`, `/facilitation/send-reminder`, `/media/articles` et `/admin/*`.
  - Ajout d'un wrapper async Express 4 + middleware d'erreur JSON dans `server/routes.ts` pour éviter toute requête bloquée en cas de rejet asynchrone.
- **Quotas IA atomiques (`server/aiQuota.ts`, `server/db.ts`)** :
  - `reserveAiQuotaSlot()` / `finalizeAiQuotaReservation()` / `releaseAiQuotaReservation()` utilisent `reservation_state IN ('RESERVED', 'COMMITTED')` à l'intérieur d'une transaction sérialisée (`AsyncLocalStorage` + `txMutex` SQLite / `pg_advisory_xact_lock` PG), éliminant la race condition TOCTOU sous appels parallèles.

### Lot S6 — Lockfile, Packaging Cloud Run & CI/CD Staging
- Alignement de `package.json` (`"esbuild": "^0.28.0"`) et génération de `package-lock.json` (`npm ci --dry-run` validé à 0 erreur).
- Durcissement de `.github/workflows/ci-cd-staging.yml` : exécution `npm ci`, `npm run lint`, `npm test`, `npm run build`, vérification `docker build`, isolation stricte de `pg-integration-tests` sur `lrp-test` (`afugxnknltuphtmhpdwn`), et exécution de `npm run migrate:up:prod` avant déploiement staging.

---

## 2. Prérequis opérationnels avant passage sur `lrp-staging` & `production`

1. **Variables / Secrets GitHub Actions** :
   - Vérifier la présence de `TEST_DATABASE_URL` (`lrp-test` = `afugxnknltuphtmhpdwn`), `STAGING_MIGRATION_DATABASE_URL` (`lrp-staging` = `viubgqcafpvmbkxprcxv`, port Session Pooler `:5432`), `SUPABASE_ROOT_CA`, et renseigner la variable `PRODUCTION_SUPABASE_REF` pour l'inclure automatiquement dans `PROTECTED_SUPABASE_REFS`.
2. **Validation PostgreSQL réelle sur `lrp-test` uniquement** :
   - Exécuter le job CI `pg-integration-tests` (ou localement avec `TEST_DATABASE_URL` pointant vers `afugxnknltuphtmhpdwn`) pour valider les migrations `003`, `004`, `005`, l'assertion `rowsecurity = false` (= 0), les contraintes/triggers PG cross-case et le rollback `005 -> 001`.
3. **Vérification Docker réelle en CI** :
   - Le sandbox local ne disposant pas du daemon Docker, le step `docker build --no-cache` ajouté dans `.github/workflows/ci-cd-staging.yml` assurera la validation réelle de l'image Cloud Run dès le push.
4. **Configuration Runtime Staging/Production** :
   - Vérifier `APP_ENV=staging` (ou `production`), `ENABLE_DEMO_AUTH=false`, `SEED_ON_STARTUP=false`, `TRUST_PROXY=1` (ou nombre exact de proxys Cloud Run/Load Balancer).
