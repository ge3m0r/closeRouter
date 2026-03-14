import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ConfigurationError, ModelbankError } from '@modelbank/core'
import type { UsageLimitPolicy } from './billing.js'

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')

export type GatewayUserRole = 'user' | 'operator' | 'admin'

export interface StoredUserRecord {
  id: string
  username: string
  displayName: string
  role: GatewayUserRole
  tenantId?: string
  disabled: boolean
  passwordHash: string
  passwordSalt: string
  createdAt: string
  updatedAt: string
  lastLoginAt?: string
}

export interface StoredApiKeyRecord {
  id: string
  userId: string
  label: string
  role: GatewayUserRole
  tenantId?: string
  keyHash: string
  keyPrefix: string
  disabled: boolean
  createdAt: string
  updatedAt: string
  lastUsedAt?: string
  expiresAt?: string
  limits?: UsageLimitPolicy
}

interface StoredAuthFile {
  version: 1
  users: StoredUserRecord[]
  apiKeys: StoredApiKeyRecord[]
}

export interface GatewayUserSummary {
  id: string
  username: string
  displayName: string
  role: GatewayUserRole
  tenantId?: string
  disabled: boolean
  createdAt: string
  updatedAt: string
  lastLoginAt?: string
}

export interface GatewayApiKeySummary {
  id: string
  userId: string
  label: string
  role: GatewayUserRole
  tenantId?: string
  keyPrefix: string
  disabled: boolean
  createdAt: string
  updatedAt: string
  lastUsedAt?: string
  expiresAt?: string
  limits?: UsageLimitPolicy
}

export interface GatewayUserWithKeys extends GatewayUserSummary {
  apiKeys: GatewayApiKeySummary[]
}

export interface VerifiedGatewayUser {
  user: GatewayUserSummary
}

export interface BootstrapAdminCredentialsSummary {
  username: string
  passwordFile: string
}

export interface ResolvedGatewayApiKey {
  apiKey: GatewayApiKeySummary
  user: GatewayUserSummary
}

export interface CreateGatewayUserInput {
  username: string
  displayName?: string
  role?: GatewayUserRole
  tenantId?: string
  password: string
}

export interface UpdateGatewayUserInput {
  displayName?: string
  role?: GatewayUserRole
  tenantId?: string | null
  disabled?: boolean
  password?: string
}

export interface CreateGatewayApiKeyInput {
  label?: string
  role?: GatewayUserRole
  tenantId?: string
  expiresAt?: string
  limits?: UsageLimitPolicy
}

export interface CreatedGatewayApiKeyResult {
  apiKey: string
  record: GatewayApiKeySummary
}

export interface GatewayAuthStoreSummary {
  enabled: boolean
  path: string
  userCount: number
  activeUserCount: number
  apiKeyCount: number
  activeApiKeyCount: number
  bootstrapAdminUsername: string
  bootstrapAdminPasswordFile: string
}

const DEFAULT_BOOTSTRAP_ADMIN_USERNAME = 'admin'
const DEFAULT_AUTH_FILE = 'auth.users.json'
const DEFAULT_BOOTSTRAP_PASSWORD_FILE = 'logs/bootstrap-admin-password.txt'

let ensurePromise: Promise<void> | undefined

export function resolveAuthStorePath(): string {
  return process.env.MODELBANK_AUTH_FILE?.trim()
    ? resolve(process.env.MODELBANK_AUTH_FILE.trim())
    : resolve(rootDir, DEFAULT_AUTH_FILE)
}

export async function ensureAuthStore(): Promise<void> {
  if (!ensurePromise) {
    ensurePromise = ensureAuthStoreInternal().finally(() => {
      ensurePromise = undefined
    })
  }
  await ensurePromise
}

export async function listUsersWithKeys(): Promise<GatewayUserWithKeys[]> {
  const store = await readStore()
  return store.users
    .map((user) => ({
      ...sanitizeUser(user),
      apiKeys: store.apiKeys
        .filter((apiKey) => apiKey.userId === user.id)
        .map(sanitizeApiKey)
        .sort((left, right) => right.createdAt.localeCompare(left.createdAt)),
    }))
    .sort((left, right) => left.username.localeCompare(right.username))
}

