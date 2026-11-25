# LOT 8 — Rapport d'implémentation : extensions, intégrations et connecteurs

**Dépôt** : `cyclesdart/Maitre-Jean-Marie` · **Branche** : `fix/security-audit-transactional-guards`
**Commits créés par cette mission** : aucun — rien n'est commité, conformément à la consigne.
**Déploiement / fusion** : aucun.

---

## 1. État initial réel

Confirmé par relecture de `docs/LOT8_INTEGRATIONS_SPECIFICATIONS.md`, `server/routes.ts`, `server/authz.ts`, `server/gemini.ts`, `server/storageOutbox.ts`, et par recherche d'un client HTTP vers un système externe dans tout le dépôt :

- **Aucune intégration technique réelle avec un système externe n'existe**, à l'exception de Gemini AI (LOT 4, déjà couvert, hors périmètre de ce lot).
- `partnerships` est un registre de **données** (nom, type, territoire, statut, note d'accord) — aucune ligne de code n'appelle un système externe à partir de cette table.
- `/partners/internal-console` et `/partners/remuneration-config` sont des outils de pilotage interne, pas des intégrations.
- Aucune architecture de connecteurs, aucun contrat d'intégration, aucune gestion de secrets dédiée aux intégrations externes (les secrets existants — `GEMINI_API_KEY`, clés de chiffrement — suivent déjà le bon patron `process.env`, mais rien n'est généralisé).
- Aucun webhook entrant, aucune synchronisation externe, aucune donnée externe avec provenance trackée.

## 2. Matrice complète des intégrations

