import {
  ConfigurationError,
  ModelbankError,
  ModelNotFoundError,
  hasCapabilities,
  type ChatRequest,
  type EmbeddingRequest,
  type LlmProvider,
  type ProviderDescriptor,
} from '@modelbank/core'
import { AnthropicAdapter } from '@modelbank/anthropic-adapter'
import { OpenAiAdapter } from '@modelbank/openai-adapter'
import { ModelRegistry, type ModelRegistration } from '@modelbank/registry'
import { ModelRouter, type ProviderHealthStatus } from '@modelbank/router'
import { GatewayProviderHealthTracker } from './provider-health.js'
import type { UsageLimitPolicy } from './billing.js'

export interface ProviderOverride {
  apiKey?: string
  baseUrl?: string
}

export type ProviderOverrides = Record<string, ProviderOverride>

export interface ResponsesRequest {
  model: string
  input: string | Array<{ role: 'system' | 'user' | 'assistant' | 'tool'; content: string; tool_call_id?: string }>
  stream?: boolean
  temperature?: number
  max_output_tokens?: number
  tools?: ChatRequest['tools']
  tool_choice?: ChatRequest['toolChoice']
}

export interface TenantPolicy {
  allowedModels?: string[]
  allowedProviders?: string[]
  allowProviderOverrides?: boolean
  defaultModel?: string
  limits?: UsageLimitPolicy
}

export type RoutingCostPreference = 'low' | 'balanced' | 'quality'

const ROUTING_METADATA_KEYS = {
  selectionMode: 'modelbank_selection_mode',
  selectionReasons: 'modelbank_selection_reasons',
  costPreference: 'modelbank_cost_preference',
  estimatedInputTokens: 'modelbank_estimated_input_tokens',
  estimatedTotalTokens: 'modelbank_estimated_total_tokens',
} as const

const providerHealthTracker = new GatewayProviderHealthTracker({
  failureThreshold: Number(process.env.MODELBANK_PROVIDER_FAILURE_THRESHOLD ?? 2),
  cooldownMs: Number(process.env.MODELBANK_PROVIDER_COOLDOWN_MS ?? 30_000),
})

export function enrichCapabilities(payload: ChatRequest): ChatRequest {
  const requiredCapabilities = new Set(payload.requiredCapabilities ?? [])
  if (payload.stream) {
    requiredCapabilities.add('streaming')
  }
  if (payload.tools && payload.tools.length > 0) {
    requiredCapabilities.add('tools')
  }
  return {
    ...payload,
    requiredCapabilities: [...requiredCapabilities],
  }
}

export function normalizeResponsesRequest(payload: ResponsesRequest): ChatRequest {
  const messages = Array.isArray(payload.input)
    ? payload.input.map((item) => ({
        role: item.role,
        content: item.content,
        toolCallId: item.tool_call_id,
      }))
    : [{ role: 'user' as const, content: payload.input }]

  return {
    model: payload.model,
    messages,
    stream: payload.stream,
    temperature: payload.temperature,
    maxTokens: payload.max_output_tokens,
    tools: payload.tools,
    toolChoice: payload.tool_choice,
  }
}

export function getTenantId(request: import('node:http').IncomingMessage): string | undefined {
  return readHeaderValue(request, 'x-modelbank-tenant-id') ?? readHeaderValue(request, 'x-tenant-id')
}

