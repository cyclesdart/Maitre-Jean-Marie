# STORAGE_OUTBOX_DELIVERY_MANIFEST

## 1. Métadonnées de livraison

- **Projet** : La Route du Patrimoine
- **Lot** : Storage Object Lifecycle Outbox (`storage_operations`)
- **Branche cible recommandée** : `fix/storage-object-lifecycle-outbox`
- **Commit parent attendu** : `88fe1f936a9ce368102e261f38ae74530ebd07d0`
- **Date de génération (UTC)** : `2026-11-23T10:15:39Z`
- **Nombre total de fichiers livrés** : **22** (**8** créés, **14** modifiés)
- **Taille cumulée des 22 fichiers** : 386568 octets
- **Livrables générés dans `public/exports/`** :
  - `lrp-storage-outbox-delivery.zip` (23 entrées : les 22 fichiers du lot + ce manifeste `STORAGE_OUTBOX_DELIVERY_MANIFEST.md`)
  - `lrp-storage-outbox.patch` (patch Git unifié couvrant les 22 fichiers)
  - `STORAGE_OUTBOX_DELIVERY_MANIFEST.md`

---

## 2. Liste exhaustive des 22 fichiers du lot

| # | Statut | Chemin relatif | Taille (octets) | SHA-256 | Note patch / baseline |
|---:|---|---|---:|---|---|
| 1 | `CREATED` | `migrations/pg/006_lot_storage_outbox.up.sql` | 1976 | `367d14fed59983a8b93e9dab0635829fa864d1b0619c39757358e33740b3e5f3` | CREATED (nouveau fichier, diff vs /dev/null) |
| 2 | `CREATED` | `migrations/pg/006_lot_storage_outbox.down.sql` | 341 | `feb1bf48553b5d41e77fd32df97251354046f7cbfac11b46f61c5b4152461996` | CREATED (nouveau fichier, diff vs /dev/null) |
| 3 | `CREATED` | `migrations/sqlite/006_lot_storage_outbox.up.sql` | 1407 | `3062c08ace0864e0312d3cec51b9b022a3894079e71e0579207ea4caabb13d1c` | CREATED (nouveau fichier, diff vs /dev/null) |
| 4 | `CREATED` | `migrations/sqlite/006_lot_storage_outbox.down.sql` | 329 | `6aa9c0fedc95db2bc492da37fde75c61917570911e772529dad27e3044f62a48` | CREATED (nouveau fichier, diff vs /dev/null) |
| 5 | `CREATED` | `server/storageOutbox.ts` | 27576 | `48ec0b61d7e95a8cbd698c5d8efc5d25c82563876419a0b11108e7d9dad1862b` | CREATED (nouveau fichier, diff vs /dev/null) |
| 6 | `CREATED` | `scripts/process-storage-outbox.ts` | 3696 | `003a76be7a5c1dc15404f5d8aa7088bfd222c69796ddd764a42e10ad3b4e75b9` | CREATED (nouveau fichier, diff vs /dev/null) |
| 7 | `CREATED` | `tests/storage-outbox.test.ts` | 25700 | `b3288072c3b57216cfdb5f90bef67146f940c71f4cd8eafe39cc3d93654bc4cb` | CREATED (nouveau fichier, diff vs /dev/null) |
| 8 | `CREATED` | `docs/security/STORAGE_OUTBOX_OPERATIONS.md` | 5118 | `bb60b71315fced1186ffdd9f9741b30a2f9693294b19783c09c3b0b66492ec5c` | CREATED (nouveau fichier, diff vs /dev/null) |
| 9 | `MODIFIED` | `server/config.ts` | 36722 | `59275bc638b7a8e067da2abefabf1946963ac50d85366d2f526cebc15c2de37b` | MODIFIED (diff exact vs archive S1-S6) |
| 10 | `MODIFIED` | `server/storage.ts` | 7751 | `723d084979d43a9f5fd4793be266bd7ebb2da21e496f5db9a0bfa5da987f810c` | MODIFIED (hunks reconstruits sans snapshot pre-lot ; utiliser git apply --reject puis copier server/storage.ts depuis le ZIP si conflit sur 88fe1f93) |
| 11 | `MODIFIED` | `server/routes.ts` | 100561 | `2699e1879deb97c9e9f2375cdd3a6f6bbf1f4d1e2f9aad88f69257820c07d39f` | MODIFIED (diff exact vs archive S1-S6) |
| 12 | `MODIFIED` | `server/orphanCleanup.ts` | 7768 | `95b108120afa5de8ed4deb3f81e3594395fc6188e811010b88eddad7e8d2f830` | MODIFIED (diff exact vs baseline pre-lot reconstruit) |
| 13 | `MODIFIED` | `scripts/migrate-uploads-to-s3.ts` | 7675 | `3b607fd8d00bc0ddf121d2d61176ce80da25c7e43b8863990180316522f06e64` | MODIFIED (diff exact vs baseline pre-lot reconstruit) |
| 14 | `MODIFIED` | `scripts/migrate-sqlite-to-pg.ts` | 5591 | `96185bc3cc31cdb021e429ccee7a5a759de96cc789a8769001827391e48610b7` | MODIFIED (diff exact vs archive S1-S6) |
| 15 | `MODIFIED` | `src/api/client.ts` | 8773 | `2580c805dfeae9fd367f15c04c4d085e0cb70c98dd1590d01b78444a5785bef0` | MODIFIED (diff exact vs baseline pre-lot reconstruit) |
| 16 | `MODIFIED` | `package.json` | 2927 | `0b07c76fa457e095cbe6509a9d74520447deb08da407f590d612cf66e6a0c3c1` | MODIFIED (diff exact vs archive S1-S6) |
| 17 | `MODIFIED` | `.env.example` | 3896 | `7b2af8ecd2cf79e2b6cadeea958f58b5c1d1a348355614472ea82fba6496b1a1` | MODIFIED (diff exact vs archive S1-S6) |
| 18 | `MODIFIED` | `.env.staging.example` | 2935 | `1e6b9877ae9949b58fafc564d519fbad7f1b6ae9ad7a5ce192356fb002744554` | MODIFIED (diff exact vs archive S1-S6) |
| 19 | `MODIFIED` | `tests/lot0.test.ts` | 65052 | `6817fd021fd797d0ca041273ab451d2db6c3a0ee291973ad14e7504b08a9fe64` | MODIFIED (diff exact vs archive S1-S6) |
| 20 | `MODIFIED` | `tests/security.test.ts` | 43117 | `3b26ceb4427cb9c78d3cdffe1e0e45a36be1d3c3990fd25e4db001438f40834c` | MODIFIED (diff exact vs archive S1-S6) |
| 21 | `MODIFIED` | `tests/pg-migrations.test.ts` | 13971 | `891518d21da540dc907838f6af70480e3a0e6ed87d5f61758d3d73a8b00cfc8b` | MODIFIED (diff exact vs archive S1-S6) |
| 22 | `MODIFIED` | `tests/s3-integration.test.ts` | 13686 | `932130dba18f6d727caecd84984402938a9959f54063a24d828dbf0fb7728d8f` | MODIFIED (diff exact vs baseline pre-lot reconstruit) |

