import crypto from 'node:crypto';
import { PDFDocument, PDFFont, PDFPage, StandardFonts, rgb } from 'pdf-lib';
import { evaluateTransmissionReadiness } from '../src/shared/workflow';
import type { DocumentRequirementStatus } from '../src/shared/types';
import { getDb, type DbClient } from './db';
import { DOSSIER_TEXTS } from './dossierTexts';
import { getCaseDetail } from './repository';

// ---------------------------------------------------------------------------------------
// 1. Contenu (pur, testable sans lire le PDF)
// ---------------------------------------------------------------------------------------

export interface DossierPiece {
  requirementTitle: string;
  required: boolean;
  requirementStatus: DocumentRequirementStatus;
  statusLabel: string;
  document: null | {
    fileName: string;
    sizeBytes: number;
    version: number;
    uploadedAt: string;
    sha256: string | null;
  };
}

export interface DossierManifest {
  reference: string;
  title: string;
  territory: string;
  commune: string;
  generatedAt: string;
  ready: boolean;
  reasons: string[];
  completenessScore: number;
  pieces: DossierPiece[];
}

const STATUS_LABEL: Record<DocumentRequirementStatus, string> = {
  HUMAN_VALIDATED: 'Validée par le facilitateur',
  MISSING: 'Manquante',
  UPLOADED: 'Déposée, à contrôler',
  AI_PROPOSED: 'Analyse automatique, à confirmer',
  EXCEPTION_REVIEW: 'Exception à vérifier',
  REJECTED: 'Rejetée',
};

export async function buildDossierManifest(caseId: string, client?: DbClient): Promise<DossierManifest | null> {
  const db = client ?? getDb();
  const detail = await getCaseDetail(caseId, db);
  if (!detail) return null;

  const hashRows = await db.queryAll<{ id: string; sha256_hash: string | null }>(
    'SELECT id, sha256_hash FROM documents WHERE case_id = ?',
    [caseId]
  );
  const hashById = new Map(hashRows.map((r) => [r.id, r.sha256_hash]));
  const readiness = evaluateTransmissionReadiness(detail);

  const pieces: DossierPiece[] = [];
  for (const req of detail.requirements) {
    const docs = detail.documents.filter((d) => d.requirementId === req.id);
    const base = {
      requirementTitle: req.title,
      required: req.required,
      requirementStatus: req.status,
      statusLabel: STATUS_LABEL[req.status] ?? req.status,
    };
    if (docs.length === 0) {
      pieces.push({ ...base, document: null });
      continue;
    }
    for (const d of docs) {
      pieces.push({
        ...base,
        document: {
          fileName: d.fileName,
          sizeBytes: d.sizeBytes,
          version: d.version,
          uploadedAt: d.uploadedAt,
          sha256: hashById.get(d.id) ?? null,
        },
      });
    }
  }

  return {
    reference: detail.reference,
    title: detail.title,
    territory: detail.territory,
    commune: detail.commune,
    generatedAt: new Date().toISOString(),
    ready: readiness.ready,
    reasons: readiness.reasons,
    completenessScore: detail.completenessScore,
    pieces,
  };
}

// ---------------------------------------------------------------------------------------
// 2. Rendu PDF (pdf-lib : JavaScript pur, polices standard intégrées, sans lecture de fichier)
// ---------------------------------------------------------------------------------------

const PAGE_W = 595.28;
const PAGE_H = 841.89;
const MARGIN = 50;
const CONTENT_W = PAGE_W - MARGIN * 2;
const INK = rgb(0.07, 0.07, 0.07);
const GREY = rgb(0.42, 0.42, 0.4);
const RULE = rgb(0.85, 0.84, 0.8);
const CORAL = rgb(1, 0.35, 0.27);

interface Ctx {
  doc: PDFDocument;
  font: PDFFont;
  bold: PDFFont;
  mono: PDFFont;
  page: PDFPage;
  y: number;
}

/** Les polices standard ne couvrent que WinAnsi : tout caractère non encodable devient « ? ». */
function safeText(font: PDFFont, text: string): string {
  let out = '';
  for (const ch of text.normalize('NFC').replace(/[\r\n\t]+/g, ' ')) {
    try {
      font.encodeText(ch);
      out += ch;
    } catch {
      out += '?';
    }
  }
  return out;
}