export function getTenantPolicies(): Record<string, TenantPolicy> {
  const raw = process.env.MODELBANK_TENANT_POLICIES
  if (!raw) {
    return {}
  }

  try {
    const parsed = JSON.parse(raw) as Record<string, TenantPolicy>
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch (error) {
    throw new ConfigurationError(`MODELBANK_TENANT_POLICIES must be valid JSON: ${error instanceof Error ? error.message : 'Invalid JSON'}`)
  }
}

export function getTenantPolicy(tenantId?: string): TenantPolicy | undefined {
  if (!tenantId) {
    return undefined
  }

  return getTenantPolicies()[tenantId]
}

export function readProviderOverrides(
  request: import('node:http').IncomingMessage,
  providers: ProviderDescriptor[],
): ProviderOverrides {
  const overrides = Object.fromEntries(
    providers.map((provider) => [provider.id, readProviderOverride(request, provider.id)]),
  ) as ProviderOverrides

  if (hasAnyOverride(overrides)) {
    assertTenantAllowed(request)
  }

  return overrides
}

export function filterProviderRegistryForTenant(
  providerRegistry: ProviderDescriptor[],
  tenantPolicy?: TenantPolicy,
): ProviderDescriptor[] {
  if (!tenantPolicy?.allowedProviders?.length) {
    return providerRegistry
  }

  const allowedProviders = new Set(tenantPolicy.allowedProviders)
  return providerRegistry.filter((provider) => allowedProviders.has(provider.id))
}

export function filterModelsForTenant(
  models: ModelRegistration[],
  tenantPolicy?: TenantPolicy,
  availableProviderIds: string[] = [],
): ModelRegistration[] {
  const allowedModels = tenantPolicy?.allowedModels?.length ? new Set(tenantPolicy.allowedModels) : undefined
  const allowedProviders = tenantPolicy?.allowedProviders?.length ? new Set(tenantPolicy.allowedProviders) : undefined
  const availableProviders = availableProviderIds.length > 0 ? new Set(availableProviderIds) : undefined

  return models.filter((model) => {
    if (allowedModels && !allowedModels.has(model.id)) {
      return false
    }

    const candidateProviders = model.routes?.length ? model.routes.map((route) => route.provider) : [model.provider]

    if (allowedProviders && !candidateProviders.some((provider) => allowedProviders.has(provider))) {
      return false
    }

    if (availableProviders && !candidateProviders.some((provider) => availableProviders.has(provider))) {
      return false
    }

    return true
  })
}

export function createRuntimeRouter(
  registry: ModelRegistry,
  providerRegistry: ProviderDescriptor[],
  request: import('node:http').IncomingMessage,
) {
  const tenantPolicy = getTenantPolicy(getTenantId(request))
  const filteredProviderRegistry = filterProviderRegistryForTenant(providerRegistry, tenantPolicy)
  const providers = createProvidersFromConfig(filteredProviderRegistry, readProviderOverrides(request, filteredProviderRegistry))
  const runtimeRegistry = new ModelRegistry()
  runtimeRegistry.registerMany(filterModelsForRuntime(registry.list(), tenantPolicy, Object.keys(providers)))

  return new ModelRouter(runtimeRegistry, providers, {
    healthTracker: providerHealthTracker,
  })
}

export function createProvidersFromConfig(
  providerRegistry: ProviderDescriptor[],
  overrides: ProviderOverrides = {},
): Record<string, LlmProvider> {
  const providers: Record<string, LlmProvider> = {}

  for (const descriptor of providerRegistry) {
    const override = overrides[descriptor.id]
    const apiKey = override?.apiKey ?? descriptor.apiKey ?? readEnv(descriptor.apiKeyEnv)
    const baseUrl = override?.baseUrl ?? descriptor.baseUrl

    if (!apiKey) {
      continue
    }

    if (descriptor.type === 'openai-compatible') {
      providers[descriptor.id] = new OpenAiAdapter({
        name: descriptor.id,
        apiKey,
        baseUrl,
      })
      continue
    }

    if (descriptor.type === 'anthropic') {
      providers[descriptor.id] = new AnthropicAdapter({
        name: descriptor.id,
        apiKey,
        baseUrl,
      })
      continue
    }
  }

  if (Object.keys(providers).length === 0) {
    throw new ConfigurationError('At least one provider API key must be configured, or pass provider override headers')
  }

  return providers
}

export function getProviderHealthTracker(): GatewayProviderHealthTracker {
  return providerHealthTracker
}

export function getProviderHealthStatuses(
  providerRegistry: ProviderDescriptor[],
  overrides: ProviderOverrides = {},
): ProviderHealthStatus[] {
  const configuredProviders = createProvidersFromConfigSafely(providerRegistry, overrides)
  return providerHealthTracker.listSnapshots(
    providerRegistry.map((provider) => provider.id),
    Object.keys(configuredProviders),
  )
}

export function resolveRequestModel(
  payload: Partial<ChatRequest>,
  registry: ModelRegistry,
  providerRegistry: ProviderDescriptor[],
  request: import('node:http').IncomingMessage,
): ChatRequest {
  const tenantId = getTenantId(request)
  const tenantPolicy = getTenantPolicy(tenantId)
  const filteredProviderRegistry = filterProviderRegistryForTenant(providerRegistry, tenantPolicy)
  const overrides = readProviderOverrides(request, filteredProviderRegistry)
  const configuredProviders = createProvidersFromConfig(filteredProviderRegistry, overrides)
  const accessibleModels = filterModelsForRuntime(registry.list(), tenantPolicy, Object.keys(configuredProviders))
  const accessibleRegistry = new ModelRegistry()
  accessibleRegistry.registerMany(accessibleModels)

  if (payload.model && payload.model !== 'auto') {
    assertModelAllowed(payload.model, registry, accessibleRegistry, tenantId)
    const routingSignals = buildRoutingSignals(payload)
    return {
      ...payload,
      model: payload.model,
      messages: payload.messages ?? [],
      metadata: attachRoutingMetadata(payload.metadata, {
        selectionMode: 'explicit',
        selectionReasons: [`requested model ${payload.model}`],
        costPreference: routingSignals.costPreference,
        estimatedInputTokens: routingSignals.estimatedInputTokens,
        estimatedTotalTokens: routingSignals.estimatedTotalTokens,
      }),
    } as ChatRequest
  }

  const selection = selectModelForRequest(accessibleRegistry.list(), payload, tenantPolicy)
  return {
    ...payload,
    model: selection.model.id,
    messages: payload.messages ?? [],
    metadata: attachRoutingMetadata(payload.metadata, selection),
  } as ChatRequest
}

export function resolveEmbeddingModel(
  payload: Partial<EmbeddingRequest>,
  registry: ModelRegistry,
  providerRegistry: ProviderDescriptor[],
  request: import('node:http').IncomingMessage,
): EmbeddingRequest {
  const tenantId = getTenantId(request)
  const tenantPolicy = getTenantPolicy(tenantId)
  const filteredProviderRegistry = filterProviderRegistryForTenant(providerRegistry, tenantPolicy)
  const overrides = readProviderOverrides(request, filteredProviderRegistry)
  const configuredProviders = createProvidersFromConfig(filteredProviderRegistry, overrides)
  const accessibleModels = filterModelsForRuntime(registry.list(), tenantPolicy, Object.keys(configuredProviders))
  const accessibleRegistry = new ModelRegistry()
  accessibleRegistry.registerMany(accessibleModels)

  if (payload.model && payload.model !== 'auto') {
    assertModelAllowed(payload.model, registry, accessibleRegistry, tenantId)
    return {
      model: payload.model,
      input: payload.input ?? '',
      dimensions: payload.dimensions,
      encodingFormat: payload.encodingFormat,
      metadata: payload.metadata,
      requiredCapabilities: payload.requiredCapabilities,
    }
  }

  const selection = selectModelForRequest(accessibleRegistry.list(), {
    model: payload.model,
    metadata: payload.metadata,
    requiredCapabilities: payload.requiredCapabilities,
    messages: toSyntheticMessages(payload.input),
  }, tenantPolicy)

  return {
    model: selection.model.id,
    input: payload.input ?? '',
    dimensions: payload.dimensions,
    encodingFormat: payload.encodingFormat,
    metadata: attachRoutingMetadata(payload.metadata, selection),
    requiredCapabilities: payload.requiredCapabilities,
  }
}
export function getVisibleModels(
  registry: ModelRegistry,
  providerRegistry: ProviderDescriptor[],
  request: import('node:http').IncomingMessage,
): { models: ModelRegistration[]; defaultModel?: ModelRegistration } {
  const tenantPolicy = getTenantPolicy(getTenantId(request))
  const filteredProviderRegistry = filterProviderRegistryForTenant(providerRegistry, tenantPolicy)
  const providers = createProvidersFromConfig(filteredProviderRegistry, readProviderOverrides(request, filteredProviderRegistry))
  const models = filterModelsForRuntime(registry.list(), tenantPolicy, Object.keys(providers))
  const visibleRegistry = new ModelRegistry()
  visibleRegistry.registerMany(models)

  return {
    models,
    defaultModel: models.length > 0 ? pickDefaultModel(visibleRegistry, tenantPolicy) : undefined,
  }
}

/** 仅按配置与租户策略返回可见模型，不创建 provider 运行时（不要求配置 provider API key）。用于 GET /v1/models 在无 key 时仍可返回列表。 */
export function getVisibleModelsFromConfigOnly(
  registry: ModelRegistry,
  providerRegistry: ProviderDescriptor[],
  request: import('node:http').IncomingMessage,
): { models: ModelRegistration[]; defaultModel?: ModelRegistration } {
  const tenantPolicy = getTenantPolicy(getTenantId(request))
  const filteredProviderRegistry = filterProviderRegistryForTenant(providerRegistry, tenantPolicy)
  const configProviderIds = filteredProviderRegistry.map((p) => p.id)
  const models = filterModelsForRuntime(registry.list(), tenantPolicy, configProviderIds)
  const visibleRegistry = new ModelRegistry()
  visibleRegistry.registerMany(models)

  return {
    models,
    defaultModel: models.length > 0 ? pickDefaultModel(visibleRegistry, tenantPolicy) : undefined,
  }
}

function filterModelsForRuntime(
  models: ModelRegistration[],
  tenantPolicy: TenantPolicy | undefined,
  availableProviderIds: string[],
): ModelRegistration[] {
  return filterModelsForTenant(models, tenantPolicy, availableProviderIds).filter((model) => {
    if (model.routes?.length) {
      return model.routes.some((route) => availableProviderIds.includes(route.provider))
    }
    return availableProviderIds.includes(model.provider)
  })
}

function selectModelForRequest(
  models: ModelRegistration[],
  payload: Partial<ChatRequest>,
  tenantPolicy?: TenantPolicy,
): {
  model: ModelRegistration
  selectionMode: 'auto'
  selectionReasons: string[]
  costPreference: RoutingCostPreference
  estimatedInputTokens: number
  estimatedTotalTokens: number
} {
  if (models.length === 0) {
    throw new ConfigurationError('No accessible models are available for this request')
  }

  const routingSignals = buildRoutingSignals(payload)
  const requiredCapabilities = payload.requiredCapabilities ?? []
  const capableModels = models.filter((model) => hasCapabilities(model, requiredCapabilities))

  if (capableModels.length === 0) {
    throw new ModelbankError(
      `No accessible models satisfy required capabilities: ${requiredCapabilities.join(', ')}`,
      'MODEL_SELECTION_FAILED',
      400,
    )
  }

  const contextEligibleModels = capableModels.filter(
    (model) => !model.contextWindow || model.contextWindow >= routingSignals.estimatedTotalTokens,
  )
  const candidates = contextEligibleModels.length > 0 ? contextEligibleModels : capableModels
  const winner = [...candidates].sort((left, right) => compareModelSuitability(left, right, routingSignals))[0]

  if (!winner) {
    const fallbackRegistry = new ModelRegistry()
    fallbackRegistry.registerMany(models)
    return {
      model: pickDefaultModel(fallbackRegistry, tenantPolicy),
      selectionMode: 'auto',
      selectionReasons: ['fallback to tenant or registry default'],
      costPreference: routingSignals.costPreference,
      estimatedInputTokens: routingSignals.estimatedInputTokens,
      estimatedTotalTokens: routingSignals.estimatedTotalTokens,
    }
  }

  const selectionReasons = [
    payload.model === 'auto' ? 'client requested automatic model selection' : 'model omitted; automatic model selection enabled',
    `cost preference=${routingSignals.costPreference}`,
    `estimated total tokens=${routingSignals.estimatedTotalTokens}`,
    ...(requiredCapabilities.length > 0 ? [`required capabilities=${requiredCapabilities.join(',')}`] : []),
  ]

  if (contextEligibleModels.length === 0) {
    selectionReasons.push('no model fully matched the estimated context window; selected the strongest accessible fit')
  } else if (routingSignals.estimatedTotalTokens > 0) {
    selectionReasons.push(`selected ${winner.id} based on context fit and routing score`)
  }

  if (tenantPolicy?.defaultModel === winner.id) {
    selectionReasons.push('tenant default aligned with routing result')
  }

  return {
    model: winner,
    selectionMode: 'auto',
    selectionReasons,
    costPreference: routingSignals.costPreference,
    estimatedInputTokens: routingSignals.estimatedInputTokens,
    estimatedTotalTokens: routingSignals.estimatedTotalTokens,
  }
}

function compareModelSuitability(
  left: ModelRegistration,
  right: ModelRegistration,
  routingSignals: { costPreference: RoutingCostPreference; estimatedTotalTokens: number },
): number {
  const scoreDifference = scoreModelSuitability(left, routingSignals) - scoreModelSuitability(right, routingSignals)
  if (scoreDifference !== 0) {
    return scoreDifference
  }

  const priorityDifference = (left.priority ?? 100) - (right.priority ?? 100)
  if (priorityDifference !== 0) {
    return priorityDifference
  }

  const priceDifference = getModelCost(left) - getModelCost(right)
  if (priceDifference !== 0) {
    return priceDifference
  }

  const contextDifference = (right.contextWindow ?? 0) - (left.contextWindow ?? 0)
  if (contextDifference !== 0) {
    return contextDifference
  }

  return left.id.localeCompare(right.id)
}

function scoreModelSuitability(
  model: ModelRegistration,
  routingSignals: { costPreference: RoutingCostPreference; estimatedTotalTokens: number },
): number {
  let score = model.priority ?? 100
  const modelCost = getModelCost(model)

  if (modelCost > 0) {
    const multiplier = routingSignals.costPreference === 'low'
      ? 1
      : routingSignals.costPreference === 'balanced'
        ? 0.35
        : 0.1
    score += modelCost * multiplier
  }

  if (routingSignals.estimatedTotalTokens > 0 && model.contextWindow) {
    const utilization = routingSignals.estimatedTotalTokens / model.contextWindow

    if (utilization > 1) {
      score += 100
    } else if (utilization > 0.85) {
      score += 12
    } else if (utilization > 0.65) {
      score += 8
    } else if (utilization > 0.4) {
      score += 1
    } else if (routingSignals.costPreference === 'quality' && utilization < 0.35) {
      score -= 1.5
    }
  }

  if (routingSignals.costPreference === 'quality') {
    score -= Math.min((model.contextWindow ?? 0) / 64_000, 4)
    if (model.capabilities.includes('reasoning')) {
      score -= 1
    }
    if (model.capabilities.includes('structured-output')) {
      score -= 0.5
    }
  }

  return score
}

function getModelCost(model: ModelRegistration): number {
  return (model.pricing?.inputPer1M ?? 0) + (model.pricing?.outputPer1M ?? 0)
}

function buildRoutingSignals(payload: Partial<ChatRequest>): {
  costPreference: RoutingCostPreference
  estimatedInputTokens: number
  estimatedTotalTokens: number
} {
  const estimatedInputTokens = readEstimatedInputTokensOverride(payload.metadata) ?? estimateInputTokens(payload)
  return {
    costPreference: readCostPreference(payload.metadata),
    estimatedInputTokens,
    estimatedTotalTokens: estimatedInputTokens + Math.max(0, payload.maxTokens ?? 0),
  }
}

function readCostPreference(metadata?: Record<string, string>): RoutingCostPreference {
  const raw = metadata?.[ROUTING_METADATA_KEYS.costPreference]?.trim().toLowerCase()
  if (raw === 'low' || raw === 'quality') {
    return raw
  }
  return 'balanced'
}

function readEstimatedInputTokensOverride(metadata?: Record<string, string>): number | undefined {
  const raw = metadata?.[ROUTING_METADATA_KEYS.estimatedInputTokens]?.trim()
  if (!raw) {
    return undefined
  }

  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return undefined
  }

  return Math.round(parsed)
}

