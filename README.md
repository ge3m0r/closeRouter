# modelbank

[中文文档 / Chinese README](README.zh-CN.md)

modelbank is a multi-provider LLM gateway with an OpenAI-compatible API, a built-in dashboard, local user and API key management, config editing, billing/quota tracking, file storage, audio transcription, and operations visibility.

This README is intentionally Linux-first. Commands below assume:

- `bash`
- a Linux host or container runtime
- the repository is checked out under a path such as `/srv/modelbank`

## Highlights

- OpenAI-compatible `chat/completions`, `responses`, and `embeddings`
- Provider routing and fallback across OpenAI-compatible backends
- Session-based dashboard login with local users and managed API keys
- Randomized bootstrap admin password on first startup
- Visual dashboard for keys, billing, files, model testing, and route debugging
- Config history, preview, rollback, and hot reload
- Billing, quotas, and rate limits per key or tenant
- Observability for errors, slow requests, provider SLA, and route audit
- Docker, reverse proxy, backup, restore, and deploy doctor tooling

## Requirements

- Node.js 20+
- npm 9+

## Repository Layout

- [packages/gateway/src/index.ts](packages/gateway/src/index.ts): gateway HTTP server
- [packages/gateway/src/dashboard.ts](packages/gateway/src/dashboard.ts): embedded dashboard UI
- [packages/gateway/src/user-store.ts](packages/gateway/src/user-store.ts): local user and API key store
- [models.example.json](models.example.json): model config example
- [providers.example.json](providers.example.json): provider config example
- [deploy/docker-compose.prod.yml](deploy/docker-compose.prod.yml): production compose template
- [deploy/upgrade-playbook.md](deploy/upgrade-playbook.md): upgrade, rollback, TLS, and MySQL recovery guide

## Quick Start

1. Install dependencies.

```bash
npm install
```

2. Create local config files.

```bash
cp .env.example .env.local
cp models.example.json models.json
cp providers.example.json providers.json
```

3. Add at least one provider API key to `.env.local`.

```bash
printf '\nOPENAI_API_KEY=your-key\n' >> .env.local
```

4. Build the workspace.

```bash
npm run build
```

5. Validate the configuration.

```bash
node packages/gateway/dist/index.js --dry-run
```

6. Start the gateway.

```bash
node packages/gateway/dist/index.js
```

7. Verify the gateway.

```bash
curl http://127.0.0.1:8080/health
curl http://127.0.0.1:8080/v1/models
```

8. Open the dashboard.

