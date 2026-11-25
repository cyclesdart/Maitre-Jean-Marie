# LOT 3 — Transmission : spécification

Renvoie à `PROJECT_DATA_MODEL.md` pour le détail des tables. Code de référence : `server/routes.ts` (section 5, lignes ~1848–2265), `src/shared/workflow.ts`, `server/authz.ts`, `src/components/FacilitatorDashboard.tsx`, `src/components/UserPortal.tsx`.

## 1. Acteurs et responsabilités **[CODE]**

| Acteur | Peut |
|---|---|
| `user` (propriétaire du dossier) | Lire son dossier, déclarer un justificatif de vente (`sale_declaration`), mais **jamais** initier une transmission ni changer le statut post-transmission. |
| `facilitator` (actif, dans son périmètre d'affectation si `restricted_scope=1`) | Initier une transmission (`POST /transmissions`), changer le statut post-transmission y compris `VENTE RÉALISÉE`, envoyer une relance. |
| `admin` | Tout ce que fait `facilitator`, sur tout dossier. |
| `professional` | Lecture et message uniquement sur les dossiers explicitement affectés (`case_assignments`). **Ne peut pas** transmettre ni valider une vente — confirmé par `authorizeCaseAccess` (`proAllowedActions = ['read', 'message']`). |

Toute décision d'étendre ces droits (ex. : autoriser `professional` à déclencher une relance) est une **[DÉCISION MÉTIER REQUISE]**, pas une évolution technique anodine : cela changerait qui peut faire pression sur un dossier tiers.

## 2. Dossiers et documents concernés **[CODE]**

Le périmètre d'une transmission est le `CaseDetail` complet au moment de l'appel : `people`, `properties`, `requirements` (avec statut), `documents` (avec `validationState`, résumé IA). Le paquet structuré (`structuredPackage` dans `POST /transmissions`) inclut un avertissement explicite : *« La transmission ne vaut pas acceptation automatique par le notaire ni validation juridique définitive »*.

## 3. États et transitions **[CODE — `ALLOWED_TRANSMISSION_TRANSITIONS`, `src/shared/workflow.ts:248`]**

```
PRÉPARATION → PRÊT
PRÊT → TRANSMIS | PRÉPARATION
TRANSMIS → REÇU | EN TRAITEMENT
REÇU → EN TRAITEMENT | DEMANDE COMPLÉMENTAIRE
EN TRAITEMENT → DEMANDE COMPLÉMENTAIRE | ÉVOLUTION DU DOSSIER | VENTE RÉALISÉE
DEMANDE COMPLÉMENTAIRE → EN TRAITEMENT | ÉVOLUTION DU DOSSIER
ÉVOLUTION DU DOSSIER → DEMANDE COMPLÉMENTAIRE | VENTE RÉALISÉE
VENTE RÉALISÉE → (terminal, aucune transition sortante)
```

Toute transition hors de cette table est rejetée (`canTransitionTransmissionStatus`), y compris pour `admin`. C'est une machine à états fermée, pas une convention d'interface : il n'existe aucun chemin de code qui contourne cette fonction pour écrire `transmissions.status`.

## 4. Preuve de vente — cycle en 3 étapes, non contournable **[CODE]**

1. **DECLARED** — l'utilisateur ou le facilitateur renseigne un type de preuve + éventuellement une référence. Sans document `HUMAN_VALIDATED` associé, le dossier reste bloqué à `DECLARED` quelle que soit la qualité de la référence texte (`validateSaleProofInput` refuse explicitement une « simple chaîne regex »).
2. **JUSTIFIED** — un document du **même dossier**, scanné `CLEAN` et validé `HUMAN_VALIDATED`, est rattaché, **et** une référence structurée (regex `^[A-Z0-9][A-Z0-9/_-]{7,63}$`, hors valeurs `test/demo/12345/abcde`) ou une note de vérification externe (≥ 8 caractères) est fournie.
3. **VALIDATED** (= statut `VENTE RÉALISÉE`) — uniquement via `PATCH /transmissions/:id/status`, réservé à `facilitator`/`admin`, et seulement si l'étape JUSTIFIED est acquise au moment de l'appel. Un refus est tracé dans `sale_proof_history` avec `stage='REJECTED'` et le motif exact.

**Aucun chemin — agent IA, administrateur technique, script de migration, ou tâche planifiée — ne doit écrire directement `transmissions.status = 'VENTE RÉALISÉE'` ou `sale_validation_state = 'VALIDATED'` sans passer par `canTransitionTransmissionStatus` + `validateSaleProofInput`.** C'est la règle non négociable héritée de LOT S5 et rappelée ici pour LOT 3, LOT 4 (agents IA) et HERMES.

## 5. Suivi utilisateur **[CODE — complété]**

- `UserPortal.tsx` affiche le statut courant de la dernière transmission et l'historique (`selectedCase.transmissions`).
- `FacilitatorDashboard.tsx` affiche le contrôle de complétude (`evaluateTransmissionReadiness`), le motif de blocage le cas échéant, et un sélecteur de statut post-transmission réservé au facilitateur/admin.
- **Historique détaillé implémenté** (voir `LOT3_IMPLEMENTATION_REPORT.md`) : `GET /api/v1/cases/:id/transmission-history` restitue, par transmission, la timeline fusionnée des transitions de statut (`transmission_status_history`, migration 009) et des étapes de preuve de vente (`sale_proof_history`), ainsi que les tentatives bloquées pré-transmission (`transmission_attempts`). Exposé côté `UserPortal.tsx` sous un panneau « Voir l'historique détaillé ». Cette table d'historique est un **journal append-only, jamais dédoublonné** : chaque tentative (acceptée ou rejetée) y est enregistrée séparément, à la différence des notifications (LOT 5), qui restent dédupliquées pour l'expérience utilisateur.

## 6. Accusé de réception **[PARTIELLEMENT IMPLÉMENTÉ — D1 reste ouverte]**

Le statut `REÇU` existe dans la machine à états. Ce qui a été construit : la transition `TRANSMIS → REÇU` est désormais **formalisée comme un accusé déclaratif** — chaque occurrence est enregistrée dans `transmission_status_history` avec `is_receipt_acknowledgement=true`, l'acteur exact, l'horodatage, et une note libre optionnelle (`receiptNote`, champ facultatif de `PATCH /transmissions/:id/status`). Le texte `RECEIPT_ACKNOWLEDGEMENT_DISCLAIMER` (`src/shared/workflow.ts`) accompagne systématiquement cet événement côté UI et précise explicitement qu'il **ne constitue ni une preuve de réception juridiquement opposable, ni une certification d'identité du signataire, ni un délai réglementaire**.

Ceci correspond exactement à l'**Option A** décrite plus bas — formalisée techniquement, mais **la décision produit elle-même reste ouverte** (ce n'est pas cette mission qui a choisi "A" comme règle métier définitive ; c'est la structure technique qui rend l'option A exploitable dès maintenant sans empêcher l'option B plus tard) :
- **Option A — déclaratif** (substrat technique désormais disponible) : `REÇU` reste une déclaration humaine, avec note libre optionnelle, sans pièce obligatoire.
- **Option B — avec preuve** : exigerait une pièce jointe obligatoire avant `REÇU`, sur le modèle de `VENTE RÉALISÉE`. **Non implémenté** — nécessiterait de modifier `canTransitionTransmissionStatus`/`validateSaleProofInput` pour ajouter une contrainte de preuve sur cette transition précise, ce qui est une décision métier et une évolution de règle de validation, hors périmètre de cette mission.

`PROJECT_OPEN_DECISIONS.md` (D1) reste ouverte : cette mission ne tranche pas A contre B, elle rend seulement l'option A immédiatement utilisable et documente la limite (D1 mis à jour avec ce fait nouveau, pas résolu).

## 7. Notifications liées à la transmission **[DÉPEND DE LOT 5]**

Aucune notification sortante (email, SMS) n'existe à ce jour lors d'un changement de statut de transmission. Le champ `transmissions.recipient_email` est stocké mais **n'est utilisé par aucun code d'envoi** — ce n'est pas un bug, c'est l'état actuel : rien n'envoie de mail. Toute notification de transmission doit être construite comme un **consommateur de LOT 5** (canal interne obligatoire + canal externe optionnel), pas comme un mécanisme ad hoc dans `routes.ts`.

## 8. Erreurs, interruptions, reprises **[CODE partiel + PROPOSITION TECHNIQUE]**

- **Blocage pré-transmission** : déjà entièrement géré — `transmission_attempts` journalise chaque tentative (acceptée ou refusée) avec le score de complétude et les motifs exacts (`readiness.reasons`). C'est fonctionnel et testé.
- **Échec après `TRANSMIS`** : aucun mécanisme de reprise n'existe, car il n'y a aujourd'hui aucune action technique externe risquant d'échouer après la création de l'enregistrement `transmissions` (pas d'envoi de mail, pas d'appel à un système tiers). Si LOT 5 ou LOT 8 introduit un envoi réel (email notaire, dépôt dans un système externe), ce point devra être repris avec un mécanisme de retry/outbox — le projet a déjà un patron éprouvé pour cela : `server/storageOutbox.ts` (outbox pattern avec reprise, quarantaine, idempotence), à réutiliser plutôt qu'à réinventer. **[PROPOSITION TECHNIQUE]**

## 9. Preuves et journaux d'audit **[CODE]**

Déjà complet et fail-closed : toute action critique de ce lot (`CASE_TRANSMITTED`, `SALE_PROOF_DECLARED/JUSTIFIED/VALIDATED`, `SALE_VALIDATED`, `TRANSMISSION_STATUS_UPDATED`, `TRANSMISSION_BLOCKED_INCOMPLETE`) passe par `writeAuditLog({ critical: true })`, dont l'échec annule la transaction (LOT S5). Rien à ajouter ici.

## 10. API existantes (aucune à créer pour le socle du lot) **[CODE]**

| Route | Rôle | Fonction |
|---|---|---|
| `GET /cases/:id/transmission-readiness` | auth | Évalue `evaluateTransmissionReadiness` sans déclencher de tentative. |
| `POST /transmissions` | facilitator/admin | Déclenche la transmission si prêt, sinon 422 + motifs. |
| `POST /transmissions/:id/sale-declaration` | auth (propriétaire ou facilitateur/admin via `authorizeCaseAccess`) | Étape DECLARED/JUSTIFIED. |
| `PATCH /transmissions/:id/status` | facilitator/admin | Changement de statut, y compris VENTE RÉALISÉE. |

## 11. Compléments à développer (périmètre réel du lot restant)

1. ~~API de lecture d'historique de statuts de transmission, restituée à l'utilisateur final (complète le §5).~~ **FAIT** — voir `LOT3_IMPLEMENTATION_REPORT.md`.
2. ~~Implémentation de l'accusé de réception (substrat technique, option A).~~ **FAIT pour la partie non ambiguë** — la décision produit A vs B reste ouverte (D1).
3. ~~Branchement sur LOT 5 pour la notification de changement de statut (§7).~~ **FAIT** dans la mission LOT 5 précédente (`LOT5_IMPLEMENTATION_REPORT.md`) ; les 4 points de raccordement sont conservés tels quels dans cette mission.
4. Tests E2E du parcours complet `PRÉPARATION → VENTE RÉALISÉE` incluant les cas de rejet — **complété pour la transmission (`TRANSMIS → ... → VENTE RÉALISÉE`) et ses rejets** (`tests/transmission-history.test.ts`), y compris concurrence/rejeu. Reste non couvert : un test end-to-end piloté par un vrai navigateur sur le frontend React (non disponible dans cet environnement).

## 12. Critères de clôture

- ~~Historique de transmission exposé et lisible par l'utilisateur.~~ **Atteint.**
- Décision accusé de réception actée et implémentée — **le substrat technique est en place ; la décision métier A/B reste formellement ouverte (D1)**, conformément à la consigne de ne pas trancher à la place du responsable du projet.
- Aucune régression sur les tests existants (`npm test`, `tests/security.test.ts`) — **vérifié** (voir `LOT3_IMPLEMENTATION_REPORT.md` §9).
- Aucun nouveau chemin ne contourne `canTransitionTransmissionStatus`/`validateSaleProofInput` — **vérifié explicitement** (aucune des nouvelles fonctions n'écrit `transmissions.status` ou `sale_validation_state`).
