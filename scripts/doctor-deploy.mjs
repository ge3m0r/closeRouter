#!/usr/bin/env node
import { X509Certificate } from 'node:crypto'
import { access, readFile, stat } from 'node:fs/promises'
import { constants as fsConstants } from 'node:fs'
import { dirname, resolve } from 'node:path'
import mysql from 'mysql2/promise'

const cwd = process.cwd()
const args = parseArgs(process.argv.slice(2))
const loadedEnvFiles = []
const envFromFiles = {}

for (const candidate of resolveEnvFiles(args.envFiles)) {
  if (await exists(candidate)) {
    Object.assign(envFromFiles, parseEnvFile(await readFile(candidate, 'utf8')))
    loadedEnvFiles.push(candidate)
  }
}

const env = { ...envFromFiles, ...process.env }
const timeoutMs = readPositiveInt(args.timeoutMs) ?? 4000
const checks = []
const publicBaseUrl = (env.MODELBANK_PUBLIC_BASE_URL ?? '').trim()
const httpEnabled = readBoolean(env.MODELBANK_HTTP_ENABLED, true)
const httpsEnabled = readBoolean(env.MODELBANK_HTTPS_ENABLED, false)
const port = Number(env.PORT ?? 8080)
const httpsPort = Number(env.MODELBANK_HTTPS_PORT ?? env.HTTPS_PORT ?? 8443)
const logStore = (env.MODELBANK_REQUEST_LOG_STORE ?? 'jsonl').trim().toLowerCase()
const mysqlTable = (env.MODELBANK_REQUEST_LOG_MYSQL_TABLE ?? 'request_logs').trim() || 'request_logs'

checks.push(checkLoadedEnvFiles(loadedEnvFiles))
checks.push(checkDeploymentEnv(env, { publicBaseUrl, httpEnabled, httpsEnabled, logStore }))
checks.push(...await checkRuntimePaths(env, cwd, logStore))
checks.push(await checkCertificates(env, cwd))

if (!args.skipHealth) {
  checks.push(await checkHealth(env, { publicBaseUrl, httpEnabled, httpsEnabled, port, httpsPort, timeoutMs }))
} else {
  checks.push(makeCheck('Health', 'skip', 'Skipped by flag.', ['Use without --skip-health to probe /health.']))
}

if (!args.skipMysql) {
  checks.push(await checkMysql(env, { logStore, mysqlTable, timeoutMs }))
} else {
  checks.push(makeCheck('MySQL', 'skip', 'Skipped by flag.', ['Use without --skip-mysql to test runtime connectivity.']))
}

renderChecks(checks)
if (checks.some((entry) => entry.status === 'fail')) {
  process.exitCode = 1
}

function parseArgs(values) {
  const result = { envFiles: [], skipHealth: false, skipMysql: false }
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index]
    if (value === '--skip-health') {
      result.skipHealth = true
      continue
    }
    if (value === '--skip-mysql') {
      result.skipMysql = true
      continue
    }
    if (value === '--env-file') {
      result.envFiles.push(values[index + 1])
      index += 1
      continue
    }
    if (value.startsWith('--env-file=')) {
      result.envFiles.push(value.slice('--env-file='.length))
      continue
    }
    if (value === '--timeout-ms') {
      result.timeoutMs = values[index + 1]
      index += 1
      continue
    }
    if (value.startsWith('--timeout-ms=')) {
      result.timeoutMs = value.slice('--timeout-ms='.length)
      continue
    }
    throw new Error(`Unknown argument: ${value}`)
  }
  return result
}

function resolveEnvFiles(explicit) {
  if (explicit.length > 0) {
    return explicit.map((value) => resolve(cwd, value))
  }
  return [resolve(cwd, '.env'), resolve(cwd, '.env.local')]
}

function parseEnvFile(input) {
  const result = {}
  for (const line of input.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }
    const separatorIndex = trimmed.indexOf('=')
    if (separatorIndex === -1) {
      continue
    }
    const key = trimmed.slice(0, separatorIndex).trim()
    let value = trimmed.slice(separatorIndex + 1).trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    result[key] = value
  }
  return result
}

