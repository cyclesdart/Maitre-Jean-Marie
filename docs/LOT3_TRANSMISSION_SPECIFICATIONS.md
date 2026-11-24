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

## 5. Suivi utilisateur **[CODE, frontend déjà présent]**

- `UserPortal.tsx` affiche le statut courant de la dernière transmission et l'historique (`selectedCase.transmissions`).
- `FacilitatorDashboard.tsx` affiche le contrôle de complétude (`evaluateTransmissionReadiness`), le motif de blocage le cas échéant, et un sélecteur de statut post-transmission réservé au facilitateur/admin.

**Ce qui manque réellement** (pas une réécriture, un complément) :
- Un historique structuré de statuts visible côté `UserPortal` (actuellement seul le statut courant + `updated_at` sont affichés ; l'historique fin existe en base via `sale_proof_history` mais seulement pour la preuve de vente, pas pour les transitions `TRANSMIS → REÇU → EN TRAITEMENT`, etc.). **[PROPOSITION TECHNIQUE]** : journaliser chaque transition de `transmissions.status` dans une table d'historique dédiée (ou dans `audit_logs`, déjà fait partiellement — `TRANSMISSION_STATUS_UPDATED` — mais pas restitué à l'utilisateur final via une API de lecture dédiée).

## 6. Accusé de réception **[DÉCISION MÉTIER REQUISE]**

Le statut `REÇU` existe dans la machine à états, mais rien ne **formalise** un accusé de réception (qui l'a constaté, comment, avec quelle preuve que le destinataire a bien reçu le dossier). Aujourd'hui, passer `TRANSMIS → REÇU` est une simple déclaration du facilitateur, sans pièce jointe obligatoire — contrairement à `VENTE RÉALISÉE`, qui exige une preuve.

Deux options à trancher par le produit avant tout développement :
- **Option A — déclaratif** : `REÇU` reste une simple déclaration humaine (statu quo), ce qui est cohérent avec le fait que le dossier n'a pas de lien technique avec un système notarial externe.
- **Option B — avec preuve** : exiger une pièce (mail de confirmation scanné, accusé électronique) avant `REÇU`, sur le même modèle que `VENTE RÉALISÉE`. Cela alourdit le parcours facilitateur et suppose un canal de réception du côté du destinataire (notaire) — hors périmètre si aucun partenariat notarial n'est confirmé (cf. LOT 8).

Cette mission ne tranche pas entre A et B : c'est consigné dans `PROJECT_OPEN_DECISIONS.md`.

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

1. API de lecture d'historique de statuts de transmission, restituée à l'utilisateur final (complète le §5).
2. Décision + implémentation de l'accusé de réception selon l'option choisie (§6).
3. Branchement sur LOT 5 pour la notification de changement de statut (§7) — ne pas construire avant que LOT 5 existe.
4. Tests E2E du parcours complet `PRÉPARATION → VENTE RÉALISÉE` incluant les cas de rejet (actuellement couverts unitairement dans `src/shared/workflow.test.ts` et `tests/security.test.ts`, mais pas en E2E HTTP complet avec le frontend).

## 12. Critères de clôture

- Historique de transmission exposé et lisible par l'utilisateur.
- Décision accusé de réception actée et implémentée.
- Aucune régression sur les tests existants (`npm test`, `tests/security.test.ts`).
- Aucun nouveau chemin ne contourne `canTransitionTransmissionStatus`/`validateSaleProofInput`.
