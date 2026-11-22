# Plan de Remédiation Sécurité — LA ROUTE DU PATRIMOINE (Lots S1 à S6)

**Dépôt de référence :** `cyclesdart/Maitre-Jean-Marie` (branche `main`)  
**Commit d'audit de base :** `9454d98a6ca8c153adcb88d4bbb9042a620a4c75`  
**Projets Supabase identifiés :**
- **TEST autorisé (tests PG destructifs) :** `afugxnknltuphtmhpdwn` (`lrp-test`)
- **STAGING protégé :** `viubgqcafpvmbkxprcxv` (`lrp-staging`)
- **PRODUCTION protégée :** à enregistrer formellement via `PROTECTED_SUPABASE_REFS` et `PRODUCTION_SUPABASE_REF` (registre fail-closed)

---

## 0. État réel du dépôt constaté (Étape A)

1. **Workspace local** : Aucun répertoire `.git` présent dans le sandbox de travail ; aucune modification locale existante à écraser. Le fichier `package-lock.json` est absent du workspace (seul `bun.lock` est présent), alors que `Dockerfile` et `.github/workflows/ci-cd-staging.yml` invoquent `npm ci`.
2. **Serveur & Runtime** : `server.ts`, `server/db.ts`, `server/config.ts`, `server/migrations.ts`, `server/antivirus.ts`, `server/storage.ts`, `server/cryptoEnvelope.ts` sont fonctionnels en dual-dialecte SQLite/PostgreSQL.
3. **Vulnérabilités et écarts confirmés avant remédiation** :
   - **S1** : `assertSafeTestDatabaseTarget()` et `assertDestructiveTestEnvironmentSafe()` acceptent une `TEST_DATABASE_URL` non vérifiée si `EXPECTED_TEST_SUPABASE_REF` ou `PROTECTED_SUPABASE_REFS` sont vides ; aucune vérification d'identité côté serveur PostgreSQL avant réinitialisation dans `tests/pg-migrations.test.ts` ; `scripts/migrate.ts down` et `scripts/migrate-sqlite-to-pg.ts` manquent de garde-fous explicites staging/prod ; `.github/workflows/ci-cd-staging.yml` n'injecte pas `EXPECTED_TEST_SUPABASE_REF` ni `PROTECTED_SUPABASE_REFS` dans `pg-integration-tests`.
   - **S2** : 7 endpoints dans `server/routes.ts` (lignes 778, 791, 807, 836, 1093, 1266, 1473) utilisent `req.user!.role === 'user' && detail.ownerUserId !== req.user!.id`, permettant au rôle `professional` (et tout rôle inconnu) d'accéder, déchiffrer, uploader, commenter ou déclarer une vente sur n'importe quel dossier tiers. Absence de périmètre `case_assignments` pour `professional` et `facilitator`, absence de contrôle `facilitators.active` et `users.disabled_at`, absence de filtrage `listCasesForActor()` pour `professional`, et `GET /analysis/exceptions` non scopé.
   - **S2-BIS** : `POST /documents/upload` et `POST /facilitation/validate-document` mettent à jour `document_requirements WHERE id = ?` sans `AND case_id = ?`, ni vérification préalable que `requirementId` appartient au `caseId`, est actif et compatible avec le document. Absence de contraintes composites `(id, case_id)` / triggers en base SQLite et PostgreSQL sur `documents`, `validations`, `transmissions`, `sale_proof_history`.
   - **S3** : Aucune migration PostgreSQL ne révoque les droits `PUBLIC`/`anon`/`authenticated`, n'active `ROW LEVEL SECURITY` sur les tables applicatives ni ne sécurise `ALTER DEFAULT PRIVILEGES` ou `search_path` / `SECURITY DEFINER`.
   - **S4** : `isStrictSecurityEnv()` oublie `getAppEnvironment() === 'production'`. `seedDatabaseIfEmpty()` et `SEED_ON_STARTUP=true` restent déclenchables même en production/staging. `scripts/migrate-sqlite-to-pg.ts` copie aveuglément tous les comptes de démo SQLite vers PostgreSQL. `rateLimit()` dans `server/security.ts` est purement en mémoire (non distribué sur Cloud Run). `resolveVerifiedUserFromRequest()` et `/users/login` ne bloquent pas les comptes désactivés (`disabled_at`).
   - **S5** : `validateSaleProofInput()` accepte une simple chaîne regex (8 caractères alphanumériques) sans pièce justificative validée humainement. `writeAuditLog()` avale les erreurs SQL en mode fail-open même sur actions critiques. `checkAiQuota()` / `recordAiUsage()` souffrent d'une race condition TOCTOU sous requêtes concurrentes.
   - **S6** : `package-lock.json` absent du workspace local, `.github/workflows/ci-cd-staging.yml` manque l'isolation complète `EXPECTED_TEST_SUPABASE_REF` / `PROTECTED_SUPABASE_REFS` / `STAGING_MIGRATION_DATABASE_URL`, l'exécution des tests de sécurité, et la validation packaging/Cloud Run.

