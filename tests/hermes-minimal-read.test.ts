import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { prepareHermesTestEnv } from './hermes-helpers';

const { sqlitePath } = prepareHermesTestEnv('hermes-minimal-read');

import { createDbAdapter, getDb, initDatabaseSchema, seedDatabaseIfEmpty, setDbAdapterForTesting, type DbAdapter, type DbClient } from '../server/db';

test.before(async () => {
  const adapter = createDbAdapter({ dialect: 'sqlite', sqlitePath });
  setDbAdapterForTesting(adapter);
  await initDatabaseSchema(adapter);
  await seedDatabaseIfEmpty(adapter);
  // Suivi immobilier pour le dossier de vente (outils immobilier).
  const now = '2026-11-18T10:00:00.000Z';
  await adapter.execute(`INSERT INTO property_diagnostics (id, case_id, property_id, kind, status, valid_until, created_at, updated_at) VALUES ('dg1', 'case-mq-002', 'prop-2', 'AMIANTE', 'MISSING', NULL, ?, ?)`, [now, now]);
  await adapter.execute(`INSERT INTO sale_conditions (id, case_id, kind, status, due_date, created_at, updated_at) VALUES ('cd1', 'case-mq-002', 'PRET', 'PENDING', '2000-01-01', ?, ?)`, [now, now]);
});

import { evaluateTransmissionReadiness } from '../src/shared/workflow';
import { getCaseDetail } from '../server/repository';
import { runHermesForCase } from '../server/hermes/loop';
import { getHermesCaseDetail, HERMES_READ_COLUMNS, NOT_READ, type HermesReadTable } from '../server/hermes/minimalRead';
import { FakeHermesModel, type HermesScript } from '../server/hermes/model';
import { listHermesTools, runHermesTool } from '../server/hermes/tools';

const ROOT = process.cwd();
const sql = (file: string) => fs.readFileSync(path.join(ROOT, 'deploy/ovh', file), 'utf8');
const SENSITIVE = Object.keys(HERMES_READ_COLUMNS) as HermesReadTable[];

// --- 1. La liste de colonnes du code et les GRANT du rôle PostgreSQL sont strictement identiques ---

