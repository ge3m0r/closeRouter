import { randomBytes, timingSafeEqual } from 'node:crypto'
import { ConfigurationError } from '@modelbank/core'
import type { UsageLimitPolicy } from './billing.js'
import {
  ensureAuthStore,
  resolveApiKey as resolveStoredApiKey,
  resolveAuthStoreSummary,
  verifyUserPassword,
  type GatewayAuthStoreSummary,
  type GatewayUserRole,
  type GatewayUserSummary,
  listUsersWithKeys,
} from './user-store.js'

export type GatewayAuthRole = GatewayUserRole
export type GatewayAuthMethod = 'api_key' | 'basic' | 'session'

export interface GatewayAuthPrincipal {
  method: GatewayAuthMethod
  role: GatewayAuthRole
  userId?: string
  username?: string
  displayName?: string
  label?: string
  tenantId?: string
  apiKeyId?: string
  apiKeyLabel?: string
  limits?: UsageLimitPolicy
}

export interface GatewayAuthSummary {
  enabled: boolean
  apiKeyEnabled: boolean
  dashboardBasicEnabled: boolean
  sessionEnabled: boolean
  authStore: GatewayAuthStoreSummary
  userKeyCount: number
  operatorKeyCount: number
  adminKeyCount: number
}

export interface GatewayAuthDecision {
  ok: boolean
  principal?: GatewayAuthPrincipal
  status?: number
  headers?: Record<string, string>
  payload?: {
    error: {
      code: string
      message: string
      details?: unknown
    }
  }
}

interface GatewayApiKeyRecord {
  id: string
  key: string
  role: GatewayAuthRole
  label?: string
  tenantId?: string
  limits?: UsageLimitPolicy
}

interface GatewayAuthConfig {
  apiKeys: GatewayApiKeyRecord[]
  dashboardUsername?: string
  dashboardPassword?: string
}

interface GatewaySessionRecord {
  principal: GatewayAuthPrincipal
  expiresAt: number
}

type RequiredRole = 'public' | GatewayAuthRole

const sessionStore = new Map<string, GatewaySessionRecord>()
const sessionCodeStore = new Map<string, { token: string; expiresAt: number }>()
const SESSION_COOKIE_NAME = 'modelbank_session'
const SESSION_DURATION_MS = 1000 * 60 * 60 * 12
const SESSION_CODE_TTL_MS = 60 * 1000

export async function authorizeGatewayRequest(
  request: import('node:http').IncomingMessage,
  url: URL,
): Promise<GatewayAuthDecision> {
  await ensureAuthStore()
  const config = resolveGatewayAuthConfig()
  const requiredRole = getRequiredRoleForPath(url.pathname)
  const authStore = await resolveAuthStoreSummary()
  const principal = await resolveRequestPrincipal(request, config, requiredRole)

  if (requiredRole === 'public') {
    return { ok: true, principal }
  }

  if (requiredRole === 'user' && !isUserRouteAuthRequired(config, authStore)) {
    return { ok: true, principal }
  }

  if (!principal) {
    if (requiredRole === 'admin' && isDashboardBasicEnabled(config)) {
      return unauthorized('UNAUTHORIZED', 'Admin access requires login.', {
        'www-authenticate': 'Basic realm="modelbank-dashboard", charset="UTF-8"',
      })
    }
    return unauthorized('AUTHENTICATION_REQUIRED', 'Authentication is required for this route.')
  }

  if (!roleSatisfies(principal.role, requiredRole)) {
    return forbidden('AUTHORIZATION_FORBIDDEN', 'Authenticated principal does not grant access to this route.')
  }

  const tenantDecision = applyTenantBinding(request, principal)
  if (!tenantDecision.ok) {
    return tenantDecision
  }

  return {
    ok: true,
    principal,
  }
}

export async function resolveGatewayAuthSummary(): Promise<GatewayAuthSummary> {
  await ensureAuthStore()
  const config = resolveGatewayAuthConfig()
  const authStore = await resolveAuthStoreSummary()
  const persistedKeys = await listStoredApiKeyCounts()
  const userKeyCount = config.apiKeys.filter((item) => item.role === 'user').length + persistedKeys.user
  const operatorKeyCount = config.apiKeys.filter((item) => item.role === 'operator').length + persistedKeys.operator
  const adminKeyCount = config.apiKeys.filter((item) => item.role === 'admin').length + persistedKeys.admin

  return {
    enabled: isUserRouteAuthRequired(config, authStore) || authStore.enabled || isDashboardBasicEnabled(config),
    apiKeyEnabled: isUserRouteAuthRequired(config, authStore),
    dashboardBasicEnabled: isDashboardBasicEnabled(config),
    sessionEnabled: true,
    authStore,
    userKeyCount,
    operatorKeyCount,
    adminKeyCount,
  }
}