export async function createUser(input: CreateGatewayUserInput): Promise<GatewayUserSummary> {
  const normalizedUsername = normalizeUsername(input.username)
  const password = normalizePassword(input.password)
  const displayName = normalizeDisplayName(input.displayName, normalizedUsername)
  const role = normalizeRole(input.role)
  const tenantId = normalizeOptionalString(input.tenantId)
  const store = await readStore()

  if (store.users.some((user) => user.username === normalizedUsername)) {
    throw new ModelbankError(`User "${normalizedUsername}" already exists`, 'BAD_REQUEST', 400)
  }

  const now = new Date().toISOString()
  const credentials = hashPassword(password)
  const record: StoredUserRecord = {
    id: randomUUID(),
    username: normalizedUsername,
    displayName,
    role,
    tenantId,
    disabled: false,
    passwordHash: credentials.hash,
    passwordSalt: credentials.salt,
    createdAt: now,
    updatedAt: now,
  }

  store.users.push(record)
  await writeStore(store)
  return sanitizeUser(record)
}

export async function updateUser(userId: string, input: UpdateGatewayUserInput): Promise<GatewayUserSummary> {
  const store = await readStore()
  const record = store.users.find((user) => user.id === userId)
  if (!record) {
    throw new ModelbankError('User not found', 'NOT_FOUND', 404)
  }

  if (input.displayName !== undefined) {
    record.displayName = normalizeDisplayName(input.displayName, record.username)
  }
  if (input.role !== undefined) {
    record.role = normalizeRole(input.role)
  }
  if (input.tenantId !== undefined) {
    record.tenantId = input.tenantId === null ? undefined : normalizeOptionalString(input.tenantId)
  }
  if (input.disabled !== undefined) {
    record.disabled = Boolean(input.disabled)
  }
  if (input.password !== undefined) {
    const credentials = hashPassword(normalizePassword(input.password))
    record.passwordHash = credentials.hash
    record.passwordSalt = credentials.salt
  }

  record.updatedAt = new Date().toISOString()
  await writeStore(store)
  return sanitizeUser(record)
}

export async function verifyUserPassword(username: string, password: string): Promise<VerifiedGatewayUser | undefined> {
  const normalizedUsername = normalizeUsername(username)
  const store = await readStore()
  const record = store.users.find((user) => user.username === normalizedUsername)
  if (!record || record.disabled) {
    return undefined
  }

  const passwordHash = derivePasswordHash(password, record.passwordSalt)
  if (!safeEqual(record.passwordHash, passwordHash)) {
    return undefined
  }

  record.lastLoginAt = new Date().toISOString()
  record.updatedAt = record.lastLoginAt
  await writeStore(store)
  return {
    user: sanitizeUser(record),
  }
}

export async function changeUserPassword(userId: string, currentPassword: string, nextPassword: string): Promise<GatewayUserSummary> {
  const store = await readStore()
  const record = store.users.find((user) => user.id === userId)
  if (!record) {
    throw new ModelbankError('User not found', 'NOT_FOUND', 404)
  }

  const user = changeStoredUserPassword(record, currentPassword, nextPassword)
  await writeStore(store)
  return user
}

export async function changeUserPasswordByUsername(username: string, currentPassword: string, nextPassword: string): Promise<GatewayUserSummary> {
  const normalizedUsername = normalizeUsername(username)
  const store = await readStore()
  const record = store.users.find((user) => user.username === normalizedUsername)
  if (!record) {
    throw new ModelbankError('User not found', 'NOT_FOUND', 404)
  }

  const user = changeStoredUserPassword(record, currentPassword, nextPassword)
  await writeStore(store)
  return user
}

export async function createApiKey(userId: string, input: CreateGatewayApiKeyInput): Promise<CreatedGatewayApiKeyResult> {
  const store = await readStore()
  const user = store.users.find((item) => item.id === userId)
  if (!user) {
    throw new ModelbankError('User not found', 'NOT_FOUND', 404)
  }

  const now = new Date().toISOString()
  const apiKey = createPlaintextApiKey()
  const label = normalizeDisplayName(input.label, `${user.username}-key`)
  const role = normalizeRole(input.role ?? user.role)
  const tenantId = normalizeOptionalString(input.tenantId) ?? user.tenantId
  const expiresAt = normalizeExpiry(input.expiresAt)
  const limits = normalizeUsageLimitPolicy(input.limits)

  const record: StoredApiKeyRecord = {
    id: randomUUID(),
    userId: user.id,
    label,
    role,
    tenantId,
    keyHash: hashApiKey(apiKey),
    keyPrefix: apiKey.slice(0, 12),
    disabled: false,
    createdAt: now,
    updatedAt: now,
    expiresAt,
    limits,
  }

  store.apiKeys.push(record)
  await writeStore(store)
  return {
    apiKey,
    record: sanitizeApiKey(record),
  }
}