| Intégration | Besoin | État actuel | API disponible | Auth nécessaire | Accord nécessaire | Action |
|---|---|---|---|---|---|---|
| Administration (service-public.fr, cadastre.gouv.fr) | À confirmer | Référencée comme aide textuelle utilisateur uniquement (`src/shared/workflow.ts`) | Non identifiée | Institutionnelle | Oui | Fiche d'intégration documentée ; aucun code |
| Organisme foncier (SPF) | À confirmer, identifiants nécessaires | `SaleProofType.RELEVE_SPF` = type de preuve déclarée par l'utilisateur, aucun appel SPF | Non identifiée | Institutionnelle + identifiants | Oui | Fiche d'intégration documentée ; aucun code |
| Partenaire institutionnel (notaire destinataire) | Confirmé par l'usage, technique non confirmée | `transmissions.recipient_*` = enregistrement interne consulté manuellement | Dépend du système notarial cible | À déterminer | Oui | Fiche d'intégration documentée ; aucun code |
| Cartographie | Techniquement envisageable, non confirmé | Donnée tabulaire par commune existe (LOT 7, `byCommune`) | Dépend du fournisseur | API key probable | Non (commercial) mais décision produit (D10) | `MappingProvider` préparé, non implémenté |
| IA (Gemini) | Déjà intégré, hors périmètre | Opérationnel depuis LOT 4 | Oui (Google Gemini) | API key | Non | Exposé en observabilité (`gemini-ai`), rien reconstruit |
| Notification externe (email/SMS) | Confirmé par LOT 5, fournisseur non choisi | Socle interne uniquement (LOT 5) | Dépend du fournisseur | API key / service account | Oui (fournisseur) + juridique (SMS, D5) | `NotificationChannelProvider` préparé, non implémenté |
| Stockage documentaire (signature électronique, vérification d'identité) | Non confirmé | Identité vérifiée humainement (`case_people.identity_verified`) | Non identifiée | — | Oui | Aucune fiche créée (aucun besoin identifié dans le code ou le cadrage) |
| Média (stockage vidéo) | Techniquement envisageable, non confirmé | `media_videos.storage_backend`/`storage_key` existent, non utilisés (seul `EXTERNAL_URL` fonctionne) | Dépend du fournisseur | API key / service account | Oui (fournisseur, D7) | `MediaStorageProvider` préparé, non implémenté |
| Export (déjà couvert) | Confirmé et implémenté (LOT 7) | CSV authentifié, audité | — | Interne (JWT) | Non | Hors périmètre de ce lot — déjà fait |
| Autre (webhooks entrants génériques) | Aucun besoin confirmé | Aucun webhook reçu aujourd'hui | — | Signature HMAC | Dépend du fournisseur | Primitives prêtes (§5 ci-dessous), aucune route montée |
| Systèmes de gestion (CRM, comptabilité) | Non confirmé | Rien dans le code ou le cadrage | Non identifiée | — | Oui | Aucune fiche créée (aucun besoin identifié) |

Aucune ligne de cette matrice n'a été inventée : chaque "non confirmé"/"non identifiée" a été vérifié par relecture du code et des documents de cadrage, pas supposé.

## 3. Architecture retenue

Un **registre de connecteurs en mémoire**, pas un cadre lourd : `server/integrations.ts` définit le contrat `IntegrationConnector` (id/name/category/authMethod/capabilities + `isConfigured()`/`healthCheck()` obligatoires, `authenticate()`/`fetch()`/`push()`/`sync()`/`disconnect()` seulement si réellement implémentés) et `integrationRegistry` (register/list/get/statusSnapshot). Aucune nouvelle table : la spécification de cadrage (§3 de `LOT8_INTEGRATIONS_SPECIFICATIONS.md`) déconseille explicitement de construire une persistance avant qu'un **deuxième** connecteur réel n'apparaisse — recommandation suivie à la lettre. Voir `docs/INTEGRATION_ARCHITECTURE.md` pour le détail complet et le registre des intégrations.

## 4. Connecteurs réellement implémentés

**Un seul** : `gemini-ai` (catégorie `AI`, authMethod `API_KEY`, capability `HEALTH_CHECK` uniquement). Il n'ajoute aucune fonctionnalité à Gemini (LOT 4 inchangé) — il expose simplement, en lecture, si la clé est configurée (`isGeminiConfigured()`, nouvelle fonction exportée par `server/gemini.ts`, qui réplique sans effet de bord la vérification déjà faite par `getGeminiClient()`, sans jamais instancier de client réel ni appeler le réseau).

## 5. Connecteurs préparés mais non activés

Trois abstractions typées, **aucune enregistrée dans le registre** (les enregistrer sans implémentation réelle derrière créerait une fausse apparence de disponibilité, explicitement interdite) :
- `NotificationChannelProvider` (email/SMS/push) — pour D4/D5.
- `MediaStorageProvider` (upload/delete/getPlaybackUrl) — pour D7.
- `MappingProvider` (geocodeCommune) — pour D10.

Administrations, organismes fonciers et partenaires institutionnels n'ont **aucune** préparation technique — seulement la fiche d'analyse du §2 ci-dessus, parce qu'aucune API ni protocole d'échange n'est même identifié (une interface TypeScript sans API cible serait une pure fiction).

## 6. API/interfaces créées

- `GET /api/v1/integrations/status` (`requireRole('admin')`, `rateLimit(30, 60_000, 'integrations-status')`) : retourne `integrationRegistry.statusSnapshot()` — jamais une valeur de secret, uniquement `configured: boolean` par connecteur. Chaque lecture écrit un `audit_logs` (`INTEGRATION_STATUS_VIEWED`, non critique).
- Primitives exportées (non montées sur une route) : `verifyWebhookSignatureHmacSha256()`, `isWebhookTimestampFresh()`, `InMemoryIdempotencyStore`/`claimIdempotencyKey()`, `computeIntegrationBackoffMs()`, `readIntegrationSecret()`/`redactIntegrationSecret()`.

## 7. Gestion des secrets

Aucun nouveau secret n'a été introduit par ce lot (le seul connecteur réel, `gemini-ai`, réutilise `GEMINI_API_KEY`, déjà géré). `readIntegrationSecret()` lit exclusivement `process.env` ; `redactIntegrationSecret()` ne retourne jamais la valeur réelle (vérifié par test — `tests/integrations.test.ts` 2b, 6d). Aucun secret n'est transmis au frontend, à Git, aux logs, à une réponse API, ni à un agent IA (vérifié par relecture du module — aucun secret n'est passé à `fetch()`/`push()` puisque ces méthodes ne sont implémentées par aucun connecteur réel).

## 8. Synchronisation

Aucune implémentée (aucun fournisseur réel ne la nécessite). Le contrat `sync?(cursor): Promise<{cursor, itemsProcessed, hasMore}>` est défini et prêt à être implémenté par le premier connecteur qui en a besoin, suivant un patron curseur/pagination explicite — pas de synchronisation automatique déclenchée sans connecteur réellement configuré (conforme à la consigne du cadrage §7).

## 9. Webhooks

Aucune route de webhook montée (aucun fournisseur n'en émet aujourd'hui). Primitives prêtes et testées : vérification de signature HMAC-SHA256 en temps constant (`crypto.timingSafeEqual`), fenêtre de fraîcheur anti-replay, échec toujours silencieux et sûr sur une entrée malformée (jamais d'exception non interceptée qui pourrait faire tomber une route). Testé contre une signature valide, une charge utile altérée, un mauvais secret, un en-tête malformé (non-hexadécimal, vide, longueur incohérente) et un horodatage périmé ou futur.

## 10. Idempotence

`IdempotencyStore` (interface) + `InMemoryIdempotencyStore` (référence) + `claimIdempotencyKey()` : une clé rejouée n'est acceptée qu'une seule fois. Testé explicitement (rejeu de la même clé rejeté, clé différente indépendante). Une implémentation réelle adosserait ceci à un stockage durable, suivant le même principe que `notifications.dedup_key` (LOT 5) déjà en place.

## 11. Résilience

`computeIntegrationBackoffMs()` : backoff exponentiel plafonné avec jitter — formule réutilisable, **pas** un second système de file. La file durable de reprise après erreur existante (`server/storageOutbox.ts`) reste la référence pour toute intégration qui doit survivre à un redémarrage de processus ; ce lot ne la duplique pas, conformément à la consigne explicite du cadrage (§16 : « Réutiliser les mécanismes d'outbox existants plutôt que créer un second système »). Aucune panne externe ne peut aujourd'hui bloquer une opération interne, modifier un état métier ou créer un faux succès, puisqu'aucun connecteur réel n'est branché à une opération métier.

## 12. Audit

Chaque lecture de `GET /integrations/status` écrit un `audit_logs` (`INTEGRATION_STATUS_VIEWED`, acteur, rôle, IP, `critical: false` — une lecture n'est pas une mutation sensible). Aucun secret n'est jamais écrit dans `audit_logs.details_json` (le champ `details` n'est pas utilisé par cette route). Vérifié par test (`tests/integrations.test.ts` 6e).

## 13. Tests

### 13.1 `tests/integrations.test.ts` (19 tests, isolé)
```
# pass 19
# fail 0
```
Couvre : registre (id dupliqué rejeté, connecteur Gemini configuré/non configuré, exactement un connecteur réel enregistré — aucune fausse intégration listée), secrets (absence/valeur vide, masquage sans jamais révéler la valeur complète), signature de webhook (valide, altérée, mauvais secret, en-têtes malformés sans exception), fraîcheur anti-replay (frais, périmé, futur, `NaN`), idempotence (rejeu rejeté, clés indépendantes), backoff (croissance et plafond), et au niveau HTTP : 401 non authentifié, 403 pour `user` et `facilitator`, 200 pour `admin` avec vérification qu'aucune valeur de secret n'apparaît dans la réponse (y compris un secret de test injecté spécifiquement pour la vérification et `SESSION_SECRET`), journalisation d'audit de chaque lecture, et limitation de débit effective.

### 13.2 Suite complète (`npm test`)
```
# tests 151
# pass 137
# fail 14
```
Les 14 échecs sont **identiques, avant et après cette mission** — même baseline environnementale déjà documentée dans tous les rapports précédents (certificat Supabase réel absent de ce sandbox ; un test pré-existant dépendant de l'ordre des variables d'environnement entre fichiers de test). **Aucune régression** sur les suites dédiées des LOT 3 à 7.

## 14. Résultat lint/build

```
npm run lint   → tsc --noEmit : 0 erreur
npm run build  → succès (vite build + esbuild server bundle)
```

## 15. Régressions

Aucune détectée.

## 16. Décisions ouvertes

Voir `docs/PROJECT_OPEN_DECISIONS.md`. Pour ce lot :
- **D11** (mise à jour, **non résolue, explicitement**) : aucune catégorie d'intégration n'est passée de "à confirmer" à "confirmée". L'architecture d'accueil est prête ; la décision produit/fournisseur ne l'est pas.
- D4/D5 (fournisseur notification), D6/D7 (vidéo), D8/D9/D10/D16 (Observatoire), D13/D14 (rétention notifications), D15 (diffusion des rapprochements documentaires) : toutes **confirmées toujours ouvertes**, aucune tranchée par cette mission (vérifié une à une par relecture de `PROJECT_OPEN_DECISIONS.md` avant et après).

## 17. Dépendances institutionnelles/fournisseurs

- **Administrations / organisme foncier / partenaires institutionnels** : dépendance institutionnelle complète — aucune API officielle identifiée, aucun accord, aucun identifiant. Rien ne peut être construit avant une démarche d'accès externe au niveau produit/juridique.
- **Notification externe** : dépendance fournisseur (email/SMS) + juridique (consentement SMS distinct, D5).
- **Cartographie** : dépendance fournisseur (clé commerciale probable) + décision produit (D10).
- **Média** : dépendance fournisseur de stockage vidéo (D7).
- **IA** : aucune nouvelle dépendance (Gemini déjà en place, LOT 4).

## 18. Statut réel du LOT 8

**Techniquement complet** pour tout ce qui était réalisable sans inventer de connexion externe : architecture de connecteurs définie et isolée, secrets protégés, idempotence traitée, résilience outillée (réutilisant l'outbox existant), webhooks sécurisables dès qu'un fournisseur existe, audit en place, tests complets avec fournisseurs simulés/mocks (jamais d'appel réseau réel), aucune fausse intégration présentée comme opérationnelle, aucun agent IA avec accès direct DB/`service_role`. **D11 et toutes les décisions produit/fournisseur listées au §16 restent explicitement ouvertes** — ce lot prépare leur mise en œuvre, il ne les tranche pas.

## 19. État global des LOTS 0 à 8

| Lot | Statut |
|---|---|
| LOT 0 | Correctif de sécurité CI initial — complété et commité (`7eff378`). |
| Cadrage LOTS 3-8 | 11 documents de spécification — complétés et commités (`09365ef`). |
| LOT 3 — Transmission | Complété, testé, documenté. D1 reste ouverte (option B renforcée). |
| LOT 4 — IA documentaire | Complété, testé, documenté. D2 reste ouverte (troncature). D15 nouvelle, ouverte. |
| LOT 5 — Communication | Socle interne complété, testé, documenté. D4/D5 (fournisseurs externes) restent ouvertes. D13/D14 nouvelles, ouvertes. |
| LOT 6 — Média | Workflow éditorial complété, testé, documenté. D6 (contributeurs) et D7 (stockage vidéo) restent ouvertes. |
| LOT 7 — Observatoire | Complété pour tout ce qui est indépendant de D8, testé, documenté. D8/D9/D10 restent ouvertes. D16 nouvelle, ouverte. |
| LOT 8 — Extensions | Complété pour l'architecture d'accueil, testé, documenté. D11 reste ouverte dans son intégralité. |

**Aucun commit, merge, déploiement n'a été effectué pour aucun des lots 3 à 8** au-delà de ce qui avait déjà été explicitement commité (LOT 0 et cadrage) — tout le travail d'implémentation reste dans l'arbre de travail, non committé, en attente d'instruction explicite.

## 20. Éléments restant avant un audit final de la plateforme

1. **Décisions produit/juridique non tranchées** : D1, D2, D4, D5, D6, D7, D8, D9, D10, D11, D12, D13, D14, D15, D16 — toutes listées dans `PROJECT_OPEN_DECISIONS.md`, aucune ne doit être tranchée implicitement par du code.
2. **Tests d'intégration PostgreSQL réels** (`tests/pg-migrations.test.ts`) — non exécutables dans ce sandbox (pas de `TEST_DATABASE_URL`), à exécuter en environnement CI/staging réel avant tout déploiement.
3. **Les 14 échecs de baseline environnementale** (certificat TLS Supabase réel, dépendance d'ordre d'une variable d'environnement entre fichiers de test) — à corriger ou à formellement accepter comme limite de sandbox avant un audit qui exigerait 100% de vert.
4. **Revue de sécurité transversale** (`/code-review` ou équivalent) sur l'ensemble du diff cumulé des LOTS 3 à 8, qui n'a pas été fait comme une passe unique — chaque lot a été testé et linté individuellement, mais aucune revue croisée globale (ex. interactions LOT 5 × LOT 8, LOT 7 × LOT 8) n'a été commandée.
5. **Décision de commit/merge** : rien n'a été intégré à `main`/`staging` depuis le cadrage initial — une stratégie de commit (un commit par lot ? un seul commit global ?) reste à décider explicitement par l'utilisateur avant toute intégration.
6. **RGPD (D13)** : la non-suppression des notifications lors d'une érasure RGPD reste un point de conformité non résolu, antérieur à ce lot mais toujours présent.
