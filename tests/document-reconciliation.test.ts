import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'patrimoine-reconciliation-test-'));
const TEST_SQLITE_PATH = path.join(TEST_ROOT, 'reconciliation.db');
const TEST_ENCRYPTED_DIR = path.join(TEST_ROOT, 'encrypted-objects');

process.env.NODE_ENV = 'test';
process.env.GEMINI_API_KEY = '';
process.env.SESSION_SECRET = crypto.randomBytes(48).toString('hex');
process.env.TEST_SQLITE_PATH = TEST_SQLITE_PATH;
process.env.LOCAL_ENCRYPTED_DIR = TEST_ENCRYPTED_DIR;
process.env.DOC_ENCRYPTION_KEY_ID = 'kek-reconciliation-v1';
process.env.DOC_ENCRYPTION_MASTER_KEY = crypto.randomBytes(32).toString('hex');
process.env.ENABLE_DEMO_AUTH = 'false';

import { createConfiguredExpressApp } from '../server';
import { createDbAdapter, getDb, initDatabaseSchema, seedDatabaseIfEmpty, setDbAdapterForTesting } from '../server/db';
import { clearRateLimitBucketsForTests } from '../server/security';

let server: http.Server;
let baseUrl = '';

test.before(async () => {
  const adapter = createDbAdapter({ dialect: 'sqlite', sqlitePath: TEST_SQLITE_PATH });
  setDbAdapterForTesting(adapter);
  await initDatabaseSchema(adapter);
  await seedDatabaseIfEmpty(adapter);

  const db = getDb();
  const now = new Date().toISOString();

  // --- Fixture case A: divergence, concordance, unverified, ambiguous, and a prompt-injection-
  //     flagged document, all within the SAME case (owner: user-nadia).
  await db.execute(
    `INSERT INTO cases (
       id, reference, owner_user_id, title, case_type, territory, commune,
       has_real_estate, has_deceased_owner, heir_count, workflow_stage,
       completeness_score, missing_count, exception_count, human_validated_count,
       is_blocked, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, 0, 1, 'COLLECTE', 50, 0, 0, 0, 0, ?, ?)`,
    ['case-recon-001', 'RECON-2026-001', 'user-nadia', 'Dossier de test rapprochement', 'indivision', 'Guadeloupe', 'Les Abymes', now, now]
  );

  async function insertDoc(docId: string, caseId: string, fileName: string) {
    await db.execute(
      'INSERT INTO documents (id, case_id, file_name, storage_path, mime_type, size_bytes, uploaded_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [docId, caseId, fileName, `seed/${fileName}`, 'application/pdf', 1000, now]
    );
  }
  async function insertAnalysis(params: {
    id: string;
    documentId: string;
    proposedDocType: string;
    confidence: number;
    people?: string[];
    dates?: string[];
    addresses?: string[];
    references?: string[];
    parcels?: string[];
    promptInjectionDetected?: boolean;
  }) {
    await db.execute(
      `INSERT INTO document_analysis (
         id, document_id, proposed_doc_type, confidence, extracted_people, extracted_dates,
         extracted_addresses, extracted_references, extracted_parcels, summary, ocr_text,
         prompt_injection_detected, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        params.id,
        params.documentId,
        params.proposedDocType,
        params.confidence,
        JSON.stringify(params.people ?? []),
        JSON.stringify(params.dates ?? []),
        JSON.stringify(params.addresses ?? []),
        JSON.stringify(params.references ?? []),
        JSON.stringify(params.parcels ?? []),
        'Résumé de test.',
        'Texte OCR de test.',
        params.promptInjectionDetected ? 1 : 0,
        now,
      ]
    );
  }

  await insertDoc('doc-recon-1', 'case-recon-001', 'Titre_A.pdf');
  await insertAnalysis({
    id: 'ana-recon-1',
    documentId: 'doc-recon-1',
    proposedDocType: 'Titre de propriété',
    confidence: 0.9,
    parcels: ['Section AB n° 500 — 850 m²'],
    people: ['Paul Martin'],
  });

  await insertDoc('doc-recon-2', 'case-recon-001', 'Cadastre_B.pdf');
  await insertAnalysis({
    id: 'ana-recon-2',
    documentId: 'doc-recon-2',
    proposedDocType: 'Extrait cadastral',
    confidence: 0.88,
    parcels: ['Section AB n° 500 — 920 m²'], // same cadastral key, DIFFERENT surface -> divergence
    people: ['Paul Martin'], // same person, same value -> concordance
  });

  await insertDoc('doc-recon-3', 'case-recon-001', 'Reference_Unique.pdf');
  await insertAnalysis({
    id: 'ana-recon-3',
    documentId: 'doc-recon-3',
    proposedDocType: 'Document ambigu',
    confidence: 0.91,
    references: ['NOT-UNIQUE-REF-001'], // single source, high confidence -> unverified
  });

  await insertDoc('doc-recon-4', 'case-recon-001', 'Adresse_Incertaine.pdf');
  await insertAnalysis({
    id: 'ana-recon-4',
    documentId: 'doc-recon-4',
    proposedDocType: 'Document ambigu',
    confidence: 0.5,
    addresses: ['12 rue incertaine'], // single source, LOW confidence -> ambiguous
  });

  await insertDoc('doc-recon-5', 'case-recon-001', 'Document_Piege.pdf');
  await insertAnalysis({
    id: 'ana-recon-5',
    documentId: 'doc-recon-5',
    proposedDocType: 'Document ambigu',
    confidence: 0.7,
    people: ['Paul Martin'], // joins the concordance cluster despite the injection flag
    promptInjectionDetected: true,
  });

  // --- Fixture case B: a real-estate case where NO document extracted any parcel reference.
  await db.execute(
    `INSERT INTO cases (
       id, reference, owner_user_id, title, case_type, territory, commune,
       has_real_estate, has_deceased_owner, heir_count, workflow_stage,
       completeness_score, missing_count, exception_count, human_validated_count,
       is_blocked, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, 0, 1, 'COLLECTE', 10, 0, 0, 0, 0, ?, ?)`,
    ['case-recon-002', 'RECON-2026-002', 'user-nadia', 'Dossier de test absence', 'vente', 'Guadeloupe', 'Les Abymes', now, now]
  );
  await insertDoc('doc-recon-6', 'case-recon-002', 'Identite_Seule.pdf');
  await insertAnalysis({
    id: 'ana-recon-6',
    documentId: 'doc-recon-6',
    proposedDocType: "Pièce d'identité",
    confidence: 0.9,
    people: ['Nadia Deschamps'],
  });

  const app = createConfiguredExpressApp({ isProd: false });
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as net.AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

test.after(async () => {
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  await getDb().close();
  setDbAdapterForTesting(null);
  fs.rmSync(TEST_ROOT, { recursive: true, force: true });
});

async function apiJson(
  method: string,
  route: string,
  body?: unknown,
  token?: string
): Promise<{ status: number; data: Record<string, unknown>; headers: Headers }> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, data, headers: res.headers };
}

async function loginAs(email: string, password = 'DemoPatrimoine2026!'): Promise<string> {
  const res = await apiJson('POST', '/api/v1/users/login', { email, password });
  assert.equal(res.status, 200, `Login failed for ${email}: ${JSON.stringify(res.data)}`);
  return String(res.data.token);
}

type Finding = Record<string, unknown>;

// -----------------------------------------------------------------------------
// 1-5. Core finding categories: concordance, divergence, absence, ambiguity, unverified
// -----------------------------------------------------------------------------

test('1. Reconciling a case classifies concordant, divergent, ambiguous and unverified values correctly, and never auto-resolves a divergence', async () => {
  clearRateLimitBucketsForTests();
  const facilitatorToken = await loginAs('jeanmarie@facilitation-patrimoine.fr');

  const res = await apiJson('POST', '/api/v1/cases/case-recon-001/documents/reconcile', undefined, facilitatorToken);
  assert.equal(res.status, 200, JSON.stringify(res.data));
  const findings = res.data.crossReferences as Finding[];

  const divergence = findings.find((f) => f.fieldType === 'PARCEL' && f.findingType === 'DIVERGENCE');
  assert.ok(divergence, 'expected a PARCEL divergence between the two differing surfaces');
  assert.equal(divergence!.reviewStatus, 'A_VERIFIER', 'a divergence on a parcel must require human review by default');
  const divergenceValues = divergence!.values as Array<{ rawValue: string; documentId: string }>;
  assert.equal(divergenceValues.length, 2);
  assert.ok(divergenceValues.some((v) => v.rawValue.includes('850')));
  assert.ok(divergenceValues.some((v) => v.rawValue.includes('920')));
  // Critically: the system must never pick one surface as "correct" — both are preserved verbatim.
  assert.notEqual(divergenceValues[0].rawValue, divergenceValues[1].rawValue);

  const concordance = findings.find((f) => f.fieldType === 'PERSON' && f.findingType === 'CONCORDANCE');
  assert.ok(concordance, 'expected a PERSON concordance for "Paul Martin" across 3 documents');
  const concordanceValues = concordance!.values as Array<{ documentId: string }>;
  assert.ok(concordanceValues.length >= 2);

  const unverified = findings.find((f) => f.fieldType === 'REFERENCE' && f.findingType === 'UNVERIFIED');
  assert.ok(unverified, 'expected a single-source, high-confidence reference to be flagged UNVERIFIED, not treated as a fact');
  assert.equal(unverified!.reviewStatus, 'DETECTE');

  const ambiguous = findings.find((f) => f.fieldType === 'ADDRESS' && f.findingType === 'AMBIGUOUS');
  assert.ok(ambiguous, 'expected a single-source, low-confidence address to be flagged AMBIGUOUS');
  assert.equal(ambiguous!.reviewStatus, 'A_VERIFIER');
});

test('2. A real-estate case with zero parcel extractions across all its documents is flagged as an ABSENCE', async () => {
  clearRateLimitBucketsForTests();
  const facilitatorToken = await loginAs('jeanmarie@facilitation-patrimoine.fr');

  const res = await apiJson('POST', '/api/v1/cases/case-recon-002/documents/reconcile', undefined, facilitatorToken);
  assert.equal(res.status, 200, JSON.stringify(res.data));
  const findings = res.data.crossReferences as Finding[];
  const absence = findings.find((f) => f.fieldType === 'PARCEL' && f.findingType === 'ABSENCE');
  assert.ok(absence, 'expected an ABSENCE finding: real-estate case, no parcel reference found anywhere');
  assert.equal(absence!.reviewStatus, 'A_VERIFIER');
});

// -----------------------------------------------------------------------------
// 3. Provenance: every finding traces back to its exact source document(s)
// -----------------------------------------------------------------------------

test('3. Every finding carries full provenance (document id, file name, confidence) for each contributing value', async () => {
  const facilitatorToken = await loginAs('jeanmarie@facilitation-patrimoine.fr');
  const res = await apiJson('GET', '/api/v1/cases/case-recon-001/documents/cross-references', undefined, facilitatorToken);
  assert.equal(res.status, 200);
  const findings = res.data.crossReferences as Finding[];
  assert.ok(findings.length > 0);
  for (const finding of findings) {
    const values = finding.values as Array<Record<string, unknown>>;
    for (const v of values) {
      assert.ok(v.documentId, 'each value must carry its source document id');
      assert.ok(v.fileName, 'each value must carry its source file name');
      assert.equal(typeof v.confidence, 'number');
      assert.ok(v.analyzedAt, 'each value must carry when it was analyzed');
    }
  }
});

// -----------------------------------------------------------------------------
// 4. A prompt-injection-flagged document's extracted values participate normally and harmlessly
// -----------------------------------------------------------------------------

test('4. A document flagged for prompt injection still contributes its extracted value to reconciliation as inert data, never as a special instruction', async () => {
  const facilitatorToken = await loginAs('jeanmarie@facilitation-patrimoine.fr');
  const res = await apiJson('GET', '/api/v1/cases/case-recon-001/documents/cross-references', undefined, facilitatorToken);
  const findings = res.data.crossReferences as Finding[];
  const concordance = findings.find((f) => f.fieldType === 'PERSON' && f.findingType === 'CONCORDANCE');
  assert.ok(concordance);
  const values = concordance!.values as Array<{ documentId: string }>;
  assert.ok(
    values.some((v) => v.documentId === 'doc-recon-5'),
    'the prompt-injection-flagged document\'s value is included like any other — it is not given any elevated effect'
  );
});

// -----------------------------------------------------------------------------
// 5. Human review workflow: confirm / reject / resolve a finding, never editing source data
// -----------------------------------------------------------------------------

test('5. A facilitator can review a finding (CONFIRME/REJETE/RESOLU); this never edits document_analysis, and a non-facilitator role is refused', async () => {
  clearRateLimitBucketsForTests();
  const facilitatorToken = await loginAs('jeanmarie@facilitation-patrimoine.fr');
  const sophieToken = await loginAs('sophie.laurent@exemple.fr'); // unrelated 'user' role

  const list = await apiJson('GET', '/api/v1/cases/case-recon-001/documents/cross-references', undefined, facilitatorToken);
  const divergence = (list.data.crossReferences as Finding[]).find((f) => f.findingType === 'DIVERGENCE')!;

  const forbidden = await apiJson(
    'PATCH',
    `/api/v1/cases/case-recon-001/documents/cross-references/${divergence.id}/review`,
    { reviewStatus: 'CONFIRME' },
    sophieToken
  );
  assert.equal(forbidden.status, 403);

  const before = await getDb().queryAll<{ extracted_parcels: string }>(
    "SELECT extracted_parcels FROM document_analysis WHERE document_id IN ('doc-recon-1','doc-recon-2')"
  );

  const review = await apiJson(
    'PATCH',
    `/api/v1/cases/case-recon-001/documents/cross-references/${divergence.id}/review`,
    { reviewStatus: 'CONFIRME', note: 'Confirmé avec le notaire : la surface réelle reste à vérifier au cadastre.' },
    facilitatorToken
  );
  assert.equal(review.status, 200, JSON.stringify(review.data));
  const updated = (review.data.crossReferences as Finding[]).find((f) => f.id === divergence.id)!;
  assert.equal(updated.reviewStatus, 'CONFIRME');
  assert.equal(updated.reviewedBy, 'Maître Jean-Marie');
  assert.ok(updated.reviewNote);
  // The two conflicting raw values must still BOTH be present, unresolved, after a human review.
  const values = updated.values as Array<{ rawValue: string }>;
  assert.equal(values.length, 2);

  const after = await getDb().queryAll<{ extracted_parcels: string }>(
    "SELECT extracted_parcels FROM document_analysis WHERE document_id IN ('doc-recon-1','doc-recon-2')"
  );
  assert.deepEqual(after, before, 'reviewing a finding must never edit the underlying document_analysis source data');
});

test('5b. Reviewing an invalid status, or a finding id from another case, is rejected', async () => {
  const facilitatorToken = await loginAs('jeanmarie@facilitation-patrimoine.fr');
  const list = await apiJson('GET', '/api/v1/cases/case-recon-001/documents/cross-references', undefined, facilitatorToken);
  const anyFinding = (list.data.crossReferences as Finding[])[0];

  const badStatus = await apiJson(
    'PATCH',
    `/api/v1/cases/case-recon-001/documents/cross-references/${anyFinding.id}/review`,
    { reviewStatus: 'VALIDATED_AS_TRUE' },
    facilitatorToken
  );
  assert.equal(badStatus.status, 400);

  const wrongCase = await apiJson(
    'PATCH',
    `/api/v1/cases/case-recon-002/documents/cross-references/${anyFinding.id}/review`,
    { reviewStatus: 'CONFIRME' },
    facilitatorToken
  );
  assert.equal(wrongCase.status, 404, 'a finding id must not be reachable through a different case');
});

// -----------------------------------------------------------------------------
// 6. Replayability: re-running reconciliation preserves human-reviewed findings
// -----------------------------------------------------------------------------

test('6. Re-running reconciliation on the same case preserves the already-reviewed finding and does not duplicate it', async () => {
  clearRateLimitBucketsForTests();
  const facilitatorToken = await loginAs('jeanmarie@facilitation-patrimoine.fr');

  const before = await apiJson('GET', '/api/v1/cases/case-recon-001/documents/cross-references', undefined, facilitatorToken);
  const reviewedBefore = (before.data.crossReferences as Finding[]).find((f) => f.reviewStatus === 'CONFIRME');
  assert.ok(reviewedBefore, 'precondition: test 5 must have already confirmed a finding');

  const rerun = await apiJson('POST', '/api/v1/cases/case-recon-001/documents/reconcile', undefined, facilitatorToken);
  assert.equal(rerun.status, 200);

  const after = await apiJson('GET', '/api/v1/cases/case-recon-001/documents/cross-references', undefined, facilitatorToken);
  const findingsAfter = after.data.crossReferences as Finding[];
  const sameCluster = findingsAfter.filter((f) => f.clusterKey === reviewedBefore!.clusterKey && f.fieldType === reviewedBefore!.fieldType);
  assert.equal(sameCluster.length, 1, 'a reviewed finding must never be duplicated by a later reconciliation run');
  assert.equal(sameCluster[0].reviewStatus, 'CONFIRME', 'the human review decision must survive a replay');
  assert.equal(sameCluster[0].id, reviewedBefore!.id, 'it must be the exact same row, not a new one');
});

test('6b. Re-running reconciliation never mutates any source document or its analysis', async () => {
  const facilitatorToken = await loginAs('jeanmarie@facilitation-patrimoine.fr');
  const db = getDb();
  const before = await db.queryAll<Record<string, unknown>>(
    "SELECT id, validation_state, antivirus_status FROM documents WHERE case_id = 'case-recon-001' ORDER BY id"
  );
  const beforeAnalysis = await db.queryAll<Record<string, unknown>>(
    `SELECT document_id, proposed_doc_type, confidence, extracted_people, extracted_dates,
            extracted_addresses, extracted_references, extracted_parcels
     FROM document_analysis a JOIN documents d ON d.id = a.document_id
     WHERE d.case_id = 'case-recon-001' ORDER BY a.document_id`
  );

  await apiJson('POST', '/api/v1/cases/case-recon-001/documents/reconcile', undefined, facilitatorToken);

  const after = await db.queryAll<Record<string, unknown>>(
    "SELECT id, validation_state, antivirus_status FROM documents WHERE case_id = 'case-recon-001' ORDER BY id"
  );
  const afterAnalysis = await db.queryAll<Record<string, unknown>>(
    `SELECT document_id, proposed_doc_type, confidence, extracted_people, extracted_dates,
            extracted_addresses, extracted_references, extracted_parcels
     FROM document_analysis a JOIN documents d ON d.id = a.document_id
     WHERE d.case_id = 'case-recon-001' ORDER BY a.document_id`
  );
  assert.deepEqual(after, before, 'reconciliation must never alter the business documents table');
  assert.deepEqual(afterAnalysis, beforeAnalysis, 'reconciliation must never alter the underlying document_analysis rows');
});

// -----------------------------------------------------------------------------
// 7. Isolation / IDOR: a user without access to the case cannot reach its findings or documents
// -----------------------------------------------------------------------------

test('7. A user with no access to case-recon-001 cannot run reconciliation, list findings, or review one (IDOR)', async () => {
  const marcToken = await loginAs('marc.bellony@exemple.mq'); // owner of a different case entirely
  const proToken = await loginAs('office.caraibes@notaires.exemple.fr'); // professional, not assigned

  assert.equal(
    (await apiJson('POST', '/api/v1/cases/case-recon-001/documents/reconcile', undefined, marcToken)).status,
    403
  );
  assert.equal(
    (await apiJson('GET', '/api/v1/cases/case-recon-001/documents/cross-references', undefined, marcToken)).status,
    403
  );
  assert.equal(
    (await apiJson('GET', '/api/v1/cases/case-recon-001/documents/cross-references', undefined, proToken)).status,
    403
  );

  // The dossier owner herself ('user' role) is also not granted this facilitator-level view —
  // consistent with the existing /analysis/exceptions convention this feature mirrors.
  const nadiaToken = await loginAs('nadia.deschamps@exemple.gp');
  assert.equal(
    (await apiJson('GET', '/api/v1/cases/case-recon-001/documents/cross-references', undefined, nadiaToken)).status,
    403
  );
});

test('7b. Unauthenticated requests to every reconciliation endpoint are rejected', async () => {
  assert.equal((await apiJson('POST', '/api/v1/cases/case-recon-001/documents/reconcile')).status, 401);
  assert.equal((await apiJson('GET', '/api/v1/cases/case-recon-001/documents/cross-references')).status, 401);
  assert.equal((await apiJson('PATCH', '/api/v1/cases/case-recon-001/documents/cross-references/x/review', { reviewStatus: 'CONFIRME' })).status, 401);
});
