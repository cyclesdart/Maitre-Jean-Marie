# Sauvegarde de la base Supabase vers OVH Object Storage

Sans le plan Pro de Supabase, il n'y a ni sauvegarde quotidienne ni restauration à un instant donné. `deploy/ovh/backup-database.sh` les remplace en partie : un `pg_dump` chaque nuit, **chiffré sur le VPS** puis envoyé dans `lrp-backup-documents/database-backups/`.

Ce que cela garantit, et ce que cela ne garantit pas :
- Perte maximale en cas de sinistre : **jusqu'à 24 heures de données** (pas de restauration à la minute).
- Seul le schéma `public` est sauvegardé. Les rôles (`lrp_app`, `hermes_worker`, `lrp_backup`) et leurs droits **ne sont pas** dans le dump : ils se recréent avec les fichiers SQL de `deploy/ovh/` et la procédure de la base.
- La base contient des données personnelles en clair. Le dump est donc chiffré (AES-256, phrase `DB_BACKUP_PASSPHRASE`) avant de quitter le VPS. **Conservez cette phrase hors du VPS** (gestionnaire de mots de passe) : sans elle, les sauvegardes sont illisibles.
- Même clé OVH que pour les documents : elle ne peut pas supprimer. Le script n'efface donc rien. La purge des vieilles sauvegardes se fait côté OVH (règle de cycle de vie sur le dossier `database-backups/`, si l'offre la propose) ou à la main. À décider avec le juriste (durée de conservation).
- Le chiffrement est AES-256-CBC avec une empreinte SHA-256 stockée à côté : toute altération est détectée à la vérification. L'immuabilité (aucun écrasement possible) empêche de remplacer une sauvegarde.

## 1. Créer le rôle lecture seule `lrp_backup`

`pg_dump` n'écrit rien : ne lui donnez ni `postgres` ni `lrp_app`. Ouvrez `deploy/ovh/lrp_backup_role.sql` dans l'éditeur SQL Supabase, remplacez `REPLACE_WITH_GENERATED_PASSWORD` **dans l'éditeur seulement** (mot de passe généré avec `openssl rand -base64 32 | tr -d '/+=' | cut -c1-40`), exécutez, puis supprimez la requête de l'historique de l'éditeur. La dernière requête du fichier doit renvoyer **zéro ligne** : aucun droit autre que SELECT.

Le rôle est `BYPASSRLS` : toutes les tables ont le RLS sans politique, sans cela le dump serait vide. Les tables créées par de futures migrations (exécutées par `postgres`) sont lisibles automatiquement.

## 2. Configurer le VPS

`pg_dump` ne fonctionne pas sur le pooler en mode transaction (port 6543). Utilisez le **pooler en mode session** (port 5432) ou la connexion directe si le VPS a l'IPv6. Nom d'utilisateur du pooler : `lrp_backup.<ref du projet>`.

```bash
cd ~/lrp && git pull --ff-only && cd deploy/ovh
cp backup-db.env.example secrets/backup-db.env && chmod 600 secrets/backup-db.env
nano secrets/backup-db.env      # hôte du pooler, mot de passe de lrp_backup, phrase de chiffrement
```

La destination (`DST_*`) est lue dans `secrets/backup.env`, déjà en place. Le script refuse de démarrer si un fichier n'est pas en `chmod 600`, s'il reste un `REPLACE_*`, si `DB_PORT` vaut 6543, si SSL n'est pas imposé (`DB_SSLMODE` doit être `require`, `verify-ca` ou `verify-full`), si la phrase fait moins de 20 caractères, ou si la destination n'est pas en HTTPS.

`pg_dump` tourne dans un conteneur `postgres:17-alpine` (rien à installer, version au moins égale à celle du serveur). Si le serveur Supabase passe à une version supérieure, changez `DB_PG_IMAGE`.

## 3. Contrôler, sauvegarder, vérifier

```bash
./backup-database.sh --check            # rôle, nombre de tables du schéma public, destination ; rien n'est envoyé
./backup-database.sh                    # première sauvegarde
./backup-database.sh --verify-latest    # télécharge la dernière, vérifie l'empreinte, déchiffre, relit avec pg_restore
./backup-database.sh --status
```

`--verify-latest` est le vrai test : il prouve que la sauvegarde envoyée est déchiffrable avec la phrase actuelle et lisible par PostgreSQL. Un avertissement apparaît si le rôle est superutilisateur.

## 4. Planifier (après la sauvegarde des fichiers)

```bash
crontab -e
15 3 * * * cd $HOME/lrp/deploy/ovh && ./backup-storage.sh >> $HOME/.lrp-backup/backup.log 2>&1
30 3 * * * cd $HOME/lrp/deploy/ovh && ./backup-database.sh >> $HOME/.lrp-backup/backup-db.log 2>&1
```

Un échec laisse un code de sortie non nul et écrit `~/.lrp-backup/last-db-failure`. Renseignez `BACKUP_DB_HEARTBEAT_URL` (service qui alerte quand il ne reçoit plus rien) : sinon une panne reste silencieuse.

## 5. Restaurer (test à faire une fois, puis chaque trimestre)

Ne restaurez jamais dans la base de production pour un test. Créez une base vide (projet Supabase de test ou PostgreSQL local), puis :

```bash
cd ~/lrp/deploy/ovh
# 1) téléchargez lrp-db-<date>.dump.enc et son .sha256 depuis la console OVH (dossier database-backups/)
# 2) vérifiez l'empreinte :  openssl dgst -sha256 -r lrp-db-<date>.dump.enc   (doit égaler le contenu du .sha256)
openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -in lrp-db-<date>.dump.enc -out restore.dump   # demande la phrase
pg_restore --no-owner --no-acl --dbname "<URL de la base de test>" restore.dump
rm restore.dump
```

Ensuite recréez les rôles et leurs droits (fichiers SQL de `deploy/ovh/`), puis lancez l'application contre cette base. Une sauvegarde jamais restaurée n'existe pas.

## Limites connues

- Non testé contre un vrai Supabase : le script est testé avec de faux `docker` et `rclone`. `--check` et `--verify-latest` le valident en conditions réelles.
- Le dump est cohérent (une seule transaction), mais le schéma `public` seul est couvert. Si l'application utilise un jour un autre schéma (par exemple `auth` de Supabase), il faudra l'ajouter.
- Une base très volumineuse allongera le dump et l'envoi ; l'espace temporaire nécessaire sur le VPS est environ celui du dump (13 Go libres aujourd'hui).
