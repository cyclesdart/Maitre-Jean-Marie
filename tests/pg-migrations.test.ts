import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { migrateSqliteToPostgres, TABLE_COPY_ORDER } from '../scripts/migrate-sqlite-to-pg';
import {
  assertDestructiveTestEnvironmentSafe,
  loadTestDatabaseGuardContext,
  verifyPgServerTestTargetIdentity,
} from '../server/config';
import { createDbAdapter, initDatabaseSchema, seedDatabaseIfEmpty, setDbAdapterForTesting } from '../server/db';
import { getMigrationStatus, rollbackLastMigration, runMigrationsUp, verifyDatabaseSchemaReady } from '../server/migrations';
import { getCaseDetail, getObservatoireStats, listCasesForActor, recomputeCaseMetrics } from '../server/repository';
import { writeAuditLog } from '../server/security';
import { enqueueStorageOperation, runStorageOutboxWorker } from '../server/storageOutbox';

const guardContext = loadTestDatabaseGuardContext();
const testPgUrl = guardContext.testDatabaseUrl;

const APP_TABLES_REVERSE_ORDER = [
  'hermes_settings',
  'hermes_actions',
  'storage_operations',
  'rate_limit_buckets',
  'notifications',
  'transmission_status_history',
  'case_assignments',
  'sale_proof_history',
  'transmission_attempts',
  'orphan_file_candidates',
  'rgpd_requests',
  'ai_usage_logs',
  'audit_logs',
  'consent_records',
  'revenue_allocations',
  'financial_events',
  'remuneration_config',
  'partnerships',
  'analytics_events',
  'media_editorial_history',
  'media_videos',
  'media_articles',
  'chatbot_messages',
  'chatbot_conversations',
  'transmissions',
  'validations',
  'tasks',
  'document_cross_references',
  'document_analysis',
  'document_versions',
  'documents',
  'document_requirements',
  'sale_milestones',
  'sale_conditions',
  'property_diagnostics',
  'case_properties',
  'case_people',
  'cases',
  'professional_accounts',
  'facilitators',
  'organizations',
  'case_types',
  'profiles',
  'users',
  'schema_migrations',
] as const;

async function resetApplicationTablesOnly(pgDb: ReturnType<typeof createDbAdapter>): Promise<void> {
  // Preserve public schema, Supabase ownership/grants, extensions, and internal schemas/objects
  for (const table of APP_TABLES_REVERSE_ORDER) {
    await pgDb.execRaw(`DROP TABLE IF EXISTS public."${table}" CASCADE;`);
  }
}

