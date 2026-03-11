import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export interface RequestLogEntry {
  requestId: string
  tenantId?: string
  endpoint: string
  model: string
  provider?: string
  success: boolean
  stream: boolean
  startedAt: string
  durationMs: number
  usage?: {
    inputTokens?: number
    outputTokens?: number
    totalTokens?: number
  }
  attempts?: string[]
  error?: {
    code?: string
    category?: ErrorCategory
    message: string
  }
}

export type ErrorCategory = 'authentication' | 'rate_limit' | 'timeout' | 'upstream' | 'internal' | 'unknown'

export interface ErrorCategoryStats {
  category: ErrorCategory
  count: number
}

export interface NestedProviderStats {
  provider: string
  count: number
  successCount: number
  failureCount: number
}

export interface UsageStats {
  key: string
  totalRequests: number
  successfulRequests: number
  failedRequests: number
  streamingRequests: number
  averageDurationMs: number
  inputTokens: number
  outputTokens: number
  totalTokens: number
  providers: NestedProviderStats[]
  errorCategories: ErrorCategoryStats[]
}

export interface StatsQuery {
  from?: string
  to?: string
  provider?: string
  tenant?: string
}

export interface ModelUsageStats extends UsageStats {
  model: string
}

export interface DailyModelUsageStats extends UsageStats {
  date: string
  model: string
}

export interface TenantUsageStats extends UsageStats {
  tenantId: string
}

export interface ProviderUsageStats extends Omit<UsageStats, 'providers'> {
  provider: string
}

export interface EndpointUsageStats extends Omit<UsageStats, 'providers'> {
  endpoint: string
}

export interface RequestLogStore {
  append(entry: RequestLogEntry): Promise<void>
  read(query?: StatsQuery): Promise<RequestLogEntry[]>
}

export type RequestLogStoreKind = 'jsonl' | 'sqlite' | 'mysql'

export interface RequestLogStoreOptions {
  jsonlPath?: string
  sqlitePath?: string
  mysqlUrl?: string
}

interface AggregatedUsageRow {
  key: string
  totalRequests: number
  successfulRequests: number
  failedRequests: number
  streamingRequests: number
  averageDurationMs: number
  inputTokens: number
  outputTokens: number
  totalTokens: number
}

interface AggregatedProviderRow {
  key: string
  provider: string
  count: number
  successCount: number
  failureCount: number
}

interface AggregatedErrorRow {
  key: string
  category: ErrorCategory
  count: number
}

export function getRequestLogStoreKind(): RequestLogStoreKind {
  const kind = (process.env.MODELBANK_REQUEST_LOG_STORE ?? 'jsonl').trim().toLowerCase()
  if (kind === 'sqlite' || kind === 'mysql') {
    return kind
  }
  return 'jsonl'
}

export function getSqliteRequestLogSchemaSql(): string {
  return `
    CREATE TABLE IF NOT EXISTS request_logs (
      request_id TEXT PRIMARY KEY,
      tenant_id TEXT,
      endpoint TEXT NOT NULL,
      model TEXT NOT NULL,
      provider TEXT,
      success INTEGER NOT NULL,
      stream INTEGER NOT NULL,
      started_at TEXT NOT NULL,
      duration_ms INTEGER NOT NULL,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      total_tokens INTEGER NOT NULL DEFAULT 0,
      attempts_json TEXT,
      error_code TEXT,
      error_category TEXT,
      error_message TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_request_logs_started_at ON request_logs(started_at);
    CREATE INDEX IF NOT EXISTS idx_request_logs_model ON request_logs(model);
    CREATE INDEX IF NOT EXISTS idx_request_logs_provider ON request_logs(provider);
    CREATE INDEX IF NOT EXISTS idx_request_logs_tenant_id ON request_logs(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_request_logs_endpoint ON request_logs(endpoint);
  `
}

