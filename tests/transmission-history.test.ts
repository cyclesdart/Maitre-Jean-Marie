import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'patrimoine-transmission-history-test-'));
const TEST_SQLITE_PATH = path.join(TEST_ROOT, 'transmission-history.db');
const TEST_ENCRYPTED_DIR = path.join(TEST_ROOT, 'encrypted-objects');

process.env.NODE_ENV = 'test';
process.env.GEMINI_API_KEY = '';
process.env.SESSION_SECRET = crypto.randomBytes(48).toString('hex');
process.env.TEST_SQLITE_PATH = TEST_SQLITE_PATH;
process.env.LOCAL_ENCRYPTED_DIR = TEST_ENCRYPTED_DIR;
process.env.DOC_ENCRYPTION_KEY_ID = 'kek-transmission-history-v1';
process.env.DOC_ENCRYPTION_MASTER_KEY = crypto.randomBytes(32).toString('hex');
process.env.ENABLE_DEMO_AUTH = 'false';

import { createConfiguredExpressApp } from '../server';
import {
  createDbAdapter,
  getDb,
  initDatabaseSchema,
  seedDatabaseIfEmpty,
  setDbAdapterForTesting,
  type DbAdapter,
} from '../server/db';
import { clearRateLimitBucketsForTests } from '../server/security';

let server: http.Server;
let baseUrl = '';

test.before(async () => {
  const adapter = createDbAdapter({ dialect: 'sqlite', sqlitePath: TEST_SQLITE_PATH });
  setDbAdapterForTesting(adapter);
  await initDatabaseSchema(adapter);
  await seedDatabaseIfEmpty(adapter);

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

type HistoryTimelineEntry = Record<string, unknown>;
type HistoryTransmissionEntry = { transmission: Record<string, unknown>; timeline: HistoryTimelineEntry[] };
type HistoryPayload = { attempts: Record<string, unknown>[]; transmissions: HistoryTransmissionEntry[] };

async function getHistory(caseId: string, token: string): Promise<HistoryPayload> {
  const res = await apiJson('GET', `/api/v1/cases/${caseId}/transmission-history`, undefined, token);
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return res.data.history as unknown as HistoryPayload;
}

/** Creates a fresh transmission (status 'TRANSMIS') on case-fr-003, fully isolated from any
 * sale-proof data left over by other tests, so each scenario below can rely on a clean slate. */
async function createFreshTransmission(facilitatorToken: string, label: string): Promise<string> {
  const res = await apiJson(
    'POST',
    '/api/v1/transmissions',
    { caseId: 'case-fr-003', recipientName: `Office Notarial — ${label}`, recipientType: 'Notaire' },
    facilitatorToken
  );
  assert.equal(res.status, 201, JSON.stringify(res.data));
  const transmissions = (res.data.case as { transmissions: { id: string; status: string; createdAt: string }[] }).transmissions;
  const freshest = [...transmissions].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))[0];
  assert.equal(freshest.status, 'TRANSMIS');
  return freshest.id;
}

// -----------------------------------------------------------------------------
// 1. Création d'une transmission + historique des transitions + consultation
// -----------------------------------------------------------------------------

test('1. A successful transmission creation is recorded in the status history as APPLIED (null -> TRANSMIS)', async () => {
  clearRateLimitBucketsForTests();
  const facilitatorToken = await loginAs('jeanmarie@facilitation-patrimoine.fr');
  const sophieToken = await loginAs('sophie.laurent@exemple.fr');

  const transId = await createFreshTransmission(facilitatorToken, 'T1');

  const history = await getHistory('case-fr-003', sophieToken);
  const entry = history.transmissions.find((t) => t.transmission.id === transId);
  assert.ok(entry, 'expected a history entry for the newly created transmission');
  const creationEvent = entry!.timeline.find((ev) => ev.kind === 'STATUS_TRANSITION' && ev.toStatus === 'TRANSMIS');
  assert.ok(creationEvent);
  assert.equal(creationEvent!.fromStatus, null);
  assert.equal(creationEvent!.outcome, 'APPLIED');
  assert.equal(creationEvent!.actorName, 'Maître Jean-Marie');
});

