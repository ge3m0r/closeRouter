import { access, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import {
  JsonlRequestLogStore,
  SQLiteRequestLogStore,
  getMysqlRequestLogSchemaSql,
  getRequestLogStoreKind,
  getSqliteRequestLogSchemaSql,
  type ErrorCategory,
  type RequestLogEntry,
  type RequestLogStoreKind,
} from './logging.js'

export interface RequestLogStoreHealth {
  kind: RequestLogStoreKind
  jsonlPath: string
  sqlitePath: string
  mysqlUrl?: string
  mysqlTable: string
  mysqlSqlFile: string
  retentionDays?: number
  supportedTargets: string[]
}

export interface LogMigrationResult {
  sourceKind: 'jsonl' | 'sqlite' | 'mysql-sql'
  targetKind: 'sqlite' | 'mysql-sql'
  sourcePath: string
  targetPath: string
  scannedEntries: number
  importedEntries: number
  totalRows: number
  prunedRows: number
}

export interface LogPruneResult {
  sqlitePath: string
  retentionDays: number
  cutoffIso: string
  deletedRows: number
  remainingRows: number
}

export interface MySqlSchemaExportResult {
  sourceKind: 'jsonl' | 'sqlite'
  sourcePath: string
  targetPath: string
  scannedEntries: number
  exportedEntries: number
}

export function resolveRequestLogStoreHealth(): RequestLogStoreHealth {
  return {
    kind: getRequestLogStoreKind(),
    jsonlPath: resolve(process.env.MODELBANK_REQUEST_LOG_FILE ?? 'logs/requests.jsonl'),
    sqlitePath: resolve(process.env.MODELBANK_REQUEST_LOG_DB_FILE ?? 'logs/requests.sqlite'),
    mysqlUrl: process.env.MODELBANK_REQUEST_LOG_MYSQL_URL,
    mysqlTable: (process.env.MODELBANK_REQUEST_LOG_MYSQL_TABLE ?? 'request_logs').trim() || 'request_logs',
    mysqlSqlFile: resolve(process.env.MODELBANK_REQUEST_LOG_MYSQL_SQL_FILE ?? 'logs/request_logs.mysql.sql'),
    retentionDays: readPositiveIntEnv('MODELBANK_REQUEST_LOG_RETENTION_DAYS'),
    supportedTargets: ['jsonl->sqlite', 'sqlite->mysql-sql', 'mysql-sql->sqlite'],
  }
}

export async function applyRequestLogRetentionPolicy(): Promise<LogPruneResult | undefined> {
  const health = resolveRequestLogStoreHealth()
  if (health.kind !== 'sqlite' || !health.retentionDays) {
    return undefined
  }

  return pruneSqliteRequestLogs({
    sqlitePath: health.sqlitePath,
    retentionDays: health.retentionDays,
  })
}

export async function migrateJsonlToSqlite(options: {
  jsonlPath?: string
  sqlitePath?: string
  retentionDays?: number
} = {}): Promise<LogMigrationResult> {
  const health = resolveRequestLogStoreHealth()
  const jsonlPath = resolve(options.jsonlPath ?? health.jsonlPath)
  const sqlitePath = resolve(options.sqlitePath ?? health.sqlitePath)
  const retentionDays = options.retentionDays ?? health.retentionDays

  await ensureParentDirectory(sqlitePath)
  const entries = await new JsonlRequestLogStore(jsonlPath).read()
  const target = new SQLiteRequestLogStore(sqlitePath)

  for (const entry of entries) {
    await target.append(entry)
  }

  let prunedRows = 0
  if (retentionDays && retentionDays > 0) {
    const pruneResult = await pruneSqliteRequestLogs({ sqlitePath, retentionDays })
    prunedRows = pruneResult.deletedRows
  }

  return {
    sourceKind: 'jsonl',
    targetKind: 'sqlite',
    sourcePath: jsonlPath,
    targetPath: sqlitePath,
    scannedEntries: entries.length,
    importedEntries: entries.length,
    totalRows: countSqliteRows(sqlitePath),
    prunedRows,
  }
}

export async function exportSqliteToMysqlSql(options: {
  sqlitePath?: string
  mysqlSqlFile?: string
} = {}): Promise<MySqlSchemaExportResult> {
  const health = resolveRequestLogStoreHealth()
  const sqlitePath = resolve(options.sqlitePath ?? health.sqlitePath)
  const targetPath = resolve(options.mysqlSqlFile ?? health.mysqlSqlFile)
  await ensureParentDirectory(targetPath)

  const entries = await new SQLiteRequestLogStore(sqlitePath).read()
  await writeFile(targetPath, renderMysqlDump(entries), 'utf8')

  return {
    sourceKind: 'sqlite',
    sourcePath: sqlitePath,
    targetPath,
    scannedEntries: entries.length,
    exportedEntries: entries.length,
  }
}

export async function exportJsonlToMysqlSql(options: {
  jsonlPath?: string
  mysqlSqlFile?: string
} = {}): Promise<MySqlSchemaExportResult> {
  const health = resolveRequestLogStoreHealth()
  const jsonlPath = resolve(options.jsonlPath ?? health.jsonlPath)
  const targetPath = resolve(options.mysqlSqlFile ?? health.mysqlSqlFile)
  await ensureParentDirectory(targetPath)

  const entries = await new JsonlRequestLogStore(jsonlPath).read()
  await writeFile(targetPath, renderMysqlDump(entries), 'utf8')

  return {
    sourceKind: 'jsonl',
    sourcePath: jsonlPath,
    targetPath,
    scannedEntries: entries.length,
    exportedEntries: entries.length,
  }
}

export async function importMysqlSqlToSqlite(options: {
  mysqlSqlFile?: string
  sqlitePath?: string
  retentionDays?: number
} = {}): Promise<LogMigrationResult> {
  const health = resolveRequestLogStoreHealth()
  const mysqlSqlFile = resolve(options.mysqlSqlFile ?? health.mysqlSqlFile)
  const sqlitePath = resolve(options.sqlitePath ?? health.sqlitePath)
  const retentionDays = options.retentionDays ?? health.retentionDays
  await ensureParentDirectory(sqlitePath)

  const raw = await readFile(mysqlSqlFile, 'utf8')
  const entries = parseMysqlDump(raw)
  const target = new SQLiteRequestLogStore(sqlitePath)

  for (const entry of entries) {
    await target.append(entry)
  }

  let prunedRows = 0
  if (retentionDays && retentionDays > 0) {
    const pruneResult = await pruneSqliteRequestLogs({ sqlitePath, retentionDays })
    prunedRows = pruneResult.deletedRows
  }

  return {
    sourceKind: 'mysql-sql',
    targetKind: 'sqlite',
    sourcePath: mysqlSqlFile,
    targetPath: sqlitePath,
    scannedEntries: entries.length,
    importedEntries: entries.length,
    totalRows: countSqliteRows(sqlitePath),
    prunedRows,
  }
}

export async function pruneSqliteRequestLogs(options: {
  sqlitePath?: string
  retentionDays: number
}): Promise<LogPruneResult> {
  const sqlitePath = resolve(options.sqlitePath ?? resolveRequestLogStoreHealth().sqlitePath)
  const retentionDays = options.retentionDays
  const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000).toISOString()

  await ensureFileIfExists(sqlitePath)
  const database = new DatabaseSync(sqlitePath)
  database.exec(getSqliteRequestLogSchemaSql())
  const result = database.prepare('DELETE FROM request_logs WHERE started_at < ?').run(cutoff)
  database.exec('PRAGMA optimize;')
  const remainingRows = countRowsFromDatabase(database)

  return {
    sqlitePath,
    retentionDays,
    cutoffIso: cutoff,
    deletedRows: Number(result.changes ?? 0),
    remainingRows,
  }
}