---

## 3. Remarque importante sur `lrp-storage-outbox.patch` (`server/storage.ts`)

- **21/22 fichiers** ont été diffés contre une référence pré-lot exacte (8 nouveaux fichiers vs `/dev/null`, 9 fichiers extraits de l'archive `public/exports/lrp-s1-s6-backup.zip`, et 4 fichiers reconstruits à l'identique avant édition).
- **`server/storage.ts`** a été modifié tôt dans la session (appel à `redactStorageErrorMessage` dans `sanitizeStorageError` et `checkStorageHealth`) et n'était pas inclus dans `lrp-s1-s6-backup.zip`. Son diff est présent dans `lrp-storage-outbox.patch` afin de couvrir les 22/22 fichiers, mais ses lignes `-` n'ont pas pu être vérifiées octet pour octet contre `88fe1f936a9ce368102e261f38ae74530ebd07d0`.
- **Procédure d'application recommandée sur un clone propre** :
  ```bash
  git checkout -b fix/storage-object-lifecycle-outbox 88fe1f936a9ce368102e261f38ae74530ebd07d0
  git apply --check lrp-storage-outbox.patch
  # Si le hunk sur server/storage.ts échoue :
  git apply --reject lrp-storage-outbox.patch
  unzip -o lrp-storage-outbox-delivery.zip server/storage.ts -d .
  rm -f server/storage.ts.rej
  ```

