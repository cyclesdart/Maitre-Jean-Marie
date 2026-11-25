# LOT 6 — Rapport d'implémentation : finalisation du module Média / Éditorial

**Dépôt** : `cyclesdart/Maitre-Jean-Marie` · **Branche** : `fix/security-audit-transactional-guards`
**Commits créés par cette mission** : aucun — tout est laissé non commité, conformément à la consigne « ne pas créer de commit sans instruction explicite ».
**Déploiement / fusion** : aucun.

---

## 1. État initial réel

Confirmé par relecture complète de `server/routes.ts` (section média), `server/repository.ts`, `src/components/AdminConsole.tsx`/`MediaHub.tsx` et la migration 001, avant toute modification :

- `GET /media` (public) retournait **tout** le contenu de `media_articles`/`media_videos` sans aucun filtre de statut — un contenu créé via `POST /media/articles` était instantanément public.
- `POST /media/articles` (admin) était la **seule** route d'écriture média qui existait. Aucune route de création/modification/suppression de vidéo n'existait — la table `media_videos` n'était alimentée que par les données de démonstration.
- Aucune colonne de statut éditorial, aucune distinction source/auteur/crédit/licence, aucun historique de décisions éditoriales.
- `authorUserId` n'existait pas : rien n'identifiait qui avait créé un article.

## 2. Matrice des écarts

