import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareHermesTestEnv } from './hermes-helpers';

const { sqlitePath } = prepareHermesTestEnv('hermes-queue');

import { createDbAdapter, getDb, initDatabaseSchema, seedDatabaseIfEmpty, setDbAdapterForTesting } from '../server/db';
import { acquireCaseLock, buildIdempotencyKey, decideAction, executeAction, getHermesAction, proposeAction, releaseCaseLock } from '../server/hermes/queue';
import { canTransitionHermesAction } from '../server/hermes/types';

const CASE = 'case-gp-001';
const fac = { id: 'facilitator-jm', role: 'facilitator' as const };

test.before(async () => {
  const adapter = createDbAdapter({ dialect: 'sqlite', sqlitePath });
  setDbAdapterForTesting(adapter);
  await initDatabaseSchema(adapter);
  await seedDatabaseIfEmpty(adapter);
});

async function missingCodes(): Promise<string[]> {
  const rows = await getDb().queryAll<{ code: string }>(
    `SELECT code FROM document_requirements WHERE case_id = ? AND required = 1 AND status IN ('MISSING','REJECTED')`,
    [CASE]
  );
  return rows.map((r) => r.code);
}

test('transitions: PROPOSED -> APPROVED|REJECTED only; terminal states are final', () => {
  assert.equal(canTransitionHermesAction('PROPOSED', 'APPROVED'), true);
  assert.equal(canTransitionHermesAction('PROPOSED', 'EXECUTED'), false);
  assert.equal(canTransitionHermesAction('APPROVED', 'EXECUTED'), true);
  assert.equal(canTransitionHermesAction('EXECUTED', 'APPROVED'), false);
  assert.equal(canTransitionHermesAction('REJECTED', 'APPROVED'), false);
});

test('idempotency key is deterministic and order-independent', () => {
  const a = buildIdempotencyKey('c1', 'REMINDER', { codes: ['a', 'b'], t: 1 }, 5);
  const b = buildIdempotencyKey('c1', 'REMINDER', { t: 1, codes: ['a', 'b'] }, 5);
  assert.equal(a, b);
  assert.notEqual(a, buildIdempotencyKey('c1', 'REMINDER', { codes: ['a', 'b'], t: 1 }, 6));
});

test('propose writes a PROPOSED row; a second reminder is de-duplicated', async () => {
  const codes = await missingCodes();
  assert.ok(codes.length > 0, 'seed case must have missing documents');
  const first = await proposeAction({ caseId: CASE, actionType: 'REMINDER', payload: { template: 'MISSING_DOCS', requirementCodes: codes }, model: 'fake-hermes-v1' });
  assert.equal(first.created, true);
  assert.equal((await getHermesAction(first.id!))!.status, 'PROPOSED');
  const second = await proposeAction({ caseId: CASE, actionType: 'REMINDER', payload: { template: 'MISSING_DOCS', requirementCodes: codes }, model: 'fake-hermes-v1' });
  assert.equal(second.created, false);
  assert.equal(second.reason, 'OPEN_PROPOSAL_EXISTS');
});

test('same key in same window never creates a duplicate row (non-reminder)', async () => {
  const p = { findings: ['MISSING_REQUIRED'] };
  const a = await proposeAction({ caseId: CASE, actionType: 'CHECKLIST_REVIEW', payload: p, model: 'm' });
  const b = await proposeAction({ caseId: CASE, actionType: 'CHECKLIST_REVIEW', payload: p, model: 'm' });
  assert.equal(a.created, true);
  assert.equal(b.created, false);
  assert.equal(b.reason, 'DUPLICATE_KEY');
});

test('approve then execute sends exactly one fixed-template reminder; replay is refused', async () => {
  const open = await getDb().queryOne<{ id: string }>(`SELECT id FROM hermes_actions WHERE case_id = ? AND action_type = 'REMINDER' AND status = 'PROPOSED'`, [CASE]);
  const id = open!.id;
  const approved = await decideAction({ id, decision: 'approve', actor: fac });
  assert.equal(approved.status, 'APPROVED');
  assert.equal(approved.decidedBy, fac.id);
  const executed = await executeAction({ id, actor: fac });
  assert.equal(executed.status, 'EXECUTED');
  const msgs = await getDb().queryAll<{ body: string; is_reminder: number }>(`SELECT body, is_reminder FROM chatbot_messages WHERE case_id = ? AND sender_name = 'Relance'`, [CASE]);
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].is_reminder, 1);
  assert.match(msgs[0].body, /^Rappel : il manque encore \d+ document\(s\)/);
  await assert.rejects(() => executeAction({ id, actor: fac }), /approuvée/);
  await assert.rejects(() => decideAction({ id, decision: 'reject', actor: fac }), /refusée/);
});

test('reminder is not re-proposed right after an executed one', async () => {
  const r = await proposeAction({ caseId: CASE, actionType: 'REMINDER', payload: { template: 'MISSING_DOCS', requirementCodes: await missingCodes() }, model: 'm' });
  assert.equal(r.created, false);
  assert.equal(r.reason, 'RECENTLY_EXECUTED');
});

test('per-case lock: second runner is refused until release', async () => {
  assert.equal(await acquireCaseLock('case-mq-002', 'runner-a'), true);
  assert.equal(await acquireCaseLock('case-mq-002', 'runner-b'), false);
  await releaseCaseLock('case-mq-002', 'runner-a');
  assert.equal(await acquireCaseLock('case-mq-002', 'runner-b'), true);
  await releaseCaseLock('case-mq-002', 'runner-b');
});
