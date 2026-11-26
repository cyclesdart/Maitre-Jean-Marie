import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareHermesTestEnv } from './hermes-helpers';

const { sqlitePath } = prepareHermesTestEnv('hermes-authz');

import { createDbAdapter, getDb, initDatabaseSchema, seedDatabaseIfEmpty, setDbAdapterForTesting } from '../server/db';

test.before(async () => {
  const adapter = createDbAdapter({ dialect: 'sqlite', sqlitePath });
  setDbAdapterForTesting(adapter);
  await initDatabaseSchema(adapter);
  await seedDatabaseIfEmpty(adapter);
});

import { decideAction, executeAction, proposeAction } from '../server/hermes/queue';
import { runHermesTool } from '../server/hermes/tools';

async function propose(finding: 'MISSING_REQUIRED' | 'EXCEPTION_PENDING' | 'LOW_COMPLETENESS' = 'MISSING_REQUIRED') {
  return proposeAction({ caseId: 'case-gp-001', actionType: 'CHECKLIST_REVIEW', payload: { findings: [finding] }, model: 'm' });
}

test('heirs and notaries cannot approve, reject or execute', async () => {
  const { id } = await propose();
  for (const actor of [
    { id: 'user-nadia', role: 'user' as const },
    { id: 'pro-notaire', role: 'professional' as const },
  ]) {
    await assert.rejects(() => decideAction({ id: id!, decision: 'approve', actor }), /réservée|refusé/i);
    await assert.rejects(() => decideAction({ id: id!, decision: 'reject', actor }), /réservée|refusé/i);
    await assert.rejects(() => executeAction({ id: id!, actor }), /réservée|refusé/i);
  }
});

test('a tool call cannot reach a case other than the session case', async () => {
  await assert.rejects(
    () => runHermesTool({ caseId: 'case-gp-001', modelName: 'm' }, { name: 'get_case_snapshot', input: { caseId: 'case-mq-002' } }),
    /dossier de la session/
  );
  const a = await getDb().queryOne<{ n: number }>(`SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'HERMES_SCOPE_VIOLATION'`);
  assert.equal(a!.n, 1);
});

test('a disabled facilitator account cannot decide', async () => {
  const { id } = await propose('EXCEPTION_PENDING');
  await getDb().execute(`UPDATE users SET disabled_at = ? WHERE id = 'facilitator-jm'`, [new Date().toISOString()]);
  await assert.rejects(() => decideAction({ id: id!, decision: 'approve', actor: { id: 'facilitator-jm', role: 'facilitator' } }), /désactivé|refusé/i);
  await getDb().execute(`UPDATE users SET disabled_at = NULL WHERE id = 'facilitator-jm'`);
});

test('execution stays blocked while Hermes is disabled; approval is kept', async () => {
  const p = await proposeAction({ caseId: 'case-mq-002', actionType: 'CHECKLIST_REVIEW', payload: { findings: ['CASE_BLOCKED'] }, model: 'm' });
  const actor = { id: 'facilitator-jm', role: 'facilitator' as const };
  await decideAction({ id: p.id!, decision: 'approve', actor });
  const saved = process.env.HERMES_ENABLED;
  process.env.HERMES_ENABLED = 'false';
  await assert.rejects(() => executeAction({ id: p.id!, actor }), /désactivé/);
  process.env.HERMES_ENABLED = saved;
  const row = await getDb().queryOne<{ status: string }>('SELECT status FROM hermes_actions WHERE id = ?', [p.id]);
  assert.equal(row!.status, 'APPROVED');
});