function checkLoadedEnvFiles(paths) {
  if (paths.length === 0) {
    return makeCheck('Env Files', 'warn', 'No .env file was loaded.', ['The script still used the current process environment.'])
  }
  return makeCheck('Env Files', 'ok', `Loaded ${paths.length} env file(s).`, paths)
}

function checkDeploymentEnv(envValues, context) {
  const details = [
    `MODELBANK_HOST=${envValues.MODELBANK_HOST ?? '0.0.0.0'}`,
    `PORT=${envValues.PORT ?? '8080'}`,
    `MODELBANK_REQUEST_LOG_STORE=${context.logStore}`,
  ]

  if (context.publicBaseUrl) {
    details.push(`MODELBANK_PUBLIC_BASE_URL=${context.publicBaseUrl}`)
  } else {
    details.push('MODELBANK_PUBLIC_BASE_URL is not set.')
  }

  if (!context.publicBaseUrl && envValues.MODELBANK_HOST === '0.0.0.0') {
    return makeCheck('Deployment Env', 'warn', 'Public base URL is missing for a network-bound deployment.', details)
  }

  if (!context.httpEnabled && !context.httpsEnabled) {
    return makeCheck('Deployment Env', 'fail', 'Both HTTP and HTTPS listeners are disabled.', details)
  }

  return makeCheck('Deployment Env', 'ok', 'Core deployment env looks coherent.', details)
}

async function checkRuntimePaths(envValues, root, store) {
  const items = [
    createPathCheck('Models Config', envValues.MODELBANK_MODELS_FILE ?? 'models.json', 'file', true),
    createPathCheck('Providers Config', envValues.MODELBANK_PROVIDERS_FILE ?? 'providers.json', 'file', true),
    createPathCheck('Runtime Env', envValues.MODELBANK_ENV_FILE ?? '.env.local', 'file', false),
    createPathCheck('Auth Store', envValues.MODELBANK_AUTH_FILE ?? 'auth.users.json', 'file', false),
    createPathCheck('Files Directory', envValues.MODELBANK_FILES_DIR ?? './storage/files', 'directory', false),
    createPathCheck('Files Index', envValues.MODELBANK_FILES_INDEX_FILE ?? './storage/files/index.json', 'file', false),
  ]

  if (store === 'jsonl') {
    items.push(createPathCheck('JSONL Log File', envValues.MODELBANK_REQUEST_LOG_FILE ?? './logs/requests.jsonl', 'file', false))
  }
  if (store === 'sqlite') {
    items.push(createPathCheck('SQLite Log File', envValues.MODELBANK_REQUEST_LOG_DB_FILE ?? './logs/requests.sqlite', 'file', false))
  }
  if (envValues.MODELBANK_CONFIG_HISTORY_FILE) {
    items.push(createPathCheck('Config History File', envValues.MODELBANK_CONFIG_HISTORY_FILE, 'file', false))
  }
  if (envValues.MODELBANK_BILLING_STATE_FILE) {
    items.push(createPathCheck('Billing State File', envValues.MODELBANK_BILLING_STATE_FILE, 'file', false))
  }

  return Promise.all(items.map((item) => inspectPath(item, root)))
}

function createPathCheck(name, configuredPath, kind, required) {
  return { name, configuredPath, kind, required }
}