function toSyntheticMessages(input: EmbeddingRequest['input'] | undefined): ChatRequest['messages'] {
  const values = Array.isArray(input) ? input : [input ?? '']
  return values.map((item) => ({
    role: 'user' as const,
    content: item,
  }))
}
function estimateInputTokens(payload: Partial<ChatRequest>): number {
  const messageChars = (payload.messages ?? []).reduce((total, message) => {
    const toolCallsLength = (message.toolCalls ?? []).reduce(
      (sum, toolCall) => sum + toolCall.function.name.length + toolCall.function.arguments.length,
      0,
    )
    return total + message.role.length + message.content.length + (message.name?.length ?? 0) + toolCallsLength
  }, 0)
  const toolsChars = JSON.stringify(payload.tools ?? []).length
  const metadataChars = JSON.stringify(payload.metadata ?? {}).length
  const totalChars = messageChars + toolsChars + metadataChars

  return Math.max(1, Math.ceil(totalChars / 4))
}

function attachRoutingMetadata(
  metadata: Record<string, string> | undefined,
  selection: {
    selectionMode: 'explicit' | 'auto'
    selectionReasons: string[]
    costPreference: RoutingCostPreference
    estimatedInputTokens: number
    estimatedTotalTokens: number
  },
): Record<string, string> {
  return {
    ...(metadata ?? {}),
    [ROUTING_METADATA_KEYS.selectionMode]: selection.selectionMode,
    [ROUTING_METADATA_KEYS.selectionReasons]: selection.selectionReasons.join(' | '),
    [ROUTING_METADATA_KEYS.costPreference]: selection.costPreference,
    [ROUTING_METADATA_KEYS.estimatedInputTokens]: String(selection.estimatedInputTokens),
    [ROUTING_METADATA_KEYS.estimatedTotalTokens]: String(selection.estimatedTotalTokens),
  }
}

