# LOT 7 — Observatoire du Patrimoine : spécification

Code de référence : `server/repository.ts:632` (`getObservatoireStats`), `server/routes.ts:2387` (`GET /analytics/observatoire`), `src/components/ObservatoireView.tsx`.

## 1. Ce qui existe déjà **[CODE]**

Endpoint public (**aucune authentification requise** — point relevé au §3), agrégation directe sur `cases` + `document_requirements` + `documents`, recalculée à chaque appel (pas de cache, pas de table d'agrégats pré-calculés) :

| Indicateur actuel | Définition | Source | Méthode de calcul | Fréquence |
|---|---|---|---|---|
| `totalCases` | Nombre total de dossiers créés | `cases` | `COUNT(*)` | Temps réel à chaque appel |
| `averageCompletenessScore` | Moyenne du score de complétude documentaire | `cases.completeness_score` | Moyenne arithmétique simple sur tous les dossiers, sans pondération | Temps réel |
| `totalDocumentsAnalyzed` | Nombre de documents non supprimés | `documents WHERE deleted_at IS NULL` | `COUNT(*)` | Temps réel |
| `averageDocsPerCase` | Documents / dossiers | dérivé | Division simple | Temps réel |
| `byTerritory` | Répartition des dossiers par territoire déclaré | `cases.territory` | Comptage par groupe | Temps réel |
| `byCaseType` | Répartition par type de dossier | `cases.case_type` | Comptage par groupe | Temps réel |
| `topMissingDocuments` | Les 6 pièces les plus souvent manquantes/rejetées, tous dossiers confondus | `document_requirements` (`status IN ('MISSING','REJECTED')`) | Comptage groupé par `code, title`, top 6 | Temps réel |

**Limites déjà explicitement assumées dans le code** : le champ `anonymizationNotice` retourné par l'API précise que les données sont *« strictement agrégées et anonymisées à des fins d'intelligence territoriale et de suivi qualité »* et qu'*« aucune donnée personnelle brute n'est exposée ni vendue »*. Aucun des 7 indicateurs ci-dessus n'expose un identifiant de dossier, de personne ou de document individuel — c'est vérifiable directement dans la requête SQL (`SELECT territory, case_type, completeness_score, workflow_stage FROM cases`, jamais de `reference`, `owner_user_id` ni contenu documentaire).

## 2. Ce qui a été complété par la mission d'implémentation LOT 7

Voir `LOT7_IMPLEMENTATION_REPORT.md` et `OBSERVATORY_METHODOLOGY.md` pour le détail complet. Résumé :

### 2.1 Filtres territoriaux et temporels **[IMPLÉMENTÉ — authentifié uniquement]**
`territory`, `caseType`, `dateFrom`/`dateTo` sont désormais acceptés, mais **uniquement** sur la nouvelle route authentifiée `GET /analytics/observatoire/detailed` (`facilitator`/`admin`). L'endpoint public `GET /analytics/observatoire` n'accepte toujours aucun filtre — choix délibéré pour ne jamais rendre l'endpoint public plus finement interrogeable tant que D8 n'est pas tranchée (un filtre sur un endpoint public aggraverait le risque de ré-identification, exactement comme ce document le signalait avant implémentation).

### 2.2 Historique / évolution temporelle **[TOUJOURS OUVERT — D9]**
Non implémenté. Chaque réponse porte désormais `calculatedAt` et `methodologyVersion` (traçabilité du calcul), mais reste un instantané. Aucune table de snapshots n'a été créée.

### 2.3 Cartographie **[TOUJOURS OUVERT — D10]**
Aucune carte visuelle ajoutée. La donnée tabulaire par commune (`byCommune`) existe désormais sur la vue détaillée authentifiée, protégée par le même seuil de confidentialité — prête à alimenter une carte le jour où D10 est tranchée, sans attendre un futur travail de modélisation des données.

### 2.4 Exports **[IMPLÉMENTÉ — authentifié et audité]**
`GET /analytics/observatoire/export.csv` (`facilitator`/`admin`), construit depuis le **même** objet agrégé et protégé par le seuil que la vue détaillée — jamais un export ligne-par-ligne de `cases`. Chaque export est journalisé (`audit_logs`, action `OBSERVATORY_EXPORT`) avec ses filtres.

### 2.5 Permissions **[D8 EXPLICITEMENT NON TRANCHÉE — contournée architecturalement]**
L'endpoint public reste **public et inchangé**, exactement comme avant cette mission — aucune donnée nouvelle n'y a été ajoutée. Un seuil de confidentialité (k-anonymat) a été appliqué à ses répartitions groupées existantes (`applyGroupThreshold()`, `server/observatory.ts`) : **protection, pas extension**. Toute capacité nouvelle (filtres, export, répartitions supplémentaires) a été construite **exclusivement** derrière `requireRole('facilitator','admin')`, de sorte que D8 reste entièrement ouverte sans bloquer le reste du lot — exactement la résolution que ce document envisageait comme deuxième option (« vue publique simplifiée + vue détaillée authentifiée »), sans que cela ne constitue un choix définitif pour l'endpoint public lui-même.

**Nouvelle décision ouverte (D16)** : la valeur numérique du seuil de confidentialité (5 par défaut) n'est pas validée par le métier/juridique — voir `OBSERVATORY_METHODOLOGY.md` §4.

## 3. Principe transversal **[RAPPEL — respecté, vérifié par test]**

*« Ne jamais inventer des données ou présenter des données partielles comme exhaustives »* : chaque réponse (publique et détaillée) porte désormais un `confidentialityNotice` explicite dès qu'un groupe a été masqué — jamais un silence qui laisserait croire à l'exhaustivité. Testé (`tests/observatory.test.ts`).

## 4. Compléments réalisés (anciennement « ordre recommandé »)

1. ~~Trancher la question de permission + seuil de k-anonymat.~~ **Contournée architecturalement** (§2.5) : D8 reste ouverte, mais le seuil est implémenté et appliqué.
2. ~~Filtres territoriaux/temporels.~~ **Fait**, authentifié (§2.1).
3. ~~Export CSV des agrégats.~~ **Fait**, authentifié et audité (§2.4).
4. Décision historique/snapshots (D9) et cartographie visuelle (D10) — **toujours non traitées**, plus lourdes, nécessitant une confirmation produit explicite.

## 5. Critères de clôture

- ~~Décision de permission actée et appliquée.~~ **D8 non tranchée, par instruction explicite** — l'endpoint public reste inchangé, le reste est derrière authentification.
- ~~Seuil minimal d'effectif par groupe agrégé implémenté avant tout filtre granulaire.~~ **Fait et vérifié par test.**
- ~~Mention explicite des limites statistiques conservée sur toute nouvelle vue.~~ **Fait** (`confidentialityNotice`, `methodologyVersion`).
- ~~Aucune donnée individuelle (dossier, personne, document) exposée, testé.~~ **Vérifié.**