export async function revokeApiKey(apiKeyId: string): Promise<GatewayApiKeySummary> {
  const store = await readStore()
  const record = store.apiKeys.find((item) => item.id === apiKeyId)
  if (!record) {
    throw new ModelbankError('API key not found', 'NOT_FOUND', 404)
  }

  record.disabled = true
  record.updatedAt = new Date().toISOString()
  await writeStore(store)
  return sanitizeApiKey(record)
}

export async function deleteApiKey(apiKeyId: string): Promise<GatewayApiKeySummary> {
  const store = await readStore()
  const index = store.apiKeys.findIndex((item) => item.id === apiKeyId)
  if (index < 0) {
    throw new ModelbankError('API key not found', 'NOT_FOUND', 404)
  }

  const [record] = store.apiKeys.splice(index, 1)
  await writeStore(store)
  return sanitizeApiKey(record)
}

export async function resolveApiKey(apiKey: string): Promise<ResolvedGatewayApiKey | undefined> {
  const normalized = apiKey.trim()
  if (!normalized) {
    return undefined
  }

  const store = await readStore()
  const now = Date.now()
  const keyHash = hashApiKey(normalized)
  const record = store.apiKeys.find((item) => item.keyHash === keyHash)
  if (!record || record.disabled) {
    return undefined
  }
  if (record.expiresAt && Date.parse(record.expiresAt) <= now) {
    return undefined
  }

  const user = store.users.find((item) => item.id === record.userId)
  if (!user || user.disabled) {
    return undefined
  }

  record.lastUsedAt = new Date().toISOString()
  record.updatedAt = record.lastUsedAt
  await writeStore(store)

  return {
    apiKey: sanitizeApiKey(record),
    user: sanitizeUser(user),
  }
}

export async function getUserWithKeys(userId: string): Promise<GatewayUserWithKeys> {
  const store = await readStore()
  const user = store.users.find((item) => item.id === userId)
  if (!user) {
    throw new ModelbankError('User not found', 'NOT_FOUND', 404)
  }

  return {
    ...sanitizeUser(user),
    apiKeys: store.apiKeys
      .filter((apiKey) => apiKey.userId === user.id)
      .map(sanitizeApiKey)
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt)),
  }
}

export async function revokeUserApiKey(userId: string, apiKeyId: string): Promise<GatewayApiKeySummary> {
  const store = await readStore()
  const record = store.apiKeys.find((item) => item.id === apiKeyId)
  if (!record || record.userId !== userId) {
    throw new ModelbankError('API key not found', 'NOT_FOUND', 404)
  }

  record.disabled = true
  record.updatedAt = new Date().toISOString()
  await writeStore(store)
  return sanitizeApiKey(record)
}

export async function deleteUserApiKey(userId: string, apiKeyId: string): Promise<GatewayApiKeySummary> {
  const store = await readStore()
  const index = store.apiKeys.findIndex((item) => item.id === apiKeyId && item.userId === userId)
  if (index < 0) {
    throw new ModelbankError('API key not found', 'NOT_FOUND', 404)
  }

  const [record] = store.apiKeys.splice(index, 1)
  await writeStore(store)
  return sanitizeApiKey(record)
}

export async function resolveAuthStoreSummary(): Promise<GatewayAuthStoreSummary> {
  const store = await readStore()
  return {
    enabled: store.users.length > 0,
    path: resolveAuthStorePath(),
    userCount: store.users.length,
    activeUserCount: store.users.filter((user) => !user.disabled).length,
    apiKeyCount: store.apiKeys.length,
    activeApiKeyCount: store.apiKeys.filter((apiKey) => !apiKey.disabled).length,
    bootstrapAdminUsername: getBootstrapAdminUsername(),
    bootstrapAdminPasswordFile: resolveBootstrapAdminPasswordFilePath(),
  }
}

