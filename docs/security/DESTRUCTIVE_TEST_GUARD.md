# Garde-Fous Tests Destructifs & Protection des Bases Supabase (Lot S1)

## 1. Références d'environnement Supabase

| Environnement | Project Ref Supabase | Statut protection | Opérations destructives autorisées |
|---|---|---|---|
| **Test isolé (`lrp-test`)** | `afugxnknltuphtmhpdwn` | Cible de test autorisée uniquement | Oui, uniquement avec `NODE_ENV=test` et validation multicouche |
| **Production (`lrp-production`, ancien « staging »)** | `viubgqcafpvmbkxprcxv` | **PROTÉGÉ (registre intégré + env)** | **INTERDIT** |
| **Autre projet de production déclaré** | `PRODUCTION_SUPABASE_REF` + `PROTECTED_SUPABASE_REFS` | **PROTÉGÉ** | **INTERDIT** |

---

## 2. Variables obligatoires pour tout test PostgreSQL destructif

Deux modes existent. Ils sont choisis par `TEST_DATABASE_EPHEMERAL`, lu une seule fois par `loadTestDatabaseGuardContext()` (contexte gelé, transmis explicitement aux garde-fous).

### 2.a Mode éphémère (`npm run test:pg`, job CI `pg-ephemeral-tests`)

1. `NODE_ENV=test` et les mêmes refus d'environnement qu'au §3.1.
2. `TEST_DATABASE_EPHEMERAL=true`, hôte loopback (`localhost`, `127.0.0.1`, `::1`), base `lrp_ephemeral_<suffixe>`, aucune référence Supabase, `EXPECTED_TEST_SUPABASE_REF` vide.
3. `TEST_DATABASE_EPHEMERAL_TOKEN` aléatoire (32 caractères minimum) et confirmation d'instance posée par `npm run test:pg:provision` sur une base **vide**. La confirmation est une ligne unique dans `public.lrp_environment_guard` : empreinte SHA-256 du jeton et `system_identifier` de l'instance.
4. Un hôte loopback et un nom ne prouvent **pas** qu'une base est jetable (`localhost` peut être un tunnel). Seule la confirmation d'instance, vérifiée côté serveur avant toute écriture, autorise les tests. En CI, la base est un service conteneur créé par le job.

### 2.b Mode Supabase `lrp-test` (`npm run test:pg:supabase`, `npm run test:e2e:infra`, job `pg-integration-tests`)

Ce mode exige impérativement :

1. `NODE_ENV=test` (refus immédiat si `development`, `production`, `APP_ENV=staging|production`, ou `STAGING_STRICT=true`).
2. `TEST_DATABASE_URL` pointant exclusivement vers `afugxnknltuphtmhpdwn` (direct `db.afugxnknltuphtmhpdwn.supabase.co` ou pooler `postgres.afugxnknltuphtmhpdwn@...pooler.supabase.com`).
3. `EXPECTED_TEST_SUPABASE_REF="afugxnknltuphtmhpdwn"` (obligatoire et non vide ; toute autre valeur ou omission est bloquée).
4. `PROTECTED_SUPABASE_REFS="viubgqcafpvmbkxprcxv"` (obligatoire, non vide, et doit inclure au minimum la référence de production protégée ainsi que toute référence de production déclarée).
5. Le marqueur `public.lrp_environment_guard` de `lrp-test` : exactement une ligne `('test', 'supabase', 'afugxnknltuphtmhpdwn')`. Il est créé une seule fois par `npm run test:pg:supabase:init-guard`, selon la procédure de `docs/security/LRP_TEST_GUARD_INITIALIZATION.md`, et vérifié en lecture seule en CI (`-- --check`).

---

## 3. Chaîne de contrôles Fail-Closed

1. **Verrouillage d'environnement** (`assertDestructiveTestEnvironmentSafe`) : blocage immédiat si `NODE_ENV !== 'test'`, `APP_ENV=staging|production`, ou `STAGING_STRICT=true`.
2. **Analyse stricte d'URL PostgreSQL** (`extractPostgresTargetIdentity`) :
   - protocole `postgres://` ou `postgresql://` ;
   - ni fragment, ni caractère de contrôle, ni espace ;
   - un seul segment de chemin, nom de base validé après décodage ;
   - hôte IPv4 canonique, IPv6 ou DNS ;
   - **liste blanche de paramètres** `ALLOWED_POSTGRES_URL_PARAMS`. `?host=`, `?port=`, `?user=` et `?dbname=` sont refusés, car `pg` les honorerait et se connecterait ailleurs que l'hôte contrôlé.

   Les messages d'erreur ne contiennent jamais l'URL.