export function getMysqlRequestLogSchemaSql(tableName = 'request_logs'): string {
  return `
CREATE TABLE IF NOT EXISTS \`${tableName}\` (
  \`request_id\` VARCHAR(191) NOT NULL,
  \`tenant_id\` VARCHAR(191) NULL,
  \`endpoint\` VARCHAR(255) NOT NULL,
  \`model\` VARCHAR(191) NOT NULL,
  \`provider\` VARCHAR(191) NULL,
  \`success\` TINYINT(1) NOT NULL,
  \`stream\` TINYINT(1) NOT NULL,
  \`started_at\` DATETIME(3) NOT NULL,
  \`duration_ms\` INT NOT NULL,
  \`input_tokens\` INT NOT NULL DEFAULT 0,
  \`output_tokens\` INT NOT NULL DEFAULT 0,
  \`total_tokens\` INT NOT NULL DEFAULT 0,
  \`attempts_json\` JSON NULL,
  \`error_code\` VARCHAR(191) NULL,
  \`error_category\` VARCHAR(64) NULL,
  \`error_message\` TEXT NULL,
  PRIMARY KEY (\`request_id\`),
  INDEX \`idx_request_logs_started_at\` (\`started_at\`),
  INDEX \`idx_request_logs_model\` (\`model\`),
  INDEX \`idx_request_logs_provider\` (\`provider\`),
  INDEX \`idx_request_logs_tenant_id\` (\`tenant_id\`),
  INDEX \`idx_request_logs_endpoint\` (\`endpoint\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
  `.trim()
}

export class JsonlRequestLogStore implements RequestLogStore {
  constructor(private readonly target = resolve(process.env.MODELBANK_REQUEST_LOG_FILE ?? 'logs/requests.jsonl')) {}

  async append(entry: RequestLogEntry): Promise<void> {
    await mkdir(dirname(this.target), { recursive: true })
    const normalizedEntry = normalizeRequestLogEntry(entry)
    await appendFile(this.target, `${JSON.stringify(normalizedEntry)}\n`, 'utf8')
  }

  async read(query: StatsQuery = {}): Promise<RequestLogEntry[]> {
    let raw = ''
    try {
      raw = await readFile(this.target, 'utf8')
    } catch {
      return []
    }

    const entries: RequestLogEntry[] = []
    for (const line of raw.split(/\r?\n/).filter(Boolean)) {
      try {
        const entry = normalizeRequestLogEntry(JSON.parse(line) as RequestLogEntry)
        if (entry.model && entry.model !== 'unknown' && matchesStatsQuery(entry, query)) {
          entries.push(entry)
        }
      } catch {
        continue
      }
    }

    return entries
  }
}

export class SQLiteRequestLogStore implements RequestLogStore {
  private readonly database: DatabaseSync

  constructor(private readonly target = resolve(process.env.MODELBANK_REQUEST_LOG_DB_FILE ?? 'logs/requests.sqlite')) {
    this.database = new DatabaseSync(this.target)
    this.database.exec(getSqliteRequestLogSchemaSql())
  }

  async append(entry: RequestLogEntry): Promise<void> {
    const normalizedEntry = normalizeRequestLogEntry(entry)
    this.database.prepare(`
      INSERT INTO request_logs (
        request_id,
        tenant_id,
        endpoint,
        model,
        provider,
        success,
        stream,
        started_at,
        duration_ms,
        input_tokens,
        output_tokens,
        total_tokens,
        attempts_json,
        error_code,
        error_category,
        error_message
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(request_id) DO UPDATE SET
        tenant_id = excluded.tenant_id,
        endpoint = excluded.endpoint,
        model = excluded.model,
        provider = excluded.provider,
        success = excluded.success,
        stream = excluded.stream,
        started_at = excluded.started_at,
        duration_ms = excluded.duration_ms,
        input_tokens = excluded.input_tokens,
        output_tokens = excluded.output_tokens,
        total_tokens = excluded.total_tokens,
        attempts_json = excluded.attempts_json,
        error_code = excluded.error_code,
        error_category = excluded.error_category,
        error_message = excluded.error_message
    `).run(
      normalizedEntry.requestId,
      normalizedEntry.tenantId ?? null,
      normalizedEntry.endpoint,
      normalizedEntry.model,
      normalizedEntry.provider ?? null,
      normalizedEntry.success ? 1 : 0,
      normalizedEntry.stream ? 1 : 0,
      normalizedEntry.startedAt,
      normalizedEntry.durationMs,
      normalizedEntry.usage?.inputTokens ?? 0,
      normalizedEntry.usage?.outputTokens ?? 0,
      normalizedEntry.usage?.totalTokens ?? 0,
      normalizedEntry.attempts ? JSON.stringify(normalizedEntry.attempts) : null,
      normalizedEntry.error?.code ?? null,
      normalizedEntry.error?.category ?? null,
      normalizedEntry.error?.message ?? null,
    )
  }

