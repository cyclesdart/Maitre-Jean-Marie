// Seed des dossiers de test Hermes (scénarios de tests/fixtures/hermes-scenarios.ts).
//   npm run hermes:seed -- [--only=<case_id>] [--with-injection] [--with-immobilier]       (sqlite, défaut)
//   npm run hermes:seed:pg -- [--only=<case_id>] [--with-injection] [--with-immobilier]    (lrp-test)
// INVARIANT : ce script n'INSÈRE JAMAIS dans hermes_actions ni dans audit_logs. Seul runHermesForCase
// produit des propositions. Supprimer un dossier de test supprime ses propositions par cascade de clé
// étrangère (DELETE, jamais INSERT) : c'est ce qui remet le scénario à zéro.
import 'dotenv/config';
import crypto from 'node:crypto';
import { calculateCompletenessScore } from '../src/shared/workflow';
import type { DbAdapter, DbClient } from '../server/db';
import { SCENARIOS, TEST_OWNER, type OptInGroup, type ScenarioDef } from '../tests/fixtures/hermes-scenarios';
import { openTestTarget, parseTarget } from './lib/hermes-test-target';

const TEST_CASE_ID = /^case-hermes-test-[a-z0-9-]+$/;
const NOW = '2026-11-18T10:00:00.000Z';

/** Garde-fou : aucune suppression ni insertion pour un id qui ne porte pas le préfixe de test. */
export function assertTestCaseId(id: string): void {
  if (!TEST_CASE_ID.test(id)) throw new Error(`Refus : « ${id} » n'est pas un dossier de test Hermes (préfixe case-hermes-test- obligatoire).`);
}

function slugOf(def: ScenarioDef): string {
  return def.id.replace('case-hermes-test-', '');
}

/** Utilisateur propriétaire des dossiers de test (reçoit les relances). Mot de passe inutilisable. */
export async function ensureTestOwner(db: DbClient): Promise<void> {
  const existing = await db.queryOne<{ id: string }>('SELECT id FROM users WHERE id = ?', [TEST_OWNER.id]);
  if (existing) return;
  await db.execute(
    'INSERT INTO users (id, email, password_hash, full_name, role, territory, phone, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [TEST_OWNER.id, TEST_OWNER.email, `!unusable-${crypto.randomBytes(16).toString('hex')}`, TEST_OWNER.fullName, 'user', 'Guadeloupe', null, NOW]
  );
}

/**
 * Suppression, enfants d'abord. chatbot_messages, chatbot_conversations et financial_events n'ont pas de
 * cascade vers cases ; la suppression de cases emporte le reste (pièces, documents, analyses,
 * personnes, biens, transmissions et propositions hermes_actions du dossier).
 */
export async function resetScenario(db: DbAdapter, def: ScenarioDef): Promise<void> {
  assertTestCaseId(def.id);
  await db.transaction(async (tx) => {
    await tx.execute('DELETE FROM chatbot_messages WHERE case_id = ?', [def.id]);
    await tx.execute('DELETE FROM chatbot_conversations WHERE case_id = ?', [def.id]);
    await tx.execute('DELETE FROM financial_events WHERE case_id = ?', [def.id]);
    await tx.execute('DELETE FROM hermes_settings WHERE key = ?', [`lock:${def.id}`]);
    await tx.execute('DELETE FROM cases WHERE id = ?', [def.id]);
  });
}

/**
 * Ordre d'insertion (celui du seed de démonstration, qui respecte les triggers d'intégrité) :
 * type de dossier → propriétaire → cases → case_people → case_properties → document_requirements
 * → documents → document_analysis.
 */
