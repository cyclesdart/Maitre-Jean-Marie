# LOT 5 — Rapport d'implémentation : socle de notifications internes

**Dépôt** : `cyclesdart/Maitre-Jean-Marie` · **Branche** : `fix/security-audit-transactional-guards`
**HEAD au début de la mission** : `09365ef` (docs: formalize functional/technical specifications for Lots 3-8)
**Commits créés par cette mission** : aucun — tout est laissé non commité, conformément à la consigne « ne pas créer de commit sans instruction explicite ».
**Déploiement / fusion** : aucun. Rien n'a été poussé, fusionné ni déployé.

---

## 1. Ce qui existait avant l'intervention

- Aucun mécanisme de notification interne en dehors des messages système (`chatbot_messages`, `sender_role='system'`, `is_reminder`) déclenchés manuellement par `/facilitation/send-reminder`.
- Aucune table, aucune route, aucun composant frontend dédiés aux notifications.
- Spécifications déjà rédigées dans `docs/LOT5_COMMUNICATION_SPECIFICATIONS.md` (mission de cadrage précédente), avec une décision ouverte (D3 : table dédiée vs. réutilisation de `chatbot_messages`).

## 2. Ce qui a réellement été développé

### 2.1 Backend
- **Migration 008** (`notifications`) : table dédiée, RLS activé immédiatement (même patron que la migration 006), dédoublonnage par index unique partiel `(user_id, dedup_key) WHERE dedup_key IS NOT NULL`.
- **`server/notifications.ts`** (nouveau module) :
  - `createNotification()` — **ne lève jamais d'exception** : toute erreur (contrainte violée, DB indisponible) est interceptée, journalée en console et renvoyée comme `{created:false, error}`. Testé explicitement (A1, A2).
  - `listNotificationsForUser()` — pagination serveur (page/pageSize bornés 1..100), filtre `status` (ALL/UNREAD/READ) et `category`, retourne `total` et `unreadCount`.
  - `countUnreadNotifications()`, `markNotificationReadState()`, `markAllNotificationsRead()` — tous strictement scopés à l'`userId` passé par l'appelant, jamais à une valeur fournie par le client.
  - `buildNotificationDedupKey()` — clé déterministe sans horodatage, pour que la relecture du même événement métier soit un no-op silencieux.
