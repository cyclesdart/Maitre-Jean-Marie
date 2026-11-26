import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareHermesTestEnv } from './hermes-helpers';

const { sqlitePath } = prepareHermesTestEnv('hermes-loop');

import { createDbAdapter, getDb, initDatabaseSchema, seedDatabaseIfEmpty, setDbAdapterForTesting } from '../server/db';

test.before(async () => {
  const adapter = createDbAdapter({ dialect: 'sqlite', sqlitePath });
  setDbAdapterForTesting(adapter);
  await initDatabaseSchema(adapter);
  await seedDatabaseIfEmpty(adapter);
});

import { runHermesForCase } from '../server/hermes/loop';
import { FakeHermesModel } from '../server/hermes/model';
import { acquireCaseLock, listHermesActions } from '../server/hermes/queue';
import { setKillSwitch } from '../server/hermes/policy';

async function caseState(id: string) {
  return getDb().queryOne<Record<string, unknown>>('SELECT workflow_stage, completeness_score, is_blocked FROM cases WHERE id = ?', [id]);
}

test('default fake model proposes a reminder and a checklist review, nothing else changes', async () => {
  const before = await caseState('case-gp-001');
  const tBefore = await getDb().queryOne<{ n: number }>('SELECT COUNT(*) AS n FROM transmissions');
  const r = await runHermesForCase({ caseId: 'case-gp-001' });
  assert.equal(r.status, 'completed');
  assert.deepEqual(r.proposals.map((p) => p.actionType).sort(), ['CHECKLIST_REVIEW', 'REMINDER']);
  const actions = await listHermesActions({ caseId: 'case-gp-001' });
  assert.ok(actions.every((a) => a.status === 'PROPOSED' && a.proposedBy === 'hermes'));
  assert.deepEqual(await caseState('case-gp-001'), before);
  const tAfter = await getDb().queryOne<{ n: number }>('SELECT COUNT(*) AS n FROM transmissions');
  assert.equal(tAfter!.n, tBefore!.n);
});

test('second run is idempotent: no new proposals', async () => {
  const r = await runHermesForCase({ caseId: 'case-gp-001' });
  assert.equal(r.status, 'completed');
  assert.equal(r.proposals.filter((p) => p.created).length, 0);
  assert.equal((await listHermesActions({ caseId: 'case-gp-001' })).length, 2);
});

test('step cap stops a model that never says done', async () => {
  process.env.HERMES_MAX_STEPS = '3';
  let calls = 0;
  const looping = new FakeHermesModel(() => {
    calls++;
    return { toolCalls: [{ name: 'list_missing_documents', input: {} }] };
  });
  const r = await runHermesForCase({ caseId: 'case-mq-002', model: looping });
  assert.equal(r.steps, 3);
  assert.equal(calls, 3);
  delete process.env.HERMES_MAX_STEPS;
});

test('disabled when HERMES_ENABLED is absent', async () => {
  const saved = process.env.HERMES_ENABLED;
  delete process.env.HERMES_ENABLED;
  assert.equal((await runHermesForCase({ caseId: 'case-fr-003' })).status, 'disabled');
  process.env.HERMES_ENABLED = saved;
});

test('kill switch in DB stops the run; flipping it back resumes', async () => {
  await setKillSwitch({ on: true, actorUserId: 'admin-m432hz', actorRole: 'admin' });
  assert.equal((await runHermesForCase({ caseId: 'case-fr-003' })).status, 'disabled');
  await setKillSwitch({ on: false, actorUserId: 'admin-m432hz', actorRole: 'admin' });
  assert.notEqual((await runHermesForCase({ caseId: 'case-fr-003' })).status, 'disabled');
});

test('unknown case and locked case are reported, not processed', async () => {
  assert.equal((await runHermesForCase({ caseId: 'nope' })).status, 'case_not_found');
  assert.equal(await acquireCaseLock('case-mq-002', 'other-runner'), true);
  assert.equal((await runHermesForCase({ caseId: 'case-mq-002' })).status, 'locked');
});