export async function insertScenario(db: DbAdapter, def: ScenarioDef): Promise<void> {
  assertTestCaseId(def.id);
  const slug = slugOf(def);
  // Mêmes métriques que l'application (recomputeCaseMetrics), pas une formule locale.
  const metrics = calculateCompletenessScore(def.requirements.map((r) => ({ required: r.required, status: r.status })));
  const completeness = metrics.score;
  const missing = metrics.missingCount;
  const exceptions = metrics.exceptionCount;
  const validated = metrics.humanValidatedCount;

  await db.transaction(async (tx) => {
    await tx.execute('INSERT INTO case_types (code, label, description, active) VALUES (?, ?, ?, 1) ON CONFLICT (code) DO NOTHING', [
      def.caseType,
      { succession: 'Succession ouverte', indivision: 'Indivision immobilière ou familiale', vente: 'Projet de vente en indivision' }[def.caseType],
      'Type utilisé par les dossiers de test Hermes.',
    ]);
    await ensureTestOwner(tx);

    await tx.execute(
      `INSERT INTO cases (
         id, reference, owner_user_id, title, case_type, territory, commune,
         has_real_estate, has_deceased_owner, heir_count, estimated_value_eur, summary,
         workflow_stage, completeness_score, missing_count, exception_count, human_validated_count,
         is_blocked, blocked_reason, facilitator_notes, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        def.id, `TST-HERMES-${slug.toUpperCase()}`, TEST_OWNER.id, `Dossier de test Hermes (${slug})`, def.caseType,
        'Guadeloupe', 'Commune-Test', def.hasRealEstate ? 1 : 0, 1, def.people.length, 100000, def.description,
        def.workflowStage, completeness, missing, exceptions, validated,
        def.isBlocked ? 1 : 0, def.blockedReason ?? null, null, NOW, NOW,
      ]
    );

    for (const [i, p] of def.people.entries()) {
      await tx.execute('INSERT INTO case_people (id, case_id, full_name, role_in_case, share_percent, identity_verified) VALUES (?, ?, ?, ?, ?, ?)', [
        `p-hermes-test-${slug}-${i + 1}`, def.id, p.fullName, p.roleInCase, Math.round(100 / def.people.length), p.identityVerified ? 1 : 0,
      ]);
    }

    if (def.hasRealEstate) {
      await tx.execute(
        'INSERT INTO case_properties (id, case_id, label, territory, commune, cadastral_ref, estimated_value_eur) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [`prop-hermes-test-${slug}`, def.id, 'Bien de test', 'Guadeloupe', 'Commune-Test', 'Section Z n° 1', 100000]
      );
    }

    // Suivi immobilier (migration 015) : saisie humaine dans l'application, semée ici pour les scénarios.
    if (def.saleTracking) {
      if (!def.hasRealEstate) throw new Error(`${def.id} : saleTracking exige hasRealEstate.`);
      for (const [i, d] of def.saleTracking.diagnostics.entries()) {
        await tx.execute(
          `INSERT INTO property_diagnostics (id, case_id, property_id, kind, status, issued_at, valid_until, updated_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, NULL, ?, NULL, ?, ?)`,
          [`diag-hermes-test-${slug}-${i + 1}`, def.id, `prop-hermes-test-${slug}`, d.kind, d.status, d.validUntil ?? null, NOW, NOW]
        );
      }
      for (const [i, c] of def.saleTracking.conditions.entries()) {
        await tx.execute(
          `INSERT INTO sale_conditions (id, case_id, kind, status, due_date, updated_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, NULL, ?, ?)`,
          [`cond-hermes-test-${slug}-${i + 1}`, def.id, c.kind, c.status, c.dueDate, NOW, NOW]
        );
      }
      for (const [i, m] of def.saleTracking.milestones.entries()) {
        await tx.execute(
          `INSERT INTO sale_milestones (id, case_id, kind, due_date, done_at, updated_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, NULL, ?, ?)`,
          [`mile-hermes-test-${slug}-${i + 1}`, def.id, m.kind, m.dueDate, m.doneAt ?? null, NOW, NOW]
        );
      }
    }

    // Pièces d'abord (avec le lien vers le document futur), puis documents, puis analyses.
    const ids = def.requirements.map((_, i) => ({ req: `req-hermes-test-${slug}-${i + 1}`, doc: `doc-hermes-test-${slug}-${i + 1}`, ana: `ana-hermes-test-${slug}-${i + 1}` }));
    for (const [i, r] of def.requirements.entries()) {
      await tx.execute(
        `INSERT INTO document_requirements (id, case_id, code, title, category, why, how_to_obtain, required, status, linked_document_id, facilitator_note)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [ids[i].req, def.id, r.code, r.title, r.category, 'Pièce de test.', 'Sans objet (donnée de test).', r.required ? 1 : 0, r.status, r.document ? ids[i].doc : null, null]
      );
    }
    for (const [i, r] of def.requirements.entries()) {
      if (!r.document) continue;
      const humanValidated = r.document.validationState === 'HUMAN_VALIDATED';
      await tx.execute(
        `INSERT INTO documents (id, case_id, requirement_id, file_name, storage_path, storage_backend, mime_type, size_bytes, version, antivirus_status, validation_state, validated_by, validated_at, uploaded_at)
         VALUES (?, ?, ?, ?, ?, 'seed', ?, ?, ?, 'CLEAN', ?, ?, ?, ?)`,
        [ids[i].doc, def.id, ids[i].req, `${r.code}_test.pdf`, `seed/hermes-test/${slug}/${r.code}.pdf`, 'application/pdf', 1000, 1, r.document.validationState, humanValidated ? 'MAITRE_JEAN_MARIE' : null, humanValidated ? NOW : null, NOW]
      );
      // Écriture directe, même liste de colonnes que le seed de démonstration (aucune fonction partagée n'existe).
      await tx.execute(
        `INSERT INTO document_analysis (
           id, document_id, label_badge, proposed_doc_type, confidence,
           extracted_people, extracted_dates, extracted_addresses, extracted_references, extracted_parcels,
           summary, ocr_text, has_exception, exception_reason, prompt_injection_detected, created_at
         ) VALUES (?, ?, 'PROPOSITION IA', ?, ?, '[]', '[]', '[]', '[]', '[]', ?, ?, ?, ?, 0, ?)`,
        [ids[i].ana, ids[i].doc, r.document.proposedDocType, 0.9, 'Analyse de test.', 'Texte de test.', r.document.hasException ? 1 : 0, r.document.hasException ? 'Exception de test.' : null, NOW]
      );
    }
  });
}

