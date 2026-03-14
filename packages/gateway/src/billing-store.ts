import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { UsageLimitPolicy } from './billing.js'

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const DEFAULT_BILLING_STATE_FILE = 'logs/billing.state.json'

export interface BillingUsageSnapshot {
  id: string
  label?: string
  userId?: string
  username?: string
  tenantId?: string
  totalRequests: number
  successfulRequests: number
  failedRequests: number
  inputTokens: number
  outputTokens: number
  totalTokens: number
  totalCostUsd: number
  lastRequestAt?: string
  rateWindowCount: number
}

interface BillingUsageBucket {
  label?: string
  userId?: string
  username?: string
  tenantId?: string
  totalRequests: number
  successfulRequests: number
  failedRequests: number
  inputTokens: number
  outputTokens: number
  totalTokens: number
  totalCostUsd: number
  lastRequestAt?: string
  recentRequestTimestamps: string[]
}

interface BillingPeriodState {
  requestIds: string[]
  apiKeys: Record<string, BillingUsageBucket>
  tenants: Record<string, BillingUsageBucket>
}

interface BillingStateFile {
  version: 1
  periods: Record<string, BillingPeriodState>
}

export function resolveBillingStatePath(): string {
  return process.env.MODELBANK_BILLING_STATE_FILE?.trim()
    ? resolve(process.env.MODELBANK_BILLING_STATE_FILE.trim())
    : resolve(rootDir, DEFAULT_BILLING_STATE_FILE)
}

export async function recordBillingUsage(input: {
  requestId: string
  recordedAt?: string
  apiKeyId?: string
  apiKeyLabel?: string
  userId?: string
  username?: string
  tenantId?: string
  success: boolean
  inputTokens?: number
  outputTokens?: number
  totalTokens?: number
  costUsd?: number
}): Promise<void> {
  const state = await readState()
  const timestamp = normalizeTimestamp(input.recordedAt)
  const periodKey = toPeriodKey(timestamp)
  const period = state.periods[periodKey] ?? createPeriodState()
  prunePeriod(period, timestamp)

  if (period.requestIds.includes(input.requestId)) {
    state.periods[periodKey] = period
    await writeState(state)
    return
  }
  period.requestIds.push(input.requestId)

  if (input.apiKeyId) {
    const bucket = period.apiKeys[input.apiKeyId] ?? createBucket()
    applyToBucket(bucket, {
      label: input.apiKeyLabel,
      userId: input.userId,
      username: input.username,
      tenantId: input.tenantId,
      success: input.success,
      inputTokens: input.inputTokens,
      outputTokens: input.outputTokens,
      totalTokens: input.totalTokens,
      costUsd: input.costUsd,
      timestamp,
    })
    period.apiKeys[input.apiKeyId] = bucket
  }

  if (input.tenantId) {
    const bucket = period.tenants[input.tenantId] ?? createBucket()
    applyToBucket(bucket, {
      success: input.success,
      inputTokens: input.inputTokens,
      outputTokens: input.outputTokens,
      totalTokens: input.totalTokens,
      costUsd: input.costUsd,
      timestamp,
    })
    period.tenants[input.tenantId] = bucket
  }

  state.periods[periodKey] = period
  await writeState(state)
}

export async function getCurrentBillingSnapshots(now = new Date()): Promise<{
  periodKey: string
  apiKeys: Record<string, BillingUsageSnapshot>
  tenants: Record<string, BillingUsageSnapshot>
}> {
  const state = await readState()
  const timestamp = normalizeTimestamp(now.toISOString())
  const periodKey = toPeriodKey(timestamp)
  const period = state.periods[periodKey] ?? createPeriodState()
  prunePeriod(period, timestamp)
  state.periods[periodKey] = period
  await writeState(state)
  return {
    periodKey,
    apiKeys: Object.fromEntries(Object.entries(period.apiKeys).map(([id, bucket]) => [id, toSnapshot(id, bucket)])),
    tenants: Object.fromEntries(Object.entries(period.tenants).map(([id, bucket]) => [id, toSnapshot(id, bucket)])),
  }
}

export async function getUsageSnapshotForKey(apiKeyId: string, now = new Date()): Promise<BillingUsageSnapshot | undefined> {
  const snapshots = await getCurrentBillingSnapshots(now)
  return snapshots.apiKeys[apiKeyId]
}

