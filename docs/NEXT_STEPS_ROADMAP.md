# Cadrage opérationnel des étapes suivantes

**Date** : 2026-11-25. **Base** : commit `1615ca9` sur `fix/security-audit-transactional-guards`.

Ce document établit l'état de chaque étape et ce qu'il reste à faire. Il ne reconstruit aucun lot terminé. Il ne tranche aucune décision : les identifiants `D*` et `N*` renvoient à `docs/PROJECT_OPEN_DECISIONS.md` et à `docs/FINAL_GLOBAL_AUDIT_REPORT.md` §16.

**Légende des états** :
- **Développé** : présent dans le code.
- **Testé** : couvert par des tests automatisés verts (`npm test`, `npm run test:pg`, `npm run test:pg:supabase`).
- **Validé** : accepté par une décision humaine (produit, juridique ou institutionnelle). Un test vert n'est **jamais** une validation métier.

La numérotation « Lot 1 » et « Lot 2 » n'existe pas dans le dépôt. Elle désigne ici des périmètres déjà construits, rattachés à leur origine réelle : LOT 0 / S1–S6 et le cœur dossiers.

---

## Lot 1 — Socle et gouvernance

| Rubrique | Contenu |
|---|---|
| Déjà développé | Authentification (Argon2id, session HMAC-SHA256, révocation par `token_version`, verrouillage atomique 5 / 15 min) ; RBAC centralisé (`server/authz.ts`, `requireRole`, `authorizeCaseAccess`) ; RLS et REVOKE sur toutes les tables PostgreSQL ; audit en échec fermé (`writeAuditLog`) ; limitation de débit distribuée ; quotas IA atomiques ; outbox de stockage ; export et effacement RGPD ; garde-fou des tests destructifs (modes Supabase `lrp-test` et éphémère) ; registre des décisions ouvertes |
| Testé | Oui : suites `lot0`, `security` (dont SEC-S1.x et SEC-S3), `storage-outbox`, `pg-critical-paths`, `pg-migrations` |
| Validé | Non. Aucune validation juridique RGPD |
| Restant à développer | Selon décision : alignement de l'effacement RGPD (N1, D13) ; réinitialisation du mot de passe (N3) ; rétention des notifications (D14) |
| Dépendances | Décisions N1, N2, D13 (juridique) et N3 (produit) |
| Risques | Effacement RGPD incomplet par rapport au texte affiché ; base légale de conservation non validée (N2) |
| Critères d'acceptation | N1, N2 et D13 tranchés par écrit ; code ou texte aligné ; tests de non-régression d'effacement couvrant tables applicatives, personnes, extractions IA, messages et notifications |

## Lot 2 — Dossiers et titrement

| Rubrique | Contenu |
|---|---|
| Déjà développé | Création de dossier depuis le diagnostic (références sans collision : année réelle, suffixe de 6 caractères, nouvelle tentative transactionnelle bornée) ; pièces requises générées ; dépôt de documents (ClamAV en échec fermé, enveloppe de chiffrement, versions, aperçu autorisé) ; personnes et biens ; affectations ; validation humaine des pièces |
| Testé | Oui (`lot0`, `security`, `case-reference`, `pg-critical-paths` PG-REF.1) |
| Validé | Non |
| Restant à développer | **Titrement** : aucun champ « état du titrement » et aucun « Certificat de Titrement » n'existent dans le code. Il faut une décision sur le modèle de données, la définition des états et la nature du certificat |
| Dépendances | Décision produit et validation juridique **avant** tout code |
| Risques | **Confusion juridique** : un « Certificat de Titrement » ne doit **jamais** être présenté comme un titre de propriété ni comme une décision juridique. S'il est construit, il atteste un état du dossier préparatoire, et sa formulation doit être validée par un juriste |
| Critères d'acceptation | Modèle de titrement décidé et documenté ; formulation du certificat validée juridiquement ; mention explicite « document non constitutif de droits » ; génération soumise à validation humaine et tracée dans l'audit |

