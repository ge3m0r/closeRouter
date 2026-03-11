import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createServer as createHttpServer } from 'node:http'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { createGatewayServer, runDryRunCheck, startGatewayServer } from '../packages/gateway/src/index.js'
import { getProviderHealthTracker } from '../packages/gateway/src/runtime.js'

let tempDir = ''
let baseUrl = ''
let upstreamBaseUrl = ''
let server: import('node:http').Server | undefined
let upstreamServer: import('node:http').Server | undefined

const envKeys = [
  'MODELBANK_MODELS_FILE',
  'MODELBANK_PROVIDERS_FILE',
  'MODELBANK_REQUEST_LOG_FILE',
  'MODELBANK_TENANT_POLICIES',
  'MODELBANK_ENV_FILE',
  'OPENAI_API_KEY',
  'MODELBANK_DEFAULT_MODEL',
  'MODELBANK_PUBLIC_BASE_URL',
  'MODELBANK_REQUEST_LOG_DB_FILE',
  'MODELBANK_REQUEST_LOG_RETENTION_DAYS',
  'MODELBANK_REQUEST_LOG_MYSQL_SQL_FILE',
  'MODELBANK_DASHBOARD_USERNAME',
  'MODELBANK_DASHBOARD_PASSWORD',
]

describe('gateway http integration', () => {
  beforeEach(async () => {
    getProviderHealthTracker().reset()
    tempDir = await mkdtemp(join(tmpdir(), 'modelbank-http-'))
    const modelsFile = join(tempDir, 'models.json')
    const providersFile = join(tempDir, 'providers.json')
    const logFile = join(tempDir, 'requests.jsonl')
    const sqliteFile = join(tempDir, 'requests.sqlite')
    const mysqlSqlFile = join(tempDir, 'request_logs.mysql.sql')
    const envFile = join(tempDir, '.env.local')

    upstreamServer = createHttpServer(async (request, response) => {
      if (request.method === 'POST' && request.url === '/v1/embeddings') {
        response.statusCode = 200
        response.setHeader('content-type', 'application/json; charset=utf-8')
        response.end(JSON.stringify({
          object: 'list',
          data: [
            {
              object: 'embedding',
              index: 0,
              embedding: [0.12, 0.34, 0.56],
            },
          ],
          model: 'text-embedding-3-small',
          usage: {
            prompt_tokens: 3,
            total_tokens: 3,
          },
        }))
        return
      }

      response.statusCode = 404
      response.end('not found')
    })

    await new Promise<void>((resolvePromise) => {
      upstreamServer!.listen(0, () => resolvePromise())
    })
    upstreamBaseUrl = `http://127.0.0.1:${(upstreamServer.address() as AddressInfo).port}`

    await writeFile(
      modelsFile,
      JSON.stringify(
        {
          models: [
            {
              id: 'default-chat',
              aliases: ['smart-latest'],
              family: 'chat',
              provider: 'openai',
              providerModelId: 'gpt-4.1-mini',
              displayName: 'Default Chat',
              default: true,
              capabilities: ['chat', 'streaming', 'embeddings'],
              contextWindow: 200000,
              maxOutputTokens: 4096,
              pricing: { inputPer1M: 5, outputPer1M: 15 },
              priority: 1,
            },
            {
              id: 'fast-chat',
              family: 'chat',
              provider: 'deepseek',
              providerModelId: 'deepseek-chat',
              displayName: 'Fast Chat',
              capabilities: ['chat', 'streaming'],
              contextWindow: 128000,
              maxOutputTokens: 4096,
              pricing: { inputPer1M: 0.5, outputPer1M: 1.5 },
              priority: 2,
            },
          ],
        },
        null,
        2,
      ),
      'utf8',
    )

    await writeFile(
      providersFile,
      JSON.stringify(
        {
          providers: [
            {
              id: 'openai',
              type: 'openai-compatible',
              displayName: 'OpenAI',
              baseUrl: upstreamBaseUrl,
              apiKey: 'test-key',
            },
            {
              id: 'deepseek',
              type: 'openai-compatible',
              displayName: 'DeepSeek',
              baseUrl: 'https://api.deepseek.com',
              apiKey: 'test-key',
            },
          ],
        },
        null,
        2,
      ),
      'utf8',
    )


    await writeFile(envFile, 'OPENAI_API_KEY=test-key\nMODELBANK_DEFAULT_MODEL=default-chat\n', 'utf8')
    await writeFile(
      logFile,
      `${[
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
          success: false,
          stream: true,
          startedAt: '2026-03-12T00:00:00.000Z',
          durationMs: 250,
          error: { code: 'RATE_LIMITED', message: '429 quota reached' },
        },
      ]
        .map((line) => JSON.stringify(line))
        .join('\n')}\n`,
      'utf8',
    )

    process.env.MODELBANK_MODELS_FILE = modelsFile
    process.env.MODELBANK_PROVIDERS_FILE = providersFile
    process.env.MODELBANK_REQUEST_LOG_FILE = logFile
    process.env.MODELBANK_REQUEST_LOG_DB_FILE = sqliteFile
    process.env.MODELBANK_REQUEST_LOG_MYSQL_SQL_FILE = mysqlSqlFile
    process.env.MODELBANK_ENV_FILE = envFile
    process.env.MODELBANK_PUBLIC_BASE_URL = 'https://gateway.example.com'
    process.env.MODELBANK_TENANT_POLICIES = JSON.stringify({
      'tenant-a': {
        allowedModels: ['default-chat'],
        allowedProviders: ['openai'],
        allowProviderOverrides: false,
        defaultModel: 'default-chat',
      },
      'tenant-b': {
        allowedModels: ['fast-chat'],
        allowedProviders: ['deepseek'],
        allowProviderOverrides: true,
        defaultModel: 'fast-chat',
      },
    })

    server = createGatewayServer()
    await new Promise<void>((resolvePromise) => {
      server!.listen(0, () => resolvePromise())
    })

    const address = server.address() as AddressInfo
    baseUrl = `http://127.0.0.1:${address.port}`
  })

  afterEach(async () => {
    getProviderHealthTracker().reset()

    await new Promise<void>((resolvePromise, reject) => {
      if (!server) {
        resolvePromise()
        return
      }
      server.close((error) => {
        if (error) {
          reject(error)
          return
        }
        resolvePromise()
      })
    })

    await new Promise<void>((resolvePromise, reject) => {
      if (!upstreamServer) {
        resolvePromise()
        return
      }
      upstreamServer.close((error) => {
        if (error) {
          reject(error)
          return
        }
        resolvePromise()
      })
    })

    server = undefined
    upstreamServer = undefined
    baseUrl = ''
    upstreamBaseUrl = ''

    for (const key of envKeys) {
      delete process.env[key]
    }

    vi.restoreAllMocks()
  })

  it('serves health metadata', async () => {
    const response = await fetch(`${baseUrl}/health`)
    const payload = await response.json()

    expect(response.status).toBe(200)
    expect(payload.ok).toBe(true)
    expect(payload.modelsFile).toMatch(/models\.json$/)
    expect(payload.providersFile).toMatch(/providers\.json$/)
  })

  it('serves the embedded dashboard html', async () => {
    const response = await fetch(`${baseUrl}/dashboard`)
    const payload = await response.text()

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/html')
    expect(payload).toContain('modelbank dashboard')
    expect(payload).toContain('/v1/stats/models')
    expect(payload).toContain('Reload Config')
    expect(payload).toContain('Save Models')
    expect(payload).toContain('Log Store')
    expect(payload).toContain('Remote Access')
    expect(payload).toContain('Admin Tools')
    expect(payload).toContain('Migrate JSONL to SQLite')
    expect(payload).toContain('Run Retention Cleanup')
  })


  it('requires dashboard auth when credentials are configured', async () => {
    process.env.MODELBANK_DASHBOARD_USERNAME = 'ops'
    process.env.MODELBANK_DASHBOARD_PASSWORD = 'secret'

    const unauthorized = await fetch(baseUrl + '/dashboard')
    expect(unauthorized.status).toBe(401)
    expect(unauthorized.headers.get('www-authenticate')).toContain('Basic')

    const authorization = 'Basic ' + Buffer.from('ops:secret').toString('base64')
    const authorized = await fetch(baseUrl + '/dashboard', {
      headers: { authorization },
    })

    expect(authorized.status).toBe(200)
  })

  it('returns editable config snapshots', async () => {
    const response = await fetch(`${baseUrl}/v1/config`)
    const payload = await response.json()

    expect(response.status).toBe(200)
    expect(payload.paths.modelsFile).toMatch(/models\.json$/)
    expect(payload.paths.envFile).toMatch(/\.env\.local$/)
    expect(payload.files.env).toContain('OPENAI_API_KEY=test-key')
    expect(payload.files.models).toContain('default-chat')
  })

  it('saves env config and applies values to the process', async () => {
    const response = await fetch(`${baseUrl}/v1/config/env`, {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        content: 'OPENAI_API_KEY=updated-key\nMODELBANK_DEFAULT_MODEL=fast-chat\n',
      }),
    })
    const payload = await response.json()

    expect(response.status).toBe(200)
    expect(payload.restartRequired).toBe(false)
    expect(process.env.OPENAI_API_KEY).toBe('updated-key')
    expect(process.env.MODELBANK_DEFAULT_MODEL).toBe('fast-chat')
  })

  it('validates models config before saving', async () => {
    const response = await fetch(`${baseUrl}/v1/config/models`, {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        content: '{"models":[{"id":"broken"}]}'
      }),
    })
    const payload = await response.json()

    expect(response.status).toBe(400)
    expect(payload.error.code).toBe('BAD_REQUEST')
  })

  it('runs admin log migration endpoints', async () => {
    const migrateResponse = await fetch(baseUrl + '/v1/admin/logs/migrate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'jsonl-to-sqlite' }),
    })
    const migratePayload = await migrateResponse.json()

    expect(migrateResponse.status).toBe(200)
    expect(migratePayload.result.targetKind).toBe('sqlite')
    expect(migratePayload.result.totalRows).toBe(2)

    const exportResponse = await fetch(baseUrl + '/v1/admin/logs/migrate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'sqlite-to-mysql-sql' }),
    })
    const exportPayload = await exportResponse.json()

    expect(exportResponse.status).toBe(200)
    expect(exportPayload.result.targetPath).toMatch(/request_logs\.mysql\.sql$/)
  })

  it('runs retention cleanup from the admin endpoint', async () => {
    await fetch(baseUrl + '/v1/admin/logs/migrate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'jsonl-to-sqlite' }),
    })
    process.env.MODELBANK_REQUEST_LOG_RETENTION_DAYS = '1'

    const response = await fetch(baseUrl + '/v1/admin/logs/prune', {
      method: 'POST',
    })
    const payload = await response.json()

    expect(response.status).toBe(200)
    expect(payload.result.deletedRows).toBeGreaterThanOrEqual(1)
  })

  it('lists tenant-scoped models with tenant default metadata', async () => {
    const response = await fetch(`${baseUrl}/v1/models`, {
      headers: { 'x-modelbank-tenant-id': 'tenant-a' },
    })
    const payload = await response.json()

    expect(response.status).toBe(200)
    expect(payload.default_model).toBe('default-chat')
    expect(payload.data).toHaveLength(1)
    expect(payload.data[0]?.id).toBe('default-chat')
    expect(payload.data[0]?.pricing?.inputPer1M).toBe(5)
  })

  it('lists tenant-scoped providers with health metadata', async () => {
    const response = await fetch(`${baseUrl}/v1/providers`, {
      headers: { 'x-modelbank-tenant-id': 'tenant-b' },
    })
    const payload = await response.json()

    expect(response.status).toBe(200)
    expect(payload.data).toHaveLength(1)
    expect(payload.data[0]?.id).toBe('deepseek')
    expect(payload.data[0]?.available).toBe(true)
    expect(payload.data[0]?.health?.circuitState).toBe('closed')
  })

  it('lists provider health snapshots', async () => {
    const response = await fetch(`${baseUrl}/v1/providers/health`, {
      headers: { 'x-modelbank-tenant-id': 'tenant-a' },
    })
    const payload = await response.json()

    expect(response.status).toBe(200)
    expect(payload.data).toHaveLength(1)
    expect(payload.data[0]?.provider).toBe('openai')
    expect(payload.data[0]?.circuitState).toBe('closed')
  })

  it('supports openai-compatible embeddings', async () => {
    const response = await fetch(`${baseUrl}/v1/embeddings`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-modelbank-tenant-id': 'tenant-a',
      },
      body: JSON.stringify({
        model: 'default-chat',
        input: 'hello embeddings',
      }),
    })
    const payload = await response.json()

    expect(response.status).toBe(200)
    expect(response.headers.get('x-modelbank-route-model')).toBe('default-chat')
    expect(response.headers.get('x-modelbank-route-provider')).toBe('openai')
    expect(payload.object).toBe('list')
    expect(payload.data[0]?.embedding).toHaveLength(3)
    expect(payload.provider).toBe('openai')
    expect(payload.route.selectedModel).toBe('default-chat')
  })

  it('previews routing decisions without calling upstream providers', async () => {
    const response = await fetch(`${baseUrl}/v1/route/preview`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: 'auto',
        messages: [{ role: 'user', content: 'hello world' }],
        metadata: {
          modelbank_cost_preference: 'low',
        },
      }),
    })
    const payload = await response.json()

    expect(response.status).toBe(200)
    expect(response.headers.get('x-modelbank-route-model')).toBe('fast-chat')
    expect(response.headers.get('x-modelbank-route-provider')).toBe('deepseek')
    expect(response.headers.get('x-modelbank-selection-mode')).toBe('auto')
    expect(payload.object).toBe('route.preview')
    expect(payload.route.selectedModel).toBe('fast-chat')
    expect(payload.route.provider).toBe('deepseek')
    expect(payload.route.explanation.request.selectionMode).toBe('auto')
    expect(payload.visible.models[0]?.pricing?.inputPer1M).toBeDefined()
  })

  it('returns filtered stats with error categories', async () => {
    const response = await fetch(`${baseUrl}/v1/stats/providers?from=2026-03-11T00:00:00.000Z&to=2026-03-12T23:59:59.000Z&provider=deepseek&tenant=tenant-b`)
    const payload = await response.json()

    expect(response.status).toBe(200)
    expect(payload.filters.from).toBe('2026-03-11T00:00:00.000Z')
    expect(payload.filters.provider).toBe('deepseek')
    expect(payload.filters.tenant).toBe('tenant-b')
    expect(payload.data).toHaveLength(1)
    expect(payload.data[0]?.provider).toBe('deepseek')
    expect(payload.data[0]?.failedRequests).toBe(1)
    expect(payload.data[0]?.errorCategories[0]?.category).toBe('rate_limit')
  })

  it('rejects invalid stats date filters', async () => {
    const response = await fetch(`${baseUrl}/v1/stats/models?from=not-a-date`)
    const payload = await response.json()

    expect(response.status).toBe(400)
    expect(payload.error.code).toBe('BAD_REQUEST')
  })

  it('supports dry-run validation without starting the server', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined)

    const result = await runDryRunCheck()

    expect(result.registry.list()).toHaveLength(2)
    expect(result.providers).toHaveLength(2)
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('Dry run succeeded.'))
  })

  it('prints a clearer startup error for broken config', async () => {
    const brokenModelsFile = join(tempDir, 'broken-models.json')
    await writeFile(brokenModelsFile, '{"models": [', 'utf8')
    process.env.MODELBANK_MODELS_FILE = brokenModelsFile

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await expect(startGatewayServer(0)).rejects.toThrow()

    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('Failed to start modelbank gateway.'))
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('Reason:'))
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('Checklist:'))
  })
})





