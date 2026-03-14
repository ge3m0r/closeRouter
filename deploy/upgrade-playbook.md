# Upgrade Playbook

This playbook is for operating a public or team-shared modelbank deployment after the initial install.
All commands assume a Linux host, a bash-compatible shell, Docker, and a checkout rooted at a path such as /srv/modelbank.
It assumes you are using the deployment assets in this repository:

- `Dockerfile`
- `deploy/docker-compose.staging.yml`
- `deploy/docker-compose.prod.yml`
- `deploy/nginx/modelbank.conf`
- `deploy/env/*.env.example`
- `scripts/backup-state.mjs`
- `scripts/restore-state.mjs`
- `scripts/doctor-deploy.mjs`

## 1. Before Any Change

Run these checks before an upgrade, rollback, certificate rotation, or restore.

### Snapshot current state

```bash
npm run backup-state
```

If request logs are stored in MySQL and you need a point-in-time export as part of the change window:

```bash
npm run export-mysql-logs
```

### Verify current health

Run the doctor first if you want one report for env, paths, TLS, /health, and MySQL:

```bash
npm run doctor-deploy
```

Then verify health directly if needed:

```bash
curl http://127.0.0.1:8080/health
```

If the gateway is only reachable through Nginx:

```bash
curl -k https://gateway.example.com/health
```

### Record deployment inputs

Keep a short change record that includes:

- current image tag or git commit
- current `deploy/env/*.env` file in use
- current request log backend: `jsonl`, `sqlite`, or `mysql`
- current `MODELBANK_PUBLIC_BASE_URL`
- current certificate expiry date

## 2. Upgrade Procedure

Use this path for routine releases.

### Step 1: Build or pull the new image

If you build locally:

```bash
docker build -t modelbank:next .
```

If you publish images elsewhere, pull the new tag on the host and set `MODELBANK_IMAGE` before the compose step.

### Step 2: Re-check config before cutover

Run a dry start with the new code or image using the same environment variables.

For a host-based dry run:

```bash
npm run build
npm run start:dry
```

For Docker, validate the env file and mounted config paths before replacing the running container.
Make sure these still point to persistent state:

- `/app/config/models.json`
- `/app/config/providers.json`
- `/app/config/.env.local`
- `/app/config/auth.users.json`
- `/app/data`

### Step 3: Apply the upgrade

Staging:

```bash
docker compose -f deploy/docker-compose.staging.yml up -d
```

Production:

```bash
docker compose -f deploy/docker-compose.prod.yml up -d
```

If you use a versioned image tag:

```bash
MODELBANK_IMAGE=modelbank:2026-03-14 docker compose -f deploy/docker-compose.prod.yml up -d
```

### Step 4: Post-upgrade verification

Check service health:

```bash
curl http://127.0.0.1:8080/health
```

Verify public access:

```bash
curl -I https://gateway.example.com/dashboard
curl https://gateway.example.com/v1/models
```

Verify critical flows from the dashboard or API:

- dashboard login works
- `/v1/chat/completions` succeeds on the default model
- `/v1/stats/*` still loads
- file uploads still work if you rely on `/v1/files`
- `audio/transcriptions` still routes if enabled

### Step 5: Observe for regression window

Watch these for at least a short soak period:

- `/v1/observability/errors`
- `/v1/observability/slow-requests`
- `/v1/observability/providers`
- `/v1/observability/routes`
- dashboard `Operations` view

Rollback immediately if you see:

- repeated `5xx` responses
- provider success rate collapse
- large failover spikes
- auth failures for previously working users
- config history or billing state missing after restart

## 3. Rollback Procedure

Use this when the new release is unhealthy or incompatible.

### Fast rollback

1. Re-point `MODELBANK_IMAGE` to the last known good image tag.
2. Re-run compose.
3. Re-check `/health`, dashboard login, and a minimal inference call.

Example:

```bash
MODELBANK_IMAGE=modelbank:previous docker compose -f deploy/docker-compose.prod.yml up -d
```

### If config also changed

If the bad deployment included dashboard edits to config or user state, restore from the most recent backup folder created by `npm run backup-state`.

Preview the restore plan first:

```bash
npm run restore-state -- --backup backups/<timestamp> --dry-run
```

Restore these first if needed:

- `config/models.json`
- `config/providers.json`
- `runtime/.env.local`
- `auth/auth.users.json`
- `storage/`

