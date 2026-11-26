import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'patrimoine-dossier-pdf-test-'));
const TEST_SQLITE_PATH = path.join(TEST_ROOT, 'dossier.db');

process.env.NODE_ENV = 'test';
process.env.GEMINI_API_KEY = '';
process.env.SESSION_SECRET = crypto.randomBytes(48).toString('hex');
process.env.TEST_SQLITE_PATH = TEST_SQLITE_PATH;
process.env.LOCAL_ENCRYPTED_DIR = path.join(TEST_ROOT, 'encrypted-objects');
process.env.DOC_ENCRYPTION_KEY_ID = 'kek-dossier-v1';
process.env.DOC_ENCRYPTION_MASTER_KEY = crypto.randomBytes(32).toString('hex');
process.env.ENABLE_DEMO_AUTH = 'false';

import { PDFDocument } from 'pdf-lib';
import { createConfiguredExpressApp } from '../server';
import { createDbAdapter, getDb, initDatabaseSchema, seedDatabaseIfEmpty, setDbAdapterForTesting } from '../server/db';
import { buildDossierManifest, renderDossierPdf, sha256Hex } from '../server/dossierPdf';
import { DOSSIER_TEXTS } from '../server/dossierTexts';

let server: http.Server;
let baseUrl = '';
const KNOWN_HASH = 'ab'.repeat(32);

test.before(async () => {
  const adapter = createDbAdapter({ dialect: 'sqlite', sqlitePath: TEST_SQLITE_PATH });
  setDbAdapterForTesting(adapter);
  await initDatabaseSchema(adapter);
  await seedDatabaseIfEmpty(adapter);
  await getDb().execute(`UPDATE documents SET sha256_hash = ? WHERE id = 'doc-101'`, [KNOWN_HASH]);
  server = http.createServer(createConfiguredExpressApp({ isProd: false }));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  baseUrl = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
});

test.after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await getDb().close();
  setDbAdapterForTesting(null);
  fs.rmSync(TEST_ROOT, { recursive: true, force: true });
});

async function loginAs(email: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/v1/users/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'DemoPatrimoine2026!' }),
  });
  assert.equal(res.status, 200);
  return String(((await res.json()) as { token: string }).token);
}

/** pdf-lib compresse les flux de page (Flate) : on les décompresse pour chercher du texte. */
function pdfTextHaystack(bytes: Uint8Array): string {
  const raw = Buffer.from(bytes);
  const latin = raw.toString('latin1');
  let out = latin;
  const re = /stream\r?\n/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(latin))) {
    const start = m.index + m[0].length;
    const end = latin.indexOf('endstream', start);
    if (end < 0) break;
    try {
      out += '\n' + zlib.inflateSync(raw.subarray(start, end)).toString('latin1');
    } catch {
      /* flux non compressé ou binaire : ignoré */
    }
  }
  return out;
}

const pdfUrl = (caseId: string) => `${baseUrl}/api/v1/facilitation/cases/${caseId}/dossier.pdf`;

test('manifest lists every requirement, flags an incomplete case, carries the stored SHA-256', async () => {
  const m = await buildDossierManifest('case-gp-001');
  assert.ok(m);
  assert.equal(m.reference, 'IND-2026-GP-001');
  assert.equal(m.ready, false);
  assert.ok(m.reasons.length > 0);
  const reqCount = (await getDb().queryOne<{ n: number }>(`SELECT COUNT(*) AS n FROM document_requirements WHERE case_id = 'case-gp-001'`))!.n;
  assert.ok(m.pieces.length >= reqCount);
  assert.ok(m.pieces.some((p) => p.document === null), 'missing pieces are listed without a file');
  assert.equal(m.pieces.find((p) => p.document?.fileName.startsWith('CNI_'))?.document?.sha256, KNOWN_HASH);
  assert.equal(await buildDossierManifest('nope'), null);
});

