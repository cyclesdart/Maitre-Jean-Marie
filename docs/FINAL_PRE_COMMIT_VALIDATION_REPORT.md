# Rapport final de validation avant commit

**Date** : 2026-11-25
**Dépôt** : `cyclesdart/Maitre-Jean-Marie`, branche `fix/security-audit-transactional-guards`, HEAD `09365ef`. Rien n'est indexé ni commité.
**Portée** : clôture technique des LOTS 3 à 8, du garde-fou PostgreSQL et de la CI.

**Ce qui n'a pas été fait** :
- aucune écriture sur `lrp-test`, aucun accès au staging ni à la production ;
- aucun commit, push, merge ni déploiement.

**Rien n'est « validé CI »** : GitHub Actions n'a pas encore exécuté ce workflow.

---

## 1. État

| Élément | État | Détail |
|---|---|---|
| LOT 3 — Transmission | **OK** (corrigé à l'étape pré-commit) | Garde de concurrence par compare-and-set sur le statut ; validé sous SQLite et PostgreSQL (PG-LOT3.1 à 3.3) |
| LOT 4 — IA documentaire | **OK** | Suites vertes ; aucune régression détectée |
| LOT 5 — Notifications | **OK** | Suites vertes ; décisions D13/D14 conservées comme décisions |
| LOT 6 — Média / éditorial | **OK** (corrigé à l'étape PostgreSQL) | Données de démonstration compatibles avec `NOT NULL` (migration 011) |
| LOT 7 — Observatoire | **OK** | Suites vertes ; D8/D16 conservées comme décisions |
| LOT 8 — Intégrations | **OK** | Suites vertes |
| Création de dossier (références) | **CORRIGÉ** | Plus de collision structurelle (§3.3) |
| Garde-fou PostgreSQL | **CORRIGÉ** | Marqueur unifié et contraint ; initialisation `lrp-test` outillée ; défaut `CHECK`/`NULL` corrigé (§3.1) |
| CI | **CORRIGÉ** | Quatre jobs conformes (§4) ; non encore exécutée sur GitHub |

## 2. Tests (résultats exacts)

| Commande | Résultat |
|---|---|
| `npm test`, exécution 1 | **164/164**, fail 0, cancelled 0, skipped 0, todo 0, code de sortie 0 |
| `npm test`, exécution 2 | **164/164**, fail 0, cancelled 0, skipped 0, todo 0, code de sortie 0 |
| `npm run lint` | Code de sortie 0, aucune erreur |
| `npm run build` | Réussi (vite et esbuild). Seul avertissement : taille du bundle client supérieure à 500 ko, préexistant, sans lien avec la sécurité |
| Avertissements dans les tests | Aucun, hormis la notice Node « SQLite is an experimental feature » |
| `npm run test:pg` **avant** confirmation (base neuve) | 24 refus, **0 table créée** |
| `npm run test:pg:provision`, deux fois | Créée et vérifiée, puis « déjà présente et cohérente (aucune écriture) » |
| `npm run test:pg`, exécution 1, même base confirmée | **24/24**, skipped 0, todo 0 |
| `npm run test:pg`, exécution 2, même base | **24/24**, skipped 0, todo 0 |
| Tables après exécution | **41**, identiques à l'attendu (39 tables applicatives, `schema_migrations`, `lrp_environment_guard`) ; aucune table `public` sans RLS |
| Migrations | 001 à 011 montée, descente, remontée sur PostgreSQL éphémère (test `pg-migrations`, dans `test:pg`) |
| Confirmations concurrentes (PostgreSQL réel, jetons différents) | 1 ligne de marqueur ; le perdant refuse explicitement son jeton ; aucun jeton dans les sorties |

Environnement PostgreSQL : 18.4 jetable sur `127.0.0.1`, rôle **non superutilisateur** propriétaire de la base, connexion sans TLS sur la boucle locale (comportement par défaut du code pour un hôte local ; TLS n'a jamais été désactivé). `lrp-test` (PostgreSQL 17.12) n'a **pas** été utilisé.

Nouveaux tests :
- **SEC-S1.M** : mode `lrp-test`, marqueur absent, vide, multiple, mauvais environnement, mauvais projet, projet staging, sans référence, marqueur éphémère, structure inattendue, conflits staging et production, collisions d'URL ;
- **SEC-S1.I** : initialisation `lrp-test`, 15 refus à **0 écriture**, création limitée aux 5 instructions attendues, idempotence ;
- **SEC-S1.C** : confirmations concurrentes et seconde confirmation ;
- **SEC-S1.D** : identité contrôlée comparée à la destination réelle de `pg`, avec `PGHOST`, `PGPORT`, `PGDATABASE` et `PGUSER` hostiles ; `?host=`, `?port=`, `?dbname=` et `?user=` ;
- **REF-1 à REF-4** et **PG-REF.1** : références ;
- **PG-GUARD.2** : contraintes du marqueur sur PostgreSQL réel ;
- **PG-PRIV.1** : rôle non superutilisateur.

Le « 0 écriture » est démontré, et pas seulement l'exception : instructions enregistrées (uniquement des `SELECT`), empreinte de l'instance avant et après (PG-GUARD.1), décomptes de tables (REF-3, PG-REF.1).

## 3. Corrections de cette clôture

### 3.1 Garde-fou PostgreSQL

- **Incohérence d'architecture** : le mode Supabase exigeait `public.lrp_environment_guard`, que ni les migrations ni aucun outil ne créaient, et qui est absente de `lrp-test`. Résolution :
  - **schéma unique** pour les deux modes (`LRP_ENVIRONMENT_GUARD_DDL`) : singleton, `env_name` contrôlé, cohérence `supabase` / `ephemeral`, empreinte SHA-256 uniquement, `system_identifier` pour le mode éphémère, REVOKE et RLS ;
  - vérification de la **structure**, colonnes et contraintes, avant de faire confiance à une table existante ;
  - aucun mode n'accepte le marqueur de l'autre ;
  - initialisation `lrp-test` par `npm run test:pg:supabase:init-guard`, sous ces conditions : confirmation tapée égale à la référence, garde-fou strict complet, transaction sous verrou consultatif, idempotente, ne remplace jamais rien, avec un mode `--check` en lecture seule ;
  - ce n'est **pas** une migration (justification : `docs/security/LRP_TEST_GUARD_INITIALIZATION.md` §1) et le marqueur n'est jamais créé au démarrage.
- **Défaut trouvé par PG-GUARD.2** : la contrainte de cohérence laissait passer un marqueur éphémère sans empreinte, ou un marqueur Supabase sans référence, car un `CHECK` évalué à `NULL` est satisfait. Des `IS NOT NULL` explicites sont ajoutés.
- **Destination** : l'utilisateur doit maintenant être explicite, comme le port, en mode éphémère ou si `PGUSER` / `PGPORT` sont définis.

### 3.2 CI (`.github/workflows/ci-cd-staging.yml`)

Le job `lrp-test` comporte une nouvelle étape « Verify the lrp-test environment marker (read-only, never writes) », placée avant les tests. Voir le §4 pour l'architecture complète.

### 3.3 Références de dossier

- **Avant** : `TYPE-2026-TERRITOIRE-<100..998>`, soit 899 valeurs par type et territoire, une année figée, et aucune nouvelle tentative, donc une erreur 500 à la première collision (environ 4 % d'instabilité observée dans les tests).
- **Après** : `TYPE-<année UTC réelle>-TERRITOIRE-<6 caractères>`.
  - Le suffixe est tiré par `crypto.randomInt` dans un alphabet de 31 symboles sans ambiguïté (sans 0, O, 1, I ni L), soit environ 8,9 × 10⁸ valeurs par type, territoire et année.
  - Une violation de `cases_reference_key` (PostgreSQL `23505`, SQLite `UNIQUE constraint failed`) relance toute la transaction, au plus 5 fois, puis provoque un échec explicite **sans aucune écriture**.
- **Compatibilité** : les références existantes ne changent pas, aucun code n'analyse le format, aucune migration n'est nécessaire.

## 4. CI : architecture vérifiée (YAML analysé ; non exécutée sur GitHub)

| Job | Contenu |
|---|---|
| `verify-and-build` | `npm ci`, `npm run lint`, `npm test`, `npm run build`, vérification de l'image Docker |
| `pg-ephemeral-tests` | Service `postgres:18` créé par le job ; identifiants aléatoires et masqués ; rôle `lrp_ci_tests` non superutilisateur, propriétaire de la base ; mot de passe d'amorçage invalidé ; `test:pg:provision`, puis `test:pg` ; échec si `# skipped` est différent de 0 ; aucun secret ni URL Supabase |
| `pg-integration-tests` (`lrp-test`) | `TEST_DATABASE_URL` (secret), `EXPECTED_TEST_SUPABASE_REF=afugxnknltuphtmhpdwn`, `PROTECTED_SUPABASE_REFS`, TLS vérifié avec `SUPABASE_ROOT_CA` ; vérification du marqueur en lecture seule, puis `test:pg:supabase` (périmètre existant). Pas de conteneur éphémère |
| `migrate-and-deploy-staging` | `needs: [verify-and-build, pg-ephemeral-tests, pg-integration-tests]`, aucun contournement |

**Variables, vérifiées sans afficher aucune valeur** :
- le workflow référence `secrets.TEST_DATABASE_URL`, `secrets.SUPABASE_ROOT_CA`, `secrets.STAGING_MIGRATION_DATABASE_URL`, `secrets.NETLIFY_AUTH_TOKEN`, `secrets.NETLIFY_STAGING_SITE_ID`, `vars.PRODUCTION_SUPABASE_REF` et `vars.STAGING_APP_URL` ; `EXPECTED_TEST_SUPABASE_REF` et le staging de `PROTECTED_SUPABASE_REFS` y sont des littéraux ;
- `TEST_DATABASE_URL` du `.env` local : pooler Supabase `lrp-test`, port 5432 explicite, utilisateur explicite, aucun paramètre ; **accepté** par le garde-fou strict ;
- `DATABASE_URL` et `MIGRATION_DATABASE_URL` locales : un autre projet, sans collision ;
- `DATABASE_SSL_CA` n'est pas défini localement, ce qui explique les échecs TLS locaux passés vers `lrp-test` ;
- les secrets GitHub eux-mêmes ne sont pas lisibles d'ici.

## 5. Vérifications Git

| Contrôle | Résultat |
|---|---|
| Indexé | 0 fichier |
| Modifiés / non suivis | 33 / 48 (y compris ce rapport) |
| `git diff --check` | Propre (fichiers suivis) ; aucun espace en fin de ligne dans les fichiers non suivis |
| `.env` | Ignoré par `.gitignore`, non suivi, 0 ligne de diff (ni dans l'arbre, ni dans l'index) |
| Recherche de secrets (valeurs du `.env` local et motifs connus, sur les 80 fichiers à commiter ; ce rapport, ajouté ensuite, ne contient que des références publiques) | Aucun secret ajouté : les seules correspondances sont des références de projet publiques, le texte juridique par défaut, des placeholders, et des fixtures de test **déjà présentes dans `HEAD`** |

## 6. Risques restants (réellement non résolus)

| Risque | Nature |
|---|---|
| Marqueur `lrp-test` absent tant que l'initialisation n'est pas exécutée | Le job `pg-integration-tests` échouera en lecture seule et bloquera le déploiement, sans danger |
| `system_identifier` conservé par les copies **physiques** d'une instance | Limite inhérente, documentée (`POSTGRESQL_GUARD_FINAL_REVIEW.md` §4) |
| Tunnel volontaire vers une base vide créée et provisionnée par le développeur lui-même | Non détectable ; le mode local est une déclaration |
| Workflow jamais exécuté sur GitHub (`psql` présent sur le runner, image `postgres:18`, secrets) | À observer au premier push |
| Version PostgreSQL : 18 en CI éphémère, contre 17.12 sur `lrp-test` | `lrp-test` reste couvert par son propre job |

## 7. Actions humaines (uniquement celles qui l'exigent réellement)

1. **Autoriser l'initialisation du marqueur `lrp-test`**. C'est une écriture sur une base partagée, donc une validation humaine est requise. Commandes exactes et préconditions : `docs/security/LRP_TEST_GUARD_INITIALIZATION.md` §4. Cela demande le certificat racine Supabase (`DATABASE_SSL_CA_PATH`), absent du `.env` local.
2. **Autoriser le commit**, puis **le push** de `fix/security-audit-transactional-guards` (jamais vers `main`).
3. **Contrôler le premier passage CI** : `pg-ephemeral-tests` 24/24 et `# skipped 0`, aucune valeur masquée en clair, `pg-integration-tests` vert après l'initialisation.

## Verdict

```text
PRÊT POUR COMMIT
```
