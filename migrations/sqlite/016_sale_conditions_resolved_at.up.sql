-- Migration 016 (SQLite): date de clôture d'une condition suspensive (levée, échouée).
-- Texte ISO « AAAA-MM-JJ », comme due_date. NULL tant que la condition est en cours.
ALTER TABLE sale_conditions ADD COLUMN resolved_at TEXT;
