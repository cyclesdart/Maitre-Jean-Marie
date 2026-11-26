import type { CaseTypeCode, TerritoryCode } from './types';

// -----------------------------------------------------------------------------
// 1. SIMULATEUR D'INDIVISION SUCCESSORALE
// -----------------------------------------------------------------------------
export type SpouseOption = 'none' | 'quart_pp' | 'usufruit_total' | 'donation_quart_pp_trois_quarts_usufruit';

export interface IndivisionSimulationInput {
  childrenCount: number;
  hasSpouse: boolean;
  hasDonationEntreEpoux: boolean;
  spouseOption: SpouseOption;
  multipleBranches: boolean;
  deceasedChildrenBranches: number; // number of predeceased children represented by grandchildren
  grandchildrenPerBranch: number;
}

export interface ShareBreakdownRow {
  id: string;
  label: string;
  category: 'Conjoint' | 'Enfant' | 'Souche représentée' | 'Ascendant / Collatéral';
  natureDroit: 'Pleine propriété' | 'Usufruit' | 'Nue-propriété' | 'Indivision en pleine propriété';
  fractionLabel: string;
  ownershipPercent: number; // used for visual bar (sum of PP + NP = 100%, usufruit noted separately)
  note: string;
}

export interface IndivisionSimulationResult {
  totalCoIndivisaires: number;
  regimeLabel: string;
  summaryText: string;
  rows: ShareBreakdownRow[];
  barSegments: { label: string; percent: number; color: string; nature: string }[];
  dossierPrefillQuery: string;
}

function gcd(a: number, b: number): number {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y !== 0) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x || 1;
}

export function formatFraction(numerator: number, denominator: number): string {
  if (numerator <= 0) return '0';
  const d = gcd(numerator, denominator);
  const n = numerator / d;
  const den = denominator / d;
  if (den === 1) return `${n}/1`;
  return `${n}/${den}`;
}

