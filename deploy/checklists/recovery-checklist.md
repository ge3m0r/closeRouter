# Recovery Checklist

Use this when the current deployment is unhealthy and you need to recover quickly.
This is a Linux-first recovery checklist for bash and docker compose based deployments.

## Immediate Actions

- [ ] Freeze further config changes
- [ ] Capture the current failure symptoms and time window
- [ ] Decide whether this is image rollback, config restore, MySQL restore, or a mix

## Fast Rollback

- [ ] Re-point `MODELBANK_IMAGE` to the last known good tag
- [ ] Re-run `docker compose -f deploy/docker-compose.prod.yml up -d`
- [ ] Check `/health`
- [ ] Check dashboard login and one inference call

## Restore Filesystem State

- [ ] Identify the backup folder to restore from
- [ ] Run `node scripts/restore-state.mjs --backup <dir> --dry-run`
- [ ] Stop the gateway if you need to overwrite live config or storage
- [ ] Run `node scripts/restore-state.mjs --backup <dir> --overwrite`
- [ ] Start the gateway again

## Restore MySQL Logs

- [ ] Stop or isolate gateway instances writing to MySQL
- [ ] Restore from `mysqldump` or the database platform backup
- [ ] Confirm the expected table exists and contains rows
- [ ] Restart gateway instances
- [ ] Check `/v1/stats/*` and `/v1/observability/*`

## Final Verification

- [ ] Dashboard charts repopulate
- [ ] Billing summaries are readable
- [ ] Route audit shows expected provider activity
- [ ] File metadata and blobs are present if files are used
- [ ] Incident notes are written down
