# Tester Mistral et FreeLLM avant de les activer (dette B7)

Aujourd'hui seul DeepSeek est validé. Ce guide explique comment configurer Mistral et FreeLLMAPI en local, les contrôler, les comparer à DeepSeek, puis décider de l'ordre de bascule. **Rien de ce guide ne modifie la production.**

## 0. Avant de commencer

- Tous les tests se font sur le Mac, avec le `.env` local (jamais `.env.production`) et la base **SQLite locale** (`--target=sqlite`). Aucune base distante n'est touchée.
- `hermes:llm-check` envoie un prompt fixe et un outil factice : **aucune donnée de dossier**.
- `hermes:eval` envoie des dossiers de **test fictifs** (noms inventés, bloqués par une garde si l'un d'eux sortait). Ce n'est pas le contenu d'un vrai dossier.
- **FreeLLMAPI n'est pas un modèle local** : c'est une passerelle vers des offres gratuites de fournisseurs cloud externes (Gemini, OpenRouter, Groq, etc.), choisis par son routeur. Même avec des données fictives, ne l'utilise jamais avec un vrai dossier tant que le juriste n'a pas tranché (`docs/FICHE_JURISTE_HERMES.md`, décision 3).

## 1. Configurer Mistral (`.env` local)

Clé à créer sur la console Mistral. Ajouter :
```
MISTRAL_API_KEY="..."
# facultatif, valeurs par défaut :
# MISTRAL_BASE_URL="https://api.mistral.ai/v1"
# MISTRAL_MODEL="mistral-large-latest"
```
Un fournisseur sans clé est ignoré sans erreur. Pour fixer `MISTRAL_MODEL`, lance d'abord `npm run hermes:llm-check -- --list-models` et choisis un nom exact dans la liste.

## 2. Configurer FreeLLMAPI

Le conteneur n'écoute que sur le VPS (`127.0.0.1:3001`) : depuis le Mac, il faut un tunnel SSH.
```bash
ssh -N -L 3001:127.0.0.1:3001 ubuntu@<IP-du-VPS>      # laisser tourner dans un terminal
```
Puis, dans le `.env` local :
```
FREELLM_API_URL="http://127.0.0.1:3001/v1"
FREELLM_API_KEY="sk-local"          # remplacer par la clé du proxy si son interface en exige une
FREELLM_MODEL=""                    # vide = champ « model » omis ; à fixer avec --list-models
# FREELLM_TIMEOUT_MS="60000"        # modèle gratuit : plus lent, délai plus large
```
D'après son README, FreeLLMAPI stocke lui-même des clés de fournisseurs amont (chiffrées) et choisit parmi elles : vérifie dans son interface qu'il en a configuré, sans quoi il n'aura rien à relayer. Je n'ai pas vérifié ce point sur ton installation. Dans Docker, le worker utilise `http://freellmapi:3001/v1` (voir `deploy/ovh/docker-compose.freellm.yml`, `WITH_FREELLM=1 ./deploy.sh`) ; ce n'est pas utile pour les tests locaux.

## 3. Contrôler chaque fournisseur
```bash
npm run hermes:llm-check -- --list-models
HERMES_LLM_ORDER=mistral npm run hermes:llm-check     # un seul fournisseur
HERMES_LLM_ORDER=freellm npm run hermes:llm-check
```
Chaque fournisseur affiche : `OK` ou `ÉCHEC`, l'hôte, le modèle, la latence d'un appel, puis un détail.

