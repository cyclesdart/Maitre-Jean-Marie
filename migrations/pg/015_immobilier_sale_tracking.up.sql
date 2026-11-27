-- Migration 015 (PostgreSQL): suivi immobilier d'une vente (diagnostics, conditions suspensives, jalons)
-- et types d'action Hermes DIAGNOSTIC_ALERT / DEADLINE_ALERT.
--
-- Saisie par le facilitateur. Hermes ne fait que LIRE ces tables et proposer des alertes informatives
-- (hermes_actions) ; aucune colonne ici ne porte un statut de transmission ni une preuve de vente.

-- Dates d'échéance et de validité : texte ISO « AAAA-MM-JJ » dans les deux dialectes (un type DATE
-- décalerait d'un jour selon le fuseau du pilote PostgreSQL). Les retards sont calculés côté serveur.

CREATE TABLE IF NOT EXISTS property_diagnostics (
  id TEXT PRIMARY KEY,
  case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  property_id TEXT NOT NULL REFERENCES case_properties(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('DPE', 'AMIANTE', 'PLOMB', 'ELECTRICITE', 'GAZ', 'TERMITES', 'ERP')),
  status TEXT NOT NULL DEFAULT 'MISSING' CHECK(status IN ('MISSING', 'RECEIVED', 'REJECTED')),
  issued_at TEXT,
  valid_until TEXT,
  updated_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK(issued_at IS NULL OR valid_until IS NULL OR valid_until >= issued_at)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_property_diagnostics_property_kind
  ON property_diagnostics(property_id, kind);

CREATE INDEX IF NOT EXISTS idx_property_diagnostics_case
  ON property_diagnostics(case_id, status);

CREATE TABLE IF NOT EXISTS sale_conditions (
  id TEXT PRIMARY KEY,
  case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('PRET', 'PURGE_PREEMPTION', 'URBANISME', 'AUTRE')),
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING', 'FULFILLED', 'WAIVED', 'FAILED')),
  due_date TEXT NOT NULL,
  updated_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sale_conditions_case
  ON sale_conditions(case_id, status, due_date);

CREATE TABLE IF NOT EXISTS sale_milestones (
  id TEXT PRIMARY KEY,
  case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('COMPROMIS', 'SIGNATURE_ACTE')),
  due_date TEXT NOT NULL,
  done_at TEXT,
  updated_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_sale_milestones_case_kind
  ON sale_milestones(case_id, kind);

CREATE INDEX IF NOT EXISTS idx_sale_milestones_case
  ON sale_milestones(case_id, due_date);

-- Types d'action Hermes (même mécanisme que les migrations 013 et 014).
ALTER TABLE hermes_actions DROP CONSTRAINT IF EXISTS hermes_actions_action_type_check;
ALTER TABLE hermes_actions
  ADD CONSTRAINT hermes_actions_action_type_check CHECK (action_type IN ('REMINDER', 'CHECKLIST_REVIEW', 'DOCUMENT_FLAG', 'READY_FOR_INSTRUCTION', 'BLOCKER_FLAG', 'DIAGNOSTIC_ALERT', 'DEADLINE_ALERT'));

-- Least-privilege & RLS lockdown (même schéma que les migrations 006, 008 et 012).
REVOKE ALL ON TABLE public.property_diagnostics FROM PUBLIC;
DO $$
DECLARE
  role_name TEXT;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.property_diagnostics FROM %I', role_name);
    END IF;
  END LOOP;
END
$$;
ALTER TABLE public.property_diagnostics ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.sale_conditions FROM PUBLIC;
DO $$
DECLARE
  role_name TEXT;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.sale_conditions FROM %I', role_name);
    END IF;
  END LOOP;
END
$$;
ALTER TABLE public.sale_conditions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.sale_milestones FROM PUBLIC;
DO $$
DECLARE
  role_name TEXT;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.sale_milestones FROM %I', role_name);
    END IF;
  END LOOP;
END
$$;
ALTER TABLE public.sale_milestones ENABLE ROW LEVEL SECURITY;
