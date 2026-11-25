# Modèle de données — LA ROUTE DU PATRIMOINE

**Dépôt de référence** : `cyclesdart/Maitre-Jean-Marie`
**Base de cet état des lieux** : schéma réel (`migrations/pg/001` à `008`), tel qu'exécuté en PostgreSQL/SQLite. Mis à jour après l'implémentation du socle LOT 5 (voir `LOT5_IMPLEMENTATION_REPORT.md`).
**Statut des informations** : sauf mention contraire, chaque table et colonne listée ci-dessous est **confirmée par le code** (migration existante). Les tables/colonnes proposées pour les lots non construits sont explicitement marquées **[PROPOSITION TECHNIQUE]**.

Ce document est la référence commune pour `PROJECT_TECHNICAL_ARCHITECTURE.md` et les spécifications LOT3 à LOT8. Il ne doit pas être dupliqué ailleurs — les lots renvoient ici plutôt que de redéfinir les tables.

---

## 1. Tables existantes (migrations 001–011)

### 1.1 Identité & organisations
| Table | Clé | Champs notables | Origine |
|---|---|---|---|
| `users` | `id` | `role` (`user`\|`facilitator`\|`admin`\|`professional`), `token_version`, `failed_login_count`, `locked_until`, `disabled_at`, `disabled_reason`, `deleted_at`, `anonymized_at`, `retention_until` | 001 + 002 + 003 |
| `profiles` | `user_id` (FK `users`) | `preferred_territory`, `city`, `notes` | 001 |
| `organizations` | `id` | `org_type`, `territory`, `siret`, `status` | 001 |
| `facilitators` | `id` | `user_id` (FK), `active`, `restricted_scope` | 001 + 003 |
| `professional_accounts` | `id` | `user_id` (FK), `organization_id` (FK), `access_active`, `extension_status` | 001 + 003 |
| `case_assignments` | `id` | `case_id`, `assignee_user_id`, `organization_id`, `actor_role` (`facilitator`\|`professional`), `scope_status` (`ACTIVE`\|...), `granted_by` | 003 |

### 1.2 Dossiers
| Table | Clé | Champs notables | Origine |
|---|---|---|---|
| `case_types` | `code` | `label`, `description`, `active` | 001 |
| `cases` | `id` | `reference`, `owner_user_id`, `case_type` (FK `case_types`), `territory`, `commune`, `workflow_stage`, `completeness_score`, `missing_count`, `exception_count`, `human_validated_count`, `is_blocked`, `blocked_reason` | 001 |
| `case_people` | `id` | `case_id` (FK), `full_name`, `role_in_case`, `share_percent`, `identity_verified` | 001 |
| `case_properties` | `id` | `case_id` (FK), `cadastral_ref`, `territory`, `commune`, `estimated_value_eur` | 001 |

### 1.3 Documents & IA documentaire
| Table | Clé | Champs notables | Origine |
|---|---|---|---|
| `document_requirements` | `id`, unique composite `(id, case_id)` | `case_id` (FK), `code`, `status` (`MISSING`→`HUMAN_VALIDATED`), `linked_document_id` | 001 + 003 |
| `documents` | `id`, unique composite `(id, case_id)` | `case_id`, `requirement_id`, `storage_backend`, `storage_key`, `sha256_hash`, `encryption_alg/key_id/iv/auth_tag`, `scan_engine`, `scan_result`, `antivirus_status`, `validation_state`, `retention_until`, `deleted_at` | 001 + 002 |
| `document_versions` | `id` | `document_id` (FK), `version_number`, `storage_key`, `sha256_hash` | 001 + 002 |
| `document_analysis` | `id` | `document_id` (FK), `proposed_doc_type`, `confidence`, `extracted_*` (JSON texte), `has_exception`, `exception_reason`, `prompt_injection_detected` | 001 |
| `document_cross_references` | `id`, unique `(case_id, field_type, cluster_key)` | `case_id` (FK), `field_type` (`PERSON`\|`DATE`\|`ADDRESS`\|`REFERENCE`\|`PARCEL`), `finding_type` (`CONCORDANCE`\|`DIVERGENCE`\|`ABSENCE`\|`AMBIGUOUS`\|`UNVERIFIED`), `review_status` (`DETECTE`\|`A_VERIFIER`\|`CONFIRME`\|`REJETE`\|`RESOLU`), `cluster_key`, `values_json` (provenance complète), `summary`, `reviewed_by/at/note`, `analysis_run_id` — journal **recalculé à chaque exécution** pour les lignes encore `DETECTE` seulement ; toute ligne déjà revue par un humain est préservée (`ON CONFLICT DO NOTHING`). `values_json` n'est **pas** contraint par FK au niveau SQL (voir §2) : les id de documents qu'il contient sont garantis scopés au `case_id` par le code générateur (`server/documentReconciliation.ts`), jamais par l'utilisateur. | 010 |