function countSqliteRows(sqlitePath: string): number {
  const database = new DatabaseSync(sqlitePath)
  database.exec(getSqliteRequestLogSchemaSql())
  return countRowsFromDatabase(database)
}

function countRowsFromDatabase(database: DatabaseSync): number {
  const row = database.prepare('SELECT COUNT(*) AS count FROM request_logs').get() as { count?: number } | undefined
  return Number(row?.count ?? 0)
}

async function ensureParentDirectory(filePath: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true })
}

async function ensureFileIfExists(filePath: string): Promise<void> {
  try {
    await access(filePath)
  } catch {
    await ensureParentDirectory(filePath)
  }
}

function renderMysqlDump(entries: RequestLogEntry[]): string {
  const header = [
    '-- modelbank request log export',
    'START TRANSACTION;',
    getMysqlRequestLogSchemaSql(),
  ]

  const rows = entries.map((entry) => renderMysqlInsert(entry))
  return [...header, ...rows, 'COMMIT;', ''].join('\n')
}

function renderMysqlInsert(entry: RequestLogEntry): string {
  const normalized = normalizeEntry(entry)
  const values = [
    quoteSql(normalized.requestId),
    quoteNullable(normalized.tenantId),
    quoteNullable(normalized.userId),
    quoteNullable(normalized.username),
    quoteNullable(normalized.apiKeyId),
    quoteNullable(normalized.apiKeyLabel),
    quoteSql(normalized.endpoint),
    quoteSql(normalized.model),
    quoteNullable(normalized.provider),
    normalized.success ? '1' : '0',
    normalized.stream ? '1' : '0',
    quoteSql(toMysqlDateTime(normalized.startedAt)),
    String(normalized.durationMs),
    String(normalized.usage?.inputTokens ?? 0),
    String(normalized.usage?.outputTokens ?? 0),
    String(normalized.usage?.totalTokens ?? 0),
    quoteNullable(normalized.attempts ? JSON.stringify(normalized.attempts) : undefined),
    quoteNullable(normalized.route?.selectionMode),
    quoteNullable(normalized.route?.strategy),
    quoteNullable(normalized.route?.reasons ? JSON.stringify(normalized.route.reasons) : undefined),
    quoteNullable(normalized.error?.code),
    quoteNullable(normalized.error?.category),
    quoteNullable(normalized.error?.message),
  ]

  return 'INSERT INTO `request_logs` (`request_id`, `tenant_id`, `user_id`, `username`, `api_key_id`, `api_key_label`, `endpoint`, `model`, `provider`, `success`, `stream`, `started_at`, `duration_ms`, `input_tokens`, `output_tokens`, `total_tokens`, `attempts_json`, `route_selection_mode`, `route_strategy`, `route_reasons_json`, `error_code`, `error_category`, `error_message`) VALUES (' + values.join(', ') + ');'
}

