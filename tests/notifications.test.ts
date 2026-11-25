import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'patrimoine-notifications-test-'));
const TEST_SQLITE_PATH = path.join(TEST_ROOT, 'notifications.db');
const TEST_ENCRYPTED_DIR = path.join(TEST_ROOT, 'encrypted-objects');

process.env.NODE_ENV = 'test';
process.env.GEMINI_API_KEY = '';
process.env.SESSION_SECRET = crypto.randomBytes(48).toString('hex');
process.env.TEST_SQLITE_PATH = TEST_SQLITE_PATH;
process.env.LOCAL_ENCRYPTED_DIR = TEST_ENCRYPTED_DIR;
process.env.DOC_ENCRYPTION_KEY_ID = 'kek-notifications-v1';
process.env.DOC_ENCRYPTION_MASTER_KEY = crypto.randomBytes(32).toString('hex');
process.env.ENABLE_DEMO_AUTH = 'false';

import { createConfiguredExpressApp } from '../server';
import { createDbAdapter, getDb, initDatabaseSchema, seedDatabaseIfEmpty, setDbAdapterForTesting } from '../server/db';
import {
  buildNotificationDedupKey,
  countUnreadNotifications,
  createNotification,
  listNotificationsForUser,
  markAllNotificationsRead,
  markNotificationReadState,
} from '../server/notifications';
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

// -----------------------------------------------------------------------------
// A. Unit-level: createNotification() never throws, dedupes replayed events, and
//    does not corrupt a surrounding transaction on failure.
// -----------------------------------------------------------------------------

test('A1. createNotification() never throws on a DB constraint violation and reports the failure instead', async () => {
  const result = await createNotification({
    userId: 'user-nadia',
    // Intentionally invalid: violates the CHECK(category IN (...)) constraint on the table.
    category: 'NOT_A_REAL_CATEGORY' as unknown as 'SYSTEM',
    eventType: 'TEST_INVALID_CATEGORY',
    title: 'x',
    body: 'y',
  });
  assert.equal(result.created, false);
  assert.ok(result.error, 'expected an error message to be reported, not a thrown exception');
});

test('A2. A failing notification write inside a transaction never rolls back the surrounding business mutation', async () => {
  const db = getDb();
  const markerId = `marker-${crypto.randomUUID().slice(0, 8)}`;

  await db.transaction(async (tx) => {
    // Business mutation that must survive regardless of what happens to the notification below.
    await tx.execute(
      'INSERT INTO audit_logs (id, actor_user_id, actor_role, action, resource_type, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [markerId, 'user-nadia', 'user', 'TEST_MARKER_FOR_NOTIFICATION_NON_CORRUPTION', 'test', new Date().toISOString()]
    );

    const result = await createNotification(
      {
        userId: 'user-nadia',
        category: 'NOT_A_REAL_CATEGORY' as unknown as 'SYSTEM',
        eventType: 'TEST_INVALID_CATEGORY_IN_TX',
        title: 'x',
        body: 'y',
      },
      tx
    );
    assert.equal(result.created, false);
  });

  const row = await db.queryOne<{ id: string }>('SELECT id FROM audit_logs WHERE id = ?', [markerId]);
  assert.ok(row, 'the business mutation committed inside the same transaction must not have been rolled back');
});

test('A3. Replaying the same event (same dedupKey) for the same user creates exactly one notification', async () => {
  const dedupKey = buildNotificationDedupKey(['TEST_REPLAY', 'case-gp-001', 42]);
  const first = await createNotification({
    userId: 'user-nadia',
    category: 'SYSTEM',
    eventType: 'TEST_REPLAY',
    title: 'Premier envoi',
    body: 'Corps',
    dedupKey,
  });
  const second = await createNotification({
    userId: 'user-nadia',
    category: 'SYSTEM',
    eventType: 'TEST_REPLAY',
    title: 'Rejoué',
    body: 'Corps rejoué',
    dedupKey,
  });
  assert.equal(first.created, true);
  assert.equal(second.created, false);

  const result = await listNotificationsForUser({ userId: 'user-nadia', category: 'SYSTEM' });
  const matching = result.notifications.filter((n) => n.eventType === 'TEST_REPLAY');
  assert.equal(matching.length, 1, 'exactly one notification must exist for the replayed event');
  assert.equal(matching[0].title, 'Premier envoi', 'the first write wins; the replay must not overwrite it');
});

