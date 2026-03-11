import { createServer } from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import { access, readFile, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { renderDashboardHtml } from './dashboard.js'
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
  type ModelRegistration,
  type ModelRegistryConfig,
  type ProviderRegistryConfig,
} from '@modelbank/registry'
import { getAvailableModels } from '@modelbank/router'
import {
  appendRequestLog,
  classifyErrorCategory,
  readDailyModelUsageStats,
  readEndpointUsageStats,
  readModelUsageStats,
  readProviderUsageStats,
  readTenantUsageStats,
  type RequestLogEntry,
  type StatsQuery,
} from './logging.js'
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
  getTenantPolicy,
  getVisibleModels,
  normalizeResponsesRequest,
  readProviderOverrides,
  resolveEmbeddingModel,
  resolveRequestModel,
  type ResponsesRequest,
} from './runtime.js'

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

export function createGatewayServer(bootstrapPromise = createBootstrap()) {
  return createServer(async (request, response) => {
    const requestId = randomUUID()
    const startedAt = Date.now()
    const tenantId = getTenantId(request)

    try {
      const requestUrl = getRequestUrl(request)
      if (!requireDashboardAuth(request, response, requestUrl)) {
        return
      }

      const { registry, providers, paths } = await bootstrapPromise
      const statsQuery = parseStatsQuery(requestUrl)

      if (request.method === 'GET' && (requestUrl.pathname === '/' || requestUrl.pathname === '/dashboard')) {
        return writeHtml(response, 200, renderDashboardHtml())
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
          dashboardAuth: {
            enabled: resolveDashboardAuthConfig().enabled,
          },
        })
      }

      if (request.method === 'GET' && requestUrl.pathname === '/v1/config') {
        return writeJson(response, 200, {
          object: 'config.snapshot',
          paths: {
            modelsFile: paths.modelsFile,
            providersFile: paths.providersFile,
            envFile: paths.envFile,
          },
          files: {
            models: await readTextFile(paths.modelsFile),
            env: await readOptionalTextFile(paths.envFile),
          },
          notes: {
            env: 'Environment changes are written to .env.local and applied to the current process.',
            models: 'Model catalog changes are validated before save. Restart the gateway to reload models.json.',
          },
          auth: {
            enabled: resolveDashboardAuthConfig().enabled,
          },
        })
      }

      if (request.method === 'PUT' && requestUrl.pathname === '/v1/config/env') {
        const payload = readConfigContentPayload(await readJson(request), 'env')
        const previousContent = await readOptionalTextFile(paths.envFile)
        await writeTextFile(paths.envFile, payload.content)
        applyEnvFileContent(previousContent, payload.content)

        return writeJson(response, 200, {
          ok: true,
          file: paths.envFile,
          restartRequired: false,
          message: 'Saved environment config and applied values to the current process.',
        })
      }

      if (request.method === 'PUT' && requestUrl.pathname === '/v1/config/models') {
        const payload = readConfigContentPayload(await readJson(request), 'models')
        validateModelsFileContent(payload.content, paths.modelsFile)
        await writeTextFile(paths.modelsFile, payload.content)

        return writeJson(response, 200, {
          ok: true,
          file: paths.modelsFile,
          restartRequired: true,
          message: 'Saved models.json. Restart the gateway to reload the model registry.',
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

      if (request.method === 'GET' && requestUrl.pathname === '/v1/models') {
        const visible = getVisibleModels(registry, providers, request)
        const allowedIds = new Set(visible.models.map((model) => model.id))
        const filteredProviders = filterProviderRegistryForTenant(providers, getTenantPolicy(tenantId))
        const runtimeProviders = createProvidersFromConfig(filteredProviders, readProviderOverrides(request, filteredProviders))
        const availableModels = getAvailableModels(createRegistryFromModels(visible.models), runtimeProviders)
        const availableIds = new Set(availableModels.map((model) => model.id))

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
        const payload = (await readJson(request)) as EmbeddingRequest
        const normalizedPayload = resolveEmbeddingModel(payload, registry, providers, request)
        validateEmbeddingRequest(normalizedPayload)
        const router = createRuntimeRouter(registry, providers, request)
        const result = await router.embed(normalizedPayload)

        applyRouteDebugHeaders(response, {
          model: result.model.id,
          provider: result.provider,
          selectionMode: result.routeExplanation.request.selectionMode,
        })

        await appendRequestLog(createSuccessLogEntry({
          requestId,
          tenantId,
          endpoint: requestUrl.pathname,
          model: normalizedPayload.model,
          provider: result.provider,
          stream: false,
          startedAt,
          usage: result.response.usage,
          attempts: result.attempts,
        }))

        return writeJson(response, 200, {
          ...toOpenAiLikeEmbeddingResponse(result.response),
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
        const router = createRuntimeRouter(registry, providers, request)

        if (normalizedPayload.stream) {
          return writeChatCompletionsSse(response, router.chatStream(normalizedPayload), {
            requestId,
            tenantId,
            endpoint: requestUrl.pathname,
            model: normalizedPayload.model,
            startedAt,
          })
        }

        const result = await router.chat(normalizedPayload)
        applyRouteDebugHeaders(response, {
          model: result.model.id,
          provider: result.provider,
          selectionMode: result.routeExplanation.request.selectionMode,
        })
        await appendRequestLog(createSuccessLogEntry({
          requestId,
          tenantId,
          endpoint: requestUrl.pathname,
          model: normalizedPayload.model,
          provider: result.provider,
          stream: false,
          startedAt,
          usage: result.response.usage,
          attempts: result.attempts,
        }))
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
        const router = createRuntimeRouter(registry, providers, request)

        if (normalizedPayload.stream) {
          return writeResponsesSse(response, router.chatStream(normalizedPayload), normalizedPayload.model, {
            requestId,
            tenantId,
            endpoint: requestUrl.pathname,
            startedAt,
          })
        }

        const result = await router.chat(normalizedPayload)
        applyRouteDebugHeaders(response, {
          model: result.model.id,
          provider: result.provider,
          selectionMode: result.routeExplanation.request.selectionMode,
        })
        await appendRequestLog(createSuccessLogEntry({
          requestId,
          tenantId,
          endpoint: requestUrl.pathname,
          model: normalizedPayload.model,
          provider: result.provider,
          stream: false,
          startedAt,
          usage: result.response.usage,
          attempts: result.attempts,
        }))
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

      return writeJson(response, 404, {
        error: {
          code: 'NOT_FOUND',
          message: 'Route not found',
        },
      })
    } catch (error) {
      const requestUrl = request.url ? new URL(request.url, 'http://localhost') : undefined
      await appendRequestLog(createErrorLogEntry({
        requestId,
        tenantId,
        endpoint: requestUrl?.pathname ?? 'unknown',
        startedAt,
        error,
      }))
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
function readConfigContentPayload(payload: unknown, label: 'env' | 'models'): ConfigContentPayload {
  if (!payload || typeof payload !== 'object' || typeof (payload as { content?: unknown }).content !== 'string') {
    throw new ModelbankError(label + ' payload must include a string "content" field', 'BAD_REQUEST', 400)
  }
  return {
    content: (payload as { content: string }).content.replace(/^\uFEFF/, ''),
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
async function writeTextFile(filePath: string, content: string): Promise<void> {
  await writeFile(filePath, content, 'utf8')
}
function validateModelsFileContent(raw: string, filePath: string): void {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Invalid JSON'
    throw new ModelbankError(filePath + ': ' + message, 'BAD_REQUEST', 400, error)
  }
  try {
    validateModelRegistryConfig(parsed as ModelRegistryConfig, filePath)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Invalid models config'
    throw new ModelbankError(message, 'BAD_REQUEST', 400, error)
  }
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

function writeHtml(response: import('node:http').ServerResponse, status: number, payload: string) {
  response.statusCode = status
  response.setHeader('content-type', 'text/html; charset=utf-8')
  response.end(payload)
}

interface StreamLogContext {
  requestId: string
  tenantId?: string
  endpoint: string
  model: string
  startedAt: number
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

    await appendRequestLog(createSuccessLogEntry({
      requestId: context.requestId,
      tenantId: context.tenantId,
      endpoint: context.endpoint,
      model: context.model,
      provider: lastProvider,
      stream: true,
      startedAt: context.startedAt,
      usage: lastChunk?.usage,
      attempts,
    }))

    response.write('data: [DONE]\n\n')
    response.end()
  } catch (error) {
    await appendRequestLog(createErrorLogEntry({
      requestId: context.requestId,
      tenantId: context.tenantId,
      endpoint: context.endpoint,
      model: context.model,
      provider: lastProvider,
      stream: true,
      startedAt: context.startedAt,
      usage: lastChunk?.usage,
      attempts,
      error,
      code: 'STREAM_ERROR',
    }))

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
  let lastChunk: ChatStreamChunk | undefined
  let lastProvider: string | undefined
  let attempts: string[] | undefined
  const announcedCalls = new Set<string>()

  try {
    for await (const item of chunks) {
      lastChunk = item.chunk
      lastProvider = item.provider
      attempts = item.attempts

      if (!created) {
        response.write(`event: response.created\ndata: ${JSON.stringify({ type: 'response.created', response: { id: item.chunk.id, model, status: 'in_progress' } })}\n\n`)
        created = true
      }

      if (item.chunk.delta.content) {
        response.write(`event: response.output_text.delta\ndata: ${JSON.stringify({ type: 'response.output_text.delta', delta: item.chunk.delta.content })}\n\n`)
      }

      for (const toolCall of item.chunk.delta.toolCalls ?? []) {
        if (toolCall.id && toolCall.function?.name && !announcedCalls.has(toolCall.id)) {
          announcedCalls.add(toolCall.id)
          response.write(`event: response.function_call\ndata: ${JSON.stringify({ type: 'response.function_call', call_id: toolCall.id, name: toolCall.function.name })}\n\n`)
        }
        if (toolCall.id && toolCall.function?.arguments) {
          response.write(`event: response.function_call_arguments.delta\ndata: ${JSON.stringify({ type: 'response.function_call_arguments.delta', call_id: toolCall.id, delta: toolCall.function.arguments })}\n\n`)
        }
      }

      if (item.chunk.finishReason) {
        response.write(`event: response.completed\ndata: ${JSON.stringify({ type: 'response.completed', response: { id: item.chunk.id, status: 'completed', finish_reason: item.chunk.finishReason } })}\n\n`)
      }
    }

    await appendRequestLog(createSuccessLogEntry({
      requestId: context.requestId,
      tenantId: context.tenantId,
      endpoint: context.endpoint,
      model,
      provider: lastProvider,
      stream: true,
      startedAt: context.startedAt,
      usage: lastChunk?.usage,
      attempts,
    }))

    response.write('data: [DONE]\n\n')
    response.end()
  } catch (error) {
    await appendRequestLog(createErrorLogEntry({
      requestId: context.requestId,
      tenantId: context.tenantId,
      endpoint: context.endpoint,
      model,
      provider: lastProvider,
      stream: true,
      startedAt: context.startedAt,
      usage: lastChunk?.usage,
      attempts,
      error,
      code: 'STREAM_ERROR',
    }))

    const message = error instanceof Error ? error.message : 'Streaming failed'
    response.write(`event: response.failed\ndata: ${JSON.stringify({ type: 'response.failed', error: { message } })}\n\n`)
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
function createSuccessLogEntry(params: {
  requestId: string
  tenantId?: string
  endpoint: string
  model: string
  provider?: string
  stream: boolean
  startedAt: number
  usage?: RequestLogEntry['usage']
  attempts?: string[]
}): RequestLogEntry {
  return {
    requestId: params.requestId,
    tenantId: params.tenantId,
    endpoint: params.endpoint,
    model: params.model,
    provider: params.provider,
    success: true,
    stream: params.stream,
    startedAt: new Date(params.startedAt).toISOString(),
    durationMs: Date.now() - params.startedAt,
    usage: params.usage,
    attempts: params.attempts,
  }
}

function createErrorLogEntry(params: {
  requestId: string
  tenantId?: string
  endpoint: string
  startedAt: number
  model?: string
  provider?: string
  stream?: boolean
  usage?: RequestLogEntry['usage']
  attempts?: string[]
  error: unknown
  code?: string
}): RequestLogEntry {
  const message = params.error instanceof Error ? params.error.message : 'Unknown error'
  const code = params.code ?? (params.error instanceof ModelbankError ? params.error.code : 'INTERNAL_ERROR')

  return {
    requestId: params.requestId,
    tenantId: params.tenantId,
    endpoint: params.endpoint,
    model: params.model ?? 'unknown',
    provider: params.provider,
    success: false,
    stream: Boolean(params.stream),
    startedAt: new Date(params.startedAt).toISOString(),
    durationMs: Date.now() - params.startedAt,
    usage: params.usage,
    attempts: params.attempts,
    error: {
      code,
      category: classifyErrorCategory(code, message),
      message,
    },
  }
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

interface DashboardAuthConfig {
  enabled: boolean
  username?: string
  password?: string
}

function resolveDashboardAuthConfig(): DashboardAuthConfig {
  const username = process.env.MODELBANK_DASHBOARD_USERNAME?.trim()
  const password = process.env.MODELBANK_DASHBOARD_PASSWORD
  return {
    enabled: Boolean(username && password),
    username: username || undefined,
    password: password || undefined,
  }
}

function requireDashboardAuth(
  request: import('node:http').IncomingMessage,
  response: import('node:http').ServerResponse,
  url: URL,
): boolean {
  const config = resolveDashboardAuthConfig()
  if (!config.enabled || !isDashboardProtectedPath(url.pathname)) {
    return true
  }

  const header = request.headers.authorization
  if (!header || !isAuthorizedBasicAuth(header, config)) {
    response.statusCode = 401
    response.setHeader('www-authenticate', 'Basic realm="modelbank-dashboard", charset="UTF-8"')
    response.setHeader('content-type', 'application/json; charset=utf-8')
    response.end(JSON.stringify({
      error: {
        code: 'UNAUTHORIZED',
        message: 'Dashboard authentication is required.',
      },
    }, null, 2))
    return false
  }

  return true
}

function isDashboardProtectedPath(pathname: string): boolean {
  return pathname === '/'
    || pathname === '/dashboard'
    || pathname === '/health'
    || pathname.startsWith('/v1/stats/')
    || pathname === '/v1/providers/health'
    || pathname.startsWith('/v1/config')
    || pathname.startsWith('/v1/admin/')
}

function isAuthorizedBasicAuth(header: string, config: DashboardAuthConfig): boolean {
  if (!header.startsWith('Basic ')) {
    return false
  }

  const encoded = header.slice('Basic '.length).trim()
  let decoded = ''
  try {
    decoded = Buffer.from(encoded, 'base64').toString('utf8')
  } catch {
    return false
  }

  const separatorIndex = decoded.indexOf(':')
  if (separatorIndex < 0) {
    return false
  }

  const username = decoded.slice(0, separatorIndex)
  const password = decoded.slice(separatorIndex + 1)
  return username === config.username && password === config.password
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
