// -----------------------------------------------------------------------------
// 2. Preuves documentaires associées + accusé de réception déclaratif
// -----------------------------------------------------------------------------

test('2a. Sale-proof history exposes the associated proof document (trans-001, pre-existing seed transmission)', async () => {
  clearRateLimitBucketsForTests();
  const sophieToken = await loginAs('sophie.laurent@exemple.fr');

  const declareRes = await apiJson(
    'POST',
    '/api/v1/transmissions/trans-001/sale-declaration',
    { proofType: 'ATTESTATION_NOTARIALE', proofReference: 'NOT-69006-2026-0001', proofDocumentId: 'doc-302' },
    sophieToken
  );
  assert.equal(declareRes.status, 200);

  const history = await getHistory('case-fr-003', sophieToken);
  const trans001 = history.transmissions.find((t) => t.transmission.id === 'trans-001');
  assert.ok(trans001);
  const justifiedEvent = trans001!.timeline.find((ev) => ev.kind === 'SALE_PROOF' && ev.stage === 'JUSTIFIED');
  assert.ok(justifiedEvent, 'expected a JUSTIFIED sale-proof event');
  assert.deepEqual(justifiedEvent!.proofDocument, { id: 'doc-302', fileName: 'Titre_Lyon6_Sophie_Laurent.pdf' });
});

test('2b. A TRANSMIS -> REÇU transition is tagged as a declarative, non-legal receipt acknowledgement', async () => {
  clearRateLimitBucketsForTests();
  const facilitatorToken = await loginAs('jeanmarie@facilitation-patrimoine.fr');
  const sophieToken = await loginAs('sophie.laurent@exemple.fr');

  const transId = await createFreshTransmission(facilitatorToken, 'T2b');

  const receiptRes = await apiJson(
    'PATCH',
    `/api/v1/transmissions/${transId}/status`,
    { status: 'REÇU', receiptNote: 'Confirmé par mail du cabinet notarial.' },
    facilitatorToken
  );
  assert.equal(receiptRes.status, 200, JSON.stringify(receiptRes.data));

  const history = await getHistory('case-fr-003', sophieToken);
  const entry = history.transmissions.find((t) => t.transmission.id === transId);
  const receiptEvent = entry!.timeline.find((ev) => ev.kind === 'STATUS_TRANSITION' && ev.toStatus === 'REÇU');
  assert.ok(receiptEvent);
  assert.equal(receiptEvent!.isReceiptAcknowledgement, true);
  assert.equal(receiptEvent!.receiptNote, 'Confirmé par mail du cabinet notarial.');
  assert.equal(receiptEvent!.outcome, 'APPLIED');
  assert.equal(receiptEvent!.fromStatus, 'TRANSMIS');
});

// -----------------------------------------------------------------------------
// 3. Tentatives de transition non autorisées (illégales ou hors permission)
// -----------------------------------------------------------------------------

test('3a. An illegal status transition (TRANSMIS -> VENTE RÉALISÉE, skipping the required steps) is rejected, never mutates transmissions.status, and is recorded as REJECTED', async () => {
  clearRateLimitBucketsForTests();
  const facilitatorToken = await loginAs('jeanmarie@facilitation-patrimoine.fr');
  const sophieToken = await loginAs('sophie.laurent@exemple.fr');

  const transId = await createFreshTransmission(facilitatorToken, 'T3a');

  const illegal = await apiJson(
    'PATCH',
    `/api/v1/transmissions/${transId}/status`,
    { status: 'VENTE RÉALISÉE', saleProofType: 'ATTESTATION_NOTARIALE', saleProofReference: 'NOT-69006-2026-T3A', saleProofDocumentId: 'doc-302' },
    facilitatorToken
  );
  assert.equal(illegal.status, 422, JSON.stringify(illegal.data));

  const after = await apiJson('GET', '/api/v1/cases/case-fr-003', undefined, sophieToken);
  const transAfter = (after.data.case as { transmissions: { id: string; status: string }[] }).transmissions.find(
    (t) => t.id === transId
  );
  assert.equal(transAfter?.status, 'TRANSMIS', 'the illegal attempt must never mutate the real status');

  const history = await getHistory('case-fr-003', sophieToken);
  const entry = history.transmissions.find((t) => t.transmission.id === transId);
  const rejectedEvent = entry!.timeline.find(
    (ev) => ev.kind === 'STATUS_TRANSITION' && ev.toStatus === 'VENTE RÉALISÉE' && ev.outcome === 'REJECTED'
  );
  assert.ok(rejectedEvent, 'the rejected attempt must still be recorded in the audit trail');
  assert.equal(rejectedEvent!.fromStatus, 'TRANSMIS');
});

