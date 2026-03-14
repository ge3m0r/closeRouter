import type { ModelRegistration } from '@modelbank/registry'
import type { RequestLogEntry } from './logging.js'

export interface UsageLimitPolicy {
  requestLimit?: number
  tokenLimit?: number
  rateLimitPerMinute?: number
}

export interface BillingWindow {
  from: string
  to: string
  label: string
}

export interface BillingMetricSummary {
  totalRequests: number
  successfulRequests: number
  failedRequests: number
  totalTokens: number
  inputTokens: number
  outputTokens: number
  averageDurationMs: number
  totalCostUsd: number
}

export interface BillingLimitStatus {
  limit?: number
  used: number
  remaining?: number
  utilization?: number
}

export interface BillingApiKeyItem extends BillingMetricSummary {
  apiKeyId: string
  label?: string
  userId?: string
  username?: string
  tenantId?: string
  limits?: UsageLimitPolicy
  requestQuota: BillingLimitStatus
  tokenQuota: BillingLimitStatus
}

export interface BillingTenantItem extends BillingMetricSummary {
  tenantId: string
  limits?: UsageLimitPolicy
  requestQuota: BillingLimitStatus
  tokenQuota: BillingLimitStatus
}

export interface BillingModelItem extends BillingMetricSummary {
  model: string
  provider?: string
}

export interface BillingProviderItem extends BillingMetricSummary {
  provider: string
}

export interface BillingReport {
  window: BillingWindow
  summary: BillingMetricSummary
  models: BillingModelItem[]
  providers: BillingProviderItem[]
  tenants: BillingTenantItem[]
  apiKeys: BillingApiKeyItem[]
}

export interface UsageCounterSummary {
  totalRequests: number
  totalTokens: number
}

export interface UsagePolicyViolation {
  kind: 'request_limit' | 'token_limit' | 'rate_limit'
  limit: number
  used: number
  projected: number
}

export function resolveCurrentBillingWindow(now = new Date()): BillingWindow {
  const year = now.getUTCFullYear()
  const month = now.getUTCMonth()
  const from = new Date(Date.UTC(year, month, 1, 0, 0, 0, 0)).toISOString()
  return {
    from,
    to: now.toISOString(),
    label: now.toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }),
  }
}

export function summarizeUsageCounters(entries: RequestLogEntry[]): UsageCounterSummary {
  return entries.reduce((summary, entry) => ({
    totalRequests: summary.totalRequests + 1,
    totalTokens: summary.totalTokens + Number(entry.usage?.totalTokens ?? 0),
  }), { totalRequests: 0, totalTokens: 0 })
}

export function evaluateUsagePolicy(options: {
  currentPeriod: UsageCounterSummary
  currentRateCount: number
  limits?: UsageLimitPolicy
  projectedRequestCount?: number
  projectedTokens?: number
}): UsagePolicyViolation | undefined {
  const limits = options.limits
  if (!limits) {
    return undefined
  }

  const nextRequests = options.currentPeriod.totalRequests + Math.max(1, options.projectedRequestCount ?? 1)
  if (limits.requestLimit && nextRequests > limits.requestLimit) {
    return {
      kind: 'request_limit',
      limit: limits.requestLimit,
      used: options.currentPeriod.totalRequests,
      projected: nextRequests,
    }
  }

  const projectedTokens = Math.max(0, options.projectedTokens ?? 0)
  const nextTokens = options.currentPeriod.totalTokens + projectedTokens
  if (limits.tokenLimit && nextTokens > limits.tokenLimit) {
    return {
      kind: 'token_limit',
      limit: limits.tokenLimit,
      used: options.currentPeriod.totalTokens,
      projected: nextTokens,
    }
  }

  const nextRate = options.currentRateCount + Math.max(1, options.projectedRequestCount ?? 1)
  if (limits.rateLimitPerMinute && nextRate > limits.rateLimitPerMinute) {
    return {
      kind: 'rate_limit',
      limit: limits.rateLimitPerMinute,
      used: options.currentRateCount,
      projected: nextRate,
    }
  }

  return undefined
}