test('rendered PDF is valid, has cover + summary + body, and contains the hash and the provisional texts', async () => {
  const m = (await buildDossierManifest('case-gp-001'))!;
  const bytes = await renderDossierPdf(m);
  assert.equal(Buffer.from(bytes.slice(0, 5)).toString('latin1'), '%PDF-');
  const parsed = await PDFDocument.load(bytes);
  assert.ok(parsed.getPageCount() >= 4);
  const haystack = pdfTextHaystack(bytes);
  const hexOf = (t: string) => Buffer.from(t, 'latin1').toString('hex').toUpperCase();
  const found = (t: string) => haystack.includes(t) || haystack.toUpperCase().includes(hexOf(t));
  assert.ok(found(KNOWN_HASH), 'SHA-256 present in the PDF');
  assert.ok(found('Sommaire'));
  assert.ok(found(DOSSIER_TEXTS.integrityNotice.slice(0, 30)));
  assert.ok(found(DOSSIER_TEXTS.visaPendingNotice.slice(0, 20)));
});

test('unencodable characters do not crash the renderer', async () => {
  const m = (await buildDossierManifest('case-gp-001'))!;
  m.pieces[0].document = { fileName: 'Acte_日本語_→_œuvre_é.pdf', sizeBytes: 1, version: 1, uploadedAt: new Date().toISOString(), sha256: null };
  const bytes = await renderDossierPdf(m);
  assert.ok(bytes.length > 1000);
});

test('long file names and many pieces paginate without error', async () => {
  const m = (await buildDossierManifest('case-gp-001'))!;
  const base = m.pieces.find((p) => p.document)!;
  m.pieces = Array.from({ length: 80 }, (_, i) => ({
    ...base,
    requirementTitle: `Pièce numéro ${i + 1}`,
    document: { ...base.document!, fileName: `${'x'.repeat(200)}_${i}.pdf`, sha256: KNOWN_HASH },
  }));
  const parsed = await PDFDocument.load(await renderDossierPdf(m));
  assert.ok(parsed.getPageCount() > 6);
});

test('route: facilitator gets a PDF; audit stores the PDF SHA-256', async () => {
  const token = await loginAs('jeanmarie@facilitation-patrimoine.fr');
  const res = await fetch(pdfUrl('case-gp-001'), { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/pdf');
  assert.match(res.headers.get('content-disposition') ?? '', /attachment; filename="dossier-IND-2026-GP-001\.pdf"/);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const body = new Uint8Array(await res.arrayBuffer());
  assert.equal(Buffer.from(body.slice(0, 5)).toString('latin1'), '%PDF-');
  const row = await getDb().queryOne<{ details_json: string }>(
    `SELECT details_json FROM audit_logs WHERE action = 'DOSSIER_PDF_GENERATED' AND resource_id = 'case-gp-001' ORDER BY created_at DESC LIMIT 1`
  );
  assert.equal((JSON.parse(row!.details_json) as { pdfSha256: string }).pdfSha256.length, 64);
});

test('route: anonymous, heir and notary are refused; unknown case is 404', async () => {
  assert.equal((await fetch(pdfUrl('case-gp-001'))).status, 401);
  for (const email of ['nadia.deschamps@exemple.gp', 'office.caraibes@notaires.exemple.fr']) {
    const token = await loginAs(email);
    assert.equal((await fetch(pdfUrl('case-gp-001'), { headers: { Authorization: `Bearer ${token}` } })).status, 403);
  }
  const fac = await loginAs('jeanmarie@facilitation-patrimoine.fr');
  assert.equal((await fetch(pdfUrl('nope'), { headers: { Authorization: `Bearer ${fac}` } })).status, 404);
});

test('route: fail-closed, no PDF is delivered when the audit write fails', async () => {
  const token = await loginAs('jeanmarie@facilitation-patrimoine.fr');
  await getDb().execute('ALTER TABLE audit_logs RENAME TO audit_logs_bak');
  let res: Response;
  try {
    res = await fetch(pdfUrl('case-gp-001'), { headers: { Authorization: `Bearer ${token}` } });
  } finally {
    await getDb().execute('ALTER TABLE audit_logs_bak RENAME TO audit_logs');
  }
  assert.notEqual(res.status, 200);
  assert.notEqual(res.headers.get('content-type'), 'application/pdf');
});

test('sha256Hex is the standard SHA-256', () => {
  assert.equal(sha256Hex(new TextEncoder().encode('abc')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});