function pickDefaultModel(registry: ModelRegistry, tenantPolicy?: TenantPolicy): ModelRegistration {
  if (tenantPolicy?.defaultModel) {
    try {
      return registry.get(tenantPolicy.defaultModel)
    } catch {
      throw new ModelbankError(`Tenant default model is not accessible: ${tenantPolicy.defaultModel}`, 'TENANT_DEFAULT_MODEL_INVALID', 500)
    }
  }

  return registry.getDefault()
}

function assertModelAllowed(
  requestedModel: string,
  sourceRegistry: ModelRegistry,
  accessibleRegistry: ModelRegistry,
  tenantId?: string,
): void {
  try {
    accessibleRegistry.get(requestedModel)
    return
  } catch {
    try {
      sourceRegistry.get(requestedModel)
      throw new ModelbankError(
        `Tenant ${tenantId ?? 'anonymous'} is not allowed to access model ${requestedModel}`,
        'TENANT_MODEL_FORBIDDEN',
        403,
      )
    } catch (error) {
      if (error instanceof ModelNotFoundError) {
        throw error
      }
      throw error
    }
  }
}

function createProvidersFromConfigSafely(
  providerRegistry: ProviderDescriptor[],
  overrides: ProviderOverrides,
): Record<string, LlmProvider> {
  try {
    return createProvidersFromConfig(providerRegistry, overrides)
  } catch (error) {
    if (error instanceof ConfigurationError) {
      return {}
    }
    throw error
  }
}

