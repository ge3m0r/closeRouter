# syntax=docker/dockerfile:1.7

FROM node:20-bookworm-slim AS builder
WORKDIR /app

COPY package.json package-lock.json pnpm-workspace.yaml tsconfig.base.json ./
COPY packages ./packages
COPY models.example.json ./models.example.json
COPY providers.example.json ./providers.example.json
COPY models.json ./models.json
COPY providers.json ./providers.json
COPY README.md ./README.md
COPY .env.example ./.env.example

RUN npm ci
RUN npm run build
RUN npm prune --omit=dev

FROM node:20-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8080
ENV MODELBANK_HOST=0.0.0.0
ENV MODELBANK_MODELS_FILE=/app/config/models.json
ENV MODELBANK_PROVIDERS_FILE=/app/config/providers.json
ENV MODELBANK_ENV_FILE=/app/config/.env.local
ENV MODELBANK_AUTH_FILE=/app/config/auth.users.json
ENV MODELBANK_BOOTSTRAP_ADMIN_PASSWORD_FILE=/app/data/logs/bootstrap-admin-password.txt
ENV MODELBANK_CONFIG_HISTORY_FILE=/app/data/logs/config.history.json
ENV MODELBANK_BILLING_STATE_FILE=/app/data/logs/billing.state.json
ENV MODELBANK_REQUEST_LOG_FILE=/app/data/logs/requests.jsonl
ENV MODELBANK_REQUEST_LOG_DB_FILE=/app/data/logs/requests.sqlite
ENV MODELBANK_FILES_DIR=/app/data/storage/files
ENV MODELBANK_FILES_INDEX_FILE=/app/data/storage/files/index.json

COPY --from=builder /app/package.json /app/package-lock.json /app/pnpm-workspace.yaml /app/tsconfig.base.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages ./packages
COPY --from=builder /app/.env.example ./.env.example
COPY --from=builder /app/models.example.json ./models.example.json
COPY --from=builder /app/providers.example.json ./providers.example.json

RUN mkdir -p /app/config /app/data/logs /app/data/storage/files
RUN cp /app/models.example.json /app/config/models.json && cp /app/providers.example.json /app/config/providers.json && touch /app/config/.env.local && touch /app/config/auth.users.json

EXPOSE 8080 8443
VOLUME ["/app/config", "/app/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 CMD ["node", "-e", "fetch('http://127.0.0.1:8080/health').then((r)=>{if(!r.ok) process.exit(1)}).catch(()=>process.exit(1))"]

CMD ["node", "packages/gateway/dist/index.js"]

