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
| 1 | LOT 5 — socle notification interne seulement (§3 de `LOT5_COMMUNICATION_SPECIFICATIONS.md`) | Débloque la valeur complète de LOT 3 sans dépendance externe ; rapide et sans décision produit lourde. |
| 2 | LOT 3 — compléments (historique exposé, décision accusé de réception) | Backend déjà prêt, bénéficie immédiatement du socle LOT 5. |
| 3 | LOT 4 — rapprochement inter-documents + tests `gemini.ts` | Indépendant, valeur ajoutée directe pour les facilitateurs, aucune dépendance externe. |
| 4 | LOT 6 — statut éditorial (`DRAFT`/`PUBLISHED`/`ARCHIVED`) | Indépendant, rapide, sans dépendance externe. |
| 5 | LOT 7 — décision de permission + k-anonymat, puis filtres/export | La décision de permission doit précéder toute extension ; une fois actée, le reste est rapide. |
| 6 | LOT 8 | Ne devient un chantier de code qu'après qu'un besoin confirmé apparaisse (probablement issu de LOT 5 "extensions" ou LOT 7 "cartographie"). Peut rester à l'état de document jusque-là sans bloquer le reste. |

## 3. Pour chaque lot — objectifs / dépendances / prérequis / livrables / tests / critères de clôture / risques / décisions humaines

### LOT 3 — Transmission
- **Objectifs** : historique de statuts exposé à l'utilisateur, décision + implémentation de l'accusé de réception.
- **Dépendances** : LOT 5 (socle) pour la notification complète.
- **Prérequis** : aucun.
- **Livrables** : endpoint de lecture d'historique, UI `UserPortal` correspondante, implémentation de l'option retenue au §6 de `LOT3_TRANSMISSION_SPECIFICATIONS.md`.
- **Tests** : extension de `src/shared/workflow.test.ts` + `tests/security.test.ts` pour les nouveaux chemins ; E2E du parcours complet.
- **Critères de clôture** : voir `LOT3_TRANSMISSION_SPECIFICATIONS.md` §12.
- **Risques** : réintroduire un contournement de `canTransitionTransmissionStatus` par erreur en ajoutant une route d'historique qui, mal conçue, permettrait une écriture indirecte.
- **Décisions humaines nécessaires** : option A/B accusé de réception (§6).

### LOT 4 — IA documentaire
- **Objectifs** : `reconcileCaseDocuments()`, tests directs `gemini.ts`, audit `retrieveRagSources()`.
- **Dépendances** : aucune.
- **Prérequis** : aucun (les champs extraits existent déjà).
- **Livrables** : service + table `document_cross_references` + endpoint de lecture facilitateur ; suite de tests `gemini.ts`.
- **Tests** : unitaires (mocks Gemini), test de non-fuite inter-dossier du RAG.
- **Critères de clôture** : `LOT4_AI_DOCUMENTARY_SPECIFICATIONS.md` §5.
- **Risques** : coût/latence si le rapprochement réappelle Gemini au lieu de travailler sur les données déjà extraites — à éviter explicitement (cf. §2.1 du lot).
- **Décisions humaines nécessaires** : stratégie de troncature pour les documents volumineux (§4 du lot).

### LOT 5 — Communication
- **Objectifs** : socle notification interne ; extensions email/SMS différées.
- **Dépendances** : aucune pour le socle.
- **Prérequis** : décision table dédiée vs. extension `chatbot_messages`.
- **Livrables** : déclencheurs internes sur les événements LOT 3, indicateur non-lu frontend.
- **Tests** : vérification que chaque transition LOT 3 pertinente déclenche une notification ; vérification RGPD (pas de notification à un compte anonymisé).
- **Critères de clôture** : `LOT5_COMMUNICATION_SPECIFICATIONS.md` §9.
- **Risques** : confusion entre consentement de traitement (`consent_records`) et consentement de canal si mal distingués dès le départ.
- **Décisions humaines nécessaires** : table dédiée vs. extension (§3.1) ; fournisseur email/SMS si/quand l'extension externe est engagée (§4).

### LOT 6 — Média
- **Objectifs** : statut éditorial, décision contributeur, décision hébergement vidéo.
- **Dépendances** : aucune.
- **Prérequis** : aucun pour le statut éditorial.
- **Livrables** : colonne `status`, filtrage `GET /media`, migration de données existantes vers `PUBLISHED`.
- **Tests** : non-régression `GET /media` (contenu déjà public reste visible), test qu'un `DRAFT` n'apparaît pas publiquement.
- **Critères de clôture** : `LOT6_MEDIA_SPECIFICATIONS.md` §5.
- **Risques** : migration de données qui ferait disparaître par erreur du contenu existant si le défaut n'est pas `PUBLISHED` pour les lignes historiques.
- **Décisions humaines nécessaires** : contributeur (§2.4), hébergement vidéo (§2.1).

### LOT 7 — Observatoire
- **Objectifs** : décision de permission + k-anonymat, puis filtres/export.
- **Dépendances** : aucune technique, mais ordre logique strict (permission avant filtres).
- **Prérequis** : décision produit sur le §2.5 de `LOT7_OBSERVATORY_SPECIFICATIONS.md`.
- **Livrables** : seuil minimal d'effectif, filtres `territory`/`caseType`/dates, export CSV.
- **Tests** : vérification qu'aucun groupe sous le seuil n'est exposé ; non-régression de l'endpoint public existant si le statu quo "public" est retenu.
- **Critères de clôture** : `LOT7_OBSERVATORY_SPECIFICATIONS.md` §5.
- **Risques** : ajouter des filtres granulaires avant le seuil de k-anonymat aggraverait un risque de ré-identification déjà identifié.
- **Décisions humaines nécessaires** : §2.5 (permission), §2.2 (historique/snapshots), §2.3 (cartographie).

### LOT 8 — Extensions et intégrations
- **Objectifs** : rester un document de cadrage jusqu'à confirmation d'un besoin précis.
- **Dépendances** : dépend des décisions de LOT 5 (fournisseur notification) et LOT 7 (cartographie) pour savoir si/quand une intégration réelle est nécessaire.
- **Prérequis** : confirmation produit + accès/identifiants réels avant tout code.
- **Livrables** : aucun tant qu'aucune catégorie de `LOT8_INTEGRATIONS_SPECIFICATIONS.md` §2 n'est passée à "confirmée".
- **Tests** : à définir une fois un connecteur réel engagé.
- **Critères de clôture** : `LOT8_INTEGRATIONS_SPECIFICATIONS.md` §7.
- **Risques** : construire un cadre de connecteurs générique avant tout besoin confirmé (sur-ingénierie explicitement déconseillée par le cadrage).
- **Décisions humaines nécessaires** : la totalité du §2 (quelle catégorie devient réelle, avec quel partenaire, avec quels identifiants).

## 4. Travaux immédiatement exécutables sans aucune décision humaine préalable

- LOT 5 §3 (socle notification interne).
- LOT 4 §2.1 (rapprochement inter-documents) et §2.3 (tests `gemini.ts`).
- LOT 6 §2.2 (statut éditorial `DRAFT`/`PUBLISHED`/`ARCHIVED`).
- LOT 3 §5 (historique de transmission exposé côté lecture — indépendant de la décision d'accusé de réception).

## 5. Travaux bloqués par une décision métier ou un accès externe

Tous consolidés dans `PROJECT_OPEN_DECISIONS.md`.
