# Sauvegarde du stockage SeaweedFS vers OVH Object Storage

Le bucket SeaweedFS (`s3.m432hz.com`) est copié chaque nuit vers un bucket OVH Object Storage, par `deploy/ovh/backup-storage.sh` (rclone). Les objets sont déjà chiffrés par l'application (AES-256-GCM) : OVH ne voit jamais de clair.

Principes : la copie n'efface **jamais** côté destination (`rclone copy`, pas `sync`), refuse de modifier un objet déjà sauvegardé (`--immutable`), et la clé OVH n'a pas le droit de supprimer. Une compromission du VPS ne permet donc pas de détruire la sauvegarde.

**La clé `DOC_ENCRYPTION_MASTER_KEY` n'est pas dans cette sauvegarde et doit être conservée à part** (gestionnaire de mots de passe, hors VPS). Sans elle, les documents sauvegardés sont illisibles.

## 1. Créer le bucket de sauvegarde sur OVH

Les libellés de l'espace client OVH évoluent ; les étapes restent les mêmes.

1. Espace client OVHcloud, Public Cloud, choisir (ou créer) un projet.
2. Object Storage, **Créer un conteneur**. Type : **Standard, API S3**. Région : une région **différente** de celle du VPS, pour survivre à la perte d'un site. Notez le code de région (par exemple `gra`, `sbg`, `rbx`, `de`, `uk`, `waw`).
3. Accès : **privé**. Activez le **versioning** (il protège contre l'écrasement) et, si proposé, le chiffrement côté serveur.
4. Nom du bucket : par exemple `patrimoine-backup-documents`. Notez-le.
5. Créez un utilisateur dédié : Public Cloud, Users & Roles, **Ajouter un utilisateur**, avec le rôle Object Storage nécessaire à la gestion des clés S3. Puis, dans Object Storage, onglet **Utilisateurs S3**, générez les clés d'accès pour cet utilisateur. Copiez la clé secrète immédiatement : elle n'est affichée qu'une fois. Ne la collez pas dans une conversation.
6. Limitez cet utilisateur à ce bucket, **sans droit de suppression**, avec une politique de ce type (remplacez le nom du bucket) :

```json
{
  "Statement": [
    {
      "Sid": "BackupSansSuppression",
      "Effect": "Allow",
      "Action": [
        "s3:ListBucket",
        "s3:GetObject",
        "s3:GetObjectVersion",
        "s3:PutObject",
        "s3:AbortMultipartUpload",
        "s3:ListMultipartUploadParts"
      ],
      "Resource": ["arn:aws:s3:::patrimoine-backup-documents", "arn:aws:s3:::patrimoine-backup-documents/*"]
    }
  ]
}
```

Endpoint S3 à utiliser : `https://s3.<région>.io.cloud.ovh.net` (par exemple `https://s3.gra.io.cloud.ovh.net`). La région du fichier de configuration est le même code (`gra`).

Si le test de l'étape 3 (`--check`) échoue avec un refus d'accès, c'est que la politique est trop stricte ou mal rattachée à l'utilisateur : ajustez-la, ne donnez pas plus de droits à l'ensemble du projet.

## 2. Une identité de lecture seule côté SeaweedFS

La sauvegarde ne doit pas utiliser la clé d'écriture de l'application. Dans `deploy/ovh/secrets/s3.json` (sur le VPS), ajoutez une seconde identité :

```json
{
  "name": "backup-readonly",
  "credentials": [{ "accessKey": "<généré avec openssl rand -hex 12>", "secretKey": "<généré avec openssl rand -hex 24>" }],
  "actions": ["Read:patrimoine-staging-documents-private", "List:patrimoine-staging-documents-private"]
}
```

Ajoutez-la au tableau `identities` existant (gardez les autres entrées), puis relancez la pile pour que SeaweedFS relise le fichier : `cd ~/lrp/deploy/ovh && ./deploy-storage.sh`. Le fichier doit rester en `chmod 600`.

## 3. Installer et configurer rclone sur le VPS

rclone n'a pas besoin de fichier `rclone.conf` : le script construit les deux accès (`SRC` = SeaweedFS, `DST` = OVH) à partir de variables d'environnement lues dans un seul fichier, ce qui garde les secrets hors de la ligne de commande.

```bash
sudo apt-get install -y rclone
cd ~/lrp && git pull --ff-only && cd deploy/ovh
cp backup.env.example secrets/backup.env && chmod 600 secrets/backup.env
nano secrets/backup.env
```

À remplir :

| Variable | Valeur |
|---|---|
| `SRC_ENDPOINT` | `https://s3.m432hz.com` |
| `SRC_BUCKET` | le bucket SeaweedFS (`S3_BUCKET` de `.env.storage`) |
| `SRC_ACCESS_KEY_ID`, `SRC_SECRET_ACCESS_KEY` | clés de l'identité `backup-readonly` |
| `DST_ENDPOINT` | `https://s3.<région>.io.cloud.ovh.net` |
| `DST_REGION` | code de région OVH |
| `DST_BUCKET` | bucket de sauvegarde OVH |
| `DST_PREFIX` | `seaweedfs` (dossier dans le bucket) |
| `DST_ACCESS_KEY_ID`, `DST_SECRET_ACCESS_KEY` | clés de l'utilisateur OVH |
| `BACKUP_HEARTBEAT_URL` | optionnel : URL pingée après chaque succès |

Le script refuse de démarrer si le fichier n'est pas en `chmod 600`, s'il reste une valeur `REPLACE_*`, si la source et la destination sont identiques, ou si la destination n'est pas en HTTPS.

Premiers contrôles, dans cet ordre :

```bash
./backup-storage.sh --check      # les deux côtés répondent, rien n'est copié
./backup-storage.sh              # première copie complète
./backup-storage.sh --verify     # chaque objet source existe, identique, en sauvegarde
./backup-storage.sh --status
```

## 4. Planifier

```bash
crontab -e
# toutes les nuits à 03:15
15 3 * * * cd $HOME/lrp/deploy/ovh && ./backup-storage.sh >> $HOME/.lrp-backup/backup.log 2>&1
```

Un échec laisse un code de sortie non nul et écrit `~/.lrp-backup/last-failure`. Le cron seul ne vous prévient pas : renseignez `BACKUP_HEARTBEAT_URL` avec un service de type « dead-man's switch » (le silence déclenche l'alerte), ou consultez `./backup-storage.sh --status`.

## 5. Test de restauration (à faire une fois, puis chaque trimestre)

```bash
./backup-storage.sh --restore-test ~/restore-test
```

Trois objets sont rapatriés depuis OVH. Déchiffrez-en un avec l'application et `DOC_ENCRYPTION_MASTER_KEY` pour confirmer que la chaîne complète fonctionne, puis supprimez le dossier : `rm -r ~/restore-test`.

La base de données a sa propre sauvegarde : voir `docs/BACKUP_BASE_DONNEES.md`.

## Limites connues

- `--immutable` : si un objet est modifié à la source après avoir été sauvegardé, la copie échoue pour cet objet (alerte volontaire). L'application écrit chaque document sous une clé nouvelle, ce cas ne doit pas se produire.
- Les suppressions faites dans l'application ne se propagent pas à la sauvegarde. Le nettoyage de la sauvegarde est une décision manuelle, à prendre avec le juriste pour les durées de conservation.
- Le script n'a pas été exécuté contre un vrai OVH ni un vrai SeaweedFS : il est testé avec un faux rclone. Les étapes `--check`, `--verify` et le test de restauration le valident en conditions réelles.
