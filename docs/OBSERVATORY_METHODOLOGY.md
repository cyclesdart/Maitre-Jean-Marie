# Méthodologie de l'Observatoire du Patrimoine et du Titrement Foncier

**Version méthodologique actuelle** : `2026-11-24.1` (`OBSERVATORY_METHODOLOGY_VERSION`, `server/observatory.ts`). Toute réponse de l'Observatoire porte cette version et un horodatage de calcul (`calculatedAt`), afin qu'un indicateur ne change jamais silencieusement sans qu'on puisse savoir quand et selon quelle version il a été produit (cf. `PROJECT_OPEN_DECISIONS.md` D9 pour la question, non tranchée, d'un historique de versions dans le temps).

Ce document est la référence méthodologique commune. Il complète, sans le dupliquer, `LOT7_OBSERVATORY_SPECIFICATIONS.md` (spécification fonctionnelle) et `LOT7_IMPLEMENTATION_REPORT.md` (ce qui a été construit).

---

## 1. Catégories — ne jamais confondre

| Catégorie | Définition | Exemple dans ce dépôt |
|---|---|---|
| **Données sources** | Informations brutes issues des dossiers (`cases`, `transmissions`, `documents`) | `cases.territory`, `transmissions.status` |
| **Données agrégées** | Statistiques calculées par regroupement de données sources | `byTerritory`, `byCaseType`, `byCommune`, `byTransmissionStatus` |
| **Indicateurs** | Mesures définies avec une méthodologie explicite (voir §3) | `averageCompletenessScore`, `averageDocsPerCase` |
| **Tendances** | Évolution calculée sur plusieurs périodes | **Non implémenté** — nécessiterait un historique de clichés (snapshots), qui n'existe pas (D9, ouverte) |
| **Interprétation** | Analyse humaine ou IA des indicateurs | **Non implémentée** — aucun composant IA n'interprète l'Observatoire aujourd'hui (voir §6) |

Aucune réponse de l'Observatoire ne mélange ces catégories dans un même champ : chaque champ de réponse correspond à exactement une seule de ces catégories.

## 2. Source des données et fréquence de mise à jour

- **Source unique** : la base applicative (PostgreSQL en production/staging, SQLite en test), tables `cases`, `document_requirements`, `documents`, `transmissions`. Aucune source externe (aucun registre foncier officiel, aucune donnée cadastrale publique) n'est agrégée — l'Observatoire mesure uniquement **l'activité de cette plateforme**, jamais une réalité foncière ou patrimoniale exhaustive des territoires concernés.
- **Fréquence de mise à jour** : calcul **à la demande**, en temps réel, à chaque appel d'API. Il n'existe aucun calcul différé ni aucune vue matérialisée. `calculatedAt` reflète donc toujours l'instant exact de la requête, pas une date de rafraîchissement périodique.
- **Aucune donnée n'est jamais inventée** : un indicateur à 0 dossier signifie 0 dossier dans cette base, jamais une estimation.

## 3. Indicateurs disponibles