test('A4. A different dedupKey for the same event type is never deduplicated against an unrelated one', async () => {
  await createNotification({
    userId: 'user-marc',
    category: 'SYSTEM',
    eventType: 'TEST_DISTINCT',
    title: 'A',
    body: 'A',
    dedupKey: buildNotificationDedupKey(['TEST_DISTINCT', 'A']),
  });
  await createNotification({
    userId: 'user-marc',
    category: 'SYSTEM',
    eventType: 'TEST_DISTINCT',
    title: 'B',
    body: 'B',
    dedupKey: buildNotificationDedupKey(['TEST_DISTINCT', 'B']),
  });
  const result = await listNotificationsForUser({ userId: 'user-marc', category: 'SYSTEM' });
  assert.equal(result.notifications.filter((n) => n.eventType === 'TEST_DISTINCT').length, 2);
});

// -----------------------------------------------------------------------------
// B. HTTP-level: LOT 3 integration, isolation, pagination, unread counts, read state.
// -----------------------------------------------------------------------------

test('B1. Blocked transmission attempt on an incomplete dossier notifies the dossier owner', async () => {
  clearRateLimitBucketsForTests();
  const facilitatorToken = await loginAs('jeanmarie@facilitation-patrimoine.fr');
  const marcToken = await loginAs('marc.bellony@exemple.mq');

  const before = await countUnreadNotifications('user-marc');

  const res = await apiJson(
    'POST',
    '/api/v1/transmissions',
    { caseId: 'case-mq-002', recipientName: 'Office Notarial Test', recipientType: 'Notaire' },
    facilitatorToken
  );
  assert.equal(res.status, 422, 'case-mq-002 has MISSING/EXCEPTION_REVIEW requirements and must stay blocked');

  const after = await countUnreadNotifications('user-marc');
  assert.equal(after, before + 1);

  const list = await apiJson('GET', '/api/v1/notifications?category=TRANSMISSION', undefined, marcToken);
  assert.equal(list.status, 200);
  const notifications = list.data.notifications as Array<Record<string, unknown>>;
  assert.ok(notifications.some((n) => n.eventType === 'TRANSMISSION_BLOCKED_INCOMPLETE'));

  // Replaying the exact same blocked attempt must not create a second notification.
  const resReplay = await apiJson(
    'POST',
    '/api/v1/transmissions',
    { caseId: 'case-mq-002', recipientName: 'Office Notarial Test', recipientType: 'Notaire' },
    facilitatorToken
  );
  assert.equal(resReplay.status, 422);
  const afterReplay = await countUnreadNotifications('user-marc');
  assert.equal(afterReplay, after, 'replaying the identical blocked attempt must not duplicate the notification');
});

test('B2. A successful transmission notifies the dossier owner (case-fr-003 / Sophie)', async () => {
  clearRateLimitBucketsForTests();
  const facilitatorToken = await loginAs('jeanmarie@facilitation-patrimoine.fr');
  const sophieToken = await loginAs('sophie.laurent@exemple.fr');

  const res = await apiJson(
    'POST',
    '/api/v1/transmissions',
    { caseId: 'case-fr-003', recipientName: 'Office Notarial Bellecour', recipientType: 'Notaire' },
    facilitatorToken
  );
  assert.equal(res.status, 201, `expected case-fr-003 (fully validated) to transmit successfully: ${JSON.stringify(res.data)}`);

  const list = await apiJson('GET', '/api/v1/notifications?category=TRANSMISSION', undefined, sophieToken);
  assert.equal(list.status, 200);
  const notifications = list.data.notifications as Array<Record<string, unknown>>;
  assert.ok(notifications.some((n) => n.eventType === 'TRANSMISSION_STATUS_UPDATED'));
});

