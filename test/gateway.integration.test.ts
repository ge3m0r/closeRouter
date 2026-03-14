import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createServer as createHttpServer } from 'node:http'
import { appendFile, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { createGatewayServer, runDryRunCheck, startGatewayServer } from '../packages/gateway/src/index.js'
import { getProviderHealthTracker } from '../packages/gateway/src/runtime.js'

let tempDir = ''
let baseUrl = ''
let upstreamBaseUrl = ''
let bootstrapPasswordFile = ''
let server: import('node:http').Server | undefined
let upstreamServer: import('node:http').Server | undefined
const bootstrapAdminUsername = 'admin'
const bootstrapAdminPassword = 'admin123456'

async function loginAs(username = bootstrapAdminUsername, password = bootstrapAdminPassword): Promise<string> {
  const response = await fetch(baseUrl + '/v1/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  })
  const payload = await response.json()
  if (!response.ok) {
    throw new Error(payload?.error?.message ?? 'Login failed')
  }
  return response.headers.get('set-cookie')?.split(';')[0] ?? ''
}

function withSession(cookie: string, init: RequestInit = {}): RequestInit {
  return {
    ...init,
    headers: {
      ...(init.headers ?? {}),
      cookie,
    },
  }
}

function parseSseFrames(payload: string) {
  return payload
    .replace(/\r/g, '')
    .trim()
    .split('\n\n')
    .filter(Boolean)
    .map((frame) => {
      const event = frame.split('\n').find((line) => line.startsWith('event:'))?.slice(6).trim()
      const data = frame
        .split('\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trim())
        .join('\n')
      return { event, data }
    })
}

function decodeFirstEmbeddingValue(encoded: string) {
  return Buffer.from(encoded, 'base64').readFloatLE(0)
}

const envKeys = [
  'MODELBANK_MODELS_FILE',
  'MODELBANK_PROVIDERS_FILE',
  'MODELBANK_REQUEST_LOG_FILE',
  'MODELBANK_REQUEST_LOG_STORE',
  'MODELBANK_TENANT_POLICIES',
  'MODELBANK_ENV_FILE',
  'OPENAI_API_KEY',
  'MODELBANK_DEFAULT_MODEL',
  'MODELBANK_PUBLIC_BASE_URL',
  'MODELBANK_REQUEST_LOG_DB_FILE',
  'MODELBANK_REQUEST_LOG_MYSQL_URL',
  'MODELBANK_REQUEST_LOG_MYSQL_TABLE',
  'MODELBANK_REQUEST_LOG_RETENTION_DAYS',
  'MODELBANK_REQUEST_LOG_MYSQL_SQL_FILE',
  'MODELBANK_DASHBOARD_USERNAME',
  'MODELBANK_DASHBOARD_PASSWORD',
  'MODELBANK_API_KEY',
  'MODELBANK_ADMIN_API_KEY',
  'MODELBANK_API_KEY_TENANT',
  'MODELBANK_ADMIN_API_KEY_TENANT',
  'MODELBANK_API_KEYS',
  'MODELBANK_AUTH_FILE',
  'MODELBANK_BOOTSTRAP_ADMIN_USERNAME',
  'MODELBANK_BOOTSTRAP_ADMIN_PASSWORD',
  'MODELBANK_BOOTSTRAP_ADMIN_PASSWORD_FILE',
  'MODELBANK_CONFIG_HISTORY_FILE',
  'MODELBANK_BILLING_STATE_FILE',
  'MODELBANK_FILES_DIR',
  'MODELBANK_FILES_INDEX_FILE',
  'MODELBANK_SLOW_REQUEST_THRESHOLD_MS',
  'MODELBANK_ALERT_SLOW_REQUEST_WARN_COUNT',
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
    const authFile = join(tempDir, 'auth.users.json')
    const configHistoryFile = join(tempDir, 'config.history.json')
    const billingStateFile = join(tempDir, 'billing.state.json')
    bootstrapPasswordFile = join(tempDir, 'bootstrap-admin-password.txt')
    const filesDir = join(tempDir, 'files')
    const filesIndexFile = join(filesDir, 'index.json')

    upstreamServer = createHttpServer(async (request, response) => {
      const requestBody = await new Promise<string>((resolvePromise, rejectPromise) => {
        let body = ''
        request.setEncoding('utf8')
        request.on('data', (chunk) => {
          body += chunk
        })
        request.on('end', () => resolvePromise(body))
        request.on('error', rejectPromise)
      })
      const contentType = request.headers['content-type']
      const parsedBody = typeof contentType === 'string' && contentType.includes('application/json') && requestBody ? JSON.parse(requestBody) : {}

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

      if (request.method === 'POST' && request.url === '/v1/audio/transcriptions') {
        response.statusCode = 200
        response.setHeader('content-type', 'application/json; charset=utf-8')
        response.end(JSON.stringify({
          text: 'transcribed sample.wav',
          language: 'zh',
          duration: 1.25,
        }))
        return
      }

      if (request.method === 'POST' && request.url === '/v1/audio/translations') {
        response.statusCode = 200
        response.setHeader('content-type', 'application/json; charset=utf-8')
        response.end(JSON.stringify({
          text: 'translated audio transcript',
          language: 'en',
          duration: 1.25,
        }))
        return
      }

      if (request.method === 'POST' && request.url === '/v1/chat/completions') {        if (parsedBody.stream) {
          response.statusCode = 200
          response.setHeader('content-type', 'text/event-stream; charset=utf-8')
          response.end([
            'data: ' + JSON.stringify({
              id: 'chatcmpl-stream-1',
              choices: [
                {
                  index: 0,
                  delta: { role: 'assistant', content: 'Let me check that.' },
                  finish_reason: null,
                },
              ],
            }),
            '',
            'data: ' + JSON.stringify({
              id: 'chatcmpl-stream-1',
              choices: [
                {
                  index: 0,
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_weather_1',
                        function: { name: 'lookup_weather', arguments: '{"city":"Sha' },
                      },
                    ],
                  },
                  finish_reason: null,
                },
              ],
            }),
            '',
            'data: ' + JSON.stringify({
              id: 'chatcmpl-stream-1',
              choices: [
                {
                  index: 0,
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        function: { arguments: 'nghai"}' },
                      },
                    ],
                  },
                  finish_reason: 'tool_calls',
                },
              ],
              usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
            }),
            '',
            'data: [DONE]',
            '',
          ].join('\n'))
          return
        }

        const hasTools = Array.isArray(parsedBody.tools) && parsedBody.tools.length > 0
        response.statusCode = 200
        response.setHeader('content-type', 'application/json; charset=utf-8')
        response.end(JSON.stringify({
          id: 'chatcmpl-nonstream-1',
          choices: [
            {
              index: 0,
              finish_reason: hasTools ? 'tool_calls' : 'stop',
              message: hasTools
                ? {
                    role: 'assistant',
                    content: 'Let me check that.',
                    tool_calls: [
                      {
                        id: 'call_weather_1',
                        type: 'function',
                        function: { name: 'lookup_weather', arguments: '{"city":"Shanghai"}' },
                      },
                    ],
                  }
                : {
                    role: 'assistant',
                    content: 'Hello from upstream',
                  },
            },
          ],
          usage: {
            prompt_tokens: 11,
            completion_tokens: 7,
            total_tokens: 18,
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
              capabilities: ['chat', 'streaming', 'tools', 'embeddings'],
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
    process.env.MODELBANK_AUTH_FILE = authFile
    process.env.MODELBANK_CONFIG_HISTORY_FILE = configHistoryFile
    process.env.MODELBANK_BILLING_STATE_FILE = billingStateFile
    process.env.MODELBANK_FILES_DIR = filesDir
    process.env.MODELBANK_FILES_INDEX_FILE = filesIndexFile
    process.env.MODELBANK_BOOTSTRAP_ADMIN_USERNAME = bootstrapAdminUsername
    process.env.MODELBANK_BOOTSTRAP_ADMIN_PASSWORD = bootstrapAdminPassword
    process.env.MODELBANK_BOOTSTRAP_ADMIN_PASSWORD_FILE = bootstrapPasswordFile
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
    bootstrapPasswordFile = ''

    for (const key of envKeys) {
      delete process.env[key]
    }

    vi.restoreAllMocks()
  })

  it('serves health metadata', async () => {
    process.env.MODELBANK_REQUEST_LOG_STORE = 'mysql'
    process.env.MODELBANK_REQUEST_LOG_MYSQL_URL = 'mysql://root:secret@127.0.0.1:3306/modelbank'
    process.env.MODELBANK_REQUEST_LOG_MYSQL_TABLE = 'shared_request_logs'

    const cookie = await loginAs()
    const response = await fetch(`${baseUrl}/health`, withSession(cookie))
    const payload = await response.json()

    expect(response.status).toBe(200)
    expect(payload.ok).toBe(true)
    expect(payload.modelsFile).toMatch(/models\.json$/)
    expect(payload.providersFile).toMatch(/providers\.json$/)
    expect(payload.requestLog.kind).toBe('mysql')
    expect(payload.requestLog.mysqlUrl).toBe('mysql://root:secret@127.0.0.1:3306/modelbank')
    expect(payload.requestLog.mysqlTable).toBe('shared_request_logs')
    expect(payload.auth.authStore.activeUserCount).toBeGreaterThanOrEqual(1)
  })

  it('writes bootstrap admin credentials to a startup file', async () => {
    const cookie = await loginAs()
    expect(cookie).toContain('modelbank_session=')

    const credentialFile = await readFile(bootstrapPasswordFile, 'utf8')
    expect(credentialFile).toContain('username=' + bootstrapAdminUsername)
    expect(credentialFile).toContain('password=' + bootstrapAdminPassword)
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


  it('requires api key auth for user routes when configured', async () => {
    process.env.MODELBANK_API_KEY = 'gateway-user-key'

    const unauthorized = await fetch(baseUrl + '/v1/models')
    const unauthorizedPayload = await unauthorized.json()
    expect(unauthorized.status).toBe(401)
    expect(unauthorizedPayload.error.code).toBe('AUTHENTICATION_REQUIRED')

    const authorized = await fetch(baseUrl + '/v1/models', {
      headers: { 'x-api-key': 'gateway-user-key' },
    })
    const authorizedPayload = await authorized.json()

    expect(authorized.status).toBe(200)
    expect(authorizedPayload.object).toBe('list')
  })

  it('restricts admin routes to admin api keys', async () => {
    process.env.MODELBANK_API_KEY = 'gateway-user-key'
    process.env.MODELBANK_ADMIN_API_KEY = 'gateway-admin-key'

    const forbiddenResponse = await fetch(baseUrl + '/v1/config', {
      headers: { 'x-api-key': 'gateway-user-key' },
    })
    const forbiddenPayload = await forbiddenResponse.json()
    expect(forbiddenResponse.status).toBe(403)
    expect(forbiddenPayload.error.code).toBe('AUTHORIZATION_FORBIDDEN')

    const allowedResponse = await fetch(baseUrl + '/v1/config', {
      headers: { 'x-api-key': 'gateway-admin-key' },
    })
    expect(allowedResponse.status).toBe(200)
  })

  it('binds tenant-scoped api keys to a single tenant', async () => {
    process.env.MODELBANK_API_KEYS = JSON.stringify([
      { key: 'tenant-a-key', role: 'user', tenantId: 'tenant-a', label: 'tenant-a' },
    ])

    const injectedTenantResponse = await fetch(baseUrl + '/v1/models', {
      headers: { 'x-api-key': 'tenant-a-key' },
    })
    const injectedTenantPayload = await injectedTenantResponse.json()
    expect(injectedTenantResponse.status).toBe(200)
    expect(injectedTenantPayload.default_model).toBe('default-chat')
    expect(injectedTenantPayload.data).toHaveLength(1)
    expect(injectedTenantPayload.data[0]?.id).toBe('default-chat')

    const mismatchedTenantResponse = await fetch(baseUrl + '/v1/models', {
      headers: { 'x-api-key': 'tenant-a-key', 'x-modelbank-tenant-id': 'tenant-b' },
    })
    const mismatchedTenantPayload = await mismatchedTenantResponse.json()
    expect(mismatchedTenantResponse.status).toBe(403)
    expect(mismatchedTenantPayload.error.code).toBe('AUTHORIZATION_FORBIDDEN')
  })
  it('allows public dashboard shell but protects admin routes with basic auth fallback', async () => {
    process.env.MODELBANK_DASHBOARD_USERNAME = 'ops'
    process.env.MODELBANK_DASHBOARD_PASSWORD = 'secret'

    const dashboard = await fetch(baseUrl + '/dashboard')
    expect(dashboard.status).toBe(200)

    const unauthorized = await fetch(baseUrl + '/v1/config')
    expect(unauthorized.status).toBe(401)
    expect(unauthorized.headers.get('www-authenticate')).toContain('Basic')

    const authorization = 'Basic ' + Buffer.from('ops:secret').toString('base64')
    const authorized = await fetch(baseUrl + '/v1/config', {
      headers: { authorization },
    })

    expect(authorized.status).toBe(200)
  })

  it('allows password rotation through the auth endpoint before sign-in', async () => {
    const rotateResponse = await fetch(baseUrl + '/v1/auth/change-password', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        username: bootstrapAdminUsername,
        currentPassword: bootstrapAdminPassword,
        newPassword: 'rotatedadmin123',
      }),
    })
    const rotatePayload = await rotateResponse.json()

    expect(rotateResponse.status).toBe(200)
    expect(rotatePayload.user.username).toBe(bootstrapAdminUsername)

    const oldLogin = await fetch(baseUrl + '/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: bootstrapAdminUsername, password: bootstrapAdminPassword }),
    })
    expect(oldLogin.status).toBe(401)

    const newCookie = await loginAs(bootstrapAdminUsername, 'rotatedadmin123')
    expect(newCookie).toContain('modelbank_session=')
  })

  it('supports dashboard login and admin-managed api keys', async () => {
    const cookie = await loginAs()
    const createUserResponse = await fetch(baseUrl + '/v1/admin/users', withSession(cookie, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        username: 'tenant-user',
        displayName: 'Tenant User',
        password: 'tenantpass123',
        role: 'user',
        tenantId: 'tenant-a',
      }),
    }))
    const createdUserPayload = await createUserResponse.json()
    expect(createUserResponse.status).toBe(201)

    const createKeyResponse = await fetch(baseUrl + '/v1/admin/users/' + createdUserPayload.user.id + '/keys', withSession(cookie, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ label: 'tenant-user-key' }),
    }))
    const createKeyPayload = await createKeyResponse.json()
    expect(createKeyResponse.status).toBe(201)
    expect(createKeyPayload.result.apiKey).toMatch(/^mbk_/)

    const modelResponse = await fetch(baseUrl + '/v1/models', {
      headers: { 'x-api-key': createKeyPayload.result.apiKey },
    })
    const modelPayload = await modelResponse.json()
    expect(modelResponse.status).toBe(200)
    expect(modelPayload.default_model).toBe('default-chat')

    const deleteKeyResponse = await fetch(baseUrl + '/v1/admin/keys/' + createKeyPayload.result.record.id, withSession(cookie, {
      method: 'DELETE',
    }))
    const deleteKeyPayload = await deleteKeyResponse.json()
    expect(deleteKeyResponse.status).toBe(200)
    expect(deleteKeyPayload.apiKey.id).toBe(createKeyPayload.result.record.id)

    const listUserResponse = await fetch(baseUrl + '/v1/admin/users/' + createdUserPayload.user.id, withSession(cookie))
    const listUserPayload = await listUserResponse.json()
    expect(listUserResponse.status).toBe(200)
    expect(listUserPayload.user.apiKeys).toHaveLength(0)
  })

  it('lets signed-in users change their own password', async () => {
    const adminCookie = await loginAs()
    await fetch(baseUrl + '/v1/admin/users', withSession(adminCookie, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        username: 'password-user',
        displayName: 'Password User',
        password: 'oldpass123',
        role: 'user',
        tenantId: 'tenant-a',
      }),
    }))

    const userCookie = await loginAs('password-user', 'oldpass123')
    const changePasswordResponse = await fetch(baseUrl + '/v1/me/password', withSession(userCookie, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        currentPassword: 'oldpass123',
        newPassword: 'newpass456',
      }),
    }))
    const changePasswordPayload = await changePasswordResponse.json()

    expect(changePasswordResponse.status).toBe(200)
    expect(changePasswordPayload.user.username).toBe('password-user')

    const oldPasswordLogin = await fetch(baseUrl + '/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'password-user', password: 'oldpass123' }),
    })
    expect(oldPasswordLogin.status).toBe(401)

    const newCookie = await loginAs('password-user', 'newpass456')
    expect(newCookie).toContain('modelbank_session=')
  })

  it('generates a random bootstrap admin password when none is configured', async () => {
    const isolatedAuthFile = join(tempDir, 'auth.random.json')
    const isolatedPasswordFile = join(tempDir, 'bootstrap-random.txt')
    delete process.env.MODELBANK_BOOTSTRAP_ADMIN_PASSWORD
    process.env.MODELBANK_AUTH_FILE = isolatedAuthFile
    process.env.MODELBANK_BOOTSTRAP_ADMIN_PASSWORD_FILE = isolatedPasswordFile

    const isolatedServer = createGatewayServer()
    await new Promise<void>((resolvePromise) => {
      isolatedServer.listen(0, () => resolvePromise())
    })
    const address = isolatedServer.address() as AddressInfo
    const isolatedBaseUrl = `http://127.0.0.1:${address.port}`

    try {
      const bootstrapResponse = await fetch(isolatedBaseUrl + '/health')
      expect(bootstrapResponse.status).toBe(200)

      const credentialFile = await readFile(isolatedPasswordFile, 'utf8')
      const passwordLine = credentialFile.split(/\r?\n/).find((line) => line.startsWith('password='))
      const generatedPassword = passwordLine?.split('=', 2)[1] ?? ''

      expect(generatedPassword.length).toBeGreaterThanOrEqual(8)
      expect(generatedPassword).not.toBe(bootstrapAdminPassword)

      const loginResponse = await fetch(isolatedBaseUrl + '/v1/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: bootstrapAdminUsername, password: generatedPassword }),
      })
      expect(loginResponse.status).toBe(200)
    } finally {
      await new Promise<void>((resolvePromise, rejectPromise) => {
        isolatedServer.close((error) => error ? rejectPromise(error) : resolvePromise())
      })
      process.env.MODELBANK_AUTH_FILE = join(tempDir, 'auth.users.json')
      process.env.MODELBANK_BOOTSTRAP_ADMIN_PASSWORD = bootstrapAdminPassword
      process.env.MODELBANK_BOOTSTRAP_ADMIN_PASSWORD_FILE = bootstrapPasswordFile
    }
  })

  it('allows signed-in users to load dashboard data endpoints', async () => {
    const adminCookie = await loginAs()
    const createUserResponse = await fetch(baseUrl + '/v1/admin/users', withSession(adminCookie, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        username: 'reader-user',
        displayName: 'Reader User',
        password: 'readerpass123',
        role: 'user',
        tenantId: 'tenant-a',
      }),
    }))
    expect(createUserResponse.status).toBe(201)

    const userCookie = await loginAs('reader-user', 'readerpass123')
    const [healthResponse, meStatsResponse, providersResponse, globalStatsResponse] = await Promise.all([
      fetch(baseUrl + '/health', withSession(userCookie)),
      fetch(baseUrl + '/v1/me/stats', withSession(userCookie)),
      fetch(baseUrl + '/v1/providers/health', withSession(userCookie)),
      fetch(baseUrl + '/v1/stats/models', withSession(userCookie)),
    ])

    expect(healthResponse.status).toBe(200)
    expect(meStatsResponse.status).toBe(200)
    expect(providersResponse.status).toBe(200)
    expect(globalStatsResponse.status).toBe(403)
  })

  it('lets users create and revoke their own api keys', async () => {
    const adminCookie = await loginAs()
    await fetch(baseUrl + '/v1/admin/users', withSession(adminCookie, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        username: 'self-key-user',
        displayName: 'Self Key User',
        password: 'selfkeypass123',
        role: 'user',
        tenantId: 'tenant-a',
      }),
    }))

    const userCookie = await loginAs('self-key-user', 'selfkeypass123')
    const createKeyResponse = await fetch(baseUrl + '/v1/me/keys', withSession(userCookie, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ label: 'self-dashboard-key' }),
    }))
    const createKeyPayload = await createKeyResponse.json()

    expect(createKeyResponse.status).toBe(201)
    expect(createKeyPayload.result.apiKey).toMatch(/^mbk_/)
    expect(createKeyPayload.result.record.label).toBe('self-dashboard-key')

    const listKeysResponse = await fetch(baseUrl + '/v1/me/keys', withSession(userCookie))
    const listKeysPayload = await listKeysResponse.json()
    expect(listKeysResponse.status).toBe(200)
    expect(listKeysPayload.data).toHaveLength(1)

    const apiKeyId = listKeysPayload.data[0].id
    const revokeResponse = await fetch(baseUrl + '/v1/me/keys/' + apiKeyId + '/revoke', withSession(userCookie, {
      method: 'POST',
    }))
    const revokePayload = await revokeResponse.json()
    expect(revokeResponse.status).toBe(200)
    expect(revokePayload.apiKey.disabled).toBe(true)

    const createDeleteKeyResponse = await fetch(baseUrl + '/v1/me/keys', withSession(userCookie, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ label: 'self-delete-key' }),
    }))
    const createDeleteKeyPayload = await createDeleteKeyResponse.json()
    expect(createDeleteKeyResponse.status).toBe(201)

    const deleteResponse = await fetch(baseUrl + '/v1/me/keys/' + createDeleteKeyPayload.result.record.id, withSession(userCookie, {
      method: 'DELETE',
    }))
    const deletePayload = await deleteResponse.json()
    expect(deleteResponse.status).toBe(200)
    expect(deletePayload.apiKey.id).toBe(createDeleteKeyPayload.result.record.id)

    const finalListResponse = await fetch(baseUrl + '/v1/me/keys', withSession(userCookie))
    const finalListPayload = await finalListResponse.json()
    expect(finalListResponse.status).toBe(200)
    expect(finalListPayload.data).toHaveLength(1)
    expect(finalListPayload.data[0].id).toBe(apiKeyId)
  })
  it('returns billing data for the signed-in user and admins', async () => {
    const adminCookie = await loginAs()
    await fetch(baseUrl + '/v1/admin/users', withSession(adminCookie, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        username: 'billing-user',
        displayName: 'Billing User',
        password: 'billingpass123',
        role: 'user',
        tenantId: 'tenant-a',
      }),
    }))

    const userCookie = await loginAs('billing-user', 'billingpass123')
    const createKeyResponse = await fetch(baseUrl + '/v1/me/keys', withSession(userCookie, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        label: 'billing-key',
        limits: { requestLimit: 5, tokenLimit: 50, rateLimitPerMinute: 2 },
      }),
    }))
    const createKeyPayload = await createKeyResponse.json()
    expect(createKeyResponse.status).toBe(201)

    const usageResponse = await fetch(baseUrl + '/v1/embeddings', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': createKeyPayload.result.apiKey,
      },
      body: JSON.stringify({ model: 'default-chat', input: 'billing payload example' }),
    })
    expect(usageResponse.status).toBe(200)

    const meBillingResponse = await fetch(baseUrl + '/v1/me/billing', withSession(userCookie))
    const meBillingPayload = await meBillingResponse.json()
    expect(meBillingResponse.status).toBe(200)
    expect(meBillingPayload.summary.totalRequests).toBeGreaterThanOrEqual(1)
    expect(meBillingPayload.apiKeys.some((item: { label?: string; requestQuota?: { limit?: number } }) => item.label === 'billing-key' && item.requestQuota?.limit === 5)).toBe(true)
    expect(meBillingPayload.providers.some((item: { provider: string }) => item.provider === 'openai')).toBe(true)

    const adminBillingResponse = await fetch(baseUrl + '/v1/admin/billing', withSession(adminCookie))
    const adminBillingPayload = await adminBillingResponse.json()
    expect(adminBillingResponse.status).toBe(200)
    expect(adminBillingPayload.apiKeys.some((item: { label?: string; runtime?: { totalRequests?: number } }) => item.label === 'billing-key' && Number(item.runtime?.totalRequests || 0) >= 1)).toBe(true)
    expect(adminBillingPayload.tenants.some((item: { tenantId: string }) => item.tenantId === 'tenant-a')).toBe(true)
  })

  it('enforces per-key request and rate quotas', async () => {
    const adminCookie = await loginAs()
    await fetch(baseUrl + '/v1/admin/users', withSession(adminCookie, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        username: 'quota-user',
        displayName: 'Quota User',
        password: 'quotapass123',
        role: 'user',
        tenantId: 'tenant-a',
      }),
    }))

    const userCookie = await loginAs('quota-user', 'quotapass123')
    const createLimitedKeyResponse = await fetch(baseUrl + '/v1/me/keys', withSession(userCookie, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ label: 'request-capped', limits: { requestLimit: 1 } }),
    }))
    const requestLimitedKey = await createLimitedKeyResponse.json()

    const firstResponse = await fetch(baseUrl + '/v1/embeddings', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': requestLimitedKey.result.apiKey },
      body: JSON.stringify({ model: 'default-chat', input: 'first call' }),
    })
    expect(firstResponse.status).toBe(200)

    const secondResponse = await fetch(baseUrl + '/v1/embeddings', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': requestLimitedKey.result.apiKey },
      body: JSON.stringify({ model: 'default-chat', input: 'second call' }),
    })
    const secondPayload = await secondResponse.json()
    expect(secondResponse.status).toBe(429)
    expect(secondPayload.error.details.type).toBe('request_limit')

    const createRateKeyResponse = await fetch(baseUrl + '/v1/me/keys', withSession(userCookie, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ label: 'rate-capped', limits: { rateLimitPerMinute: 1 } }),
    }))
    const rateLimitedKey = await createRateKeyResponse.json()

    const rateFirstResponse = await fetch(baseUrl + '/v1/embeddings', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': rateLimitedKey.result.apiKey },
      body: JSON.stringify({ model: 'default-chat', input: 'rate one' }),
    })
    expect(rateFirstResponse.status).toBe(200)

    const rateSecondResponse = await fetch(baseUrl + '/v1/embeddings', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': rateLimitedKey.result.apiKey },
      body: JSON.stringify({ model: 'default-chat', input: 'rate two' }),
    })
    const rateSecondPayload = await rateSecondResponse.json()
    expect(rateSecondResponse.status).toBe(429)
    expect(rateSecondPayload.error.details.type).toBe('rate_limit')
  })

  it('enforces tenant token quotas', async () => {
    process.env.MODELBANK_TENANT_POLICIES = JSON.stringify({
      'tenant-a': {
        allowedModels: ['default-chat'],
        allowedProviders: ['openai'],
        allowProviderOverrides: false,
        defaultModel: 'default-chat',
        limits: { tokenLimit: 5 },
      },
    })

    const adminCookie = await loginAs()
    await fetch(baseUrl + '/v1/admin/users', withSession(adminCookie, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        username: 'tenant-quota-user',
        displayName: 'Tenant Quota User',
        password: 'tenantquotapass123',
        role: 'user',
        tenantId: 'tenant-a',
      }),
    }))

    const userCookie = await loginAs('tenant-quota-user', 'tenantquotapass123')
    const createKeyResponse = await fetch(baseUrl + '/v1/me/keys', withSession(userCookie, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ label: 'tenant-token-key' }),
    }))
    const createKeyPayload = await createKeyResponse.json()

    const firstResponse = await fetch(baseUrl + '/v1/embeddings', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': createKeyPayload.result.apiKey },
      body: JSON.stringify({ model: 'default-chat', input: '12345678901234567890' }),
    })
    expect(firstResponse.status).toBe(200)

    const secondResponse = await fetch(baseUrl + '/v1/embeddings', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': createKeyPayload.result.apiKey },
      body: JSON.stringify({ model: 'default-chat', input: '12345678901234567890' }),
    })
    const secondPayload = await secondResponse.json()
    expect(secondResponse.status).toBe(429)
    expect(secondPayload.error.details.scope).toBe('tenant tenant-a')
    expect(secondPayload.error.details.type).toBe('token_limit')
  })

  it('returns editable config snapshots', async () => {
    const cookie = await loginAs()
    const response = await fetch(`${baseUrl}/v1/config`, withSession(cookie))
    const payload = await response.json()

    expect(response.status).toBe(200)
    expect(payload.paths.modelsFile).toMatch(/models\.json$/)
    expect(payload.paths.envFile).toMatch(/\.env\.local$/)
    expect(payload.files.env).toContain('OPENAI_API_KEY=test-key')
    expect(payload.files.models).toContain('default-chat')
    expect(payload.structured.providers).toHaveLength(2)
    expect(Array.isArray(payload.history)).toBe(true)
  })

  it('saves env config and applies values to the process', async () => {
    const cookie = await loginAs()
    const response = await fetch(`${baseUrl}/v1/config/env`, withSession(cookie, {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        content: 'OPENAI_API_KEY=updated-key\nMODELBANK_DEFAULT_MODEL=fast-chat\n',
      }),
    }))
    const payload = await response.json()

    expect(response.status).toBe(200)
    expect(payload.restartRequired).toBe(false)
    expect(process.env.OPENAI_API_KEY).toBe('updated-key')
    expect(process.env.MODELBANK_DEFAULT_MODEL).toBe('fast-chat')
  })

  it('previews config changes, hot-reloads saved config, and rolls back from history', async () => {
    const cookie = await loginAs()
    const nextProviders = JSON.stringify({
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
        {
          id: 'archive',
          type: 'openai-compatible',
          displayName: 'Archive',
          baseUrl: upstreamBaseUrl,
          apiKey: 'test-key',
        },
      ],
    }, null, 2)
    const nextModels = JSON.stringify({
      models: [
        {
          id: 'default-chat',
          aliases: ['smart-latest'],
          family: 'chat',
          provider: 'openai',
          providerModelId: 'gpt-4.1-mini',
          displayName: 'Default Chat',
          default: true,
          capabilities: ['chat', 'streaming', 'tools', 'embeddings'],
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
        {
          id: 'archive-chat',
          family: 'chat',
          provider: 'archive',
          providerModelId: 'gpt-4.1-mini',
          displayName: 'Archive Chat',
          capabilities: ['chat'],
          priority: 3,
          routes: [
            { provider: 'openai', providerModelId: 'gpt-4.1-mini', priority: 1 },
          ],
        },
      ],
    }, null, 2)

    const previewResponse = await fetch(`${baseUrl}/v1/config/preview`, withSession(cookie, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        models: nextModels,
        providers: nextProviders,
      }),
    }))
    const previewPayload = await previewResponse.json()

    expect(previewResponse.status).toBe(200)
    expect(previewPayload.changed).toBe(true)
    expect(previewPayload.files.providers.summary).toContain('archive')
    expect(previewPayload.files.models.summary).toContain('archive-chat')

    const saveProvidersResponse = await fetch(`${baseUrl}/v1/config/providers`, withSession(cookie, {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
      },
      body: JSON.stringify({ content: nextProviders }),
    }))
    const saveProvidersPayload = await saveProvidersResponse.json()

    expect(saveProvidersResponse.status).toBe(200)
    expect(saveProvidersPayload.hotReloaded).toBe(true)
    expect(saveProvidersPayload.historyEntry.action).toBe('save-providers')

    const providersResponse = await fetch(`${baseUrl}/v1/providers`, withSession(cookie))
    const providersPayload = await providersResponse.json()

    expect(providersResponse.status).toBe(200)
    expect(providersPayload.data.map((provider: { id: string }) => provider.id)).toContain('archive')

    const saveModelsResponse = await fetch(`${baseUrl}/v1/config/models`, withSession(cookie, {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
      },
      body: JSON.stringify({ content: nextModels }),
    }))
    const saveModelsPayload = await saveModelsResponse.json()

    expect(saveModelsResponse.status).toBe(200)
    expect(saveModelsPayload.hotReloaded).toBe(true)
    expect(saveModelsPayload.historyEntry.action).toBe('save-models')

    const modelsResponse = await fetch(`${baseUrl}/v1/models`, withSession(cookie))
    const modelsPayload = await modelsResponse.json()

    expect(modelsResponse.status).toBe(200)
    expect(modelsPayload.data.map((model: { id: string }) => model.id)).toContain('archive-chat')

    const historyResponse = await fetch(`${baseUrl}/v1/config/history`, withSession(cookie))
    const historyPayload = await historyResponse.json()
    const historyEntries = historyPayload.data as Array<{ id: string; action: string }>
    const rollbackEntry = historyEntries.find((entry) => entry.action === 'save-providers')

    expect(historyResponse.status).toBe(200)
    expect(historyEntries.length).toBeGreaterThanOrEqual(2)
    expect(rollbackEntry).toBeTruthy()

    const detailResponse = await fetch(`${baseUrl}/v1/config/history/${encodeURIComponent(rollbackEntry!.id)}`, withSession(cookie))
    const detailPayload = await detailResponse.json()

    expect(detailResponse.status).toBe(200)
    expect(detailPayload.entry.id).toBe(rollbackEntry!.id)
    expect(detailPayload.snapshot.providers).not.toContain('archive')
    expect(detailPayload.comparison.files.providers.summary).toContain('archive')

    const rollbackResponse = await fetch(`${baseUrl}/v1/config/history/${encodeURIComponent(rollbackEntry!.id)}/rollback`, withSession(cookie, {
      method: 'POST',
    }))
    const rollbackPayload = await rollbackResponse.json()

    expect(rollbackResponse.status).toBe(200)
    expect(rollbackPayload.hotReloaded).toBe(true)
    expect(rollbackPayload.restoredFrom.id).toBe(rollbackEntry!.id)

    const providersAfterRollbackResponse = await fetch(`${baseUrl}/v1/providers`, withSession(cookie))
    const providersAfterRollbackPayload = await providersAfterRollbackResponse.json()
    expect(providersAfterRollbackResponse.status).toBe(200)
    expect(providersAfterRollbackPayload.data.map((provider: { id: string }) => provider.id)).not.toContain('archive')

    const modelsAfterRollbackResponse = await fetch(`${baseUrl}/v1/models`, withSession(cookie))
    const modelsAfterRollbackPayload = await modelsAfterRollbackResponse.json()
    expect(modelsAfterRollbackResponse.status).toBe(200)
    expect(modelsAfterRollbackPayload.data.map((model: { id: string }) => model.id)).not.toContain('archive-chat')

    const configResponse = await fetch(`${baseUrl}/v1/config`, withSession(cookie))
    const configPayload = await configResponse.json()
    expect(configResponse.status).toBe(200)
    expect(configPayload.history.some((entry: { action: string }) => entry.action === 'rollback-checkpoint')).toBe(true)
  })
  it('validates models config before saving', async () => {
    const cookie = await loginAs()
    const response = await fetch(`${baseUrl}/v1/config/models`, withSession(cookie, {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        content: '{"models":[{"id":"broken"}]}'
      }),
    }))
    const payload = await response.json()

    expect(response.status).toBe(400)
    expect(payload.error.code).toBe('BAD_REQUEST')
  })

  it('runs admin log migration endpoints', async () => {
    const cookie = await loginAs()
    const migrateResponse = await fetch(baseUrl + '/v1/admin/logs/migrate', withSession(cookie, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'jsonl-to-sqlite' }),
    }))
    const migratePayload = await migrateResponse.json()

    expect(migrateResponse.status).toBe(200)
    expect(migratePayload.result.targetKind).toBe('sqlite')
    expect(migratePayload.result.totalRows).toBe(2)

    const exportResponse = await fetch(baseUrl + '/v1/admin/logs/migrate', withSession(cookie, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'sqlite-to-mysql-sql' }),
    }))
    const exportPayload = await exportResponse.json()

    expect(exportResponse.status).toBe(200)
    expect(exportPayload.result.targetPath).toMatch(/request_logs\.mysql\.sql$/)
  })

  it('runs retention cleanup from the admin endpoint', async () => {
    const cookie = await loginAs()
    await fetch(baseUrl + '/v1/admin/logs/migrate', withSession(cookie, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'jsonl-to-sqlite' }),
    }))
    process.env.MODELBANK_REQUEST_LOG_RETENTION_DAYS = '1'

    const response = await fetch(baseUrl + '/v1/admin/logs/prune', withSession(cookie, {
      method: 'POST',
    }))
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
    const cookie = await loginAs()
    const response = await fetch(`${baseUrl}/v1/providers/health`, withSession(cookie, {
      headers: { 'x-modelbank-tenant-id': 'tenant-a' },
    }))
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

  it('supports base64 embeddings encoding for openai compatibility', async () => {
    const response = await fetch(`${baseUrl}/v1/embeddings`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: 'default-chat',
        input: ['hello embeddings'],
        encoding_format: 'base64',
      }),
    })
    const payload = await response.json()

    expect(response.status).toBe(200)
    expect(typeof payload.data[0]?.embedding).toBe('string')
    expect(decodeFirstEmbeddingValue(payload.data[0].embedding)).toBeCloseTo(0.12, 5)
  })

  it('returns response output items compatible with tool calling', async () => {
    const response = await fetch(`${baseUrl}/v1/responses`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: 'default-chat',
        input: 'What is the weather in Shanghai?',
        tools: [
          {
            type: 'function',
            function: {
              name: 'lookup_weather',
              description: 'Look up current weather',
              parameters: { type: 'object' },
            },
          },
        ],
      }),
    })
    const payload = await response.json()

    expect(response.status).toBe(200)
    expect(payload.object).toBe('response')
    expect(payload.output_text).toBe('Let me check that.')
    expect(payload.output[0]?.type).toBe('message')
    expect(payload.output[1]?.type).toBe('function_call')
    expect(payload.output[1]?.name).toBe('lookup_weather')
    expect(payload.usage.input_tokens).toBe(11)
  })

  it('emits stable response streaming events for text and tool calls', async () => {
    const response = await fetch(`${baseUrl}/v1/responses`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: 'default-chat',
        input: 'Stream a tool call please',
        stream: true,
        tools: [
          {
            type: 'function',
            function: {
              name: 'lookup_weather',
              parameters: { type: 'object' },
            },
          },
        ],
      }),
    })
    const frames = parseSseFrames(await response.text())
    const structuredFrames = frames.filter((frame) => frame.data && frame.data !== '[DONE]')

    expect(response.status).toBe(200)
    expect(structuredFrames.map((frame) => frame.event)).toEqual([
      'response.created',
      'response.in_progress',
      'response.output_item.added',
      'response.content_part.added',
      'response.output_text.delta',
      'response.output_item.added',
      'response.function_call_arguments.delta',
      'response.function_call_arguments.delta',
      'response.output_text.done',
      'response.output_item.done',
      'response.function_call_arguments.done',
      'response.output_item.done',
      'response.completed',
    ])

    const completedEvent = structuredFrames.at(-1)
    const completedPayload = JSON.parse(completedEvent?.data ?? '{}')
    expect(completedPayload.response.output_text).toBe('Let me check that.')
    expect(completedPayload.response.output[1]?.arguments).toBe('{"city":"Shanghai"}')
  })

  it('supports openai-compatible audio transcriptions', async () => {
    const form = new FormData()
    form.append('model', 'whisper-1')
    form.append('response_format', 'json')
    form.append('file', new Blob(['fake audio bytes'], { type: 'audio/wav' }), 'sample.wav')

    const response = await fetch(baseUrl + '/v1/audio/transcriptions', {
      method: 'POST',
      body: form,
    })
    const payload = await response.json()

    expect(response.status).toBe(200)
    expect(response.headers.get('x-modelbank-route-provider')).toBe('openai')
    expect(payload.text).toBe('transcribed sample.wav')
    expect(payload.language).toBe('zh')
  })

  it('supports local openai-compatible files lifecycle with tenant isolation', async () => {    const adminCookie = await loginAs()
    await fetch(baseUrl + '/v1/admin/users', withSession(adminCookie, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        username: 'files-owner',
        displayName: 'Files Owner',
        password: 'filesowner123',
        role: 'user',
        tenantId: 'tenant-a',
      }),
    }))
    await fetch(baseUrl + '/v1/admin/users', withSession(adminCookie, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        username: 'files-peer',
        displayName: 'Files Peer',
        password: 'filespeer123',
        role: 'user',
        tenantId: 'tenant-b',
      }),
    }))

    const ownerCookie = await loginAs('files-owner', 'filesowner123')
    const peerCookie = await loginAs('files-peer', 'filespeer123')
    const ownerKeyResponse = await fetch(baseUrl + '/v1/me/keys', withSession(ownerCookie, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ label: 'files-owner-key' }),
    }))
    const ownerKeyPayload = await ownerKeyResponse.json()
    const peerKeyResponse = await fetch(baseUrl + '/v1/me/keys', withSession(peerCookie, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ label: 'files-peer-key' }),
    }))
    const peerKeyPayload = await peerKeyResponse.json()

    const form = new FormData()
    form.append('purpose', 'assistants')
    form.append('file', new Blob(['hello file world'], { type: 'text/plain' }), 'greeting.txt')

    const createResponse = await fetch(baseUrl + '/v1/files', {
      method: 'POST',
      headers: { 'x-api-key': ownerKeyPayload.result.apiKey },
      body: form,
    })
    const createPayload = await createResponse.json()

    expect(createResponse.status).toBe(200)
    expect(createPayload.object).toBe('file')
    expect(createPayload.filename).toBe('greeting.txt')
    expect(createPayload.purpose).toBe('assistants')

    const listResponse = await fetch(baseUrl + '/v1/files', {
      headers: { 'x-api-key': ownerKeyPayload.result.apiKey },
    })
    const listPayload = await listResponse.json()
    expect(listResponse.status).toBe(200)
    expect(listPayload.data).toHaveLength(1)
    expect(listPayload.data[0]?.id).toBe(createPayload.id)

    const detailResponse = await fetch(baseUrl + '/v1/files/' + encodeURIComponent(createPayload.id), {
      headers: { 'x-api-key': ownerKeyPayload.result.apiKey },
    })
    const detailPayload = await detailResponse.json()
    expect(detailResponse.status).toBe(200)
    expect(detailPayload.filename).toBe('greeting.txt')

    const contentResponse = await fetch(baseUrl + '/v1/files/' + encodeURIComponent(createPayload.id) + '/content', {
      headers: { 'x-api-key': ownerKeyPayload.result.apiKey },
    })
    expect(contentResponse.status).toBe(200)
    expect(contentResponse.headers.get('content-type')).toContain('text/plain')
    expect(contentResponse.headers.get('content-disposition')).toContain('greeting.txt')
    expect(await contentResponse.text()).toBe('hello file world')

    const forbiddenResponse = await fetch(baseUrl + '/v1/files/' + encodeURIComponent(createPayload.id), {
      headers: { 'x-api-key': peerKeyPayload.result.apiKey },
    })
    const forbiddenPayload = await forbiddenResponse.json()
    expect(forbiddenResponse.status).toBe(403)
    expect(forbiddenPayload.error.code).toBe('AUTHORIZATION_FORBIDDEN')

    const deleteResponse = await fetch(baseUrl + '/v1/files/' + encodeURIComponent(createPayload.id), {
      method: 'DELETE',
      headers: { 'x-api-key': ownerKeyPayload.result.apiKey },
    })
    const deletePayload = await deleteResponse.json()
    expect(deleteResponse.status).toBe(200)
    expect(deletePayload.deleted).toBe(true)

    const listAfterDeleteResponse = await fetch(baseUrl + '/v1/files', {
      headers: { 'x-api-key': ownerKeyPayload.result.apiKey },
    })
    const listAfterDeletePayload = await listAfterDeleteResponse.json()
    expect(listAfterDeleteResponse.status).toBe(200)
    expect(listAfterDeletePayload.data).toHaveLength(0)
  })

  it('returns explicit compatibility stubs for unimplemented image and audio endpoints', async () => {
    const cases = [
      { method: 'POST', path: '/v1/images/generations', body: { prompt: 'sunset' }, family: 'images', operation: 'generations' },
      { method: 'POST', path: '/v1/audio/speech', body: { model: 'tts-1' }, family: 'audio', operation: 'speech' },
    ]

    for (const testCase of cases) {
      const response = await fetch(baseUrl + testCase.path, {
        method: testCase.method,
        headers: testCase.body ? { 'content-type': 'application/json' } : undefined,
        body: testCase.body ? JSON.stringify(testCase.body) : undefined,
      })
      const payload = await response.json()

      expect(response.status).toBe(501)
      expect(payload.error.code).toBe('NOT_IMPLEMENTED')
      expect(payload.error.details.family).toBe(testCase.family)
      expect(payload.error.details.operation).toBe(testCase.operation)
      expect(payload.error.details.compatibility).toBe('explicit_stub')
    }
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
    const cookie = await loginAs()
    const response = await fetch(`${baseUrl}/v1/stats/providers?from=2026-03-11T00:00:00.000Z&to=2026-03-12T23:59:59.000Z&provider=deepseek&tenant=tenant-b`, withSession(cookie))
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
    const cookie = await loginAs()
    const response = await fetch(`${baseUrl}/v1/stats/models?from=not-a-date`, withSession(cookie))
    const payload = await response.json()

    expect(response.status).toBe(400)
    expect(payload.error.code).toBe('BAD_REQUEST')
  })

  it('exposes observability endpoints with route audit and alerts', async () => {
    const cookie = await loginAs()
    process.env.MODELBANK_ALERT_SLOW_REQUEST_WARN_COUNT = '1'
    process.env.MODELBANK_SLOW_REQUEST_THRESHOLD_MS = '200'
    const logFile = process.env.MODELBANK_REQUEST_LOG_FILE as string
    await appendFile(logFile, JSON.stringify({
      requestId: 'obs-route-1',
      tenantId: 'tenant-a',
      endpoint: '/v1/chat/completions',
      model: 'default-chat',
      provider: 'openai',
      success: true,
      stream: false,
      startedAt: '2026-03-14T00:00:00.000Z',
      durationMs: 640,
      attempts: ['openai:default-chat:ok'],
      route: {
        selectionMode: 'auto',
        strategy: 'latency-weighted',
        reasons: ['client requested automatic model selection', 'selected default-chat based on context fit'],
      },
    }) + '\n', 'utf8')

    const routesResponse = await fetch(baseUrl + '/v1/observability/routes?from=2026-03-07T00:00:00.000Z&limit=5', withSession(cookie))
    const routesPayload = await routesResponse.json()
    expect(routesResponse.status).toBe(200)
    expect(routesPayload.data[0]?.routeSelectionMode).toBe('auto')
    expect(routesPayload.data[0]?.routeReasons?.length).toBeGreaterThan(0)

    const errorsResponse = await fetch(baseUrl + '/v1/observability/errors?from=2026-03-07T00:00:00.000Z', withSession(cookie))
    const errorsPayload = await errorsResponse.json()
    expect(errorsResponse.status).toBe(200)
    expect(errorsPayload.data[0]?.errorCategory).toBe('rate_limit')

    const slowResponse = await fetch(baseUrl + '/v1/observability/slow-requests?from=2026-03-07T00:00:00.000Z&thresholdMs=200', withSession(cookie))
    const slowPayload = await slowResponse.json()
    expect(slowResponse.status).toBe(200)
    expect(slowPayload.thresholdMs).toBe(200)
    expect(slowPayload.data.some((item: { durationMs: number }) => item.durationMs >= 250)).toBe(true)

    const providersResponse = await fetch(baseUrl + '/v1/observability/providers?from=2026-03-07T00:00:00.000Z', withSession(cookie))
    const providersPayload = await providersResponse.json()
    expect(providersResponse.status).toBe(200)
    expect(providersPayload.data.some((item: { provider: string }) => item.provider === 'deepseek')).toBe(true)

    const alertsResponse = await fetch(baseUrl + '/v1/observability/alerts?from=2026-03-07T00:00:00.000Z', withSession(cookie))
    const alertsPayload = await alertsResponse.json()
    expect(alertsResponse.status).toBe(200)
    expect(alertsPayload.data.some((item: { category: string }) => item.category === 'error_rate')).toBe(true)
    expect(alertsPayload.data.some((item: { category: string }) => item.category === 'slow_requests')).toBe(true)
    delete process.env.MODELBANK_ALERT_SLOW_REQUEST_WARN_COUNT
    delete process.env.MODELBANK_SLOW_REQUEST_THRESHOLD_MS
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





















