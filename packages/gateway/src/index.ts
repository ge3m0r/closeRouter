import { createServer } from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import { access, readFile, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { renderDashboardHtml } from './dashboard.js'
import { appendConfigHistoryEntry, getConfigHistoryEntry, readConfigHistory, type ConfigFilesSnapshot } from './config-manager.js'
import { authorizeGatewayRequest, clearGatewaySession, createGatewaySession, createSessionCode, consumeSessionCode, getSessionCookieForToken, loginGatewayUser, resolveGatewayAuthSummary, type GatewayAuthPrincipal } from './auth.js'
import { changeUserPassword, changeUserPasswordByUsername, createApiKey, createUser, deleteApiKey, deleteUserApiKey, getUserWithKeys, listUsersWithKeys, revokeApiKey, revokeUserApiKey, updateUser } from './user-store.js'
import {
  ModelbankError,
  toOpenAiLikeEmbeddingResponse,
  type EmbeddingRequest,
  type ProviderHealth,
  toOpenAiLikeResponse,
  toOpenAiLikeStreamChunk,
  toResponsesApiResponse,
  type ChatRequest,
  type ChatStreamChunk,
  type ProviderDescriptor,
} from '@modelbank/core'
import {
  ModelRegistry,
  loadModelRegistryConfig,
  loadProviderRegistryConfig,
  validateModelRegistryConfig,
  validateProviderRegistryConfig,
  type ModelRegistration,
  type ModelRegistryConfig,
  type ProviderRegistryConfig,
} from '@modelbank/registry'
import { getAvailableModels } from '@modelbank/router'
import {
  appendRequestLog,
  classifyErrorCategory,
  readActiveAlerts,
  readDailyModelUsageStats,
  readEndpointUsageStats,
  readErrorTracking,
  readModelUsageStats,
  readProviderSlaStats,
  readProviderUsageStats,
  readRouteAuditTrail,
  readSlowRequests,
  readTenantUsageStats,
  readUsageSummary,
  getRequestLogStore,
  type RequestLogEntry,
  type StatsQuery,
} from './logging.js'
import { createStoredFile, deleteStoredFile, getStoredFile, listStoredFiles, readStoredFileContent, type StoredFileRecord } from './file-store.js'
import {
  applyRequestLogRetentionPolicy,
  exportJsonlToMysqlSql,
  exportSqliteToMysqlSql,
  importMysqlSqlToSqlite,
  migrateJsonlToSqlite,
  pruneSqliteRequestLogs,
  resolveRequestLogStoreHealth,
} from './log-maintenance.js'
import {
  createProvidersFromConfig,
  createRuntimeRouter,
  enrichCapabilities,
  filterProviderRegistryForTenant,
  getProviderHealthStatuses,
  getTenantId,
  getTenantPolicies,
  getTenantPolicy,
  getVisibleModels,
  getVisibleModelsFromConfigOnly,
  normalizeResponsesRequest,
  readProviderOverrides,
  resolveEmbeddingModel,
  resolveRequestModel,
  type ResponsesRequest,
} from './runtime.js'
import { buildBillingReport, calculateUsageCostUsd, estimateRequestTokens, evaluateUsagePolicy, resolveCurrentBillingWindow, type UsageLimitPolicy } from './billing.js'
import { getCurrentBillingSnapshots, recordBillingUsage } from './billing-store.js'

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')

export interface GatewayPaths {
  modelsFile: string
  providersFile: string
  envFile: string
}

export interface BootstrapResult {
  registry: ModelRegistry
  providers: ProviderDescriptor[]
  paths: GatewayPaths
}

export function resolveGatewayPaths(): GatewayPaths {
  return {
    modelsFile: process.env.MODELBANK_MODELS_FILE ?? resolve(rootDir, 'models.json'),
    providersFile: process.env.MODELBANK_PROVIDERS_FILE ?? resolve(rootDir, 'providers.json'),
    envFile: process.env.MODELBANK_ENV_FILE ?? resolve(rootDir, '.env.local'),
  }
}

export function createGatewayServer(initialBootstrapPromise = createBootstrap()) {
  let activeBootstrapPromise = initialBootstrapPromise

  async function loadActiveBootstrap(): Promise<BootstrapResult> {
    return activeBootstrapPromise
  }

  async function reloadActiveBootstrap(paths: GatewayPaths): Promise<BootstrapResult> {
    const nextBootstrap = await createBootstrap(paths)
    activeBootstrapPromise = Promise.resolve(nextBootstrap)
    return nextBootstrap
  }

  return createServer(async (request, response) => {
    const requestId = randomUUID()
    const startedAt = Date.now()
    let tenantId: string | undefined
    let authDecision: Awaited<ReturnType<typeof authorizeGatewayRequest>> | undefined

    try {
      const requestUrl = getRequestUrl(request)
      authDecision = await authorizeGatewayRequest(request, requestUrl)
      if (!authDecision.ok) {
        for (const [header, value] of Object.entries(authDecision.headers ?? {})) {
          response.setHeader(header, value)
        }
        return writeJson(response, authDecision.status ?? 401, authDecision.payload ?? {
          error: {
            code: 'AUTHENTICATION_REQUIRED',
            message: 'Authentication required.',
          },
        })
      }

      const { registry, providers, paths } = await loadActiveBootstrap()
      tenantId = authDecision.principal?.tenantId ?? getTenantId(request)
      const statsQuery = parseStatsQuery(requestUrl)
      const adminUserKeyMatch = /^\/v1\/admin\/users\/([^/]+)\/keys$/.exec(requestUrl.pathname)
      const adminUserMatch = /^\/v1\/admin\/users\/([^/]+)$/.exec(requestUrl.pathname)
      const adminKeyRevokeMatch = /^\/v1\/admin\/keys\/([^/]+)\/revoke$/.exec(requestUrl.pathname)
      const adminKeyDeleteMatch = /^\/v1\/admin\/keys\/([^/]+)$/.exec(requestUrl.pathname)
      const selfKeyRevokeMatch = /^\/v1\/me\/keys\/([^/]+)\/revoke$/.exec(requestUrl.pathname)
      const selfKeyDeleteMatch = /^\/v1\/me\/keys\/([^/]+)$/.exec(requestUrl.pathname)
      const configHistoryDetailMatch = /^\/v1\/config\/history\/([^/]+)$/.exec(requestUrl.pathname)
      const configHistoryRollbackMatch = /^\/v1\/config\/history\/([^/]+)\/rollback$/.exec(requestUrl.pathname)
      const fileDetailMatch = /^\/v1\/files\/([^/]+)$/.exec(requestUrl.pathname)
      const fileContentMatch = /^\/v1\/files\/([^/]+)\/content$/.exec(requestUrl.pathname)

      if (request.method === 'GET' && (requestUrl.pathname === '/' || requestUrl.pathname === '/dashboard')) {
        const sessionCode = requestUrl.searchParams.get('session_code')
        if (sessionCode) {
          const token = consumeSessionCode(sessionCode)
          if (token) {
            response.setHeader('set-cookie', getSessionCookieForToken(token))
            response.setHeader('cache-control', 'no-store')
            return writeRedirect(response, '/dashboard')
          }
        }
        return writeHtml(response, 200, renderDashboardHtml(authDecision.principal ?? null, requestUrl.searchParams.get('loginError') ?? undefined))
      }

      if (request.method === 'POST' && requestUrl.pathname === '/v1/auth/login/form') {
        const payload = readLoginPayload(await readForm(request))
        const principal = await loginGatewayUser(payload.username, payload.password)
        if (!principal) {
          return writeRedirect(response, '/dashboard?loginError=' + encodeURIComponent('Invalid username or password.'))
        }

        const session = createGatewaySession(principal)
        const code = createSessionCode(session.token)
        return writeRedirect(response, '/dashboard?session_code=' + encodeURIComponent(code))
      }
      if (request.method === 'POST' && requestUrl.pathname === '/v1/auth/login') {
        const payload = readLoginPayload(await readJson(request))
        const principal = await loginGatewayUser(payload.username, payload.password)
        if (!principal) {
          return writeJson(response, 401, {
            error: {
              code: 'AUTHENTICATION_REQUIRED',
              message: 'Invalid username or password.',
            },
          })
        }

        const session = createGatewaySession(principal)
        response.setHeader('set-cookie', session.cookie)
        return writeJson(response, 200, {
          ok: true,
          object: 'auth.session',
          principal,
        })
      }

      if (request.method === 'POST' && requestUrl.pathname === '/v1/auth/change-password') {
        const payload = readAuthPasswordChangePayload(await readJson(request))
        return writeJson(response, 200, {
          ok: true,
          object: 'auth.password',
          message: 'Password updated. Sign in with the new password.',
          user: await changeUserPasswordByUsername(payload.username, payload.currentPassword, payload.newPassword),
        })
      }

      if (request.method === 'GET' && requestUrl.pathname === '/v1/auth/me') {
        if (!authDecision.principal) {
          return writeJson(response, 401, {
            error: {
              code: 'AUTHENTICATION_REQUIRED',
              message: 'No active session.',
            },
          })
        }

        return writeJson(response, 200, {
          ok: true,
          object: 'auth.session',
          principal: authDecision.principal,
          auth: await resolveGatewayAuthSummary(),
        })
      }

      if (request.method === 'POST' && requestUrl.pathname === '/v1/auth/logout') {
        for (const [header, value] of Object.entries(clearGatewaySession(request))) {
          response.setHeader(header, value)
        }
        return writeJson(response, 200, { ok: true })
      }

      if (request.method === 'GET' && requestUrl.pathname === '/health') {
        return writeJson(response, 200, {
          ok: true,
          service: 'modelbank-gateway',
          modelsFile: paths.modelsFile,
          providersFile: paths.providersFile,
          envFile: paths.envFile,
          requestLog: resolveRequestLogStoreHealth(),
          deployment: serializeDeploymentConfig(resolveDeploymentConfig()),
          auth: await resolveGatewayAuthSummary(),
        })
      }

      if (request.method === 'GET' && requestUrl.pathname === '/v1/config') {
        const files = await readConfigFilesSnapshot(paths)
        const modelConfig = parseModelConfigContent(files.models, paths.modelsFile)
        const providerConfig = parseProviderConfigContent(files.providers, paths.providersFile)
        return writeJson(response, 200, {
          object: 'config.snapshot',
          paths: {
            modelsFile: paths.modelsFile,
            providersFile: paths.providersFile,
            envFile: paths.envFile,
          },
          files,
          structured: {
            models: modelConfig.models,
            providers: providerConfig.providers,
          },
          history: (await readConfigHistory()).map(serializeConfigHistoryEntry),
          notes: {
            env: 'Environment changes are written to .env.local and applied to the current process.',
            models: 'Model catalog changes are validated, versioned, and hot-reloaded after save.',
            providers: 'Provider config changes are validated, versioned, and hot-reloaded after save.',
          },
          auth: await resolveGatewayAuthSummary(),
        })
      }

      if (request.method === 'GET' && requestUrl.pathname === '/v1/config/history') {
        return writeJson(response, 200, {
          object: 'config.history',
          data: (await readConfigHistory()).map(serializeConfigHistoryEntry),
        })
      }

      if (request.method === 'GET' && configHistoryDetailMatch) {
        const historyEntry = await getConfigHistoryEntry(decodeURIComponent(configHistoryDetailMatch[1]))
        if (!historyEntry) {
          throw new ModelbankError('Config history entry not found', 'NOT_FOUND', 404)
        }
        const currentFiles = await readConfigFilesSnapshot(paths)
        return writeJson(response, 200, {
          object: 'config.history.entry',
          entry: serializeConfigHistoryEntry(historyEntry),
          snapshot: summarizeConfigSnapshot(historyEntry.files),
          comparison: {
            summary: 'Compared with current config',
            files: buildConfigPreview(currentFiles, historyEntry.files),
          },
        })
      }

      if (request.method === 'POST' && requestUrl.pathname === '/v1/config/preview') {
        const currentFiles = await readConfigFilesSnapshot(paths)
        const proposedFiles = mergeConfigFilesSnapshot(currentFiles, readConfigPreviewPayload(await readJson(request)))
        validateModelsFileContent(proposedFiles.models, paths.modelsFile)
        validateProvidersFileContent(proposedFiles.providers, paths.providersFile)
        return writeJson(response, 200, {
          object: 'config.preview',
          changed: hasConfigChanges(currentFiles, proposedFiles),
          files: buildConfigPreview(currentFiles, proposedFiles),
        })
      }

      if (request.method === 'PUT' && requestUrl.pathname === '/v1/config/env') {
        const payload = readConfigContentPayload(await readJson(request), 'env')
        const currentFiles = await readConfigFilesSnapshot(paths)
        const nextFiles = { ...currentFiles, env: payload.content }
        const historyEntry = createConfigHistoryEntry(currentFiles, authDecision.principal?.username, 'save-env')
        await appendConfigHistoryEntry(historyEntry)
        await writeTextFile(paths.envFile, payload.content)
        applyEnvFileContent(currentFiles.env, payload.content)

        return writeJson(response, 200, {
          ok: true,
          file: paths.envFile,
          restartRequired: false,
          hotReloaded: true,
          historyEntry: serializeConfigHistoryEntry(historyEntry),
          preview: buildConfigPreview(currentFiles, nextFiles),
          message: 'Saved environment config and applied values to the current process.',
        })
      }

      if (request.method === 'PUT' && requestUrl.pathname === '/v1/config/models') {
        const payload = readConfigContentPayload(await readJson(request), 'models')
        validateModelsFileContent(payload.content, paths.modelsFile)
        const currentFiles = await readConfigFilesSnapshot(paths)
        const nextFiles = { ...currentFiles, models: payload.content }
        const historyEntry = createConfigHistoryEntry(currentFiles, authDecision.principal?.username, 'save-models')
        await appendConfigHistoryEntry(historyEntry)
        await writeTextFile(paths.modelsFile, payload.content)
        await reloadActiveBootstrap(paths)

        return writeJson(response, 200, {
          ok: true,
          file: paths.modelsFile,
          restartRequired: false,
          hotReloaded: true,
          historyEntry: serializeConfigHistoryEntry(historyEntry),
          preview: buildConfigPreview(currentFiles, nextFiles),
          message: 'Saved models.json and hot-reloaded the model registry.',
        })
      }

      if (request.method === 'PUT' && requestUrl.pathname === '/v1/config/providers') {
        const payload = readConfigContentPayload(await readJson(request), 'providers')
        validateProvidersFileContent(payload.content, paths.providersFile)
        const currentFiles = await readConfigFilesSnapshot(paths)
        const nextFiles = { ...currentFiles, providers: payload.content }
        const historyEntry = createConfigHistoryEntry(currentFiles, authDecision.principal?.username, 'save-providers')
        await appendConfigHistoryEntry(historyEntry)
        await writeTextFile(paths.providersFile, payload.content)
        await reloadActiveBootstrap(paths)

        return writeJson(response, 200, {
          ok: true,
          file: paths.providersFile,
          restartRequired: false,
          hotReloaded: true,
          historyEntry: serializeConfigHistoryEntry(historyEntry),
          preview: buildConfigPreview(currentFiles, nextFiles),
          message: 'Saved providers.json and hot-reloaded providers.',
        })
      }

      if (request.method === 'POST' && configHistoryRollbackMatch) {
        const historyEntry = await getConfigHistoryEntry(decodeURIComponent(configHistoryRollbackMatch[1]))
        if (!historyEntry) {
          throw new ModelbankError('Config history entry not found', 'NOT_FOUND', 404)
        }
        validateModelsFileContent(historyEntry.files.models, paths.modelsFile)
        validateProvidersFileContent(historyEntry.files.providers, paths.providersFile)
        const currentFiles = await readConfigFilesSnapshot(paths)
        const rollbackCheckpoint = createConfigHistoryEntry(currentFiles, authDecision.principal?.username, 'rollback-checkpoint')
        await appendConfigHistoryEntry(rollbackCheckpoint)
        await writeTextFile(paths.envFile, historyEntry.files.env)
        await writeTextFile(paths.modelsFile, historyEntry.files.models)
        await writeTextFile(paths.providersFile, historyEntry.files.providers)
        applyEnvFileContent(currentFiles.env, historyEntry.files.env)
        await reloadActiveBootstrap(paths)

        return writeJson(response, 200, {
          ok: true,
          restoredFrom: serializeConfigHistoryEntry(historyEntry),
          checkpoint: serializeConfigHistoryEntry(rollbackCheckpoint),
          hotReloaded: true,
          preview: buildConfigPreview(currentFiles, historyEntry.files),
          message: 'Rolled configuration back and hot-reloaded runtime config.',
        })
      }
      if (request.method === 'POST' && requestUrl.pathname === '/v1/admin/logs/migrate') {
        const payload = await readAdminLogActionPayload(request)
        if (payload.action === 'jsonl-to-sqlite') {
          return writeJson(response, 200, {
            ok: true,
            result: await migrateJsonlToSqlite(),
          })
        }
        if (payload.action === 'sqlite-to-mysql-sql') {
          return writeJson(response, 200, {
            ok: true,
            result: await exportSqliteToMysqlSql(),
          })
        }
        if (payload.action === 'jsonl-to-mysql-sql') {
          return writeJson(response, 200, {
            ok: true,
            result: await exportJsonlToMysqlSql(),
          })
        }
        if (payload.action === 'mysql-sql-to-sqlite') {
          return writeJson(response, 200, {
            ok: true,
            result: await importMysqlSqlToSqlite(),
          })
        }
      }

      if (request.method === 'POST' && requestUrl.pathname === '/v1/admin/logs/prune') {
        const retentionDays = Number(process.env.MODELBANK_REQUEST_LOG_RETENTION_DAYS ?? 0)
        if (!Number.isFinite(retentionDays) || retentionDays <= 0) {
          throw new ModelbankError('Set MODELBANK_REQUEST_LOG_RETENTION_DAYS before running retention cleanup', 'BAD_REQUEST', 400)
        }
        return writeJson(response, 200, {
          ok: true,
          result: await pruneSqliteRequestLogs({ retentionDays }),
        })
      }

      if (request.method === 'GET' && requestUrl.pathname === '/v1/me/keys') {
        if (!authDecision?.principal?.userId) {
          throw new ModelbankError('Authenticated user context is required', 'AUTHORIZATION_FORBIDDEN', 403)
        }
        return writeJson(response, 200, {
          object: 'list',
          data: (await getUserWithKeys(authDecision.principal.userId)).apiKeys,
        })
      }

      if (request.method === 'POST' && requestUrl.pathname === '/v1/me/keys') {
        if (!authDecision?.principal?.userId) {
          throw new ModelbankError('Authenticated user context is required', 'AUTHORIZATION_FORBIDDEN', 403)
        }
        return writeJson(response, 201, {
          ok: true,
          result: await createApiKey(authDecision.principal.userId, readCreateUserKeyPayload(await readJson(request))),
        })
      }

      if (request.method === 'POST' && selfKeyRevokeMatch) {
        if (!authDecision?.principal?.userId) {
          throw new ModelbankError('Authenticated user context is required', 'AUTHORIZATION_FORBIDDEN', 403)
        }
        return writeJson(response, 200, {
          ok: true,
          apiKey: await revokeUserApiKey(authDecision.principal.userId, decodeURIComponent(selfKeyRevokeMatch[1])),
        })
      }

      if (request.method === 'DELETE' && selfKeyDeleteMatch) {
        if (!authDecision?.principal?.userId) {
          throw new ModelbankError('Authenticated user context is required', 'AUTHORIZATION_FORBIDDEN', 403)
        }
        return writeJson(response, 200, {
          ok: true,
          apiKey: await deleteUserApiKey(authDecision.principal.userId, decodeURIComponent(selfKeyDeleteMatch[1])),
        })
      }

      if (request.method === 'POST' && requestUrl.pathname === '/v1/me/password') {
        if (!authDecision?.principal?.userId) {
          throw new ModelbankError('Authenticated user context is required', 'AUTHORIZATION_FORBIDDEN', 403)
        }
        const payload = readChangePasswordPayload(await readJson(request))
        return writeJson(response, 200, {
          ok: true,
          object: 'auth.password',
          message: 'Password updated.',
          user: await changeUserPassword(authDecision.principal.userId, payload.currentPassword, payload.newPassword),
        })
      }

      if (request.method === 'GET' && requestUrl.pathname === '/v1/me/stats') {
        if (!authDecision?.principal?.userId) {
          throw new ModelbankError('Authenticated user context is required', 'AUTHORIZATION_FORBIDDEN', 403)
        }
        return writeJson(response, 200, {
          object: 'me.stats',
          principal: authDecision.principal,
          summary: await readUsageSummary({ userId: authDecision.principal.userId }),
        })
      }

      if (request.method === 'GET' && requestUrl.pathname === '/v1/me/billing') {
        if (!authDecision?.principal?.userId) {
          throw new ModelbankError('Authenticated user context is required', 'AUTHORIZATION_FORBIDDEN', 403)
        }
        return writeJson(response, 200, await buildBillingPayload(registry, { userId: authDecision.principal.userId }))
      }
      if (request.method === 'GET' && requestUrl.pathname === '/v1/admin/users') {
        return writeJson(response, 200, {
          object: 'list',
          data: await listUsersWithKeys(),
        })
      }

      if (request.method === 'POST' && requestUrl.pathname === '/v1/admin/users') {
        return writeJson(response, 201, {
          ok: true,
          user: await createUser(readCreateUserPayload(await readJson(request))),
        })
      }


      if (request.method === 'GET' && adminUserMatch) {
        const userId = decodeURIComponent(adminUserMatch[1])
        return writeJson(response, 200, {
          object: 'user.detail',
          user: await getUserWithKeys(userId),
          usage: await readUsageSummary({ userId }),
        })
      }
      if (request.method === 'PUT' && adminUserMatch) {
        return writeJson(response, 200, {
          ok: true,
          user: await updateUser(decodeURIComponent(adminUserMatch[1]), readUpdateUserPayload(await readJson(request))),
        })
      }

      if (request.method === 'POST' && adminUserKeyMatch) {
        return writeJson(response, 201, {
          ok: true,
          result: await createApiKey(decodeURIComponent(adminUserKeyMatch[1]), readCreateUserKeyPayload(await readJson(request))),
        })
      }

      if (request.method === 'POST' && adminKeyRevokeMatch) {
        return writeJson(response, 200, {
          ok: true,
          apiKey: await revokeApiKey(decodeURIComponent(adminKeyRevokeMatch[1])),
        })
      }

      if (request.method === 'DELETE' && adminKeyDeleteMatch) {
        return writeJson(response, 200, {
          ok: true,
          apiKey: await deleteApiKey(decodeURIComponent(adminKeyDeleteMatch[1])),
        })
      }

      if (request.method === 'GET' && requestUrl.pathname === '/v1/admin/billing') {
        return writeJson(response, 200, await buildBillingPayload(registry))
      }

      if (request.method === 'GET' && requestUrl.pathname === '/v1/models') {
        let visible: { models: ModelRegistration[]; defaultModel?: ModelRegistration }
        let availableIds = new Set<string>()

        try {
          visible = getVisibleModels(registry, providers, request)
          const allowedIds = new Set(visible.models.map((model) => model.id))
          const filteredProviders = filterProviderRegistryForTenant(providers, getTenantPolicy(tenantId))
          const runtimeProviders = createProvidersFromConfig(filteredProviders, readProviderOverrides(request, filteredProviders))
          const availableModels = getAvailableModels(createRegistryFromModels(visible.models), runtimeProviders)
          availableIds = new Set(availableModels.map((model) => model.id))
        } catch (error) {
          if (error instanceof ModelbankError && error.code === 'CONFIGURATION_ERROR') {
            visible = getVisibleModelsFromConfigOnly(registry, providers, request)
          } else {
            throw error
          }
        }

        const allowedIds = new Set(visible.models.map((model) => model.id))
        return writeJson(response, 200, {
          object: 'list',
          default_model: visible.defaultModel?.id,
          data: visible.models
            .filter((model) => allowedIds.has(model.id))
            .map((model) => serializeModel(model, availableIds.has(model.id))),
        })
      }

      if (request.method === 'GET' && requestUrl.pathname === '/v1/models/available') {
        const visible = getVisibleModels(registry, providers, request)
        const availableIds = new Set(visible.models.map((model) => model.id))
        return writeJson(response, 200, {
          object: 'list',
          default_model: visible.defaultModel?.id,
          data: visible.models.map((model) => serializeModel(model, availableIds.has(model.id))),
        })
      }

      if (request.method === 'GET' && requestUrl.pathname === '/v1/providers') {
        const filteredProviders = filterProviderRegistryForTenant(providers, getTenantPolicy(tenantId))
        const overrides = readProviderOverrides(request, filteredProviders)
        const runtimeProviders = createProvidersFromConfig(filteredProviders, overrides)
        const providerHealth = getProviderHealthStatuses(filteredProviders, overrides)
        return writeJson(response, 200, {
          object: 'list',
          data: filteredProviders.map((provider) =>
            serializeProvider(
              provider,
              Boolean(runtimeProviders[provider.id]),
              providerHealth.find((item) => item.provider === provider.id),
            ),
          ),
        })
      }

      if (request.method === 'GET' && requestUrl.pathname === '/v1/providers/health') {
        const filteredProviders = filterProviderRegistryForTenant(providers, getTenantPolicy(tenantId))
        return writeJson(response, 200, {
          object: 'list',
          data: getProviderHealthStatuses(filteredProviders, readProviderOverrides(request, filteredProviders)),
        })
      }

      if (request.method === 'GET' && requestUrl.pathname === '/v1/stats/models') {
        return writeJson(response, 200, {
          object: 'list',
          filters: statsQuery,
          data: await readModelUsageStats(statsQuery),
        })
      }

      if (request.method === 'GET' && requestUrl.pathname === '/v1/stats/models/daily') {
        return writeJson(response, 200, {
          object: 'list',
          filters: statsQuery,
          data: await readDailyModelUsageStats(statsQuery),
        })
      }

      if (request.method === 'GET' && requestUrl.pathname === '/v1/stats/tenants') {
        return writeJson(response, 200, {
          object: 'list',
          filters: statsQuery,
          data: await readTenantUsageStats(statsQuery),
        })
      }

      if (request.method === 'GET' && requestUrl.pathname === '/v1/stats/providers') {
        return writeJson(response, 200, {
          object: 'list',
          filters: statsQuery,
          data: await readProviderUsageStats(statsQuery),
        })
      }

      if (request.method === 'GET' && requestUrl.pathname === '/v1/stats/endpoints') {
        return writeJson(response, 200, {
          object: 'list',
          filters: statsQuery,
          data: await readEndpointUsageStats(statsQuery),
        })
      }

      if (request.method === 'GET' && requestUrl.pathname === '/v1/observability/errors') {
        return writeJson(response, 200, {
          object: 'list',
          filters: statsQuery,
          data: await readErrorTracking(statsQuery, { limit: readPositiveIntQuery(requestUrl, 'limit') }),
        })
      }

      if (request.method === 'GET' && requestUrl.pathname === '/v1/observability/slow-requests') {
        const thresholdMs = readPositiveIntQuery(requestUrl, 'thresholdMs')
        return writeJson(response, 200, {
          object: 'list',
          filters: statsQuery,
          thresholdMs: thresholdMs ?? Number(process.env.MODELBANK_SLOW_REQUEST_THRESHOLD_MS ?? 5000),
          data: await readSlowRequests(statsQuery, {
            limit: readPositiveIntQuery(requestUrl, 'limit'),
            thresholdMs,
          }),
        })
      }

      if (request.method === 'GET' && requestUrl.pathname === '/v1/observability/providers') {
        const slowThresholdMs = readPositiveIntQuery(requestUrl, 'slowThresholdMs')
        return writeJson(response, 200, {
          object: 'list',
          filters: statsQuery,
          slowThresholdMs: slowThresholdMs ?? Number(process.env.MODELBANK_SLOW_REQUEST_THRESHOLD_MS ?? 5000),
          data: await readProviderSlaStats(statsQuery, { slowThresholdMs }),
        })
      }

      if (request.method === 'GET' && requestUrl.pathname === '/v1/observability/routes') {
        return writeJson(response, 200, {
          object: 'list',
          filters: statsQuery,
          data: await readRouteAuditTrail(statsQuery, { limit: readPositiveIntQuery(requestUrl, 'limit') }),
        })
      }

      if (request.method === 'GET' && requestUrl.pathname === '/v1/observability/alerts') {
        return writeJson(response, 200, {
          object: 'list',
          filters: statsQuery,
          data: await readActiveAlerts(statsQuery, { limit: readPositiveIntQuery(requestUrl, 'limit') }),
        })
      }

      if (request.method === 'POST' && requestUrl.pathname === '/v1/route/preview') {
        const rawPayload = await readJson(request)
        const payload = normalizeRoutePreviewPayload(rawPayload)
        const normalizedPayload = resolveRequestModel(payload, registry, providers, request)
        validateChatRequest(normalizedPayload)
        const router = createRuntimeRouter(registry, providers, request)
        const resolution = router.resolve({
          model: normalizedPayload.model,
          requiredCapabilities: normalizedPayload.requiredCapabilities,
          metadata: normalizedPayload.metadata,
        })
        const visible = getVisibleModels(registry, providers, request)
        const filteredProviders = filterProviderRegistryForTenant(providers, getTenantPolicy(tenantId))
        const overrides = readProviderOverrides(request, filteredProviders)
        const runtimeProviders = createProvidersFromConfig(filteredProviders, overrides)
        const availableModels = getAvailableModels(createRegistryFromModels(visible.models), runtimeProviders)
        const availableIds = new Set(availableModels.map((model) => model.id))
        const providerHealth = getProviderHealthStatuses(filteredProviders, overrides)

        applyRouteDebugHeaders(response, {
          model: resolution.primary.id,
          provider: resolution.primary.provider,
          selectionMode: resolution.explanation.request.selectionMode,
        })

        return writeJson(response, 200, {
          object: 'route.preview',
          tenant: {
            id: tenantId,
            policy: getTenantPolicy(tenantId),
          },
          request: {
            requested_model: payload.model,
            normalized_model: normalizedPayload.model,
            required_capabilities: normalizedPayload.requiredCapabilities ?? [],
            stream: Boolean(normalizedPayload.stream),
            cost_preference: normalizedPayload.metadata?.modelbank_cost_preference,
            estimated_input_tokens: normalizedPayload.metadata?.modelbank_estimated_input_tokens,
            estimated_total_tokens: normalizedPayload.metadata?.modelbank_estimated_total_tokens,
          },
          route: {
            selectedModel: resolution.primary.id,
            provider: resolution.primary.provider,
            fallbackModels: resolution.fallbacks.map((model) => ({
              model: model.id,
              provider: model.provider,
            })),
            explanation: resolution.explanation,
          },
          visible: {
            models: visible.models.map((model) => serializeModel(model, availableIds.has(model.id))),
            providers: filteredProviders.map((provider) =>
              serializeProvider(
                provider,
                Boolean(runtimeProviders[provider.id]),
                providerHealth.find((item) => item.provider === provider.id),
              ),
            ),
          },
        })
      }
      if (request.method === 'POST' && requestUrl.pathname === '/v1/embeddings') {
        const payload = normalizeEmbeddingRequestPayload(await readJson(request))
        const normalizedPayload = resolveEmbeddingModel(payload, registry, providers, request)
        validateEmbeddingRequest(normalizedPayload)
        await enforceUsagePolicies({ endpoint: requestUrl.pathname, payload, principal: authDecision?.principal, tenantId })
        const router = createRuntimeRouter(registry, providers, request)
        const result = await router.embed(normalizedPayload)

        applyRouteDebugHeaders(response, {
          model: result.model.id,
          provider: result.provider,
          selectionMode: result.routeExplanation.request.selectionMode,
        })

        const successLogEntry = createSuccessLogEntry({
          requestId,
          tenantId,
          userId: authDecision?.principal?.userId,
          username: authDecision?.principal?.username,
          apiKeyId: authDecision?.principal?.apiKeyId,
          apiKeyLabel: authDecision?.principal?.apiKeyLabel,
          endpoint: requestUrl.pathname,
          model: normalizedPayload.model,
          provider: result.provider,
          stream: false,
          startedAt,
          usage: result.response.usage,
          attempts: result.attempts,
          route: buildRouteLogEntry(result.routeExplanation),
        })
        await appendRequestLog(successLogEntry)
        await recordCompletedUsage({
          requestId,
          recordedAt: successLogEntry.startedAt,
          principal: authDecision?.principal,
          tenantId,
          success: true,
          usage: result.response.usage,
          pricing: registry.get(normalizedPayload.model).pricing,
        })

        return writeJson(response, 200, {
          ...formatEmbeddingResponseForRequest(toOpenAiLikeEmbeddingResponse(result.response), normalizedPayload.encodingFormat),
          route: {
            selectedModel: result.model.id,
            provider: result.provider,
            attempts: result.attempts,
            explanation: result.routeExplanation,
          },
        })
      }
      if (request.method === 'POST' && requestUrl.pathname === '/v1/chat/completions') {
        const payload = enrichCapabilities((await readJson(request)) as ChatRequest)
        const normalizedPayload = resolveRequestModel(payload, registry, providers, request)
        validateChatRequest(normalizedPayload)
        await enforceUsagePolicies({ endpoint: requestUrl.pathname, payload, principal: authDecision?.principal, tenantId })
        const router = createRuntimeRouter(registry, providers, request)

        if (normalizedPayload.stream) {
          return writeChatCompletionsSse(response, router.chatStream(normalizedPayload), {
            requestId,
            tenantId,
            userId: authDecision?.principal?.userId,
            username: authDecision?.principal?.username,
            apiKeyId: authDecision?.principal?.apiKeyId,
            apiKeyLabel: authDecision?.principal?.apiKeyLabel,
            endpoint: requestUrl.pathname,
            model: normalizedPayload.model,
            pricing: registry.get(normalizedPayload.model).pricing,
            startedAt,
            route: readRouteLogFromMetadata(normalizedPayload.metadata),
          })
        }

        const result = await router.chat(normalizedPayload)
        applyRouteDebugHeaders(response, {
          model: result.model.id,
          provider: result.provider,
          selectionMode: result.routeExplanation.request.selectionMode,
        })
        const successLogEntry = createSuccessLogEntry({
          requestId,
          tenantId,
          userId: authDecision?.principal?.userId,
          username: authDecision?.principal?.username,
          apiKeyId: authDecision?.principal?.apiKeyId,
          apiKeyLabel: authDecision?.principal?.apiKeyLabel,
          endpoint: requestUrl.pathname,
          model: normalizedPayload.model,
          provider: result.provider,
          stream: false,
          startedAt,
          usage: result.response.usage,
          attempts: result.attempts,
          route: buildRouteLogEntry(result.routeExplanation),
        })
        await appendRequestLog(successLogEntry)
        await recordCompletedUsage({
          requestId,
          recordedAt: successLogEntry.startedAt,
          principal: authDecision?.principal,
          tenantId,
          success: true,
          usage: result.response.usage,
          pricing: registry.get(normalizedPayload.model).pricing,
        })
        return writeJson(response, 200, {
          ...toOpenAiLikeResponse(result.response),
          route: {
            selectedModel: result.model.id,
            provider: result.provider,
            attempts: result.attempts,
            explanation: result.routeExplanation,
          },
        })
      }

      if (request.method === 'POST' && requestUrl.pathname === '/v1/responses') {
        const payload = enrichCapabilities(normalizeResponsesRequest((await readJson(request)) as ResponsesRequest))
        const normalizedPayload = resolveRequestModel(payload, registry, providers, request)
        validateChatRequest(normalizedPayload)
        await enforceUsagePolicies({ endpoint: requestUrl.pathname, payload, principal: authDecision?.principal, tenantId })
        const router = createRuntimeRouter(registry, providers, request)

        if (normalizedPayload.stream) {
          return writeResponsesSse(response, router.chatStream(normalizedPayload), normalizedPayload.model, {
            requestId,
            tenantId,
            userId: authDecision?.principal?.userId,
            username: authDecision?.principal?.username,
            apiKeyId: authDecision?.principal?.apiKeyId,
            apiKeyLabel: authDecision?.principal?.apiKeyLabel,
            endpoint: requestUrl.pathname,
            pricing: registry.get(normalizedPayload.model).pricing,
            startedAt,
            route: readRouteLogFromMetadata(normalizedPayload.metadata),
          })
        }

        const result = await router.chat(normalizedPayload)
        applyRouteDebugHeaders(response, {
          model: result.model.id,
          provider: result.provider,
          selectionMode: result.routeExplanation.request.selectionMode,
        })
        const successLogEntry = createSuccessLogEntry({
          requestId,
          tenantId,
          userId: authDecision?.principal?.userId,
          username: authDecision?.principal?.username,
          apiKeyId: authDecision?.principal?.apiKeyId,
          apiKeyLabel: authDecision?.principal?.apiKeyLabel,
          endpoint: requestUrl.pathname,
          model: normalizedPayload.model,
          provider: result.provider,
          stream: false,
          startedAt,
          usage: result.response.usage,
          attempts: result.attempts,
          route: buildRouteLogEntry(result.routeExplanation),
        })
        await appendRequestLog(successLogEntry)
        await recordCompletedUsage({
          requestId,
          recordedAt: successLogEntry.startedAt,
          principal: authDecision?.principal,
          tenantId,
          success: true,
          usage: result.response.usage,
          pricing: registry.get(normalizedPayload.model).pricing,
        })
        return writeJson(response, 200, {
          ...toResponsesApiResponse(result.response),
          route: {
            selectedModel: result.model.id,
            provider: result.provider,
            attempts: result.attempts,
            explanation: result.routeExplanation,
          },
        })
      }

      if (request.method === 'POST' && requestUrl.pathname === '/v1/images/generations') {
        throw createCompatibilityStubError('images', 'generations', requestUrl.pathname)
      }

      if (request.method === 'POST' && requestUrl.pathname === '/v1/images/edits') {
        throw createCompatibilityStubError('images', 'edits', requestUrl.pathname)
      }

      if (request.method === 'POST' && requestUrl.pathname === '/v1/images/variations') {
        throw createCompatibilityStubError('images', 'variations', requestUrl.pathname)
      }

      if (request.method === 'POST' && requestUrl.pathname === '/v1/audio/transcriptions') {
        const payload = await readAudioUploadPayload(request)
        const result = await requestOpenAiCompatibleAudio({
          operation: 'transcriptions',
          payload,
          providerRegistry: providers,
          request,
          tenantId,
        })
        response.setHeader('x-modelbank-route-provider', result.providerId)
        return writeAudioOperationResponse(response, result)
      }

      if (request.method === 'POST' && requestUrl.pathname === '/v1/audio/translations') {
        const payload = await readAudioUploadPayload(request)
        const result = await requestOpenAiCompatibleAudio({
          operation: 'translations',
          payload,
          providerRegistry: providers,
          request,
          tenantId,
        })
        response.setHeader('x-modelbank-route-provider', result.providerId)
        return writeAudioOperationResponse(response, result)
      }

      if (request.method === 'POST' && requestUrl.pathname === '/v1/audio/speech') {
        throw createCompatibilityStubError('audio', 'speech', requestUrl.pathname)
      }

      if (request.method === 'GET' && requestUrl.pathname === '/v1/files') {
        const purposeFilter = requestUrl.searchParams.get('purpose')?.trim()
        const files = (await listStoredFiles())
          .filter((record) => canAccessStoredFile(record, authDecision?.principal))
          .filter((record) => !purposeFilter || record.purpose === purposeFilter)
        return writeJson(response, 200, {
          object: 'list',
          data: files.map(serializeStoredFile),
          has_more: false,
        })
      }

      if (request.method === 'POST' && requestUrl.pathname === '/v1/files') {
        const upload = await readFileUploadPayload(request)
        const record = await createStoredFile({
          id: `file-${randomUUID()}`,
          filename: upload.filename,
          purpose: upload.purpose,
          content: upload.content,
          contentType: upload.contentType,
          tenantId: authDecision?.principal?.tenantId ?? tenantId,
          userId: authDecision?.principal?.userId,
          username: authDecision?.principal?.username,
          apiKeyId: authDecision?.principal?.apiKeyId,
          apiKeyLabel: authDecision?.principal?.apiKeyLabel,
        })
        return writeJson(response, 200, serializeStoredFile(record))
      }

      if (request.method === 'GET' && fileContentMatch) {
        const fileId = decodeURIComponent(fileContentMatch[1] ?? '')
        const file = await requireAccessibleStoredFileContent(fileId, authDecision?.principal)
        return writeBinary(response, 200, file.content, {
          'content-type': file.record.contentType ?? 'application/octet-stream',
          'content-disposition': createAttachmentDisposition(file.record.filename),
          'cache-control': 'no-store',
        })
      }

      if (request.method === 'GET' && fileDetailMatch) {
        const fileId = decodeURIComponent(fileDetailMatch[1] ?? '')
        const record = await requireAccessibleStoredFile(fileId, authDecision?.principal)
        return writeJson(response, 200, serializeStoredFile(record))
      }

      if (request.method === 'DELETE' && fileDetailMatch) {
        const fileId = decodeURIComponent(fileDetailMatch[1] ?? '')
        const record = await requireAccessibleStoredFile(fileId, authDecision?.principal)
        await deleteStoredFile(record.id)
        return writeJson(response, 200, {
          id: record.id,
          object: 'file',
          deleted: true,
        })
      }

      return writeJson(response, 404, {
        error: {
          code: 'NOT_FOUND',
          message: 'Route not found',
        },
      })
    } catch (error) {
      const requestUrl = request.url ? new URL(request.url, 'http://localhost') : undefined
      const errorLogEntry = createErrorLogEntry({
        requestId,
        tenantId,
        userId: authDecision?.principal?.userId,
        username: authDecision?.principal?.username,
        apiKeyId: authDecision?.principal?.apiKeyId,
        apiKeyLabel: authDecision?.principal?.apiKeyLabel,
        endpoint: requestUrl?.pathname ?? 'unknown',
        startedAt,
        error,
      })
      await appendRequestLog(errorLogEntry)
      await recordCompletedUsage({
        requestId,
        recordedAt: errorLogEntry.startedAt,
        principal: authDecision?.principal,
        tenantId,
        success: false,
        usage: errorLogEntry.usage,
      })
      return handleError(response, error)
    }
  })
}

export async function runDryRunCheck(paths = resolveGatewayPaths()): Promise<BootstrapResult> {
  const bootstrap = await createBootstrap(paths)
  console.log('Dry run succeeded.')
  console.log(`Models config: ${bootstrap.paths.modelsFile}`)
  console.log(`Providers config: ${bootstrap.paths.providersFile}`)
  console.log(`Registered models: ${bootstrap.registry.list().length}`)
  console.log(`Registered providers: ${bootstrap.providers.length}`)
  console.log('Configuration is valid and ready to start.')
  return bootstrap
}
export async function startGatewayServer(port = Number(process.env.PORT ?? 8080)) {
  const paths = resolveGatewayPaths()
  const deployment = resolveDeploymentConfig(port)
  printStartupBanner(port, paths, deployment)

  try {
    const bootstrap = await createBootstrap(paths)
    const retentionResult = await applyRequestLogRetentionPolicy()
    const httpServer = createGatewayServer(Promise.resolve(bootstrap))
    const requestListener = httpServer.listeners('request')[0]
    const listenedServers: Array<import('node:http').Server | import('node:https').Server> = []
    let httpsServer: import('node:https').Server | undefined

    if (deployment.httpsEnabled) {
      if (!deployment.tlsCertFile || !deployment.tlsKeyFile) {
        throw new ModelbankError('HTTPS is enabled but MODELBANK_TLS_CERT_FILE or MODELBANK_TLS_KEY_FILE is missing', 'CONFIGURATION_ERROR', 500)
      }

      const [cert, key] = await Promise.all([
        readFile(deployment.tlsCertFile),
        readFile(deployment.tlsKeyFile),
      ])
      httpsServer = createHttpsServer({ cert, key }, requestListener as import('node:http').RequestListener)
    }

    if (deployment.httpEnabled) {
      await listenOnServer(httpServer, deployment.httpPort, deployment.host)
      listenedServers.push(httpServer)
    }

    if (httpsServer) {
      await listenOnServer(httpsServer, deployment.httpsPort ?? 8443, deployment.host)
      listenedServers.push(httpsServer)
    }

    const urls = resolveListeningUrls(deployment, deployment.httpEnabled ? httpServer : undefined, httpsServer)
    for (const url of urls) {
      console.log(`modelbank gateway listening on ${url}`)
    }
    console.log(`Loaded models from ${paths.modelsFile}`)
    console.log(`Loaded providers from ${paths.providersFile}`)
    if (retentionResult) {
      console.log(`Applied SQLite retention policy: deleted ${retentionResult.deletedRows} rows older than ${retentionResult.cutoffIso}`)
    }

    return {
      httpServer: deployment.httpEnabled ? httpServer : undefined,
      httpsServer,
      urls,
      async close() {
        await Promise.all(listenedServers.map((server) => closeServer(server)))
      },
    }
  } catch (error) {
    printStartupError(error, port, paths, deployment)
    throw error
  }
}

export async function createBootstrap(paths = resolveGatewayPaths()): Promise<BootstrapResult> {
  await Promise.all([ensureFile(paths.modelsFile), ensureFile(paths.providersFile)])
  const [modelConfig, providersConfig] = await Promise.all([
    loadModelRegistryConfig(paths.modelsFile),
    loadProviderRegistryConfig(paths.providersFile),
  ])

  validateGatewayConfig(modelConfig, providersConfig, paths)

  const registry = new ModelRegistry()
  registry.registerMany(modelConfig.models)

  return {
    registry,
    providers: providersConfig.providers,
    paths,
  }
}

function validateGatewayConfig(
  modelConfig: ModelRegistryConfig,
  providerConfig: ProviderRegistryConfig,
  paths: GatewayPaths,
) {
  const providerIds = new Set(providerConfig.providers.map((provider) => provider.id))

  for (const [index, model] of modelConfig.models.entries()) {
    const prefix = `${paths.modelsFile}: models[${index}]`

    if (!providerIds.has(model.provider)) {
      throw new ModelbankError(
        `${prefix}.provider references missing provider "${model.provider}" from ${paths.providersFile}`,
        'CONFIGURATION_ERROR',
        500,
      )
    }

    for (const [routeIndex, route] of (model.routes ?? []).entries()) {
      if (!providerIds.has(route.provider)) {
        throw new ModelbankError(
          `${prefix}.routes[${routeIndex}].provider references missing provider "${route.provider}" from ${paths.providersFile}`,
          'CONFIGURATION_ERROR',
          500,
        )
      }
    }
  }
}

async function ensureFile(filePath: string) {
  try {
    await access(filePath)
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'File is not accessible'
    throw new ModelbankError(`Required config file is missing or unreadable: ${filePath}`, 'CONFIGURATION_ERROR', 500, detail)
  }
}

function createRegistryFromModels(models: ModelRegistration[]) {
  const registry = new ModelRegistry()
  registry.registerMany(models)
  return registry
}

function serializeModel(model: ModelRegistration, available: boolean) {
  return {
    id: model.id,
    object: 'model',
    owned_by: model.provider,
    capabilities: model.capabilities,
    provider_model_id: model.providerModelId,
    context_window: model.contextWindow,
    max_output_tokens: model.maxOutputTokens,
    pricing: model.pricing,
    routes: model.routes,
    default: Boolean(model.default),
    available,
  }
}

function serializeProvider(provider: ProviderDescriptor, available: boolean, health?: ProviderHealth) {
  return {
    id: provider.id,
    object: 'provider',
    type: provider.type,
    display_name: provider.displayName,
    base_url: provider.baseUrl,
    api_key_env: provider.apiKeyEnv,
    available,
    health,
  }
}

function validateEmbeddingRequest(payload: Partial<EmbeddingRequest>): asserts payload is EmbeddingRequest {
  if (!payload || typeof payload !== 'object') {
    throw new ModelbankError('Request body must be a JSON object', 'BAD_REQUEST', 400)
  }

  if (!payload.model || typeof payload.model !== 'string') {
    throw new ModelbankError('model is required', 'BAD_REQUEST', 400)
  }

  const validInput = typeof payload.input === 'string' || (Array.isArray(payload.input) && payload.input.every((item) => typeof item === 'string'))
  if (!validInput) {
    throw new ModelbankError('input must be a string or array of strings', 'BAD_REQUEST', 400)
  }

  if (payload.encodingFormat && payload.encodingFormat !== 'float' && payload.encodingFormat !== 'base64') {
    throw new ModelbankError('encoding_format must be either float or base64', 'BAD_REQUEST', 400)
  }
}
function validateChatRequest(payload: Partial<ChatRequest>): asserts payload is ChatRequest {
  if (!payload || typeof payload !== 'object') {
    throw new ModelbankError('Request body must be a JSON object', 'BAD_REQUEST', 400)
  }

  if (!payload.model || typeof payload.model !== 'string') {
    throw new ModelbankError('model is required', 'BAD_REQUEST', 400)
  }

  if (!Array.isArray(payload.messages) || payload.messages.length === 0) {
    throw new ModelbankError('messages must be a non-empty array', 'BAD_REQUEST', 400)
  }
}

interface ConfigContentPayload {
  content: string
}

interface ConfigPreviewPayload {
  env?: string
  models?: string
  providers?: string
}

interface ConfigFilePreview {
  changed: boolean
  summary: string
  diff: string
}

interface LoginPayload {
  username: string
  password: string
}

interface ChangePasswordPayload {
  currentPassword: string
  newPassword: string
}

interface AuthPasswordChangePayload extends ChangePasswordPayload {
  username: string
}

interface GatewayUserWritePayload {
  username?: string
  displayName?: string
  role?: 'user' | 'operator' | 'admin'
  tenantId?: string | null
  password?: string
  disabled?: boolean
}

interface GatewayApiKeyWritePayload {
  label?: string
  role?: 'user' | 'operator' | 'admin'
  tenantId?: string
  expiresAt?: string
  limits?: UsageLimitPolicy
}

function readConfigContentPayload(payload: unknown, label: 'env' | 'models' | 'providers'): ConfigContentPayload {
  if (!payload || typeof payload !== 'object' || typeof (payload as { content?: unknown }).content !== 'string') {
    throw new ModelbankError(label + ' payload must include a string "content" field', 'BAD_REQUEST', 400)
  }
  return {
    content: (payload as { content: string }).content.replace(/^\uFEFF/, ''),
  }
}

function readConfigPreviewPayload(payload: unknown): ConfigPreviewPayload {
  if (!payload || typeof payload !== 'object') {
    throw new ModelbankError('Preview payload must be a JSON object', 'BAD_REQUEST', 400)
  }
  const record = payload as ConfigPreviewPayload
  return {
    env: typeof record.env === 'string' ? record.env.replace(/^\uFEFF/, '') : undefined,
    models: typeof record.models === 'string' ? record.models.replace(/^\uFEFF/, '') : undefined,
    providers: typeof record.providers === 'string' ? record.providers.replace(/^\uFEFF/, '') : undefined,
  }
}

async function readTextFile(filePath: string): Promise<string> {
  return (await readFile(filePath, 'utf8')).replace(/^\uFEFF/, '')
}

async function readOptionalTextFile(filePath: string): Promise<string> {
  try {
    return await readTextFile(filePath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return ''
    }
    throw error
  }
}

async function readConfigFilesSnapshot(paths: GatewayPaths): Promise<ConfigFilesSnapshot> {
  return {
    env: await readOptionalTextFile(paths.envFile),
    models: await readTextFile(paths.modelsFile),
    providers: await readTextFile(paths.providersFile),
  }
}

function mergeConfigFilesSnapshot(currentFiles: ConfigFilesSnapshot, payload: ConfigPreviewPayload): ConfigFilesSnapshot {
  return {
    env: payload.env ?? currentFiles.env,
    models: payload.models ?? currentFiles.models,
    providers: payload.providers ?? currentFiles.providers,
  }
}

async function writeTextFile(filePath: string, content: string): Promise<void> {
  await writeFile(filePath, content, 'utf8')
}

function parseModelConfigContent(raw: string, filePath: string): ModelRegistryConfig {
  const parsed = parseConfigJsonContent(raw, filePath)
  validateModelRegistryConfig(parsed as ModelRegistryConfig, filePath)
  return parsed as ModelRegistryConfig
}

function parseProviderConfigContent(raw: string, filePath: string): ProviderRegistryConfig {
  const parsed = parseConfigJsonContent(raw, filePath)
  validateProviderRegistryConfig(parsed as ProviderRegistryConfig, filePath)
  return parsed as ProviderRegistryConfig
}

function parseConfigJsonContent(raw: string, filePath: string): unknown {
  try {
    return JSON.parse(raw)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Invalid JSON'
    throw new ModelbankError(filePath + ': ' + message, 'BAD_REQUEST', 400, error)
  }
}

function validateModelsFileContent(raw: string, filePath: string): void {
  try {
    validateModelRegistryConfig(parseConfigJsonContent(raw, filePath) as ModelRegistryConfig, filePath)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Invalid models config'
    throw new ModelbankError(message, 'BAD_REQUEST', 400, error)
  }
}

function validateProvidersFileContent(raw: string, filePath: string): void {
  try {
    validateProviderRegistryConfig(parseConfigJsonContent(raw, filePath) as ProviderRegistryConfig, filePath)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Invalid providers config'
    throw new ModelbankError(message, 'BAD_REQUEST', 400, error)
  }
}

function createConfigHistoryEntry(files: ConfigFilesSnapshot, actor: string | undefined, action: string) {
  return {
    id: randomUUID(),
    createdAt: new Date().toISOString(),
    actor,
    action,
    files,
  }
}

function serializeConfigHistoryEntry(entry: { id: string; createdAt: string; actor?: string; action: string; files: ConfigFilesSnapshot }) {
  return {
    id: entry.id,
    createdAt: entry.createdAt,
    actor: entry.actor,
    action: entry.action,
    summary: summarizeConfigFiles(entry.files),
  }
}

function summarizeConfigSnapshot(files: ConfigFilesSnapshot) {
  return {
    summary: summarizeConfigFiles(files),
    envKeys: Object.keys(parseEnvFileContent(files.env)).sort(),
    models: parseNamedEntries(files.models, 'models'),
    providers: parseNamedEntries(files.providers, 'providers'),
  }
}

function summarizeConfigFiles(files: ConfigFilesSnapshot): string {
  const modelCount = parseCount(files.models, 'models')
  const providerCount = parseCount(files.providers, 'providers')
  const envCount = files.env.split(/\r?\n/).filter((line) => line.trim() && !line.trim().startsWith('#')).length
  return modelCount + ' models, ' + providerCount + ' providers, ' + envCount + ' env vars'
}

function parseCount(raw: string, key: 'models' | 'providers'): number {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    return Array.isArray(parsed[key]) ? parsed[key].length : 0
  } catch {
    return 0
  }
}