  async read(query: StatsQuery = {}): Promise<RequestLogEntry[]> {
    const filter = buildSqlFilter(query)
    const rows = this.database.prepare(`
      SELECT
        request_id,
        tenant_id,
        endpoint,
        model,
        provider,
        success,
        stream,
        started_at,
        duration_ms,
        input_tokens,
        output_tokens,
        total_tokens,
        attempts_json,
        error_code,
        error_category,
        error_message
      FROM request_logs
      ${filter.whereClause}
      ORDER BY started_at ASC
    `).all(...filter.values) as Array<Record<string, unknown>>

    return rows.map((row) => normalizeRequestLogEntry({
      requestId: String(row.request_id),
      tenantId: row.tenant_id ? String(row.tenant_id) : undefined,
      endpoint: String(row.endpoint),
      model: String(row.model),
      provider: row.provider ? String(row.provider) : undefined,
      success: Number(row.success) === 1,
      stream: Number(row.stream) === 1,
      startedAt: String(row.started_at),
      durationMs: Number(row.duration_ms),
      usage: {
        inputTokens: Number(row.input_tokens ?? 0),
        outputTokens: Number(row.output_tokens ?? 0),
        totalTokens: Number(row.total_tokens ?? 0),
      },
      attempts: parseAttemptsJson(row.attempts_json),
      error: row.error_message ? {
        code: row.error_code ? String(row.error_code) : undefined,
        category: row.error_category ? String(row.error_category) as ErrorCategory : undefined,
        message: String(row.error_message),
      } : undefined,
    }))
  }

  async readModelUsageStats(query: StatsQuery = {}): Promise<ModelUsageStats[]> {
    const items = await this.readUsageStatsByKey('model', 'model', query)
    return items.map((item) => ({ ...item, model: item.key }))
  }

  async readDailyModelUsageStats(query: StatsQuery = {}): Promise<DailyModelUsageStats[]> {
    const items = await this.readUsageStatsByKey(`substr(started_at, 1, 10) || '::' || model`, 'daily_key', query)
    return items
      .map((item) => {
        const [date, model] = item.key.split('::')
        return {
          ...item,
          date,
          model,
        }
      })
      .sort((left, right) => right.date.localeCompare(left.date) || right.totalRequests - left.totalRequests)
  }

  async readTenantUsageStats(query: StatsQuery = {}): Promise<TenantUsageStats[]> {
    const items = await this.readUsageStatsByKey(`COALESCE(tenant_id, 'anonymous')`, 'tenant_key', query)
    return items.map((item) => ({ ...item, tenantId: item.key }))
  }

  async readProviderUsageStats(query: StatsQuery = {}): Promise<ProviderUsageStats[]> {
    const items = await this.readSimpleUsageStatsByKey(`COALESCE(provider, 'unknown')`, 'provider_key', query)
    return items.map((item) => ({ ...item, provider: item.key }))
  }

