-- Rollback Migration 007 (PostgreSQL)
--
-- Intentional no-op: this migration only removes a privilege (PUBLIC USAGE on
-- schema public) that should never have been granted in the first place. Rolling
-- back by re-issuing "GRANT USAGE ON SCHEMA public TO PUBLIC" would deliberately
-- re-expose the schema to the PUBLIC pseudo-role, reintroducing the exact
-- security gap this migration exists to close. There is nothing safe to undo.
SELECT 1;
