import { getDb } from '../../../db';
import { documentRefs } from '../common';
import type { HermesTool } from '../types';

/** Types d'événements : liste fermée. Dates et statuts uniquement, jamais de texte libre. */
export const TIMELINE_KINDS = [
  'CASE_CREATED',
  'DOCUMENT_UPLOADED',
  'DOCUMENT_VALIDATED',
  'REMINDER_SENT',
  'TRANSMISSION_CREATED',
  'TRANSMISSION_STATUS',
] as const;

const MAX_EVENTS = 100;

interface TimelineEvent {
  date: string;
  kind: (typeof TIMELINE_KINDS)[number];
  ref?: string;
  status?: string;
}

function iso(v: unknown): string {
  return v instanceof Date ? v.toISOString() : String(v);
}

export const getCaseTimeline: HermesTool = {
  name: 'get_case_timeline',
  kind: 'read',
  description:
    'Chronologie du dossier : dates et statuts uniquement (création, dépôts et validations de pièces, relances envoyées, transmissions). Aucun nom, aucun nom de fichier, aucun contenu de message.',
  async run(ctx, _input, detail) {
    const refByDocId = new Map([...documentRefs(detail)].map(([ref, id]) => [id, ref]));
    const events: TimelineEvent[] = [{ date: detail.createdAt, kind: 'CASE_CREATED' }];

    for (const d of detail.documents) {
      const ref = refByDocId.get(d.id);
      events.push({ date: d.uploadedAt, kind: 'DOCUMENT_UPLOADED', ref });
      if (d.validatedAt) events.push({ date: d.validatedAt, kind: 'DOCUMENT_VALIDATED', ref });
    }
    // Seul le fait et la date d'une relance sont exposés, jamais le corps du message.
    for (const m of detail.messages) if (m.isReminder) events.push({ date: m.createdAt, kind: 'REMINDER_SENT' });
    for (const t of detail.transmissions) events.push({ date: t.createdAt, kind: 'TRANSMISSION_CREATED', status: t.status });

    const history = await getDb().queryAll<{ to_status: string; outcome: string; created_at: unknown }>(
      `SELECT h.to_status, h.outcome, h.created_at FROM transmission_status_history h
       JOIN transmissions t ON t.id = h.transmission_id WHERE t.case_id = ? ORDER BY h.created_at ASC`,
      [ctx.caseId]
    );
    for (const h of history) {
      if (h.outcome === 'APPLIED') events.push({ date: iso(h.created_at), kind: 'TRANSMISSION_STATUS', status: String(h.to_status) });
    }

    events.sort((a, b) => a.date.localeCompare(b.date));
    return { output: JSON.stringify({ events: events.slice(-MAX_EVENTS) }), untrustedTexts: [] };
  },
};
