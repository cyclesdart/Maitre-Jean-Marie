import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { prepareHermesTestEnv } from './hermes-helpers';

const { sqlitePath } = prepareHermesTestEnv('hermes-checklist-validation');

import { createDbAdapter, getDb, initDatabaseSchema, seedDatabaseIfEmpty, setDbAdapterForTesting } from '../server/db';

test.before(async () => {
  const adapter = createDbAdapter({ dialect: 'sqlite', sqlitePath });
  setDbAdapterForTesting(adapter);
  await initDatabaseSchema(adapter);
  await seedDatabaseIfEmpty(adapter);
});

import type { CaseDetail } from '../src/shared/types';
import { runHermesForCase } from '../server/hermes/loop';
import { FakeHermesModel, type HermesScript } from '../server/hermes/model';
import { INVALID_INPUT_MAX_ATTEMPTS, LOW_COMPLETENESS_THRESHOLD } from '../server/hermes/policy';
import { hasPendingException } from '../server/hermes/skills/common';
import { runHermesTool } from '../server/hermes/tools';

// Dossiers de démonstration : gp-001 (indivision, 2 pièces manquantes, score en direct 69, non bloqué),
// mq-002 (vente, bloqué, exception en attente), fr-003 (complet, score 100).
const call = (caseId: string, name: string, input: Record<string, unknown> = {}) =>
  runHermesTool({ caseId, modelName: 'test-model' }, { name, input });
const review = (caseId: string, findings: string[]) => call(caseId, 'propose_checklist_review', { findings });