  async readEndpointUsageStats(query: StatsQuery = {}): Promise<EndpointUsageStats[]> {
    const items = await this.readSimpleUsageStatsByKey('endpoint', 'endpoint_key', query)
    return items.map((item) => ({ ...item, endpoint: item.key }))
  }

  private async readUsageStatsByKey(groupExpression: string, keyAlias: string, query: StatsQuery): Promise<UsageStats[]> {
    const baseRows = this.readAggregatedUsageRows(groupExpression, keyAlias, query)
    const providerRows = this.readProviderRows(groupExpression, keyAlias, query)
    const errorRows = this.readErrorRows(groupExpression, keyAlias, query)
    return mergeUsageStats(baseRows, providerRows, errorRows)
  }

  private async readSimpleUsageStatsByKey(
    groupExpression: string,
    keyAlias: string,
    query: StatsQuery,
  ): Promise<Array<Omit<UsageStats, 'providers'> & { key: string }>> {
    const baseRows = this.readAggregatedUsageRows(groupExpression, keyAlias, query)
    const errorRows = this.readErrorRows(groupExpression, keyAlias, query)
    return mergeSimpleUsageStats(baseRows, errorRows)
  }

  private readAggregatedUsageRows(groupExpression: string, keyAlias: string, query: StatsQuery): AggregatedUsageRow[] {
    const filter = buildSqlFilter(query)
    const rows = this.database.prepare(`
      SELECT
        ${groupExpression} AS ${keyAlias},
        COUNT(*) AS total_requests,
        SUM(CASE WHEN success = 1 THEN 1 ELSE 0 END) AS successful_requests,
        SUM(CASE WHEN success = 0 THEN 1 ELSE 0 END) AS failed_requests,
        SUM(CASE WHEN stream = 1 THEN 1 ELSE 0 END) AS streaming_requests,
        ROUND(AVG(duration_ms)) AS average_duration_ms,
        SUM(input_tokens) AS input_tokens,
        SUM(output_tokens) AS output_tokens,
        SUM(total_tokens) AS total_tokens
      FROM request_logs
      ${filter.whereClause}
      GROUP BY ${groupExpression}
      ORDER BY total_requests DESC, ${groupExpression} ASC
    `).all(...filter.values) as Array<Record<string, unknown>>

    return rows.map((row) => ({
      key: String(row[keyAlias]),
      totalRequests: Number(row.total_requests ?? 0),
      successfulRequests: Number(row.successful_requests ?? 0),
      failedRequests: Number(row.failed_requests ?? 0),
      streamingRequests: Number(row.streaming_requests ?? 0),
      averageDurationMs: Number(row.average_duration_ms ?? 0),
      inputTokens: Number(row.input_tokens ?? 0),
      outputTokens: Number(row.output_tokens ?? 0),
      totalTokens: Number(row.total_tokens ?? 0),
    }))
  }

  private readProviderRows(groupExpression: string, keyAlias: string, query: StatsQuery): AggregatedProviderRow[] {
    const filter = buildSqlFilter(query)
    const rows = this.database.prepare(`
      SELECT
        ${groupExpression} AS ${keyAlias},
        provider,
        COUNT(*) AS count,
        SUM(CASE WHEN success = 1 THEN 1 ELSE 0 END) AS success_count,
        SUM(CASE WHEN success = 0 THEN 1 ELSE 0 END) AS failure_count
      FROM request_logs
      ${filter.whereClause} AND provider IS NOT NULL
      GROUP BY ${groupExpression}, provider
      ORDER BY ${groupExpression} ASC, count DESC, provider ASC
    `).all(...filter.values) as Array<Record<string, unknown>>

    return rows.map((row) => ({
      key: String(row[keyAlias]),
      provider: String(row.provider),
      count: Number(row.count ?? 0),
      successCount: Number(row.success_count ?? 0),
      failureCount: Number(row.failure_count ?? 0),
    }))
  }