### 3.1 `totalCases`
- **Définition** : nombre de dossiers (`cases`) correspondant aux filtres appliqués (aucun filtre sur la vue publique).
- **Formule** : `COUNT(*)` sur `cases` (filtrée).
- **Source** : `cases`.
- **Période** : instantané au moment de l'appel ; filtrable par `created_at` sur la vue détaillée (`dateFrom`/`dateTo`).
- **Unité** : nombre de dossiers.
- **Niveau géographique** : national (tous territoires) ou filtré par territoire sur la vue détaillée.
- **Seuil de publication** : aucun (c'est un total, pas un groupe fin — voir §4 sur la portée du seuil).
- **Limites** : mesure l'activité de la plateforme, pas le nombre réel de situations d'indivision/succession/vente dans les territoires concernés.

### 3.2 `averageCompletenessScore`
- **Définition** : moyenne du score de complétude documentaire (`cases.completeness_score`, lui-même défini et documenté dans `src/shared/workflow.ts` — `COMPLETENESS_LEGAL_DISCLAIMER`).
- **Formule** : `AVG(completeness_score)`, arrondi à l'entier.
- **Source** : `cases.completeness_score`.
- **Unité** : pourcentage (0–100).
- **Seuil de publication** : aucun (moyenne globale, pas une répartition par petit groupe).
- **Limites** : **ne mesure ni une validation notariale ni une garantie de vente** — rappel explicite déjà présent dans le code (`COMPLETENESS_LEGAL_DISCLAIMER`), repris ici car directement pertinent à la lecture de cet indicateur.

### 3.3 `totalDocumentsAnalyzed` / `averageDocsPerCase`
- **Définition** : nombre de documents non supprimés (`documents.deleted_at IS NULL`), et moyenne par dossier.
- **Formule** : `COUNT(*)` / `COUNT(*) / totalCases`.
- **Source** : `documents`.
- **Limites** : ne distingue pas un document validé humainement (`HUMAN_VALIDATED`) d'une simple proposition IA (`AI_PROPOSED`) — un indicateur futur pourrait le faire si le besoin est confirmé (non demandé par le cadrage actuel).

### 3.4 `byTerritory`, `byCaseType`, `byCommune` (détaillé uniquement), `byTransmissionStatus` (détaillé uniquement)
- **Définition** : répartition du nombre de dossiers (ou de transmissions, pour `byTransmissionStatus`) par groupe.
- **Formule** : `GROUP BY <colonne>, COUNT(*)`.
- **Source** : `cases.territory`/`cases.case_type`/`cases.commune`, `transmissions.status` (jointe à `cases` pour appliquer les mêmes filtres).
- **Niveau géographique** : territoire (vue publique et détaillée) ; commune (vue détaillée uniquement — niveau plus fin, donc risque de ré-identification plus élevé, cf. §4).
- **Seuil de publication** : **appliqué à chaque groupe individuellement** (voir §4). Un groupe sous le seuil est retiré du tableau, jamais affiché avec un chiffre approximatif.
- **Limites** : `transmission` (type de dossier) et `statut_titrement` ne sont pas équivalents à une mesure réelle du titrement foncier — voir §5.

### 3.5 `topMissingDocuments`
- **Définition** : les pièces les plus fréquemment manquantes ou rejetées, tous dossiers filtrés confondus.
- **Formule** : `COUNT(*)` groupé par `document_requirements.code, title`, limité aux 6 premières.
- **Seuil de publication** : appliqué (voir §4).
- **Limites** : reflète les pièces demandées par le workflow actuel (`generateRequirementsForCase()`), pas une statistique officielle sur les pièces manquantes dans les successions/indivisions en général.

## 4. Seuil de confidentialité (k-anonymité) — mécanisme technique, valeur non validée métier

**Mécanisme** (`applyGroupThreshold()`, `server/observatory.ts`) : tout groupe d'une répartition (`byTerritory`, `byCaseType`, `byCommune`, `byTransmissionStatus`, `topMissingDocuments`) dont l'effectif est strictement inférieur à `OBSERVATORY_MIN_GROUP_SIZE` (configurable par variable d'environnement, **valeur par défaut 5**) est retiré de la réponse. Le nombre de groupes et de dossiers ainsi masqués est toujours communiqué (`confidentialityNotice`), jamais leur identité ni leur effectif exact — sinon le masquage serait sans effet.

**Ce seuil (5) est un placeholder d'ingénierie, pas une décision validée.** Aucun document du projet n'avait fixé de valeur avant cette mission ; **cette mission ne la fixe pas non plus à titre définitif** — elle construit le mécanisme et l'applique avec une valeur par défaut raisonnable, documentée comme telle, pour que le code soit exécutable. La valeur réelle (5, 10, ou autre) reste une décision produit/juridique ouverte (D8/D16, `PROJECT_OPEN_DECISIONS.md`).

**Limite reconnue et non résolue — attaques par différence** : interroger la vue détaillée avec des combinaisons de filtres très proches (ex. `territory=X` puis `territory=X&caseType=Y`) peut, en soustrayant les résultats, révéler des informations sur un groupe plus fin que ce que le seuil protège isolément. Les mesures prises dans cette mission pour limiter (pas éliminer) ce risque :
1. Le seuil est appliqué **identiquement** quelle que soit la combinaison de filtres (jamais contournable en changeant de filtre).
2. La vue détaillée est **authentifiée** (`facilitator`/`admin` uniquement) et **journalisée** (chaque requête loggée avec ses filtres dans `audit_logs`), ce qui rend une attaque par différence attribuable à un acteur identifié, même si elle n'est pas techniquement bloquée.
3. La vue détaillée est **limitée en débit** (`rateLimit`), ce qui ralentit une automatisation de ce type d'attaque sans l'empêcher.

Une protection complète (ex. bruit de confidentialité différentielle) n'a pas été construite : ce serait une fonctionnalité significative et risquée à inventer sans décision explicite, hors du périmètre « implémentation technique indépendante de D8 » de cette mission.

## 5. Ce que les indicateurs ne mesurent PAS — distinctions explicites demandées par le cadrage

- `totalCases` (nombre de dossiers traités) **n'est pas** « le nombre de biens transmis » : un dossier peut concerner plusieurs biens (`case_properties`), ou aucun bien réel transmis si la vente n'a pas abouti.
- `byCaseType = 'transmission'` **n'est pas** une mesure de transmissions réellement abouties : seul `transmissions.status = 'VENTE RÉALISÉE'` (après la validation humaine décrite dans `LOT3_IMPLEMENTATION_REPORT.md`) correspond à une vente effectivement réalisée.
- **« État du titrement »** n'est **pas un champ suivi** par le modèle de données actuel (`PROJECT_DATA_MODEL.md`) : aucun indicateur ne peut donc le mesurer aujourd'hui. Ce constat est nouveau (identifié pendant cette mission) et n'implique aucune invention de champ.
- Aucun indicateur ne doit être cité comme une statistique officielle du titrement foncier des territoires concernés — seulement comme une mesure de l'activité de cette plateforme.

## 6. IA et Observatoire

Aucun composant IA (Gemini/HERMES) n'interprète ni ne commente les indicateurs de l'Observatoire dans ce dépôt. Si cette capacité est construite un jour : elle devra toujours citer les indicateurs exacts utilisés, ne jamais recalculer un chiffre différemment de `server/observatory.ts`, et ne jamais présenter son interprétation comme une statistique officielle — conformément au principe déjà appliqué pour l'IA documentaire (`LOT4_AI_DOCUMENTARY_SPECIFICATIONS.md`).

## 7. Exclusions, données manquantes, changements de périmètre

- Les dossiers supprimés (RGPD, `deleted_at`) ne sont jamais comptés dans `totalDocumentsAnalyzed`. Les dossiers eux-mêmes (`cases`) ne sont jamais physiquement supprimés par le workflow RGPD actuel (anonymisation du titulaire, pas suppression du dossier) — voir `LOT3_IMPLEMENTATION_REPORT.md` / RGPD pour le détail.
- Aucune exclusion arbitraire n'est appliquée aux dossiers comptés, hormis les documents supprimés ci-dessus.
- Un changement futur du périmètre (ex. ajout d'un nouveau type de dossier) sera automatiquement reflété par les requêtes `GROUP BY`, sans action manuelle — mais la version méthodologique (`OBSERVATORY_METHODOLOGY_VERSION`) devra être incrémentée si la DÉFINITION d'un indicateur change (pas seulement son contenu).

## 8. Historique et reproductibilité

Chaque réponse porte `calculatedAt` (date de calcul) et `methodologyVersion`. **Il n'existe pas d'état historique interrogeable** (pas de « quel était ce chiffre il y a 3 mois ») : chaque appel reflète l'état courant de la base, jamais un cliché passé. Construire un historique de clichés est une décision ouverte (D9) — non prise ici, car cela impliquerait une nouvelle table et une tâche planifiée, donc un choix d'architecture distinct du périmètre « implémentation indépendante de D8 » de cette mission.
