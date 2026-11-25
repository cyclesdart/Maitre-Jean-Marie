# LOT 6 — Média : spécification

Code de référence : `server/routes.ts` (section 7, lignes ~2334–2382), `server/repository.ts` (`listMediaArticles`, `listMediaVideos`), `src/components/MediaHub.tsx`.

## 1. Ce qui existe déjà **[CODE]**

- `GET /media` : public, retourne `articles` + `videos`.
- `POST /media/articles` : réservé `admin`, création d'un article avec slug généré, audit (`MEDIA_ARTICLE_CREATED`).
- Table `media_articles` : `category` typée (`Actualités`, `Interviews`, `Cas concrets`, `Guides`, `Questions fréquentes`), `territory_focus`, `seo_keywords`.
- Table `media_videos` : `series`, `chapters_json`, `transcript`, `summary` — **alimentée uniquement par les données de démonstration (`server/db.ts`), aucune route ne permet d'en créer une**.
- `MediaHub.tsx` : consultation (lecture) des articles et vidéos.

## 2. Ce qui a été complété par la mission d'implémentation LOT 6

Voir `LOT6_IMPLEMENTATION_REPORT.md` pour le détail complet. Résumé :

### 2.1 Vidéo **[IMPLÉMENTÉ — write path, hébergement non tranché]**
`createVideo()`/`updateVideoMetadata()`/`transitionVideoStatus()`/`deleteVideo()` (`server/mediaWorkflow.ts`), routes `POST /media/videos`, `PATCH /admin/media/videos/:id`, `PATCH /admin/media/videos/:id/status`, `DELETE /admin/media/videos/:id`. **La décision d'hébergement (D7) n'a pas été prise** : seule l'abstraction `source_type` (`EXTERNAL_URL`\|`INTERNAL_STORAGE`) est posée. Aujourd'hui, seule une URL déjà hébergée est acceptée (`videoUrl`) ; `storage_backend`/`storage_key` existent dans le schéma mais ne sont utilisés par aucun code — prêts pour un pipeline de stockage interne si/quand le produit en décide un, sans migration supplémentaire.

### 2.2 Workflow éditorial **[IMPLÉMENTÉ — 5 états, pas 3]**
Le cadrage d'implémentation a demandé explicitement 5 états (`BROUILLON`, `EN_REVUE`, `VALIDÉ`, `PUBLIÉ`, `ARCHIVÉ`) plutôt que les 3 initialement proposés ici (`DRAFT`/`PUBLISHED`/`ARCHIVED`) — utilisés tels quels (`canTransitionMediaStatus()`, `src/shared/workflow.ts`). `GET /media` filtre strictement `status = 'PUBLIÉ'`. Les lignes existantes ont été migrées en `PUBLIÉ` (migration 011, backfill), préservant leur visibilité publique à l'identique.

### 2.3 Modération **[NON CONSTRUIT — confirmé toujours sans objet]**
Confirmé pendant l'implémentation : la création reste `admin`-only (`requireRole('admin')`), donc aucun mécanisme de signalement/blocage par un tiers n'a de sens tant que D6 (contributeurs) n'est pas tranchée. Rien n'a été inventé ici, conformément à la consigne de ne pas créer un système arbitraire.

### 2.4 Contributeurs **[DÉCISION MÉTIER TOUJOURS OUVERTE — D6]**
Non tranchée par cette mission. Le socle technique (statuts `BROUILLON`/`EN_REVUE`) est déjà en place et suffirait si le produit décide d'ouvrir la contribution à un rôle non-admin — mais ce socle à lui seul **ne tranche pas** qui peut proposer du contenu : `requireRole('admin')` reste la seule porte d'entrée sur toutes les routes d'écriture.

### 2.5 Gestion des droits (images/vidéos) **[IMPLÉMENTÉ]**
`sourceNote` (provenance), `credit` (crédit), `licenseNote` (licence/droit d'usage) sont trois champs **distincts**, jamais fusionnés, sur `media_articles` et `media_videos`, remplis à la création/modification et restitués fidèlement. `authorUserId` est toujours dérivé de `req.user!.id` côté serveur, jamais accepté du client. **Aucune déclaration de droits n'est jamais présumée** : ces champs restent vides si non fournis, ils ne sont jamais générés automatiquement avec une valeur du type « libre de droits ».

### 2.6 Archivage **[IMPLÉMENTÉ]**
`PUBLIÉ → ARCHIVÉ` retire le contenu de `GET /media` sans supprimer la ligne ; `unpublished_at` horodate ce retrait. `ARCHIVÉ` est terminal (aucune transition sortante) — choix technique documenté, pas une règle légale.

## 3. Interactions avec les dossiers et l'Observatoire **[CONFIRMÉ, inchangé]**

Aucun lien construit entre un article/vidéo média et un dossier (`cases`), ni avec l'Observatoire (LOT 7) — confirmé toujours sans besoin identifié.

## 4. Règle de suppression — précision apportée par l'implémentation

Un contenu `BROUILLON` peut être supprimé définitivement (rien n'a encore été publié ou revu). Un contenu ayant atteint `EN_REVUE` ou au-delà ne peut plus être supprimé : il doit être archivé, pour que l'historique éditorial (`media_editorial_history`) et la traçabilité de ce qui a été publié/par qui restent intacts.

## 5. Critères de clôture

- ~~Cycle éditorial fonctionnel et testé, sans régression sur `GET /media` existant.~~ **Atteint** (5 états, `tests/media-workflow.test.ts`).
- Décision contributeur (D6) — **toujours ouverte**, non tranchée par cette mission.
- Décision hébergement vidéo (D7) — **toujours ouverte** ; l'abstraction technique est posée.
- ~~Aucune fuite de contenu non publié via `GET /media`.~~ **Vérifié par test.**