export async function loginGatewayUser(username: string, password: string): Promise<GatewayAuthPrincipal | undefined> {
  const verified = await verifyUserPassword(username, password)
  if (!verified) {
    return undefined
  }

  return createPrincipalFromUser('session', verified.user)
}

export function createGatewaySession(principal: GatewayAuthPrincipal): { token: string; cookie: string } {
  const token = randomBytes(32).toString('hex')
  sessionStore.set(token, {
    principal,
    expiresAt: Date.now() + SESSION_DURATION_MS,
  })
  return {
    token,
    cookie: serializeSessionCookie(token, false),
  }
}

/** 鍒涘缓涓€娆℃€?session 鐮侊紝鐢ㄤ簬鐧诲綍鍚庨噸瀹氬悜鏃剁敱鏈嶅姟绔缃?Cookie */
export function createSessionCode(token: string): string {
  const code = randomBytes(24).toString('hex')
  sessionCodeStore.set(code, {
    token,
    expiresAt: Date.now() + SESSION_CODE_TTL_MS,
  })
  return code
}

/** 娑堣垂涓€娆℃€?session 鐮侊紝杩斿洖瀵瑰簲鐨?session token锛涚敤鍚庡嵆鍒?*/
export function consumeSessionCode(code: string): string | undefined {
  const entry = sessionCodeStore.get(code)
  sessionCodeStore.delete(code)
  if (!entry || entry.expiresAt <= Date.now()) {
    return undefined
  }
  return entry.token
}

/** 鏍规嵁 session token 鐢熸垚 Set-Cookie 澶村唴瀹?*/
export function getSessionCookieForToken(token: string): string {
  return serializeSessionCookie(token, false)
}

export function clearGatewaySession(request: import('node:http').IncomingMessage): Record<string, string> {
  const token = readCookieValue(request, SESSION_COOKIE_NAME)
  if (token) {
    sessionStore.delete(token)
  }
  return {
    'set-cookie': serializeSessionCookie('', true),
  }
}

function resolveGatewayAuthConfig(): GatewayAuthConfig {
  const apiKeys = [
    ...readDefaultApiKeysFromEnv(),
    ...readJsonApiKeysFromEnv(),
  ]

  return {
    apiKeys,
    dashboardUsername: process.env.MODELBANK_DASHBOARD_USERNAME?.trim() || undefined,
    dashboardPassword: process.env.MODELBANK_DASHBOARD_PASSWORD || undefined,
  }
}

function readDefaultApiKeysFromEnv(): GatewayApiKeyRecord[] {
  const records: GatewayApiKeyRecord[] = []
  const userKey = process.env.MODELBANK_API_KEY?.trim()
  const adminKey = process.env.MODELBANK_ADMIN_API_KEY?.trim()

  if (userKey) {
    records.push({
      id: 'env-default-user',
      key: userKey,
      role: 'user',
      label: 'default-user',
      tenantId: process.env.MODELBANK_API_KEY_TENANT?.trim() || undefined,
    })
  }

  if (adminKey) {
    records.push({
      id: 'env-default-admin',
      key: adminKey,
      role: 'admin',
      label: 'default-admin',
      tenantId: process.env.MODELBANK_ADMIN_API_KEY_TENANT?.trim() || undefined,
    })
  }

  return records
}

function readJsonApiKeysFromEnv(): GatewayApiKeyRecord[] {
  const raw = process.env.MODELBANK_API_KEYS?.trim()
  if (!raw) {
    return []
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new ConfigurationError(`MODELBANK_API_KEYS must be valid JSON: ${error instanceof Error ? error.message : 'Invalid JSON'}`)
  }

  if (!Array.isArray(parsed)) {
    throw new ConfigurationError('MODELBANK_API_KEYS must be a JSON array.')
  }

  return parsed.map((item, index) => normalizeApiKeyRecord(item, index + 1))
}

function normalizeApiKeyRecord(value: unknown, index: number): GatewayApiKeyRecord {
  if (typeof value === 'string' && value.trim()) {
    return {
      id: `env-api-key-${index}`,
      key: value.trim(),
      role: 'user',
      label: `api-key-${index}`,
    }
  }

  if (!value || typeof value !== 'object') {
    throw new ConfigurationError(`MODELBANK_API_KEYS[${index - 1}] must be a string or object.`)
  }

  const record = value as {
    key?: unknown
    role?: unknown
    label?: unknown
    tenantId?: unknown
    limits?: unknown
  }
  const key = typeof record.key === 'string' ? record.key.trim() : ''
  if (!key) {
    throw new ConfigurationError(`MODELBANK_API_KEYS[${index - 1}].key must be a non-empty string.`)
  }

  const role = normalizeRole(record.role)
  return {
    id: `env-api-key-${index}`,
    key,
    role,
    label: typeof record.label === 'string' && record.label.trim() ? record.label.trim() : `api-key-${index}`,
    tenantId: typeof record.tenantId === 'string' && record.tenantId.trim() ? record.tenantId.trim() : undefined,
    limits: normalizeUsageLimitPolicy(record.limits),
  }
}

