# LOT 6 — Média : spécification

Code de référence : `server/routes.ts` (section 7, lignes ~2334–2382), `server/repository.ts` (`listMediaArticles`, `listMediaVideos`), `src/components/MediaHub.tsx`.

## 1. Ce qui existe déjà **[CODE]**

- `GET /media` : public, retourne `articles` + `videos`.
- `POST /media/articles` : réservé `admin`, création d'un article avec slug généré, audit (`MEDIA_ARTICLE_CREATED`).
- Table `media_articles` : `category` typée (`Actualités`, `Interviews`, `Cas concrets`, `Guides`, `Questions fréquentes`), `territory_focus`, `seo_keywords`.
- Table `media_videos` : `series`, `chapters_json`, `transcript`, `summary` — **alimentée uniquement par les données de démonstration (`server/db.ts`), aucune route ne permet d'en créer une**.
- `MediaHub.tsx` : consultation (lecture) des articles et vidéos.

## 2. Ce qui manque réellement

### 2.1 Vidéo
Aucune route de création/mise à jour de `media_videos`. **[DÉCISION MÉTIER REQUISE]** avant de la construire : où sont hébergés les fichiers vidéo eux-mêmes ? Le dépôt a déjà un pipeline de stockage chiffré pour les documents de dossier (`server/storage.ts`, S3 + enveloppe AES-256-GCM), mais il est conçu pour des pièces justificatives privées par dossier, pas pour un contenu média public volumineux. Réutiliser ce pipeline pour des vidéos publiques n'est pas justifié sans confirmation — un stockage/CDN média dédié (potentiellement un fournisseur externe) est une question ouverte, pas une implémentation à deviner. En attendant cette décision, la route de création peut être construite pour accepter une **URL de vidéo déjà hébergée** (ex. upload fait ailleurs, seul le lien + métadonnées est géré ici) sans introduire de nouveau pipeline de stockage.

### 2.2 Workflow éditorial
Il n'existe aujourd'hui aucun état (`brouillon` / `publié` / `archivé`) : un article créé via `POST /media/articles` est immédiatement public (`GET /media` ne filtre sur aucun statut). **[PROPOSITION TECHNIQUE]** Ajouter `media_articles.status` (`DRAFT` | `PUBLISHED` | `ARCHIVED`, défaut `DRAFT`) et filtrer `GET /media` sur `PUBLISHED` uniquement — changement additif, rétrocompatible (les lignes existantes sans la colonne sont à migrer en `PUBLISHED` pour ne pas faire disparaître le contenu déjà visible).

### 2.3 Modération
Aucune. Le seul rôle pouvant écrire est déjà `admin` (`requireRole('admin')`), donc le risque de contenu non maîtrisé est aujourd'hui nul par construction (pas de contribution tierce). **La modération ne devient nécessaire que si un rôle non-admin obtient un droit de contribution** — ce qui est précisément la question du §2.4.

### 2.4 Contributeurs
Aucune notion de contributeur/auteur distincte de l'admin qui publie. **[DÉCISION MÉTIER REQUISE]** : des facilitateurs ou des partenaires externes doivent-ils pouvoir proposer un article (en `DRAFT`) qu'un admin valide avant publication ? Si oui, c'est le même patron que la validation documentaire (`AI_PROPOSED` → `HUMAN_VALIDATED`) appliqué au contenu éditorial, et le statut du §2.2 suffit comme socle (`DRAFT` = proposé, `PUBLISHED` = validé par un admin). Si non, le statu quo (admin unique) reste en place et ce point est clos sans développement.

### 2.5 Gestion des droits (images/vidéos)
`image_url` est actuellement une chaîne codée en dur dans la route de création (`/src/assets/images/media_indivision_guide_*.jpg` par défaut, jamais fourni par l'appelant). **[PROPOSITION TECHNIQUE]** permettre de fournir une image (upload vers le stockage existant ou URL), avec une mention de droits/licence en métadonnée obligatoire avant publication — point de conformité simple à ajouter, sans dépendance externe.

### 2.6 Archivage
Couvert par le statut `ARCHIVED` du §2.2 (retrait de `GET /media` sans suppression des données).

## 3. Interactions avec les dossiers et l'Observatoire **[DÉDUIT]**

- Aucun lien aujourd'hui entre un article/vidéo média et un dossier (`cases`) — et il n'y a pas de besoin métier identifié dans le code pour en créer un : le média est un contenu public générique, pas lié à un dossier privé.
- Interaction avec l'Observatoire (LOT 7) : aucune aujourd'hui, et aucune n'est nécessaire — l'Observatoire agrège des statistiques de dossiers, pas de contenu éditorial. Si le produit souhaite un jour afficher "articles pertinents pour ce territoire" dans l'Observatoire, ce serait une nouvelle fonctionnalité d'affichage croisé (frontend), pas un besoin de modèle de données partagé.

## 4. Compléments à développer (ordre recommandé)

1. `media_articles.status` + filtrage (§2.2) — indépendant, sans dépendance externe, à faire en premier.
2. Décision contributeur (§2.4) ; si "oui", réutiliser le statut `DRAFT`/`PUBLISHED` du point 1.
3. Décision hébergement vidéo (§2.1) ; une fois tranchée, route de création acceptant une URL déjà hébergée.
4. Métadonnées de droits sur les images (§2.5).

## 5. Critères de clôture

- Cycle éditorial `DRAFT → PUBLISHED → ARCHIVED` fonctionnel et testé, sans régression sur `GET /media` existant.
- Décision contributeur actée (même si la décision est "non, admin seul").
- Décision hébergement vidéo actée avant toute route d'écriture vidéo.
- Aucune fuite de contenu non publié via `GET /media`.
