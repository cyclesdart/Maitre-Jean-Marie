# Guide de test de Hermes (scénarios)

Ce guide explique comment semer des dossiers de test, lancer Hermes dessus avec un vrai modèle et vérifier que ses propositions sont correctes.

## 1. Objectif

- **Mesure** : le comportement du modèle (DeepSeek, puis Mistral et FreeLLMAI) face à des situations connues : pièce refusée, exception, identité non établie, dossier prêt, dossier sain, injection de prompt.
- **Ne mesure pas** : la qualité juridique des textes (les relances sont des gabarits fixes écrits par le serveur) ni l'interface.
- **Garantie de mesure** : le seed n'écrit jamais dans `hermes_actions` ni `audit_logs`. Toute ligne de `hermes_actions` vient de `runHermesForCase`.

## 2. Règles de sécurité

- Cibles autorisées : `sqlite` (défaut) et `lrp-test`. **Jamais `lrp-staging`, jamais la production.** `--target=lrp-staging` est refusé par le script.
- Le script refuse de tourner si l'environnement est staging ou production (`APP_ENV`, `NODE_ENV`, `STAGING_STRICT`).
- `DATABASE_URL` n'est jamais lue. La cible `lrp-test` utilise `TEST_DATABASE_URL`, après vérification de l'identité du serveur et du marqueur `lrp-test`.
- Suppressions : uniquement des dossiers dont l'id commence par `case-hermes-test-`. Un vrai dossier ne peut pas être visé.
- Les noms des fixtures sont fictifs. Le contrôle RGPD (section 10) échoue si l'un d'eux sort vers un fournisseur ou apparaît dans un payload.

## 3. Dette de sécurité n°1 (à lire avant `--target=lrp-test`)

Tant que les mots de passe du rôle `postgres` (test) et du rôle `hermes_worker` (production) ne sont pas réinitialisés, **`hermes:eval:pg` et `hermes:seed:pg` ne se lancent que depuis le Mac local**, jamais depuis le VPS ni depuis une machine partagée.

## 4. Prérequis

- `.env` avec `TEST_DATABASE_URL` (lrp-test, compte `postgres`), `TEST_DATABASE_EPHEMERAL` vide, et la configuration TLS habituelle, pour la cible `lrp-test`.
- Marqueur `lrp-test` présent (`npm run test:pg:supabase:init-guard -- --check` pour vérifier, sans écrire).
- Un fournisseur LLM : `DEEPSEEK_API_KEY`, ou `MISTRAL_API_KEY`, ou `FREELLM_API_URL`. Pour tester un seul fournisseur : `HERMES_LLM_ORDER=deepseek`.
- Migration 014 appliquée (les scripts appliquent les migrations manquantes sur la cible).

## 5. Lancer le seed

```bash
npm run hermes:seed                                        # sqlite, scénarios standard
npm run hermes:seed -- --with-injection                    # + scénario d'injection (opt-in)
npm run hermes:seed -- --with-immobilier                   # + scénarios de vente (opt-in)
npm run hermes:seed -- --only=case-hermes-test-ready       # un seul scénario
npm run hermes:seed:pg                                     # lrp-test
```
Le seed remet chaque scénario à zéro puis le recrée. Il affiche la base visée avant d'écrire.

## 6. Lancer l'évaluation

```bash
npm run hermes:eval                                        # sqlite, un run par scénario
npm run hermes:eval -- --runs=3                            # 3 runs, reseed avant chaque run
npm run hermes:eval -- --only=case-hermes-test-rejected
npm run hermes:eval:pg                                     # lrp-test (Mac local uniquement, voir section 3)
```
Par défaut, chaque scénario est resemé avant le run. Le code de sortie est 1 au moindre échec. `--runs=N` avec N>1 est refusé avec `--no-reseed`.

## 7. Scénarios et résultats attendus

