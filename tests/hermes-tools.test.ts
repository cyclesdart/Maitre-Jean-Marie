import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareHermesTestEnv } from './hermes-helpers';

const { sqlitePath } = prepareHermesTestEnv('hermes-tools');

import { createDbAdapter, getDb, initDatabaseSchema, seedDatabaseIfEmpty, setDbAdapterForTesting } from '../server/db';

test.before(async () => {
  const adapter = createDbAdapter({ dialect: 'sqlite', sqlitePath });
  setDbAdapterForTesting(adapter);
  await initDatabaseSchema(adapter);
  await seedDatabaseIfEmpty(adapter);
});

import { HERMES_FORBIDDEN_TOOL_NAMES } from '../server/hermes/policy';
import { listHermesTools, runHermesTool } from '../server/hermes/tools';

const ctx = { caseId: 'case-gp-001', modelName: 'fake-hermes-v1' };

test('registry has only read/propose tools and none of the forbidden capabilities', () => {
  const tools = listHermesTools();
  assert.ok(tools.length >= 5);
  for (const t of tools) {
    assert.ok(t.kind === 'read' || t.kind === 'propose');
    assert.equal((HERMES_FORBIDDEN_TOOL_NAMES as readonly string[]).includes(t.name), false);
    if (t.kind === 'propose') assert.doesNotMatch(t.name, /status|transmi|sale|proof|validate|delete/i);
    // Les outils de lecture sont strictement get_* / list_* (ex. get_transmission_readiness lit, ne change rien).
    else assert.match(t.name, /^(get|list)_/);
  }
});

test('unknown / forbidden tool names are refused', async () => {
  for (const name of ['update_transmission_status', 'validate_sale_proof', 'nope']) {
    await assert.rejects(() => runHermesTool(ctx, { name, input: {} }), /Outil inconnu/);
  }
});

test('snapshot is pseudonymised: no person names, no file names', async () => {
  const r = await runHermesTool(ctx, { name: 'get_case_snapshot', input: {} });
  assert.doesNotMatch(r.output, /Nadia|Deschamps|Lucien|\.pdf|@/);
  assert.match(r.output, /"ref":"D1"/);
});

test('propose_reminder only accepts currently missing requirement codes', async () => {
  await assert.rejects(
    () => runHermesTool(ctx, { name: 'propose_reminder', input: { requirementCodes: ['piece_identite_demandeur'] } }),
    /manquantes/
  );
  await assert.rejects(() => runHermesTool(ctx, { name: 'propose_reminder', input: { requirementCodes: [] } }), /manquantes/);
});

test('closed enums: free text findings / reasons are refused', async () => {
  await assert.rejects(() => runHermesTool(ctx, { name: 'propose_checklist_review', input: { findings: ['texte libre'] } }), /findings/);
  await assert.rejects(() => runHermesTool(ctx, { name: 'propose_document_flag', input: { documentRef: 'D1', reason: 'libre' } }), /reason/);
  await assert.rejects(() => runHermesTool(ctx, { name: 'propose_document_flag', input: { documentRef: 'D99', reason: 'UNREADABLE' } }), /documentRef/);
});

test('flagging a document proposes only; document validation state is unchanged', async () => {
  const before = await getDb().queryOne<{ validation_state: string }>(`SELECT validation_state FROM documents WHERE id = 'doc-101'`);
  const r = await runHermesTool(ctx, { name: 'propose_document_flag', input: { documentRef: 'D1', reason: 'UNREADABLE' } });
  assert.equal(JSON.parse(r.output).created, true);
  const after = await getDb().queryOne<{ validation_state: string }>(`SELECT validation_state FROM documents WHERE id = 'doc-101'`);
  assert.equal(after!.validation_state, before!.validation_state);
});
