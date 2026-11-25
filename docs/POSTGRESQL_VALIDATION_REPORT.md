# Validation PostgreSQL réelle avant commits

**Date** : 2026-11-25 (mise à jour le même jour après une revue indépendante : durcissement du garde-fou éphémère, §2)
**Périmètre** : transitions de transmission (LOT 3), verrouillage de connexion, outbox de stockage, et migrations 001 à 011 en complément.
**Contraintes respectées** :
- aucune base de production, aucune base distante, aucune extension des tests destructifs à la base partagée `lrp-test` ;
- TLS jamais désactivé (une base en boucle locale, sans TLS, est le comportement par défaut existant du code pour un hôte local) ;
- aucune règle métier modifiée, aucune décision RGPD ou produit touchée ;
- aucun commit, push, merge ni déploiement.


> **État actuel (clôture technique du 2026-11-25)** : ce document conserve les résultats datés de son étape. L'état courant est consigné dans `docs/FINAL_PRE_COMMIT_VALIDATION_REPORT.md` : `npm test` 164/164 et `npm run test:pg` 24/24. Le marqueur `lrp_environment_guard` a désormais un **schéma unique contraint** pour les deux modes. Le marqueur `lrp-test` se crée par `npm run test:pg:supabase:init-guard` (`docs/security/LRP_TEST_GUARD_INITIALIZATION.md`).

---

## 1. Constat initial : aucune base isolée n'était possible

Le blocage ne venait pas de l'infrastructure CI (GitHub Actions accepte un service PostgreSQL jetable), mais **du code**. Les garde-fous de tests destructifs (LOT S1, `server/config.ts`) n'acceptaient qu'une seule cible : le projet Supabase distant et partagé `lrp-test`. Ajouter les nouveaux tests à `test:pg` en l'état les aurait fait tourner sur cette base partagée, ce que la mission interdit.

## 2. Mode éphémère et durcissement

### 2.1 Ce qu'un nom et un hôte ne prouvent pas

Un hôte loopback et un nom `lrp_ephemeral_*` sont **nécessaires mais pas suffisants**. `localhost` peut être un tunnel SSH ou une redirection de port vers un serveur distant, et une base peut porter n'importe quel nom. La première version de ce rapport affirmait qu'un tunnel serait trahi par le nom de base. **C'est inexact : cette affirmation est retirée.** Les commentaires du code (`server/config.ts`) le disent désormais explicitement.

### 2.2 Confirmation explicite de l'instance

Le mode éphémère exige en plus une **confirmation d'instance**, distincte du nom de base :

| Élément | Rôle |
|---|---|
| `TEST_DATABASE_EPHEMERAL_TOKEN` | Secret aléatoire (32 caractères `[A-Za-z0-9_-]` minimum) fourni au lanceur de tests ; en CI, généré à chaque exécution et masqué dans les journaux |
| `npm run test:pg:provision` (`scripts/provision-ephemeral-test-db.ts`) | Pose la confirmation : une ligne unique dans `public.lrp_environment_guard`, avec `env_name='test'`, `instance_kind='ephemeral'`, `project_ref` nul, l'**empreinte SHA-256** du jeton (jamais le jeton lui-même) et le `system_identifier` de l'instance (`pg_control_system()`) |
| Conditions du provisionnement | Hôte loopback, nom conforme, `current_database()` égal à la base de l'URL, **base totalement vide** (aucune table hors catalogues). N'écrase **jamais** une confirmation existante ; si elle est cohérente, c'est un no-op en lecture seule. La pose est revérifiée immédiatement |
| `verifyPgServerTestTargetIdentity` (mode éphémère) | Exige toutes les règles d'URL, `current_database()` égal à la base de l'URL, des métadonnées sans `prod`/`staging`, un `system_identifier` lisible, puis une table de confirmation **présente** avec **une seule** ligne cohérente : `test`, `ephemeral`, sans projet, même `system_identifier`, empreinte du jeton égale (comparaison à temps constant) |

Les contrôles de connexion et d'instance restent tous appliqués : le marqueur ne remplace jamais rien.

**Ce que la confirmation empêche, vérifié sur PostgreSQL réel (§7.2)** :
- un serveur atteint via `localhost` sans confirmation est refusé ;
- un serveur contenant des données ne peut pas être confirmé ;
- une confirmation copiée d'une autre instance (pg_dump/restore) est refusée, car son `system_identifier` diffère ;
- un mauvais jeton est refusé.