  private readErrorRows(groupExpression: string, keyAlias: string, query: StatsQuery): AggregatedErrorRow[] {
    const filter = buildSqlFilter(query)
    const rows = this.database.prepare(`
      SELECT
        ${groupExpression} AS ${keyAlias},
        COALESCE(error_category, 'unknown') AS error_category,
        COUNT(*) AS count
      FROM request_logs
      ${filter.whereClause} AND success = 0
      GROUP BY ${groupExpression}, COALESCE(error_category, 'unknown')
      ORDER BY ${groupExpression} ASC, count DESC, error_category ASC
    `).all(...filter.values) as Array<Record<string, unknown>>

    return rows.map((row) => ({
      key: String(row[keyAlias]),
      category: String(row.error_category) as ErrorCategory,
      count: Number(row.count ?? 0),
    }))
  }
}

export class MySqlRequestLogStore implements RequestLogStore {
  constructor(private readonly target = process.env.MODELBANK_REQUEST_LOG_MYSQL_URL ?? '') {}

  async append(): Promise<void> {
    throw new Error(buildMysqlDriverError(this.target))
  }

  async read(): Promise<RequestLogEntry[]> {
    throw new Error(buildMysqlDriverError(this.target))
  }
}

let injectedRequestLogStore: RequestLogStore | undefined

export function createRequestLogStore(): RequestLogStore {
  return createRequestLogStoreFromOptions({
    jsonlPath: process.env.MODELBANK_REQUEST_LOG_FILE,
    sqlitePath: process.env.MODELBANK_REQUEST_LOG_DB_FILE,
    mysqlUrl: process.env.MODELBANK_REQUEST_LOG_MYSQL_URL,
  })
}

export function createRequestLogStoreFromOptions(options: RequestLogStoreOptions = {}): RequestLogStore {
  const kind = getRequestLogStoreKind()

  if (kind === 'jsonl') {
    return new JsonlRequestLogStore(resolve(options.jsonlPath ?? process.env.MODELBANK_REQUEST_LOG_FILE ?? 'logs/requests.jsonl'))
  }

  if (kind === 'sqlite') {
    return new SQLiteRequestLogStore(resolve(options.sqlitePath ?? process.env.MODELBANK_REQUEST_LOG_DB_FILE ?? 'logs/requests.sqlite'))
  }

  if (kind === 'mysql') {
    return new MySqlRequestLogStore(options.mysqlUrl ?? process.env.MODELBANK_REQUEST_LOG_MYSQL_URL ?? '')
  }

  throw new Error(`Unsupported request log store: ${String(kind)}`)
}

export function getRequestLogStore(): RequestLogStore {
  return injectedRequestLogStore ?? createRequestLogStore()
}

export function setRequestLogStore(store?: RequestLogStore): void {
  injectedRequestLogStore = store
}

export async function appendRequestLog(entry: RequestLogEntry): Promise<void> {
  await getRequestLogStore().append(entry)
}

export async function readModelUsageStats(query: StatsQuery = {}): Promise<ModelUsageStats[]> {
  const store = getRequestLogStore()
  if (store instanceof SQLiteRequestLogStore) {
    return store.readModelUsageStats(query)
  }

  const entries = await store.read(query)
  return aggregateUsageStats(entries, (entry) => entry.model)
    .map((item) => ({ ...item, model: item.key }))
}

export async function readDailyModelUsageStats(query: StatsQuery = {}): Promise<DailyModelUsageStats[]> {
  const store = getRequestLogStore()
  if (store instanceof SQLiteRequestLogStore) {
    return store.readDailyModelUsageStats(query)
  }

  const entries = await store.read(query)
  return aggregateUsageStats(entries, (entry) => `${entry.startedAt.slice(0, 10)}::${entry.model}`)
    .map((item) => {
      const [date, model] = item.key.split('::')
      return {
        ...item,
        date,
        model,
      }
    })
    .sort((left, right) => right.date.localeCompare(left.date) || right.totalRequests - left.totalRequests)
}

