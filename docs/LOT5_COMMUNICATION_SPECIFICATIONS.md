# LOT 5 — Communication : spécification

**Constat de départ** : contrairement aux LOTS 3, 4, 6, 7, ce lot n'a quasiment aucune brique existante en dehors du mécanisme de message de dossier. Il faut le construire, pas le compléter. Ce document distingue strictement l'indispensable (ce dont LOT 3 a besoin pour fonctionner correctement) de ce qui peut attendre.

## 1. Ce qui existe déjà **[CODE]**

- `chatbot_messages` (table) + `POST /facilitation/messages` : message libre dans le fil d'un dossier, visible par le propriétaire et le facilitateur/admin autorisés.
- `POST /facilitation/send-reminder` : génère un message système (`sender_role='system'`, `is_reminder=1`) résumant les pièces manquantes — **mais c'est un message interne au dossier, pas une notification poussée** (pas d'email, pas de push, pas de badge "non lu" constaté dans le frontend).
- `consent_records` : consentement RGPD au traitement du dossier (`purpose`, `granted`, `policy_version`) — c'est un consentement de **traitement de données**, pas un consentement de **canal de communication** (email marketing, SMS...). Les deux ne doivent pas être confondus : réutiliser `consent_records` pour des préférences de canal nécessiterait une colonne de distinction (`purpose` le permet déjà en théorie, mais aucun code n'écrit aujourd'hui un `purpose` de type canal).

## 2. Ce qui n'existe pas **[CONSTAT]**

- Aucune table de préférences utilisateur par canal.
- Aucun envoi d'email réel (aucune dépendance SMTP/API email dans `package.json`).
- Aucun centre de notifications (liste "notifications non lues" côté `UserPortal`).
- Aucun état de livraison (envoyé / délivré / échoué / lu).
- Aucun mécanisme de reprise sur échec d'envoi.
- `transmissions.recipient_email` est stocké mais jamais utilisé pour envoyer quoi que ce soit — champ informatif seulement à ce jour.

## 3. Ce qui est indispensable (ne pas différer) **[DÉDUIT de LOT 3]**

LOT 3 dépend déjà, pour être complet, d'un canal minimal : prévenir l'utilisateur quand son dossier change d'état (relance pièce manquante, transmission effectuée, vente validée). **Le canal interne (in-app) suffit pour ce socle** — il existe presque déjà sous forme de `chatbot_messages` système.

**[PROPOSITION TECHNIQUE]** Minimum viable :
1. Généraliser le message système existant en un concept `notification` explicite :
   - Réutiliser `chatbot_messages` avec `sender_role='system'` comme table de stockage (déjà cohérente avec l'existant), **ou** créer `notifications` dédiée si on veut un état de lecture par notification indépendant du fil de discussion. **[DÉCISION MÉTIER REQUISE]** — cf. `PROJECT_OPEN_DECISIONS.md` : réutiliser `chatbot_messages` (minimise le risque de régression, cohérent avec l'historique déjà affiché) vs. créer `notifications` (sépare proprement "conversation" et "alerte système", mais duplique une partie du modèle).
2. Déclencher cette notification interne aux points déjà identifiés dans LOT 3 : changement de `transmissions.status`, résultat `SALE_PROOF_*`, rejet de transmission (`TRANSMISSION_BLOCKED_INCOMPLETE`).
3. Un indicateur "non lu" simple côté frontend (`UserPortal.tsx`), sans dépendance externe.

Ce socle ne nécessite **aucun fournisseur externe, aucune clé API, aucun accord commercial** — il peut être construit immédiatement.

## 4. Ce qui peut être ajouté ultérieurement **[DÉCISION MÉTIER REQUISE avant développement]**

- **Email transactionnel réel** (ex. confirmation de transmission envoyée au destinataire professionnel). Nécessite : un fournisseur SMTP/API (aucun n'est configuré dans `.env.example` aujourd'hui), une politique d'expéditeur/domaine, et une décision sur le contenu exact du mail (ce document ne rédige pas de modèle d'email, car cela engagerait une formulation juridique/commerciale qui n'est pas de mon ressort ici).
- **SMS** : nécessite un fournisseur + consentement explicite dédié (distinct du consentement de traitement RGPD actuel) — **[DÉCISION MÉTIER REQUISE]**.
- **Préférences utilisateur granulaires** (par type d'événement, par canal) : fonctionnalité confort, pas un blocant pour LOT 3.
- **Historique de notifications consultable** au-delà du fil de dossier courant.

## 5. Modèle de données proposé **[PROPOSITION TECHNIQUE — non créé, cf. `PROJECT_DATA_MODEL.md`]**

Si la décision du §3.1 est "table dédiée" :
- `notifications(id, user_id, case_id NULL, type, title, body, channel ('IN_APP' seul au départ), delivery_status ('DELIVERED' par défaut tant qu'il n'y a pas de canal externe), read_at NULL, created_at)`.
- `notification_preferences(user_id, event_type, channel, enabled)` — seulement nécessaire une fois qu'un deuxième canal existe ; inutile tant qu'il n'y a que l'in-app (un seul canal = pas de préférence à gérer).

Pas de `multi-tenancy` organisationnelle introduite : les préférences restent par `user_id`, cohérent avec le modèle actuel (`organizations` existe déjà pour les comptes professionnels, mais aucune notification de ce lot ne nécessite un ciblage par organisation à ce stade).

## 6. Consentement et droits **[CODE existant à respecter]**

Toute notification par canal externe (email, SMS) devra vérifier un consentement actif équivalent à `consent_records`, et respecter le droit à l'erasure RGPD déjà implémenté (`handleRgpdErasure`) : un utilisateur anonymisé ne doit plus recevoir de notification externe. Ce point est un **prérequis de sécurité/conformité**, pas une option.

## 7. Traçabilité **[DÉDUIT du patron LOT S5]**

Toute notification envoyée doit être journalée dans `audit_logs` (action `NOTIFICATION_SENT` ou équivalent), suivant le même patron fail-closed que les autres mutations critiques déjà en place — pas un nouveau patron à inventer.

## 8. Compléments à développer (ordre recommandé)

1. Décider table dédiée vs. extension de `chatbot_messages` (§3.1).
2. Implémenter les déclencheurs internes liés à LOT 3 (§3.2) — c'est le seul élément bloquant pour que LOT 3 soit pleinement utile en usage réel.
3. Indicateur non-lu frontend (§3.3).
4. Email/SMS externes **seulement après** décision produit + fournisseur choisi (§4) — ne pas anticiper de code pour un fournisseur non confirmé.

## 9. Critères de clôture

- Notification interne déclenchée à chaque transition de transmission pertinente (testé).
- Aucune notification externe simulée ou codée en dur sans fournisseur réellement configuré.
- Respect de l'anonymisation RGPD (un compte supprimé/anonymisé ne reçoit plus rien).
- Traçabilité en audit log de chaque envoi.