function readProviderOverride(request: import('node:http').IncomingMessage, providerId: string): ProviderOverride {
  const apiKey =
    readHeaderValue(request, `x-modelbank-${providerId}-api-key`) ??
    readLegacyApiKeyHeader(request, providerId)
  const baseUrl =
    readHeaderValue(request, `x-modelbank-${providerId}-base-url`) ??
    readLegacyBaseUrlHeader(request, providerId)

  return {
    apiKey,
    baseUrl,
  }
}

function readLegacyApiKeyHeader(request: import('node:http').IncomingMessage, providerId: string): string | undefined {
  if (providerId === 'openai') {
    return readHeaderValue(request, 'x-openai-api-key')
  }
  if (providerId === 'anthropic') {
    return readHeaderValue(request, 'x-anthropic-api-key')
  }
  return undefined
}

function readLegacyBaseUrlHeader(request: import('node:http').IncomingMessage, providerId: string): string | undefined {
  if (providerId === 'openai') {
    return readHeaderValue(request, 'x-openai-base-url')
  }
  if (providerId === 'anthropic') {
    return readHeaderValue(request, 'x-anthropic-base-url')
  }
  return undefined
}

function hasAnyOverride(overrides: ProviderOverrides): boolean {
  return Object.values(overrides).some((override) => Boolean(override.apiKey || override.baseUrl))
}

