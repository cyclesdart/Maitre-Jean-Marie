# Revue finale du garde-fou PostgreSQL éphémère avant intégration

**Date** : 2026-11-25
**Dépôt** : branche `fix/security-audit-transactional-guards`, HEAD `09365ef` (aucun commit depuis, rien d'indexé)
**Nature** : revue indépendante du code réel, et non des rapports précédents, suivie de vérifications exécutées localement. Seules des instances PostgreSQL 18.4 jetables, créées pour l'occasion puis détruites, ont été utilisées.

**Ce qui n'a pas été fait** :
- aucun accès à `lrp-test`, `lrp-staging` ni à la production ;
- aucune migration Supabase, aucun commit, push, merge ni déploiement.

Les jetons, mots de passe et URL complètes ont été masqués dans toutes les sorties citées.


> **État actuel (clôture technique du 2026-11-25)** : ce document conserve les résultats datés de son étape. L'état courant est consigné dans `docs/FINAL_PRE_COMMIT_VALIDATION_REPORT.md` : `npm test` 164/164 et `npm run test:pg` 24/24. Le marqueur `lrp_environment_guard` a désormais un **schéma unique contraint** pour les deux modes. Le marqueur `lrp-test` se crée par `npm run test:pg:supabase:init-guard` (`docs/security/LRP_TEST_GUARD_INITIALIZATION.md`).

---

## 1. Fichiers réellement examinés

| Fichier | Objet |
|---|---|
| `server/config.ts` | Analyse d'URL, contexte, garde-fous, vérification serveur, provisionnement |
| `server/db.ts` (`buildPgPoolConfig`, `createDbAdapter`, `getDb`) | Transformation de l'URL transmise à `pg` |
| `node_modules/pg/lib/connection-parameters.js`, `pg-connection-string` | Destination **effective** calculée par le client |
| `scripts/provision-ephemeral-test-db.ts` | Provisionnement |
| `server.ts` | Absence d'écriture à l'import (`startServer()` jamais appelé si `NODE_ENV=test`) |
| `tests/pg-critical-paths.test.ts`, `tests/storage-outbox.test.ts`, `tests/pg-migrations.test.ts`, `tests/e2e-infra.test.ts`, `tests/security.test.ts`, `tests/lot0.test.ts` | Ordre des opérations, fermeture des pools, couverture |
| `package.json` | Scripts `test`, `test:pg`, `test:pg:provision`, `test:pg:supabase` |
| `.github/workflows/ci-cd-staging.yml` | Jobs `pg-ephemeral-tests`, `pg-integration-tests`, `migrate-and-deploy-staging` |
| `.env.test`, `.gitignore` | Configuration de test (aucun secret), `.env` toujours ignoré |

`scripts/test-pg.ts`, cité dans la demande, **n'existe pas** : `test:pg` est un script npm en ligne. Aucune migration n'a été ajoutée pour le garde-fou ; les 8 paires non suivies sont celles des LOTS 3 à 6.

## 2. Constats de la revue et corrections apportées

Chaque correction répond à une exigence explicite de la revue et a été validée sur PostgreSQL réel.

| # | Constat sur le code examiné | Gravité | Correction |
|---|---|---|---|
| R1 | Mode Supabase : une table `lrp_environment_guard` **absente** était tolérée, et une ligne sans `project_ref` acceptée. La revue exige un refus pour tout marqueur absent, vide, incohérent ou multiple | Moyenne | Marqueur **obligatoire** : une seule ligne `('test', 'afugxnknltuphtmhpdwn')`. Référence autorisée, protection staging, `EXPECTED_TEST_SUPABASE_REF` et anti-collision sont inchangés |
| R2 | Deux provisionnements concurrents ne créaient jamais deux lignes. Mais avec des jetons différents, le perdant échouait sur une erreur brute du catalogue (`pg_type_typname_nsp_index`), et le contrôle « base vide » était hors transaction | Faible | Transaction avec `pg_advisory_xact_lock` ; marqueur et vacuité revérifiés sous verrou. Le perdant voit la confirmation et refuse explicitement son jeton |
| R3 | Comparaison différentielle sur 16 cas entre l'identité contrôlée et la destination calculée par `pg` : **une divergence**. Pour une URL sans port, `pg` utilise `PGPORT` alors que le garde-fou suppose 5432 | Faible (la vérification serveur porte sur la connexion réelle) | Refus si l'URL n'a pas de port explicite en mode éphémère, ou dès que `PGPORT` est défini. `PGHOST`, `PGDATABASE` et `PGUSER`, positionnées à des valeurs hostiles, ne sont jamais utilisées (vérifié) |
| R4 | CI : mot de passe du conteneur **statique** dans le YAML, tests exécutés en **superutilisateur** | Faible (conteneur jetable) | Identifiants aléatoires par exécution, masqués, générés après `npm ci`. Rôle de test `lrp_ci_tests` **non superutilisateur**, propriétaire de la seule base. Mot de passe d'amorçage invalidé |
| R5 | `pg-critical-paths` passait en « ignoré » si une URL non éphémère était fournie ; un job pouvait donc être vert avec des tests ignorés | Moyenne | Échec au lieu d'un saut ; l'étape CI échoue si `# skipped` est différent de 0 |

## 3. Contrôles vérifiés

### 3.1 Provisionnement (§2 de la demande)

| Exigence | Résultat | Preuve |
|---|---|---|
| 1. Base non vide jamais confirmée | OK | Refus vérifié (« base vide fraîchement créée »), avec contrôle répété sous verrou |
| 2. Confirmation jamais remplacée | OK | Aucun `UPDATE`/`DELETE` ; table existante revalidée, sinon refus |
| 3. Confirmation copiée d'une autre instance | OK pour une copie **logique** | Copie `pg_dump` → `psql` refusée (« system_identifier différent ») ; limite physique au §4 |
| 4. Jeton incorrect | OK | Refus explicite, base inchangée |
| 5. Métadonnées absentes ou en erreur | OK | `pg_control_system()` illisible, `current_database()` différent, marqueur illisible : refus (SEC-S1.E) |
| 6. Provisionnements concurrents | OK | Jetons différents : 1 ligne, perdant refusé explicitement. Même jeton : 1 ligne, perdant en no-op |
| 7. Aucune suppression ni réinitialisation | OK | Seules écritures : un `CREATE TABLE` et un `INSERT`, sur base vide |
| 8. Jeton jamais en clair dans les journaux | OK | Seule l'empreinte SHA-256 est stockée ; aucun jeton dans les sorties (vérifié par recherche) ; masque CI |
| 9. Permissions documentées et limitées | OK | Rôle **non superutilisateur** propriétaire de la base : provisionnement et suite complète à 21/21. `pg_control_system()` est exécutable par `PUBLIC` |
| 10. Copie ou restauration | Partiel | Logique : refusée. Physique : voir §4 |

### 3.2 Destination effective (§3)

- Liste blanche **fermée** et testée : `sslmode`, `ssl`, `sslrootcert`, `sslcert`, `sslkey`, `uselibpqcompat`, `options`, `project`, `pgbouncer`, `application_name`, `connect_timeout`. Tout autre paramètre est refusé, notamment `host`, `port`, `user`, `dbname`, `sslpassword` et les doublons.
- Le contournement préexistant par `?host=` est vérifié comme fermé, de bout en bout.
- Paramètres TLS : retirés par `buildPgPoolConfig` avant transmission à `pg`, ce qui est inchangé. TLS n'a jamais été désactivé.
- `options` est transmis au serveur comme paramètres de session. Il ne change pas la destination ; un `project=` qu'il contiendrait fait refuser le mode éphémère.
- Correspondance identité / destination : 15 cas sur 16 identiques avant correction ; le 16e est désormais refusé (R3).

### 3.3 Marqueurs (§4)

| Mode | Règle vérifiée |
|---|---|
| Supabase `lrp-test` | Référence `afugxnknltuphtmhpdwn` exigée (URL et `EXPECTED_TEST_SUPABASE_REF`), `viubgqcafpvmbkxprcxv` protégé, collisions avec `DATABASE_URL`, `STAGING_DATABASE_URL`, `MIGRATION_DATABASE_URL` et `STAGING_MIGRATION_DATABASE_URL` refusées. Marqueur absent, vide, multiple, autre environnement ou autre projet : refus (SEC-S1.M) |
| Éphémère | Une seule ligne `test` / `ephemeral`, sans projet, même `system_identifier`, empreinte du jeton égale. **Aucune** comparaison à la référence Supabase |

### 3.4 Ordre d'exécution et pools (§5)

- Aucune écriture avant la validation complète. Contre-essai sur base neuve non confirmée : **21 refus, 0 table créée**, pour les trois fichiers.
- `storage-outbox.test.ts` : la vérification serveur précède la première migration (correction de la revue précédente, confirmée).
- Pools fermés en `after` ou en `finally` dans `pg-critical-paths`, `pg-migrations`, `storage-outbox` et le script de provisionnement, y compris en cas d'échec : `pgDb` est affecté avant la vérification et fermé dans `after`.

### 3.5 Workflow (§6)

Le job a été **rejoué localement**, ses étapes étant extraites telles quelles du YAML. Le cadre reproduisait la CI : PostgreSQL 18.4 avec authentification SCRAM, mot de passe d'amorçage identique.

| Exigence | Résultat |
|---|---|
| Conteneur créé par le job | `services.postgres` (`postgres:18`) ; aucune autre base |
| Identifiants par exécution | Générés (`openssl rand`), masqués ; mot de passe d'amorçage **refusé** après rotation (vérifié) |
| Jeton non exposé | Masqué ; aucune occurrence dans les sorties, hors lignes `::add-mask::` (vérifié) |
| Provisionnement avant les tests | Oui (étapes ordonnées) |
| Instance unique, aucune URL Supabase | `TEST_DATABASE_URL` construite sur `localhost` ; aucune référence `secrets.` dans le job |
| Isolation entre exécutions | Runner GitHub et conteneur de service jetables, à la portée du job |
| Tests obligatoires, non ignorés | Sans URL, `test:pg` échoue ; `pg-critical-paths` ne saute plus ; barrière `# skipped 0` (vérifiée sur un journal fictif contenant des tests ignorés) |
| Dépendances du déploiement | `needs: [verify-and-build, pg-ephemeral-tests, pg-integration-tests]` |
| Rejeu | 3 étapes, code 0, **21/21**, `# skipped 0`, rôle de test `rolsuper = false` et propriétaire de la base |

## 4. Limites et risques non couverts

| Point | Détail |
|---|---|
| **`system_identifier` et copies physiques** | Il est fixé par `initdb` et conservé par toute copie **physique** de l'instance : `pg_basebackup`, réplicas physiques promus, instantanés de volume ou de disque (y compris la restauration à un instant donné d'un fournisseur cloud), copie du répertoire de données, réutilisation d'un volume Docker. Une telle copie d'une instance confirmée porte le même marqueur et le même identifiant : elle est acceptée. Les copies **logiques** (`pg_dump`/`pg_restore`, réplication logique) aboutissent à une nouvelle instance : refusées. `system_identifier` n'est **pas secret** (lisible par tout rôle) : c'est un lien avec l'instance, pas une authentification. La confirmation repose sur le jeton. `pg_resetwal` 18 n'offre pas d'option pour le fixer (vérifié) ; seule une écriture directe de `pg_control` avec accès au système de fichiers le permettrait |
| Tunnel volontaire | Une base vide créée **et provisionnée** derrière un tunnel par le développeur lui-même reste utilisable. Ce n'est pas détectable : en local, le mode est une déclaration |
| Vacuité et activité concurrente externe | Le verrou consultatif sérialise les provisionneurs, pas un tiers qui créerait des tables au même moment. Fenêtre réduite à la transaction de provisionnement |
| `assertSafeMigrationTarget` | Lit toujours `process.env` (garde-fou du CLI de migration, hors périmètre) |
| Image `postgres:18` | Étiquette majeure, non épinglée par empreinte |
| `psql` sur le runner | Supposé présent sur `ubuntu-latest` (client PostgreSQL préinstallé) ; non vérifiable sans exécution GitHub |
| Instabilité préexistante de `npm test` | **1 échec sur 16 exécutions** (4 complètes, 12 isolées de `storage-outbox`) pendant cette revue, sur `storage-outbox` test 14 (SQLite, hors garde-fou), message non capturé. Ce test crée un dossier `indivision`/`Guadeloupe`, dont la référence aléatoire n'a que 899 valeurs (`server/repository.ts:331`). Une collision `cases_reference_key` a déjà été observée dans ce fichier. Cause la plus probable, non prouvée pour cette occurrence. Défaut préexistant, décision produit sur le format |