test('3b. A non-facilitator/admin role can never reach the status-transition endpoint (permission layer, not business logic)', async () => {
  const sophieToken = await loginAs('sophie.laurent@exemple.fr'); // role = 'user', owner of case-fr-003
  const res = await apiJson('PATCH', '/api/v1/transmissions/trans-001/status', { status: 'VENTE RÉALISÉE' }, sophieToken);
  assert.equal(res.status, 403);

  const proToken = await loginAs('office.caraibes@notaires.exemple.fr'); // role = 'professional'
  const res2 = await apiJson('PATCH', '/api/v1/transmissions/trans-001/status', { status: 'VENTE RÉALISÉE' }, proToken);
  assert.equal(res2.status, 403);
});

// -----------------------------------------------------------------------------
// 4. Isolation / permissions sur la consultation de l'historique
// -----------------------------------------------------------------------------

test('4. A user with no access to the case cannot read its transmission history (IDOR)', async () => {
  const marcToken = await loginAs('marc.bellony@exemple.mq'); // owner of case-mq-002, unrelated to case-fr-003
  const res = await apiJson('GET', '/api/v1/cases/case-fr-003/transmission-history', undefined, marcToken);
  assert.equal(res.status, 403);

  const proToken = await loginAs('office.caraibes@notaires.exemple.fr'); // professional, not assigned to case-fr-003
  const res2 = await apiJson('GET', '/api/v1/cases/case-fr-003/transmission-history', undefined, proToken);
  assert.equal(res2.status, 403);
});

test('4b. Unauthenticated requests to the history endpoint are rejected', async () => {
  const res = await apiJson('GET', '/api/v1/cases/case-fr-003/transmission-history');
  assert.equal(res.status, 401);
});

// -----------------------------------------------------------------------------
// 5. Tentative de contournement de VENTE RÉALISÉE, puis validation légitime +
//    cohérence audit/notification/historique, puis concurrence/rejeu
// -----------------------------------------------------------------------------

test('5a. A VENTE RÉALISÉE attempt with no proof at all is rejected and recorded, and never silently succeeds', async () => {
  clearRateLimitBucketsForTests();
  const facilitatorToken = await loginAs('jeanmarie@facilitation-patrimoine.fr');
  const sophieToken = await loginAs('sophie.laurent@exemple.fr');

  const transId = await createFreshTransmission(facilitatorToken, 'T5a');
  const toTraitement = await apiJson('PATCH', `/api/v1/transmissions/${transId}/status`, { status: 'EN TRAITEMENT' }, facilitatorToken);
  assert.equal(toTraitement.status, 200, JSON.stringify(toTraitement.data));

  const bypass = await apiJson(
    'PATCH',
    `/api/v1/transmissions/${transId}/status`,
    { status: 'VENTE RÉALISÉE' }, // this transmission has never had any sale-declaration: no stored proof to fall back on
    facilitatorToken
  );
  assert.equal(bypass.status, 422, JSON.stringify(bypass.data));

  const after = await apiJson('GET', '/api/v1/cases/case-fr-003', undefined, sophieToken);
  const trans = (after.data.case as { transmissions: { id: string; status: string }[] }).transmissions.find(
    (t) => t.id === transId
  );
  assert.equal(trans?.status, 'EN TRAITEMENT', 'VENTE RÉALISÉE must never be reachable without valid proof');
});

