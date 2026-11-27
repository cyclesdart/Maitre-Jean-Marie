# Fiche pour le juriste : données traitées par Hermes et pseudonymisation

Hermes est l'agent administratif interne de la plateforme. Il **propose** (relance, signalement, alerte) ; un facilitateur approuve ou rejette chaque proposition. Il ne valide aucune pièce, ne change aucun statut de transmission et n'écrit aucun texte libre à un tiers : les relances sont des gabarits fixes remplis par le serveur.

Cette fiche décrit ce qui part vers des fournisseurs de modèles, sous quelle forme, ce que le worker peut lire, et ce qui reste à valider. Elle décrit l'état du code après la décision D17 (lecture minimale). Les points marqués **(à confirmer)** n'ont pas été vérifiés par l'équipe technique.

## 1. Architecture en une phrase

Un worker (conteneur Docker sur un VPS OVH, France) lit la base Supabase, interroge un modèle par appels d'outils, et écrit des propositions dans la base. Le VPS est partagé avec d'autres activités du fondateur (d'après lui).

## 2. Ce qui part vers un fournisseur de modèle

À chaque étape, le fournisseur reçoit : des consignes fixes en français, un résumé des outils disponibles, et les **résultats des outils** déjà exécutés, passés par la pseudonymisation.

| Outil | Données contenues |
|---|---|
| Vue d'ensemble du dossier | type de dossier, territoire (région, ex. Guadeloupe), étape, score de complétude, dossier bloqué oui/non ; pièces exigées (code, intitulé, obligatoire, statut) ; pièces déposées (référence `D1`, état de validation, statut antivirus, **type de pièce proposé par l'IA**) |
| Détail des pièces | idem + catégorie ; personnes sous forme de référence `P1` avec **intitulé de rôle saisi à la main** et identité vérifiée oui/non |
| Chronologie | dates et nature d'événements (création, dépôt, validation, relance envoyée, transmission), références `D1`, statut de transmission |
| Suivi immobilier | références `B1` (bien), `C1` (condition), `M1` (jalon) ; types, statuts, dates d'échéance, de validité et de réalisation, jours de retard |

**Jamais envoyé, par construction** : noms et prénoms, e-mails, téléphones, adresses, texte OCR des pièces, messages des héritiers, noms de fichiers, destinataires des transmissions, notes libres du facilitateur, références cadastrales, libellés des biens, IBAN. Aucun outil ne les expose, et depuis D17 le worker ne peut plus les lire (section 4).

**Deux champs de texte libre restent possibles** : le *type de pièce proposé par l'IA* (produit par l'analyse documentaire) et l'*intitulé de rôle* d'une personne (saisi par un humain). Ils peuvent contenir, par erreur, une donnée personnelle ; seule la pseudonymisation automatique les protège.

**Réponse du modèle** : uniquement des appels d'outils à paramètres fermés (codes, références, listes de valeurs). Le serveur refuse toute entrée qui ne correspond pas à l'état réel du dossier. Aucun texte libre du modèle n'est enregistré ni envoyé.

## 3. Pseudonymisation

Appliquée aux résultats d'outils **avant tout envoi réseau** (`server/hermes/llm/pseudonymize.ts`). Elle remplace par des jetons (`[PERSONNE_1]`, `[EMAIL_1]`…), identiques pour une même valeur dans un même appel, et ne conserve aucune table de correspondance.

Motifs reconnus : IBAN, numéro de sécurité sociale, e-mail, téléphone (français et international), adresses (numéro + type de voie + libellé ; code postal + commune), noms précédés d'une civilité (M., Mme, Mlle, Monsieur, Madame, Maître, Me, Dr), noms de la forme `NOM Prénom`.

**Limites connues** (ce sont des expressions régulières, pas une garantie) : noms sans civilité en minuscules ou casse mixte, forme `Prénom NOM`, noms étrangers ou composés atypiques, adresses de forme inhabituelle, toute donnée dans un texte libre. De plus, la **combinaison** territoire + dates + types de pièces peut rendre un dossier réidentifiable indirectement : il s'agit d'une pseudonymisation et non d'une anonymisation ; ces données restent des données personnelles au sens du RGPD.