function getRequiredRoleForPath(pathname: string): RequiredRole {
  if (
    pathname === '/'
    || pathname === '/dashboard'
    || pathname === '/v1/auth/login'
    || pathname === '/v1/auth/login/form'
    || pathname === '/v1/auth/me'
    || pathname === '/v1/auth/logout'
  ) {
    return 'public'
  }

  if (
    pathname === '/health'
    || pathname === '/v1/providers/health'
  ) {
    return 'user'
  }

  if (pathname.startsWith('/v1/stats/') || pathname.startsWith('/v1/observability/')) {
    return 'operator'
  }

  if (
    pathname.startsWith('/v1/config')
    || pathname.startsWith('/v1/admin/')
  ) {
    return 'admin'
  }

  if (pathname.startsWith('/v1/')) {
    return 'user'
  }

  return 'public'
}

function isUserRouteAuthRequired(config: GatewayAuthConfig, authStore: GatewayAuthStoreSummary): boolean {
  return config.apiKeys.length > 0 || authStore.activeApiKeyCount > 0
}

async function resolveRequestPrincipal(
  request: import('node:http').IncomingMessage,
  config: GatewayAuthConfig,
  requiredRole: RequiredRole,
): Promise<GatewayAuthPrincipal | undefined> {
  const apiKey = readRequestApiKey(request)
  if (apiKey) {
    const storedRecord = await resolveStoredApiKey(apiKey)
    if (storedRecord) {
      return {
        ...createPrincipalFromUser('api_key', storedRecord.user),
        role: storedRecord.apiKey.role,
        label: storedRecord.apiKey.label,
        tenantId: storedRecord.apiKey.tenantId ?? storedRecord.user.tenantId,
        apiKeyId: storedRecord.apiKey.id,
        apiKeyLabel: storedRecord.apiKey.label,
        limits: storedRecord.apiKey.limits,
      }
    }

    const envRecord = findApiKeyRecord(config.apiKeys, apiKey)
    if (!envRecord) {
      return undefined
    }
    return {
      method: 'api_key',
      role: envRecord.role,
      label: envRecord.label,
      apiKeyId: envRecord.id,
      apiKeyLabel: envRecord.label,
      limits: envRecord.limits,
      tenantId: envRecord.tenantId,
    }
  }

  const sessionPrincipal = readSessionPrincipal(request)
  if (sessionPrincipal) {
    return sessionPrincipal
  }

  if (requiredRole === 'admin' && isDashboardBasicEnabled(config)) {
    const header = request.headers.authorization
    if (header?.startsWith('Basic ') && isAuthorizedBasicAuth(header, config)) {
      return {
        method: 'basic',
        role: 'admin',
        username: config.dashboardUsername,
        displayName: config.dashboardUsername,
        label: config.dashboardUsername,
      }
    }
  }

  return undefined
}

function createPrincipalFromUser(method: GatewayAuthMethod, user: GatewayUserSummary): GatewayAuthPrincipal {
  return {
    method,
    role: user.role,
    userId: user.id,
    username: user.username,
    displayName: user.displayName,
    label: user.displayName,
    tenantId: user.tenantId,
  }
}

function readRequestApiKey(request: import('node:http').IncomingMessage): string | undefined {
  const directHeader = readHeaderValue(request, 'x-api-key')
  if (directHeader) {
    return directHeader
  }

  const authHeader = readHeaderValue(request, 'authorization')
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return undefined
  }

  const token = authHeader.slice('Bearer '.length).trim()
  return token || undefined
}

function findApiKeyRecord(records: GatewayApiKeyRecord[], apiKey: string): GatewayApiKeyRecord | undefined {
  return records.find((record) => safeEqual(record.key, apiKey))
}

function roleSatisfies(actual: GatewayAuthRole, required: GatewayAuthRole): boolean {
  const rank: Record<GatewayAuthRole, number> = {
    user: 1,
    operator: 2,
    admin: 3,
  }
  return rank[actual] >= rank[required]
}