## Lot 3 — Transmission

| Rubrique | Contenu |
|---|---|
| Déjà développé | Cycle `PRÉPARATION → … → VENTE RÉALISÉE` (machine à états fermée) ; preuve de vente en trois étapes avec validation humaine non contournable ; historique des statuts ; accusé de réception déclaratif (option A de D1) ; garde de concurrence par compare-and-set (409 / no-op) |
| Testé | Oui (`transmission-history`, PG-LOT3.1 à 3.3 sur PostgreSQL réel) |
| Validé | Non |
| Restant à développer | Accusé de réception avec preuve obligatoire, **uniquement si** D1 option B est retenue |
| Dépendances | D1 |
| Risques | Faibles : transitions contrôlées et tracées |
| Critères d'acceptation | D1 tranchée ; aucune voie d'écriture de `VENTE RÉALISÉE` hors `PATCH /transmissions/:id/status` (vérifié par l'audit) |

## Lot 4 — Analyse documentaire et IA

| Rubrique | Contenu |
|---|---|
| Déjà développé | Extraction et classification (Gemini, avec repli local sans clé) ; détection d'injection de prompt ; RAG limité au dossier autorisé ; rapprochement inter-documents avec revue humaine ; quotas |
| Testé | Oui (`gemini`, `document-reconciliation`) |
| Validé | Non |
| Restant à développer | Selon décisions : D2 (troncature des gros documents), D15 (visibilité des rapprochements pour le propriétaire et dans le RAG) |
| Dépendances | D2, D15 ; clé Gemini de production (service payant, à activer avec validation) |
| Risques | Hallucination ou extraction erronée : atténuées par la revue humaine obligatoire (`HUMAN_VALIDATED` uniquement par un facilitateur ou un admin) |
| Critères d'acceptation | Aucune décision juridique ni validation de pièce par l'IA ; décisions D2 et D15 consignées |

## Lot 5 — Notifications

| Rubrique | Contenu |
|---|---|
| Déjà développé | Notifications internes (table, API isolée par utilisateur, cloche, déduplication, création qui n'échoue jamais) ; abstraction `NotificationChannelProvider` (types seulement) |
| Testé | Oui (`notifications`) |
| Validé | Non |
| Restant à développer | Canal email (D4) et SMS (D5, consentement distinct) ; rétention (D14) ; traitement à l'effacement RGPD (D13) |
| Dépendances | Choix d'un fournisseur et contrat (service payant) ; juridique pour le SMS |
| Risques | Conservation indéfinie (D14) ; contenu lisible après effacement (D13) |
| Critères d'acceptation | Fournisseur choisi et contractualisé ; consentements recueillis ; rétention définie |

## Lot 6 — Médias et éditorial

| Rubrique | Contenu |
|---|---|
| Déjà développé | Workflow `BROUILLON → EN_REVUE → VALIDÉ → PUBLIÉ → ARCHIVÉ` ; auteur et validateur imposés par le serveur ; source, crédit et licence distincts ; historique ; vidéos par URL externe |
| Testé | Oui (`media-workflow`) |
| Validé | Non |
| Restant à développer | Contributeurs non-admin (D6) ; hébergement vidéo interne (D7) |
| Dépendances | D6, D7 (fournisseur de stockage vidéo) |
| Risques | Faibles |
| Critères d'acceptation | D6 et D7 tranchées ; droits des contenus vérifiés avant publication |

## Lot 7 — Observatoire

| Rubrique | Contenu |
|---|---|
| Déjà développé | Endpoint public avec accès inchangé ; vue détaillée et export CSV réservés au facilitateur ou à l'admin, audités ; seuil de confidentialité appliqué partout ; méthodologie documentée |
| Testé | Oui (`observatory`) |
| Validé | Non |
| Restant à développer | Selon décisions : D8 (public ou restreint), D16 (valeur du seuil), D9 (historique), D10 (cartographie) |
| Dépendances | D8 et D16 (produit et juridique), à trancher **avant** toute ouverture publique |
| Risques | Ré-identification sur petits effectifs tant que D16 n'est pas validée ; aucun indicateur n'est une statistique officielle du titrement |
| Critères d'acceptation | D8 et D16 tranchées ; mention méthodologique affichée |

## Lot 8 — Intégrations

| Rubrique | Contenu |
|---|---|
| Déjà développé | Registre de connecteurs (seul `gemini-ai` est actif, en observabilité) ; primitives HMAC à temps constant, fraîcheur anti-rejeu, idempotence, backoff ; abstractions préparées (notification, stockage média, cartographie) ; route de statut réservée à l'admin |
| Testé | Oui (`integrations`) |
| Validé | Non |
| Restant à développer | Tout connecteur réel, **uniquement** après confirmation d'un besoin, d'un partenaire et d'identifiants (D11) |
| Dépendances | Accords institutionnels (administrations, SPF, notaires) et fournisseurs |
| Risques | Aucune intégration institutionnelle fictive n'est présentée comme active (vérifié) |
| Critères d'acceptation | Chaque connecteur réel correspond à une ligne « confirmée » de `LOT8_INTEGRATIONS_SPECIFICATIONS.md` §2, avec un webhook signé, idempotent et audité |

## HERMES — Orchestration des agents

| Rubrique | Contenu |
|---|---|
| Déjà développé | **Rien dans le code.** Mentions uniquement dans la documentation de cadrage |
| Testé | Sans objet |
| Validé | Non |
| Restant à développer | (1) identité d'agent dédiée, avec rôle RBAC explicite, jamais `service_role` ni accès SQL direct ; (2) client de l'API `/api/v1/*` exclusivement ; (3) quotas et limitation de débit dédiés ; (4) journal d'audit de chaque action d'agent ; (5) périmètre d'actions autorisées en liste fermée ; (6) arrêt d'urgence par configuration |
| Dépendances | Décision de gouvernance sur le rôle « agent » et ses droits ; Lot 1 (RBAC, audit) |
| Risques | Contournement des règles métier si un agent écrivait hors API (interdit par conception : les règles sont centralisées dans `src/shared/workflow.ts` et `authorizeCaseAccess`) |
| Critères d'acceptation | Aucun accès direct à la base (vérifiable par revue et par les privilèges) ; aucune transition juridique ou financière (`VENTE RÉALISÉE`, `HUMAN_VALIDATED`, `financial_events`) réalisable par un agent ; toutes les actions auditées |

## Agents métier spécialisés

| Rubrique | Contenu |
|---|---|
| Déjà développé | **Aucun.** Gemini est utilisé comme service d'extraction et de RAG, pas comme agent autonome |
| Restant à développer | Candidats, tous en mode **conseil** soumis à validation humaine : pré-analyse documentaire, rédaction de relances, aide éditoriale, commentaire méthodologique d'indicateurs |
| Dépendances | HERMES ; décisions D15 et D8 selon l'agent |
| Risques | Présentation d'un avis d'agent comme une décision : à interdire dans l'interface et dans les textes |
| Critères d'acceptation | Chaque sortie d'agent est étiquetée « proposition », jamais appliquée sans action humaine tracée |

## Préparation de la production

Voir `docs/PRODUCTION_READINESS_CHECKLIST.md`.

## Ordre recommandé

1. Décisions bloquantes : N1, N2, D13 (RGPD), D8 et D16 (Observatoire), N3 (mot de passe).
2. Lot 2, titrement : décision de modèle et validation juridique du certificat.
3. Préparation de la production : checklist complète, sans mise en production.
4. HERMES, puis agents métier, une fois la gouvernance du rôle « agent » décidée.
5. Extensions (D4, D5, D7, D10, D11), selon les besoins confirmés.