async function inspectPath(item, root) {
  const raw = item.configuredPath
  const likelyContainerOnly = raw.startsWith('/app/') && process.platform === 'win32'
  const resolvedPath = likelyContainerOnly ? raw : resolve(root, raw)
  const details = [`Configured path: ${raw}`, `Resolved path: ${resolvedPath}`]

  if (likelyContainerOnly) {
    return makeCheck(item.name, 'skip', 'Container-style path cannot be verified from the Windows host workspace.', details)
  }

  const pathExists = await exists(resolvedPath)
  if (pathExists) {
    const writable = await isWritable(item.kind === 'file' ? dirname(resolvedPath) : resolvedPath)
    details.push(`Writable parent: ${writable ? 'yes' : 'no'}`)
    return makeCheck(item.name, 'ok', 'Path exists.', details)
  }

  const writableParent = await isWritable(dirname(resolvedPath))
  details.push(`Writable parent: ${writableParent ? 'yes' : 'no'}`)
  if (item.required) {
    return makeCheck(item.name, 'fail', 'Required path is missing.', details)
  }
  return makeCheck(item.name, writableParent ? 'warn' : 'fail', 'Optional path is missing.', details)
}

async function checkCertificates(envValues, root) {
  const configuredCert = (envValues.MODELBANK_TLS_CERT_FILE ?? '').trim()
  const configuredKey = (envValues.MODELBANK_TLS_KEY_FILE ?? '').trim()
  const fallbackCert = resolve(root, 'deploy/certs/fullchain.pem')
  const fallbackKey = resolve(root, 'deploy/certs/privkey.pem')
  const certPath = configuredCert ? resolve(root, configuredCert) : (await exists(fallbackCert) ? fallbackCert : '')
  const keyPath = configuredKey ? resolve(root, configuredKey) : (await exists(fallbackKey) ? fallbackKey : '')

  if (!certPath) {
    return makeCheck('TLS Certificate', 'warn', 'No local certificate file was found.', ['If TLS is terminated by a managed proxy or load balancer, this may be expected.'])
  }

  if (!(await exists(certPath))) {
    return makeCheck('TLS Certificate', 'fail', 'Configured certificate file does not exist.', [`Path: ${certPath}`])
  }

  try {
    const pem = await readFile(certPath, 'utf8')
    const match = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/)
    if (!match) {
      return makeCheck('TLS Certificate', 'fail', 'Certificate file does not contain a PEM certificate block.', [`Path: ${certPath}`])
    }
    const certificate = new X509Certificate(match[0])
    const validTo = new Date(certificate.validTo)
    const daysRemaining = Math.floor((validTo.getTime() - Date.now()) / (24 * 60 * 60 * 1000))
    const details = [
      `Certificate path: ${certPath}`,
      `Key path: ${keyPath || 'not set'}`,
      `Subject: ${certificate.subject}`,
      `Issuer: ${certificate.issuer}`,
      `Valid to: ${validTo.toISOString()}`,
      `Days remaining: ${daysRemaining}`,
    ]
    if (!keyPath) {
      return makeCheck('TLS Certificate', 'warn', 'Certificate exists but the key path is not configured locally.', details)
    }
    if (daysRemaining < 0) {
      return makeCheck('TLS Certificate', 'fail', 'Certificate is expired.', details)
    }
    if (daysRemaining < 30) {
      return makeCheck('TLS Certificate', 'warn', 'Certificate expires within 30 days.', details)
    }
    return makeCheck('TLS Certificate', 'ok', 'Certificate looks healthy.', details)
  } catch (error) {
    return makeCheck('TLS Certificate', 'fail', `Failed to read certificate: ${formatError(error)}`, [`Path: ${certPath}`])
  }
}

async function checkHealth(envValues, context) {
  const targets = []
  if (context.httpEnabled) {
    targets.push(`http://127.0.0.1:${context.port}/health`)
  }
  if (context.publicBaseUrl) {
    targets.push(new URL('/health', ensureTrailingSlash(context.publicBaseUrl)).toString())
  } else if (!context.httpEnabled && context.httpsEnabled) {
    targets.push(`https://127.0.0.1:${context.httpsPort}/health`)
  }

  if (targets.length === 0) {
    return makeCheck('Health', 'skip', 'No health target could be derived from the current env.', [])
  }

  const errors = []
  for (const target of dedupe(targets)) {
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), context.timeoutMs)
      const response = await fetch(target, { signal: controller.signal })
      clearTimeout(timer)
      const body = await response.text()
      if (!response.ok) {
        errors.push(`${target} returned HTTP ${response.status}`)
        continue
      }
      return makeCheck('Health', 'ok', `Health endpoint responded from ${target}.`, [truncate(body, 220)])
    } catch (error) {
      errors.push(`${target} failed: ${formatError(error)}`)
    }
  }

  return makeCheck('Health', 'fail', 'Unable to reach any derived /health endpoint.', errors)
}

