import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { prepareHermesTestEnv } from './hermes-helpers';

const { sqlitePath } = prepareHermesTestEnv('hermes-skills-succession');

import { createDbAdapter, getDb, initDatabaseSchema, seedDatabaseIfEmpty, setDbAdapterForTesting } from '../server/db';

test.before(async () => {
  const adapter = createDbAdapter({ dialect: 'sqlite', sqlitePath });
  setDbAdapterForTesting(adapter);
  await initDatabaseSchema(adapter);
  await seedDatabaseIfEmpty(adapter);
});

import { HERMES_FORBIDDEN_TOOL_NAMES } from '../server/hermes/policy';
import { listHermesTools, runHermesTool } from '../server/hermes/tools';
import { buildMessages } from '../server/hermes/llm/promptAdapter';
import { decideAction, executeAction } from '../server/hermes/queue';

const CASE = 'case-gp-001'; // indivision : reçoit les outils succession
const ctx = { caseId: CASE, modelName: 'test-model' };
const call = (name: string, input: Record<string, unknown> = {}) => runHermesTool(ctx, { name, input });

/** Empreinte de toutes les tables sauf audit_logs (seule table qu'un appel d'outil a le droit d'alimenter). */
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

function changedTables(before: Record<string, string>, after: Record<string, string>): string[] {
  return Object.keys(after).filter((t) => before[t] !== after[t]).sort();
}

const fac = { id: 'facilitator-jm', role: 'facilitator' as const };

const READ_TOOLS = ['get_requirement_details', 'get_case_timeline'];

test('registry : outils succession pour indivision/succession, pas pour les autres types, aucun outil interdit', () => {
  const names = (t?: Parameters<typeof listHermesTools>[0]) => listHermesTools(t).map((x) => x.name);
  for (const type of ['indivision', 'succession'] as const) {
    for (const n of [...READ_TOOLS, 'propose_blocker_flag', 'propose_reminder']) assert.ok(names(type).includes(n), `${type} : ${n}`);
  }
  for (const type of ['vente', 'transmission', 'patrimoine'] as const) {
    assert.ok(!names(type).includes('get_requirement_details'));
    assert.ok(!names(type).includes('propose_blocker_flag'));
    assert.ok(names(type).includes('propose_reminder'), 'le propose_reminder générique reste disponible');
  }
  assert.equal(new Set(names('indivision')).size, names('indivision').length, 'pas de doublon de nom');
  for (const t of listHermesTools('indivision')) {
    assert.equal((HERMES_FORBIDDEN_TOOL_NAMES as readonly string[]).includes(t.name), false);
    if (t.kind === 'propose') assert.doesNotMatch(t.name, /status|transmi|sale|proof|validate|delete/i);
    else assert.match(t.name, /^(get|list)_/);
  }
});

test('un outil de domaine est refusé sur un dossier d’un autre type', async () => {
  await assert.rejects(() => runHermesTool({ caseId: 'case-mq-002', modelName: 'm' }, { name: 'get_requirement_details', input: {} }), /Outil inconnu/);
  await assert.rejects(() => runHermesTool({ caseId: 'case-mq-002', modelName: 'm' }, { name: 'propose_blocker_flag', input: { reason: 'MISSING_IDENTITY' } }), /Outil inconnu/);
});

test('outils de lecture : aucune table ne change (hors journal d’audit)', async () => {
  for (const name of READ_TOOLS) {
    const before = await fingerprint();
    await call(name);
    assert.deepEqual(changedTables(before, await fingerprint()), [], name);
  }
});

