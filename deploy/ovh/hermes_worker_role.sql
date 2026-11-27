-- Rôle PostgreSQL LIMITÉ du worker Hermes (VPS OVH).
-- À exécuter en tant que `postgres`, d'abord sur le projet `lrp-test` (test), puis en production.
-- STATUT : NON TESTÉ sur Supabase. Prérequis : le test de création d'un rôle BYPASSRLS doit réussir.
--
-- Pourquoi BYPASSRLS : toutes les tables ont le RLS activé SANS politique (les tests exigent zéro
-- politique dans le schéma public). Sans BYPASSRLS, ce rôle ne verrait aucune ligne. Le contournement
-- du RLS ne donne aucun droit en soi : seuls les GRANT ci-dessous s'appliquent.
--
-- Ce que le worker fait (vérifié dans le code, scripts/run-hermes.ts et server/hermes/) :
--   lit    : cases, document_requirements, documents, document_analysis, case_people,
--            case_properties, chatbot_messages, transmissions, users (3 colonnes), schema_migrations
--   écrit  : hermes_actions (INSERT), hermes_settings (verrous par dossier), audit_logs (INSERT)
--   jamais : modifier un dossier, une pièce, un statut ; lire les mots de passe ; supprimer des données
--
-- MOT DE PASSE : ne jamais l'écrire dans ce fichier ni le laisser dans l'historique de l'éditeur SQL.
-- 1) générer :  openssl rand -base64 32 | tr -d '/+=' | cut -c1-40
-- 2) remplacer REPLACE_WITH_GENERATED_PASSWORD dans l'éditeur uniquement, exécuter, puis SUPPRIMER
--    la requête de l'historique de l'éditeur SQL.

-- ---------------------------------------------------------------------------------------
-- 1. Le rôle
-- ---------------------------------------------------------------------------------------
CREATE ROLE hermes_worker
  LOGIN
  BYPASSRLS
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT
  CONNECTION LIMIT 5
  PASSWORD 'REPLACE_WITH_GENERATED_PASSWORD';

-- Garde-fous de session : requêtes longues et transactions oubliées coupées côté serveur.
ALTER ROLE hermes_worker SET statement_timeout = '30s';
ALTER ROLE hermes_worker SET idle_in_transaction_session_timeout = '30s';

-- ---------------------------------------------------------------------------------------
-- 2. Remise à zéro défensive, puis droits minimaux
-- ---------------------------------------------------------------------------------------
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM hermes_worker;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM hermes_worker;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM hermes_worker;

GRANT USAGE ON SCHEMA public TO hermes_worker;

-- Lecture MINIMALE (décision D17, server/hermes/minimalRead.ts) : uniquement les colonnes dont les outils
-- ont besoin. Jamais le texte OCR, les noms, les messages des héritiers, les noms de fichiers, les
-- destinataires de transmission, ni les notes libres. La liste est identique à HERMES_READ_COLUMNS (un test
-- le vérifie). Aucun droit de lecture sur public.users : le worker n'a pas besoin du propriétaire du dossier.
GRANT SELECT (id, case_type, territory, has_real_estate, workflow_stage, completeness_score, exception_count, is_blocked, created_at, updated_at) ON public.cases TO hermes_worker;
GRANT SELECT (id, case_id, code, title, category, required, status) ON public.document_requirements TO hermes_worker;
GRANT SELECT (id, case_id, requirement_id, validation_state, antivirus_status, uploaded_at, validated_at, deleted_at) ON public.documents TO hermes_worker;
GRANT SELECT (id, document_id, proposed_doc_type, prompt_injection_detected, created_at) ON public.document_analysis TO hermes_worker;
GRANT SELECT (id, case_id, role_in_case, identity_verified) ON public.case_people TO hermes_worker;
GRANT SELECT (id, case_id) ON public.case_properties TO hermes_worker;
GRANT SELECT (id, case_id, is_reminder, created_at) ON public.chatbot_messages TO hermes_worker;
GRANT SELECT (id, case_id, status, created_at) ON public.transmissions TO hermes_worker;
GRANT SELECT ON public.schema_migrations     TO hermes_worker;

-- Suivi immobilier (migration 015) : lecture seule des trois tables.
GRANT SELECT ON public.property_diagnostics  TO hermes_worker;
GRANT SELECT ON public.sale_conditions       TO hermes_worker;
GRANT SELECT ON public.sale_milestones       TO hermes_worker;

-- Chronologie (get_case_timeline) : colonnes de dates et de statuts seulement, jamais actor_name,
-- reason ni receipt_note (texte libre).
GRANT SELECT (transmission_id, to_status, outcome, created_at) ON public.transmission_status_history TO hermes_worker;

-- Écriture : uniquement la file de propositions, les verrous et l'audit.
GRANT SELECT, INSERT                  ON public.hermes_actions  TO hermes_worker;
GRANT SELECT, INSERT, UPDATE, DELETE  ON public.hermes_settings TO hermes_worker;
GRANT INSERT                          ON public.audit_logs      TO hermes_worker;

-- ---------------------------------------------------------------------------------------
-- 3. Vérifications (lecture seule). Attendu : une colonne « ok » = true sur chaque ligne.
-- ---------------------------------------------------------------------------------------
SELECT 'role: pas superuser, BYPASSRLS' AS check,
       (NOT rolsuper AND rolbypassrls AND NOT rolcreaterole AND NOT rolcreatedb) AS ok
  FROM pg_roles WHERE rolname = 'hermes_worker'
