#!/usr/bin/env node
import { cp, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

const cwd = process.cwd()
const args = parseArgs(process.argv.slice(2))
const backupDir = args.backup ? resolve(cwd, args.backup) : undefined
const targetRoot = resolve(cwd, args.targetRoot ?? '.')
const overwrite = args.overwrite
const dryRun = args.dryRun

if (!backupDir) {
  throw new Error('Usage: node scripts/restore-state.mjs --backup <backup-dir> [--target-root <dir>] [--overwrite] [--dry-run]')
}

if (!(await exists(backupDir))) {
  throw new Error(`Backup directory not found: ${backupDir}`)
}

const manifestPath = resolve(backupDir, 'manifest.json')
const manifest = await readManifest(manifestPath)
const entries = [
  { source: 'config/models.json', target: resolveTargetPath(targetRoot, process.env.MODELBANK_MODELS_FILE ?? 'models.json') },
  { source: 'config/providers.json', target: resolveTargetPath(targetRoot, process.env.MODELBANK_PROVIDERS_FILE ?? 'providers.json') },
  { source: 'runtime/.env.local', target: resolveTargetPath(targetRoot, process.env.MODELBANK_ENV_FILE ?? '.env.local'), optional: true },
  { source: 'auth/auth.users.json', target: resolveTargetPath(targetRoot, process.env.MODELBANK_AUTH_FILE ?? 'auth.users.json'), optional: true },
  { source: 'logs', target: resolveTargetPath(targetRoot, 'logs'), optional: true },
  { source: 'storage', target: resolveTargetPath(targetRoot, 'storage'), optional: true },
]

const restored = []
for (const entry of entries) {
  const sourcePath = resolve(backupDir, entry.source)
  if (!(await exists(sourcePath))) {
    if (entry.optional) {
      continue
    }
    throw new Error(`Required restore source missing from backup: ${sourcePath}`)
  }

  const targetExists = await exists(entry.target)
  if (targetExists && !overwrite && !dryRun) {
    throw new Error(`Target already exists: ${entry.target}. Re-run with --overwrite to replace it.`)
  }

  restored.push({ source: sourcePath, target: entry.target, targetExists })
  if (!dryRun) {
    await copyEntry(sourcePath, entry.target)
  }
}

const restoreManifest = {
  restoredAt: new Date().toISOString(),
  dryRun,
  overwrite,
  backupDir,
  targetRoot,
  sourceManifest: manifest,
  restored,
}

if (!dryRun) {
  const outPath = resolve(targetRoot, 'restore.manifest.json')
  await writeFile(outPath, JSON.stringify(restoreManifest, null, 2))
}

console.log(`${dryRun ? 'Planned' : 'Restored'} ${restored.length} entries from ${backupDir}`)
for (const entry of restored) {
  const mode = entry.targetExists ? (dryRun ? 'would overwrite' : 'overwrote') : 'create'
  console.log(`- ${entry.source} -> ${entry.target} (${mode})`)
}

async function readManifest(path) {
  if (!(await exists(path))) {
    return null
  }
  const raw = await readFile(path, 'utf8')
  return JSON.parse(raw)
}

function parseArgs(values) {
  const result = { overwrite: false, dryRun: false }
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index]
    if (value === '--overwrite') {
      result.overwrite = true
      continue
    }
    if (value === '--dry-run') {
      result.dryRun = true
      continue
    }
    if (value === '--backup') {
      result.backup = values[index + 1]
      index += 1
      continue
    }
    if (value.startsWith('--backup=')) {
      result.backup = value.slice('--backup='.length)
      continue
    }
    if (value === '--target-root') {
      result.targetRoot = values[index + 1]
      index += 1
      continue
    }
    if (value.startsWith('--target-root=')) {
      result.targetRoot = value.slice('--target-root='.length)
      continue
    }
    throw new Error(`Unknown argument: ${value}`)
  }
  return result
}

function resolveTargetPath(root, configuredPath) {
  return resolve(root, configuredPath)
}

async function copyEntry(sourcePath, targetPath) {
  const details = await stat(sourcePath)
  if (details.isDirectory()) {
    await cp(sourcePath, targetPath, { recursive: true, force: true })
    return
  }
  await mkdir(dirname(targetPath), { recursive: true })
  await cp(sourcePath, targetPath, { force: true })
}

async function exists(target) {
  try {
    await stat(target)
    return true
  } catch {
    return false
  }
}