| Fonction | Existant | Conforme | Manquant | Action |
|---|---|---|---|---|
| Articles (lecture) | `GET /media` | Oui | Filtrage par statut | **Ajouté** |
| Création (article) | `POST /media/articles`, publication immédiate | Partiel | Démarrage en brouillon, auteur serveur | **Corrigé** |
| Modification | Absente | — | Oui | **Ajoutée**, bloquée hors `BROUILLON`/`EN_REVUE` |
| Suppression | Absente | — | Oui | **Ajoutée**, uniquement si `BROUILLON` |
| Brouillon | Absent | — | Oui | **Implémenté** (`BROUILLON`) |
| Validation éditoriale | Absente | — | Oui | **Implémentée** (`VALIDÉ`, horodaté, acteur conservé) |
| Publication | Confondue avec la création | Non conforme | Transition serveur distincte | **Corrigée** |
| Dépublication | Absente | — | Oui | **Implémentée** (`ARCHIVÉ`) |
| Images | `image_url` codé en dur | Partiel | — | Inchangé (hors périmètre : aucune décision d'hébergement d'image n'était demandée) |
| Vidéos | Table seule, seed uniquement | Non conforme | Write path complet | **Implémenté** |
| Métadonnées | Partielles (articles) | Partiel | Champs manquants | **Complétées** |
| Provenance | Absente | — | Oui | **Implémentée** (`sourceNote`, distinct) |
| Droits | Absents | — | Oui | **Implémentés** (`credit`, `licenseNote`, distincts) |
| Modération | Absente | — | Sans objet (admin seul) | **Confirmé sans objet**, non construit |
| Historique | Absent | — | Oui | **Implémenté** (`media_editorial_history`) |
| Permissions | `requireRole('admin')` sur la seule route existante | Conforme mais incomplet | Étendre à toutes les nouvelles routes | **Fait**, aucune route d'écriture sans `requireRole('admin')` |
| RLS | Non applicable (pas de nouvelle table avant 011) | — | RLS sur `media_editorial_history` | **Appliqué** |

Le CRUD article existant (`POST /media/articles`, `GET /media`) n'a pas été reconstruit : son contrat d'entrée (champs du corps de requête) est resté identique, seul son comportement interne (statut initial, atomicité avec l'audit) a été corrigé.

## 3. Fonctionnalités déjà présentes (conservées)

- `GET /media` — conserve exactement le même contrat de réponse (`{ articles, videos }`), seul le contenu renvoyé change (filtré).
- `listMediaArticles()`/`listMediaVideos()` (`server/repository.ts`) — conservées comme la lecture publique, désormais filtrées.
- Catégories d'article (`Actualités`, `Interviews`, etc.), `territory_focus`, `seo_keywords` — inchangés.
- `MediaHub.tsx` — non modifié : il continue de consommer `GET /media` exactement comme avant.

## 4. Fonctionnalités ajoutées

1. **Workflow éditorial fermé à 5 états** (`BROUILLON → EN_REVUE → VALIDÉ → PUBLIÉ → ARCHIVÉ`), jamais un champ libre — `canTransitionMediaStatus()` (`src/shared/workflow.ts`), même discipline que `canTransitionTransmissionStatus` (LOT 3).
2. **Write path vidéo complet** : création, modification de métadonnées, association/désassociation à un article, transition de statut, suppression (si brouillon) — absent avant cette mission.
3. **Provenance et droits distincts** : `sourceNote` (source), `authorUserId` (auteur, toujours dérivé du serveur), `credit` (crédit), `licenseNote` (licence), `validatedBy`/`validatedAt` (qui a autorisé la publication) — quatre notions jamais fusionnées, conformément à la consigne.
4. **Historique éditorial append-only** (`media_editorial_history`) — chaque tentative de transition, acceptée ou rejetée, avec acteur/motif/horodatage.
5. **Panneau d'administration** intégré à `AdminConsole.tsx` (onglet CMS existant, pas une interface parallèle) : liste des articles/vidéos avec statut, boutons de transition contextuels, suppression de brouillons.
6. **Correction de sécurité transactionnelle découverte en testant** : voir §9.

## 5. Workflow éditorial final

```
BROUILLON → EN_REVUE
EN_REVUE  → VALIDÉ | BROUILLON
VALIDÉ    → PUBLIÉ | BROUILLON
PUBLIÉ    → ARCHIVÉ | EN_REVUE
ARCHIVÉ   → (terminal)
```

- `PUBLIÉ` n'est atteignable que depuis `VALIDÉ` : impossible de publier un brouillon directement, y compris pour `admin`.
- Un contenu ne peut être modifié (`updateArticleMetadata`/`updateVideoMetadata`) que s'il est `BROUILLON` ou `EN_REVUE` — toute modification d'un contenu `VALIDÉ`/`PUBLIÉ`/`ARCHIVÉ` est refusée (409) tant qu'il n'a pas été explicitement repassé en revue. C'est l'interprétation technique choisie (et documentée comme telle, pas comme une règle légale) de « une modification importante d'un contenu publié doit respecter les règles de workflow ».
- Une requête de transition identique à l'état courant est un no-op sans effet de bord dupliqué (même discipline anti-rejeu que LOT 3).
- Suppression : uniquement si `BROUILLON` (rien n'a encore été revu/publié). Au-delà, seul l'archivage retire le contenu, en préservant l'historique.

## 6. Modèle de données

- `media_articles`/`media_videos` étendues (migration 011) : voir `PROJECT_DATA_MODEL.md` §1.6.
- **Contrainte technique rencontrée et résolue** : `published_at` est `NOT NULL` depuis la migration 001 (non modifiable rétroactivement sans réécriture de table). Plutôt que de l'altérer, `published_at` reçoit un horodatage de création **inerte** à la création (jamais exposé par l'API), et l'API ne restitue sa valeur que lorsque `status` vaut `PUBLIÉ` ou `ARCHIVÉ` (`ARCHIVÉ` n'étant atteignable que depuis `PUBLIÉ` dans la machine à états, donc toujours synonyme de « a déjà été publié »).
- **Nouvelle table** `media_editorial_history` — polymorphe (`content_type`/`content_id`), même convention que `audit_logs`, pas de FK composite car elle cible l'une ou l'autre des deux tables de contenu selon `content_type`.

## 7. Routes API

| Route | Permission | Nouveauté |
|---|---|---|
| `GET /api/v1/media` | public | Comportement changé (filtré `PUBLIÉ`), contrat inchangé |
| `GET /api/v1/admin/media/articles` | admin | Nouvelle |
| `POST /api/v1/media/articles` | admin | Comportement changé (démarre en `BROUILLON`) |
| `PATCH /api/v1/admin/media/articles/:id` | admin | Nouvelle |
| `PATCH /api/v1/admin/media/articles/:id/status` | admin | Nouvelle |
| `DELETE /api/v1/admin/media/articles/:id` | admin | Nouvelle |
| `GET /api/v1/admin/media/articles/:id/history` | admin | Nouvelle |
| `GET /api/v1/admin/media/videos` | admin | Nouvelle |
| `POST /api/v1/media/videos` | admin | Nouvelle — write path vidéo |
| `PATCH /api/v1/admin/media/videos/:id` | admin | Nouvelle |
| `PATCH /api/v1/admin/media/videos/:id/status` | admin | Nouvelle |
| `DELETE /api/v1/admin/media/videos/:id` | admin | Nouvelle |
| `GET /api/v1/admin/media/videos/:id/history` | admin | Nouvelle |

Aucune route n'accepte `authorId`/`validatedBy`/`status` du corps de requête pour les routes de modification de métadonnées (explicitement rejetés ou ignorés) — vérifié par test.

## 8. Frontend

`src/components/AdminConsole.tsx` (onglet CMS existant, étendu — pas de nouvelle interface) :
- Formulaire de création d'article : inchangé dans ses champs, le bouton devient « Créer le brouillon ».
- Nouvelle liste « Articles — workflow éditorial » : statut, boutons de transition contextuels (calculés depuis `canTransitionMediaStatus`), suppression si brouillon.
- Nouveau formulaire « Nouvelle vidéo (lien déjà hébergé) » + liste « Vidéos — workflow éditorial », même logique.
- Tous les appels critiques (transition, suppression) sont des appels serveur authentifiés — rien n'est simulé côté client.

`MediaHub.tsx` et `App.tsx` : non modifiés dans leur logique ; `App.tsx` continue de charger `GET /media` au montage et de le rafraîchir via `onMediaUpdated` après une transition qui affecte la visibilité publique.

## 9. Gestion des médias / Provenance / Droits

Voir §4.3. Point vérifié par test : `authorId`/`validatedBy` envoyés par le client sont ignorés — l'auteur est toujours `req.user!.id`, le validateur toujours `req.user!.fullName` au moment de la transition `VALIDÉ`.

## 10. Gestion vidéo

Write path complet implémenté pour le cas `EXTERNAL_URL` (lien déjà hébergé) — voir §2.1 de `LOT6_MEDIA_SPECIFICATIONS.md`. Aucun fournisseur de stockage vidéo interne n'a été choisi ni inventé (D7 reste ouverte) ; l'abstraction (`source_type`, `storage_backend`/`storage_key` prêts mais inutilisés) permet de l'ajouter sans migration supplémentaire.

## 11. Sécurité / RLS

- **Correction découverte en testant (régression évitée de justesse)** : la première implémentation appelait `createArticle()`/`transitionArticleStatus()`/etc. et `writeAuditLog()` comme deux opérations indépendantes. Le test préexistant `SEC-S5.2` (`tests/security.test.ts`) — qui utilise justement `POST /media/articles` comme exemple de mutation critique devant rester atomique avec son audit log — a immédiatement révélé que cela cassait l'atomicité fail-closed héritée de LOT S5 : un échec d'audit log laissait l'article déjà committé en base. **Corrigé** : chaque route mutante ouvre désormais sa propre transaction englobant à la fois la mutation (`createArticle`/`updateArticleMetadata`/`transitionArticleStatus`/`deleteArticle` et leurs équivalents vidéo, tous acceptant maintenant un `client?: DbClient` optionnel) et l'écriture d'audit log, de sorte qu'un échec de l'une annule l'autre.
- RLS activé immédiatement sur `media_editorial_history` (migration 011), cohérent avec les 38 autres tables.
- Isolation vérifiée par test : un contenu `BROUILLON`/`EN_REVUE`/`VALIDÉ` n'apparaît jamais dans `GET /media`, quel que soit son id ; aucune route publique ne permet de lire un contenu non publié par son id (il n'existe pas de `GET /media/articles/:id` public).
- IDOR/permissions : toutes les routes `/admin/media/*` testées refusées pour un rôle non-admin (403), et non authentifié (401).