### 1.4 Validation, transmission, vente
| Table | Clé | Champs notables | Origine |
|---|---|---|---|
| `tasks` | `id` | `case_id`, `assigned_role`, `status`, `due_at` | 001 (table existante, **non branchée à une route** — cf. §4) |
| `validations` | `id`, FK composite vers `(documents.id, case_id)` | `case_id`, `document_id`, `actor_type`, `decision` | 001 + 003 |
| `transmissions` | `id`, FK composite vers `(cases.id, case_id)` | `case_id`, `recipient_name/type/email`, `status` (`TransmissionStatus`), `sale_proof_type/reference/document_id`, `sale_validation_state`, `sale_declared_at/by`, `sale_validated_at/by`, `sale_external_verification_status/note`, `package_json` | 001 + 002 + 005 |
| `transmission_attempts` | `id` | `case_id`, `actor_user_id`, `allowed`, `rejection_reasons_json`, `completeness_score` | 002 |
| `sale_proof_history` | `id` | `transmission_id` (FK), `stage` (`DECLARED`\|`JUSTIFIED`\|`VALIDATED`\|`REJECTED`), `actor_user_id/name`, `proof_type/reference/document_id` | 002 |
| `transmission_status_history` | `id` | `transmission_id` (FK), `from_status`/`to_status`, `outcome` (`APPLIED`\|`REJECTED`), `actor_user_id/name/role`, `reason`, `is_receipt_acknowledgement`, `receipt_note`, `notification_event_type` — journal append-only, **jamais dédoublonné** (chaque tentative, acceptée ou rejetée, est une ligne distincte) | 009 |

### 1.4-bis Notifications internes (LOT 5 socle)
| Table | Clé | Champs notables | Origine |
|---|---|---|---|
| `notifications` | `id` | `user_id` (FK `users`, destinataire exclusif), `category` (`TRANSMISSION`\|`SALE_PROOF`\|`SYSTEM`), `event_type`, `title`, `body`, `case_id` (FK `cases`, nullable), `reference_type`/`reference_id`, `dedup_key`, `read_at` | 008 |

Pas de table `notification_preferences` : un seul canal (in-app) existe aujourd'hui, donc il n'y a aucune préférence à stocker (cf. §4, décision D3 tranchée). Unicité partielle `(user_id, dedup_key) WHERE dedup_key IS NOT NULL` : une notification est l'unité de dédoublonnage, pas un "fil" ; rejouer le même événement métier pour le même destinataire est un no-op silencieux côté `createNotification()` (`server/notifications.ts`), jamais une erreur.

### 1.5 Chat / IA conversationnelle
| Table | Clé | Champs notables | Origine |
|---|---|---|---|
| `chatbot_conversations` | `id` | `user_id`, `case_id` | 001 |
| `chatbot_messages` | `id` | `conversation_id` (FK), `case_id`, `sender_role`, `is_reminder`, `sources_json` | 001 |

