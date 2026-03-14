#!/usr/bin/env node
import { cp, mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

const cwd = process.cwd()
const timestamp = new Date().toISOString().replace(/[.:]/g, '-').replace('T', '_').replace('Z', '_utc')
const backupRoot = resolve(cwd, process.env.MODELBANK_BACKUP_DIR ?? 'backups')
const backupDir = resolve(backupRoot, timestamp)
const retentionDays = readPositiveInt(process.env.MODELBANK_BACKUP_RETENTION_DAYS)
const shouldExportMysql = readBoolean(process.env.MODELBANK_BACKUP_EXPORT_MYSQL)

const entries = [
  { source: process.env.MODELBANK_MODELS_FILE ?? 'models.json', target: 'config/models.json', required: true },
  { source: process.env.MODELBANK_PROVIDERS_FILE ?? 'providers.json', target: 'config/providers.json', required: true },
  { source: process.env.MODELBANK_ENV_FILE ?? '.env.local', target: 'runtime/.env.local', required: false },
  { source: process.env.MODELBANK_AUTH_FILE ?? 'auth.users.json', target: 'auth/auth.users.json', required: false },
  { source: 'logs', target: 'logs', required: false },
  { source: 'storage', target: 'storage', required: false },
]

await mkdir(backupDir, { recursive: true })
const copied = []

for (const entry of entries) {
  const sourcePath = resolve(cwd, entry.source)
  const targetPath = resolve(backupDir, entry.target)
  if (!(await exists(sourcePath))) {
    if (entry.required) {
      throw new Error(`Required backup source not found: ${sourcePath}`)
    }
    continue
  }

  await copyEntry(sourcePath, targetPath)
  copied.push({ source: sourcePath, target: targetPath })
}

const manifest = {
  createdAt: new Date().toISOString(),
  cwd,
  backupDir,
  copied,
  backupRetentionDays: retentionDays ?? null,
  mysqlExportRequested: shouldExportMysql,
  notes: shouldExportMysql
    ? ['Run npm run export-mysql-logs before or after this backup if you also want a SQL dump of the shared MySQL request log.']
    : [],
}

await writeFile(resolve(backupDir, 'manifest.json'), JSON.stringify(manifest, null, 2))

if (retentionDays) {
  await pruneBackups(backupRoot, retentionDays, backupDir)
}

console.log(`Created backup at ${backupDir}`)

async function copyEntry(sourcePath, targetPath) {
  const details = await stat(sourcePath)
  if (details.isDirectory()) {
    await cp(sourcePath, targetPath, { recursive: true, force: true })
    return
  }

  await mkdir(dirname(targetPath), { recursive: true })
  await cp(sourcePath, targetPath, { force: true })
}

async function pruneBackups(root, days, currentBackupDir) {
  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000
  const names = await readdir(root)
  for (const name of names) {
    const candidate = resolve(root, name)
    if (candidate === currentBackupDir) {
      continue
    }
    const details = await stat(candidate)
    if (!details.isDirectory()) {
      continue
    }
    if (details.mtimeMs < cutoff) {
      await rm(candidate, { recursive: true, force: true })
    }
  }
}

async function exists(target) {
  try {
    await stat(target)
    return true
  } catch {
    return false
  }
}

function readPositiveInt(value) {
  if (!value) {
    return undefined
  }
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : undefined
}

function readBoolean(value) {
  if (!value) {
    return false
  }
  return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase())
}


