import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildFamilyTransmissionTree,
  buildPropertyTimeline,
  calculateIndivisionShares,
  estimateRegularisationCosts,
  evaluatePatrimonialMaturity,
  formatFraction,
  generateArchiveRequestLetter,
  generateFoncierAuditChecklist,
  isValidCertificateCodeFormat,
  normalizeCertificateInput,
  resolveFoncierOrientation,
  searchHistoricalCadastre,
} from './outilsLogic';

test('formatFraction reduces ratios properly', () => {
  assert.equal(formatFraction(3, 12), '1/4');
  assert.equal(formatFraction(2, 6), '1/3');
  assert.equal(formatFraction(4, 4), '1/1');
  assert.equal(formatFraction(0, 4), '0');
});

test('calculateIndivisionShares handles spouse 1/4 PP + 3 children + representation branches', () => {
  const res = calculateIndivisionShares({
    childrenCount: 3,
    hasSpouse: true,
    hasDonationEntreEpoux: false,
    spouseOption: 'quart_pp',
    multipleBranches: true,
    deceasedChildrenBranches: 1,
    grandchildrenPerBranch: 2,
  });

  assert.equal(res.totalCoIndivisaires, 5); // 2 alive children + 2 grandchildren + 1 spouse
  const spouseRow = res.rows.find((r) => r.category === 'Conjoint');
  assert.equal(spouseRow?.fractionLabel, '1/4');
  const childRow = res.rows.find((r) => r.category === 'Enfant');
  assert.equal(childRow?.fractionLabel, '1/4 chacun'); // (3/4) / 3 = 1/4
  const branchRow = res.rows.find((r) => r.category === 'Souche représentée');
  assert.equal(branchRow?.fractionLabel, '1/8 par petit-enfant'); // (1/4) / 2 = 1/8
  const sumBar = res.barSegments.reduce((a, b) => a + b.percent, 0);
  assert.equal(Math.round(sumBar), 100);
});

test('calculateIndivisionShares handles donation entre epoux 1/4 PP + 3/4 Usufruit', () => {
  const res = calculateIndivisionShares({
    childrenCount: 2,
    hasSpouse: true,
    hasDonationEntreEpoux: true,
    spouseOption: 'donation_quart_pp_trois_quarts_usufruit',
    multipleBranches: false,
    deceasedChildrenBranches: 0,
    grandchildrenPerBranch: 2,
  });

  assert.ok(res.rows.some((r) => r.natureDroit === 'Usufruit' && r.fractionLabel.includes('3/4')));
  assert.ok(res.rows.some((r) => r.natureDroit === 'Nue-propriété' && r.fractionLabel.includes('3/8')));
});

test('generateFoncierAuditChecklist computes missing count and readiness percentage', () => {
  const audit = generateFoncierAuditChecklist({
    situation: 'indivision_ancienne',
    territory: 'Guadeloupe',
    hasTitleDeed: true,
    hasNotorietyAct: false,
    hasCadastralExtract: true,
    hasDeathCertificates: false,
    hasHeirIds: false,
    multipleGenerations: true,
  });

  assert.equal(audit.items.length, 6);
  assert.equal(audit.missingCount, 4);
  assert.equal(audit.readinessPercent, 33);
  assert.ok(audit.dossierPrefillQuery.includes('territory=Guadeloupe'));
});

test('evaluatePatrimonialMaturity produces weighted score and priority action', () => {
  const result = evaluatePatrimonialMaturity({
    hasPublishedTitle: true,
    knowsAllHeirs: true,
    heirsAgreeToAct: false,
    hasUpToDateCadastre: true,
    noUnsettledOldSuccession: false,
    hasTaxHistory: true,
  });
  assert.equal(result.score, 70);
  assert.equal(result.level, 'Avancé');
  assert.ok(result.nextPriorityAction.includes('Adhésion'));
});

test('resolveFoncierOrientation detects 30-year possession path when title missing', () => {
  const res = resolveFoncierOrientation({
    knowsParcelRef: false,
    lastActPeriod: 'avant_1956',
    hasTaxNotice: true,
    occupationYears: 35,
    allHeirsLocated: false,
  });
  assert.equal(res.canExploreUsucapion, true);
  assert.equal(res.primaryActor, 'Géomètre-Expert & Notaire');
  assert.equal(res.steps.length, 4);
});

test('buildFamilyTransmissionTree computes branch shares excluding predeceased without descendants', () => {
  const tree = buildFamilyTransmissionTree([
    { name: 'Jean-Luc', status: 'vivant', descendantsCount: 0 },
    { name: 'Marie-Line', status: 'decede_avec_enfants', descendantsCount: 2 },
    { name: 'Paul', status: 'decede_sans_enfant', descendantsCount: 0 },
  ]);
  assert.equal(tree.activeBranchesCount, 2);
  assert.equal(tree.totalAyantsDroit, 3);
  assert.equal(tree.branches[0].branchFraction, '1/2');
  assert.equal(tree.branches[1].perDescendantFraction, '1/4');
  assert.equal(tree.branches[2].branchFraction, '0');
});

test('estimateRegularisationCosts keeps user preparation at 0 EUR and adds optional surveyor', () => {
  const est = estimateRegularisationCosts({
    estimatedValueEur: 150_000,
    heirCount: 4,
    generationsCount: 2,
    missingTitle: true,
    needsSurveyor: true,
    needsGenealogist: false,
  });
  assert.equal(est.lines[0].minEur, 0);
  assert.ok(est.totalMinEur > 3000);
  assert.ok(est.totalMaxEur > est.totalMinEur);
});

test('searchHistoricalCadastre filters Pointe-a-Pitre records', () => {
  const hits = searchHistoricalCadastre('Assainissement', 'Guadeloupe');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].commune, 'Pointe-à-Pitre');
});

test('generateArchiveRequestLetter formats Pointe-a-Pitre archive request properly', () => {
  const letter = generateArchiveRequestLetter({
    recipientType: 'archives_departementales',
    territory: 'Guadeloupe',
    applicantName: 'Nadine Clément',
    applicantAddress: '12 Rue Frébault, Pointe-à-Pitre',
    applicantEmail: 'nadine@example.fr',
    ownerName: 'Émile Clément',
    commune: 'Pointe-à-Pitre',
    cadastralRef: 'AK 142',
    approxYear: '1952',
    actType: 'acte_vente',
  });
  assert.ok(letter.recipientHeading.includes('Gourbeyre'));
  assert.ok(letter.body.includes('Émile Clément'));
  assert.ok(letter.body.includes('AK 142'));
});

test('buildPropertyTimeline detects unsettled succession gap', () => {
  const tl = buildPropertyTimeline([
    { id: '1', year: 1962, eventType: 'acquisition', title: 'Achat initial', parties: 'Parents', hasProof: true },
    { id: '2', year: 1998, eventType: 'deces_ouverture', title: 'Décès père', parties: 'Succession', hasProof: true },
  ]);
  assert.equal(tl.unsettledSuccessionGaps, 1);
  assert.equal(tl.continuityStatus, 'Rupture critique');
  assert.equal(tl.spanYears, 36);
});

test('normalizeCertificateInput extracts code from QR URL and validates format', () => {
  const code = normalizeCertificateInput('https://laroutedupatrimoine.fr/certificat/verifier?code=lrp-gtipp-2026-pap-001');
  assert.equal(code, 'LRP-GTIPP-2026-PAP-001');
  assert.equal(isValidCertificateCodeFormat(code), true);
  assert.equal(isValidCertificateCodeFormat('INVALID'), false);
});
