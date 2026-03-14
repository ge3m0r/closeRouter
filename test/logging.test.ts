import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  classifyErrorCategory,
  createRequestLogStoreFromOptions,
  MySqlRequestLogStore,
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
    delete process.env.MODELBANK_REQUEST_LOG_MYSQL_URL
    delete process.env.MODELBANK_REQUEST_LOG_MYSQL_TABLE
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
  it('reads mysql rows through the shared sql store base', async () => {
    process.env.MODELBANK_REQUEST_LOG_STORE = 'mysql'
    process.env.MODELBANK_REQUEST_LOG_MYSQL_URL = 'mysql://root:secret@127.0.0.1:3306/modelbank'
    process.env.MODELBANK_REQUEST_LOG_MYSQL_TABLE = 'request_logs'

    const execute = vi.fn(async (sql: string, values?: unknown[]) => {
      if (sql.includes('CREATE TABLE IF NOT EXISTS `request_logs`')) {
        return [[], []] as const
      }
      if (sql.includes('FROM `request_logs`') && sql.includes('ORDER BY started_at ASC')) {
        expect(values).toEqual(['tenant-a'])
        return [[{
          request_id: 'mysql-read-1',
          tenant_id: 'tenant-a',
          user_id: 'user-1',
          username: 'alice',
          endpoint: '/v1/chat/completions',
          model: 'default-chat',
          provider: 'openai',
          success: 1,
          stream: 0,
          started_at: '2026-03-10 00:00:00.000',
          duration_ms: 120,
          input_tokens: 10,
          output_tokens: 20,
          total_tokens: 30,
          attempts_json: '["openai"]',
          error_code: null,
          error_category: null,
          error_message: null,
        }], []] as const
      }
      throw new Error('Unexpected SQL: ' + sql)
    })

    const store = new MySqlRequestLogStore('mysql://root:secret@127.0.0.1:3306/modelbank', 'request_logs', { execute } as never)
    const rows = await store.read({ tenant: 'tenant-a' })

    expect(rows).toHaveLength(1)
    expect(rows[0]?.requestId).toBe('mysql-read-1')
    expect(rows[0]?.startedAt).toBe('2026-03-10T00:00:00.000Z')
    expect(rows[0]?.attempts).toEqual(['openai'])
    expect(rows[0]?.username).toBe('alice')
  })
  it('writes logs and aggregates stats directly from mysql store', async () => {
    process.env.MODELBANK_REQUEST_LOG_STORE = 'mysql'
    process.env.MODELBANK_REQUEST_LOG_MYSQL_URL = 'mysql://root:secret@127.0.0.1:3306/modelbank'
    process.env.MODELBANK_REQUEST_LOG_MYSQL_TABLE = 'request_logs'

    const execute = vi.fn(async (sql: string, values?: unknown[]) => {
      if (sql.includes('CREATE TABLE IF NOT EXISTS `request_logs`')) {
        return [[], []] as const
      }
      if (sql.includes('INSERT INTO `request_logs`')) {
        return [{ affectedRows: 1 }, []] as const
      }
      if (sql.includes("'summary' AS summary_key")) {
        expect(values).toEqual(['tenant-a'])
        return [[{ summary_key: 'summary', total_requests: 2, successful_requests: 1, failed_requests: 1, streaming_requests: 0, average_duration_ms: 150, input_tokens: 10, output_tokens: 20, total_tokens: 30 }], []] as const
      }
      if (sql.includes('GROUP BY model, provider')) {
        expect(values).toEqual(['tenant-a'])
        return [[{ model_key: 'default-chat', provider: 'openai', count: 2, success_count: 1, failure_count: 1 }], []] as const
      }
      if (sql.includes("COALESCE(error_category, 'unknown') AS error_category")) {
        expect(values).toEqual(['tenant-a'])
        return [[{ model_key: 'default-chat', error_category: 'rate_limit', count: 1 }], []] as const
      }
      if (sql.includes('GROUP BY model')) {
        expect(values).toEqual(['tenant-a'])
        return [[{ model_key: 'default-chat', total_requests: 2, successful_requests: 1, failed_requests: 1, streaming_requests: 0, average_duration_ms: 150, input_tokens: 10, output_tokens: 20, total_tokens: 30 }], []] as const
      }
      throw new Error('Unexpected SQL: ' + sql)
    })

    const store = new MySqlRequestLogStore('mysql://root:secret@127.0.0.1:3306/modelbank', 'request_logs', { execute } as never)
    await store.append({
      requestId: 'mysql-runtime-1',
      tenantId: 'tenant-a',
      userId: 'user-1',
      username: 'alice',
      endpoint: '/v1/chat/completions',
      model: 'default-chat',
      provider: 'openai',
      success: true,
      stream: false,
      startedAt: '2026-03-10T00:00:00.000Z',
      durationMs: 120,
      usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 },
    })

    expect(execute).toHaveBeenNthCalledWith(1, expect.stringContaining('CREATE TABLE IF NOT EXISTS `request_logs`'))
    expect(execute).toHaveBeenNthCalledWith(2, expect.stringContaining('INSERT INTO `request_logs`'), expect.arrayContaining(['mysql-runtime-1', 'tenant-a', 'user-1', 'alice']))

    setRequestLogStore(store)
    const stats = await readModelUsageStats({ tenant: 'tenant-a' })
    const summary = await readUsageSummary({ tenant: 'tenant-a' })

    expect(stats).toHaveLength(1)
    expect(stats[0]?.model).toBe('default-chat')
    expect(stats[0]?.providers[0]?.provider).toBe('openai')
    expect(stats[0]?.errorCategories[0]?.category).toBe('rate_limit')
    expect(summary.totalRequests).toBe(2)
    expect(summary.totalTokens).toBe(30)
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
  it('builds observability views from an injected request log store', async () => {
    const entries: RequestLogEntry[] = [
      {
        requestId: 'obs-1',
        endpoint: '/v1/chat/completions',
        model: 'default-chat',
        provider: 'openai',
        tenantId: 'tenant-a',
        username: 'alice',
        success: false,
        stream: false,
        startedAt: '2026-03-10T00:00:00.000Z',
        durationMs: 6200,
        attempts: ['openai:default-chat:retryable-failed:timeout', 'deepseek:fast-chat:ok'],
        route: {
          selectionMode: 'auto',
          strategy: 'latency-weighted',
          reasons: ['client requested automatic model selection', 'selected fast-chat based on context fit'],
        },
        error: { code: 'RATE_LIMITED', message: '429 quota reached' },
      },
      {
        requestId: 'obs-2',
        endpoint: '/v1/responses',
        model: 'fast-chat',
        provider: 'deepseek',
        tenantId: 'tenant-b',
        username: 'bob',
        success: true,
        stream: true,
        startedAt: '2026-03-10T00:01:00.000Z',
        durationMs: 180,
        attempts: ['deepseek:fast-chat:ok'],
        route: {
          selectionMode: 'explicit',
          strategy: 'direct',
          reasons: ['requested model fast-chat'],
        },
      },
    ]

    setRequestLogStore({
      append: vi.fn(),
      read: vi.fn().mockResolvedValue(entries),
    })

    process.env.MODELBANK_ALERT_ROUTE_FAILOVER_WARN_COUNT = '1'
    const errors = await readErrorTracking()
    const slowRequests = await readSlowRequests({}, { thresholdMs: 5000 })
    const providerSla = await readProviderSlaStats({}, { slowThresholdMs: 5000 })
    const routes = await readRouteAuditTrail()
    const alerts = await readActiveAlerts()
    delete process.env.MODELBANK_ALERT_ROUTE_FAILOVER_WARN_COUNT

    expect(errors[0]?.errorCategory).toBe('rate_limit')
    expect(errors[0]?.routeSelectionModes).toContain('auto')
    expect(slowRequests[0]?.requestId).toBe('obs-1')
    expect(providerSla.find((item) => item.provider === 'openai')?.slowRequestCount).toBe(1)
    expect(routes[0]?.routeStrategy).toBe('direct')
    expect(alerts.some((item) => item.category === 'error_rate')).toBe(true)
    expect(alerts.some((item) => item.category === 'route_failover')).toBe(true)
  })

  it('classifies common upstream failure categories', () => {
    expect(classifyErrorCategory('OPENAI_API_KEY_INVALID', 'Invalid API key')).toBe('authentication')
    expect(classifyErrorCategory('RATE_LIMITED', '429 quota reached')).toBe('rate_limit')
    expect(classifyErrorCategory('PROVIDER_TIMEOUT', 'Request timed out')).toBe('timeout')
    expect(classifyErrorCategory('PROVIDER_REQUEST_FAILED', '502 upstream')).toBe('upstream')
    expect(classifyErrorCategory('INTERNAL_ERROR', 'Unexpected failure')).toBe('internal')
  })
})