UNION ALL SELECT 'lit cases',               has_table_privilege('hermes_worker', 'public.cases', 'SELECT')
UNION ALL SELECT 'lit documents',           has_table_privilege('hermes_worker', 'public.documents', 'SELECT')
UNION ALL SELECT 'insère hermes_actions',   has_table_privilege('hermes_worker', 'public.hermes_actions', 'INSERT')
UNION ALL SELECT 'insère audit_logs',       has_table_privilege('hermes_worker', 'public.audit_logs', 'INSERT')
UNION ALL SELECT 'lit property_diagnostics',  has_table_privilege('hermes_worker', 'public.property_diagnostics', 'SELECT')
UNION ALL SELECT 'lit sale_conditions',       has_table_privilege('hermes_worker', 'public.sale_conditions', 'SELECT')
UNION ALL SELECT 'lit sale_milestones',       has_table_privilege('hermes_worker', 'public.sale_milestones', 'SELECT')
UNION ALL SELECT 'lit transmission_status_history.to_status', has_column_privilege('hermes_worker', 'public.transmission_status_history', 'to_status', 'SELECT')
UNION ALL SELECT 'NE lit PAS transmission_status_history.actor_name', NOT has_column_privilege('hermes_worker', 'public.transmission_status_history', 'actor_name', 'SELECT')
UNION ALL SELECT 'NE modifie PAS property_diagnostics', NOT has_table_privilege('hermes_worker', 'public.property_diagnostics', 'UPDATE')
UNION ALL SELECT 'NE lit AUCUNE colonne de users', NOT (has_column_privilege('hermes_worker', 'public.users', 'full_name', 'SELECT') OR has_column_privilege('hermes_worker', 'public.users', 'email', 'SELECT') OR has_column_privilege('hermes_worker', 'public.users', 'password_hash', 'SELECT'))
UNION ALL SELECT 'lit documents.validation_state', has_column_privilege('hermes_worker', 'public.documents', 'validation_state', 'SELECT')
UNION ALL SELECT 'lit document_analysis.proposed_doc_type', has_column_privilege('hermes_worker', 'public.document_analysis', 'proposed_doc_type', 'SELECT')
UNION ALL SELECT 'NE lit PAS document_analysis.ocr_text', NOT has_column_privilege('hermes_worker', 'public.document_analysis', 'ocr_text', 'SELECT')
UNION ALL SELECT 'NE lit PAS document_analysis.summary', NOT has_column_privilege('hermes_worker', 'public.document_analysis', 'summary', 'SELECT')
UNION ALL SELECT 'NE lit PAS documents.file_name', NOT has_column_privilege('hermes_worker', 'public.documents', 'file_name', 'SELECT')
UNION ALL SELECT 'NE lit PAS case_people.full_name', NOT has_column_privilege('hermes_worker', 'public.case_people', 'full_name', 'SELECT')
UNION ALL SELECT 'NE lit PAS case_properties.cadastral_ref', NOT has_column_privilege('hermes_worker', 'public.case_properties', 'cadastral_ref', 'SELECT')
UNION ALL SELECT 'NE lit PAS chatbot_messages.body', NOT has_column_privilege('hermes_worker', 'public.chatbot_messages', 'body', 'SELECT')
UNION ALL SELECT 'NE lit PAS transmissions.recipient_name', NOT has_column_privilege('hermes_worker', 'public.transmissions', 'recipient_name', 'SELECT')
UNION ALL SELECT 'NE lit PAS cases.title', NOT has_column_privilege('hermes_worker', 'public.cases', 'title', 'SELECT')
UNION ALL SELECT 'NE lit PAS cases.facilitator_notes', NOT has_column_privilege('hermes_worker', 'public.cases', 'facilitator_notes', 'SELECT')
UNION ALL SELECT 'NE lit PAS document_requirements.facilitator_note', NOT has_column_privilege('hermes_worker', 'public.document_requirements', 'facilitator_note', 'SELECT')
UNION ALL SELECT 'NE modifie PAS cases',    NOT has_table_privilege('hermes_worker', 'public.cases', 'UPDATE')
UNION ALL SELECT 'NE modifie PAS documents',NOT has_table_privilege('hermes_worker', 'public.documents', 'UPDATE')
UNION ALL SELECT 'NE supprime PAS cases',   NOT has_table_privilege('hermes_worker', 'public.cases', 'DELETE')
UNION ALL SELECT 'NE modifie PAS hermes_actions (décision humaine)', NOT has_table_privilege('hermes_worker', 'public.hermes_actions', 'UPDATE')
UNION ALL SELECT 'NE lit PAS audit_logs',   NOT has_table_privilege('hermes_worker', 'public.audit_logs', 'SELECT')
UNION ALL SELECT 'NE touche PAS rgpd_requests', NOT has_table_privilege('hermes_worker', 'public.rgpd_requests', 'SELECT')
UNION ALL SELECT 'NE touche PAS financial_events', NOT has_table_privilege('hermes_worker', 'public.financial_events', 'SELECT');

-- ---------------------------------------------------------------------------------------
-- Retrait complet du rôle (rollback) :
--   REASSIGN OWNED BY hermes_worker TO postgres;  -- sans effet ici : le rôle ne possède rien
--   DROP OWNED BY hermes_worker;
--   DROP ROLE hermes_worker;
-- ---------------------------------------------------------------------------------------