export function calculateIndivisionShares(input: IndivisionSimulationInput): IndivisionSimulationResult {
  const childrenCount = Math.max(0, Math.min(20, Math.trunc(input.childrenCount)));
  const hasSpouse = Boolean(input.hasSpouse);
  const hasDonation = hasSpouse && Boolean(input.hasDonationEntreEpoux);
  const deceasedBranches = input.multipleBranches
    ? Math.max(0, Math.min(childrenCount, Math.trunc(input.deceasedChildrenBranches)))
    : 0;
  const grandchildrenPerBranch = Math.max(1, Math.min(10, Math.trunc(input.grandchildrenPerBranch || 2)));

  const rows: ShareBreakdownRow[] = [];
  const barSegments: { label: string; percent: number; color: string; nature: string }[] = [];

  if (childrenCount === 0) {
    if (hasSpouse) {
      rows.push({
        id: 'conjoint-sans-descendant',
        label: 'Conjoint survivant',
        category: 'Conjoint',
        natureDroit: 'Pleine propriété',
        fractionLabel: hasDonation ? '1/1' : '1/1 (ou 1/2 – 3/4 si père/mère vivants)',
        ownershipPercent: 100,
        note: hasDonation
          ? 'En présence d’une donation entre époux et sans descendant, le conjoint recueille l’intégralité sauf réserve/droit de retour.'
          : 'Sans enfant, le conjoint recueille tout en l’absence de père et mère vivants (sinon 1/2 ou 3/4 selon les parents survivants).',
      });
      barSegments.push({
        label: 'Conjoint survivant',
        percent: 100,
        color: '#1B2A4A',
        nature: 'Pleine propriété',
      });
      return {
        totalCoIndivisaires: 1,
        regimeLabel: 'Succession sans descendant avec conjoint survivant',
        summaryText: 'En l’absence de descendants, le conjoint survivant concentre les droits (sous réserve des père et mère encore vivants).',
        rows,
        barSegments,
        dossierPrefillQuery: new URLSearchParams({
          caseType: 'succession',
          heirCount: '1',
          summary: 'Simulation indivision : succession sans descendant avec conjoint survivant.',
        }).toString(),
      };
    }

    const fallbackBranches = input.multipleBranches ? Math.max(2, deceasedBranches || 2) : 2;
    const perBranchPct = Number((100 / fallbackBranches).toFixed(2));
    for (let i = 1; i <= fallbackBranches; i++) {
      rows.push({
        id: `branche-collaterale-${i}`,
        label: `Souche familiale ${i} (ascendants ou collatéraux)`,
        category: 'Ascendant / Collatéral',
        natureDroit: 'Indivision en pleine propriété',
        fractionLabel: formatFraction(1, fallbackBranches),
        ownershipPercent: perBranchPct,
        note: 'Partage par fente paternelle / maternelle ou par degré en l’absence de descendant et de conjoint.',
      });
    }
    barSegments.push(
      { label: 'Ligne / Souche A', percent: 50, color: '#1B2A4A', nature: 'Indivision' },
      { label: 'Ligne / Souche B', percent: 50, color: '#D96B43', nature: 'Indivision' }
    );
    return {
      totalCoIndivisaires: fallbackBranches,
      regimeLabel: 'Succession sans descendant ni conjoint (fente / collatéraux)',
      summaryText: 'En l’absence d’enfants et de conjoint, l’indivision s’établit entre les lignes paternelle et maternelle ou les collatéraux privilégiés.',
      rows,
      barSegments,
      dossierPrefillQuery: new URLSearchParams({
        caseType: 'indivision',
        heirCount: String(fallbackBranches),
        summary: 'Simulation indivision : succession sans descendant ni conjoint, partage par souches.',
      }).toString(),
    };
  }

  // Case with children (childrenCount >= 1)
  let effectiveOption: SpouseOption = 'none';
  if (hasSpouse) {
    if (hasDonation && input.spouseOption === 'donation_quart_pp_trois_quarts_usufruit') {
      effectiveOption = 'donation_quart_pp_trois_quarts_usufruit';
    } else if (input.spouseOption === 'usufruit_total') {
      effectiveOption = 'usufruit_total';
    } else {
      effectiveOption = 'quart_pp';
    }
  }

  const aliveChildren = childrenCount - deceasedBranches;
  const totalCoIndivisaires = aliveChildren + deceasedBranches * grandchildrenPerBranch + (hasSpouse ? 1 : 0);

  let regimeLabel = 'Indivision directe entre descendants';
  let summaryText = '';

  if (!hasSpouse) {
    const childPct = Number((100 / childrenCount).toFixed(2));
    if (aliveChildren > 0) {
      rows.push({
        id: 'enfants-directs',
        label: aliveChildren === 1 ? 'Enfant vivant (1 souche)' : `Enfants vivants (${aliveChildren} parts égales)`,
        category: 'Enfant',
        natureDroit: 'Indivision en pleine propriété',
        fractionLabel: `${formatFraction(1, childrenCount)} chacun`,
        ownershipPercent: Number((childPct * aliveChildren).toFixed(2)),
        note: `Chaque enfant reçoit ${formatFraction(1, childrenCount)} de la masse successorale en pleine propriété indivise.`,
      });
      barSegments.push({
        label: `Enfants vivants (${aliveChildren})`,
        percent: Number((childPct * aliveChildren).toFixed(2)),
        color: '#1B2A4A',
        nature: 'Pleine propriété indivise',
      });
    }
    if (deceasedBranches > 0) {
      const subDenom = childrenCount * grandchildrenPerBranch;
      const branchesPct = Number((childPct * deceasedBranches).toFixed(2));
      rows.push({
        id: 'souches-representees',
        label: `${deceasedBranches} souche(s) représentée(s) (${deceasedBranches * grandchildrenPerBranch} petits-enfants)`,
        category: 'Souche représentée',
        natureDroit: 'Indivision en pleine propriété',
        fractionLabel: `${formatFraction(1, subDenom)} par petit-enfant`,
        ownershipPercent: branchesPct,
        note: `Chaque souche se partage sa part (${formatFraction(1, childrenCount)}) entre ${grandchildrenPerBranch} représentants.`,
      });
      barSegments.push({
        label: `Souches représentées (${deceasedBranches})`,
        percent: branchesPct,
        color: '#D96B43',
        nature: 'Pleine propriété par souche',
      });
    }
    summaryText = `Répartition en ${childrenCount} souche(s) à parts égales en pleine propriété indivise (${formatFraction(1, childrenCount)} par souche).`;
  } else if (effectiveOption === 'quart_pp') {
    regimeLabel = 'Conjoint 1/4 pleine propriété + Enfants 3/4 indivision';
    rows.push({
      id: 'conjoint-quart-pp',
      label: 'Conjoint survivant',
      category: 'Conjoint',
      natureDroit: 'Pleine propriété',
      fractionLabel: '1/4',
      ownershipPercent: 25,
      note: 'Quote-part légale minimale en pleine propriété (art. 757 C. civ.), en indivision sur le bien avec les enfants.',
    });
    barSegments.push({
      label: 'Conjoint (1/4 PP)',
      percent: 25,
      color: '#D4AF37',
      nature: 'Pleine propriété',
    });

    const kidsDenom = 4 * childrenCount;
    if (aliveChildren > 0) {
      const pct = Number(((75 * aliveChildren) / childrenCount).toFixed(2));
      rows.push({
        id: 'enfants-trois-quarts',
        label: `Enfants vivants (${aliveChildren})`,
        category: 'Enfant',
        natureDroit: 'Indivision en pleine propriété',
        fractionLabel: `${formatFraction(3, kidsDenom)} chacun`,
        ownershipPercent: pct,
        note: `Les enfants se partagent les 3/4 restants en pleine propriété indivise.`,
      });
      barSegments.push({
        label: `Enfants vivants (${aliveChildren})`,
        percent: pct,
        color: '#1B2A4A',
        nature: 'Indivision 3/4 PP',
      });
    }
    if (deceasedBranches > 0) {
      const pct = Number(((75 * deceasedBranches) / childrenCount).toFixed(2));
      rows.push({
        id: 'souches-trois-quarts',
        label: `Souches représentées (${deceasedBranches})`,
        category: 'Souche représentée',
        natureDroit: 'Indivision en pleine propriété',
        fractionLabel: `${formatFraction(3, kidsDenom * grandchildrenPerBranch)} par petit-enfant`,
        ownershipPercent: pct,
        note: 'Chaque souche représentée reçoit sa fraction des 3/4 indivis.',
      });
      barSegments.push({
        label: `Souches représentées (${deceasedBranches})`,
        percent: pct,
        color: '#D96B43',
        nature: 'Indivision 3/4 PP',
      });
    }
    summaryText = `Le conjoint détient 1/4 en pleine propriété et les ${childrenCount} souche(s) détiennent ensemble 3/4 en indivision.`;
  } else if (effectiveOption === 'usufruit_total') {
    regimeLabel = 'Conjoint 100 % Usufruit + Enfants 100 % Nue-propriété';
    rows.push({
      id: 'conjoint-usufruit',
      label: 'Conjoint survivant',
      category: 'Conjoint',
      natureDroit: 'Usufruit',
      fractionLabel: '1/1 en usufruit',
      ownershipPercent: 0,
      note: 'Droit d’usage et de perception des revenus sur la totalité ; la nue-propriété reste indivise entre les descendants.',
    });
    if (aliveChildren > 0) {
      const pct = Number(((100 * aliveChildren) / childrenCount).toFixed(2));
      rows.push({
        id: 'enfants-np',
        label: `Enfants vivants (${aliveChildren})`,
        category: 'Enfant',
        natureDroit: 'Nue-propriété',
        fractionLabel: `${formatFraction(1, childrenCount)} en nue-propriété chacun`,
        ownershipPercent: pct,
        note: 'Indivision en nue-propriété ; la pleine propriété se reconstitue au décès de l’usufruitier.',
      });
      barSegments.push({
        label: `Enfants NP (${aliveChildren})`,
        percent: pct,
        color: '#1B2A4A',
        nature: 'Nue-propriété indivise (grevée d’usufruit 100 %)',
      });
    }
    if (deceasedBranches > 0) {
      const pct = Number(((100 * deceasedBranches) / childrenCount).toFixed(2));
      rows.push({
        id: 'souches-np',
        label: `Souches représentées (${deceasedBranches})`,
        category: 'Souche représentée',
        natureDroit: 'Nue-propriété',
        fractionLabel: `${formatFraction(1, childrenCount * grandchildrenPerBranch)} en nue-propriété par petit-enfant`,
        ownershipPercent: pct,
        note: 'La nue-propriété de la souche est subdivisée entre ses représentants.',
      });
      barSegments.push({
        label: `Souches NP (${deceasedBranches})`,
        percent: pct,
        color: '#D96B43',
        nature: 'Nue-propriété par souche',
      });
    }
    summaryText = `Démembrement complet : 100 % en usufruit au conjoint survivant et 100 % en nue-propriété indivise répartie sur ${childrenCount} souche(s).`;
  } else {
    regimeLabel = 'Donation entre époux : 1/4 Pleine propriété + 3/4 Usufruit';
    rows.push({
      id: 'conjoint-donation-pp',
      label: 'Conjoint survivant (part pleine propriété)',
      category: 'Conjoint',
      natureDroit: 'Pleine propriété',
      fractionLabel: '1/4',
      ownershipPercent: 25,
      note: 'Option courante de la quotité disponible spéciale entre époux (art. 1094-1 C. civ.).',
    });
    rows.push({
      id: 'conjoint-donation-usufruit',
      label: 'Conjoint survivant (part usufruit)',
      category: 'Conjoint',
      natureDroit: 'Usufruit',
      fractionLabel: '3/4 en usufruit',
      ownershipPercent: 0,
      note: 'S’exerce sur les 3/4 dont les descendants détiennent la nue-propriété.',
    });
    barSegments.push({
      label: 'Conjoint (1/4 PP)',
      percent: 25,
      color: '#D4AF37',
      nature: 'Pleine propriété',
    });

    const kidsDenom = 4 * childrenCount;
    if (aliveChildren > 0) {
      const pct = Number(((75 * aliveChildren) / childrenCount).toFixed(2));
      rows.push({
        id: 'enfants-donation-np',
        label: `Enfants vivants (${aliveChildren})`,
        category: 'Enfant',
        natureDroit: 'Nue-propriété',
        fractionLabel: `${formatFraction(3, kidsDenom)} en nue-propriété chacun`,
        ownershipPercent: pct,
        note: 'Indivision en nue-propriété sur les 3/4 résiduels.',
      });
      barSegments.push({
        label: `Enfants NP (${aliveChildren})`,
        percent: pct,
        color: '#1B2A4A',
        nature: 'Nue-propriété (3/4)',
      });
    }
    if (deceasedBranches > 0) {
      const pct = Number(((75 * deceasedBranches) / childrenCount).toFixed(2));
      rows.push({
        id: 'souches-donation-np',
        label: `Souches représentées (${deceasedBranches})`,
        category: 'Souche représentée',
        natureDroit: 'Nue-propriété',
        fractionLabel: `${formatFraction(3, kidsDenom * grandchildrenPerBranch)} en nue-propriété par petit-enfant`,
        ownershipPercent: pct,
        note: 'Quote-part en nue-propriété subdivisée par souche.',
      });
      barSegments.push({
        label: `Souches NP (${deceasedBranches})`,
        percent: pct,
        color: '#D96B43',
        nature: 'Nue-propriété par souche',
      });
    }
    summaryText = `Via donation entre époux : le conjoint reçoit 1/4 en pleine propriété + 3/4 en usufruit ; les descendants détiennent 3/4 en nue-propriété indivise.`;
  }

  return {
    totalCoIndivisaires,
    regimeLabel,
    summaryText,
    rows,
    barSegments,
    dossierPrefillQuery: new URLSearchParams({
      caseType: 'indivision',
      heirCount: String(Math.max(1, totalCoIndivisaires)),
      summary: `Simulation indivision (${regimeLabel}) : ${childrenCount} souche(s), ${totalCoIndivisaires} ayant(s) droit estimé(s).`,
    }).toString(),
  };
}