function wrap(font: PDFFont, text: string, size: number, width: number): string[] {
  const words = safeText(font, text).split(' ').filter(Boolean);
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    let w = word;
    // Mot plus long qu'une ligne (ex. nom de fichier) : coupé au caractère.
    while (font.widthOfTextAtSize(w, size) > width) {
      let cut = w.length - 1;
      while (cut > 1 && font.widthOfTextAtSize(w.slice(0, cut), size) > width) cut--;
      if (line) {
        lines.push(line);
        line = '';
      }
      lines.push(w.slice(0, cut));
      w = w.slice(cut);
    }
    const candidate = line ? `${line} ${w}` : w;
    if (font.widthOfTextAtSize(candidate, size) <= width) line = candidate;
    else {
      lines.push(line);
      line = w;
    }
  }
  if (line) lines.push(line);
  return lines.length ? lines : [''];
}

function newPage(ctx: Ctx): void {
  ctx.page = ctx.doc.addPage([PAGE_W, PAGE_H]);
  ctx.y = PAGE_H - MARGIN;
}

function ensureSpace(ctx: Ctx, needed: number): void {
  if (ctx.y - needed < MARGIN + 30) newPage(ctx);
}

function drawLines(
  ctx: Ctx,
  text: string,
  opts: { size?: number; font?: PDFFont; color?: ReturnType<typeof rgb>; indent?: number; gap?: number } = {}
): void {
  const size = opts.size ?? 10;
  const font = opts.font ?? ctx.font;
  const indent = opts.indent ?? 0;
  const lineH = size * 1.35;
  for (const line of wrap(font, text, size, CONTENT_W - indent)) {
    ensureSpace(ctx, lineH);
    ctx.page.drawText(line, { x: MARGIN + indent, y: ctx.y - size, size, font, color: opts.color ?? INK });
    ctx.y -= lineH;
  }
  ctx.y -= opts.gap ?? 0;
}

function heading(ctx: Ctx, text: string): void {
  ensureSpace(ctx, 40);
  ctx.y -= 6;
  drawLines(ctx, text, { size: 14, font: ctx.bold, gap: 2 });
  ctx.page.drawLine({
    start: { x: MARGIN, y: ctx.y },
    end: { x: PAGE_W - MARGIN, y: ctx.y },
    thickness: 0.8,
    color: INK,
  });
  ctx.y -= 10;
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('fr-FR', { timeZone: 'UTC' });
}

function formatSize(bytes: number): string {
  if (bytes >= 1_048_576) return `${(bytes / 1_048_576).toFixed(1)} Mo`;
  return `${Math.max(1, Math.round(bytes / 1024))} Ko`;
}

