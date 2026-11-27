-- Migration 016 (PostgreSQL): date de clôture d'une condition suspensive (levée, échouée).
-- Texte ISO « AAAA-MM-JJ », comme due_date : un type DATE décalerait d'un jour selon le fuseau.
-- Renseignée par le facilitateur lors de la clôture ; NULL tant que la condition est en cours.
ALTER TABLE sale_conditions ADD COLUMN IF NOT EXISTS resolved_at TEXT;
