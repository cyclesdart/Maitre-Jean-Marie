# Correctifs techniques pré-commit

**Source** : `docs/FINAL_GLOBAL_AUDIT_REPORT.md` (§7, §17, §13.2, conditions 5, 7 et 8)
**Date** : 2026-11-25
**Périmètre** : trois sujets techniques seulement. Aucune règle RGPD modifiée, aucun changement du comportement public de l'Observatoire, aucune décision fermée (D13, N1, N2, D8 et D16 restent ouvertes), aucune fonctionnalité ajoutée. Aucun commit, push, merge ni déploiement.

**Fichiers touchés** : `server/routes.ts`, `server/security.ts`, `tests/transmission-history.test.ts`, `tests/lot0.test.ts`, `package.json`, `.gitignore`, `.env.test` (nouveau, sans secret).

---

## 1. LOT 3 — concurrence des transitions

### Problème constaté

Dans `PATCH /transmissions/:id/status`, la transmission est lue **hors transaction** (`SELECT * FROM transmissions WHERE id = ?`). Les règles de transition et de preuve sont évaluées sur ce statut lu. La transaction écrit ensuite avec `UPDATE transmissions ... WHERE id = ?`, **sans vérifier que le statut n'a pas changé entre-temps**.

Deux requêtes qui lisent le même statut avant que l'une ne valide passent donc toutes les deux la validation, et toutes deux écrivent.