test('5b. A legitimate VENTE RÉALISÉE is coherent across audit_logs, notifications and transmission_status_history', async () => {
  clearRateLimitBucketsForTests();
  const facilitatorToken = await loginAs('jeanmarie@facilitation-patrimoine.fr');
  const sophieToken = await loginAs('sophie.laurent@exemple.fr');

  // trans-001 was JUSTIFIED in test 2a and is still 'EN TRAITEMENT' (never moved by any other test).
  const validate = await apiJson(
    'PATCH',
    '/api/v1/transmissions/trans-001/status',
    {
      status: 'VENTE RÉALISÉE',
      saleProofType: 'ATTESTATION_NOTARIALE',
      saleProofReference: 'NOT-69006-2026-0001',
      saleProofDocumentId: 'doc-302',
    },
    facilitatorToken
  );
  assert.equal(validate.status, 200, JSON.stringify(validate.data));

  const db = getDb();
  const auditRow = await db.queryOne<{ action: string }>(
    "SELECT action FROM audit_logs WHERE resource_type = 'transmission' AND resource_id = 'trans-001' AND action = 'SALE_VALIDATED'"
  );
  assert.ok(auditRow, 'expected a SALE_VALIDATED audit log entry');

  const notifRow = await db.queryOne<{ event_type: string }>(
    "SELECT event_type FROM notifications WHERE reference_id = 'trans-001' AND event_type = 'SALE_VALIDATED'"
  );
  assert.ok(notifRow, 'expected a SALE_VALIDATED notification for the dossier owner');

  const history = await getHistory('case-fr-003', sophieToken);
  const trans001 = history.transmissions.find((t) => t.transmission.id === 'trans-001');
  const validatedEvent = trans001!.timeline.find(
    (ev) => ev.kind === 'STATUS_TRANSITION' && ev.toStatus === 'VENTE RÉALISÉE' && ev.outcome === 'APPLIED'
  );
  assert.ok(validatedEvent, 'expected an APPLIED transition history entry to VENTE RÉALISÉE');
  assert.equal(validatedEvent!.notificationEventType, 'SALE_VALIDATED');
});

test('5c. A same-status resend (replay) never re-runs the mutation, audit log, history entry or notification a second time', async () => {
  clearRateLimitBucketsForTests();
  const facilitatorToken = await loginAs('jeanmarie@facilitation-patrimoine.fr');
  const sophieToken = await loginAs('sophie.laurent@exemple.fr');

  // trans-001 is now 'VENTE RÉALISÉE' (terminal) after test 5b. Resending the exact same
  // target status must be a harmless no-op, not a second validation event.
  const resend = await apiJson(
    'PATCH',
    '/api/v1/transmissions/trans-001/status',
    {
      status: 'VENTE RÉALISÉE',
      saleProofType: 'ATTESTATION_NOTARIALE',
      saleProofReference: 'NOT-69006-2026-0001',
      saleProofDocumentId: 'doc-302',
    },
    facilitatorToken
  );
  assert.equal(resend.status, 200, JSON.stringify(resend.data));

  const db = getDb();
  const validatedCount = await db.queryOne<{ cnt: number }>(
    "SELECT COUNT(*) as cnt FROM sale_proof_history WHERE transmission_id = 'trans-001' AND stage = 'VALIDATED'"
  );
  assert.equal(Number(validatedCount?.cnt), 1, 'resending the same final status must not duplicate sale_proof_history');

  const notifCount = await db.queryOne<{ cnt: number }>(
    "SELECT COUNT(*) as cnt FROM notifications WHERE reference_id = 'trans-001' AND event_type = 'SALE_VALIDATED'"
  );
  assert.equal(Number(notifCount?.cnt), 1, 'resending the same final status must not duplicate the notification');

  const history = await getHistory('case-fr-003', sophieToken);
  const trans001 = history.transmissions.find((t) => t.transmission.id === 'trans-001');
  const validatedEvents = trans001!.timeline.filter(
    (ev) => ev.kind === 'STATUS_TRANSITION' && ev.toStatus === 'VENTE RÉALISÉE' && ev.outcome === 'APPLIED'
  );
  assert.equal(validatedEvents.length, 1, 'resending the same final status must not duplicate the history entry either');
});

