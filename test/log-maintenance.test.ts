import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readModelUsageStats, setRequestLogStore, SQLiteRequestLogStore } from '../packages/gateway/src/logging.js'
import {
  applyRequestLogRetentionPolicy,
  exportSqliteToMysqlSql,
  importMysqlSqlToSqlite,
  migrateJsonlToSqlite,
  pruneSqliteRequestLogs,
  resolveRequestLogStoreHealth,
} from '../packages/gateway/src/log-maintenance.js'

let tempDir = ''
let jsonlFile = ''
let sqliteFile = ''
let mysqlSqlFile = ''

describe('log maintenance', () => {
  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'modelbank-log-maint-'))
    jsonlFile = join(tempDir, 'requests.jsonl')
    sqliteFile = join(tempDir, 'requests.sqlite')
    mysqlSqlFile = join(tempDir, 'request_logs.mysql.sql')
    process.env.MODELBANK_REQUEST_LOG_FILE = jsonlFile
    process.env.MODELBANK_REQUEST_LOG_DB_FILE = sqliteFile
    process.env.MODELBANK_REQUEST_LOG_MYSQL_SQL_FILE = mysqlSqlFile
    process.env.MODELBANK_REQUEST_LOG_STORE = 'sqlite'
  })

  afterEach(() => {
    delete process.env.MODELBANK_REQUEST_LOG_FILE
    delete process.env.MODELBANK_REQUEST_LOG_DB_FILE
    delete process.env.MODELBANK_REQUEST_LOG_STORE
    delete process.env.MODELBANK_REQUEST_LOG_MYSQL_SQL_FILE
    delete process.env.MODELBANK_REQUEST_LOG_RETENTION_DAYS
    setRequestLogStore(undefined)
  })

  it('migrates existing jsonl entries into sqlite', async () => {
    await writeFile(
      jsonlFile,
      `${[
        {
          requestId: '1',
          endpoint: '/v1/chat/completions',
          model: 'default-chat',
          provider: 'openai',
          success: true,
          stream: false,
          startedAt: '2026-03-10T00:00:00.000Z',
          durationMs: 100,
          usage: { totalTokens: 12 },
        },
        {
          requestId: '2',
          endpoint: '/v1/chat/completions',
          model: 'fast-chat',
          provider: 'deepseek',
          success: false,
          stream: false,
          startedAt: '2026-03-11T00:00:00.000Z',
          durationMs: 200,
          error: { code: 'RATE_LIMITED', message: '429 quota reached' },
        },
      ].map((line) => JSON.stringify(line)).join('\n')}\n`,
      'utf8',
    )

    const result = await migrateJsonlToSqlite()
    setRequestLogStore(new SQLiteRequestLogStore(sqliteFile))
    const stats = await readModelUsageStats()

    expect(result.scannedEntries).toBe(2)
    expect(result.importedEntries).toBe(2)
    expect(result.totalRows).toBe(2)
    expect(stats).toHaveLength(2)
    expect(stats[0]?.totalRequests).toBe(1)
  })

  it('exports sqlite rows as a mysql sql dump and imports them back', async () => {
    const store = new SQLiteRequestLogStore(sqliteFile)
    await store.append({
      requestId: 'mysql-1',
      userId: 'user-1',
      username: 'alice',
      endpoint: '/v1/chat/completions',
      model: 'default-chat',
      provider: 'openai',
      success: true,
      stream: false,
      startedAt: '2026-03-10T00:00:00.000Z',
      durationMs: 100,
      usage: { totalTokens: 12 },
    })

    const exportResult = await exportSqliteToMysqlSql()
    const dump = await readFile(mysqlSqlFile, 'utf8')
    const importedSqlite = join(tempDir, 'imported.sqlite')
    const importResult = await importMysqlSqlToSqlite({
      mysqlSqlFile,
      sqlitePath: importedSqlite,
    })

    expect(exportResult.exportedEntries).toBe(1)
    expect(dump).toContain('CREATE TABLE IF NOT EXISTS `request_logs`')
    expect(dump).toContain('`user_id`')
    expect(dump).toContain('`username`')
    expect(dump).toContain('INSERT INTO `request_logs`')
    expect(importResult.importedEntries).toBe(1)
    expect(importResult.totalRows).toBe(1)

    const importedStore = new SQLiteRequestLogStore(importedSqlite)
    const importedRows = await importedStore.read({ userId: 'user-1' })
    expect(importedRows).toHaveLength(1)
    expect(importedRows[0]?.username).toBe('alice')
  })
  it('applies sqlite retention policy from env', async () => {
    const store = new SQLiteRequestLogStore(sqliteFile)
    await store.append({
      requestId: 'old-1',
      endpoint: '/v1/chat/completions',
      model: 'default-chat',
      provider: 'openai',
      success: true,
      stream: false,
      startedAt: '2026-01-01T00:00:00.000Z',
      durationMs: 100,
    })
    await store.append({
      requestId: 'new-1',
      endpoint: '/v1/chat/completions',
      model: 'default-chat',
      provider: 'openai',
      success: true,
      stream: false,
      startedAt: new Date().toISOString(),
      durationMs: 100,
    })

    process.env.MODELBANK_REQUEST_LOG_RETENTION_DAYS = '30'
    const result = await applyRequestLogRetentionPolicy()

    expect(result?.deletedRows).toBe(1)
    expect(result?.remainingRows).toBe(1)
    expect(resolveRequestLogStoreHealth().retentionDays).toBe(30)
  })

  it('can prune sqlite logs directly', async () => {
    const store = new SQLiteRequestLogStore(sqliteFile)
    await store.append({
      requestId: 'keep-1',
      endpoint: '/v1/chat/completions',
      model: 'default-chat',
      provider: 'openai',
      success: true,
      stream: false,
      startedAt: '2026-03-10T00:00:00.000Z',
      durationMs: 100,
    })
    await store.append({
      requestId: 'drop-1',
      endpoint: '/v1/chat/completions',
      model: 'default-chat',
      provider: 'openai',
      success: true,
      stream: false,
      startedAt: '2025-01-01T00:00:00.000Z',
      durationMs: 100,
    })

    const result = await pruneSqliteRequestLogs({ sqlitePath: sqliteFile, retentionDays: 365 })

    expect(result.deletedRows).toBe(1)
    expect(result.remainingRows).toBe(1)
  })
})
