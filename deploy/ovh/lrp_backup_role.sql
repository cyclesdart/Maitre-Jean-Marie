-- Rôle PostgreSQL LECTURE SEULE pour la sauvegarde de la base (backup-database.sh).
-- À exécuter en tant que `postgres` dans l'éditeur SQL Supabase. STATUT : NON TESTÉ sur Supabase.
--
-- Pourquoi un rôle dédié : pg_dump n'écrit rien. `postgres` a tous les droits et `lrp_app` peut écrire ;
-- un VPS compromis ne doit pas pouvoir modifier la base avec la clé de sauvegarde.
-- Pourquoi BYPASSRLS : toutes les tables ont le RLS activé sans politique ; sans lui le dump serait vide
-- (pg_dump désactive le RLS et échoue si le rôle ne peut pas le contourner).
--
-- MOT DE PASSE : ne jamais l'écrire dans ce fichier ni le laisser dans l'historique de l'éditeur SQL.
-- 1) générer :  openssl rand -base64 32 | tr -d '/+=' | cut -c1-40
-- 2) remplacer REPLACE_WITH_GENERATED_PASSWORD dans l'éditeur uniquement, exécuter, puis SUPPRIMER
--    la requête de l'historique de l'éditeur SQL.

CREATE ROLE lrp_backup
  LOGIN
  BYPASSRLS
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT
  CONNECTION LIMIT 2
  PASSWORD 'REPLACE_WITH_GENERATED_PASSWORD';

-- Un dump long ne doit pas rester bloqué ; pas de limite de durée de requête (le dump peut durer des minutes).
ALTER ROLE lrp_backup SET idle_in_transaction_session_timeout = '10min';
ALTER ROLE lrp_backup SET default_transaction_read_only = on;

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM lrp_backup;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM lrp_backup;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM lrp_backup;

GRANT USAGE ON SCHEMA public TO lrp_backup;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO lrp_backup;
GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO lrp_backup;

-- Tables créées plus tard par les migrations (exécutées par `postgres`) : lecture accordée automatiquement.
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT SELECT ON TABLES TO lrp_backup;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT SELECT ON SEQUENCES TO lrp_backup;

-- Vérification : aucun droit d'écriture ne doit apparaître.
SELECT table_name, privilege_type
FROM information_schema.role_table_grants
WHERE grantee = 'lrp_backup' AND privilege_type <> 'SELECT';