test('5d. Two genuinely concurrent, identical status-transition requests settle on one consistent outcome', async () => {
  clearRateLimitBucketsForTests();
  const facilitatorToken = await loginAs('jeanmarie@facilitation-patrimoine.fr');
  const sophieToken = await loginAs('sophie.laurent@exemple.fr');

  const transId = await createFreshTransmission(facilitatorToken, 'T5d');
  const prep = await apiJson('PATCH', `/api/v1/transmissions/${transId}/status`, { status: 'EN TRAITEMENT' }, facilitatorToken);
  assert.equal(prep.status, 200);

  const payload = {
    status: 'VENTE RÉALISÉE',
    saleProofType: 'ATTESTATION_NOTARIALE',
    saleProofReference: 'NOT-69006-2026-T5D',
    saleProofDocumentId: 'doc-302',
  };
  const [r1, r2] = await Promise.all([
    apiJson('PATCH', `/api/v1/transmissions/${transId}/status`, payload, facilitatorToken),
    apiJson('PATCH', `/api/v1/transmissions/${transId}/status`, payload, facilitatorToken),
  ]);
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);

  const after = await apiJson('GET', '/api/v1/cases/case-fr-003', undefined, sophieToken);
  const trans = (after.data.case as { transmissions: { id: string; status: string }[] }).transmissions.find(
    (t) => t.id === transId
  );
  assert.equal(trans?.status, 'VENTE RÉALISÉE', 'the final state must be consistent regardless of which request "won" the race');

  const db = getDb();
  const notifRows = await db.queryAll<{ id: string }>(
    "SELECT id FROM notifications WHERE reference_id = ? AND event_type = 'SALE_VALIDATED'",
    [transId]
  );
  assert.equal(notifRows.length, 1, 'the dossier owner must never be notified twice for one business outcome');

  const appliedRows = await db.queryAll<{ id: string }>(
    "SELECT id FROM transmission_status_history WHERE transmission_id = ? AND to_status = 'VENTE RÉALISÉE' AND outcome = 'APPLIED'",
    [transId]
  );
  assert.equal(appliedRows.length, 1, 'only one of the two identical requests may record an APPLIED history entry');
  const auditRows = await db.queryAll<{ id: string }>(
    "SELECT id FROM audit_logs WHERE resource_type = 'transmission' AND resource_id = ? AND action = 'SALE_VALIDATED'",
    [transId]
  );
  assert.equal(auditRows.length, 1, 'only one of the two identical requests may write the SALE_VALIDATED audit entry');
});