## 12. Tests

### 12.1 `tests/media-workflow.test.ts` (17 tests, isolé)
```
# pass 17
# fail 0
```
Couvre : préservation de la visibilité publique après le backfill, permissions de création, démarrage en `BROUILLON`, rejet des champs `authorId`/`validatedBy` du client, parcours complet `BROUILLON→EN_REVUE→VALIDÉ→PUBLIÉ`, blocage d'édition directe d'un contenu publié, dépublication + caractère terminal de `ARCHIVÉ`, historique éditorial complet (accepté et rejeté), règles de suppression, permissions (IDOR) sur articles et vidéos, création/association/désassociation/publication/retrait vidéo, rejet d'association à un article inexistant, concurrence (deux validations identiques simultanées), accès non authentifié.

### 12.2 Suite complète (`npm test`)
```
# tests 118
# pass 104
# fail 14
```
Les 14 échecs sont **identiques, avant et après cette mission** — mêmes causes déjà documentées dans les rapports LOT 3/4/5 (certificat Supabase réel absent de ce sandbox ; un test pré-existant dépendant de l'ordre d'exécution de variables d'environnement). **Aucune régression des LOT 3, 4 et 5** : `tests/transmission-history.test.ts` (11), `tests/notifications.test.ts` (12), `tests/gemini.test.ts` (19) et `tests/document-reconciliation.test.ts` (10) restent entièrement verts.

## 13. Résultat lint/build

```
npm run lint   → tsc --noEmit : 0 erreur
npm run build  → succès (vite build + esbuild server bundle)
```

## 14. Régressions éventuelles

Une régression a été **introduite puis corrigée dans la même mission**, avant d'être livrée : voir §11. Le test préexistant `SEC-S5.2` qui l'a révélée reste vert après correction. Aucune autre régression détectée.

## 15. Décisions métier restantes

Voir `docs/PROJECT_OPEN_DECISIONS.md`. Pour ce lot :
- **D6** (mise à jour, non résolue) : ouverture de la contribution à un rôle non-admin.
- **D7** (mise à jour, non résolue) : fournisseur d'hébergement vidéo interne.

## 16. Statut réel du LOT 6

**Complet** au regard des manques identifiés par le cadrage : workflow éditorial réellement appliqué côté serveur, transitions contrôlées et testées, publication non contournable (jamais un simple champ), médias et vidéos gérés avec write path complet, contenus non publiés protégés (vérifié par test), provenance/crédits/droits distingués, permissions testées, tests vidéo/workflow/IDOR/concurrence tous présents, lint/build propres, aucune décision métier (D6/D7) prise arbitrairement, aucune régression LOT 3/4/5.

## 17. Prérequis du LOT 7

Aucun prérequis technique : LOT 7 (Observatoire) est indépendant du travail réalisé ici. Son propre point bloquant déjà identifié (D8 : `GET /analytics/observatoire` public ou restreint) reste à trancher par le produit avant toute extension de ce lot, comme déjà noté dans `PROJECT_DEPENDENCY_AND_EXECUTION_PLAN.md`.
