# LOT 7 — Rapport d'implémentation : finalisation de l'Observatoire du Patrimoine et du Titrement Foncier

**Dépôt** : `cyclesdart/Maitre-Jean-Marie` · **Branche** : `fix/security-audit-transactional-guards`
**Commits créés par cette mission** : aucun — tout est laissé non commité, conformément à la consigne « ne pas créer de commit sans instruction explicite ».
**Déploiement / fusion** : aucun.

---

## 1. État initial réel

Confirmé par relecture complète de `server/repository.ts` (`getObservatoireStats`), `server/routes.ts` et `src/components/ObservatoireView.tsx`, avant toute modification :

- Un seul endpoint, `GET /analytics/observatoire`, **public et non authentifié**, recalculé à chaque appel (pas de cache, pas de table pré-agrégée).
- 7 indicateurs : `totalCases`, `averageCompletenessScore`, `totalDocumentsAnalyzed`, `averageDocsPerCase`, `byTerritory`, `byCaseType`, `topMissingDocuments`.
- **Aucun seuil de confidentialité** : un territoire ou type de dossier à effectif 1 était affiché avec son compte exact.
- Aucun filtre, aucune autorisation, aucun export, aucune documentation méthodologique, aucune distinction explicite entre donnée source/agrégée/indicateur.
- D8 (`PROJECT_OPEN_DECISIONS.md`) déjà identifiée comme ouverte par la mission de cadrage précédente.

## 2. Matrice des écarts

