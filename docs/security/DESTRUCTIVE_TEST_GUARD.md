# Garde-Fous Tests Destructifs & Protection des Bases Supabase (Lot S1)

## 1. Références d'environnement Supabase

| Environnement | Project Ref Supabase | Statut protection | Opérations destructives autorisées |
|---|---|---|---|
| **Test isolé (`lrp-test`)** | `afugxnknltuphtmhpdwn` | Cible de test autorisée uniquement | Oui, uniquement avec `NODE_ENV=test` et validation multicouche |
| **Staging (`lrp-staging`)** | `viubgqcafpvmbkxprcxv` | **PROTÉGÉ (registre intégré + env)** | **INTERDIT** |
| **Production** | `PRODUCTION_SUPABASE_REF` + `PROTECTED_SUPABASE_REFS` | **PROTÉGÉ** | **INTERDIT** |

---

## 2. Variables obligatoires pour tout test PostgreSQL destructif

Tout lancement de `npm run test:pg` ou `npm run test:e2e:infra` exige impérativement :

1. `NODE_ENV=test` (refus immédiat si `development`, `production`, `APP_ENV=staging|production`, ou `STAGING_STRICT=true`).
2. `TEST_DATABASE_URL` pointant exclusivement vers `afugxnknltuphtmhpdwn` (direct `db.afugxnknltuphtmhpdwn.supabase.co` ou pooler `postgres.afugxnknltuphtmhpdwn@...pooler.supabase.com`).
3. `EXPECTED_TEST_SUPABASE_REF="afugxnknltuphtmhpdwn"` (obligatoire et non vide ; toute autre valeur ou omission est bloquée).
4. `PROTECTED_SUPABASE_REFS="viubgqcafpvmbkxprcxv"` (obligatoire, non vide, et doit inclure au minimum la référence staging protégée ainsi que toute référence de production déclarée).

---

## 3. Chaîne de contrôles Fail-Closed (5 couches)

1. **Verrouillage d'environnement** (`assertDestructiveTestEnvironmentSafe`) : blocage immédiat si `NODE_ENV !== 'test'`, `APP_ENV=staging|production`, ou `STAGING_STRICT=true`.
2. **Analyse d'identité d'URL PostgreSQL** (`extractPostgresTargetIdentity`) : extraction du user, host, port, base, paramètre `options=project=...` et `supabaseProjectRef`. Rejet immédiat de toute URL malformée ou sans base identifiable.
3. **Détection de collision multi-ports et multi-hôtes** : comparaison avec `DATABASE_URL`, `STAGING_DATABASE_URL`, `MIGRATION_DATABASE_URL` et `STAGING_MIGRATION_DATABASE_URL` (même URL, même `normalizedIdentity`, même `supabaseProjectRef` sur pooler `:5432`, `:6543` ou host direct `db.*.supabase.co`).
4. **Registre des projets protégés & ref attendue** : vérification croisée contre `BUILTIN_PROTECTED_SUPABASE_REFS` (`viubgqcafpvmbkxprcxv`), `PROTECTED_SUPABASE_REFS`, `PRODUCTION_SUPABASE_REF` et `EXPECTED_TEST_SUPABASE_REF === 'afugxnknltuphtmhpdwn'`. Blocage explicite des mots-clés `staging` / `prod` / `production` dans l'identité cible.
5. **Vérification côté serveur PostgreSQL avant tout DDL destructif** (`verifyPgServerTestTargetIdentity`) : requête en lecture seule (`current_database()`, `current_user`, `application_name`, et table optionnelle `public.lrp_environment_guard`) exécutée après connexion et avant `resetApplicationTablesOnly()` ou `runMigrationsUp()`.

---

## 4. Garde-fous CLI Migrations (`scripts/migrate.ts`)

- `migrate:down` est **strictement interdit** en `production` (`APP_ENV=production` ou `PRODUCTION_SUPABASE_REF`).
- `migrate:down` est **bloqué par défaut** sur `staging` (`APP_ENV=staging` ou ref `viubgqcafpvmbkxprcxv`) sauf confirmation manuelle explicite `ALLOW_STAGING_ROLLBACK=true` hors CI.
- L'exécution avec `NODE_ENV=test` contre une `MIGRATION_DATABASE_URL` pointant vers un projet protégé est bloquée avant ouverture du pool.
