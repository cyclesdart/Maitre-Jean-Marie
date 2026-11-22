# Audit des Privilèges Supabase, Data API & Row Level Security (Lot S3)

**Projet** : La Route du Patrimoine — M432Hz / Maître Jean-Marie  
**Cibles couvertes** : `lrp-test` (`afugxnknltuphtmhpdwn`), `lrp-staging` (`viubgqcafpvmbkxprcxv`), `production` (`PRODUCTION_SUPABASE_REF`)  
**Migrations associées** :
- `migrations/pg/003_lot_s2_isolation_integrity.up.sql`
- `migrations/pg/004_lot_s3_supabase_rls.up.sql` / `.down.sql`
- `migrations/pg/005_lot_s4_s5_rate_quota.up.sql` / `.down.sql`

---

## 1. Architecture d'accès & surface d'exposition

L'application **La Route du Patrimoine** adopte un modèle **BFF / backend-only** :
- L'ensemble des requêtes SQL passe exclusivement par le serveur Express (`server/db.ts` via `pg` + `DATABASE_URL` côté runtime).
- Le frontend React ne communique **jamais** directement avec PostgREST / Supabase Data API (`anon` ou `authenticated`).
- Sans verrouillage explicite, Supabase expose par défaut le schéma `public` via PostgREST (`anon` / `authenticated`), ce qui permettrait à toute clé publique Supabase (`VITE_SUPABASE_ANON_KEY`) de lire ou modifier les tables exposées si RLS est désactivé ou si des privilèges `PUBLIC` subsistent.

---

## 2. Correctifs de moindre privilège appliqués (Migrations `004` & `005`)

### 2.1 Révocation des privilèges schéma, tables, séquences et fonctions
Dans `migrations/pg/004_lot_s3_supabase_rls.up.sql` :
1. Révocation immédiate pour `PUBLIC` :
   - `REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;`
   - `REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC;`
   - `REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;`
2. Verrouillage des privilèges par défaut pour tout futur objet créé dans `public` :
   - `ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC;`
   - `ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM PUBLIC;`
   - `ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM PUBLIC;`
3. Bloc `DO $$` conditionnel pour les rôles Supabase Data API `anon` et `authenticated` (lorsqu'ils existent sur le cluster PostgreSQL) :
   - `REVOKE USAGE ON SCHEMA public FROM anon, authenticated;`
   - `REVOKE ALL ON ALL TABLES / SEQUENCES / FUNCTIONS IN SCHEMA public FROM anon, authenticated;`
   - `ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES / SEQUENCES / FUNCTIONS FROM anon, authenticated;`
4. La table ajoutée en `005` (`public.rate_limit_buckets`) réapplique explicitement `REVOKE ALL` pour `PUBLIC`, `anon`, `authenticated` et active immédiatement RLS.

### 2.2 Activation de Row Level Security (RLS) sur 100 % des 35 tables (`default-deny`)
Aucune politique permissive n'est déclarée pour `anon` ou `authenticated` : en PostgreSQL, `ENABLE ROW LEVEL SECURITY` sans policy produit un **refus total par défaut** (`default-deny`) pour tout rôle soumis au RLS, tout en préservant le fonctionnement normal des rôles d'administration / connexion backend (`postgres` / `service_role` selon le profil `BYPASSRLS`).

Inventaire complet des **35 tables** protégées :
1. `public.schema_migrations` (`004`)
2. `public.users` (`004`)
3. `public.profiles` (`004`)
4. `public.case_types` (`004`)
5. `public.organizations` (`004`)
6. `public.facilitators` (`004`)
7. `public.professional_accounts` (`004`)
8. `public.cases` (`004`)
9. `public.case_people` (`004`)
10. `public.case_properties` (`004`)
11. `public.document_requirements` (`004`)
12. `public.documents` (`004`)
13. `public.document_versions` (`004`)
14. `public.document_analysis` (`004`)
15. `public.tasks` (`004`)
16. `public.validations` (`004`)
17. `public.transmissions` (`004`)
18. `public.chatbot_conversations` (`004`)
19. `public.chatbot_messages` (`004`)
20. `public.media_articles` (`004`)
21. `public.media_videos` (`004`)
22. `public.analytics_events` (`004`)
23. `public.partnerships` (`004`)
24. `public.remuneration_config` (`004`)
25. `public.financial_events` (`004`)
26. `public.revenue_allocations` (`004`)
27. `public.consent_records` (`004`)
28. `public.audit_logs` (`004`)
29. `public.ai_usage_logs` (`004`)
30. `public.rgpd_requests` (`004`)
31. `public.orphan_file_candidates` (`004`)
32. `public.transmission_attempts` (`004`)
33. `public.sale_proof_history` (`004`)
34. `public.case_assignments` (`004`)
35. `public.rate_limit_buckets` (`005`)

### 2.3 Fonctions trigger & `search_path` (Migration `003`)
Les deux fonctions triggers d'intégrité inter-dossiers créées dans `migrations/pg/003_lot_s2_isolation_integrity.up.sql` :
- `public.enforce_doc_req_linked_doc_same_case()`
- `public.enforce_sale_proof_history_same_case()`

Respectent strictement :
- `SECURITY INVOKER` (aucune élévation de privilèges ; aucune fonction `SECURITY DEFINER` dans le schéma).
- `SET search_path = pg_catalog, public` (protection contre le *search_path hijacking*).
- Qualification explicite des tables (`public.documents`, `public.transmissions`).

---

## 3. Plan de vérification SQL en lecture seule (sur `lrp-test` puis `lrp-staging` après migration CI/CD)

Exécuter ces requêtes **strictement en lecture seule** après application des migrations `003`, `004`, `005` :

```sql
-- 1. Vérifier que 0 table du schéma public n'a rowsecurity = false
SELECT tablename, rowsecurity
FROM pg_tables
WHERE schemaname = 'public'
ORDER BY tablename;

-- Comptage bloquant attendu = 0
SELECT COUNT(*) AS tables_without_rls
FROM pg_tables
WHERE schemaname = 'public' AND rowsecurity = false;

-- 2. Vérifier l'absence de privilèges résiduels pour anon / authenticated / PUBLIC
SELECT grantee, table_schema, table_name, privilege_type
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND grantee IN ('PUBLIC', 'anon', 'authenticated')
ORDER BY grantee, table_name;

-- 3. Vérifier l'usage du schéma public
SELECT nspname,
       pg_catalog.has_schema_privilege('anon', oid, 'USAGE') AS anon_usage,
       pg_catalog.has_schema_privilege('authenticated', oid, 'USAGE') AS authenticated_usage
FROM pg_namespace
WHERE nspname = 'public';

-- 4. Vérifier l'absence de fonctions SECURITY DEFINER et la présence de search_path figé
SELECT p.proname, p.prosecdef, p.proconfig
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public';
```

> **Note opérationnelle** : En environnement Supabase, il est également recommandé de désactiver ou restreindre l'exposition du schéma `public` dans *Project Settings → Data API* si le frontend n'utilise pas PostgREST. La migration `004` assure la défense en profondeur côté PostgreSQL indépendamment du panneau de contrôle.
