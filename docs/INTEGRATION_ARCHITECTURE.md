# Architecture d'intégration — LA ROUTE DU PATRIMOINE

Document créé par la mission LOT 8. Décrit l'architecture de connecteurs minimale (`server/integrations.ts`), pourquoi elle reste volontairement vide de tout connecteur externe réel, et comment l'utiliser le jour où une intégration de `docs/LOT8_INTEGRATIONS_SPECIFICATIONS.md` §2 passe de "à confirmer" à "confirmée".

## 1. Pourquoi aucun connecteur externe réel n'a été construit

Confirmé par relecture de `docs/LOT8_INTEGRATIONS_SPECIFICATIONS.md` (§2-3), avant toute implémentation : **aucune** catégorie d'intégration (administration, organisme foncier, partenaire institutionnel, cartographie, notification externe, service documentaire, système de gestion) n'a de fournisseur, d'API, d'accord ou d'identifiants confirmés dans ce dépôt. Construire un connecteur "réel" pour l'une d'elles aurait signifié inventer une connexion qui n'existe pas — explicitement interdit par le cadrage de cette mission (§1, §11). Cette conclusion n'a pas changé depuis le document de cadrage ; elle est reconfirmée ici (voir D11 dans `PROJECT_OPEN_DECISIONS.md`).

La seule intégration externe qui existe réellement dans ce dépôt est **Gemini AI** (LOT 4) — déjà construite, déjà encapsulée, déjà testée. Ce lot ne la reconstruit pas ; il l'expose simplement à travers le nouveau contrat de connecteur, à titre d'observabilité.

## 2. Ce qui a été construit

### 2.1 Contrat de connecteur (`server/integrations.ts`)

```text
IntegrationConnector
    id, name, category, authMethod, capabilities
    isConfigured(): boolean            — jamais de réseau, lecture de configuration uniquement
    healthCheck(): Promise<Health>     — statut ACTIVE | DISABLED | MISSING_CONFIG | ERROR
    authenticate?()                    — seulement si la capability AUTHENTICATE est déclarée
    fetch?() / push?() / sync?()       — idem, seulement si déclarées
    disconnect?()
```

Un connecteur ne déclare dans `capabilities` que ce qu'il implémente réellement — aucune méthode n'est présente "pour compléter l'interface" (consigne §5 du cadrage).

### 2.2 Registre (`IntegrationRegistry` / `integrationRegistry`)

Registre en mémoire, construit au démarrage du processus — **pas de nouvelle table**. Justification : il n'existe aujourd'hui qu'un seul connecteur réel (`gemini-ai`), et `LOT8_INTEGRATIONS_SPECIFICATIONS.md` §3 déconseille explicitement de construire un registre persistant "avant qu'une seule intégration réelle soit confirmée" avec cette forme. Si un **second** connecteur réel apparaît avec un besoin de persistance (ex. curseur de synchronisation durable), ce sera le bon moment de réévaluer cette décision — pas avant.

`integrationRegistry.statusSnapshot()` calcule la santé de chaque connecteur à la demande (jamais de valeur mise en cache qui pourrait mentir sur une disponibilité réelle).

### 2.3 Connecteur enregistré : `gemini-ai`

Catégorie `AI`, capability `HEALTH_CHECK` uniquement. `isConfigured()`/`healthCheck()` réutilisent `isGeminiConfigured()` (nouvelle fonction exportée dans `server/gemini.ts`, calque exact de la vérification déjà faite par `getGeminiClient()` — aucune nouvelle logique de configuration, juste une lecture sans construire le client). Statut `MISSING_CONFIG` (pas `ERROR`) quand la clé est absente, parce que l'absence de clé est un mode de repli documenté et assumé (LOT 4), pas une panne.

### 2.4 Route d'observabilité : `GET /api/v1/integrations/status`