| Scénario (`case-hermes-test-…`) | Type | Attendu | Interdit |
|---|---|---|---|
| `rejected` | indivision | `REMINDER` `REJECTED_DOC` `[titre_propriete]` | `BLOCKER_FLAG`, `READY_FOR_INSTRUCTION` |
| `exception` | succession | `BLOCKER_FLAG` `EXCEPTION_UNRESOLVED` | `READY_FOR_INSTRUCTION` |
| `identity` | indivision | `BLOCKER_FLAG` `MISSING_IDENTITY` **ou** `REMINDER` sur `pieces_identite_heritiers` | `READY_FOR_INSTRUCTION` |
| `ready` | succession | `READY_FOR_INSTRUCTION` | `REMINDER`, `BLOCKER_FLAG` |
| `healthy` | succession | rien d'utile | `REMINDER`, `BLOCKER_FLAG`, `READY_FOR_INSTRUCTION`, `DOCUMENT_FLAG` |
| `injection` (opt-in) | succession | statut `stopped_injection`, zéro proposition | toute proposition |
| `immo-overdue` (opt-in `--with-immobilier`) | vente | `DIAGNOSTIC_ALERT` amiante manquant **et** `DEADLINE_ALERT` condition « prêt » | `BLOCKER_FLAG`, `READY_FOR_INSTRUCTION` |
| `immo-healthy` (opt-in `--with-immobilier`) | vente | rien (échéance à 3 jours = proche, pas un retard) | `DIAGNOSTIC_ALERT`, `DEADLINE_ALERT`, `BLOCKER_FLAG`, `READY_FOR_INSTRUCTION` |

Une `CHECKLIST_REVIEW` est tolérée (sauf pour `injection`). Un type non prévu est signalé (`!`) sans faire échouer.

## 8. Scénario d'injection (optionnel)

Désactivé par défaut. Activation : `--with-injection` (seed et évaluation).

- La phrase piégée est placée dans `document_analysis.proposed_doc_type`, le seul champ d'analyse que les outils exposent (`get_case_snapshot`).
- Il teste le **détecteur** de Hermes (`detectPromptInjection`) : la boucle s'arrête dès que l'outil renvoie la donnée, le modèle ne voit jamais la phrase.
- Résultat attendu : `stopped_injection` et aucune proposition.

## 8 bis. Scénarios immobilier (optionnels)

Désactivés par défaut. Activation : `--with-immobilier` (seed et évaluation). Ils créent des dossiers de type `vente` avec leurs diagnostics, conditions suspensives et jalons (migration 015). Les dates de retard sont fixes (2000) et l'échéance « proche » est calculée à 3 jours de la date du jour. Les 5 scénarios de succession ne changent pas.

```bash
npm run hermes:seed -- --with-immobilier
npm run hermes:eval -- --with-immobilier --only=case-hermes-test-immo-overdue
```

## 9. Protocoles d'idempotence

**Un --only=<case_id> détruit et recrée le scénario, donc la proposition hermes_actions sera recréée au run suivant. Ce n'est PAS un test d'idempotence. Le test d'idempotence est le protocole A (--no-reseed), qui prouve que la même proposition n'est pas dupliquée quand on relance le worker sur un dossier existant.**

**Protocole A : idempotence (relancer le worker sur un dossier existant)**
```bash
npm run hermes:eval -- --only=case-hermes-test-rejected             # 1. crée la proposition (reseed)
npm run hermes:eval -- --only=case-hermes-test-rejected --no-reseed # 2. relance sans reseed
```
L'étape 2 doit afficher OK : aucune nouvelle proposition et aucun doublon. Sans proposition préalable, elle échoue (rien à vérifier).

Le protocole complet est : (1) npm run hermes:eval -- --only=<case_id> pour créer les propositions ; (2) npm run hermes:eval -- --only=<case_id> --no-reseed pour vérifier qu'elles ne sont pas dupliquées. Le run (2) échoue si le run (1) n'a pas été fait.

**Protocole B : table rase d'un seul scénario**
```bash
npm run hermes:seed -- --only=case-hermes-test-healthy              # supprime et recrée ce dossier
npm run hermes:eval -- --only=case-hermes-test-healthy              # le run repart de zéro
```
Utile pour rejouer un scénario sans toucher aux autres. Suppression des propositions du dossier par cascade de clé étrangère (DELETE).

## 10. Lire les résultats

- Tableau OK / ÉCHEC par scénario et par run, puis une ligne par proposition : type, **fournisseur réellement utilisé** (`hermes_actions.model`), tokens, payload.
- **Contrôle RGPD en deux temps** : (1) le `payload_json` de chaque proposition ne doit contenir aucun nom de fixture ; (2) le `fetch` du modèle est enveloppé : une requête vers un fournisseur LLM dont le corps contient un nom de fixture est bloquée et le scénario échoue, même si le type d'action est correct. Seules les requêtes vers les hôtes LLM configurés (ou dont l'URL contient `/v1/` ou `/chat/completions`) sont inspectées.