- **4 points d'intégration LOT 3** (les seuls prévus par `LOT5_COMMUNICATION_SPECIFICATIONS.md` §3.2), tous dans `server/routes.ts`, sans modifier une seule ligne de la logique métier existante :
  1. `POST /transmissions`, branche de refus (`TRANSMISSION_BLOCKED_INCOMPLETE`) → notifie le propriétaire du dossier.
  2. `POST /transmissions`, branche de succès (`CASE_TRANSMITTED`) → notifie le propriétaire (catégorie `TRANSMISSION`).
  3. `POST /transmissions/:id/sale-declaration` (`SALE_PROOF_DECLARED`/`SALE_PROOF_JUSTIFIED`) → notifie le propriétaire (catégorie `SALE_PROOF`).
  4. `PATCH /transmissions/:id/status` : branche de rejet d'une tentative `VENTE RÉALISÉE` (`SALE_PROOF_REJECTED`) **et** branche de succès (`SALE_VALIDATED` / `TRANSMISSION_STATUS_UPDATED`).
  - Dans chaque transaction (`db.transaction`), l'appel est fait **après** l'écriture métier et l'audit log, avec le même client `tx` — mais comme `createNotification()` ne lève jamais, un échec de l'INSERT notification ne peut pas faire échouer/rollback la transaction métier (vérifié par le test A2, qui force une violation de contrainte à l'intérieur d'une transaction et confirme que l'écriture métier voisine est bien committée).
  - Aucune notification n'anticipe un état : celles liées à `VENTE RÉALISÉE` ne sont émises **qu'après** que `canTransitionTransmissionStatus()` + `validateSaleProofInput()` ont déjà validé et persisté la transition (vérifié par le test B3 : une tentative refusée ne génère jamais un message qui donnerait l'impression que la vente a eu lieu).
- **Routes** (`requireAuth` sur toutes) :
  - `GET /api/v1/notifications` (pagination + filtres `status`/`category`)
  - `GET /api/v1/notifications/unread-count`
  - `PATCH /api/v1/notifications/:id/read`
  - `PATCH /api/v1/notifications/:id/unread`
  - `PATCH /api/v1/notifications/read-all`

### 2.2 Frontend
- `src/shared/types.ts` : `NotificationCategory`, `NotificationRecord`.
- `src/api/client.ts` : `listNotifications`, `getUnreadNotificationCount`, `markNotificationRead`, `markNotificationUnread`, `markAllNotificationsRead`.
- `src/components/NotificationBell.tsx` (nouveau) : icône `Bell` (lucide-react, cohérent avec les autres composants) avec badge de compteur non-lu (poll toutes les 30 s), panneau déroulant avec liste paginée (20 par page), état lu/non-lu visuel, bouton « Tout marquer lu », états chargement/vide/erreur, clic sur une notification → marque lue + navigue vers le dossier concerné si l'appelant fournit `onOpenCase`.
- `src/components/Header.tsx` : monte `<NotificationBell>` à côté du bouton de session, uniquement si `session` existe.
- `src/App.tsx` : `handleOpenCaseFromNotification()` sélectionne le dossier et bascule vers l'espace utilisateur ou facilitateur selon le rôle.

### 2.3 Ce qui n'a pas été fait (hors périmètre explicite de cette mission)
- Aucun fournisseur email/SMS/WhatsApp/push — conforme à l'interdiction explicite de la mission.
- Aucune suppression/archivage de notification (non spécifié dans `LOT5_COMMUNICATION_SPECIFICATIONS.md` — nouvelle décision ouverte D14).
- Aucun changement à `handleRgpdErasure()` ou à toute règle de validation humaine du LOT 3.

## 3. Fichiers créés

- `migrations/pg/008_lot5_notifications.up.sql`, `.down.sql`
- `migrations/sqlite/008_lot5_notifications.up.sql`, `.down.sql`
- `server/notifications.ts`
- `src/components/NotificationBell.tsx`
- `tests/notifications.test.ts`
- `docs/LOT5_IMPLEMENTATION_REPORT.md` (ce document)

## 4. Fichiers modifiés

| Fichier | Nature du changement |
|---|---|
| `server/routes.ts` | imports + 5 nouvelles routes + 4 points d'intégration (notification best-effort) dans les routes de transmission existantes — **aucune ligne de règle métier modifiée** |
| `src/shared/types.ts` | ajout de `NotificationCategory`/`NotificationRecord` |
| `src/api/client.ts` | 5 nouvelles fonctions d'appel API |
| `src/components/Header.tsx` | montage de `NotificationBell`, nouvelle prop `onOpenCaseFromNotification` |
| `src/App.tsx` | handler de navigation depuis une notification |
| `scripts/migrate-sqlite-to-pg.ts` | ajout de `notifications` à `TABLE_COPY_ORDER` |
| `package.json` | ajout de `tests/notifications.test.ts` au script `test` |
| `tests/lot0.test.ts`, `tests/pg-migrations.test.ts`, `tests/security.test.ts` | mise à jour des comptes hardcodés (migrations 001→008, tables 35→36, index 33→35) pour refléter l'ajout de la table `notifications` — **aucune assertion de sécurité affaiblie, uniquement des comptes mis à jour** |
| `docs/PROJECT_DATA_MODEL.md`, `docs/PROJECT_TECHNICAL_ARCHITECTURE.md`, `docs/PROJECT_DEPENDENCY_AND_EXECUTION_PLAN.md`, `docs/PROJECT_OPEN_DECISIONS.md` | mis à jour pour refléter l'implémentation (D3 tranchée, D13/D14 ajoutées) |

## 5. Migrations créées

- **008** (`notifications`) — PostgreSQL et SQLite, ascendante et descendante, RLS + revoke anon/authenticated appliqués immédiatement côté PostgreSQL (cohérent avec le patron de la migration 006). Aucune migration existante n'a été modifiée.

## 6. Endpoints ajoutés

| Méthode | Route | Permission |
|---|---|---|
| GET | `/api/v1/notifications` | utilisateur authentifié, scope = lui-même |
| GET | `/api/v1/notifications/unread-count` | idem |
| PATCH | `/api/v1/notifications/:id/read` | idem (404 si id inexistant **ou** appartenant à un autre utilisateur — pas de fuite d'existence) |
| PATCH | `/api/v1/notifications/:id/unread` | idem |
| PATCH | `/api/v1/notifications/read-all` | idem |

## 7. Règles de sécurité appliquées

- **Identité du destinataire** : exclusivement `req.user!.id` (résolu côté serveur depuis le JWT vérifié) — jamais un champ transmis par le client. Aucune route n'accepte de `userId` en paramètre.
- **Pas de fuite d'IDOR** : une tentative de marquer comme lue une notification d'un autre utilisateur renvoie **404**, identique au cas d'un id inexistant (testé explicitement en C1).
- **Isolation stricte** : testée par requête HTTP réelle entre deux comptes (Marc / Sophie), pas seulement au niveau unitaire (C1).
- **RLS PostgreSQL** activé sur `notifications` dès la migration 008, avec revoke `anon`/`authenticated`, cohérent avec les 35 autres tables.
- **Non-corruption transactionnelle** : testée explicitement (A2) — un échec de `createNotification()` à l'intérieur d'une transaction ne provoque jamais de rollback de la mutation métier voisine.
- **Aucun contournement de la validation humaine LOT 3** : les notifications liées à `VENTE RÉALISÉE` ne font que refléter un état déjà tranché par `canTransitionTransmissionStatus()`/`validateSaleProofInput()` ; aucune route de notification n'écrit dans `transmissions`, `sale_proof_history` ou tout autre état métier.
- **HERMES / agents IA** : aucun code de ce socle n'ouvre un accès direct à PostgreSQL ou à `service_role` — tout passe par les routes HTTP `/api/v1/notifications*`, consommables exactement comme par un utilisateur humain authentifié.

## 8. Intégrations LOT 3 réalisées

Les 4 points listés en §2.1, correspondant exactement aux 3 catégories d'événements prévues par `LOT5_COMMUNICATION_SPECIFICATIONS.md` §3.2 (changement de statut de transmission, résultat `SALE_PROOF_*`, rejet de transmission). Aucun autre point d'intégration (ex. `/facilitation/send-reminder`) n'a été touché : il n'était pas dans la liste des événements prévus, conformément à la consigne « brancher uniquement les événements prévus par les spécifications ».

## 9. Tests exécutés et résultats exacts

### 9.1 Nouveau fichier `tests/notifications.test.ts` (12 tests, isolé)
```
# pass 12
# fail 0
```
Couverture : non-levée d'exception (A1), non-corruption transactionnelle (A2), dédoublonnage d'un événement rejoué (A3), non-dédoublonnage d'événements distincts (A4), notification sur transmission bloquée + non-duplication à la relecture (B1), notification sur transmission réussie (B2), notification de rejet de `VENTE RÉALISÉE` sans jamais laisser croire que la vente a eu lieu (B3), notification de déclaration/justification puis de validation de vente (B4), isolation stricte inter-utilisateurs + 404 anti-IDOR (C1), comptage non-lu / lecture unique / lecture groupée / bascule lu↔non-lu / pagination (C2), 401 sur toutes les routes sans authentification (C3), scoping strict de `markAllNotificationsRead`/`markNotificationReadState` par `userId` (C4).

### 9.2 Suite complète (`npm test`)
```
# tests 61
# pass 47
# fail 14
```
Les 14 échecs sont **identiques, avant et après cette mission** (vérifié par comparaison directe en isolant les changements via `git stash`) :
- 13 échecs `SELF_SIGNED_CERT_IN_CHAIN` dans `tests/storage-outbox.test.ts` — nécessitent un vrai certificat SSL Supabase configuré localement (`DATABASE_SSL_CA`), absent de ce sandbox. Sans rapport avec ce socle.
- 1 échec pré-existant (`19. Supabase Supavisor pool tuning...` dans `tests/lot0.test.ts`) — confirmé reproductible **même sur le commit de départ, sans aucune modification**, et dépendant de l'ordre d'exécution de certaines variables d'environnement entre fichiers de test. Non lié à ce socle.

### 9.3 Lint
```
tsc --noEmit  →  0 erreur
```

### 9.4 Build
```
npm run build  →  succès (vite build + esbuild server bundle)
```

### 9.5 Tests non exécutés (raison précise)
- `tests/pg-migrations.test.ts` (test PostgreSQL réel incluant la vérification RLS/privilèges sur la migration 008) : nécessite `TEST_DATABASE_URL` pointant vers une instance Supabase réelle `lrp-test` — absente de ce sandbox. Le fichier a été mis à jour (comptes de tables/index/migrations) mais n'a pas pu être exécuté contre une vraie base ici. C'est un **gap d'exécution d'environnement**, pas un échec de test.
- Tests E2E navigateur de `NotificationBell.tsx` : pas de navigateur disponible dans cet environnement. Compilation TypeScript stricte + build de production réussis, mais aucune vérification visuelle réelle n'a été faite. **Ceci doit être vérifié manuellement avant mise en production.**

## 10. Régressions ou anomalies

Aucune régression détectée dans les suites LOT 0/3/4 existantes (`SEC-S1` à `SEC-S6`, `workflow.test.ts`, tests de transmission/vente). Les seuls changements de résultat de test sont les comptes numériques mis à jour pour refléter la 36ᵉ table (`notifications`) — pas des affaiblissements de contrôle.

## 11. Décisions métier restant ouvertes

Voir `docs/PROJECT_OPEN_DECISIONS.md` pour le registre complet. Celles concernant directement ce socle :
- **D13** (nouvelle) : les notifications d'un compte anonymisé par RGPD restent en base (le `ON DELETE CASCADE` ne se déclenche jamais car `handleRgpdErasure()` anonymise sans supprimer la ligne `users`). Décision de purge/anonymisation du contenu à prendre — non codée ici.
- **D14** (nouvelle) : aucune politique de suppression/archivage des notifications n'existe. Décision de rétention à prendre.
- **D4/D5** (déjà enregistrées) : fournisseur email/SMS si l'extension externe est un jour engagée — non engagée ici, par interdiction explicite de la mission.

## 12. Statut réel du LOT 5

**Socle interne complet et fonctionnel**, intégré à LOT 3 sans toucher à ses règles de validation. Les extensions externes (email/SMS/WhatsApp/push) restent entièrement non commencées, comme demandé. Le LOT 5 n'est donc **pas clos dans son intégralité** (les spécifications §4 restent ouvertes), mais le socle qui était la mission ici **est terminé et testé**.

## 13. Prérequis pour engager le prochain lot

- Pour continuer LOT 3 (historique de transmission exposé, décision d'accusé de réception) : aucun prérequis technique supplémentaire — le socle LOT 5 est disponible.
- Pour LOT 4 (rapprochement inter-documents) : indépendant, peut démarrer immédiatement.
- Pour étendre LOT 5 aux canaux externes : nécessite une décision produit sur le fournisseur (D4/D5) avant tout code.