export function estimateRequestTokens(payload: unknown, endpoint: string): number {
  if (!payload || typeof payload !== 'object') {
    return 0
  }

  if (endpoint === '/v1/embeddings') {
    const record = payload as { input?: unknown }
    return estimateUnknownTokens(record.input)
  }

  if (endpoint === '/v1/responses') {
    const record = payload as { input?: unknown; max_output_tokens?: unknown }
    return estimateUnknownTokens(record.input) + estimatePositiveInteger(record.max_output_tokens)
  }

  const record = payload as { messages?: unknown; maxTokens?: unknown; max_tokens?: unknown; max_output_tokens?: unknown }
  const messageTokens = Array.isArray(record.messages)
    ? record.messages.reduce<number>((sum, message) => sum + estimateUnknownTokens(message && typeof message === 'object' ? (message as { content?: unknown }).content : message), 0)
    : 0
  return messageTokens
    + estimatePositiveInteger(record.maxTokens)
    + estimatePositiveInteger(record.max_tokens)
    + estimatePositiveInteger(record.max_output_tokens)
}

export function buildBillingReport(options: {
  window: BillingWindow
  entries: RequestLogEntry[]
  models: ModelRegistration[]
  tenantLimits?: Record<string, UsageLimitPolicy>
  apiKeyLimits?: Record<string, UsageLimitPolicy>
}): BillingReport {
  const modelMap = new Map(options.models.map((model) => [model.id, model]))
  const summary = createMetricAccumulator()
  const byModel = new Map<string, ReturnType<typeof createMetricAccumulator> & { model: string; provider?: string }>()
  const byProvider = new Map<string, ReturnType<typeof createMetricAccumulator> & { provider: string }>()
  const byTenant = new Map<string, ReturnType<typeof createMetricAccumulator> & { tenantId: string }>()
  const byApiKey = new Map<string, ReturnType<typeof createMetricAccumulator> & { apiKeyId: string; label?: string; userId?: string; username?: string; tenantId?: string }>()

  for (const entry of options.entries) {
    const cost = calculateRequestCostUsd(entry, modelMap.get(entry.model))
    applyEntryToMetric(summary, entry, cost)

    const modelKey = entry.model + '::' + (entry.provider ?? '')
    const modelMetric = byModel.get(modelKey) ?? { ...createMetricAccumulator(), model: entry.model, provider: entry.provider }
    applyEntryToMetric(modelMetric, entry, cost)
    byModel.set(modelKey, modelMetric)

    const providerKey = entry.provider ?? 'unknown'
    const providerMetric = byProvider.get(providerKey) ?? { ...createMetricAccumulator(), provider: providerKey }
    applyEntryToMetric(providerMetric, entry, cost)
    byProvider.set(providerKey, providerMetric)

    const tenantKey = entry.tenantId ?? 'anonymous'
    const tenantMetric = byTenant.get(tenantKey) ?? { ...createMetricAccumulator(), tenantId: tenantKey }
    applyEntryToMetric(tenantMetric, entry, cost)
    byTenant.set(tenantKey, tenantMetric)

    if (entry.apiKeyId) {
      const apiKeyMetric = byApiKey.get(entry.apiKeyId) ?? {
        ...createMetricAccumulator(),
        apiKeyId: entry.apiKeyId,
        label: entry.apiKeyLabel,
        userId: entry.userId,
        username: entry.username,
        tenantId: entry.tenantId,
      }
      applyEntryToMetric(apiKeyMetric, entry, cost)
      if (!apiKeyMetric.label && entry.apiKeyLabel) apiKeyMetric.label = entry.apiKeyLabel
      if (!apiKeyMetric.username && entry.username) apiKeyMetric.username = entry.username
      if (!apiKeyMetric.tenantId && entry.tenantId) apiKeyMetric.tenantId = entry.tenantId
      byApiKey.set(entry.apiKeyId, apiKeyMetric)
    }
  }

  return {
    window: options.window,
    summary: finalizeMetric(summary),
    models: [...byModel.values()].map((item) => ({ ...finalizeMetric(item), model: item.model, provider: item.provider })).sort((left, right) => right.totalCostUsd - left.totalCostUsd || right.totalRequests - left.totalRequests),
    providers: [...byProvider.values()].map((item) => ({ ...finalizeMetric(item), provider: item.provider })).sort((left, right) => right.totalCostUsd - left.totalCostUsd || right.totalRequests - left.totalRequests),
    tenants: [...byTenant.values()].map((item) => ({ ...finalizeMetric(item), tenantId: item.tenantId, limits: options.tenantLimits?.[item.tenantId], requestQuota: buildLimitStatus(options.tenantLimits?.[item.tenantId]?.requestLimit, item.totalRequests), tokenQuota: buildLimitStatus(options.tenantLimits?.[item.tenantId]?.tokenLimit, item.totalTokens) })).sort((left, right) => right.totalCostUsd - left.totalCostUsd || right.totalRequests - left.totalRequests),
    apiKeys: [...byApiKey.values()].map((item) => ({ ...finalizeMetric(item), apiKeyId: item.apiKeyId, label: item.label, userId: item.userId, username: item.username, tenantId: item.tenantId, limits: options.apiKeyLimits?.[item.apiKeyId], requestQuota: buildLimitStatus(options.apiKeyLimits?.[item.apiKeyId]?.requestLimit, item.totalRequests), tokenQuota: buildLimitStatus(options.apiKeyLimits?.[item.apiKeyId]?.tokenLimit, item.totalTokens) })).sort((left, right) => right.totalCostUsd - left.totalCostUsd || right.totalRequests - left.totalRequests),
  }
}

