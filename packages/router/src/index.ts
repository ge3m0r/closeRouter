import {
  type ModelCapability,
  ConfigurationError,
  ModelbankError,
  ProviderRequestError,
  UnsupportedCapabilityError,
  hasCapabilities,
  type ChatRequest,
  type ChatResponse,
  type ChatStreamChunk,
  type EmbeddingRequest,
  type EmbeddingResponse,
  type LlmProvider,
  type ModelDescriptor,
  type ProviderHealth,
} from '@modelbank/core'
import { ModelRegistry, type ModelRegistration } from '@modelbank/registry'

export interface RouteCandidateExplanation {
  provider: string
  model: string
  providerModelId: string
  score: number
  staticPriority: number
  latencyMs?: number
  circuitState?: ProviderCircuitState
  available: boolean
  reasons: string[]
}

export interface RouteRequestExplanation {
  requestedModel: string
  selectionMode: 'explicit' | 'auto'
  selectionReasons: string[]
  requiredCapabilities: string[]
  estimatedInputTokens?: number
  estimatedTotalTokens?: number
  costPreference?: string
}

export interface RouteExplanation {
  strategy: string
  request: RouteRequestExplanation
  candidates: RouteCandidateExplanation[]
}

export interface RouteResolution {
  primary: ModelRegistration
  fallbacks: ModelRegistration[]
  explanation: RouteExplanation
}

export interface RoutedResult {
  response: ChatResponse
  model: ModelDescriptor
  provider: string
  attempts: string[]
  routeExplanation: RouteExplanation
}

export interface RoutedEmbeddingResult {
  response: EmbeddingResponse
  model: ModelDescriptor
  provider: string
  attempts: string[]
  routeExplanation: RouteExplanation
}

export type ProviderCircuitState = 'closed' | 'open' | 'half-open'

export interface ProviderHealthStatus extends ProviderHealth {
  provider: string
  available: boolean
  circuitState: ProviderCircuitState
  consecutiveFailures: number
  consecutiveSuccesses: number
  lastFailureAt?: string
  lastSuccessAt?: string
  nextAttemptAt?: string
}

export interface ProviderHealthTrackerOptions {
  failureThreshold?: number
  cooldownMs?: number
  now?: () => number
}

export interface ProviderHealthMonitor {
  shouldAllow(provider: string): boolean
  recordSuccess(provider: string, health?: ProviderHealth): void
  recordFailure(provider: string, error: unknown, retryable: boolean): void
  getSnapshot?(provider: string, available: boolean): ProviderHealthStatus
}

interface ProviderRuntimeState {
  provider: string
  circuitState: ProviderCircuitState
  consecutiveFailures: number
  consecutiveSuccesses: number
  lastFailureAt?: string
  lastSuccessAt?: string
  nextAttemptAt?: string
  checkedAt: string
  ok: boolean
  latencyMs?: number
  detail?: string
}

interface CandidateAssessment {
  candidate: ModelRegistration
  explanation: RouteCandidateExplanation
}

const ROUTING_METADATA_KEYS = {
  selectionMode: 'modelbank_selection_mode',
  selectionReasons: 'modelbank_selection_reasons',
  costPreference: 'modelbank_cost_preference',
  estimatedInputTokens: 'modelbank_estimated_input_tokens',
  estimatedTotalTokens: 'modelbank_estimated_total_tokens',
} as const

export class ProviderHealthTracker implements ProviderHealthMonitor {
  private readonly failureThreshold: number
  private readonly cooldownMs: number
  private readonly now: () => number
  private readonly states = new Map<string, ProviderRuntimeState>()

  constructor(options: ProviderHealthTrackerOptions = {}) {
    this.failureThreshold = Math.max(1, options.failureThreshold ?? 2)
    this.cooldownMs = Math.max(1, options.cooldownMs ?? 30_000)
    this.now = options.now ?? (() => Date.now())
  }

