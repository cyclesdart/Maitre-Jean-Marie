# Rapport d'audit final global — LOTS 0 à 8

**Projet** : LA ROUTE DU PATRIMOINE — Observatoire du Patrimoine et du Titrement Foncier
**Dépôt** : `cyclesdart/Maitre-Jean-Marie` · branche `fix/security-audit-transactional-guards` · HEAD `09365ef`
**Date** : 2026-11-25
**Nature** : revue statique du code, des tests, des migrations et de la documentation du dépôt local, plus exécution des vérifications locales normales (`npm test`, `npm run lint`, `npm run build`). Aucune interaction avec un système externe, aucune modification de code, aucun commit, push, merge ni déploiement.

**Échelle de preuve utilisée** : `code présent → code vérifié → code testé → décision métier validée → prêt pour la production`. Un document n'est jamais pris pour preuve qu'une fonctionnalité existe. Un mécanisme préparé n'est pas une intégration active. Un test SQLite n'est pas une validation PostgreSQL.

---

## 1. Résumé exécutif

Le socle technique est solide et cohérent : authentification correcte (Argon2id, session signée HMAC-SHA256, révocation par `token_version`), contrôle d'accès centralisé (`authorizeCaseAccess` sur **toutes** les routes liées à un dossier), RLS activé en refus par défaut sur **toutes** les tables PostgreSQL, aucune fonction `SECURITY DEFINER`, SQL entièrement paramétré, IA isolée de la base, validation humaine obligatoire avant `VENTE RÉALISÉE`. Lint et build sont propres. Dans des conditions équivalentes à la CI, **151/151 tests passent**.

Quatre points empêchent cependant une mise en production avec des données personnelles réelles :