### 1.6 Média — workflow éditorial (LOT 6)
| Table | Clé | Champs notables | Origine |
|---|---|---|---|
| `media_articles` | `id` | `slug`, `category`, `territory_focus`, `seo_keywords`, `published_at` (NOT NULL — placeholder tant que jamais publié, exposé par l'API uniquement si `status` ∈ {`PUBLIÉ`,`ARCHIVÉ`}), **+011** : `status` (`BROUILLON`\|`EN_REVUE`\|`VALIDÉ`\|`PUBLIÉ`\|`ARCHIVÉ`, défaut `PUBLIÉ` pour le backfill des lignes existantes), `author_user_id` (FK `users`), `source_note`, `credit`, `license_note` (droits distincts, jamais fusionnés), `created_at`, `updated_at`, `unpublished_at`, `validated_by`, `validated_at` | 001 + 011 |
| `media_videos` | `id` | `series`, `duration_label`, `chapters_json`, `transcript`, **+011** : mêmes colonnes de workflow/provenance que `media_articles`, plus `source_type` (`EXTERNAL_URL`\|`INTERNAL_STORAGE`, abstraction du choix d'hébergement non tranché — D7), `video_url`, `storage_backend`/`storage_key` (non utilisés tant qu'aucun fournisseur de stockage n'est décidé), `related_article_id` (FK `media_articles`, nullable — association/désassociation) | 001 + 011 |
| `media_editorial_history` | `id` | `content_type` (`ARTICLE`\|`VIDEO`), `content_id` (polymorphe, même convention que `audit_logs.resource_type/resource_id` — pas de FK composite, car `content_id` cible l'une ou l'autre des deux tables selon `content_type`), `from_status`/`to_status`, `outcome` (`APPLIED`\|`REJECTED`), `actor_user_id/name/role`, `note` — journal append-only, **jamais dédoublonné**, même discipline que `transmission_status_history` | 011 |

### 1.7 Observatoire / analytique
| Table | Clé | Champs notables | Origine |
|---|---|---|---|
| `analytics_events` | `id` | `event_type`, `actor_user_id`, `case_id`, `metadata_json` | 001 — **correction 2026-11-24** : effectivement alimentée (`CASE_CREATED` dans `createCaseFromDiagnostic()`, `DOCUMENT_UPLOADED` dans `POST /documents/upload`), contrairement à une affirmation précédente erronée de ce document. Non consommée en lecture par `getObservatoireStats()` (LOT 7), qui agrège directement `cases`/`documents`/`document_requirements`. |

### 1.8 Finance / partenariats internes
| Table | Clé | Champs notables | Origine |
|---|---|---|---|
| `partnerships` | `id` | `partner_name`, `partner_type`, `territory`, `status`, `agreement_note` | 001 |
| `remuneration_config` | `id` | `m432hz_percent`, `facilitator_percent`, `legal_validation_status`, `legal_disclaimer` | 001 |
| `financial_events` | `id` | `case_id`, `partner_id`, `status` (`POTENTIEL`\|`RÉALISÉ`\|`ANNULÉ`), `gross_amount_eur` | 001 |
| `revenue_allocations` | `id` | `financial_event_id` (FK), `recipient_entity` (`M432Hz`\|`MAÎTRE JEAN-MARIE`), `share_percent`, `amount_eur` | 001 |

### 1.9 Conformité, sécurité, infrastructure
| Table | Clé | Champs notables | Origine |
|---|---|---|---|
| `consent_records` | `id` | `user_id` (FK), `purpose`, `granted`, `policy_version` | 001 |
| `rgpd_requests` | `id` | `user_id` (FK), `request_type` (`ACCESS`\|`EXPORT`\|`RECTIFICATION`\|`ERASURE`), `status` (`COMPLETED`\|`PARTIAL_LEGAL_HOLD`\|`REJECTED`), `legal_hold_reason` | 002 |
| `audit_logs` | `id` | `actor_user_id/role`, `action`, `resource_type/id`, `ip_address`, `details_json` | 001 |
| `ai_usage_logs` | `id` | `user_id`, `ip_hash`, `case_id`, `endpoint`, `model`, `*_tokens`, `estimated_cost_eur`, `status` (`ALLOWED`\|`QUOTA_EXCEEDED`\|`ERROR`) | 002 |
| `orphan_file_candidates` | `id` | `storage_backend/key`, `grace_until`, `status` (`PENDING`\|`RESTORED`\|`DELETED`) | 002 |
| `rate_limit_buckets` | — | fenêtre glissante/fixe distribuée (SQLite + PG) | 005 |
| `storage_operations` | `id` | outbox de stockage (upload/delete physiques), cf. `docs/security/STORAGE_OUTBOX_OPERATIONS.md` | 006 |

**RLS** : les 39 tables ci-dessus (+ `schema_migrations`) ont `ENABLE ROW LEVEL SECURITY` sans policy permissive pour `anon`/`authenticated` (migration 004, durcie en 007, étendue à `notifications` en 008, à `transmission_status_history` en 009, à `document_cross_references` en 010 et à `media_editorial_history` en 011). L'application ne se connecte jamais en `service_role` ; elle utilise le rôle `postgres` du pooler Supabase, qui bypass RLS comme tout rôle de connexion backend légitime. Voir `docs/security/SUPABASE_PRIVILEGES_AUDIT.md`.

---

## 2. Intégrité référentielle cross-dossier

Contrainte déjà en place (migration 003, voir `SECURITY_REMEDIATION_REPORT.md` Lot S2-BIS) : un document, une validation, une transmission ou une preuve de vente ne peuvent **jamais** référencer un `case_id` différent de celui de l'exigence/dossier parent. Appliqué par :
- Clés étrangères composites PostgreSQL `(id, case_id)` sur `document_requirements` et `documents`.
- Triggers `BEFORE INSERT/UPDATE` équivalents en SQLite.
- Vérification applicative dans `server/routes.ts` avant toute mutation (`WHERE id = ? AND case_id = ?`, `rowCount` contrôlé).

**Toute nouvelle table créée pour les lots 3 à 8 qui référence un `case_id` doit respecter la même discipline** (FK composite PG + trigger SQLite + requête applicative scoping par `case_id`), pour ne pas réintroduire une fuite inter-dossier.

---

## 3. Tables non branchées à une route applicative (constat factuel)

| Table | Constat |
|---|---|
| `tasks` | Créée (001) mais aucune route `/tasks*` ni logique serveur ne lit/écrit cette table. Candidate naturelle pour LOT 3 (plan de tâches de transmission) ou LOT 5 (rappels), à condition de **décider** laquelle avant de l'utiliser (cf. `PROJECT_OPEN_DECISIONS.md`), pour éviter deux lots qui se disputent la même table avec des sémantiques différentes. |
| `analytics_events` | **Correction** : alimentée par `CASE_CREATED`/`DOCUMENT_UPLOADED`, mais non lue — `getObservatoireStats()` (LOT 7) agrège directement `cases`/`documents`/`document_requirements` sans passer par cette table. |

---

## 4. Tables proposées par lot **[PROPOSITION TECHNIQUE — à valider avant migration]**

Le détail (colonnes, contraintes, migration envisagée) est dans le document du lot correspondant. Résumé :

| Lot | Tables proposées | Réutilise |
|---|---|---|
| LOT 3 — Transmission | aucune nouvelle table obligatoire ; extension de `transmissions`/`sale_proof_history`/`transmission_attempts` existantes + réutilisation de `tasks` si la décision est prise en ce sens | `transmissions`, `sale_proof_history`, `transmission_attempts`, `tasks` |
| LOT 4 — IA documentaire | **Implémenté** : `document_cross_references` (migration 010, cf. §1.3). | `document_analysis`, `documents` |
| LOT 5 — Communication | **Implémenté** : `notifications` (migration 008, cf. §1.4-bis). Pas de `notification_preferences` tant qu'il n'existe qu'un seul canal. | `users`, `cases` |
| LOT 6 — Média | **Implémenté** : `media_articles`/`media_videos` étendues + `media_editorial_history` (migration 011, cf. §1.6). | `media_articles`, `media_videos` |
| LOT 7 — Observatoire | **Implémenté, sans nouvelle table** : requêtes agrégées supplémentaires (`server/observatory.ts`) sur l'existant, seuil de confidentialité configurable (pas une colonne — `OBSERVATORY_MIN_GROUP_SIZE`, `server/config.ts`). | `cases`, `documents`, `transmissions` |
| LOT 8 — Extensions | **Implémenté, sans nouvelle table** : registre de connecteurs en mémoire (`server/integrations.ts`), pas `integration_connectors`/`integration_events` — aucune intégration externe réelle n'est confirmée (D11), donc aucune table de persistance n'était justifiée (cf. `LOT8_INTEGRATIONS_SPECIFICATIONS.md` §3). Un seul connecteur réel enregistré, `gemini-ai`, qui réutilise la configuration déjà existante du LOT 4. | aucune (registre en mémoire) |

Les autres tables listées ci-dessus ne sont pas créées par cette mission de cadrage : elles restent proposées pour discussion, pas pour exécution immédiate. Seule `notifications` (LOT 5) a été implémentée, dans une mission distincte — voir `LOT5_IMPLEMENTATION_REPORT.md`.

**Point factuel nouveau (RGPD, non résolu par cette implémentation)** : `handleRgpdErasure()` (`server/routes.ts`) anonymise la ligne `users` en place mais ne supprime jamais la ligne (pas de `DELETE FROM users`), donc `notifications.user_id REFERENCES users(id) ON DELETE CASCADE` ne se déclenche jamais lors d'une érasure RGPD. Les notifications d'un utilisateur anonymisé (titres/corps pouvant mentionner la référence du dossier) restent donc en base après anonymisation. Ce point est ajouté à `PROJECT_OPEN_DECISIONS.md` (D13) — il n'a pas été tranché ni codé ici, conformément au périmètre de cette mission (ne jamais modifier le workflow RGPD du LOT 3/S5 sans décision explicite).