## 5. Tests exécutés

| Commande | Résultat |
|---|---|
| `npm test` | **157/157** sur 3 exécutions complètes consécutives. 1 échec intermittent observé lors d'une exécution précédente (voir §4), non reproduit en 15 exécutions (12 isolées et 3 complètes) |
| `npm run lint` | Code de sortie 0 |
| `npm run build` | Réussi (vite et esbuild) |
| `npm run test:pg`, base neuve **non provisionnée** | 21 refus, **0 table** créée |
| `npm run test:pg:provision` | Confirmation posée et vérifiée |
| `npm run test:pg`, exécution 1 puis 2, même base, rôle non superutilisateur | **21/21** puis **21/21**, `# skipped 0` |
| Rejeu du job CI (étapes du YAML) | 21/21, rotation effective, aucun secret dans les sorties |
| Provisionnements concurrents | 1 ligne ; refus explicite du jeton perdant |

Tests de garde-fou dans `npm test` :
- **SEC-S1.1/S1.2** : scénarios historiques ;
- **SEC-S1.U** : URL ;
- **SEC-S1.E** : mode éphémère, scénarios E1 à E14 et ports implicites ;
- **SEC-S1.M** : marqueur Supabase obligatoire.

Chaque refus y vérifie qu'aucune instruction autre que `SELECT` n'est émise.

