import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createPool, type Pool, type ResultSetHeader, type RowDataPacket } from 'mysql2/promise'

export interface RequestLogEntry {
  requestId: string
  tenantId?: string
  userId?: string
  username?: string
  apiKeyId?: string
  apiKeyLabel?: string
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
  route?: {
    selectionMode?: string
    strategy?: string
    reasons?: string[]
  }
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
  userId?: string
  apiKeyId?: string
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

export interface ObservabilityErrorStat {
  fingerprint: string
  errorCode?: string
  errorCategory: ErrorCategory
  message: string
  endpoint: string
  model: string
  provider?: string
  count: number
  lastSeenAt: string
  averageDurationMs: number
  routeSelectionModes: string[]
  tenants: string[]
}

export interface SlowRequestStat {
  requestId: string
  startedAt: string
  durationMs: number
  endpoint: string
  model: string
  provider?: string
  tenantId?: string
  username?: string
  apiKeyLabel?: string
  success: boolean
  stream: boolean
  errorCode?: string
  errorCategory?: ErrorCategory
  routeSelectionMode?: string
  routeStrategy?: string
  routeReasons: string[]
  attempts: string[]
}

export interface ProviderSlaStat {
  provider: string
  totalRequests: number
  successfulRequests: number
  failedRequests: number
  successRate: number
  averageDurationMs: number
  p95DurationMs: number
  slowRequestCount: number
  uptimeStatus: 'healthy' | 'degraded' | 'critical'
  models: string[]
  errorCategories: ErrorCategoryStats[]
}

export interface RouteAuditStat {
  requestId: string
  startedAt: string
  endpoint: string
  model: string
  provider?: string
  tenantId?: string
  username?: string
  success: boolean
  durationMs: number
  routeSelectionMode?: string
  routeStrategy?: string
  routeReasons: string[]
  attempts: string[]
  errorCode?: string
  errorCategory?: ErrorCategory
}

export interface ObservabilityAlert {
  id: string
  severity: 'warn' | 'critical'
  category: 'error_rate' | 'slow_requests' | 'provider_sla' | 'route_failover'
  title: string
  message: string
  provider?: string
  value: number
  threshold: number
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
  mysqlTable?: string
}

export interface RequestLogAggregateStore extends RequestLogStore {
  readModelUsageStats(query?: StatsQuery): Promise<ModelUsageStats[]>
  readDailyModelUsageStats(query?: StatsQuery): Promise<DailyModelUsageStats[]>
  readTenantUsageStats(query?: StatsQuery): Promise<TenantUsageStats[]>
  readProviderUsageStats(query?: StatsQuery): Promise<ProviderUsageStats[]>
  readEndpointUsageStats(query?: StatsQuery): Promise<EndpointUsageStats[]>
  readUsageSummary(query?: StatsQuery): Promise<UsageStats>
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

type SqlParameterValue = string | number | null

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
      user_id TEXT,
      username TEXT,
      api_key_id TEXT,
      api_key_label TEXT,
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
      route_selection_mode TEXT,
      route_strategy TEXT,
      route_reasons_json TEXT,
      error_code TEXT,
      error_category TEXT,
      error_message TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_request_logs_started_at ON request_logs(started_at);
    CREATE INDEX IF NOT EXISTS idx_request_logs_model ON request_logs(model);
    CREATE INDEX IF NOT EXISTS idx_request_logs_provider ON request_logs(provider);
    CREATE INDEX IF NOT EXISTS idx_request_logs_tenant_id ON request_logs(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_request_logs_user_id ON request_logs(user_id);
    CREATE INDEX IF NOT EXISTS idx_request_logs_api_key_id ON request_logs(api_key_id);
    CREATE INDEX IF NOT EXISTS idx_request_logs_endpoint ON request_logs(endpoint);
  `
}

export function getMysqlRequestLogSchemaSql(tableName = 'request_logs'): string {
  return `
CREATE TABLE IF NOT EXISTS \`${tableName}\` (
  \`request_id\` VARCHAR(191) NOT NULL,
  \`tenant_id\` VARCHAR(191) NULL,
  \`user_id\` VARCHAR(191) NULL,
  \`username\` VARCHAR(191) NULL,
  \`api_key_id\` VARCHAR(191) NULL,
  \`api_key_label\` VARCHAR(191) NULL,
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
  \`route_selection_mode\` VARCHAR(64) NULL,
  \`route_strategy\` VARCHAR(191) NULL,
  \`route_reasons_json\` JSON NULL,
  \`error_code\` VARCHAR(191) NULL,
  \`error_category\` VARCHAR(64) NULL,
  \`error_message\` TEXT NULL,
  PRIMARY KEY (\`request_id\`),
  INDEX \`idx_request_logs_started_at\` (\`started_at\`),
  INDEX \`idx_request_logs_model\` (\`model\`),
  INDEX \`idx_request_logs_provider\` (\`provider\`),
  INDEX \`idx_request_logs_tenant_id\` (\`tenant_id\`),
  INDEX \`idx_request_logs_user_id\` (\`user_id\`),
  INDEX \`idx_request_logs_api_key_id\` (\`api_key_id\`),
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

export class SQLiteRequestLogStore implements RequestLogAggregateStore {
  private readonly database: DatabaseSync

  constructor(private readonly target = resolve(process.env.MODELBANK_REQUEST_LOG_DB_FILE ?? 'logs/requests.sqlite')) {
    this.database = new DatabaseSync(this.target)
    this.database.exec(getSqliteRequestLogSchemaSql())
    ensureSqliteRequestLogColumns(this.database)
  }

  async append(entry: RequestLogEntry): Promise<void> {
    const normalizedEntry = normalizeRequestLogEntry(entry)
    this.database.prepare(`
      INSERT INTO request_logs (
        request_id,
        tenant_id,
        user_id,
        username,
        api_key_id,
        api_key_label,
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
        route_selection_mode,
        route_strategy,
        route_reasons_json,
        error_code,
        error_category,
        error_message
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(request_id) DO UPDATE SET
        tenant_id = excluded.tenant_id,
        user_id = excluded.user_id,
        username = excluded.username,
        api_key_id = excluded.api_key_id,
        api_key_label = excluded.api_key_label,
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
        route_selection_mode = excluded.route_selection_mode,
        route_strategy = excluded.route_strategy,
        route_reasons_json = excluded.route_reasons_json,
        error_code = excluded.error_code,
        error_category = excluded.error_category,
        error_message = excluded.error_message
    `).run(
      normalizedEntry.requestId,
      normalizedEntry.tenantId ?? null,
      normalizedEntry.userId ?? null,
      normalizedEntry.username ?? null,
      normalizedEntry.apiKeyId ?? null,
      normalizedEntry.apiKeyLabel ?? null,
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
      normalizedEntry.route?.selectionMode ?? null,
      normalizedEntry.route?.strategy ?? null,
      normalizedEntry.route?.reasons ? JSON.stringify(normalizedEntry.route.reasons) : null,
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
        user_id,
        username,
        api_key_id,
        api_key_label,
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
        route_selection_mode,
        route_strategy,
        route_reasons_json,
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
      userId: row.user_id ? String(row.user_id) : undefined,
      username: row.username ? String(row.username) : undefined,
      apiKeyId: row.api_key_id ? String(row.api_key_id) : undefined,
      apiKeyLabel: row.api_key_label ? String(row.api_key_label) : undefined,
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
      route: row.route_selection_mode || row.route_strategy || row.route_reasons_json ? {
        selectionMode: row.route_selection_mode ? String(row.route_selection_mode) : undefined,
        strategy: row.route_strategy ? String(row.route_strategy) : undefined,
        reasons: parseStringArrayJson(row.route_reasons_json),
      } : undefined,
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

  async readUsageSummary(query: StatsQuery = {}): Promise<UsageStats> {
    return (await this.readUsageStatsByKey("'summary'", 'summary_key', query))[0] ?? createEmptyUsageSummary()
  }

  private readUsageStatsByKey(groupExpression: string, keyAlias: string, query: StatsQuery): Promise<UsageStats[]> {
    const baseRows = this.readAggregatedUsageRows(groupExpression, keyAlias, query)
    const providerRows = this.readProviderRows(groupExpression, keyAlias, query)
    const errorRows = this.readErrorRows(groupExpression, keyAlias, query)
    return Promise.resolve(mergeUsageStats(baseRows, providerRows, errorRows))
  }

  private readSimpleUsageStatsByKey(
    groupExpression: string,
    keyAlias: string,
    query: StatsQuery,
  ): Promise<Array<Omit<UsageStats, 'providers'> & { key: string }>> {
    const baseRows = this.readAggregatedUsageRows(groupExpression, keyAlias, query)
    const errorRows = this.readErrorRows(groupExpression, keyAlias, query)
    return Promise.resolve(mergeSimpleUsageStats(baseRows, errorRows))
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

export interface SqlRequestLogDialect {
  sanitizeTableName(value: string): string
  quoteIdentifier(value: string): string
  buildSchemaSql(tableName: string): string
  buildUpsertSql(tableName: string): string
  buildDailyModelKeyExpression(): string
  serializeStartedAt(value: string): string
  parseStartedAt(value: string): string
  buildFilter(query: StatsQuery): { whereClause: string; values: string[] }
}

export abstract class SqlRequestLogStoreBase implements RequestLogAggregateStore {
  private ready?: Promise<void>
  protected readonly tableName: string

  constructor(
    protected readonly target: string,
    tableName: string,
    protected readonly dialect: SqlRequestLogDialect,
  ) {
    this.tableName = this.dialect.sanitizeTableName(tableName)
  }

  async append(entry: RequestLogEntry): Promise<void> {
    await this.ensureReady()
    const normalizedEntry = normalizeRequestLogEntry(entry)
    await this.executeCommand(this.dialect.buildUpsertSql(this.tableName), [
      normalizedEntry.requestId,
      normalizedEntry.tenantId ?? null,
      normalizedEntry.userId ?? null,
      normalizedEntry.username ?? null,
      normalizedEntry.apiKeyId ?? null,
      normalizedEntry.apiKeyLabel ?? null,
      normalizedEntry.endpoint,
      normalizedEntry.model,
      normalizedEntry.provider ?? null,
      normalizedEntry.success ? 1 : 0,
      normalizedEntry.stream ? 1 : 0,
      this.dialect.serializeStartedAt(normalizedEntry.startedAt),
      normalizedEntry.durationMs,
      normalizedEntry.usage?.inputTokens ?? 0,
      normalizedEntry.usage?.outputTokens ?? 0,
      normalizedEntry.usage?.totalTokens ?? 0,
      normalizedEntry.attempts ? JSON.stringify(normalizedEntry.attempts) : null,
      normalizedEntry.route?.selectionMode ?? null,
      normalizedEntry.route?.strategy ?? null,
      normalizedEntry.route?.reasons ? JSON.stringify(normalizedEntry.route.reasons) : null,
      normalizedEntry.error?.code ?? null,
      normalizedEntry.error?.category ?? null,
      normalizedEntry.error?.message ?? null,
    ])
  }

  async read(query: StatsQuery = {}): Promise<RequestLogEntry[]> {
    await this.ensureReady()
    const filter = this.dialect.buildFilter(query)
    const rows = await this.executeRows(`
      SELECT
        request_id,
        tenant_id,
        user_id,
        username,
        api_key_id,
        api_key_label,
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
        route_selection_mode,
        route_strategy,
        route_reasons_json,
        error_code,
        error_category,
        error_message
      FROM ${this.tableReference}
      ${filter.whereClause}
      ORDER BY started_at ASC
    `, filter.values)

    return rows.map((row) => mapSqlRowToRequestLogEntry(row, (value) => this.dialect.parseStartedAt(value)))
  }

  async readModelUsageStats(query: StatsQuery = {}): Promise<ModelUsageStats[]> {
    const items = await this.readUsageStatsByKey('model', 'model_key', query)
    return items.map((item) => ({ ...item, model: item.key }))
  }

  async readDailyModelUsageStats(query: StatsQuery = {}): Promise<DailyModelUsageStats[]> {
    const items = await this.readUsageStatsByKey(this.dialect.buildDailyModelKeyExpression(), 'daily_key', query)
    return items
      .map((item) => {
        const [date, model] = item.key.split('::')
        return { ...item, date, model }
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

  async readUsageSummary(query: StatsQuery = {}): Promise<UsageStats> {
    return (await this.readUsageStatsByKey("'summary'", 'summary_key', query))[0] ?? createEmptyUsageSummary()
  }

  protected get tableReference(): string {
    return this.dialect.quoteIdentifier(this.tableName)
  }

  protected abstract initialize(): Promise<void>
  protected abstract executeRows(sql: string, values: readonly SqlParameterValue[]): Promise<Array<Record<string, unknown>>>
  protected abstract executeCommand(sql: string, values: readonly SqlParameterValue[]): Promise<void>

  private async ensureReady(): Promise<void> {
    if (!this.ready) {
      this.ready = this.initialize()
    }
    await this.ready
  }

  private async readUsageStatsByKey(groupExpression: string, keyAlias: string, query: StatsQuery): Promise<UsageStats[]> {
    const baseRows = await this.readAggregatedUsageRows(groupExpression, keyAlias, query)
    const providerRows = await this.readProviderRows(groupExpression, keyAlias, query)
    const errorRows = await this.readErrorRows(groupExpression, keyAlias, query)
    return mergeUsageStats(baseRows, providerRows, errorRows)
  }

  private async readSimpleUsageStatsByKey(groupExpression: string, keyAlias: string, query: StatsQuery): Promise<Array<Omit<UsageStats, 'providers'> & { key: string }>> {
    const baseRows = await this.readAggregatedUsageRows(groupExpression, keyAlias, query)
    const errorRows = await this.readErrorRows(groupExpression, keyAlias, query)
    return mergeSimpleUsageStats(baseRows, errorRows)
  }

  private async readAggregatedUsageRows(groupExpression: string, keyAlias: string, query: StatsQuery): Promise<AggregatedUsageRow[]> {
    const filter = this.dialect.buildFilter(query)
    const rows = await this.executeRows(`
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
      FROM ${this.tableReference}
      ${filter.whereClause}
      GROUP BY ${groupExpression}
      ORDER BY total_requests DESC, ${groupExpression} ASC
    `, filter.values)
    return mapAggregatedUsageRows(rows, keyAlias)
  }

  private async readProviderRows(groupExpression: string, keyAlias: string, query: StatsQuery): Promise<AggregatedProviderRow[]> {
    const filter = this.dialect.buildFilter(query)
    const rows = await this.executeRows(`
      SELECT
        ${groupExpression} AS ${keyAlias},
        provider,
        COUNT(*) AS count,
        SUM(CASE WHEN success = 1 THEN 1 ELSE 0 END) AS success_count,
        SUM(CASE WHEN success = 0 THEN 1 ELSE 0 END) AS failure_count
      FROM ${this.tableReference}
      ${filter.whereClause} AND provider IS NOT NULL
      GROUP BY ${groupExpression}, provider
      ORDER BY ${groupExpression} ASC, count DESC, provider ASC
    `, filter.values)

    return rows.map((row) => ({
      key: String(row[keyAlias]),
      provider: String(row.provider),
      count: Number(row.count ?? 0),
      successCount: Number(row.success_count ?? 0),
      failureCount: Number(row.failure_count ?? 0),
    }))
  }

  private async readErrorRows(groupExpression: string, keyAlias: string, query: StatsQuery): Promise<AggregatedErrorRow[]> {
    const filter = this.dialect.buildFilter(query)
    const rows = await this.executeRows(`
      SELECT
        ${groupExpression} AS ${keyAlias},
        COALESCE(error_category, 'unknown') AS error_category,
        COUNT(*) AS count
      FROM ${this.tableReference}
      ${filter.whereClause} AND success = 0
      GROUP BY ${groupExpression}, COALESCE(error_category, 'unknown')
      ORDER BY ${groupExpression} ASC, count DESC, error_category ASC
    `, filter.values)

    return rows.map((row) => ({
      key: String(row[keyAlias]),
      category: String(row.error_category) as ErrorCategory,
      count: Number(row.count ?? 0),
    }))
  }
}

const mysqlRequestLogDialect: SqlRequestLogDialect = {
  sanitizeTableName: sanitizeMysqlTableName,
  quoteIdentifier: quoteMysqlIdentifier,
  buildSchemaSql: (tableName) => getMysqlRequestLogSchemaSql(tableName),
  buildUpsertSql: (tableName) => `
      INSERT INTO ${quoteMysqlIdentifier(tableName)} (
        request_id,
        tenant_id,
        user_id,
        username,
        api_key_id,
        api_key_label,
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
        route_selection_mode,
        route_strategy,
        route_reasons_json,
        error_code,
        error_category,
        error_message
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE
        tenant_id = VALUES(tenant_id),
        user_id = VALUES(user_id),
        username = VALUES(username),
        api_key_id = VALUES(api_key_id),
        api_key_label = VALUES(api_key_label),
        endpoint = VALUES(endpoint),
        model = VALUES(model),
        provider = VALUES(provider),
        success = VALUES(success),
        stream = VALUES(stream),
        started_at = VALUES(started_at),
        duration_ms = VALUES(duration_ms),
        input_tokens = VALUES(input_tokens),
        output_tokens = VALUES(output_tokens),
        total_tokens = VALUES(total_tokens),
        attempts_json = VALUES(attempts_json),
        route_selection_mode = VALUES(route_selection_mode),
        route_strategy = VALUES(route_strategy),
        route_reasons_json = VALUES(route_reasons_json),
        error_code = VALUES(error_code),
        error_category = VALUES(error_category),
        error_message = VALUES(error_message)
    `,
  buildDailyModelKeyExpression: () => `CONCAT(DATE_FORMAT(started_at, '%Y-%m-%d'), '::', model)`,
  serializeStartedAt: toMysqlDateTime,
  parseStartedAt: fromMysqlDateTime,
  buildFilter: (query) => buildParameterizedSqlFilter(query, () => '?'),
}

type MySqlQueryExecutor = Pick<Pool, 'execute'>

export class MySqlRequestLogStore extends SqlRequestLogStoreBase {
  private pool?: Pool

  constructor(
    target = process.env.MODELBANK_REQUEST_LOG_MYSQL_URL ?? '',
    tableName = process.env.MODELBANK_REQUEST_LOG_MYSQL_TABLE ?? 'request_logs',
    private readonly injectedPool?: MySqlQueryExecutor,
  ) {
    super(target, tableName, mysqlRequestLogDialect)
  }

  protected async initialize(): Promise<void> {
    const executor = await this.getExecutor()
    await executor.execute(this.dialect.buildSchemaSql(this.tableName))
  }

  protected async executeRows(sql: string, values: readonly SqlParameterValue[]): Promise<Array<Record<string, unknown>>> {
    const executor = await this.getExecutor()
    const [rows] = await executor.execute<RowDataPacket[]>(sql, [...values])
    return rows as Array<Record<string, unknown>>
  }

  protected async executeCommand(sql: string, values: readonly SqlParameterValue[]): Promise<void> {
    const executor = await this.getExecutor()
    await executor.execute<ResultSetHeader>(sql, [...values])
  }

  private async getExecutor(): Promise<MySqlQueryExecutor> {
    if (this.injectedPool) {
      return this.injectedPool
    }

    if (!this.target.trim()) {
      throw new Error(buildMysqlDriverError(this.target))
    }

    if (!this.pool) {
      this.pool = createPool({ uri: this.target, waitForConnections: true, connectionLimit: 10, maxIdle: 10, idleTimeout: 60000, queueLimit: 0, timezone: 'Z', dateStrings: true })
    }

    return this.pool
  }
}
let injectedRequestLogStore: RequestLogStore | undefined

export function createRequestLogStore(): RequestLogStore {
  return createRequestLogStoreFromOptions({
    jsonlPath: process.env.MODELBANK_REQUEST_LOG_FILE,
    sqlitePath: process.env.MODELBANK_REQUEST_LOG_DB_FILE,
    mysqlUrl: process.env.MODELBANK_REQUEST_LOG_MYSQL_URL,
    mysqlTable: process.env.MODELBANK_REQUEST_LOG_MYSQL_TABLE,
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
    return new MySqlRequestLogStore(options.mysqlUrl ?? process.env.MODELBANK_REQUEST_LOG_MYSQL_URL ?? '', options.mysqlTable ?? process.env.MODELBANK_REQUEST_LOG_MYSQL_TABLE ?? 'request_logs')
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
  if (supportsAggregateStats(store)) {
    return store.readModelUsageStats(query)
  }

  const entries = await store.read(query)
  return aggregateUsageStats(entries, (entry) => entry.model)
    .map((item) => ({ ...item, model: item.key }))
}

export async function readDailyModelUsageStats(query: StatsQuery = {}): Promise<DailyModelUsageStats[]> {
  const store = getRequestLogStore()
  if (supportsAggregateStats(store)) {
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
  if (supportsAggregateStats(store)) {
    return store.readTenantUsageStats(query)
  }

  const entries = await store.read(query)
  return aggregateUsageStats(entries, (entry) => entry.tenantId ?? 'anonymous')
    .map((item) => ({ ...item, tenantId: item.key }))
}

export async function readProviderUsageStats(query: StatsQuery = {}): Promise<ProviderUsageStats[]> {
  const store = getRequestLogStore()
  if (supportsAggregateStats(store)) {
    return store.readProviderUsageStats(query)
  }

  const entries = await store.read(query)
  return aggregateSimpleUsageStats(entries, (entry) => entry.provider ?? 'unknown')
    .map((item) => ({ ...item, provider: item.key }))
}

export async function readEndpointUsageStats(query: StatsQuery = {}): Promise<EndpointUsageStats[]> {
  const store = getRequestLogStore()
  if (supportsAggregateStats(store)) {
    return store.readEndpointUsageStats(query)
  }

  const entries = await store.read(query)
  return aggregateSimpleUsageStats(entries, (entry) => entry.endpoint)
    .map((item) => ({ ...item, endpoint: item.key }))
}

export async function readUsageSummary(query: StatsQuery = {}): Promise<UsageStats> {
  const store = getRequestLogStore()
  if (supportsAggregateStats(store)) {
    return store.readUsageSummary(query)
  }

  const entries = await store.read(query)
  return aggregateUsageStats(entries, () => 'summary')[0] ?? createEmptyUsageSummary()
}

export async function readErrorTracking(query: StatsQuery = {}, options: { limit?: number } = {}): Promise<ObservabilityErrorStat[]> {
  const entries = (await getRequestLogStore().read(query)).filter((entry) => !entry.success && entry.error?.message)
  const groups = new Map<string, {
    fingerprint: string
    errorCode?: string
    errorCategory: ErrorCategory
    message: string
    endpoint: string
    model: string
    provider?: string
    count: number
    lastSeenAt: string
    durationMs: number
    routeSelectionModes: Set<string>
    tenants: Set<string>
  }>()

  for (const entry of entries) {
    const errorCategory = getErrorCategory(entry)
    const message = entry.error?.message ?? 'Unknown error'
    const fingerprint = [errorCategory, entry.error?.code ?? 'unknown', message, entry.endpoint, entry.model, entry.provider ?? 'unknown'].join('::')
    const current = groups.get(fingerprint) ?? {
      fingerprint,
      errorCode: entry.error?.code,
      errorCategory,
      message,
      endpoint: entry.endpoint,
      model: entry.model,
      provider: entry.provider,
      count: 0,
      lastSeenAt: entry.startedAt,
      durationMs: 0,
      routeSelectionModes: new Set<string>(),
      tenants: new Set<string>(),
    }
    current.count += 1
    current.durationMs += entry.durationMs
    if (Date.parse(entry.startedAt) >= Date.parse(current.lastSeenAt)) {
      current.lastSeenAt = entry.startedAt
    }
    if (entry.route?.selectionMode) {
      current.routeSelectionModes.add(entry.route.selectionMode)
    }
    current.tenants.add(entry.tenantId ?? 'anonymous')
    groups.set(fingerprint, current)
  }

  return [...groups.values()]
    .map((item) => ({
      fingerprint: item.fingerprint,
      errorCode: item.errorCode,
      errorCategory: item.errorCategory,
      message: item.message,
      endpoint: item.endpoint,
      model: item.model,
      provider: item.provider,
      count: item.count,
      lastSeenAt: item.lastSeenAt,
      averageDurationMs: item.count > 0 ? Math.round(item.durationMs / item.count) : 0,
      routeSelectionModes: [...item.routeSelectionModes].sort(),
      tenants: [...item.tenants].sort(),
    }))
    .sort((left, right) => right.count - left.count || Date.parse(right.lastSeenAt) - Date.parse(left.lastSeenAt))
    .slice(0, normalizeLimit(options.limit, 20))
}

export async function readSlowRequests(query: StatsQuery = {}, options: { limit?: number; thresholdMs?: number } = {}): Promise<SlowRequestStat[]> {
  const thresholdMs = normalizeThreshold(options.thresholdMs, Number(process.env.MODELBANK_SLOW_REQUEST_THRESHOLD_MS ?? 5000))
  return (await getRequestLogStore().read(query))
    .filter((entry) => entry.durationMs >= thresholdMs)
    .sort((left, right) => right.durationMs - left.durationMs || Date.parse(right.startedAt) - Date.parse(left.startedAt))
    .slice(0, normalizeLimit(options.limit, 25))
    .map((entry) => ({
      requestId: entry.requestId,
      startedAt: entry.startedAt,
      durationMs: entry.durationMs,
      endpoint: entry.endpoint,
      model: entry.model,
      provider: entry.provider,
      tenantId: entry.tenantId,
      username: entry.username,
      apiKeyLabel: entry.apiKeyLabel,
      success: entry.success,
      stream: entry.stream,
      errorCode: entry.error?.code,
      errorCategory: entry.error?.category,
      routeSelectionMode: entry.route?.selectionMode,
      routeStrategy: entry.route?.strategy,
      routeReasons: entry.route?.reasons ?? [],
      attempts: entry.attempts ?? [],
    }))
}

export async function readProviderSlaStats(query: StatsQuery = {}, options: { slowThresholdMs?: number } = {}): Promise<ProviderSlaStat[]> {
  const thresholdMs = normalizeThreshold(options.slowThresholdMs, Number(process.env.MODELBANK_SLOW_REQUEST_THRESHOLD_MS ?? 5000))
  const groups = new Map<string, {
    provider: string
    totalRequests: number
    successfulRequests: number
    failedRequests: number
    durationMs: number
    durations: number[]
    slowRequestCount: number
    models: Set<string>
    errorCategories: Map<ErrorCategory, number>
  }>()

  for (const entry of await getRequestLogStore().read(query)) {
    const provider = entry.provider ?? 'unknown'
    const current = groups.get(provider) ?? {
      provider,
      totalRequests: 0,
      successfulRequests: 0,
      failedRequests: 0,
      durationMs: 0,
      durations: [],
      slowRequestCount: 0,
      models: new Set<string>(),
      errorCategories: new Map<ErrorCategory, number>(),
    }
    current.totalRequests += 1
    current.successfulRequests += entry.success ? 1 : 0
    current.failedRequests += entry.success ? 0 : 1
    current.durationMs += entry.durationMs
    current.durations.push(entry.durationMs)
    current.slowRequestCount += entry.durationMs >= thresholdMs ? 1 : 0
    current.models.add(entry.model)
    if (!entry.success) {
      const category = getErrorCategory(entry)
      current.errorCategories.set(category, (current.errorCategories.get(category) ?? 0) + 1)
    }
    groups.set(provider, current)
  }

  return [...groups.values()]
    .map((item) => {
      const successRate = item.totalRequests > 0 ? (item.successfulRequests / item.totalRequests) * 100 : 0
      const uptimeStatus: ProviderSlaStat['uptimeStatus'] = successRate >= 99 ? 'healthy' : successRate >= 95 ? 'degraded' : 'critical'
      return {
        provider: item.provider,
        totalRequests: item.totalRequests,
        successfulRequests: item.successfulRequests,
        failedRequests: item.failedRequests,
        successRate,
        averageDurationMs: item.totalRequests > 0 ? Math.round(item.durationMs / item.totalRequests) : 0,
        p95DurationMs: calculatePercentile(item.durations, 95),
        slowRequestCount: item.slowRequestCount,
        uptimeStatus,
        models: [...item.models].sort(),
        errorCategories: [...item.errorCategories.entries()].map(([category, count]) => ({ category, count })).sort((left, right) => right.count - left.count),
      }
    })
    .sort((left, right) => right.totalRequests - left.totalRequests || left.successRate - right.successRate)
}

export async function readRouteAuditTrail(query: StatsQuery = {}, options: { limit?: number } = {}): Promise<RouteAuditStat[]> {
  return (await getRequestLogStore().read(query))
    .filter((entry) => Boolean(entry.route?.selectionMode || entry.route?.strategy || (entry.route?.reasons && entry.route.reasons.length > 0) || (entry.attempts && entry.attempts.length > 0)))
    .sort((left, right) => Date.parse(right.startedAt) - Date.parse(left.startedAt))
    .slice(0, normalizeLimit(options.limit, 30))
    .map((entry) => ({
      requestId: entry.requestId,
      startedAt: entry.startedAt,
      endpoint: entry.endpoint,
      model: entry.model,
      provider: entry.provider,
      tenantId: entry.tenantId,
      username: entry.username,
      success: entry.success,
      durationMs: entry.durationMs,
      routeSelectionMode: entry.route?.selectionMode,
      routeStrategy: entry.route?.strategy,
      routeReasons: entry.route?.reasons ?? [],
      attempts: entry.attempts ?? [],
      errorCode: entry.error?.code,
      errorCategory: entry.error?.category,
    }))
}

export async function readActiveAlerts(query: StatsQuery = {}, options: { limit?: number } = {}): Promise<ObservabilityAlert[]> {
  const entries = await getRequestLogStore().read(query)
  const alerts: ObservabilityAlert[] = []
  const totalRequests = entries.length
  const failedRequests = entries.filter((entry) => !entry.success).length
  const errorRate = totalRequests > 0 ? (failedRequests / totalRequests) * 100 : 0
  const errorWarn = readAlertThreshold('MODELBANK_ALERT_ERROR_RATE_WARN_PERCENT', 5)
  const errorCritical = readAlertThreshold('MODELBANK_ALERT_ERROR_RATE_CRITICAL_PERCENT', 15)
  if (errorRate >= errorWarn) {
    alerts.push({
      id: 'error-rate',
      severity: errorRate >= errorCritical ? 'critical' : 'warn',
      category: 'error_rate',
      title: 'Gateway error rate elevated',
      message: `${failedRequests} of ${totalRequests} requests failed in the selected window.`,
      value: roundMetric(errorRate),
      threshold: errorRate >= errorCritical ? errorCritical : errorWarn,
    })
  }

  const slowThresholdMs = normalizeThreshold(undefined, Number(process.env.MODELBANK_SLOW_REQUEST_THRESHOLD_MS ?? 5000))
  const slowRequests = entries.filter((entry) => entry.durationMs >= slowThresholdMs)
  const slowWarnCount = readAlertThreshold('MODELBANK_ALERT_SLOW_REQUEST_WARN_COUNT', 3)
  const slowCriticalCount = readAlertThreshold('MODELBANK_ALERT_SLOW_REQUEST_CRITICAL_COUNT', 10)
  if (slowRequests.length >= slowWarnCount) {
    alerts.push({
      id: 'slow-requests',
      severity: slowRequests.length >= slowCriticalCount ? 'critical' : 'warn',
      category: 'slow_requests',
      title: 'Slow request volume elevated',
      message: `${slowRequests.length} requests exceeded ${slowThresholdMs}ms.`,
      value: slowRequests.length,
      threshold: slowRequests.length >= slowCriticalCount ? slowCriticalCount : slowWarnCount,
    })
  }

  const providerWarn = readAlertThreshold('MODELBANK_ALERT_PROVIDER_SUCCESS_WARN_PERCENT', 97)
  const providerCritical = readAlertThreshold('MODELBANK_ALERT_PROVIDER_SUCCESS_CRITICAL_PERCENT', 90)
  for (const provider of await readProviderSlaStats(query, { slowThresholdMs })) {
    if (provider.totalRequests < 3 || provider.successRate >= providerWarn) {
      continue
    }
    alerts.push({
      id: `provider-${provider.provider}`,
      severity: provider.successRate < providerCritical ? 'critical' : 'warn',
      category: 'provider_sla',
      title: `Provider SLA degraded: ${provider.provider}`,
      message: `${provider.failedRequests} failures across ${provider.totalRequests} routed requests.`,
      provider: provider.provider,
      value: roundMetric(provider.successRate),
      threshold: provider.successRate < providerCritical ? providerCritical : providerWarn,
    })
  }

  const failoverCount = entries.filter((entry) => (entry.attempts ?? []).some((attempt) => attempt.includes('retryable-failed') || attempt.includes('terminal-failed') || attempt.includes('circuit-open'))).length
  const failoverWarn = readAlertThreshold('MODELBANK_ALERT_ROUTE_FAILOVER_WARN_COUNT', 2)
  const failoverCritical = readAlertThreshold('MODELBANK_ALERT_ROUTE_FAILOVER_CRITICAL_COUNT', 5)
  if (failoverCount >= failoverWarn) {
    alerts.push({
      id: 'route-failover',
      severity: failoverCount >= failoverCritical ? 'critical' : 'warn',
      category: 'route_failover',
      title: 'Route failover activity detected',
      message: `${failoverCount} requests required retries, failover, or circuit-open handling.`,
      value: failoverCount,
      threshold: failoverCount >= failoverCritical ? failoverCritical : failoverWarn,
    })
  }

  return alerts
    .sort((left, right) => severityRank(right.severity) - severityRank(left.severity) || right.value - left.value)
    .slice(0, normalizeLimit(options.limit, 10))
}

function supportsAggregateStats(store: RequestLogStore): store is RequestLogAggregateStore {
  return typeof (store as RequestLogAggregateStore).readModelUsageStats === 'function'
}

function createEmptyUsageSummary(): UsageStats {
  return {
    key: 'summary',
    totalRequests: 0,
    successfulRequests: 0,
    failedRequests: 0,
    streamingRequests: 0,
    averageDurationMs: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    providers: [],
    errorCategories: [],
  }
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

function ensureSqliteRequestLogColumns(database: DatabaseSync): void {
  const statements = [
    'ALTER TABLE request_logs ADD COLUMN user_id TEXT',
    'ALTER TABLE request_logs ADD COLUMN username TEXT',
    'ALTER TABLE request_logs ADD COLUMN api_key_id TEXT',
    'ALTER TABLE request_logs ADD COLUMN api_key_label TEXT',
    'ALTER TABLE request_logs ADD COLUMN route_selection_mode TEXT',
    'ALTER TABLE request_logs ADD COLUMN route_strategy TEXT',
    'ALTER TABLE request_logs ADD COLUMN route_reasons_json TEXT',
    'CREATE INDEX IF NOT EXISTS idx_request_logs_user_id ON request_logs(user_id)',
    'CREATE INDEX IF NOT EXISTS idx_request_logs_api_key_id ON request_logs(api_key_id)',
  ]

  for (const statement of statements) {
    try {
      database.exec(statement)
    } catch (error) {
      const message = error instanceof Error ? error.message.toLowerCase() : ''
      if (!message.includes('duplicate column name')) {
        throw error
      }
    }
  }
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

function mapAggregatedUsageRows(rows: Array<Record<string, unknown>>, keyAlias: string): AggregatedUsageRow[] {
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

function mapSqlRowToRequestLogEntry(row: Record<string, unknown>, parseStartedAt: (value: string) => string): RequestLogEntry {
  return normalizeRequestLogEntry({
    requestId: String(row.request_id),
    tenantId: row.tenant_id ? String(row.tenant_id) : undefined,
    userId: row.user_id ? String(row.user_id) : undefined,
    username: row.username ? String(row.username) : undefined,
    apiKeyId: row.api_key_id ? String(row.api_key_id) : undefined,
    apiKeyLabel: row.api_key_label ? String(row.api_key_label) : undefined,
    endpoint: String(row.endpoint),
    model: String(row.model),
    provider: row.provider ? String(row.provider) : undefined,
    success: Number(row.success) === 1,
    stream: Number(row.stream) === 1,
    startedAt: parseStartedAt(String(row.started_at)),
    durationMs: Number(row.duration_ms),
    usage: {
      inputTokens: Number(row.input_tokens ?? 0),
      outputTokens: Number(row.output_tokens ?? 0),
      totalTokens: Number(row.total_tokens ?? 0),
    },
    attempts: parseAttemptsJson(row.attempts_json),
    route: row.route_selection_mode || row.route_strategy || row.route_reasons_json ? {
      selectionMode: row.route_selection_mode ? String(row.route_selection_mode) : undefined,
      strategy: row.route_strategy ? String(row.route_strategy) : undefined,
      reasons: parseStringArrayJson(row.route_reasons_json),
    } : undefined,
    error: row.error_message ? {
      code: row.error_code ? String(row.error_code) : undefined,
      category: row.error_category ? String(row.error_category) as ErrorCategory : undefined,
      message: String(row.error_message),
    } : undefined,
  })
}
function quoteMysqlIdentifier(value: string): string {
  return `\`${value.replace(/`/g, '``')}\``
}

function sanitizeMysqlTableName(value: string): string {
  const trimmed = value.trim() || 'request_logs'
  if (!/^[A-Za-z0-9_]+$/.test(trimmed)) {
    throw new Error(`Invalid MySQL request log table name: ${trimmed}`)
  }
  return trimmed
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

function buildSqlFilter(query: StatsQuery): { whereClause: string; values: string[] } {
  return buildParameterizedSqlFilter(query, () => '?')
}

function buildParameterizedSqlFilter(query: StatsQuery, getPlaceholder: (index: number) => string): { whereClause: string; values: string[] } {
  const clauses = ['model IS NOT NULL', "model != 'unknown'"]
  const values: string[] = []
  const bindValue = (value: string): string => {
    values.push(value)
    return getPlaceholder(values.length)
  }

  if (query.from) {
    clauses.push(`started_at >= ${bindValue(query.from)}`)
  }
  if (query.to) {
    clauses.push(`started_at <= ${bindValue(query.to)}`)
  }
  if (query.provider) {
    clauses.push(`COALESCE(provider, 'unknown') = ${bindValue(query.provider)}`)
  }
  if (query.tenant) {
    clauses.push(`COALESCE(tenant_id, 'anonymous') = ${bindValue(query.tenant)}`)
  }
  if (query.userId) {
    clauses.push(`COALESCE(user_id, 'anonymous') = ${bindValue(query.userId)}`)
  }
  if (query.apiKeyId) {
    clauses.push(`COALESCE(api_key_id, 'anonymous') = ${bindValue(query.apiKeyId)}`)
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
  const normalizedRoute = entry.route
    ? {
        selectionMode: entry.route.selectionMode?.trim() || undefined,
        strategy: entry.route.strategy?.trim() || undefined,
        reasons: (entry.route.reasons ?? []).filter((item): item is string => typeof item === 'string' && item.trim().length > 0),
      }
    : undefined

  if (!entry.error) {
    return {
      ...entry,
      route: normalizedRoute && (normalizedRoute.selectionMode || normalizedRoute.strategy || normalizedRoute.reasons.length > 0)
        ? normalizedRoute
        : undefined,
    }
  }

  return {
    ...entry,
    route: normalizedRoute && (normalizedRoute.selectionMode || normalizedRoute.strategy || normalizedRoute.reasons.length > 0)
      ? normalizedRoute
      : undefined,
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

  if (query.userId) {
    const userId = entry.userId ?? 'anonymous'
    if (userId !== query.userId) {
      return false
    }
  }

  if (query.apiKeyId) {
    const apiKeyId = entry.apiKeyId ?? 'anonymous'
    if (apiKeyId !== query.apiKeyId) {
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
  return parseStringArrayJson(value)
}

function parseStringArrayJson(value: unknown): string[] | undefined {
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

function normalizeLimit(value: number | undefined, fallback: number): number {
  if (!Number.isFinite(value) || !value || value <= 0) {
    return fallback
  }
  return Math.max(1, Math.round(value))
}

function normalizeThreshold(value: number | undefined, fallback: number): number {
  if (!Number.isFinite(value) || !value || value <= 0) {
    return fallback
  }
  return Math.max(1, Math.round(value))
}

function calculatePercentile(values: number[], percentile: number): number {
  if (!values.length) {
    return 0
  }
  const sorted = [...values].sort((left, right) => left - right)
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((percentile / 100) * sorted.length) - 1))
  return Math.round(sorted[index] ?? 0)
}

function readAlertThreshold(name: string, fallback: number): number {
  const raw = process.env[name]
  if (!raw) {
    return fallback
  }
  const parsed = Number(raw)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

function severityRank(severity: 'warn' | 'critical'): number {
  return severity === 'critical' ? 2 : 1
}

function roundMetric(value: number): number {
  return Math.round(value * 10) / 10
}

function buildMysqlDriverError(target: string): string {
  const suffix = target ? ` (${target})` : ''
  return `MySQL request log store is configured${suffix}, but MODELBANK_REQUEST_LOG_MYSQL_URL is missing or empty. Set it to a reachable DSN such as mysql://user:password@127.0.0.1:3306/modelbank.`
}