export async function readTenantUsageStats(query: StatsQuery = {}): Promise<TenantUsageStats[]> {
  const store = getRequestLogStore()
  if (store instanceof SQLiteRequestLogStore) {
    return store.readTenantUsageStats(query)
  }

  const entries = await store.read(query)
  return aggregateUsageStats(entries, (entry) => entry.tenantId ?? 'anonymous')
    .map((item) => ({ ...item, tenantId: item.key }))
}

export async function readProviderUsageStats(query: StatsQuery = {}): Promise<ProviderUsageStats[]> {
  const store = getRequestLogStore()
  if (store instanceof SQLiteRequestLogStore) {
    return store.readProviderUsageStats(query)
  }

  const entries = await store.read(query)
  return aggregateSimpleUsageStats(entries, (entry) => entry.provider ?? 'unknown')
    .map((item) => ({ ...item, provider: item.key }))
}

export async function readEndpointUsageStats(query: StatsQuery = {}): Promise<EndpointUsageStats[]> {
  const store = getRequestLogStore()
  if (store instanceof SQLiteRequestLogStore) {
    return store.readEndpointUsageStats(query)
  }

  const entries = await store.read(query)
  return aggregateSimpleUsageStats(entries, (entry) => entry.endpoint)
    .map((item) => ({ ...item, endpoint: item.key }))
}

function aggregateUsageStats(
  entries: RequestLogEntry[],
  getKey: (entry: RequestLogEntry) => string,
): UsageStats[] {
  const stats = new Map<string, {
    key: string
    totalRequests: number
    successfulRequests: number
    failedRequests: number
    streamingRequests: number
    durationMs: number
    inputTokens: number
    outputTokens: number
    totalTokens: number
    providers: Map<string, NestedProviderStats>
    errorCategories: Map<ErrorCategory, number>
  }>()

  for (const entry of entries) {
    const key = getKey(entry)
    const current = stats.get(key) ?? {
      key,
      totalRequests: 0,
      successfulRequests: 0,
      failedRequests: 0,
      streamingRequests: 0,
      durationMs: 0,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      providers: new Map<string, NestedProviderStats>(),
      errorCategories: new Map<ErrorCategory, number>(),
    }

    applyCommonStats(current, entry)

    if (entry.provider) {
      const providerStats = current.providers.get(entry.provider) ?? {
        provider: entry.provider,
        count: 0,
        successCount: 0,
        failureCount: 0,
      }
      providerStats.count += 1
      providerStats.successCount += entry.success ? 1 : 0
      providerStats.failureCount += entry.success ? 0 : 1
      current.providers.set(entry.provider, providerStats)
    }

    if (!entry.success) {
      const category = getErrorCategory(entry)
      current.errorCategories.set(category, (current.errorCategories.get(category) ?? 0) + 1)
    }

    stats.set(key, current)
  }

  return [...stats.values()]
    .map((item) => ({
      key: item.key,
      totalRequests: item.totalRequests,
      successfulRequests: item.successfulRequests,
      failedRequests: item.failedRequests,
      streamingRequests: item.streamingRequests,
      averageDurationMs: item.totalRequests > 0 ? Math.round(item.durationMs / item.totalRequests) : 0,
      inputTokens: item.inputTokens,
      outputTokens: item.outputTokens,
      totalTokens: item.totalTokens,
      providers: [...item.providers.values()].sort((left, right) => right.count - left.count),
      errorCategories: [...item.errorCategories.entries()]
        .map(([category, count]) => ({ category, count }))
        .sort((left, right) => right.count - left.count),
    }))
    .sort((left, right) => right.totalRequests - left.totalRequests)
}