async function ensureAuthStoreInternal(): Promise<void> {
  const filePath = resolveAuthStorePath()
  await mkdir(dirname(filePath), { recursive: true })

  try {
    const store = await readStoreFile(filePath)
    if (store.users.length > 0) {
      return
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      throw error
    }
  }

  const now = new Date().toISOString()
  const username = getBootstrapAdminUsername()
  const password = resolveBootstrapAdminPassword()
  const credentials = hashPassword(password)
  const store: StoredAuthFile = {
    version: 1,
    users: [
      {
        id: randomUUID(),
        username,
        displayName: 'System Administrator',
        role: 'admin',
        disabled: false,
        passwordHash: credentials.hash,
        passwordSalt: credentials.salt,
        createdAt: now,
        updatedAt: now,
      },
    ],
    apiKeys: [],
  }

  await writeStore(store)
  await writeBootstrapAdminPasswordFile({ username, password, createdAt: now })
}

async function readStore(): Promise<StoredAuthFile> {
  await ensureAuthStore()
  return readStoreFile(resolveAuthStorePath())
}

async function readStoreFile(filePath: string): Promise<StoredAuthFile> {
  const raw = (await readFile(filePath, 'utf8')).replace(/^\uFEFF/, '')
  let parsed: unknown
  try {
    parsed = raw ? JSON.parse(raw) : {}
  } catch (error) {
    throw new ConfigurationError(`Authentication store ${filePath} must contain valid JSON: ${error instanceof Error ? error.message : 'Invalid JSON'}`)
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new ConfigurationError(`Authentication store ${filePath} must contain an object.`)
  }

  const file = parsed as Partial<StoredAuthFile>
  if (!Array.isArray(file.users) || !Array.isArray(file.apiKeys)) {
    throw new ConfigurationError(`Authentication store ${filePath} must contain "users" and "apiKeys" arrays.`)
  }

  return {
    version: 1,
    users: file.users as StoredUserRecord[],
    apiKeys: file.apiKeys as StoredApiKeyRecord[],
  }
}

async function writeStore(store: StoredAuthFile): Promise<void> {
  await writeFile(resolveAuthStorePath(), JSON.stringify(store, null, 2) + '\n', 'utf8')
}

function sanitizeUser(user: StoredUserRecord): GatewayUserSummary {
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    role: user.role,
    tenantId: user.tenantId,
    disabled: user.disabled,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
    lastLoginAt: user.lastLoginAt,
  }
}

function changeStoredUserPassword(record: StoredUserRecord, currentPassword: string, nextPassword: string): GatewayUserSummary {
  if (record.disabled) {
    throw new ModelbankError('Disabled users cannot change passwords', 'AUTHORIZATION_FORBIDDEN', 403)
  }

  const currentHash = derivePasswordHash(currentPassword, record.passwordSalt)
  if (!safeEqual(record.passwordHash, currentHash)) {
    throw new ModelbankError('Current password is incorrect', 'AUTHENTICATION_REQUIRED', 401)
  }

  const normalizedNextPassword = normalizePassword(nextPassword)
  const nextHash = derivePasswordHash(normalizedNextPassword, record.passwordSalt)
  if (safeEqual(record.passwordHash, nextHash)) {
    throw new ModelbankError('New password must be different from the current password', 'BAD_REQUEST', 400)
  }

  const credentials = hashPassword(normalizedNextPassword)
  record.passwordHash = credentials.hash
  record.passwordSalt = credentials.salt
  record.updatedAt = new Date().toISOString()
  return sanitizeUser(record)
}

function sanitizeApiKey(record: StoredApiKeyRecord): GatewayApiKeySummary {
  return {
    id: record.id,
    userId: record.userId,
    label: record.label,
    role: record.role,
    tenantId: record.tenantId,
    keyPrefix: record.keyPrefix,
    disabled: record.disabled,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    lastUsedAt: record.lastUsedAt,
    expiresAt: record.expiresAt,
    limits: normalizeUsageLimitPolicy(record.limits),
  }
}

function getBootstrapAdminUsername(): string {
  return normalizeUsername(process.env.MODELBANK_BOOTSTRAP_ADMIN_USERNAME ?? DEFAULT_BOOTSTRAP_ADMIN_USERNAME)
}

function resolveBootstrapAdminPassword(): string {
  const configured = process.env.MODELBANK_BOOTSTRAP_ADMIN_PASSWORD?.trim()
  if (configured) {
    return normalizePassword(configured)
  }
  return generateBootstrapAdminPassword()
}

function resolveBootstrapAdminPasswordFilePath(): string {
  return process.env.MODELBANK_BOOTSTRAP_ADMIN_PASSWORD_FILE?.trim()
    ? resolve(process.env.MODELBANK_BOOTSTRAP_ADMIN_PASSWORD_FILE.trim())
    : resolve(rootDir, DEFAULT_BOOTSTRAP_PASSWORD_FILE)
}