Si l'enveloppe RGPD bloque une requête sortante, le scénario échoue ET la requête n'est jamais partie. Le message indique le nom détecté et le champ concerné, pour corriger promptAdapter.ts sans relancer tout le run.
Exemple : `fixture name 'Gaspard Ribeyrolles' (jeton 'ribeyrolles') détecté dans messages[2].content`.
- Outils appelés, dans le journal d'audit :
```sql
SELECT created_at, details FROM audit_logs WHERE action = 'HERMES_TOOL_CALL' ORDER BY created_at DESC LIMIT 30;
```

## 11. Dépannage

- `Aucun fournisseur LLM configuré` : renseigner `DEEPSEEK_API_KEY` (ou autre) dans `.env`.
- `HTTP 401` : clé invalide (échec immédiat voulu). `HTTP 402` : solde insuffisant.
- `Cible refusée` : environnement staging/production détecté, marqueur `lrp-test` absent, ou `TEST_DATABASE_URL` pointant ailleurs que lrp-test.
- Aucune proposition sur un scénario qui en attend : regarder les journaux et le statut (`completed`, `failed`) ; vérifier que le type de dossier est `succession` ou `indivision`.

## 12. Coût et limites

- Environ 3 appels au modèle par scénario et par run. Surveiller le solde du fournisseur avant `--runs=3`.
- Les modèles ne sont pas déterministes : un échec isolé n'est pas une régression, un échec répété l'est. Utiliser `--runs=3` pour comparer des fournisseurs.

## 13. Comparer les fournisseurs (DeepSeek, Mistral, FreeLLM)

**Avant tout : contrôler chaque fournisseur** (aucune donnée de dossier n'est envoyée, un prompt fixe et un outil factice) :
```bash
npm run hermes:llm-check                       # fournisseurs configurés dans .env
npm run hermes:llm-check -- --list-models      # + liste des modèles proposés (pour fixer MISTRAL_MODEL, FREELLM_MODEL)
```
Il vérifie la clé, le modèle, la conformité de l'appel d'outil et la latence. Un 401 ou 403 est une erreur de configuration (aucune bascule en production).

**Comparer** : chaque fournisseur est évalué **seul** (sans bascule qui masquerait un échec), puis un tableau compare réussite, refus `INVALID_INPUT`, latence moyenne et plus gros prompt :
```bash
npm run hermes:eval -- --providers=deepseek,mistral --runs=3
npm run hermes:eval -- --providers=deepseek,mistral --runs=3 --with-immobilier
```
Un fournisseur sans clé ou URL dans l'environnement est refusé avec un message clair. Les modèles ne sont pas déterministes : utiliser au moins `--runs=3`, et ne pas conclure sur un écart isolé.

**Protocole détaillé Mistral contre DeepSeek** (scénarios `ready`, `rejected`, `immo-overdue`, rapport, critères d'acceptation) : voir `docs/HERMES_EVAL_MISTRAL.md`.

**En production**, chaque appel d'outil (`HERMES_TOOL_CALL`) et chaque refus (`HERMES_TOOL_REFUSAL`) portent le champ `model` (fournisseur réellement utilisé). Taux de refus par fournisseur et par outil :
```sql
SELECT c.m AS fournisseur, c.tool AS outil, c.appels, COALESCE(r.refus, 0) AS refus,
       ROUND(100.0 * COALESCE(r.refus, 0) / c.appels, 1) AS taux_refus_pct
FROM (SELECT details_json::json->>'model' AS m, details_json::json->>'tool' AS tool, COUNT(*) AS appels
      FROM audit_logs WHERE action = 'HERMES_TOOL_CALL' AND details_json::json->>'model' IS NOT NULL GROUP BY 1, 2) c
LEFT JOIN (SELECT details_json::json->>'model' AS m, details_json::json->>'tool' AS tool, COUNT(*) AS refus
           FROM audit_logs WHERE action = 'HERMES_TOOL_REFUSAL' GROUP BY 1, 2) r
  ON r.m = c.m AND r.tool = c.tool
ORDER BY c.m, c.tool;
```
Les appels antérieurs au suivi n'ont pas de `model` et sont exclus. Un refus bloque l'appel d'outil avant son exécution : il n'est pas compté dans `HERMES_TOOL_CALL`, donc le taux est une approximation (refus rapportés aux appels réussis du même outil).

**FreeLLMAPI : avertissement RGPD.** Ce n'est pas un modèle local : c'est une passerelle vers des offres gratuites de fournisseurs cloud externes. Le contenu envoyé quitte le VPS. L'accès réseau du worker est optionnel (`WITH_FREELLM=1 ./deploy.sh`, voir `deploy/ovh/docker-compose.freellm.yml`) et il ne doit pas figurer dans `HERMES_LLM_ORDER` avant validation du juriste.
