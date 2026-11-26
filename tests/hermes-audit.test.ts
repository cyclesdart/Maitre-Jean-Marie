import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareHermesTestEnv } from './hermes-helpers';

const { sqlitePath } = prepareHermesTestEnv('hermes-audit');

import { createDbAdapter, getDb, initDatabaseSchema, seedDatabaseIfEmpty, setDbAdapterForTesting } from '../server/db';

test.before(async () => {
  const adapter = createDbAdapter({ dialect: 'sqlite', sqlitePath });
  setDbAdapterForTesting(adapter);
  await initDatabaseSchema(adapter);
  await seedDatabaseIfEmpty(adapter);
});

import { decideAction, executeAction, proposeAction } from '../server/hermes/queue';
import { setKillSwitch } from '../server/hermes/policy';

const fac = { id: 'facilitator-jm', role: 'facilitator' as const };

async function auditActions(resourceId: string): Promise<Array<{ action: string; actor_role: string | null; details_json: string | null }>> {
  return getDb().queryAll(`SELECT action, actor_role, details_json FROM audit_logs WHERE resource_id = ? ORDER BY created_at, rowid`, [resourceId]);
}

test('propose, approve, execute each write an audit line with the right actor role', async () => {
  const p = await proposeAction({ caseId: 'case-gp-001', actionType: 'CHECKLIST_REVIEW', payload: { findings: ['LOW_COMPLETENESS'] }, model: 'fake-hermes-v1' });
  await decideAction({ id: p.id!, decision: 'approve', actor: fac });
  await executeAction({ id: p.id!, actor: fac });
  const rows = await auditActions(p.id!);
  assert.deepEqual(rows.map((r) => r.action), ['HERMES_ACTION_PROPOSED', 'HERMES_ACTION_APPROVED', 'HERMES_ACTION_EXECUTED']);
  assert.deepEqual(rows.map((r) => r.actor_role), ['hermes', 'facilitator', 'facilitator']);
});

test('audit details never contain document content or personal data', async () => {
  const rows = await getDb().queryAll<{ details_json: string | null }>(`SELECT details_json FROM audit_logs WHERE action LIKE 'HERMES_%'`);
  assert.ok(rows.length > 0);
  for (const r of rows) assert.doesNotMatch(r.details_json ?? '', /Nadia|Deschamps|\.pdf|@/);
});

test('reject is audited', async () => {
  const p = await proposeAction({ caseId: 'case-mq-002', actionType: 'CHECKLIST_REVIEW', payload: { findings: ['CASE_BLOCKED'] }, model: 'm' });
  await decideAction({ id: p.id!, decision: 'reject', actor: fac, note: 'non pertinent' });
  assert.ok((await auditActions(p.id!)).some((r) => r.action === 'HERMES_ACTION_REJECTED'));
});

test('kill switch toggles are audited', async () => {
  await setKillSwitch({ on: true, actorUserId: 'admin-m432hz', actorRole: 'admin' });
  await setKillSwitch({ on: false, actorUserId: 'admin-m432hz', actorRole: 'admin' });
  const rows = await auditActions('kill_switch');
  assert.deepEqual(rows.map((r) => r.action), ['HERMES_KILL_SWITCH_ON', 'HERMES_KILL_SWITCH_OFF']);
});

test('fail-closed: if the audit write fails, no proposal row is created', async () => {
  await getDb().execute('ALTER TABLE audit_logs RENAME TO audit_logs_bak');
  try {
    await assert.rejects(
      () => proposeAction({ caseId: 'case-fr-003', actionType: 'CHECKLIST_REVIEW', payload: { findings: ['CASE_BLOCKED'] }, model: 'm' }),
      /AUDIT_LOG_FAILURE/
    );
  } finally {
    await getDb().execute('ALTER TABLE audit_logs_bak RENAME TO audit_logs');
  }
  const n = await getDb().queryOne<{ n: number }>(`SELECT COUNT(*) AS n FROM hermes_actions WHERE case_id = 'case-fr-003'`);
  assert.equal(n!.n, 0);
});