function parseNamedEntries(raw: string, key: 'models' | 'providers'): string[] {
  try {
    const parsed = JSON.parse(raw) as Record<string, Array<Record<string, unknown>>>
    const entries = Array.isArray(parsed[key]) ? parsed[key] : []
    return entries.map((entry) => String(entry.id || '').trim()).filter(Boolean).sort()
  } catch {
    return []
  }
}

function hasConfigChanges(before: ConfigFilesSnapshot, after: ConfigFilesSnapshot): boolean {
  return before.env !== after.env || before.models !== after.models || before.providers !== after.providers
}

function buildConfigPreview(before: ConfigFilesSnapshot, after: ConfigFilesSnapshot): Record<keyof ConfigFilesSnapshot, ConfigFilePreview> {
  return {
    env: buildSingleConfigPreview(before.env, after.env, 'env'),
    models: buildSingleConfigPreview(before.models, after.models, 'models'),
    providers: buildSingleConfigPreview(before.providers, after.providers, 'providers'),
  }
}

function buildSingleConfigPreview(before: string, after: string, kind: keyof ConfigFilesSnapshot): ConfigFilePreview {
  if (before === after) {
    return {
      changed: false,
      summary: 'No changes',
      diff: 'No changes',
    }
  }
  if (kind === 'models' || kind === 'providers') {
    return {
      changed: true,
      summary: summarizeStructuredDiff(before, after, kind),
      diff: buildLineDiff(before, after),
    }
  }
  return {
    changed: true,
    summary: summarizeEnvDiff(before, after),
    diff: buildLineDiff(before, after),
  }
}