- [http://127.0.0.1:8080/dashboard](http://127.0.0.1:8080/dashboard)

## First Login and Bootstrap Admin Password

The first time the auth store is created, modelbank creates a bootstrap admin user.

Environment variables:

- `MODELBANK_BOOTSTRAP_ADMIN_USERNAME`: defaults to `admin`
- `MODELBANK_BOOTSTRAP_ADMIN_PASSWORD`: optional fixed bootstrap password
- `MODELBANK_BOOTSTRAP_ADMIN_PASSWORD_FILE`: where the bootstrap credentials are written

Default file path:

```text
./logs/bootstrap-admin-password.txt
```

If `MODELBANK_BOOTSTRAP_ADMIN_PASSWORD` is empty, the gateway generates a random password and writes it to the password file.

Read the whole file:

```bash
cat ./logs/bootstrap-admin-password.txt
```

Read only the password:

```bash
grep '^password=' ./logs/bootstrap-admin-password.txt | cut -d '=' -f2-
```

Example file contents:

```text
# modelbank bootstrap admin credentials
username=admin
password=generated-or-configured-password
createdAt=2026-03-14T08:00:00.000Z
```

## Password Rotation

Two password rotation flows are supported.

### 1. Change password from the login page

The dashboard login page now includes a password change form that works before sign-in.
It calls:

```http
POST /v1/auth/change-password
content-type: application/json
```

Request body:

```json
{
  "username": "admin",
  "currentPassword": "current-password",
  "newPassword": "new-password-123"
}
```

### 2. Change password after sign-in

Signed-in users can rotate their own password from the dashboard or API.
It calls:

```http
POST /v1/me/password
content-type: application/json
cookie: modelbank_session=...
```

Request body:

```json
{
  "currentPassword": "current-password",
  "newPassword": "new-password-123"
}
```

## Dashboard

The dashboard is available at `/dashboard` and includes:

- login page with startup guidance and password rotation
- overview page with personal usage and account security
- API key management
- billing summary
- file management and audio transcription
- model testing
- route debugging
- operator observability views
- admin-only config management and user management

## Core API Surface

Common endpoints:

- `GET /health`
- `GET /v1/models`
- `GET /v1/providers`
- `POST /v1/chat/completions`
- `POST /v1/responses`
- `POST /v1/embeddings`
- `POST /v1/audio/transcriptions`
- `POST /v1/audio/translations`
- `POST /v1/files`
- `GET /v1/files`
- `GET /v1/files/:id`
- `GET /v1/files/:id/content`
- `DELETE /v1/files/:id`

Dashboard auth endpoints:

- `POST /v1/auth/login`
- `POST /v1/auth/change-password`
- `GET /v1/auth/me`
- `POST /v1/auth/logout`
- `POST /v1/me/password`

## Configuration Files

Main files:

- `models.json`
- `providers.json`
- `.env.local`
- `auth.users.json`

Useful env vars:

- `MODELBANK_MODELS_FILE`
- `MODELBANK_PROVIDERS_FILE`
- `MODELBANK_ENV_FILE`
- `MODELBANK_AUTH_FILE`
- `MODELBANK_REQUEST_LOG_STORE`
- `MODELBANK_REQUEST_LOG_DB_FILE`
- `MODELBANK_REQUEST_LOG_MYSQL_URL`
- `MODELBANK_REQUEST_LOG_MYSQL_TABLE`
- `MODELBANK_FILES_DIR`
- `MODELBANK_FILES_INDEX_FILE`

## Docker Deployment

The repository already includes a Linux-friendly deployment stack:

- [Dockerfile](Dockerfile)
- [deploy/docker-compose.dev.yml](deploy/docker-compose.dev.yml)
- [deploy/docker-compose.staging.yml](deploy/docker-compose.staging.yml)
- [deploy/docker-compose.prod.yml](deploy/docker-compose.prod.yml)
- [deploy/nginx/modelbank.conf](deploy/nginx/modelbank.conf)

Production example:

```bash
docker build -t modelbank:latest .
docker compose -f deploy/docker-compose.prod.yml up -d
```

The production compose stack persists gateway state under mounted Docker volumes:

- `/app/config`
- `/app/data`

## Recommended Linux Production Layout

A practical host layout looks like this:

```text
/srv/modelbank/
  deploy/
  models.json
  providers.json
  .env.local
  auth.users.json
  logs/
  storage/
  backups/
```

Suggested flow:

1. Clone the repo into `/srv/modelbank`.
2. Keep persistent config and data outside ephemeral containers.
3. Terminate public TLS in Nginx.
4. Use MySQL if you want shared logs across multiple gateway instances.
5. Schedule backups and doctor checks.

## HTTPS and Reverse Proxy

The default public deployment path is:

- gateway listens on internal HTTP
- Nginx terminates TLS on `443`
- Nginx proxies traffic to the gateway container

Relevant files:

- [deploy/nginx/modelbank.conf](deploy/nginx/modelbank.conf)
- [deploy/docker-compose.prod.yml](deploy/docker-compose.prod.yml)

Best practices:

- use a real certificate chain for browser-facing dashboard access
- keep `MODELBANK_PUBLIC_BASE_URL` aligned with the public HTTPS origin
- mount certificates read-only under `/etc/nginx/certs`
- validate the Nginx config before reloading

## Environment Layers

Templates are provided for:

- [deploy/env/dev.env.example](deploy/env/dev.env.example)
- [deploy/env/staging.env.example](deploy/env/staging.env.example)
- [deploy/env/prod.env.example](deploy/env/prod.env.example)

Recommended usage:

- `dev`: JSONL or SQLite logs, localhost public URL
- `staging`: SQLite or MySQL, HTTPS behind a staging domain
- `prod`: MySQL request logs, HTTPS, backups, and retention enabled

## Backup, Restore, and Deploy Doctor

Scripts:

- `npm run backup-state`
- `npm run restore-state -- --backup <dir> --dry-run`
- `npm run restore-state -- --backup <dir> --overwrite`
- `npm run doctor-deploy`

These cover:

- config backups
- user store backups
- logs and file storage backups
- restore dry-runs and overwrite restores
- deployment health checks for env, paths, TLS, `/health`, and MySQL

## Billing, Quotas, and Observability

Built-in runtime surfaces include:

- per-key and per-tenant quotas
- current-window billing summaries
- provider and model cost rollups
- error tracking
- slow request analysis
- provider SLA views
- route audit trails
- alert aggregation

Useful API groups:

- `/v1/me/billing`
- `/v1/admin/billing`
- `/v1/stats/*`
- `/v1/observability/*`

## Operational Docs

For Linux production operations, use these documents:

- [deploy/upgrade-playbook.md](deploy/upgrade-playbook.md)
- [deploy/checklists/release-checklist.md](deploy/checklists/release-checklist.md)
- [deploy/checklists/recovery-checklist.md](deploy/checklists/recovery-checklist.md)

## Troubleshooting

### `401` on dashboard data endpoints

Make sure the user is signed in and has the right role.
Regular users can access personal views, while operator and admin views request extra endpoints.

### No bootstrap password file

The file is written when the auth store is created for the first time.
If `auth.users.json` already exists, modelbank will not regenerate bootstrap credentials.

### Dashboard login works but models fail

Check:

- `.env.local` contains a valid provider API key
- `models.json` and `providers.json` point to valid providers
- `/health` and `/v1/providers` report the expected runtime state

### Production deploy checks

Run:

```bash
npm run doctor-deploy
```

Then follow the upgrade or recovery checklist if anything looks off.
