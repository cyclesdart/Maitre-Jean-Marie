# Plan de dépendances et d'exécution — LOTS 3 à 8

Ce document ordonne les travaux restants. Il ne lance aucun développement : c'est la référence à suivre lors de la prochaine mission d'implémentation.

## 1. Dépendances entre lots

```
LOT 0 (socle sécurité)  — achevé, hors périmètre
   │
   ├── LOT 4 (IA documentaire)   — indépendant, peut démarrer immédiatement
   │        │
   │        └── alimente LOT 3 (exceptions mieux qualifiées, pas bloquant)
   │
   ├── LOT 6 (Média)             — indépendant, peut démarrer immédiatement
   │
   ├── LOT 3 (Transmission)      — indépendant pour son socle (déjà quasi complet)
   │        │
   │        └── dépend de LOT 5 pour la notification de changement de statut (non bloquant pour le socle, bloquant pour l'expérience complète)
   │
   ├── LOT 5 (Communication)     — son socle (notification interne) ne dépend de rien ; ses extensions (email/SMS) dépendent d'une décision produit + fournisseur (LOT 8)
   │
   ├── LOT 7 (Observatoire)      — indépendant pour les filtres/export ; dépend d'une décision de permission avant toute extension (LOT 7 §2.5)
   │
   └── LOT 8 (Extensions)        — ne démarre un développement concret qu'après confirmation d'un besoin précis (par ex. fournisseur email choisi pour LOT 5) ; sinon reste à l'état de document de cadrage
```

Aucun lot ne bloque réellement un autre au niveau du code existant : LOT 3 et LOT 4 fonctionnent déjà sans LOT 5/6/7/8. C'est une opportunité — les lots peuvent être développés en parallèle par des équipes/agents différents sans séquence stricte, à l'exception des points de dépendance explicites ci-dessus.

## 2. Ordre recommandé (si une seule équipe/agent exécute séquentiellement)

| Ordre | Lot | Pourquoi à cette place |
|---|---|---|
| 1 | LOT 5 — socle notification interne seulement (§3 de `LOT5_COMMUNICATION_SPECIFICATIONS.md`) — **FAIT**, voir `LOT5_IMPLEMENTATION_REPORT.md` | Débloque la valeur complète de LOT 3 sans dépendance externe ; rapide et sans décision produit lourde. |
| 2 | LOT 3 — compléments (historique exposé, décision accusé de réception) | Backend déjà prêt, bénéficie immédiatement du socle LOT 5. |
| 3 | LOT 4 — rapprochement inter-documents + tests `gemini.ts` | Indépendant, valeur ajoutée directe pour les facilitateurs, aucune dépendance externe. |
| 4 | LOT 6 — statut éditorial (`DRAFT`/`PUBLISHED`/`ARCHIVED`) | Indépendant, rapide, sans dépendance externe. |
| 5 | LOT 7 — décision de permission + k-anonymat, puis filtres/export | La décision de permission doit précéder toute extension ; une fois actée, le reste est rapide. |
| 6 | LOT 8 | Ne devient un chantier de code qu'après qu'un besoin confirmé apparaisse (probablement issu de LOT 5 "extensions" ou LOT 7 "cartographie"). Peut rester à l'état de document jusque-là sans bloquer le reste. |

## 3. Pour chaque lot — objectifs / dépendances / prérequis / livrables / tests / critères de clôture / risques / décisions humaines

### LOT 3 — Transmission
- **Objectifs** : historique de statuts exposé à l'utilisateur, substrat technique de l'accusé de réception.
- **Statut** : **complété** (migration 009, `getTransmissionHistoryForCase`/`recordTransmissionStatusHistory` dans `server/repository.ts`, route `GET /api/v1/cases/:id/transmission-history`, panneau `UserPortal.tsx`) — voir `LOT3_IMPLEMENTATION_REPORT.md`.
- **Dépendances** : LOT 5 (socle) pour la notification complète — déjà livré, conservé sans modification.
- **Prérequis** : aucun.
- **Livrables réalisés** : endpoint de lecture d'historique, UI `UserPortal` correspondante, formalisation déclarative (option A) de l'accusé `REÇU` avec note libre optionnelle et disclaimer explicite (`RECEIPT_ACKNOWLEDGEMENT_DISCLAIMER`).
- **Tests** : `tests/transmission-history.test.ts` (11 tests : création, preuve documentaire associée, accusé déclaratif, transition illégale rejetée + enregistrée, permission, isolation/IDOR, contournement de `VENTE RÉALISÉE`, cohérence audit/notification/historique, rejeu/concurrence) — tous verts.
- **Correctif découvert en testant la concurrence** : un re-PATCH vers le même statut (resend/rejeu) ne déclenche plus de mutation/audit/notification dupliqués (court-circuit ajouté dans `PATCH /transmissions/:id/status`, sans toucher `canTransitionTransmissionStatus`/`validateSaleProofInput`).
- **Critères de clôture** : voir `LOT3_TRANSMISSION_SPECIFICATIONS.md` §12 — atteints, sauf la décision métier A/B elle-même (hors mandat).
- **Risques** : aucun contournement introduit — vérifié explicitement par test (`tests/transmission-history.test.ts` 3a, 5a, 5c, 5d).
- **Décisions humaines nécessaires** : option A/B accusé de réception reste à trancher formellement (D1, mise à jour mais non résolue).