function summarizeStructuredDiff(before: string, after: string, kind: 'models' | 'providers'): string {
  try {
    const beforeMap = toNamedConfigMap(before, kind)
    const afterMap = toNamedConfigMap(after, kind)
    const added = [...afterMap.keys()].filter((key) => !beforeMap.has(key))
    const removed = [...beforeMap.keys()].filter((key) => !afterMap.has(key))
    const updated = [...afterMap.keys()].filter((key) => beforeMap.has(key) && beforeMap.get(key) !== afterMap.get(key))
    return ['Added: ' + (added.join(', ') || '-'), 'Updated: ' + (updated.join(', ') || '-'), 'Removed: ' + (removed.join(', ') || '-')].join(' | ')
  } catch {
    return 'Structured changes detected'
  }
}

function summarizeEnvDiff(before: string, after: string): string {
  const beforeMap = parseEnvFileContent(before)
  const afterMap = parseEnvFileContent(after)
  const added = Object.keys(afterMap).filter((key) => !(key in beforeMap))
  const removed = Object.keys(beforeMap).filter((key) => !(key in afterMap))
  const updated = Object.keys(afterMap).filter((key) => key in beforeMap && beforeMap[key] !== afterMap[key])
  return ['Added: ' + (added.join(', ') || '-'), 'Updated: ' + (updated.join(', ') || '-'), 'Removed: ' + (removed.join(', ') || '-')].join(' | ')
}