function parseMysqlDump(content: string): RequestLogEntry[] {
  const entries: RequestLogEntry[] = []
  const matches = content.matchAll(/INSERT INTO\s+`request_logs`\s*\([^)]*\)\s*VALUES\s*\(([^;]+)\);/g)

  for (const match of matches) {
    const values = splitSqlValues(match[1] ?? '')
    if (values.length !== 23) {
      continue
    }

    const attemptsJson = parseSqlValue(values[16])
    const routeReasonsJson = parseSqlValue(values[19])
    const errorMessage = parseSqlValue(values[22])
    entries.push(normalizeEntry({
      requestId: String(parseSqlValue(values[0]) ?? ''),
      tenantId: toOptionalString(parseSqlValue(values[1])),
      userId: toOptionalString(parseSqlValue(values[2])),
      username: toOptionalString(parseSqlValue(values[3])),
      apiKeyId: toOptionalString(parseSqlValue(values[4])),
      apiKeyLabel: toOptionalString(parseSqlValue(values[5])),
      endpoint: String(parseSqlValue(values[6]) ?? ''),
      model: String(parseSqlValue(values[7]) ?? ''),
      provider: toOptionalString(parseSqlValue(values[8])),
      success: Number(parseSqlValue(values[9]) ?? 0) === 1,
      stream: Number(parseSqlValue(values[10]) ?? 0) === 1,
      startedAt: fromMysqlDateTime(String(parseSqlValue(values[11]) ?? '')),
      durationMs: Number(parseSqlValue(values[12]) ?? 0),
      usage: {
        inputTokens: Number(parseSqlValue(values[13]) ?? 0),
        outputTokens: Number(parseSqlValue(values[14]) ?? 0),
        totalTokens: Number(parseSqlValue(values[15]) ?? 0),
      },
      attempts: typeof attemptsJson === 'string' && attemptsJson ? safeJsonParseArray(attemptsJson) : undefined,
      route: parseSqlValue(values[17]) || parseSqlValue(values[18]) || routeReasonsJson ? {
        selectionMode: toOptionalString(parseSqlValue(values[17])),
        strategy: toOptionalString(parseSqlValue(values[18])),
        reasons: typeof routeReasonsJson === 'string' && routeReasonsJson ? safeJsonParseArray(routeReasonsJson) : undefined,
      } : undefined,
      error: errorMessage ? {
        code: toOptionalString(parseSqlValue(values[20])),
        category: toOptionalString(parseSqlValue(values[21])) as ErrorCategory | undefined,
        message: String(errorMessage),
      } : undefined,
    }))
  }

  return entries.filter((entry) => entry.requestId && entry.model)
}