**Reproduction déterministe avant correctif** (test 5f, garde retirée temporairement puis restaurée à l'identique, vérifié par `cmp`) : depuis `ÉVOLUTION DU DOSSIER`, `VENTE RÉALISÉE` et `DEMANDE COMPLÉMENTAIRE` envoyées simultanément renvoient **200 / 200**. Aucun ordre séquentiel ne permet deux succès : `VENTE RÉALISÉE` est terminal, et `DEMANDE COMPLÉMENTAIRE → VENTE RÉALISÉE` est interdit.

**Effet selon l'ordre de validation** (déduit du code) :

| Mutation écrasée | État obtenu | Incohérence |
|---|---|---|
| `VENTE RÉALISÉE`, puis `DEMANDE COMPLÉMENTAIRE` | `status = DEMANDE COMPLÉMENTAIRE` alors que `sale_validation_state = 'VALIDATED'`, `sale_validated_at` est renseigné et une ligne `sale_proof_history` est en `VALIDATED` | Dossier « non vendu » portant une vente validée |
| `DEMANDE COMPLÉMENTAIRE`, puis `VENTE RÉALISÉE` | `status = VENTE RÉALISÉE` | L'historique affiche deux transitions `APPLIED` depuis le même état |

**Audit et historique** : deux entrées d'audit et deux entrées `APPLIED` au départ du même état. L'historique ment sur la séquence réelle.

**Notifications** : rien n'est perdu, mais le propriétaire reçoit **deux notifications contradictoires** (« Vente validée » et « Demande complémentaire »). Le dédoublonnage ne joue pas, car les clés `dedupKey` diffèrent selon le statut cible.

### Correction (`server/routes.ts`, gestionnaire de `PATCH /transmissions/:id/status`)

Un compare-and-set sur le statut lu, sans nouveau mécanisme de verrouillage :

1. Les deux `UPDATE transmissions` (vente et transitions ordinaires) deviennent `... WHERE id = ? AND status = ?`, avec le statut lu en paramètre. Ce sont les **premières** écritures de la transaction.
2. Si aucune ligne n'est modifiée, l'erreur interne `TransmissionStatusConflictError` est levée. La transaction est annulée et rien n'a encore été écrit (audit, historique, `sale_proof_history`, notification).
3. Le conflit est ensuite traité ainsi :
   - si le statut actuel est **déjà** le statut demandé (deux requêtes identiques simultanées), la réponse est identique au no-op séquentiel : 200 et dossier, **aucun effet de bord dupliqué** ;
   - sinon, la réponse est un **409** : « Le statut de cette transmission a été modifié entre-temps (statut actuel : « … »). Rechargez le dossier avant de réessayer. »

Ce qui ne change pas : la table de transitions, la validation de la preuve, les permissions, le no-op séquentiel, l'audit critique, l'historique et les notifications de la transition appliquée.

**Comportement PostgreSQL** (vérifié statiquement, non exécuté ici) : en `READ COMMITTED`, le second `UPDATE` attend le verrou de ligne, puis réévalue sa clause `WHERE` sur la version validée. Le statut ne correspond plus, `rowCount` vaut 0 et la requête reçoit un 409. Les deux adaptateurs (`server/db.ts`) renvoient bien `rowCount`.

### Tests (`tests/transmission-history.test.ts`)

| Test | Rôle |
|---|---|
| **5f** (nouveau) | Entrelacement **forcé** : un adaptateur de test (Proxy sur l'adaptateur réel) ne rend la lecture initiale de la transmission qu'une fois que les deux requêtes l'ont faite. Aucun verrou n'est tenu pendant l'attente. Vérifie : exactement 200 + 409, message de conflit, statut persisté égal au gagnant, absence de trace de vente si la vente perd, une seule entrée `APPLIED` d'historique, un seul audit, `sale_proof_history` cohérent, une seule notification. **Échoue sans le correctif (200/200), passe avec.** |
| **5e** (nouveau) | Même paire, sous concurrence naturelle, sur 6 tours : jamais deux succès, perdant en 409 ou 422, mêmes contrôles de cohérence. Sous SQLite, les requêtes se sérialisent (perdant en 422) : ce test prouve l'exclusivité, et c'est 5f qui prouve le chemin de course. |
| **5d** (renforcé) | Deux requêtes **identiques** simultanées : aucun doublon d'entrée `APPLIED` ni d'audit `SALE_VALIDATED`, en plus de la notification unique déjà vérifiée. |

Les trois tests sont stables sur trois exécutions consécutives.

---

## 2. Verrouillage de connexion — atomicité

### Problème constaté (confirmé, plus grave que l'estimation de l'audit)

`POST /users/login` lit `failed_login_count`, vérifie le mot de passe avec Argon2 (calcul lent), puis `recordFailedLoginAttempt(userId, currentCount)` écrit `failed_login_count = currentCount + 1`. C'est une lecture suivie d'une écriture non atomique : des tentatives simultanées lisent toutes la même valeur et s'écrasent.

**Reproduction avant correctif** (test 3b) : 5 mauvais mots de passe envoyés en parallèle donnent **`failed_login_count = 1`**, et le compte n'est **jamais verrouillé**. Un attaquant qui envoie ses essais par lots parallèles contourne donc complètement le verrouillage. Seules les limites de débit restent (20/min par IP pour la connexion, 180/min en global).

L'audit classait ce point en Faible. Il passe en **Moyenne**, et il est désormais corrigé.

### Correction (`server/security.ts`, `recordFailedLoginAttempt`)

Une seule instruction atomique, avec relecture du compteur obtenu :

```sql
UPDATE users
SET failed_login_count = COALESCE(failed_login_count, 0) + 1,
    locked_until = CASE WHEN COALESCE(failed_login_count, 0) + 1 >= ? THEN <ts> ELSE NULL END,
    updated_at = ?
WHERE id = ?
RETURNING failed_login_count
```

- La signature devient `recordFailedLoginAttempt(userId)`. Le compteur lu au préalable n'est plus utilisé, et l'unique appelant (`server/routes.ts`) est mis à jour.
- Le seuil de verrouillage est évalué sur la valeur réellement écrite.
- **Portabilité PostgreSQL** : un `CASE` dont toutes les branches sont non typées (`?` et `NULL`) serait résolu en `text`, puis refusé dans la colonne `locked_until TIMESTAMPTZ` (migration 002). Le paramètre est donc transtypé avec `CAST(? AS TIMESTAMPTZ)` sous PostgreSQL uniquement. SQLite reste inchangé.

**Politique métier inchangée** : 5 échecs déclenchent un verrou de 15 minutes, le compteur est remis à zéro sur un succès, le verrou est vérifié avant le mot de passe et s'applique même au bon mot de passe. Le comportement après expiration du verrou est conservé à l'identique : un échec suivant reverrouille, puisque le compteur reste à 5 ou plus.

### Tests (`tests/lot0.test.ts`)

| Test | Rôle |
|---|---|
| **3** (existant) | Politique séquentielle : 4 réponses 401, puis 429 à la 5e, puis 429 même avec le bon mot de passe. Toujours vert. |
| **3b** (nouveau) | 5 échecs parallèles : `failed_login_count = 5`, `locked_until` renseigné, une seule tentative observe la pose du verrou (429), et le bon mot de passe est ensuite refusé (429). **Échoue avant le correctif (1 au lieu de 5), passe après.** |

---

## 3. Configuration des tests

### Problème constaté

- `server.ts` charge `dotenv/config`, et tous les tests importent `../server` : le **`.env` du développeur** est donc injecté dans `npm test`.
- En mode test, `getDatabaseConfig()` (`server/config.ts:634-650`) choisit PostgreSQL dès que `TEST_DATABASE_URL` est défini, sinon SQLite.
- Conséquences en local :
  - les 13 tests de `storage-outbox.test.ts` visaient la base Supabase distante `lrp-test` et échouaient sur la chaîne TLS ;
  - `lot0` test 19 lisait `EXPECTED_TEST_SUPABASE_REF` dans l'environnement et échouait sur une URL fictive.

**La CI est déjà correcte et n'a pas été modifiée** :
- le job `verify-and-build` lance `npm test` sans aucune variable de base, donc SQLite ;
- le job `pg-integration-tests` lance `npm run test:pg` avec `TEST_DATABASE_URL`, `EXPECTED_TEST_SUPABASE_REF` et `PROTECTED_SUPABASE_REFS` définis explicitement.

Par conception, `npm test` est donc la suite SQLite isolée. Le passage local vers PostgreSQL était accidentel.

### Correction

| Fichier | Changement |
|---|---|
| `.env.test` (nouveau, suivi par git) | Configuration explicite de `npm test` : les variables de base (`DATABASE_URL`, `MIGRATION_DATABASE_URL`, `TEST_DATABASE_URL`, `STAGING_*`, `EXPECTED_TEST_SUPABASE_REF`, `PROTECTED_SUPABASE_REFS`) sont vides. **Aucun secret.** |
| `package.json` (script `test` seul) | `DOTENV_CONFIG_PATH=.env.test DOTENV_CONFIG_OVERRIDE=true DOTENV_CONFIG_QUIET=true`. `dotenv` charge ce fichier **à la place** du `.env` du développeur. Avec l'override, une variable de base exportée dans le shell est aussi neutralisée. Les affectations faites dans les tests restent intactes, car elles ont lieu pendant l'exécution, après le chargement de `dotenv`. |
| `.gitignore` | Ajout de l'exception `!.env.test`. `.env` reste ignoré (vérifié). |
| `tests/lot0.test.ts` test 19 | Le cas `doesNotThrow` passe explicitement `expectedTestSupabaseRef: ''`. Le test est hermétique même lancé hors `npm test`, et son assertion est inchangée (garde-fou sans référence attendue). |

Ce qui ne change pas : `test:pg`, `test:s3`, `test:clamav`, `test:e2e:infra`, `test:integrations`, la CI, TLS. Aucun secret n'a été lu, copié ni affiché : seuls les **noms** des clés du `.env` ont été consultés. PostgreSQL n'est pas « remplacé » : `npm test` était déjà, dans la CI, la suite SQLite, et la validation PostgreSQL relève de `test:pg`.

### Résultat

| Scénario | Résultat |
|---|---|
| `npm test` avec le `.env` local présent, sans neutralisation manuelle | **154/154** |
| `npm test` avec des variables de base fictives exportées dans le shell | **154/154** (toujours SQLite, déterministe) |
| Avant correctif, avec le même `.env` | 137/151 |

---

## 4. Tests finaux

```text
npm test : 154 tests, 154 réussis, 0 échec, 0 ignoré
```

Il y a 3 tests de plus qu'avant : 5e, 5f et 3b ; 5d est renforcé. Les tests ciblés (`transmission-history.test.ts` 13/13, `lot0` tests 3 et 3b) passent sur trois exécutions consécutives.

## 5. Lint

```text
npm run lint (tsc --noEmit) : 0 erreur
```

## 6. Build

```text
npm run build : réussi (vite et esbuild ; avertissement existant sur la taille du bundle client, inchangé)
```

## 7. Risques restant ouverts

| Risque | Statut |
|---|---|
| Comportement PostgreSQL réel du compare-and-set et du `CAST(? AS TIMESTAMPTZ)` | **Validé sur PostgreSQL réel** (mise à jour du §8, `tests/pg-critical-paths.test.ts`) |
| Branche PostgreSQL de `storage-outbox.test.ts` | **Intégrée à `test:pg`** sur base éphémère, et validée (13/13), voir §8 |
| Tentative de transition rejetée (422) | Toujours historisée avec le statut lu hors transaction. C'est le journal d'une tentative, sans mutation d'état ; non modifié |
| Verrouillage ciblé d'un compte tiers, énumération de comptes, jeton en `localStorage` | Inchangés (hors périmètre, gravité faible, cf. audit §17) |
| Points bloquants pour la production : effacement RGPD (N1, D13), base légale (N2), Observatoire public (D8, D16), validation PG en CI | **Inchangés et toujours ouverts.** Ces correctifs ne modifient pas le verdict de production de l'audit (NOT READY) |

---

## Verdict

```text
READY FOR COMMIT
```

Les trois sujets techniques sont corrigés. Les deux défauts de concurrence ont été reproduits par un test qui échoue sans le correctif et passe avec. `npm test` est déterministe (154/154 avec ou sans `.env` local), et lint et build sont propres.

« Prêt pour le commit » n'est pas « prêt pour la production ». Le commit est justement le prérequis pour faire tourner la CI, y compris le job PostgreSQL réel, et les décisions RGPD et Observatoire restent à prendre.

---

## 8. Mise à jour — validation PostgreSQL réelle (2026-11-25)

Le détail complet figure dans `docs/POSTGRESQL_VALIDATION_REPORT.md`. En résumé :

- **Base isolée** : les garde-fous de tests destructifs (`server/config.ts`) n'acceptaient que le projet Supabase partagé `lrp-test`. Ils sont étendus de façon additive avec un mode éphémère : activation explicite, hôte loopback, base `lrp_ephemeral_*`, identité confirmée côté serveur. Le chemin strict existant est inchangé, et le nouveau test SEC-S1.E couvre ce mode.
- **Tests PostgreSQL** : `tests/pg-critical-paths.test.ts` (LOT 3 et authentification, 5 tests). Ils échouent sans les correctifs des §1 et §2, et passent avec. En parallèle réel sur PostgreSQL, la course LOT 3 se produit nativement (409 × 6).
- **`test:pg`** : bloquant sans `TEST_DATABASE_URL`, exécuté en série, il ne lit jamais le `.env` du développeur. Il lance `pg-critical-paths`, `pg-migrations` et `storage-outbox`. L'ancien périmètre, réservé à `lrp-test`, devient `test:pg:supabase`.
- **CI** : nouveau job `pg-ephemeral-tests` (service `postgres:18`), requis par le déploiement. Le job `lrp-test` garde exactement son périmètre.
- **Nouveau défaut corrigé** : une régression PostgreSQL du LOT 6. Les données de démonstration n'alimentaient pas `media_*.created_at` / `updated_at`, colonnes `NOT NULL` sans défaut sous PostgreSQL (migration 011), ce qui rendait impossible l'initialisation de toute base PostgreSQL de dev ou de test. Correction dans `server/db.ts`, selon la règle de la migration 011.
- **Résultats** : `npm test` 155/155, lint propre, build réussi, `npm run test:pg` **20/20** sur PostgreSQL 18.4 éphémère.
- **Nouveau risque documenté, non corrigé** : collision possible des références de dossier. Le générateur est préexistant, offre 899 valeurs par couple type × territoire, et ne fait pas de nouvelle tentative. Il provoque une instabilité d'environ 4 % de l'outbox. Le format relève d'une décision produit.

Fichiers ajoutés ou modifiés par cette mise à jour :
- `server/config.ts`
- `server/db.ts`
- `tests/pg-critical-paths.test.ts` (nouveau)
- `tests/security.test.ts`
- `package.json`
- `.env.test`
- `.github/workflows/ci-cd-staging.yml`
- `docs/POSTGRESQL_VALIDATION_REPORT.md` (nouveau)

Verdict après mise à jour : **READY FOR COMMIT**, confirmé.

---

## 9. Mise à jour — durcissement du garde-fou PostgreSQL éphémère (2026-11-25)

Fait suite à une revue indépendante. Détail dans `docs/POSTGRESQL_VALIDATION_REPORT.md` §2 et §7.

**Changements exacts**

| Fichier | Changement |
|---|---|
| `server/config.ts` | Analyse d'URL stricte : protocole, fragments, chemin, nom décodé, caractères de contrôle, IPv4/IPv6 normalisés, **liste blanche de paramètres** (`ALLOWED_POSTGRES_URL_PARAMS`), identités `databaseIdentity` et `connectionIdentity`. Contexte explicite gelé (`loadTestDatabaseGuardContext`). `assertSafeTestDatabaseTarget` et `assertDestructiveTestEnvironmentSafe` deviennent pures. Mode éphémère avec confirmation d'instance (jeton haché et `system_identifier`). `verifyPgServerTestTargetIdentity` distingue Supabase et éphémère ; marqueur vide ou multiple refusé. Nouveau `provisionEphemeralTestDatabaseMarker` |
| `scripts/provision-ephemeral-test-db.ts` (nouveau), `package.json` | `npm run test:pg:provision` |
| `.env.test` | `TEST_DATABASE_EPHEMERAL_TOKEN=` (vide) |
| `.github/workflows/ci-cd-staging.yml` | Job éphémère : jeton aléatoire masqué, puis provisionnement, puis tests |
| `tests/security.test.ts` | SEC-S1.U, SEC-S1.E (E1 à E14) et SEC-S1.M ; S1.1/S1.2 adapté au contexte explicite (scénarios inchangés) |
| `tests/pg-critical-paths.test.ts` | Contexte explicite, réinitialisation qui préserve la confirmation, PG-GUARD.1 |
| `tests/storage-outbox.test.ts` | Vérification serveur avant la première écriture sous PostgreSQL |
| `tests/pg-migrations.test.ts`, `tests/e2e-infra.test.ts`, `tests/lot0.test.ts` | Adaptés au contexte explicite |
| `docs/security/DESTRUCTIVE_TEST_GUARD.md` | Documente les deux modes |

**Défauts trouvés et corrigés**
- **Préexistant (LOT S1)** : `pg` honore `?host=`, `?port=`, `?user=` et `?dbname=`. Une URL d'apparence locale, ou `lrp-test`, pouvait donc se connecter ailleurs. Corrigé par la liste blanche.
- `storage-outbox.test.ts` écrivait sur PostgreSQL sans vérification serveur.
- Affirmation fausse retirée : un tunnel SSH n'est **pas** trahi par le nom de base.

**Résultats**
- `npm test` : 157/157 ; lint propre ; build réussi.
- `npm run test:pg` : **21/21 deux fois de suite** sur une base confirmée.
- Refus démontrés sur PostgreSQL réel, sans aucune modification de données : base non provisionnée, serveur « distant » non confirmé, provisionnement d'une base non vide, confirmation copiée d'une autre instance, mauvais jeton, `?host=`.

**Validation humaine encore nécessaire**
- Vérifier que les URL réelles (`lrp-test`, staging, production) n'utilisent que les paramètres autorisés. Sinon, refus sûr du job ou de la migration.
- Vérifier l'état d'un éventuel marqueur sur `lrp-test` : une table vide ou multiple est désormais refusée.
- Observer le premier passage du workflow.

Verdict : **VALIDATION TECHNIQUE ACCEPTÉE** ; **READY FOR COMMIT** maintenu.

---

## 10. Mise à jour — revue finale du garde-fou avant intégration (2026-11-25)

Détail dans `docs/POSTGRESQL_GUARD_FINAL_REVIEW.md`. Cinq corrections, chacune motivée par une exigence explicite de la revue et validée sur PostgreSQL réel :
1. Le marqueur `lrp_environment_guard` est obligatoire en mode Supabase (absent, vide, multiple ou incohérent : refus).
2. Le provisionnement concurrent est sérialisé (verrou consultatif, contrôles répétés dans la transaction).
3. Une destination ambiguë est refusée : URL sans port alors que `PGPORT` est défini, ou toute URL sans port en mode éphémère.
4. CI : identifiants générés à chaque exécution, rôle de test non superutilisateur, mot de passe d'amorçage invalidé, échec si un test PostgreSQL est ignoré.
5. `pg-critical-paths` échoue au lieu d'être ignoré quand une base non éphémère est fournie.

Verdict de la revue : **ACCEPTÉ POUR PREMIER PASSAGE CI**. Le marqueur `lrp-test` est un prérequis humain pour que le job `lrp-test` soit vert.

---

## 11. Mise à jour — clôture technique (2026-11-25)

Détail et résultats exacts : `docs/FINAL_PRE_COMMIT_VALIDATION_REPORT.md`. Points principaux :
- **Incohérence d'architecture résolue** : le garde-fou exigeait sur `lrp-test` une table que rien ne créait. Il y a désormais un schéma de marqueur **unique et contraint** pour les deux modes, et un script explicite et idempotent `npm run test:pg:supabase:init-guard` avec confirmation tapée (procédure : `docs/security/LRP_TEST_GUARD_INITIALIZATION.md`). La CI vérifie le marqueur en lecture seule.
- **Défaut de contrainte trouvé par un test PostgreSQL réel et corrigé** : un `CHECK` évalué à `NULL` est satisfait, donc la cohérence de mode laissait passer un marqueur sans empreinte ou sans référence. Des `IS NOT NULL` explicites y sont ajoutés.
- **Destination** : l'utilisateur doit être explicite en mode éphémère ou si `PGUSER` est défini, comme le port avec `PGPORT`. La comparaison différentielle avec `pg` est désormais un test permanent (SEC-S1.D).
- **Collision des références de dossier supprimée** : suffixe aléatoire cryptographique de 6 caractères sans symboles ambigus, année réelle, nouvelle tentative transactionnelle bornée sur `cases_reference_key`. Tests sous SQLite (REF-1 à REF-4) et sous PostgreSQL (PG-REF.1, code `23505`).