test('get_requirement_details : pièces, références Dn/Pn, aucun nom ni nom de fichier', async () => {
  const r = await call('get_requirement_details');
  assert.doesNotMatch(r.output, /Nadia|Deschamps|Lucien|\.pdf|@/);
  const data = JSON.parse(r.output) as { requirements: Array<{ code: string; status: string; documents: Array<{ ref: string | null }> }>; people: Array<{ ref: string }> };
  assert.ok(data.requirements.some((x) => x.code === 'titre_propriete' && x.status === 'MISSING'));
  assert.ok(data.requirements.find((x) => x.code === 'extrait_cadastral')!.documents[0].ref?.startsWith('D'));
  assert.deepEqual(data.people.map((p) => p.ref).slice(0, 2), ['P1', 'P2']);
  const filtered = JSON.parse((await call('get_requirement_details', { codes: ['titre_propriete'] })).output) as { requirements: unknown[] };
  assert.equal(filtered.requirements.length, 1);
  await assert.rejects(() => call('get_requirement_details', { codes: 'x' }), /codes/);
});

test('get_case_timeline : dates et statuts, trié, liste fermée, aucun contenu de message ni nom', async () => {
  await getDb().execute(
    `INSERT INTO chatbot_messages (id, conversation_id, case_id, sender_role, sender_name, body, is_reminder, created_at)
     SELECT 'msg-tl', id, case_id, 'system', 'Relance', 'TEXTE-SECRET-DU-MESSAGE Nadia', 1, '2026-01-02T00:00:00.000Z' FROM chatbot_conversations WHERE case_id = ? LIMIT 1`,
    [CASE]
  );
  const before = await fingerprint();
  const r = await call('get_case_timeline');
  assert.deepEqual(changedTables(before, await fingerprint()), []);
  assert.doesNotMatch(r.output, /TEXTE-SECRET|Nadia|Deschamps|Lucien|\.pdf|@/);
  const { events } = JSON.parse(r.output) as { events: Array<{ date: string; kind: string }> };
  const kinds = new Set(['CASE_CREATED', 'DOCUMENT_UPLOADED', 'DOCUMENT_VALIDATED', 'REMINDER_SENT', 'TRANSMISSION_CREATED', 'TRANSMISSION_STATUS']);
  assert.ok(events.length > 0 && events.every((e) => kinds.has(e.kind)));
  assert.deepEqual(events.map((e) => e.date), [...events.map((e) => e.date)].sort());
  assert.ok(events.some((e) => e.kind === 'REMINDER_SENT'));
});

test('propose_reminder : gabarits fermés, pièces éligibles seulement, et seule hermes_actions change', async () => {
  await assert.rejects(() => call('propose_reminder', { requirementCodes: ['titre_propriete'], template: 'texte libre' }), /template/);
  // Aucune pièce refusée : REJECTED_DOC doit être refusé.
  await assert.rejects(() => call('propose_reminder', { requirementCodes: ['titre_propriete'], template: 'REJECTED_DOC' }), /refusées/);
  await assert.rejects(() => call('propose_reminder', { requirementCodes: ['acte_deces'], template: 'MISSING_DOCS' }), /manquantes/);

  await getDb().execute(`UPDATE document_requirements SET status = 'REJECTED' WHERE case_id = ? AND code = 'titre_propriete'`, [CASE]);
  const before = await fingerprint();
  const r = JSON.parse((await call('propose_reminder', { requirementCodes: ['titre_propriete'], template: 'REJECTED_DOC' })).output) as { id: string; created: boolean };
  assert.equal(r.created, true);
  assert.deepEqual(changedTables(before, await fingerprint()), ['hermes_actions']);
  const row = await getDb().queryOne<{ payload_json: string; status: string }>('SELECT payload_json, status FROM hermes_actions WHERE id = ?', [r.id]);
  assert.equal(row!.status, 'PROPOSED');
  assert.deepEqual(JSON.parse(row!.payload_json), { template: 'REJECTED_DOC', requirementCodes: ['titre_propriete'] });
});

test('relance REJECTED_DOC : après approbation, le texte est rédigé par le serveur', async () => {
  const open = await getDb().queryOne<{ id: string }>(`SELECT id FROM hermes_actions WHERE case_id = ? AND action_type = 'REMINDER' AND status = 'PROPOSED'`, [CASE]);
  await decideAction({ id: open!.id, decision: 'approve', actor: fac });
  await executeAction({ id: open!.id, actor: fac });
  const msg = await getDb().queryOne<{ body: string }>(`SELECT body FROM chatbot_messages WHERE case_id = ? AND sender_name = 'Relance' ORDER BY created_at DESC LIMIT 1`, [CASE]);
  assert.match(msg!.body, /^Rappel : 1 document\(s\) ont été refusés et doivent être de nouveau transmis : /);
  assert.doesNotMatch(msg!.body, /texte libre/);
});

