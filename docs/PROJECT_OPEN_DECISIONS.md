# Registre des décisions ouvertes — LOTS 3 à 8

Un seul registre, pour éviter qu'une même décision soit dupliquée ou tranchée différemment dans deux documents. Chaque entrée renvoie au document source pour le détail complet.

| # | Décision à prendre | Lot | Qui doit trancher | Bloque quoi si non tranché | Document source |
|---|---|---|---|---|---|
| D1 | Formaliser l'accusé de réception (`REÇU`) par une simple déclaration (statu quo) ou exiger une pièce jointe, comme pour `VENTE RÉALISÉE` | LOT 3 | Produit | L'implémentation d'un accusé de réception renforcé | `LOT3_TRANSMISSION_SPECIFICATIONS.md` §6 |
| D2 | Stratégie de troncature de contenu pour les documents volumineux envoyés à Gemini (accepter la troncature actuelle ou prévoir un découpage multi-appels) | LOT 4 | Produit / Technique | Rien de bloquant aujourd'hui — impacte seulement la qualité d'extraction sur de très gros documents | `LOT4_AI_DOCUMENTARY_SPECIFICATIONS.md` §4 |
| D3 | Stocker les notifications internes dans `chatbot_messages` (réutilisation) ou dans une table `notifications` dédiée | LOT 5 | Technique (impact produit limité) | Le développement du socle notification (D3 doit être tranché en premier dans ce lot) | `LOT5_COMMUNICATION_SPECIFICATIONS.md` §3.1 |
| D4 | Fournisseur email transactionnel à utiliser (et accord/identifiants associés) | LOT 5 | Produit + accès externe | Tout envoi d'email réel (confirmation de transmission, etc.) | `LOT5_COMMUNICATION_SPECIFICATIONS.md` §4 |
| D5 | Fournisseur SMS à utiliser (et accord/identifiants associés) + consentement dédié distinct du consentement RGPD de traitement | LOT 5 | Produit + juridique + accès externe | Tout envoi de SMS | `LOT5_COMMUNICATION_SPECIFICATIONS.md` §4 |
| D6 | Autoriser ou non un contributeur non-admin à proposer un article média (en brouillon) | LOT 6 | Produit | La construction d'un workflow de modération (inutile si réponse "non") | `LOT6_MEDIA_SPECIFICATIONS.md` §2.4 |
| D7 | Où et comment héberger les fichiers vidéo média (pipeline documentaire existant détourné, CDN/hébergeur dédié, ou lien externe déjà hébergé ailleurs) | LOT 6 | Produit + technique | Toute route de création/mise à jour de vidéo | `LOT6_MEDIA_SPECIFICATIONS.md` §2.1 |
| D8 | `GET /analytics/observatoire` reste public ou devient restreint (admin/facilitator, ou double vue publique/détaillée) | LOT 7 | Produit + sécurité | Toute extension (filtres, export) — doit être tranché **avant** d'ajouter des filtres granulaires, car un filtre aggrave le risque de ré-identification sur un endpoint déjà public | `LOT7_OBSERVATORY_SPECIFICATIONS.md` §2.5 |
| D9 | Construire un historique de snapshots pour une vraie série temporelle de l'Observatoire, ou rester sur un instantané "aujourd'hui" | LOT 7 | Produit | La fonctionnalité d'évolution temporelle (pas bloquant pour le reste) | `LOT7_OBSERVATORY_SPECIFICATIONS.md` §2.2 |
| D10 | Ajouter une cartographie visuelle (nécessite potentiellement un fournisseur externe) ou rester sur une vue tabulaire par commune | LOT 7 | Produit | La fonctionnalité de cartographie uniquement | `LOT7_OBSERVATORY_SPECIFICATIONS.md` §2.3 |
| D11 | Pour chaque catégorie d'intégration listée (administrations, organismes fonciers, partenaires institutionnels, services documentaires, cartographie, notification, systèmes de gestion) : confirmer si le besoin est réel, avec quel partenaire précis et quels identifiants | LOT 8 | Produit + accès externe | Tout développement de connecteur réel | `LOT8_INTEGRATIONS_SPECIFICATIONS.md` §2, §6 |
| D12 | Réutiliser la table `tasks` (existante, non branchée) pour LOT 3 (plan de tâches de transmission) ou pour LOT 5 (rappels), afin d'éviter que deux lots lui donnent des sémantiques incompatibles | LOT 3 / LOT 5 | Technique (arbitrage produit si ambigu) | Toute utilisation de cette table | `PROJECT_DATA_MODEL.md` §3 |

## Règle de mise à jour

Toute nouvelle décision ouverte identifiée lors de l'implémentation future d'un lot doit être ajoutée ici avec son numéro, pas recréée dans un document séparé. Toute décision tranchée doit être retirée de ce tableau et consignée (avec la date et qui a tranché) dans le document du lot concerné, pour garder ce registre à jour et refléter uniquement ce qui reste réellement ouvert.