### LOT 4 — IA documentaire
- **Objectifs** : `reconcileCaseDocuments()`, tests directs `gemini.ts`, audit `retrieveRagSources()`.
- **Statut** : **complété** (migration 010, `server/documentReconciliation.ts`, 3 routes, 2 suites de tests dédiées) — voir `LOT4_IMPLEMENTATION_REPORT.md`.
- **Dépendances** : aucune.
- **Prérequis** : aucun (les champs extraits existent déjà).
- **Livrables réalisés** : service + table `document_cross_references` + 3 endpoints facilitateur/admin ; suite de tests `tests/gemini.test.ts` (19 tests) ; suite d'intégration `tests/document-reconciliation.test.ts` (10 tests) ; correction d'un plantage sur JSON malformé ; extension des motifs de détection d'injection en français.
- **Tests** : `npm test` → 87 pass / 14 fail (baseline environnementale inchangée, vérifiée par comparaison directe).
- **Critères de clôture** : `LOT4_AI_DOCUMENTARY_SPECIFICATIONS.md` §5 — atteints.
- **Risques** : aucun — le rapprochement ne réappelle jamais Gemini (vérifié par relecture du code et par test).
- **Décisions humaines nécessaires** : stratégie de troncature pour les documents volumineux (D2, inchangée) ; exposition des constats de rapprochement au propriétaire du dossier ou au RAG (D15, nouvelle).

