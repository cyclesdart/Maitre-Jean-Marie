# LOT 3 — Rapport d'implémentation : finalisation du module Transmission

**Dépôt** : `cyclesdart/Maitre-Jean-Marie` · **Branche** : `fix/security-audit-transactional-guards`
**Commits créés par cette mission** : aucun — tout est laissé non commité, conformément à la consigne « ne pas créer de commit sans instruction explicite ».
**Déploiement / fusion** : aucun.

---

## 1. État initial du LOT 3

Le workflow de transmission et le cycle de preuve de vente étaient déjà quasi complets avant cette mission (cf. `LOT3_TRANSMISSION_SPECIFICATIONS.md`, rédigé lors d'une mission de cadrage antérieure) :
- Machine à états fermée (`canTransitionTransmissionStatus`), cycle de preuve de vente en 3 étapes non contournable (`validateSaleProofInput`), tous deux dans `src/shared/workflow.ts`.
- Routes `POST /transmissions`, `POST /transmissions/:id/sale-declaration`, `PATCH /transmissions/:id/status` déjà fonctionnelles et protégées par `authorizeCaseAccess`/`requireRole`.
- Blocage pré-transmission entièrement tracé (`transmission_attempts`).
- 4 points de notification interne LOT 5 déjà raccordés (mission précédente).
- **Manquant** : aucun historique consultable des transitions génériques de statut (`TRANSMIS → REÇU → EN TRAITEMENT`, etc.) — seule la preuve de vente avait un historique dédié (`sale_proof_history`) ; aucune formalisation de l'accusé `REÇU` ; aucune API de lecture d'historique restituée à l'utilisateur.

## 2. Matrice des écarts (audit préalable)

| Fonctionnalité | État avant cette mission | Écart | Action |
|---|---|---|---|
| Workflow de transmission (états/transitions) | Opérationnel, fermé, testé | Aucun | Conservé à l'identique, aucune ligne modifiée |
| Preuve de vente (`DECLARED→JUSTIFIED→VALIDATED`) | Opérationnel, non contournable, testé | Aucun | Conservé à l'identique |
| Historique des transitions de statut génériques | **Absent** (seul `audit_logs.details_json` contenait `{from,to}`, non restitué) | Complet | Table `transmission_status_history` (migration 009) + écriture à chaque tentative, acceptée ou rejetée |
| Historique des actions (preuve de vente) | Opérationnel (`sale_proof_history`) | Aucun | Conservé ; intégré dans la même timeline fusionnée en lecture |
| Accusés de réception | **Absent** (statut `REÇU` = simple déclaration non tracée distinctement) | Partiel (D1 ouverte) | Formalisation déclarative (option A) avec note libre + disclaimer ; aucune preuve exigée (décision B non prise) |
| Preuves documentaires associées | Référence stockée (`sale_proof_document_id`) mais jamais restituée avec son nom de fichier à la lecture de l'historique | Partiel | Résolution sécurisée (scoping `case_id`) du nom de fichier dans la timeline |
| Consultation par acteur | **Absente** pour l'historique détaillé (seul `GET /cases/:id` existait, sans détail de transitions) | Complet | `GET /api/v1/cases/:id/transmission-history`, même garde d'autorisation que les lectures existantes |
| Notifications (LOT 5) | Opérationnelles (4 points de raccordement) | Aucun | **Conservées à l'identique** ; vérifiées non régressées |
| Journal d'audit (`audit_logs`) | Opérationnel, fail-closed | Aucun | Conservé à l'identique |
| Rejeu / concurrence | **Non géré explicitement** : un re-PATCH vers le même statut terminal ré-exécutait toute la logique (mutation, audit, historique, notification dupliqués) | Gap réel découvert pendant le test de concurrence | Court-circuit ajouté pour les transitions « même statut → même statut » (voir §4) |

Aucune fonctionnalité déjà correctement implémentée n'a été retouchée ou reconstruite.

## 3. Fonctionnalités complétées

1. **Historique complet et consultable** : `transmission_status_history` (migration 009) enregistre, pour chaque tentative de `PATCH /transmissions/:id/status` et chaque création de transmission (`POST /transmissions`) : la transmission concernée, l'état précédent/nouveau, l'acteur (id, nom, rôle), l'horodatage, le résultat (`APPLIED`/`REJECTED`), le motif le cas échéant, et une référence à l'événement de notification associé (`notification_event_type`). **Jamais dédupliqué** — à la différence des notifications, chaque tentative (y compris rejouée) est enregistrée séparément, car c'est un journal d'audit, pas un canal utilisateur.
2. **Consultation sécurisée de l'historique** : `getTransmissionHistoryForCase()` (`server/repository.ts`) fusionne, pour chaque transmission d'un dossier, sa timeline de transitions génériques et ses étapes de preuve de vente (`sale_proof_history`), triées chronologiquement, plus les tentatives de transmission bloquées pré-transmission (`transmission_attempts`). Les documents justificatifs associés sont résolus par nom de fichier, **strictement scopés au `case_id` du dossier consulté** (aucune résolution cross-case possible).
3. **Accusé de réception — partie non ambiguë** : la transition `TRANSMIS → REÇU` est marquée `is_receipt_acknowledgement=true` et peut porter une note libre optionnelle (`receiptNote`, nouveau champ facultatif du corps de `PATCH /transmissions/:id/status`). Le texte `RECEIPT_ACKNOWLEDGEMENT_DISCLAIMER` (`src/shared/workflow.ts`) énonce explicitement qu'il ne s'agit **ni d'une preuve juridique, ni d'une certification d'identité, ni d'un délai réglementaire**. Aucune valeur juridique n'a été inventée ; aucune règle de signature ou de présomption de réception n'a été ajoutée.
4. **Correction d'un gap de rejeu découvert en testant la concurrence** : avant cette mission, renvoyer deux fois la même transition (ex. deux requêtes concurrentes identiques, ou un simple retry réseau) ré-exécutait intégralement la mutation, l'écriture d'audit, l'historique et la notification. Un court-circuit a été ajouté : si `trans.status === nextStatus` (transition vers le même état, déjà explicitement autorisée comme no-op par `canTransitionTransmissionStatus`), la requête renvoie l'état actuel sans ré-exécuter aucun effet de bord. **Ceci ne modifie aucune règle de validation** (`canTransitionTransmissionStatus` continue de répondre `allowed=true` pour `from===to`, exactement comme avant) — cela empêche seulement la duplication des effets de bord d'une requête qui était déjà, par construction, un no-op métier.

## 4. Fonctionnalités déjà présentes et conservées sans modification

- `canTransitionTransmissionStatus`, `validateSaleProofInput` (`src/shared/workflow.ts`) — **aucune ligne modifiée**.
- Toutes les routes de transmission existantes conservent leur logique de validation, leurs permissions (`requireRole('facilitator','admin')`, `authorizeCaseAccess`) et leur comportement HTTP exact pour tous les cas déjà couverts.
- Les 4 points de raccordement notifications LOT 5 (`TRANSMISSION_BLOCKED_INCOMPLETE`, `CASE_TRANSMITTED`, `SALE_PROOF_DECLARED/JUSTIFIED`, `SALE_PROOF_REJECTED`/`SALE_VALIDATED`/`TRANSMISSION_STATUS_UPDATED`) — conservés tels quels ; seul un appel supplémentaire à `recordTransmissionStatusHistory()` a été ajouté à leurs côtés (jamais à leur place).
- `writeAuditLog` et ses garanties fail-closed — inchangé.
- `sale_proof_history` — inchangé (structure et sémantique intactes ; simplement intégré en lecture dans la timeline fusionnée).

## 5. Fichiers créés et modifiés

### Créés
- `migrations/pg/009_lot3_transmission_status_history.up.sql`, `.down.sql`
- `migrations/sqlite/009_lot3_transmission_status_history.up.sql`, `.down.sql`
- `tests/transmission-history.test.ts`
- `docs/LOT3_IMPLEMENTATION_REPORT.md` (ce document)

### Modifiés
| Fichier | Nature |
|---|---|
| `server/repository.ts` | ajout de `recordTransmissionStatusHistory()` (ne lève jamais d'exception, même contrat que `createNotification()`) et `getTransmissionHistoryForCase()` |
| `server/routes.ts` | nouvelle route `GET /cases/:id/transmission-history` ; ajout de l'enregistrement d'historique aux 3 points de transition existants (création, rejet, succès) ; nouveau champ optionnel `receiptNote` ; court-circuit anti-rejeu (§3.4) |
| `src/shared/types.ts` | `TransmissionAttemptRecord`, `TransmissionStatusHistoryEntry`, `TransmissionHistoryEntry`, `CaseTransmissionHistory` |
| `src/shared/workflow.ts` | ajout de `RECEIPT_ACKNOWLEDGEMENT_DISCLAIMER` (constante de texte, aucune règle modifiée) |
| `src/api/client.ts` | `getTransmissionHistory()`, champ `receiptNote` sur `updateTransmissionStatus()` |
| `src/components/UserPortal.tsx` | panneau extensible « Voir l'historique détaillé » |
| `scripts/migrate-sqlite-to-pg.ts` | ajout de `transmission_status_history` à `TABLE_COPY_ORDER` |
| `package.json` | ajout de `tests/transmission-history.test.ts` au script `test` |
| `tests/lot0.test.ts`, `tests/pg-migrations.test.ts`, `tests/security.test.ts` | mise à jour des comptes hardcodés (migrations 8→9, tables 36→37, index 35→36) |
| `docs/LOT3_TRANSMISSION_SPECIFICATIONS.md`, `docs/PROJECT_DATA_MODEL.md`, `docs/PROJECT_TECHNICAL_ARCHITECTURE.md`, `docs/PROJECT_DEPENDENCY_AND_EXECUTION_PLAN.md`, `docs/PROJECT_OPEN_DECISIONS.md` | mis à jour pour refléter l'implémentation |

## 6. Migrations

- **009** (`transmission_status_history`) — PostgreSQL et SQLite, ascendante et descendante, RLS + revoke anon/authenticated appliqués immédiatement côté PostgreSQL (même patron que 006/008). Aucune migration existante modifiée.

## 7. Routes API ajoutées ou modifiées

| Route | Changement |
|---|---|
| `GET /api/v1/cases/:id/transmission-history` | **Nouvelle**. `requireAuth` + `authorizeCaseAccess(action:'read')` — identique au contrôle déjà appliqué à `GET /cases/:id` et `GET /cases/:id/transmission-readiness`. |
| `PATCH /api/v1/transmissions/:id/status` | **Modifiée** (non cassante) : nouveau champ optionnel `receiptNote` dans le corps ; enregistrement d'historique ajouté aux branches succès et rejet ; court-circuit no-op pour `from===to`. Aucun champ existant, aucune validation existante, aucun code de statut existant n'a changé de comportement. |
| `POST /api/v1/transmissions` | **Modifiée** (non cassante) : enregistrement d'historique ajouté à la branche succès. Comportement HTTP inchangé. |

## 8. Protections de sécurité

- **Isolation entre dossiers** : `getTransmissionHistoryForCase()` ne requête jamais que par `case_id`/`transmission_id` liés ; la résolution des noms de documents justificatifs est explicitement filtrée par `case_id` (`WHERE case_id = ? AND id IN (...)`), jamais par un `document_id` nu — aucune fuite cross-case possible même si une ligne corrompue existait.
- **Contrôle d'accès à l'historique** : testé explicitement par requête HTTP réelle — un utilisateur sans lien avec le dossier (403), un professionnel non affecté (403), une requête non authentifiée (401) ne peuvent jamais lire l'historique d'un dossier tiers (`tests/transmission-history.test.ts`, tests 4 et 4b).
- **Non-corruption transactionnelle** : `recordTransmissionStatusHistory()` ne lève jamais d'exception (même contrat que `createNotification()`), garantissant qu'un échec d'écriture d'historique ne peut jamais annuler une mutation métier déjà décidée.
- **Aucun nouveau chemin de décision automatique** : aucune des nouvelles fonctions n'écrit `transmissions.status` ou `sale_validation_state` — elles ne font que lire un état déjà décidé par `canTransitionTransmissionStatus`/`validateSaleProofInput`, ou journaliser un résultat déjà obtenu. Vérifié explicitement par relecture complète de `server/routes.ts` et par les tests 3a/5a/5b/5c/5d.
- **RLS PostgreSQL** activé immédiatement sur `transmission_status_history` (migration 009), cohérent avec les 36 autres tables.
- **Agents IA / HERMES** : aucun accès direct introduit à PostgreSQL ou à `service_role`. Le nouvel endpoint de lecture est un point d'entrée HTTP authentifié de plus, consommable exactement comme les autres par un utilisateur réel.

## 9. Résultats des tests

### 9.1 Nouveau fichier `tests/transmission-history.test.ts` (11 tests, isolé)
```
# pass 11
# fail 0
```
Couverture exacte demandée par la mission : création d'une transmission (1), historique des transitions + consultation (1, 2a/2b), preuves documentaires associées (2a), accusé de réception déclaratif non-juridique (2b), transition non autorisée rejetée et enregistrée (3a), tentative de contournement par rôle non autorisé (3b), isolation/IDOR sur la lecture d'historique (4, 4b), tentative de contournement de `VENTE RÉALISÉE` sans preuve (5a), cohérence audit/notification/historique sur une validation légitime (5b), rejeu d'une requête identique (5c), concurrence réelle de deux requêtes identiques (5d).

### 9.2 Suite complète (`npm test`)
```
# tests 72
# pass 58
# fail 14
```
Les 14 échecs sont **identiques, avant et après cette mission** — mêmes causes déjà documentées dans `LOT5_IMPLEMENTATION_REPORT.md` §9.2 (13 échecs `SELF_SIGNED_CERT_IN_CHAIN` nécessitant un certificat Supabase réel absent de ce sandbox ; 1 échec pré-existant et dépendant de l'ordre d'exécution de certaines variables d'environnement entre fichiers, reproductible sur le commit de départ sans aucune modification). **Aucune régression du socle LOT 5** : `tests/notifications.test.ts` (12 tests) reste entièrement vert.

### 9.3 Lint
```
tsc --noEmit → 0 erreur
```

### 9.4 Build
```
npm run build → succès (vite build + esbuild server bundle)
```

### 9.5 Tests non exécutés (raison précise)
- `tests/pg-migrations.test.ts` (vérification RLS/privilèges réelle sur la migration 009) : nécessite `TEST_DATABASE_URL` vers une instance Supabase `lrp-test` — absente de ce sandbox. Le fichier a été mis à jour (comptes de tables/index/migrations) mais n'a pas pu être exécuté contre une vraie base ici — gap d'environnement, pas un échec de test.
- Test E2E navigateur réel du panneau d'historique dans `UserPortal.tsx` : pas de navigateur disponible. Compilation stricte + build de production réussis, mais aucune vérification visuelle réelle n'a été faite — **à vérifier manuellement avant mise en production**.

## 10. Régressions ou anomalies

Aucune régression détectée. Le seul changement de comportement observable est le court-circuit anti-rejeu (§3.4), qui **élimine** une duplication d'effets de bord qui existait déjà avant cette mission (confirmé en écrivant le test de concurrence `5d` avant le correctif : il échouait en révélant 2 notifications pour un seul événement métier, pas en cassant une protection). Ce n'est pas une régression : c'est la correction d'un gap latent, découvert par le test que la mission demandait explicitement d'écrire.

## 11. Décisions métier encore ouvertes

Voir `docs/PROJECT_OPEN_DECISIONS.md` pour le registre complet. Pour ce lot :
- **D1** (mise à jour, non résolue) : le choix entre accusé déclaratif (option A, substrat désormais implémenté) et accusé avec preuve obligatoire (option B, non implémenté) reste à trancher par le responsable du projet.
- **D12** (inchangée) : réutilisation de la table `tasks` par LOT 3 ou LOT 5 — non traitée par cette mission, hors périmètre.
- **D13/D14** (LOT 5, RGPD et rétention des notifications) : **non tranchées**, conformément à la consigne explicite de ne pas les résoudre dans cette mission.

## 12. Statut réel du LOT 3

**Complet** au regard des compléments identifiés dans `LOT3_TRANSMISSION_SPECIFICATIONS.md` §11-12 : historique exposé et consultable, accusé de réception formalisé pour sa partie non ambiguë, raccordement LOT 5 conservé et vérifié non régressé, aucun contournement de `VENTE RÉALISÉE` introduit, gap de rejeu corrigé. Le seul point non clos est la décision métier D1 elle-même (A vs B), explicitement hors mandat de cette mission.

## 13. Prérequis pour le LOT 4

Aucun prérequis technique : LOT 4 (rapprochement inter-documents IA, tests directs de `server/gemini.ts`) est indépendant du travail réalisé ici et peut démarrer immédiatement, comme déjà noté dans `PROJECT_DEPENDENCY_AND_EXECUTION_PLAN.md`.
