-- Migration 001: Initial relational PostgreSQL schema for Patrimoine & Indivision

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  full_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('user', 'facilitator', 'admin', 'professional')),
  territory TEXT DEFAULT 'Guadeloupe',
  phone TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS profiles (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  preferred_territory TEXT,
  city TEXT,
  notes TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS case_types (
  code TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  description TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS organizations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  org_type TEXT NOT NULL,
  territory TEXT NOT NULL,
  siret TEXT,
  status TEXT NOT NULL DEFAULT 'PREPARED',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS facilitators (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id),
  display_name TEXT NOT NULL,
  title TEXT NOT NULL,
  organization TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS professional_accounts (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id),
  organization_id TEXT REFERENCES organizations(id),
  profession TEXT NOT NULL,
  office_name TEXT NOT NULL,
  commercial_active INTEGER NOT NULL DEFAULT 0,
  extension_status TEXT NOT NULL DEFAULT 'PRÉPARÉ POUR EXTENSION',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS cases (
  id TEXT PRIMARY KEY,
  reference TEXT UNIQUE NOT NULL,
  owner_user_id TEXT NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  case_type TEXT NOT NULL REFERENCES case_types(code),
  territory TEXT NOT NULL,
  commune TEXT NOT NULL,
  has_real_estate INTEGER NOT NULL DEFAULT 1,
  has_deceased_owner INTEGER NOT NULL DEFAULT 0,
  heir_count INTEGER NOT NULL DEFAULT 1,
  estimated_value_eur DOUBLE PRECISION,
  summary TEXT,
  workflow_stage TEXT NOT NULL,
  completeness_score INTEGER NOT NULL DEFAULT 0,
  missing_count INTEGER NOT NULL DEFAULT 0,
  exception_count INTEGER NOT NULL DEFAULT 0,
  human_validated_count INTEGER NOT NULL DEFAULT 0,
  is_blocked INTEGER NOT NULL DEFAULT 0,
  blocked_reason TEXT,
  facilitator_notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS case_people (
  id TEXT PRIMARY KEY,
  case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  full_name TEXT NOT NULL,
  role_in_case TEXT NOT NULL,
  share_percent DOUBLE PRECISION,
  identity_verified INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS case_properties (
  id TEXT PRIMARY KEY,
  case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  territory TEXT NOT NULL,
  commune TEXT NOT NULL,
  cadastral_ref TEXT NOT NULL,
  estimated_value_eur DOUBLE PRECISION
);

CREATE TABLE IF NOT EXISTS document_requirements (
  id TEXT PRIMARY KEY,
  case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  why TEXT NOT NULL,
  how_to_obtain TEXT NOT NULL,
  required INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL,
  linked_document_id TEXT,
  facilitator_note TEXT
);

CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY,
  case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  requirement_id TEXT REFERENCES document_requirements(id),
  file_name TEXT NOT NULL,
  storage_path TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  antivirus_status TEXT NOT NULL DEFAULT 'QUARANTINED',
  validation_state TEXT NOT NULL DEFAULT 'AI_PROPOSED',
  validated_by TEXT,
  validated_at TIMESTAMPTZ,
  uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS document_versions (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  version_number INTEGER NOT NULL,
  storage_path TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS document_analysis (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  label_badge TEXT NOT NULL DEFAULT 'PROPOSITION IA',
  proposed_doc_type TEXT NOT NULL,
  confidence DOUBLE PRECISION NOT NULL,
  extracted_people TEXT NOT NULL,
  extracted_dates TEXT NOT NULL,
  extracted_addresses TEXT NOT NULL,
  extracted_references TEXT NOT NULL,
  extracted_parcels TEXT NOT NULL,
  summary TEXT NOT NULL,
  ocr_text TEXT NOT NULL,
  has_exception INTEGER NOT NULL DEFAULT 0,
  exception_reason TEXT,
  prompt_injection_detected INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  assigned_role TEXT NOT NULL,
  status TEXT NOT NULL,
  due_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS validations (
  id TEXT PRIMARY KEY,
  case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  document_id TEXT REFERENCES documents(id) ON DELETE CASCADE,
  actor_type TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  decision TEXT NOT NULL,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS transmissions (
  id TEXT PRIMARY KEY,
  case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  recipient_name TEXT NOT NULL,
  recipient_type TEXT NOT NULL,
  recipient_email TEXT,
  status TEXT NOT NULL,
  sale_verified_by TEXT,
  package_summary TEXT NOT NULL,
  package_json TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS chatbot_conversations (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id),
  case_id TEXT REFERENCES cases(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS chatbot_messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES chatbot_conversations(id) ON DELETE CASCADE,
  case_id TEXT,
  sender_role TEXT NOT NULL,
  sender_name TEXT NOT NULL,
  body TEXT NOT NULL,
  is_reminder INTEGER NOT NULL DEFAULT 0,
  sources_json TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS media_articles (
  id TEXT PRIMARY KEY,
  slug TEXT UNIQUE NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  excerpt TEXT NOT NULL,
  body TEXT NOT NULL,
  territory_focus TEXT NOT NULL,
  read_time_minutes INTEGER NOT NULL,
  image_url TEXT NOT NULL,
  seo_keywords TEXT NOT NULL,
  published_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS media_videos (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  series TEXT NOT NULL,
  duration_label TEXT NOT NULL,
  thumbnail_url TEXT NOT NULL,
  chapters_json TEXT NOT NULL,
  transcript TEXT NOT NULL,
  summary TEXT NOT NULL,
  published_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS analytics_events (
  id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  actor_user_id TEXT,
  case_id TEXT,
  metadata_json TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS partnerships (
  id TEXT PRIMARY KEY,
  partner_name TEXT NOT NULL,
  partner_type TEXT NOT NULL,
  territory TEXT NOT NULL,
  status TEXT NOT NULL,
  agreement_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS remuneration_config (
  id TEXT PRIMARY KEY,
  model_name TEXT NOT NULL,
  m432hz_percent DOUBLE PRECISION NOT NULL,
  facilitator_percent DOUBLE PRECISION NOT NULL,
  legal_validation_status TEXT NOT NULL,
  legal_disclaimer TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS financial_events (
  id TEXT PRIMARY KEY,
  case_id TEXT REFERENCES cases(id),
  partner_id TEXT REFERENCES partnerships(id),
  event_label TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('POTENTIEL', 'RÉALISÉ', 'ANNULÉ')),
  gross_amount_eur DOUBLE PRECISION NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS revenue_allocations (
  id TEXT PRIMARY KEY,
  financial_event_id TEXT NOT NULL REFERENCES financial_events(id) ON DELETE CASCADE,
  recipient_entity TEXT NOT NULL CHECK(recipient_entity IN ('M432Hz', 'MAÎTRE JEAN-MARIE')),
  share_percent DOUBLE PRECISION NOT NULL,
  amount_eur DOUBLE PRECISION NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS consent_records (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL,
  granted INTEGER NOT NULL,
  policy_version TEXT NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  actor_user_id TEXT,
  actor_role TEXT,
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT,
  ip_address TEXT,
  details_json TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