function splitSqlValues(source: string): string[] {
  const parts: string[] = []
  let current = ''
  let inString = false

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]
    const next = source[index + 1]

    if (char === "'") {
      current += char
      if (inString && next === "'") {
        current += next
        index += 1
        continue
      }
      inString = !inString
      continue
    }

    if (char === ',' && !inString) {
      parts.push(current.trim())
      current = ''
      continue
    }

    current += char
  }

  if (current.trim()) {
    parts.push(current.trim())
  }

  return parts
}

function parseSqlValue(token: string): string | number | null {
  const trimmed = token.trim()
  if (trimmed === 'NULL') {
    return null
  }
  if (/^-?\d+$/.test(trimmed)) {
    return Number(trimmed)
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/''/g, "'")
  }
  return trimmed
}

function safeJsonParseArray(value: string): string[] | undefined {
  try {
    const parsed = JSON.parse(value) as unknown
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : undefined
  } catch {
    return undefined
  }
}

function quoteNullable(value: string | undefined): string {
  return value == null || value === '' ? 'NULL' : quoteSql(value)
}

function quoteSql(value: string): string {
  return "'" + value.replace(/'/g, "''") + "'"
}

function toMysqlDateTime(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    return value
  }
  return date.toISOString().replace('T', ' ').replace('Z', '')
}

function fromMysqlDateTime(value: string): string {
  if (!value) {
    return new Date(0).toISOString()
  }
  if (value.includes('T')) {
    return value.endsWith('Z') ? value : value + 'Z'
  }
  return value.replace(' ', 'T') + 'Z'
}

function normalizeEntry(entry: RequestLogEntry): RequestLogEntry {
  return {
    ...entry,
    tenantId: entry.tenantId ?? undefined,
    provider: entry.provider ?? undefined,
    usage: entry.usage ? {
      inputTokens: entry.usage.inputTokens ?? 0,
      outputTokens: entry.usage.outputTokens ?? 0,
      totalTokens: entry.usage.totalTokens ?? 0,
    } : undefined,
  }
}

function toOptionalString(value: string | number | null): string | undefined {
  return value == null ? undefined : String(value)
}

function readPositiveIntEnv(name: string): number | undefined {
  const value = process.env[name]
  if (!value) {
    return undefined
  }

  const parsed = Number.parseInt(value, 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined
}

async function runCli(): Promise<void> {
  const command = (process.argv[2] ?? 'migrate').trim().toLowerCase()

  if (command === 'migrate') {
    const result = await migrateJsonlToSqlite()
    console.log(`Migrated ${result.importedEntries}/${result.scannedEntries} entries from ${result.sourcePath} to ${result.targetPath}.`)
    console.log(`SQLite rows available: ${result.totalRows}`)
    if (result.prunedRows > 0) {
      console.log(`Retention policy deleted ${result.prunedRows} old rows during migration.`)
    }
    return
  }

  if (command === 'prune') {
    const retentionDays = readPositiveIntEnv('MODELBANK_REQUEST_LOG_RETENTION_DAYS')
    if (!retentionDays) {
      throw new Error('Set MODELBANK_REQUEST_LOG_RETENTION_DAYS to use the prune command.')
    }
    const result = await pruneSqliteRequestLogs({ retentionDays })
    console.log(`Pruned ${result.deletedRows} rows older than ${result.cutoffIso}. Remaining rows: ${result.remainingRows}.`)
    return
  }

  if (command === 'export-mysql') {
    const source = (process.env.MODELBANK_REQUEST_LOG_EXPORT_SOURCE ?? 'sqlite').trim().toLowerCase()
    const result = source === 'jsonl' ? await exportJsonlToMysqlSql() : await exportSqliteToMysqlSql()
    console.log(`Exported ${result.exportedEntries}/${result.scannedEntries} entries from ${result.sourcePath} to ${result.targetPath}.`)
    return
  }

  if (command === 'import-mysql') {
    const result = await importMysqlSqlToSqlite()
    console.log(`Imported ${result.importedEntries}/${result.scannedEntries} entries from ${result.sourcePath} into ${result.targetPath}.`)
    return
  }

  throw new Error(`Unsupported log maintenance command: ${command}`)
}

const currentFilePath = fileURLToPath(import.meta.url)
const entryPath = process.argv[1] ? resolve(process.argv[1]) : undefined

if (entryPath && entryPath === currentFilePath) {
  runCli().catch((error) => {
    const message = error instanceof Error ? error.message : String(error)
    console.error(message)
    process.exitCode = 1
  })
}
