# Architecture technique — LA ROUTE DU PATRIMOINE

## 1. Pile technique en place **[CODE]** — à conserver, aucune réécriture globale requise ni recommandée

| Couche | Techno | Détail |
|---|---|---|
| Frontend | React 19 + Vite | `src/components/*` (Landing, Auth, UserPortal, FacilitatorDashboard, AdminConsole, MediaHub, ObservatoireView, ChatbotDrawer), Tailwind, `motion` |
| API | Express 4, routeur unique | `server/app.ts` monte `server/routes.ts` sous `/api/v1/*` ; middlewares : `helmet`, auth JWT (`requireAuth`/`requireRole`/`attachOptionalAuth`), `rateLimit()` distribué (`rate_limit_buckets`) |
| Base de données | PostgreSQL (prod/staging via Supabase) + miroir SQLite (dev/test) | Dual-dialecte piloté par `server/db.ts`/`server/migrations.ts`, migrations numérotées additives dans `migrations/pg/*` et `migrations/sqlite/*` |
| Stockage fichiers | Local (dev) ou S3 (`@aws-sdk/client-s3`) | Enveloppe de chiffrement AES-256-GCM (`server/cryptoEnvelope.ts`), antivirus ClamAV (`server/antivirus.ts`), outbox de fiabilisation (`server/storageOutbox.ts`, voir `docs/security/STORAGE_OUTBOX_OPERATIONS.md`) |
| IA | Google Gemini (`@google/genai`), modèle `gemini-4-hydrogen` | Fallback local sans clé (`server/gemini.ts`), quotas atomiques (`server/aiQuota.ts`) |
| Auth | Argon2id, JWT avec `token_version` (révocation immédiate), verrouillage de compte | `server/security.ts` |
| CI/CD | GitHub Actions (`.github/workflows/ci-cd-staging.yml`) | Build/typecheck/tests → tests PG réels sur `lrp-test` → migration + déploiement Netlify sur `main`/`staging` uniquement |

## 1-septies. LOT 8 extensions et intégrations — architecture de connecteurs minimale (implémenté, aucun connecteur externe réel)

`server/integrations.ts` (nouveau module) : contrat `IntegrationConnector` (id/name/category/authMethod/capabilities, `isConfigured()`, `healthCheck()`, et `authenticate()`/`fetch()`/`push()`/`sync()`/`disconnect()` optionnels, seulement si déclarés) ; `integrationRegistry` (registre en mémoire, pas de nouvelle table — aucun second connecteur réel ne justifie encore une persistance) ; un seul connecteur enregistré, `gemini-ai`, qui expose en lecture l'intégration Gemini déjà existante (LOT 4) sans la modifier (`isGeminiConfigured()`, nouvelle fonction exportée par `server/gemini.ts`, calque non-réseau de la vérification déjà faite par `getGeminiClient()`) ; primitives génériques non branchées à un fournisseur (`verifyWebhookSignatureHmacSha256()`, `isWebhookTimestampFresh()`, `InMemoryIdempotencyStore`/`claimIdempotencyKey()`, `computeIntegrationBackoffMs()`) ; abstractions typées non implémentées (`NotificationChannelProvider`, `MediaStorageProvider`, `MappingProvider`) pour D4/D5/D7/D10. Route `GET /integrations/status` (`requireRole('admin')` + `rateLimit`), jamais de secret dans la réponse. Voir `docs/INTEGRATION_ARCHITECTURE.md` et `LOT8_IMPLEMENTATION_REPORT.md`.

## 1-sexies. LOT 7 Observatoire — seuil de confidentialité, vue détaillée, export (implémenté)