function assertTenantAllowed(request: import('node:http').IncomingMessage) {
  const tenantId = getTenantId(request)
  const tenantPolicy = getTenantPolicy(tenantId)

  if (tenantPolicy && tenantPolicy.allowProviderOverrides === false) {
    throw new ModelbankError(`Tenant ${tenantId} is not allowed to use provider overrides`, 'OVERRIDE_TENANT_FORBIDDEN', 403)
  }

  if (tenantPolicy && tenantPolicy.allowProviderOverrides === true) {
    return
  }

  const whitelist = (process.env.MODELBANK_OVERRIDE_TENANTS ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)

  if (!tenantId) {
    throw new ModelbankError('Override headers require x-modelbank-tenant-id', 'OVERRIDE_TENANT_REQUIRED', 403)
  }

  if (!whitelist.includes(tenantId)) {
    throw new ModelbankError(`Tenant ${tenantId} is not allowed to use provider overrides`, 'OVERRIDE_TENANT_FORBIDDEN', 403)
  }
}

function readEnv(name?: string): string | undefined {
  if (!name) {
    return undefined
  }
  return process.env[name]
}

function readHeaderValue(request: import('node:http').IncomingMessage, name: string): string | undefined {
  const value = request.headers[name]
  if (Array.isArray(value)) {
    return value[0]
  }
  return value ?? undefined
}