function toNamedConfigMap(raw: string, key: 'models' | 'providers'): Map<string, string> {
  const parsed = JSON.parse(raw) as Record<string, Array<Record<string, unknown>>>
  const entries = Array.isArray(parsed[key]) ? parsed[key] : []
  return new Map(entries.map((entry) => [String(entry.id), JSON.stringify(entry)]))
}

function buildLineDiff(before: string, after: string): string {
  const beforeLines = before.split(/\r?\n/)
  const afterLines = after.split(/\r?\n/)
  const lines: string[] = []
  let left = 0
  let right = 0

  while (left < beforeLines.length || right < afterLines.length) {
    const beforeLine = beforeLines[left]
    const afterLine = afterLines[right]
    if (beforeLine === afterLine) {
      if (beforeLine !== undefined) {
        lines.push('  ' + beforeLine)
      }
      left += 1
      right += 1
      continue
    }

    const nextBefore = beforeLines[left + 1]
    const nextAfter = afterLines[right + 1]

    if (nextBefore === afterLine) {
      lines.push('- ' + (beforeLine ?? ''))
      left += 1
      continue
    }
    if (beforeLine === nextAfter) {
      lines.push('+ ' + (afterLine ?? ''))
      right += 1
      continue
    }

    if (beforeLine !== undefined) {
      lines.push('- ' + beforeLine)
      left += 1
    }
    if (afterLine !== undefined) {
      lines.push('+ ' + afterLine)
      right += 1
    }
  }

  return lines.slice(0, 240).join('\n')
}