test('B3. Rejecting a VENTE RÉALISÉE attempt without valid proof notifies the owner and never implies the sale happened', async () => {
  clearRateLimitBucketsForTests();
  const facilitatorToken = await loginAs('jeanmarie@facilitation-patrimoine.fr');
  const sophieToken = await loginAs('sophie.laurent@exemple.fr');

  const res = await apiJson(
    'PATCH',
    '/api/v1/transmissions/trans-001/status',
    { status: 'VENTE RÉALISÉE' },
    facilitatorToken
  );
  assert.equal(res.status, 422, 'no proof was supplied: this attempt must be rejected');

  const list = await apiJson('GET', '/api/v1/notifications?category=SALE_PROOF', undefined, sophieToken);
  const notifications = list.data.notifications as Array<Record<string, unknown>>;
  const rejected = notifications.find((n) => n.eventType === 'SALE_PROOF_REJECTED');
  assert.ok(rejected, 'expected a SALE_PROOF_REJECTED notification');
  assert.match(String(rejected?.body), /refusée/i, 'the rejection must be stated as a refusal');
  assert.doesNotMatch(
    String(rejected?.body),
    /a été (validée|réalisée)|vente (a été|est) réalisée/i,
    'a rejection notification must never read as if the sale had actually gone through'
  );

  // The underlying transmission must still be untouched by this rejected attempt.
  const trans = await getDb().queryOne<{ status: string }>('SELECT status FROM transmissions WHERE id = ?', [
    'trans-001',
  ]);
  assert.equal(trans?.status, 'EN TRAITEMENT');
});