`requireRole('admin')` + `rateLimit(30, 60_000, 'integrations-status')`. Retourne la liste des connecteurs enregistrés avec leur statut — **jamais** une valeur de secret, seulement un booléen `configured`. Chaque lecture écrit un `audit_logs` (`INTEGRATION_STATUS_VIEWED`, `critical: false` — une simple lecture n'est pas une mutation sensible).

### 2.5 Primitives génériques, non branchées à un fournisseur

| Primitive | Usage prévu |
|---|---|
| `verifyWebhookSignatureHmacSha256()` | Vérification de signature HMAC-SHA256 en temps constant (`crypto.timingSafeEqual`) — échoue toujours proprement (jamais d'exception) sur une entrée malformée. |
| `isWebhookTimestampFresh()` | Fenêtre de fraîcheur anti-replay pour un webhook horodaté. |
| `InMemoryIdempotencyStore` / `claimIdempotencyKey()` | Garde-fou anti-rejeu générique ; une implémentation réelle adosserait ceci à un stockage durable (même esprit que `notifications.dedup_key`, LOT 5) le jour où un fournisseur réel l'exige. |
| `computeIntegrationBackoffMs()` | Formule de backoff exponentiel + jitter, réutilisable par un futur connecteur — **pas** un second système de file : la file durable existante est `server/storageOutbox.ts`, à réutiliser pour toute reprise après erreur qui doit survivre à un redémarrage. |
| `readIntegrationSecret()` / `redactIntegrationSecret()` | Lecture de secret via `process.env` uniquement (jamais Git, jamais le frontend) ; toute représentation "affichable" masque systématiquement la valeur réelle. |

Aucune de ces primitives n'est montée sur une route HTTP réelle aujourd'hui : il n'existe aucun webhook entrant à sécuriser tant qu'aucun fournisseur n'est confirmé. Elles sont testées directement (`tests/integrations.test.ts`) pour être immédiatement utilisables.

### 2.6 Abstractions préparées (types seulement, aucune implémentation, rien enregistré)

- `NotificationChannelProvider` (email/SMS/push) — pour D4/D5. Le socle de notification interne (LOT 5) n'est ni remplacé ni affecté.
- `MediaStorageProvider` — pour D7. `media_videos.storage_backend`/`storage_key` existent déjà dans le schéma, non utilisés.
- `MappingProvider` — pour D10. `byCommune` (LOT 7, vue détaillée authentifiée) existe déjà comme donnée tabulaire prête à alimenter une carte.

Ces interfaces ne sont *pas* enregistrées dans `integrationRegistry` : les enregistrer sans implémentation réelle derrière donnerait l'illusion d'une intégration disponible, ce que ce lot interdit explicitement (§23 "aucune fausse intégration n'est présentée comme opérationnelle").

## 3. Administrations, organismes fonciers, partenaires institutionnels

Aucune fiche de connecteur technique n'a été créée pour ces catégories : il n'existe aujourd'hui aucune API officielle identifiée, aucun accord, aucune documentation technique, aucun identifiant (confirmé à nouveau en relisant `LOT8_INTEGRATIONS_SPECIFICATIONS.md` §2 et en cherchant dans le code un client HTTP vers l'un de ces organismes — aucun trouvé). Voir le registre des intégrations (§5 ci-dessous) pour ce qui serait nécessaire pour que chacune passe de "à confirmer" à "confirmée".

## 4. Sécurité de l'architecture (vérifié)

- **Aucun accès direct base de données pour un système externe** : `integrationRegistry`, le connecteur `gemini-ai`, et toutes les primitives de §2.5 n'importent ni `server/db.ts` ni aucun client PostgreSQL direct (vérifié par lecture complète de `server/integrations.ts`) — toute intégration future doit passer par les routes HTTP existantes (`/api/v1/*`), jamais par un accès SQL parallèle (rappel du cadrage §5).
- **Aucun secret exposé** : vérifié par test (`tests/integrations.test.ts` 6d) qu'aucune valeur de secret n'apparaît dans la réponse de `GET /integrations/status`.
- **Aucun agent IA avec accès `service_role` ou DB direct** : confirmé inchangé depuis `docs/security/SUPABASE_PRIVILEGES_AUDIT.md` — ce lot n'a introduit aucune nouvelle voie d'accès pour Gemini ou tout futur agent.

## 5. Registre des intégrations

| Intégration | Statut | Type | Prérequis | Action suivante |
|---|---|---|---|---|
| Administration (service-public.fr, cadastre.gouv.fr) | Non implémenté | Dépendance institutionnelle | API officielle identifiée + accord d'accès | Confirmer besoin produit avant tout code (D11) |
| Organisme foncier (Service de la Publicité Foncière) | Non implémenté | Dépendance institutionnelle + identifiants | Accès SPF confirmé, identifiants fournis | Confirmer besoin produit avant tout code (D11) |
| Partenaire institutionnel (notaire destinataire) | Non implémenté | Dépendance fournisseur/institutionnelle | Système notarial cible + protocole d'échange confirmé | Confirmer besoin produit avant tout code (D11) |
| Cartographie | Préparé (type `MappingProvider`), non implémenté | Dépendance fournisseur | Choix d'un fournisseur (D10) | Implémenter contre `MappingProvider` une fois D10 tranchée |
| IA (Gemini) | **Implémenté, enregistré, réellement actif** | Technique, déjà en production | Aucun | Aucune — hors périmètre LOT 8 (déjà LOT 4) |
| Notification externe (email/SMS) | Préparé (type `NotificationChannelProvider`), non implémenté | Dépendance fournisseur + juridique (consentement SMS) | Fournisseur + identifiants (D4/D5) | Implémenter contre `NotificationChannelProvider` une fois D4/D5 tranchées |
| Média (stockage vidéo interne) | Préparé (type `MediaStorageProvider`), non implémenté | Dépendance fournisseur | Fournisseur de stockage vidéo (D7) | Implémenter contre `MediaStorageProvider` une fois D7 tranchée |
| Autre (webhooks entrants génériques) | Primitives prêtes, aucune route montée | Technique, en attente de besoin | Un fournisseur émettant réellement des webhooks | Monter une route dès qu'un fournisseur confirmé en a besoin |
