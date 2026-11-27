-- Rollback Migration 015 (PostgreSQL)

DELETE FROM hermes_actions WHERE action_type IN ('DIAGNOSTIC_ALERT', 'DEADLINE_ALERT');
ALTER TABLE hermes_actions DROP CONSTRAINT IF EXISTS hermes_actions_action_type_check;
ALTER TABLE hermes_actions
  ADD CONSTRAINT hermes_actions_action_type_check CHECK (action_type IN ('REMINDER', 'CHECKLIST_REVIEW', 'DOCUMENT_FLAG', 'READY_FOR_INSTRUCTION', 'BLOCKER_FLAG'));

DROP INDEX IF EXISTS idx_sale_milestones_case;
DROP INDEX IF EXISTS uq_sale_milestones_case_kind;
DROP TABLE IF EXISTS sale_milestones CASCADE;
DROP INDEX IF EXISTS idx_sale_conditions_case;
DROP TABLE IF EXISTS sale_conditions CASCADE;
DROP INDEX IF EXISTS idx_property_diagnostics_case;
DROP INDEX IF EXISTS uq_property_diagnostics_property_kind;
DROP TABLE IF EXISTS property_diagnostics CASCADE;