function applyTenantBinding(
  request: import('node:http').IncomingMessage,
  principal: GatewayAuthPrincipal,
): GatewayAuthDecision {
  if (!principal.tenantId) {
    return { ok: true }
  }

  const currentTenant = readHeaderValue(request, 'x-modelbank-tenant-id') ?? readHeaderValue(request, 'x-tenant-id')
  if (currentTenant && currentTenant !== principal.tenantId) {
    return forbidden('AUTHORIZATION_FORBIDDEN', `Authenticated principal is restricted to tenant ${principal.tenantId}.`)
  }

  request.headers['x-modelbank-tenant-id'] = principal.tenantId
  return { ok: true }
}

function readSessionPrincipal(request: import('node:http').IncomingMessage): GatewayAuthPrincipal | undefined {
  const token = readCookieValue(request, SESSION_COOKIE_NAME)
  if (!token) {
    return undefined
  }

  const record = sessionStore.get(token)
  if (!record) {
    return undefined
  }
  if (record.expiresAt <= Date.now()) {
    sessionStore.delete(token)
    return undefined
  }
  return record.principal
}

function readCookieValue(request: import('node:http').IncomingMessage, name: string): string | undefined {
  const raw = readHeaderValue(request, 'cookie')
  if (!raw) {
    return undefined
  }

  for (const item of raw.split(';')) {
    const [cookieName, ...cookieValueParts] = item.trim().split('=')
    if (cookieName === name) {
      return decodeURIComponent(cookieValueParts.join('='))
    }
  }

  return undefined
}

function serializeSessionCookie(token: string, expired: boolean): string {
  const expires = expired
    ? 'Thu, 01 Jan 1970 00:00:00 GMT'
    : new Date(Date.now() + SESSION_DURATION_MS).toUTCString()
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Expires=${expires}`
}

function isDashboardBasicEnabled(config: GatewayAuthConfig): boolean {
  return Boolean(config.dashboardUsername && config.dashboardPassword)
}

function isAuthorizedBasicAuth(header: string, config: GatewayAuthConfig): boolean {
  if (!header.startsWith('Basic ') || !isDashboardBasicEnabled(config)) {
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
  return safeEqual(username, config.dashboardUsername ?? '') && safeEqual(password, config.dashboardPassword ?? '')
}

function normalizeRole(value: unknown): GatewayAuthRole {
  if (value === 'admin' || value === 'operator' || value === 'user') {
    return value
  }
  return 'user'
}

function normalizeUsageLimitPolicy(value: unknown): UsageLimitPolicy | undefined {
  if (!value || typeof value !== 'object') {
    return undefined
  }

  const record = value as Record<string, unknown>
  const requestLimit = normalizePositiveInteger(record.requestLimit)
  const tokenLimit = normalizePositiveInteger(record.tokenLimit)
  const rateLimitPerMinute = normalizePositiveInteger(record.rateLimitPerMinute)
  if (!requestLimit && !tokenLimit && !rateLimitPerMinute) {
    return undefined
  }

  return {
    requestLimit,
    tokenLimit,
    rateLimitPerMinute,
  }
}

function normalizePositiveInteger(value: unknown): number | undefined {
  const numberValue = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN
  if (!Number.isFinite(numberValue) || numberValue <= 0) {
    return undefined
  }
  return Math.round(numberValue)
}

function readHeaderValue(request: import('node:http').IncomingMessage, name: string): string | undefined {
  const value = request.headers[name]
  if (Array.isArray(value)) {
    return value[0]
  }
  return value ?? undefined
}

function safeEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left)
  const rightBuffer = Buffer.from(right)
  if (leftBuffer.length !== rightBuffer.length) {
    return false
  }
  return timingSafeEqual(leftBuffer, rightBuffer)
}

function unauthorized(code: string, message: string, headers?: Record<string, string>): GatewayAuthDecision {
  return {
    ok: false,
    status: 401,
    headers,
    payload: {
      error: {
        code,
        message,
      },
    },
  }
}

function forbidden(code: string, message: string): GatewayAuthDecision {
  return {
    ok: false,
    status: 403,
    payload: {
      error: {
        code,
        message,
      },
    },
  }
}

async function listStoredApiKeyCounts(): Promise<{ user: number; operator: number; admin: number }> {
  const users = await listUsersWithKeys()
  let user = 0
  let operator = 0
  let admin = 0
  for (const item of users) {
    for (const apiKey of item.apiKeys) {
      if (apiKey.disabled) {
        continue
      }
      if (apiKey.role === 'admin') {
        admin += 1
      } else if (apiKey.role === 'operator') {
        operator += 1
      } else {
        user += 1
      }
    }
  }
  return { user, operator, admin }
}