| Capacité | Existant | Conforme | Manquant | Action |
|---|---|---|---|---|
| Endpoint agrégé | `GET /analytics/observatoire` | Oui | — | Conservé, inchangé en accès |
| Authentification | Aucune | Non conforme (risque) | Seuil de confidentialité | **Ajouté**, sans changer l'authentification (D8 non tranchée) |
| Autorisation | Aucune sur l'endpoint existant | — | Routes nouvelles protégées | **Ajoutée** sur tout ce qui est nouveau |
| Données patrimoine | `case_properties` existant, non agrégé | Partiel | — | Hors périmètre (aucun indicateur patrimonial supplémentaire demandé) |
| Données foncières | `cases.commune`, `case_properties.cadastral_ref` | Partiel | Agrégation par commune | **Ajoutée** (détaillé) |
| Données titrement | **Absentes du modèle de données** | — | Constat, pas une fonctionnalité | **Documenté** comme limite (aucun champ « état du titrement » n'existe) |
| Indicateurs | 7 indicateurs existants | Conformes | Méthodologie documentée | **Documentée** (`OBSERVATORY_METHODOLOGY.md`) |
| Agrégations | SQL + boucle JS pour les regroupements | Conforme fonctionnellement | — | Conservée, clarifiée (GROUP BY SQL direct) |
| Seuil confidentialité | Absent | Non conforme | Oui | **Implémenté** (`applyGroupThreshold`) |
| Cartographie | Absente | — | D10 ouverte | Non construite ; donnée tabulaire (`byCommune`) prête |
| Filtres | Absents | — | Oui | **Ajoutés**, authentifiés uniquement |
| Historique | Absent | — | D9 ouverte | Non construit ; `calculatedAt`/`methodologyVersion` ajoutés |
| Export | Absent | — | Oui | **Ajouté** (CSV, authentifié, audité) |
| Méthodologie | Absente | — | Oui | **Documentée** (`OBSERVATORY_METHODOLOGY.md`) |
| Provenance | Implicite (code) | Partiel | Explicite | **Documentée** par indicateur |

Le seul endpoint déjà conforme (`GET /analytics/observatoire` dans son contrat de base) n'a pas été reconstruit : son chemin, sa méthode, et la forme de sa réponse restent identiques — seules les répartitions groupées sont désormais filtrées par le seuil, et 3 champs purement informatifs (`confidentialityNotice`, `methodologyVersion`, `calculatedAt`) ont été ajoutés, de façon additive.

## 3. Fonctionnalités existantes conservées

- `GET /analytics/observatoire` — même route, même méthode, public, inchangé en accès.
- Les 7 indicateurs d'origine — définitions inchangées (voir `OBSERVATORY_METHODOLOGY.md` §3 pour leur documentation désormais explicite).
- `ObservatoireView.tsx` — non reconstruit ; une seule bannière additive affichée quand une confidentialité a masqué des groupes.
- `anonymizationNotice` — texte inchangé.

## 4. Fonctionnalités ajoutées

1. **Seuil de confidentialité (k-anonymat)** appliqué à chaque répartition groupée (`byTerritory`, `byCaseType`, `byCommune`, `byTransmissionStatus`, `topMissingDocuments`), sur l'endpoint public **et** détaillé — mécanisme générique (`applyGroupThreshold()`), valeur par défaut documentée comme non validée métier (D16).
2. **Vue détaillée authentifiée** (`GET /analytics/observatoire/detailed`, `facilitator`/`admin`) avec filtres `territory`/`caseType`/`dateFrom`/`dateTo`, validés côté serveur contre une liste fermée (jamais une simple concaténation SQL), et deux répartitions supplémentaires (`byCommune`, `byTransmissionStatus`).
3. **Export CSV authentifié et audité** (`GET /analytics/observatoire/export.csv`), construit depuis le même objet agrégé et protégé que la vue détaillée.
4. **Documentation méthodologique** (`docs/OBSERVATORY_METHODOLOGY.md`) : définition, formule, source, période, unité, niveau géographique, seuil de publication et limites pour chaque indicateur.
5. **Traçabilité de calcul** (`calculatedAt`, `methodologyVersion`) sur toutes les réponses.
6. **Garde-fou anti-exhaustivité** : `confidentialityNotice` explicite dès qu'un groupe est masqué, sans jamais révéler lequel ni son effectif exact.

## 5. Indicateurs disponibles

Voir `docs/OBSERVATORY_METHODOLOGY.md` §3 pour le détail complet (définition/formule/source/période/unité/niveau géographique/seuil/limites de chacun). Résumé des indicateurs désormais disponibles :
- Vue publique (inchangée) : `totalCases`, `averageCompletenessScore`, `totalDocumentsAnalyzed`, `averageDocsPerCase`, `byTerritory`, `byCaseType`, `topMissingDocuments`.
- Vue détaillée (nouvelle, authentifiée) : les mêmes + `byCommune`, `byTransmissionStatus`, avec filtres.

**Constat explicite** : aucun indicateur de « titrement foncier » n'a pu être ajouté — ce concept n'est pas un champ du modèle de données actuel (`PROJECT_DATA_MODEL.md`). Ce n'est pas une omission de cette mission : c'est un fait vérifié, documenté dans `OBSERVATORY_METHODOLOGY.md` §5, et qui nécessiterait une décision produit (quel champ suivre, avec quelle définition) avant tout développement.

## 6. Modèle de données

**Aucune migration créée.** Ce lot n'a nécessité aucune nouvelle table ni colonne — uniquement de nouvelles requêtes et un paramètre de configuration (`OBSERVATORY_MIN_GROUP_SIZE`, `server/config.ts`). Voir `PROJECT_DATA_MODEL.md` §4 (ligne LOT 7).

## 7. Routes API

| Route | Permission | Nouveauté |
|---|---|---|
| `GET /api/v1/analytics/observatoire` | public | Comportement renforcé (seuil), contrat additif, accès inchangé |
| `GET /api/v1/analytics/observatoire/detailed` | `facilitator`/`admin`, rate-limited | Nouvelle |
| `GET /api/v1/analytics/observatoire/export.csv` | `facilitator`/`admin`, rate-limited | Nouvelle |

## 8. Règles d'accès

- **D8 non tranchée** : l'accès de l'endpoint public n'a pas changé. Toute capacité nouvelle est réservée à `facilitator`/`admin` — jamais au rôle `user` ni `professional`, et jamais au public non authentifié.
- Testé explicitement : 401 (non authentifié), 403 (`user`, `professional`), 200 (`facilitator`, `admin`) sur les deux nouvelles routes.

## 9. Confidentialité

- Mécanisme : `applyGroupThreshold()` retire tout groupe dont l'effectif est strictement inférieur à `OBSERVATORY_MIN_GROUP_SIZE` (défaut 5, **placeholder d'ingénierie non validé** — D16).
- Appliqué identiquement sur la vue publique et la vue détaillée, quels que soient les filtres — aucun chemin ne contourne ce mécanisme.
- Testé : filtrer jusqu'à isoler un seul dossier ne révèle jamais son groupe (le total `totalCases` reste exact, mais le détail par groupe reste masqué).
- Limite documentée et non résolue : attaque par différence sur des combinaisons de filtres répétées — atténuée (authentification, journalisation, rate limiting) mais non éliminée techniquement. Voir `OBSERVATORY_METHODOLOGY.md` §4.