// -----------------------------------------------------------------------------
// 2. CHECK-LIST AUDIT FONCIER
// -----------------------------------------------------------------------------
export interface AuditFoncierInput {
  situation: 'succession_ouverte' | 'indivision_ancienne' | 'vente_bien' | 'absence_titre';
  territory: TerritoryCode;
  hasTitleDeed: boolean;
  hasNotorietyAct: boolean;
  hasCadastralExtract: boolean;
  hasDeathCertificates: boolean;
  hasHeirIds: boolean;
  multipleGenerations: boolean;
}

export interface AuditChecklistItem {
  code: string;
  title: string;
  priority: 'Critique' | 'Recommandé' | 'Complémentaire';
  status: 'PRÉSENT' | 'MANQUANT';
  whereToObtain: string;
}

export function generateFoncierAuditChecklist(input: AuditFoncierInput): {
  items: AuditChecklistItem[];
  missingCount: number;
  readinessPercent: number;
  dossierPrefillQuery: string;
} {
  const spfBureau =
    input.territory === 'Guadeloupe'
      ? 'Service de Publicité Foncière (Pointe-à-Pitre / Basse-Terre)'
      : input.territory === 'Martinique'
        ? 'Service de Publicité Foncière de Fort-de-France'
        : 'Service de Publicité Foncière territorial compétent';

  const items: AuditChecklistItem[] = [
    {
      code: 'TITRE_PROPRIETE',
      title: 'Titre de propriété originel ou copie authentique publiée',
      priority: 'Critique',
      status: input.hasTitleDeed ? 'PRÉSENT' : 'MANQUANT',
      whereToObtain: `${spfBureau} (demande d’état hors formalités / copie d’acte) ou étude notariale rédactrice.`,
    },
    {
      code: 'ACTE_NOTORIETE',
      title: 'Acte de notoriété successorale établissant la dévolution',
      priority: input.situation === 'vente_bien' ? 'Recommandé' : 'Critique',
      status: input.hasNotorietyAct ? 'PRÉSENT' : 'MANQUANT',
      whereToObtain: 'À faire dresser ou retrouver chez le notaire chargé du règlement de la succession.',
    },
    {
      code: 'CADASTRE_MATRIX',
      title: 'Extrait de matrice cadastrale (Modèle 1) et plan parcellaire',
      priority: 'Critique',
      status: input.hasCadastralExtract ? 'PRÉSENT' : 'MANQUANT',
      whereToObtain: 'Centre des Impôts Fonciers (CDIF) ou portail cadastre.gouv.fr / FranceConnect.',
    },
    {
      code: 'ETAT_CIVIL_DECES',
      title: 'Actes de décès des titulaires successifs et livrets de famille',
      priority: 'Critique',
      status: input.hasDeathCertificates ? 'PRÉSENT' : 'MANQUANT',
      whereToObtain: 'Mairie du lieu de décès ou Archives Départementales (registres anciens > 75 ans).',
    },
    {
      code: 'IDENTITES_INDIVISAIRES',
      title: 'Pièces d’identité et justificatifs de domicile des ayants droit',
      priority: 'Recommandé',
      status: input.hasHeirIds ? 'PRÉSENT' : 'MANQUANT',
      whereToObtain: 'Collecte directe auprès de chaque co-indivisaire identifié.',
    },
  ];

  if (input.multipleGenerations || input.situation === 'indivision_ancienne') {
    items.push({
      code: 'TABLEAU_GENEALOGIQUE',
      title: 'Tableau généalogique certifié ou chaîne complète des actes d’état civil',
      priority: 'Critique',
      status: input.hasNotorietyAct && input.hasDeathCertificates ? 'PRÉSENT' : 'MANQUANT',
      whereToObtain: 'Reconstitution familiale appuyée par les Archives Départementales et validation notariale.',
    });
  }

  if (input.situation === 'absence_titre') {
    items.push({
      code: 'PREUVES_POSSESSION',
      title: 'Justificatifs de possession continue (taxes foncières, baux, factures, attestations)',
      priority: 'Critique',
      status: input.hasCadastralExtract ? 'PRÉSENT' : 'MANQUANT',
      whereToObtain: 'Trésor Public (avis de taxe foncière), archives familiales et attestations de voisinage.',
    });
  }

  const present = items.filter((i) => i.status === 'PRÉSENT').length;
  const missingCount = items.length - present;
  const readinessPercent = Math.round((present / items.length) * 100);

  const caseTypeMap: Record<AuditFoncierInput['situation'], CaseTypeCode> = {
    succession_ouverte: 'succession',
    indivision_ancienne: 'indivision',
    vente_bien: 'vente',
    absence_titre: 'patrimoine',
  };

  return {
    items,
    missingCount,
    readinessPercent,
    dossierPrefillQuery: new URLSearchParams({
      caseType: caseTypeMap[input.situation],
      territory: input.territory,
      summary: `Audit foncier (${input.situation}) : ${missingCount} pièce(s) manquante(s) identifiée(s) sur ${items.length}.`,
    }).toString(),
  };
}

