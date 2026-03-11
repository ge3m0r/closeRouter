import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  classifyErrorCategory,
  createRequestLogStoreFromOptions,
  MySqlRequestLogStore,
  readDailyModelUsageStats,
  readEndpointUsageStats,
  readModelUsageStats,
  readProviderUsageStats,
  readTenantUsageStats,
  setRequestLogStore,
  SQLiteRequestLogStore,
  type RequestLogEntry,
} from '../packages/gateway/src/logging.js'

let logDir = ''
let logFile = ''
let logDbFile = ''

describe('model usage stats', () => {
  beforeEach(async () => {
    logDir = await mkdtemp(join(tmpdir(), 'modelbank-stats-'))
    logFile = join(logDir, 'requests.jsonl')
    logDbFile = join(logDir, 'requests.sqlite')
    process.env.MODELBANK_REQUEST_LOG_FILE = logFile
  })

  afterEach(() => {
    delete process.env.MODELBANK_REQUEST_LOG_FILE
    delete process.env.MODELBANK_REQUEST_LOG_DB_FILE
    delete process.env.MODELBANK_REQUEST_LOG_STORE
    setRequestLogStore(undefined)
  })

  it('aggregates usage by logical model and provider', async () => {
    const lines = [
      {
        requestId: '1',
        tenantId: 'tenant-a',
        endpoint: '/v1/chat/completions',
        model: 'default-chat',
        provider: 'openai',
        success: true,
        stream: false,
        startedAt: '2026-03-10T00:00:00.000Z',
        durationMs: 100,
        usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 },
      },
      {
        requestId: '2',
        tenantId: 'tenant-a',
        endpoint: '/v1/chat/completions',
        model: 'default-chat',
        provider: 'openai',
        success: false,
        stream: false,
        startedAt: '2026-03-10T00:01:00.000Z',
        durationMs: 200,
        error: { code: 'OPENAI_API_KEY_INVALID', message: 'Invalid API key' },
      },
      {
        requestId: '3',
        tenantId: 'tenant-b',
        endpoint: '/v1/chat/completions',
        model: 'fast-chat',
        provider: 'deepseek',
        success: true,
        stream: true,
        startedAt: '2026-03-10T00:02:00.000Z',
        durationMs: 300,
        usage: { inputTokens: 5, outputTokens: 15, totalTokens: 20 },
      },
    ]

    await writeFile(logFile, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`, 'utf8')

    const stats = await readModelUsageStats()
    const defaultChat = stats.find((item) => item.model === 'default-chat')
    const fastChat = stats.find((item) => item.model === 'fast-chat')

    expect(defaultChat?.totalRequests).toBe(2)
    expect(defaultChat?.successfulRequests).toBe(1)
    expect(defaultChat?.failedRequests).toBe(1)
    expect(defaultChat?.averageDurationMs).toBe(150)
    expect(defaultChat?.providers[0]?.provider).toBe('openai')
    expect(defaultChat?.providers[0]?.count).toBe(2)
    expect(defaultChat?.totalTokens).toBe(30)
    expect(defaultChat?.errorCategories[0]?.category).toBe('authentication')
    expect(defaultChat?.errorCategories[0]?.count).toBe(1)

    expect(fastChat?.streamingRequests).toBe(1)
    expect(fastChat?.providers[0]?.provider).toBe('deepseek')
    expect(fastChat?.totalTokens).toBe(20)
  })

  it('aggregates usage by day and model', async () => {
    const lines = [
      {
        requestId: '1',
        tenantId: 'tenant-a',
        endpoint: '/v1/chat/completions',
        model: 'default-chat',
        provider: 'openai',
        success: true,
        stream: false,
        startedAt: '2026-03-10T08:00:00.000Z',
        durationMs: 100,
        usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 },
      },
      {
        requestId: '2',
        tenantId: 'tenant-a',
        endpoint: '/v1/chat/completions',
        model: 'default-chat',
        provider: 'openai',
        success: true,
        stream: false,
        startedAt: '2026-03-11T09:00:00.000Z',
        durationMs: 200,
        usage: { inputTokens: 12, outputTokens: 22, totalTokens: 34 },
      },
    ]

    await writeFile(logFile, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`, 'utf8')

    const stats = await readDailyModelUsageStats()
    expect(stats).toHaveLength(2)
    expect(stats[0]?.date).toBe('2026-03-11')
    expect(stats[0]?.model).toBe('default-chat')
    expect(stats[0]?.totalTokens).toBe(34)
    expect(stats[1]?.date).toBe('2026-03-10')
    expect(stats[1]?.totalTokens).toBe(30)
  })

  it('aggregates usage by tenant', async () => {
    const lines = [
      {
        requestId: '1',
        tenantId: 'tenant-a',
        endpoint: '/v1/chat/completions',
        model: 'default-chat',
        provider: 'openai',
        success: true,
        stream: false,
        startedAt: '2026-03-10T00:00:00.000Z',
        durationMs: 100,
        usage: { totalTokens: 30 },
      },
      {
        requestId: '2',
        tenantId: 'tenant-a',
        endpoint: '/v1/responses',
        model: 'fast-chat',
        provider: 'deepseek',
        success: false,
        stream: false,
        startedAt: '2026-03-10T00:01:00.000Z',
        durationMs: 200,
        error: { code: 'PROVIDER_TIMEOUT', message: 'Provider timeout' },
      },
      {
        requestId: '3',
        endpoint: '/v1/chat/completions',
        model: 'default-chat',
        provider: 'openai',
        success: true,
        stream: true,
        startedAt: '2026-03-10T00:02:00.000Z',
        durationMs: 300,
        usage: { totalTokens: 20 },
      },
    ]

    await writeFile(logFile, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`, 'utf8')

    const stats = await readTenantUsageStats()
    const tenantA = stats.find((item) => item.tenantId === 'tenant-a')
    const anonymous = stats.find((item) => item.tenantId === 'anonymous')

    expect(tenantA?.totalRequests).toBe(2)
    expect(tenantA?.failedRequests).toBe(1)
    expect(tenantA?.providers.map((item) => item.provider)).toEqual(['openai', 'deepseek'])
    expect(tenantA?.errorCategories[0]?.category).toBe('timeout')
    expect(anonymous?.streamingRequests).toBe(1)
  })

  it('aggregates usage by provider', async () => {
    const lines = [
      {
        requestId: '1',
        tenantId: 'tenant-a',
        endpoint: '/v1/chat/completions',
        model: 'default-chat',
        provider: 'openai',
        success: true,
        stream: false,
        startedAt: '2026-03-10T00:00:00.000Z',
        durationMs: 100,
        usage: { totalTokens: 30 },
      },
      {
        requestId: '2',
        tenantId: 'tenant-a',
        endpoint: '/v1/chat/completions',
        model: 'fast-chat',
        provider: 'openai',
        success: false,
        stream: true,
        startedAt: '2026-03-10T00:01:00.000Z',
        durationMs: 300,
        error: { code: 'RATE_LIMITED', message: '429 quota reached' },
      },
      {
        requestId: '3',
        tenantId: 'tenant-b',
        endpoint: '/v1/chat/completions',
        model: 'balanced-chat',
        provider: 'deepseek',
        success: true,
        stream: false,
        startedAt: '2026-03-10T00:02:00.000Z',
        durationMs: 200,
        usage: { totalTokens: 20 },
      },
    ]

    await writeFile(logFile, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`, 'utf8')

    const stats = await readProviderUsageStats()
    const openai = stats.find((item) => item.provider === 'openai')
    const deepseek = stats.find((item) => item.provider === 'deepseek')

    expect(openai?.totalRequests).toBe(2)
    expect(openai?.failedRequests).toBe(1)
    expect(openai?.streamingRequests).toBe(1)
    expect(openai?.errorCategories[0]?.category).toBe('rate_limit')
    expect(deepseek?.totalTokens).toBe(20)
  })

  it('aggregates usage by endpoint', async () => {
    const lines = [
      {
        requestId: '1',
        tenantId: 'tenant-a',
        endpoint: '/v1/chat/completions',
        model: 'default-chat',
        provider: 'openai',
        success: true,
        stream: false,
        startedAt: '2026-03-10T00:00:00.000Z',
        durationMs: 100,
        usage: { totalTokens: 30 },
      },
      {
        requestId: '2',
        tenantId: 'tenant-b',
        endpoint: '/v1/responses',
        model: 'fast-chat',
        provider: 'deepseek',
        success: true,
        stream: true,
        startedAt: '2026-03-10T00:01:00.000Z',
        durationMs: 250,
        usage: { totalTokens: 25 },
      },
      {
        requestId: '3',
        tenantId: 'tenant-b',
        endpoint: '/v1/responses',
        model: 'fast-chat',
        provider: 'deepseek',
        success: false,
        stream: false,
        startedAt: '2026-03-10T00:02:00.000Z',
        durationMs: 150,
        error: { code: 'INTERNAL_ERROR', message: 'Unexpected failure' },
      },
    ]

    await writeFile(logFile, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`, 'utf8')

    const stats = await readEndpointUsageStats()
    const completions = stats.find((item) => item.endpoint === '/v1/chat/completions')
    const responses = stats.find((item) => item.endpoint === '/v1/responses')

    expect(completions?.totalRequests).toBe(1)
    expect(responses?.totalRequests).toBe(2)
    expect(responses?.failedRequests).toBe(1)
    expect(responses?.streamingRequests).toBe(1)
    expect(responses?.totalTokens).toBe(25)
    expect(responses?.errorCategories[0]?.category).toBe('internal')
  })

  it('filters stats by date range', async () => {
    const lines = [
      {
        requestId: '1',
        endpoint: '/v1/chat/completions',
        model: 'default-chat',
        provider: 'openai',
        tenantId: 'tenant-a',
        success: true,
        stream: false,
        startedAt: '2026-03-10T00:00:00.000Z',
        durationMs: 100,
      },
      {
        requestId: '2',
        endpoint: '/v1/chat/completions',
        model: 'default-chat',
        provider: 'deepseek',
        tenantId: 'tenant-b',
        success: true,
        stream: false,
        startedAt: '2026-03-12T00:00:00.000Z',
        durationMs: 100,
      },
    ]

    await writeFile(logFile, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`, 'utf8')

    const stats = await readModelUsageStats({ from: '2026-03-11T00:00:00.000Z', to: '2026-03-12T00:00:00.000Z' })
    expect(stats).toHaveLength(1)
    expect(stats[0]?.totalRequests).toBe(1)
  })

  it('filters stats by provider and tenant', async () => {
    const lines = [
      {
        requestId: '1',
        endpoint: '/v1/chat/completions',
        model: 'default-chat',
        provider: 'openai',
        tenantId: 'tenant-a',
        success: true,
        stream: false,
        startedAt: '2026-03-10T00:00:00.000Z',
        durationMs: 100,
      },
      {
        requestId: '2',
        endpoint: '/v1/chat/completions',
        model: 'default-chat',
        provider: 'openai',
        tenantId: 'tenant-b',
        success: true,
        stream: false,
        startedAt: '2026-03-10T00:01:00.000Z',
        durationMs: 100,
      },
      {
        requestId: '3',
        endpoint: '/v1/chat/completions',
        model: 'default-chat',
        provider: 'deepseek',
        tenantId: 'tenant-a',
        success: true,
        stream: false,
        startedAt: '2026-03-10T00:02:00.000Z',
        durationMs: 100,
      },
    ]

    await writeFile(logFile, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`, 'utf8')

    const stats = await readModelUsageStats({ provider: 'openai', tenant: 'tenant-a' })
    expect(stats).toHaveLength(1)
    expect(stats[0]?.totalRequests).toBe(1)
  })

  it('can aggregate stats from an injected request log store', async () => {
    const entries: RequestLogEntry[] = [
      {
        requestId: 'injected-1',
        endpoint: '/v1/embeddings',
        model: 'default-chat',
        provider: 'openai',
        tenantId: 'tenant-a',
        success: true,
        stream: false,
        startedAt: '2026-03-10T00:00:00.000Z',
        durationMs: 80,
        usage: { inputTokens: 3, totalTokens: 3 },
      },
    ]

    setRequestLogStore({
      append: vi.fn(),
      read: vi.fn().mockResolvedValue(entries),
    })

    const stats = await readEndpointUsageStats()

    expect(stats).toHaveLength(1)
    expect(stats[0]?.endpoint).toBe('/v1/embeddings')
    expect(stats[0]?.totalRequests).toBe(1)
    expect(stats[0]?.totalTokens).toBe(3)
  })

  it('can switch request log storage to sqlite', () => {
    process.env.MODELBANK_REQUEST_LOG_STORE = 'sqlite'
    process.env.MODELBANK_REQUEST_LOG_DB_FILE = logDbFile

    const store = createRequestLogStoreFromOptions({ sqlitePath: logDbFile })

    expect(store).toBeInstanceOf(SQLiteRequestLogStore)
  })

  it('can switch request log storage to mysql compatibility mode', () => {
    process.env.MODELBANK_REQUEST_LOG_STORE = 'mysql'
    process.env.MODELBANK_REQUEST_LOG_MYSQL_URL = 'mysql://root:secret@127.0.0.1:3306/modelbank'

    const store = createRequestLogStoreFromOptions({ mysqlUrl: process.env.MODELBANK_REQUEST_LOG_MYSQL_URL })

    expect(store).toBeInstanceOf(MySqlRequestLogStore)
  })
  it('reads matching stats from sqlite without jsonl', async () => {
    process.env.MODELBANK_REQUEST_LOG_STORE = 'sqlite'
    process.env.MODELBANK_REQUEST_LOG_DB_FILE = logDbFile

    const store = new SQLiteRequestLogStore(logDbFile)
    setRequestLogStore(store)

    await store.append({
      requestId: 'sqlite-1',
      endpoint: '/v1/chat/completions',
      model: 'default-chat',
      provider: 'openai',
      tenantId: 'tenant-a',
      success: true,
      stream: false,
      startedAt: '2026-03-10T00:00:00.000Z',
      durationMs: 120,
      usage: { totalTokens: 12 },
    })
    await store.append({
      requestId: 'sqlite-2',
      endpoint: '/v1/chat/completions',
      model: 'default-chat',
      provider: 'deepseek',
      tenantId: 'tenant-b',
      success: false,
      stream: false,
      startedAt: '2026-03-11T00:00:00.000Z',
      durationMs: 240,
      error: { code: 'RATE_LIMITED', message: '429 quota reached' },
    })

    const stats = await readModelUsageStats({ provider: 'openai', tenant: 'tenant-a' })

    expect(stats).toHaveLength(1)
    expect(stats[0]?.model).toBe('default-chat')
    expect(stats[0]?.totalRequests).toBe(1)
    expect(stats[0]?.successfulRequests).toBe(1)
    expect(stats[0]?.totalTokens).toBe(12)
  })
  it('classifies common upstream failure categories', () => {
    expect(classifyErrorCategory('OPENAI_API_KEY_INVALID', 'Invalid API key')).toBe('authentication')
    expect(classifyErrorCategory('RATE_LIMITED', '429 quota reached')).toBe('rate_limit')
    expect(classifyErrorCategory('PROVIDER_TIMEOUT', 'Request timed out')).toBe('timeout')
    expect(classifyErrorCategory('PROVIDER_REQUEST_FAILED', '502 upstream')).toBe('upstream')
    expect(classifyErrorCategory('INTERNAL_ERROR', 'Unexpected failure')).toBe('internal')
  })
})