1. **RGPD — l'effacement est incomplet par rapport à ce qui est annoncé à l'utilisateur.** Pour un dossier non transmis, le texte affiché dit que le dossier « peut être effacé immédiatement ». Or le code ne supprime que les documents (suppression logique et objets stockés). Les lignes `cases`, `case_people` (noms des héritiers, donc des tiers), `case_properties`, `document_analysis` (entités extraites par l'IA), `chatbot_messages` et `notifications` restent en base.
2. **Le code des LOTS 3 à 8 n'est jamais passé par la CI ni par les tests PostgreSQL réels.** 62 fichiers ne sont pas commités. La sémantique PostgreSQL des migrations 008 à 011, des transactions et de la concurrence n'a été vérifiée que sur SQLite.
3. **La durée et la base légale de conservation probatoire** (5 ans par défaut, texte juridique codé en dur et affiché à l'utilisateur) n'ont pas été validées par un juriste.
4. **L'Observatoire public (D8) reste exposé** avec un seuil de confidentialité (D16) qui est un placeholder d'ingénierie, pas une valeur validée.

**Verdict : NOT READY.** C'est un verdict de conformité et de processus, pas de qualité du code : aucune vulnérabilité de sécurité critique ou haute n'a été confirmée. Le chemin vers « READY WITH CONDITIONS » est court et précisé en §18.

---

## 2. État du repository

| Élément | Constat |
|---|---|
| Branche | `fix/security-audit-transactional-guards` |
| Derniers commits | `09365ef` (cadrage LOTS 3-8), `7eff378` (correctif CI LOT 0) — aucun commit après |
| Fichiers non commités | 62 : 26 modifiés, 36 nouveaux, dont 6 modules serveur, 16 migrations, 7 fichiers de tests et 9 documents |
| Diff des fichiers suivis | 26 fichiers, +2097 / −342 |

**Composants réellement présents** :

| Couche | Contenu vérifié |
|---|---|
| Frontend | 11 composants React (`src/components/`), dont `NotificationBell.tsx` (nouveau, LOT 5) ; client API unique `src/api/client.ts` |
| API | Routeur unique `server/routes.ts` : **60 routes** sous `/api/v1`, `express.json({limit:'2mb'})`, limite globale de 180 requêtes/min, gestionnaires 404 et erreurs |
| Middleware | `requireAuth`, `requireRole`, `attachOptionalAuth`, `rateLimit` (adossé à la base, verrou consultatif PG), `helmet` avec CSP |
| Services | `authz.ts`, `security.ts`, `config.ts`, `db.ts`, `gemini.ts`, `aiQuota.ts`, `antivirus.ts`, `storage.ts`, `storageOutbox.ts`, `orphanCleanup.ts`, `cryptoEnvelope.ts`, `repository.ts`, plus les nouveaux `notifications.ts`, `documentReconciliation.ts`, `mediaWorkflow.ts`, `observatory.ts`, `integrations.ts` |
| Migrations | 11 paires up/down en PostgreSQL et 11 en SQLite (22 + 22 fichiers), numérotation continue 001 à 011 |
| Tests | 14 fichiers ; `npm test` en exécute 10 (151 tests). `pg-migrations`, `e2e-infra`, `clamav-integration` et `s3-integration` ont des scripts séparés |
| CI/CD | `.github/workflows/ci-cd-staging.yml` : job 1 (lint, `npm test`, build, docker) ; job 2 (tests PG réels sur `lrp-test`, exige `TEST_DATABASE_URL`) ; déploiement staging conditionnel |
| Documentation | 19 documents dans `docs/`, plus `docs/security/` et `docs/internal-deliveries/` |

**Écart avec les documents** : la réalité correspond à ce qui est décrit, à une exception près. Les rapports LOT 3 à 8 attribuaient les 14 échecs de tests à « un certificat Supabase absent et une dépendance d'ordre ». La cause exacte est différente (voir §13).

---

## 3. État des LOTS 0 à 8

| Lot | Fonctionnalités prévues | Présentes (code) | Tests | Documentation | État |
|---|---|---|---|---|---|
| LOT 0 | Socle sécurité/infrastructure, correctif CI | Oui (commité `7eff378`) | `lot0.test.ts`, `security.test.ts` | Oui | **Implémenté, testé, commité** |
| LOT 3 | Historique de transmission, accusé de réception, garde-fous de transition, rejeu | Oui (migration 009, `repository.ts`, route `/cases/:id/transmission-history`, panneau `UserPortal`) | `transmission-history.test.ts` (11) | Spécification et rapport | **Implémenté, testé sur SQLite**, non commité, PG non vérifié |
| LOT 4 | Rapprochement inter-documents, durcissement des injections de prompt, test seam Gemini | Oui (migration 010, `documentReconciliation.ts`, 3 routes) | `gemini.test.ts`, `document-reconciliation.test.ts` | Spécification et rapport | **Implémenté, testé sur SQLite**, non commité |
| LOT 5 | Notifications internes | Oui (migration 008, `notifications.ts`, 5 routes, `NotificationBell`) | `notifications.test.ts` | Spécification et rapport | **Implémenté, testé sur SQLite**, non commité ; email et SMS absents (D4/D5) |
| LOT 6 | Workflow éditorial média | Oui (migration 011, `mediaWorkflow.ts`, 12 routes admin) | `media-workflow.test.ts` | Spécification et rapport | **Implémenté, testé sur SQLite**, non commité ; stockage vidéo interne absent (D7) |
| LOT 7 | Seuil de confidentialité, vue détaillée, export, méthodologie | Oui (`observatory.ts`, 3 routes) | `observatory.test.ts` (14) | Spécification, rapport et méthodologie | **Implémenté, testé sur SQLite**, non commité ; D8/D9/D10/D16 ouvertes |
| LOT 8 | Architecture de connecteurs | Oui (`integrations.ts`, 1 route) | `integrations.test.ts` (19) | Spécification, rapport et architecture | **Implémenté, testé** ; aucune intégration externe nouvelle (D11) |

LOTS 1 et 2 : il n'existe aucun document ni aucune référence de code portant ces numéros. La séquence S1 à S6 (sécurité), visible dans l'historique git et les tests, constitue le socle « LOT 0 ».

---

## 4. Architecture

| Constat | Type | Preuve |
|---|---|---|
| `PROJECT_TECHNICAL_ARCHITECTURE.md` parle d'« auth JWT » | Incohérence documentaire | `server/security.ts:154-201` : jeton propriétaire `base64url(payload).HMAC-SHA256`, sans en-tête ni algorithme négociable. Ce n'est pas un JWT. Le mécanisme est correct, seule la doc est inexacte |
| Références de lignes obsolètes | Incohérence documentaire | `LOT7_OBSERVATORY_SPECIFICATIONS.md:3` (`repository.ts:632`, `routes.ts:2387`) et `LOT8_INTEGRATIONS_SPECIFICATIONS.md:3` (`routes.ts:2567`) ne pointent plus au bon endroit |
| Table `tasks` jamais lue ni écrite | Composant inutilisé | Aucune requête sur `tasks` dans `server/` (déjà tracé par D12) |
| `analytics_events` écrite, jamais lue | Composant partiellement utilisé | Déjà documenté dans `PROJECT_DATA_MODEL.md` |
| `NotificationChannelProvider`, `MediaStorageProvider`, `MappingProvider` | Abstractions non utilisées (volontaire) | `server/integrations.ts` ; types seuls, non enregistrés, documentés comme « préparés » |
| `getObservatoireStats()` | Alias déprécié | `server/repository.ts` ; conservé pour `tests/pg-migrations.test.ts` |
| `server/routes.ts` (~3400 lignes) | Dette de maintenance | Un seul fichier porte toutes les routes et une partie de la logique métier (RGPD, transmissions) |
| Contrôle d'accès | Conforme | Aucun contrôle de rôle ad hoc ; tout passe par `requireRole` / `authorizeCaseAccess` |
| Dépendances manquantes | Aucune | Lint et build propres, `npm ci` en CI |

Aucune duplication de mécanisme (une seule outbox, un seul moteur d'autorisation, un seul limiteur de débit).

---

## 5. Base de données

### 5.1 Migrations

| Migration | Objets créés ou modifiés | Dépendances | Risque |
|---|---|---|---|
| 001 initial | 27 tables, 25 clés étrangères | — | Faible |
| 002 index sécurité | 5 tables, 24 index | 001 | Faible |
| 003 isolation (S2) | 1 table, 2 fonctions trigger (`enforce_doc_req_linked_doc_same_case`, `enforce_sale_proof_history_same_case`) avec `SET search_path = pg_catalog, public`, 2 triggers, 10 FK | 001 | Faible (pas de `SECURITY DEFINER`, `search_path` figé) |
| 004 RLS (S3) | `REVOKE ALL` sur tables, séquences et fonctions pour PUBLIC et les rôles Supabase, RLS sur les 34 tables, privilèges par défaut révoqués | 001-003 | Faible |
| 005 limitation/quota | 1 table, 2 index, RLS | 004 | Faible |
| 006 outbox stockage | 1 table, 5 index, RLS | 004 | Faible |
| 007 schéma public | `REVOKE USAGE` sur le schéma | 004 | Faible |
| 008 notifications (LOT 5) | 1 table, 3 index (dont unique `user_id, dedup_key`), 2 FK, REVOKE et RLS | 001 | Moyen (non vérifiée sur PG réel) |
| 009 historique transmission (LOT 3) | 1 table, 1 index, 1 FK, REVOKE et RLS | 001 | Moyen (non vérifiée sur PG réel) |
| 010 rapprochements (LOT 4) | 1 table, 2 index, 7 FK, REVOKE et RLS | 001 | Moyen (non vérifiée sur PG réel) |
| 011 média éditorial (LOT 6) | 1 table, 1 index, 3 FK, extension des tables média, REVOKE et RLS | 001 | Moyen (non vérifiée sur PG réel) |

### 5.2 Politiques d'accès

- **RLS** : activé sur **toutes** les tables créées. Vérification par croisement : la liste des tables créées moins la liste des tables avec RLS donne un ensemble vide.
- **Politiques** : aucune `CREATE POLICY`. C'est un refus par défaut volontaire pour les rôles Data API (`anon`, `authenticated`). L'application se connecte avec son propre rôle et applique les droits côté serveur. La RLS est donc une défense en profondeur contre l'API Supabase, pas le mécanisme d'autorisation applicatif.
- **`SECURITY DEFINER`** : aucune occurrence. **`service_role`** : aucune utilisation dans `server/`, `src/` ou `scripts/`. **`auth.uid()`** : aucune occurrence (cohérent avec l'absence d'auth Supabase).
- **Élévation de privilèges par fonction** : aucune voie identifiée. Les seules fonctions sont deux triggers d'intégrité sans privilège élevé.

### 5.3 Schéma attendu et code

Les migrations PG et SQLite sont en miroir 1 pour 1 (22 et 22 fichiers). Le code n'utilise aucune table absente des migrations. **Non vérifiable ici** : l'application réelle des migrations 008 à 011 sur PostgreSQL (voir §13.3).

---

## 6. API

**60 routes**, toutes derrière la limite globale de 180 requêtes/min.

| Famille | Fonction | Rôle requis | Validation et protection | Journalisation | Tests |
|---|---|---|---|---|---|
| `/health` | Sonde | Public | — | — | lot0 |
| `/users/register`, `/login` | Inscription, connexion | Public | Limite dédiée (15/min, 20/min), robustesse du mot de passe, verrouillage | Oui (échec, verrou, désactivé) | lot0, security |
| `/users/demo-session` | Démo | Public, verrouillé hors dev | `isDemoAuthEnabled()` à faux en prod et staging | Oui (blocage) | security |
| `/users/logout`, `/me`, `/me/password` | Session, profil | Authentifié | Liste blanche des champs (pas d'auto-attribution de rôle) | Oui | security |
| `/users/me/rgpd-export`, `DELETE /users/me`, `/me/rgpd-delete` | RGPD | Authentifié (soi-même) | Transaction, audit critique, outbox | Oui | storage-outbox |
| `/cases*`, `/requirements/:caseId` | Dossiers | Authentifié | `authorizeCaseAccess(read)` | Partiel | security |
| `/documents/upload`, `/documents/:id/preview` | Documents | Authentifié | Multer 15 Mo, nombres magiques, ClamAV en fail-closed, `authorizeCaseAccess` | Oui | security, clamav (séparé) |
| `/analysis/exceptions`, `/cases/:id/documents/reconcile` et `cross-references*` | IA, rapprochement | Facilitateur ou admin | `authorizeCaseAccess(validate_document)` | Oui | document-reconciliation |
| `/facilitation/*` | Validation, messages, relances | Facilitateur ou admin (messages : authentifié) | `authorizeCaseAccess` | Oui | security |
| `/transmissions*` | Transmission, preuve, statut | Facilitateur ou admin (déclaration : authentifié) | `authorizeCaseAccess`, machine à états fermée, preuve obligatoire | Oui (critique) | transmission-history, security |
| `/chat/ask` | RAG | Optionnel | Limite 30/min et quota IA atomique | Oui | gemini |
| `/media`, `/admin/media/*` | Média | Public (publié seulement) ou admin | Machine à états, identité côté serveur | Oui | media-workflow |
| `/analytics/observatoire*` | Observatoire | Public, ou facilitateur/admin pour le détail et l'export | Liste blanche des filtres, seuil, limites 30 et 10/min | Oui (export critique) | observatory |
| `/admin/*` | Affectations, comptes, outbox | Admin | — | Oui | security, storage-outbox |
| `/partners/*` | Console interne | Admin | — | Partiel | lot0 |
| `/integrations/status` | Observabilité | Admin | Limite 30/min, aucun secret | Oui | integrations |
| `/notifications*` | Notifications | Authentifié | Portée `user_id = req.user.id` | — | notifications |

**Routes sans protection** : aucune, hormis les publiques assumées (`/health`, `/register`, `/login`, `/demo-session` verrouillée, `/media`, `/analytics/observatoire`, `/chat/ask` en mode anonyme).
**Doublons** : `DELETE /users/me` et `POST /users/me/rgpd-delete` pointent vers le même gestionnaire (`handleRgpdErasure`). C'est un alias volontaire, pas un doublon divergent.
**Routes obsolètes ou contradictoires** : aucune trouvée.
**Non documentées** : les routes `/admin/storage/*` et `/partners/*` ne sont décrites que dans `docs/security/` et les commentaires de code, pas dans les spécifications fonctionnelles.

---

## 7. Transmission (LOT 3)

| Élément | État | Preuve |
|---|---|---|
| Création | Implémenté et testé | `POST /transmissions` : `authorizeCaseAccess(transmit)`, blocage si dossier incomplet (`TRANSMISSION_BLOCKED_INCOMPLETE`) |
| Transitions | Implémenté et testé | Machine à états fermée `canTransitionTransmissionStatus` ; transition illégale rejetée et historisée (test 3a) |
| Chemins d'écriture du statut | **Unique, vérifié** | Seul `PATCH /transmissions/:id/status` écrit `transmissions.status` (`routes.ts:2477` et `2521`). `sale-declaration` ne modifie jamais `status` |
| Réception | Implémenté et testé | Option A de D1 (déclaratif, `is_receipt_acknowledgement`) |
| Preuve de vente | Implémenté et testé | Preuve vérifiable obligatoire, document `CLEAN` exigé, `sale_proof_history` |
| Validation humaine | Implémenté et testé | Facilitateur ou admin uniquement ; aucune voie automatique ou IA vers `VENTE RÉALISÉE` |
| Atomicité mutation et audit | Implémenté et testé | Mutation, audit critique, historique et notification dans la même transaction (tests 5b et 5c) |
| Rejeu | Implémenté et testé | Renvoi du même statut sans effet (test 5c) |
| **Concurrence** | **Partiel** | La transmission est lue **hors transaction** (`routes.ts:2342`), et l'`UPDATE ... WHERE id = ?` ne vérifie pas le statut attendu. Deux transitions différentes et simultanées partant du même statut peuvent toutes deux passer la validation : la dernière écriture l'emporte et l'historique enregistre les deux. Le test 5d ne couvre que deux requêtes **identiques**, et seulement sous SQLite (écritures sérialisées). **Non vérifié sur PostgreSQL** |

Écart avec la spécification : aucun écart fonctionnel. L'écart porte sur la robustesse à la concurrence (gravité **moyenne**). Il faut deux actions humaines de facilitateur ou d'admin quasi simultanées, mais l'une d'elles peut être `VENTE RÉALISÉE`.
**Correction recommandée** (locale) : `UPDATE transmissions SET status = ? ... WHERE id = ? AND status = ?`, puis rejet en 409 si `rowCount = 0`.

---

## 8. IA documentaire (LOT 4)

| Élément | État | Preuve |
|---|---|---|
| Extraction | Implémenté et testé | `analyzeUploadedDocument`, normalisation de la confiance |
| Repli sans clé | Implémenté et testé | `extractLocalFallbackEntities` ; statut `MISSING_CONFIG` exposé en LOT 8 |
| Protection des entrées | Implémenté et testé | `sanitizeDocumentForPrompt`, `detectPromptInjection` (5 motifs français ajoutés en LOT 4) |
| Ordre des contrôles | Implémenté | Antivirus en fail-closed **avant** stockage et appel IA (`routes.ts:1297`) |
| RAG | Implémenté et testé | `retrieveRagSources` limité au dossier autorisé de l'acteur ; quota IA atomique |
| Rapprochement | Implémenté et testé | Travaille sur les champs déjà extraits, sans nouvel appel Gemini ; revue humaine (`reviewCrossReference`) |
| Revue humaine | Implémenté | `HUMAN_VALIDATED` n'est écrit que par `POST /facilitation/validate-document` (facilitateur ou admin) et par les données de démonstration |
| Isolation de l'IA | **Vérifié** | `server/gemini.ts` n'importe pas `db` ; aucune utilisation de `service_role` ; l'IA ne peut ni valider un document, ni transmettre, ni conclure une vente |
| Visibilité des rapprochements | À décider | D15 |

---

## 9. Notifications (LOT 5)

| Élément | État | Preuve |
|---|---|---|
| Table | Implémenté | Migration 008, index unique `(user_id, dedup_key)`, RLS |
| API | Implémenté et testé | 5 routes ; toutes les requêtes filtrent sur `user_id = ?` (`notifications.ts:112-179`), y compris `UPDATE ... WHERE id = ? AND user_id = ?` (pas d'IDOR) |
| Interface | Implémenté | `NotificationBell.tsx` dans `Header.tsx` |
| Événements | Implémenté | Transmission, preuve de vente, rapprochement |
| Transactionnel | Implémenté et testé | `createNotification` ne lève jamais d'exception, donc un échec ne bloque pas le métier ; elle s'exécute dans la transaction appelante |
| Canaux externes | Absent (D4/D5) | Abstraction typée seulement |
| Rétention et RGPD | **À décider** | D13 (non purgées à l'effacement), D14 (aucune rétention) |

---

## 10. Média (LOT 6)

| Élément | État | Preuve |
|---|---|---|
| Workflow `BROUILLON → EN_REVUE → VALIDÉ → PUBLIÉ → ARCHIVÉ` | Implémenté et testé | `canTransitionMediaStatus` |
| Auteur et validateur | **Imposés par le serveur** | `author_user_id` vient de `req.user` (`actorFromReq`) ; `validated_by` est fixé côté serveur à la transition (`mediaWorkflow.ts:268` et `506`). Le test « Usurpation » le confirme |
| Source, crédit, licence | Implémenté | Quatre champs distincts, jamais fusionnés |
| Publication | Implémenté | Lecture publique filtrée sur `status = 'PUBLIÉ'` |
| Historique | Implémenté et testé | `media_editorial_history` (migration 011) |
| Suppression | Implémenté | Uniquement en `BROUILLON` |
| Vidéo | Partiel (D7) | Seul `EXTERNAL_URL` fonctionne |
| Contributeurs non-admin | À décider (D6) | Toutes les écritures restent `requireRole('admin')` |

---

## 11. Observatoire (LOT 7)

| Élément | État | Preuve |
|---|---|---|
| Endpoint public | Implémenté et testé, **accès inchangé** | `GET /analytics/observatoire`, sans authentification (D8) |
| Vue détaillée et export | Implémenté et testé | Facilitateur ou admin, limites 30 et 10/min |
| Agrégations | Implémenté | SQL `GROUP BY` ; aucune colonne individuelle exposée |
| Seuil de confidentialité | Implémenté et testé | `applyGroupThreshold` appliqué de façon identique au public, au détail et au CSV ; valeur 5 non validée (D16) |
| Attaques par différence | Partiellement atténué | Authentification, audit et limite de débit ; pas de bruit différentiel. Limite documentée dans `OBSERVATORY_METHODOLOGY.md` §4 |
| Filtres | Implémenté et testé | Liste blanche (`Set`) avant tout SQL ; tentative d'injection rejetée en 400 |
| Export | Implémenté et testé | Construit à partir du même objet protégé ; audit critique avant l'envoi |

---

## 12. Intégrations (LOT 8)

| Intégration | Classement | Preuve |
|---|---|---|
| Gemini AI | **Réellement active** (déjà en place, LOT 4) | Seul connecteur enregistré (`integrationRegistry`) ; test 1d : exactement un connecteur |
| Notification email/SMS | Préparée, dépend d'un fournisseur (D4/D5) | Type `NotificationChannelProvider`, non enregistré |
| Stockage vidéo | Préparée, dépend d'un fournisseur (D7) | Type `MediaStorageProvider`, non enregistré |
| Cartographie | Préparée, dépend d'un fournisseur (D10) | Type `MappingProvider`, non enregistré |
| Administrations, SPF | Dépend d'un accord institutionnel | Aucun code (texte d'aide seulement) |
| Notaires destinataires | Dépend d'un accord institutionnel | Aucun code (`transmissions.recipient_*` est interne) |
| Webhooks entrants | Mécanismes génériques prêts, aucune route | HMAC en temps constant, fraîcheur, idempotence, backoff, tous testés |
| CRM, comptabilité, signature électronique | Idée future | Aucun besoin identifié |

**Aucune intégration fictive présentée comme active** : vérifié. `GET /integrations/status` ne renvoie aucune valeur de secret (test 6d). La reprise sur erreur réutilise l'outbox existante, sans second système.

---

## 13. Tests

### 13.1 Résultats

```text
Tests (environnement local tel quel)          : 151 tests — 137 réussis / 14 échoués
Tests (variables PG et réf. test neutralisées) : 151 tests — 151 réussis / 0 échoué
Lint                                           : tsc --noEmit, 0 erreur
Build                                          : vite et esbuild réussis (avertissement : bundle client de 612 ko)
```

### 13.2 Analyse des 14 échecs

| Tests | Erreur | Cause exacte | Environnement ou code | Preuve | Impact | Statut |
|---|---|---|---|---|---|---|
| `storage-outbox.test.ts` 1 à 15 (13 tests) | `SELF_SIGNED_CERT_IN_CHAIN` dans le hook `before` | Le fichier `.env` local est chargé par `dotenv/config` et définit `DATABASE_URL`. Ce fichier de test n'impose pas l'adaptateur SQLite (contrairement aux autres) : il ouvre une connexion PostgreSQL TLS stricte, et la chaîne de certificats est rejetée dans ce réseau local | **Environnement** (avec un défaut d'herméticité du test) | Les 13 passent avec `DATABASE_URL= MIGRATION_DATABASE_URL= TEST_DATABASE_URL=` | Aucun sur le code | Environnemental confirmé |
| `lot0.test.ts` test 19 (Supavisor) | `ISOLATION TESTS VIOLÉE : ... "lrptest999" au lieu de ...` | Le `.env` local définit `EXPECTED_TEST_SUPABASE_REF` ; le garde-fou le lit dans `process.env` et refuse, à juste titre, l'URL fictive du test, alors que le test attend `doesNotThrow` | **Environnement** (test non hermétique) | Passe avec `EXPECTED_TEST_SUPABASE_REF=` | Aucun ; le garde-fou fonctionne | Environnemental confirmé |

**Rectification** : les rapports LOT 3 à 8 décrivaient ces échecs comme « certificat Supabase absent » et « dépendance d'ordre entre fichiers ». La cause réelle est la présence d'un `.env` de développeur lu par les tests. Aucun échec ne masque une régression. En CI (pas de `.env`), le résultat attendu est donc 151/151, mais **ce résultat n'est pas observé** puisque le code des LOTS 3 à 8 n'a jamais été poussé.

**Neutralité** : TLS n'a jamais été désactivé. Aucun test ni aucun code n'a été modifié. La vérification a seulement vidé des variables d'environnement, comme dans la CI.

### 13.3 PostgreSQL réel

**Non exécuté.** Un `TEST_DATABASE_URL` existe dans le `.env` local, mais (1) la chaîne TLS est rejetée dans cet environnement et il est exclu de désactiver la validation des certificats, et (2) ces tests sont destructifs et visent un projet Supabase distant, ce qui sort du périmètre « aucune interaction externe ». RLS, transactions, concurrence (`FOR UPDATE SKIP LOCKED`) et migrations 008 à 011 restent **non vérifiés sur PostgreSQL** pour les LOTS 3 à 8. Le job CI `pg-integration-tests` existe pour cela.

---

## 14. Documentation

| Document | Correspondance avec le code | Écart |
|---|---|---|
| `LOT3_TRANSMISSION_SPECIFICATIONS.md` | Oui | — |
| `LOT4_AI_DOCUMENTARY_SPECIFICATIONS.md` | Oui | — |
| `LOT5_COMMUNICATION_SPECIFICATIONS.md` | Oui | — |
| `LOT6_MEDIA_SPECIFICATIONS.md` | Oui | — |
| `LOT7_OBSERVATORY_SPECIFICATIONS.md` | Oui | Références de lignes obsolètes (ligne 3) |
| `LOT8_INTEGRATIONS_SPECIFICATIONS.md` | Oui | Référence de ligne obsolète (ligne 3) |
| `LOT8_IMPLEMENTATION_REPORT.md`, `INTEGRATION_ARCHITECTURE.md` | Oui | — |
| `PROJECT_TECHNICAL_ARCHITECTURE.md` | Globalement | « JWT » est inexact (lignes 8 et 12) |
| `PROJECT_DATA_MODEL.md` | Oui | — |
| `PROJECT_OPEN_DECISIONS.md` | Oui | Il manque les nouvelles questions N1 à N4 (§16) |
| `LOT3` à `LOT8_IMPLEMENTATION_REPORT.md` | Oui | Cause des 14 échecs mal décrite (§13.2) |
| Texte de politique RGPD renvoyé par l'API (`routes.ts:646`) | **Non** | Il annonce l'effacement immédiat des dossiers non transmis ; le code ne supprime que les documents (§15) |

---

## 15. RGPD

### 15.1 Comportement actuel (constaté dans le code)

| Donnée | À l'effacement (`handleRgpdErasure`) | Preuve |
|---|---|---|
| `users` | Anonymisé sur place (email, nom, téléphone, `password_hash` remplacés, `token_version + 1`, `deleted_at`) ; jamais supprimé | `routes.ts:779` et `838` |
| `profiles` | Supprimé (sans transmission) ou purgé de `city` et `notes` (avec transmission) | `routes.ts:784` et `843` |
| `documents` des dossiers non transmis | Suppression logique et suppression physique des objets via l'outbox | `routes.ts:719`, outbox |
| `documents` des dossiers transmis | Conservation probatoire (`retention_until`, 5 ans par défaut) | `routes.ts:722`, `config.ts:906` |
| `cases`, `case_people`, `case_properties` | **Conservés, non anonymisés**, y compris pour les dossiers non transmis | Aucune requête `DELETE` ou `UPDATE` sur ces tables dans le gestionnaire |
| `document_analysis` (entités extraites : personnes, dates, parcelles) | **Conservé** | Aucune requête `DELETE FROM document_analysis` dans le dépôt |
| `chatbot_messages` | **Conservé** | Idem |
| `notifications` | **Conservé** ; le `ON DELETE CASCADE` ne se déclenche jamais, faute de `DELETE` sur `users` | D13 |
| `audit_logs`, `ai_usage_logs` | Conservés (traçabilité) | — |
| Export (`/users/me/rgpd-export`) | Couvre `users`, `profiles`, `consent_records`, les dossiers détaillés et `rgpd_requests` ; **ne couvre pas** notifications, journaux d'audit ni usage IA | `routes.ts:599-628` |
| Exports Observatoire | Agrégés et seuillés, sans donnée individuelle | §11 |

### 15.2 Décisions à prendre

- D13 : sort des notifications d'un compte effacé.
- D14 : durée de conservation des notifications.
- **N1 (nouveau)** : périmètre réel de l'effacement des dossiers non transmis (`cases`, `case_people`, `case_properties`, `document_analysis`, `chatbot_messages`).
- **N4 (nouveau)** : périmètre de l'export de portabilité (notifications, historiques).

### 15.3 Questions juridiques à valider

- Durée de conservation probatoire (5 ans par défaut) et texte de base légale codé en dur (`config.ts:909-910`), affiché à l'utilisateur (**N2**).
- Traitement des données de **tiers** (héritiers dans `case_people`) lors de l'effacement demandé par le titulaire du compte.
- Conservation de l'IP et de l'identifiant d'acteur dans `audit_logs` après anonymisation.

Aucune politique de conservation n'est proposée ici : ces points relèvent du produit et du juridique.

---

## 16. Décisions ouvertes

| ID | Question | État | Impact | Bloquante avant production ? |
|---|---|---|---|---|
| D1 | Preuve obligatoire pour l'accusé de réception | Ouverte (option A en place) | Force probante de la réception | Non bloquante pour le MVP |
| D2 | Troncature des gros documents pour Gemini | Ouverte | Qualité d'extraction | Non bloquante pour le MVP |
| D3 | Stockage des notifications | **Tranchée** (technique : table dédiée) | — | — |
| D4 | Fournisseur email | Ouverte | Pas d'email sortant | Non bloquante (l'in-app fonctionne), sauf exigence produit contraire |
| D5 | Fournisseur SMS et consentement | Ouverte | Pas de SMS | Future |
| D6 | Contributeurs média non-admin | Ouverte | Seul l'admin publie | Future |
| D7 | Hébergement vidéo | Ouverte | URL externe seulement | Non bloquante pour le MVP |
| D8 | Observatoire public ou restreint | Ouverte | Exposition publique de statistiques | **Bloquante avant ouverture publique** (liée à D16) |
| D9 | Historique de l'Observatoire | Ouverte | Pas de série temporelle | Future |
| D10 | Cartographie visuelle | Ouverte | Vue tabulaire seulement | Future |
| D11 | Intégrations réelles | Ouverte | Aucune intégration institutionnelle | Future |
| D12 | Usage de `tasks` | Ouverte | Table morte | Non bloquante |
| D13 | Notifications après effacement RGPD | Ouverte | Données conservées après effacement | **Bloquante** (conformité) |
| D14 | Rétention des notifications | Ouverte | Croissance illimitée | Non bloquante pour le MVP ; à décider tôt (limitation de la conservation) |
| D15 | Visibilité des rapprochements | Ouverte | Facilitateur et admin seulement | Non bloquante pour le MVP |
| D16 | Valeur du seuil de confidentialité | Ouverte (placeholder 5) | Conformité de l'exposition | **Bloquante si D8 = public** |
| N1 | Périmètre de l'effacement des dossiers non transmis | **Nouvelle, à inscrire au registre** | Données personnelles et de tiers conservées | **Bloquante** |
| N2 | Durée et base légale de conservation probatoire | **Nouvelle, à inscrire au registre** | Texte juridique non validé, affiché à l'utilisateur | **Bloquante** (validation juridique) |
| N3 | Réinitialisation du mot de passe | **Nouvelle** (fonctionnalité absente) | Un utilisateur qui oublie son mot de passe n'a aucun recours | À décider avant production (produit) |
| N4 | Périmètre de l'export de portabilité | **Nouvelle** | Export partiel | À décider (juridique) |

Aucune décision n'a été fermée par cet audit. N1 à N4 n'ont pas été ajoutées à `PROJECT_OPEN_DECISIONS.md`, ce qui aurait débordé du périmètre « rapport seul » ; leur inscription est recommandée.

---

## 17. Risques

### 17.1 Authentification et sessions (analyse demandée)

| Mécanisme | Preuve dans le code | État | Risque identifié | Action éventuelle |
|---|---|---|---|---|
| Stockage des mots de passe | `security.ts:106` Argon2id ; `verifyPasswordWithUpgrade` avec rehash transparent (ancien scrypt, paramètres) | Présent, testé | Aucun | — |
| Secret de session (`getActiveSessionSecret` vers `resolveSessionSecret`) | `config.ts:115-157` : `SESSION_SECRET` d'environnement ; au moins 32 caractères, liste de valeurs faibles, au moins 10 caractères distincts, refus des placeholders ; **erreur fatale** en production, en staging et en test s'il est absent ; repli **en dev uniquement** sur `data/.dev-session-secret` (mode 0600, `data/` dans `.gitignore`) ; mis en cache hors test ; les avertissements affichent le chemin, pas la valeur ; `SESSION_SECRET` figure dans la liste de rédaction des logs (`config.ts:970`) | Présent, testé | Rotation possible, mais secret unique sans période de grâce : une rotation invalide toutes les sessions | **ACCEPTABLE** (propriétés de sécurité correctes ; seule la rotation est sans recouvrement) |
| Signature et intégrité du jeton | `security.ts:154-201` : HMAC-SHA256 sur `base64url(payload)`, algorithme fixé côté serveur et non négociable, contrôle de longueur puis `timingSafeEqual` | Présent, testé | Aucun | — |
| Expiration | `exp` = 7 jours, vérifié à chaque requête | Présent | Jeton à durée fixe, sans rafraîchissement ni renouvellement glissant | Choix produit |
| Validation des champs et jeton malformé | `id` et `role` obligatoires, `JSON.parse` dans un `try`, nombre de segments exactement 2, tout échec renvoie `null` | Présent, testé | Aucun | — |
| Cohérence jeton et base | `resolveVerifiedUserFromRequest` relit `users` à chaque requête : rôle, email et nom **pris en base**, pas dans le jeton ; rôle inconnu refusé | Présent, testé | Aucun | — |
| `token_version` | Comparé strictement ; incrémenté à la déconnexion (`routes.ts:407`), au changement de mot de passe (`:565`), à la désactivation (`:3142`), à l'anonymisation et à l'effacement (`:779`, `:838`) | Présent, testé | La déconnexion révoque **toutes** les sessions de l'utilisateur, pas seulement celle en cours | Choix de conception |
| `deleted_at` et `disabled_at` | Refusés dans `resolveVerifiedUserFromRequest` et à la connexion | Présent, testé | Aucun | — |
| Changement de rôle | Aucun endpoint ne modifie `users.role` | Sans objet | — | — |
| Réinitialisation du mot de passe | **Non trouvée** | Absent | Fonctionnel (N3) | Décision produit |
| Verrouillage | 5 échecs donnent 15 min de verrou (`security.ts:281-310`), vérifié **avant** le contrôle du mot de passe, remis à zéro en cas de succès | Présent, testé | (a) Compteur en lecture-puis-écriture non atomique : des tentatives parallèles peuvent dépasser 5 dans la fenêtre (borné par la limite de 20/min) ; (b) verrouillage ciblé possible d'un compte tiers (compromis classique) | Incrément atomique `failed_login_count = failed_login_count + 1` |
| Énumération de comptes | Réponses différentes : 401 (inconnu ou mauvais mot de passe), 403 (désactivé), 429 (verrouillé), 409 (inscription d'un email existant) ; pas de calcul Argon2 factice pour un email inconnu (écart de temps de réponse) | Présent | Divulgation de l'existence d'un compte | Gravité faible ; réponses uniformisées si jugé nécessaire |
| Stockage du jeton côté client | `localStorage` (`src/api/client.ts:23-34`) | Présent | Exposé en cas de XSS ; atténué par la CSP `script-src 'self'` en production et l'absence de `dangerouslySetInnerHTML` | Gravité faible |

**Conclusion sur la session** : le mécanisme propriétaire fournit effectivement les propriétés attendues (intégrité, expiration, révocation, autorité de la base). **Aucune vulnérabilité confirmée sur ce mécanisme.**

### 17.2 Matrice de risques

| Risque | Catégorie | Gravité | Probabilité | Impact | Preuve | Action |
|---|---|---|---|---|---|---|
| Effacement RGPD incomplet par rapport au texte annoncé | RGPD et juridique | **Haute** | Certaine à chaque effacement | Non-conformité (art. 17), données de tiers conservées | §15.1 | Décision N1, puis correctif |
| Base légale et durée de conservation non validées | Juridique | Haute | Certaine | Information erronée donnée à l'utilisateur | `config.ts:906-910` | Validation juridique (N2) |
| Code des LOTS 3-8 non passé en CI ni sur PG réel | Infrastructure et PostgreSQL | Haute | — | Comportement PG inconnu (migrations 008-011, transactions) | §13.3, git | Commit, CI, job `pg-integration-tests` |
| Observatoire public avec seuil non validé | Données et RGPD | Moyenne | Moyenne | Ré-identification sur petits effectifs | D8, D16 | Décision produit et juridique |
| Concurrence sur les transitions de transmission | Fonctionnel et données | Moyenne | Faible (actions humaines) | État ou historique incohérents, y compris sur `VENTE RÉALISÉE` | `routes.ts:2342`, `:2477`, `:2521` | Garde `AND status = ?` |
| Verrouillage non atomique | Sécurité | Faible | Faible | Quelques tentatives de plus | `security.ts:294` | Incrément atomique |
| Énumération de comptes | Sécurité | Faible | Moyenne | Divulgation d'existence | `routes.ts:241-276`, `:182` | Uniformiser si nécessaire |
| Jeton en `localStorage` | Sécurité | Faible | Faible (CSP stricte en prod) | Vol de session en cas de XSS | `client.ts` | Accepter ou passer en cookie httpOnly |
| Tests non hermétiques (lecture du `.env`) | Exploitation | Faible | Certaine en local | Faux échecs, diagnostics erronés | §13.2 | Forcer SQLite et neutraliser l'environnement dans les tests |
| Pas de réinitialisation du mot de passe | UX et exploitation | Moyenne | Certaine | Comptes irrécupérables | §17.1 | Décision produit (N3) |
| Notifications sans rétention | RGPD et performance | Faible | Certaine à terme | Croissance illimitée | D14 | Décision |
| Listes non paginées (`/cases`, console partenaires), export RGPD en N+1 | Performance | Faible | Faible au volume MVP | Latence à grande échelle | `repository.ts:62`, `routes.ts:3251`, `:609` | Optimisation future |
| Bundle client de 612 ko | Performance et UX | Faible | Certaine | Chargement initial | Build | Découpage futur |
| `routes.ts` monolithique | Maintenance | Faible | — | Coût d'évolution | ~3400 lignes | Dette future |
| IA | IA | Faible | Faible | — | §8 : isolée, aucune décision irréversible | — |
| Intégrations | Intégration | Faible | — | — | §12 : aucune intégration fictive | — |

**Sécurité, totaux** : Critique 0 · Haute 0 · Moyenne 1 (concurrence des transitions) · Faible 4 (verrouillage, énumération, `localStorage`, herméticité des tests).

### 17.3 Dette technique

`routes.ts` monolithique ; table `tasks` morte ; `analytics_events` jamais lue ; alias `getObservatoireStats` déprécié ; trois abstractions préparées sans implémentation (volontaire) ; tests dépendants du `.env` ; documentation à corriger (JWT, références de lignes, cause des échecs).

---

## 18. Conditions avant production

### BLOQUANT AVANT PRODUCTION

1. **RGPD — effacement (N1, D13)** : faire décider le périmètre de l'effacement (dossiers non transmis, personnes du dossier, extractions IA, messages, notifications), puis aligner le code **ou** le texte affiché à l'utilisateur. Aujourd'hui, les deux divergent.
2. **Juridique — conservation probatoire (N2)** : faire valider la durée et le texte de base légale.
3. **Validation de l'intégration** : commiter le travail des LOTS 3 à 8, le faire passer par la CI complète, **y compris** le job `pg-integration-tests` sur `lrp-test` (migrations 008-011, RLS, transactions, concurrence sur PostgreSQL réel).
4. **Observatoire (D8, D16)** : trancher l'exposition publique et valider la valeur du seuil, ou restreindre l'endpoint avant toute ouverture publique.

### À TRAITER AVANT PRODUCTION

5. Garde de concurrence sur `PATCH /transmissions/:id/status` (`AND status = ?` et 409).
6. Décision sur la réinitialisation du mot de passe (N3).
7. Incrément atomique du compteur d'échecs de connexion.
8. Herméticité des tests : `storage-outbox.test.ts` doit imposer SQLite, et `lot0` test 19 doit neutraliser `EXPECTED_TEST_SUPABASE_REF`.
9. Inscrire N1 à N4 dans `PROJECT_OPEN_DECISIONS.md` ; corriger « JWT », les références de lignes et la description des 14 échecs.

### FUTUR / NON BLOQUANT

D1, D2, D4 (sauf exigence produit), D5, D6, D7, D9, D10, D11, D12, D14, D15 ; pagination ; découpage du bundle ; découpage de `routes.ts` ; uniformisation des réponses de connexion ; cookie httpOnly.

---

## 19. Verdict

**NOT READY**

**Justification** : la règle retenue est « NOT READY si un ou plusieurs risques bloquants existent ». Quatre conditions bloquantes sont démontrées par le dépôt :

- un écart RGPD constaté dans le code entre l'effacement annoncé et l'effacement réel ;
- une base légale non validée, affichée à l'utilisateur ;
- un code jamais validé en CI ni sur PostgreSQL réel ;
- une exposition publique dont le seuil de confidentialité n'est pas validé.

Ce verdict ne porte **pas** sur la qualité de la sécurité applicative : aucune vulnérabilité critique ou haute n'a été confirmée, et le socle d'authentification, d'autorisation, de RLS, d'IA et d'audit est conforme. Les points 1, 2 et 4 relèvent de décisions produit et juridiques que cet audit n'a pas le droit de trancher. Le point 3 est une étape de processus. Une fois ces quatre points levés, la plateforme relèverait de **READY WITH CONDITIONS** (conditions 5 à 9).

---

## 20. Prochaine étape

1. **Décision utilisateur** : autoriser le commit du travail des LOTS 3 à 8 (stratégie : un commit par lot recommandé) et l'exécution de la CI, y compris le job PostgreSQL réel.
2. **Décisions produit et juridique** en parallèle : N1 et D13 (effacement), N2 (conservation), D8 et D16 (Observatoire), N3 (réinitialisation du mot de passe).
3. **Correctifs locaux ciblés** une fois autorisés : 5, 7 et 8 (moins d'une journée, sans changement de règle métier).
4. Nouvel audit court, limité aux points bloquants, après ces étapes.

---

## LIMITES DE L'AUDIT

| Non vérifié | Raison |
|---|---|
| Tests PostgreSQL réels (`pg-migrations.test.ts`, job CI 2) : RLS, migrations 008-011, transactions, `FOR UPDATE SKIP LOCKED`, concurrence | Chaîne TLS rejetée dans cet environnement (désactivation exclue) ; cible distante et tests destructifs hors périmètre |
| Exécution de la CI GitHub sur le code des LOTS 3-8 | Code non poussé (interdiction de push) |
| Privilèges effectifs du rôle applicatif en production (propriétaire des tables, `BYPASSRLS`) | Nécessite un accès à la base de production |
| ClamAV réel, S3 réel, Gemini réel | Services externes ; tests `clamav-integration`, `s3-integration` et `e2e-infra` non exécutés |
| Configuration effective de production et staging (secrets, CSP effective, proxy) | Infrastructure non accessible |
| Comportement navigateur de l'interface (XSS réel, ergonomie) | Revue statique seulement, aucune exécution dans un navigateur |
| Conformité juridique (RGPD, conservation probatoire, données de tiers) | Relève d'un juriste ; l'audit constate les comportements, il ne les qualifie pas juridiquement |
| Charge et performance réelles | Aucun test de charge ; la revue de performance est statique |