// -----------------------------------------------------------------------------
// 3. DIAGNOSTIC DE MATURITÉ PATRIMONIALE
// -----------------------------------------------------------------------------
export interface MaturityInput {
  hasPublishedTitle: boolean;
  knowsAllHeirs: boolean;
  heirsAgreeToAct: boolean;
  hasUpToDateCadastre: boolean;
  noUnsettledOldSuccession: boolean;
  hasTaxHistory: boolean;
}

export interface MaturityResult {
  score: number;
  level: 'Initial' | 'Intermédiaire' | 'Avancé' | 'Prêt pour transmission';
  nextPriorityAction: string;
  pillars: { name: string; status: 'Acquis' | 'À consolider'; weight: number }[];
}

export function evaluatePatrimonialMaturity(input: MaturityInput): MaturityResult {
  const pillars: { name: string; status: 'Acquis' | 'À consolider'; weight: number }[] = [
    { name: 'Titre publié au Service de Publicité Foncière', status: input.hasPublishedTitle ? 'Acquis' : 'À consolider', weight: 25 },
    { name: 'Identification complète des héritiers / souches', status: input.knowsAllHeirs ? 'Acquis' : 'À consolider', weight: 20 },
    { name: 'Adhésion des co-indivisaires à la démarche', status: input.heirsAgreeToAct ? 'Acquis' : 'À consolider', weight: 15 },
    { name: 'Correspondance cadastrale et limites à jour', status: input.hasUpToDateCadastre ? 'Acquis' : 'À consolider', weight: 15 },
    { name: 'Chaîne successorale apurée (pas de génération manquante)', status: input.noUnsettledOldSuccession ? 'Acquis' : 'À consolider', weight: 15 },
    { name: 'Continuité fiscale (avis de taxe foncière / relevés)', status: input.hasTaxHistory ? 'Acquis' : 'À consolider', weight: 10 },
  ];

  const score = pillars.reduce((acc, p) => (p.status === 'Acquis' ? acc + p.weight : acc), 0);
  let level: MaturityResult['level'] = 'Initial';
  if (score >= 85) level = 'Prêt pour transmission';
  else if (score >= 60) level = 'Avancé';
  else if (score >= 35) level = 'Intermédiaire';

  const firstGap = pillars.find((p) => p.status === 'À consolider');
  const nextPriorityAction = firstGap
    ? `Priorité documentaire : consolider le pilier « ${firstGap.name} ».`
    : 'Dossier documentaire mature : vous pouvez préparer le paquet structuré pour le notaire.';

  return { score, level, nextPriorityAction, pillars };
}

// -----------------------------------------------------------------------------
// 4. ORIENTATION DÉMARCHES FONCIÈRES (TITRE INTROUVABLE)
// -----------------------------------------------------------------------------
export interface OrientationInput {
  knowsParcelRef: boolean;
  lastActPeriod: 'apres_1956' | 'avant_1956' | 'inconnue';
  hasTaxNotice: boolean;
  occupationYears: number;
  allHeirsLocated: boolean;
}

export interface OrientationRecommendation {
  primaryTrack: string;
  primaryActor: 'Service de Publicité Foncière' | 'Archives Départementales' | 'Notaire' | 'Géomètre-Expert & Notaire';
  steps: { order: number; title: string; detail: string }[];
  canExploreUsucapion: boolean;
}