function readLoginPayload(payload: unknown): LoginPayload {
  const username = typeof (payload as { username?: unknown })?.username === 'string'
    ? (payload as { username: string }).username.trim()
    : ''
  const password = typeof (payload as { password?: unknown })?.password === 'string'
    ? (payload as { password: string }).password
    : ''

  if (!username || !password) {
    throw new ModelbankError('Login payload must include non-empty username and password fields', 'BAD_REQUEST', 400)
  }

  return { username, password }
}

function readChangePasswordPayload(payload: unknown): ChangePasswordPayload {
  const currentPassword = typeof (payload as { currentPassword?: unknown })?.currentPassword === 'string'
    ? (payload as { currentPassword: string }).currentPassword
    : ''
  const newPassword = typeof (payload as { newPassword?: unknown })?.newPassword === 'string'
    ? (payload as { newPassword: string }).newPassword
    : ''

  if (!currentPassword || !newPassword) {
    throw new ModelbankError('Password change payload must include currentPassword and newPassword', 'BAD_REQUEST', 400)
  }

  return { currentPassword, newPassword }
}

function readAuthPasswordChangePayload(payload: unknown): AuthPasswordChangePayload {
  const username = typeof (payload as { username?: unknown })?.username === 'string'
    ? (payload as { username: string }).username.trim()
    : ''
  const passwordPayload = readChangePasswordPayload(payload)

  if (!username) {
    throw new ModelbankError('Password change payload must include username', 'BAD_REQUEST', 400)
  }

  return {
    username,
    currentPassword: passwordPayload.currentPassword,
    newPassword: passwordPayload.newPassword,
  }
}

function readCreateUserPayload(payload: unknown): { username: string; displayName?: string; role?: 'user' | 'operator' | 'admin'; tenantId?: string; password: string } {
  const parsed = readGatewayUserWritePayload(payload)
  if (!parsed.username || !parsed.password) {
    throw new ModelbankError('Create user payload must include username and password', 'BAD_REQUEST', 400)
  }

  return {
    username: parsed.username,
    displayName: parsed.displayName,
    role: parsed.role,
    tenantId: parsed.tenantId ?? undefined,
    password: parsed.password,
  }
}

function readUpdateUserPayload(payload: unknown): { displayName?: string; role?: 'user' | 'operator' | 'admin'; tenantId?: string | null; disabled?: boolean; password?: string } {
  const parsed = readGatewayUserWritePayload(payload)
  return {
    displayName: parsed.displayName,
    role: parsed.role,
    tenantId: parsed.tenantId,
    disabled: parsed.disabled,
    password: parsed.password,
  }
}

function readCreateUserKeyPayload(payload: unknown): GatewayApiKeyWritePayload {
  if (!payload || typeof payload !== 'object') {
    return {}
  }

  const record = payload as GatewayApiKeyWritePayload
  return {
    label: normalizeOptionalString(record.label),
    role: normalizeRoleValue(record.role),
    tenantId: normalizeOptionalString(record.tenantId),
    expiresAt: normalizeOptionalString(record.expiresAt),
    limits: readUsageLimitPolicy(record),
  }
}

function readGatewayUserWritePayload(payload: unknown): GatewayUserWritePayload {
  if (!payload || typeof payload !== 'object') {
    throw new ModelbankError('User payload must be a JSON object', 'BAD_REQUEST', 400)
  }

  const record = payload as GatewayUserWritePayload
  return {
    username: normalizeOptionalString(record.username),
    displayName: normalizeOptionalString(record.displayName),
    role: normalizeRoleValue(record.role),
    tenantId: record.tenantId === null ? null : normalizeOptionalString(record.tenantId),
    password: typeof record.password === 'string' ? record.password : undefined,
    disabled: typeof record.disabled === 'boolean' ? record.disabled : undefined,
  }
}

function normalizeRoleValue(value: unknown): 'user' | 'operator' | 'admin' | undefined {
  if (value === 'user' || value === 'operator' || value === 'admin') {
    return value
  }
  return undefined
}

function normalizeOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function readUsageLimitPolicy(value: { limits?: unknown; requestLimit?: unknown; tokenLimit?: unknown; rateLimitPerMinute?: unknown }): UsageLimitPolicy | undefined {
  const source = value && typeof value.limits === 'object' ? value.limits as Record<string, unknown> : value as Record<string, unknown>
  const requestLimit = readPositiveInteger(source.requestLimit)
  const tokenLimit = readPositiveInteger(source.tokenLimit)
  const rateLimitPerMinute = readPositiveInteger(source.rateLimitPerMinute)
  if (requestLimit === undefined && tokenLimit === undefined && rateLimitPerMinute === undefined) {
    return undefined
  }
  return { requestLimit, tokenLimit, rateLimitPerMinute }
}

function readPositiveInteger(value: unknown): number | undefined {
  if (value == null || value === '') {
    return undefined
  }
  const numberValue = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN
  if (!Number.isFinite(numberValue) || numberValue <= 0) {
    throw new ModelbankError('Usage limits must be positive numbers when provided', 'BAD_REQUEST', 400)
  }
  return Math.round(numberValue)
}
function applyEnvFileContent(previousContent: string, nextContent: string): void {
  const previousValues = parseEnvFileContent(previousContent)
  const nextValues = parseEnvFileContent(nextContent)
  for (const key of Object.keys(previousValues)) {
    if (!(key in nextValues)) {
      delete process.env[key]
    }
  }
  for (const [key, value] of Object.entries(nextValues)) {
    process.env[key] = value
  }
}
function parseEnvFileContent(content: string): Record<string, string> {
  const values: Record<string, string> = {}
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }
    const separatorIndex = trimmed.indexOf('=')
    if (separatorIndex <= 0) {
      continue
    }
    const key = trimmed.slice(0, separatorIndex).trim()
    let value = trimmed.slice(separatorIndex + 1).trim()
    if (!key) {
      continue
    }
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    values[key] = value
  }
  return values
}

async function readFileUploadPayload(request: import('node:http').IncomingMessage): Promise<{
  filename: string
  purpose: string
  contentType?: string
  content: Buffer
}> {
  const contentTypeHeader = Array.isArray(request.headers['content-type'])
    ? request.headers['content-type'][0]
    : request.headers['content-type']

  if (typeof contentTypeHeader === 'string' && contentTypeHeader.toLowerCase().includes('multipart/form-data')) {
    const boundary = readMultipartBoundary(contentTypeHeader)
    const body = await readRawBody(request)
    const parsed = parseMultipartFormDataBody(body, boundary)
    const filePart = parsed.files.find((part) => part.name === 'file') ?? parsed.files[0]
    const purpose = parsed.fields.purpose?.trim()

    if (!filePart) {
      throw new ModelbankError('multipart upload must include a file field', 'BAD_REQUEST', 400)
    }
    if (!purpose) {
      throw new ModelbankError('purpose is required', 'BAD_REQUEST', 400)
    }

    return {
      filename: filePart.filename ?? 'upload.bin',
      purpose,
      contentType: filePart.contentType,
      content: filePart.content,
    }
  }

  const payload = (await readJson(request)) as {
    filename?: unknown
    purpose?: unknown
    content?: unknown
    encoding?: unknown
    contentType?: unknown
  }

  if (typeof payload.filename !== 'string' || !payload.filename.trim()) {
    throw new ModelbankError('filename is required', 'BAD_REQUEST', 400)
  }
  if (typeof payload.purpose !== 'string' || !payload.purpose.trim()) {
    throw new ModelbankError('purpose is required', 'BAD_REQUEST', 400)
  }
  if (typeof payload.content !== 'string') {
    throw new ModelbankError('content must be a string', 'BAD_REQUEST', 400)
  }

  const encoding = payload.encoding === 'base64' ? 'base64' : 'utf8'
  return {
    filename: payload.filename.trim(),
    purpose: payload.purpose.trim(),
    contentType: typeof payload.contentType === 'string' && payload.contentType.trim() ? payload.contentType.trim() : undefined,
    content: Buffer.from(payload.content, encoding),
  }
}

function readMultipartBoundary(contentTypeHeader: string) {
  const match = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentTypeHeader)
  const boundary = match?.[1] ?? match?.[2]
  if (!boundary) {
    throw new ModelbankError('multipart boundary is missing', 'BAD_REQUEST', 400)
  }
  return boundary.trim()
}

function parseMultipartFormDataBody(body: Buffer, boundary: string): {
  fields: Record<string, string>
  files: Array<{ name: string; filename?: string; contentType?: string; content: Buffer }>
} {
  const fields: Record<string, string> = {}
  const files: Array<{ name: string; filename?: string; contentType?: string; content: Buffer }> = []
  const raw = body.toString('latin1')

  for (const segment of raw.split('--' + boundary)) {
    let part = segment
    if (!part || part === '--' || part === '--\r\n') {
      continue
    }
    if (part.startsWith('\r\n')) {
      part = part.slice(2)
    }
    if (part.endsWith('\r\n')) {
      part = part.slice(0, -2)
    }
    if (part.endsWith('--')) {
      part = part.slice(0, -2)
    }
    if (!part.trim()) {
      continue
    }

    const separatorIndex = part.indexOf('\r\n\r\n')
    if (separatorIndex === -1) {
      continue
    }

    const headerBlock = part.slice(0, separatorIndex)
    const contentBlock = part.slice(separatorIndex + 4)
    const headers: Record<string, string> = {}
    for (const line of headerBlock.split('\r\n')) {
      const index = line.indexOf(':')
      if (index === -1) {
        continue
      }
      headers[line.slice(0, index).trim().toLowerCase()] = line.slice(index + 1).trim()
    }
    const disposition = headers['content-disposition'] ?? ''
    const nameMatch = /name="([^"]+)"/i.exec(disposition)
    const filenameMatch = /filename="([^"]*)"/i.exec(disposition)
    const fieldName = nameMatch?.[1]
    if (!fieldName) {
      continue
    }

    const content = Buffer.from(contentBlock, 'latin1')
    if (filenameMatch) {
      files.push({
        name: fieldName,
        filename: filenameMatch[1],
        contentType: headers['content-type'],
        content,
      })
      continue
    }

    fields[fieldName] = content.toString('utf8')
  }

  return { fields, files }
}

function readRawBody(request: import('node:http').IncomingMessage): Promise<Buffer> {
  return new Promise((resolvePromise, reject) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    })
    request.on('end', () => {
      resolvePromise(Buffer.concat(chunks))
    })
    request.on('error', reject)
  })
}
function readForm(request: import('node:http').IncomingMessage): Promise<Record<string, string>> {
  return new Promise((resolvePromise, reject) => {
    let body = ''

    request.setEncoding('utf8')
    request.on('data', (chunk) => {
      body += chunk
    })
    request.on('end', () => {
      try {
        const params = new URLSearchParams(body)
        const values: Record<string, string> = {}
        for (const [key, value] of params.entries()) {
          values[key] = value
        }
        resolvePromise(values)
      } catch (error) {
        reject(new ModelbankError('Invalid form body', 'BAD_REQUEST', 400, error))
      }
    })
    request.on('error', reject)
  })
}
function readJson(request: import('node:http').IncomingMessage): Promise<unknown> {
  return new Promise((resolvePromise, reject) => {
    let body = ''

    request.setEncoding('utf8')
    request.on('data', (chunk) => {
      body += chunk
    })
    request.on('end', () => {
      try {
        resolvePromise(body ? JSON.parse(body) : {})
      } catch (error) {
        reject(new ModelbankError('Invalid JSON body', 'BAD_REQUEST', 400, error))
      }
    })
    request.on('error', reject)
  })
}

