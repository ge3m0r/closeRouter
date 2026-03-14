# Release Checklist

Use this for normal staging or production rollouts.
This is a Linux-first checklist for bash and docker compose based deployments.

## Before Upgrade

- [ ] `npm run backup-state`
- [ ] If MySQL logs matter for this window, also run `npm run export-mysql-logs`
- [ ] Record the current image tag or git commit
- [ ] Confirm the active env file and `MODELBANK_PUBLIC_BASE_URL`
- [ ] Check `/health`
- [ ] Check dashboard login
- [ ] Check one real inference request on the default model

## During Upgrade

- [ ] Build or pull the new image
- [ ] Run `npm run start:dry` or equivalent config validation
- [ ] Apply `docker compose -f deploy/docker-compose.prod.yml up -d`
- [ ] Confirm the container is healthy

## After Upgrade

- [ ] Check `/health`
- [ ] Check `/v1/models`
- [ ] Check `/v1/stats/*`
- [ ] Check dashboard `Operations`
- [ ] Check file upload or audio transcription if used in production
- [ ] Watch errors and slow requests during the soak window
