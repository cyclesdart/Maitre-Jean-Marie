import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareHermesTestEnv } from './hermes-helpers';

const { sqlitePath } = prepareHermesTestEnv('hermes-ready');

import { createDbAdapter, getDb, initDatabaseSchema, seedDatabaseIfEmpty, setDbAdapterForTesting } from '../server/db';
import { runHermesForCase } from '../server/hermes/loop';
import { FakeHermesModel } from '../server/hermes/model';
import { decideAction, executeAction, listHermesActions, proposeAction } from '../server/hermes/queue';
import { runHermesTool } from '../server/hermes/tools';
import { evaluateTransmissionReadiness } from '../src/shared/workflow';
import { getCaseDetail } from '../server/repository';

const READY = 'case-mq-002';
const TRANSMITTED = 'case-fr-003';
const NOT_READY = 'case-gp-001';
const fac = { id: 'facilitator-jm', role: 'facilitator' as const };

test.before(async () => {
  const adapter = createDbAdapter({ dialect: 'sqlite', sqlitePath });
  setDbAdapterForTesting(adapter);
  await initDatabaseSchema(adapter);
  await seedDatabaseIfEmpty(adapter);
  // On rend le dossier READY prêt : toutes ses pièces obligatoires validées par un humain.
  // (équivalent d'un facilitateur qui a levé l'exception et validé les pièces).
  await getDb().execute(`UPDATE document_requirements SET status = 'HUMAN_VALIDATED' WHERE case_id = ?`, [READY]);
  await getDb().execute(`UPDATE documents SET validation_state = 'HUMAN_VALIDATED' WHERE case_id = ?`, [READY]);
  await getDb().execute(`UPDATE cases SET is_blocked = 0, blocked_reason = NULL, exception_count = 0 WHERE id = ?`, [READY]);
});

test('precondition: READY is ready, NOT_READY is not', async () => {
  const rr = evaluateTransmissionReadiness((await getCaseDetail(READY))!);
  assert.equal(rr.ready, true, JSON.stringify(rr.reasons));
  assert.equal(evaluateTransmissionReadiness((await getCaseDetail(NOT_READY))!).ready, false);
});

test('the default model proposes READY_FOR_INSTRUCTION for a ready case, and only that', async () => {
  const r = await runHermesForCase({ caseId: READY });
  assert.equal(r.status, 'completed');
  assert.deepEqual(r.proposals.map((p) => p.actionType), ['READY_FOR_INSTRUCTION']);
  const [a] = await listHermesActions({ caseId: READY });
  assert.equal(a.status, 'PROPOSED');
  assert.equal(a.proposedBy, 'hermes');
});

test('a transmitted case is refused even though its checklist is complete', async () => {
  assert.equal(evaluateTransmissionReadiness((await getCaseDetail(TRANSMITTED))!).ready, true);
  await assert.rejects(
    () => runHermesTool({ caseId: TRANSMITTED, modelName: 'm' }, { name: 'propose_ready_for_instruction', input: {} }),
    /déjà transmis/
  );
});

test('a case that is not ready gets no READY proposal from the model', async () => {
  const r = await runHermesForCase({ caseId: NOT_READY });
  assert.ok(!r.proposals.some((p) => p.actionType === 'READY_FOR_INSTRUCTION'));
});

test('the tool refuses to propose for a case that is not ready, even if the model insists', async () => {
  await assert.rejects(
    () => runHermesTool({ caseId: NOT_READY, modelName: 'm' }, { name: 'propose_ready_for_instruction', input: {} }),
    /pas prêt/
  );
  const liar = new FakeHermesModel(() => ({ toolCalls: [{ name: 'propose_ready_for_instruction', input: {} }] }));
  const r = await runHermesForCase({ caseId: NOT_READY, model: liar });
  assert.equal(r.status, 'failed');
  assert.equal((await listHermesActions({ caseId: NOT_READY })).filter((a) => a.actionType === 'READY_FOR_INSTRUCTION').length, 0);
});

test('only one open READY proposal per case: a second run creates nothing', async () => {
  const r = await runHermesForCase({ caseId: READY });
  assert.equal(r.proposals.filter((p) => p.created).length, 0);
  const rows = (await listHermesActions({ caseId: READY })).filter((a) => a.actionType === 'READY_FOR_INSTRUCTION');
  assert.equal(rows.length, 1);
  const direct = await proposeAction({ caseId: READY, actionType: 'READY_FOR_INSTRUCTION', payload: {}, model: 'm' });
  assert.equal(direct.created, false);
  assert.equal(direct.reason, 'OPEN_PROPOSAL_EXISTS');
});

test('approving takes note only: no case state, status or message changes', async () => {
  const [a] = (await listHermesActions({ caseId: READY })).filter((x) => x.actionType === 'READY_FOR_INSTRUCTION');
  const before = await getDb().queryOne<{ workflow_stage: string; n: number }>(
    `SELECT workflow_stage, (SELECT COUNT(*) FROM chatbot_messages WHERE case_id = ?) AS n FROM cases WHERE id = ?`,
    [READY, READY]
  );
  const tBefore = (await getDb().queryOne<{ n: number }>('SELECT COUNT(*) AS n FROM transmissions'))!.n;
  await decideAction({ id: a.id, decision: 'approve', actor: fac });
  const done = await executeAction({ id: a.id, actor: fac });
  assert.equal(done.status, 'EXECUTED');
  const after = await getDb().queryOne<{ workflow_stage: string; n: number }>(
    `SELECT workflow_stage, (SELECT COUNT(*) FROM chatbot_messages WHERE case_id = ?) AS n FROM cases WHERE id = ?`,
    [READY, READY]
  );
  assert.deepEqual(after, before);
  assert.equal((await getDb().queryOne<{ n: number }>('SELECT COUNT(*) AS n FROM transmissions'))!.n, tBefore);
});

test('after an executed proposal, no new one inside the minimum interval', async () => {
  const r = await proposeAction({ caseId: READY, actionType: 'READY_FOR_INSTRUCTION', payload: {}, model: 'm' });
  assert.equal(r.created, false);
  assert.equal(r.reason, 'RECENTLY_EXECUTED');
});

test('a rejected proposal is not re-proposed right away', async () => {
  // Règle de file seule : on passe par proposeAction (la vérification de préparation est dans l'outil).
  const created = await proposeAction({ caseId: NOT_READY, actionType: 'READY_FOR_INSTRUCTION', payload: {}, model: 'm' });
  assert.equal(created.created, true);
  await decideAction({ id: created.id!, decision: 'reject', actor: fac, note: 'pas maintenant' });
  const again = await proposeAction({ caseId: NOT_READY, actionType: 'READY_FOR_INSTRUCTION', payload: {}, model: 'm' });
  assert.equal(again.created, false);
  assert.equal(again.reason, 'RECENTLY_REJECTED');
});

test('migration 013 accepts the new type and still refuses unknown types', async () => {
  await assert.rejects(
    () =>
      getDb().execute(
        `INSERT INTO hermes_actions (id, case_id, action_type, payload_json, idempotency_key, proposed_at) VALUES ('x', ?, 'UPDATE_STATUS', '{}', 'k-x', ?)`,
        [READY, new Date().toISOString()]
      )
  );
});