export function resolveFoncierOrientation(input: OrientationInput): OrientationRecommendation {
  const canExploreUsucapion = input.occupationYears >= 30 && !input.knowsParcelRef && input.lastActPeriod !== 'apres_1956';
  const steps: { order: number; title: string; detail: string }[] = [];

  if (!input.knowsParcelRef) {
    steps.push({
      order: 1,
      title: 'Identifier la référence cadastrale exacte',
      detail: input.hasTaxNotice
        ? 'Relevez la section et le numéro de parcelle figurant sur votre avis de taxe foncière, puis croisez-les sur cadastre.gouv.fr.'
        : 'Consultez les matrices cadastrales en mairie ou au Centre des Impôts Fonciers avec le nom du propriétaire présumé et le lieu-dit.',
    });
  } else {
    steps.push({
      order: 1,
      title: 'Demander un relevé de propriété (Modèle 1)',
      detail: 'Votre référence cadastrale connue permet de solliciter directement le relevé du fichier immobilier auprès du Service de Publicité Foncière (formulaire Cerfa 3233-SD).',
    });
  }

  if (input.lastActPeriod === 'avant_1956' || input.lastActPeriod === 'inconnue') {
    steps.push({
      order: 2,
      title: 'Interroger les Archives Départementales & anciennes transcriptions',
      detail: 'Avant la réforme de 1955, les registres des hypothèques et minutes notariales anciennes sont versés aux Archives Départementales (ex. Gourbeyre pour la Guadeloupe).',
    });
  } else {
    steps.push({
      order: 2,
      title: 'Commander une copie d’acte au Service de Publicité Foncière',
      detail: 'Pour les actes publiés depuis 1956, la demande de renseignements sur formulaire 3231/3233 permet d’obtenir la copie du dernier titre publié.',
    });
  }

  if (!input.allHeirsLocated) {
    steps.push({
      order: 3,
      title: 'Reconstituer la chaîne des ayants droit',
      detail: 'Réunissez les actes d’état civil par branche ; en cas de rupture de filiation ou de branche introuvable, le notaire peut mandater un généalogiste successoral.',
    });
  }

  if (canExploreUsucapion) {
    steps.push({
      order: steps.length + 1,
      title: 'Évaluer l’acte de notoriété acquisitive avec un notaire',
      detail: `Avec ${input.occupationYears} ans de possession continue, paisible, publique et non équivoque alléguée, seul un notaire peut apprécier l’opportunité d’un titrement par prescription trentenaire (Loi Letchimy / C. civ. art. 2272).`,
    });
  }

  let primaryActor: OrientationRecommendation['primaryActor'] = 'Service de Publicité Foncière';
  let primaryTrack = 'Recherche hypothécaire et délivrance de copie d’acte publié';

  if (canExploreUsucapion) {
    primaryActor = 'Géomètre-Expert & Notaire';
    primaryTrack = 'Parcours de titrement & bornage en vue d’un avis notarial';
  } else if (input.lastActPeriod === 'avant_1956') {
    primaryActor = 'Archives Départementales';
    primaryTrack = 'Recherche archivistique antérieure à la réforme de 1955';
  } else if (!input.allHeirsLocated) {
    primaryActor = 'Notaire';
    primaryTrack = 'Structuration de la dévolution successorale et acte de notoriété';
  }

  return { primaryTrack, primaryActor, steps, canExploreUsucapion };
}

// -----------------------------------------------------------------------------
// 5. ARBRE DE TRANSMISSION FAMILIALE
// -----------------------------------------------------------------------------
export interface FamilyBranchInput {
  name: string;
  status: 'vivant' | 'decede_avec_enfants' | 'decede_sans_enfant';
  descendantsCount: number;
}

export interface FamilyTreeOutput {
  activeBranchesCount: number;
  totalAyantsDroit: number;
  branches: {
    name: string;
    status: FamilyBranchInput['status'];
    branchFraction: string;
    branchPercent: number;
    perDescendantFraction: string;
    descendants: string[];
  }[];
  complexityLevel: 'Simple' | 'Modérée' | 'Complexe';
}

export function buildFamilyTransmissionTree(branchesInput: FamilyBranchInput[]): FamilyTreeOutput {
  const validBranches = branchesInput.filter((b) => b.name.trim().length > 0);
  const active = validBranches.filter(
    (b) => b.status === 'vivant' || (b.status === 'decede_avec_enfants' && b.descendantsCount > 0)
  );
  const denom = Math.max(1, active.length);

  let totalAyantsDroit = 0;
  const branches = validBranches.map((b) => {
    const isActive = b.status === 'vivant' || (b.status === 'decede_avec_enfants' && b.descendantsCount > 0);
    if (!isActive) {
      return {
        name: b.name,
        status: b.status,
        branchFraction: '0',
        branchPercent: 0,
        perDescendantFraction: '0',
        descendants: [],
      };
    }

    const branchPercent = Number((100 / denom).toFixed(2));
    if (b.status === 'vivant') {
      totalAyantsDroit += 1;
      return {
        name: b.name,
        status: b.status,
        branchFraction: formatFraction(1, denom),
        branchPercent,
        perDescendantFraction: formatFraction(1, denom),
        descendants: [],
      };
    }

    const count = Math.max(1, Math.min(12, Math.trunc(b.descendantsCount)));
    totalAyantsDroit += count;
    const descendants = Array.from({ length: count }, (_, idx) => `Ayant droit ${b.name} #${idx + 1}`);
    return {
      name: b.name,
      status: b.status,
      branchFraction: formatFraction(1, denom),
      branchPercent,
      perDescendantFraction: formatFraction(1, denom * count),
      descendants,
    };
  });

  const complexityLevel: FamilyTreeOutput['complexityLevel'] =
    totalAyantsDroit >= 6 || branches.some((b) => b.descendants.length > 0)
      ? totalAyantsDroit >= 8
        ? 'Complexe'
        : 'Modérée'
      : 'Simple';

  return {
    activeBranchesCount: active.length,
    totalAyantsDroit,
    branches,
    complexityLevel,
  };
}

// -----------------------------------------------------------------------------
// 6. ESTIMATEUR DE FRAIS DE RÉGULARISATION
// -----------------------------------------------------------------------------
export interface RegularisationCostInput {
  estimatedValueEur: number;
  heirCount: number;
  generationsCount: number;
  missingTitle: boolean;
  needsSurveyor: boolean;
  needsGenealogist: boolean;
}

export interface CostLineItem {
  label: string;
  minEur: number;
  maxEur: number;
  note: string;
}