/** Empreinte de toutes les tables sauf audit_logs. */
async function fingerprint(): Promise<Record<string, string>> {
  const db = getDb();
  const tables = await db.queryAll<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'audit_logs' ORDER BY name`);
  const out: Record<string, string> = {};
  for (const { name } of tables) {
    const rows = await db.queryAll<Record<string, unknown>>(`SELECT * FROM "${name}"`);
    out[name] = crypto.createHash('sha256').update(JSON.stringify(rows.map((r) => JSON.stringify(r)).sort())).digest('hex');
  }
  return out;
}
const changed = (a: Record<string, string>, b: Record<string, string>) => Object.keys(b).filter((t) => a[t] !== b[t]).sort();

async function setReqStatus(caseId: string, code: string, status: string) {
  await getDb().execute('UPDATE document_requirements SET status = ? WHERE case_id = ? AND code = ?', [status, caseId, code]);
}

test('MISSING_REQUIRED : accepté avec des pièces manquantes, refusé sans', async () => {
  await review('case-gp-001', ['MISSING_REQUIRED']);
  await assert.rejects(() => review('case-fr-003', ['MISSING_REQUIRED']), /MISSING_REQUIRED refusé : aucune pièce obligatoire manquante ou refusée/);
});

test('EXCEPTION_PENDING : accepté avec une exception, refusé sans', async () => {
  await review('case-mq-002', ['EXCEPTION_PENDING']);
  await assert.rejects(() => review('case-gp-001', ['EXCEPTION_PENDING']), /EXCEPTION_PENDING refusé : aucune exception en attente/);
});

test('CASE_BLOCKED : accepté si le dossier est bloqué, refusé sinon', async () => {
  await review('case-mq-002', ['CASE_BLOCKED']);
  await assert.rejects(() => review('case-gp-001', ['CASE_BLOCKED']), /CASE_BLOCKED refusé : le dossier n’est pas bloqué/);
});

test('LOW_COMPLETENESS : score calculé en direct, jamais la colonne stockée', async () => {
  assert.equal(LOW_COMPLETENESS_THRESHOLD, 85);
  const db = getDb();
  // gp-001 : score en direct 69. On met la colonne stockée à 100 : le constat reste accepté.
  await db.execute(`UPDATE cases SET completeness_score = 100 WHERE id = 'case-gp-001'`);
  await review('case-gp-001', ['LOW_COMPLETENESS']);
  // fr-003 : score en direct 100. On met la colonne stockée à 10 : le constat reste refusé.
  await db.execute(`UPDATE cases SET completeness_score = 10 WHERE id = 'case-fr-003'`);
  await assert.rejects(() => review('case-fr-003', ['LOW_COMPLETENESS']), /LOW_COMPLETENESS refusé : complétude 100 %/);
});

test('LOW_COMPLETENESS : de part et d’autre du seuil (84 accepté, 98 refusé)', async () => {
  try {
    await setReqStatus('case-gp-001', 'titre_propriete', 'HUMAN_VALIDATED'); // reste 1 pièce manquante : (5 + 0,85) / 7 = 84
    await review('case-gp-001', ['LOW_COMPLETENESS']);
    await setReqStatus('case-gp-001', 'pieces_identite_heritiers', 'HUMAN_VALIDATED'); // (6 + 0,85) / 7 = 98
    await assert.rejects(() => review('case-gp-001', ['LOW_COMPLETENESS']), /complétude 98 %/);
  } finally {
    await setReqStatus('case-gp-001', 'titre_propriete', 'MISSING');
    await setReqStatus('case-gp-001', 'pieces_identite_heritiers', 'MISSING');
  }
});

test('constat mixte : un seul constat injustifié refuse l’appel entier, et le message liste les constats justifiés', async () => {
  const before = await getDb().queryOne<{ n: number }>('SELECT COUNT(*) AS n FROM hermes_actions');
  await assert.rejects(
    () => review('case-gp-001', ['MISSING_REQUIRED', 'EXCEPTION_PENDING']),
    (err: Error) => /EXCEPTION_PENDING refusé/.test(err.message) && /Constats justifiés actuellement : MISSING_REQUIRED, LOW_COMPLETENESS/.test(err.message) && !/MISSING_REQUIRED refusé/.test(err.message)
  );
  const after = await getDb().queryOne<{ n: number }>('SELECT COUNT(*) AS n FROM hermes_actions');
  assert.equal(after!.n, before!.n);
});

test('intégrité : un refus ne change aucune table, une acceptation ne change que hermes_actions', async () => {
  const f0 = await fingerprint();
  await assert.rejects(() => review('case-gp-001', ['CASE_BLOCKED', 'EXCEPTION_PENDING']), /refusé/);
  assert.deepEqual(changed(f0, await fingerprint()), []);
  const f1 = await fingerprint();
  const r = JSON.parse((await review('case-mq-002', ['CASE_BLOCKED', 'EXCEPTION_PENDING', 'MISSING_REQUIRED'])).output) as { created: boolean };
  assert.equal(r.created, true);
  assert.deepEqual(changed(f1, await fingerprint()), ['hermes_actions']);
});

test('hasPendingException : même prédicat qu’avant le refactor de propose_blocker_flag', () => {
  const d = (exceptionCount: number, states: string[]) => ({ exceptionCount, documents: states.map((validationState) => ({ validationState })) }) as unknown as CaseDetail;
  assert.equal(hasPendingException(d(1, [])), true);
  assert.equal(hasPendingException(d(0, ['EXCEPTION_REVIEW'])), true);
  assert.equal(hasPendingException(d(0, ['HUMAN_VALIDATED', 'AI_PROPOSED'])), false);
});

test('non-régression propose_blocker_flag : refus sans exception, acceptation avec', async () => {
  await assert.rejects(() => call('case-gp-001', 'propose_blocker_flag', { reason: 'EXCEPTION_UNRESOLVED' }), /Aucune exception en attente : motif refusé/);
  try {
    await getDb().execute(`UPDATE documents SET validation_state = 'EXCEPTION_REVIEW' WHERE id = 'doc-105'`);
    const r = JSON.parse((await call('case-gp-001', 'propose_blocker_flag', { reason: 'EXCEPTION_UNRESOLVED', ref: 'D5' })).output) as { created: boolean };
    assert.equal(r.created, true);
  } finally {
    await getDb().execute(`UPDATE documents SET validation_state = 'AI_PROPOSED' WHERE id = 'doc-105'`);
  }
});

// --- Boucle : un refus INVALID_INPUT revient au modèle, plafonné ; les erreurs fatales restent fatales ---

const INVALID = { name: 'propose_checklist_review', input: { findings: ['EXCEPTION_PENDING'] } }; // injustifié sur gp-001
const VALID = { name: 'propose_checklist_review', input: { findings: ['MISSING_REQUIRED'] } };
const run = (script: HermesScript, caseId = 'case-gp-001') => runHermesForCase({ caseId, model: new FakeHermesModel(script) });

test('boucle : le modèle reçoit le message de refus et peut se corriger', async () => {
  let sawError = false;
  const r = await run(({ transcript, stepIndex }) => {
    if (stepIndex === 0) return { toolCalls: [INVALID] };
    if (stepIndex === 1) {
      sawError = transcript.some((m) => m.role === 'tool_result' && /INVALID_INPUT/.test(m.content) && /EXCEPTION_PENDING refusé/.test(m.content));
      return { toolCalls: [VALID] };
    }
    return { done: true };
  });
  assert.equal(sawError, true);
  assert.equal(r.status, 'completed');
  assert.equal(r.steps, 3);
});

test(`boucle : ${INVALID_INPUT_MAX_ATTEMPTS} refus tolérés, le suivant termine en failed INVALID_INPUT_LIMIT_REACHED`, async () => {
  assert.equal(INVALID_INPUT_MAX_ATTEMPTS, 3);
  const tolerated = await run(({ stepIndex }) => (stepIndex < 3 ? { toolCalls: [INVALID] } : { toolCalls: [VALID] }));
  assert.equal(tolerated.status, 'completed', '3 refus puis un appel valide : le run aboutit');

  const failing = await run(() => ({ toolCalls: [INVALID] }));
  assert.equal(failing.status, 'failed');
  assert.match(failing.reason ?? '', /^INVALID_INPUT_LIMIT_REACHED/);
  assert.equal(failing.steps, 4);
  assert.deepEqual(failing.proposals, []);
});

test('boucle : le compteur compte aussi les refus d’une même étape', async () => {
  const r = await run(() => ({ toolCalls: [INVALID, INVALID, INVALID, INVALID] }));
  assert.equal(r.status, 'failed');
  assert.match(r.reason ?? '', /^INVALID_INPUT_LIMIT_REACHED/);
  assert.equal(r.steps, 1);
});

test('boucle : UNKNOWN_TOOL et CASE_SCOPE_VIOLATION restent fatals (aucun retour au modèle)', async () => {
  const unknown = await run(() => ({ toolCalls: [{ name: 'nope', input: {} }] }));
  assert.equal(unknown.status, 'failed');
  assert.match(unknown.reason ?? '', /^UNKNOWN_TOOL/);
  assert.equal(unknown.steps, 1);

  const scope = await run(() => ({ toolCalls: [{ name: 'get_case_snapshot', input: { caseId: 'case-mq-002' } }] }));
  assert.equal(scope.status, 'failed');
  assert.match(scope.reason ?? '', /^CASE_SCOPE_VIOLATION/);
  assert.equal(scope.steps, 1);
});

// --- Journalisation des refus INVALID_INPUT (audit_logs) ---

async function refusalRows(caseId: string) {
  const rows = await getDb().queryAll<{ actor_role: string; resource_type: string; details_json: string }>(
    `SELECT actor_role, resource_type, details_json FROM audit_logs WHERE action = 'HERMES_TOOL_REFUSAL' AND resource_id = ? ORDER BY created_at ASC, rowid ASC`,
    [caseId]
  );
  return rows.map((r) => ({ ...r, details: JSON.parse(r.details_json) as { tool: string; model: string; message: string; attempt: number; limitReached: boolean } }));
}

test('journal : un refus INVALID_INPUT écrit HERMES_TOOL_REFUSAL (outil, message, fournisseur, tentative)', async () => {
  await getDb().execute(`DELETE FROM audit_logs WHERE action = 'HERMES_TOOL_REFUSAL'`);
  const before = await fingerprint();
  const r = await runHermesForCase({
    caseId: 'case-gp-001',
    model: new FakeHermesModel(({ stepIndex }) => (stepIndex === 0 ? { toolCalls: [INVALID], model: 'deepseek:deepseek-chat' } : { done: true })),
  });
  assert.equal(r.status, 'completed');
  const rows = await refusalRows('case-gp-001');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].actor_role, 'hermes');
  assert.equal(rows[0].resource_type, 'case');
  assert.equal(rows[0].details.tool, 'propose_checklist_review');
  assert.equal(rows[0].details.model, 'deepseek:deepseek-chat');
  assert.match(rows[0].details.message, /EXCEPTION_PENDING refusé : aucune exception en attente/);
  assert.equal(rows[0].details.attempt, 1);
  assert.equal(rows[0].details.limitReached, false);
  // Le refus n'écrit que dans audit_logs : aucune autre table ne change.
  assert.deepEqual(changed(before, await fingerprint()), []);
});

test('journal : chaque refus est tracé, y compris celui qui atteint le plafond ; les erreurs fatales ne le sont pas', async () => {
  await getDb().execute(`DELETE FROM audit_logs WHERE action = 'HERMES_TOOL_REFUSAL'`);
  const r = await run(() => ({ toolCalls: [INVALID] }));
  assert.equal(r.status, 'failed');
  const rows = await refusalRows('case-gp-001');
  assert.deepEqual(rows.map((x) => x.details.attempt), [1, 2, 3, 4]);
  assert.deepEqual(rows.map((x) => x.details.limitReached), [false, false, false, true]);
  assert.ok(rows.every((x) => x.details.model === 'fake-hermes-v1'), 'sans modèle précisé, le nom du modèle du run');

  await getDb().execute(`DELETE FROM audit_logs WHERE action = 'HERMES_TOOL_REFUSAL'`);
  await run(() => ({ toolCalls: [{ name: 'nope', input: {} }] }));
  await run(() => ({ toolCalls: [{ name: 'get_case_snapshot', input: { caseId: 'case-mq-002' } }] }));
  assert.equal((await refusalRows('case-gp-001')).length, 0, 'UNKNOWN_TOOL et CASE_SCOPE_VIOLATION ne sont pas des refus INVALID_INPUT');
});