async function writeBootstrapAdminPasswordFile(input: { username: string; password: string; createdAt: string }): Promise<void> {
  const filePath = resolveBootstrapAdminPasswordFilePath()
  await mkdir(dirname(filePath), { recursive: true })
  const body = [
    '# modelbank bootstrap admin credentials',
    'username=' + input.username,
    'password=' + input.password,
    'createdAt=' + input.createdAt,
    '',
  ].join('\n')
  await writeFile(filePath, body, 'utf8')
}

function generateBootstrapAdminPassword(length = 24): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*'
  let password = ''
  while (password.length < length) {
    password += alphabet[randomBytes(1)[0] % alphabet.length]
  }
  return password
}

function normalizeUsername(value: string): string {
  const username = value.trim().toLowerCase()
  if (!username) {
    throw new ModelbankError('username is required', 'BAD_REQUEST', 400)
  }
  if (!/^[a-z0-9._-]{3,64}$/.test(username)) {
    throw new ModelbankError('username must be 3-64 chars and only include letters, numbers, dot, underscore, or hyphen', 'BAD_REQUEST', 400)
  }
  return username
}

function normalizeDisplayName(value: string | undefined, fallback: string): string {
  const displayName = value?.trim() || fallback
  if (!displayName) {
    throw new ModelbankError('displayName is required', 'BAD_REQUEST', 400)
  }
  if (displayName.length > 80) {
    throw new ModelbankError('displayName must be 80 characters or fewer', 'BAD_REQUEST', 400)
  }
  return displayName
}

function normalizePassword(value: string): string {
  const password = value.trim()
  if (password.length < 8) {
    throw new ModelbankError('password must be at least 8 characters', 'BAD_REQUEST', 400)
  }
  return password
}

function normalizeRole(value: GatewayUserRole | undefined): GatewayUserRole {
  if (value === 'admin' || value === 'operator' || value === 'user') {
    return value
  }
  return 'user'
}

function normalizeOptionalString(value: string | undefined): string | undefined {
  const normalized = value?.trim()
  return normalized ? normalized : undefined
}

function normalizeUsageLimitPolicy(value: UsageLimitPolicy | undefined): UsageLimitPolicy | undefined {
  if (!value) {
    return undefined
  }

  const requestLimit = normalizeOptionalPositiveInt(value.requestLimit, 'requestLimit')
  const tokenLimit = normalizeOptionalPositiveInt(value.tokenLimit, 'tokenLimit')
  const rateLimitPerMinute = normalizeOptionalPositiveInt(value.rateLimitPerMinute, 'rateLimitPerMinute')
  if (requestLimit === undefined && tokenLimit === undefined && rateLimitPerMinute === undefined) {
    return undefined
  }
  return { requestLimit, tokenLimit, rateLimitPerMinute }
}

function normalizeOptionalPositiveInt(value: unknown, fieldName: string): number | undefined {
  if (value == null || value === '') {
    return undefined
  }
  const numberValue = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN
  if (!Number.isFinite(numberValue) || numberValue <= 0) {
    throw new ModelbankError(fieldName + ' must be a positive number', 'BAD_REQUEST', 400)
  }
  return Math.round(numberValue)
}

function normalizeExpiry(value: string | undefined): string | undefined {
  const normalized = normalizeOptionalString(value)
  if (!normalized) {
    return undefined
  }
  if (Number.isNaN(Date.parse(normalized))) {
    throw new ModelbankError('expiresAt must be a valid ISO date or datetime', 'BAD_REQUEST', 400)
  }
  return new Date(normalized).toISOString()
}

function hashPassword(password: string): { salt: string; hash: string } {
  const salt = randomBytes(16).toString('hex')
  return {
    salt,
    hash: derivePasswordHash(password, salt),
  }
}

function derivePasswordHash(password: string, salt: string): string {
  return scryptSync(password, salt, 64).toString('hex')
}

function createPlaintextApiKey(): string {
  return `mbk_${randomBytes(24).toString('hex')}`
}

function hashApiKey(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

function safeEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left)
  const rightBuffer = Buffer.from(right)
  if (leftBuffer.length !== rightBuffer.length) {
    return false
  }
  return timingSafeEqual(leftBuffer, rightBuffer)
}