export function estimateRegularisationCosts(input: RegularisationCostInput): {
  lines: CostLineItem[];
  totalMinEur: number;
  totalMaxEur: number;
} {
  const val = Math.max(10_000, Math.min(5_000_000, Number(input.estimatedValueEur) || 120_000));
  const heirs = Math.max(1, Math.min(40, Math.trunc(input.heirCount) || 2));
  const gens = Math.max(1, Math.min(5, Math.trunc(input.generationsCount) || 1));

  const lines: CostLineItem[] = [
    {
      label: 'Préparation & structuration documentaire (La Route du Patrimoine)',
      minEur: 0,
      maxEur: 0,
      note: 'Parcours préparatoire gratuit pour le particulier avant transmission.',
    },
    {
      label: 'Actes successoraux notariés indicatifs (notoriété, attestation immobilière)',
      minEur: Math.round(950 + gens * 450 + val * 0.006),
      maxEur: Math.round(1600 + gens * 750 + val * 0.011),
      note: 'Fourchette indicative incluant émoluments réglementés, débours et publicité foncière (~0,1 % + CSI).',
    },
    {
      label: 'Relevés hypothécaires, état civil & archives foncières',
      minEur: 60 + heirs * 15,
      maxEur: 180 + heirs * 35,
      note: 'États hypothécaires SPF (12 €/demande) et copies certifiées.',
    },
  ];

  if (input.missingTitle) {
    lines.push({
      label: 'Instruction spécifique de titre manquant / notoriété acquisitive',
      minEur: 900,
      maxEur: 2400,
      note: 'Rédaction, publication et vérifications complémentaires en office notarial.',
    });
  }

  if (input.needsSurveyor) {
    lines.push({
      label: 'Intervention géomètre-expert (bornage & document d’arpentage)',
      minEur: 1400,
      maxEur: 3400,
      note: 'Variable selon superficie, relief, enclavement et nombre de riverains.',
    });
  }

  if (input.needsGenealogist) {
    lines.push({
      label: 'Recherche généalogique de branches manquantes',
      minEur: 800 + gens * 300,
      maxEur: 2200 + gens * 650,
      note: 'Hors mandat proportionnel éventuel sur quote-part successorale.',
    });
  }

  const totalMinEur = lines.reduce((acc, l) => acc + l.minEur, 0);
  const totalMaxEur = lines.reduce((acc, l) => acc + l.maxEur, 0);

  return { lines, totalMinEur, totalMaxEur };
}

// -----------------------------------------------------------------------------
// 7. CONVERTISSEUR CADASTRE HISTORIQUE
// -----------------------------------------------------------------------------
export interface HistoricalCadastreRecord {
  id: string;
  commune: string;
  territory: TerritoryCode;
  lieuDitHistorique: string;
  ancienneSection: string;
  sectionActuelle: string;
  periodeRenovation: string;
  bureauSpf: string;
  archivesRef: string;
  note: string;
}

export const HISTORICAL_CADASTRE_TABLE: HistoricalCadastreRecord[] = [
  {
    id: 'cad-pap-01',
    commune: 'Pointe-à-Pitre',
    territory: 'Guadeloupe',
    lieuDitHistorique: 'Centre Ancien · Quartier de l’Assainissement / Carénage',
    ancienneSection: 'Sect. A & B (Plan colonial 1938)',
    sectionActuelle: 'Section AI / AK / AL',
    periodeRenovation: 'Rénovation cadastrale 1974–1982',
    bureauSpf: 'SPF Pointe-à-Pitre',
    archivesRef: 'Archives Départementales de la Guadeloupe (Gourbeyre) — Série 3P',
    note: 'Les remembrements urbains d’après 1965 ont renuméroté plusieurs îlots côtiers.',
  },
  {
    id: 'cad-pap-02',
    commune: 'Pointe-à-Pitre',
    territory: 'Guadeloupe',
    lieuDitHistorique: 'Bergevin · Lauricisque · Mortenol',
    ancienneSection: 'Sect. C (Anciennes parcelles de faubourg)',
    sectionActuelle: 'Section AM / AN / AP',
    periodeRenovation: 'Rénovation 1978',
    bureauSpf: 'SPF Pointe-à-Pitre',
    archivesRef: 'Archives Gourbeyre — Matrices foncières & Plans d’alignement',
    note: 'Vérifier les arrêtés d’alignement et la limite des cinquante pas géométriques.',
  },
  {
    id: 'cad-aby-01',
    commune: 'Les Abymes',
    territory: 'Guadeloupe',
    lieuDitHistorique: 'Habitation Boissard · Grand-Camp · Baimbridge',
    ancienneSection: 'Sect. D / E (Ancien cadastre rural)',
    sectionActuelle: 'Section AX / AY / AZ / BC',
    periodeRenovation: 'Remaniement cadastral 1981–1992',
    bureauSpf: 'SPF Pointe-à-Pitre',
    archivesRef: 'Archives Gourbeyre — Sous-série 3P2 & transcriptions hypothécaires',
    note: 'Nombreuses divisions familiales non publiées issues d’anciennes habitations morcelées.',
  },
  {
    id: 'cad-gos-01',
    commune: 'Le Gosier',
    territory: 'Guadeloupe',
    lieuDitHistorique: 'Bas-du-Fort · Montauban · Dampierre · Saint-Félix',
    ancienneSection: 'Sect. F / G (Anciennes cotes littorales)',
    sectionActuelle: 'Section AD / AE / AK / AL',
    periodeRenovation: 'Rénovation 1979–1986',
    bureauSpf: 'SPF Pointe-à-Pitre',
    archivesRef: 'Archives Gourbeyre & Agence des 50 pas géométriques',
    note: 'Contrôler le statut domanial ou titrement validé pour les bandes littorales.',
  },
  {
    id: 'cad-sta-01',
    commune: 'Sainte-Anne',
    territory: 'Guadeloupe',
    lieuDitHistorique: 'Bois-Jolan · Châteaubrun · Douville · Fond-Thézan',
    ancienneSection: 'Sect. B / H (Morcellements agricoles)',
    sectionActuelle: 'Section BM / BN / BP / BV',
    periodeRenovation: 'Remaniement 1984–1995',
    bureauSpf: 'SPF Pointe-à-Pitre',
    archivesRef: 'Archives Gourbeyre — Tableaux indicatifs des propriétés non bâties',
    note: 'Forte présence d’indivisions pluri-générationnelles depuis les actes de 1920–1960.',
  },
  {
    id: 'cad-bmt-01',
    commune: 'Baie-Mahault',
    territory: 'Guadeloupe',
    lieuDitHistorique: 'Jarry · Convenance · Destrellan · Wonche',
    ancienneSection: 'Sect. A / B / C (Anciens domaines sucriers)',
    sectionActuelle: 'Section AK / AL / AM / BA',
    periodeRenovation: 'Rénovation 1976–1988',
    bureauSpf: 'SPF Pointe-à-Pitre',
    archivesRef: 'Archives Gourbeyre — Registres des formalités antérieures à 1956',
    note: 'Distinction importante entre parcelles agricoles d’origine et zones d’aménagement.',
  },
  {
    id: 'cad-bst-01',
    commune: 'Basse-Terre',
    territory: 'Guadeloupe',
    lieuDitHistorique: 'Mont-Carmel · Rivière-des-Pères · Pintade',
    ancienneSection: 'Sect. A / D (Ancien parcellaire urbain)',
    sectionActuelle: 'Section AI / AK / AL',
    periodeRenovation: 'Rénovation 1975',
    bureauSpf: 'SPF Basse-Terre',
    archivesRef: 'Archives Départementales de la Guadeloupe — Fonds de Basse-Terre',
    note: 'Les actes antérieurs à 1956 sont conservés dans les registres de l’arrondissement de Basse-Terre.',
  },
  {
    id: 'cad-fdf-01',
    commune: 'Fort-de-France',
    territory: 'Martinique',
    lieuDitHistorique: 'Terres-Sainville · Sainte-Thérèse · Didier · Redoute',
    ancienneSection: 'Anciennes cotes urbaines & rurales (Pré-1975)',
    sectionActuelle: 'Section K / L / M / BC',
    periodeRenovation: 'Rénovation 1975–1987',
    bureauSpf: 'SPF Fort-de-France',
    archivesRef: 'Archives Territoriales de Martinique (Tartenson)',
    note: 'Correspondance à confirmer via extrait Modèle 1 et procès-verbal de remaniement.',
  },
];