---

## 1. Architecture de remédiation par lot

### Lot S1 — Protection absolue contre toute destruction de base staging / production
- **Fichiers modifiés** : `server/config.ts`, `scripts/migrate.ts`, `scripts/migrate-sqlite-to-pg.ts`, `tests/pg-migrations.test.ts`, `tests/e2e-infra.test.ts`, `.env.example`, `.env.staging.example`.
- **Fichiers créés** : `docs/security/DESTRUCTIVE_TEST_GUARD.md`, tests S1 dans `tests/security.test.ts`.
- **Mécanismes** :
  1. Registre intégré des refs protégées (`viubgqcafpvmbkxprcxv` pour staging + `PROTECTED_SUPABASE_REFS` + `PRODUCTION_SUPABASE_REF`) impossible à désactiver par omission.
  2. Obligation stricte pour tout test destructif PG (`assertDestructiveTestEnvironmentSafe`) : `NODE_ENV=test`, `APP_ENV` absent ou `'test'`, `STAGING_STRICT !== 'true'`, `TEST_DATABASE_URL` obligatoire, `EXPECTED_TEST_SUPABASE_REF` obligatoire et égal à `afugxnknltuphtmhpdwn` (pour la cible `lrp-test` ou l'identifiant test explicite validé), `PROTECTED_SUPABASE_REFS` obligatoire contenant `viubgqcafpvmbkxprcxv`, extraction et vérification d'identité de la cible (host, port, user/ref Supabase) et refus de toute URL non identifiable ou portant des marqueurs `staging`/`prod`.
  3. Vérification côté serveur PostgreSQL (`verifyPgServerTestTargetIdentity()`) avant tout `DROP` / `TRUNCATE` destructif dans `tests/pg-migrations.test.ts` et `tests/e2e-infra.test.ts` (`current_database()`, `current_user`, `inet_server_addr()`, contrôle du rôle/schéma et cohérence avec `EXPECTED_TEST_SUPABASE_REF`).
  4. Garde-fous dans `scripts/migrate.ts` (blocage `migrate:down` sur staging/production sauf override explicite documenté hors CI et jamais en production) et `scripts/migrate-sqlite-to-pg.ts` (refus de copie aveugle de comptes de démo vers staging/production).
- **Risques & Mitigations** : Les tests unitaires SQLite existants sans `TEST_DATABASE_URL` ne doivent pas échouer ; seuls les chemins PostgreSQL / destructifs exigent `TEST_DATABASE_URL` + `EXPECTED_TEST_SUPABASE_REF` + `PROTECTED_SUPABASE_REFS`.

### Lot S2 & S2-BIS — Isolation stricte, RBAC explicite & Intégrité documentaire cross-case
- **Migrations schéma (`003_lot_s2_isolation_integrity.{up,down}.sql`)** :
  - Ajout sur `users` : `disabled_at`, `disabled_reason`, `case_scope_mode`.
  - Nouvelle table `case_assignments` (`id`, `case_id`, `user_id`, `organization_id`, `actor_role`, `scope_status`, `granted_by`, `created_at`, `revoked_at`).
  - Unicité composite `(id, case_id)` sur `document_requirements` et `documents`.
  - Intégrité référentielle cross-case (FK composites en PG + triggers `BEFORE INSERT / UPDATE` en SQLite et PG) interdisant tout lien entre un document d'un dossier A et une exigence, validation, transmission ou preuve de vente d'un dossier B.
- **Politique d'autorisation centralisée (`server/authz.ts`)** :
  - `authorizeCaseAccess(actor, caseDetail, action)` avec refus explicite par défaut (`deny-by-default`) pour tout rôle inconnu ou compte désactivé.
  - Règles exactes :
    - `admin` : accès complet audité.
    - `facilitator` : requiert une fiche `facilitators` active (`active = 1`), et respecte les affectations si configurées (`case_assignments` ou périmètre actif).
    - `professional` : accès **uniquement** aux dossiers assignés explicitement dans `case_assignments` (par `user_id` actif ou `organization_id` rattachée au compte `professional_accounts` actif), et jamais en écriture administrative ou suppression RGPD d'un tiers.
    - `user` : accès strictement limité à `owner_user_id === actor.id`.
    - Tout autre rôle / acteur désactivé : HTTP `403` / `401`.
- **Intégrité upload & validation (`server/routes.ts`, `server/repository.ts`)** :
  - Vérification transactionnelle de `requirementId` : existence, appartenance au `caseId`, statut actif/cohérent, compatibilité typologique.
  - Toutes les requêtes `UPDATE document_requirements` incluent `WHERE id = ? AND case_id = ?` et contrôlent `rowCount > 0`.
  - `/analysis/exceptions`, `/facilitation/validate-document`, `/facilitation/messages`, `/facilitation/send-reminder`, `/transmissions`, `/transmissions/:id/sale-declaration`, `/transmissions/:id/status`, `/documents/:id/preview` et `/chat/ask` passent tous par `authorizeCaseAccess`.

### Lot S3 — Privilèges PostgreSQL, RLS Supabase, `SECURITY DEFINER` & Isolation Data API
- **Migration PG (`004_lot_s3_supabase_rls.{up,down}.sql`)** + synchronisation version SQLite `004`.
- **Actions SQL (prêtes pour audit et application contrôlée sur `lrp-test` puis `lrp-staging`, JAMAIS exécutées sur staging/prod depuis le sandbox)** :
  - `REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, anon, authenticated;`
  - `REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, anon, authenticated;`
  - `REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, anon, authenticated;`
  - `ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES/SEQUENCES/FUNCTIONS FROM PUBLIC, anon, authenticated;`
  - `ALTER TABLE public."<table>" ENABLE ROW LEVEL SECURITY;` sur les 34 tables applicatives + `schema_migrations`.
  - Aucune politique permissive pour `anon` ou `authenticated` (isolement complet de l'API PostgREST / Data API ; accès exclusif par rôle serveur applicatif).
  - Audit documenté dans `docs/security/SUPABASE_PRIVILEGES_AUDIT.md` incluant les requêtes de vérification en lecture seule avant/après.

### Lot S4 — Durcissement Configuration, Authentification, Comptes Démo & Rate-Limit Distribué
- `isStrictSecurityEnv()` corrigée : inclut `getAppEnvironment() === 'production'`.
- `seedDatabaseIfEmpty()` et `SEED_ON_STARTUP=true` strictement interdits lorsque `NODE_ENV=production`, `APP_ENV=production`, `APP_ENV=staging` ou `STAGING_STRICT=true` (erreur fatale si `SEED_ON_STARTUP=true` en environnement strict).
- `scripts/migrate-sqlite-to-pg.ts` bloque par défaut l'export des comptes de démonstration connus (`DemoPatrimoine2026!` / IDs de démo) vers staging/production.
- `users.disabled_at` vérifié au login (`/users/login`), à la création de session démo et sur chaque requête authentifiée (`resolveVerifiedUserFromRequest()`).
- Configuration explicite `TRUST_PROXY` (`server/config.ts` & `server/app.ts`) pour Cloud Run / reverse proxies.
- Rate limiter distribué appuyé sur la table `rate_limit_buckets` (SQLite + PostgreSQL, upsert atomique dans fenêtre glissante/fixe) pour partager les compteurs entre instances Cloud Run, tout en conservant le reset de test.

### Lot S5 — Intégrité Métier (Preuve de Vente, Audit Fail-Closed, Quotas IA Atomiques)
- **Preuves de vente (`src/shared/workflow.ts`, `server/routes.ts`)** :
  - Distinction claire des étapes : `NONE` -> `DECLARED` (déclaration ou référence seule) -> `JUSTIFIED` (pièce justificative `CLEAN` et `HUMAN_VALIDATED` rattachée au même dossier + métadonnées vérifiées) -> `VALIDATED` (`VENTE RÉALISÉE`).
  - Refus systématique (HTTP `422` + trace `REJECTED` dans `sale_proof_history`) si validation de `VENTE RÉALISÉE` tentée sans pièce justificative validée humainement ou sur simple regex.
- **Audit fail-closed (`server/security.ts`, `server/routes.ts`)** :
  - Paramètre `critical?: boolean` sur `writeAuditLog()` (par défaut `true` pour les mutations sensibles : authentification/verrouillage, création/changement statut dossier, validation/rejet document, transmission, déclaration/validation vente, RGPD, console finance/rémunération, nettoyage orphelins, changements d'affectation/droits). L'échec de journalisation lève une erreur et annule/bloque l'opération critique.
  - Ajout d'audit manquant sur `/facilitation/messages`, `/facilitation/send-reminder`, `/media/articles`, et modifications d'affectations.
- **Quotas IA atomiques (`server/aiQuota.ts`)** :
  - Vérification et réservation de slot quota (`RESERVED` / `ALLOWED`) exécutées **dans une transaction sérialisée/verrouillée** (`BEGIN IMMEDIATE` en SQLite, verrou transactionnel/row-level `pg_advisory_xact_lock` en PostgreSQL) avant l'appel Gemini afin qu'un burst concurrent ne puisse jamais dépasser le quota journalier ou mensuel. Mise à jour du bilan tokens après réponse Gemini (ou libération/marquage `ERROR`).

### Lot S6 — Fiabilité CI/CD, Lockfile & Packaging Cloud Run
- Génération / vérification de cohérence `package-lock.json` vs `package.json` (`npm ci --dry-run` vérifié).
- Durcissement `.github/workflows/ci-cd-staging.yml` :
  - Injection explicite de `EXPECTED_TEST_SUPABASE_REF=afugxnknltuphtmhpdwn`, `PROTECTED_SUPABASE_REFS=viubgqcafpvmbkxprcxv,${{ vars.PRODUCTION_SUPABASE_REF }}`, et `STAGING_MIGRATION_DATABASE_URL` dans `pg-integration-tests`.
  - Exécution explicite des tests unitaires & sécurité (`npm test`), build serveur/client (`npm run build`), vérification packaging Docker/Cloud Run si disponible.
  - Documentation claire des prérequis Cloud Run / Netlify staging.

---

## 2. Séquence d'exécution et validation continue

| Phase | Contenu | Critère de validation |
|---|---|---|
| C–D | Implémentation & tests **S1** + `DESTRUCTIVE_TEST_GUARD.md` | `npm test` + `npm run lint` PASS |
| E–F | Implémentation & tests **S2 & S2-BIS** + migration `003` | `npm test` + `npm run lint` PASS |
| G–H | Migration **S3** (`004`) + `SUPABASE_PRIVILEGES_AUDIT.md` | Audit SQL vérifié + `npm test` PASS |
| I | Implémentation & tests **S4** (config, seed lock, disabled users, rate-limit distribué) | `npm test` + `npm run lint` PASS |
| J | Implémentation & tests **S5** (vente, audit fail-closed, quota atomique) + migration `005` | `npm test` + `npm run lint` PASS |
| K | Durcissement **S6** (CI/CD, lockfile, packaging) | `npm ci --dry-run` / `npm run build` PASS |
| L | Matrice finale des 14 tests obligatoires + rapports finaux | `npm test`, `npm run lint`, `npm run build` PASS |