function aggregateSimpleUsageStats(
  entries: RequestLogEntry[],
  getKey: (entry: RequestLogEntry) => string,
): Array<Omit<UsageStats, 'providers'> & { key: string }> {
  const stats = new Map<string, {
    key: string
    totalRequests: number
    successfulRequests: number
    failedRequests: number
    streamingRequests: number
    durationMs: number
    inputTokens: number
    outputTokens: number
    totalTokens: number
    errorCategories: Map<ErrorCategory, number>
  }>()

  for (const entry of entries) {
    const key = getKey(entry)
    const current = stats.get(key) ?? {
      key,
      totalRequests: 0,
      successfulRequests: 0,
      failedRequests: 0,
      streamingRequests: 0,
      durationMs: 0,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      errorCategories: new Map<ErrorCategory, number>(),
    }

    applyCommonStats(current, entry)
    if (!entry.success) {
      const category = getErrorCategory(entry)
      current.errorCategories.set(category, (current.errorCategories.get(category) ?? 0) + 1)
    }
    stats.set(key, current)
  }

  return [...stats.values()]
    .map((item) => ({
      key: item.key,
      totalRequests: item.totalRequests,
      successfulRequests: item.successfulRequests,
      failedRequests: item.failedRequests,
      streamingRequests: item.streamingRequests,
      averageDurationMs: item.totalRequests > 0 ? Math.round(item.durationMs / item.totalRequests) : 0,
      inputTokens: item.inputTokens,
      outputTokens: item.outputTokens,
      totalTokens: item.totalTokens,
      errorCategories: [...item.errorCategories.entries()]
        .map(([category, count]) => ({ category, count }))
        .sort((left, right) => right.count - left.count),
    }))
    .sort((left, right) => right.totalRequests - left.totalRequests)
}

function mergeUsageStats(
  baseRows: AggregatedUsageRow[],
  providerRows: AggregatedProviderRow[],
  errorRows: AggregatedErrorRow[],
): UsageStats[] {
  const providerMap = new Map<string, NestedProviderStats[]>()
  for (const row of providerRows) {
    const items = providerMap.get(row.key) ?? []
    items.push({
      provider: row.provider,
      count: row.count,
      successCount: row.successCount,
      failureCount: row.failureCount,
    })
    providerMap.set(row.key, items)
  }

  const errorMap = new Map<string, ErrorCategoryStats[]>()
  for (const row of errorRows) {
    const items = errorMap.get(row.key) ?? []
    items.push({ category: row.category, count: row.count })
    errorMap.set(row.key, items)
  }

  return baseRows.map((row) => ({
    key: row.key,
    totalRequests: row.totalRequests,
    successfulRequests: row.successfulRequests,
    failedRequests: row.failedRequests,
    streamingRequests: row.streamingRequests,
    averageDurationMs: row.averageDurationMs,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    totalTokens: row.totalTokens,
    providers: (providerMap.get(row.key) ?? []).sort((left, right) => right.count - left.count),
    errorCategories: (errorMap.get(row.key) ?? []).sort((left, right) => right.count - left.count),
  }))
}

function mergeSimpleUsageStats(
  baseRows: AggregatedUsageRow[],
  errorRows: AggregatedErrorRow[],
): Array<Omit<UsageStats, 'providers'> & { key: string }> {
  const errorMap = new Map<string, ErrorCategoryStats[]>()
  for (const row of errorRows) {
    const items = errorMap.get(row.key) ?? []
    items.push({ category: row.category, count: row.count })
    errorMap.set(row.key, items)
  }

  return baseRows.map((row) => ({
    key: row.key,
    totalRequests: row.totalRequests,
    successfulRequests: row.successfulRequests,
    failedRequests: row.failedRequests,
    streamingRequests: row.streamingRequests,
    averageDurationMs: row.averageDurationMs,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    totalTokens: row.totalTokens,
    errorCategories: (errorMap.get(row.key) ?? []).sort((left, right) => right.count - left.count),
  }))
}

