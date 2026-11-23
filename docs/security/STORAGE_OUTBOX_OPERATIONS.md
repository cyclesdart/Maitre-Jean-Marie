# Storage Object Lifecycle Outbox — Exploitation & Déploiement

Ce document décrit l'architecture de l'outbox durable `storage_operations`, les scénarios de panne couverts, l'exécution manuelle/automatisée du worker et le déploiement séparé de la tâche planifiée (hors processus HTTP principal).

## 1. Architecture et garantie de cohérence

- **Table `storage_operations`** (migration `006_lot_storage_outbox`):
  - Journalise de façon transactionnelle toute opération physique différée ou compensatoire (`DELETE_OBJECT`, `COMPENSATE_UPLOAD_DELETE`, `MIGRATION_DELETE_SOURCE`).
  - Statuts : `PENDING` -> `PROCESSING` -> `COMPLETED` | `FAILED`.
  - Déduplication active via l'index partiel unique `uq_storage_ops_active_target` sur `(operation_type, backend, storage_key)` pour `status IN ('PENDING', 'PROCESSING')`.
- **Séparation stricte SQL / réseau S3** :
  - Aucun appel S3/disque n'est effectué à l'intérieur d'une transaction SQL.
  - Lors d'un effacement RGPD, la mutation utilisateur/documents et l'insertion `DELETE_OBJECT` (couvrant `documents` et `document_versions`) sont validées dans une **unique transaction SQL**.
  - Un flush opportuniste est ensuite exécuté hors transaction ; en cas d'indisponibilité stockage, l'opération reste en `PENDING` avec backoff exponentiel et l'API retourne `202` (`logicalErasureCompleted: true`, `physicalDeletionStatus: 'PENDING' | 'FAILED'`), sans jamais déclarer à tort la suppression physique achevée.
- **Protection des objets référencés** :
  - Avant toute suppression physique, le worker et `compensateUploadedObject` vérifient `isStorageKeyReferenced(db, storageKey)` sur `documents` et `document_versions` (`deleted_at IS NULL OR retention_until IS NOT NULL`).
  - `server/orphanCleanup.ts` reste actif en deuxième ligne de défense (délai de grâce 24h par défaut) et exclut les clés en cours de traitement par `storage_operations`.
- **Concurrence multi-workers et reprise après crash** :
  - PostgreSQL : verrouillage atomique `SELECT ... FOR UPDATE SKIP LOCKED` dans `WITH cte ... UPDATE ... RETURNING`.
  - SQLite : mutex transactionnel applicatif + `BEGIN IMMEDIATE`.
  - Reprise de crash (`SIGKILL`) : tout verrou `PROCESSING` expiré (`locked_at <= now - STORAGE_OUTBOX_LOCK_TIMEOUT_MS`) est réclamé vers `PENDING` (ou `FAILED` si `attempts >= max_attempts`).
- **Rédaction des erreurs** :
  - `redactStorageErrorMessage` neutralise URLs PostgreSQL (`postgres://...`), URLs présignées/query strings (`X-Amz-*`), credentials (`SCW*`, `AKIA*`, `ASIA*`), tokens Bearer, clés PEM et secrets configurés avant persistance dans `last_error` et dans `audit_logs`.

## 2. Variables d'environnement du worker

```env
STORAGE_OUTBOX_BATCH_SIZE=25
STORAGE_OUTBOX_MAX_ATTEMPTS=8
STORAGE_OUTBOX_BASE_BACKOFF_MS=15000
STORAGE_OUTBOX_MAX_BACKOFF_MS=3600000
STORAGE_OUTBOX_LOCK_TIMEOUT_MS=300000
```

## 3. Exécution du worker (manuel / CI / production)

```bash
# Développement (un cycle puis arrêt)
npm run worker:storage-outbox -- --once --json

# Inspection sans écriture ni suppression
npm run worker:storage-outbox -- --once --dry-run --json

# Production après npm run build (aucune dépendance dev tsx)
npm run worker:storage-outbox:prod -- --once --batch-size=50 --max-batches=10 --json

# Mode démon supervisé (SIGINT/SIGTERM propre)
npm run worker:storage-outbox:prod -- --loop --interval-ms=30000
```

Déclenchement administratif HTTP (rôle `admin` requis) :
- `GET /api/v1/admin/storage/operations?status=PENDING&limit=50`
- `POST /api/v1/admin/storage/process-outbox` (body optionnel : `{ "batchSize": 25, "maxBatches": 10, "dryRun": false }`)

## 4. Procédure de déploiement séparée (hors serveur web)

Le dépôt ne dispose d'aucun ordonnanceur intégré dans le processus web (et n'utilise pas de `setInterval` en mémoire comme garantie de reprise). Pour la reprise asynchrone continue :

### Option A — Cloud Run Job + Cloud Scheduler (recommandée avec l'image Docker actuelle)

1. Construire et pousser l'image applicative existante (`Dockerfile` inclut `dist-server/scripts/process-storage-outbox.mjs`).
2. Créer un Cloud Run Job dédié exécutant :
   `node dist-server/scripts/process-storage-outbox.mjs --once --batch-size=50 --max-batches=20 --json`
   avec les mêmes secrets (`DATABASE_URL`, `STORAGE_BACKEND`, `S3_*`, `SESSION_SECRET`, `DOC_ENCRYPTION_MASTER_KEY`) et un service account à moindres privilèges.
3. Planifier l'exécution via Cloud Scheduler toutes les 5 minutes (`*/5 * * * *`) sur l'API Cloud Run Jobs `:run`.
4. Optionnel : planifier un second Cloud Run Job quotidien pour `node dist-server/scripts/cleanup-orphans.mjs` en deuxième ligne de défense.

### Option B — Netlify Scheduled Function (si hébergé exclusivement sur Netlify)

1. Exposer une fonction planifiée dédiée (ex. `netlify/functions/storage-outbox-cron.ts`, `schedule: "*/5 * * * *"`) important `runStorageOutboxWorker` + `verifyDatabaseSchemaReady`.
2. Conserver un timeout court (`batchSize: 25`, `maxBatches: 3`) compatible avec le plafond d'exécution des fonctions serverless.