function writeJson(response: import('node:http').ServerResponse, status: number, payload: unknown) {
  response.statusCode = status
  response.setHeader('content-type', 'application/json; charset=utf-8')
  response.end(JSON.stringify(payload, null, 2))
}

function writeRedirect(response: import('node:http').ServerResponse, location: string) {
  response.statusCode = 303
  response.setHeader('location', location)
  response.end()
}
function writeHtml(response: import('node:http').ServerResponse, status: number, payload: string) {
  response.statusCode = status
  response.setHeader('content-type', 'text/html; charset=utf-8')
  response.setHeader('cache-control', 'no-store')
  response.end(payload)
}
function writeBinary(
  response: import('node:http').ServerResponse,
  status: number,
  payload: Buffer,
  headers: Record<string, string> = {},
) {
  response.statusCode = status
  for (const [header, value] of Object.entries(headers)) {
    response.setHeader(header, value)
  }
  response.setHeader('content-length', String(payload.byteLength))
  response.end(payload)
}

function writeAudioOperationResponse(
  response: import('node:http').ServerResponse,
  payload: { status: number; contentType?: string; body: Buffer; json?: unknown },
) {
  if (payload.json !== undefined) {
    return writeJson(response, payload.status, payload.json)
  }

  return writeBinary(response, payload.status, payload.body, {
    'content-type': payload.contentType ?? 'text/plain; charset=utf-8',
    'cache-control': 'no-store',
  })
}


interface StreamLogContext {
  requestId: string
  tenantId?: string
  userId?: string
  username?: string
  apiKeyId?: string
  apiKeyLabel?: string
  endpoint: string
  model: string
  pricing?: { inputPer1M?: number; outputPer1M?: number }
  startedAt: number
  route?: RequestLogEntry['route']
}

async function writeChatCompletionsSse(
  response: import('node:http').ServerResponse,
  chunks: AsyncIterable<{ chunk: ChatStreamChunk; provider: string; attempts: string[] }>,
  context: StreamLogContext,
) {
  response.statusCode = 200
  response.setHeader('content-type', 'text/event-stream; charset=utf-8')
  response.setHeader('cache-control', 'no-cache, no-transform')
  response.setHeader('connection', 'keep-alive')

  let lastChunk: ChatStreamChunk | undefined
  let lastProvider: string | undefined
  let attempts: string[] | undefined

  try {
    for await (const item of chunks) {
      lastChunk = item.chunk
      lastProvider = item.provider
      attempts = item.attempts
      response.write(`data: ${JSON.stringify(toOpenAiLikeStreamChunk(item.chunk))}\n\n`)
    }

    const successLogEntry = createSuccessLogEntry({
      requestId: context.requestId,
      tenantId: context.tenantId,
      userId: context.userId,
      username: context.username,
      apiKeyId: context.apiKeyId,
      apiKeyLabel: context.apiKeyLabel,
      endpoint: context.endpoint,
      model: context.model,
      provider: lastProvider,
      stream: true,
      startedAt: context.startedAt,
      usage: lastChunk?.usage,
      attempts,
      route: context.route,
    })
    await appendRequestLog(successLogEntry)
    await recordCompletedUsage({
      requestId: context.requestId,
      recordedAt: successLogEntry.startedAt,
      principal: context,
      tenantId: context.tenantId,
      success: true,
      usage: lastChunk?.usage,
      pricing: context.pricing,
    })

    response.write('data: [DONE]\n\n')
    response.end()
  } catch (error) {
    const errorLogEntry = createErrorLogEntry({
      requestId: context.requestId,
      tenantId: context.tenantId,
      userId: context.userId,
      username: context.username,
      apiKeyId: context.apiKeyId,
      apiKeyLabel: context.apiKeyLabel,
      endpoint: context.endpoint,
      model: context.model,
      provider: lastProvider,
      stream: true,
      startedAt: context.startedAt,
      usage: lastChunk?.usage,
      attempts,
      route: context.route,
      error,
      code: 'STREAM_ERROR',
    })
    await appendRequestLog(errorLogEntry)
    await recordCompletedUsage({
      requestId: context.requestId,
      recordedAt: errorLogEntry.startedAt,
      principal: context,
      tenantId: context.tenantId,
      success: false,
      usage: lastChunk?.usage,
      pricing: context.pricing,
    })

    const message = error instanceof Error ? error.message : 'Streaming failed'
    response.write(`data: ${JSON.stringify({ error: { code: 'STREAM_ERROR', message } })}\n\n`)
    response.write('data: [DONE]\n\n')
    response.end()
  }
}

async function writeResponsesSse(
  response: import('node:http').ServerResponse,
  chunks: AsyncIterable<{ chunk: ChatStreamChunk; provider: string; attempts: string[] }>,
  model: string,
  context: Omit<StreamLogContext, 'model'>,
) {
  response.statusCode = 200
  response.setHeader('content-type', 'text/event-stream; charset=utf-8')
  response.setHeader('cache-control', 'no-cache, no-transform')
  response.setHeader('connection', 'keep-alive')

  let created = false
  let responseId: string = randomUUID()
  let lastChunk: ChatStreamChunk | undefined
  let lastProvider: string | undefined
  let attempts: string[] | undefined
  let assistantText = ''
  let assistantOutputIndex: number | undefined
  let nextOutputIndex = 0
  const toolCallsByIndex = new Map<number, { index: number; callId: string; name: string; arguments: string; outputIndex: number; announced: boolean }>()

  const emitCreated = () => {
    if (created) {
      return
    }

    writeSseEvent(response, 'response.created', {
      type: 'response.created',
      response: { id: responseId, object: 'response', model, status: 'in_progress' },
    })
    writeSseEvent(response, 'response.in_progress', {
      type: 'response.in_progress',
      response: { id: responseId, object: 'response', model, status: 'in_progress' },
    })
    created = true
  }

  try {
    for await (const item of chunks) {
      lastChunk = item.chunk
      lastProvider = item.provider
      attempts = item.attempts
      responseId = item.chunk.id || responseId
      emitCreated()

      if (item.chunk.delta.content) {
        if (assistantOutputIndex === undefined) {
          assistantOutputIndex = nextOutputIndex
          nextOutputIndex += 1
          writeSseEvent(response, 'response.output_item.added', {
            type: 'response.output_item.added',
            response_id: responseId,
            output_index: assistantOutputIndex,
            item: buildResponsesMessageOutputItem(responseId, assistantOutputIndex, '', 'in_progress'),
          })
          writeSseEvent(response, 'response.content_part.added', {
            type: 'response.content_part.added',
            response_id: responseId,
            output_index: assistantOutputIndex,
            content_index: 0,
            part: { type: 'output_text', text: '' },
          })
        }

        assistantText += item.chunk.delta.content
        writeSseEvent(response, 'response.output_text.delta', {
          type: 'response.output_text.delta',
          response_id: responseId,
          output_index: assistantOutputIndex,
          content_index: 0,
          delta: item.chunk.delta.content,
        })
      }

      for (const toolCallDelta of item.chunk.delta.toolCalls ?? []) {
        const index = typeof toolCallDelta.index === 'number' ? toolCallDelta.index : toolCallsByIndex.size
        let state = toolCallsByIndex.get(index)
        if (!state) {
          state = {
            index,
            callId: toolCallDelta.id ?? `call_${index}`,
            name: '',
            arguments: '',
            outputIndex: nextOutputIndex,
            announced: false,
          }
          nextOutputIndex += 1
          toolCallsByIndex.set(index, state)
        }

        if (toolCallDelta.id) {
          state.callId = toolCallDelta.id
        }

        if (toolCallDelta.function?.name) {
          state.name = toolCallDelta.function.name
        }

        if (!state.announced && state.name) {
          state.announced = true
          writeSseEvent(response, 'response.output_item.added', {
            type: 'response.output_item.added',
            response_id: responseId,
            output_index: state.outputIndex,
            item: buildResponsesFunctionCallOutputItem(responseId, state.outputIndex, {
              callId: state.callId,
              name: state.name,
              arguments: state.arguments,
            }, 'in_progress'),
          })
        }

        if (toolCallDelta.function?.arguments) {
          state.arguments += toolCallDelta.function.arguments
          writeSseEvent(response, 'response.function_call_arguments.delta', {
            type: 'response.function_call_arguments.delta',
            response_id: responseId,
            output_index: state.outputIndex,
            call_id: state.callId,
            delta: toolCallDelta.function.arguments,
          })
        }
      }
    }

    emitCreated()

    const finalizedToolCalls = [...toolCallsByIndex.values()].sort((left, right) => left.index - right.index)
    for (const toolCall of finalizedToolCalls) {
      if (!toolCall.name) {
        toolCall.name = `tool_${toolCall.index}`
      }
    }

    const finalResponse = toResponsesApiResponse({
      id: responseId,
      model,
      provider: lastProvider ?? 'unknown',
      choices: [
        {
          index: 0,
          finishReason: lastChunk?.finishReason ?? (finalizedToolCalls.length > 0 ? 'tool_calls' : 'stop'),
          message: {
            role: 'assistant',
            content: assistantText,
            toolCalls: finalizedToolCalls.map((toolCall) => ({
              id: toolCall.callId,
              type: 'function',
              function: {
                name: toolCall.name,
                arguments: toolCall.arguments,
              },
            })),
          },
        },
      ],
      usage: lastChunk?.usage,
    })

    const successLogEntry = createSuccessLogEntry({
      requestId: context.requestId,
      tenantId: context.tenantId,
      userId: context.userId,
      username: context.username,
      apiKeyId: context.apiKeyId,
      apiKeyLabel: context.apiKeyLabel,
      endpoint: context.endpoint,
      model,
      provider: lastProvider,
      stream: true,
      startedAt: context.startedAt,
      usage: lastChunk?.usage,
      attempts,
      route: context.route,
    })
    await appendRequestLog(successLogEntry)
    await recordCompletedUsage({
      requestId: context.requestId,
      recordedAt: successLogEntry.startedAt,
      principal: context,
      tenantId: context.tenantId,
      success: true,
      usage: lastChunk?.usage,
      pricing: context.pricing,
    })

    if (assistantOutputIndex !== undefined) {
      writeSseEvent(response, 'response.output_text.done', {
        type: 'response.output_text.done',
        response_id: responseId,
        output_index: assistantOutputIndex,
        content_index: 0,
        text: assistantText,
      })
      writeSseEvent(response, 'response.output_item.done', {
        type: 'response.output_item.done',
        response_id: responseId,
        output_index: assistantOutputIndex,
        item: buildResponsesMessageOutputItem(responseId, assistantOutputIndex, assistantText, 'completed'),
      })
    }

    for (const toolCall of finalizedToolCalls) {
      if (!toolCall.announced) {
        writeSseEvent(response, 'response.output_item.added', {
          type: 'response.output_item.added',
          response_id: responseId,
          output_index: toolCall.outputIndex,
          item: buildResponsesFunctionCallOutputItem(responseId, toolCall.outputIndex, {
            callId: toolCall.callId,
            name: toolCall.name,
            arguments: '',
          }, 'in_progress'),
        })
      }

      writeSseEvent(response, 'response.function_call_arguments.done', {
        type: 'response.function_call_arguments.done',
        response_id: responseId,
        output_index: toolCall.outputIndex,
        call_id: toolCall.callId,
        arguments: toolCall.arguments,
      })
      writeSseEvent(response, 'response.output_item.done', {
        type: 'response.output_item.done',
        response_id: responseId,
        output_index: toolCall.outputIndex,
        item: buildResponsesFunctionCallOutputItem(responseId, toolCall.outputIndex, {
          callId: toolCall.callId,
          name: toolCall.name,
          arguments: toolCall.arguments,
        }, 'completed'),
      })
    }

    writeSseEvent(response, 'response.completed', {
      type: 'response.completed',
      response: finalResponse,
    })
    response.write('data: [DONE]\n\n')
    response.end()
  } catch (error) {
    const errorLogEntry = createErrorLogEntry({
      requestId: context.requestId,
      tenantId: context.tenantId,
      userId: context.userId,
      username: context.username,
      apiKeyId: context.apiKeyId,
      apiKeyLabel: context.apiKeyLabel,
      endpoint: context.endpoint,
      model,
      provider: lastProvider,
      stream: true,
      startedAt: context.startedAt,
      usage: lastChunk?.usage,
      attempts,
      route: context.route,
      error,
      code: 'STREAM_ERROR',
    })
    await appendRequestLog(errorLogEntry)
    await recordCompletedUsage({
      requestId: context.requestId,
      recordedAt: errorLogEntry.startedAt,
      principal: context,
      tenantId: context.tenantId,
      success: false,
      usage: lastChunk?.usage,
      pricing: context.pricing,
    })

    const message = error instanceof Error ? error.message : 'Streaming failed'
    writeSseEvent(response, 'response.failed', {
      type: 'response.failed',
      response: { id: responseId, object: 'response', model, status: 'failed' },
      error: { code: 'STREAM_ERROR', message },
    })
    response.write('data: [DONE]\n\n')
    response.end()
  }
}

function handleError(response: import('node:http').ServerResponse, error: unknown) {
  if (error instanceof ModelbankError) {
    return writeJson(response, error.status, {
      error: {
        code: error.code,
        message: error.message,
        details: error.details,
      },
    })
  }

  const message = error instanceof Error ? error.message : 'Unknown error'
  return writeJson(response, 500, {
    error: {
      code: 'INTERNAL_ERROR',
      message,
    },
  })
}

function getRequestUrl(request: import('node:http').IncomingMessage): URL {
  if (!request.url) {
    throw new ModelbankError('Malformed request', 'BAD_REQUEST', 400)
  }

  return new URL(request.url, 'http://localhost')
}

function parseStatsQuery(url: URL): StatsQuery {
  const from = readDateQuery(url, 'from')
  const to = readDateQuery(url, 'to')
  const provider = readOptionalQuery(url, 'provider')
  const tenant = readOptionalQuery(url, 'tenant')

  if (from && to && Date.parse(from) > Date.parse(to)) {
    throw new ModelbankError('Query parameter "from" must be earlier than or equal to "to"', 'BAD_REQUEST', 400)
  }

  return { from, to, provider, tenant }
}