export function searchHistoricalCadastre(query: string, territoryFilter: string): HistoricalCadastreRecord[] {
  const q = query.trim().toLowerCase();
  return HISTORICAL_CADASTRE_TABLE.filter((row) => {
    if (territoryFilter !== 'ALL' && row.territory !== territoryFilter) return false;
    if (!q) return true;
    return (
      row.commune.toLowerCase().includes(q) ||
      row.lieuDitHistorique.toLowerCase().includes(q) ||
      row.ancienneSection.toLowerCase().includes(q) ||
      row.sectionActuelle.toLowerCase().includes(q)
    );
  });
}

// -----------------------------------------------------------------------------
// 8. MODÈLE DE DEMANDE D'ARCHIVES
// -----------------------------------------------------------------------------
export interface ArchiveLetterInput {
  recipientType: 'archives_departementales' | 'spf_hypotheques' | 'mairie_etat_civil' | 'etude_notariale';
  territory: TerritoryCode;
  applicantName: string;
  applicantAddress: string;
  applicantEmail: string;
  ownerName: string;
  commune: string;
  cadastralRef: string;
  approxYear: string;
  actType: 'acte_vente' | 'acte_notoriete' | 'matrice_cadastrale' | 'acte_deces_naissance';
}

export function generateArchiveRequestLetter(input: ArchiveLetterInput): {
  recipientHeading: string;
  subject: string;
  body: string;
  attachmentsChecklist: string[];
} {
  const applicant = input.applicantName.trim() || '[Prénom NOM du demandeur]';
  const address = input.applicantAddress.trim() || '[Adresse postale complète]';
  const email = input.applicantEmail.trim() || '[Courriel / Téléphone]';
  const owner = input.ownerName.trim() || '[Nom et prénoms de l’auteur / propriétaire]';
  const commune = input.commune.trim() || 'Pointe-à-Pitre';
  const parcel = input.cadastralRef.trim() || '[Section et numéro de parcelle / lieu-dit]';
  const year = input.approxYear.trim() || '[Année ou période estimée]';

  const recipientMap: Record<ArchiveLetterInput['recipientType'], string> = {
    archives_departementales:
      input.territory === 'Martinique'
        ? 'Archives Territoriales de Martinique — Service des recherches foncières et notariales'
        : input.territory === 'Guadeloupe'
          ? 'Archives Départementales de la Guadeloupe — Bisdary, Gourbeyre'
          : 'Archives Départementales compétentes — Salle de lecture & recherches par correspondance',
    spf_hypotheques:
      input.territory === 'Guadeloupe'
        ? 'Service de la Publicité Foncière (SPF) — Pointe-à-Pitre / Basse-Terre'
        : input.territory === 'Martinique'
          ? 'Service de la Publicité Foncière (SPF) — Fort-de-France'
          : 'Service de la Publicité Foncière (SPF) territorialement compétent',
    mairie_etat_civil: `Mairie de ${commune} — Service État Civil / Urbanisme & Cadastre`,
    etude_notariale: `Étude Notariale détentrice des minutes — Secteur de ${commune}`,
  };

  const actLabels: Record<ArchiveLetterInput['actType'], string> = {
    acte_vente: 'copie d’acte translatif de propriété (vente / acquisition / donation)',
    acte_notoriete: 'copie d’acte de notoriété successorale ou d’attestation immobilière',
    matrice_cadastrale: 'extrait de matrice cadastrale historique et tableau indicatif',
    acte_deces_naissance: 'copie intégrale d’acte d’état civil (filiation / décès)',
  };

  const subject = `Demande de recherche et de délivrance de ${actLabels[input.actType]} — Commune de ${commune}`;
  const todayStr = new Date().toLocaleDateString('fr-FR', { year: 'numeric', month: 'long', day: 'numeric' });

  const body = `${applicant}
${address}
${email}

À l’attention de :
${recipientMap[input.recipientType]}

Fait le ${todayStr}

Objet : ${subject}

Madame, Monsieur,

Dans le cadre de la reconstitution documentaire d’un dossier patrimonial familial situé sur la commune de ${commune} (${input.territory}), j’ai l’honneur de solliciter votre concours pour la recherche et la délivrance d’une ${actLabels[input.actType]}.

Éléments d’identification connus à ce jour :
- Propriétaire / Auteur concerné : ${owner}
- Commune et localisation : ${commune} (${input.territory})
- Référence cadastrale ou lieu-dit : ${parcel}
- Période ou année approximative de l’acte : ${year}

Vous trouverez ci-joint les pièces justificatives attestant de mon identité et de mon intérêt légitime en qualité d’ayant droit / descendant. Je reste naturellement à votre disposition pour vous communiquer toute précision complémentaire ou m’acquitter des droits d’expédition réglementaires applicables.

Je vous prie d’agréer, Madame, Monsieur, l’expression de mes salutations distinguées.

${applicant}`;

  const attachmentsChecklist = [
    'Copie recto-verso d’une pièce d’identité en cours de validité',
    'Justificatif de lien familial / filiation (livret de famille ou acte de naissance)',
    input.recipientType === 'spf_hypotheques'
      ? 'Formulaire Cerfa 3231-SD ou 3233-SD rempli et règlement des frais fiscaux (12 € par demande usuelle)'
      : 'Tout ancien avis de taxe foncière ou référence d’acte antérieur disponible',
  ];

  return {
    recipientHeading: recipientMap[input.recipientType],
    subject,
    body,
    attachmentsChecklist,
  };
}

