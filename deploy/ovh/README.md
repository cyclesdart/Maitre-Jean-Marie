# deploy/ovh : Hermes sur le VPS OVH

**Répartition.** L'application (front React et API Node) est déployée sur **Netlify** ; la base est sur **Supabase** (PostgreSQL) ; **Hermes**, l'agent IA, tourne sur ce **VPS OVH**, dans un conteneur Docker. Pour cette plateforme, le VPS ne sert qu'à Hermes : le worker lit la base Supabase et n'écrit que des propositions, l'approbation et l'exécution se font dans l'application.

Le VPS est partagé avec d'autres activités du fondateur et héberge, **hors de ce dépôt**, un conteneur FreeLLMAPI (`~/freellmapi`, passerelle vers des fournisseurs cloud externes, non activée dans Hermes) et un reverse proxy Caddy dont la configuration n'est pas versionnée ici.

**État :** déployé et exploité depuis le 2026-11-26. Le worker passe toutes les 5 minutes (`--loop`), avec le modèle réel DeepSeek (`HERMES_MODEL="llm"`), la lecture minimale du dossier (décision D17) et un rôle PostgreSQL limité. Guide complet : [docs/DEPLOY_OVH_STEP_BY_STEP.md](../../docs/DEPLOY_OVH_STEP_BY_STEP.md).

| Fichier | Rôle |
|---|---|
| `Dockerfile`, `docker-compose.yml` | image et service `hermes` (un seul service dans ce dépôt) |
| `docker-compose.freellm.yml` | surcharge **optionnelle** : rattache le worker au réseau de FreeLLMAPI (`WITH_FREELLM=1 ./deploy.sh`) |
| `deploy.sh` | construit, démarre et vérifie le worker (`--status`, `--stop`) |
| `.env.production.example` | modèle de `.env.production` (jamais versionné une fois rempli) |
| `hermes_worker_role.sql` | création du rôle PostgreSQL limité (installation neuve) |
| `hermes_worker_minimal_read.sql` | passage d'un rôle existant à la lecture minimale par colonnes |
| `monitor-worker.sh`, `hermes-monitor.env.example` | surveillance par cron : alerte webhook si le worker tombe |

Docker n'est pas installé sur la machine de développement : la fusion Compose et le démarrage se vérifient sur le VPS.