function buildSqlFilter(query: StatsQuery): { whereClause: string; values: string[] } {
  const clauses = ['model IS NOT NULL', "model != 'unknown'"]
  const values: string[] = []

  if (query.from) {
    clauses.push('started_at >= ?')
    values.push(query.from)
  }
  if (query.to) {
    clauses.push('started_at <= ?')
    values.push(query.to)
  }
  if (query.provider) {
    clauses.push("COALESCE(provider, 'unknown') = ?")
    values.push(query.provider)
  }
  if (query.tenant) {
    clauses.push("COALESCE(tenant_id, 'anonymous') = ?")
    values.push(query.tenant)
  }

  return {
    whereClause: `WHERE ${clauses.join(' AND ')}`,
    values,
  }
}

function applyCommonStats(
  current: {
    totalRequests: number
    successfulRequests: number
    failedRequests: number
    streamingRequests: number
    durationMs: number
    inputTokens: number
    outputTokens: number
    totalTokens: number
  },
  entry: RequestLogEntry,
) {
  current.totalRequests += 1
  current.durationMs += entry.durationMs
  current.streamingRequests += entry.stream ? 1 : 0
  current.successfulRequests += entry.success ? 1 : 0
  current.failedRequests += entry.success ? 0 : 1
  current.inputTokens += entry.usage?.inputTokens ?? 0
  current.outputTokens += entry.usage?.outputTokens ?? 0
  current.totalTokens += entry.usage?.totalTokens ?? 0
}

function normalizeRequestLogEntry(entry: RequestLogEntry): RequestLogEntry {
  if (!entry.error) {
    return entry
  }

  return {
    ...entry,
    error: {
      ...entry.error,
      category: entry.error.category ?? classifyErrorCategory(entry.error.code, entry.error.message),
    },
  }
}

function matchesStatsQuery(entry: RequestLogEntry, query: StatsQuery): boolean {
  if (query.from) {
    const from = Date.parse(query.from)
    if (Number.isNaN(from)) {
      return false
    }
    if (Date.parse(entry.startedAt) < from) {
      return false
    }
  }

  if (query.to) {
    const to = Date.parse(query.to)
    if (Number.isNaN(to)) {
      return false
    }
    if (Date.parse(entry.startedAt) > to) {
      return false
    }
  }

  if (query.provider) {
    const provider = entry.provider ?? 'unknown'
    if (provider !== query.provider) {
      return false
    }
  }

  if (query.tenant) {
    const tenantId = entry.tenantId ?? 'anonymous'
    if (tenantId !== query.tenant) {
      return false
    }
  }

  return true
}

function getErrorCategory(entry: RequestLogEntry): ErrorCategory {
  return entry.error?.category ?? classifyErrorCategory(entry.error?.code, entry.error?.message)
}

export function classifyErrorCategory(code?: string, message?: string): ErrorCategory {
  const normalized = `${code ?? ''} ${message ?? ''}`.toLowerCase()

  if (normalized.includes('auth') || normalized.includes('api key') || normalized.includes('unauthorized') || normalized.includes('forbidden')) {
    return 'authentication'
  }
  if (normalized.includes('rate') || normalized.includes('quota') || normalized.includes('429')) {
    return 'rate_limit'
  }
  if (normalized.includes('timeout') || normalized.includes('timed out')) {
    return 'timeout'
  }
  if (normalized.includes('provider') || normalized.includes('upstream') || normalized.includes('502') || normalized.includes('503') || normalized.includes('504')) {
    return 'upstream'
  }
  if (normalized.trim().length === 0) {
    return 'unknown'
  }
  return 'internal'
}

function parseAttemptsJson(value: unknown): string[] | undefined {
  if (typeof value !== 'string' || value.length === 0) {
    return undefined
  }

  try {
    const parsed = JSON.parse(value) as unknown
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : undefined
  } catch {
    return undefined
  }
}

function buildMysqlDriverError(target: string): string {
  const suffix = target ? ` (${target})` : ''
  return `MySQL request log store is configured${suffix}, but runtime MySQL access is not bundled yet. Use the migration/export tools to generate MySQL schema and data, or keep MODELBANK_REQUEST_LOG_STORE=sqlite for live stats.`
}
