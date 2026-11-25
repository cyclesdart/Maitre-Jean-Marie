# LOT 8 — Extensions et intégrations : spécification

Code de référence : `server/routes.ts:2567` (`/partners/internal-console`, `/partners/remuneration-config`), tables `partnerships`, `remuneration_config`, `financial_events`, `revenue_allocations`.

## 1. Ce qui existe déjà **[CODE]**

- `partnerships` : table de **données** (`partner_name`, `partner_type`, `territory`, `status`, `agreement_note`) — aucune ligne de code n'appelle un système externe à partir de cette table. C'est un registre, pas un connecteur.
- `/partners/internal-console` (admin uniquement) : tableau de bord interne (économie unitaire, simulation d'échelle, usage IA, finances) — c'est un outil de pilotage interne, pas une intégration avec un tiers.
- `/partners/remuneration-config` : configuration du partage de revenus M432Hz / Maître Jean-Marie — logique métier interne, hors périmètre "intégration externe".

**Aucune intégration technique réelle avec un système externe n'existe dans ce dépôt** (confirmé : pas de client HTTP vers une administration, un organisme foncier, un service de cartographie, un service de notification externe, ou un outil IA autre que Gemini — déjà couvert par LOT 4, pas une extension).

## 2. Catégories d'intégration — classement demandé par le cadrage

Pour chaque catégorie, ce document indique où elle se situe, sans inventer de partenaire ni de disponibilité d'API.

| Catégorie | État | Détail |
|---|---|---|
| Administrations (ex. service-public.fr, cadastre.gouv.fr) | **Besoin à confirmer** | Déjà référencées comme sources manuelles dans `src/shared/workflow.ts` (`howToObtain` renvoie l'utilisateur vers `service-public.fr`, `cadastre.gouv.fr`) — aujourd'hui un simple texte d'aide, pas un appel API. Aucune API officielle de ces services n'est intégrée ni confirmée accessible pour cet usage. |
| Organismes fonciers (Service de la Publicité Foncière) | **Besoin à confirmer, identifiants nécessaires** | Mentionné comme source de document (formulaire 3233-SD) dans le même fichier, à titre d'information utilisateur uniquement. `SaleProofType.RELEVE_SPF` existe comme *type de preuve déclarée par l'utilisateur*, pas comme un appel à une API SPF — aucune vérification automatique auprès du SPF n'existe. |
| Partenaires institutionnels (notaires destinataires de transmission) | **Besoin confirmé par l'usage, intégration technique non confirmée** | `transmissions.recipient_*` capture un notaire/professionnel destinataire, mais la transmission reste aujourd'hui un enregistrement interne consulté manuellement — aucun envoi ni dépôt technique vers un système notarial externe. |
| Services documentaires (signature électronique, vérification d'identité) | **Techniquement envisageable, non confirmé** | Rien dans le code n'indique un besoin validé. L'identité est vérifiée humainement aujourd'hui (`case_people.identity_verified`, mis à jour manuellement). |
| Services de cartographie | **Techniquement envisageable, non confirmé** | Nécessaire seulement si LOT 7 §2.3 (cartographie) est confirmé par le produit. |
| Services de notification (email/SMS) | **Besoin confirmé par LOT 5, fournisseur non choisi** | Voir `LOT5_COMMUNICATION_SPECIFICATIONS.md` §4. Nécessite un accord fournisseur + identifiants avant tout code. |
| Outils d'intelligence artificielle | **Déjà intégré (Gemini), hors périmètre LOT 8** | Couvert par LOT 4. Aucune extension à un second fournisseur IA n'est demandée dans les documents disponibles. |
| Systèmes externes de gestion (ex. CRM, comptabilité) | **Besoin non confirmé** | Rien dans le code ou les documents de cadrage n'indique un système de gestion externe à connecter. |

## 3. Pourquoi il n'y a pas de "connecteur générique" à construire tout de suite

Construire une architecture de connecteurs (`integration_connectors`, `integration_events`, gestion de clés/secrets, désactivation) **avant** qu'une seule intégration réelle soit confirmée créerait une abstraction sans objet concret — exactement ce que les règles de cette mission interdisent ("ne pas multiplier les tables sans justification"). La bonne séquence est inverse : confirmer un besoin précis (ex. "LOT 5 choisit le fournisseur email X"), puis construire un connecteur pour ce besoin précis en respectant les principes ci-dessous — et ne généraliser en registre de connecteurs que si un **second** besoin confirmé apparaît avec la même forme.

## 4. Principes à respecter pour toute intégration future **[PROPOSITION TECHNIQUE — applicable dès la première intégration réelle]**

1. **Clés et secrets** : jamais en dur, jamais commités — suivre le patron déjà en place (`GEMINI_API_KEY` via `process.env`, absence = fallback dégradé plutôt qu'échec, cf. `.env.example`).
2. **Fail-safe par défaut** : si l'intégration est indisponible, le produit continue de fonctionner en mode dégradé documenté (même principe que le fallback Gemini en LOT 4, ou qu'un canal de notification externe absent qui n'empêche pas la notification interne de LOT 5).
3. **Autorisations** : tout appel sortant déclenché par une action utilisateur doit repasser par `authorizeCaseAccess` si l'appel expose des données de dossier — aucune intégration ne doit devenir un contournement des règles RBAC déjà en place.
4. **Journalisation** : toute intégration qui mute un état métier (ex. confirmation de dépôt chez un tiers) doit écrire un `audit_logs` critique, selon le patron LOT S5.
5. **Désactivation** : toute intégration doit pouvoir être coupée par configuration (variable d'environnement absente/désactivée = intégration éteinte), comme c'est déjà le cas pour Gemini.
6. **Pas de décision irréversible automatisée** : une intégration ne doit jamais, par elle-même, faire progresser un dossier vers `VENTE RÉALISÉE` ou déclencher une conséquence financière (`financial_events`) sans repasser par les contrôles humains déjà en place (LOT 3 §4, LOT S5).

## 5. HERMES et agents IA — prérequis pour ce lot **[RAPPEL DU CADRAGE]**

Si HERMES ou un agent IA doit un jour appeler ce produit, il doit le faire comme un **client de l'API existante** (`/api/v1/*`), authentifié comme un utilisateur réel, sans accès direct à PostgreSQL ni à un rôle `service_role` (qui n'est de toute façon pas utilisé par cette application — cf. `docs/security/SUPABASE_PRIVILEGES_AUDIT.md` §4). Cela signifie concrètement : **aucune intégration de ce LOT 8 ne doit créer un chemin d'accès direct à la base de données pour un système externe** — toute intégration passe par les routes HTTP existantes ou de nouvelles routes qui réutilisent `authorizeCaseAccess`/`canTransitionTransmissionStatus`, jamais par un accès SQL parallèle.

## 6. Compléments à développer

Aucun développement d'intégration n'est recommandé dans l'immédiat : il n'y a **aucune intégration confirmée** à ce stade (§2). Le travail immédiatement utile est :
1. Documenter (ce document) et faire confirmer par le produit quelles catégories de la §2 passent de "à confirmer" à "confirmée" avant tout développement.
2. Pour la première intégration confirmée (probablement email/SMS via LOT 5), construire un connecteur dédié suivant les principes du §4 — pas un cadre générique.

## 7. Critères de clôture

- Chaque intégration réellement construite correspond à une ligne "confirmée" du §2, avec fournisseur et identifiants réellement disponibles (pas simulés).
- Aucun accès direct base de données accordé à un système externe.
- Chaque connecteur désactivable sans régression du reste du produit.

## 8. Ce qui a été complété par la mission d'implémentation LOT 8 (2026-11-25)

Voir `LOT8_IMPLEMENTATION_REPORT.md` et `docs/INTEGRATION_ARCHITECTURE.md` pour le détail complet. Résumé : la conclusion du §2-3 ci-dessus (aucune intégration confirmée) a été **reconfirmée**, pas contredite. Ce qui a été construit :

1. **Architecture de connecteurs minimale** (`server/integrations.ts`) : contrat `IntegrationConnector`, registre en mémoire (pas de table — toujours un seul connecteur réel), conforme aux principes du §4 ci-dessus.
2. **Le seul connecteur réel enregistré** : `gemini-ai`, qui expose en observabilité l'intégration Gemini déjà existante (LOT 4) — pas une nouvelle intégration.
3. **Primitives génériques prêtes à l'emploi, non branchées** : signature de webhook (HMAC-SHA256, temps constant), fraîcheur anti-replay, garde-fou d'idempotence, formule de backoff — testées (`tests/integrations.test.ts`), utilisables dès la première intégration réelle confirmée.
4. **Abstractions typées non implémentées** (`NotificationChannelProvider`, `MediaStorageProvider`, `MappingProvider`) pour D4/D5/D7/D10 — aucune ne remplace les sockets internes déjà en place (notifications LOT 5, vidéo LOT 6, Observatoire LOT 7).
5. **Route d'observabilité** `GET /integrations/status` (admin, auditée, aucun secret exposé).

**D11 reste explicitement ouverte** : aucune catégorie du §2 n'est passée de "à confirmer" à "confirmée" par cette mission.