## 6. Niveau de confiance dans l'isolation CI

**Élevé** pour le job `pg-ephemeral-tests` :
- la base est un conteneur créé par le job, vide, avec des identifiants aléatoires ;
- les tests tournent sous un rôle non privilégié ;
- toute écriture est conditionnée à une confirmation liée à un jeton aléatoire et à l'identité de l'instance ;
- toute URL ambiguë ou distante est refusée avant connexion.

Réserve : rien n'a encore été observé sur GitHub (§7).

## 7. Conditions du premier passage GitHub Actions

1. **Marqueur sur `lrp-test`** : la table était absente de `lrp-test`, et aucune migration ne la créait. C'est résolu par `npm run test:pg:supabase:init-guard` (procédure : `docs/security/LRP_TEST_GUARD_INITIALIZATION.md`), qu'il faut exécuter une fois, avec validation humaine. Tant que ce n'est pas fait, `pg-integration-tests` échoue dès la vérification en lecture seule, ce qui est sans danger, et bloque le déploiement.
2. **URL réelles conformes à la liste blanche** : vérifier que le secret `TEST_DATABASE_URL` (`lrp-test`) n'utilise que les paramètres autorisés, et qu'il précise le port si `PGPORT` est défini dans le job. Faire la même vérification pour `STAGING_MIGRATION_DATABASE_URL` (le garde-fou de migration analyse cette URL).
3. **Au premier passage** : vérifier dans les journaux que le job `pg-ephemeral-tests` affiche `21` tests, `# skipped 0`, et qu'aucune valeur masquée n'apparaît en clair.
4. **Commit** : décider de la stratégie (un commit par lot recommandé dans l'audit global) ; un push est nécessaire pour déclencher la CI.

## Verdict

```text
ACCEPTÉ POUR PREMIER PASSAGE CI
```

Aucune correction de code ne reste en suspens : les cinq constats de cette revue (R1 à R5) sont corrigés et validés sur PostgreSQL réel. Les conditions du §7 sont des prérequis d'environnement ou des actions humaines. Le premier passage CI ne peut rien endommager : le job éphémère n'atteint que son propre conteneur, et le job `lrp-test` refuse sa cible avant toute écriture si le marqueur n'est pas conforme.