### LOT 5 — Communication
- **Objectifs** : socle notification interne ; extensions email/SMS différées.
- **Statut** : **socle implémenté** (migration 008, `server/notifications.ts`, routes `/api/v1/notifications*`, `NotificationBell.tsx`) — voir `LOT5_IMPLEMENTATION_REPORT.md` pour le détail complet et ce qui reste ouvert.
- **Dépendances** : aucune pour le socle (confirmé : implémenté sans dépendance externe).
- **Prérequis** : décision table dédiée vs. extension `chatbot_messages` — **tranchée : table dédiée `notifications`** (cf. D3 dans `PROJECT_OPEN_DECISIONS.md`, retirée du registre).
- **Livrables réalisés** : déclencheurs internes sur 4 points LOT 3 (transmission bloquée, transmission créée, déclaration/justification de preuve de vente, rejet ou validation de « VENTE RÉALISÉE »), indicateur non-lu + liste frontend dans `Header.tsx`.
- **Tests** : `tests/notifications.test.ts` (12 tests : non-corruption transactionnelle, dédoublonnage, isolation stricte, pagination, comptage, bascule lu/non-lu) — tous verts.
- **Reste ouvert** : email/SMS externes (différés, §4 de `LOT5_COMMUNICATION_SPECIFICATIONS.md`), interaction avec l'anonymisation RGPD (D13, nouveau), suppression/archivage des notifications (non spécifié, non implémenté).
- **Critères de clôture** : `LOT5_COMMUNICATION_SPECIFICATIONS.md` §9 — socle atteint ; les extensions §4 restent hors périmètre.
- **Risques** : confusion entre consentement de traitement (`consent_records`) et consentement de canal si mal distingués dès le départ (sans objet tant qu'il n'y a qu'un canal in-app).
- **Décisions humaines nécessaires** : fournisseur email/SMS si/quand l'extension externe est engagée (§4) ; interaction RGPD/notifications (D13) ; politique de suppression/archivage (D14, nouveau).

### LOT 6 — Média
- **Objectifs** : statut éditorial, write path vidéo, droits/provenance distincts.
- **Statut** : **complété** (migration 011, `server/mediaWorkflow.ts`, 11 nouvelles routes, `tests/media-workflow.test.ts`) — voir `LOT6_IMPLEMENTATION_REPORT.md`.
- **Dépendances** : aucune.
- **Prérequis** : aucun.
- **Livrables réalisés** : workflow à 5 états (`BROUILLON`→`EN_REVUE`→`VALIDÉ`→`PUBLIÉ`→`ARCHIVÉ`), filtrage `GET /media`, backfill `PUBLIÉ` des lignes existantes, write path vidéo (URL externe), historique éditorial append-only, panneau `AdminConsole.tsx`.
- **Tests** : `tests/media-workflow.test.ts` (17 tests) — tous verts. Suite complète : 104 pass / 14 fail (baseline environnementale inchangée).
- **Critères de clôture** : `LOT6_MEDIA_SPECIFICATIONS.md` §5 — atteints pour la partie technique.
- **Risques** : corrigé pendant l'implémentation — la migration backfill toutes les lignes existantes en `PUBLIÉ` (vérifié par test `0.`), rien n'a disparu de `GET /media`.
- **Décisions humaines nécessaires** : contributeur (D6, toujours ouverte), hébergement vidéo (D7, toujours ouverte — abstraction technique posée).

### LOT 7 — Observatoire
- **Objectifs** : seuil de k-anonymat sans décider D8, filtres/export indépendants de D8 (donc authentifiés).
- **Statut** : **complété** (`server/observatory.ts`, seuil appliqué, vue détaillée + export authentifiés) — voir `LOT7_IMPLEMENTATION_REPORT.md`.
- **Dépendances** : aucune technique — D8 a été explicitement contournée en gardant l'endpoint public inchangé et en réservant toute nouveauté à `facilitator`/`admin`.
- **Prérequis** : aucun (D8 non tranchée, comme demandé).
- **Livrables réalisés** : seuil minimal d'effectif (`OBSERVATORY_MIN_GROUP_SIZE`, D16 ouverte sur sa valeur), filtres `territory`/`caseType`/dates (vue détaillée authentifiée), export CSV authentifié et audité, répartitions supplémentaires (`byCommune`, `byTransmissionStatus`), `docs/OBSERVATORY_METHODOLOGY.md`.
- **Tests** : `tests/observatory.test.ts` (14 tests) — tous verts.
- **Critères de clôture** : `LOT7_OBSERVATORY_SPECIFICATIONS.md` §5 — atteints pour la partie technique indépendante de D8.
- **Risques** : résiduel documenté (attaque par différence sur la vue détaillée) — atténué (authentification, audit, rate limit), non éliminé ; voir `OBSERVATORY_METHODOLOGY.md` §4.
- **Décisions humaines nécessaires** : D8 (public/restreint de l'endpoint existant), D9 (historique), D10 (cartographie visuelle), D16 (valeur du seuil) — toutes confirmées ouvertes, aucune tranchée par cette mission.

### LOT 8 — Extensions et intégrations **(complété — 2026-11-25)**
- **Objectifs** : préparer une architecture de connecteurs minimale, sans inventer de connexion réelle à un organisme/service externe non confirmé. Atteint.
- **Dépendances** : toujours dépendant des décisions de LOT 5 (fournisseur notification, D4/D5) et LOT 7 (cartographie, D10) et LOT 6 (vidéo, D7) pour qu'une intégration réelle devienne nécessaire — **non débloqué par ce lot**, qui ne tranche aucune de ces décisions.
- **Livrables réalisés** : `server/integrations.ts` (contrat `IntegrationConnector`, registre en mémoire, connecteur réel unique `gemini-ai`, primitives webhook/idempotence/backoff génériques, abstractions typées non implémentées `NotificationChannelProvider`/`MediaStorageProvider`/`MappingProvider`), route `GET /integrations/status` (admin, auditée), `docs/INTEGRATION_ARCHITECTURE.md`, `docs/LOT8_IMPLEMENTATION_REPORT.md`. Aucune nouvelle table (voir `PROJECT_DATA_MODEL.md`).
- **Tests** : `tests/integrations.test.ts` (19 tests : registre, secrets, signature webhook, anti-replay, idempotence, backoff, autorisation/rate limit/audit de la route HTTP).
- **Critères de clôture** : `LOT8_INTEGRATIONS_SPECIFICATIONS.md` §7 et le §23 de la mission d'implémentation — atteints pour la partie technique indépendante des décisions produit/fournisseur.
- **Risques évités** : aucun cadre de connecteurs persistant (table dédiée) n'a été construit avant qu'un second besoin réel n'apparaisse (évite la sur-ingénierie explicitement déconseillée par le cadrage, §3).
- **Décisions humaines nécessaires** : D11 reste ouverte dans son intégralité (quelle catégorie devient réelle, avec quel partenaire, avec quels identifiants) — ce lot prépare l'accueil de la réponse, il ne la devine pas.

## 4. Travaux immédiatement exécutables sans aucune décision humaine préalable

- LOT 5 §3 (socle notification interne) — **FAIT**.
- LOT 4 §2.1 (rapprochement inter-documents) et §2.3 (tests `gemini.ts`).
- LOT 6 §2.2 (statut éditorial `DRAFT`/`PUBLISHED`/`ARCHIVED`).
- LOT 3 §5 (historique de transmission exposé côté lecture — indépendant de la décision d'accusé de réception).

## 5. Travaux bloqués par une décision métier ou un accès externe

Tous consolidés dans `PROJECT_OPEN_DECISIONS.md`.