test('propose_blocker_flag : liste fermée, références valides, motifs justifiés par les faits', async () => {
  await assert.rejects(() => call('propose_blocker_flag', { reason: 'libre' }), /reason/);
  await assert.rejects(() => call('propose_blocker_flag', { reason: 'MISSING_IDENTITY', ref: 'P99' }), /ref inconnue/);
  await assert.rejects(() => call('propose_blocker_flag', { reason: 'CONFLICTING_DOCS' }), /Dn/);
  await assert.rejects(() => call('propose_blocker_flag', { reason: 'HEIR_UNREACHABLE' }), /Pn/);
  await assert.rejects(() => call('propose_blocker_flag', { reason: 'EXCEPTION_UNRESOLVED' }), /Aucune exception/);
  await assert.rejects(() => call('propose_blocker_flag', { reason: 'MISSING_IDENTITY', caseId: 'case-mq-002' }), /dossier de la session/);
});

test('propose_blocker_flag : seule hermes_actions change, dossier et pièces inchangés, doublon ignoré', async () => {
  const before = await fingerprint();
  const first = JSON.parse((await call('propose_blocker_flag', { reason: 'MISSING_IDENTITY', ref: 'P3' })).output) as { id: string; created: boolean };
  assert.equal(first.created, true);
  assert.deepEqual(changedTables(before, await fingerprint()), ['hermes_actions']);
  const row = await getDb().queryOne<{ action_type: string; status: string }>('SELECT action_type, status FROM hermes_actions WHERE id = ?', [first.id]);
  assert.deepEqual(row, { action_type: 'BLOCKER_FLAG', status: 'PROPOSED' });

  const dup = JSON.parse((await call('propose_blocker_flag', { reason: 'MISSING_IDENTITY', ref: 'P3' })).output) as { created: boolean; reason?: string };
  assert.equal(dup.created, false);
  assert.equal(dup.reason, 'OPEN_PROPOSAL_EXISTS');

  // Motif EXCEPTION_UNRESOLVED accepté seulement s'il existe une exception, et ne change rien d'autre.
  await getDb().execute(`UPDATE documents SET validation_state = 'EXCEPTION_REVIEW' WHERE id = 'doc-105'`);
  const b2 = await fingerprint();
  const ex = JSON.parse((await call('propose_blocker_flag', { reason: 'EXCEPTION_UNRESOLVED', ref: 'D5' })).output) as { created: boolean };
  assert.equal(ex.created, true);
  assert.deepEqual(changedTables(b2, await fingerprint()), ['hermes_actions']);
});

test('approuver un BLOCKER_FLAG est informatif : aucun état de dossier ne change', async () => {
  const open = await getDb().queryOne<{ id: string }>(`SELECT id FROM hermes_actions WHERE case_id = ? AND action_type = 'BLOCKER_FLAG' AND status = 'PROPOSED' LIMIT 1`, [CASE]);
  await decideAction({ id: open!.id, decision: 'approve', actor: fac });
  const before = await fingerprint();
  await executeAction({ id: open!.id, actor: fac });
  assert.ok(changedTables(before, await fingerprint()).every((t) => t === 'hermes_actions'));
});

test('prompt : le bloc succession est ajouté seulement pour succession et indivision', () => {
  const sys = (t?: Parameters<typeof buildMessages>[1]) => buildMessages([], t)[0].content;
  assert.match(sys('indivision'), /Domaine : succession et indivision/);
  assert.match(sys('succession'), /propose_blocker_flag/);
  assert.doesNotMatch(sys('vente'), /Domaine : succession/);
  assert.doesNotMatch(sys(), /Domaine : succession/);
});