/** Remet chaque scénario à zéro puis le recrée. */
export async function seedScenarios(db: DbAdapter, defs: ScenarioDef[]): Promise<void> {
  for (const def of defs) {
    await resetScenario(db, def);
    await insertScenario(db, def);
  }
}

export function flagValue(name: string): string | undefined {
  const arg = process.argv.find((a) => a.startsWith(`--${name}=`));
  return arg ? arg.slice(name.length + 3) : undefined;
}

/** Groupes opt-in activés en ligne de commande : --with-injection, --with-immobilier. */
export function enabledOptIns(argv: readonly string[] = process.argv): ReadonlySet<OptInGroup> {
  const groups = new Set<OptInGroup>();
  if (argv.includes('--with-injection')) groups.add('injection');
  if (argv.includes('--with-immobilier')) groups.add('immobilier');
  return groups;
}

/**
 * Scénarios sélectionnés par --only et les groupes opt-in activés (un scénario opt-in exige son flag).
 * --only accepte une liste séparée par des virgules, et le préfixe « case-hermes-test- » est facultatif
 * (--only=ready,rejected,immo-overdue).
 */
export function selectScenarios(only: string | undefined, enabled: ReadonlySet<OptInGroup>): ScenarioDef[] {
  if (only) {
    const ids = only
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean)
      .map((x) => (x.startsWith('case-hermes-test-') ? x : `case-hermes-test-${x}`));
    if (ids.length === 0) throw new Error('--only : liste vide.');
    const selected: ScenarioDef[] = [];
    for (const id of ids) {
      assertTestCaseId(id);
      const def = SCENARIOS.find((s) => s.id === id);
      if (!def) throw new Error(`--only=${id} : scénario inconnu. Disponibles : ${SCENARIOS.map((s) => s.id).join(', ')}`);
      if (def.optIn && !enabled.has(def.optIn)) throw new Error(`${id} est opt-in : ajoutez --with-${def.optIn}.`);
      if (!selected.includes(def)) selected.push(def);
    }
    return selected;
  }
  return SCENARIOS.filter((s) => !s.optIn || enabled.has(s.optIn));
}

async function main(): Promise<void> {
  const target = parseTarget(flagValue('target'));
  const defs = selectScenarios(flagValue('only'), enabledOptIns());
  const opened = await openTestTarget(target);
  try {
    console.log(`Cible : ${opened.label}`);
    await seedScenarios(opened.db, defs);
    for (const d of defs) console.log(`  semé : ${d.id}${d.optIn ? ' (opt-in)' : ''}`);
    console.log(`${defs.length} scénario(s) prêt(s). Aucune écriture dans hermes_actions ni audit_logs.`);
  } finally {
    await opened.close();
  }
}

// Exécuté en ligne de commande seulement (le module est aussi importé par l'évaluation).
if (/seed-hermes-tests\.(ts|mjs|js)$/.test(process.argv[1] ?? '')) {
  main().catch((err) => {
    console.error('seed-hermes-tests a échoué :', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