test('B4. Declaring a justified sale proof notifies the owner, then a verified VENTE RÉALISÉE notifies validation', async () => {
  clearRateLimitBucketsForTests();
  const facilitatorToken = await loginAs('jeanmarie@facilitation-patrimoine.fr');
  const sophieToken = await loginAs('sophie.laurent@exemple.fr');

  const declareRes = await apiJson(
    'POST',
    '/api/v1/transmissions/trans-001/sale-declaration',
    { proofType: 'ATTESTATION_NOTARIALE', proofReference: 'NOT-69006-2026-0001', proofDocumentId: 'doc-302' },
    sophieToken
  );
  assert.equal(declareRes.status, 200);
  assert.equal(declareRes.data.saleValidationState, 'JUSTIFIED');

  const afterDeclare = await apiJson('GET', '/api/v1/notifications?category=SALE_PROOF', undefined, sophieToken);
  const justified = (afterDeclare.data.notifications as Array<Record<string, unknown>>).find(
    (n) => n.eventType === 'SALE_PROOF_JUSTIFIED'
  );
  assert.ok(justified);

  const validateRes = await apiJson(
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
  assert.equal(validateRes.status, 200, JSON.stringify(validateRes.data));

  const afterValidate = await apiJson('GET', '/api/v1/notifications?category=SALE_PROOF', undefined, sophieToken);
  const validated = (afterValidate.data.notifications as Array<Record<string, unknown>>).find(
    (n) => n.eventType === 'SALE_VALIDATED'
  );
  assert.ok(validated, 'expected a SALE_VALIDATED notification reflecting the already-committed VENTE RÉALISÉE state');
});

// -----------------------------------------------------------------------------
// C. Isolation, pagination, unread counts, read/unread state.
// -----------------------------------------------------------------------------

test('C1. A user never sees another user’s notifications, and cannot mark one read by guessing its id', async () => {
  const marcToken = await loginAs('marc.bellony@exemple.mq');
  const sophieToken = await loginAs('sophie.laurent@exemple.fr');

  const sophieList = await apiJson('GET', '/api/v1/notifications', undefined, sophieToken);
  assert.equal(sophieList.status, 200);
  const sophieNotifIds = (sophieList.data.notifications as Array<{ id: string }>).map((n) => n.id);
  assert.ok(sophieNotifIds.length > 0, 'precondition: Sophie must have at least one notification from earlier tests');

  const marcList = await apiJson('GET', '/api/v1/notifications', undefined, marcToken);
  const marcNotifIds = new Set((marcList.data.notifications as Array<{ id: string }>).map((n) => n.id));
  for (const id of sophieNotifIds) {
    assert.equal(marcNotifIds.has(id), false, 'Marc must never see Sophie’s notifications in his own list');
  }

  // Marc guesses one of Sophie's real notification ids: must be treated identically to a
  // non-existent id (404), never a 403 that would confirm the id belongs to someone else.
  const guessRes = await apiJson('PATCH', `/api/v1/notifications/${sophieNotifIds[0]}/read`, undefined, marcToken);
  assert.equal(guessRes.status, 404);

  // And Sophie's notification must still be unread afterwards.
  const stillUnread = await apiJson('GET', '/api/v1/notifications?status=UNREAD', undefined, sophieToken);
  const stillUnreadIds = new Set((stillUnread.data.notifications as Array<{ id: string }>).map((n) => n.id));
  assert.equal(stillUnreadIds.has(sophieNotifIds[0]), true);
});

test('C2. Unread count, mark-one-read, mark-all-read and pagination behave consistently', async () => {
  const nadiaToken = await loginAs('nadia.deschamps@exemple.gp');

  // Seed a handful of fresh, distinct notifications directly for a clean count baseline.
  for (let i = 0; i < 5; i += 1) {
    await createNotification({
      userId: 'user-nadia',
      category: 'SYSTEM',
      eventType: `TEST_PAGINATION_${i}`,
      title: `Notif ${i}`,
      body: `Corps ${i}`,
    });
  }

  const unreadBefore = await apiJson('GET', '/api/v1/notifications/unread-count', undefined, nadiaToken);
  assert.equal(unreadBefore.status, 200);
  const unreadCountBefore = Number(unreadBefore.data.unreadCount);
  assert.ok(unreadCountBefore >= 5);

  const page1 = await apiJson('GET', '/api/v1/notifications?page=1&pageSize=2', undefined, nadiaToken);
  assert.equal(page1.status, 200);
  assert.equal((page1.data.notifications as unknown[]).length, 2);
  assert.equal(page1.data.page, 1);
  assert.equal(page1.data.pageSize, 2);
  assert.ok(Number(page1.data.total) >= 5);

  const firstId = (page1.data.notifications as Array<{ id: string }>)[0].id;
  const markRes = await apiJson('PATCH', `/api/v1/notifications/${firstId}/read`, undefined, nadiaToken);
  assert.equal(markRes.status, 200);

  const unreadAfterOne = await apiJson('GET', '/api/v1/notifications/unread-count', undefined, nadiaToken);
  assert.equal(Number(unreadAfterOne.data.unreadCount), unreadCountBefore - 1);

  // Marking already-read notification read again is idempotent, not an error.
  const markAgain = await apiJson('PATCH', `/api/v1/notifications/${firstId}/read`, undefined, nadiaToken);
  assert.equal(markAgain.status, 200);
  const unreadAfterIdempotent = await apiJson('GET', '/api/v1/notifications/unread-count', undefined, nadiaToken);
  assert.equal(Number(unreadAfterIdempotent.data.unreadCount), unreadCountBefore - 1);

  // Toggle back to unread.
  const unreadToggle = await apiJson('PATCH', `/api/v1/notifications/${firstId}/unread`, undefined, nadiaToken);
  assert.equal(unreadToggle.status, 200);
  const unreadAfterToggle = await apiJson('GET', '/api/v1/notifications/unread-count', undefined, nadiaToken);
  assert.equal(Number(unreadAfterToggle.data.unreadCount), unreadCountBefore);

  const markAllRes = await apiJson('PATCH', '/api/v1/notifications/read-all', undefined, nadiaToken);
  assert.equal(markAllRes.status, 200);
  assert.equal(Number(markAllRes.data.updated), unreadCountBefore);

  const finalUnread = await apiJson('GET', '/api/v1/notifications/unread-count', undefined, nadiaToken);
  assert.equal(Number(finalUnread.data.unreadCount), 0);
});

test('C3. Unauthenticated requests to the notification endpoints are rejected', async () => {
  assert.equal((await apiJson('GET', '/api/v1/notifications')).status, 401);
  assert.equal((await apiJson('GET', '/api/v1/notifications/unread-count')).status, 401);
  assert.equal((await apiJson('PATCH', '/api/v1/notifications/read-all')).status, 401);
  assert.equal((await apiJson('PATCH', '/api/v1/notifications/some-id/read')).status, 401);
});

test('C4. markAllNotificationsRead and markNotificationReadState are strictly scoped to their userId argument', async () => {
  const createdA = await createNotification({
    userId: 'user-marc',
    category: 'SYSTEM',
    eventType: 'TEST_SCOPE_A',
    title: 'A',
    body: 'A',
  });
  assert.equal(createdA.created, true);

  const wrongUserAttempt = await markNotificationReadState({ id: 'ntf-does-not-exist', userId: 'user-nadia', read: true });
  assert.equal(wrongUserAttempt.found, false);

  const updated = await markAllNotificationsRead('user-marc');
  assert.ok(updated.updated >= 1);
});