  shouldAllow(provider: string): boolean {
    const state = this.states.get(provider)
    if (!state) {
      return true
    }

    const now = this.now()
    if (state.circuitState !== 'open') {
      return true
    }

    const nextAttemptAt = state.nextAttemptAt ? Date.parse(state.nextAttemptAt) : Number.POSITIVE_INFINITY
    if (Number.isFinite(nextAttemptAt) && now >= nextAttemptAt) {
      state.circuitState = 'half-open'
      state.checkedAt = new Date(now).toISOString()
      state.detail = 'Cooldown elapsed; allowing a trial request.'
      this.states.set(provider, state)
      return true
    }

    return false
  }

  recordSuccess(provider: string, health?: ProviderHealth): void {
    const now = this.now()
    const current = this.states.get(provider)
    this.states.set(provider, {
      provider,
      circuitState: 'closed',
      consecutiveFailures: 0,
      consecutiveSuccesses: (current?.consecutiveSuccesses ?? 0) + 1,
      lastFailureAt: current?.lastFailureAt,
      lastSuccessAt: new Date(now).toISOString(),
      nextAttemptAt: undefined,
      checkedAt: health?.checkedAt ?? new Date(now).toISOString(),
      ok: health?.ok ?? true,
      latencyMs: health?.latencyMs,
      detail: health?.detail,
    })
  }

  recordFailure(provider: string, error: unknown, retryable: boolean): void {
    const now = this.now()
    const current = this.states.get(provider)
    const currentFailures = current?.consecutiveFailures ?? 0
    const consecutiveFailures = retryable
      ? current?.circuitState === 'half-open'
        ? this.failureThreshold
        : currentFailures + 1
      : currentFailures
    const shouldOpen = retryable && consecutiveFailures >= this.failureThreshold

    this.states.set(provider, {
      provider,
      circuitState: shouldOpen ? 'open' : 'closed',
      consecutiveFailures,
      consecutiveSuccesses: 0,
      lastFailureAt: new Date(now).toISOString(),
      lastSuccessAt: current?.lastSuccessAt,
      nextAttemptAt: shouldOpen ? new Date(now + this.cooldownMs).toISOString() : current?.nextAttemptAt,
      checkedAt: new Date(now).toISOString(),
      ok: false,
      latencyMs: undefined,
      detail: getErrorDetails(error).message ?? 'Provider request failed',
    })
  }

  getSnapshot(provider: string, available: boolean): ProviderHealthStatus {
    const state = this.states.get(provider)
    return {
      provider,
      available,
      circuitState: state?.circuitState ?? 'closed',
      consecutiveFailures: state?.consecutiveFailures ?? 0,
      consecutiveSuccesses: state?.consecutiveSuccesses ?? 0,
      lastFailureAt: state?.lastFailureAt,
      lastSuccessAt: state?.lastSuccessAt,
      nextAttemptAt: state?.nextAttemptAt,
      checkedAt: state?.checkedAt ?? new Date(this.now()).toISOString(),
      latencyMs: state?.latencyMs,
      detail: state?.detail,
      ok: available && (state?.circuitState ?? 'closed') !== 'open',
    }
  }

  listSnapshots(providers: Iterable<string>, availableProviders: Iterable<string> = []): ProviderHealthStatus[] {
    const availableSet = new Set(availableProviders)
    return [...providers].map((provider) => this.getSnapshot(provider, availableSet.has(provider)))
  }

  reset(): void {
    this.states.clear()
  }
}

export interface ModelRouterOptions {
  healthTracker?: ProviderHealthMonitor
}

export class ModelRouter {
  private readonly healthTracker?: ProviderHealthMonitor

  constructor(
    private readonly registry: ModelRegistry,
    private readonly providers: RouterProviderMap,
    options: ModelRouterOptions = {},
  ) {
    this.healthTracker = options.healthTracker
  }

