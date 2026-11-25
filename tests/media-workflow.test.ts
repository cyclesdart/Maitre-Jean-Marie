import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'patrimoine-media-test-'));
const TEST_SQLITE_PATH = path.join(TEST_ROOT, 'media.db');
const TEST_ENCRYPTED_DIR = path.join(TEST_ROOT, 'encrypted-objects');

process.env.NODE_ENV = 'test';
process.env.GEMINI_API_KEY = '';
process.env.SESSION_SECRET = crypto.randomBytes(48).toString('hex');
process.env.TEST_SQLITE_PATH = TEST_SQLITE_PATH;
process.env.LOCAL_ENCRYPTED_DIR = TEST_ENCRYPTED_DIR;
process.env.DOC_ENCRYPTION_KEY_ID = 'kek-media-v1';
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

type Article = Record<string, unknown>;
type Video = Record<string, unknown>;

// -----------------------------------------------------------------------------
// 0. Pre-existing seed data is preserved as publicly visible (backfill correctness)
// -----------------------------------------------------------------------------

test('0. Pre-existing seed articles/videos remain publicly visible after the migration backfill (status=PUBLIÉ)', async () => {
  const res = await apiJson('GET', '/api/v1/media');
  assert.equal(res.status, 200);
  const articles = res.data.articles as Article[];
  assert.ok(articles.some((a) => a.id === 'art-1'), 'pre-existing article must still be publicly visible');
  assert.equal(articles.find((a) => a.id === 'art-1')!.status, 'PUBLIÉ');
});

// -----------------------------------------------------------------------------
// 1. Creation never makes content public; permissions enforced
// -----------------------------------------------------------------------------

test('1a. Creating an article requires admin; a facilitator is refused', async () => {
  const facilitatorToken = await loginAs('jeanmarie@facilitation-patrimoine.fr');
  const res = await apiJson(
    'POST',
    '/api/v1/media/articles',
    { title: 'Tentative facilitateur', category: 'Guides', body: 'Contenu.' },
    facilitatorToken
  );
  assert.equal(res.status, 403);
});

test('1b. A freshly created article starts as BROUILLON and is NOT in the public listing', async () => {
  clearRateLimitBucketsForTests();
  const adminToken = await loginAs('ops@m432hz.io');
  const res = await apiJson(
    'POST',
    '/api/v1/media/articles',
    {
      title: 'Nouvel article de test',
      category: 'Guides',
      body: 'Contenu éditorial de test.',
      sourceNote: 'Entretien avec un notaire local',
      credit: 'Photo : M432Hz',
      licenseNote: 'Usage interne uniquement',
    },
    adminToken
  );
  assert.equal(res.status, 201, JSON.stringify(res.data));
  const created = res.data.article as Article;
  assert.equal(created.status, 'BROUILLON');
  assert.equal(created.publishedAt, null);
  // Author id is derived server-side from the authenticated admin, never trusted from the client.
  assert.ok(created.authorUserId);
  assert.equal(created.sourceNote, 'Entretien avec un notaire local');
  assert.equal(created.credit, 'Photo : M432Hz');
  assert.equal(created.licenseNote, 'Usage interne uniquement');

  const publicList = await apiJson('GET', '/api/v1/media');
  assert.equal(
    (publicList.data.articles as Article[]).some((a) => a.id === created.id),
    false,
    'a BROUILLON article must never appear in the public listing'
  );
});

test('1c. authorId/validatedBy fields sent by the client are ignored, never trusted', async () => {
  const adminToken = await loginAs('ops@m432hz.io');
  const res = await apiJson(
    'POST',
    '/api/v1/media/articles',
    { title: 'Usurpation', category: 'Guides', body: 'x', authorId: 'user-nadia', validatedBy: 'Quelqu’un d’autre' },
    adminToken
  );
  assert.equal(res.status, 201);
  const created = res.data.article as Article;
  assert.notEqual(created.authorUserId, 'user-nadia');
});

// -----------------------------------------------------------------------------
// 2. Full editorial workflow: BROUILLON -> EN_REVUE -> VALIDÉ -> PUBLIÉ -> ARCHIVÉ
// -----------------------------------------------------------------------------

let workflowArticleId = '';