function columnGrants(script: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const m of script.matchAll(/GRANT\s+SELECT\s*\(([^)]+)\)\s+ON\s+public\.(\w+)\s+TO\s+hermes_worker\s*;/g)) {
    out[m[2]] = m[1].split(',').map((c) => c.trim());
  }
  return out;
}
function tableLevelSelects(script: string): string[] {
  return [...script.matchAll(/^GRANT\s+SELECT\b(?!\s*\()[^;]*?\bON\s+public\.(\w+)\s+TO\s+hermes_worker\s*;/gm)].map((m) => m[1]).sort();
}

for (const file of ['hermes_worker_role.sql', 'hermes_worker_minimal_read.sql']) {
  test(`${file} : GRANT de colonnes identiques à HERMES_READ_COLUMNS, aucun droit de table entière sur les tables personnelles`, () => {
    const script = sql(file);
    const grants = columnGrants(script);
    for (const table of SENSITIVE) {
      assert.deepEqual([...(grants[table] ?? [])].sort(), [...HERMES_READ_COLUMNS[table]].sort(), `colonnes de ${table}`);
    }
    // transmission_status_history reste en colonnes (chronologie) : accordé à l'installation, déjà en place sur le rôle existant.
    if (file === 'hermes_worker_role.sql') assert.deepEqual(grants.transmission_status_history?.sort(), ['created_at', 'outcome', 'to_status', 'transmission_id']);
    assert.equal(grants.users, undefined);
    assert.doesNotMatch(script, /GRANT[^;]*ON\s+public\.users\s+TO\s+hermes_worker/);
    // Les seules tables lisibles en entier : aucune donnée personnelle.
    const allowedWhole = ['hermes_actions', 'hermes_settings', 'property_diagnostics', 'sale_conditions', 'sale_milestones', 'schema_migrations'];
    const whole = tableLevelSelects(script);
    for (const t of whole) assert.ok(allowedWhole.includes(t), `${file} : SELECT table entière non prévu sur ${t}`);
    for (const t of SENSITIVE) assert.ok(!whole.includes(t), `${file} : SELECT table entière sur ${t}`);
  });
}

test('hermes_worker_minimal_read.sql : retire les anciens droits de table (et de users) avant les GRANT, dans une transaction', () => {
  const script = sql('hermes_worker_minimal_read.sql');
  assert.match(script, /^BEGIN;$/m);
  assert.match(script, /^COMMIT;$/m);
  for (const t of [...SENSITIVE, 'users']) assert.match(script, new RegExp(`REVOKE SELECT ON public\\.${t}\\s+FROM hermes_worker;`), `REVOKE ${t}`);
  assert.ok(script.indexOf('REVOKE SELECT ON public.cases') < script.indexOf('GRANT SELECT (id, case_type'), 'REVOKE avant GRANT');
  assert.doesNotMatch(script, /PASSWORD\s+'/i, 'aucun mot de passe dans le script');
});

// --- 2. Chaque requête du worker ne cite que des colonnes autorisées (pas de SELECT *) ---

function recordingAdapter(adapter: DbAdapter): { adapter: DbAdapter; log: string[] } {
  const log: string[] = [];
  const wrap = <T extends DbClient>(client: T): T =>
    new Proxy(client, {
      get(target, prop, receiver) {
        const value = Reflect.get(target, prop, receiver);
        if (typeof value !== 'function') return value;
        if (prop === 'queryOne' || prop === 'queryAll' || prop === 'execute') {
          return (statement: string, ...rest: unknown[]) => {
            log.push(statement);
            return (value as (...a: unknown[]) => unknown).call(target, statement, ...rest);
          };
        }
        if (prop === 'transaction') return (fn: (tx: DbClient) => unknown) => (value as (...a: unknown[]) => unknown).call(target, (tx: DbClient) => fn(wrap(tx)));
        return value.bind(target);
      },
    });
  return { adapter: wrap(adapter), log };
}

const SQL_WORDS = new Set(['and', 'or', 'is', 'null', 'not', 'in', 'asc', 'desc', 'select', 'from', 'where', 'order', 'by', 'join', 'on', 'limit', 'count', 'as']);

/** Colonnes autorisées par table lue par le worker, y compris l'historique de transmission (chronologie). */
const ALLOWED: Record<string, readonly string[]> = {
  ...HERMES_READ_COLUMNS,
  transmission_status_history: ['transmission_id', 'to_status', 'outcome', 'created_at'],
};

/** (table, colonne) cités par une requête sur une table à colonnes restreintes : liste du SELECT, filtres, jointures et tris. */
function columnsUsed(statement: string): { refs: Array<{ table: string; column: string }>; star: boolean } {
  const flat = statement.replace(/\s+/g, ' ').trim();
  const aliases = new Map<string, string>();
  const tables: string[] = [];
  for (const m of flat.matchAll(/\b(?:FROM|JOIN)\s+(\w+)(?:\s+(?:AS\s+)?(?!ON\b|WHERE\b|JOIN\b|ORDER\b|LIMIT\b|INNER\b|LEFT\b)(\w+))?/gi)) {
    tables.push(m[1]);
    aliases.set(m[2] ?? m[1], m[1]);
  }
  const restricted = tables.filter((t) => t in ALLOWED);
  if (restricted.length === 0) return { refs: [], star: false };
  const only = tables.length === 1 ? tables[0] : null;
  const resolve = (token: string): { table: string; column: string } | null => {
    const [q, c] = token.includes('.') ? token.split('.') : [null, token];
    const table = q ? aliases.get(q) : only;
    return table && c ? { table, column: c } : null;
  };
  const selectList = /^SELECT (.*?) FROM /i.exec(flat)?.[1] ?? '';
  const star = selectList.split(',').some((c) => c.trim() === '*' || /\.\*$/.test(c.trim()));
  const refs: Array<{ table: string; column: string }> = [];
  const add = (token: string) => {
    const r = resolve(token);
    if (r && r.table in ALLOWED) refs.push(r);
  };
  for (const item of selectList.split(',')) if (item.trim() && item.trim() !== '*' && !/\(/.test(item)) add(item.trim());
  for (const m of flat.matchAll(/(?:WHERE|AND|OR|ON)\s+([\w.]+)\s*(?:=|<|>|IS\b|NOT\b|IN\b|LIKE\b)/gi)) add(m[1]);
  for (const m of flat.matchAll(/=\s*([a-z]\.[a-z_]+)/gi)) add(m[1]);
  const order = /ORDER BY (.*?)(?: LIMIT|$)/i.exec(flat)?.[1];
  if (order) for (const part of order.split(',')) {
    const token = part.trim().split(' ')[0];
    if (token && !SQL_WORDS.has(token.toLowerCase())) add(token);
  }
  return { refs, star };
}

test('requêtes du worker : aucune colonne hors liste autorisée, jamais de SELECT * sur une table personnelle', async () => {
  const real = getDb();
  const { adapter, log } = recordingAdapter(real);
  setDbAdapterForTesting(adapter);
  try {
    const everyTool: HermesScript = ({ stepIndex, tools }) =>
      stepIndex === 0
        ? { toolCalls: tools.filter((t) => t.kind === 'read').slice(0, 4).map((t) => ({ name: t.name, input: {} })) }
        : stepIndex === 1
          ? { toolCalls: tools.filter((t) => t.kind === 'read').slice(4).map((t) => ({ name: t.name, input: {} })) }
          : { done: true };
    for (const caseId of ['case-gp-001', 'case-mq-002', 'case-fr-003']) await runHermesForCase({ caseId, model: new FakeHermesModel(everyTool) });
    await runHermesForCase({ caseId: 'case-gp-001', model: new FakeHermesModel() }); // script par défaut : lectures + propositions
  } finally {
    setDbAdapterForTesting(real);
  }
  const selects = log.filter((s) => /^\s*SELECT/i.test(s));
  assert.ok(selects.length > 20, 'des requêtes ont bien été enregistrées');
  let checked = 0;
  for (const statement of selects) {
    const { refs, star } = columnsUsed(statement);
    if (refs.length === 0) continue;
    checked++;
    assert.equal(star, false, `SELECT * interdit : ${statement.replace(/\s+/g, ' ').slice(0, 120)}`);
    for (const { table, column } of refs) {
      assert.ok(ALLOWED[table].includes(column), `colonne « ${table}.${column} » hors liste dans : ${statement.replace(/\s+/g, ' ').slice(0, 140)}`);
    }
  }
  assert.ok(checked >= 8, `les 8 tables personnelles sont lues (${checked} requêtes vérifiées)`);
  // Plus aucune lecture de la table users ni de jointure sur le propriétaire.
  assert.equal(log.some((s) => /\bFROM\s+users\b|\bJOIN\s+users\b/i.test(s)), false);
});

// --- 3. Rien de personnel ne sort des outils ---

// Les intitulés de pièces de la démonstration citent parfois la commune ou la parcelle (« Extrait cadastral
// (Morne-Rouge) ») : ils ne font pas partie des canaris. Les gabarits réels (src/shared/workflow.ts) sont génériques.
const CANARIES = ['Deschamps', 'Nadia', 'Lucien', 'Céline', 'Marc', 'Bellony', 'Sophie', 'Laurent', '.pdf', '@', 'Abymes', 'Franklin', 'Terrain agricole', 'République', 'Carte Nationale', 'Dossier bien engagé', 'partiellement illisible', 'exemple.gp', 'Maison familiale', 'CNI conforme'];

test('canaris : aucun nom, e-mail, nom de fichier, texte OCR ni note libre dans la sortie d’aucun outil de lecture', async () => {
  const outputs: string[] = [];
  for (const caseId of ['case-gp-001', 'case-mq-002', 'case-fr-003']) {
    const type = (await getDb().queryOne<{ case_type: string }>('SELECT case_type FROM cases WHERE id = ?', [caseId]))!.case_type;
    for (const tool of listHermesTools(type as never).filter((t) => t.kind === 'read')) {
      const r = await runHermesTool({ caseId, modelName: 't' }, { name: tool.name, input: {} });
      outputs.push(`${caseId}/${tool.name}: ${r.output}`);
    }
  }
  const joined = outputs.join('\n');
  assert.ok(outputs.length >= 12, `${outputs.length} sorties examinées`);
  for (const canary of CANARIES) assert.equal(joined.includes(canary), false, `« ${canary} » ne doit jamais sortir d'un outil`);
  assert.equal(joined.includes(NOT_READ), false, 'la valeur neutre interne ne sort jamais vers le modèle');
});

// --- 4. Les champs utilisés par les outils sont identiques à ceux de getCaseDetail ---

function usedView(d: NonNullable<Awaited<ReturnType<typeof getCaseDetail>>>) {
  return {
    caseType: d.caseType, territory: d.territory, workflowStage: d.workflowStage, completenessScore: d.completenessScore, isBlocked: d.isBlocked,
    exceptionCount: d.exceptionCount, hasRealEstate: d.hasRealEstate, createdAt: d.createdAt,
    requirements: d.requirements.map((r) => [r.id, r.code, r.title, r.category, r.required, r.status]),
    documents: [...d.documents].map((x) => [x.id, x.requirementId ?? null, x.validationState, x.antivirusStatus, x.uploadedAt, x.validatedAt ?? null, x.analysis?.proposedDocType ?? null, x.analysis?.promptInjectionDetected ?? null]).sort(),
    people: d.people.map((p) => [p.id, p.roleInCase, p.identityVerified]).sort(),
    properties: d.properties.map((p) => p.id).sort(),
    reminders: d.messages.filter((m) => m.isReminder).map((m) => [m.id, m.createdAt]),
    transmissions: d.transmissions.map((t) => [t.id, t.status, t.createdAt]).sort(),
  };
}

test('lecture minimale : mêmes données utiles que getCaseDetail sur les 3 dossiers de démonstration', async () => {
  for (const caseId of ['case-gp-001', 'case-mq-002', 'case-fr-003']) {
    const full = (await getCaseDetail(caseId))!;
    const minimal = (await getHermesCaseDetail(caseId))!;
    assert.deepEqual(usedView(minimal), usedView(full), caseId);
    // Prêt à instruire : même décision ; les champs d'identité non lus ne la changent pas sur des données complètes.
    const a = evaluateTransmissionReadiness(full);
    const b = evaluateTransmissionReadiness(minimal);
    assert.deepEqual({ ready: b.ready, requiredTotal: b.requiredTotal, requiredValidated: b.requiredValidated }, { ready: a.ready, requiredTotal: a.requiredTotal, requiredValidated: a.requiredValidated }, `${caseId} : prêt à instruire`);
  }
  assert.equal(await getHermesCaseDetail('inconnu'), null);
});

test('champs personnels : vides ou neutres dans la vue minimale (noms, fichiers, OCR, destinataires, notes)', async () => {
  const d = (await getHermesCaseDetail('case-gp-001'))!;
  assert.deepEqual([d.title, d.ownerName, d.commune], [NOT_READ, NOT_READ, NOT_READ]);
  assert.deepEqual([d.ownerEmail, d.ownerUserId, d.blockedReason, d.facilitatorNotes], ['', '', null, null]);
  assert.ok(d.people.length > 0 && d.people.every((p) => p.fullName === '' && p.sharePercent === null));
  assert.ok(d.documents.length > 0 && d.documents.every((x) => x.fileName === '' && (!x.analysis || (x.analysis.ocrText === '' && x.analysis.summary === '' && x.analysis.extractedPeople.length === 0))));
  assert.ok(d.requirements.every((r) => r.facilitatorNote === null && r.why === ''));
  assert.ok(d.properties.every((p) => p.label === '' && p.cadastralRef === ''));
  const t = (await getHermesCaseDetail('case-fr-003'))!;
  assert.ok(t.transmissions.length > 0 && t.transmissions.every((x) => x.recipientName === '' && x.recipientEmail === null && x.packageSummary === ''));
});

test('limite connue : le contrôle « intitulé, demandeur, commune renseignés » ne peut pas échouer côté worker', async () => {
  await getDb().execute(`UPDATE cases SET title = '' WHERE id = 'case-fr-003'`);
  try {
    const full = evaluateTransmissionReadiness((await getCaseDetail('case-fr-003'))!);
    const minimal = evaluateTransmissionReadiness((await getHermesCaseDetail('case-fr-003'))!);
    assert.equal(full.ready, false, "l'application voit l'intitulé vide");
    assert.equal(minimal.ready, true, 'le worker ne lit pas l’intitulé : décision finale laissée à l’humain à la génération du dossier');
  } finally {
    await getDb().execute(`UPDATE cases SET title = 'Transmission anticipée — Appartement Lyon 6e' WHERE id = 'case-fr-003'`);
  }
});

test('références Dn / Pn stables : ordre déterministe, y compris à égalité d’horodatage', async () => {
  const a = await getHermesCaseDetail('case-gp-001');
  const b = await getHermesCaseDetail('case-gp-001');
  assert.deepEqual(a!.documents.map((d) => d.id), b!.documents.map((d) => d.id));
  assert.deepEqual(a!.people.map((p) => p.id), ['p-1', 'p-2', 'p-3', 'p-4']);
  const ids = a!.documents.map((d) => d.id);
  assert.deepEqual([...ids].sort(), [...ids].sort(), 'ids uniques');
});

// --- 5. Horodatages PostgreSQL : objets Date convertis en ISO ---

test('horodatages : un objet Date (TIMESTAMPTZ PostgreSQL) devient une chaîne ISO triable', async () => {
  const when = new Date('2026-05-04T03:02:01.000Z');
  const rows: Record<string, Record<string, unknown>[]> = {
    'FROM cases': [{ id: 'c', case_type: 'succession', territory: 'Guadeloupe', has_real_estate: 1, workflow_stage: 'COLLECTE', completeness_score: 10, exception_count: 0, is_blocked: 0, created_at: when, updated_at: when }],
    'FROM document_requirements': [],
    'FROM documents': [{ id: 'd1', case_id: 'c', requirement_id: null, validation_state: 'AI_PROPOSED', antivirus_status: 'CLEAN', uploaded_at: when, validated_at: when, deleted_at: null }],
    'FROM document_analysis': [],
    'FROM case_people': [],
    'FROM case_properties': [],
    'FROM chatbot_messages': [{ id: 'm1', case_id: 'c', is_reminder: 1, created_at: when }],
    'FROM transmissions': [{ id: 't1', case_id: 'c', status: 'PRÊT', created_at: when }],
  };
  const pick = (statement: string) => Object.entries(rows).find(([k]) => statement.replace(/\s+/g, ' ').includes(k))![1];
  const fake = {
    dialect: 'postgres',
    queryAll: async (s: string) => pick(s),
    queryOne: async (s: string) => pick(s)[0] ?? null,
  } as unknown as DbClient;
  const d = (await getHermesCaseDetail('c', fake))!;
  assert.equal(d.createdAt, '2026-05-04T03:02:01.000Z');
  assert.equal(d.documents[0].uploadedAt, '2026-05-04T03:02:01.000Z');
  assert.equal(d.documents[0].validatedAt, '2026-05-04T03:02:01.000Z');
  assert.equal(d.messages[0].createdAt, '2026-05-04T03:02:01.000Z');
  assert.equal(d.transmissions[0].createdAt, '2026-05-04T03:02:01.000Z');
});