export async function getUsageSnapshotForTenant(tenantId: string, now = new Date()): Promise<BillingUsageSnapshot | undefined> {
  const snapshots = await getCurrentBillingSnapshots(now)
  return snapshots.tenants[tenantId]
}

function createPeriodState(): BillingPeriodState {
  return {
    requestIds: [],
    apiKeys: {},
    tenants: {},
  }
}

function createBucket(): BillingUsageBucket {
  return {
    totalRequests: 0,
    successfulRequests: 0,
    failedRequests: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    totalCostUsd: 0,
    recentRequestTimestamps: [],
  }
}

function applyToBucket(bucket: BillingUsageBucket, input: {
  label?: string
  userId?: string
  username?: string
  tenantId?: string
  success: boolean
  inputTokens?: number
  outputTokens?: number
  totalTokens?: number
  costUsd?: number
  timestamp: string
}): void {
  if (input.label) bucket.label = input.label
  if (input.userId) bucket.userId = input.userId
  if (input.username) bucket.username = input.username
  if (input.tenantId) bucket.tenantId = input.tenantId
  bucket.totalRequests += 1
  bucket.successfulRequests += input.success ? 1 : 0
  bucket.failedRequests += input.success ? 0 : 1
  bucket.inputTokens += Math.max(0, Number(input.inputTokens ?? 0))
  bucket.outputTokens += Math.max(0, Number(input.outputTokens ?? 0))
  bucket.totalTokens += Math.max(0, Number(input.totalTokens ?? 0))
  bucket.totalCostUsd = roundCurrency(bucket.totalCostUsd + Math.max(0, Number(input.costUsd ?? 0)))
  bucket.lastRequestAt = input.timestamp
  bucket.recentRequestTimestamps.push(input.timestamp)
  pruneRecentTimestamps(bucket, input.timestamp)
}

function prunePeriod(period: BillingPeriodState, nowIso: string): void {
  const threshold = Date.parse(nowIso) - 60_000
  period.requestIds = period.requestIds.slice(-20_000)
  for (const bucket of Object.values(period.apiKeys)) {
    bucket.totalCostUsd = roundCurrency(bucket.totalCostUsd)
    pruneRecentTimestamps(bucket, nowIso, threshold)
  }
  for (const bucket of Object.values(period.tenants)) {
    bucket.totalCostUsd = roundCurrency(bucket.totalCostUsd)
    pruneRecentTimestamps(bucket, nowIso, threshold)
  }
}

function pruneRecentTimestamps(bucket: BillingUsageBucket, nowIso: string, threshold = Date.parse(nowIso) - 60_000): void {
  bucket.recentRequestTimestamps = bucket.recentRequestTimestamps.filter((value) => Date.parse(value) >= threshold)
}

function toSnapshot(id: string, bucket: BillingUsageBucket): BillingUsageSnapshot {
  return {
    id,
    label: bucket.label,
    userId: bucket.userId,
    username: bucket.username,
    tenantId: bucket.tenantId,
    totalRequests: bucket.totalRequests,
    successfulRequests: bucket.successfulRequests,
    failedRequests: bucket.failedRequests,
    inputTokens: bucket.inputTokens,
    outputTokens: bucket.outputTokens,
    totalTokens: bucket.totalTokens,
    totalCostUsd: roundCurrency(bucket.totalCostUsd),
    lastRequestAt: bucket.lastRequestAt,
    rateWindowCount: bucket.recentRequestTimestamps.length,
  }
}

async function readState(): Promise<BillingStateFile> {
  const filePath = resolveBillingStatePath()
  await mkdir(dirname(filePath), { recursive: true })
  try {
    const raw = (await readFile(filePath, 'utf8')).replace(/^\uFEFF/, '')
    const parsed = raw ? JSON.parse(raw) as Partial<BillingStateFile> : {}
    return {
      version: 1,
      periods: parsed.periods && typeof parsed.periods === 'object' ? parsed.periods as Record<string, BillingPeriodState> : {},
    }
  } catch (error) {
    if ((error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) {
      return { version: 1, periods: {} }
    }
    throw error
  }
}

async function writeState(state: BillingStateFile): Promise<void> {
  await writeFile(resolveBillingStatePath(), JSON.stringify(state, null, 2) + '\n', 'utf8')
}

function toPeriodKey(timestamp: string): string {
  const date = new Date(timestamp)
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`
}

function normalizeTimestamp(value: string | undefined): string {
  const date = value ? new Date(value) : new Date()
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString()
}

function roundCurrency(value: number): number {
  return Number(value.toFixed(6))
}