Contrôles en place : un test échoue si un nom de démonstration sort d'un outil ; l'évaluation automatique bloque toute requête sortante contenant un nom de test.

## 4. Ce que le worker peut lire (décision D17)

Le rôle PostgreSQL du worker n'a de droit de lecture que sur des **colonnes** précises, et aucun sur la table des utilisateurs. Liste exhaustive : dossier (type, territoire, étape, score, exceptions, blocage, présence d'un bien, dates) ; pièces exigées (code, intitulé, catégorie, obligatoire, statut) ; documents (références, états, dates, **sans nom de fichier ni chemin**) ; analyses (type proposé et drapeau d'injection, **sans texte OCR, résumé ni personnes extraites**) ; personnes (rôle, identité vérifiée, **sans nom**) ; biens (identifiant seulement) ; relances (existence et date, **sans corps de message**) ; transmissions (statut et date, **sans destinataire**) ; suivi immobilier (dates et statuts).
Il peut écrire uniquement dans la file de propositions, ses verrous et le journal d'audit.

## 5. Ce qui est conservé côté plateforme

- Propositions : type, identifiants et codes, fournisseur utilisé, nombre de jetons. Aucun texte libre.
- Journal d'audit : outil appelé, fournisseur, messages de refus produits par le serveur (références et valeurs de listes fermées).
- **Les requêtes envoyées aux modèles et leurs réponses brutes ne sont pas stockées.**
- Durée de conservation du journal d'audit : non définie pour Hermes **(à décider)**.

## 6. Fournisseurs

| Fournisseur | Nature | Point d'attention |
|---|---|---|
| **DeepSeek** (`api.deepseek.com`) | éditeur chinois, **seul fournisseur actif en production** d'après le fondateur | transfert hors Union européenne ; hébergement et conservation selon ses conditions **(à confirmer)** |
| **Mistral** (`api.mistral.ai`) | éditeur français | prévu en secours ; **non activé et non testé** ; hébergement dans l'Union **(à confirmer)** |
| **FreeLLMAPI** | passerelle auto-hébergée sur le VPS | **n'est pas un modèle local** : elle relaie vers une trentaine de fournisseurs cloud externes à offre gratuite (Gemini, OpenRouter, Groq, Cerebras, NVIDIA, HuggingFace, Cloudflare, etc.), choisis par son routeur. La destination réelle d'une requête n'est pas maîtrisée. **Non activé.** |

Ordre de bascule prévu : DeepSeek, puis Mistral, puis FreeLLMAPI. En cas d'échec technique d'un fournisseur, la requête (déjà pseudonymisée) est renvoyée au suivant.

## 7. Décisions demandées

1. La pseudonymisation décrite en section 3 est-elle suffisante, ou faut-il la renforcer (liste de noms du dossier, filtrage des deux champs de texte libre, suppression de ces champs) ?
2. Le recours à DeepSeek (transfert hors UE) est-il acceptable, avec quelles garanties ? Faut-il le retirer du premier rang au profit de Mistral ?
3. FreeLLMAPI : interdit, autorisé sous conditions, ou autorisé seulement pour des données sans lien avec un dossier ?
4. Mistral : contrat de sous-traitance et lieu d'hébergement à vérifier avant activation.
5. Registre des traitements, information des personnes concernées, nécessité d'une analyse d'impact (AIPD).
6. Durée de conservation du journal d'audit de Hermes.
7. Relecture des textes métier validés par le fondateur et marqués `TODO(juriste)` dans le code : motifs de blocage (`server/hermes/skills/succession/blocker.ts`), consignes de domaine (`server/hermes/skills/succession/instructions.ts`, `server/hermes/skills/immobilier/instructions.ts`), liste des diagnostics à adapter aux DOM-TOM (`server/saleTracking.ts`), périmètre de pseudonymisation (`server/hermes/llm/pseudonymize.ts`).
