# deploy/ovh : worker Hermes uniquement

Ce dossier ne déploie que le worker Hermes sur le VPS OVH. L'application est sur Netlify, la base sur Supabase.

Guide complet : [docs/DEPLOY_OVH_STEP_BY_STEP.md](../../docs/DEPLOY_OVH_STEP_BY_STEP.md).

Fichiers : `Dockerfile`, `docker-compose.yml` (un seul service, `hermes`), `.env.production.example`, `deploy.sh`.
Non testé : Docker n'est pas installé sur la machine de développement.
