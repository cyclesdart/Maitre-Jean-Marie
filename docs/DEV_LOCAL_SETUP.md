# Environnement de développement local

Ce document explique comment lancer l'application sur une machine de développement **sans Supabase, sans S3, sans Gemini et sans ClamAV réel**. Il ne décrit **jamais** une configuration de staging ou de production.

## Ce que vous obtenez

- Une base **SQLite locale** (`data/platform.db`), migrée et alimentée en comptes de démonstration au démarrage.
- Un stockage de documents **chiffré en local** (`uploads/encrypted/`).
- Un **faux clamd** qui remplace l'antivirus pour que le dépôt de pièces fonctionne.
- L'analyse documentaire en mode **repli local** (`local-parser-no-key`) : aucun fichier n'est envoyé à un service externe.
- Les 9 micro-outils sous `/outils` et les comptes de démonstration.

## Attention : le faux clamd n'est pas un antivirus

- Il répond `PONG` au `zPING` et `stream: OK` à tout fichier, sauf s'il contient la chaîne de test **EICAR** (réponse `stream: Eicar-Test-Signature FOUND`).
- Il **ne détecte aucun vrai logiciel malveillant**. Un test réussi avec lui valide le parcours utilisateur, **pas** la sécurité antivirus.
- Il n'écoute que sur `127.0.0.1` et refuse de démarrer si `NODE_ENV` vaut `production` ou `staging`.
- Pour un serveur de staging ou de production, installez un vrai ClamAV : l'application reste **fail-closed** (`server/antivirus.ts`), sans aucune option pour la désactiver.

## Lancer

Dans deux terminaux, depuis la racine du dépôt :

```bash
# Terminal 1 : le faux antivirus (127.0.0.1:3310)
node "$HOME/Documents/VS Code/dev-tools/fake-clamd.mjs"

# Terminal 2 : l'application (http://localhost:3000)
npm run dev
```

Le script du faux clamd est volontairement **hors du dépôt**, dans `~/Documents/VS Code/dev-tools/`. Il porte un commentaire d'en-tête qui rappelle ses limites. Si ce dossier est perdu, le script est à recréer à partir de cette description du protocole : lire `zPING\0` et répondre `PONG\0`, ou lire `zINSTREAM\0` puis des blocs `[4 octets de longueur][données]` terminés par un bloc de longueur 0, et répondre `stream: OK\0` ou `stream: Eicar-Test-Signature FOUND\0`. Le serveur de test de `tests/lot0.test.ts` (fonction `startTestClamdServer`) est la référence.

## Réglages du `.env` local

Le `.env` n'est **pas suivi par git** (`.gitignore`). Pour ce mode, les valeurs attendues sont :

| Variable | Valeur | Pourquoi |
|---|---|---|
| `NODE_ENV`, `APP_ENV` | `development` | Les gardes de sécurité de production restent actives dans les autres modes. |
| `SESSION_SECRET` | une valeur aléatoire d'au moins 32 caractères (`openssl rand -hex 48`) | L'application refuse les secrets faibles ou prédéfinis. |
| `DOC_ENCRYPTION_MASTER_KEY` | 64 caractères hexadécimaux (`openssl rand -hex 32`) ou 32 octets en base64 | Sans clé valide, une clé locale est créée dans `data/.dev-doc-kek`. |
| `ENABLE_DEMO_AUTH` | `true` | Active les comptes de démonstration. **Verrouillé en staging et en production.** |
| `AUTO_MIGRATE_ON_STARTUP`, `SEED_ON_STARTUP` | `true` | Migre la base et crée les comptes de démonstration au démarrage. |
| `STORAGE_BACKEND` | `local-encrypted` | Évite tout accès à S3. |
| `DATABASE_URL`, `MIGRATION_DATABASE_URL` | **vides** | Voir l'avertissement ci-dessous. |
| `S3_*`, `GEMINI_API_KEY` | **vides** | Aucun envoi vers S3 ni vers Google. |
| `CLAMAV_HOST`, `CLAMAV_PORT` | `127.0.0.1`, `3310` | Adresse du faux clamd. |

**Avertissement important.** Avec `AUTO_MIGRATE_ON_STARTUP=true` et `SEED_ON_STARTUP=true`, un `DATABASE_URL` renseigné ferait migrer et **alimenter en comptes de démonstration la base distante**. Gardez `DATABASE_URL` et `MIGRATION_DATABASE_URL` vides en développement local. Ne réutilisez jamais ce `.env` pour un serveur de staging ou de production.

Les identifiants distants d'origine (Supabase, S3, Gemini) ont été sauvegardés hors du dépôt dans un fichier `Maitre-Jean-Marie.env.backup-*` à la racine de `~/Documents/VS Code/`. Pour les retrouver, restaurez ce fichier ; ne le placez pas dans le dépôt.

`TEST_DATABASE_URL` n'est pas utilisé par `npm test` (qui tourne sur SQLite) ; il ne sert qu'aux tests destructifs sur un projet Supabase dédié.

## Tester le dépôt de pièces

1. Ouvrir http://localhost:3000, choisir un compte de démonstration, créer un dossier depuis le diagnostic.
2. Déposer un PDF : le journal du faux clamd affiche `-> OK`.
3. Pour vérifier le blocage, déposer un PDF contenant la chaîne EICAR : l'application répond 422 « Fichier bloqué par l'antivirus ».

## Repartir de zéro

```bash
rm -f data/platform.db data/.dev-doc-kek   # base SQLite et clé de développement
rm -rf uploads/encrypted                     # documents chiffrés de test
npm run dev                                  # recrée, migre et réalimente
```

Si vous changez `DOC_ENCRYPTION_MASTER_KEY`, les documents déjà déposés avec l'ancienne clé ne sont plus lisibles : supprimez-les comme ci-dessus.

## Tests automatisés

`npm test` (196 tests) tourne sur SQLite avec `.env.test` et ne dépend ni de ce faux clamd ni du `.env` local. Le fichier `src/shared/outilsLogic.test.ts` n'est pas listé dans le script `npm test` : lancez-le séparément.
