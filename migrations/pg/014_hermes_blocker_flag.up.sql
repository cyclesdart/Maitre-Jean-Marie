-- Migration 014 (PostgreSQL): Hermes action type BLOCKER_FLAG
ALTER TABLE hermes_actions DROP CONSTRAINT IF EXISTS hermes_actions_action_type_check;
ALTER TABLE hermes_actions
  ADD CONSTRAINT hermes_actions_action_type_check CHECK (action_type IN ('REMINDER', 'CHECKLIST_REVIEW', 'DOCUMENT_FLAG', 'READY_FOR_INSTRUCTION', 'BLOCKER_FLAG'));
