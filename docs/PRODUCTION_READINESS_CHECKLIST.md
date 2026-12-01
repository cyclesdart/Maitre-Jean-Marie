# Checklist de préparation à la production

**Date** : 2026-11-25. **Base** : commit `1615ca9`.

**Ce que ce document n'est pas** : une autorisation de mise en production. Aucune action de cette liste n'a été exécutée en production, et aucune ne doit l'être sans une nouvelle validation explicite.

**Statuts** :
- **Prêt** : présent dans le code et testé ;
- **Partiel** : existe, avec une étape restante ;
- **À faire** : rien n'existe encore ;
- **Décision** : relève d'un choix humain (produit, juridique, institutionnel ou financier).

**Règles non négociables** :
- **aucune donnée foncière réelle** avant validation juridique et RGPD ;
- le **Certificat de Titrement** (non développé) ne pourra jamais être présenté comme un titre de propriété ni comme une décision juridique ;
- aucune décision juridique, foncière ou financière n'est automatisée.

---

## 1. Environnement de production

| Point | Statut | Détail |
|---|---|---|
| Démarrage refusé si la configuration est faible | **Prêt** | `SESSION_SECRET` d'au moins 32 caractères et à entropie vérifiée ; `DATABASE_URL` PostgreSQL obligatoire (SQLite interdit) ; `STORAGE_BACKEND=s3` obligatoire ; authentification de démonstration et données de démonstration bloquées (`server/config.ts`, `server/db.ts`) |
| Cible d'exécution | **Décision** | Le dépôt contient un `Dockerfile` (Cloud Run) **et** `netlify.toml` avec `netlify/functions/api.ts`. Il faut choisir et documenter la cible de production unique |
| Projet Supabase de production | **Prêt** | `viubgqcafpvmbkxprcxv` (`lrp-production`) est la production depuis le 2026-12-01 ; il n'y a plus de staging. Référence en dur dans `KNOWN_PRODUCTION_SUPABASE_REF` (protégée contre les tests destructifs) ; `APP_ENV=production` et `PRODUCTION_SUPABASE_REF=viubgqcafpvmbkxprcxv` à définir sur Netlify et dans le worker. Voir `docs/ENVIRONNEMENTS.md` |
| Job de déploiement de production | **Prêt, jamais exécuté** | `migrate-and-deploy-production` : manuel (`workflow_dispatch`, `run_production_deploy=true`), `main` uniquement, environnement GitHub `production`. Secrets et variables à créer : voir `docs/ENVIRONNEMENTS.md` |

## 2. Secrets et variables d'environnement

| Point | Statut | Détail |
|---|---|---|
| Aucun secret dans Git | **Prêt** | Vérifié : `.env` ignoré, `.env.example` sans valeurs réelles, `.env.test` vide, recherche sur le commit `1615ca9` négative |
| Rédaction des secrets dans les journaux | **Prêt** | `redactStorageErrorMessage` (URL de base, clés S3, `SESSION_SECRET`, clé maître, clé Gemini) |
| Inventaire des secrets de production | **À faire** | `SESSION_SECRET`, `DATABASE_URL`, `MIGRATION_DATABASE_URL`, `DATABASE_SSL_CA`, `DOC_ENCRYPTION_KEY_ID`, `DOC_ENCRYPTION_MASTER_KEY` (et `DOC_ENCRYPTION_PREVIOUS_KEYS` pour la rotation), `S3_*`, `CLAMAV_*`, `GEMINI_API_KEY`, `RGPD_LEGAL_HOLD_*`. Les stocker dans un gestionnaire de secrets, sans copie locale |
| Rotation | **Partiel** | Rotation de la clé de chiffrement des documents prévue (anneau de clés) ; rotation de `SESSION_SECRET` sans période de grâce, ce qui invalide toutes les sessions (à planifier) |

## 3. PostgreSQL et migrations

