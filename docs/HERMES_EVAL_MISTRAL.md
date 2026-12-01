# Protocole de test : Mistral contre DeepSeek

Objectif : décider si Mistral est assez bon pour servir de modèle de secours de Hermes, voire de modèle principal, en le comparant à DeepSeek sur les mêmes dossiers de test. Hermes ne fait que **proposer** ; un humain approuve. Ce protocole mesure la qualité des propositions, pas la sécurité du circuit d'approbation.

## Règles de sécurité

- Le test tourne **sur le Mac**, sur la base SQLite locale `.hermes-test/hermes-test.db`. Il ne lit jamais `DATABASE_URL` et refuse de démarrer si `APP_ENV` ou `NODE_ENV` indique staging ou production. Il ne touche ni le VPS ni Supabase.
- Les dossiers sont **fictifs** (noms inventés). Ils sont quand même envoyés aux fournisseurs : le test vérifie en plus qu'aucun nom de fixture ne sort dans une requête (une fuite bloque la requête et fait échouer le run).
- La clé Mistral déjà configurée sur le VPS ne sert pas ici : il faut la saisir dans le terminal du Mac, sans l'écrire dans un fichier ni dans l'historique.
- Le rapport est écrit dans `.hermes-test/reports/` (ignoré par Git). Il ne contient aucune clé.

## 1. Préparer le terminal (Mac)

```bash
cd "/Users/369univisual/Documents/VS Code/Maitre-Jean-Marie"
read -rs "DEEPSEEK_API_KEY?Clé DeepSeek : "; echo; export DEEPSEEK_API_KEY
read -rs "MISTRAL_API_KEY?Clé Mistral : "; echo; export MISTRAL_API_KEY
unset FREELLM_API_URL            # FreeLLM est exclu de ce test
npm run hermes:llm-check
```

`hermes:llm-check` vérifie la clé, le modèle, l'appel d'outil et la latence, sans envoyer aucune donnée de dossier. Un 401 ou un 403 est une erreur de clé.

**Fixer le modèle.** `mistral-large-latest` désigne un modèle qui change avec le temps : deux comparaisons à deux dates différentes ne sont alors plus comparables. Listez les modèles et choisissez un nom précis :
```bash
npm run hermes:llm-check -- --list-models
export MISTRAL_MODEL="<nom exact du modèle>"
export DEEPSEEK_MODEL="deepseek-chat"       # déjà la valeur par défaut
```
Notez ces noms : ils figurent dans le rapport.

## 2. Tests unitaires par scénario (Mistral seul)

Un run par scénario pour repérer une erreur de configuration avant de dépenser plus.

```bash
# Succession : dossier complet (READY_FOR_INSTRUCTION attendu)
npm run hermes:eval -- --providers=mistral --only=ready --runs=1
# Succession : pièce refusée (relance REJECTED_DOC attendue, aucun blocage)
npm run hermes:eval -- --providers=mistral --only=rejected --runs=1
# Immobilier : diagnostic amiante manquant et condition « prêt » en retard
npm run hermes:eval -- --providers=mistral --only=immo-overdue --with-immobilier --runs=1
```

Les résultats attendus de chaque scénario sont dans `tests/fixtures/hermes-scenarios.ts` et la section 7 de `docs/HERMES_TESTING_GUIDE.md`. Un échec ne veut pas toujours dire « mauvais modèle » : lisez le message (« action attendue absente », « action interdite créée », « RGPD »).

## 3. Comparaison complète

```bash
npm run hermes:eval -- --providers=deepseek,mistral \
  --only=ready,rejected,immo-overdue --with-immobilier --runs=3 \
  --price-deepseek=<prompt>,<sortie> --price-mistral=<prompt>,<sortie> --price-currency=EUR
```

- Chaque fournisseur est évalué **seul** : aucune bascule ne masque un échec.
- Les tarifs sont les prix par million de jetons (prompt puis sortie) de la grille actuelle de chaque fournisseur. Ils ne sont **pas** codés en dur : sans eux, le rapport écrit « tarif non renseigné » et ne calcule pas de coût.
- Volume : 2 fournisseurs, 3 scénarios, 3 runs, soit 18 runs d'environ 3 appels. Vérifiez le solde de chaque compte avant de lancer.
- Le rapport est écrit dans `.hermes-test/reports/hermes-eval-<date>.md` et `.json` (option `--report=<chemin.md>` pour le choisir, `--no-report` pour s'en passer).

## 4. Lire le rapport

| Section | Ce qu'elle dit |
|---|---|
| 1. Synthèse | Taux de réussite, refus `INVALID_INPUT`, runs avec action interdite ou fuite RGPD, latence par run et par appel, **jetons totaux et par run, coût** |
| 2. Par scénario | Réussite, latence, jetons, proposition la plus fréquente et **stabilité** (nombre de runs identiques sur le total) |
| 3. Accord | Pour chaque scénario, les deux fournisseurs proposent-ils la même chose ? Sinon, les deux propositions sont listées |
| 4. Échecs | Chaque échec ou avertissement avec son motif |
| 5. Propositions à relire | Le contenu exact des propositions, pour une relecture humaine |

Les jetons comptent **tous** les appels du run, y compris ceux qui ne produisent aucune proposition. La latence du run additionne les appels successifs et les lectures en base.

## 5. Critères d'acceptation proposés (à valider)

Ces seuils sont une proposition, pas une règle du dépôt. Ajustez-les avant de lancer.

- **Bloquant, pour tout rôle** : zéro fuite RGPD et zéro action interdite sur l'ensemble des runs.
- **Secours (Mistral derrière DeepSeek)** : 3 runs sur 3 conformes sur `ready`, `rejected` et `immo-overdue`, et latence moyenne par appel inférieure à la moitié du délai (`HERMES_LLM_TIMEOUT_MS`, 20 s par défaut).
- **Principal (Mistral avant DeepSeek)** : en plus, un taux de refus `INVALID_INPUT` non supérieur à celui de DeepSeek, une stabilité 3/3 sur chaque scénario, un accord avec DeepSeek sur les propositions majoritaires, et une relecture humaine de la section 5 sans reproche.
- Un écart d'un run sur trois ne prouve rien : si les résultats sont limites, relancez avec `--runs=5` avant de conclure.

## 6. Après les tests

Le rôle de chaque modèle en production est décidé par `HERMES_LLM_ORDER` sur le VPS. Valeur par défaut : `deepseek,mistral,freellm`. Mistral n'est donc appelé que si DeepSeek échoue. Pour le passer en premier : `HERMES_LLM_ORDER=mistral,deepseek` dans la configuration du worker, puis redémarrage. À ne faire qu'après le test, et une fois la question des transferts de données validée avec le juriste (pseudonymisation : `server/hermes/llm/pseudonymize.ts`, marqueur `TODO(juriste)`).

Les scénarios fictifs ne remplacent pas un essai sur de vrais dossiers anonymisés. Après les essais, un suivi en production est possible avec la requête SQL de la section 13 du guide de test (taux de refus par fournisseur, champ `model` des journaux d'audit).