## 10. Méthodologie

`docs/OBSERVATORY_METHODOLOGY.md` — nouveau document, créé comme demandé. Couvre les 5 catégories (données sources/agrégées/indicateurs/tendances/interprétation), chaque indicateur avec sa fiche complète, le mécanisme de seuil, les limites, les exclusions et l'absence d'historique interrogeable (D9).

## 11. Cartographie

Non construite (D10 reste ouverte). La donnée tabulaire par commune (`byCommune`) est disponible sur la vue détaillée, déjà protégée par le seuil de confidentialité — prête à alimenter une carte si/quand D10 est tranchée, sans nouveau travail de modélisation des données à ce moment-là.

## 12. Exports

CSV uniquement (pas de PDF, non demandé). Authentifié, audité (`audit_logs`, action `OBSERVATORY_EXPORT`, filtres inclus), construit depuis l'objet agrégé déjà protégé par le seuil — jamais un export ligne-par-ligne de `cases`. Testé : un groupe masqué dans la vue JSON est également absent du CSV.

## 13. Tests

### 13.1 `tests/observatory.test.ts` (14 tests, isolé)
```
# pass 14
# fail 0
```
Couvre : non-régression d'accès de l'endpoint public, redaction des petits effectifs (les 3 territoires/types originaux du jeu de données, à effectif 1 chacun), affichage correct d'un groupe qui atteint réellement le seuil (6 dossiers Guadeloupe insérés pour le test), non-divulgation des groupes masqués dans le message de confidentialité, permissions (401/403/200) sur les 2 nouvelles routes, filtres corrects et déterministes, confidentialité maintenue même en filtrant jusqu'à un seul dossier, rejet serveur des valeurs de filtre invalides **y compris une tentative d'injection SQL via le paramètre `territory`** (rejetée par la liste fermée avant d'atteindre la moindre requête SQL), filtrage par date, répartitions supplémentaires (`byCommune`, `byTransmissionStatus`) elles-mêmes protégées par le seuil, cohérence de l'export CSV avec la vue détaillée, journalisation de chaque export, absence de toute mutation des données sources, limitation de débit effective.

### 13.2 Suite complète (`npm test`)
```
# tests 132
# pass 118
# fail 14
```
Les 14 échecs sont **identiques, avant et après cette mission** — mêmes causes déjà documentées dans les rapports LOT 3/4/5/6 (certificat Supabase réel absent de ce sandbox ; un test pré-existant dépendant de l'ordre d'exécution de variables d'environnement). **Aucune régression des LOT 3, 4, 5 et 6** : toutes leurs suites dédiées restent entièrement vertes.

## 14. Résultat lint/build

```
npm run lint   → tsc --noEmit : 0 erreur
npm run build  → succès (vite build + esbuild server bundle)
```

## 15. Régressions

Aucune détectée.

## 16. D8 et autres décisions restantes

Voir `docs/PROJECT_OPEN_DECISIONS.md`. Pour ce lot :
- **D8** (mise à jour, **non résolue, explicitement**) : l'endpoint public reste public et inchangé ; toute nouveauté est derrière authentification.
- **D9** (inchangée, ouverte) : historique/snapshots.
- **D10** (inchangée, ouverte) : cartographie visuelle.
- **D16** (nouvelle, ouverte) : valeur numérique du seuil de confidentialité.

## 17. Statut réel du LOT 7

**Complet** pour tout ce qui était techniquement réalisable indépendamment de D8 : seuil de confidentialité appliqué et testé, indicateurs documentés méthodologiquement, filtres et export fonctionnels (authentifiés), traçabilité de calcul, aucune donnée individuelle exposée, aucune régression. D8 elle-même, ainsi que D9/D10/D16, restent **explicitement non tranchées**, conformément à l'instruction de ne jamais transformer une décision métier ouverte en décision technique implicite.

## 18. Prérequis pour le LOT 8

Aucun prérequis technique : LOT 8 (Extensions et intégrations) est indépendant du travail réalisé ici. Comme déjà noté dans `PROJECT_DEPENDENCY_AND_EXECUTION_PLAN.md`, LOT 8 ne devient un chantier de code concret que si une catégorie d'intégration passe de « à confirmer » à « confirmée » — ce qui n'a pas été modifié par cette mission.
