-- Passage du rôle `hermes_worker` EXISTANT à la lecture minimale (décision D17).
-- À exécuter en tant que `postgres` sur le projet où tourne le worker (aucun mot de passe ici).
--
-- ORDRE DE DÉPLOIEMENT : 1) déployer le nouveau code du worker (./deploy.sh) : il ne lit que des colonnes
-- déjà autorisées, il fonctionne donc avec les anciens droits ; 2) exécuter ce script. L'ancien code
-- (SELECT *) ne fonctionne plus après ce script.
-- Retour arrière : relancer les GRANT table entière de l'ancienne version de hermes_worker_role.sql.
--
-- Un REVOKE sur une table retire aussi les droits de colonne : le script est rejouable.

BEGIN;

REVOKE SELECT ON public.cases                 FROM hermes_worker;
REVOKE SELECT ON public.document_requirements FROM hermes_worker;
REVOKE SELECT ON public.documents             FROM hermes_worker;
REVOKE SELECT ON public.document_analysis     FROM hermes_worker;
REVOKE SELECT ON public.case_people           FROM hermes_worker;
REVOKE SELECT ON public.case_properties       FROM hermes_worker;
REVOKE SELECT ON public.chatbot_messages      FROM hermes_worker;
REVOKE SELECT ON public.transmissions         FROM hermes_worker;
REVOKE SELECT ON public.users                 FROM hermes_worker;

GRANT SELECT (id, case_type, territory, has_real_estate, workflow_stage, completeness_score, exception_count, is_blocked, created_at, updated_at) ON public.cases TO hermes_worker;
GRANT SELECT (id, case_id, code, title, category, required, status) ON public.document_requirements TO hermes_worker;
GRANT SELECT (id, case_id, requirement_id, validation_state, antivirus_status, uploaded_at, validated_at, deleted_at) ON public.documents TO hermes_worker;
GRANT SELECT (id, document_id, proposed_doc_type, prompt_injection_detected, created_at) ON public.document_analysis TO hermes_worker;
GRANT SELECT (id, case_id, role_in_case, identity_verified) ON public.case_people TO hermes_worker;
GRANT SELECT (id, case_id) ON public.case_properties TO hermes_worker;
GRANT SELECT (id, case_id, is_reminder, created_at) ON public.chatbot_messages TO hermes_worker;
GRANT SELECT (id, case_id, status, created_at) ON public.transmissions TO hermes_worker;

COMMIT;

-- Vérifications (lecture seule). Attendu : « ok » = true sur chaque ligne.
SELECT 'lit cases.workflow_stage' AS check, has_column_privilege('hermes_worker', 'public.cases', 'workflow_stage', 'SELECT') AS ok
UNION ALL SELECT 'lit documents.validation_state', has_column_privilege('hermes_worker', 'public.documents', 'validation_state', 'SELECT')
UNION ALL SELECT 'lit document_analysis.proposed_doc_type', has_column_privilege('hermes_worker', 'public.document_analysis', 'proposed_doc_type', 'SELECT')
UNION ALL SELECT 'lit case_people.identity_verified', has_column_privilege('hermes_worker', 'public.case_people', 'identity_verified', 'SELECT')
UNION ALL SELECT 'lit chatbot_messages.is_reminder', has_column_privilege('hermes_worker', 'public.chatbot_messages', 'is_reminder', 'SELECT')
UNION ALL SELECT 'NE lit AUCUNE colonne de users', NOT (has_column_privilege('hermes_worker', 'public.users', 'full_name', 'SELECT') OR has_column_privilege('hermes_worker', 'public.users', 'email', 'SELECT') OR has_column_privilege('hermes_worker', 'public.users', 'password_hash', 'SELECT'))
UNION ALL SELECT 'NE lit PAS cases.title', NOT has_column_privilege('hermes_worker', 'public.cases', 'title', 'SELECT')
UNION ALL SELECT 'NE lit PAS cases.owner_user_id', NOT has_column_privilege('hermes_worker', 'public.cases', 'owner_user_id', 'SELECT')
UNION ALL SELECT 'NE lit PAS cases.facilitator_notes', NOT has_column_privilege('hermes_worker', 'public.cases', 'facilitator_notes', 'SELECT')
UNION ALL SELECT 'NE lit PAS cases.blocked_reason', NOT has_column_privilege('hermes_worker', 'public.cases', 'blocked_reason', 'SELECT')
UNION ALL SELECT 'NE lit PAS document_requirements.facilitator_note', NOT has_column_privilege('hermes_worker', 'public.document_requirements', 'facilitator_note', 'SELECT')
UNION ALL SELECT 'NE lit PAS documents.file_name', NOT has_column_privilege('hermes_worker', 'public.documents', 'file_name', 'SELECT')
UNION ALL SELECT 'NE lit PAS documents.storage_path', NOT has_column_privilege('hermes_worker', 'public.documents', 'storage_path', 'SELECT')
UNION ALL SELECT 'NE lit PAS document_analysis.ocr_text', NOT has_column_privilege('hermes_worker', 'public.document_analysis', 'ocr_text', 'SELECT')
UNION ALL SELECT 'NE lit PAS document_analysis.summary', NOT has_column_privilege('hermes_worker', 'public.document_analysis', 'summary', 'SELECT')
UNION ALL SELECT 'NE lit PAS document_analysis.extracted_people', NOT has_column_privilege('hermes_worker', 'public.document_analysis', 'extracted_people', 'SELECT')
UNION ALL SELECT 'NE lit PAS case_people.full_name', NOT has_column_privilege('hermes_worker', 'public.case_people', 'full_name', 'SELECT')
UNION ALL SELECT 'NE lit PAS case_properties.cadastral_ref', NOT has_column_privilege('hermes_worker', 'public.case_properties', 'cadastral_ref', 'SELECT')
UNION ALL SELECT 'NE lit PAS case_properties.label', NOT has_column_privilege('hermes_worker', 'public.case_properties', 'label', 'SELECT')
UNION ALL SELECT 'NE lit PAS chatbot_messages.body', NOT has_column_privilege('hermes_worker', 'public.chatbot_messages', 'body', 'SELECT')
UNION ALL SELECT 'NE lit PAS transmissions.recipient_name', NOT has_column_privilege('hermes_worker', 'public.transmissions', 'recipient_name', 'SELECT')
UNION ALL SELECT 'NE lit PAS transmissions.recipient_email', NOT has_column_privilege('hermes_worker', 'public.transmissions', 'recipient_email', 'SELECT')
UNION ALL SELECT 'NE lit PAS transmissions.package_json', NOT has_column_privilege('hermes_worker', 'public.transmissions', 'package_json', 'SELECT')
UNION ALL SELECT 'écrit toujours hermes_actions', has_table_privilege('hermes_worker', 'public.hermes_actions', 'INSERT')
UNION ALL SELECT 'lit toujours les tables du suivi immobilier', has_table_privilege('hermes_worker', 'public.sale_conditions', 'SELECT');
