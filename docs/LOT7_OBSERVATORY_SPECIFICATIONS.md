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

## 2. Ce qui manque réellement

### 2.1 Filtres territoriaux et temporels
Aucun paramètre de requête n'est accepté aujourd'hui (`GET /analytics/observatoire` ignore tout `req.query`). **[PROPOSITION TECHNIQUE]** Ajouter des paramètres optionnels `territory`, `caseType`, `dateFrom`/`dateTo` (sur `cases.created_at`), appliqués en `WHERE` sur la même requête existante — extension additive, pas une réécriture.

### 2.2 Historique / évolution temporelle
Chaque appel retourne un instantané courant ; rien ne permet de voir une évolution dans le temps (ex. : courbe du score de complétude moyen sur 12 mois). **[DÉCISION MÉTIER REQUISE]** : faut-il un relevé périodique stocké (snapshot quotidien/hebdomadaire) pour permettre une vraie série temporelle, ou l'Observatoire doit-il rester un instantané "aujourd'hui" ? Une série temporelle nécessite une nouvelle table de snapshots (ex. `observatoire_snapshots(date, metrics_json)`) et une tâche planifiée pour l'alimenter — ce n'est pas une petite extension, c'est un choix d'architecture à valider avant de le construire.

### 2.3 Cartographie
`territory`/`commune` existent déjà dans `cases`/`case_properties`, mais rien n'affiche de carte. **[DÉCISION MÉTIER REQUISE]** : nécessite soit un service de cartographie (fond de carte), potentiellement un **fournisseur externe** (cf. LOT 8 — aucun n'est confirmé aujourd'hui), soit une représentation purement tabulaire/statistique par commune sans carte visuelle (réalisable sans dépendance externe). Ne pas présupposer un fournisseur de cartes non confirmé.

### 2.4 Exports
Aucune route d'export (CSV/PDF) n'existe. **[PROPOSITION TECHNIQUE]** : un export CSV des agrégats déjà calculés (pas de nouvelle donnée, juste un format de sortie alternatif de la même réponse JSON) est faisable sans dépendance externe et sans risque de fuite — à condition de rester sur des agrégats, jamais sur un export ligne-par-ligne de `cases` qui réintroduirait un risque de ré-identification.

### 2.5 Permissions **[DÉCISION MÉTIER REQUISE — point de sécurité, pas un détail]**
L'endpoint est aujourd'hui **public et non authentifié**. C'est cohérent avec le fait que les données sont agrégées et anonymisées (donc pas d'atteinte à la vie privée individuelle en l'état), mais cela n'a jamais été explicitement validé comme un choix produit — c'est un fait de code constaté, pas une décision documentée. Deux voies possibles, à trancher avant d'étendre le lot :
- **Conserver public** : défendable tant que les indicateurs restent strictement agrégés avec un seuil minimal d'effectif par groupe (ex. ne jamais afficher un `byTerritory` avec un territoire à 1 seul dossier, ce qui réintroduirait une forme d'identification indirecte). **Ce seuil minimal n'est pas implémenté aujourd'hui** — avec peu de dossiers dans une commune donnée, `byTerritory`/`byCaseType` peuvent théoriquement désanonymiser un cas isolé. **[PROPOSITION TECHNIQUE]** : appliquer un seuil (`k-anonymat`, ex. masquer tout groupe < 5 dossiers) avant d'ajouter des filtres plus fins (§2.1), sinon des filtres granulaires aggravent ce risque.
- **Restreindre l'accès** (ex. `admin`/`facilitator` uniquement, ou une vue publique simplifiée + une vue détaillée authentifiée) si le produit souhaite un Observatoire public plus riche sans le risque de ré-identification par petits effectifs.

## 3. Principe transversal **[RAPPEL — contraint toute évolution]**

*« Ne jamais inventer des données ou présenter des données partielles comme exhaustives »* : aujourd'hui, l'API ne couvre que les dossiers créés sur cette plateforme — ce n'est pas une mesure du patrimoine ou du titrement foncier réel des territoires. Toute évolution (filtre, carte, export) doit conserver une mention explicite de ce périmètre, sur le modèle de l'`anonymizationNotice` déjà présent, pour ne jamais laisser croire à une statistique territoriale officielle.

## 4. Compléments à développer (ordre recommandé)

1. Trancher la question de permission + seuil de k-anonymat (§2.5) — **avant** tout ajout de filtre, car un filtre sur un endpoint déjà à risque aggrave le risque.
2. Filtres territoriaux/temporels une fois le seuil en place (§2.1).
3. Export CSV des agrégats (§2.4).
4. Décision historique/snapshots (§2.2) et cartographie (§2.3) — plus lourdes, à ne traiter qu'après confirmation produit.

## 5. Critères de clôture

- Décision de permission actée et appliquée (statu quo public justifié par écrit, ou restriction mise en œuvre).
- Seuil minimal d'effectif par groupe agrégé implémenté avant tout filtre granulaire.
- Mention explicite des limites statistiques conservée sur toute nouvelle vue.
- Aucune donnée individuelle (dossier, personne, document) exposée, testé.