| Résultat | Signification | Action |
|---|---|---|
| `OK … appel d'outil conforme` | clé valide, modèle accepté, tool calling au bon format | passer à l'évaluation |
| `HTTP 401` / `403` | clé invalide ou accès refusé | corriger la clé ; en production, **aucune bascule** sur ce code (erreur de configuration) |
| `HTTP 402` | solde insuffisant | recharger le compte |
| `HTTP 429` | quota ou débit dépassé | réessayer plus tard ; compte comme échec avec bascule en production |
| `HTTP 400` / `404` / `422` | modèle inconnu ou requête refusée (schéma d'outil, paramètre) | vérifier `*_MODEL` avec `--list-models` ; noter le message |
| `erreur réseau` / `timeout` | injoignable ou trop lent | vérifier l'URL (et le tunnel pour FreeLLM) ; mesurer la latence |
| `réponse reçue mais aucun appel d'outil` | le fournisseur ignore les `tools` | **inutilisable pour Hermes**, ne pas l'inclure |
| `appel d'outil non conforme` | format de réponse différent | **inutilisable en l'état**, noter le message |

La latence du contrôle est celle d'un appel minimal (DeepSeek : environ 0,7 s). Un vrai run enchaîne 3 à 5 appels avec des prompts d'environ 3 500 tokens : la latence d'un run complet sera plus élevée. Elle se mesure à l'étape suivante.

## 4. Comparer à DeepSeek
```bash
npm run hermes:eval -- --providers=deepseek,mistral --runs=3
npm run hermes:eval -- --providers=deepseek,mistral --runs=3 --with-immobilier
npm run hermes:eval -- --providers=freellm --runs=3         # FreeLLM : données fictives uniquement
```
Chaque fournisseur est évalué **seul** (aucune bascule ne masque un échec), puis un tableau compare :

| Colonne | Lecture |
|---|---|
| OK / Réussite | proportion de scénarios dont les propositions sont exactement celles attendues |
| Refus | nombre de refus `INVALID_INPUT` : le modèle a tenté une action que le dossier ne justifie pas |
| Latence moy. | durée moyenne d'un run complet |
| Prompt max | taille du plus gros prompt envoyé |

Précautions : les modèles ne sont pas déterministes (un scénario peut échouer une fois sur quatre pour un modèle par ailleurs correct), donc `--runs=3` au minimum et aucune conclusion sur un écart isolé. Une ligne « requête sortante bloquée » (nom de fixture détecté) est un **échec de sécurité**, quel que soit le fournisseur : à corriger avant toute autre chose.

## 5. Décider de l'ordre de bascule

Seuils **proposés** (à valider par le fondateur ; ils ne sont pas établis par des mesures) :

| Critère | Seuil proposé pour un secours |
|---|---|
| Contrôle `hermes:llm-check` | `OK` avec appel d'outil conforme, sur 3 contrôles successifs |
| Réussite en évaluation | au moins égale à celle de DeepSeek, moins 10 points au plus |
| Refus `INVALID_INPUT` | pas plus de deux fois ceux de DeepSeek |
| Latence moyenne d'un run | sous la moitié du délai total toléré (un appel échoue au bout de `HERMES_LLM_TIMEOUT_MS`, 20 s par défaut) |
| Requêtes sortantes bloquées | 0 |
| Juridique | validé dans la fiche juriste (hébergement, sous-traitance) |

Ordre à retenir : le fournisseur qui remplit tous les critères le plus nettement passe en secours 1. FreeLLM ne passe en secours 2 que si le juriste l'autorise **et** s'il remplit les critères. En production, après 3 échecs consécutifs un fournisseur est mis en pause 60 s ; un code 401 ou 403 n'entraîne jamais de bascule.

Résultats à consigner (à remplir au fil des essais) :

| Fournisseur | Date | Contrôle | Réussite | Refus | Latence moy. | Décision |
|---|---|---|---|---|---|---|
| deepseek | | | | | | référence |
| mistral | | | | | | |
| freellm | | | | | | |

## 6. Activer en production (seulement après décision)

1. Dans `.env.production` sur le VPS (avec un éditeur, jamais en ligne de commande) : ajouter `MISTRAL_API_KEY` et fixer `HERMES_LLM_ORDER="deepseek,mistral"`. Pour FreeLLM, ajouter `freellm` **seulement après** validation juridique, et déployer avec `WITH_FREELLM=1 ./deploy.sh`.
2. `./deploy.sh`, puis vérifier `./deploy.sh --status` et l'absence de `HTTP 401` dans les journaux.
3. Après quelques jours, mesurer en base les refus et les appels par fournisseur (requête de la section 13 de `docs/HERMES_TESTING_GUIDE.md`).
4. Retour arrière : remettre `HERMES_LLM_ORDER="deepseek"` et relancer `./deploy.sh`.