test('2a. BROUILLON -> EN_REVUE -> VALIDÉ -> PUBLIÉ: each step is a real server-validated transition, never a free-form field write', async () => {
  clearRateLimitBucketsForTests();
  const adminToken = await loginAs('ops@m432hz.io');
  const create = await apiJson(
    'POST',
    '/api/v1/media/articles',
    { title: 'Article workflow complet', category: 'Actualités', body: 'Contenu.' },
    adminToken
  );
  workflowArticleId = (create.data.article as Article).id as string;

  // Cannot skip straight to PUBLIÉ.
  const skip = await apiJson(
    'PATCH',
    `/api/v1/admin/media/articles/${workflowArticleId}/status`,
    { toStatus: 'PUBLIÉ' },
    adminToken
  );
  assert.equal(skip.status, 422);

  const toReview = await apiJson(
    'PATCH',
    `/api/v1/admin/media/articles/${workflowArticleId}/status`,
    { toStatus: 'EN_REVUE' },
    adminToken
  );
  assert.equal(toReview.status, 200);
  assert.equal((toReview.data.article as Article).status, 'EN_REVUE');

  const toValidated = await apiJson(
    'PATCH',
    `/api/v1/admin/media/articles/${workflowArticleId}/status`,
    { toStatus: 'VALIDÉ' },
    adminToken
  );
  assert.equal(toValidated.status, 200);
  const validated = toValidated.data.article as Article;
  assert.equal(validated.status, 'VALIDÉ');
  assert.equal(validated.validatedBy, 'M432Hz Opérateur');
  assert.ok(validated.validatedAt);

  const stillNotPublic = await apiJson('GET', '/api/v1/media');
  assert.equal((stillNotPublic.data.articles as Article[]).some((a) => a.id === workflowArticleId), false);

  const toPublished = await apiJson(
    'PATCH',
    `/api/v1/admin/media/articles/${workflowArticleId}/status`,
    { toStatus: 'PUBLIÉ' },
    adminToken
  );
  assert.equal(toPublished.status, 200);
  const published = toPublished.data.article as Article;
  assert.equal(published.status, 'PUBLIÉ');
  assert.ok(published.publishedAt);
  assert.ok((toPublished.data.articles as Article[]).some((a) => a.id === workflowArticleId), 'publishing must return the refreshed PUBLIC list');

  const nowPublic = await apiJson('GET', '/api/v1/media');
  assert.ok((nowPublic.data.articles as Article[]).some((a) => a.id === workflowArticleId));
});

test('2b. A published article cannot be edited directly; it must step back into the workflow first', async () => {
  const adminToken = await loginAs('ops@m432hz.io');
  const blocked = await apiJson(
    'PATCH',
    `/api/v1/admin/media/articles/${workflowArticleId}`,
    { title: 'Titre modifié directement' },
    adminToken
  );
  assert.equal(blocked.status, 409);

  const back = await apiJson(
    'PATCH',
    `/api/v1/admin/media/articles/${workflowArticleId}/status`,
    { toStatus: 'EN_REVUE', note: 'Révision du titre demandée' },
    adminToken
  );
  assert.equal(back.status, 200);

  const nowPublic = await apiJson('GET', '/api/v1/media');
  assert.equal(
    (nowPublic.data.articles as Article[]).some((a) => a.id === workflowArticleId),
    false,
    'stepping back to EN_REVUE must remove the article from the public listing again'
  );

  const edit = await apiJson(
    'PATCH',
    `/api/v1/admin/media/articles/${workflowArticleId}`,
    { title: 'Titre corrigé' },
    adminToken
  );
  assert.equal(edit.status, 200);
  assert.equal((edit.data.article as Article).title, 'Titre corrigé');
});

test('2c. Dépublication: PUBLIÉ -> ARCHIVÉ removes it from the public listing, and ARCHIVÉ is terminal', async () => {
  const adminToken = await loginAs('ops@m432hz.io');
  await apiJson('PATCH', `/api/v1/admin/media/articles/${workflowArticleId}/status`, { toStatus: 'VALIDÉ' }, adminToken);
  const publishAgain = await apiJson(
    'PATCH',
    `/api/v1/admin/media/articles/${workflowArticleId}/status`,
    { toStatus: 'PUBLIÉ' },
    adminToken
  );
  assert.equal(publishAgain.status, 200);

  const archive = await apiJson(
    'PATCH',
    `/api/v1/admin/media/articles/${workflowArticleId}/status`,
    { toStatus: 'ARCHIVÉ' },
    adminToken
  );
  assert.equal(archive.status, 200);
  const archived = archive.data.article as Article;
  assert.equal(archived.status, 'ARCHIVÉ');
  assert.ok(archived.unpublishedAt);
  assert.equal((archive.data.articles as Article[]).some((a) => a.id === workflowArticleId), false);

  const noOutgoing = await apiJson(
    'PATCH',
    `/api/v1/admin/media/articles/${workflowArticleId}/status`,
    { toStatus: 'BROUILLON' },
    adminToken
  );
  assert.equal(noOutgoing.status, 422, 'ARCHIVÉ is terminal: no outgoing transition is allowed');
});