function readDateQuery(url: URL, name: 'from' | 'to'): string | undefined {
  const value = url.searchParams.get(name)
  if (!value) {
    return undefined
  }

  if (Number.isNaN(Date.parse(value))) {
    throw new ModelbankError(`Query parameter "${name}" must be a valid date or datetime`, 'BAD_REQUEST', 400)
  }

  return value
}

function readOptionalQuery(url: URL, name: 'provider' | 'tenant'): string | undefined {
  const value = url.searchParams.get(name)?.trim()
  if (!value) {
    return undefined
  }
  return value
}

function readPositiveIntQuery(url: URL, name: string): number | undefined {
  const raw = url.searchParams.get(name)?.trim()
  if (!raw) {
    return undefined
  }
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new ModelbankError(`Query parameter "${name}" must be a positive number`, 'BAD_REQUEST', 400)
  }
  return Math.round(parsed)
}

function normalizeRoutePreviewPayload(payload: unknown): ChatRequest {
  if (payload && typeof payload === 'object' && 'input' in (payload as Record<string, unknown>)) {
    return enrichCapabilities(normalizeResponsesRequest(payload as ResponsesRequest))
  }

  return enrichCapabilities(payload as ChatRequest)
}

function applyRouteDebugHeaders(
  response: import('node:http').ServerResponse,
  route: { model: string; provider: string; selectionMode: string },
) {
  response.setHeader('x-modelbank-route-model', route.model)
  response.setHeader('x-modelbank-route-provider', route.provider)
  response.setHeader('x-modelbank-selection-mode', route.selectionMode)
}

function buildRouteLogEntry(explanation?: {
  strategy?: string
  request?: { selectionMode?: string; selectionReasons?: string[] }
}): RequestLogEntry['route'] {
  const reasons = (explanation?.request?.selectionReasons ?? []).filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
  const selectionMode = explanation?.request?.selectionMode?.trim()
  const strategy = explanation?.strategy?.trim()
  if (!selectionMode && !strategy && reasons.length === 0) {
    return undefined
  }
  return {
    selectionMode: selectionMode || undefined,
    strategy: strategy || undefined,
    reasons,
  }
}

function readRouteLogFromMetadata(metadata?: Record<string, string>): RequestLogEntry['route'] {
  if (!metadata) {
    return undefined
  }
  const rawReasons = metadata.modelbank_selection_reasons?.split('|').map((item) => item.trim()).filter(Boolean) ?? []
  const selectionMode = metadata.modelbank_selection_mode?.trim()
  if (!selectionMode && rawReasons.length === 0) {
    return undefined
  }
  return {
    selectionMode: selectionMode || undefined,
    reasons: rawReasons,
  }
}

async function readAudioUploadPayload(request: import('node:http').IncomingMessage): Promise<{
  model: string
  prompt?: string
  language?: string
  responseFormat?: string
  temperature?: string
  file: { filename: string; contentType?: string; content: Buffer }
}> {
  const contentTypeHeader = readRequestHeaderValue(request, 'content-type')

  if (contentTypeHeader?.toLowerCase().includes('multipart/form-data')) {
    const boundary = readMultipartBoundary(contentTypeHeader)
    const body = await readRawBody(request)
    const parsed = parseMultipartFormDataBody(body, boundary)
    const filePart = parsed.files.find((part) => part.name === 'file') ?? parsed.files[0]
    const model = parsed.fields.model?.trim()
    if (!filePart) {
      throw new ModelbankError('audio upload must include a file field', 'BAD_REQUEST', 400)
    }
    if (!model) {
      throw new ModelbankError('model is required', 'BAD_REQUEST', 400)
    }
    return {
      model,
      prompt: parsed.fields.prompt?.trim() || undefined,
      language: parsed.fields.language?.trim() || undefined,
      responseFormat: parsed.fields.response_format?.trim() || undefined,
      temperature: parsed.fields.temperature?.trim() || undefined,
      file: {
        filename: filePart.filename ?? 'audio.bin',
        contentType: filePart.contentType,
        content: filePart.content,
      },
    }
  }

  const payload = (await readJson(request)) as {
    model?: unknown
    prompt?: unknown
    language?: unknown
    response_format?: unknown
    temperature?: unknown
    filename?: unknown
    contentType?: unknown
    content?: unknown
    encoding?: unknown
  }

  if (typeof payload.model !== 'string' || !payload.model.trim()) {
    throw new ModelbankError('model is required', 'BAD_REQUEST', 400)
  }
  if (typeof payload.filename !== 'string' || !payload.filename.trim()) {
    throw new ModelbankError('filename is required', 'BAD_REQUEST', 400)
  }
  if (typeof payload.content !== 'string') {
    throw new ModelbankError('content must be a string', 'BAD_REQUEST', 400)
  }

  return {
    model: payload.model.trim(),
    prompt: typeof payload.prompt === 'string' && payload.prompt.trim() ? payload.prompt.trim() : undefined,
    language: typeof payload.language === 'string' && payload.language.trim() ? payload.language.trim() : undefined,
    responseFormat: typeof payload.response_format === 'string' && payload.response_format.trim() ? payload.response_format.trim() : undefined,
    temperature: payload.temperature == null || payload.temperature === '' ? undefined : String(payload.temperature),
    file: {
      filename: payload.filename.trim(),
      contentType: typeof payload.contentType === 'string' && payload.contentType.trim() ? payload.contentType.trim() : undefined,
      content: Buffer.from(payload.content, payload.encoding === 'base64' ? 'base64' : 'utf8'),
    },
  }
}

async function requestOpenAiCompatibleAudio(input: {
  operation: 'transcriptions' | 'translations'
  payload: Awaited<ReturnType<typeof readAudioUploadPayload>>
  providerRegistry: ProviderDescriptor[]
  request: import('node:http').IncomingMessage
  tenantId?: string
}): Promise<{ status: number; providerId: string; contentType?: string; body: Buffer; json?: unknown }> {
  const provider = resolveAudioProvider(input.providerRegistry, input.request, input.tenantId)
  const form = new FormData()
  form.append('model', input.payload.model)
  form.append('file', new Blob([input.payload.file.content], { type: input.payload.file.contentType ?? 'application/octet-stream' }), input.payload.file.filename)
  if (input.payload.prompt) form.append('prompt', input.payload.prompt)
  if (input.payload.language && input.operation === 'transcriptions') form.append('language', input.payload.language)
  if (input.payload.responseFormat) form.append('response_format', input.payload.responseFormat)
  if (input.payload.temperature) form.append('temperature', input.payload.temperature)

  const upstreamResponse = await fetch(provider.baseUrl + '/v1/audio/' + input.operation, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + provider.apiKey },
    body: form,
  })

  const contentType = upstreamResponse.headers.get('content-type') ?? undefined
  const body = Buffer.from(await upstreamResponse.arrayBuffer())
  if (!upstreamResponse.ok) {
    const detail = parseAudioErrorDetail(body, contentType)
    throw new ModelbankError('[' + provider.id + '] audio ' + input.operation + ' request failed with ' + upstreamResponse.status, 'PROVIDER_REQUEST_FAILED', upstreamResponse.status, detail)
  }

  const isJson = contentType?.toLowerCase().includes('application/json') ?? false
  return {
    status: upstreamResponse.status,
    providerId: provider.id,
    contentType,
    body,
    json: isJson ? JSON.parse(body.toString('utf8')) : undefined,
  }
}

function resolveAudioProvider(
  providerRegistry: ProviderDescriptor[],
  request: import('node:http').IncomingMessage,
  tenantId?: string,
) {
  const tenantPolicy = getTenantPolicy(tenantId)
  const filteredProviders = filterProviderRegistryForTenant(providerRegistry, tenantPolicy)
  const overrides = readProviderOverrides(request, filteredProviders)
  const explicitProviderId = readRequestHeaderValue(request, 'x-modelbank-audio-provider') ?? readRequestHeaderValue(request, 'x-audio-provider')
  const descriptor = (explicitProviderId
    ? filteredProviders.find((item) => item.id === explicitProviderId)
    : filteredProviders.find((item) => item.type === 'openai-compatible'))

  if (!descriptor) {
    throw new ModelbankError('No compatible audio provider is available for this request', 'CONFIGURATION_ERROR', 500)
  }
  if (descriptor.type !== 'openai-compatible') {
    throw new ModelbankError('Selected audio provider must be openai-compatible', 'BAD_REQUEST', 400)
  }

  const override = overrides[descriptor.id]
  const apiKey = override?.apiKey ?? descriptor.apiKey ?? (descriptor.apiKeyEnv ? process.env[descriptor.apiKeyEnv] : undefined) ?? process.env.OPENAI_API_KEY
  const baseUrl = (override?.baseUrl ?? descriptor.baseUrl ?? process.env.OPENAI_BASE_URL ?? 'https://api.openai.com').replace(/\/$/, '')

  if (!apiKey) {
    throw new ModelbankError('Audio provider ' + descriptor.id + ' is missing an API key', 'CONFIGURATION_ERROR', 500)
  }

  return { id: descriptor.id, apiKey, baseUrl }
}

function parseAudioErrorDetail(body: Buffer, contentType?: string) {
  try {
    if (contentType?.toLowerCase().includes('application/json')) {
      return JSON.parse(body.toString('utf8'))
    }
  } catch {
    return body.toString('utf8')
  }
  return body.toString('utf8')
}

function readRequestHeaderValue(request: import('node:http').IncomingMessage, name: string) {
  const value = request.headers[name.toLowerCase()]
  return Array.isArray(value) ? value[0] : value
}
function serializeStoredFile(record: StoredFileRecord) {
  return {
    id: record.id,
    object: 'file',
    bytes: record.bytes,
    created_at: record.createdAt,
    filename: record.filename,
    purpose: record.purpose,
    status: record.status,
  }
}

function canAccessStoredFile(record: StoredFileRecord, principal?: GatewayAuthPrincipal) {
  if (!principal) {
    return true
  }

  if (principal.role === 'admin' || principal.role === 'operator') {
    return true
  }

  if (record.tenantId && principal.tenantId) {
    return record.tenantId === principal.tenantId
  }

  if (record.userId && principal.userId) {
    return record.userId === principal.userId
  }

  if (record.apiKeyId && principal.apiKeyId) {
    return record.apiKeyId === principal.apiKeyId
  }

  return !record.tenantId && !record.userId && !record.apiKeyId
}

async function requireAccessibleStoredFile(fileId: string, principal?: GatewayAuthPrincipal) {
  const record = await getStoredFile(fileId)
  if (!record) {
    throw new ModelbankError('File not found', 'NOT_FOUND', 404)
  }
  if (!canAccessStoredFile(record, principal)) {
    throw new ModelbankError('You do not have access to this file', 'AUTHORIZATION_FORBIDDEN', 403)
  }
  return record
}

async function requireAccessibleStoredFileContent(fileId: string, principal?: GatewayAuthPrincipal) {
  const payload = await readStoredFileContent(fileId)
  if (!payload) {
    throw new ModelbankError('File not found', 'NOT_FOUND', 404)
  }
  if (!canAccessStoredFile(payload.record, principal)) {
    throw new ModelbankError('You do not have access to this file', 'AUTHORIZATION_FORBIDDEN', 403)
  }
  return payload
}