export async function renderDossierPdf(manifest: DossierManifest): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(`Dossier ${manifest.reference}`);
  doc.setProducer('La Route du Patrimoine');
  doc.setCreator('La Route du Patrimoine');
  doc.setCreationDate(new Date(manifest.generatedAt));

  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const mono = await doc.embedFont(StandardFonts.Courier);

  // Pages 1 (couverture) et 2 (sommaire) réservées ; le corps commence en page 3.
  const cover = doc.addPage([PAGE_W, PAGE_H]);
  const toc = doc.addPage([PAGE_W, PAGE_H]);
  const ctx: Ctx = { doc, font, bold, mono, page: cover, y: PAGE_H - MARGIN };

  // ---- Couverture
  ctx.y -= 40;
  drawLines(ctx, manifest.ready ? DOSSIER_TEXTS.readyTitle : DOSSIER_TEXTS.notReadyTitle, {
    size: 24,
    font: bold,
    color: manifest.ready ? INK : CORAL,
    gap: 6,
  });
  drawLines(ctx, DOSSIER_TEXTS.subtitle, { size: 11, color: GREY, gap: 24 });
  for (const [label, value] of [
    ['Référence', manifest.reference],
    ['Intitulé', manifest.title],
    ['Territoire', `${manifest.territory}, ${manifest.commune}`],
    ['Date de génération', formatDate(manifest.generatedAt)],
    ['Complétude documentaire', `${manifest.completenessScore} %`],
    ['Pièces listées', String(manifest.pieces.length)],
  ] as const) {
    drawLines(ctx, label, { size: 8, color: GREY });
    drawLines(ctx, value, { size: 12, font: bold, gap: 8 });
  }
  if (!manifest.ready && manifest.reasons.length) {
    ctx.y -= 8;
    drawLines(ctx, 'Points bloquants', { size: 11, font: bold, color: CORAL, gap: 2 });
    for (const r of manifest.reasons) drawLines(ctx, `- ${r}`, { size: 9, indent: 8, gap: 2 });
  }
  ctx.y -= 16;
  drawLines(ctx, DOSSIER_TEXTS.integrityNotice, { size: 10, font: bold, gap: 4 });
  drawLines(ctx, DOSSIER_TEXTS.hashExplanation, { size: 9, color: GREY });

  // ---- Corps (à partir de la page 3), en relevant la page de départ de chaque section
  newPage(ctx);
  const sections: Array<{ title: string; page: number }> = [];
  const pageNumber = () => doc.getPageCount();

  sections.push({ title: 'Récapitulatif des pièces', page: pageNumber() });
  heading(ctx, '1. Récapitulatif des pièces');
  manifest.pieces.forEach((p, i) => {
    const tag = p.required ? '' : ' (facultative)';
    drawLines(ctx, `${i + 1}. ${p.requirementTitle}${tag}`, { size: 10, font: bold });
    drawLines(ctx, p.statusLabel, { size: 9, color: GREY, indent: 12, gap: 4 });
  });

  ctx.y -= 10;
  sections.push({ title: 'Détail des pièces et empreintes SHA-256', page: pageNumber() });
  heading(ctx, '2. Détail des pièces et empreintes SHA-256');
  const withDocs = manifest.pieces.filter((p) => p.document);
  if (withDocs.length === 0) drawLines(ctx, 'Aucune pièce déposée à ce jour.', { size: 10, color: GREY });
  withDocs.forEach((p, i) => {
    const d = p.document!;
    ensureSpace(ctx, 70);
    drawLines(ctx, `${i + 1}. ${p.requirementTitle}`, { size: 10, font: bold });
    drawLines(ctx, `Fichier : ${d.fileName}`, { size: 9, indent: 12 });
    drawLines(ctx, `Version ${d.version}, ${formatSize(d.sizeBytes)}, déposé le ${formatDate(d.uploadedAt)}`, {
      size: 9,
      color: GREY,
      indent: 12,
    });
    drawLines(ctx, d.sha256 ? `SHA-256 : ${d.sha256}` : 'SHA-256 : non enregistrée pour cette pièce', {
      size: 7.5,
      font: d.sha256 ? mono : font,
      indent: 12,
      gap: 8,
    });
  });

  ctx.y -= 10;
  ensureSpace(ctx, 170);
  sections.push({ title: DOSSIER_TEXTS.visaTitle, page: pageNumber() });
  heading(ctx, `3. ${DOSSIER_TEXTS.visaTitle}`);
  drawLines(ctx, DOSSIER_TEXTS.visaStatement, { size: 10, gap: 16 });
  const boxTop = ctx.y;
  ctx.page.drawRectangle({
    x: MARGIN,
    y: boxTop - 90,
    width: CONTENT_W,
    height: 90,
    borderColor: INK,
    borderWidth: 1,
  });
  ctx.page.drawText(DOSSIER_TEXTS.visaDateLabel, { x: MARGIN + 10, y: boxTop - 22, size: 10, font });
  ctx.page.drawText(DOSSIER_TEXTS.visaSignatureLabel, { x: MARGIN + CONTENT_W / 2, y: boxTop - 22, size: 10, font });
  ctx.y = boxTop - 90 - 12;
  drawLines(ctx, DOSSIER_TEXTS.visaPendingNotice, { size: 9, color: CORAL, gap: 14 });

  sections.push({ title: DOSSIER_TEXTS.finalMentionsTitle, page: pageNumber() });
  heading(ctx, `4. ${DOSSIER_TEXTS.finalMentionsTitle}`);
  for (const m of DOSSIER_TEXTS.finalMentions) drawLines(ctx, m, { size: 9, color: GREY, gap: 4 });

  // ---- Sommaire (page 2), maintenant que les pages de départ sont connues
  toc.drawText('Sommaire', { x: MARGIN, y: PAGE_H - MARGIN - 18, size: 18, font: bold, color: INK });
  let ty = PAGE_H - MARGIN - 56;
  sections.forEach((s, i) => {
    const label = safeText(font, `${i + 1}. ${s.title}`);
    const pageLabel = String(s.page);
    toc.drawText(label, { x: MARGIN, y: ty, size: 11, font });
    toc.drawText(pageLabel, {
      x: PAGE_W - MARGIN - font.widthOfTextAtSize(pageLabel, 11),
      y: ty,
      size: 11,
      font,
    });
    toc.drawLine({ start: { x: MARGIN, y: ty - 5 }, end: { x: PAGE_W - MARGIN, y: ty - 5 }, thickness: 0.4, color: RULE });
    ty -= 26;
  });

  // ---- Pied de page sur toutes les pages
  const total = doc.getPageCount();
  doc.getPages().forEach((page, i) => {
    page.drawText(safeText(font, `Dossier ${manifest.reference}`), { x: MARGIN, y: 28, size: 8, font, color: GREY });
    const label = `Page ${i + 1} / ${total}`;
    page.drawText(label, { x: PAGE_W - MARGIN - font.widthOfTextAtSize(label, 8), y: 28, size: 8, font, color: GREY });
  });

  return doc.save({ useObjectStreams: false });
}

export function sha256Hex(bytes: Uint8Array): string {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}