function createMetricAccumulator() {
  return {
    totalRequests: 0,
    successfulRequests: 0,
    failedRequests: 0,
    totalTokens: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalDurationMs: 0,
    totalCostUsd: 0,
  }
}

function applyEntryToMetric(metric: ReturnType<typeof createMetricAccumulator>, entry: RequestLogEntry, cost: number): void {
  metric.totalRequests += 1
  metric.successfulRequests += entry.success ? 1 : 0
  metric.failedRequests += entry.success ? 0 : 1
  metric.totalTokens += Number(entry.usage?.totalTokens ?? 0)
  metric.inputTokens += Number(entry.usage?.inputTokens ?? 0)
  metric.outputTokens += Number(entry.usage?.outputTokens ?? 0)
  metric.totalDurationMs += Number(entry.durationMs ?? 0)
  metric.totalCostUsd += cost
}

function finalizeMetric(metric: ReturnType<typeof createMetricAccumulator>): BillingMetricSummary {
  return {
    totalRequests: metric.totalRequests,
    successfulRequests: metric.successfulRequests,
    failedRequests: metric.failedRequests,
    totalTokens: metric.totalTokens,
    inputTokens: metric.inputTokens,
    outputTokens: metric.outputTokens,
    averageDurationMs: metric.totalRequests > 0 ? Math.round(metric.totalDurationMs / metric.totalRequests) : 0,
    totalCostUsd: roundCurrency(metric.totalCostUsd),
  }
}

function buildLimitStatus(limit: number | undefined, used: number): BillingLimitStatus {
  if (!limit || limit <= 0) {
    return { used }
  }
  const remaining = Math.max(0, limit - used)
  return {
    limit,
    used,
    remaining,
    utilization: limit > 0 ? Math.min(100, Number(((used / limit) * 100).toFixed(2))) : undefined,
  }
}

function calculateRequestCostUsd(entry: RequestLogEntry, model?: ModelRegistration): number {
  return calculateUsageCostUsd(model?.pricing, entry.usage)
}

export function calculateUsageCostUsd(pricing: { inputPer1M?: number; outputPer1M?: number } | undefined, usage: { inputTokens?: number; outputTokens?: number } | undefined): number {
  if (!pricing) {
    return 0
  }
  const inputCost = Number(usage?.inputTokens ?? 0) * Number(pricing.inputPer1M ?? 0) / 1_000_000
  const outputCost = Number(usage?.outputTokens ?? 0) * Number(pricing.outputPer1M ?? 0) / 1_000_000
  return roundCurrency(inputCost + outputCost)
}

function roundCurrency(value: number): number {
  return Number(value.toFixed(6))
}

function estimateUnknownTokens(value: unknown): number {
  if (typeof value === 'string') {
    return estimateStringTokens(value)
  }
  if (Array.isArray(value)) {
    return value.reduce<number>((sum, item) => sum + estimateUnknownTokens(item), 0)
  }
  if (value && typeof value === 'object') {
    return Object.values(value as Record<string, unknown>).reduce<number>((sum, item) => sum + estimateUnknownTokens(item), 0)
  }
  return 0
}

function estimateStringTokens(value: string): number {
  const trimmed = value.trim()
  return trimmed ? Math.max(1, Math.ceil(trimmed.length / 4)) : 0
}

function estimatePositiveInteger(value: unknown): number {
  const numberValue = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : 0
  return Number.isFinite(numberValue) && numberValue > 0 ? Math.round(numberValue) : 0
}