test('5e. Two concurrent, mutually exclusive transitions (VENTE RÉALISÉE vs DEMANDE COMPLÉMENTAIRE): exactly one applies, no lost update', async () => {
  clearRateLimitBucketsForTests();
  const facilitatorToken = await loginAs('jeanmarie@facilitation-patrimoine.fr');
  const db = getDb();
  const loserCodes: number[] = [];

  // From ÉVOLUTION DU DOSSIER both targets are legal, but neither is reachable from the other
  // (VENTE RÉALISÉE is terminal; DEMANDE COMPLÉMENTAIRE -> VENTE RÉALISÉE is not allowed). So in
  // ANY serial order exactly one may succeed: two 200s can only come from a lost update.
  for (let round = 0; round < 6; round += 1) {
    clearRateLimitBucketsForTests();
    const transId = await createFreshTransmission(facilitatorToken, `T5e-${round}`);
    for (const step of ['EN TRAITEMENT', 'ÉVOLUTION DU DOSSIER']) {
      const r = await apiJson('PATCH', `/api/v1/transmissions/${transId}/status`, { status: step }, facilitatorToken);
      assert.equal(r.status, 200, JSON.stringify(r.data));
    }

    const salePayload = {
      status: 'VENTE RÉALISÉE',
      saleProofType: 'ATTESTATION_NOTARIALE',
      saleProofReference: `NOT-69006-2026-T5E${round}`,
      saleProofDocumentId: 'doc-302',
    };
    const [sale, dc] = await Promise.all([
      apiJson('PATCH', `/api/v1/transmissions/${transId}/status`, salePayload, facilitatorToken),
      apiJson('PATCH', `/api/v1/transmissions/${transId}/status`, { status: 'DEMANDE COMPLÉMENTAIRE' }, facilitatorToken),
    ]);
    const winners = [sale, dc].filter((r) => r.status === 200);
    assert.equal(winners.length, 1, `round ${round}: exactly one transition may win, got ${sale.status}/${dc.status}`);
    const loser = sale.status === 200 ? dc : sale;
    assert.ok([409, 422].includes(loser.status), `round ${round}: loser must be rejected (409 race / 422 serial), got ${loser.status}`);
    loserCodes.push(loser.status);
    const winner = sale.status === 200 ? 'VENTE RÉALISÉE' : 'DEMANDE COMPLÉMENTAIRE';

    const row = await db.queryOne<{ status: string; sale_validation_state: string | null }>(
      'SELECT status, sale_validation_state FROM transmissions WHERE id = ?',
      [transId]
    );
    assert.equal(row?.status, winner, 'the persisted status must be the one the 200 response reported');
    if (winner === 'DEMANDE COMPLÉMENTAIRE') {
      assert.notEqual(row?.sale_validation_state, 'VALIDATED', 'a losing sale validation must leave no trace on the row');
    }

    const applied = await db.queryAll<{ to_status: string }>(
      "SELECT to_status FROM transmission_status_history WHERE transmission_id = ? AND outcome = 'APPLIED' AND from_status = 'ÉVOLUTION DU DOSSIER'",
      [transId]
    );
    assert.deepEqual(applied.map((a) => a.to_status), [winner], 'history must record exactly the winning transition');

    const audits = await db.queryAll<{ id: string }>(
      "SELECT id FROM audit_logs WHERE resource_type = 'transmission' AND resource_id = ? AND action IN ('SALE_VALIDATED', 'TRANSMISSION_STATUS_UPDATED') AND details_json LIKE '%\"from\":\"ÉVOLUTION DU DOSSIER\"%'",
      [transId]
    );
    assert.equal(audits.length, 1, 'the losing request must leave no audit entry');

    const salesProofValidated = await db.queryAll<{ id: string }>(
      "SELECT id FROM sale_proof_history WHERE transmission_id = ? AND stage = 'VALIDATED'",
      [transId]
    );
    assert.equal(salesProofValidated.length, winner === 'VENTE RÉALISÉE' ? 1 : 0);

    const notifs = await db.queryAll<{ id: string }>(
      "SELECT id FROM notifications WHERE reference_id = ? AND (event_type = 'SALE_VALIDATED' OR (event_type = 'TRANSMISSION_STATUS_UPDATED' AND title LIKE '%DEMANDE COMPLÉMENTAIRE%'))",
      [transId]
    );
    assert.equal(notifs.length, 1, 'the owner must be notified of the winning transition only');
  }
  console.log(`5e loser status codes: ${loserCodes.join(',')}`);
});