---

## 4. Dépendances, prérequis et modifications complémentaires nécessaires

1. **Dépendances npm / `package-lock.json`** :
   - Aucune dépendance npm ajoutée ou supprimée ; `package-lock.json` reste inchangé.
   - `package.json` ajoute les scripts :
     - `worker:storage-outbox` (`tsx scripts/process-storage-outbox.ts`)
     - `worker:storage-outbox:prod` (`node dist-server/scripts/process-storage-outbox.mjs`)
     - mise à jour de `build:server` pour bundler `scripts/process-storage-outbox.ts` dans `dist-server/scripts/process-storage-outbox.mjs`
     - mise à jour de `test` pour inclure `tests/storage-outbox.test.ts`
   - Prérequis runtime : Node.js `>= 22`.

2. **Migrations base de données (`006_lot_storage_outbox`)** :
   - Exécuter impérativement la migration SQLite (`migrations/sqlite/006_lot_storage_outbox.up.sql`) et/ou PostgreSQL (`migrations/pg/006_lot_storage_outbox.up.sql`) via `npm run db:migrate` avant le démarrage du serveur ou du worker (sans `006`, `verifyDatabaseSchemaReady()` et le worker échoueront sur l'absence de `storage_operations` / colonne `storage_operations.rgpd_request_id` ou de l'index unique partiel `uq_storage_ops_active_target`).
   - Ne jamais lancer de migration vers staging/production sans validation préalable sur une base de test dédiée.

3. **Variables d'environnement à configurer (`.env.example` / `.env.staging.example`)** :
   - `STORAGE_OUTBOX_BATCH_SIZE=25`
   - `STORAGE_OUTBOX_MAX_ATTEMPTS=8`
   - `STORAGE_OUTBOX_BASE_BACKOFF_MS=15000`
   - `STORAGE_OUTBOX_MAX_BACKOFF_MS=3600000`
   - `STORAGE_OUTBOX_LOCK_TIMEOUT_MS=300000`

4. **Déploiement séparé du worker asynchrone (hors processus HTTP)** :
   - Configurer un **Cloud Run Job + Cloud Scheduler** (ou Netlify Scheduled Function selon la cible) exécutant `node dist-server/scripts/process-storage-outbox.mjs --once --batch-size=50 --max-batches=20 --json` toutes les 5 minutes (cf. `docs/security/STORAGE_OUTBOX_OPERATIONS.md`).
   - Conserver le job quotidien `cleanup-orphans` en deuxième ligne de défense.

5. **Tests restant à exécuter dans l'environnement cible (NON exécutés dans ce conteneur)** :
   - **PostgreSQL réel (`lrp-test`)** : `npm run db:migrate:pg` puis `npm run test:pg` (valide `006_lot_storage_outbox`, `FOR UPDATE SKIP LOCKED`, concurrence multi-workers, contrainte `uq_storage_ops_active_target` sur PostgreSQL). **Statut actuel : SKIP (non exécuté, `TEST_DATABASE_URL` absent).**
   - **S3 réel (Scaleway / bucket privé)** : `npm run test:s3` (valide le nouveau test d'outbox sur panne réseau simulée + récupération et suppression effective sur S3 réel). **Statut actuel : SKIP (non exécuté, identifiants S3 absents).**

---

## 5. État des vérifications effectuées avant livraison

- `npm run lint` (`tsc --noEmit`) : **PASS**
- `npm test` (suite SQLite / unitaires / intégration locale) : **42/42 PASS** (`tests/lot0.test.ts`, `src/shared/workflow.test.ts`, `tests/security.test.ts`, `tests/storage-outbox.test.ts`)
- `npm run build` : **PASS** (`dist/`, `dist-server/server.mjs`, `dist-server/scripts/process-storage-outbox.mjs`)
- `npm run test:pg` : **SKIP** (non exécuté dans ce sandbox)
- `npm run test:s3` : **SKIP** (non exécuté dans ce sandbox)
- Contrôle absence de secrets dans les 22 fichiers, le patch et le manifeste : **PASS**