| Point | Statut | Détail |
|---|---|---|
| Migrations 001 à 011 | **Prêt** | Montée, descente et remontée validées sur PostgreSQL 18 éphémère et sur `lrp-test` (PostgreSQL 17.12) ; RLS et REVOKE sur toutes les tables |
| Garde-fou de migration | **Prêt** | `migrate:down` interdit sur la base de production (quel que soit `APP_ENV`) ; la base de production n'accepte une migration qu'avec `APP_ENV=production` ; staging exige un projet distinct (`STAGING_SUPABASE_REF`), aucun n'existe ; référence de projet exigée |
| TLS vérifié | **Prêt** | `DATABASE_SSL=true`, `DATABASE_SSL_REJECT_UNAUTHORIZED=true`, CA Supabase |
| Rôle applicatif de production | **À faire** | Vérifier les privilèges effectifs (propriétaire des tables, `BYPASSRLS`). Non vérifiable sans accès à la production |
| Répétition avant production | **À décider** | Il n'y a plus de staging : une répétition de migration se fait sur `lrp-test` (`npm run test:pg:supabase`) ou sur une base éphémère, jamais sur la production |

## 4. Sauvegardes et restauration

| Point | Statut | Détail |
|---|---|---|
| Sauvegardes PostgreSQL | **À faire** | Rien dans le dépôt. Activer la restauration à un instant donné (PITR) du fournisseur et définir la fréquence et la durée de rétention. **Service payant : décision** |
| Sauvegarde du stockage objet | **À faire** | Versionnage ou réplication du bucket |
| Test de restauration | **À faire** | Restauration complète sur un environnement isolé, puis vérification par `verifyDatabaseSchemaReady` et un échantillonnage. Ne jamais restaurer sur une base partagée sans validation |
| Clés de chiffrement | **À faire** | Séquestre de `DOC_ENCRYPTION_MASTER_KEY` (et des clés précédentes) : sans elles, les documents sauvegardés sont illisibles |

## 5. Stockage Scaleway

| Point | Statut | Détail |
|---|---|---|
| Compatibilité S3 | **Prêt** | `@aws-sdk/client-s3`, avec `S3_ENDPOINT` et `S3_FORCE_PATH_STYLE` configurables : Scaleway Object Storage utilisable sans modification de code |
| Chiffrement côté application | **Prêt** | Enveloppe AES-256-GCM (`server/cryptoEnvelope.ts`) |
| Outbox de suppression | **Prêt** | Reprise, backoff, verrous, protection des objets référencés (testé) |
| Bucket de production | **Décision** | Création, région, politique d'accès privée, cycle de vie. **Service payant** |
| Test S3 réel | **À faire** | `npm run test:s3` sur un bucket de test dédié |

## 6. Antivirus ClamAV

| Point | Statut | Détail |
|---|---|---|
| Analyse en échec fermé avant stockage et IA | **Prêt** | Dépôt refusé (503) si l'antivirus est indisponible |
| Connexion | **Prêt** | TCP ou socket, TLS et mTLS (`CLAMAV_TLS*`), délai d'expiration |
| Service ClamAV de production | **À faire** | Hébergement, mise à jour des signatures (freshclam), supervision |
| Test réel | **À faire** | `npm run test:clamav` contre le service cible |

## 7. Authentification et RBAC

| Point | Statut | Détail |
|---|---|---|
| Sessions et mots de passe | **Prêt** | Argon2id, HMAC-SHA256, `token_version`, verrouillage atomique |
| RBAC et contrôle d'accès aux dossiers | **Prêt** | `authorizeCaseAccess` sur toutes les routes liées à un dossier |
| Réinitialisation du mot de passe | **Décision** | Absente (N3) |
| Énumération de comptes, jeton en `localStorage` | **Décision** | Risques faibles documentés (audit global §17) |
| Comptes administrateurs de production | **À faire** | Création nominative, sans compte de démonstration (bloqué par le code) |

## 8. Sécurité des API

