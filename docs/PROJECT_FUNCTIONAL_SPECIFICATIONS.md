# Spécifications fonctionnelles — LA ROUTE DU PATRIMOINE

**Dépôt de référence** : `cyclesdart/Maitre-Jean-Marie`
**Date de cadrage** : 2026-11-24
**Branche d'audit** : `fix/security-audit-transactional-guards`
**Mission** : formaliser ce qui existe réellement et ce qui reste à construire pour les LOTS 3 à 8, sans inventer de règle métier, juridique ou de partenariat. Aucune ligne de code applicatif n'a été modifiée pendant cette mission ; aucune migration n'a été créée ; rien n'a été déployé.

---

## 1. Méthode de cadrage

Chaque exigence énoncée dans les 11 documents produits est étiquetée selon son origine :

- **[CODE]** — confirmée en lisant le code exécuté (`server/`, `src/shared/`, `migrations/`).
- **[DOC]** — confirmée par un document déjà présent dans le dépôt (`docs/security/*`).
- **[DÉDUIT]** — déduite logiquement d'une règle existante (ex. : une règle de non-contournement déjà appliquée au workflow de vente, étendue par analogie à un nouveau point d'entrée équivalent).
- **[PROPOSITION TECHNIQUE]** — choix d'implémentation suggéré, qui n'engage aucune règle métier ou juridique nouvelle.
- **[DÉCISION MÉTIER REQUISE]** — ne peut pas être tranché sans une décision humaine (produit, juridique, partenariale) ; consolidé dans `PROJECT_OPEN_DECISIONS.md`.

Rien dans ces documents ne doit être lu comme une règle juridique ou une garantie commerciale : voir les clauses de non-responsabilité déjà présentes dans le produit (`COMPLETENESS_LEGAL_DISCLAIMER`, `AI_PROPOSAL_NOTICE` dans `src/shared/workflow.ts`).

---

## 2. Ce qui existe réellement aujourd'hui (constat, pas une liste à refaire)

Contrairement à un premier survol du dépôt, l'examen approfondi (`server/routes.ts` — 2691 lignes, `server/authz.ts`, `src/shared/workflow.ts`, `server/gemini.ts`, `src/components/*`) montre que **le backend des LOTS 3, 4, 6 et 7 est substantiellement construit**, et que seul le LOT 5 (Communication) et le LOT 8 (Extensions) sont réellement à l'état embryonnaire. Résumé par lot — détail dans chaque document dédié :

| Lot | État réel constaté |
|---|---|
| LOT 0 — Socle sécurité | Achevé (S1–S6), voir `docs/security/`. Hors périmètre de cette mission. |
| LOT 3 — Transmission | **Backend quasi complet** : cycle de vie `PRÉPARATION → ... → VENTE RÉALISÉE`, blocage de transmission si dossier incomplet (`transmission_attempts`), preuve de vente en 3 étapes (`DECLARED → JUSTIFIED → VALIDATED`) avec validation humaine obligatoire non contournable par construction (`validateSaleProofInput`, `canTransitionTransmissionStatus`). **Frontend de suivi et accusé de réception formalisés manquants** (pas de composant React dédié identifié pour le suivi transmission côté `UserPortal`/`FacilitatorDashboard` au-delà de l'affichage brut). |
| LOT 4 — IA documentaire | **Backend substantiel** : OCR/extraction + classification via Gemini avec repli local sans clé API (`server/gemini.ts`), détection d'exceptions, détection de prompt injection, chat RAG avec sources, garde-fous anti-fuite de commission interne, quotas IA atomiques. **Rapprochement inter-documents (cross-référencement, doublons, incohérences entre documents d'un même dossier) absent.** |
| LOT 5 — Communication | **Quasi inexistant** en tant que module autonome. Ce qui existe : messages de dossier (`chatbot_messages`, `sender_role='system'`, `is_reminder`) et relance manuelle (`/facilitation/send-reminder`). **Aucune préférence utilisateur, aucun canal externe (email/SMS), aucun centre de notifications, aucun état de livraison.** |
| LOT 6 — Média | **CRUD basique existant** : `GET /media`, `POST /media/articles` (admin), table `media_videos` peuplée mais **sans route de création**, pas de workflow éditorial (brouillon/publié/archivé), pas de modération, pas de gestion de droits/contributeurs. Frontend `MediaHub.tsx` existe (consultation). |
| LOT 7 — Observatoire | **Un endpoint agrégé fonctionnel** (`GET /analytics/observatoire`, public, sans authentification), frontend `ObservatoireView.tsx` existant. Agrégats actuels : total dossiers, score moyen, répartition territoire/type, pièces manquantes fréquentes. **Pas de filtres temporels/territoriaux paramétrables, pas d'export, pas de cartographie, endpoint non authentifié alors qu'il expose des comptages dérivés de données de dossiers.** |
| LOT 8 — Extensions | **Table de données seulement** (`partnerships`, `remuneration_config`, console interne `/partners/internal-console`). **Aucun connecteur, aucune intégration technique réelle ou simulée avec un système externe.** |

---

## 3. Primauté de la validation humaine (garde-fou transversal)

Le système interdit déjà, par construction logicielle (pas seulement par documentation), le passage automatique au statut `VENTE RÉALISÉE` sans :
1. Un type de preuve reconnu (`ALLOWED_SALE_PROOF_TYPES`).
2. Un document associé, scanné `CLEAN` et à l'état `HUMAN_VALIDATED` dans le **même** dossier.
3. Une référence structurée ou une note de vérification externe suffisante.
4. Une transition d'état explicitement autorisée (`canTransitionTransmissionStatus`), rejetée et tracée (`sale_proof_history.stage = 'REJECTED'`) si les conditions ne sont pas réunies.

**[CODE]** Cette règle est centralisée dans `src/shared/workflow.ts` et appliquée aux deux points d'entrée (`/transmissions/:id/sale-declaration`, `/transmissions/:id/status`). Toute extension future (HERMES, agents IA, nouvel endpoint) **doit obligatoirement repasser par ces mêmes fonctions** plutôt que de réimplémenter la logique — c'est la garantie structurelle que ce document s'appuie sur pour les lots 3 à 8 et pour l'intégration future d'agents IA.

---

## 4. Documents produits par cette mission

1. `PROJECT_FUNCTIONAL_SPECIFICATIONS.md` (ce document)
2. `LOT3_TRANSMISSION_SPECIFICATIONS.md`
3. `LOT4_AI_DOCUMENTARY_SPECIFICATIONS.md`
4. `LOT5_COMMUNICATION_SPECIFICATIONS.md`
5. `LOT6_MEDIA_SPECIFICATIONS.md`
6. `LOT7_OBSERVATORY_SPECIFICATIONS.md`
7. `LOT8_INTEGRATIONS_SPECIFICATIONS.md`
8. `PROJECT_TECHNICAL_ARCHITECTURE.md`
9. `PROJECT_DATA_MODEL.md`
10. `PROJECT_DEPENDENCY_AND_EXECUTION_PLAN.md`
11. `PROJECT_OPEN_DECISIONS.md`

Ces documents sont cohérents entre eux : le modèle de données (`PROJECT_DATA_MODEL.md`) est la seule source de vérité sur les tables, chaque lot y renvoie plutôt que de redéfinir des colonnes, et toute décision bloquante identifiée dans un lot est reportée une seule fois dans `PROJECT_OPEN_DECISIONS.md`.