  resolve(request: Pick<ChatRequest, 'model' | 'requiredCapabilities' | 'metadata'>): RouteResolution {
    const primary = this.registry.get(request.model)
    const capabilities = (request.requiredCapabilities ?? []) as Array<ModelRegistration['capabilities'][number]>

    if (!hasCapabilities(primary, capabilities)) {
      const missing = capabilities.find((capability) => !primary.capabilities.includes(capability))
      throw new UnsupportedCapabilityError(primary.id, missing ?? 'chat')
    }

    const assessments = expandRoutes(primary)
      .filter((candidate) => hasCapabilities(candidate, capabilities))
      .map((candidate) => assessCandidate(candidate, this.providers, this.healthTracker))
      .sort((left, right) => left.explanation.score - right.explanation.score)

    const orderedCandidates = assessments.map((item) => item.candidate)
    const [first, ...rest] = orderedCandidates
    if (!first) {
      throw new ProviderRequestError('router', `No route candidates available for ${request.model}`, 502)
    }

    return {
      primary: first,
      fallbacks: rest,
      explanation: {
        strategy: 'model selection uses request cost/capability/context hints; provider routing uses static priority with latency nudges; circuit breaker enforced separately',
        request: describeRouteRequest(request),
        candidates: assessments.map((item) => item.explanation),
      },
    }
  }

