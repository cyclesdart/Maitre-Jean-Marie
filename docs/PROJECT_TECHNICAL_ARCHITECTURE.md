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