**Ce qu'elle n'empêche pas** : le provisionnement est une **déclaration délibérée**. Quelqu'un qui crée lui-même une base vide nommée `lrp_ephemeral_*` sur un serveur distant derrière un tunnel, puis la provisionne, pourra y lancer les tests. Cette base est vide et créée pour l'occasion, donc aucune donnée existante n'est exposée. Mais aucun mécanisme technique ne prouve que `localhost` est local. En CI, la base est un service conteneur créé par le job lui-même.

### 2.3 Marqueur en mode Supabase `lrp-test`

La validation de référence `lrp-test` est inchangée : référence dans l'URL, `EXPECTED_TEST_SUPABASE_REF` et projets protégés. Le marqueur `public.lrp_environment_guard` y est **obligatoire** : exactement une ligne `('test', 'supabase', 'afugxnknltuphtmhpdwn')`, sans jeton ni `system_identifier`, avec la structure et les contraintes attendues. Une table absente, vide, à plusieurs lignes, d'un autre projet, du mode éphémère ou de structure différente est refusée.

Il est créé une seule fois par `npm run test:pg:supabase:init-guard`, qui exige une confirmation tapée, est idempotent et n'écrase jamais rien, et il est vérifié en lecture seule par la CI (`-- --check`). Ce n'est pas une migration : voir `docs/security/LRP_TEST_GUARD_INITIALIZATION.md`.

### 2.4 Analyse stricte des URL (`extractPostgresTargetIdentity`)

**Défaut préexistant corrigé.** `pg` honore les paramètres de requête `?host=`, `?port=`, `?user=` et `?dbname=`, alors que les contrôles d'identité lisaient l'hôte avec `new URL()`. Vérifié : `postgresql://…@localhost/lrp_ephemeral_x?host=evil.example.org` se connecte à `evil.example.org`. Le même contournement existait en mode Supabase : une URL d'apparence `lrp-test` pouvait se connecter ailleurs. Il touchait le garde-fou du LOT S1 depuis l'origine.

Règles désormais appliquées, avec des messages d'erreur qui ne contiennent jamais l'URL ni le mot de passe :

| Règle | Détail |
|---|---|
| Protocole | `postgres://` ou `postgresql://` uniquement |
| Fragments | Interdits (`#`, même vide) |
| Caractères | Caractères de contrôle et espaces refusés (dans l'URL brute, l'utilisateur décodé et les valeurs de paramètres) |
| Chemin | Exactement un segment `/<base>` : `""`, `/`, `//db` et `/db/x` refusés |
| Nom de base | Validé **après décodage** : non vide, sans `/` ni caractère de contrôle, 63 octets maximum |
| Hôte | IPv6 entre crochets validée et compressée (`[0:0:0:0:0:0:0:1]` donne `::1`) ; IPv4 en notation pointée canonique uniquement (`127.1`, `0x7f000001` et `2130706433` refusés) ; nom DNS validé, en minuscules |
| Port | 1 à 65535 |
| Paramètres | **Liste blanche documentée et testée** (`ALLOWED_POSTGRES_URL_PARAMS`) : `sslmode`, `ssl`, `sslrootcert`, `sslcert`, `sslkey`, `uselibpqcompat` (TLS) ; `options`, `project`, `pgbouncer` (Supabase) ; `application_name`, `connect_timeout` (client). Tout autre paramètre est refusé, notamment `host`, `port`, `user`, `dbname` et `sslpassword`, ainsi que les doublons |
| Identités | `databaseIdentity` est l'identité **logique** utilisée contre les collisions : `supabase:<ref>/<base>`, sinon `<hôte>/<base>`, en ignorant utilisateur et port. `connectionIdentity` est l'identité complète `utilisateur@hôte:port/base`, sans mot de passe, pour l'affichage et les contrôles de nom |

**Anti-collision renforcée** : avant, l'identité incluait l'utilisateur, donc la même base avec un autre utilisateur n'était pas détectée. Ce cas est désormais refusé. Les comparaisons avec `DATABASE_URL`, `STAGING_DATABASE_URL`, `MIGRATION_DATABASE_URL` et `STAGING_MIGRATION_DATABASE_URL` sont conservées. Une URL protégée impossible à analyser entraîne un refus.

### 2.5 Configuration explicite

`loadTestDatabaseGuardContext(env, overrides)` est le **seul** point de lecture de l'environnement pour ces garde-fous. Il produit un objet **gelé** et refuse une valeur ambiguë de `TEST_DATABASE_EPHEMERAL` (autre que `true`, `false` ou vide). Ce contexte est ensuite transmis :
- `assertDestructiveTestEnvironmentSafe(context)` ;
- `verifyPgServerTestTargetIdentity(pgDb, context)` ;
- `provisionEphemeralTestDatabaseMarker(pgDb, context)` ;
- `getDatabaseTargetConfig()` charge le contexte une fois puis le transmet.