| Point | Statut | Détail |
|---|---|---|
| Limitation de débit, quotas IA, CSP, limite de corps | **Prêt** | `rateLimit` distribué, `helmet` (CSP stricte en production), `express.json` limité à 2 Mo |
| Audit des 60 routes | **Prêt** | `FINAL_GLOBAL_AUDIT_REPORT.md` §6 |
| Test d'intrusion externe | **À faire** | Avant ouverture publique |

## 9. Observabilité et alertes

| Point | Statut | Détail |
|---|---|---|
| Sonde de santé | **Prêt** | `GET /api/v1/health` (base, stockage, ClamAV) |
| Journaux structurés et collecte | **À faire** | Aucun outil de collecte intégré |
| Alertes | **À faire** | Disponibilité, erreurs 5xx, échecs d'audit critique (`AUDIT_LOG_FAILURE`), outbox bloquée en `FAILED`, antivirus indisponible, quotas IA |
| Statut des intégrations | **Prêt** | `GET /api/v1/integrations/status` (admin) |

## 10. RGPD, conservation et suppression

| Point | Statut | Détail |
|---|---|---|
| Export et effacement | **Partiel** | Fonctionnels, mais l'effacement n'est pas aligné sur le texte affiché à l'utilisateur (N1, D13) |
| Base légale et durée de conservation | **Décision** | N2 : validation juridique requise (5 ans par défaut, texte codé en dur) |
| Rétention des notifications | **Décision** | D14 |
| Données de tiers (héritiers) | **Décision** | Traitement à l'effacement à valider juridiquement |
| Registre des traitements et analyse d'impact | **À faire** | Hors code ; requis avant des données réelles |
| **Données réelles** | **Interdit** | Aucune donnée foncière réelle avant validation juridique et RGPD |

## 11. Procédures d'incident

| Point | Statut | Détail |
|---|---|---|
| Révocation d'urgence des sessions | **Prêt** | Incrément de `token_version` ou rotation de `SESSION_SECRET` |
| Désactivation de compte | **Prêt** | `POST /admin/users/:id/disable` |
| Coupure IA | **Prêt** | Retrait de `GEMINI_API_KEY`, qui bascule sur le repli local |
| Runbook écrit (fuite de données, compromission de clé, indisponibilité du stockage ou de l'antivirus) | **À faire** | Avec les contacts, les délais de notification CNIL (72 h) et la communication |

## 12. Tests de charge

| Point | Statut | Détail |
|---|---|---|
| Charge et concurrence applicative | **À faire** | Cibles : création de dossiers, dépôts, transitions de transmission, Observatoire, RAG. Environnement isolé uniquement |
| Pool PostgreSQL | **Partiel** | `PG_POOL_MAX` et délais configurables ; dimensionnement selon le mode du pooler (session ou transaction) |

## 13. Tests de restauration

| Point | Statut | Détail |
|---|---|---|
| Restauration de base et de documents chiffrés | **À faire** | Exercice documenté, avec la durée mesurée (RTO / RPO) |

## 14. Validation institutionnelle et juridique

| Point | Statut | Détail |
|---|---|---|
| Décisions RGPD (N1, N2, D13, D14) | **Décision** | Bloquantes avant des données réelles |
| Observatoire public (D8, D16) | **Décision** | Bloquantes avant ouverture publique |
| Certificat de Titrement | **Décision** | Non développé ; formulation à valider ; jamais un titre de propriété |
| Partenaires institutionnels (D11) | **Décision** | Aucune intégration réelle sans accord |
| Conditions générales et mentions légales | **À faire** | Rédaction juridique |

## 15. Ordre de passage proposé (rien n'est déclenché)

1. Décisions humaines bloquantes (§10, §14).
2. Choix de la cible d'exécution, du projet Supabase de production, et du bucket et des sauvegardes (services payants).
3. Fusion autorisée vers `main`, puis déploiement **staging** par le workflow existant, puis recette.
4. Observabilité, runbook, tests de charge et de restauration sur le staging.
5. Test d'intrusion.
6. Mise en production, sur nouvelle validation explicite.