async function checkMysql(envValues, context) {
  if (context.logStore !== 'mysql') {
    return makeCheck('MySQL', 'skip', 'Request log store is not set to mysql.', [`MODELBANK_REQUEST_LOG_STORE=${context.logStore}`])
  }

  const mysqlUrl = (envValues.MODELBANK_REQUEST_LOG_MYSQL_URL ?? '').trim()
  if (!mysqlUrl) {
    return makeCheck('MySQL', 'fail', 'MySQL log store is enabled but MODELBANK_REQUEST_LOG_MYSQL_URL is empty.', [])
  }

  let connection
  try {
    connection = await mysql.createConnection({ uri: mysqlUrl, connectTimeout: context.timeoutMs })
    const [rows] = await connection.query('SELECT 1 AS ok')
    const [tables] = await connection.query('SHOW TABLES LIKE ?', [context.mysqlTable])
    return makeCheck('MySQL', 'ok', 'Connected to MySQL successfully.', [
      `Probe result: ${JSON.stringify(rows).slice(0, 120)}`,
      Array.isArray(tables) && tables.length > 0
        ? `Table ${context.mysqlTable} exists.`
        : `Table ${context.mysqlTable} was not found yet. The gateway can create it on startup if credentials allow schema changes.`
    ])
  } catch (error) {
    return makeCheck('MySQL', 'fail', `MySQL connectivity check failed: ${formatError(error)}`, [
      `MODELBANK_REQUEST_LOG_MYSQL_URL=${redactMysqlUrl(mysqlUrl)}`,
      `MODELBANK_REQUEST_LOG_MYSQL_TABLE=${context.mysqlTable}`,
    ])
  } finally {
    await connection?.end().catch(() => {})
  }
}

function makeCheck(name, status, summary, details) {
  return { name, status, summary, details }
}

function renderChecks(entries) {
  const counts = {
    ok: entries.filter((item) => item.status === 'ok').length,
    warn: entries.filter((item) => item.status === 'warn').length,
    fail: entries.filter((item) => item.status === 'fail').length,
    skip: entries.filter((item) => item.status === 'skip').length,
  }
  console.log(`Deployment doctor summary: ok=${counts.ok} warn=${counts.warn} fail=${counts.fail} skip=${counts.skip}`)
  for (const entry of entries) {
    console.log(`\n[${entry.status.toUpperCase()}] ${entry.name}`)
    console.log(entry.summary)
    for (const detail of entry.details) {
      console.log(`- ${detail}`)
    }
  }
}

function ensureTrailingSlash(value) {
  return value.endsWith('/') ? value : `${value}/`
}

function dedupe(values) {
  return [...new Set(values)]
}

function truncate(value, limit) {
  return value.length > limit ? `${value.slice(0, limit)}...` : value
}

function redactMysqlUrl(value) {
  try {
    const url = new URL(value)
    if (url.password) {
      url.password = '***'
    }
    return url.toString()
  } catch {
    return value.replace(/:\/\/([^:]+):([^@]+)@/, '://$1:***@')
  }
}

function readBoolean(value, fallback) {
  if (value == null || value === '') {
    return fallback
  }
  return ['1', 'true', 'yes', 'on'].includes(String(value).trim().toLowerCase())
}

function readPositiveInt(value) {
  if (!value) {
    return undefined
  }
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : undefined
}

async function exists(target) {
  try {
    await stat(target)
    return true
  } catch {
    return false
  }
}

async function isWritable(target) {
  try {
    await access(target, fsConstants.W_OK)
    return true
  } catch {
    return false
  }
}

function formatError(error) {
  if (error instanceof Error) {
    return error.message
  }
  return String(error)
}