If the current state is already damaged, stop the gateway before copying restored files into the live persistent config/data paths.
Then run:

```bash
npm run restore-state -- --backup backups/<timestamp> --overwrite
```

Then start the last known good image again.

### Rollback checklist

- dashboard loads
- expected users can log in
- default model resolves correctly
- billing and stats data are still readable
- file metadata and uploaded blobs are present
- route audit shows expected provider decisions again

## 4. TLS Certificate Renewal

The repository assumes public TLS is usually terminated by Nginx.

### Standard proxy-terminated renewal

1. Replace the certificate files mounted into `deploy/certs/`:
   - `fullchain.pem`
   - `privkey.pem`
2. Validate the Nginx config:

```bash
docker compose -f deploy/docker-compose.prod.yml exec nginx nginx -t
```

3. Reload Nginx without replacing the gateway container:

```bash
docker compose -f deploy/docker-compose.prod.yml exec nginx nginx -s reload
```

4. Verify the new certificate on the public endpoint:

```bash
openssl s_client -connect gateway.example.com:443 -servername gateway.example.com
```

### Renewal checklist

- certificate subject matches the deployed domain
- certificate chain is complete
- expiry date is updated
- `https://gateway.example.com/dashboard` opens without browser warnings
- SSE and file upload flows still work after reload

### If using built-in gateway TLS instead of Nginx

Update these paths and restart the gateway process:

- `MODELBANK_TLS_CERT_FILE`
- `MODELBANK_TLS_KEY_FILE`

In that mode, a full gateway restart is expected after certificate replacement.

## 5. MySQL Backup Strategy

If multiple instances share one MySQL request log backend, treat database backups separately from filesystem backups.

### Recommended split

Filesystem backup covers:

- config files
- runtime env overrides
- auth store
- uploaded files
- JSONL or SQLite log files when used

MySQL backup covers:

- shared request log rows
- shared aggregated analytics source data

### Minimum MySQL routine

1. Keep the normal filesystem backup:

```bash
npm run backup-state
```

2. Also export MySQL-compatible SQL when needed:

```bash
npm run export-mysql-logs
```

3. In real production, prefer native MySQL backups on the database side as the primary recovery path.

Examples:

```bash
mysqldump --single-transaction --quick --databases modelbank > modelbank.sql
```

```bash
mysql modelbank < modelbank.sql
```

### What to retain

A reasonable starting point is:

- daily backups for 7 to 14 days
- weekly backups for 4 to 8 weeks
- longer retention if you use stats for cost or compliance review

## 6. MySQL Restore Procedure

Use this when the shared log database is lost, corrupted, or needs to be rebuilt.

### Option A: Restore from a native MySQL dump

1. Stop or isolate all gateway instances that write to the affected table.
2. Restore the database or table from your MySQL backup.
3. Confirm the configured table exists and contains rows.
4. Start gateway instances again.
5. Verify `/health` reports the expected `mysqlTable`.
6. Verify `/v1/stats/*` and `/v1/observability/*` return data.

### Option B: Rebuild SQLite from a MySQL-compatible export

If you exported SQL through modelbank tooling and need a local SQLite recovery path:

```bash
npm run import-mysql-logs
```

This is useful for migration and emergency inspection, but for shared multi-instance production logs, native MySQL restore is still the preferred path.

### Restore validation checklist

- `/health` shows the intended MySQL table
- `/v1/stats/models` returns historical rows
- `/v1/stats/providers` matches expected providers
- `/v1/observability/errors` is not empty when historical errors should exist
- dashboard charts and billing summaries repopulate as expected

## 7. Incident Notes Template

For each upgrade or recovery event, record at least:

- date and exact time
- operator name
- image tag or commit hash
- env file used
- backup folder used
- whether MySQL was exported or restored
- user-visible impact
- rollback decision and exact time if rollback happened
- follow-up actions

## 8. Safe Defaults

If you want one conservative baseline for production, use this:

- Docker image for the gateway
- Nginx for HTTPS termination
- `MODELBANK_PUBLIC_BASE_URL=https://your-domain`
- MySQL request log store for multi-instance stats
- scheduled `npm run backup-state`
- scheduled database-native MySQL backups
- `MODELBANK_REQUEST_LOG_RETENTION_DAYS` set explicitly
- upgrade by image tag, not by mutating a running container