`server/observatory.ts` (nouveau module) : `applyGroupThreshold()` (mécanisme de k-anonymité générique, seuil configurable via `getObservatoryConfig()` dans `server/config.ts`, valeur par défaut non validée métier — D16), `getPublicObservatoireStats()` (remplace l'ancienne `getObservatoireStats()` de `server/repository.ts`, désormais un alias fin pour compatibilité), `getDetailedObservatoireStats(filters)` (authentifiée, filtres `territory`/`caseType`/`dateFrom`/`dateTo` validés contre une liste fermée puis liés en SQL paramétré — jamais de concaténation), `exportObservatoireCsv(filters)` (construit depuis le même objet agrégé et protégé que la vue détaillée, jamais depuis un export brut). Routes `GET /analytics/observatoire` (inchangée, publique), `GET /analytics/observatoire/detailed` et `GET /analytics/observatoire/export.csv` (nouvelles, `requireRole('facilitator','admin')` + `rateLimit`). Voir `docs/OBSERVATORY_METHODOLOGY.md` et `LOT7_IMPLEMENTATION_REPORT.md`.

## 1-quinquies. LOT 6 workflow éditorial média (implémenté)

`server/mediaWorkflow.ts` (nouveau module) : `createArticle()`/`createVideo()`, `updateArticleMetadata()`/`updateVideoMetadata()` (bloquées hors `BROUILLON`/`EN_REVUE`), `transitionArticleStatus()`/`transitionVideoStatus()` (état fermé `canTransitionMediaStatus()` dans `src/shared/workflow.ts`), `deleteArticle()`/`deleteVideo()` (uniquement si `BROUILLON`), `recordMediaEditorialHistory()`/`getMediaEditorialHistory()`. Toutes les fonctions mutantes acceptent un `client?: DbClient` optionnel pour rester atomiques avec l'écriture d'audit log du routeur appelant (nécessaire sur PostgreSQL : contrairement à SQLite, un `getDb().transaction()` imbriqué sans passer le client explicite ouvre une connexion/transaction indépendante au lieu de s'imbriquer — piège détecté et corrigé via `tests/security.test.ts` SEC-S5.2). `server/repository.ts` conserve `listMediaArticles()`/`listMediaVideos()` comme lecture **publique** (filtre `status = 'PUBLIÉ'` uniquement) ; `listAllArticlesForAdmin()`/`listAllVideosForAdmin()` (dans `mediaWorkflow.ts`) exposent tous les statuts, admin uniquement. Table `media_editorial_history` (migration 011). Voir `LOT6_IMPLEMENTATION_REPORT.md`.

## 1-quater. LOT 4 rapprochement inter-documents (implémenté)

`server/documentReconciliation.ts` (nouveau module, même convention que `aiQuota.ts`/`storageOutbox.ts`/`notifications.ts`) : `reconcileCaseDocuments()`, `listCrossReferencesForCase()`, `reviewCrossReference()`. Travaille **exclusivement** sur les champs déjà extraits (`document_analysis.extracted_*`) — ne rappelle jamais Gemini. Table `document_cross_references` (migration 010). Routes `POST /cases/:id/documents/reconcile`, `GET /cases/:id/documents/cross-references`, `PATCH /cases/:id/documents/cross-references/:refId/review`, toutes `requireRole('facilitator','admin')` + `authorizeCaseAccess(action:'validate_document')` — même garde que `/analysis/exceptions` et `/facilitation/validate-document`. `server/gemini.ts` reçoit un seam de test (`setGeminiClientFactoryForTesting`, même patron que `setDbAdapterForTesting`) et un garde-fou JSON malformé supplémentaire ; `src/shared/workflow.ts` reçoit 5 nouveaux motifs de détection de prompt-injection (couvrant les formulations françaises des exemples du cadrage LOT 4, absentes avant cette mission). Voir `LOT4_IMPLEMENTATION_REPORT.md`.

## 1-ter. LOT 3 historique de transmission (implémenté)

`recordTransmissionStatusHistory()` et `getTransmissionHistoryForCase()` vivent dans `server/repository.ts` (pas un nouveau module : c'est un complément direct de `getCaseDetail()`, pas un domaine séparé comme les notifications). Table `transmission_status_history` (migration 009), journal append-only jamais dédoublonné. Route `GET /api/v1/cases/:id/transmission-history`, même garde d'autorisation que les autres lectures de dossier (`authorizeCaseAccess`, action `read`). Frontend : panneau extensible dans `UserPortal.tsx`. Voir `LOT3_IMPLEMENTATION_REPORT.md`.

## 1-bis. LOT 5 socle de notifications internes (implémenté)

`server/notifications.ts` est un module dédié (même convention que `aiQuota.ts`/`storageOutbox.ts`) : `createNotification()` (ne lève jamais d'exception — cf. `LOT5_IMPLEMENTATION_REPORT.md`), `listNotificationsForUser()`, `countUnreadNotifications()`, `markNotificationReadState()`, `markAllNotificationsRead()`. Routes sous `/api/v1/notifications*` dans `server/routes.ts`, strictement scopées à `req.user!.id`. Frontend : `src/components/NotificationBell.tsx`, monté dans `Header.tsx` à côté du bouton de session. Aucun canal externe (email/SMS/push) : in-app uniquement.

## 2. Principe directeur pour les LOTS 3 à 8

**Aucune nouvelle couche technique n'est nécessaire.** Les lots restants sont, pour l'essentiel, des extensions du routeur Express existant (`server/routes.ts`), de nouvelles fonctions dans `server/repository.ts`/`src/shared/workflow.ts`, et des composants React supplémentaires dans `src/components/`. Le seul ajout structurant potentiel identifié est une table d'historique/notifications (LOT 3/5) et une table de rapprochement documentaire (LOT 4) — toutes deux additives, décrites dans `PROJECT_DATA_MODEL.md`.

## 3. Pour chaque lot — gabarit de livrables techniques

Ce gabarit s'applique à LOT 3 à LOT 8 ; le détail métier est dans le document de chaque lot, pas répété ici.

| Élément | Où |
|---|---|
| Tables | `PROJECT_DATA_MODEL.md` §4 (proposées) / §1 (existantes) |
| Relations & contraintes | Suivre le patron cross-case déjà en place (`PROJECT_DATA_MODEL.md` §2) : toute nouvelle table liée à `case_id` doit avoir une FK composite PG + trigger SQLite équivalent + scoping applicatif. |
| Migrations | Prochain numéro réellement disponible au moment de l'implémentation (actuellement `008` et suivants), jamais une modification d'une migration déjà appliquée. Toujours une version `.down.sql` miroir. |
| Routes API | Sous `/api/v1/*`, dans `server/routes.ts`, protégées par `requireAuth`/`requireRole`/`authorizeCaseAccess` selon la table de droits du lot concerné — jamais de contrôle de rôle ad hoc (`req.user.role === 'x'`) écrit en ligne, toujours via `authz.ts`. |
| Services backend | `server/repository.ts` (accès données) et `src/shared/workflow.ts` (règles métier pures, testables sans DB) — garder cette séparation déjà en place plutôt que de mettre la logique dans les routes. |
| Composants frontend | `src/components/`, consommant `src/api/client.ts` (à étendre avec les nouveaux appels, pas dupliquer de logique fetch ailleurs). |
| Permissions | `server/authz.ts` (`CaseAction` à étendre si une nouvelle action métier apparaît) ; ne jamais créer un deuxième mécanisme de permission parallèle. |
| Événements métier | `audit_logs` via `writeAuditLog()`, `critical: true` par défaut pour toute mutation sensible (nouvelle action ajoutée à la liste déjà établie en LOT S5). |
| Tests unitaires | `src/shared/workflow.test.ts` pour toute nouvelle règle pure ; mocks pour les appels fournisseur externes (Gemini, futur email) plutôt que des appels réels dans les tests unitaires. |
| Tests d'intégration | `tests/*.test.ts` existants comme modèle (`tests/security.test.ts`, `tests/pg-migrations.test.ts`) ; tout nouveau test PG destructif doit respecter le garde-fou `assertDestructiveTestEnvironmentSafe` déjà en place (LOT S1) — ne jamais le contourner. |
| Tests E2E | `tests/e2e-infra.test.ts` comme socle d'infrastructure ; pas de nouveau framework E2E à introduire sans besoin démontré. |

## 4. Dépendances et risques de régression transversaux

- **Toute nouvelle route qui touche `cases`/`documents`/`transmissions` doit repasser par `authorizeCaseAccess`** — le risque de régression principal identifié dans l'historique du dépôt (LOT S2) est la réapparition d'un contrôle de rôle ad hoc qui court-circuite ce moteur centralisé.
- **Toute nouvelle table liée à un `case_id` doit respecter l'intégrité cross-case** (`PROJECT_DATA_MODEL.md` §2) — le risque de régression est une fuite de données entre dossiers par une table qui n'a pas la même discipline de contrainte que `documents`/`document_requirements`.
- **Toute nouvelle mutation critique doit passer par `writeAuditLog({critical: true})`** — le risque de régression est un trou d'audit sur une action sensible nouvellement introduite.
- **Le workflow dual SQLite/PostgreSQL doit rester synchronisé** : toute migration créée pour un lot doit avoir sa version `migrations/pg/0XX_*.sql` **et** `migrations/sqlite/0XX_*.sql`, comme c'est le cas pour 001 à 007.
- **Aucune route publique ne doit exposer, même indirectement, une donnée individuelle agrégable à un seul dossier** — risque déjà identifié pour l'Observatoire (LOT 7 §2.5), à surveiller pour toute nouvelle vue publique.

## 5. Ce que cette architecture ne couvre pas (hors périmètre confirmé)

- Pas de migration vers un autre framework frontend/backend.
- Pas de passage à une architecture microservices.
- Pas de multi-tenancy organisationnelle au-delà de ce qui existe déjà (`organizations`/`professional_accounts`), sauf besoin métier démontré (aucun identifié à ce jour).
- Pas d'introduction d'un second fournisseur IA, d'un second backend de stockage, ou d'une seconde base de données sans besoin démontré.