// -----------------------------------------------------------------------------
// 9. CHRONOLOGIE DE TRANSMISSION D'UN BIEN
// -----------------------------------------------------------------------------
export interface PropertyTimelineEvent {
  id: string;
  year: number;
  eventType: 'acquisition' | 'donation' | 'deces_ouverture' | 'partage' | 'bornage' | 'hypotheque';
  title: string;
  parties: string;
  hasProof: boolean;
}

export function buildPropertyTimeline(events: PropertyTimelineEvent[]): {
  sorted: PropertyTimelineEvent[];
  unprovenCount: number;
  unsettledSuccessionGaps: number;
  spanYears: number;
  continuityStatus: 'Continue' | 'Lacunes documentaires' | 'Rupture critique';
} {
  const sorted = [...events].sort((a, b) => a.year - b.year);
  const unprovenCount = sorted.filter((e) => !e.hasProof).length;

  let unsettledSuccessionGaps = 0;
  for (let i = 0; i < sorted.length; i++) {
    if (sorted[i].eventType === 'deces_ouverture') {
      const hasFollowUp = sorted.slice(i + 1).some((later) => later.eventType === 'partage' && later.hasProof);
      if (!hasFollowUp) unsettledSuccessionGaps += 1;
    }
  }

  const spanYears = sorted.length >= 2 ? sorted[sorted.length - 1].year - sorted[0].year : 0;
  const continuityStatus =
    unsettledSuccessionGaps > 0 || unprovenCount >= 2
      ? 'Rupture critique'
      : unprovenCount === 1
        ? 'Lacunes documentaires'
        : 'Continue';

  return {
    sorted,
    unprovenCount,
    unsettledSuccessionGaps,
    spanYears,
    continuityStatus,
  };
}

// -----------------------------------------------------------------------------
// 10. VÉRIFICATION DE CERTIFICAT DE TITREMENT
// -----------------------------------------------------------------------------
export type CertificateVerificationStatus = 'EMIS_VALIDE' | 'EN_INSTRUCTION' | 'REVOQUE' | 'INTROUVABLE';

export interface PublicCertificateVerificationResult {
  valid: boolean;
  certificateCode: string;
  status: CertificateVerificationStatus;
  territory?: string;
  commune?: string;
  issuedAtLabel?: string;
  completenessTier?: string;
  issuer: string;
  fingerprintSha256?: string;
  message: string;
}

const CERTIFICATE_CODE_REGEX = /^LRP-[A-Z0-9]{2,8}-\d{4}-[A-Z0-9]{2,8}-\d{3,6}$/;

export function normalizeCertificateInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  // Support scanned QR URL containing ?code=... or /certificat/verifier/...
  try {
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      const url = new URL(trimmed);
      const q = url.searchParams.get('code') || url.searchParams.get('id');
      if (q) return q.trim().toUpperCase();
      const seg = url.pathname.split('/').filter(Boolean).pop();
      if (seg) return seg.trim().toUpperCase();
    }
  } catch {
    // Fallback to raw text normalization
  }
  return trimmed.toUpperCase();
}

export function isValidCertificateCodeFormat(code: string): boolean {
  const clean = normalizeCertificateInput(code);
  return CERTIFICATE_CODE_REGEX.test(clean) || /^PAT-\d{4}-\d{3,6}$/.test(clean);
}

export const PUBLIC_DEMO_CERTIFICATES: Record<string, Omit<PublicCertificateVerificationResult, 'certificateCode'>> = {
  'LRP-GTIPP-2026-PAP-001': {
    valid: true,
    status: 'EMIS_VALIDE',
    territory: 'Guadeloupe',
    commune: 'Pointe-à-Pitre',
    issuedAtLabel: 'Novembre 2026',
    completenessTier: 'Dossier structuré complet (100 % pièces vérifiées)',
    issuer: 'GTIPP · Observatoire du Patrimoine & Maître Jean-Marie',
    fingerprintSha256: '8f4c19a2e7b30d55c1e8a4f9d2b6c014e9a7b3c2d8f104e6a9c2b5d8f01a7e32',
    message: 'Certificat de préparation documentaire authentique et actif. Aucune donnée nominative n’est exposée publiquement.',
  },
  'LRP-GTIPP-2025-ABY-014': {
    valid: false,
    status: 'EN_INSTRUCTION',
    territory: 'Guadeloupe',
    commune: 'Les Abymes',
    issuedAtLabel: 'En cours d’instruction',
    completenessTier: 'Audit documentaire intermédiaire (validation humaine en attente)',
    issuer: 'GTIPP · Observatoire du Patrimoine & Maître Jean-Marie',
    fingerprintSha256: '3a7e91c4b2f088d1e6c5a9b0f3d7e241c8a6b4f0e2d9c713a5f8b2d4c6e091a7',
    message: 'Ce dossier est référencé en phase de consolidation documentaire ; le certificat définitif n’est pas encore délivré.',
  },
  'LRP-GTIPP-2024-REV-009': {
    valid: false,
    status: 'REVOQUE',
    territory: 'Martinique',
    commune: 'Fort-de-France',
    issuedAtLabel: 'Octobre 2024 (remplacé)',
    completenessTier: 'Archive obsolète suite à mise à jour de pièce successorale',
    issuer: 'GTIPP · Observatoire du Patrimoine & Maître Jean-Marie',
    fingerprintSha256: 'd12e4f8a90c3b7e5a1d4f6c8b0e2a9d7c5f3b1e8a6d4c2f0b9e7a5d3c1f8b6e4',
    message: 'Ce numéro de certificat a été invalidé suite au dépôt d’une nouvelle dévolution successorale. Demandez le code actualisé.',
  },
};