test('PostgreSQL LOT 0-BIS: pool, clean migrations up/down/up, idempotency, 24 indexes, FK/transactions, app queries & isolated SQLite->PG copy', async (t) => {
  assertDestructiveTestEnvironmentSafe(guardContext);

  if (!testPgUrl) {
    t.skip('TEST_DATABASE_URL non configuré : validation réelle PostgreSQL bloquée par configuration (aucun faux succès).');
    return;
  }

  if (!process.env.SESSION_SECRET) {
    process.env.SESSION_SECRET = crypto.randomBytes(48).toString('hex');
  }

  const pgDb = createDbAdapter({ dialect: 'postgres', connectionString: testPgUrl });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'patrimoine-pg-mig-'));

  try {
    // 1. Pool connection & strict server-side TEST identity verification before ANY destructive DDL
    // Keep the real PostgreSQL connection failure visible in CI without ever
    // printing TEST_DATABASE_URL or its password.
    try {
      const probe = await pgDb.queryOne<{ result: number }>('SELECT 1 AS result');
      assert.equal(Number(probe?.result), 1, 'PostgreSQL test pool must respond to SELECT 1');
    } catch (error) {
      const candidate = error as { code?: unknown; message?: unknown };
      const code = typeof candidate?.code === 'string' ? candidate.code : 'UNKNOWN';
      let message = typeof candidate?.message === 'string' ? candidate.message : 'Erreur PostgreSQL inconnue';
      if (testPgUrl) message = message.split(testPgUrl).join('[TEST_DATABASE_URL REDACTED]');
      message = message.replace(/(postgres(?:ql)?:\/\/[^\s]+)/gi, '[DATABASE_URL REDACTED]');
      throw new Error(`Connexion PostgreSQL lrp-test impossible (${code}) : ${message}`);
    }
    await verifyPgServerTestTargetIdentity(pgDb, guardContext);

    // Reset ONLY application tables inside public (never DROP SCHEMA public CASCADE on Supabase)
    await resetApplicationTablesOnly(pgDb);

    // 2. Clean migrations from empty application state
    const upClean = await runMigrationsUp(pgDb);
    assert.deepEqual(upClean.applied, ['001', '002', '003', '004', '005', '006', '007', '008', '009', '010', '011', '012', '013', '014', '015', '016']);

    // 3. Idempotence check
    const upIdempotent = await runMigrationsUp(pgDb);
    assert.deepEqual(upIdempotent.applied, []);
    assert.deepEqual(upIdempotent.skipped, ['001', '002', '003', '004', '005', '006', '007', '008', '009', '010', '011', '012', '013', '014', '015', '016']);

    // 4. Full up -> down -> up cycle (007 -> ... -> 001 -> clean -> 001..007)
    for (const ver of ['016', '015', '014', '013', '012', '011', '010', '009', '008', '007', '006', '005', '004', '003', '002', '001']) {
      const rolled = await rollbackLastMigration(pgDb);
      assert.equal(rolled.rolledBack, ver);
    }
    const upReapplied = await runMigrationsUp(pgDb);
    assert.deepEqual(upReapplied.applied, ['001', '002', '003', '004', '005', '006', '007', '008', '009', '010', '011', '012', '013', '014', '015', '016']);

    // 4b. Concurrent migrations under PostgreSQL advisory lock (second pool connection)
    const pgDbConcurrent = createDbAdapter({ dialect: 'postgres', connectionString: testPgUrl });
    try {
      const [c1, c2] = await Promise.all([runMigrationsUp(pgDb), runMigrationsUp(pgDbConcurrent)]);
      assert.deepEqual(c1.applied, []);
      assert.deepEqual(c2.applied, []);
    } finally {
      await pgDbConcurrent.close();
    }

    const status = await getMigrationStatus(pgDb);
    assert.equal(status.dialect, 'postgres');
    assert.equal(status.pending.length, 0);

    const readiness = await verifyDatabaseSchemaReady(pgDb);
    assert.equal(readiness.ready, true);
    assert.equal(readiness.pending.length, 0);

    // 4c. Verify all 34 application tables + schema_migrations exist in public schema and have RLS enabled
    const tableRows = await pgDb.queryAll<{ table_name: string }>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'"
    );
    const presentTables = new Set(tableRows.map((r) => r.table_name));
    for (const expectedTable of [...TABLE_COPY_ORDER, 'schema_migrations']) {
      assert.ok(presentTables.has(expectedTable), `Table attendue manquante dans PostgreSQL : ${expectedTable}`);
    }

    const rlsDisabled = await pgDb.queryAll<{ tablename: string }>(
      "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND rowsecurity = false AND tablename <> 'lrp_environment_guard'"
    );
    assert.equal(rlsDisabled.length, 0, `Tables sans RLS actif : ${rlsDisabled.map((r) => r.tablename).join(', ')}`);

    // 4d. REAL PostgreSQL privilege audit (current server role, per-table ownership, RLS
    // enforcement relative to that role, policies, and both direct and effective grants) — these
    // assertions interrogate the live catalog (pg_roles, pg_tables, pg_class, pg_policies,
    // aclexplode, has_table_privilege / has_schema_privilege) after the up/down/up cycle above,
    // never the migration SQL text. No PostgreSQL role, grant or privilege is modified here.

    // A. Connection role identity & attributes — captured and reasoned about, never assumed.
    const identityRow = await pgDb.queryOne<{ cur_user: string; sess_user: string }>(
      'SELECT current_user AS cur_user, session_user AS sess_user'
    );
    assert.ok(identityRow?.cur_user, 'current_user doit être résolu sur la connexion PostgreSQL de test');
    assert.equal(
      identityRow?.cur_user,
      identityRow?.sess_user,
      'current_user et session_user doivent coïncider (aucun SET ROLE résiduel attendu sur cette connexion de test)'
    );
    const serverRole = String(identityRow!.cur_user);

    const roleAttrs = await pgDb.queryOne<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean }>(
      'SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user'
    );
    assert.ok(roleAttrs, `Le rôle de connexion "${serverRole}" doit être visible dans pg_roles`);
    const serverRoleIsSuper = Boolean(roleAttrs!.rolsuper);
    const serverRoleBypassesRls = Boolean(roleAttrs!.rolbypassrls);
    // Reporting only — never asserted true or false a priori, exactement comme demandé.
    console.log(
      `[PG PRIVILEGE AUDIT] rôle de connexion="${serverRole}" rolsuper=${serverRoleIsSuper} rolbypassrls=${serverRoleBypassesRls}`
    );

    // B. Real table ownership for the sensitive tables listed in the audit (personal data,
    // dossiers/documents, RGPD, audit trail, storage outbox, financial/rémunération data).
    const SENSITIVE_TABLES = [
      'users',
      'profiles',
      'cases',
      'documents',
      'document_versions',
      'rgpd_requests',
      'audit_logs',
      'storage_operations',
      'financial_events',
      'revenue_allocations',
      'remuneration_config',
      'consent_records',
      'professional_accounts',
      // Migration 012 (Hermes): proposal queue and settings (kill switch, per-case locks).
      'hermes_actions',
      'hermes_settings',
    ] as const;

    // B+C. Per-table ownership + relrowsecurity/relforcerowsecurity, verified INDIVIDUALLY for
    // each sensitive table below (never a single blanket "every()" assertion), so a divergence
    // on one specific table cannot hide behind an aggregate pass.
    const ownerRows = await pgDb.queryAll<{ tablename: string; tableowner: string }>(
      "SELECT tablename, tableowner FROM pg_tables WHERE schemaname = 'public'"
    );
    const ownerByTable = new Map(ownerRows.map((r) => [r.tablename, r.tableowner]));

    // relrowsecurity / relforcerowsecurity via pg_class (independent of the pg_tables.rowsecurity
    // boolean already checked above — cross-validates the same fact through a different catalog).
    const classPlaceholders = SENSITIVE_TABLES.map(() => '?').join(', ');
    const relRows = await pgDb.queryAll<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relname IN (${classPlaceholders})`,
      [...SENSITIVE_TABLES]
    );
    const relByTable = new Map(relRows.map((r) => [r.relname, r]));

    interface TablePrivilegeReport {
      table: string;
      owner: string;
      isOwner: boolean;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
      // True only if THIS table's RLS genuinely constrains the connecting role: not a
      // superuser, not BYPASSRLS, and (not the owner, OR owner but FORCE ROW LEVEL SECURITY set).
      roleConstrainedByRls: boolean;
    }
    const perTableReport: TablePrivilegeReport[] = [];

    for (const table of SENSITIVE_TABLES) {
      const owner = ownerByTable.get(table);
      assert.ok(owner, `Table sensible absente de pg_tables : ${table}`);
      const relRow = relByTable.get(table);
      assert.ok(relRow, `Table sensible absente de pg_class : ${table}`);
      assert.equal(relRow!.relrowsecurity, true, `relrowsecurity doit être vrai pour ${table} (pg_class)`);

      const isOwner = owner === serverRole;
      const forceRls = relRow!.relforcerowsecurity === true;
      const roleConstrainedByRls = !serverRoleIsSuper && !serverRoleBypassesRls && (!isOwner || forceRls);

      perTableReport.push({
        table,
        owner: owner!,
        isOwner,
        relrowsecurity: relRow!.relrowsecurity,
        relforcerowsecurity: forceRls,
        roleConstrainedByRls,
      });
    }

    for (const r of perTableReport) {
      console.log(
        `[PG PRIVILEGE AUDIT] table=${r.table} owner=${r.owner} isOwner(serverRole)=${r.isOwner} ` +
          `relrowsecurity=${r.relrowsecurity} relforcerowsecurity=${r.relforcerowsecurity} roleConstrainedByRls=${r.roleConstrainedByRls}`
      );
    }

    // D. pg_policies — zero policy expected anywhere in schema public. No exception is currently
    // authorized: if this fails, it means a policy was created outside the migrations in this
    // repository (e.g. manually on the Supabase dashboard), which must be investigated, not
    // silently accepted by widening this assertion.
    const policies = await pgDb.queryAll<{ schemaname: string; tablename: string; policyname: string }>(
      "SELECT schemaname, tablename, policyname FROM pg_policies WHERE schemaname = 'public'"
    );
    assert.equal(
      policies.length,
      0,
      `Policies RLS inattendues dans le schéma public (aucune exception autorisée actuellement) : ${policies
        .map((p) => `${p.tablename}.${p.policyname}`)
        .join(', ')}`
    );

    // Deny-by-default consequence — checked per table, only where it can be verified concretely
    // and safely (no blanket assumption). For storage_operations (whose minimal insertable shape
    // this file already uses repeatedly via enqueueStorageOperation) we can genuinely prove the
    // consequence: insert a row through this exact connection, then confirm whether that same
    // connection can see it back. For any OTHER sensitive table found constrained, there is no
    // generic safe way to construct a valid row across 13 different schemas without real
    // execution to validate the INSERT against, so we deliberately FAIL LOUD instead of silently
    // claiming the consequence was verified.
    const storageOpsReport = perTableReport.find((r) => r.table === 'storage_operations');
    assert.ok(storageOpsReport, 'storage_operations doit figurer dans le rapport par table');
    if (storageOpsReport!.roleConstrainedByRls) {
      const probeId = `sop-privaudit-${crypto.randomUUID().slice(0, 8)}`;
      const nowIso = new Date().toISOString();
      await pgDb.execute(
        `INSERT INTO storage_operations (
           id, operation_type, backend, storage_key, status, attempts, max_attempts,
           next_attempt_at, created_at, updated_at
         ) VALUES (?, 'DELETE_OBJECT', 'local-encrypted', ?, 'PENDING', 0, 5, ?, ?, ?)`,
        [probeId, `priv-audit/${probeId}.enc`, nowIso, nowIso, nowIso]
      );
      const seenByOwnConnection = await pgDb.queryOne<{ id: string }>(
        'SELECT id FROM storage_operations WHERE id = ?',
        [probeId]
      );
      // Clean up unconditionally regardless of the outcome, via the same connection.
      await pgDb.execute('DELETE FROM storage_operations WHERE id = ?', [probeId]);
      assert.equal(
        seenByOwnConnection,
        null,
        `Incohérence RLS : le rôle "${serverRole}" est signalé comme réellement soumis à RLS sur storage_operations ` +
          `(ni propriétaire effectif, ni BYPASSRLS, ni superuser), sans policy existante — la ligne qu'il vient d'insérer ` +
          `devrait pourtant lui être invisible par refus par défaut ; elle ne l'est pas.`
      );
      console.log(
        '[PG PRIVILEGE AUDIT] storage_operations : conséquence "refus par défaut" vérifiée concrètement par insertion/lecture réelle.'
      );
    }
    for (const r of perTableReport) {
      if (r.table !== 'storage_operations' && r.roleConstrainedByRls) {
        assert.fail(
          `Le rôle "${serverRole}" est détecté comme réellement soumis à RLS sur "${r.table}" (ni propriétaire, ni BYPASSRLS, ni superuser), ` +
            `sans policy existante. Aucune vérification générique sûre de la conséquence "refus par défaut" n'est implémentée pour cette table ` +
            `(schéma de ligne minimale non défini ici) : ce cas doit être investigué manuellement plutôt que silencieusement validé.`
        );
      }
    }

    // E. Direct ACL grants via aclexplode(relacl) — PUBLIC is NOT an ordinary role: it has no row
    // in pg_roles, and in the ACL array it is represented by grantee = 0. We read this directly
    // from the catalog rather than relying solely on has_table_privilege's special-cased 'public'
    // argument. For anon/authenticated (only if they actually exist — never assumed) we check BOTH
    // the direct ACL (aclexplode, grantee = role oid) AND the effective privilege
    // (has_table_privilege, which also accounts for privileges inherited through role membership).
    // A direct/effective mismatch is logged explicitly rather than silently resolved either way.
    const PUBLIC_GRANTEE_OID = 0;

    async function fetchDirectAclPrivileges(table: string): Promise<Map<number, Set<string>>> {
      const rows = await pgDb.queryAll<{ grantee: number; privilege_type: string }>(
        `SELECT a.grantee, a.privilege_type
         FROM pg_class c, aclexplode(c.relacl) a
         WHERE c.oid = ?::regclass`,
        [`public.${table}`]
      );
      const byGrantee = new Map<number, Set<string>>();
      for (const row of rows) {
        const set = byGrantee.get(row.grantee) ?? new Set<string>();
        set.add(row.privilege_type);
        byGrantee.set(row.grantee, set);
      }
      return byGrantee;
    }

    async function lookupRoleOid(roleName: string): Promise<number | null> {
      const row = await pgDb.queryOne<{ oid: number }>('SELECT oid FROM pg_roles WHERE rolname = ?', [roleName]);
      return row ? Number(row.oid) : null;
    }

    const anonOid = await lookupRoleOid('anon');
    if (anonOid === null) {
      console.log('[PG PRIVILEGE AUDIT] rôle "anon" absent de cet environnement de test — non vérifié, non supposé.');
    }
    const authenticatedOid = await lookupRoleOid('authenticated');
    if (authenticatedOid === null) {
      console.log(
        '[PG PRIVILEGE AUDIT] rôle "authenticated" absent de cet environnement de test — non vérifié, non supposé.'
      );
    }

    // has_table_privilege/has_schema_privilege accept the literal (lowercase) string 'public' as
    // the PUBLIC pseudo-role argument — this is documented PostgreSQL behaviour, not a role
    // lookup, and is used here only for the EFFECTIVE-privilege cross-check, never alone.
    const namedRolesToProbe: Array<{ label: string; effectiveArg: string; aclOid: number }> = [
      { label: 'public', effectiveArg: 'public', aclOid: PUBLIC_GRANTEE_OID },
    ];
    if (anonOid !== null) namedRolesToProbe.push({ label: 'anon', effectiveArg: 'anon', aclOid: anonOid });
    if (authenticatedOid !== null) {
      namedRolesToProbe.push({ label: 'authenticated', effectiveArg: 'authenticated', aclOid: authenticatedOid });
    }

    for (const { label, effectiveArg, aclOid } of namedRolesToProbe) {
      const schemaUsageEffective = await pgDb.queryOne<{ has: boolean }>(
        "SELECT has_schema_privilege(?, 'public', 'USAGE') AS has",
        [effectiveArg]
      );
      assert.equal(
        schemaUsageEffective?.has,
        false,
        `${label} ne doit avoir aucun privilège USAGE effectif (direct ou hérité) sur le schéma public`
      );

      for (const table of SENSITIVE_TABLES) {
        const directAcl = await fetchDirectAclPrivileges(table);
        const directPrivs = directAcl.get(aclOid) ?? new Set<string>();

        for (const priv of ['SELECT', 'INSERT', 'UPDATE', 'DELETE'] as const) {
          const hasDirect = directPrivs.has(priv);

          const effectiveRow = await pgDb.queryOne<{ has: boolean }>(
            `SELECT has_table_privilege(?, ?, ?) AS has`,
            [effectiveArg, `public.${table}`, priv]
          );
          const hasEffective = Boolean(effectiveRow?.has);

          if (hasDirect !== hasEffective) {
            console.log(
              `[PG PRIVILEGE AUDIT] divergence direct/effectif pour ${label} sur public.${table} (${priv}) : ` +
                `ACL directe (aclexplode, grantee=${aclOid})=${hasDirect}, effectif (has_table_privilege, héritage inclus)=${hasEffective}`
            );
          }

          // The EFFECTIVE privilege is what actually governs real-world access (it already
          // accounts for privileges inherited through role membership), so it is the one
          // asserted. A direct/effective mismatch above is still surfaced, never silenced.
          assert.equal(
            hasEffective,
            false,
            `${label} ne doit avoir aucun privilège effectif ${priv} sur public.${table}`
          );
        }
      }
    }

    // F. Server role's OWN effective privileges, for all 13 sensitive tables — the worker and the
    // application genuinely need these; absence here would be a functional regression, not a
    // security win. Checked for USAGE on schema public and SELECT/INSERT/UPDATE/DELETE per table.
    const serverSchemaUsage = await pgDb.queryOne<{ has: boolean }>(
      "SELECT has_schema_privilege(?, 'public', 'USAGE') AS has",
      [serverRole]
    );
    assert.equal(
      serverSchemaUsage?.has,
      true,
      `Le rôle serveur "${serverRole}" doit disposer du privilège USAGE sur le schéma public`
    );

    for (const table of SENSITIVE_TABLES) {
      for (const priv of ['SELECT', 'INSERT', 'UPDATE', 'DELETE'] as const) {
        const row = await pgDb.queryOne<{ has: boolean }>(
          `SELECT has_table_privilege(?, ?, ?) AS has`,
          [serverRole, `public.${table}`, priv]
        );
        assert.equal(
          row?.has,
          true,
          `Le rôle serveur "${serverRole}" doit disposer du privilège ${priv} sur public.${table}`
        );
      }
    }
    // storage_operations is the one table whose worker-critical privileges (SELECT to poll/claim,
    // UPDATE to transition status, INSERT to enqueue) are also exercised end-to-end by the
    // adjacent "PostgreSQL STORAGE OUTBOX" test in this same file — the checks above are the
    // direct privilege-level counterpart to that behavioural proof.

    // G. service_role (Supabase platform role) — OBSERVATIONAL ONLY. Unlike PUBLIC/anon/authenticated,
    // this role is never assumed to exist, and its privileges are never held to the deny-by-default
    // expectations that apply to those three: service_role exists specifically to be granted broad,
    // RLS-bypassing access by Supabase's own platform conventions, so finding it present and
    // privileged is not a failure here — it is simply recorded, exactly as found, for a human to
    // review. This application's own server code never uses service_role (verified statically: no
    // reference to it anywhere outside this test/documentation), so nothing below asserts pass/fail
    // on its values — only its presence/absence and its real privileges are logged.
    const serviceRoleOid = await lookupRoleOid('service_role');
    if (serviceRoleOid === null) {
      console.log(
        '[PG PRIVILEGE AUDIT] rôle "service_role" absent de cet environnement de test — non vérifié, non supposé.'
      );
    } else {
      const serviceRoleAttrs = await pgDb.queryOne<{ rolsuper: boolean; rolbypassrls: boolean }>(
        'SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = ?',
        ['service_role']
      );
      assert.ok(serviceRoleAttrs, 'service_role doit être visible dans pg_roles puisque son oid a été résolu');
      console.log(
        `[PG PRIVILEGE AUDIT] service_role : rolsuper=${serviceRoleAttrs!.rolsuper} rolbypassrls=${serviceRoleAttrs!.rolbypassrls}`
      );

      const serviceSchemaUsage = await pgDb.queryOne<{ has: boolean }>(
        "SELECT has_schema_privilege('service_role', 'public', 'USAGE') AS has"
      );
      console.log(
        `[PG PRIVILEGE AUDIT] service_role : USAGE effectif sur schema public=${Boolean(serviceSchemaUsage?.has)}`
      );

      for (const table of SENSITIVE_TABLES) {
        const owner = ownerByTable.get(table);
        const directAcl = await fetchDirectAclPrivileges(table);
        const serviceDirectPrivs = directAcl.get(serviceRoleOid) ?? new Set<string>();
        const publicDirectPrivs = directAcl.get(PUBLIC_GRANTEE_OID) ?? new Set<string>();

        for (const priv of ['SELECT', 'INSERT', 'UPDATE', 'DELETE'] as const) {
          const hasDirect = serviceDirectPrivs.has(priv);
          const grantedToPublic = publicDirectPrivs.has(priv);
          const effectiveRow = await pgDb.queryOne<{ has: boolean }>(
            `SELECT has_table_privilege('service_role', ?, ?) AS has`,
            [`public.${table}`, priv]
          );
          const hasEffective = Boolean(effectiveRow?.has);
          // Effective-but-not-direct-and-not-via-PUBLIC means the privilege reaches service_role
          // only through membership in some other role (role inheritance), never asserted — logged.
          const viaRoleMembershipOnly = hasEffective && !hasDirect && !grantedToPublic;

          console.log(
            `[PG PRIVILEGE AUDIT] service_role sur public.${table} (${priv}, propriétaire=${owner}) : ` +
              `direct=${hasDirect} viaPUBLIC=${grantedToPublic} viaAppartenanceRole=${viaRoleMembershipOnly} effectif=${hasEffective}`
          );
        }
      }

      const serviceSequenceRows = await pgDb.queryAll<{ sequencename: string }>(
        "SELECT sequencename FROM pg_sequences WHERE schemaname = 'public'"
      );
      for (const seq of serviceSequenceRows) {
        const row = await pgDb.queryOne<{ has: boolean }>(
          `SELECT has_sequence_privilege('service_role', ?, 'USAGE') AS has`,
          [`public.${seq.sequencename}`]
        );
        console.log(
          `[PG PRIVILEGE AUDIT] service_role sur sequence public.${seq.sequencename} : USAGE effectif=${Boolean(row?.has)}`
        );
      }

      // Only the trigger functions introduced by this project's own migrations (003) are relevant
      // here — not every function PostgreSQL/Supabase may have installed in public.
      const serviceFunctionRows = await pgDb.queryAll<{ oid: number; proname: string }>(
        `SELECT p.oid, p.proname
         FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'public'
           AND p.proname IN ('enforce_doc_req_linked_doc_same_case', 'enforce_sale_proof_history_same_case')`
      );
      for (const fn of serviceFunctionRows) {
        const row = await pgDb.queryOne<{ has: boolean }>(
          `SELECT has_function_privilege('service_role', ?, 'EXECUTE') AS has`,
          [fn.oid]
        );
        console.log(
          `[PG PRIVILEGE AUDIT] service_role sur fonction public.${fn.proname} : EXECUTE effectif=${Boolean(row?.has)}`
        );
      }
    }

    const forceRlsTables = perTableReport.filter((r) => r.relforcerowsecurity).map((r) => r.table);
    console.log(
      `[PG PRIVILEGE AUDIT] résumé : policies=${policies.length}, tables sensibles avec FORCE ROW LEVEL SECURITY=${forceRlsTables.length ? forceRlsTables.join(',') : 'aucune'}`
    );

    // 5. Verify all 43 performance indexes exist (37 pre-existing + 1 added by migration 011 for media_editorial_history
    //    + 2 added by migration 012: idx_hermes_actions_status_proposed, idx_hermes_actions_case
    //    + 3 added by migration 015: idx_property_diagnostics_case, idx_sale_conditions_case, idx_sale_milestones_case;
    //    the uq_* indexes are unique indexes and do not match 'idx_%')
    const idxRows = await pgDb.queryAll<{ indexname: string }>(
      "SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname LIKE 'idx_%'"
    );
    assert.equal(idxRows.length, 43, `Attendu 43 index idx_*, trouvé ${idxRows.length}`);

    // 6. Verify foreign key constraints & transaction rollback on error
    await assert.rejects(
      pgDb.transaction(async (tx) => {
        await tx.execute(
          "INSERT INTO users (id, email, password_hash, full_name, role) VALUES ('u-tx-test', 'tx@exemple.fr', 'hash', 'Tx Test', 'user')"
        );
        // Invalid FK owner_user_id must fail and roll back u-tx-test too
        await tx.execute(
          "INSERT INTO cases (id, reference, owner_user_id, title, case_type, territory, commune, workflow_stage) VALUES ('c-bad', 'REF-BAD', 'non-existent-owner', 'Bad', 'indivision', 'Guadeloupe', 'Les Abymes', 'COLLECTE')"
        );
      })
    );
    const rolledBackUser = await pgDb.queryOne('SELECT id FROM users WHERE id = ?', ['u-tx-test']);
    assert.equal(rolledBackUser, null, 'Transaction rollback must undo u-tx-test when FK fails');

    // 6b. Critical business writes must roll back when their audit insert fails.
    await pgDb.execute(
      "INSERT INTO users (id, email, password_hash, full_name, role) VALUES (?, ?, ?, ?, ?)",
      ['u-audit-atomicity', 'audit-atomicity@example.test', 'hash', 'Audit Atomicity', 'user']
    );
    await pgDb.execRaw(`
      CREATE OR REPLACE FUNCTION public.test_fail_audit_insert() RETURNS trigger
      LANGUAGE plpgsql AS $audit_test$
      BEGIN
        RAISE EXCEPTION 'forced audit failure for atomicity test';
      END;
      $audit_test$;
      CREATE TRIGGER test_fail_audit_insert
      BEFORE INSERT ON public.audit_logs
      FOR EACH ROW EXECUTE FUNCTION public.test_fail_audit_insert();
    `);
    try {
      await assert.rejects(
        pgDb.transaction(async (tx) => {
          await tx.execute('UPDATE users SET full_name = ? WHERE id = ?', ['SHOULD_ROLL_BACK', 'u-audit-atomicity']);
          await writeAuditLog({
            actorUserId: 'u-audit-atomicity',
            actorRole: 'user',
            action: 'ATOMICITY_TEST',
            resourceType: 'user',
            resourceId: 'u-audit-atomicity',
            client: tx,
          });
        }),
        /AUDIT_LOG_FAILURE/
      );
      const atomicityUser = await pgDb.queryOne<{ full_name: string }>(
        'SELECT full_name FROM users WHERE id = ?',
        ['u-audit-atomicity']
      );
      assert.equal(atomicityUser?.full_name, 'Audit Atomicity', 'PostgreSQL must roll back business write on audit failure');
      const atomicityAudit = await pgDb.queryOne(
        'SELECT id FROM audit_logs WHERE action = ? AND resource_id = ?',
        ['ATOMICITY_TEST', 'u-audit-atomicity']
      );
      assert.equal(atomicityAudit, null, 'Failed PostgreSQL audit insert must not persist');
    } finally {
      await pgDb.execRaw('DROP TRIGGER IF EXISTS test_fail_audit_insert ON public.audit_logs; DROP FUNCTION IF EXISTS public.test_fail_audit_insert();');
      await pgDb.execute('DELETE FROM users WHERE id = ?', ['u-audit-atomicity']);
    }

    // 7. Isolated SQLite -> PostgreSQL migration on a copy of existing DB (or isolated populated copy)
    const sqliteCopyPath = path.join(tmpDir, 'source-copy.db');
    const devDbPath = path.resolve(process.cwd(), 'data', 'platform.db');
    if (fs.existsSync(devDbPath)) {
      fs.copyFileSync(devDbPath, sqliteCopyPath);
    }

    const sqliteSource = createDbAdapter({ dialect: 'sqlite', sqlitePath: sqliteCopyPath });
    try {
      await initDatabaseSchema(sqliteSource);
      await seedDatabaseIfEmpty(sqliteSource);

      const summary = await migrateSqliteToPostgres({ sourceDb: sqliteSource, targetDb: pgDb });
      for (const table of TABLE_COPY_ORDER) {
        assert.equal(
          summary[table].targetCount,
          summary[table].sourceCount,
          `Table ${table}: source=${summary[table].sourceCount} !== target=${summary[table].targetCount}`
        );
      }

      // Compare IDs, relations and sensitive columns
      const srcUsers = await sqliteSource.queryAll<{ id: string; email: string; password_hash: string }>(
        'SELECT id, email, password_hash FROM users ORDER BY id ASC'
      );
      const pgUsers = await pgDb.queryAll<{ id: string; email: string; password_hash: string }>(
        'SELECT id, email, password_hash FROM users ORDER BY id ASC'
      );
      assert.deepEqual(pgUsers, srcUsers);
    } finally {
      await sqliteSource.close();
    }

    // 8. Real application queries executed directly against PostgreSQL
    setDbAdapterForTesting(pgDb);
    try {
      const facCases = await listCasesForActor({ id: 'facilitator-jm', role: 'facilitator' });
      assert.ok(facCases.length >= 3);
      const detail = await getCaseDetail('case-gp-001');
      assert.ok(detail);
      assert.equal(typeof detail.createdAt, 'string');
      assert.ok(detail.createdAt.includes('T'), 'TIMESTAMPTZ must normalize to ISO-8601 string');
      await recomputeCaseMetrics('case-gp-001');
      const obs = await getObservatoireStats();
      assert.ok(obs.totalCases >= 3);
    } finally {
      setDbAdapterForTesting(null);
    }
  } finally {
    await pgDb.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('PostgreSQL STORAGE OUTBOX: rollback transactionnel, FOR UPDATE SKIP LOCKED concurrent, reprise crash et protection objets référencés', async (t) => {
  assertDestructiveTestEnvironmentSafe(guardContext);

  if (!testPgUrl) {
    t.skip('TEST_DATABASE_URL non configuré : validation réelle PostgreSQL storage_operations bloquée par configuration (aucun faux succès).');
    return;
  }

  const pgDb1 = createDbAdapter({ dialect: 'postgres', connectionString: testPgUrl });
  const pgDb2 = createDbAdapter({ dialect: 'postgres', connectionString: testPgUrl });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'patrimoine-pg-outbox-'));

  try {
    await verifyPgServerTestTargetIdentity(pgDb1, guardContext);
    await runMigrationsUp(pgDb1);
    await pgDb1.execute('DELETE FROM storage_operations');

    // 1. Outbox enqueue inside a failing business transaction must roll back completely
    const rolledKey = `cases/case-pg-rb/docs/doc-rb/rolled_${crypto.randomUUID().slice(0, 6)}.enc`;
    await assert.rejects(
      pgDb1.transaction(async (tx) => {
        await enqueueStorageOperation(tx, {
          operationType: 'DELETE_OBJECT',
          backend: 'local-encrypted',
          storageKey: rolledKey,
        });
        await tx.execute(
          "INSERT INTO cases (id, reference, owner_user_id, title, case_type, territory, commune, workflow_stage) VALUES ('c-outbox-rb', 'REF-OB-RB', 'missing-user', 'Bad', 'indivision', 'Guadeloupe', 'Les Abymes', 'COLLECTE')"
        );
      })
    );
    const rolledOp = await pgDb1.queryOne('SELECT id FROM storage_operations WHERE storage_key = ?', [rolledKey]);
    assert.equal(rolledOp, null, 'Rollback transaction métier doit annuler insertion outbox PostgreSQL');

    // 2. Concurrent FOR UPDATE SKIP LOCKED with 2 distinct PostgreSQL pools -> zero double execution
    const keys: string[] = [];
    for (let i = 0; i < 6; i += 1) {
      const k = `cases/case-pg-conc/docs/d${i}/file_${i}_${crypto.randomUUID().slice(0, 6)}.enc`;
      keys.push(k);
      await enqueueStorageOperation(pgDb1, {
        operationType: 'DELETE_OBJECT',
        backend: 'local-encrypted',
        storageKey: k,
      });
    }

    const executionsByKey = new Map<string, number>();
    const makeTrackingDeleteFn = () => async (_backend: string, key: string) => {
      executionsByKey.set(key, (executionsByKey.get(key) ?? 0) + 1);
      await new Promise((resolve) => setTimeout(resolve, 25));
    };

    const [rep1, rep2] = await Promise.all([
      runStorageOutboxWorker({
        db: pgDb1,
        workerId: 'pg-worker-1',
        batchSize: 2,
        maxBatches: 5,
        deleteFn: makeTrackingDeleteFn(),
      }),
      runStorageOutboxWorker({
        db: pgDb2,
        workerId: 'pg-worker-2',
        batchSize: 2,
        maxBatches: 5,
        deleteFn: makeTrackingDeleteFn(),
      }),
    ]);

    assert.equal(rep1.completed + rep2.completed, 6);
    assert.equal(rep1.lockLost + rep2.lockLost, 0);
    for (const k of keys) {
      assert.equal(executionsByKey.get(k), 1, `Aucune double exécution autorisée sur ${k}`);
    }

    // 3. Stale lock reclaim after simulated crash in PROCESSING
    const staleKey = `cases/case-pg-stale/docs/d-stale/stale_${crypto.randomUUID().slice(0, 6)}.enc`;
    const staleEnq = await enqueueStorageOperation(pgDb1, {
      operationType: 'DELETE_OBJECT',
      backend: 'local-encrypted',
      storageKey: staleKey,
    });
    assert.ok(staleEnq);
    await pgDb1.execute(
      `UPDATE storage_operations
       SET status = 'PROCESSING', attempts = 1, locked_at = ?, locked_by = 'crashed-pg-worker'
       WHERE id = ?`,
      [new Date(Date.now() - 3600_000).toISOString(), staleEnq.operation.id]
    );
    const reclaimReport = await runStorageOutboxWorker({
      db: pgDb1,
      lockTimeoutMs: 60_000,
      deleteFn: async () => undefined,
    });
    assert.equal(reclaimReport.reclaimedToPending, 1);
    assert.equal(reclaimReport.completed, 1);

    // 4. Referenced object in PostgreSQL documents MUST NEVER be deleted by outbox worker
    const activeDoc = await pgDb1.queryOne<{ id: string; storage_key: string | null; storage_path: string }>(
      'SELECT id, storage_key, storage_path FROM documents WHERE deleted_at IS NULL LIMIT 1'
    );
    if (activeDoc) {
      const refKey = activeDoc.storage_key || activeDoc.storage_path;
      let refDeleted = false;
      const refEnq = await enqueueStorageOperation(pgDb1, {
        operationType: 'DELETE_OBJECT',
        backend: 'local-encrypted',
        storageKey: refKey,
        documentId: activeDoc.id,
      });
      assert.ok(refEnq);
      const refRep = await runStorageOutboxWorker({
        db: pgDb1,
        operationIds: [refEnq.operation.id],
        deleteFn: async () => {
          refDeleted = true;
        },
      });
      assert.equal(refDeleted, false);
      assert.equal(refRep.abortedReferenced, 1);
    }
  } finally {
    await pgDb1.close();
    await pgDb2.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