test('2d. Every transition attempt (applied or rejected) is recorded in the editorial history, with actor and reason', async () => {
  const adminToken = await loginAs('ops@m432hz.io');
  const history = await apiJson('GET', `/api/v1/admin/media/articles/${workflowArticleId}/history`, undefined, adminToken);
  assert.equal(history.status, 200);
  const entries = history.data.history as Array<Record<string, unknown>>;
  assert.ok(entries.some((e) => e.outcome === 'REJECTED' && e.toStatus === 'PUBLIÉ' && e.fromStatus === 'BROUILLON'));
  assert.ok(entries.some((e) => e.outcome === 'APPLIED' && e.toStatus === 'ARCHIVÉ'));
  for (const e of entries) {
    assert.equal(e.actorName, 'M432Hz Opérateur');
  }
});

// -----------------------------------------------------------------------------
// 3. Deletion rules
// -----------------------------------------------------------------------------

test('3. Deletion is only allowed while BROUILLON; anything that has been reviewed must be archived instead', async () => {
  const adminToken = await loginAs('ops@m432hz.io');

  const blockedDelete = await apiJson('DELETE', `/api/v1/admin/media/articles/${workflowArticleId}`, undefined, adminToken);
  assert.equal(blockedDelete.status, 409, 'an article that already went through review/publication cannot be hard-deleted');

  const draft = await apiJson(
    'POST',
    '/api/v1/media/articles',
    { title: 'Brouillon jetable', category: 'Guides', body: 'x' },
    adminToken
  );
  const draftId = (draft.data.article as Article).id as string;
  const deleted = await apiJson('DELETE', `/api/v1/admin/media/articles/${draftId}`, undefined, adminToken);
  assert.equal(deleted.status, 200);
  assert.equal((deleted.data.articles as Article[]).some((a) => a.id === draftId), false);
});

test('3b. A non-admin cannot delete, update, or transition any article (IDOR/permission)', async () => {
  const sophieToken = await loginAs('sophie.laurent@exemple.fr');
  assert.equal((await apiJson('DELETE', `/api/v1/admin/media/articles/${workflowArticleId}`, undefined, sophieToken)).status, 403);
  assert.equal(
    (await apiJson('PATCH', `/api/v1/admin/media/articles/${workflowArticleId}`, { title: 'x' }, sophieToken)).status,
    403
  );
  assert.equal(
    (
      await apiJson(
        'PATCH',
        `/api/v1/admin/media/articles/${workflowArticleId}/status`,
        { toStatus: 'BROUILLON' },
        sophieToken
      )
    ).status,
    403
  );
  assert.equal((await apiJson('GET', '/api/v1/admin/media/articles', undefined, sophieToken)).status, 403);
});

// -----------------------------------------------------------------------------
// 4. Videos: creation, metadata, association, publication, removal
// -----------------------------------------------------------------------------

let videoId = '';
let articleForAssociationId = '';

test('4a. Creating a video requires admin, starts as BROUILLON, and accepts an external URL without inventing a storage provider', async () => {
  const adminToken = await loginAs('ops@m432hz.io');

  const article = await apiJson(
    'POST',
    '/api/v1/media/articles',
    { title: 'Article à associer', category: 'Guides', body: 'x' },
    adminToken
  );
  articleForAssociationId = (article.data.article as Article).id as string;

  const res = await apiJson(
    'POST',
    '/api/v1/media/videos',
    {
      title: 'Vidéo de test',
      series: 'Entretiens',
      videoUrl: 'https://videos.exemple.fr/entretien-01',
      credit: 'M432Hz Studio',
      sourceNote: 'Tournage interne',
    },
    adminToken
  );
  assert.equal(res.status, 201, JSON.stringify(res.data));
  const video = res.data.video as Video;
  videoId = video.id as string;
  assert.equal(video.status, 'BROUILLON');
  assert.equal(video.sourceType, 'EXTERNAL_URL');
  assert.equal(video.videoUrl, 'https://videos.exemple.fr/entretien-01');
  assert.equal(video.storageBackend, null);
  assert.equal(video.credit, 'M432Hz Studio');

  const publicList = await apiJson('GET', '/api/v1/media');
  assert.equal((publicList.data.videos as Video[]).some((v) => v.id === videoId), false);
});

test('4b. A video can be associated with an article, then disassociated, while still editable (BROUILLON)', async () => {
  const adminToken = await loginAs('ops@m432hz.io');
  const associate = await apiJson(
    'PATCH',
    `/api/v1/admin/media/videos/${videoId}`,
    { relatedArticleId: articleForAssociationId },
    adminToken
  );
  assert.equal(associate.status, 200);
  assert.equal((associate.data.video as Video).relatedArticleId, articleForAssociationId);

  const dissociate = await apiJson('PATCH', `/api/v1/admin/media/videos/${videoId}`, { relatedArticleId: null }, adminToken);
  assert.equal(dissociate.status, 200);
  assert.equal((dissociate.data.video as Video).relatedArticleId, null);
});