test('5f. Forced interleaving: both requests read ÉVOLUTION DU DOSSIER before either commits; the second write is rejected (409) and leaves no trace', async () => {
  clearRateLimitBucketsForTests();
  const facilitatorToken = await loginAs('jeanmarie@facilitation-patrimoine.fr');
  const transId = await createFreshTransmission(facilitatorToken, 'T5f');
  for (const step of ['EN TRAITEMENT', 'ÉVOLUTION DU DOSSIER']) {
    const r = await apiJson('PATCH', `/api/v1/transmissions/${transId}/status`, { status: step }, facilitatorToken);
    assert.equal(r.status, 200, JSON.stringify(r.data));
  }

  // Test-only wrapper around the real adapter: the handler's initial read of this transmission
  // returns only once BOTH requests have performed it, so both validate against the same stale
  // status. No lock or transaction is held while waiting (the rate limiter's own transactions
  // proceed normally).
  const realDb = getDb() as DbAdapter;
  let reads = 0;
  let releaseReads!: () => void;
  const bothRead = new Promise<void>((resolve) => {
    releaseReads = resolve;
  });
  const gated = new Proxy(realDb, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (prop === 'queryOne') {
        return async (sql: string, params?: unknown[]) => {
          const row = await target.queryOne(sql, params);
          if (sql === 'SELECT * FROM transmissions WHERE id = ?' && params?.[0] === transId) {
            reads += 1;
            if (reads >= 2) releaseReads();
            await Promise.race([bothRead, new Promise((r) => setTimeout(r, 3000))]);
          }
          return row;
        };
      }
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }) as DbAdapter;

  const salePayload = {
    status: 'VENTE RÉALISÉE',
    saleProofType: 'ATTESTATION_NOTARIALE',
    saleProofReference: 'NOT-69006-2026-T5F',
    saleProofDocumentId: 'doc-302',
  };
  setDbAdapterForTesting(gated);
  let sale: { status: number; data: Record<string, unknown> };
  let dc: { status: number; data: Record<string, unknown> };
  try {
    [sale, dc] = await Promise.all([
      apiJson('PATCH', `/api/v1/transmissions/${transId}/status`, salePayload, facilitatorToken),
      apiJson('PATCH', `/api/v1/transmissions/${transId}/status`, { status: 'DEMANDE COMPLÉMENTAIRE' }, facilitatorToken),
    ]);
  } finally {
    setDbAdapterForTesting(realDb);
  }
  assert.ok(reads >= 2, 'both requests must have read the transmission before either wrote');

  const codes = [sale.status, dc.status].sort();
  assert.deepEqual(codes, [200, 409], `exactly one write may apply and the other must be a 409 conflict, got ${sale.status}/${dc.status}`);
  const loser = sale.status === 409 ? sale : dc;
  assert.match(String(loser.data.error), /modifié entre-temps/);
  const winner = sale.status === 200 ? 'VENTE RÉALISÉE' : 'DEMANDE COMPLÉMENTAIRE';

  const db = getDb();
  const row = await db.queryOne<{ status: string; sale_validation_state: string | null }>(
    'SELECT status, sale_validation_state FROM transmissions WHERE id = ?',
    [transId]
  );
  assert.equal(row?.status, winner);
  if (winner === 'DEMANDE COMPLÉMENTAIRE') {
    assert.notEqual(row?.sale_validation_state, 'VALIDATED');
  }

  const applied = await db.queryAll<{ to_status: string }>(
    "SELECT to_status FROM transmission_status_history WHERE transmission_id = ? AND outcome = 'APPLIED' AND from_status = 'ÉVOLUTION DU DOSSIER'",
    [transId]
  );
  assert.deepEqual(applied.map((a) => a.to_status), [winner], 'history must contain only the applied transition');

  const audits = await db.queryAll<{ id: string }>(
    "SELECT id FROM audit_logs WHERE resource_type = 'transmission' AND resource_id = ? AND action IN ('SALE_VALIDATED', 'TRANSMISSION_STATUS_UPDATED') AND details_json LIKE '%\"from\":\"ÉVOLUTION DU DOSSIER\"%'",
    [transId]
  );
  assert.equal(audits.length, 1, 'the rolled-back request must leave no audit entry');

  const saleValidated = await db.queryAll<{ id: string }>(
    "SELECT id FROM sale_proof_history WHERE transmission_id = ? AND stage = 'VALIDATED'",
    [transId]
  );
  assert.equal(saleValidated.length, winner === 'VENTE RÉALISÉE' ? 1 : 0);

  const notifs = await db.queryAll<{ id: string }>(
    "SELECT id FROM notifications WHERE reference_id = ? AND (event_type = 'SALE_VALIDATED' OR (event_type = 'TRANSMISSION_STATUS_UPDATED' AND title LIKE '%DEMANDE COMPLÉMENTAIRE%'))",
    [transId]
  );
  assert.equal(notifs.length, 1, 'only the applied transition may notify the owner');
});