`assertSafeTestDatabaseTarget(params)` ne lit plus aucune variable : un paramètre absent vaut « non défini ». Testé : modifier `process.env` après la création du contexte ne change pas le mode.

Exception assumée : `assertSafeMigrationTarget`, le garde-fou du CLI de migration, hors du périmètre demandé, lit toujours `process.env` via `getAllProtectedSupabaseRefs`. Ce dernier délègue désormais à la fonction pure `collectProtectedSupabaseRefs`.

### 2.6 Aucune écriture avant validation complète

| Fichier | Ordre vérifié |
|---|---|
| `pg-critical-paths.test.ts` | Contexte, garde-fou d'URL, vérification serveur, **puis** réinitialisation. Celle-ci supprime désormais les seules tables applicatives et **préserve** la confirmation (plus de `DROP SCHEMA public`) |
| `pg-migrations.test.ts` | Inchangé : `SELECT 1`, vérification serveur, puis réinitialisation |
| `storage-outbox.test.ts` | **Corrigé** : il initialisait une base PostgreSQL sans vérification serveur. La vérification passe maintenant avant la première migration |
| `e2e-infra.test.ts` | Adapté au contexte explicite |

## 3. Scripts (`package.json`)

| Script | Contenu | Usage |
|---|---|---|
| `test:pg:provision` | Pose ou reconnaît la confirmation d'instance (n'écrit que sur une base vide) | Une fois, juste après la création de la base éphémère |
| `test:pg` | Bloquant si `TEST_DATABASE_URL` est absent (aucun repli SQLite). Lance `pg-critical-paths`, `pg-migrations` et `storage-outbox` en série, avec `.env.test` à la place du `.env` du développeur | Base éphémère confirmée (CI ou locale) |
| `test:pg:supabase` | Commande identique à l'ancien `test:pg` (`pg-migrations` seul) | Job `lrp-test`, périmètre inchangé |

**Mode local**, à faire explicitement :
1. créer soi-même une base vide `lrp_ephemeral_<suffixe>` sur une instance PostgreSQL jetable ;
2. exporter `TEST_DATABASE_URL`, `TEST_DATABASE_EPHEMERAL=true` et un `TEST_DATABASE_EPHEMERAL_TOKEN` aléatoire (`openssl rand -hex 32`) ;
3. lancer `npm run test:pg:provision`, puis `npm run test:pg`.

`localhost` peut être un tunnel (§2.2) : le développeur qui provisionne déclare que l'instance est jetable.

## 4. CI (`.github/workflows/ci-cd-staging.yml`)

| Élément | Détail |
|---|---|
| Job `pg-ephemeral-tests` | Service `postgres:18` créé par le job, base `lrp_ephemeral_ci`, seule base utilisée. Étapes : jeton aléatoire par exécution (`openssl rand -hex 32`, masqué par `::add-mask::`, transmis via `$GITHUB_ENV`), puis `npm run test:pg:provision`, puis `npm run test:pg` |
| Job `pg-integration-tests` (`lrp-test`) | `npm run test:pg:supabase` : périmètre identique à l'existant |
| `migrate-and-deploy-staging.needs` | Inclut `pg-ephemeral-tests` |

Le YAML a été validé par un analyseur. **Le workflow n'a pas tourné sur GitHub** (aucun push).

## 5. Tests PostgreSQL (`tests/pg-critical-paths.test.ts`)

| Test | Vérifie |
|---|---|
| **PG-LOT3.1** | Entrelacement forcé de `VENTE RÉALISÉE` et `DEMANDE COMPLÉMENTAIRE` : 200 + 409, statut, historique, audit, `sale_proof_history` et notification cohérents |
| **PG-LOT3.2** | Deux requêtes identiques entrelacées : 200 + 200 (no-op), sans effet dupliqué |
| **PG-LOT3.3** | 6 tours réellement parallèles : jamais deux gagnants (observé : 409 × 6) |
| **PG-AUTH.1** | 5 échecs simultanés : compteur à 5, un seul 429, verrou d'environ 15 minutes en `TIMESTAMPTZ` |
| **PG-AUTH.2** | Remise à zéro après succès, règle séquentielle des 5 tentatives respectée |
| **PG-GUARD.1** (nouveau) | Sur l'instance réelle : mauvais jeton, mode Supabase, autre nom de base et provisionnement avec un mauvais jeton sont **refusés**, et le re-provisionnement cohérent est un no-op. **Empreinte identique avant et après** (liste des tables, ligne de confirmation, nombre d'utilisateurs) |

