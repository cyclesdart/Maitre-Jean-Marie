# Initialisation du marqueur d'environnement `lrp-test`

**Objet** : créer une seule fois `public.lrp_environment_guard` sur le projet Supabase `lrp-test` (`afugxnknltuphtmhpdwn`). Sans ce marqueur, le garde-fou refuse toute opération PostgreSQL destructive sur `lrp-test` : le job CI `pg-integration-tests` échoue dès l'étape « Verify the lrp-test environment marker ».

## 1. Pourquoi ce n'est pas une migration

Le marqueur est une **métadonnée d'environnement**, pas du schéma applicatif :
- les migrations s'appliquent aussi au staging et à la production, qui ne doivent jamais porter un marqueur `test` ;
- le test `pg-migrations`, exécuté sur `lrp-test`, déroule les migrations en descente puis en remontée, ce qui détruirait le marqueur s'il en faisait partie ;
- le marqueur sert de confirmation **indépendante** de l'URL. Le créer automatiquement à partir de la même URL, au démarrage ou en CI, lui ôterait toute valeur.

Il n'est donc créé que par cette procédure explicite, et jamais au démarrage de l'application.

## 2. Schéma (identique pour les deux modes)

Défini par `LRP_ENVIRONMENT_GUARD_DDL` dans `server/config.ts` :

| Colonne | Mode `lrp-test` | Mode éphémère |
|---|---|---|
| `singleton` | `TRUE` (clé primaire avec `CHECK (singleton)`) : **une seule ligne possible** | idem |
| `env_name` | `test` | `test` |
| `instance_kind` | `supabase` | `ephemeral` |
| `project_ref` | `afugxnknltuphtmhpdwn` (20 caractères `[a-z0-9]`) | `NULL` |
| `instance_token_sha256` | `NULL` | empreinte SHA-256 du jeton (64 hexadécimaux), jamais le jeton |
| `system_identifier` | `NULL` | `pg_control_system().system_identifier` |

La contrainte `lrp_environment_guard_kind_coherence` interdit de mélanger les deux modes. Elle utilise des `IS NOT NULL` explicites, car un `CHECK` évalué à `NULL` serait considéré comme satisfait.

La table reçoit un `REVOKE ALL` pour `PUBLIC`, `anon` et `authenticated`, et RLS est activé, sur le même modèle que les migrations 006 et 008.

## 3. Préconditions, toutes vérifiées par le script avant toute écriture

1. `NODE_ENV=test` ; ni `APP_ENV=staging|production` ni `STAGING_STRICT=true`.
2. `TEST_DATABASE_EPHEMERAL` vide (mode Supabase).
3. `TEST_DATABASE_URL` cible `lrp-test` :
   - référence de projet extraite de l'URL égale à `afugxnknltuphtmhpdwn` ;
   - URL stricte (port et utilisateur explicites, paramètres en liste blanche) ;
   - aucune collision avec `DATABASE_URL`, `STAGING_DATABASE_URL`, `MIGRATION_DATABASE_URL`, `STAGING_MIGRATION_DATABASE_URL` ou `PRODUCTION_MIGRATION_DATABASE_URL`.
4. `EXPECTED_TEST_SUPABASE_REF=afugxnknltuphtmhpdwn`, et `PROTECTED_SUPABASE_REFS` contient `viubgqcafpvmbkxprcxv` ainsi que la référence de production.
5. `LRP_TEST_GUARD_INIT_CONFIRM=afugxnknltuphtmhpdwn`, une confirmation tapée par l'opérateur (écriture uniquement).
6. Métadonnées serveur sans `staging` ni `prod`.
7. TLS vérifié : `DATABASE_SSL=true`, `DATABASE_SSL_REJECT_UNAUTHORIZED=true` et le certificat racine Supabase (`DATABASE_SSL_CA` ou `DATABASE_SSL_CA_PATH`). La validation TLS n'est jamais désactivée.

**Idempotence** :
- un marqueur déjà présent et cohérent donne un no-op en lecture seule ;
- une table présente mais vide, à plusieurs lignes, d'un autre projet, du mode éphémère ou de structure différente est **refusée et jamais modifiée** ;
- la création se fait dans une transaction, sous verrou consultatif, avec une nouvelle vérification sous verrou, puis une vérification complète après coup.

## 4. Commandes exactes (poste de l'opérateur)

`TEST_DATABASE_URL`, `EXPECTED_TEST_SUPABASE_REF`, `PROTECTED_SUPABASE_REFS` et `DATABASE_SSL` sont lus depuis le `.env` local. Les variables passées en ligne de commande l'emportent. Remplacer le chemin du certificat racine Supabase, téléchargeable depuis le tableau de bord du projet (Database Settings → SSL).

```bash
# 1. Vérification en lecture seule (n'écrit jamais)
NODE_ENV=test DATABASE_SSL=true DATABASE_SSL_REJECT_UNAUTHORIZED=true \
DATABASE_SSL_CA_PATH=/chemin/vers/supabase-root-ca.crt \
EXPECTED_TEST_SUPABASE_REF=afugxnknltuphtmhpdwn \
npm run test:pg:supabase:init-guard -- --check

# 2. Création unique, si et seulement si l'étape 1 indique « table lrp_environment_guard absente »
NODE_ENV=test DATABASE_SSL=true DATABASE_SSL_REJECT_UNAUTHORIZED=true \
DATABASE_SSL_CA_PATH=/chemin/vers/supabase-root-ca.crt \
EXPECTED_TEST_SUPABASE_REF=afugxnknltuphtmhpdwn \
LRP_TEST_GUARD_INIT_CONFIRM=afugxnknltuphtmhpdwn \
npm run test:pg:supabase:init-guard

# 3. Revérification (doit afficher « présent et cohérent »)
NODE_ENV=test DATABASE_SSL=true DATABASE_SSL_REJECT_UNAUTHORIZED=true \
DATABASE_SSL_CA_PATH=/chemin/vers/supabase-root-ca.crt \
EXPECTED_TEST_SUPABASE_REF=afugxnknltuphtmhpdwn \
npm run test:pg:supabase:init-guard -- --check
```

Écritures effectuées par l'étape 2, et rien d'autre (vérifié par le test SEC-S1.I) :
- `CREATE TABLE public.lrp_environment_guard …` ;
- `REVOKE ALL …`, puis le bloc `DO $$ … $$` (REVOKE pour `anon` et `authenticated`) ;
- `ALTER TABLE … ENABLE ROW LEVEL SECURITY` ;
- un `INSERT` d'une ligne `('test', 'supabase', 'afugxnknltuphtmhpdwn')`.

Aucun `DROP`, `DELETE`, `UPDATE` ni `TRUNCATE`.

## 5. Ce que la procédure n'est pas

- Ce n'est pas `npm run test:pg:provision` : celui-ci est réservé aux bases éphémères vides, et refuse le mode Supabase.
- Elle n'est pas lancée automatiquement, ni par l'application, ni par la CI. La CI ne fait que la **vérification** en lecture seule (`-- --check`).
- Elle ne peut cibler ni le staging ni la production : la référence de projet, la confirmation tapée et les références protégées l'interdisent.