function createAttachmentDisposition(filename: string) {
  const fallback = filename.replace(/["\\\r\n]/g, '_') || 'download.bin'
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`
}
function normalizeEmbeddingRequestPayload(payload: unknown): EmbeddingRequest {
  if (!payload || typeof payload !== 'object') {
    return payload as EmbeddingRequest
  }

  const raw = payload as Record<string, unknown>
  return {
    ...raw,
    encodingFormat:
      typeof raw.encodingFormat === 'string'
        ? (raw.encodingFormat as EmbeddingRequest['encodingFormat'])
        : typeof raw.encoding_format === 'string'
          ? (raw.encoding_format as EmbeddingRequest['encodingFormat'])
          : undefined,
  } as EmbeddingRequest
}

function formatEmbeddingResponseForRequest(
  payload: ReturnType<typeof toOpenAiLikeEmbeddingResponse>,
  encodingFormat?: EmbeddingRequest['encodingFormat'],
) {
  if (encodingFormat !== 'base64') {
    return payload
  }

  return {
    ...payload,
    data: payload.data.map((item) => ({
      ...item,
      embedding: typeof item.embedding === 'string' ? item.embedding : encodeEmbeddingVectorAsBase64(item.embedding),
    })),
  }
}

function encodeEmbeddingVectorAsBase64(values: number[]) {
  const buffer = Buffer.allocUnsafe(values.length * 4)
  for (let index = 0; index < values.length; index += 1) {
    buffer.writeFloatLE(values[index] ?? 0, index * 4)
  }
  return buffer.toString('base64')
}

function createCompatibilityStubError(
  family: 'images' | 'audio' | 'files',
  operation: string,
  endpoint: string,
) {
  return new ModelbankError(
    `OpenAI-compatible ${family} endpoint is not implemented yet`,
    'NOT_IMPLEMENTED',
    501,
    {
      family,
      operation,
      endpoint,
      compatibility: 'explicit_stub',
      recommended_action: 'Implement a provider-backed store/adapter before exposing this endpoint publicly.',
    },
  )
}

function writeSseEvent(
  response: import('node:http').ServerResponse,
  event: string,
  payload: Record<string, unknown>,
) {
  response.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`)
}

function createResponsesOutputItemId(responseId: string, outputIndex: number) {
  return `${responseId}:output_${outputIndex}`
}

function buildResponsesMessageOutputItem(
  responseId: string,
  outputIndex: number,
  text: string,
  status: 'in_progress' | 'completed',
) {
  return {
    id: createResponsesOutputItemId(responseId, outputIndex),
    type: 'message',
    role: 'assistant',
    status,
    content: [
      {
        type: 'output_text',
        text,
      },
    ],
  }
}

function buildResponsesFunctionCallOutputItem(
  responseId: string,
  outputIndex: number,
  toolCall: { callId: string; name: string; arguments: string },
  status: 'in_progress' | 'completed',
) {
  return {
    id: createResponsesOutputItemId(responseId, outputIndex),
    type: 'function_call',
    call_id: toolCall.callId,
    name: toolCall.name,
    arguments: toolCall.arguments,
    status,
  }
}

function createSuccessLogEntry(params: {  requestId: string
  tenantId?: string
  userId?: string
  username?: string
  apiKeyId?: string
  apiKeyLabel?: string
  endpoint: string
  model: string
  provider?: string
  stream: boolean
  startedAt: number
  usage?: RequestLogEntry['usage']
  attempts?: string[]
  route?: RequestLogEntry['route']
}): RequestLogEntry {
  return {
    requestId: params.requestId,
    tenantId: params.tenantId,
    userId: params.userId,
    username: params.username,
    apiKeyId: params.apiKeyId,
    apiKeyLabel: params.apiKeyLabel,
    endpoint: params.endpoint,
    model: params.model,
    provider: params.provider,
    success: true,
    stream: params.stream,
    startedAt: new Date(params.startedAt).toISOString(),
    durationMs: Date.now() - params.startedAt,
    usage: params.usage,
    attempts: params.attempts,
    route: params.route,
  }
}

function createErrorLogEntry(params: {
  requestId: string
  tenantId?: string
  userId?: string
  username?: string
  apiKeyId?: string
  apiKeyLabel?: string
  endpoint: string
  startedAt: number
  model?: string
  provider?: string
  stream?: boolean
  usage?: RequestLogEntry['usage']
  attempts?: string[]
  route?: RequestLogEntry['route']
  error: unknown
  code?: string
}): RequestLogEntry {
  const message = params.error instanceof Error ? params.error.message : 'Unknown error'
  const code = params.code ?? (params.error instanceof ModelbankError ? params.error.code : 'INTERNAL_ERROR')

  return {
    requestId: params.requestId,
    tenantId: params.tenantId,
    userId: params.userId,
    username: params.username,
    apiKeyId: params.apiKeyId,
    apiKeyLabel: params.apiKeyLabel,
    endpoint: params.endpoint,
    model: params.model ?? 'unknown',
    provider: params.provider,
    success: false,
    stream: Boolean(params.stream),
    startedAt: new Date(params.startedAt).toISOString(),
    durationMs: Date.now() - params.startedAt,
    usage: params.usage,
    attempts: params.attempts,
    route: params.route,
    error: {
      code,
      category: classifyErrorCategory(code, message),
      message,
    },
  }
}

async function enforceUsagePolicies(params: {
  endpoint: string
  payload: unknown
  principal?: { apiKeyId?: string; apiKeyLabel?: string; limits?: UsageLimitPolicy }
  tenantId?: string
}) {
  const projectedTokens = estimateRequestTokens(params.payload, params.endpoint)
  const snapshots = await getCurrentBillingSnapshots()

  if (params.principal?.apiKeyId && params.principal.limits) {
    const keySnapshot = snapshots.apiKeys[params.principal.apiKeyId]
    const violation = evaluateUsagePolicy({
      currentPeriod: {
        totalRequests: Number(keySnapshot?.totalRequests ?? 0),
        totalTokens: Number(keySnapshot?.totalTokens ?? 0),
      },
      currentRateCount: Number(keySnapshot?.rateWindowCount ?? 0),
      limits: params.principal.limits,
      projectedRequestCount: 1,
      projectedTokens,
    })
    if (violation) {
      throw createUsageLimitError('api key ' + (params.principal.apiKeyLabel || params.principal.apiKeyId), violation)
    }
  }

  const tenantLimits = getTenantPolicy(params.tenantId)?.limits
  if (params.tenantId && tenantLimits) {
    const tenantSnapshot = snapshots.tenants[params.tenantId]
    const violation = evaluateUsagePolicy({
      currentPeriod: {
        totalRequests: Number(tenantSnapshot?.totalRequests ?? 0),
        totalTokens: Number(tenantSnapshot?.totalTokens ?? 0),
      },
      currentRateCount: Number(tenantSnapshot?.rateWindowCount ?? 0),
      limits: tenantLimits,
      projectedRequestCount: 1,
      projectedTokens,
    })
    if (violation) {
      throw createUsageLimitError('tenant ' + params.tenantId, violation)
    }
  }
}

function createUsageLimitError(scope: string, violation: { kind: 'request_limit' | 'token_limit' | 'rate_limit'; limit: number; used: number; projected: number }) {
  const messages = {
    request_limit: scope + ' exceeded its monthly request quota.',
    token_limit: scope + ' exceeded its monthly token quota.',
    rate_limit: scope + ' exceeded its per-minute rate limit.',
  }
  return new ModelbankError(messages[violation.kind], 'RATE_LIMITED', 429, {
    scope,
    type: violation.kind,
    limit: violation.limit,
    used: violation.used,
    projected: violation.projected,
  })
}

async function buildBillingPayload(registry: ModelRegistry, options: { userId?: string } = {}) {
  const window = resolveCurrentBillingWindow()
  const entries = await getRequestLogStore().read({ from: window.from, to: window.to, userId: options.userId })
  const tenantLimits = Object.fromEntries(Object.entries(getTenantPolicies()).flatMap(([tenantId, policy]) => policy?.limits ? [[tenantId, policy.limits]] : []))
  const users = await listUsersWithKeys()
  const visibleUsers = options.userId ? users.filter((user) => user.id === options.userId) : users
  const apiKeyLimits = Object.fromEntries(visibleUsers.flatMap((user) => (user.apiKeys || []).flatMap((apiKey) => apiKey.limits ? [[apiKey.id, apiKey.limits]] : [])))
  const snapshots = await getCurrentBillingSnapshots()
  const report = buildBillingReport({
    window,
    entries,
    models: registry.list(),
    tenantLimits,
    apiKeyLimits,
  })

  const apiKeys = options.userId
    ? report.apiKeys.filter((item) => item.userId === options.userId)
    : report.apiKeys

  return {
    object: options.userId ? 'billing.me' : 'billing.report',
    window,
    summary: report.summary,
    models: report.models,
    providers: report.providers,
    tenants: options.userId ? report.tenants.filter((item) => visibleUsers.some((user) => user.tenantId && user.tenantId === item.tenantId)) : report.tenants,
    apiKeys: apiKeys.map((item) => ({
      ...item,
      runtime: snapshots.apiKeys[item.apiKeyId] || null,
    })),
  }
}

async function recordCompletedUsage(params: {
  requestId: string
  recordedAt?: string
  principal?: { apiKeyId?: string; apiKeyLabel?: string; userId?: string; username?: string }
  tenantId?: string
  success: boolean
  usage?: RequestLogEntry['usage']
  pricing?: { inputPer1M?: number; outputPer1M?: number }
}) {
  await recordBillingUsage({
    requestId: params.requestId,
    recordedAt: params.recordedAt,
    apiKeyId: params.principal?.apiKeyId,
    apiKeyLabel: params.principal?.apiKeyLabel,
    userId: params.principal?.userId,
    username: params.principal?.username,
    tenantId: params.tenantId,
    success: params.success,
    inputTokens: params.usage?.inputTokens,
    outputTokens: params.usage?.outputTokens,
    totalTokens: params.usage?.totalTokens,
    costUsd: calculateUsageCostUsd(params.pricing, params.usage),
  })
}

interface DeploymentConfig {
  host: string
  httpEnabled: boolean
  httpsEnabled: boolean
  httpPort: number
  httpsPort?: number
  publicBaseUrl?: string
  tlsCertFile?: string
  tlsKeyFile?: string
}

function resolveDeploymentConfig(httpPort = Number(process.env.PORT ?? 8080)): DeploymentConfig {
  const host = process.env.MODELBANK_HOST ?? process.env.HOST ?? '0.0.0.0'
  const tlsCertFile = process.env.MODELBANK_TLS_CERT_FILE ? resolve(process.env.MODELBANK_TLS_CERT_FILE) : undefined
  const tlsKeyFile = process.env.MODELBANK_TLS_KEY_FILE ? resolve(process.env.MODELBANK_TLS_KEY_FILE) : undefined
  const httpsPort = Number(process.env.MODELBANK_HTTPS_PORT ?? process.env.HTTPS_PORT ?? 8443)
  const hasTlsFiles = Boolean(tlsCertFile && tlsKeyFile)

  return {
    host,
    httpEnabled: readBooleanEnv('MODELBANK_HTTP_ENABLED', true),
    httpsEnabled: readBooleanEnv('MODELBANK_HTTPS_ENABLED', hasTlsFiles) || hasTlsFiles,
    httpPort,
    httpsPort,
    publicBaseUrl: process.env.MODELBANK_PUBLIC_BASE_URL,
    tlsCertFile,
    tlsKeyFile,
  }
}

function serializeDeploymentConfig(config: DeploymentConfig) {
  return {
    host: config.host,
    httpEnabled: config.httpEnabled,
    httpsEnabled: config.httpsEnabled,
    httpPort: config.httpPort,
    httpsPort: config.httpsPort,
    publicBaseUrl: config.publicBaseUrl,
    access: buildConfiguredAccessUrls(config),
  }
}

function printStartupBanner(port: number, paths: GatewayPaths, deployment: DeploymentConfig) {
  console.log('Starting modelbank gateway...')
  console.log(`Port: ${port}`)
  console.log(`Host: ${deployment.host}`)
  console.log(`HTTP enabled: ${deployment.httpEnabled}`)
  console.log(`HTTPS enabled: ${deployment.httpsEnabled}`)
  console.log(`Models config: ${paths.modelsFile}`)
  console.log(`Providers config: ${paths.providersFile}`)
}

function printStartupError(error: unknown, port: number, paths: GatewayPaths, deployment: DeploymentConfig) {
  const message = error instanceof Error ? error.message : 'Unknown error'
  console.error('Failed to start modelbank gateway.')
  console.error(`Port: ${port}`)
  console.error(`Host: ${deployment.host}`)
  console.error(`Models config: ${paths.modelsFile}`)
  console.error(`Providers config: ${paths.providersFile}`)
  console.error(`Reason: ${message}`)

  if (error instanceof ModelbankError && error.code === 'CONFIGURATION_ERROR') {
    console.error('Checklist:')
    console.error(`- Verify ${paths.modelsFile} and ${paths.providersFile} exist and contain valid JSON.`)
    console.error('- Check required fields such as model id, provider, providerModelId, capabilities, and provider apiKey/apiKeyEnv.')
    console.error('- Ensure every model provider and route provider exists in providers.json.')
    console.error('- Ensure at least one provider API key is configured through apiKey or its apiKeyEnv variable.')
    console.error('- If HTTPS is enabled, ensure MODELBANK_TLS_CERT_FILE and MODELBANK_TLS_KEY_FILE point to readable PEM files.')
  }
}

function readBooleanEnv(name: string, fallback: boolean): boolean {
  const value = process.env[name]
  if (!value) {
    return fallback
  }

  const normalized = value.trim().toLowerCase()
  if (['1', 'true', 'yes', 'on'].includes(normalized)) {
    return true
  }
  if (['0', 'false', 'no', 'off'].includes(normalized)) {
    return false
  }
  return fallback
}

async function listenOnServer(server: import('node:http').Server | import('node:https').Server, port: number, host: string): Promise<void> {
  await new Promise<void>((resolvePromise, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => {
      server.off('error', reject)
      resolvePromise()
    })
  })
}

async function closeServer(server: import('node:http').Server | import('node:https').Server): Promise<void> {
  await new Promise<void>((resolvePromise, reject) => {
    server.close((error) => {
      if (error) {
        reject(error)
        return
      }
      resolvePromise()
    })
  })
}

function resolveListeningUrls(
  config: DeploymentConfig,
  httpServer?: import('node:http').Server,
  httpsServer?: import('node:https').Server,
): string[] {
  const urls: string[] = []
  const host = getDisplayHost(config.host)
  const httpAddress = httpServer?.address()
  const httpsAddress = httpsServer?.address()

  if (httpAddress && typeof httpAddress === 'object') {
    urls.push(`http://${host}:${httpAddress.port}`)
  } else if (config.httpEnabled) {
    urls.push(`http://${host}:${config.httpPort}`)
  }

  if (httpsAddress && typeof httpsAddress === 'object') {
    urls.push(`https://${host}:${httpsAddress.port}`)
  } else if (config.httpsEnabled && config.httpsPort) {
    urls.push(`https://${host}:${config.httpsPort}`)
  }

  if (config.publicBaseUrl) {
    urls.push(config.publicBaseUrl)
  }

  return [...new Set(urls)]
}

function buildConfiguredAccessUrls(config: DeploymentConfig): string[] {
  const host = getDisplayHost(config.host)
  const urls: string[] = []

  if (config.httpEnabled) {
    urls.push(`http://${host}:${config.httpPort}`)
  }
  if (config.httpsEnabled && config.httpsPort) {
    urls.push(`https://${host}:${config.httpsPort}`)
  }
  if (config.publicBaseUrl) {
    urls.push(config.publicBaseUrl)
  }

  return urls
}

function readAdminLogActionPayload(request: import('node:http').IncomingMessage): Promise<{ action: 'jsonl-to-sqlite' | 'sqlite-to-mysql-sql' | 'jsonl-to-mysql-sql' | 'mysql-sql-to-sqlite' }> {
  return readJson(request).then((payload) => {
    const action = typeof (payload as { action?: unknown })?.action === 'string'
      ? (payload as { action: string }).action
      : 'jsonl-to-sqlite'

    if (action === 'jsonl-to-sqlite' || action === 'sqlite-to-mysql-sql' || action === 'jsonl-to-mysql-sql' || action === 'mysql-sql-to-sqlite') {
      return { action }
    }

    throw new ModelbankError('Unsupported log migration action', 'BAD_REQUEST', 400)
  })
}

function getDisplayHost(host: string): string {
  return host === '0.0.0.0' ? 'localhost' : host
}
const currentFilePath = fileURLToPath(import.meta.url)
const entryPath = process.argv[1] ? resolve(process.argv[1]) : undefined

if (entryPath && entryPath === currentFilePath) {
  const shouldDryRun = process.argv.includes('--dry-run')
  const runner = shouldDryRun ? runDryRunCheck() : startGatewayServer()

  runner.catch(() => {
    process.exitCode = 1
  })
}







