test('4c. Associating a video with a non-existent article is rejected', async () => {
  const adminToken = await loginAs('ops@m432hz.io');
  const res = await apiJson('PATCH', `/api/v1/admin/media/videos/${videoId}`, { relatedArticleId: 'art-does-not-exist' }, adminToken);
  assert.equal(res.status, 404);
});

test('4d. A video follows the same publish/remove workflow as an article', async () => {
  const adminToken = await loginAs('ops@m432hz.io');
  await apiJson('PATCH', `/api/v1/admin/media/videos/${videoId}/status`, { toStatus: 'EN_REVUE' }, adminToken);
  await apiJson('PATCH', `/api/v1/admin/media/videos/${videoId}/status`, { toStatus: 'VALIDÉ' }, adminToken);
  const publish = await apiJson('PATCH', `/api/v1/admin/media/videos/${videoId}/status`, { toStatus: 'PUBLIÉ' }, adminToken);
  assert.equal(publish.status, 200);

  const nowPublic = await apiJson('GET', '/api/v1/media');
  assert.ok((nowPublic.data.videos as Video[]).some((v) => v.id === videoId));

  const remove = await apiJson('PATCH', `/api/v1/admin/media/videos/${videoId}/status`, { toStatus: 'ARCHIVÉ' }, adminToken);
  assert.equal(remove.status, 200);
  const afterRemoval = await apiJson('GET', '/api/v1/media');
  assert.equal((afterRemoval.data.videos as Video[]).some((v) => v.id === videoId), false);
});

test('4e. A non-admin cannot create, update, transition, or delete a video', async () => {
  const marcToken = await loginAs('marc.bellony@exemple.mq');
  assert.equal((await apiJson('POST', '/api/v1/media/videos', { title: 'x' }, marcToken)).status, 403);
  assert.equal((await apiJson('PATCH', `/api/v1/admin/media/videos/${videoId}`, { title: 'x' }, marcToken)).status, 403);
  assert.equal(
    (await apiJson('PATCH', `/api/v1/admin/media/videos/${videoId}/status`, { toStatus: 'BROUILLON' }, marcToken)).status,
    403
  );
  assert.equal((await apiJson('DELETE', `/api/v1/admin/media/videos/${videoId}`, undefined, marcToken)).status, 403);
});

// -----------------------------------------------------------------------------
// 5. Concurrency: two simultaneous identical transition requests
// -----------------------------------------------------------------------------

test('5. Two concurrent identical validation requests settle on one consistent state without duplicate side effects', async () => {
  clearRateLimitBucketsForTests();
  const adminToken = await loginAs('ops@m432hz.io');
  const create = await apiJson(
    'POST',
    '/api/v1/media/articles',
    { title: 'Article concurrence', category: 'Guides', body: 'x' },
    adminToken
  );
  const id = (create.data.article as Article).id as string;
  await apiJson('PATCH', `/api/v1/admin/media/articles/${id}/status`, { toStatus: 'EN_REVUE' }, adminToken);

  const [r1, r2] = await Promise.all([
    apiJson('PATCH', `/api/v1/admin/media/articles/${id}/status`, { toStatus: 'VALIDÉ' }, adminToken),
    apiJson('PATCH', `/api/v1/admin/media/articles/${id}/status`, { toStatus: 'VALIDÉ' }, adminToken),
  ]);
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);

  const check = await apiJson('GET', '/api/v1/admin/media/articles', undefined, adminToken);
  const finalArticle = (check.data.articles as Article[]).find((a) => a.id === id)!;
  assert.equal(finalArticle.status, 'VALIDÉ', 'the final state must be consistent regardless of which request "won"');

  const history = await apiJson('GET', `/api/v1/admin/media/articles/${id}/history`, undefined, adminToken);
  const validatedEntries = (history.data.history as Array<Record<string, unknown>>).filter(
    (e) => e.toStatus === 'VALIDÉ' && e.outcome === 'APPLIED'
  );
  assert.equal(validatedEntries.length, 1, 'the second identical (same-status) request must be a no-op, not a duplicate transition');
});

// -----------------------------------------------------------------------------
// 6. Unauthenticated access
// -----------------------------------------------------------------------------

test('6. Unauthenticated requests to every admin media endpoint are rejected; GET /media stays public', async () => {
  assert.equal((await apiJson('GET', '/api/v1/media')).status, 200);
  assert.equal((await apiJson('GET', '/api/v1/admin/media/articles')).status, 401);
  assert.equal((await apiJson('POST', '/api/v1/media/articles', { title: 'x', category: 'Guides', body: 'x' })).status, 401);
  assert.equal((await apiJson('POST', '/api/v1/media/videos', { title: 'x' })).status, 401);
  assert.equal((await apiJson('GET', '/api/v1/admin/media/videos')).status, 401);
});