3. **Destination déterminée par l'URL seule** :
   - hôte et base sont toujours exigés, donc `PGHOST` et `PGDATABASE` ne s'appliquent jamais ;
   - le port et l'utilisateur doivent être explicites en mode éphémère, ou dès que `PGPORT` / `PGUSER` sont définis, faute de quoi `pg` les prendrait dans l'environnement ;
   - le test SEC-S1.D compare l'identité contrôlée à la destination calculée par `pg` (`ConnectionParameters`), avec des variables `PG*` hostiles.
4. **Détection de collision multi-ports et multi-hôtes** : comparaison avec `DATABASE_URL`, `STAGING_DATABASE_URL`, `MIGRATION_DATABASE_URL` et `STAGING_MIGRATION_DATABASE_URL`, sur trois critères :
   - même URL ;
   - même `databaseIdentity`, c'est-à-dire l'identité logique en ignorant utilisateur et port ;
   - même `supabaseProjectRef`, sur le pooler `:5432` ou `:6543`, ou sur l'hôte direct `db.*.supabase.co`.
5. **Registre des projets protégés et référence attendue** : vérification croisée contre `BUILTIN_PROTECTED_SUPABASE_REFS` (`viubgqcafpvmbkxprcxv`), `PROTECTED_SUPABASE_REFS`, `PRODUCTION_SUPABASE_REF`, et `EXPECTED_TEST_SUPABASE_REF === 'afugxnknltuphtmhpdwn'`. Les mots-clés `staging` / `prod` / `production` sont explicitement bloqués dans l'identité cible.
6. **Vérification côté serveur avant tout DDL destructif** (`verifyPgServerTestTargetIdentity`) : uniquement des requêtes en lecture seule, exécutées après connexion et avant toute réinitialisation ou migration.
   - **Mode Supabase** : référence `lrp-test` (URL et `EXPECTED_TEST_SUPABASE_REF`), métadonnées serveur sans `staging` ni `prod`, puis marqueur **obligatoire** : une seule ligne `('test', 'supabase', 'afugxnknltuphtmhpdwn')`, colonnes et contraintes attendues. Une table absente, vide, à plusieurs lignes, d'un autre projet, du mode éphémère ou de structure différente est refusée.
   - **Mode éphémère** : `current_database()` égal à la base de l'URL, `system_identifier` lisible, puis confirmation **obligatoire** : une seule ligne `('test', 'ephemeral')`, sans projet, même `system_identifier`, empreinte SHA-256 du jeton égale (comparaison à temps constant).
   - Aucun des deux modes n'accepte le marqueur de l'autre.
7. **Marqueur à schéma unique et contraint** (`LRP_ENVIRONMENT_GUARD_DDL`) :
   - singleton (clé primaire `singleton` avec `CHECK (singleton)`) ;
   - `env_name` dans la liste `test`, `staging`, `production` ;
   - contrainte de cohérence entre les modes, avec des `IS NOT NULL` explicites ;
   - REVOKE et RLS.

   Ces contraintes sont vérifiées sur PostgreSQL réel par PG-GUARD.2. Ce n'est **pas** une migration : voir `LRP_TEST_GUARD_INITIALIZATION.md` §1.
8. **Écritures de marqueur sérialisées et idempotentes** : provisionnement éphémère et initialisation `lrp-test` se font en transaction, sous `pg_advisory_xact_lock`, avec une nouvelle vérification sous verrou. Un marqueur existant n'est jamais écrasé. Une base non vide ne peut jamais recevoir une confirmation éphémère.
9. **Permissions minimales** : un rôle **non superutilisateur**, propriétaire de la base de test, suffit à toute la chaîne ; PG-PRIV.1 l'exige. `pg_control_system()` est exécutable par `PUBLIC`, donc `system_identifier` n'est pas un secret. En CI, les tests tournent sous un rôle `lrp_ci_tests`, créé à chaque exécution avec un mot de passe aléatoire.

## 4. Garde-fous CLI Migrations (`scripts/migrate.ts`)

- `migrate:down` est **strictement interdit** sur la production : `APP_ENV=production`, `PRODUCTION_SUPABASE_REF`, ou la référence intégrée `viubgqcafpvmbkxprcxv`, quel que soit `APP_ENV`.
- Toute migration (`up`, `status`) visant `viubgqcafpvmbkxprcxv` exige `APP_ENV=production` : un `.env` local ou un `APP_ENV=staging` qui pointe par erreur sur cette base est refusé avant l'ouverture du pool.
- `APP_ENV=staging` n'est plus possible sur la base de production : il exige un projet distinct désigné par `STAGING_SUPABASE_REF` (aucun n'existe). `migrate:down` y reste bloqué sauf `ALLOW_STAGING_ROLLBACK=true` hors CI.
- L'exécution avec `NODE_ENV=test` contre une `MIGRATION_DATABASE_URL` pointant vers un projet protégé est bloquée avant ouverture du pool.