Les tests échouent sans les correctifs LOT 3 et verrouillage (preuve conservée de la version précédente). L'outbox est couvert par 13 tests, plus le test outbox de `pg-migrations`.

## 6. Défaut réel découvert et corrigé : régression PostgreSQL du LOT 6

Sur une base PostgreSQL neuve, les données de démonstration échouaient (`media_articles.created_at` est `NOT NULL` sans défaut depuis la migration 011). Correction dans `server/db.ts` : `created_at = updated_at = published_at`, selon la règle de la migration 011. Aucun impact en production, puisque les données de démonstration y sont interdites.

## 7. Résultats

### 7.1 Commandes

| Commande | Résultat |
|---|---|
| `npm test` | **157/157**. L'ancien test SEC-S1.E est remplacé par SEC-S1.U (URL), SEC-S1.E (mode éphémère, E1 à E14) et SEC-S1.M (mode Supabase) ; SEC-S1.1/S1.2, `lot0` 4/5/6, 19 et 23 restent verts avec des scénarios inchangés |
| `npm run lint` | **0 erreur** |
| `npm run build` | **Réussi** |
| `npm run test:pg:provision` puis `npm run test:pg` (PostgreSQL 18.4 jetable, base neuve, variables du job CI) | Provisionnement réussi, re-provisionnement sans effet ; **21/21 deux fois de suite** sur la même base (`pg-critical-paths` 6, `pg-migrations` 2, `storage-outbox` 13) |

### 7.2 Scénarios de refus sur PostgreSQL réel

Deux instances PostgreSQL 18.4 locales étaient en jeu : A (confirmée) et B, qui simule un « vrai » serveur atteint via `localhost`, avec la même base `lrp_ephemeral_ci` et 50 lignes de données.

| Scénario | Résultat | Intégrité |
|---|---|---|
| Base A neuve **non provisionnée** | 21/21 refusés (« lrp_environment_guard absente ») | **0 table** créée |
| B non confirmée | 21/21 refusés | Empreinte md5 des données identique |
| Provisionnement de B (base non vide) | Refusé (« base vide fraîchement créée ») | Identique |
| Confirmation de A **copiée** dans B (pg_dump/restore), bon jeton | 21/21 refusés (« system_identifier différent ») | Données identiques |
| Mauvais jeton sur A | 21/21 refusés | Nombre d'utilisateurs identique (16) |
| URL A avec `?host=127.0.0.1` | Tout est refusé (« TEST_DATABASE_URL est malformée ») | — |

Les tests unitaires SEC-S1.E vérifient en plus, pour **chaque** refus, qu'aucune instruction autre que `SELECT` n'est émise.

## 8. Limites et validations humaines restantes

| Point | Statut |
|---|---|
| Tunnel volontaire vers une base vide, créée et provisionnée par le développeur | Non détectable techniquement (§2.2). Mode local documenté comme une déclaration |
| URL réelles (`lrp-test`, staging, production) face à la liste blanche de paramètres | **À vérifier par un humain** : les secrets ne sont pas visibles ici. Un paramètre hors liste bloque explicitement le job `lrp-test` ou la migration staging (refus sûr), sans contournement |
| Marqueur `lrp_environment_guard` éventuel sur `lrp-test` | **À vérifier par un humain** : une table vide ou à plusieurs lignes y serait désormais refusée |
| Exécution du workflow sur GitHub Actions | Non observée (aucun push) |
| Version PostgreSQL 18 contre la version Supabase de production | Non vérifiable ici ; spécificités Supabase couvertes par le seul job `lrp-test` |
| `assertSafeMigrationTarget` lit encore `process.env` | Hors périmètre ; à aligner si souhaité |
| Collision de référence de dossier (préexistante, environ 4 % d'instabilité de l'outbox) | Inchangée : décision produit sur le format |
| `pg-migrations` copie `data/platform.db` s'il existe | Non hermétique sur un poste de dev ; inchangé |

## Conclusion

```text
VALIDATION TECHNIQUE ACCEPTÉE
```

Le mode éphémère n'est **pas** considéré comme sûr sur la seule base d'un nom et d'un hôte loopback. Il exige :
- une confirmation explicite d'instance, liée à l'identité physique du serveur et à un jeton ;
- une pose de cette confirmation sur une base vide ;
- une vérification avant toute écriture.

Les refus ont été démontrés sur PostgreSQL réel, sans aucune modification de données. Le défaut préexistant de redirection d'hôte par paramètre d'URL est corrigé dans les deux modes. Les protections Supabase, staging et production sont conservées, voire renforcées. Il reste à confirmer humainement que les URL réelles respectent la liste blanche (§8), puis à observer le premier passage du workflow sur GitHub.