  async chat(request: ChatRequest): Promise<RoutedResult> {
    const resolution = this.resolve(request)
    const attempts: string[] = []

    for (const candidate of [resolution.primary, ...resolution.fallbacks]) {
      const provider = this.providers[candidate.provider]
      if (!provider) {
        attempts.push(`${candidate.provider}:${candidate.id}:missing-provider`)
        continue
      }

      if (this.healthTracker && !this.healthTracker.shouldAllow(candidate.provider)) {
        attempts.push(`${candidate.provider}:${candidate.id}:circuit-open`)
        continue
      }

      try {
        const result = await provider.chat(request, candidate)
        this.healthTracker?.recordSuccess(candidate.provider, result.health)
        attempts.push(`${candidate.provider}:${candidate.id}:ok`)
        return {
          response: result.value,
          model: candidate,
          provider: candidate.provider,
          attempts,
          routeExplanation: resolution.explanation,
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message : 'unknown error'
        const retryable = shouldRetryCandidate(error)
        this.healthTracker?.recordFailure(candidate.provider, error, retryable)
        attempts.push(`${candidate.provider}:${candidate.id}:${retryable ? 'retryable-failed' : 'terminal-failed'}:${reason}`)

        if (!retryable) {
          throw new ProviderRequestError('router', `Provider ${candidate.provider} failed with a non-retryable error`, getErrorStatus(error), {
            attempts,
            provider: candidate.provider,
            model: candidate.id,
            reason,
            routeExplanation: resolution.explanation,
          })
        }
      }
    }

    throw new ProviderRequestError('router', 'All candidate providers failed', 502, {
      attempts,
      routeExplanation: resolution.explanation,
    })
  }

  async embed(request: EmbeddingRequest): Promise<RoutedEmbeddingResult> {
    const requiredCapabilities: ModelCapability[] = [...(request.requiredCapabilities ?? [])]
    if (!requiredCapabilities.includes('embeddings')) {
      requiredCapabilities.push('embeddings')
    }

    const resolution = this.resolve({
      model: request.model,
      requiredCapabilities,
      metadata: request.metadata,
    })
    const attempts: string[] = []

    for (const candidate of [resolution.primary, ...resolution.fallbacks]) {
      const provider = this.providers[candidate.provider]
      if (!provider?.embed) {
        attempts.push(`${candidate.provider}:${candidate.id}:embeddings-unavailable`)
        continue
      }

      if (this.healthTracker && !this.healthTracker.shouldAllow(candidate.provider)) {
        attempts.push(`${candidate.provider}:${candidate.id}:circuit-open`)
        continue
      }

      try {
        const result = await provider.embed(request, candidate)
        this.healthTracker?.recordSuccess(candidate.provider, result.health)
        attempts.push(`${candidate.provider}:${candidate.id}:ok`)
        return {
          response: result.value,
          model: candidate,
          provider: candidate.provider,
          attempts,
          routeExplanation: resolution.explanation,
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message : 'unknown error'
        const retryable = shouldRetryCandidate(error)
        this.healthTracker?.recordFailure(candidate.provider, error, retryable)
        attempts.push(`${candidate.provider}:${candidate.id}:${retryable ? 'retryable-failed' : 'terminal-failed'}:${reason}`)

        if (!retryable) {
          throw new ProviderRequestError('router', `Provider ${candidate.provider} embeddings failed with a non-retryable error`, getErrorStatus(error), {
            attempts,
            provider: candidate.provider,
            model: candidate.id,
            reason,
            routeExplanation: resolution.explanation,
          })
        }
      }
    }

    throw new ProviderRequestError('router', 'All candidate embedding providers failed', 502, {
      attempts,
      routeExplanation: resolution.explanation,
    })
  }
  async *chatStream(request: ChatRequest): AsyncIterable<RoutedResult & { chunk: ChatStreamChunk }> {
    const requiredCapabilities: ModelCapability[] = [...(request.requiredCapabilities ?? [])]
    if (!requiredCapabilities.includes('streaming')) {
      requiredCapabilities.push('streaming')
    }

    const resolution = this.resolve({
      model: request.model,
      requiredCapabilities,
      metadata: request.metadata,
    })
    const attempts: string[] = []

    for (const candidate of [resolution.primary, ...resolution.fallbacks]) {
      const provider = this.providers[candidate.provider]
      if (!provider?.chatStream) {
        attempts.push(`${candidate.provider}:${candidate.id}:streaming-unavailable`)
        continue
      }

      if (this.healthTracker && !this.healthTracker.shouldAllow(candidate.provider)) {
        attempts.push(`${candidate.provider}:${candidate.id}:circuit-open`)
        continue
      }

      try {
        for await (const chunk of provider.chatStream(request, candidate)) {
          yield {
            chunk,
            model: candidate,
            provider: candidate.provider,
            attempts,
            routeExplanation: resolution.explanation,
            response: {
              id: chunk.id,
              model: chunk.model,
              provider: chunk.provider,
              choices: [],
            },
          }
        }

        this.healthTracker?.recordSuccess(candidate.provider, {
          ok: true,
          checkedAt: new Date().toISOString(),
          detail: 'Streaming request completed successfully.',
        })
        attempts.push(`${candidate.provider}:${candidate.id}:ok`)
        return
      } catch (error) {
        const reason = error instanceof Error ? error.message : 'unknown error'
        const retryable = shouldRetryCandidate(error)
        this.healthTracker?.recordFailure(candidate.provider, error, retryable)
        attempts.push(`${candidate.provider}:${candidate.id}:${retryable ? 'retryable-failed' : 'terminal-failed'}:${reason}`)

        if (!retryable) {
          throw new ProviderRequestError('router', `Provider ${candidate.provider} streaming failed with a non-retryable error`, getErrorStatus(error), {
            attempts,
            provider: candidate.provider,
            model: candidate.id,
            reason,
            routeExplanation: resolution.explanation,
          })
        }
      }
    }

    throw new ProviderRequestError('router', 'All candidate streaming providers failed', 502, {
      attempts,
      routeExplanation: resolution.explanation,
    })
  }
}

export interface RouterProviderMap {
  [providerName: string]: LlmProvider
}

function expandRoutes(model: ModelRegistration): ModelRegistration[] {
  if (!model.routes || model.routes.length === 0) {
    return [model]
  }

  return model.routes.map((route) => ({
    ...model,
    provider: route.provider,
    providerModelId: route.providerModelId ?? model.providerModelId,
    baseUrl: route.baseUrl ?? model.baseUrl,
    apiKey: route.apiKey ?? model.apiKey,
    apiKeyEnv: route.apiKeyEnv ?? model.apiKeyEnv,
    routePriority: route.priority,
  }))
}

function assessCandidate(
  candidate: ModelRegistration,
  providers: RouterProviderMap,
  healthTracker?: ProviderHealthMonitor,
): CandidateAssessment {
  const staticPriority = candidate.routePriority ?? candidate.priority ?? 100
  const available = Boolean(providers[candidate.provider])
  const snapshot = healthTracker?.getSnapshot?.(candidate.provider, available)
  const reasons = [`static-priority=${staticPriority}`]
  let score = staticPriority

  if (typeof snapshot?.latencyMs === 'number') {
    const latencyPenalty = Math.round(snapshot.latencyMs / 100)
    score += latencyPenalty
    reasons.push(`latency-penalty=${latencyPenalty}`)
  }

  if (snapshot?.circuitState) {
    reasons.push(`circuit=${snapshot.circuitState}`)
  }

  return {
    candidate,
    explanation: {
      provider: candidate.provider,
      model: candidate.id,
      providerModelId: candidate.providerModelId,
      score,
      staticPriority,
      latencyMs: snapshot?.latencyMs,
      circuitState: snapshot?.circuitState,
      available,
      reasons,
    },
  }
}

export function getAvailableModels(registry: ModelRegistry, providers: RouterProviderMap): ModelRegistration[] {
  return registry.list().filter((model) => {
    if (model.routes?.length) {
      return model.routes.some((route) => Boolean(providers[route.provider]))
    }
    return Boolean(providers[model.provider])
  })
}

export function assertProviders(providers: RouterProviderMap, registry: ModelRegistry): void {
  const missing = registry
    .list()
    .flatMap((model) => (model.routes?.length ? model.routes.map((route) => route.provider) : [model.provider]))
    .filter((provider, index, list) => list.indexOf(provider) === index)
    .filter((provider) => !providers[provider])

  if (missing.length > 0) {
    throw new ModelbankError(`Missing providers: ${missing.join(', ')}`, 'MISSING_PROVIDER', 500)
  }
}

function describeRouteRequest(request: Pick<ChatRequest, 'model' | 'requiredCapabilities' | 'metadata'>): RouteRequestExplanation {
  return {
    requestedModel: request.model,
    selectionMode: readSelectionMode(request.metadata),
    selectionReasons: readSelectionReasons(request.metadata),
    requiredCapabilities: request.requiredCapabilities ?? [],
    estimatedInputTokens: readPositiveNumber(request.metadata?.[ROUTING_METADATA_KEYS.estimatedInputTokens]),
    estimatedTotalTokens: readPositiveNumber(request.metadata?.[ROUTING_METADATA_KEYS.estimatedTotalTokens]),
    costPreference: request.metadata?.[ROUTING_METADATA_KEYS.costPreference],
  }
}

function readSelectionMode(metadata?: Record<string, string>): 'explicit' | 'auto' {
  return metadata?.[ROUTING_METADATA_KEYS.selectionMode] === 'auto' ? 'auto' : 'explicit'
}

function readSelectionReasons(metadata?: Record<string, string>): string[] {
  const raw = metadata?.[ROUTING_METADATA_KEYS.selectionReasons]
  if (!raw) {
    return []
  }

  return raw
    .split(' | ')
    .map((item) => item.trim())
    .filter(Boolean)
}

function readPositiveNumber(value?: string): number | undefined {
  if (!value) {
    return undefined
  }

  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return undefined
  }

  return parsed
}

function shouldRetryCandidate(error: unknown): boolean {
  const details = getErrorDetails(error)
  const normalizedMessage = (details.message ?? '').toLowerCase()

  if (details.code === 'CONFIGURATION_ERROR' || details.name === 'ConfigurationError') {
    return false
  }

  if (details.code === 'UNSUPPORTED_CAPABILITY' || details.name === 'UnsupportedCapabilityError') {
    return false
  }

  if (
    normalizedMessage.includes('unauthorized') ||
    normalizedMessage.includes('forbidden') ||
    normalizedMessage.includes('authentication') ||
    normalizedMessage.includes('invalid api key') ||
    normalizedMessage.includes('bad request') ||
    normalizedMessage.includes('not found')
  ) {
    return false
  }

  if (details.status !== undefined) {
    return details.status === 408 || details.status === 409 || details.status === 429 || details.status >= 500
  }

  return true
}

function getErrorStatus(error: unknown): number {
  return getErrorDetails(error).status ?? 502
}

function getErrorDetails(error: unknown): { status?: number; code?: string; name?: string; message?: string } {
  if (!error || typeof error !== 'object') {
    return {}
  }

  const candidate = error as { status?: number; code?: string; name?: string; message?: string }
  return {
    status: candidate.status,
    code: candidate.code,
    name: candidate.name,
    message: candidate.message,
  }
}

